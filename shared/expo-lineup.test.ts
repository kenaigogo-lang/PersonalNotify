import { describe, expect, it } from 'vitest';
import { findArtistMentions, htmlToPlainText, isRecentArticle, resolveNewsLink } from './expo-lineup.js';

const idols = [
  { id: 'a1', name: '河北彩花', aliases: ['Saika Kawakita', '河北彩伽'] },
  { id: 'a2', name: '本庄鈴', aliases: ['Suzu Honjo', '本庄 鈴'] },
  { id: 'a3', name: '新有菜', aliases: ['Arina Arata', '橋本有菜'] },
];

describe('findArtistMentions', () => {
  it('finds idols named only in the article body, with an excerpt', () => {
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

describe('resolveNewsLink', () => {
  it('extracts the article address from a Bing news link', () => {
    const link =
      'http://www.bing.com/news/apiclick.aspx?ref=FexRss&aid=&tid=abc&url=https%3a%2f%2fwww.example.com%2fnews%2f123&c=1';
    expect(resolveNewsLink(link)).toBe('https://www.example.com/news/123');
  });

  it('keeps ordinary links and rejects other schemes', () => {
    expect(resolveNewsLink('https://news.example.tw/a/1')).toBe('https://news.example.tw/a/1');
    expect(resolveNewsLink('http://www.bing.com/news/apiclick.aspx?url=javascript%3aalert(1)')).toBeNull();
    expect(resolveNewsLink('not a url')).toBeNull();
  });
});

describe('htmlToPlainText', () => {
  it('drops scripts, styles and tags', () => {
    const html = '<html><script>var x="河北彩花";</script><style>p{}</style><p>紅人展&nbsp;<b>本庄鈴</b></p></html>';
    const text = htmlToPlainText(html);
    expect(text).toBe('紅人展 本庄鈴');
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
