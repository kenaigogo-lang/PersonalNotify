import { describe, expect, it } from 'vitest';
import type { WishlistGameRecord } from '../../shared/types.js';
import {
  evaluateWishlistQuote,
  markRemovedFromSource,
  recordPriceFetchFailure,
  sortDeals,
  type WishlistQuote,
} from './wishlist-eval.js';

const NOW = 1_800_000_000_000;
const baseItem = (over: Partial<WishlistGameRecord> = {}): WishlistGameRecord => ({
  id: 'psn_X',
  title: 'Test Game',
  normalizedTitle: 'testgame',
  platform: 'PS',
  source: 'psn',
  addedAt: 1,
  ...over,
});
const quote = (over: Partial<WishlistQuote> = {}): WishlistQuote => ({
  currentPriceTwd: 700,
  regularPriceTwd: 1000,
  discountPercent: 30,
  region: 'TW',
  storeUrl: 'https://store.example/x',
  priceTrackerUrl: null,
  ...over,
});
const run = (item: WishlistGameRecord, q: WishlistQuote, owned = false) =>
  evaluateWishlistQuote({
    item,
    quote: q,
    ownership: owned ? { owned: true, reason: 'owned_title', matchedTitle: 'T' } : { owned: false },
    config: { defaultMinDiscount: 30 },
    now: NOW,
    today: '2026-12-11',
  });

describe('evaluateWishlistQuote', () => {
  it('creates a card when the discount reaches the threshold', () => {
    const { updated, card } = run(baseItem(), quote());
    expect(card?.currentPriceTwd).toBe(700);
    expect(updated.currentBestPriceTwd).toBe(700);
    expect(updated.priceFetchFailCount).toBe(0);
    expect(updated.priceHistory).toHaveLength(1);
  });

  it('does not notify a tracked all-time low below the discount threshold', () => {
    const { updated, card } = run(baseItem({ lowestSeenPriceTwd: 900 }), quote({ currentPriceTwd: 800, discountPercent: 20 }));
    expect(updated.isHistoricalLow).toBe(true);
    expect(card).toBeNull();
  });

  it('does not notify a Steam ITAD all-time low below the discount threshold', () => {
    const { card } = run(
      baseItem({ platform: 'PC' }),
      quote({
        currentPriceTwd: 850,
        discountPercent: 15,
        externalHistoricalLow: { isHistoricalLow: true, historicalLowPriceTwd: 850 },
      })
    );
    expect(card).toBeNull();
  });

  it('notifies once per sale: no second card when the price drops further in the same sale', () => {
    const first = run(baseItem(), quote());
    expect(first.card).not.toBeNull();
    const notified = { ...first.updated, lastNotifiedPriceTwd: 700, lastNotifiedDiscountPercent: 30 };
    const deeper = run(notified, quote({ currentPriceTwd: 500, discountPercent: 50 }));
    expect(deeper.card).toBeNull();
    expect(deeper.updated.lastNotifiedPriceTwd).toBe(700);
  });

  it('notifies again in the next sale after the price returns to normal', () => {
    const notified = baseItem({ lastNotifiedPriceTwd: 700, lastNotifiedDiscountPercent: 30 });
    const saleOver = run(notified, quote({ currentPriceTwd: 1000, discountPercent: 0 }));
    expect(saleOver.card).toBeNull();
    expect(saleOver.updated.lastNotifiedPriceTwd).toBeNull();
    expect(saleOver.updated.lastNotifiedDiscountPercent).toBeNull();
    const nextSale = run(saleOver.updated, quote());
    expect(nextSale.card).not.toBeNull();
  });

  it('still notifies on the target price regardless of discount', () => {
    const { card } = run(baseItem({ targetPriceTwd: 900 }), quote({ currentPriceTwd: 890, discountPercent: 11 }));
    expect(card).not.toBeNull();
  });

  it('updates the price but gives no card for an owned game', () => {
    const { updated, card } = run(baseItem(), quote(), true);
    expect(card).toBeNull();
    expect(updated.currentBestPriceTwd).toBe(700);
  });

  it('uses the fallback store link and tracked low on the card', () => {
    const res = evaluateWishlistQuote({
      item: baseItem({ lowestSeenPriceTwd: 650 }),
      quote: quote({ storeUrl: null }),
      ownership: { owned: false },
      config: { defaultMinDiscount: 30 },
      now: NOW,
      today: '2026-12-11',
      fallbackStoreUrl: 'https://fallback.example',
    });
    expect(res.card?.storeUrl).toBe('https://fallback.example');
    expect(res.card?.historicalLowPriceTwd).toBe(650);
  });

  it('resets the fetch failure count after a successful price check', () => {
    const { updated } = run(baseItem({ priceFetchFailCount: 2 }), quote());
    expect(updated.priceFetchFailCount).toBe(0);
  });
});

describe('recordPriceFetchFailure', () => {
  it('keeps the old price and flags only when crossing the threshold', () => {
    const item = baseItem({ currentBestPriceTwd: 500, currentDiscountPercent: 50 });
    const one = recordPriceFetchFailure(item);
    expect(one.updated.currentBestPriceTwd).toBe(500);
    expect(one.crossedThreshold).toBe(false);
    const two = recordPriceFetchFailure(one.updated);
    expect(two.crossedThreshold).toBe(false);
    const three = recordPriceFetchFailure(two.updated);
    expect(three.crossedThreshold).toBe(true);
    const four = recordPriceFetchFailure(three.updated);
    expect(four.crossedThreshold).toBe(false);
  });

  it('never alerts for a game that has never had a price (likely not released yet)', () => {
    let item = baseItem();
    for (let i = 0; i < 5; i += 1) {
      const res = recordPriceFetchFailure(item);
      expect(res.crossedThreshold).toBe(false);
      item = res.updated;
    }
    expect(item.priceFetchFailCount).toBe(5);
  });
});

describe('markRemovedFromSource', () => {
  it('marks synced items missing from the source list and restores re-added ones', () => {
    const items = [
      baseItem({ id: 'steam_1', source: 'steam', platform: 'PC' }),
      baseItem({ id: 'steam_2', source: 'steam', platform: 'PC', removedFromSourceAt: 5 }),
      baseItem({ id: 'steam_3', source: 'steam', platform: 'PC' }),
      baseItem({ id: 'manual_1', source: 'manual', platform: 'PC' }),
    ];
    const changed = markRemovedFromSource({
      items,
      source: 'steam',
      presentIds: new Set(['steam_2', 'steam_3']),
      now: NOW,
    });
    expect(changed.map((c) => [c.id, c.removedFromSourceAt])).toEqual([
      ['steam_1', NOW],
      ['steam_2', null],
    ]);
  });
});

describe('sortDeals', () => {
  const deal = (id: string, discountPercent: number, isHistoricalLow: boolean) => ({
    wishlistId: id,
    card: {
      id,
      title: id,
      platform: 'PS' as const,
      currentPriceTwd: 1,
      discountPercent,
      isHistoricalLow,
      storeUrl: '',
    },
  });
  it('puts all-time lows first only when the setting is on', () => {
    const deals = [deal('a', 60, false), deal('b', 35, true)];
    expect(sortDeals(deals, true).map((d) => d.wishlistId)).toEqual(['b', 'a']);
    expect(sortDeals(deals, false).map((d) => d.wishlistId)).toEqual(['a', 'b']);
  });
});
