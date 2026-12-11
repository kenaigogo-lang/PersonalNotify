import { resolveLastNotifiedPriceAfterCheck, shouldNotifyDeal, type OwnershipMatch } from '../../shared/dedup.js';
import type { DealCardItem, PriceHistoryPoint, WishlistGameRecord } from '../../shared/types.js';

/** 連續查價失敗幾次後發一次系統提醒 */
export const PRICE_FAIL_ALERT_THRESHOLD = 3;

export const appendPriceHistory = (
  existing: PriceHistoryPoint[] | undefined,
  date: string,
  priceTwd: number,
  discountPercent: number,
  region = 'TW'
): PriceHistoryPoint[] => {
  const history = Array.isArray(existing) ? [...existing] : [];
  const last = history[history.length - 1];
  if (!last || last.priceTwd !== priceTwd || last.discountPercent !== discountPercent || last.region !== region) {
    history.push({ date, priceTwd, discountPercent, region });
  }
  return history.slice(-60);
};

export interface WishlistQuote {
  currentPriceTwd: number;
  regularPriceTwd: number | null;
  discountPercent: number;
  region: string;
  storeUrl: string | null;
  priceTrackerUrl: string | null;
  paymentHint?: string | null;
  /**
   * 外部來源提供的史低資料（Steam 透過 ITAD）。
   * 沒有時改用「追蹤以來最低價」判斷，且不會覆寫紀錄上的 historicalLowPriceTwd。
   */
  externalHistoricalLow?: { isHistoricalLow: boolean; historicalLowPriceTwd: number | null } | null;
}

export interface WishlistEvalResult {
  updated: WishlistGameRecord;
  card: DealCardItem | null;
}

/**
 * 三平台共用的單款願望清單判斷：
 * 更新價格、價格紀錄、追蹤以來最低價與「這一波特價」狀態，再決定是否產生特價卡片。
 * 已擁有／玩過的遊戲照樣更新價格，但不產生卡片。
 */
export const evaluateWishlistQuote = (params: {
  item: WishlistGameRecord;
  quote: WishlistQuote;
  ownership: OwnershipMatch;
  config: { defaultMinDiscount: number };
  now: number;
  today: string;
  /** 卡片沒有商店連結時的備援 */
  fallbackStoreUrl?: string;
}): WishlistEvalResult => {
  const { item, quote, ownership, config, now, today } = params;

  const prevLowest =
    typeof item.lowestSeenPriceTwd === 'number' && item.lowestSeenPriceTwd > 0 ? item.lowestSeenPriceTwd : null;
  const nextLowest = prevLowest === null ? quote.currentPriceTwd : Math.min(prevLowest, quote.currentPriceTwd);

  const external = quote.externalHistoricalLow;
  const isHistoricalLow = external
    ? external.isHistoricalLow
    : quote.discountPercent > 0 && prevLowest !== null && quote.currentPriceTwd <= prevLowest;
  const historicalLowPriceTwd = external
    ? (external.historicalLowPriceTwd ?? item.historicalLowPriceTwd ?? null)
    : (item.historicalLowPriceTwd ?? null);

  const lastNotifiedPriceTwd = resolveLastNotifiedPriceAfterCheck({
    lastNotifiedPriceTwd: item.lastNotifiedPriceTwd,
    lastNotifiedDiscountPercent: item.lastNotifiedDiscountPercent,
    currentPriceTwd: quote.currentPriceTwd,
    discountPercent: quote.discountPercent,
  });

  const updated: WishlistGameRecord = {
    ...item,
    currentBestPriceTwd: quote.currentPriceTwd,
    regularPriceTwd: quote.regularPriceTwd,
    currentDiscountPercent: quote.discountPercent,
    currentBestRegion: quote.region,
    currentStoreUrl: quote.storeUrl,
    isHistoricalLow,
    historicalLowPriceTwd,
    lowestSeenPriceTwd: nextLowest,
    priceHistory: appendPriceHistory(
      item.priceHistory,
      today,
      quote.currentPriceTwd,
      quote.discountPercent,
      quote.region
    ),
    priceTrackerUrl: quote.priceTrackerUrl,
    lastNotifiedPriceTwd,
    ...(lastNotifiedPriceTwd === null ? { lastNotifiedDiscountPercent: null } : {}),
    priceFetchFailCount: 0,
    lastCheckedAt: now,
  };

  if (ownership.owned) return { updated, card: null };

  const notify = shouldNotifyDeal({
    currentPriceTwd: quote.currentPriceTwd,
    discountPercent: quote.discountPercent,
    targetPriceTwd: updated.targetPriceTwd,
    minDiscountPercent: updated.minDiscountPercent,
    defaultMinDiscount: config.defaultMinDiscount,
    lastNotifiedPriceTwd,
    muted: updated.muted,
  });
  if (!notify) return { updated, card: null };

  const card: DealCardItem = {
    id: updated.id,
    title: updated.title,
    platform: updated.platform,
    imageUrl: updated.imageUrl,
    currentPriceTwd: quote.currentPriceTwd,
    regularPriceTwd: quote.regularPriceTwd,
    discountPercent: quote.discountPercent,
    isHistoricalLow,
    historicalLowPriceTwd: external ? historicalLowPriceTwd : nextLowest,
    region: quote.region,
    ...(quote.paymentHint ? { paymentHint: quote.paymentHint } : {}),
    storeUrl: quote.storeUrl || params.fallbackStoreUrl || '',
    priceTrackerUrl: quote.priceTrackerUrl,
  };
  return { updated, card };
};

