import { describe, expect, it } from 'vitest';
import { parsePsStoreNextDataPrice, parsePsStorePrice, parseTwdPriceString } from './psn.js';

describe('parseTwdPriceString', () => {
  it('parses NT$ formatted prices and free strings', () => {
    expect(parseTwdPriceString('NT$1,790')).toBe(1790);
    expect(parseTwdPriceString('NT$ 595')).toBe(595);
    expect(parseTwdPriceString('免費')).toBe(0);
    expect(parseTwdPriceString('')).toBeNull();
  });
});

describe('parsePsStoreNextDataPrice', () => {
  it('extracts regular price, discounted price, discount %, and product URL from __NEXT_DATA__', () => {
    const mockHtml = `<html><head></head><body>
      <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: {
          pageProps: {
            productId: 'HP0177-PPSA01521_00-0000000000000000',
            price: {
              basePrice: 'NT$1,790',
              discountedPrice: 'NT$895',
              discountText: '-50%',
            },
          },
        },
      })}</script>
    </body></html>`;

    const quote = parsePsStoreNextDataPrice(
      mockHtml,
      'https://store.playstation.com/zh-hant-tw/search/test',
      'Horizon Forbidden West'
    );

    expect(quote).not.toBeNull();
    expect(quote!.regularPriceTwd).toBe(1790);
    expect(quote!.currentPriceTwd).toBe(895);
    expect(quote!.discountPercent).toBe(50);
    expect(quote!.productId).toBe('HP0177-PPSA01521_00-0000000000000000');
    expect(quote!.priceTrackerUrl).toContain('platprices.com');
  });
});

describe('parsePsStorePrice', () => {
  const ld = (price: number) =>
    `<script id="mfe-jsonld-tags" type="application/ld+json">${JSON.stringify({
      '@context': 'http://schema.org',
      '@type': 'Product',
      name: 'Test',
      sku: 'EB2076-PPSA32793_00-VALORMORTIS00000',
      offers: { '@type': 'Offer', price, priceCurrency: 'TWD' },
    })}</script>`;
  const priceObj = (base: string, disc: string, branding: string, baseV: number, discV: number) =>
    `"price":{"__typename":"Price","basePrice":"${base}","discountedPrice":"${disc}","displayDiscountText":null,` +
    `"serviceBranding":["${branding}"],"endTime":null,"basePriceValue":${baseV},"discountedValue":${discV},` +
    `"currencyCode":"TWD","qualifications":[{"__typename":"Qualification","type":"X","value":"Y"}],"applicability":"APPLICABLE"}`;
  const env = (body: string) => `<script id="env:abc" type="application/json">{"cache":{${body}}}</script>`;

  it('reads the current price from ld+json and the regular price from the matching price object', () => {
    const html =
      ld(1393) +
      env(
        [
          priceObj('遊戲試玩', '遊戲試玩', 'PS_PLUS', 0, 0),
          priceObj('NT$1,990', 'NT$1,194', 'PS_PLUS', 199000, 119400),
          priceObj('NT$1,990', 'NT$1,393', 'NONE', 199000, 139300),
        ].join(',')
      );
    const q = parsePsStorePrice(html, 'https://fallback', 'Test');
    expect(q).toMatchObject({
      currentPriceTwd: 1393,
      regularPriceTwd: 1990,
      discountPercent: 30,
      productId: 'EB2076-PPSA32793_00-VALORMORTIS00000',
    });
    expect(q!.storeUrl).toBe('https://store.playstation.com/zh-hant-tw/product/EB2076-PPSA32793_00-VALORMORTIS00000');
  });

  it('treats a page with only a trial upsell as full price with no discount', () => {
    const html = ld(890) + env(priceObj('遊戲試玩', '遊戲試玩', 'PS_PLUS', 0, 0));
    expect(parsePsStorePrice(html, 'https://fallback', 'Test')).toMatchObject({
      currentPriceTwd: 890,
      regularPriceTwd: 890,
      discountPercent: 0,
    });
  });

  it('falls back to __NEXT_DATA__ when there is no ld+json offer', () => {
    const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: { price: { basePrice: 'NT$1,000', discountedPrice: 'NT$500' } },
    })}</script>`;
    expect(parsePsStorePrice(html, 'https://fallback', 'Test')).toMatchObject({
      currentPriceTwd: 500,
      discountPercent: 50,
    });
  });

  it('returns null when the page has no price at all', () => {
    expect(parsePsStorePrice('<html></html>', 'https://fallback', 'Test')).toBeNull();
  });
});
