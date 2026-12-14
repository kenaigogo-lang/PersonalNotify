/**
 * LINE 卡片上的「不再通知」回饋按鈕（postback）。
 * 按下後 LINE 會把 data 送到 /api/line-webhook，由伺服器把遊戲靜音或停止活動提醒。
 * data 上限 300 字元，所以只放動作與文件 ID，名稱等資訊由伺服器從資料庫讀取。
 */

export type FeedbackAction = 'mute_game' | 'unmute_game' | 'stop_event' | 'resume_event';

export interface FeedbackCommand {
  action: FeedbackAction;
  id: string;
}

const ACTIONS: readonly FeedbackAction[] = ['mute_game', 'unmute_game', 'stop_event', 'resume_event'];

/** 跟網站的「靜音」「停止提醒」相對應的復原動作 */
export const UNDO_ACTION: Record<FeedbackAction, FeedbackAction> = {
  mute_game: 'unmute_game',
  unmute_game: 'mute_game',
  stop_event: 'resume_event',
  resume_event: 'stop_event',
};

const POSTBACK_PREFIX = 'pn1';
const MAX_DATA_LENGTH = 300;
/** Firestore 文件 ID 不可含斜線；另外排除會讓 data 解析出錯的字元 */
const SAFE_ID = /^[^/&=\s]{1,200}$/;

export const encodeFeedbackData = (cmd: FeedbackCommand): string | null => {
  if (!ACTIONS.includes(cmd.action) || !SAFE_ID.test(cmd.id)) return null;
  const data = `${POSTBACK_PREFIX}&a=${cmd.action}&id=${encodeURIComponent(cmd.id)}`;
  return data.length <= MAX_DATA_LENGTH ? data : null;
};

export const decodeFeedbackData = (raw: unknown): FeedbackCommand | null => {
  if (typeof raw !== 'string' || raw.length > MAX_DATA_LENGTH) return null;
  if (!raw.startsWith(`${POSTBACK_PREFIX}&`)) return null;
  const params = new URLSearchParams(raw.slice(POSTBACK_PREFIX.length + 1));
  const action = params.get('a') as FeedbackAction | null;
  const id = params.get('id');
  if (!action || !ACTIONS.includes(action) || !id || !SAFE_ID.test(id)) return null;
  return { action, id };
};

/** 在 LINE 卡片 footer 放的「不再通知」按鈕；ID 不合法時回傳 null（不放按鈕） */
export const buildFeedbackButton = (
  cmd: FeedbackCommand,
  label: string,
  displayText: string
): Record<string, unknown> | null => {
  const data = encodeFeedbackData(cmd);
  if (!data) return null;
  return {
    type: 'button',
    style: 'link',
    height: 'sm',
    color: '#6B7280',
    action: {
      type: 'postback',
      label: label.slice(0, 20),
      data,
      displayText: displayText.slice(0, 300),
    },
  };
};

/** 按下按鈕後回覆的文字 */
export const feedbackReplyText = (cmd: FeedbackCommand, title: string): string => {
  const name = title.slice(0, 60);
  switch (cmd.action) {
    case 'mute_game':
      return `🔕 已靜音「${name}」，之後不會再通知這款遊戲的特價。要恢復可按下方「復原」，或到網站願望清單按「恢復通知」。`;
    case 'unmute_game':
      return `🔔 已恢復「${name}」的特價通知。`;
    case 'stop_event':
      return `🔕 已停止「${name}」的提醒。要恢復可按下方「復原」，或到網站藝人頁按「恢復提醒」。`;
    case 'resume_event':
      return `🔔 已恢復「${name}」的提醒。`;
  }
};
