import type { EventType, TrackedArtist } from '../../shared/types.js';
import type { CandidateArticle } from '../sources/concerts.js';
import { callGeminiJson } from './gemini-models.js';

export { GeminiUnavailableError } from './gemini-models.js';

export interface ExtractedNorthernEvent {
  candidateIndex: number;
  title: string;
  eventType: EventType;
  city: string;
  venue?: string;
  eventDate?: string;
  ticketSaleTime?: string; // ISO 8601 +08:00
  ticketPlatform?: string;
  summary: string;
}

const normalizeEventType = (raw: unknown): EventType => {
  const s = String(raw || '').toLowerCase();
  if (
    s === 'concert' ||
    s === 'fanmeeting' ||
    s === 'festival' ||
    s === 'competition' ||
    s === 'appearance'
  )
    return s;
  return 'other';
};

/**
 * 批次將某位藝人的最新候選文章交給 Gemini 判斷：
 * 1. 必須是「能見到藝人本人的線下實體活動」（演唱會、見面會、簽唱會、音樂祭、映後座談等）。
 * 2. 必須是未來即將舉行或即將開賣的活動（排除已經結束的報導）。
 * 3. 地點必須是「台灣北部（台北、新北、桃園、基隆、新竹）」或「確定來台但尚未公布縣市」。
 */
