import { createRemoteJWKSet, jwtVerify } from 'jose';
import { checkOwner, parseAllowedUids } from './owner.js';

/** 讀取伺服器端環境變數，並相容 VITE_ 前綴名稱 */
export const env = (name: string): string | undefined =>
  process.env[name] || process.env[`VITE_${name}`] || undefined;

const JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

export interface AuthedUser {
  uid: string;
  /** true 表示 UID 在 ALLOWED_UIDS 名單內；名單未設定時為 false */
  ownerVerified: boolean;
}

/**
 * 驗證 Firebase Auth ID Token，並套用 ALLOWED_UIDS 本人白名單。
 * 名單已設定：不在名單內的登入者回 403。
 * 名單未設定：為避免部署過渡期把本人鎖在外面，仍放行已登入者，但 ownerVerified=false，
 * 呼叫端應只做不影響他人的操作（例如測試推播只送到伺服器設定的 LINE_USER_ID）。
 */
export const requireUser = async (request: Request): Promise<AuthedUser> => {
  const projectId = env('FIREBASE_PROJECT_ID');
  if (!projectId) throw new HttpError(500, '伺服器缺少 FIREBASE_PROJECT_ID 設定');
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) throw new HttpError(401, '請先登入 Google 帳號');
  let uid: string;
  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
    });
    if (!payload.sub) throw new Error('missing sub');
    uid = payload.sub;
  } catch {
    throw new HttpError(401, '登入已過期，請重新登入');
  }

  const allowed = parseAllowedUids(env('ALLOWED_UIDS'));
  const check = checkOwner(uid, allowed);
  if (!check.allowed) {
    throw new HttpError(403, '此帳號沒有使用權限');
  }
  if (allowed.length === 0) {
    console.warn('[auth] 尚未設定 ALLOWED_UIDS，暫時允許任何已登入帳號（測試推播只送到 LINE_USER_ID）');
  }
  return { uid, ownerVerified: check.ownerVerified };
};

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });

export const handle = (fn: (request: Request) => Promise<Response>) => async (request: Request) => {
  try {
    return await fn(request);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    console.error(error);
    return json({ error: '伺服器發生錯誤' }, 500);
  }
};

export const fetchWithTimeout = (url: string, init: RequestInit = {}, ms = 9000) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
