import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildModelList,
  callGeminiJson,
  FALLBACK_MODELS,
  GeminiUnavailableError,
  pickDiscoveredModels,
  resetGeminiModelCache,
} from './gemini-models';

const okBody = (text: string) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });

const makeFetch = (handler: (url: string) => Response) => {
  const calls: string[] = [];
  const fetchImpl = async (input: string) => {
    calls.push(input);
    return handler(input);
  };
  return { calls, fetchImpl };
};

const modelOf = (url: string) => decodeURIComponent(url.split('/models/')[1]?.split(':')[0] || '');

describe('buildModelList', () => {
  it('沒有指定時用預設清單，且不再含已停用的 2.x 模型', () => {
    expect(buildModelList()).toEqual(FALLBACK_MODELS);
    expect(FALLBACK_MODELS.some((m) => m.startsWith('gemini-2.'))).toBe(false);
  });

  it('指定的模型排第一且不重複', () => {
    expect(buildModelList(FALLBACK_MODELS[2])).toEqual([
      FALLBACK_MODELS[2],
      ...FALLBACK_MODELS.filter((m) => m !== FALLBACK_MODELS[2]),
    ]);
    expect(buildModelList('gemini-x')[0]).toBe('gemini-x');
  });
});

describe('pickDiscoveredModels', () => {
  it('只挑一般文字用的 flash 模型，新版本優先', () => {
    const picked = pickDiscoveredModels(
      [
        { name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.8-flash-tts', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3-flash-preview', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-embedding-2', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-4.0-flash', supportedGenerationMethods: ['countTokens'] },
        { name: 'models/gemini-4-argon', supportedGenerationMethods: ['generateContent'] },
      ],
      ['gemini-3.1-flash-lite']
    );
    expect(picked).toEqual(['gemini-3.8-flash']);
  });
});

describe('callGeminiJson', () => {
  beforeEach(() => resetGeminiModelCache());

  it('第一個模型就成功時直接回傳', async () => {
    const { calls, fetchImpl } = makeFetch(() => okBody('{"events":[]}'));
    const text = await callGeminiJson('k', 'p', { preferredModel: '', fetchImpl });
    expect(text).toBe('{"events":[]}');
    expect(calls).toHaveLength(1);
    expect(modelOf(calls[0])).toBe(FALLBACK_MODELS[0]);
  });

  it('404 時換下一個模型，成功後同次排程記住它', async () => {
    const { calls, fetchImpl } = makeFetch((url) =>
      modelOf(url) === FALLBACK_MODELS[1] ? okBody('ok') : new Response('gone', { status: 404 })
    );
    expect(await callGeminiJson('k', 'p', { preferredModel: '', fetchImpl })).toBe('ok');
    expect(calls.map(modelOf)).toEqual([FALLBACK_MODELS[0], FALLBACK_MODELS[1]]);

    calls.length = 0;
    expect(await callGeminiJson('k', 'p', { preferredModel: '', fetchImpl })).toBe('ok');
    expect(calls.map(modelOf)).toEqual([FALLBACK_MODELS[1]]);
  });

  it('清單模型全都 404 時，向 Google 查可用模型再試', async () => {
    const { calls, fetchImpl } = makeFetch((url) => {
      if (url.includes('/models?')) {
        return new Response(
          JSON.stringify({
            models: [{ name: 'models/gemini-9.0-flash', supportedGenerationMethods: ['generateContent'] }],
          }),
          { status: 200 }
        );
      }
      return modelOf(url) === 'gemini-9.0-flash' ? okBody('new') : new Response('gone', { status: 404 });
    });
    expect(await callGeminiJson('k', 'p', { preferredModel: '', fetchImpl })).toBe('new');
    expect(calls.some((u) => u.includes('/models?'))).toBe(true);
    expect(modelOf(calls[calls.length - 1])).toBe('gemini-9.0-flash');
  });

  it('全部失敗時丟出 GeminiUnavailableError，訊息列出試過的模型', async () => {
    const { fetchImpl } = makeFetch((url) =>
      url.includes('/models?')
        ? new Response(JSON.stringify({ models: [] }), { status: 200 })
        : new Response('gone', { status: 404 })
    );
    const err = await callGeminiJson('k', 'p', { preferredModel: '', fetchImpl }).catch((e) => e);
    expect(err).toBeInstanceOf(GeminiUnavailableError);
    expect(String(err.message)).toContain(FALLBACK_MODELS[0]);
  });

  it('金鑰被拒（403）時立刻停止，不再換模型', async () => {
    const { calls, fetchImpl } = makeFetch(() => new Response('denied', { status: 403 }));
    const err = await callGeminiJson('k', 'p', { preferredModel: '', fetchImpl }).catch((e) => e);
    expect(err).toBeInstanceOf(GeminiUnavailableError);
    expect(calls).toHaveLength(1);
  });

  it('暫時錯誤（503）會換模型，但不會去查模型清單', async () => {
    const { calls, fetchImpl } = makeFetch(() => new Response('busy', { status: 503 }));
    await expect(callGeminiJson('k', 'p', { preferredModel: '', fetchImpl })).rejects.toBeInstanceOf(
      GeminiUnavailableError
    );
    expect(calls).toHaveLength(FALLBACK_MODELS.length);
    expect(calls.some((u) => u.includes('/models?'))).toBe(false);
  });
});
