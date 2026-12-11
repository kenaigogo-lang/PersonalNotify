import { normalizeGameTitle } from '../../shared/dedup.js';
import {
  SWITCH_REGIONS,
  type ExternalGameIds,
  type SwitchRegion,
  type WishlistGameRecord,
} from '../../shared/types.js';
import { convertToTwd, type FxRatesFromTwd } from './fx.js';

export interface SwitchRegionQuote {
  region: SwitchRegion;
  currency: string;
  regularRaw: number;
  currentRaw: number;
  regularPriceTwd: number;
  currentPriceTwd: number;
  discountPercent: number;
  paymentHint: string;
  storeUrl: string;
}

export interface SwitchItemPriceResult {
  /** 換算台幣最便宜的一區；全部查不到時為 null */
  best: SwitchRegionQuote | null;
  /** 查到價格的各區，由便宜到貴 */
  allRegions: SwitchRegionQuote[];
  /** 這次確認可用的各區商品編號 */
  nsuidByRegion: Partial<Record<SwitchRegion, string>>;
  /** 有勾選但查不到價格的區域 */
  missingRegions: SwitchRegion[];
  /** 是否完全沒有任何商品編號可查 */
  noNsuid: boolean;
  imageUrl?: string;
  priceTrackerUrl: string;
}

interface NintendoPriceItem {
  title_id?: number | string;
  sales_status?: string;
  regular_price?: {
    raw_value?: string;
    currency?: string;
  };
  discount_price?: {
    raw_value?: string;
    currency?: string;
  };
}

const buildEshopUrl = (region: SwitchRegion, nsuid: string): string => {
  if (region === 'JP') return `https://store-jp.nintendo.com/item/software/D${nsuid}`;
  if (region === 'TW') return `https://ec.nintendo.com/TW/zh/titles/${nsuid}`;
  if (region === 'HK') return `https://ec.nintendo.com/HK/zh/titles/${nsuid}`;
  if (region === 'US') return `https://www.nintendo.com/us/search/#q=${nsuid}`;
  return `https://www.nintendo.com/es-mx/search/#q=${nsuid}`;
};

const BASE_GAME_NSUID = /^70010\d{9}$/;

