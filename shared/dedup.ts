import type { ExternalGameIds, GamePlatform, GameRankRecord, OwnedGameRecord } from './types.js';

const ROMAN_MAP: Record<string, string> = {
  x: '10',
  ix: '9',
  viii: '8',
  vii: '7',
  vi: '6',
  v: '5',
  iv: '4',
  iii: '3',
  ii: '2',
};

const EDITION_SUFFIXES = [
  'game of the year edition',
  'goty edition',
  'goty',
  'definitive edition',
  'complete edition',
  'deluxe edition',
  'digital deluxe edition',
  'digital deluxe',
  'ultimate edition',
  'collectors edition',
  "collector's edition",
  'standard edition',
  'special edition',
  'anniversary edition',
  'directors cut',
  "director's cut",
  'ps5 version',
  'ps4 version',
  'ps5 & ps4',
  'ps4 & ps5',
  'ps5',
  'ps4',
  'nintendo switch edition',
  'nintendo switch',
  'switch',
  'pc edition',
  '決定版',
  '完全版',
  '豪華版',
  '數位豪華版',
  '終極版',
  '年度版',
  '典藏版',
  '中文版',
  '日文版',
  '數位版',
  '一般版',
];

/**
 * 將遊戲名稱正規化，解決跨平台常見的標點、版本副標、羅馬數字差異。
 * 例如 "FINAL FANTASY VII (PS5)" 與 "Final Fantasy 7" 會正規化為相同鍵值。
 * 重製版（Remake／Remastered／重製版）視為不同遊戲，保留在鍵值中，避免玩過原版就擋掉重製版。
 */
