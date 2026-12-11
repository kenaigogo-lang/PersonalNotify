import { describe, expect, it } from 'vitest';
import {
  diffEventFields,
  findMatchingEvent,
  isSameEvent,
  mergeEventUpdate,
  normalizeEventDate,
  selectPendingNewEvents,
  titleSimilarity,
  venuesCompatible,
} from './event-merge.js';
import type { TrackedEvent } from './types.js';

const NOW = Date.parse('2026-12-11T02:00:00Z'); // 台灣 12/11 10:00

const ev = (over: Partial<TrackedEvent> = {}): TrackedEvent => ({
  id: 'a1_x',
  artistId: 'a1',
  artistName: '測試歌手',
  title: '測試歌手 2027 巡迴演唱會 台北站',
  eventType: 'concert',
  city: '台北市',
  venue: '台北小巨蛋',
  eventDate: '2027-03-14',
  sourceUrl: 'https://news.example/1',
  summary: '',
  notifiedNew: true,
  notifiedBefore1d: false,
  notifiedBefore1h: false,
  detectedAt: NOW - 86_400_000,
  ...over,
});

describe('normalizeEventDate / venuesCompatible / titleSimilarity', () => {
  it('日期統一成 YYYY-MM-DD，區間取第一天', () => {
    expect(normalizeEventDate('2027/3/14')).toBe('2027-03-14');
    expect(normalizeEventDate('2027年3月14日')).toBe('2027-03-14');
    expect(normalizeEventDate('2027-03-14 至 2027-03-15')).toBe('2027-03-14');
    expect(normalizeEventDate('')).toBe('');
  });

  it('場地寫法略有不同也算相同', () => {
    expect(venuesCompatible('臺北小巨蛋', '台北小巨蛋')).toBe(true);
    expect(venuesCompatible('台北小巨蛋 主場館', '台北小巨蛋')).toBe(true);
    expect(venuesCompatible('Zepp New Taipei', '台北小巨蛋')).toBe(false);
    expect(venuesCompatible('', '台北小巨蛋')).toBe(false);
  });

  it('標題相似度', () => {
    expect(titleSimilarity('LiSA 台北演唱會', 'LiSA 台北演唱會')).toBe(1);
    expect(titleSimilarity('LiSA 台北演唱會', '完全不同的東西')).toBeLessThan(0.2);
  });
});

describe('isSameEvent', () => {
  const base = ev();

  it('同藝人同日期同場地、標題寫法不同 → 同一場（以前會重複通知）', () => {
    expect(isSameEvent(base, { artistId: 'a1', title: '測試歌手台北小巨蛋開唱', eventDate: '2027/03/14', venue: '臺北小巨蛋' })).toBe(true);
  });

  it('相容舊 ID 與來源網址', () => {
    expect(isSameEvent(base, { artistId: 'a1', title: '完全不同', legacyId: 'a1_x' })).toBe(true);
    expect(isSameEvent(base, { artistId: 'a1', title: '完全不同', sourceUrl: 'https://news.example/1' })).toBe(true);
  });

  it('不同藝人一定不是同一場', () => {
    expect(isSameEvent(base, { artistId: 'a2', title: base.title, eventDate: base.eventDate, legacyId: 'a1_x' })).toBe(false);
  });

  it('同一天但兩邊場地明顯不同 → 不同場', () => {
    expect(isSameEvent(base, { artistId: 'a1', title: '測試歌手見面會', eventDate: '2027-03-14', venue: 'Legacy Taipei' })).toBe(false);
  });

  it('同一天、新報導沒寫場地 → 同一場', () => {
    expect(isSameEvent(base, { artistId: 'a1', title: '測試歌手開唱', eventDate: '2027-03-14' })).toBe(true);
  });

  it('連續兩天同場地的多日場次 → 同一檔', () => {
    expect(isSameEvent(base, { artistId: 'a1', title: '測試歌手 2027 巡迴 台北站 第二場', eventDate: '2027-03-15', venue: '台北小巨蛋' })).toBe(true);
  });

  it('日期差很多 → 不同場', () => {
    expect(isSameEvent(base, { artistId: 'a1', title: base.title, eventDate: '2027-08-01', venue: '台北小巨蛋' })).toBe(false);
  });

  it('首波官宣沒日期，之後報導有日期：靠場地＋標題對上', () => {
    const first = ev({ eventDate: undefined, venue: '台北小巨蛋', title: '測試歌手 2027 巡迴演唱會 台北站' });
    expect(isSameEvent(first, { artistId: 'a1', title: '測試歌手巡迴演唱會台北站開賣', eventDate: '2027-03-14', venue: '台北小巨蛋' })).toBe(true);
  });

  it('沒日期也沒場地、標題不像 → 不同場', () => {
    const first = ev({ eventDate: undefined, venue: undefined });
    expect(isSameEvent(first, { artistId: 'a1', title: '測試歌手 新北耶誕城 嘉賓' })).toBe(false);
  });

  it('findMatchingEvent 回傳第一筆符合的', () => {
    const list = [ev({ id: 'other', artistId: 'a9' }), base];
    expect(findMatchingEvent(list, { artistId: 'a1', title: 'x', legacyId: 'a1_x' })?.id).toBe('a1_x');
    expect(findMatchingEvent(list, { artistId: 'a3', title: 'x' })).toBeUndefined();
  });
});

