import type { TrackedArtist } from '../../shared/types.js';
import { isExcludedByArtistKeywords, simpleStableHash } from '../../shared/events.js';
import {
  EXPO_LINEUP_QUERY,
  findArtistMentions,
  htmlToPlainText,
  isRecentArticle,
  resolveNewsLink,
} from '../../shared/expo-lineup.js';

export interface CandidateArticle {
  hash: string;
  artistId: string;
  artistName: string;
  source: 'google_news' | 'kktix' | 'official_site' | 'expo_lineup';
  title: string;
  url: string;
  publishedAt?: string;
  snippet?: string;
}

const decodeXmlEntities = (str: string): string =>
  str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** 輕量 XML RSS 解析器（專供 Google News RSS 使用） */
export const parseGoogleNewsRss = (
  xml: string
): Array<{ title: string; link: string; pubDate?: string; description?: string }> => {
  const items: Array<{ title: string; link: string; pubDate?: string; description?: string }> = [];
  const itemMatches = xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi);
  for (const m of itemMatches) {
    const block = m[1];
    const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
    const linkMatch = block.match(/<link>([\s\S]*?)<\/link>/i);
    const pubMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
    const descMatch = block.match(/<description>([\s\S]*?)<\/description>/i);
    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
    const link = linkMatch ? decodeXmlEntities(linkMatch[1]) : '';
    if (!title || !link) continue;
    items.push({
      title,
      link,
      pubDate: pubMatch ? decodeXmlEntities(pubMatch[1]) : undefined,
      description: descMatch ? decodeXmlEntities(descMatch[1]).slice(0, 220) : undefined,
    });
  }
  return items;
};

const ENTERTAINER_EVENT_TERMS = '(演唱會 OR 見面會 OR 專場 OR 簽唱會 OR 音樂祭 OR 售票 OR 來台 OR 台北 OR 新北 OR 桃園)';
const ATHLETE_EVENT_TERMS =
  '(比賽 OR 出賽 OR 公開賽 OR 錦標賽 OR 全運 OR 全大運 OR 代言 OR 出席 OR 見面會 OR 簽名會 OR 台北 OR 新北 OR 桃園)';
const IDOL_EVENT_TERMS =
  '(見面會 OR 簽名會 OR 握手會 OR 攝影會 OR 拍攝會 OR 紅人展 OR 成人展 OR TRE OR 代言 OR 一日店長 OR 快閃店 OR 聯名 OR 開幕 OR 出席 OR 記者會 OR 來台 OR 台北 OR 新北 OR 桃園)';

const eventTermsFor = (category: TrackedArtist['category']): string => {
  if (category === 'athlete') return ATHLETE_EVENT_TERMS;
  if (category === 'idol') return IDOL_EVENT_TERMS;
  return ENTERTAINER_EVENT_TERMS;
};

/** Google News 搜尋字串：運動員用比賽／出席類、偶像用簽名會／展覽／代言類，其他類別用演唱會類關鍵字 */
export const buildGoogleNewsQuery = (artist: Pick<TrackedArtist, 'name' | 'aliases' | 'category'>): string => {
  const names = [artist.name, ...artist.aliases.slice(0, 2)]
    .map((n) => n.trim())
    .filter(Boolean)
    .map((n) => `"${n}"`);
  const nameQuery = names.length > 1 ? `(${names.join(' OR ')})` : names[0];
  const eventTerms = eventTermsFor(artist.category);
  return `${nameQuery} ${eventTerms} when:14d`;
};

