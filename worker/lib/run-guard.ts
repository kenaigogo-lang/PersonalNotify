import { buildSystemAlertFlex } from '../../shared/line-flex.js';
import { shouldSendFailureAlert } from '../../shared/quota.js';
import { loadNotifyConfig, loadRunHealth, saveRunHealth } from './firestore.js';
import { getPushFailureCount, sendLineWithQuota } from './line-push.js';

const RUN_LABELS: Record<string, string> = {
  'run-games': '遊戲特價排程',
  'run-events': '藝人活動排程',
  'run-reminders': '搶票提醒排程',
};

/**
 * 包住排程主流程：
 * - 主流程丟出例外，或有推播重試後仍失敗，視為本次執行失敗（Actions 會顯示紅色）。
 * - 失敗時發一則 LINE 系統警示（受額度保護，同一支排程 12 小時內最多一則）。
 */
export const runWithFailureAlert = async (runName: string, main: () => Promise<void>): Promise<void> => {
  let error: unknown = null;
  try {
    await main();
    const failures = getPushFailureCount();
    if (failures > 0) {
      error = new Error(`有 ${failures} 則 LINE 推播在重試後仍失敗，詳見 notify_logs`);
    }
  } catch (err) {
    error = err;
  }

  if (!error) return;

  console.error(`[${runName}] 執行失敗：`, error);
  process.exitCode = 1;
  await sendFailureAlert(runName, error).catch((alertErr) =>
    console.error(`[${runName}] 發送失敗警示時出錯：`, (alertErr as Error).message)
  );
};

const sendFailureAlert = async (runName: string, error: unknown): Promise<void> => {
  const uid = process.env.TARGET_FIREBASE_UID;
  if (!uid) return;
  const dryRun = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
  const now = Date.now();
  const message = (error as Error)?.message || String(error);
  const health = await loadRunHealth(uid, runName);

  if (!shouldSendFailureAlert(health.lastFailureAlertAt, now)) {
    console.warn(`[${runName}] 12 小時內已發過失敗警示，這次不再推播`);
    if (!dryRun) await saveRunHealth(uid, runName, { lastFailureAt: now, lastError: message.slice(0, 300) });
    return;
  }

  const label = RUN_LABELS[runName] || runName;
  const config = await loadNotifyConfig(uid);
  const flex = buildSystemAlertFlex(
    `${label}執行失敗`,
    `${label}這次沒有跑完：${message.slice(0, 120)}。可到 GitHub Actions 查看紀錄；12 小時內同一排程不會重複警示。`,
    process.env.APP_BASE_URL || undefined
  );
  const res = await sendLineWithQuota({
    uid,
    config,
    type: 'system_alert',
    priority: 'high',
    summary: `${label}執行失敗警示`,
    messages: [flex],
    dryRun,
  });

  if (!dryRun) {
    await saveRunHealth(uid, runName, {
      lastFailureAt: now,
      lastError: message.slice(0, 300),
      ...(res.sent ? { lastFailureAlertAt: now } : {}),
    });
  }
};
