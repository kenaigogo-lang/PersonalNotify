import { env, handle, json } from './_lib/auth.js';
import { firestoreFeedbackStore } from './_lib/firestore-admin.js';
import { normalizeLineUserId } from './_lib/line.js';
import { createLineReply, handleLineEvents, resolveOwnerUid, verifyLineSignature } from './_lib/line-webhook.js';
import { parseAllowedUids } from './_lib/owner.js';

/**
 * LINE Messaging API Webhook：接收卡片上「不再通知這款／停止提醒這場」按鈕的 postback。
 * 在 LINE Developers 後台把 Webhook URL 設成 https://<網站網域>/api/line-webhook。
 */
export const POST = handle(async (request) => {
  const secret = env('LINE_CHANNEL_SECRET');
  if (!secret) {
    console.error('[line-webhook] 尚未設定 LINE_CHANNEL_SECRET');
    return json({ error: '伺服器尚未設定 LINE_CHANNEL_SECRET' }, 500);
  }

  const rawBody = await request.text();
  if (!verifyLineSignature(rawBody, request.headers.get('x-line-signature'), secret)) {
    return json({ error: 'invalid signature' }, 401);
  }

  let events: unknown[] = [];
  try {
    const parsed = JSON.parse(rawBody) as { events?: unknown };
    events = Array.isArray(parsed.events) ? parsed.events : [];
  } catch {
    return json({ error: 'invalid body' }, 400);
  }
  // LINE 後台按「Verify」時送的是空事件，直接回 200
  if (events.length === 0) return json({ ok: true });

  const uid = resolveOwnerUid(env('TARGET_FIREBASE_UID'), parseAllowedUids(env('ALLOWED_UIDS')));
  const token = env('LINE_CHANNEL_ACCESS_TOKEN');
  if (!uid || !token) {
    console.error('[line-webhook] 缺少 TARGET_FIREBASE_UID／ALLOWED_UIDS 或 LINE_CHANNEL_ACCESS_TOKEN');
    return json({ ok: true, skipped: 'missing config' });
  }

  const outcomes = await handleLineEvents({
    events: events as Parameters<typeof handleLineEvents>[0]['events'],
    ownerLineUserId: normalizeLineUserId(env('LINE_USER_ID') || ''),
    uid,
    store: firestoreFeedbackStore,
    reply: createLineReply(token),
  });
  for (const o of outcomes) {
    if (o.status !== 'ignored') console.log(`[line-webhook] ${o.command?.action} ${o.command?.id} → ${o.status}`);
  }
  return json({ ok: true });
});
