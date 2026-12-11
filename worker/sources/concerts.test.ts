import { describe, expect, it } from 'vitest';
import { buildGoogleNewsQuery, parseGoogleNewsRss } from './concerts.js';

describe('parseGoogleNewsRss', () => {
  it('parses Google News RSS items and strips HTML / CDATA cleanly', () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <item>
          <title><![CDATA[Aimer 宣布 2026 台北小巨蛋開唱！售票時間曝光]]></title>
          <link>https://news.google.com/rss/articles/abc123</link>
          <pubDate>Thu, 26 Nov 2026 02:00:00 GMT</pubDate>
          <description><![CDATA[<a href="https://example.com">Aimer 台北演唱會</a> 將於下週六中午 12 點拓元開賣。]]></description>
        </item>
      </channel></rss>`;

    const items = parseGoogleNewsRss(sampleXml);
    expect(items).toHaveLength(1);
    expect(items[0].title).toContain('Aimer 宣布 2026 台北小巨蛋開唱');
    expect(items[0].link).toBe('https://news.google.com/rss/articles/abc123');
    expect(items[0].description).toContain('拓元開賣');
    expect(items[0].description).not.toContain('<a');
  });
});

describe('buildGoogleNewsQuery', () => {
  it('uses competition and appearance words for athletes', () => {
    const q = buildGoogleNewsQuery({ name: '張博雅', aliases: [], category: 'athlete' });
    expect(q).toContain('"張博雅"');
    expect(q).toContain('公開賽');
    expect(q).toContain('全大運');
    expect(q).toContain('代言');
    expect(q).not.toContain('演唱會');
    expect(q.endsWith('when:14d')).toBe(true);
  });

  it('keeps concert words for singers', () => {
    const q = buildGoogleNewsQuery({ name: 'Aimer', aliases: ['エメ'], category: 'singer' });
    expect(q).toContain('("Aimer" OR "エメ")');
    expect(q).toContain('演唱會');
    expect(q).not.toContain('公開賽');
  });

  it('uses signing, expo and endorsement words for idols', () => {
    const q = buildGoogleNewsQuery({ name: '河北彩花', aliases: ['Saika Kawakita'], category: 'idol' });
    expect(q).toContain('("河北彩花" OR "Saika Kawakita")');
    for (const term of ['簽名會', '紅人展', '成人展', '代言', '一日店長', '快閃店', '開幕']) {
      expect(q).toContain(term);
    }
    expect(q).not.toContain('演唱會');
  });
});
