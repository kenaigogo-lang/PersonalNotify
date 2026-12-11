import { describe, expect, it } from 'vitest';
import { parseSteamPriceOverviewBatch } from './steam.js';

describe('parseSteamPriceOverviewBatch', () => {
  it('reads prices in TWD and skips free, unreleased or failed entries', () => {
    const prices = parseSteamPriceOverviewBatch({
      '1245620': {
        success: true,
        data: { price_overview: { currency: 'TWD', initial: 129000, final: 64500, discount_percent: 50 } },
      },
      '570': { success: true, data: [] },
      '999': { success: false },
      '1086940': { success: true, data: { price_overview: { final: 119900 } } },
      'abc': { success: true, data: { price_overview: { final: 100 } } },
    });
    expect(prices.size).toBe(2);
    expect(prices.get(1245620)).toEqual({ currentPriceTwd: 645, regularPriceTwd: 1290, discountPercent: 50 });
    expect(prices.get(1086940)).toEqual({ currentPriceTwd: 1199, regularPriceTwd: 1199, discountPercent: 0 });
  });

  it('returns an empty map for invalid input', () => {
    expect(parseSteamPriceOverviewBatch(null).size).toBe(0);
    expect(parseSteamPriceOverviewBatch('oops').size).toBe(0);
  });
});
