import { isGameOwned, normalizeGameTitle } from '../shared/dedup.js';
import { buildGameDigestFlex, buildSystemAlertFlex } from '../shared/line-flex.js';
import type { DealCardItem, OwnedGameRecord, SwitchRegion, WishlistGameRecord } from '../shared/types.js';
import {
  loadGameRankPlayedGames,
  loadNotifyConfig,
  loadOwnedGames,
  loadPsnSecret,
  loadWishlistGames,
  saveNotifyConfigPatch,
  savePsnSecret,
  upsertOwnedGamesBatch,
  upsertWishlistGamesBatch,
} from './lib/firestore.js';
import { mapWithConcurrency } from './lib/concurrency.js';
import { sendLineWithQuota } from './lib/line-push.js';
import { runWithFailureAlert } from './lib/run-guard.js';
import {
  evaluateWishlistQuote,
  markRemovedFromSource,
  PRICE_FAIL_ALERT_THRESHOLD,
  recordPriceFetchFailure,
  sortDeals,
  type WishlistQuote,
} from './lib/wishlist-eval.js';
import { fetchTwdFxRates } from './sources/fx.js';
import {
  fetchPsnOwnedAndPlayed,
  fetchPsnWishlistBestEffort,
  fetchPsStoreTwPrice,
  refreshPsnAuthorization,
} from './sources/psn.js';
import {
  fetchSteamOwnedGames,
  fetchSteamPricesAndLows,
  fetchSteamStoreAppDetails,
  fetchSteamWishlist,
} from './sources/steam.js';
import { priceSwitchWishlist } from './sources/switch.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const todayTwDate = (): string => {
  const tw = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return tw.toISOString().slice(0, 10);
};

