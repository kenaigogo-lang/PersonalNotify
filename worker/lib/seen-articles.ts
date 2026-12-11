/**
 * 已審查文章紀錄：每篇文章的雜湊 → 最後一次在來源看到它的時間。
 * 只要文章還留在新聞、KKTIX 或官網頁面上，每輪都會刷新時間，就不會被重複送給 Gemini；
 * 超過 30 天沒再出現的才清掉。
 */
export const SEEN_ARTICLE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** 安全上限，避免 Firestore 單一文件超過 1 MB */
export const SEEN_ARTICLE_MAX_COUNT = 5000;

/** 讀取 Firestore 文件內容；相容舊格式（只有 hashes 陣列、沒有時間） */
export const readSeenArticles = (data: unknown, nowMs: number): Map<string, number> => {
  const out = new Map<string, number>();
  if (!data || typeof data !== 'object') return out;
  const doc = data as { entries?: unknown; hashes?: unknown };
  if (doc.entries && typeof doc.entries === 'object') {
    for (const [hash, at] of Object.entries(doc.entries as Record<string, unknown>)) {
      const ms = Number(at);
      if (hash && Number.isFinite(ms)) out.set(hash, ms);
    }
  }
  if (Array.isArray(doc.hashes)) {
    for (const h of doc.hashes) {
      const hash = String(h);
      if (hash && !out.has(hash)) out.set(hash, nowMs);
    }
  }
  return out;
};

/** 刪掉 30 天沒再出現的文章，並只保留最新的 5000 筆 */
export const pruneSeenArticles = (
  seen: Map<string, number>,
  nowMs: number,
  maxAgeMs = SEEN_ARTICLE_MAX_AGE_MS,
  maxCount = SEEN_ARTICLE_MAX_COUNT
): Record<string, number> => {
  const cutoff = nowMs - maxAgeMs;
  const kept = Array.from(seen.entries())
    .filter(([, at]) => at >= cutoff)
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxCount);
  return Object.fromEntries(kept);
};
