import { describe, expect, it, vi } from 'vitest';
import { fetchLineMonthlyUsage, isRetryableLineStatus, pushLineWithRetry } from './line-api.js';

const response = (status: number, body = '', headers: Record<string, string> = {}) =>
  new Response(body, { status, headers });

const baseReq = {
  token: 'tok',
  to: 'Uabc',
  messages: [{ type: 'text', text: 'hi' }],
  sleep: async () => {},
};

describe('pushLineWithRetry', () => {
  it('sends once when LINE accepts the first request', async () => {
    const fetchImpl = vi.fn(async () => response(200, '{}'));
    const res = await pushLineWithRetry({ ...baseReq, fetchImpl });
    expect(res).toMatchObject({ ok: true, attempts: 1, alreadyAccepted: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries 5xx and reuses the same X-Line-Retry-Key', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response(500, 'oops'))
      .mockResolvedValueOnce(response(503, 'busy'))
      .mockResolvedValueOnce(response(200, '{}'));
    const res = await pushLineWithRetry({ ...baseReq, fetchImpl, retryKey: 'key-1' });
    expect(res).toMatchObject({ ok: true, attempts: 3 });
    const keys = fetchImpl.mock.calls.map(([, init]) => (init.headers as Record<string, string>)['X-Line-Retry-Key']);
    expect(keys).toEqual(['key-1', 'key-1', 'key-1']);
  });

  it('retries network errors and timeouts', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(response(200, '{}'));
    const res = await pushLineWithRetry({ ...baseReq, fetchImpl });
    expect(res).toMatchObject({ ok: true, attempts: 2 });
  });

  it('treats 409 after a retry as already delivered, not a duplicate send', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce(response(409, '{"message":"The retry key is already accepted"}'));
    const res = await pushLineWithRetry({ ...baseReq, fetchImpl });
    expect(res).toMatchObject({ ok: true, alreadyAccepted: true, attempts: 2 });
  });

  it('does not retry client errors such as a bad user ID', async () => {
    const fetchImpl = vi.fn(async () => response(400, 'invalid to'));
    const res = await pushLineWithRetry({ ...baseReq, fetchImpl });
    expect(res).toMatchObject({ ok: false, status: 400, attempts: 1, detail: 'invalid to' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('gives up after the retry limit and reports the last error', async () => {
    const fetchImpl = vi.fn(async () => response(502, 'bad gateway'));
    const sleep = vi.fn(async (_ms: number) => {});
    const res = await pushLineWithRetry({ ...baseReq, fetchImpl, sleep, maxRetries: 2, baseDelayMs: 100 });
    expect(res).toMatchObject({ ok: false, status: 502, attempts: 3 });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([100, 200]);
  });

  it('honours Retry-After on 429', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(response(429, 'slow down', { 'retry-after': '2' }))
      .mockResolvedValueOnce(response(200, '{}'));
    const sleep = vi.fn(async (_ms: number) => {});
    await pushLineWithRetry({ ...baseReq, fetchImpl, sleep });
    expect(sleep).toHaveBeenCalledWith(2000);
  });
});

describe('isRetryableLineStatus', () => {
  it('retries only network errors, 429 and 5xx', () => {
    expect([0, 429, 500, 503].every(isRetryableLineStatus)).toBe(true);
    expect([400, 401, 403, 409].some(isRetryableLineStatus)).toBe(false);
  });
});

describe('fetchLineMonthlyUsage', () => {
  it('returns totalUsage from LINE', async () => {
    const fetchImpl = vi.fn(async () => response(200, '{"totalUsage":42}'));
    await expect(fetchLineMonthlyUsage('tok', fetchImpl)).resolves.toBe(42);
  });

  it('returns null when LINE cannot be read', async () => {
    await expect(fetchLineMonthlyUsage('tok', vi.fn(async () => response(500)))).resolves.toBeNull();
    await expect(
      fetchLineMonthlyUsage('tok', vi.fn(async () => Promise.reject(new Error('down'))))
    ).resolves.toBeNull();
  });
});