/** 曾經查到過價格（從沒查到過的多半是尚未開賣，不算異常） */
export const hasKnownPrice = (item: Pick<WishlistGameRecord, 'currentBestPriceTwd'>): boolean =>
  typeof item.currentBestPriceTwd === 'number';

/**
 * 查價失敗：保留舊價格不動，只累計失敗次數。
 * 曾經查到過價格的遊戲剛好跨過門檻時回傳 crossedThreshold，以便提醒一次；
 * 從沒查到過價格的（通常是尚未開賣）只累計，不提醒。
 */
export const recordPriceFetchFailure = (
  item: WishlistGameRecord
): { updated: WishlistGameRecord; crossedThreshold: boolean } => {
  const prev = typeof item.priceFetchFailCount === 'number' ? item.priceFetchFailCount : 0;
  const next = prev + 1;
  return {
    updated: { ...item, priceFetchFailCount: next },
    crossedThreshold:
      hasKnownPrice(item) && prev < PRICE_FAIL_ALERT_THRESHOLD && next >= PRICE_FAIL_ALERT_THRESHOLD,
  };
};

/** 特價卡排序：設定開啟時史低優先，其次折扣大者優先 */
export const sortDeals = <T extends { card: DealCardItem }>(deals: T[], historicalLowFirst: boolean): T[] =>
  [...deals].sort((a, b) => {
    if (historicalLowFirst && a.card.isHistoricalLow !== b.card.isHistoricalLow) {
      return a.card.isHistoricalLow ? -1 : 1;
    }
    return b.card.discountPercent - a.card.discountPercent;
  });

/**
 * 依來源願望清單的完整名單，標記已被移除（或重新加回）的項目。
 * 只處理該來源同步進來的項目（手動加入的不動）。回傳有變動的紀錄。
 */
export const markRemovedFromSource = (params: {
  items: WishlistGameRecord[];
  source: 'steam' | 'psn';
  presentIds: Set<string>;
  now: number;
}): WishlistGameRecord[] => {
  const changed: WishlistGameRecord[] = [];
  for (const item of params.items) {
    if (item.source !== params.source) continue;
    const present = params.presentIds.has(item.id);
    const marked = typeof item.removedFromSourceAt === 'number';
    if (!present && !marked) {
      changed.push({ ...item, removedFromSourceAt: params.now });
    } else if (present && marked) {
      changed.push({ ...item, removedFromSourceAt: null });
    }
  }
  return changed;
};
