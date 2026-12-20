import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { env, HttpError } from './auth.js';
import type { FeedbackStore } from './line-webhook.js';

let db: Firestore | null = null;

/** Vercel 端的 Firestore 管理權限（與 GitHub Actions 用同一份服務帳戶 JSON） */
export const getAdminDb = (): Firestore => {
  if (db) return db;
  if (getApps().length === 0) {
    const raw = env('FIREBASE_SERVICE_ACCOUNT_JSON');
    if (!raw) throw new HttpError(500, '伺服器尚未設定 FIREBASE_SERVICE_ACCOUNT_JSON');
    initializeApp({ credential: cert(JSON.parse(raw) as Record<string, string>) });
  }
  db = getFirestore();
  return db;
};

const isNotFound = (err: unknown): boolean => (err as { code?: unknown })?.code === 5;

/** 只更新既有文件（update 遇到不存在的文件會失敗），不會因為按鈕資料而新增文件 */
const updateExisting = async (
  path: [string, string, string, string],
  patch: Record<string, unknown>,
  titleField: string
): Promise<string | null> => {
  const ref = getAdminDb().collection(path[0]).doc(path[1]).collection(path[2]).doc(path[3]);
  try {
    await ref.update({ ...patch, updatedAt: Date.now() });
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
  const snap = await ref.get();
  return String(snap.get(titleField) || '這個項目');
};

export const firestoreFeedbackStore: FeedbackStore = {
  setGameMuted: (uid, id, muted) => updateExisting(['users', uid, 'notify_wishlist', id], { muted }, 'title'),
  setEventDismissed: (uid, id, dismissed) =>
    updateExisting(['users', uid, 'notify_events', id], { dismissed }, 'title'),
};
