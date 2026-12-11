/**
 * 展覽名單搜尋用的純函式：從新聞全文找出提到哪些追蹤中的偶像，
 * 讓「紅人展女優名單公布」這類標題沒寫她名字的文章也能交給 Gemini 判斷。
 */

export interface MentionTarget {
  id: string;
  name: string;
  aliases: string[];
}

export interface ArtistMention {
  artistId: string;
  /** 文中實際出現的名字 */
  matched: string;
  /** 名字前後一小段文字，交給 Gemini 參考 */
  excerpt: string;
}

/** 搜尋展覽名單文章用的關鍵字（台北國際成人展 2026 起改名台北國際紅人展，英文簡稱都是 TRE） */
export const EXPO_LINEUP_QUERY = '(紅人展 OR 成人展 OR TRE展 OR "TRE 台北") (女優 OR 名單 OR 簽名會 OR 來台)';

/** Bing 新聞 RSS 的連結是 bing.com/news/apiclick.aspx?...&url=原文網址，取出原文網址；其他連結原樣回傳 */
export const resolveNewsLink = (link: string): string | null => {
  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    return null;
  }
  if (/(^|\.)bing\.com$/i.test(parsed.hostname)) {
    const target = parsed.searchParams.get('url');
    if (!target) return null;
    try {
      const inner = new URL(target);
      if (inner.protocol !== 'https:' && inner.protocol !== 'http:') return null;
      return inner.toString();
    } catch {
      return null;
    }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  return parsed.toString();
};

/** 把新聞頁 HTML 轉成純文字（去掉 script/style/標籤），只用來找名字 */
export const htmlToPlainText = (html: string): string =>
  html
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isLatinName = (s: string): boolean => /^[A-Za-z][A-Za-z .'-]*$/.test(s);

/** 名字搜尋用的正規式：中日文名直接比對；英文名要 4 個字以上，且前後不能接著英文字母（避免 Rin 對到 Spring） */
const buildNamePattern = (raw: string): RegExp | null => {
  const name = raw.trim();
  if (!name) return null;
  if (isLatinName(name)) {
    if (name.replace(/[^A-Za-z]/g, '').length < 4) return null;
    const flexible = escapeRegExp(name).replace(/\\? /g, '\\s*');
    return new RegExp(`(?<![A-Za-z])${flexible}(?![A-Za-z])`, 'i');
  }
  if (name.length < 2) return null;
  // 名字中間的空白可有可無（例如「本庄 鈴」也要對到「本庄鈴」）
  const flexible = escapeRegExp(name.replace(/\s+/g, '')).split('').join('\\s*');
  return new RegExp(flexible);
};

/** 找出文中提到的追蹤人物，每人只回傳第一次出現的位置與前後文 */
export const findArtistMentions = (text: string, targets: MentionTarget[], excerptRadius = 60): ArtistMention[] => {
  const out: ArtistMention[] = [];
  for (const t of targets) {
    for (const candidate of [t.name, ...t.aliases]) {
      const re = buildNamePattern(candidate);
      if (!re) continue;
      const m = re.exec(text);
      if (!m) continue;
      const start = Math.max(0, m.index - excerptRadius);
      const end = Math.min(text.length, m.index + m[0].length + excerptRadius);
      out.push({ artistId: t.id, matched: m[0], excerpt: text.slice(start, end).trim() });
      break;
    }
  }
  return out;
};

/** 只看最近 days 天內的文章；沒有發布時間的也保留（交給 Gemini 判斷是否過期） */
export const isRecentArticle = (pubDate: string | undefined, nowMs: number, days = 30): boolean => {
  if (!pubDate) return true;
  const t = Date.parse(pubDate);
  if (!Number.isFinite(t)) return true;
  return nowMs - t <= days * 24 * 60 * 60 * 1000;
};
