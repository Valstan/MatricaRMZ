import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Отказы ИИ-звена: пул бесплатных аккаунтов Кармана пуст — запросы уходят на
 * платного страхователя.
 *
 * Инцидент 02.12.2026 (промт КАРМАНА #675): отказ воркера логировался как
 * `logError`, из него росло событие `server.general.error` с серьёзностью `error`,
 * а правило «всё с префиксом `server.` и уровнем error уходит в корзину промтов»
 * отправляло каждое такое в корзину и во внешние каналы: 89 одинаковых «критичных
 * ошибок сервера» за сутки (из 118 `server.general.error` за 02.12.2026).
 *
 * Правило: отказ воркера — это деградация с работающей заменой (fail-open по
 * D-243), а не поломка сервера. Событие — одно на окно, с числом отказов, и с
 * серьёзностью `warn`: в разделе «Критические события» видно, в Telegram/МАКС и в
 * корзину промтов — нет.
 *
 * ⚠️ Отдельно живёт событие `server.ai.minimax_pool_unavailable` (`error`):
 * «аккаунт взять нечем» — это задача разработчику, и она уходит в корзину
 * промтов КАРМАНА. Оно тоже одно на окно, а не на каждый запрос.
 */
const events: Array<Record<string, unknown>> = [];

vi.mock('../services/criticalEventsService.js', () => ({
  ingestServerCriticalEvent: vi.fn((args: Record<string, unknown>) => {
    events.push(args);
  }),
}));

const guard = await import('../services/ai/llmFailoverGuard.js');

describe('сторож отказов ИИ-звена', () => {
  beforeEach(() => {
    events.length = 0;
    guard.resetLlmFailoverCounters();
  });

  it('причина отказа достаётся из ответа воркера: pool_empty', () => {
    expect(guard.failoverReasonOf(new Error('503 {"error":"no_free_accounts","reason":"pool_empty"}'))).toBe('pool_empty');
    expect(guard.failoverReasonOf(new Error('503 {"error":"no_free_accounts","reason":"pool_no_tokens"}'))).toBe('pool_no_tokens');
  });

  it('причины без поля reason не теряются: остаётся код статуса или текст', () => {
    expect(guard.failoverReasonOf({ status: 503 })).toBe('http_503');
    const text = guard.failoverReasonOf(new Error('воркер не ответил'));
    expect(text).toContain('воркер не ответил');
    expect(guard.failoverReasonOf(null)).toBe('unknown');
  });

  it('без отказов события нет — пустой отчёт хуже отсутствия отчёта', async () => {
    const res = await guard.runLlmFailoverGuardOnce();
    expect(res).toEqual({ raised: 0, total: 0 });
    expect(events).toHaveLength(0);
  });

  it('десять отказов — одно событие с числом, а не десять событий', async () => {
    for (let i = 0; i < 10; i += 1) {
      guard.noteLlmFailover({ scope: 'engine_photo_advice', reason: 'pool_empty' });
    }
    const res = await guard.runLlmFailoverGuardOnce();
    // Два события: сводка о fail-open (warn) и «аккаунт взять нечем» (error).
    expect(res).toEqual({ raised: 2, total: 10 });
    const summary = events.find((e) => e.eventCode === 'server.ai.karman_failover');
    expect(summary).toBeTruthy();
    expect(summary?.severity).toBe('warn');
    expect(String(summary?.humanMessage)).toContain('10');
    expect(String(summary?.humanMessage)).toContain('pool_empty');
    expect(String(summary?.humanMessage)).toContain('engine_photo_advice');
  });

  it('пул не дал аккаунт — своё событие error: это задача разработчику, а не шум', async () => {
    guard.noteLlmFailover({ scope: 'ai_chat', reason: 'accounts_exhausted' });
    const res = await guard.runLlmFailoverGuardOnce();
    expect(res.raised).toBe(2);
    const pool = events.find((e) => e.eventCode === 'server.ai.minimax_pool_unavailable');
    expect(pool).toBeTruthy();
    expect(pool?.severity).toBe('error');
    expect(String(pool?.humanMessage)).toContain('accounts_exhausted');
  });

  it('вендор не ответил — своё событие, а не «пул не дал аккаунт»', async () => {
    // ⚠️ Аккаунт «Карман» отдал (контракт выдачи от 15.12.2026): ёмкость пула тут
    // ни при чём, наполнять пул бесполезно — это поломка поставщика или сети.
    guard.noteLlmFailover({ scope: 'ai_chat', reason: 'vendor_unavailable' });
    const res = await guard.runLlmFailoverGuardOnce();
    expect(res.raised).toBe(2);
    expect(events.some((e) => e.eventCode === 'server.ai.minimax_pool_unavailable')).toBe(false);
    const vendor = events.find((e) => e.eventCode === 'server.ai.minimax_vendor_unavailable');
    expect(vendor).toBeTruthy();
    expect(vendor?.severity).toBe('error');
    expect(String(vendor?.humanMessage)).toContain('MiniMax');
  });

  it('вендор режет по IP (429) — отдельный код события, не «вендор не ответил» и не «пул»', async () => {
    guard.noteLlmFailover({ scope: 'ai_chat', reason: 'vendor_ip_limited' });
    const res = await guard.runLlmFailoverGuardOnce();
    expect(res.raised).toBe(2);
    expect(events.some((e) => e.eventCode === 'server.ai.minimax_pool_unavailable')).toBe(false);
    expect(events.some((e) => e.eventCode === 'server.ai.minimax_vendor_unavailable')).toBe(false);
    const ip = events.find((e) => e.eventCode === 'server.ai.minimax_vendor_ip_limited');
    expect(ip).toBeTruthy();
    expect(ip?.severity).toBe('error');
    expect(String(ip?.humanMessage)).toContain('429');
    expect(String(ip?.humanMessage)).toContain('не расходуются');
  });

  it('отказ не про пул (страхователь) — события «пул не дал аккаунт» нет', async () => {
    guard.noteLlmFailover({ scope: 'ai_chat', reason: 'http_500' });
    await guard.runLlmFailoverGuardOnce();
    expect(events.some((e) => e.eventCode === 'server.ai.minimax_pool_unavailable')).toBe(false);
  });

  it('одна и та же беда не плодит записи: отпечаток без числа отказов', async () => {
    guard.noteLlmFailover({ scope: 'ai_chat', reason: 'pool_empty' });
    await guard.runLlmFailoverGuardOnce();
    guard.noteLlmFailover({ scope: 'ai_chat', reason: 'pool_empty' });
    await guard.runLlmFailoverGuardOnce();
    const pool = events.filter((e) => e.eventCode === 'server.ai.minimax_pool_unavailable');
    expect(pool).toHaveLength(2);
    expect(pool[0]?.dedupMessage).toBe(pool[1]?.dedupMessage);
  });

  it('после прохода счётчики обнулены: тот же отказ — новое событие, а не продолжение', async () => {
    guard.noteLlmFailover({ scope: 'engine_photo_advice', reason: 'pool_empty' });
    await guard.runLlmFailoverGuardOnce();
    const res = await guard.runLlmFailoverGuardOnce();
    expect(res).toEqual({ raised: 0, total: 0 });
    expect(events).toHaveLength(2);

    guard.noteLlmFailover({ scope: 'engine_photo_advice', reason: 'pool_empty' });
    const again = await guard.runLlmFailoverGuardOnce();
    expect(again).toEqual({ raised: 2, total: 1 });
    expect(events).toHaveLength(4);
  });

  it('разные причины считаются раздельно, но в одно событие', async () => {
    guard.noteLlmFailover({ scope: 'engine_photo_advice', reason: 'pool_empty' });
    guard.noteLlmFailover({ scope: 'engine_photo_advice', reason: 'pool_no_tokens' });
    guard.noteLlmFailover({ scope: 'ai_chat', reason: 'pool_empty' });
    const res = await guard.runLlmFailoverGuardOnce();
    expect(res.total).toBe(3);
    const summary = events.find((e) => e.eventCode === 'server.ai.karman_failover');
    const details = JSON.stringify(summary?.aiDetails ?? {});
    expect(details).toContain('pool_no_tokens');
    expect(details).toContain('ai_chat');
  });
});