/** 透過任天堂官方日本搜尋 JSON 嘗試以遊戲名自動查找 14 碼 NSUID（當使用者尚未貼上 eShop 網址時） */
export const resolveSwitchNsuidByTitle = async (
  title: string
): Promise<{ nsuid: string; imageUrl?: string } | null> => {
  try {
    const url = `https://search.nintendo.jp/nintendo_soft/search.json?q=${encodeURIComponent(title)}&limit=5`;
    const res = await fetch(url, {
      headers: { 'user-agent': 'PersonalNotifyBot/1.0 (+https://github.com/kenaigogo-lang/PersonalNotify)' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      result?: {
        items?: Array<{ nsuid?: string; iurl?: string; title?: string }>;
      };
    };
    // 只接受本體遊戲（70010 開頭）；70050 是追加內容、70070 是套組，常會誤配到同名 DLC
    const hit = (data.result?.items || []).find((item) => item.nsuid && BASE_GAME_NSUID.test(item.nsuid));
    if (!hit?.nsuid) return null;
    return {
      nsuid: hit.nsuid,
      imageUrl: hit.iurl ? `https://img-eshop.cdn.nintendo.net/i/${hit.iurl}.jpg` : undefined,
    };
  } catch {
    return null;
  }
};

/** 解析任天堂 api.ec.nintendo.com/v1/price 回應為單區台幣比價物件 */
export const parseNintendoPriceItem = (
  item: NintendoPriceItem,
  region: SwitchRegion,
  fxRates: FxRatesFromTwd
): { nsuid: string; quote: SwitchRegionQuote } | null => {
  const nsuid = String(item.title_id || '').trim();
  if (!nsuid) return null;

  const regRaw = Number(item.regular_price?.raw_value);
  const currency = item.discount_price?.currency || item.regular_price?.currency || SWITCH_REGIONS[region].currency;
  if (!Number.isFinite(regRaw) || regRaw <= 0) return null;

  const discRawVal = item.discount_price?.raw_value !== undefined ? Number(item.discount_price.raw_value) : NaN;
  const currentRaw = Number.isFinite(discRawVal) && discRawVal >= 0 ? discRawVal : regRaw;

  const regularPriceTwd = convertToTwd(regRaw, currency, fxRates);
  const currentPriceTwd = convertToTwd(currentRaw, currency, fxRates);
  const discountPercent =
    regRaw > currentRaw ? Math.round(((regRaw - currentRaw) / regRaw) * 100) : 0;

  return {
    nsuid,
    quote: {
      region,
      currency,
      regularRaw: regRaw,
      currentRaw,
      regularPriceTwd,
      currentPriceTwd,
      discountPercent,
      paymentHint: SWITCH_REGIONS[region].paymentHint,
      storeUrl: buildEshopUrl(region, nsuid),
    },
  };
};

/** 批次查詢單一區域的任天堂 eShop 價格（每批最多 50 筆，含重試機制） */
export const fetchNintendoRegionPrices = async (
  region: SwitchRegion,
  nsuids: string[],
  fxRates: FxRatesFromTwd
): Promise<Map<string, SwitchRegionQuote>> => {
  const out = new Map<string, SwitchRegionQuote>();
  const unique = Array.from(new Set(nsuids.filter((id) => /^700\d{11}$/.test(id))));
  if (unique.length === 0) return out;

  const lang = region === 'JP' ? 'ja' : region === 'US' ? 'en' : region === 'MX' ? 'es' : 'zh';

  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const url = `https://api.ec.nintendo.com/v1/price?country=${region}&lang=${lang}&ids=${chunk.join(',')}`;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await fetch(url, {
          headers: { 'user-agent': 'PersonalNotifyBot/1.0' },
          signal: AbortSignal.timeout(10_000),
        });
        if (res.status === 429 || res.status >= 500) {
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          continue;
        }
        if (!res.ok) break;

        const data = (await res.json()) as { prices?: NintendoPriceItem[] };
        for (const row of data.prices || []) {
          const parsed = parseNintendoPriceItem(row, region, fxRates);
          if (parsed) out.set(parsed.nsuid, parsed.quote);
        }
        break;
      } catch {
        if (attempt === 0) await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  return out;
};

/**
 * 任天堂各區共用商品編號的範圍（2026-12 在 GitHub Actions 實測）：
 * 日本的編號只在日本查得到；台灣與香港共用一組；美國與墨西哥共用一組。
 */
export const SWITCH_REGION_FAMILY: Record<SwitchRegion, 'JP' | 'ASIA' | 'AMERICAS'> = {
  JP: 'JP',
  TW: 'ASIA',
  HK: 'ASIA',
  US: 'AMERICAS',
  MX: 'AMERICAS',
};

const isNsuid = (v: unknown): v is string => typeof v === 'string' && /^700\d{11}$/.test(v);

/** 一款遊戲所有已知的 Switch 商品編號（各區已確認的優先），去重 */
export const collectSwitchNsuidCandidates = (ids?: ExternalGameIds): string[] => {
  const out: string[] = [];
  const push = (v?: string) => {
    if (isNsuid(v) && !out.includes(v)) out.push(v);
  };
  for (const v of Object.values(ids?.switchNsuidByRegion || {})) push(v);
  push(ids?.switchNsuid);
  for (const v of ids?.switchExtraNsuids || []) push(v);
  return out;
};

/**
 * 解析任天堂台灣／香港官網的軟體清單（switch_software.json），
 * 建立「正規化中文名稱 → 台港區本體遊戲商品編號」對照表。
 */
export const parseAsiaSoftwareList = (list: unknown): Map<string, string> => {
  const out = new Map<string, string>();
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.platform === 'string' && !/switch/i.test(row.platform)) continue;
    const linkText = [row.link, row.link_tw, row.link_sc].filter((v) => typeof v === 'string').join(' ');
    const nsuid = linkText.match(/(70010\d{9})(?!\d)/)?.[1];
    if (!nsuid) continue;
    for (const t of [row.title, row.title_sc]) {
      if (typeof t !== 'string' || !t.trim()) continue;
      const key = normalizeGameTitle(t);
      if (key && !out.has(key)) out.set(key, nsuid);
    }
  }
  return out;
};

