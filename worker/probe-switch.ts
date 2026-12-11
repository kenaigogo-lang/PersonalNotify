// 暫時性診斷（步驟 5，開 PR 前移除）：確認各區商品編號是否在相鄰區通用，以及台灣官網清單的欄位
const UA = { 'user-agent': 'PersonalNotifyBot/1.0' };

const rawPrice = async (country: string, ids: string[]) => {
  const lang = country === 'JP' ? 'ja' : country === 'US' ? 'en' : country === 'MX' ? 'es' : 'zh';
  const res = await fetch(`https://api.ec.nintendo.com/v1/price?country=${country}&lang=${lang}&ids=${ids.join(',')}`, {
    headers: UA,
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return `HTTP ${res.status}`;
  const data = (await res.json()) as { prices?: Array<Record<string, any>> };
  return (data.prices || []).map((p) => `${p.title_id}:${p.sales_status}:${p.regular_price?.amount ?? ''}`).join(' | ');
};

export const probeSwitch = async () => {
  const tw = await (await fetch('https://www.nintendo.tw/data/json/switch_software.json', { headers: UA })).json() as Array<Record<string, any>>;
  console.log(`[probe] 台灣清單 ${tw.length} 筆，欄位：${Object.keys(tw[0] || {}).join(',')}`);
  const withId = tw.filter((g) => /700\d{11}/.test(JSON.stringify(g)));
  console.log(`[probe] 台灣清單含商品編號的有 ${withId.length} 筆`);
  for (const g of withId.slice(0, 3)) console.log('[probe]   例：', JSON.stringify({ title: g.title, link: g.link, media: g.media, platform: g.platform }));
  const sampleTw = withId.slice(0, 3).map((g) => JSON.stringify(g).match(/700\d{11}/)![0]);
  const ids = [...sampleTw, '70070000013724', '70010000003208', '70010000096248'];
  for (const c of ['TW', 'HK', 'JP', 'US', 'MX']) console.log(`[probe] ${c}: ${await rawPrice(c, ids)}`);
};
