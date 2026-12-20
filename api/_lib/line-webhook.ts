import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  decodeFeedbackData,
  encodeFeedbackData,
  feedbackReplyText,
  UNDO_ACTION,
  type FeedbackCommand,
} from '../../shared/line-feedback.js';

export const LINE_REPLY_ENDPOINT = 'https://api.line.me/v2/bot/message/reply';

/** 依 LINE 規格：以 Channel secret 對原始 body 做 HMAC-SHA256，Base64 後與 x-line-signature 比對 */
export const verifyLineSignature = (rawBody: string, signature: string | null, channelSecret: string): boolean => {
  if (!signature || !channelSecret) return false;
  const expected = createHmac('sha256', channelSecret).update(rawBody, 'utf8').digest();
  let given: Buffer;
  try {
    given = Buffer.from(signature, 'base64');
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
};

/** 決定要改哪個 Firebase 使用者的資料：優先 TARGET_FIREBASE_UID，其次 ALLOWED_UIDS 只有一個時用它 */
export const resolveOwnerUid = (targetUid: string | undefined, allowedUids: string[]): string | null => {
  const t = (targetUid || '').trim();
  if (t) return t;
  return allowedUids.length === 1 ? allowedUids[0] : null;
};

/** 實際寫入資料庫的動作；回傳項目名稱，找不到項目時回傳 null */
export interface FeedbackStore {
  setGameMuted(uid: string, id: string, muted: boolean): Promise<string | null>;
  setEventDismissed(uid: string, id: string, dismissed: boolean): Promise<string | null>;
}

export type ReplyFn = (replyToken: string, messages: unknown[]) => Promise<void>;

interface LineWebhookEvent {
  type?: string;
  replyToken?: string;
  source?: { type?: string; userId?: string };
  postback?: { data?: string };
  deliveryContext?: { isRedelivery?: boolean };
}

export interface FeedbackOutcome {
  status: 'applied' | 'not_found' | 'ignored';
  reason?: string;
  command?: FeedbackCommand;
}

export const applyFeedbackCommand = async (
  store: FeedbackStore,
  uid: string,
  cmd: FeedbackCommand
): Promise<string | null> => {
  switch (cmd.action) {
    case 'mute_game':
      return store.setGameMuted(uid, cmd.id, true);
    case 'unmute_game':
      return store.setGameMuted(uid, cmd.id, false);
    case 'stop_event':
      return store.setEventDismissed(uid, cmd.id, true);
    case 'resume_event':
      return store.setEventDismissed(uid, cmd.id, false);
  }
};

export const buildFeedbackReply = (cmd: FeedbackCommand, title: string | null): Record<string, unknown> => {
  if (title === null) {
    return { type: 'text', text: '找不到這個項目，可能已經從網站刪除了。' };
  }
  const undoData = encodeFeedbackData({ action: UNDO_ACTION[cmd.action], id: cmd.id });
  const isStop = cmd.action === 'mute_game' || cmd.action === 'stop_event';
  const message: Record<string, unknown> = { type: 'text', text: feedbackReplyText(cmd, title) };
  if (isStop && undoData) {
    message.quickReply = {
      items: [
        {
          type: 'action',
          action: { type: 'postback', label: '復原', data: undoData, displayText: '復原' },
        },
      ],
    };
  }
  return message;
};

export interface HandleEventsOptions {
  events: LineWebhookEvent[];
  ownerLineUserId: string;
  uid: string;
  store: FeedbackStore;
  reply: ReplyFn;
}

/**
 * 處理 webhook 裡的事件：只接受本人（LINE_USER_ID）按下的 PersonalNotify postback，
 * 其他事件（一般訊息、加好友、別人按的按鈕）一律忽略。
 */
export const handleLineEvents = async (opts: HandleEventsOptions): Promise<FeedbackOutcome[]> => {
  const outcomes: FeedbackOutcome[] = [];
  for (const ev of opts.events) {
    if (ev.type !== 'postback') {
      outcomes.push({ status: 'ignored', reason: `event type ${ev.type}` });
      continue;
    }
    if (!opts.ownerLineUserId || ev.source?.userId !== opts.ownerLineUserId) {
      outcomes.push({ status: 'ignored', reason: 'not owner' });
      continue;
    }
    const cmd = decodeFeedbackData(ev.postback?.data);
    if (!cmd) {
      outcomes.push({ status: 'ignored', reason: 'unknown postback data' });
      continue;
    }

    const title = await applyFeedbackCommand(opts.store, opts.uid, cmd);
    outcomes.push({ status: title === null ? 'not_found' : 'applied', command: cmd });

    // 重送的事件 replyToken 可能已失效；動作本身可重複執行，所以只略過回覆
    if (ev.replyToken && !ev.deliveryContext?.isRedelivery) {
      await opts.reply(ev.replyToken, [buildFeedbackReply(cmd, title)]).catch((err: unknown) => {
        console.warn('[line-webhook] 回覆訊息失敗：', (err as Error).message);
      });
    }
  }
  return outcomes;
};

/** 用 reply API 回覆（不計入每月推播額度） */
export const createLineReply =
  (token: string, fetchImpl: typeof fetch = fetch): ReplyFn =>
  async (replyToken, messages) => {
    const res = await fetchImpl(LINE_REPLY_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ replyToken, messages }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`LINE reply HTTP ${res.status}: ${detail.slice(0, 200)}`);
    }
  };
