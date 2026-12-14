import { describe, expect, it } from 'vitest';
import { buildFeedbackButton, decodeFeedbackData, encodeFeedbackData, feedbackReplyText } from './line-feedback.js';

describe('postback data', () => {
  it('encodes and decodes a mute command', () => {
    const data = encodeFeedbackData({ action: 'mute_game', id: 'steam_1245620' });
    expect(data).toBe('pn1&a=mute_game&id=steam_1245620');
    expect(decodeFeedbackData(data)).toEqual({ action: 'mute_game', id: 'steam_1245620' });
  });

  it('keeps non-ASCII ids intact', () => {
    const data = encodeFeedbackData({ action: 'stop_event', id: 'art_1_薩爾達abc' });
    expect(data).not.toBeNull();
    expect(decodeFeedbackData(data)).toEqual({ action: 'stop_event', id: 'art_1_薩爾達abc' });
  });

  it('rejects unsafe or unknown input', () => {
    expect(encodeFeedbackData({ action: 'mute_game', id: 'users/x' })).toBeNull();
    expect(encodeFeedbackData({ action: 'mute_game', id: '' })).toBeNull();
    expect(encodeFeedbackData({ action: 'mute_game', id: 'x'.repeat(400) })).toBeNull();
    expect(decodeFeedbackData('a=mute_game&id=x')).toBeNull();
    expect(decodeFeedbackData('pn1&a=delete_all&id=x')).toBeNull();
    expect(decodeFeedbackData('pn1&a=mute_game&id=a%2Fb')).toBeNull();
    expect(decodeFeedbackData(undefined)).toBeNull();
  });
});

describe('buildFeedbackButton', () => {
  it('builds a postback button within LINE limits', () => {
    const btn = buildFeedbackButton({ action: 'mute_game', id: 'psn_1' }, '不再通知這款', '不再通知：遊戲');
    expect(btn).toMatchObject({
      type: 'button',
      action: { type: 'postback', label: '不再通知這款', data: 'pn1&a=mute_game&id=psn_1', displayText: '不再通知：遊戲' },
    });
  });

  it('returns null for an invalid id', () => {
    expect(buildFeedbackButton({ action: 'mute_game', id: 'a/b' }, 'x', 'y')).toBeNull();
  });
});

describe('feedbackReplyText', () => {
  it('names the item', () => {
    expect(feedbackReplyText({ action: 'mute_game', id: 'x' }, 'Elden Ring')).toContain('已靜音「Elden Ring」');
    expect(feedbackReplyText({ action: 'stop_event', id: 'x' }, 'Aimer 台北場')).toContain('已停止「Aimer 台北場」');
  });
});
