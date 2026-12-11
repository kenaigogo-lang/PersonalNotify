import { describe, expect, it } from 'vitest';
import { canSendPush, evaluateQuota, getCurrentMonthKey, reconcileQuotaUsage, shouldSendFailureAlert } from './quota.js';

describe('quota helpers', () => {
  it('computes Taiwan timezone month key', () => {
    // 2026-01-31T17:00:00Z is 2026-02-01 01:00 in Asia/Taipei (UTC+8)
    const key = getCurrentMonthKey(new Date('2026-01-31T17:00:00Z'));
    expect(key).toBe('2026-02');
  });

  it('resets monthly usage automatically on new month', () => {
    const status = evaluateQuota(
      { monthlyLineCount: 195, monthlyLineLimit: 200, monthlyLineMonth: '2026-01' },
      new Date('2026-02-02T00:00:00Z')
    );
    expect(status.used).toBe(0);
    expect(status.remaining).toBe(200);
    expect(status.highPriorityOnly).toBe(false);
  });

  it('throttles normal pushes when reaching safety valve (170/200) while allowing high priority', () => {
    const status = evaluateQuota(
      { monthlyLineCount: 175, monthlyLineLimit: 200, monthlyLineMonth: '2026-03' },
      new Date('2026-03-10T04:00:00Z')
    );
    expect(status.highPriorityOnly).toBe(true);
    expect(canSendPush(status, 'normal', 1)).toBe(false);
    expect(canSendPush(status, 'high', 1)).toBe(true);
  });
});

describe('reconcileQuotaUsage', () => {
  const now = new Date('2026-12-11T03:00:00Z');

  it('raises the local count to the official LINE usage', () => {
    expect(reconcileQuotaUsage({ monthlyLineCount: 10, monthlyLineMonth: '2026-12' }, 15, now)).toEqual({
      monthlyLineMonth: '2026-12',
      monthlyLineCount: 15,
    });
  });

  it('never lowers the local count', () => {
    expect(reconcileQuotaUsage({ monthlyLineCount: 20, monthlyLineMonth: '2026-12' }, 15, now).monthlyLineCount).toBe(20);
  });

  it('starts from zero in a new month and keeps the local count when LINE is unreadable', () => {
    expect(reconcileQuotaUsage({ monthlyLineCount: 190, monthlyLineMonth: '2026-11' }, 3, now)).toEqual({
      monthlyLineMonth: '2026-12',
      monthlyLineCount: 3,
    });
    expect(reconcileQuotaUsage({ monthlyLineCount: 7, monthlyLineMonth: '2026-12' }, null, now).monthlyLineCount).toBe(7);
  });
});

describe('shouldSendFailureAlert', () => {
  const now = Date.UTC(2026, 11, 11, 12);
  it('alerts the first time and again after 12 hours', () => {
    expect(shouldSendFailureAlert(undefined, now)).toBe(true);
    expect(shouldSendFailureAlert(now - 13 * 3600_000, now)).toBe(true);
  });
  it('stays quiet within 12 hours of the last alert', () => {
    expect(shouldSendFailureAlert(now - 2 * 3600_000, now)).toBe(false);
  });
});
