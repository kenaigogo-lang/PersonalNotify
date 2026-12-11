import type { TrackedEvent } from './types.js';

/**
 * 活動比對、合併更新與補送挑選（步驟 3：活動不漏發）。
 *
 * 舊做法：活動 ID ＝ 藝人＋「Gemini 每次產生的標題」＋日期的雜湊，ID 或網址已存在就整筆略過。
 * 問題：同一場活動換個標題寫法就被當成新的（重複通知）；後來的報導寫出開賣時間也補不進去（漏提醒）。
 * 新做法：以「藝人＋日期＋場地」為主比對既有活動（仍相容舊 ID 與網址），比對到就合併更新欄位。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 取出第一個 YYYY-MM-DD（接受 / 或 . 分隔、日期區間取第一天），抓不到回空字串 */
export const normalizeEventDate = (raw?: string): string => {
  const m = String(raw || '').match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (!m) return '';
  const [, y, mo, d] = m;
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
};

const normalizeText = (raw?: string): string =>
  String(raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/臺/g, '台')
    .replace(/[\s\p{P}\p{S}]+/gu, '');

/** 場地相容：正規化後相同，或其中一個包含另一個（例如「台北小巨蛋」與「台北小巨蛋 主場館」） */
export const venuesCompatible = (a?: string, b?: string): boolean => {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (x.length < 2 || y.length < 2) return false;
  return x === y || x.includes(y) || y.includes(x);
};

const bigrams = (s: string): string[] => {
  if (s.length < 2) return s ? [s] : [];
  const out: string[] = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
};

/** 標題相似度（字元二元組 Dice 係數，0～1） */
export const titleSimilarity = (a?: string, b?: string): number => {
  const x = bigrams(normalizeText(a));
  const y = bigrams(normalizeText(b));
  if (x.length === 0 || y.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const g of x) counts.set(g, (counts.get(g) || 0) + 1);
  let overlap = 0;
  for (const g of y) {
    const c = counts.get(g) || 0;
    if (c > 0) {
      overlap++;
      counts.set(g, c - 1);
    }
  }
  return (2 * overlap) / (x.length + y.length);
};

export interface EventCandidate {
  artistId: string;
  title: string;
  eventDate?: string;
  venue?: string;
  sourceUrl?: string;
  /** 舊版 buildEventDedupKey 算出的 ID，用來相容既有資料 */
  legacyId?: string;
}

/** 判斷候選活動是否就是某筆既有活動 */
export const isSameEvent = (existing: TrackedEvent, c: EventCandidate): boolean => {
  if (existing.artistId !== c.artistId) return false;
  if (c.legacyId && existing.id === c.legacyId) return true;
  if (c.sourceUrl && existing.sourceUrl === c.sourceUrl) return true;

  const d1 = normalizeEventDate(existing.eventDate);
  const d2 = normalizeEventDate(c.eventDate);
  const bothVenues = Boolean(normalizeText(existing.venue)) && Boolean(normalizeText(c.venue));
  const venueOk = venuesCompatible(existing.venue, c.venue);
  const sim = titleSimilarity(existing.title, c.title);

  if (d1 && d2) {
    if (d1 === d2) {
      // 同藝人同一天：除非兩邊都寫了場地且明顯不同，否則視為同一場
      return !bothVenues || venueOk;
    }
    // 多日場次（相差 3 天內、同場地、標題相近）視為同一檔活動
    const gap = Math.abs(Date.parse(d1) - Date.parse(d2));
    return gap <= 3 * DAY_MS && venueOk && sim >= 0.5;
  }

  // 至少一邊沒有日期：靠場地＋標題，或標題高度相似
  if (venueOk && sim >= 0.3) return true;
  return sim >= 0.6;
};

export const findMatchingEvent = (events: TrackedEvent[], c: EventCandidate): TrackedEvent | undefined =>
  events.find((e) => isSameEvent(e, c));

