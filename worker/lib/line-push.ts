import type { LineFlexMessage } from '../../shared/line-flex.js';
import { fetchLineMonthlyUsage, pushLineWithRetry } from '../../shared/line-api.js';
import type { NotifyConfig, NotifyLogType } from '../../shared/types.js';
import { canSendPush, evaluateQuota, reconcileQuotaUsage } from '../../shared/quota.js';
import { appendNotifyLog, incrementLineQuota, raiseLineQuotaTo } from './firestore.js';

const normalizeUserId = (raw: string): string => raw.trim().replace(/^\/?chat\//i, '');

export interface PushOptions {
  uid: string;
  config: NotifyConfig;
  type: NotifyLogType;
  priority: 'normal' | 'high';
  summary: string;
  messages: Array<LineFlexMessage | { type: 'text'; text: string }>;
  dryRun?: boolean;
}

export interface PushResult {
  sent: boolean;
  status: 'sent' | 'dry_run' | 'skipped_quota' | 'failed';
  reason?: string;
}

let pushFailureCount = 0;
let quotaSyncedForUid: string | null = null;

/** 本次執行中推播失敗（重試後仍失敗）的次數，供 main 結束時決定是否標記失敗 */
export const getPushFailureCount = (): number => pushFailureCount;

/**
 * 以 LINE 官方當月用量校正額度計數（含 Vercel 測試推播等不經 worker 的推播）。
 * 讀取失敗時沿用資料庫計數。會同步更新傳入的 config。
 */
export const syncQuotaWithLine = async (uid: string, config: NotifyConfig, dryRun = false): Promise<void> => {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return;
  const official = await fetchLineMonthlyUsage(token);
  if (official === null) {
    console.warn('[LINE] 無法讀取官方當月用量，沿用資料庫計數');
    return;
  }
  const merged = reconcileQuotaUsage(config, official);
  const localBefore = evaluateQuota(config).used;
  config.monthlyLineMonth = merged.monthlyLineMonth;
  config.monthlyLineCount = merged.monthlyLineCount;
  if (merged.monthlyLineCount > localBefore) {
    console.log(`[LINE] 官方用量 ${official} 高於本地記錄 ${localBefore}，已校正`);
    if (!dryRun) {
      config.monthlyLineCount = await raiseLineQuotaTo(uid, merged.monthlyLineMonth, merged.monthlyLineCount);
    }
  }
};

const logFailure = async (opts: PushOptions, reason: string) => {
  pushFailureCount += 1;
  console.error(`[LINE] ${reason}`);
  await appendNotifyLog(opts.uid, {
    type: opts.type,
    messageCount: 0,
    summary: opts.summary,
    sentAt: Date.now(),
    status: 'failed',
    errorMessage: reason,
  }).catch((err) => console.error('[LINE] 寫入失敗紀錄時出錯：', (err as Error).message));
};

export const sendLineWithQuota = async (opts: PushOptions): Promise<PushResult> => {
  // 每次執行第一次推播前，先以 LINE 官方用量校正一次（沒有推播的執行不會多打 API）
  if (quotaSyncedForUid !== opts.uid) {
    quotaSyncedForUid = opts.uid;
    await syncQuotaWithLine(opts.uid, opts.config, opts.dryRun).catch((err) =>
      console.warn('[LINE] 校正額度時出錯，沿用資料庫計數：', (err as Error).message)
    );
  }

  const quota = evaluateQuota(opts.config);
  const messageCount = opts.messages.length;

  if (!canSendPush(quota, opts.priority, messageCount)) {
    const reason = `本月 LINE 額度保護已觸發 (${quota.used}/${quota.limit}，priority=${opts.priority})`;
    console.warn(`[LINE] ${reason}`);
    if (!opts.dryRun) {
      await appendNotifyLog(opts.uid, {
        type: opts.type,
        messageCount: 0,
        summary: opts.summary,
        sentAt: Date.now(),
        status: 'skipped_quota',
        errorMessage: reason,
      });
    }
    return { sent: false, status: 'skipped_quota', reason };
  }

  if (opts.dryRun) {
    console.log(`[LINE DRY_RUN] 將推播 ${messageCount} 則訊息：${opts.summary}`);
    return { sent: false, status: 'dry_run' };
  }

  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  const to = normalizeUserId(opts.config.lineUserId || process.env.LINE_USER_ID || '');
  if (!token || !to) {
    const reason = '缺少 LINE_CHANNEL_ACCESS_TOKEN 或 lineUserId';
    await logFailure(opts, reason);
    return { sent: false, status: 'failed', reason };
  }

  const res = await pushLineWithRetry({ token, to, messages: opts.messages });

  if (!res.ok) {
    const what = res.status === 0 ? res.detail : `LINE API HTTP ${res.status}: ${res.detail}`;
    const reason = `${what}（共嘗試 ${res.attempts} 次）`;
    await logFailure(opts, reason);
    return { sent: false, status: 'failed', reason };
  }

  if (res.attempts > 1) {
    console.warn(
      `[LINE] 第 ${res.attempts} 次嘗試成功${res.alreadyAccepted ? '（LINE 表示先前請求已送達，未重複推播）' : ''}`
    );
  }

  // 交易遞增，並同步更新記憶體中的 config，讓同一輪後續推播的額度判斷正確
  try {
    opts.config.monthlyLineCount = await incrementLineQuota(opts.uid, quota.month, messageCount);
  } catch (err) {
    console.error('[LINE] 更新額度計數失敗：', (err as Error).message);
    opts.config.monthlyLineCount = quota.used + messageCount;
  }
  opts.config.monthlyLineMonth = quota.month;

  await appendNotifyLog(opts.uid, {
    type: opts.type,
    messageCount,
    summary: opts.summary,
    sentAt: Date.now(),
    status: 'sent',
  });

  return { sent: true, status: 'sent' };
};
