/**
 * Gemini 模型選擇與呼叫。
 *
 * 舊版只寫死 2.x 模型，Google 停用或限制舊模型後每次都回 404，排程卻照樣顯示成功。
 * 現在的做法：
 * 1. 先試 GEMINI_MODEL（若有設定），再試目前 Google 列為穩定版的輕量模型。
 * 2. 若清單上的模型全部 404（日後又被停用），自動向 Google 查詢這把金鑰可用的 flash 模型再試一次。
 * 3. 全部失敗時丟出 GeminiUnavailableError，讓排程判斷是否整體失敗並發警示。
 */

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

/** 依序嘗試；2026-11 Google 模型頁列為 Stable 的 flash 系列 */
export const FALLBACK_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.1-flash-lite',
];

export class GeminiUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiUnavailableError';
  }
}

export const buildModelList = (preferred?: string): string[] => {
  const p = (preferred || '').trim();
  if (!p) return [...FALLBACK_MODELS];
  return [p, ...FALLBACK_MODELS.filter((m) => m !== p)];
};

interface ListedModel {
  name?: string;
  supportedGenerationMethods?: string[];
}

/** 只留一般文字用的 flash 模型（排除圖片、語音、即時、預覽、嵌入），版本新的排前面 */
export const pickDiscoveredModels = (models: ListedModel[], exclude: string[] = []): string[] => {
  const skip = /(image|tts|audio|live|transcribe|embedding|robotics|preview|exp|computer-use)/i;
  const out: Array<{ id: string; version: number }> = [];
  for (const m of models) {
    const id = String(m.name || '').replace(/^models\//, '');
    if (!/^gemini-[\d.]+-flash(-lite)?$/.test(id)) continue;
    if (skip.test(id)) continue;
    if (!(m.supportedGenerationMethods || []).includes('generateContent')) continue;
    if (exclude.includes(id)) continue;
    const version = Number.parseFloat(id.slice('gemini-'.length)) || 0;
    out.push({ id, version });
  }
  out.sort((a, b) => b.version - a.version || a.id.length - b.id.length);
  return out.map((m) => m.id);
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const discoverModels = async (apiKey: string, exclude: string[], fetchImpl: FetchLike): Promise<string[]> => {
  try {
    const res = await fetchImpl(`${GEMINI_API_BASE}/models?pageSize=200`, {
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      console.warn(`[Gemini] 查詢可用模型失敗 HTTP ${res.status}`);
      return [];
    }
    const data = (await res.json()) as { models?: ListedModel[] };
    return pickDiscoveredModels(data.models || [], exclude);
  } catch (err) {
    console.warn(`[Gemini] 查詢可用模型失敗：${(err as Error).message}`);
    return [];
  }
};

/** 同一次排程內記住能用的模型，後面的藝人直接用它，不必每次從頭試 */
let workingModel: string | null = null;

export const resetGeminiModelCache = () => {
  workingModel = null;
};

export interface CallGeminiOptions {
  preferredModel?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export const callGeminiJson = async (apiKey: string, prompt: string, opts: CallGeminiOptions = {}): Promise<string> => {
  const fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = opts.timeoutMs ?? 25_000;
  const base = buildModelList(opts.preferredModel ?? process.env.GEMINI_MODEL);
  const queue = workingModel ? [workingModel, ...base.filter((m) => m !== workingModel)] : base;

  const tried: string[] = [];
  let lastError = '未知錯誤';
  let allNotFound = true;
  let discovered = false;

  for (let i = 0; i < queue.length; i++) {
    const model = queue[i];
    tried.push(model);
    const endpoint = `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`;
    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        // 金鑰放在標頭而非網址，避免出現在代理或錯誤紀錄中
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        lastError = `model=${model} HTTP ${res.status}: ${errText.slice(0, 180)}`;
        if (res.status !== 404) allNotFound = false;
        if (res.status === 401 || res.status === 403) {
          // 金鑰本身有問題，換模型也沒用
          throw new GeminiUnavailableError(`Gemini 金鑰無效或沒有權限：${lastError}`);
        }
        console.warn(`[Gemini] ${lastError}，嘗試下一個模型...`);
      } else {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = data.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || '')
          .join('')
          .trim();
        if (text) {
          if (workingModel !== model) console.log(`[Gemini] 使用模型 ${model}`);
          workingModel = model;
          return text;
        }
        allNotFound = false;
        lastError = `model=${model} 回傳空內容`;
      }
    } catch (err) {
      if (err instanceof GeminiUnavailableError) throw err;
      allNotFound = false;
      lastError = `model=${model} ${(err as Error).message}`;
    }

    // 清單上的模型全都 404：向 Google 查這把金鑰目前可用的模型，補進來再試
    if (i === queue.length - 1 && allNotFound && !discovered) {
      discovered = true;
      const extra = (await discoverModels(apiKey, tried, fetchImpl)).slice(0, 3);
      if (extra.length > 0) {
        console.warn(`[Gemini] 預設模型都已停用，改試 Google 目前提供的：${extra.join(', ')}`);
        queue.push(...extra);
      }
    }
  }

  throw new GeminiUnavailableError(`Gemini 呼叫失敗（試過 ${tried.join(', ')}）：${lastError}`);
};
