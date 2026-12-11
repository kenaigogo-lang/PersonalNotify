import { describe, expect, it } from 'vitest';
import {
  isGameOwned,
  normalizeGameTitle,
  resolveLastNotifiedPriceAfterCheck,
  shouldNotifyDeal,
} from './dedup.js';
import type { GameRankRecord, OwnedGameRecord } from './types.js';

describe('normalizeGameTitle', () => {
  it('normalizes case, punctuation, edition suffixes, and roman numerals', () => {
    expect(normalizeGameTitle('FINAL FANTASY VII (PS5)')).toBe('finalfantasy7');
    expect(normalizeGameTitle('Final Fantasy 7')).toBe('finalfantasy7');
    expect(normalizeGameTitle('Elden Ring: Deluxe Edition')).toBe('eldenring');
    expect(normalizeGameTitle('薩爾達傳說：王國之淚（中文版）')).toBe('薩爾達傳說王國之淚');
    expect(normalizeGameTitle('女神異聞錄5 皇家版 決定版')).toBe('女神異聞錄5皇家版');
  });

  it('keeps remake / remaster markers so they count as different games', () => {
    expect(normalizeGameTitle('FINAL FANTASY VII REMAKE (PS5)')).toBe('finalfantasy7remake');
    expect(normalizeGameTitle('Final Fantasy VII')).not.toBe(normalizeGameTitle('Final Fantasy VII Remake'));
    expect(normalizeGameTitle('Persona 3 Reload')).not.toBe(normalizeGameTitle('Persona 3'));
    expect(normalizeGameTitle('Dark Souls Remastered')).toBe('darksoulsremastered');
    expect(normalizeGameTitle('惡靈古堡4 重製版')).toBe('惡靈古堡4重製版');
    expect(normalizeGameTitle('Resident Evil 4 (Remake)')).toBe('residentevil4remake');
  });
});

describe('isGameOwned', () => {
  const ownedGames: OwnedGameRecord[] = [
    {
      id: 'steam_1245620',
      title: 'ELDEN RING',
      normalizedTitle: 'eldenring',
      platform: 'PC',
      source: 'steam',
      externalIds: { steamAppId: 1245620, igdbId: 119133 },
      addedAt: 1,
    },
    {
      id: 'own_switch_1',
      title: 'Hollow Knight',
      normalizedTitle: 'hollowknight',
      platform: 'SWITCH',
      source: 'manual',
      addedAt: 2,
    },
  ];

  const gameRankGames: GameRankRecord[] = [
    {
      id: 'gr_1',
      title: '薩爾達傳說：王國之淚',
      platform: 'SWITCH',
      score: 10,
      comment: '#神作',
    },
    {
      id: 'gr_2',
      title: 'Persona 5 Royal',
      platform: 'PS',
      score: 9.5,
      comment: '#音樂好聽',
    },
  ];

  it('matches by platform ID first', () => {
    const res = isGameOwned(
      { title: '艾爾登法環', platform: 'PC', externalIds: { steamAppId: 1245620 } },
      ownedGames,
      gameRankGames
    );
    expect(res.owned).toBe(true);
    expect(res.reason).toBe('platform_id');
  });

  it('matches a Switch game when any region id is the same', () => {
    const res = isGameOwned(
      { title: '某遊戲', platform: 'SWITCH', externalIds: { switchNsuid: '70010000096248' } },
      [
        {
          id: 'own_switch_2',
          title: 'Another name',
          normalizedTitle: 'anothername',
          platform: 'SWITCH',
          source: 'manual',
          externalIds: { switchNsuid: '70010000049989', switchNsuidByRegion: { JP: '70010000096248' } },
          addedAt: 3,
        },
      ],
      []
    );
    expect(res.owned).toBe(true);
    expect(res.reason).toBe('platform_id');
  });

  it('matches across platforms via IGDB ID', () => {
    const res = isGameOwned(
      { title: '艾爾登法環 PS5', platform: 'PS', externalIds: { igdbId: 119133 } },
      ownedGames,
      gameRankGames
    );
    expect(res.owned).toBe(true);
    expect(res.reason).toBe('igdb_id');
  });

  it('matches against GameRank played backups by normalized title', () => {
    const res = isGameOwned(
      { title: '薩爾達傳說 王國之淚 (Switch 中文版)', platform: 'SWITCH' },
      ownedGames,
      gameRankGames
    );
    expect(res.owned).toBe(true);
    expect(res.reason).toBe('gamerank_played');
    expect(res.matchedSource).toBe('gamerank');
  });

  it('does not treat a remake as owned just because the original was played', () => {
    const res = isGameOwned(
      { title: 'Hollow Knight Remastered', platform: 'PS' },
      ownedGames,
      gameRankGames
    );
    expect(res.owned).toBe(false);
  });

  it('ignores a stale stored normalizedTitle from older rules', () => {
    const res = isGameOwned(
      { title: 'Final Fantasy VII Remake', platform: 'PS' },
      [
        {
          id: 'own_ff7',
          title: 'Final Fantasy VII',
          normalizedTitle: 'finalfantasy7remake',
          platform: 'PC',
          source: 'manual',
          addedAt: 3,
        },
      ],
      []
    );
    expect(res.owned).toBe(false);
  });

  it('returns false when game is neither owned nor played', () => {
    const res = isGameOwned(
      { title: 'Hades II', platform: 'PC', externalIds: { steamAppId: 1145350 } },
      ownedGames,
      gameRankGames
    );
    expect(res.owned).toBe(false);
  });
});

