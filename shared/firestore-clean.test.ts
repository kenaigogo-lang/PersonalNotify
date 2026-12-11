import { describe, expect, it } from 'vitest';
import { stripUndefined } from './firestore-clean.js';

describe('stripUndefined', () => {
  it('drops undefined fields but keeps empty strings, null, false and 0', () => {
    const cleaned = stripUndefined({
      title: '程予希見面會',
      venue: undefined,
      ticketSaleTime: undefined,
      ticketPlatform: '',
      dismissed: false,
      count: 0,
      note: null,
    });
    expect(cleaned).toEqual({ title: '程予希見面會', ticketPlatform: '', dismissed: false, count: 0, note: null });
    expect('venue' in cleaned).toBe(false);
  });
});
