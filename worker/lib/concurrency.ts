/**
 * 以固定併發數處理清單，結果順序與輸入相同。
 * 每個工作者處理完一筆後會停 delayMs，避免對同一網站送太密集的請求。
 */
export const mapWithConcurrency = async <T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
  delayMs = 0
): Promise<R[]> => {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
      if (delayMs > 0 && next < items.length) await new Promise((r) => setTimeout(r, delayMs));
    }
  };
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, () => worker());
  await Promise.all(workers);
  return results;
};