export const normalizeGameTitle = (rawTitle: string): string => {
  if (!rawTitle) return '';
  let s = rawTitle
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[™®©]/g, ' ')
    .replace(/[（(][^）)]*(ps5|ps4|switch|pc|steam|中文版|日文版|豪華版|決定版|edition)[^）)]*[）)]/gi, ' ')
    .replace(/[：:·・\-–—_\/\\|!?'"`,.~+[\](){}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 反覆剝除尾端常見版本副標
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of EDITION_SUFFIXES) {
      const pattern = new RegExp(`(?:^|\\s)${suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
      if (pattern.test(s) && s.length > suffix.length + 1) {
        s = s.replace(pattern, '').trim();
        changed = true;
      }
    }
  }

  // 將獨立的羅馬數字轉成阿拉伯數字（不含單獨的 i，避免誤改英文字）
  s = s.replace(/\b(viii|vii|vi|iv|iii|ii|ix|x|v)\b/g, (match) => ROMAN_MAP[match] ?? match);

  // 移除空白方便中英混合比對
  return s.replace(/\s+/g, '');
};

export interface OwnershipCandidate {
  title: string;
  platform?: GamePlatform;
  externalIds?: ExternalGameIds;
}

export interface OwnershipMatch {
  owned: boolean;
  reason?: 'platform_id' | 'igdb_id' | 'owned_title' | 'gamerank_played';
  matchedTitle?: string;
  matchedSource?: string;
}

/**
 * 三層跨平台去重比對：
 * 1. 平台專屬 ID（Steam AppID / PSN Title ID / Switch NSUID）
 * 2. IGDB ID 跨平台對齊
 * 3. 正規化遊戲名稱比對（同時檢查 notify_owned 與 GameRank 已玩紀錄 backups）
 */
const allSwitchNsuids = (ids: ExternalGameIds): string[] =>
  [ids.switchNsuid, ...Object.values(ids.switchNsuidByRegion || {}), ...(ids.switchExtraNsuids || [])].filter(
    (v): v is string => typeof v === 'string' && v.length > 0
  );

export const isGameOwned = (
  candidate: OwnershipCandidate,
  ownedGames: OwnedGameRecord[],
  gameRankGames: GameRankRecord[]
): OwnershipMatch => {
  const cIds = candidate.externalIds;

  // 第一層：平台專屬 ID
  if (cIds) {
    for (const owned of ownedGames) {
      const oIds = owned.externalIds;
      if (!oIds) continue;
      if (cIds.steamAppId && oIds.steamAppId && cIds.steamAppId === oIds.steamAppId) {
        return { owned: true, reason: 'platform_id', matchedTitle: owned.title, matchedSource: owned.source };
      }
      if (cIds.psnTitleId && oIds.psnTitleId && cIds.psnTitleId === oIds.psnTitleId) {
        return { owned: true, reason: 'platform_id', matchedTitle: owned.title, matchedSource: owned.source };
      }
      if (cIds.psnConceptId && oIds.psnConceptId && cIds.psnConceptId === oIds.psnConceptId) {
        return { owned: true, reason: 'platform_id', matchedTitle: owned.title, matchedSource: owned.source };
      }
      if (cIds.psnProductId && oIds.psnProductId && cIds.psnProductId === oIds.psnProductId) {
        return { owned: true, reason: 'platform_id', matchedTitle: owned.title, matchedSource: owned.source };
      }
      // Switch 各區（日本／台港／美墨）編號不同，任一組相同就算同一款
      const oSwitch = allSwitchNsuids(oIds);
      if (allSwitchNsuids(cIds).some((id) => oSwitch.includes(id))) {
        return { owned: true, reason: 'platform_id', matchedTitle: owned.title, matchedSource: owned.source };
      }
    }
  }

  // 第二層：IGDB ID 跨平台比對
  if (cIds?.igdbId) {
    for (const owned of ownedGames) {
      if (owned.externalIds?.igdbId && owned.externalIds.igdbId === cIds.igdbId) {
        return { owned: true, reason: 'igdb_id', matchedTitle: owned.title, matchedSource: owned.source };
      }
    }
  }

  // 第三層：正規化名稱比對（Owned 庫＋GameRank 已玩紀錄）
  const targetNorm = normalizeGameTitle(candidate.title);
  if (!targetNorm) return { owned: false };

  for (const owned of ownedGames) {
    // 一律重新正規化，避免舊版規則存下的 normalizedTitle 造成誤判
    const ownedNorm = normalizeGameTitle(owned.title) || owned.normalizedTitle;
    if (ownedNorm && ownedNorm === targetNorm) {
      return { owned: true, reason: 'owned_title', matchedTitle: owned.title, matchedSource: owned.source };
    }
  }

  for (const played of gameRankGames) {
    const playedNorm = normalizeGameTitle(played.title);
    if (playedNorm && playedNorm === targetNorm) {
      return { owned: true, reason: 'gamerank_played', matchedTitle: played.title, matchedSource: 'gamerank' };
    }
  }

  return { owned: false };
};

/** 判斷特價是否值得推播（達標，且這一波特價還沒通知過） */
export const shouldNotifyDeal = (params: {
  currentPriceTwd: number;
  discountPercent: number;
  targetPriceTwd?: number | null;
  minDiscountPercent?: number | null;
  defaultMinDiscount: number;
  lastNotifiedPriceTwd?: number | null;
  muted?: boolean;
}): boolean => {
  if (params.muted) return false;
  if (params.currentPriceTwd <= 0 && params.discountPercent < 100) return false;

  // 同一波特價只通知一次：通知後紀錄會保留到特價結束（見 resolveLastNotifiedPriceAfterCheck）
  if (typeof params.lastNotifiedPriceTwd === 'number') return false;

  const hitTargetPrice =
    typeof params.targetPriceTwd === 'number' &&
    params.targetPriceTwd > 0 &&
    params.currentPriceTwd <= params.targetPriceTwd;

  // 史低不再單獨觸發，必須同樣達到折扣門檻（史低只影響排序與 🔥 標示）
  return hitTargetPrice || params.discountPercent >= resolveMinDiscount(params);
};

/** 單款設定的折扣門檻優先，否則用全域預設 */
export const resolveMinDiscount = (params: {
  minDiscountPercent?: number | null;
  defaultMinDiscount: number;
}): number =>
  typeof params.minDiscountPercent === 'number' && params.minDiscountPercent > 0
    ? params.minDiscountPercent
    : params.defaultMinDiscount;

/**
 * 計算查價後的 lastNotifiedPriceTwd 狀態（判斷「這一波特價」是否結束）：
 * - 現在沒有折扣，且上次是在折扣中通知的 → 特價已結束，清空，下一波特價可以再通知一次；
 * - 現在沒有折扣，且價格和上次通知時不同（例如原價永久調整）→ 清空；
 * - 其他情況保留，同一波特價期間不再重複通知，即使價格再往下降。
 * 舊資料沒有 lastNotifiedDiscountPercent 時，只看價格是否不同。
 */
export const resolveLastNotifiedPriceAfterCheck = (params: {
  lastNotifiedPriceTwd?: number | null;
  lastNotifiedDiscountPercent?: number | null;
  currentPriceTwd: number;
  discountPercent: number;
}): number | null => {
  const prev = typeof params.lastNotifiedPriceTwd === 'number' ? params.lastNotifiedPriceTwd : null;
  if (prev === null) return null;
  if (params.discountPercent > 0) return prev;
  const notifiedDuringSale =
    typeof params.lastNotifiedDiscountPercent === 'number' && params.lastNotifiedDiscountPercent > 0;
  if (notifiedDuringSale || params.currentPriceTwd !== prev) return null;
  return prev;
};