/** 下載台灣與香港官網軟體清單（任一失敗就略過該份） */
export const fetchAsiaSoftwareIndex = async (): Promise<Map<string, string>> => {
  const merged = new Map<string, string>();
  for (const url of [
    'https://www.nintendo.tw/data/json/switch_software.json',
    'https://www.nintendo.com.hk/data/json/switch_software.json',
  ]) {
    try {
      const res = await fetch(url, {
        headers: { 'user-agent': 'PersonalNotifyBot/1.0 (+https://github.com/kenaigogo-lang/PersonalNotify)' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        console.warn(`[Switch] 讀取任天堂台港軟體清單失敗：HTTP ${res.status}`);
        continue;
      }
      for (const [k, v] of parseAsiaSoftwareList(await res.json())) {
        if (!merged.has(k)) merged.set(k, v);
      }
    } catch (err) {
      console.warn(`[Switch] 讀取任天堂台港軟體清單失敗：${(err as Error).message}`);
    }
  }
  return merged;
};

export interface SwitchPricingDeps {
  fetchPrices: typeof fetchNintendoRegionPrices;
  resolveJp: typeof resolveSwitchNsuidByTitle;
  loadAsiaIndex: () => Promise<Map<string, string>>;
  delayMs: number;
}

const defaultDeps: SwitchPricingDeps = {
  fetchPrices: fetchNintendoRegionPrices,
  resolveJp: resolveSwitchNsuidByTitle,
  loadAsiaIndex: fetchAsiaSoftwareIndex,
  delayMs: 250,
};

/**
 * Switch 願望清單多區比價：
 * 1. 每區都拿這款遊戲所有已知編號去查，查得到價格的編號就記成該區的編號。
 * 2. 有勾選的區域查不到、且同一組區域（日本／台港／美墨）完全沒有可用編號時，
 *    日本用官方日本搜尋、台港用台灣與香港官網軟體清單（中文名稱完全相符）自動補，再查一次。
 *    美墨沒有可用的官方搜尋，需要使用者貼上該區 eShop 網址。
 */
export const priceSwitchWishlist = async (
  items: WishlistGameRecord[],
  regions: SwitchRegion[],
  fxRates: FxRatesFromTwd,
  deps: Partial<SwitchPricingDeps> = {}
): Promise<Map<string, SwitchItemPriceResult>> => {
  const d: SwitchPricingDeps = { ...defaultDeps, ...deps };
  const activeRegions: SwitchRegion[] = regions.length > 0 ? Array.from(new Set(regions)) : ['TW', 'JP'];

  const candidates = new Map<string, string[]>();
  const quotes = new Map<string, Map<SwitchRegion, SwitchRegionQuote>>();
  const nsuidByRegion = new Map<string, Partial<Record<SwitchRegion, string>>>();
  const images = new Map<string, string>();
  for (const item of items) {
    candidates.set(item.id, collectSwitchNsuidCandidates(item.externalIds));
    quotes.set(item.id, new Map());
    nsuidByRegion.set(item.id, {});
  }

  /** 對指定的遊戲與區域查價，把查到的結果記到各遊戲 */
  const queryRound = async (targets: Array<{ item: WishlistGameRecord; regions: SwitchRegion[] }>) => {
    const idsByRegion = new Map<SwitchRegion, Set<string>>();
    for (const { item, regions: rs } of targets) {
      for (const r of rs) {
        const set = idsByRegion.get(r) || new Set<string>();
        for (const id of candidates.get(item.id) || []) set.add(id);
        idsByRegion.set(r, set);
      }
    }
    const regionMaps = await Promise.all(
      Array.from(idsByRegion.entries()).map(async ([region, ids]) => ({
        region,
        prices: ids.size > 0 ? await d.fetchPrices(region, Array.from(ids), fxRates) : new Map<string, SwitchRegionQuote>(),
      }))
    );
    for (const { item, regions: rs } of targets) {
      const known = item.externalIds?.switchNsuidByRegion || {};
      for (const region of rs) {
        const prices = regionMaps.find((m) => m.region === region)?.prices;
        if (!prices) continue;
        const ordered = [...(candidates.get(item.id) || [])].sort(
          (a, b) => Number(b === known[region]) - Number(a === known[region])
        );
        for (const id of ordered) {
          const q = prices.get(id);
          if (q) {
            quotes.get(item.id)!.set(region, q);
            nsuidByRegion.get(item.id)![region] = id;
            break;
          }
        }
      }
    }
  };

  await queryRound(
    items.filter((item) => candidates.get(item.id)!.length > 0).map((item) => ({ item, regions: activeRegions }))
  );

  // 第二輪：自動補上缺的區域編號
  let asiaIndex: Map<string, string> | null = null;
  const retry: Array<{ item: WishlistGameRecord; regions: SwitchRegion[] }> = [];
  for (const item of items) {
    const got = quotes.get(item.id)!;
    const missing = activeRegions.filter((r) => !got.has(r));
    if (missing.length === 0) continue;
    const familyHasPrice = (fam: string) =>
      Array.from(got.keys()).some((r) => SWITCH_REGION_FAMILY[r] === fam);
    const before = candidates.get(item.id)!.length;

    if (missing.includes('JP') && !familyHasPrice('JP')) {
      const hit = await d.resolveJp(item.title);
      if (hit && !candidates.get(item.id)!.includes(hit.nsuid)) candidates.get(item.id)!.push(hit.nsuid);
      if (hit?.imageUrl) images.set(item.id, hit.imageUrl);
      if (d.delayMs > 0) await new Promise((r) => setTimeout(r, d.delayMs));
    }
    if (missing.some((r) => SWITCH_REGION_FAMILY[r] === 'ASIA') && !familyHasPrice('ASIA')) {
      if (!asiaIndex) asiaIndex = await d.loadAsiaIndex();
      const hit = asiaIndex.get(normalizeGameTitle(item.title));
      if (hit && !candidates.get(item.id)!.includes(hit)) candidates.get(item.id)!.push(hit);
    }

    if (candidates.get(item.id)!.length > before) retry.push({ item, regions: missing });
  }
  if (retry.length > 0) await queryRound(retry);

  const results = new Map<string, SwitchItemPriceResult>();
  for (const item of items) {
    const all = Array.from(quotes.get(item.id)!.values()).sort((a, b) => a.currentPriceTwd - b.currentPriceTwd);
    const imageUrl = images.get(item.id);
    results.set(item.id, {
      best: all[0] || null,
      allRegions: all,
      nsuidByRegion: nsuidByRegion.get(item.id)!,
      missingRegions: activeRegions.filter((r) => !quotes.get(item.id)!.has(r)),
      noNsuid: candidates.get(item.id)!.length === 0,
      ...(imageUrl ? { imageUrl } : {}),
      priceTrackerUrl: `https://www.dekudeals.com/search?q=${encodeURIComponent(item.title)}`,
    });
  }
  return results;
};
