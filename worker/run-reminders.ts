import { evaluateEventReminder } from '../shared/events.js';
import { buildEventRemindersFlex } from '../shared/line-flex.js';
import type { EventReminderKind, TrackedEvent } from '../shared/types.js';
import { loadNotifyConfig, loadTrackedEvents, upsertTrackedEvent } from './lib/firestore.js';
import { sendLineWithQuota } from './lib/line-push.js';
import { runWithFailureAlert } from './lib/run-guard.js';

const main = async () => {
  const uid = process.env.TARGET_FIREBASE_UID;
  if (!uid) throw new Error('缺少環境變數 TARGET_FIREBASE_UID');

  const dryRun = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true';
  const appBaseUrl = process.env.APP_BASE_URL || undefined;
  const nowMs = Date.now();

  const [config, events] = await Promise.all([loadNotifyConfig(uid), loadTrackedEvents(uid)]);

  const due = events
    .map((ev) => ({ event: ev, kind: evaluateEventReminder(ev, nowMs) }))
    .filter((r): r is { event: TrackedEvent; kind: EventReminderKind } => r.kind !== null);

  let sentCount = 0;
  // 同一輪的提醒合成一則推播（每則最多 10 張卡），省 LINE 額度
  for (let i = 0; i < due.length; i += 10) {
    const batch = due.slice(i, i + 10);
    const flex = buildEventRemindersFlex(batch, appBaseUrl);
    const LABEL: Record<EventReminderKind, string> = {
      before_1h: '開賣前 1 小時警報',
      before_1d: '開賣前 1 天提醒',
      event_tomorrow: '明天活動提醒',
      event_today: '今天活動提醒',
    };
    const label = (kind: EventReminderKind) => LABEL[kind];
    const summary =
      batch.length === 1
        ? `${label(batch[0].kind)}：【${batch[0].event.artistName}】${batch[0].event.title}`
        : `活動提醒 ${batch.length} 筆：` +
          batch.map((r) => `【${r.event.artistName}】${r.event.title}（${label(r.kind)}）`).join('、');

    const res = await sendLineWithQuota({
      uid,
      config,
      type: 'event_reminder',
      priority: 'high',
      summary,
      messages: [flex],
      dryRun,
    });

    if (res.sent) {
      sentCount += batch.length;
      for (const { event: ev, kind } of batch) {
        await upsertTrackedEvent(uid, {
          ...ev,
          notifiedBefore1d: kind === 'before_1h' ? ev.notifiedBefore1d : true,
          notifiedBefore1h: kind === 'before_1h' ? true : ev.notifiedBefore1h,
        });
      }
    }
  }

  console.log(`[run-reminders] 檢查 ${events.length} 筆活動完成，本次送出 ${sentCount} 筆提醒。`);
};

void runWithFailureAlert('run-reminders', main);
