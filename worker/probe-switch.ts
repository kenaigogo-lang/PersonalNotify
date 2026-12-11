// 暫時性驗證（步驟 5，開 PR 前移除）：用假的願望清單項目跑真實的多區比價
import { fetchTwdFxRates } from './sources/fx.js';
import { priceSwitchWishlist } from './sources/switch.js';
import type { WishlistGameRecord } from '../shared/types.js';

export const probeSwitch = async () => {
  const base = { normalizedTitle: '', platform: 'SWITCH' as const, source: 'manual' as const, addedAt: 0 };
  const items: WishlistGameRecord[] = [
    { ...base, id: 'a', title: '哆啦A夢 牧場物語 自然王國與和樂家人' },
    {
      ...base,
      id: 'b',
      title: 'Hollow Knight',
      externalIds: { switchNsuid: '70010000105852', switchExtraNsuids: ['70010000003208'] },
    },
    { ...base, id: 'c', title: 'マリオカート８ デラックス' },
    { ...base, id: 'd', title: '完全不存在的遊戲名稱xyz' },
  ];
  const fx = await fetchTwdFxRates();
  const res = await priceSwitchWishlist(items, ['TW', 'HK', 'JP', 'US', 'MX'], fx);
  for (const item of items) {
    const r = res.get(item.id)!;
    console.log(
      `[probe] ${item.title}：最便宜=${r.best ? `${r.best.region} NT$${r.best.currentPriceTwd}` : '無'}；` +
        `各區=${r.allRegions.map((q) => `${q.region}:${q.currentPriceTwd}`).join(',')}；` +
        `編號=${JSON.stringify(r.nsuidByRegion)}；查不到=${r.missingRegions.join(',')}；沒編號=${r.noNsuid}`
    );
  }
};
