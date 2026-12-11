import { describe, expect, it } from 'vitest';
import { findArtistMentions, isRecentArticle } from './expo-lineup.js';

const idols = [
  { id: 'a1', name: '河北彩花', aliases: ['Saika Kawakita', '河北彩伽'] },
  { id: 'a2', name: '本庄鈴', aliases: ['Suzu Honjo', '本庄 鈴'] },
  { id: 'a3', name: '新有菜', aliases: ['Arina Arata', '橋本有菜'] },
];

describe('findArtistMentions', () => {
  it('finds idols named in an expo lineup headline, with an excerpt', () => {
    const text = '2026 台北國際紅人展名單公布，首日將有河北彩花、瀨戶環奈等人到場簽名。';
    const found = findArtistMentions(text, idols);
    expect(found.map((f) => f.artistId)).toEqual(['a1']);
    expect(found[0].excerpt).toContain('河北彩花');
  });

  it('matches aliases and names written with a space', () => {
    expect(findArtistMentions('本庄 鈴 來台', idols).map((f) => f.artistId)).toEqual(['a2']);
    expect(findArtistMentions('Guest: ARINA ARATA (JP)', idols).map((f) => f.artistId)).toEqual(['a3']);
  });

  it('does not match a Latin alias inside a longer word', () => {
    const short = [{ id: 'x', name: '凜', aliases: ['Rina'] }];
    expect(findArtistMentions('Carina and Marina', short)).toEqual([]);
  });

  it('returns nothing when no tracked idol is mentioned', () => {
    expect(findArtistMentions('紅人展售票資訊一次看', idols)).toEqual([]);
  });
});

describe('isRecentArticle', () => {
  const now = Date.parse('2026-12-11T00:00:00Z');
  it('keeps articles from the last 30 days and those without a date', () => {
    expect(isRecentArticle('Mon, 30 Nov 2026 02:00:00 GMT', now)).toBe(true);
    expect(isRecentArticle('Mon, 01 Sep 2026 02:00:00 GMT', now)).toBe(false);
    expect(isRecentArticle(undefined, now)).toBe(true);
  });
});