describe('shouldNotifyDeal', () => {
  it('triggers on discount threshold or target price', () => {
    expect(shouldNotifyDeal({ currentPriceTwd: 700, discountPercent: 30, defaultMinDiscount: 30 })).toBe(true);
    expect(
      shouldNotifyDeal({ currentPriceTwd: 590, discountPercent: 15, targetPriceTwd: 600, defaultMinDiscount: 40 })
    ).toBe(true);
    expect(
      shouldNotifyDeal({ currentPriceTwd: 590, discountPercent: 0, targetPriceTwd: 600, defaultMinDiscount: 40 })
    ).toBe(true);
  });

  it('does not trigger below the discount threshold, even at an all-time low', () => {
    expect(shouldNotifyDeal({ currentPriceTwd: 750, discountPercent: 25, defaultMinDiscount: 30 })).toBe(false);
  });

  it('uses the per-game discount threshold over the default', () => {
    expect(
      shouldNotifyDeal({ currentPriceTwd: 500, discountPercent: 50, minDiscountPercent: 60, defaultMinDiscount: 30 })
    ).toBe(false);
    expect(
      shouldNotifyDeal({ currentPriceTwd: 800, discountPercent: 20, minDiscountPercent: 20, defaultMinDiscount: 30 })
    ).toBe(true);
  });

  it('notifies only once per sale, even if the price drops further', () => {
    expect(
      shouldNotifyDeal({ currentPriceTwd: 450, discountPercent: 50, defaultMinDiscount: 30, lastNotifiedPriceTwd: 450 })
    ).toBe(false);
    expect(
      shouldNotifyDeal({ currentPriceTwd: 300, discountPercent: 70, defaultMinDiscount: 30, lastNotifiedPriceTwd: 450 })
    ).toBe(false);
  });

  it('respects muted flag', () => {
    expect(
      shouldNotifyDeal({ currentPriceTwd: 100, discountPercent: 90, defaultMinDiscount: 30, muted: true })
    ).toBe(false);
  });
});

describe('resolveLastNotifiedPriceAfterCheck', () => {
  it('clears the record when the sale ends, so the next sale notifies again', () => {
    const afterSaleEnds = resolveLastNotifiedPriceAfterCheck({
      lastNotifiedPriceTwd: 500,
      lastNotifiedDiscountPercent: 50,
      currentPriceTwd: 1000,
      discountPercent: 0,
    });
    expect(afterSaleEnds).toBeNull();
    expect(
      shouldNotifyDeal({
        currentPriceTwd: 500,
        discountPercent: 50,
        defaultMinDiscount: 30,
        lastNotifiedPriceTwd: afterSaleEnds,
      })
    ).toBe(true);
  });

  it('clears the record when the sale ends even if the regular price was cut below the sale price', () => {
    expect(
      resolveLastNotifiedPriceAfterCheck({
        lastNotifiedPriceTwd: 700,
        lastNotifiedDiscountPercent: 30,
        currentPriceTwd: 600,
        discountPercent: 0,
      })
    ).toBeNull();
  });

  it('keeps the record during an ongoing sale, whatever the price does', () => {
    for (const price of [505, 500, 300]) {
      expect(
        resolveLastNotifiedPriceAfterCheck({
          lastNotifiedPriceTwd: 500,
          lastNotifiedDiscountPercent: 50,
          currentPriceTwd: price,
          discountPercent: 50,
        })
      ).toBe(500);
    }
  });

  it('keeps a target-price alert on a permanent price cut so it does not repeat daily', () => {
    expect(
      resolveLastNotifiedPriceAfterCheck({
        lastNotifiedPriceTwd: 450,
        lastNotifiedDiscountPercent: 0,
        currentPriceTwd: 450,
        discountPercent: 0,
      })
    ).toBe(450);
    expect(
      resolveLastNotifiedPriceAfterCheck({
        lastNotifiedPriceTwd: 450,
        currentPriceTwd: 450,
        discountPercent: 0,
      })
    ).toBe(450);
  });

  it('falls back to price comparison for older records without the discount field', () => {
    expect(
      resolveLastNotifiedPriceAfterCheck({ lastNotifiedPriceTwd: 500, currentPriceTwd: 1000, discountPercent: 0 })
    ).toBeNull();
  });
});
