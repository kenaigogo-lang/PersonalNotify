import { env, handle, json, requireUser } from './_lib/auth.js';
import { pushLineMessages } from './_lib/line.js';
import { resolveLineTestTarget } from './_lib/owner.js';
import { buildTestFlexMessage } from '../shared/line-flex.js';

export const POST = handle(async (request) => {
  const { ownerVerified } = await requireUser(request);

  const body = (await request.json().catch(() => ({}))) as { lineUserId?: string };
  // 只有通過 ALLOWED_UIDS 的本人可以指定其他 LINE User ID，其餘一律送到伺服器設定的 LINE_USER_ID
  const targetUserId = resolveLineTestTarget(body.lineUserId, env('LINE_USER_ID'), ownerVerified);
  const appBaseUrl = env('APP_BASE_URL') || request.headers.get('origin') || undefined;

  const flex = buildTestFlexMessage(appBaseUrl);
  await pushLineMessages(targetUserId, [flex]);

  return json({ ok: true, sentAt: Date.now() });
});