describe('mergeEventUpdate', () => {
  it('補上原本空白的開賣時間、場地、售票平台，城市從待公布改成實際城市', () => {
    const old = ev({ ticketSaleTime: undefined, venue: undefined, ticketPlatform: undefined, city: '台灣（縣市待公布）' });
    const { event, changes } = mergeEventUpdate(
      old,
      { ticketSaleTime: '2026-12-20T12:00:00+08:00', venue: '台北小巨蛋', ticketPlatform: 'KKTIX', city: '台北市' },
      NOW
    );
    expect(event.ticketSaleTime).toBe('2026-12-20T12:00:00+08:00');
    expect(event.venue).toBe('台北小巨蛋');
    expect(event.ticketPlatform).toBe('KKTIX');
    expect(event.city).toBe('台北市');
    expect(changes).toHaveLength(4);
    expect(old.ticketSaleTime).toBeUndefined(); // 不改動原物件
  });

  it('開賣時間變更（延期）→ 更新並重設兩個提醒', () => {
    const old = ev({ ticketSaleTime: '2026-12-15T12:00:00+08:00', notifiedBefore1d: true, notifiedBefore1h: false });
    const { event, changes } = mergeEventUpdate(old, { ticketSaleTime: '2026-12-22T12:00:00+08:00' }, NOW);
    expect(event.ticketSaleTime).toBe('2026-12-22T12:00:00+08:00');
    expect(event.notifiedBefore1d).toBe(false);
    expect(event.notifiedBefore1h).toBe(false);
    expect(changes[0]).toContain('提醒重設');
  });

  it('同一個開賣時間（不同時區寫法）不算變更', () => {
    const old = ev({ ticketSaleTime: '2026-12-15T12:00:00+08:00', notifiedBefore1d: true });
    const { event, changes } = mergeEventUpdate(old, { ticketSaleTime: '2026-12-15T04:00:00Z' }, NOW);
    expect(changes).toEqual([]);
    expect(event).toBe(old);
  });

  it('不接受已經過去的開賣時間，也不覆蓋已有的場地與日期', () => {
    const old = ev({ ticketSaleTime: undefined });
    const { changes } = mergeEventUpdate(
      old,
      { ticketSaleTime: '2026-12-01T12:00:00+08:00', venue: '別的場地', eventDate: '2027-05-01' },
      NOW
    );
    expect(changes).toEqual([]);
  });
});

describe('selectPendingNewEvents', () => {
  it('挑出未通知、未關閉、日期未過的活動', () => {
    const list = [
      ev({ id: 'sent', notifiedNew: true }),
      ev({ id: 'pending', notifiedNew: false }),
      ev({ id: 'dismissed', notifiedNew: false, dismissed: true }),
      ev({ id: 'past', notifiedNew: false, eventDate: '2026-12-01' }),
      ev({ id: 'today', notifiedNew: false, eventDate: '2026-12-11' }),
    ];
    expect(selectPendingNewEvents(list, NOW).map((e) => e.id).sort()).toEqual(['pending', 'today']);
  });

  it('沒日期的只補送 30 天內偵測到的', () => {
    const list = [
      ev({ id: 'recent', notifiedNew: false, eventDate: undefined, detectedAt: NOW - 5 * 86_400_000 }),
      ev({ id: 'old', notifiedNew: false, eventDate: undefined, detectedAt: NOW - 40 * 86_400_000 }),
    ];
    expect(selectPendingNewEvents(list, NOW).map((e) => e.id)).toEqual(['recent']);
  });
});

describe('diffEventFields', () => {
  it('只列出有變動的欄位，不含 id', () => {
    const before = ev({ ticketSaleTime: undefined });
    const after = { ...before, ticketSaleTime: '2026-12-20T12:00:00+08:00', notifiedNew: true };
    expect(diffEventFields(before, { ...after, notifiedNew: before.notifiedNew })).toEqual({
      ticketSaleTime: '2026-12-20T12:00:00+08:00',
    });
    expect(diffEventFields(before, before)).toEqual({});
  });
});
