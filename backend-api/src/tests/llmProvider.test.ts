import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const create = vi.fn();

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create, stream: vi.fn() };
  },
}));

import { callLlm, callLlmJson, callLlmWithTools, LlmOutputTruncatedError } from '../services/ai/llmProvider.js';
import { listCriticalEvents } from '../services/criticalEventsService.js';

const TOOL_USE_RESPONSE = {
  content: [{ type: 'tool_use', id: 'tu-1', name: 'sql_query', input: {} }],
  stop_reason: 'tool_use',
  usage: { input_tokens: 10, output_tokens: 5 },
};

function textResponse(text: string) {
  return {
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 3, output_tokens: 7 },
  };
}

const TOOLS = [
  { name: 'sql_query', description: 'q', input_schema: { type: 'object' as const, properties: {} } },
];

beforeEach(() => {
  create.mockReset();
  process.env.MATRICA_AI_DEEPSEEK_API_KEY = 'test-key';
  delete process.env.MATRICA_AI_PROVIDER;
});

describe('callLlmWithTools', () => {
  it('досинтезирует ответ, когда шаги кончились на вызове инструмента', async () => {
    create
      .mockResolvedValueOnce(TOOL_USE_RESPONSE)
      .mockResolvedValueOnce(TOOL_USE_RESPONSE)
      .mockResolvedValueOnce(textResponse('Двигателей в ремонте: 7.'));

    const result = await callLlmWithTools({
      model: 'deepseek-flash',
      systemBlocks: [{ type: 'text', text: 'system' }],
      userMessage: 'сколько двигателей в ремонте?',
      tools: TOOLS,
      maxSteps: 2,
      executeTool: async () => ({ content: 'rows: 7' }),
    });

    expect(result.text).toBe('Двигателей в ремонте: 7.');
    expect(result.steps).toBe(2);
    expect(create).toHaveBeenCalledTimes(3);
    expect(result.inputTokens).toBe(23);
    expect(result.outputTokens).toBe(17);

    // Инструкция дописана в последнее сообщение пользователя, а не отдельным сообщением:
    // два user-сообщения подряд эндпойнт не принимает.
    const lastCall = create.mock.calls[2]?.[0] as { messages: { role: string; content: unknown }[] };
    const lastMessage = lastCall.messages[lastCall.messages.length - 1];
    expect(lastMessage?.role).toBe('user');
    const blocks = lastMessage?.content as { type: string; text?: string }[];
    expect(blocks[0]?.type).toBe('tool_result');
    expect(blocks[blocks.length - 1]?.text).toContain('Лимит обращений к инструментам исчерпан');
  });

  it('отдаёт текст последнего шага, если досинтез вернул пустоту', async () => {
    create
      .mockResolvedValueOnce({ ...TOOL_USE_RESPONSE, content: [{ type: 'text', text: 'промежуточный вывод' }, ...TOOL_USE_RESPONSE.content] })
      .mockResolvedValueOnce(textResponse(''));

    const result = await callLlmWithTools({
      model: 'deepseek-flash',
      systemBlocks: [{ type: 'text', text: 'system' }],
      userMessage: 'вопрос',
      tools: TOOLS,
      maxSteps: 1,
      executeTool: async () => ({ content: 'ok' }),
    });

    expect(result.text).toBe('промежуточный вывод');
  });

  it('финальному вызову инструменты не отдаёт — иначе модель зовёт их вместо ответа', async () => {
    create.mockResolvedValueOnce(TOOL_USE_RESPONSE).mockResolvedValueOnce(textResponse('Итог: 7 двигателей.'));

    await callLlmWithTools({
      model: 'deepseek-flash',
      systemBlocks: [{ type: 'text', text: 'system' }],
      userMessage: 'вопрос',
      tools: TOOLS,
      maxSteps: 1,
      executeTool: async () => ({ content: 'ok' }),
    });

    const stepParams = create.mock.calls[0]?.[0] as { tools?: unknown };
    const finalParams = create.mock.calls[1]?.[0] as { tools?: unknown };
    expect(stepParams.tools).toEqual(TOOLS);
    expect(finalParams.tools).toBeUndefined();
  });

  it('если эндпойнт не принял историю без тулов — повторяет финальный вызов с ними', async () => {
    create
      .mockResolvedValueOnce(TOOL_USE_RESPONSE)
      .mockRejectedValueOnce(new Error('400 tools required for tool_use history'))
      .mockResolvedValueOnce(textResponse('Ответ по собранным данным.'));

    const result = await callLlmWithTools({
      model: 'deepseek-flash',
      systemBlocks: [{ type: 'text', text: 'system' }],
      userMessage: 'вопрос',
      tools: TOOLS,
      maxSteps: 1,
      executeTool: async () => ({ content: 'ok' }),
    });

    expect(result.text).toBe('Ответ по собранным данным.');
    expect((create.mock.calls[2]?.[0] as { tools?: unknown }).tools).toEqual(TOOLS);
  });

  it('возвращает текст сразу, как только модель перестала звать инструменты', async () => {
    create.mockResolvedValueOnce(textResponse('Готово.'));

    const result = await callLlmWithTools({
      model: 'deepseek-flash',
      systemBlocks: [{ type: 'text', text: 'system' }],
      userMessage: 'вопрос',
      tools: TOOLS,
      maxSteps: 4,
      executeTool: async () => ({ content: 'ok' }),
    });

    expect(result.text).toBe('Готово.');
    expect(result.steps).toBe(1);
    expect(result.stopReason).toBe('end_turn');
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('fail-open на платного страхователя', () => {
  /** Отказ воркера, который fail-open обязан перехватить (503 — не 400/401/403). */
  const workerDown = () => Object.assign(new Error('503 pool_empty'), { status: 503 });

  it('в пути ИИваныча страхователь получает СВОЁ имя модели, а не имя воркера', async () => {
    process.env.MATRICA_AI_PROVIDER = 'minimax';
    create
      .mockRejectedValueOnce(workerDown())
      .mockResolvedValueOnce(textResponse('Ответ платного страхователя.'));

    const result = await callLlmWithTools({
      model: 'deepseek-flash',
      systemBlocks: [{ type: 'text', text: 'system' }],
      userMessage: 'вопрос',
      tools: [],
      maxSteps: 1,
      executeTool: async () => ({ content: 'ok' }),
    });

    expect(result.text).toBe('Ответ платного страхователя.');
    expect(result.answerSource).toBe('deepseek');
    const workerCall = create.mock.calls[0]?.[0] as { model: string };
    const failoverCall = create.mock.calls[1]?.[0] as { model: string };
    expect(workerCall.model).toBe('minimax-m3.1-flash');
    // Имя модели — свойство звена: DeepSeek со именем воркера отвечает 400 и страховка
    // не срабатывает (проверено на проде 22.11.2026).
    expect(failoverCall.model).toBe('deepseek-flash');
  });

  it('в простом вызове страхователь тоже получает своё имя модели', async () => {
    process.env.MATRICA_AI_PROVIDER = 'minimax';
    create.mockRejectedValueOnce(workerDown()).mockResolvedValueOnce(textResponse('Ответ страхователя.'));

    const text = await callLlm({ model: 'deepseek-flash', system: 'system', user: 'user' });

    expect(text).toBe('Ответ страхователя.');
    const failoverCall = create.mock.calls[1]?.[0] as { model: string };
    expect(failoverCall.model).toBe('deepseek-flash');
  });

  it('заголовок бюджета уходит воркеру, страхователю — нет', async () => {
    process.env.MATRICA_AI_PROVIDER = 'minimax';
    create.mockRejectedValueOnce(workerDown()).mockResolvedValueOnce(textResponse('ок'));

    const text = await callLlm({
      model: 'deepseek-flash',
      system: 'system',
      user: 'user',
      options: { timeoutMs: 60_000 },
    });

    expect(text).toBe('ок');
    const workerInit = create.mock.calls[0]?.[1] as { headers?: Record<string, string> };
    const failoverInit = create.mock.calls[1]?.[1] as { headers?: Record<string, string> };
    const budget = Number(workerInit.headers?.['x-matrica-timeout-ms']);
    expect(budget).toBeGreaterThan(0);
    expect(budget).toBeLessThanOrEqual(60_000);
    expect(failoverInit.headers?.['x-matrica-timeout-ms']).toBeUndefined();
  });

  it('400 от воркера откатом не считается — это наша ошибка, а не отказ звена', async () => {
    process.env.MATRICA_AI_PROVIDER = 'minimax';
    create.mockRejectedValueOnce(Object.assign(new Error('400 bad request'), { status: 400 }));

    await expect(
      callLlm({ model: 'deepseek-flash', system: 'system', user: 'user' }),
    ).rejects.toThrow(/400 bad request/);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('отказ воркера не всплывает в ленте тревог как «критичная ошибка сервера»', async () => {
    // Промт КАРМАНА #937 (событие `server.general.error` от 03.12.2026): уведомление
    // о переходе на страхователя пришло в ленту владельца как инцидент и ушло в корзину
    // промтов КАРМАНА. Проверяем сквозняком: реальный вызов → реальная лента тревог.
    const originalLogsDir = process.env.MATRICA_LOGS_DIR;
    const logsDir = await mkdtemp(join(tmpdir(), 'matricarmz-llm-failover-'));
    process.env.MATRICA_LOGS_DIR = logsDir;
    try {
      process.env.MATRICA_AI_PROVIDER = 'minimax';
      create
        .mockRejectedValueOnce(Object.assign(new Error('503 {"error":"no_free_accounts","reason":"pool_empty"}'), { status: 503 }))
        .mockResolvedValueOnce(textResponse('Ответ страхователя.'));

      const text = await callLlm({ model: 'deepseek-flash', system: 'system', user: 'user', scope: 'log-analysis' });

      expect(text).toBe('Ответ страхователя.');
      expect(listCriticalEvents({ days: 1, limit: 20 })).toHaveLength(0);
    } finally {
      if (originalLogsDir == null) delete process.env.MATRICA_LOGS_DIR;
      else process.env.MATRICA_LOGS_DIR = originalLogsDir;
      await rm(logsDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe('callLlmJson', () => {
  const JSON_ARGS = {
    model: 'deepseek-flash',
    system: 'system',
    user: 'user',
    toolName: 'report',
    toolDescription: 'отчёт',
    schema: { properties: {} },
  };

  it('на deepseek не принуждает tool_choice (thinking-режим его отвергает)', async () => {
    create.mockResolvedValueOnce({
      content: [{ type: 'tool_use', id: 'tu-1', name: 'report', input: { ok: true } }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 1, output_tokens: 1 },
    });

    const result = await callLlmJson<{ ok: boolean }>(JSON_ARGS);

    expect(result).toEqual({ ok: true });
    const params = create.mock.calls[0]?.[0] as { tool_choice?: unknown; system: string };
    expect(params.tool_choice).toBeUndefined();
    expect(params.system).toContain('report');
  });

  it('на anthropic принуждает tool_choice и откатывается на инструкцию при отказе', async () => {
    process.env.MATRICA_AI_PROVIDER = 'anthropic';
    process.env.MATRICA_AI_CLAUDE_API_KEY = 'test-key';
    create
      .mockRejectedValueOnce(new Error('400 {"error":{"message":"Thinking mode does not support this tool_choice"}}'))
      .mockResolvedValueOnce({
        content: [{ type: 'tool_use', id: 'tu-1', name: 'report', input: { ok: 1 } }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 1, output_tokens: 1 },
      });

    const result = await callLlmJson<{ ok: number }>(JSON_ARGS);

    expect(result).toEqual({ ok: 1 });
    expect(create).toHaveBeenCalledTimes(2);
    expect((create.mock.calls[0]?.[0] as { tool_choice?: unknown }).tool_choice).toEqual({
      type: 'tool',
      name: 'report',
    });
    expect((create.mock.calls[1]?.[0] as { tool_choice?: unknown }).tool_choice).toBeUndefined();
  });

  it('обрезание потолком — отдельная ошибка, а не «модель не вернула отчёт»', async () => {
    create.mockResolvedValueOnce({
      content: [{ type: 'thinking', thinking: '…' }],
      stop_reason: 'max_tokens',
      usage: { input_tokens: 1, output_tokens: 2048 },
    });

    await expect(callLlmJson({ ...JSON_ARGS, options: { maxTokens: 2048 } })).rejects.toBeInstanceOf(
      LlmOutputTruncatedError,
    );
  });

  it('обрезанный вызов инструмента за отчёт не выдаётся — аргументы недописаны', async () => {
    create.mockResolvedValueOnce({
      content: [{ type: 'tool_use', id: 'tu-1', name: 'report', input: { severity: 'warn' } }],
      stop_reason: 'max_tokens',
      usage: { input_tokens: 1, output_tokens: 2048 },
    });

    await expect(callLlmJson(JSON_ARGS)).rejects.toBeInstanceOf(LlmOutputTruncatedError);
  });

  it('контроль: без инструмента и без обрезания по-прежнему null', async () => {
    create.mockResolvedValueOnce(textResponse('не буду звать инструмент'));

    await expect(callLlmJson(JSON_ARGS)).resolves.toBeNull();
  });
});

describe('callLlm', () => {
  const ARGS = { model: 'deepseek-flash', system: 'system', user: 'user', scope: 'usage-digest' };

  it('обрезанный текст не выдаётся за законченный', async () => {
    create.mockResolvedValueOnce({
      content: [{ type: 'text', text: 'Наблюдения недели:\n- Склад активен, а' }],
      stop_reason: 'max_tokens',
      usage: { input_tokens: 1, output_tokens: 1200 },
    });

    await expect(callLlm({ ...ARGS, options: { maxTokens: 1200 } })).rejects.toThrow(/max_tokens=1200 \(usage-digest\)/);
  });

  it('контроль: пустой ответ без обрезания остаётся пустой строкой', async () => {
    create.mockResolvedValueOnce(textResponse(''));

    await expect(callLlm(ARGS)).resolves.toBe('');
  });

  it('признак конца попадает в строку расхода', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    create.mockResolvedValueOnce(textResponse('ok'));

    await callLlm(ARGS);

    const line = log.mock.calls.map((c) => String(c[0])).find((s) => s.includes('llm usage'));
    log.mockRestore();
    expect(line).toContain('"stop":"end_turn"');
  });
});