export interface EventUpdateFields {
  city?: string;
  venue?: string;
  eventDate?: string;
  ticketSaleTime?: string;
  ticketPlatform?: string;
}

export interface MergeResult {
  event: TrackedEvent;
  changes: string[];
}

const SALE_TIME_CHANGE_MS = 10 * 60 * 1000;

/**
 * 把新報導的資訊合併進既有活動：
 * - 空白的場地、日期、售票平台補上；城市從「待公布」補成實際城市。
 * - 開賣時間：原本沒有就補上；已有但新報導給了不同的未來時間（例如延期、加開）就更新，並重設兩個提醒旗標。
 * - 只接受未來的開賣時間，避免舊新聞把已過的時間寫回來。
 */
export const mergeEventUpdate = (existing: TrackedEvent, inc: EventUpdateFields, nowMs = Date.now()): MergeResult => {
  const next: TrackedEvent = { ...existing };
  const changes: string[] = [];

  const venue = inc.venue?.trim();
  if (venue && !existing.venue?.trim()) {
    next.venue = venue;
    changes.push(`場地：${venue}`);
  }

  const eventDate = inc.eventDate?.trim();
  if (eventDate && !existing.eventDate?.trim()) {
    next.eventDate = eventDate;
    changes.push(`日期：${eventDate}`);
  }

  const platform = inc.ticketPlatform?.trim();
  if (platform && !existing.ticketPlatform?.trim()) {
    next.ticketPlatform = platform;
    changes.push(`售票：${platform}`);
  }

  const city = inc.city?.trim();
  if (city && /待公布/.test(existing.city || '') && !/待公布/.test(city)) {
    next.city = city;
    changes.push(`城市：${city}`);
  }

  const incSale = inc.ticketSaleTime?.trim();
  const incSaleMs = incSale ? Date.parse(incSale) : NaN;
  if (incSale && Number.isFinite(incSaleMs) && incSaleMs > nowMs) {
    const oldMs = existing.ticketSaleTime ? Date.parse(existing.ticketSaleTime) : NaN;
    if (!Number.isFinite(oldMs)) {
      next.ticketSaleTime = incSale;
      next.notifiedBefore1d = false;
      next.notifiedBefore1h = false;
      changes.push(`開賣時間：${incSale}`);
    } else if (Math.abs(oldMs - incSaleMs) >= SALE_TIME_CHANGE_MS) {
      next.ticketSaleTime = incSale;
      next.notifiedBefore1d = false;
      next.notifiedBefore1h = false;
      changes.push(`開賣時間改為：${incSale}（提醒重設）`);
    }
  }

  return { event: changes.length > 0 ? next : existing, changes };
};

const todayTaipei = (nowMs: number): string => new Date(nowMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * 挑出「上次推播失敗、還沒通知過」且仍有意義的活動，放進這輪一起補送：
 * 未關閉、活動日期還沒過；沒有日期的只補送偵測後 30 天內的。
 */
export const selectPendingNewEvents = (events: TrackedEvent[], nowMs = Date.now(), maxAgeDays = 30): TrackedEvent[] => {
  const today = todayTaipei(nowMs);
  return events
    .filter((e) => !e.notifiedNew && !e.dismissed)
    .filter((e) => {
      const d = normalizeEventDate(e.eventDate);
      if (d) return d >= today;
      return nowMs - (e.detectedAt || 0) <= maxAgeDays * DAY_MS;
    })
    .sort((a, b) => (a.detectedAt || 0) - (b.detectedAt || 0));
};

/** 列出兩個版本之間有變動的欄位（寫回資料庫時只寫這些） */
export const diffEventFields = (before: TrackedEvent, after: TrackedEvent): Partial<TrackedEvent> => {
  const patch: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof TrackedEvent>;
  for (const k of keys) {
    if (k === 'id') continue;
    if (after[k] !== before[k] && after[k] !== undefined) patch[k] = after[k];
  }
  return patch as Partial<TrackedEvent>;
};
