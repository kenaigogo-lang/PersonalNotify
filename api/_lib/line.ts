import { env, HttpError } from './auth.js';
import type { LineFlexMessage } from '../../shared/line-flex.js';
import { pushLineWithRetry } from '../../shared/line-api.js';

export const normalizeLineUserId = (raw: string): string => raw.trim().replace(/^\/?chat\//i, '');

export const pushLineMessages = async (
  userId: string,
  messages: Array<LineFlexMessage | { type: 'text'; text: string }>
): Promise<void> => {
  const token = env('LINE_CHANNEL_ACCESS_TOKEN');
  if (!token) throw new HttpError(500, '伺服器尚未設定 LINE_CHANNEL_ACCESS_TOKEN');

  const to = normalizeLineUserId(userId || env('LINE_USER_ID') || '');
  if (!to || !/^U[0-9a-f]{32}$/i.test(to)) {
    throw new HttpError(400, 'LINE User ID 格式不正確（應為 U 開頭的 33 碼字串）');
  }

  // 測試推播重試 1 次並帶 retry key；這則會計入 LINE 官方用量，排程下次推播前會據此校正額度
  const res = await pushLineWithRetry({ token, to, messages, maxRetries: 1, baseDelayMs: 500, timeoutMs: 4000 });

  if (!res.ok) {
    const what = res.status === 0 ? res.detail : `(${res.status}): ${res.detail}`;
    throw new HttpError(502, `LINE Push 失敗 ${what}`);
  }
};
