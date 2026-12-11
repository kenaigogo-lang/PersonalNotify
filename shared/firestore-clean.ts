/**
 * Firestore 不接受 undefined 欄位（會整筆寫入失敗）。
 * 寫入前把值是 undefined 的欄位拿掉，例如 Gemini 沒抓到場地時的 venue。
 * 只處理第一層欄位；巢狀物件交給 Firestore 的 ignoreUndefinedProperties 設定。
 */
export const stripUndefined = <T extends object>(data: T): Partial<T> => {
  const out: Partial<T> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
};
