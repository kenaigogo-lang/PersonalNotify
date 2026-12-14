import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  buildFeedbackReply,
  createLineReply,
  handleLineEvents,
  resolveOwnerUid,
  verifyLineSignature,
  type FeedbackStore,
} from './line-webhook.js';

const SECRET = 'test-channel-secret';
const OWNER = 'U' + 'a'.repeat(32);
const sign = (body: string, secret = SECRET) => createHmac('sha256', secret).update(body, 'utf8').digest('base64');

const fakeStore = () => {
  const calls: string[] = [];
  const store: FeedbackStore = {
    setGameMuted: vi.fn(async (uid, id, muted) => {
      calls.push(`game ${uid} ${id} ${muted}`);
      return id === 'missing' ? null : 'Elden Ring';
    }),
    setEventDismissed: vi.fn(async (uid, id, dismissed) => {
      calls.push(`event ${uid} ${id} ${dismissed}`);
      return 'Aimer 台北場';
    }),
  };
  return { store, calls };
};

const postback = (data: string, userId = OWNER, extra: Record<string, unknown> = {}) => ({
  type: 'postback',
  replyToken: 'rt-1',
  source: { type: 'user', userId },
  postback: { data },
  ...extra,
});

describe('verifyLineSignature', () => {
  const body = JSON.stringify({ destination: 'x', events: [] });

  it('accepts a correct signature', () => {
    expect(verifyLineSignature(body, sign(body), SECRET)).toBe(true);
  });

  it('rejects a wrong, missing or tampered signature', () => {
    expect(verifyLineSignature(body, sign(body, 'other'), SECRET)).toBe(false);
    expect(verifyLineSignature(body, null, SECRET)).toBe(false);
    expect(verifyLineSignature(body + ' ', sign(body), SECRET)).toBe(false);
    expect(verifyLineSignature(body, 'short', SECRET)).toBe(false);
    expect(verifyLineSignature(body, sign(body), '')).toBe(false);
  });
});

describe('resolveOwnerUid', () => {
  it('prefers TARGET_FIREBASE_UID, then a single allowed UID', () => {
    expect(resolveOwnerUid('uid-t', ['a', 'b'])).toBe('uid-t');
    expect(resolveOwnerUid(undefined, ['a'])).toBe('a');
    expect(resolveOwnerUid('', ['a', 'b'])).toBeNull();
    expect(resolveOwnerUid(undefined, [])).toBeNull();
  });
});

describe('handleLineEvents', () => {
  it('mutes a game and replies with an undo quick reply', async () => {
    const { store, calls } = fakeStore();
    const reply = vi.fn(async () => {});
    const out = await handleLineEvents({
      events: [postback('pn1&a=mute_game&id=steam_1')],
      ownerLineUserId: OWNER,
      uid: 'uid-1',
      store,
      reply,
    });
    expect(calls).toEqual(['game uid-1 steam_1 true']);
    expect(out[0].status).toBe('applied');
    expect(reply).toHaveBeenCalledTimes(1);
    const [token, messages] = reply.mock.calls[0] as unknown as [string, Array<Record<string, any>>];
    expect(token).toBe('rt-1');
    expect(messages[0].text).toContain('已靜音「Elden Ring」');
    expect(messages[0].quickReply.items[0].action.data).toBe('pn1&a=unmute_game&id=steam_1');
  });

  it('stops and resumes event reminders', async () => {
    const { store, calls } = fakeStore();
    await handleLineEvents({
      events: [postback('pn1&a=stop_event&id=art_1_x'), postback('pn1&a=resume_event&id=art_1_x')],
      ownerLineUserId: OWNER,
      uid: 'uid-1',
      store,
      reply: async () => {},
    });
    expect(calls).toEqual(['event uid-1 art_1_x true', 'event uid-1 art_1_x false']);
  });

  it('ignores other users, other event types and unknown data', async () => {
    const { store, calls } = fakeStore();
    const reply = vi.fn(async () => {});
    const out = await handleLineEvents({
      events: [
        postback('pn1&a=mute_game&id=steam_1', 'U' + 'b'.repeat(32)),
        { type: 'message', replyToken: 'rt', source: { userId: OWNER } },
        postback('something-else'),
      ],
      ownerLineUserId: OWNER,
      uid: 'uid-1',
      store,
      reply,
    });
    expect(calls).toEqual([]);
    expect(reply).not.toHaveBeenCalled();
    expect(out.map((o) => o.status)).toEqual(['ignored', 'ignored', 'ignored']);
  });

  it('ignores everything when the owner LINE ID is not configured', async () => {
    const { store, calls } = fakeStore();
    await handleLineEvents({
      events: [postback('pn1&a=mute_game&id=steam_1')],
      ownerLineUserId: '',
      uid: 'uid-1',
      store,
      reply: async () => {},
    });
    expect(calls).toEqual([]);
  });

  it('reports a missing item and skips the reply for redelivered events', async () => {
    const { store } = fakeStore();
    const reply = vi.fn(async () => {});
    const out = await handleLineEvents({
      events: [
        postback('pn1&a=mute_game&id=missing'),
        postback('pn1&a=mute_game&id=steam_2', OWNER, { deliveryContext: { isRedelivery: true } }),
      ],
      ownerLineUserId: OWNER,
      uid: 'uid-1',
      store,
      reply,
    });
    expect(out.map((o) => o.status)).toEqual(['not_found', 'applied']);
    expect(reply).toHaveBeenCalledTimes(1);
    const [, messages] = reply.mock.calls[0] as unknown as [string, Array<Record<string, any>>];
    expect(messages[0].text).toContain('找不到');
  });

  it('still applies the change when the reply fails', async () => {
    const { store, calls } = fakeStore();
    const out = await handleLineEvents({
      events: [postback('pn1&a=mute_game&id=steam_1')],
      ownerLineUserId: OWNER,
      uid: 'uid-1',
      store,
      reply: async () => {
        throw new Error('boom');
      },
    });
    expect(calls).toHaveLength(1);
    expect(out[0].status).toBe('applied');
  });
});

describe('buildFeedbackReply', () => {
  it('adds no undo button after an undo', () => {
    const msg = buildFeedbackReply({ action: 'unmute_game', id: 'x' }, 'Elden Ring');
    expect(msg.quickReply).toBeUndefined();
  });
});

describe('createLineReply', () => {
  it('posts to the reply endpoint with the token', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    await createLineReply('tok', fetchImpl as unknown as typeof fetch)('rt', [{ type: 'text', text: 'hi' }]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.line.me/v2/bot/message/reply');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual({ replyToken: 'rt', messages: [{ type: 'text', text: 'hi' }] });
  });

  it('throws on an error status', async () => {
    const fetchImpl = vi.fn(async () => new Response('bad', { status: 400 }));
    await expect(createLineReply('tok', fetchImpl as unknown as typeof fetch)('rt', [])).rejects.toThrow('400');
  });
});
