/**
 * LINE Messaging API 共用呼叫（worker 與 Vercel API 共用）。
 * - push 失敗時對 5xx／429／逾時重試，並帶同一個 X-Line-Retry-Key，LINE 端保證不會重複送出。
 * - 查詢 LINE 官方的當月用量，作為額度計數的依據。
 */

export const LINE_PUSH_ENDPOINT = 'https://api.line.me/v2/bot/message/push';
export const LINE_QUOTA_CONSUMPTION_ENDPOINT = 'https://api.line.me/v2/bot/message/quota/consumption';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface LinePushRequest {
  token: string;
  to: string;
  messages: unknown[];
  /** 重試次數（不含第一次），預設 2 */
  maxRetries?: number;
  /** 第一次重試前等待毫秒數，之後倍增，預設 1000 */
  baseDelayMs?: number;
  timeoutMs?: number;
  retryKey?: string;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

export interface LinePushResult {
  ok: boolean;
  /** 最後一次的 HTTP 狀態；網路錯誤或逾時為 0 */
  status: number;
  attempts: number;
  /** true 表示 LINE 回 409，代表同一個 retry key 的請求先前已被接受 */
  alreadyAccepted: boolean;
  detail: string;
  retryKey: string;
}

export const isRetryableLineStatus = (status: number): boolean => status === 0 || status === 429 || status >= 500;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const parseRetryAfterMs = (res: Response): number | null => {
  const raw = res.headers.get('retry-after');
  if (!raw) return null;
  const sec = Number(raw);
  return Number.isFinite(sec) && sec >= 0 ? Math.min(sec * 1000, 30_000) : null;
};

export const pushLineWithRetry = async (req: LinePushRequest): Promise<LinePushResult> => {
  const fetchImpl: FetchLike = req.fetchImpl ?? ((input, init) => fetch(input, init));
  const sleep = req.sleep ?? defaultSleep;
  const maxRetries = Math.max(0, req.maxRetries ?? 2);
  const baseDelayMs = req.baseDelayMs ?? 1000;
  const timeoutMs = req.timeoutMs ?? 10_000;
  const retryKey = req.retryKey ?? globalThis.crypto.randomUUID();

  let status = 0;
  let detail = '';
  let attempts = 0;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
    attempts = attempt;
    let res: Response | null = null;
    try {
      res = await fetchImpl(LINE_PUSH_ENDPOINT, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${req.token}`,
          'X-Line-Retry-Key': retryKey,
        },
        body: JSON.stringify({ to: req.to, messages: req.messages }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      status = 0;
      detail = `網路錯誤或逾時：${(err as Error).message}`;
    }

    if (res) {
      status = res.status;
      if (res.ok) {
        return { ok: true, status, attempts: attempt, alreadyAccepted: false, detail: '', retryKey };
      }
      if (res.status === 409) {
        // 同一個 retry key 已被 LINE 接受過（前一次其實送出了，只是回應沒收到）
        return { ok: true, status, attempts: attempt, alreadyAccepted: true, detail: '', retryKey };
      }
      detail = (await res.text().catch(() => '')).slice(0, 200);
    }

    if (attempt > maxRetries || !isRetryableLineStatus(status)) break;
    const wait = (res && parseRetryAfterMs(res)) ?? baseDelayMs * 2 ** (attempt - 1);
    await sleep(wait);
  }

  return {
    ok: false,
    status,
    attempts,
    alreadyAccepted: false,
    detail,
    retryKey,
  };
};

/** 讀取 LINE 官方統計的本月已送出則數；失敗時回傳 null，由呼叫端沿用自己的計數 */
export const fetchLineMonthlyUsage = async (
  token: string,
  fetchImpl: FetchLike = (input, init) => fetch(input, init)
): Promise<number | null> => {
  try {
    const res = await fetchImpl(LINE_QUOTA_CONSUMPTION_ENDPOINT, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { totalUsage?: unknown };
    return typeof body.totalUsage === 'number' && body.totalUsage >= 0 ? body.totalUsage : null;
  } catch {
    return null;
  }
};
