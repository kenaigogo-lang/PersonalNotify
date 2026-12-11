// 暫時性診斷（步驟 5，開 PR 前移除）：用幾款已知遊戲測試日本搜尋到的商品編號在五區能否查到價格
import { resolveSwitchNsuidByTitle } from './sources/switch.js';

const rawPrice = async (country: string, ids: string[]) => {
  const lang = country === 'JP' ? 'ja' : country === 'US' ? 'en' : country === 'MX' ? 'es' : 'zh';
  const res = await fetch(`https://api.ec.nintendo.com/v1/price?country=${country}&lang=${lang}&ids=${ids.join(',')}`, {
    headers: { 'user-agent': 'PersonalNotifyBot/1.0' },
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  if (!res.ok) return `HTTP ${res.status}`;
  const data = JSON.parse(text) as { prices?: Array<Record<string, any>> };
  return (data.prices || []).map((p) => ({
    id: p.title_id,
    status: p.sales_status,
    regular: p.regular_price?.amount,
    discount: p.discount_price?.amount,
  }));
};

export const probeSwitch = async () => {
  const titles = [
    'ゼルダの伝説 ティアーズ オブ ザ キングダム',
    'マリオカート８ デラックス',
    'Hollow Knight',
    'スーパーマリオブラザーズ ワンダー',
    'Hades',
  ];
  for (const title of titles) {
    try {
      const hit = await resolveSwitchNsuidByTitle(title);
      console.log(`[probe] 「${title}」日本搜尋 NSUID=${hit?.nsuid ?? '查不到'}`);
      if (!hit) continue;
      for (const c of ['JP', 'TW', 'HK', 'US', 'MX']) {
        console.log(`[probe]   ${c}:`, JSON.stringify(await rawPrice(c, [hit.nsuid])));
      }
    } catch (err) {
      console.log(`[probe] ${title} 例外:`, (err as Error).message);
    }
  }
};
