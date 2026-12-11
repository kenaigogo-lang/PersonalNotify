import { describe, expect, it, vi } from 'vitest';
import { normalizeGameTitle } from '../../shared/dedup.js';
import type { SwitchRegion, WishlistGameRecord } from '../../shared/types.js';
import {
  collectSwitchNsuidCandidates,
  parseAsiaSoftwareList,
  parseNintendoPriceItem,
  priceSwitchWishlist,
} from './switch.js';

describe('parseNintendoPriceItem', () => {
  const rates = { TWD: 1, JPY: 5.0, USD: 0.03125, MXN: 0.625, HKD: 0.25 };

  it('parses discounted JP eShop price into TWD with payment hint', () => {
    const res = parseNintendoPriceItem(
      {
        title_id: 70010000063714,
        regular_price: { raw_value: '7500', currency: 'JPY' },
        discount_price: { raw_value: '5250', currency: 'JPY' },
      },
      'JP',
      rates
    );

    expect(res).not.toBeNull();
    expect(res!.nsuid).toBe('70010000063714');
    expect(res!.quote.regularPriceTwd).toBe(1500);
    expect(res!.quote.currentPriceTwd).toBe(1050);
    expect(res!.quote.discountPercent).toBe(30);
    expect(res!.quote.paymentHint).toContain('日區點數卡');
    expect(res!.quote.storeUrl).toContain('D70010000063714');
  });

  it('handles non-discounted TW eShop price with direct credit card hint', () => {
    const res = parseNintendoPriceItem(
      {
        title_id: '70010000063714',
        regular_price: { raw_value: '1790', currency: 'TWD' },
      },
      'TW',
      rates
    );

    expect(res).not.toBeNull();
    expect(res!.quote.currentPriceTwd).toBe(1790);
    expect(res!.quote.discountPercent).toBe(0);
    expect(res!.quote.paymentHint).toContain('台灣信用卡直刷');
  });
});

describe('collectSwitchNsuidCandidates', () => {
  it('puts confirmed region ids first and removes duplicates', () => {
    expect(
      collectSwitchNsuidCandidates({
        switchNsuid: '70010000096248',
        switchNsuidByRegion: { TW: '70010000049989', JP: '70010000096248' },
        switchExtraNsuids: ['70010000003208', 'bad'],
      })
    ).toEqual(['70010000049989', '70010000096248', '70010000003208']);
  });
});

describe('parseAsiaSoftwareList', () => {
  it('maps Chinese titles to base-game ids and skips bundles and non-Switch rows', () => {
    const index = parseAsiaSoftwareList([
      { title: '哆啦A夢 牧場物語', link: 'https://store.nintendo.com.hk/70010000049989', platform: 'Nintendo Switch' },
      { title: '某某 數位豪華版', link: 'https://store.nintendo.com.hk/70070000015153', platform: 'Nintendo Switch' },
      { title: '沒有編號', link: '/switch/abc/', platform: 'Nintendo Switch' },
      { title: '別的平台', link: 'https://store.nintendo.com.hk/70010000000001', platform: 'Nintendo 3DS' },
    ]);
    expect(index.size).toBe(1);
    expect(Array.from(index.values())).toEqual(['70010000049989']);
  });
});

describe('priceSwitchWishlist', () => {
  const rates = { TWD: 1, JPY: 5.0, USD: 0.03125, MXN: 0.625, HKD: 0.25 };
  const JP_ID = '70010000096248';
  const ASIA_ID = '70010000049989';
  const US_ID = '70010000003208';
  const catalog: Record<string, Record<string, { regular: string; currency: string; discount?: string }>> = {
    JP: { [JP_ID]: { regular: '7000', currency: 'JPY', discount: '3500' } },
    TW: { [ASIA_ID]: { regular: '1490', currency: 'TWD' } },
    HK: { [ASIA_ID]: { regular: '399', currency: 'HKD' } },
    US: { [US_ID]: { regular: '60', currency: 'USD' } },
    MX: { [US_ID]: { regular: '999', currency: 'MXN' } },
  };
  const fetchPrices = vi.fn(async (region: SwitchRegion, ids: string[]) => {
    const out = new Map();
    for (const id of ids) {
      const row = catalog[region][id];
      if (!row) continue;
      const parsed = parseNintendoPriceItem(
        {
          title_id: id,
          regular_price: { raw_value: row.regular, currency: row.currency },
          ...(row.discount ? { discount_price: { raw_value: row.discount, currency: row.currency } } : {}),
        },
        region,
        rates
      );
      if (parsed) out.set(parsed.nsuid, parsed.quote);
    }
    return out;
  });
  const item = (extra: Partial<WishlistGameRecord>): WishlistGameRecord => ({
    id: 'w1',
    title: '哆啦A夢 牧場物語',
    normalizedTitle: '',
    platform: 'SWITCH',
    source: 'manual',
    addedAt: 0,
    ...extra,
  });

  it('fills the Taiwan id from the official list when only a Japan id is known', async () => {
    const res = await priceSwitchWishlist(
      [item({ externalIds: { switchNsuid: JP_ID } })],
      ['TW', 'JP'],
      rates,
      {
        fetchPrices,
        resolveJp: async () => null,
        loadAsiaIndex: async () => new Map([[normalizeGameTitle('哆啦A夢 牧場物語'), ASIA_ID]]),
        delayMs: 0,
      }
    );
    const r = res.get('w1')!;
    expect(r.nsuidByRegion).toEqual({ JP: JP_ID, TW: ASIA_ID });
    expect(r.missingRegions).toEqual([]);
    expect(r.best!.region).toBe('JP');
    expect(r.best!.currentPriceTwd).toBe(700);
  });

  it('learns which region a pasted id belongs to and reports regions it cannot fill', async () => {
    const resolveJp = vi.fn(async () => ({ nsuid: JP_ID }));
    const loadAsiaIndex = vi.fn(async () => new Map<string, string>());
    const res = await priceSwitchWishlist(
      [item({ title: 'Something', externalIds: { switchNsuid: ASIA_ID, switchExtraNsuids: [US_ID] } })],
      ['TW', 'HK', 'JP', 'US', 'MX'],
      rates,
      { fetchPrices, resolveJp, loadAsiaIndex, delayMs: 0 }
    );
    const r = res.get('w1')!;
    expect(r.nsuidByRegion).toEqual({ TW: ASIA_ID, HK: ASIA_ID, US: US_ID, MX: US_ID, JP: JP_ID });
    expect(r.missingRegions).toEqual([]);
    expect(loadAsiaIndex).not.toHaveBeenCalled();
    expect(r.allRegions.map((q) => q.region)).toEqual(['JP', 'TW', 'HK', 'MX', 'US']);
  });

  it('marks items with no id at all and leaves Americas missing', async () => {
    const res = await priceSwitchWishlist([item({ title: 'Unknown' })], ['US'], rates, {
      fetchPrices,
      resolveJp: async () => null,
      loadAsiaIndex: async () => new Map(),
      delayMs: 0,
    });
    const r = res.get('w1')!;
    expect(r.noNsuid).toBe(true);
    expect(r.best).toBeNull();
    expect(r.missingRegions).toEqual(['US']);
  });
});