export const filterAndExtractNorthernEvents = async (
  artist: TrackedArtist,
  candidates: CandidateArticle[],
  apiKey: string
): Promise<ExtractedNorthernEvent[]> => {
  if (candidates.length === 0) return [];

  const todayTw = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const candidateLines = candidates.map((c, idx) => ({
    index: idx,
    source: c.source,
    title: c.title,
    publishedAt: c.publishedAt || '',
    snippet: c.snippet || '',
    url: c.url,
  }));

  const isAthlete = artist.category === 'athlete';
  const isIdol = artist.category === 'idol';
  const categoryText = isAthlete
    ? `運動員${artist.sport ? `（項目：${artist.sport}）` : ''}`
    : isIdol
      ? '偶像（以簽名會、展覽、代言出席為主的藝人）'
      : artist.category;
  const sameNameHint = isAthlete
    ? '例如運動員與同名的政治人物、企業人士或其他項目的選手是不同人'
    : isIdol
      ? '例如名字相近的其他藝人、同名的一般人是不同人；文章只是列出多人名單時，要確認名單裡真的有她'
      : '例如日本歌手 LiSA 絕對不是 BLACKPINK 的 Lisa';
  const eventCriteria = isAthlete
    ? `是「現場能見到本人」的實體活動：國內比賽（可到場觀賽的賽事，例如公開賽、錦標賽、全運會、全大運、聯賽、邀請賽），或代言／品牌出席活動、見面會、簽名會、公開記者會、其他公開活動。排除：賽後成績報導（比賽已結束）、在國外舉行的比賽（亞運、奧運、世錦賽、海外邀請賽等）、訓練／移地訓練／備戰日常、傷勢近況、純訪談、純線上直播。`
    : isIdol
      ? `是「現場能見到本人」的實體活動：展覽出席（例如台北國際紅人展、成人展 TRE、動漫展、電玩展）、簽名會、握手會、見面會、攝影會／拍攝會、代言記者會或品牌出席活動、一日店長、快閃店站台、聯名商品活動、店面開幕活動、其他公開出席活動。排除：只宣布代言或推出廣告而沒有本人到場、新作品或寫真發行、社群發文、純訪談、純線上直播、已結束的回顧報導。`
      : `是「現場能見到本人」的實體線下活動（演唱會、專場、見面會、簽唱會、音樂祭、電影映後見面會、實體活動嘉賓）。排除：新歌發行、MV、專輯宣傳、純訪談、純線上直播、已結束的回顧報導。`;
  const eventTypeHint = isAthlete
    ? 'competition（比賽）| appearance（代言、出席、記者會）| fanmeeting（見面會、簽名會）| other'
    : isIdol
      ? 'appearance（展覽出席、代言、一日店長、快閃店、開幕、記者會）| fanmeeting（見面會、簽名會、握手會、攝影會）| other'
      : 'concert | fanmeeting | festival | other';
  const summaryHint = isAthlete
    ? '1到2句繁體中文重點摘要（包含賽事或活動名稱、比賽或出席日期時間、是否需要購票）'
    : isIdol
      ? '1到2句繁體中文重點摘要（包含活動名稱、出席日期時間、是否需要購票或排隊、票價）'
      : '1到2句繁體中文重點摘要（包含票價或搶票重點）';

  const prompt = `你是一個精準的台灣活動監控助理。今天台灣日期是 ${todayTw}。
目標追蹤人物：${artist.name}（類型：${categoryText}${artist.description ? `；簡介：${artist.description}` : ''}；別名：${artist.aliases.join('、') || '無'}；必須排除的同名人物/關鍵字：${artist.excludeKeywords.join('、') || '無'}）。

請審查以下候選文章清單，**只挑選出符合以下全部條件的活動**：
1. 確認主角真的是目標人物「${artist.name}」（排除任何同名不同人，${sameNameHint}）。
2. ${eventCriteria}
3. 活動地點必須位於 **台灣北部（台北市、新北市、桃園市、基隆市、新竹縣市）**，或是 **明確宣布將來台灣舉辦但尚未公布縣市**（city 請填 "台灣（縣市待公布）"）。若明確只辦在高雄、台中、台南或海外（日本、香港、韓國等），請直接排除。
4. 若同一場活動有多篇重複新聞，只保留資訊最完整的一筆（選一個 candidateIndex）。

請嚴格回傳 JSON 物件（不要有 markdown 符號），格式如下：
{
  "events": [
    {
      "candidateIndex": 0,
      "title": "活動正式或精簡名稱",
      "eventType": "${eventTypeHint}",
      "city": "台北市 / 新北市 / 桃園市 / 新竹 / 基隆 / 台灣（縣市待公布）",
      "venue": "場地名稱（未知則留空字串）",
      "eventDate": "YYYY-MM-DD（或日期區間，未知則留空字串）",
      "ticketSaleTime": "YYYY-MM-DDTHH:mm:00+08:00（若文章有明確開賣日期與時間請填 ISO 格式；未知請填 null）",
      "ticketPlatform": "拓元 tixCraft / KKTIX / 遠大 Ticket Plus / 寬宏 / ibon / 年代 / JKFace 等（未知留空字串）",
      "summary": "${summaryHint}"
    }
  ]
}

若沒有任何符合條件的活動，請回傳 {"events": []}。

候選文章：
${JSON.stringify(candidateLines, null, 2)}`;

  const rawText = await callGeminiJson(apiKey, prompt);
  const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  const parsed = JSON.parse(cleaned) as { events?: Array<Record<string, unknown>> };

  const out: ExtractedNorthernEvent[] = [];
  for (const row of parsed.events || []) {
    const idx = Number(row.candidateIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= candidates.length) continue;
    const title = String(row.title || '').trim();
    const city = String(row.city || '').trim();
    if (!title || !city) continue;

    const rawSale = row.ticketSaleTime ? String(row.ticketSaleTime).trim() : '';
    const validSale = rawSale && Number.isFinite(Date.parse(rawSale)) ? rawSale : undefined;

    out.push({
      candidateIndex: idx,
      title,
      eventType: normalizeEventType(row.eventType),
      city,
      venue: row.venue ? String(row.venue).trim() : undefined,
      eventDate: row.eventDate ? String(row.eventDate).trim() : undefined,
      ticketSaleTime: validSale,
      ticketPlatform: row.ticketPlatform ? String(row.ticketPlatform).trim() : undefined,
      summary: String(row.summary || '').trim(),
    });
  }

  return out;
};