/** 來源 1：Google News RSS（過去 14 天內的台灣活動新聞；運動員另含比賽與出席活動） */
export const fetchGoogleNewsCandidates = async (
  artist: TrackedArtist
): Promise<CandidateArticle[]> => {
  const q = buildGoogleNewsQuery(artist);

  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;

  const res = await fetch(url, {
    headers: { 'user-agent': 'PersonalNotifyBot/1.0 (+https://github.com/kenaigogo-lang/PersonalNotify)' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) return [];

  const xml = await res.text();
  const parsed = parseGoogleNewsRss(xml);

  return parsed
    .filter((item) => !isExcludedByArtistKeywords(`${item.title} ${item.description || ''}`, artist.excludeKeywords))
    .slice(0, 12)
    .map((item) => ({
      hash: `gn_${simpleStableHash(`${artist.id}|${item.title.toLowerCase()}`)}`,
      artistId: artist.id,
      artistName: artist.name,
      source: 'google_news' as const,
      title: item.title,
      url: item.link,
      publishedAt: item.pubDate,
      snippet: item.description,
    }));
};

/** 來源 2：KKTIX 公開活動搜尋頁（輕量 HTML 擷取，失敗自動略過） */
export const fetchKktixCandidates = async (artist: TrackedArtist): Promise<CandidateArticle[]> => {
  try {
    const url = `https://kktix.com/events?search=${encodeURIComponent(artist.name)}`;
    const res = await fetch(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; PersonalNotifyBot/1.0)',
        'accept-language': 'zh-TW,zh;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const html = await res.text();

    const out: CandidateArticle[] = [];
    const seenUrls = new Set<string>();
    const anchorMatches = html.matchAll(
      /<a\b[^>]*href="(https?:\/\/[^"]*kktix\.cc\/events\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
    );

    const matchTerms = [artist.name, ...artist.aliases].map((s) => s.trim().toLowerCase()).filter(Boolean);

    for (const m of anchorMatches) {
      const href = m[1];
      const text = decodeXmlEntities(m[2]);
      if (!text || text.length < 4 || seenUrls.has(href)) continue;
      const lower = text.toLowerCase();
      if (!matchTerms.some((t) => lower.includes(t))) continue;
      if (isExcludedByArtistKeywords(text, artist.excludeKeywords)) continue;

      seenUrls.add(href);
      out.push({
        hash: `kktix_${simpleStableHash(`${artist.id}|${href}`)}`,
        artistId: artist.id,
        artistName: artist.name,
        source: 'kktix',
        title: text.slice(0, 120),
        url: href,
        snippet: 'KKTIX 售票平台活動頁',
      });
      if (out.length >= 6) break;
    }
    return out;
  } catch {
    return [];
  }
};

const OFFICIAL_SITE_SIGNAL =
  /taiwan|taipei|台灣|臺灣|台北|臺北|asia|tour|live|concert|fan\s*meeting|演唱會|見面會|公演|チケット/i;

/** 來源 3：藝人官方最新消息頁（選填，用來第一時間抓日本歌手亞巡／來台首發公告） */
export const fetchOfficialSiteCandidates = async (
  artist: TrackedArtist
): Promise<CandidateArticle[]> => {
  if (!artist.officialNewsUrl || !/^https?:\/\//i.test(artist.officialNewsUrl)) return [];
  try {
    const res = await fetch(artist.officialNewsUrl, {
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; PersonalNotifyBot/1.0)',
        'accept-language': 'zh-TW,ja;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const base = new URL(artist.officialNewsUrl);

    const out: CandidateArticle[] = [];
    const seen = new Set<string>();
    const links = html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi);

    for (const m of links) {
      const rawHref = m[1].trim();
      const text = decodeXmlEntities(m[2]);
      if (!text || text.length < 6 || !OFFICIAL_SITE_SIGNAL.test(text)) continue;
      if (isExcludedByArtistKeywords(text, artist.excludeKeywords)) continue;

      let resolved: string;
      try {
        resolved = new URL(rawHref, base).toString();
      } catch {
        continue;
      }
      if (!/^https?:\/\//i.test(resolved) || seen.has(resolved)) continue;
      seen.add(resolved);

      out.push({
        hash: `off_${simpleStableHash(`${artist.id}|${resolved}|${text.slice(0, 40)}`)}`,
        artistId: artist.id,
        artistName: artist.name,
        source: 'official_site',
        title: text.slice(0, 140),
        url: resolved,
        snippet: `官方公告頁：${base.hostname}`,
      });
      if (out.length >= 8) break;
    }

    return out;
  } catch {
    return [];
  }
};

export const collectArtistCandidates = async (artist: TrackedArtist): Promise<CandidateArticle[]> => {
  const [gn, kktix, official] = await Promise.allSettled([
    fetchGoogleNewsCandidates(artist),
    fetchKktixCandidates(artist),
    fetchOfficialSiteCandidates(artist),
  ]);

  const combined = [
    ...(gn.status === 'fulfilled' ? gn.value : []),
    ...(kktix.status === 'fulfilled' ? kktix.value : []),
    ...(official.status === 'fulfilled' ? official.value : []),
  ];

  const dedup = new Map<string, CandidateArticle>();
  for (const item of combined) {
    if (!dedup.has(item.hash)) dedup.set(item.hash, item);
  }
  return Array.from(dedup.values());
};

const FETCH_HEADERS = {
  'user-agent': 'Mozilla/5.0 (compatible; PersonalNotifyBot/1.0)',
  'accept-language': 'zh-TW,zh;q=0.9,en;q=0.8',
};

const fetchRss = async (url: string) => {
  try {
    const res = await fetch(url, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(12_000) });
    if (!res.ok) {
      console.warn(`[expo] RSS HTTP ${res.status}：${new URL(url).hostname}`);
      return [];
    }
    return parseGoogleNewsRss(await res.text());
  } catch (err) {
    console.warn(`[expo] RSS 讀取失敗：${new URL(url).hostname} ${(err as Error).message}`);
    return [];
  }
};

export interface ExpoLineupStats {
  rssItems: number;
  bingItems: number;
  googleItems: number;
  recentBingItems: number;
  articlesRead: number;
  articleFailures: number;
  mentions: number;
}

/**
 * 來源 4（只給偶像類別）：每輪搜尋一次紅人展／成人展名單新聞，
 * 讀新聞全文找出提到哪幾位追蹤中的偶像，標題沒寫她名字也抓得到。
 * Bing 新聞 RSS 的連結可以直接連到原文，Google News RSS 的連結不行，所以全文只讀 Bing 的；
 * Google News 的結果只比對標題和摘要。失敗一律略過，不影響其他來源。
 */
export const fetchExpoLineupCandidates = async (
  idols: TrackedArtist[],
  options: { maxArticles?: number; nowMs?: number } = {}
): Promise<{ byArtist: Map<string, CandidateArticle[]>; stats: ExpoLineupStats }> => {
  const byArtist = new Map<string, CandidateArticle[]>();
  const stats: ExpoLineupStats = {
    rssItems: 0,
    bingItems: 0,
    googleItems: 0,
    recentBingItems: 0,
    articlesRead: 0,
    articleFailures: 0,
    mentions: 0,
  };
  if (idols.length === 0) return { byArtist, stats };

  const nowMs = options.nowMs ?? Date.now();
  const maxArticles = options.maxArticles ?? 10;
  const targets = idols.map((a) => ({ id: a.id, name: a.name, aliases: a.aliases }));
  const artistById = new Map(idols.map((a) => [a.id, a]));

  const add = (artistId: string, item: Omit<CandidateArticle, 'hash' | 'artistId' | 'artistName' | 'source'>) => {
    const artist = artistById.get(artistId);
    if (!artist) return;
    if (isExcludedByArtistKeywords(`${item.title} ${item.snippet || ''}`, artist.excludeKeywords)) return;
    const list = byArtist.get(artistId) || [];
    const hash = `expo_${simpleStableHash(`${artistId}|${item.url}`)}`;
    if (list.some((c) => c.hash === hash)) return;
    list.push({ ...item, hash, artistId, artistName: artist.name, source: 'expo_lineup' });
    byArtist.set(artistId, list);
    stats.mentions++;
  };

  const q = encodeURIComponent(EXPO_LINEUP_QUERY);
  const [bingItems, googleItems] = await Promise.all([
    fetchRss(`https://www.bing.com/news/search?q=${q}&format=rss&setlang=zh-TW&cc=TW&mkt=zh-TW`),
    fetchRss(`https://news.google.com/rss/search?q=${encodeURIComponent(`${EXPO_LINEUP_QUERY} when:30d`)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`),
  ]);
  stats.rssItems = bingItems.length + googleItems.length;
  stats.bingItems = bingItems.length;
  stats.googleItems = googleItems.length;

  // Google News：只看標題與摘要
  for (const item of googleItems) {
    if (!isRecentArticle(item.pubDate, nowMs)) continue;
    const text = `${item.title} ${item.description || ''}`;
    for (const m of findArtistMentions(text, targets)) {
      add(m.artistId, {
        title: item.title,
        url: item.link,
        publishedAt: item.pubDate,
        snippet: `展覽名單相關報導：${m.excerpt}`,
      });
    }
  }

  // Bing：讀原文全文
  const seenUrls = new Set<string>();
  const recentBing = bingItems.filter((item) => isRecentArticle(item.pubDate, nowMs));
  stats.recentBingItems = recentBing.length;
  for (const it of bingItems.slice(0, 5)) console.log(`[probe] bing ${it.pubDate} ${it.title.slice(0, 40)} ${it.link.slice(0, 90)}`);
  for (const it of googleItems.slice(0, 5)) console.log(`[probe] google ${it.pubDate} ${it.title.slice(0, 40)}`);
  for (const item of recentBing) {
    if (stats.articlesRead + stats.articleFailures >= maxArticles) break;
    const url = resolveNewsLink(item.link);
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);

    let bodyText = '';
    try {
      const res = await fetch(url, { headers: FETCH_HEADERS, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      bodyText = htmlToPlainText(await res.text());
      stats.articlesRead++;
    } catch (err) {
      stats.articleFailures++;
      console.warn(`[expo] 讀取全文失敗：${new URL(url).hostname} ${(err as Error).message}`);
    }

    const text = `${item.title} ${item.description || ''} ${bodyText}`;
    for (const m of findArtistMentions(text, targets)) {
      add(m.artistId, {
        title: item.title,
        url,
        publishedAt: item.pubDate,
        snippet: `展覽名單相關報導（全文提到${m.matched}）：${m.excerpt}`,
      });
    }
  }

  return { byArtist, stats };
};