const main = async () => {
  const uid = process.env.TARGET_FIREBASE_UID;
  if (!uid) {
    throw new Error('缺少環境變數 TARGET_FIREBASE_UID');
  }

  const dryRun = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
  const steamApiKey = process.env.STEAM_API_KEY || '';
  const itadApiKey = process.env.ITAD_API_KEY || '';
  const appBaseUrl = process.env.APP_BASE_URL || undefined;
  const now = Date.now();

  console.log(`[run-games] 開始執行三平台同步與特價檢查 (uid=${uid.slice(0, 6)}..., dryRun=${dryRun})`);

  const [config, gameRankGames, ownedGames, wishlistGames, psnSecret] = await Promise.all([
    loadNotifyConfig(uid),
    loadGameRankPlayedGames(uid),
    loadOwnedGames(uid),
    loadWishlistGames(uid),
    loadPsnSecret(uid),
  ]);

  console.log(
    `[run-games] 已載入：GameRank=${gameRankGames.length}, Owned=${ownedGames.length}, Wishlist=${wishlistGames.length}, PSN=${psnSecret ? '已設定' : '未設定'}`
  );

  const steamId = config.steamId || process.env.STEAM_ID || '';
  const ownedMap = new Map<string, OwnedGameRecord>(ownedGames.map((g) => [g.id, g]));
  const wishlistMap = new Map<string, WishlistGameRecord>(wishlistGames.map((g) => [g.id, g]));
  const newOwnedUpserts: OwnedGameRecord[] = [];
  /** 因來源願望清單移除／加回而變動的紀錄（不會進入查價流程） */
  const sourceRemovalUpserts: WishlistGameRecord[] = [];
  /** 本輪 PSN GraphQL 有回傳新價格的願望清單項目 */
  const psnFreshPriceIds = new Set<string>();

  // ── 1. Steam 公開同步（若維持私人檔案，這裡會安全略過並改查私人匯入的願望清單）──
  if (steamApiKey && steamId) {
    try {
      const steamOwned = await fetchSteamOwnedGames(steamApiKey, steamId);
      for (const item of steamOwned) {
        const docId = `steam_${item.appid}`;
        const existing = ownedMap.get(docId);
        const rec: OwnedGameRecord = {
          id: docId,
          title: item.name,
          normalizedTitle: normalizeGameTitle(item.name),
          platform: 'PC',
          source: 'steam',
          externalIds: { ...existing?.externalIds, steamAppId: item.appid },
          imageUrl: item.imageUrl,
          addedAt: existing?.addedAt ?? now,
        };
        ownedMap.set(docId, rec);
        newOwnedUpserts.push(rec);
      }
      if (steamOwned.length > 0) {
        console.log(`[Steam] 已同步擁有遊戲：${steamOwned.length} 款`);
      }
    } catch (err) {
      console.warn('[Steam] 公開擁有遊戲同步略過：', (err as Error).message);
    }

    try {
      const steamWishlist = await fetchSteamWishlist(steamId, steamApiKey);
      let newlyAdded = 0;
      for (const item of steamWishlist) {
        const docId = `steam_${item.appid}`;
        if (wishlistMap.has(docId)) continue;

        const detail = await fetchSteamStoreAppDetails(item.appid).catch(() => null);
        const title = detail?.title || `Steam App ${item.appid}`;
        const rec: WishlistGameRecord = {
          id: docId,
          title,
          normalizedTitle: normalizeGameTitle(title),
          platform: 'PC',
          source: 'steam',
          externalIds: { steamAppId: item.appid },
          imageUrl: `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${item.appid}/header.jpg`,
          currentStoreUrl: `https://store.steampowered.com/app/${item.appid}/`,
          addedAt: item.dateAdded,
        };
        wishlistMap.set(docId, rec);
        newlyAdded += 1;
        await new Promise((r) => setTimeout(r, 200));
      }
      if (steamWishlist.length > 0) {
        console.log(`[Steam] 願望清單掃描完成：總計 ${steamWishlist.length} 款，新增 ${newlyAdded} 款`);
        // 名單完整時，標記已從 Steam 願望清單移除的遊戲（重新加回會自動恢復）
        const removalChanges = markRemovedFromSource({
          items: Array.from(wishlistMap.values()),
          source: 'steam',
          presentIds: new Set(steamWishlist.map((w) => `steam_${w.appid}`)),
          now,
        });
        for (const rec of removalChanges) {
          wishlistMap.set(rec.id, rec);
          sourceRemovalUpserts.push(rec);
        }
        if (removalChanges.length > 0) {
          console.log(`[Steam] 願望清單移除／恢復標記變動：${removalChanges.length} 款`);
        }
      }
    } catch (err) {
      console.warn('[Steam] 公開願望清單同步略過：', (err as Error).message);
    }
  }

  // ── 2. PS5 / PSN 同步（已購買數位庫 + 已遊玩實體片 + 2 個月到期前 5 天 LINE 提醒）──
  const psnConfigPatch: Partial<typeof config> = {};
  if (psnSecret) {
    const canSendPsnAlert = !config.lastPsnAlertAt || now - config.lastPsnAlertAt >= 3 * DAY_MS;

    try {
      const { accessToken, nextSecret } = await refreshPsnAuthorization(psnSecret);
      if (!dryRun) {
        await savePsnSecret(uid, nextSecret);
      }

      const daysLeft = Math.ceil((nextSecret.expiresAt - now) / DAY_MS);
      psnConfigPatch.psnTokenExpiresAt = nextSecret.expiresAt;
      psnConfigPatch.psnTokenStatus = daysLeft <= 5 ? 'expiring_soon' : 'active';

      if (daysLeft <= 5 && canSendPsnAlert) {
        const alertFlex = buildSystemAlertFlex(
          'PSN 登入憑證即將到期',
          `你的 PS5 / PSN 授權憑證約剩 ${Math.max(1, daysLeft)} 天過期，請前往 PersonalNotify 設定頁重新貼上新的 npsso token 以維持自動同步。`,
          appBaseUrl
        );
        const alertRes = await sendLineWithQuota({
          uid,
          config,
          type: 'system_alert',
          priority: 'high',
          summary: `PSN 憑證剩約 ${Math.max(1, daysLeft)} 天過期提醒`,
          messages: [alertFlex],
          dryRun,
        });
        if (alertRes.sent) {
          psnConfigPatch.lastPsnAlertAt = now;
        }
      }

      // 同步 PSN 已購買 + 已遊玩清單
      const psnOwned = await fetchPsnOwnedAndPlayed(accessToken);
      for (const item of psnOwned) {
        const docId = `psn_${item.titleId}`;
        const existing = ownedMap.get(docId);
        const rec: OwnedGameRecord = {
          id: docId,
          title: item.name,
          normalizedTitle: normalizeGameTitle(item.name),
          platform: 'PS',
          source: 'psn',
          externalIds: {
            ...existing?.externalIds,
            psnTitleId: item.titleId,
            ...(item.conceptId ? { psnConceptId: item.conceptId } : {}),
            ...(item.productId ? { psnProductId: item.productId } : {}),
          },
          imageUrl: item.imageUrl || existing?.imageUrl,
          addedAt: existing?.addedAt ?? now,
        };
        ownedMap.set(docId, rec);
        newOwnedUpserts.push(rec);
      }
      console.log(`[PSN] 已同步 PS4/PS5 擁有與遊玩清單：${psnOwned.length} 款（憑證剩約 ${daysLeft} 天）`);

      // 嘗試同步 PSN 願望清單（Best-Effort GraphQL）
      const psnWishRes = await fetchPsnWishlistBestEffort(accessToken);
      if (psnWishRes.ok) {
        let addedPsnWish = 0;
        for (const w of psnWishRes.items) {
          const docId = w.productId
            ? `psn_${w.productId}`
            : w.conceptId
              ? `psn_c_${w.conceptId}`
              : `psn_t_${normalizeGameTitle(w.title).slice(0, 24)}`;
          const existing = wishlistMap.get(docId);
          const rec: WishlistGameRecord = {
            ...(existing || {}),
            id: docId,
            title: w.title,
            normalizedTitle: normalizeGameTitle(w.title),
            platform: 'PS',
            source: existing?.source || 'psn',
            externalIds: {
              ...existing?.externalIds,
              ...(w.conceptId ? { psnConceptId: w.conceptId } : {}),
              ...(w.productId ? { psnProductId: w.productId } : {}),
            },
            imageUrl: w.imageUrl || existing?.imageUrl,
            currentStoreUrl: w.storeUrl,
            ...(typeof w.currentPriceTwd === 'number' ? { currentBestPriceTwd: w.currentPriceTwd } : {}),
            ...(typeof w.regularPriceTwd === 'number' ? { regularPriceTwd: w.regularPriceTwd } : {}),
            ...(typeof w.discountPercent === 'number' ? { currentDiscountPercent: w.discountPercent } : {}),
            addedAt: existing?.addedAt ?? now,
          };
          wishlistMap.set(docId, rec);
          if (typeof w.currentPriceTwd === 'number') psnFreshPriceIds.add(docId);
          if (!existing) addedPsnWish += 1;
        }
        console.log(`[PSN] 願望清單 GraphQL 同步成功：${psnWishRes.items.length} 款（新增 ${addedPsnWish}）`);

        // 只取第一頁（100 款），不滿一頁才代表名單完整，才標記已移除的遊戲
        if (psnWishRes.items.length > 0 && psnWishRes.items.length < 100) {
          const presentIds = new Set(
            psnWishRes.items.map((w) =>
              w.productId
                ? `psn_${w.productId}`
                : w.conceptId
                  ? `psn_c_${w.conceptId}`
                  : `psn_t_${normalizeGameTitle(w.title).slice(0, 24)}`
            )
          );
          const removalChanges = markRemovedFromSource({
            items: Array.from(wishlistMap.values()),
            source: 'psn',
            presentIds,
            now,
          });
          for (const rec of removalChanges) {
            wishlistMap.set(rec.id, rec);
            sourceRemovalUpserts.push(rec);
          }
          if (removalChanges.length > 0) {
            console.log(`[PSN] 願望清單移除／恢復標記變動：${removalChanges.length} 款`);
          }
        }
      } else {
        console.log('[PSN] GraphQL 願望清單目前未回傳（將照常檢查手動加入的 PS5 願望清單）。');
      }
    } catch (err) {
      console.error('[PSN] Token 刷新失敗（可能已過期）：', (err as Error).message);
      psnConfigPatch.psnTokenStatus = 'expired';
      if (canSendPsnAlert) {
        const expiredFlex = buildSystemAlertFlex(
          'PSN 授權憑證已過期',
          'PSN refreshToken 已失效，無法自動同步 PS5 遊戲庫。請前往 PersonalNotify 設定頁重新貼上新的 64 碼 npsso。',
          appBaseUrl
        );
        const alertRes = await sendLineWithQuota({
          uid,
          config,
          type: 'system_alert',
          priority: 'high',
          summary: 'PSN 授權憑證已過期提醒',
          messages: [expiredFlex],
          dryRun,
        });
        if (alertRes.sent) {
          psnConfigPatch.lastPsnAlertAt = now;
        }
      }
    }
  }

  if (!dryRun && newOwnedUpserts.length > 0) {
    await upsertOwnedGamesBatch(uid, newOwnedUpserts);
  }

  // ── 3. 三平台願望清單查價＋統一三層去重 ──
  const allOwnedList = Array.from(ownedMap.values());
  // 已從來源願望清單移除的遊戲停止查價與通知
  const allWishlistList = Array.from(wishlistMap.values()).filter(
    (w) => typeof w.removedFromSourceAt !== 'number'
  );
  const wishlistUpserts: WishlistGameRecord[] = [];
  const dealsToNotify: Array<{ card: DealCardItem; wishlistId: string }> = [];
  const today = todayTwDate();
  const priceFailAlerts: string[] = [];

  const platformLabel: Record<string, string> = { PC: 'Steam', PS: 'PS5', SWITCH: 'Switch', XBOX: 'Xbox' };

  /** 有拿到價格：共用判斷，回傳是否產生特價卡 */
  const handleQuote = (item: WishlistGameRecord, quote: WishlistQuote, fallbackStoreUrl?: string) => {
    const ownership = isGameOwned(
      { title: item.title, platform: item.platform, externalIds: item.externalIds },
      allOwnedList,
      gameRankGames
    );
    const { updated, card } = evaluateWishlistQuote({
      item,
      quote,
      ownership,
      config,
      now,
      today,
      fallbackStoreUrl,
    });
    wishlistUpserts.push(updated);
    if (ownership.owned) {
      console.log(
        `[Dedup] 略過 ${platformLabel[item.platform]}「${updated.title}」(${ownership.reason} -> ${ownership.matchedTitle})`
      );
      return;
    }
    if (card) dealsToNotify.push({ wishlistId: updated.id, card });
  };

  /** 拿不到價格：不沿用舊價格，累計失敗次數 */
  const handleFetchFailure = (item: WishlistGameRecord, why: string) => {
    const { updated, crossedThreshold } = recordPriceFetchFailure(item);
    wishlistUpserts.push(updated);
    console.warn(
      `[查價] ${platformLabel[item.platform]}「${item.title}」查價失敗（${why}，連續 ${updated.priceFetchFailCount} 次）`
    );
    if (crossedThreshold) {
      priceFailAlerts.push(`${platformLabel[item.platform]}「${item.title}」`);
    }
  };

  // 3A. Steam 願望清單查價（ITAD 史低 + Steam Store 備援）
  const steamWishItems = allWishlistList.filter(
    (w) => w.platform === 'PC' && w.externalIds?.steamAppId && !w.muted
  );
  const steamQuotes = await fetchSteamPricesAndLows(
    steamWishItems.map((w) => w.externalIds!.steamAppId!),
    itadApiKey || undefined
  );

  for (const item of steamWishItems) {
    const appid = item.externalIds!.steamAppId!;
    const quote = steamQuotes.get(appid);
    if (!quote) {
      handleFetchFailure(item, 'Steam／ITAD 沒有回傳價格');
      continue;
    }

    let resolvedTitle = item.title;
    if (resolvedTitle.startsWith('Steam App ')) {
      if (quote.title) {
        resolvedTitle = quote.title;
      } else {
        const detail = await fetchSteamStoreAppDetails(appid).catch(() => null);
        if (detail?.title) resolvedTitle = detail.title;
        await new Promise((r) => setTimeout(r, 200));
      }
    }

    const imageUrl = item.imageUrl || quote.imageUrl;
    handleQuote(
      {
        ...item,
        title: resolvedTitle,
        normalizedTitle: normalizeGameTitle(resolvedTitle),
        externalIds: { ...item.externalIds, ...(quote.itadId ? { itadId: quote.itadId } : {}) },
        ...(imageUrl ? { imageUrl } : {}),
      },
      {
        currentPriceTwd: quote.currentPriceTwd,
        regularPriceTwd: quote.regularPriceTwd,
        discountPercent: quote.discountPercent,
        region: 'TW',
        storeUrl: quote.storeUrl,
        priceTrackerUrl: quote.priceTrackerUrl ?? item.priceTrackerUrl ?? null,
        externalHistoricalLow: {
          isHistoricalLow: quote.isHistoricalLow,
          historicalLowPriceTwd: quote.historicalLowPriceTwd ?? null,
        },
      }
    );
  }

  // 3B. PS5 / PSN 願望清單查價（台灣 PS Store）
  const psWishItems = allWishlistList.filter((w) => w.platform === 'PS' && !w.muted);
  // 同時查 3 款（每個查詢之間仍停 300ms），比一款一款查快約 3 倍
  const psStartedAt = Date.now();
  const psQuotes = await mapWithConcurrency(
    psWishItems,
    3,
    (item) => fetchPsStoreTwPrice(item).catch(() => null),
    300
  );
  console.log(
    `[PS Store] 查價 ${psWishItems.length} 款，查到 ${psQuotes.filter(Boolean).length} 款，花 ${Math.round((Date.now() - psStartedAt) / 1000)} 秒`
  );
  for (const [index, item] of psWishItems.entries()) {
    const quote = psQuotes[index];
    const freshFromPsn = psnFreshPriceIds.has(item.id) && typeof item.currentBestPriceTwd === 'number';

    if (!quote && !freshFromPsn) {
      // 不再沿用上次存下的價格，避免把過期的特價當成今天的特價
      handleFetchFailure(item, 'PS Store 沒有回傳價格');
      continue;
    }

    const currentPrice = quote ? quote.currentPriceTwd : item.currentBestPriceTwd!;
    const regularPrice = quote ? (quote.regularPriceTwd ?? currentPrice) : (item.regularPriceTwd ?? currentPrice);
    const discountPercent = quote ? (quote.discountPercent ?? 0) : (item.currentDiscountPercent ?? 0);

    handleQuote(
      {
        ...item,
        externalIds: {
          ...item.externalIds,
          ...(quote?.productId ? { psnProductId: quote.productId } : {}),
        },
      },
      {
        currentPriceTwd: currentPrice,
        regularPriceTwd: regularPrice,
        discountPercent,
        region: 'TW',
        storeUrl: quote?.storeUrl || item.currentStoreUrl || null,
        priceTrackerUrl:
          quote?.priceTrackerUrl ||
          item.priceTrackerUrl ||
          `https://platprices.com/search.php?q=${encodeURIComponent(item.title)}`,
      },
      `https://store.playstation.com/zh-hant-tw/search/${encodeURIComponent(item.title)}`
    );
  }

  // 3C. Switch 願望清單多區比價（TW / JP / HK / US / MX）
  const switchWishItems = allWishlistList.filter((w) => w.platform === 'SWITCH' && !w.muted);
  if (switchWishItems.length === 0) {
    console.log('[Switch] 願望清單沒有 Switch 遊戲，略過比價。');
  }
  if (switchWishItems.length > 0) {
    const fxRates = await fetchTwdFxRates();
    const activeSwitchRegions: SwitchRegion[] =
      config.switchRegions.length > 0 ? config.switchRegions : ['TW', 'JP'];
    const switchResults = await priceSwitchWishlist(switchWishItems, activeSwitchRegions, fxRates);

    {
      const regionCounts = new Map<string, number>();
      let noNsuid = 0;
      for (const r of switchResults.values()) {
        if (r.noNsuid) noNsuid += 1;
        for (const q of r.allRegions) regionCounts.set(q.region, (regionCounts.get(q.region) || 0) + 1);
      }
      console.log(
        `[Switch] 願望清單 ${switchWishItems.length} 款（完全沒有商品編號 ${noNsuid} 款），各區查到價格：` +
          activeSwitchRegions.map((r) => `${r}=${regionCounts.get(r) || 0}`).join('、')
      );
    }

    for (const item of switchWishItems) {
      const res = switchResults.get(item.id);
      if (res) {
        const byRegion = { ...(item.externalIds?.switchNsuidByRegion || {}), ...res.nsuidByRegion };
        const firstKnown = Object.values(byRegion)[0];
        item.externalIds = {
          ...item.externalIds,
          switchNsuidByRegion: byRegion,
          ...(!item.externalIds?.switchNsuid && firstKnown ? { switchNsuid: firstKnown } : {}),
        };
        if (!item.imageUrl && res.imageUrl) item.imageUrl = res.imageUrl;
        item.switchRegionPrices = res.allRegions.map((q) => ({
          region: q.region,
          currentPriceTwd: q.currentPriceTwd,
          regularPriceTwd: q.regularPriceTwd,
          discountPercent: q.discountPercent,
        }));
        item.switchMissingRegions = res.missingRegions;
        if (res.best && res.missingRegions.length > 0) {
          console.log(`[Switch]「${item.title}」查不到：${res.missingRegions.join('、')}`);
        }
      }

      if (!res?.best) {
        handleFetchFailure(item, !res || res.noNsuid ? '找不到 NSUID' : '各區 eShop 都沒有回傳價格');
        continue;
      }

      const best = res.best;
      handleQuote(item, {
        currentPriceTwd: best.currentPriceTwd,
        regularPriceTwd: best.regularPriceTwd,
        discountPercent: best.discountPercent,
        region: best.region,
        storeUrl: best.storeUrl,
        priceTrackerUrl: res.priceTrackerUrl,
        paymentHint: best.paymentHint,
      });
    }
  }

  // 3D. 連續查價失敗提醒（每款只在剛跨過門檻時提醒一次，合併成一則）
  if (priceFailAlerts.length > 0) {
    const listText = priceFailAlerts.slice(0, 10).join('、');
    const more = priceFailAlerts.length > 10 ? ` 等 ${priceFailAlerts.length} 款` : '';
    const failFlex = buildSystemAlertFlex(
      '願望清單查價連續失敗',
      `${listText}${more} 已連續 ${PRICE_FAIL_ALERT_THRESHOLD} 次查不到價格，期間不會發特價通知。請確認商店連結、NSUID 或遊戲是否已下架。`,
      appBaseUrl
    );
    await sendLineWithQuota({
      uid,
      config,
      type: 'system_alert',
      priority: 'normal',
      summary: `願望清單查價連續失敗 ${priceFailAlerts.length} 款`,
      messages: [failFlex],
      dryRun,
    });
  }

  // ── 4. 彙整三平台特價成單一 LINE Flex Carousel 推播（只耗 1 則額度）──
  const sortedDeals = sortDeals(dealsToNotify, config.notifyOnHistoricalLow);

  if (sortedDeals.length > 0) {
    const selected = sortedDeals.slice(0, 10);
    const flexMsg = buildGameDigestFlex(
      selected.map((s) => s.card),
      appBaseUrl
    );
    const summary =
      `今日特價 ${selected.length} 款：` +
      selected
        .map((s) => s.card.title)
        .slice(0, 3)
        .join('、');

    console.log(
      `[run-games] 本次通知清單：${selected
        .map((s) => `${s.card.title}(-${s.card.discountPercent}% NT$${s.card.currentPriceTwd})`)
        .join('、')}`
    );

    const pushRes = await sendLineWithQuota({
      uid,
      config,
      type: 'game_digest',
      priority: 'normal',
      summary,
      messages: [flexMsg],
      dryRun,
    });

    if (pushRes.sent) {
      const notified = new Map(selected.map((s) => [s.wishlistId, s.card]));
      for (const rec of wishlistUpserts) {
        const card = notified.get(rec.id);
        if (card) {
          rec.lastNotifiedPriceTwd = card.currentPriceTwd;
          rec.lastNotifiedDiscountPercent = card.discountPercent;
          rec.lastNotifiedAt = now;
        }
      }
    }
  } else {
    console.log('[run-games] 本次檢查三平台皆無新的達標特價遊戲。');
  }

  // 移除／恢復標記：已在查價流程寫入的（恢復追蹤者）不重複寫，避免舊價格蓋掉新價格
  const quotedIds = new Set(wishlistUpserts.map((w) => w.id));
  wishlistUpserts.push(...sourceRemovalUpserts.filter((w) => !quotedIds.has(w.id)));

  if (!dryRun) {
    if (wishlistUpserts.length > 0) {
      await upsertWishlistGamesBatch(uid, wishlistUpserts);
    }
    await saveNotifyConfigPatch(uid, { ...psnConfigPatch, lastGameSyncAt: now });
  }

  console.log(
    `[run-games] 完成！已更新願望清單 ${wishlistUpserts.length} 筆，達標特價 ${dealsToNotify.length} 筆。`
  );
};

void runWithFailureAlert('run-games', main);
