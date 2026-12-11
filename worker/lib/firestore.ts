import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { pruneSeenArticles, readSeenArticles } from './seen-articles.js';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import {
  type GamePlatform,
  type GameRankRecord,
  type NotifyConfig,
  type NotifyLogRecord,
  type OwnedGameRecord,
  type TrackedArtist,
  type TrackedEvent,
  type WishlistGameRecord,
} from '../../shared/types.js';
import { DEFAULT_MONTHLY_LINE_LIMIT, getCurrentMonthKey } from '../../shared/quota.js';
import { stripUndefined } from '../../shared/firestore-clean.js';

let dbInstance: Firestore | null = null;

export const getAdminDb = (): Firestore => {
  if (dbInstance) return dbInstance;
  if (getApps().length === 0) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) {
      throw new Error('缺少環境變數 FIREBASE_SERVICE_ACCOUNT_JSON');
    }
    const parsed = JSON.parse(raw) as Record<string, string>;
    initializeApp({ credential: cert(parsed) });
  }
  dbInstance = getFirestore();
  // 沒抓到的欄位（例如場地未公布）是 undefined，Firestore 預設會整筆拒絕寫入
  dbInstance.settings({ ignoreUndefinedProperties: true });
  return dbInstance;
};

const normalizePlatform = (raw: unknown): GamePlatform => {
  const s = String(raw || '').toUpperCase();
  if (s === 'PS5' || s === 'PS4' || s === 'PS') return 'PS';
  if (s === 'SWITCH' || s === 'NS') return 'SWITCH';
  if (s === 'XBOX') return 'XBOX';
  return 'PC';
};

/** 唯讀載入 GameRank 的已玩遊戲紀錄（絕不寫入 backups） */
export const loadGameRankPlayedGames = async (uid: string): Promise<GameRankRecord[]> => {
  const db = getAdminDb();
  const snap = await db.collection('users').doc(uid).collection('backups').get();
  return snap.docs.map((docSnap) => {
    const data = docSnap.data();
    return {
      id: docSnap.id,
      title: String(data.title || ''),
      platform: normalizePlatform(data.platform),
      score: Number(data.score || 0),
      comment: String(data.comment || ''),
      genre: data.genre ? String(data.genre) : undefined,
      ratingDate: data.ratingDate ? String(data.ratingDate) : undefined,
      playtime: typeof data.playtime === 'number' ? data.playtime : undefined,
      imageUrl: data.imageUrl ? String(data.imageUrl) : undefined,
      addedAt: typeof data.addedAt === 'number' ? data.addedAt : undefined,
    };
  });
};

export const loadNotifyConfig = async (uid: string): Promise<NotifyConfig> => {
  const db = getAdminDb();
  const ref = db.collection('users').doc(uid).collection('notify_config').doc('main');
  const snap = await ref.get();
  const month = getCurrentMonthKey();

  const defaults: NotifyConfig = {
    lineUserId: process.env.LINE_USER_ID || '',
    steamId: process.env.STEAM_ID || '',
    switchRegions: ['TW', 'JP', 'HK', 'US', 'MX'],
    defaultMinDiscount: 30,
    notifyOnHistoricalLow: true,
    monthlyLineLimit: DEFAULT_MONTHLY_LINE_LIMIT,
    monthlyLineCount: 0,
    monthlyLineMonth: month,
    psnTokenStatus: 'unset',
  };

  if (!snap.exists) return defaults;
  const data = snap.data() || {};
  return {
    ...defaults,
    ...data,
    lineUserId: String(data.lineUserId || defaults.lineUserId),
    steamId: String(data.steamId || defaults.steamId),
  };
};

export const saveNotifyConfigPatch = async (uid: string, patch: Partial<NotifyConfig>): Promise<void> => {
  const db = getAdminDb();
  const ref = db.collection('users').doc(uid).collection('notify_config').doc('main');
  await ref.set({ ...patch, updatedAt: Date.now() }, { merge: true });
};

export const loadOwnedGames = async (uid: string): Promise<OwnedGameRecord[]> => {
  const db = getAdminDb();
  const snap = await db.collection('users').doc(uid).collection('notify_owned').get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<OwnedGameRecord, 'id'>) }));
};

export const upsertOwnedGamesBatch = async (uid: string, games: OwnedGameRecord[]): Promise<void> => {
  if (games.length === 0) return;
  const db = getAdminDb();
  const col = db.collection('users').doc(uid).collection('notify_owned');

  // Firestore batch 上限 500 筆，保守每批 400 筆
  for (let i = 0; i < games.length; i += 400) {
    const batch = db.batch();
    const chunk = games.slice(i, i + 400);
    for (const game of chunk) {
      const { id, ...rest } = game;
      batch.set(col.doc(id), { ...rest, updatedAt: Date.now() }, { merge: true });
    }
    await batch.commit();
  }
};

export const loadWishlistGames = async (uid: string): Promise<WishlistGameRecord[]> => {
  const db = getAdminDb();
  const snap = await db.collection('users').doc(uid).collection('notify_wishlist').get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WishlistGameRecord, 'id'>) }));
};

export const upsertWishlistGamesBatch = async (uid: string, games: WishlistGameRecord[]): Promise<void> => {
  if (games.length === 0) return;
  const db = getAdminDb();
  const col = db.collection('users').doc(uid).collection('notify_wishlist');

  for (let i = 0; i < games.length; i += 400) {
    const batch = db.batch();
    const chunk = games.slice(i, i + 400);
    for (const game of chunk) {
      const { id, ...rest } = game;
      batch.set(col.doc(id), { ...rest, updatedAt: Date.now() }, { merge: true });
    }
    await batch.commit();
  }
};

