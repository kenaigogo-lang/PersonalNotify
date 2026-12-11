import { describe, expect, it } from 'vitest';
import { pruneSeenArticles, readSeenArticles, SEEN_ARTICLE_MAX_AGE_MS } from './seen-articles.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 11);

describe('readSeenArticles', () => {
  it('reads timed entries and treats legacy hashes as seen now', () => {
    const seen = readSeenArticles({ entries: { a: NOW - DAY, bad: 'x' }, hashes: ['a', 'b'] }, NOW);
    expect(seen.get('a')).toBe(NOW - DAY);
    expect(seen.get('b')).toBe(NOW);
    expect(seen.has('bad')).toBe(false);
  });

  it('returns an empty map for a missing document', () => {
    expect(readSeenArticles(undefined, NOW).size).toBe(0);
  });
});

describe('pruneSeenArticles', () => {
  it('drops articles not seen for 30 days', () => {
    const seen = new Map([
      ['fresh', NOW - DAY],
      ['edge', NOW - SEEN_ARTICLE_MAX_AGE_MS],
      ['old', NOW - SEEN_ARTICLE_MAX_AGE_MS - 1],
    ]);
    expect(Object.keys(pruneSeenArticles(seen, NOW)).sort()).toEqual(['edge', 'fresh']);
  });

  it('keeps only the newest entries when over the cap', () => {
    const seen = new Map([
      ['a', NOW - 3 * DAY],
      ['b', NOW - DAY],
      ['c', NOW - 2 * DAY],
    ]);
    expect(Object.keys(pruneSeenArticles(seen, NOW, SEEN_ARTICLE_MAX_AGE_MS, 2))).toEqual(['b', 'c']);
  });
});
