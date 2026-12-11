// 暫時性診斷（步驟 5，開 PR 前移除）：找出任天堂官方網站上可用來查台港美墨商品編號的資料來源
const UA = { 'user-agent': 'PersonalNotifyBot/1.0' };

const peek = async (label: string, url: string) => {
  try {
    const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15_000) });
    const text = await res.text();
    const ids = Array.from(new Set(text.match(/700\d{11}/g) || [])).slice(0, 5);
    console.log(
      `[probe] ${label}: HTTP ${res.status}, ${res.headers.get('content-type')}, ${text.length} 字元, NSUID 例=${ids.join(',')}`
    );
    return text;
  } catch (err) {
    console.log(`[probe] ${label}: 例外 ${(err as Error).message}`);
    return '';
  }
};

export const probeSwitch = async () => {
  const hk = await peek('香港官網軟體清單', 'https://www.nintendo.com.hk/data/json/switch_software.json');
  if (hk.startsWith('[') || hk.startsWith('{')) {
    try {
      const arr = JSON.parse(hk) as Array<Record<string, unknown>>;
      console.log(`[probe]   香港清單共 ${arr.length} 筆，第一筆欄位：${Object.keys(arr[0] || {}).join(',')}`);
      for (const q of ['Hollow Knight', 'ゼルダ', '薩爾達', '瑪利歐賽車', 'Hades']) {
        const hit = arr.find((g) => JSON.stringify(g).includes(q));
        console.log(`[probe]   找「${q}」：`, hit ? JSON.stringify(hit).slice(0, 400) : '沒有');
      }
    } catch (err) {
      console.log('[probe]   香港清單解析失敗', (err as Error).message);
    }
  }
  await peek('台灣官網軟體清單', 'https://www.nintendo.tw/data/json/switch_software.json');
  await peek('亞洲 eShop 特價清單 HK', 'https://ec.nintendo.com/api/HK/zh/search/sales?count=5&offset=0');
  await peek('亞洲 eShop 特價清單 TW', 'https://ec.nintendo.com/api/TW/zh/search/sales?count=5&offset=0');
  await peek('亞洲 eShop 標題搜尋 HK', 'https://ec.nintendo.com/api/HK/zh/search/title?q=Hollow%20Knight&count=5');
  await peek('美國商品頁', 'https://www.nintendo.com/us/store/products/hollow-knight-switch/');
  await peek('墨西哥商品頁', 'https://www.nintendo.com/es-mx/store/products/hollow-knight-switch/');
};