export const appendNotifyLog = async (uid: string, log: Omit<NotifyLogRecord, 'id'>): Promise<void> => {
  const db = getAdminDb();
  await db.collection('users').doc(uid).collection('notify_logs').add(log);
};

export const loadTrackedArtists = async (uid: string): Promise<TrackedArtist[]> => {
  const db = getAdminDb();
  const snap = await db.collection('users').doc(uid).collection('notify_artists').get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TrackedArtist, 'id'>) }));
};

export const loadTrackedEvents = async (uid: string): Promise<TrackedEvent[]> => {
  const db = getAdminDb();
  const snap = await db.collection('users').doc(uid).collection('notify_events').get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TrackedEvent, 'id'>) }));
};

export const upsertTrackedEvent = async (uid: string, event: TrackedEvent): Promise<void> => {
  const db = getAdminDb();
  const { id, ...rest } = event;
  await db
    .collection('users')
    .doc(uid)
    .collection('notify_events')
    .doc(id)
    .set(stripUndefined(rest), { merge: true });
};

/** 只寫入有變動的欄位，避免蓋掉同時在跑的搶票提醒排程剛寫入的提醒旗標 */
export const patchTrackedEvent = async (uid: string, id: string, patch: Partial<TrackedEvent>): Promise<void> => {
  const { id: _ignored, ...raw } = patch;
  void _ignored;
  const rest = stripUndefined(raw);
  if (Object.keys(rest).length === 0) return;
  const db = getAdminDb();
  await db.collection('users').doc(uid).collection('notify_events').doc(id).set(rest, { merge: true });
};

/** 儲存已送給 Gemini 審核過的文章雜湊（保留最近 600 筆），避免重複消耗 Gemini 免費額度 */
/** 讀取已審查文章（雜湊 → 最後一次看到的時間） */
export const loadSeenArticles = async (uid: string, nowMs = Date.now()): Promise<Map<string, number>> => {
  const db = getAdminDb();
  const snap = await db.collection('users').doc(uid).collection('notify_config').doc('seen_articles').get();
  return readSeenArticles(snap.exists ? snap.data() : null, nowMs);
};

/** 寫回已審查文章：只留 30 天內還看得到的，並移除舊格式的 hashes 陣列 */
export const saveSeenArticles = async (
  uid: string,
  seen: Map<string, number>,
  nowMs = Date.now()
): Promise<number> => {
  const db = getAdminDb();
  const entries = pruneSeenArticles(seen, nowMs);
  await db
    .collection('users')
    .doc(uid)
    .collection('notify_config')
    .doc('seen_articles')
    .set({ entries, updatedAt: nowMs });
  return Object.keys(entries).length;
};

export const loadPsnSecret = async (
  uid: string
): Promise<{ refreshToken: string; expiresAt: number; updatedAt: number } | null> => {
  const db = getAdminDb();
  const snap = await db.collection('users').doc(uid).collection('notify_secrets').doc('psn').get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (!data?.refreshToken) return null;
  return {
    refreshToken: String(data.refreshToken),
    expiresAt: Number(data.expiresAt || 0),
    updatedAt: Number(data.updatedAt || 0),
  };
};

export const savePsnSecret = async (
  uid: string,
  secret: { refreshToken: string; expiresAt: number; updatedAt: number }
): Promise<void> => {
  const db = getAdminDb();
  await db.collection('users').doc(uid).collection('notify_secrets').doc('psn').set(secret, { merge: true });
};



const notifyConfigRef = (uid: string) =>
  getAdminDb().collection('users').doc(uid).collection('notify_config').doc('main');

/**
 * 以交易遞增本月 LINE 用量，避免多支排程同時寫入時互相覆蓋。
 * 月份不同時從本次則數重新起算。回傳寫入後的本月用量。
 */
export const incrementLineQuota = async (uid: string, month: string, count: number): Promise<number> => {
  const db = getAdminDb();
  const ref = notifyConfigRef(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data() || {};
    const current = data.monthlyLineMonth === month ? Math.max(0, Number(data.monthlyLineCount) || 0) : 0;
    const next = current + count;
    tx.set(ref, { monthlyLineMonth: month, monthlyLineCount: next, updatedAt: Date.now() }, { merge: true });
    return next;
  });
};

/** 若 LINE 官方用量比資料庫記錄的多，就把記錄調高到官方數字（只增不減）。回傳校正後的用量 */
export const raiseLineQuotaTo = async (uid: string, month: string, used: number): Promise<number> => {
  const db = getAdminDb();
  const ref = notifyConfigRef(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data() || {};
    const current = data.monthlyLineMonth === month ? Math.max(0, Number(data.monthlyLineCount) || 0) : 0;
    if (used <= current && data.monthlyLineMonth === month) return current;
    const next = Math.max(current, used);
    tx.set(ref, { monthlyLineMonth: month, monthlyLineCount: next, updatedAt: Date.now() }, { merge: true });
    return next;
  });
};

export interface RunHealthEntry {
  lastFailureAt?: number;
  lastFailureAlertAt?: number;
  lastError?: string;
}

const runHealthRef = (uid: string) =>
  getAdminDb().collection('users').doc(uid).collection('notify_config').doc('run_health');

export const loadRunHealth = async (uid: string, runName: string): Promise<RunHealthEntry> => {
  const snap = await runHealthRef(uid).get();
  const entry = (snap.data() || {})[runName];
  return entry && typeof entry === 'object' ? (entry as RunHealthEntry) : {};
};

export const saveRunHealth = async (uid: string, runName: string, patch: RunHealthEntry): Promise<void> => {
  await runHealthRef(uid).set({ [runName]: patch }, { merge: true });
};
