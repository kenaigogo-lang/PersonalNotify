import { diffEventFields, findMatchingEvent, mergeEventUpdate, selectPendingNewEvents } from '../shared/event-merge.js';
import { buildEventDedupKey, isNorthernTaiwanLocation } from '../shared/events.js';
import { buildEventsNewFlex } from '../shared/line-flex.js';
import type { TrackedEvent } from '../shared/types.js';
import {
  loadNotifyConfig,
  loadSeenArticles,
  loadTrackedArtists,
  loadTrackedEvents,
  saveNotifyConfigPatch,
  patchTrackedEvent,
  saveSeenArticles,
  upsertTrackedEvent,
} from './lib/firestore.js';
import { filterAndExtractNorthernEvents, GeminiUnavailableError } from './lib/gemini.js';
import { sendLineWithQuota } from './lib/line-push.js';
import { runWithFailureAlert } from './lib/run-guard.js';
import { collectArtistCandidates, fetchExpoLineupCandidates, type CandidateArticle } from './sources/concerts.js';

const main = async () => {
  const uid = process.env.TARGET_FIREBASE_UID;
  if (!uid) throw new Error('缺少環境變數 TARGET_FIREBASE_UID');

  const geminiApiKey = process.env.GEMINI_API_KEY || '';
  if (!geminiApiKey) throw new Error('缺少環境變數 GEMINI_API_KEY（無法進行北部活動語意過濾）');

  const dryRun = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
  const appBaseUrl = process.env.APP_BASE_URL || undefined;

  console.log(`[run-events] 開始掃描台灣北部藝人活動 (dryRun=${dryRun})`);

  const [config, artists, existingEvents, seenArticles] = await Promise.all([
    loadNotifyConfig(uid),
    loadTrackedArtists(uid),
    loadTrackedEvents(uid),
    loadSeenArticles(uid),
  ]);
  let skippedSeen = 0;

  const activeArtists = artists
    .filter((a) => a.enabled)
    // 暫時測試用（不合併）：試跑時把簡介寫 AV 女優的人當成偶像類別
    .map((a) => (dryRun && /AV\s*女優/.test(a.description || '') ? { ...a, category: 'idol' as const } : a));
  if (activeArtists.length === 0) {
    console.log('[run-events] 目前沒有啟用中的追蹤藝人，結束排程。');
    return;
  }

  const nowMs = Date.now();
  // 既有活動＋本輪新增，比對時一起看，避免同一場活動在同一輪被不同報導重複加入
  const knownEvents: TrackedEvent[] = [...existingEvents];
  const newlyDetected: TrackedEvent[] = [];
  // 本輪被新報導補上資訊的既有活動（id → 合併後的活動）
  const updatedExisting = new Map<string, TrackedEvent>();
  // 上次推播失敗、還沒通知到你的活動，這輪一起補送
  const pendingResend = selectPendingNewEvents(existingEvents, nowMs);
  if (pendingResend.length > 0) {
    console.log(`[run-events] 有 ${pendingResend.length} 筆先前未成功通知的活動，本輪補送`);
  }
  // 統計：有新文章要審查的藝人數、其中 Gemini 完全呼叫不到的數量、整體出錯的藝人數
  let geminiAttempts = 0;
  let geminiUnavailable = 0;
  let lastGeminiError = '';
  let artistFailures = 0;

  // 偶像類別：每輪搜一次紅人展／成人展名單新聞，讀全文找出提到誰（標題沒寫她名字也抓得到）
  const idolArtists = activeArtists.filter((a) => a.category === 'idol');
  let expoByArtist = new Map<string, CandidateArticle[]>();
  if (idolArtists.length > 0) {
    try {
      const expo = await fetchExpoLineupCandidates(idolArtists);
      expoByArtist = expo.byArtist;
      console.log(
        `[run-events] 展覽名單搜尋：新聞 ${expo.stats.rssItems} 則（Bing ${expo.stats.bingItems}，30 天內 ${expo.stats.recentBingItems}；Google ${expo.stats.googleItems}），讀全文 ${expo.stats.articlesRead} 篇（失敗 ${expo.stats.articleFailures}），提到追蹤偶像 ${expo.stats.mentions} 次`
      );
    } catch (err) {
      console.warn('[run-events] 展覽名單搜尋失敗，略過：', err);
    }
  }

  for (const artist of activeArtists) {
    try {
      const own = await collectArtistCandidates(artist);
      const expoExtra = (expoByArtist.get(artist.id) || []).filter((c) => !own.some((o) => o.url === c.url));
      const candidates = [...own, ...expoExtra];
      const freshCandidates = candidates.filter((c) => !seenArticles.has(c.hash));
      // 還留在來源上的舊文章刷新時間，30 天內不會再送 Gemini
      for (const c of candidates) {
        if (seenArticles.has(c.hash)) {
          seenArticles.set(c.hash, nowMs);
          skippedSeen++;
        }
      }

      console.log(
        `[run-events] ${artist.name}: 蒐集 ${candidates.length} 筆${expoExtra.length > 0 ? `（含展覽名單 ${expoExtra.length} 筆）` : ''}，未審查新文章 ${freshCandidates.length} 筆`
      );

      if (freshCandidates.length === 0) continue;

      geminiAttempts++;
      let extracted;
      try {
        extracted = await filterAndExtractNorthernEvents(artist, freshCandidates, geminiApiKey);
      } catch (err) {
        if (err instanceof GeminiUnavailableError) {
          geminiUnavailable++;
          lastGeminiError = err.message;
        }
        throw err;
      }

      // 標記已審查過，避免下次排程重複送給 Gemini
      for (const c of freshCandidates) {
        seenArticles.set(c.hash, nowMs);
      }

      for (const item of extracted) {
        const src = freshCandidates[item.candidateIndex];
        if (!src) continue;

        // 第二道防線：程式碼端再次確認地點屬於台灣北部（或尚未公布縣市之台灣場）
        if (!isNorthernTaiwanLocation(item.city, item.venue)) {
          console.log(`[run-events] 略過非北部活動：${artist.name} - ${item.title} (${item.city})`);
          continue;
        }

        const eventId = buildEventDedupKey(artist.id, item.title, item.eventDate);
        const match = findMatchingEvent(knownEvents, {
          artistId: artist.id,
          title: item.title,
          eventDate: item.eventDate,
          venue: item.venue,
          sourceUrl: src.url,
          legacyId: eventId,
        });

        if (match) {
          // 已知活動：不重複通知，但把新報導多寫出來的開賣時間、場地、日期補進去
          const { event: merged, changes } = mergeEventUpdate(match, item, nowMs);
          if (changes.length > 0) {
            console.log(`[run-events] 更新既有活動 ${artist.name}「${match.title}」：${changes.join('；')}`);
            const idx = knownEvents.indexOf(match);
            if (idx >= 0) knownEvents[idx] = merged;
            const newIdx = newlyDetected.indexOf(match);
            if (newIdx >= 0) {
              newlyDetected[newIdx] = merged;
            } else {
              updatedExisting.set(merged.id, merged);
            }
          }
          continue;
        }

        const tracked: TrackedEvent = {
          id: eventId,
          artistId: artist.id,
          artistName: artist.name,
          title: item.title,
          eventType: item.eventType,
          city: item.city,
          venue: item.venue,
          eventDate: item.eventDate,
          ticketSaleTime: item.ticketSaleTime,
          ticketPlatform: item.ticketPlatform,
          sourceUrl: src.url,
          summary: item.summary,
          notifiedNew: false,
          notifiedBefore1d: false,
          notifiedBefore1h: false,
          detectedAt: Date.now(),
        };

        knownEvents.push(tracked);
        newlyDetected.push(tracked);
      }

      // 稍微間隔避免 Gemini RPM 限流
      await new Promise((r) => setTimeout(r, 800));
    } catch (err) {
      artistFailures++;
      console.error(`[run-events] 處理藝人 ${artist.name} 失敗：`, err);
    }
  }

  // 補送的活動若本輪剛被更新過，用更新後的版本
  const resend = pendingResend.map((e) => updatedExisting.get(e.id) || e);
  const toNotify = [...newlyDetected, ...resend];
  // 一則 Flex 最多 10 張，超過的留到下一輪（仍是未通知狀態，下次會再補送）
  const included = toNotify.slice(0, 10);
  const toSave = new Map<string, TrackedEvent>();
  for (const ev of newlyDetected) toSave.set(ev.id, ev);
  for (const ev of updatedExisting.values()) toSave.set(ev.id, ev);

  if (included.length > 0) {
    const flexMsg = buildEventsNewFlex(included, appBaseUrl);
    const resendCount = included.filter((e) => resend.includes(e)).length;
    const summary =
      `台灣北部新活動 ${included.length} 筆${resendCount > 0 ? `（含補送 ${resendCount} 筆）` : ''}：` +
      included
        .slice(0, 3)
        .map((e) => `${e.artistName}「${e.title}」`)
        .join('、');

    const pushRes = await sendLineWithQuota({
      uid,
      config,
      type: 'event_new',
      priority: 'high',
      summary,
      messages: [flexMsg],
      dryRun,
    });

    if (pushRes.sent) {
      for (const ev of included) {
        const marked = { ...ev, notifiedNew: true };
        toSave.set(marked.id, marked);
      }
    }
    if (toNotify.length > included.length) {
      console.log(`[run-events] 還有 ${toNotify.length - included.length} 筆活動留到下一輪通知`);
    }
  } else {
    console.log('[run-events] 本次未偵測到新的台灣北部活動。');
  }

  // 一筆寫入失敗不影響其他筆，也不影響下面儲存已審查文章（否則下一輪會重複通知同一批活動）
  const saveFailures: string[] = [];
  if (!dryRun) {
    const originals = new Map(existingEvents.map((e) => [e.id, e]));
    for (const ev of toSave.values()) {
      const original = originals.get(ev.id);
      try {
        if (original) {
          // 既有活動只寫變動的欄位
          await patchTrackedEvent(uid, ev.id, diffEventFields(original, ev));
        } else {
          await upsertTrackedEvent(uid, ev);
        }
      } catch (err) {
        saveFailures.push(`${ev.artistName}「${ev.title}」`);
        console.error(`[run-events] 儲存活動失敗：${ev.artistName}「${ev.title}」`, err);
      }
    }
  }
  if (updatedExisting.size > 0) {
    console.log(`[run-events] 本輪更新 ${updatedExisting.size} 筆既有活動的資訊`);
  }

  console.log(`[run-events] 本輪略過已審查過的文章 ${skippedSeen} 篇（不送 Gemini）`);
  if (!dryRun) {
    const keptCount = await saveSeenArticles(uid, seenArticles, nowMs);
    console.log(`[run-events] 已審查文章紀錄保留 ${keptCount} 筆（30 天內看過的）`);
    await saveNotifyConfigPatch(uid, { lastEventSyncAt: Date.now() });
  }

  console.log(`[run-events] 完成！本次新增 ${newlyDetected.length} 筆、補送 ${pendingResend.length} 筆候選、更新 ${updatedExisting.size} 筆台灣北部活動。`);

  // 以前每位藝人的錯誤都被吞掉，Actions 永遠顯示成功；現在整體失敗時讓排程失敗並發 LINE 警示
  if (saveFailures.length > 0) {
    throw new Error(`有 ${saveFailures.length} 筆活動存不進資料庫：${saveFailures.slice(0, 3).join('、')}`);
  }
  if (geminiAttempts > 0 && geminiUnavailable === geminiAttempts) {
    throw new Error(`Gemini 全部呼叫失敗（${geminiUnavailable} 位藝人都沒審查到）：${lastGeminiError}`);
  }
  if (artistFailures === activeArtists.length) {
    throw new Error(`所有藝人（${artistFailures} 位）都處理失敗，請看 Actions 紀錄`);
  }
};

void runWithFailureAlert('run-events', main);
