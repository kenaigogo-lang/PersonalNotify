/**
 * 本人白名單（ALLOWED_UIDS）判斷，與 auth.ts 分開以便單元測試。
 *
 * 行為：
 * - 有設定 ALLOWED_UIDS：只有名單內的 Firebase UID 能呼叫 /api/*，其他登入者回 403。
 * - 未設定（例如部署過渡期）：維持原本「登入即可」以免把本人鎖在外面，
 *   但 LINE 測試推播只會送到伺服器設定的 LINE_USER_ID，不接受前端指定的對象。
 */

export const parseAllowedUids = (raw: string | undefined): string[] =>
  (raw || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

export type OwnerCheck =
  | { allowed: true; ownerVerified: boolean }
  | { allowed: false; ownerVerified: false };

export const checkOwner = (uid: string, allowedUids: string[]): OwnerCheck => {
  if (allowedUids.length === 0) return { allowed: true, ownerVerified: false };
  return allowedUids.includes(uid)
    ? { allowed: true, ownerVerified: true }
    : { allowed: false, ownerVerified: false };
};

/** 決定 LINE 測試推播要送給誰：只有通過白名單的本人可以指定其他 LINE User ID */
export const resolveLineTestTarget = (
  requestedId: string | undefined,
  serverDefaultId: string | undefined,
  ownerVerified: boolean
): string => {
  const requested = (requestedId || '').trim();
  const fallback = (serverDefaultId || '').trim();
  if (ownerVerified && requested) return requested;
  return fallback;
};
