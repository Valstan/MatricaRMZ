// Fail-open на платного страхователя при ЗАВИСАНИИ воркера (промт КАРМАНА #879).
//
// Что было: на весь вызов был один `AbortController`. Когда воркер MiniMax не
// отвечал (зависал), потолок `timeoutMs` прерывал общий сигнал — и откат на
// платного страхователя (D-243) уходил в уже прерванный запрос. Страхователь не
// срабатывал, и вопрос оператора оставался без ответа: fail-open в самом важном
// случае не срабатывал.
//
// Что стало: у каждого звена свой сигнал и своя доля бюджета — воркер живёт до
// общего потолка, страхователь получает остаток плюс гарантированный минимум.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Call = { baseUrl: string; signalAbortedAtStart: boolean };

const { calls, state } = vi.hoisted(() => ({
  calls: [] as Call[],
  state: { workerMode: 'hang' as 'hang' | 'fail' },
}));

vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages: { create: (params: unknown, init: { signal?: AbortSignal }) => Promise<unknown> };
    constructor(public opts: { baseURL?: string }) {
      const baseUrl = String(opts?.baseURL ?? '');
      const isWorker = baseUrl.includes('127.0.0.1');
      this.messages = {
        create: async (_params: unknown, init: { signal?: AbortSignal }) => {
          calls.push({ baseUrl, signalAbortedAtStart: Boolean(init?.signal?.aborted) });
          if (isWorker && state.workerMode === 'hang') {
            // Воркер завис: ответа не будет, пока не сработает потолок.
            return new Promise((_resolve, reject) => {
              const signal = init?.signal;
              if (!signal) return;
              const abort = () => {
                const err = new Error('The operation was aborted due to timeout');
                err.name = 'AbortError';
                reject(err);
              };
              if (signal.aborted) abort();
              else signal.addEventListener('abort', abort);
            });
          }
          if (isWorker) {
            // Отказ пула Кармана: 503 с честной причиной.
            const err = new Error('Error: 503 {"error":"no_free_accounts","reason":"pool_empty"}') as Error & {
              status: number;
            };
            err.status = 503;
            throw err;
          }
          return {
            id: 'msg',
            type: 'message',
            role: 'assistant',
            model: 'deepseek-flash',
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'ответ страхователя' }],
            usage: { input_tokens: 10, output_tokens: 5 },
          };
        },
      };
    }
  }
  return { default: FakeAnthropic };
});

const originalProvider = process.env.MATRICA_AI_PROVIDER;
const originalKey = process.env.MATRICA_AI_DEEPSEEK_API_KEY;

beforeEach(() => {
  calls.length = 0;
  state.workerMode = 'hang';
  process.env.MATRICA_AI_PROVIDER = 'minimax';
  process.env.MATRICA_AI_DEEPSEEK_API_KEY = 'test-key';
});

afterEach(() => {
  if (originalProvider == null) delete process.env.MATRICA_AI_PROVIDER;
  else process.env.MATRICA_AI_PROVIDER = originalProvider;
  if (originalKey == null) delete process.env.MATRICA_AI_DEEPSEEK_API_KEY;
  else process.env.MATRICA_AI_DEEPSEEK_API_KEY = originalKey;
});

/** Свежий модуль: у провайдера есть кэш клиентов, его надо чистить между тестами. */
async function loadProvider() {
  vi.resetModules();
  return await import('../services/ai/llmProvider.js');
}

describe('отказ воркера MiniMax — уходим на платного страхователя', () => {
  it('воркер завис: страхователь всё равно отвечает (сигнал к этому моменту не прерван)', async () => {
    const { callLlm } = await loadProvider();

    const text = await callLlm({
      model: 'deepseek-flash',
      system: 's',
      user: 'u',
      scope: 'test',
      options: { timeoutMs: 120 },
    });

    expect(text).toBe('ответ страхователя');
    const worker = calls.filter((c) => c.baseUrl.includes('127.0.0.1'));
    const insurer = calls.filter((c) => !c.baseUrl.includes('127.0.0.1'));
    expect(worker).toHaveLength(1);
    expect(insurer).toHaveLength(1);
    // Ключевое: страхователь не пришёл в запрос с уже прерванным сигналом.
    expect(insurer[0]?.signalAbortedAtStart).toBe(false);
  });

  it('воркер ответил отказом пула: страхователь отвечает, причина видна как pool_empty', async () => {
    state.workerMode = 'fail';
    const { callLlm } = await loadProvider();
    const guard = await import('../services/ai/llmFailoverGuard.js');

    const text = await callLlm({
      model: 'deepseek-flash',
      system: 's',
      user: 'u',
      scope: 'test',
      options: { timeoutMs: 5_000 },
    });

    expect(text).toBe('ответ страхователя');
    const reasons = guard.listPendingFailovers();
    expect(reasons[0]?.reason).toBe('pool_empty');
    expect(reasons[0]?.count).toBe(1);
  });

  it('воркер завис: причина отказа — таймаут, а не «неизвестно»', async () => {
    const { callLlm } = await loadProvider();
    const guard = await import('../services/ai/llmFailoverGuard.js');

    await callLlm({
      model: 'deepseek-flash',
      system: 's',
      user: 'u',
      scope: 'test',
      options: { timeoutMs: 120 },
    });

    expect(guard.listPendingFailovers()[0]?.reason).toBe('timeout');
  });
});
