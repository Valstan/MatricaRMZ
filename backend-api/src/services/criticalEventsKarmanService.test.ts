import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  BASKET_DEDUP_WINDOW_MS,
  CRITICAL_EVENTS_TO_BASKET,
  basketFingerprint,
  buildBasketPrompt,
  createKarmanBasketCollector,
  resolveKarmanPromptsBase,
  shouldSendEventToBasket,
  type KarmanBasketDeps,
} from './criticalEventsKarmanService.js';
import { ingestClientCriticalEvent, listCriticalEvents, type CriticalEventRecord } from './criticalEventsService.js';
import { LLM_FAILOVER_NOTICE_MESSAGE } from './llmFailoverNotice.js';

const PROJECT = 'MatricaRMZ';

type FetchCall = { url: string; init: RequestInit };

function fakeFetch(
  responder: (call: FetchCall) => { status: number; body?: string },
): { impl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    const { status, body = '' } = responder(call);
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function event(overrides: Partial<CriticalEventRecord> = {}): CriticalEventRecord {
  return {
    id: 'evt-1',
    createdAt: Date.now(),
    source: 'client',
    severity: 'error',
    category: 'sync',
    eventCode: 'client.sync.stuck_pending',
    title: 'Очередь отправки на сервер застряла',
    humanMessage: 'Очередь отправки на сервер застряла: строки не уходят — 617 шт.',
    aiDetails: JSON.stringify({ appVersion: '3.149.0' }),
    username: 'oper',
    clientId: 'PC20-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
    fingerprint: 'fp-1',
    ...overrides,
  };
}

let dir: string;
let prevLogsDir: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'basket-'));
  prevLogsDir = process.env.MATRICA_LOGS_DIR;
  process.env.MATRICA_LOGS_DIR = dir;
});

afterEach(() => {
  if (prevLogsDir === undefined) delete process.env.MATRICA_LOGS_DIR;
  else process.env.MATRICA_LOGS_DIR = prevLogsDir;
  rmSync(dir, { recursive: true, force: true });
});

function collectorDeps(fetchImpl: typeof fetch, extra: Partial<KarmanBasketDeps> = {}): KarmanBasketDeps {
  return {
    fetchImpl,
    logsDir: dir,
    config: { base: 'https://karman.example', token: 'secret' },
    resolveMachine: async () => ({ name: 'PC20', version: '3.149.0', username: 'оператор' }),
    ...extra,
  };
}

describe('перечень событий, которые уходят в корзину', () => {
  it('предупреждение в корзину не идёт — это шум, а не задача', () => {
    expect(shouldSendEventToBasket({ eventCode: 'client.sync.network_transient', severity: 'warn' })).toBe(false);
    expect(shouldSendEventToBasket({ eventCode: 'client.update.full_download', severity: 'warn' })).toBe(false);
    expect(
      shouldSendEventToBasket({ eventCode: 'server.sync.pipeline_poll_misconfigured', severity: 'warn' }),
    ).toBe(false);
  });

  it('ошибка клиента из перечня идёт, а чужой код — нет', () => {
    expect(shouldSendEventToBasket({ eventCode: 'client.sync.stuck_pending', severity: 'error' })).toBe(true);
    expect(shouldSendEventToBasket({ eventCode: 'client.sync.blocked_rows', severity: 'error' })).toBe(true);
    expect(shouldSendEventToBasket({ eventCode: 'client.что-то.новое', severity: 'error' })).toBe(false);
  });

  it('критичность сервера идёт в корзину', () => {
    expect(shouldSendEventToBasket({ eventCode: 'server.db.invalid_uuid', severity: 'fatal' })).toBe(true);
    expect(shouldSendEventToBasket({ eventCode: 'server.sync.schema_guard_failed', severity: 'fatal' })).toBe(true);
    expect(shouldSendEventToBasket({ eventCode: 'server.general.error', severity: 'error' })).toBe(true);
  });

  it('перечень записан явно: код и серьёзность', () => {
    const rule = CRITICAL_EVENTS_TO_BASKET.find((item) => item.code === 'client.sync.stuck_pending');
    expect(rule).toBeTruthy();
    expect(rule?.severity).toBe('error');
  });

  // Промт КАРМАНА #1441: «снимок не подтверждён» — своя запись в корзине и свой
  // playbook. По общему «критичному флагу» разбор уходил читать несуществующую
  // потерю снимка (снимок в базе лежал — не дошёл ответ).
  it('неподтверждённый снимок диагностики идёт в корзину со своим указанием что делать', () => {
    expect(shouldSendEventToBasket({ eventCode: 'client.diagnostics.snapshot_not_acknowledged', severity: 'error' })).toBe(true);
    const prompt = buildBasketPrompt(
      event({
        eventCode: 'client.diagnostics.snapshot_not_acknowledged',
        title: 'Сервер не ответил вовремя на снимок диагностики',
        humanMessage: 'Сервер не ответил вовремя на снимок диагностики: diagnostics snapshot not acknowledged',
      }),
      { name: 'PC79', version: '3.159.0', username: 'оператор' },
    );
    expect(prompt.body).toContain('client.diagnostics.snapshot_not_acknowledged');
    expect(prompt.body).toContain('снимок диагностики');
  });
});

/**
 * MiniMax: пул аккаунтов не дал аккаунт.
 *
 * Сводка о fail-open (`server.ai.karman_failover`) — это «вопросы обслужил
 * платный страхователь», и она `warn`: в корзину не идёт. А «аккаунт взять
 * нечем» — задача разработчику, и она уходит в корзину отдельным событием
 * `error`. То же — с клиента: локальный MiniMax на машине оператора.
 */
describe('MiniMax: пул не дал аккаунт — это задача разработчику', () => {
  it('серверное событие о пуле уходит в корзину, а сводка о fail-open — нет', () => {
    expect(shouldSendEventToBasket({ eventCode: 'server.ai.minimax_pool_unavailable', severity: 'error' })).toBe(true);
    expect(shouldSendEventToBasket({ eventCode: 'server.ai.karman_failover', severity: 'warn' })).toBe(false);
  });

  it('клиентские беды локального MiniMax тоже уходят в корзину', () => {
    expect(shouldSendEventToBasket({ eventCode: 'client.minimax.pool_unavailable', severity: 'error' })).toBe(true);
    expect(shouldSendEventToBasket({ eventCode: 'client.minimax.quota_exhausted', severity: 'error' })).toBe(true);
  });

  it('запись уходит в раздел «Матрица РМЗ» с кодом события и playbook', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 201, body: '{"id":1}' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    const result = await collector.handleEvent(
      event({
        id: 'evt-pool',
        source: 'server',
        severity: 'error',
        category: 'backend',
        eventCode: 'server.ai.minimax_pool_unavailable',
        title: 'Пул аккаунтов MiniMax не дал аккаунт',
        humanMessage: 'Пул аккаунтов MiniMax не дал аккаунт (vendor_unavailable) — 12 отказов за окно.',
        aiDetails: JSON.stringify({ source: 'server', eventCode: 'server.ai.minimax_pool_unavailable', total: 12 }),
        fingerprint: 'fp-pool',
      }),
    );

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const body = String(calls[0]?.init.body ?? '');
    expect(body).toContain('server.ai.minimax_pool_unavailable');
    expect(body).toContain('Пул аккаунтов MiniMax не дал аккаунт');
    // Playbook: что разработчику делать с этой бедой.
    expect(body).toContain('наполнение бесплатного пула');
  });
});

describe('запись читается как заявка', () => {
  it('в ней есть что случилось, где, когда, версия, код, сообщение и что делать', () => {
    const prompt = buildBasketPrompt(event({ createdAt: Date.parse('2026-11-28T10:00:00Z') }), {
      name: 'PC20',
      version: '3.149.0',
      username: 'оператор',
    });
    expect(prompt.title).toContain('Критическое событие');
    expect(prompt.body).toContain('## Что случилось');
    expect(prompt.body).toContain('Очередь отправки на сервер застряла');
    expect(prompt.body).toContain('PC20');
    expect(prompt.body).toContain('3.149.0');
    expect(prompt.body).toContain('client.sync.stuck_pending');
    expect(prompt.body).toContain('## Когда');
    expect(prompt.body).toContain('## Что делать');
    expect(prompt.body).toContain('починить очередь');
  });

  it('машина без сведений — запись всё равно уходит и говорит, что не знает', () => {
    const prompt = buildBasketPrompt(event({ clientId: null }), null);
    expect(prompt.body).toContain('Версия программы: неизвестна');
    expect(prompt.body).toContain('Машина: неизвестна');
  });
});

describe('защита от повторов', () => {
  it('десять одинаковых событий подряд дают одну запись', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 201, body: '{"id":1}' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    for (let i = 0; i < 10; i += 1) {
      await collector.handleEvent(event({ id: `evt-${i}`, fingerprint: 'fp-same' }));
    }
    expect(calls).toHaveLength(1);
  });

  it('второе, отличное по содержанию, уходит отдельной записью', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 201, body: '{"id":1}' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    await collector.handleEvent(event({ id: 'evt-1', fingerprint: 'fp-a' }));
    await collector.handleEvent(event({ id: 'evt-2', fingerprint: 'fp-b' }));
    expect(calls).toHaveLength(2);
  });

  it('та же беда с выросшим счётчиком — новая беда и уходит в корзину', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 201, body: '{"id":1}' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    // Отпечаток журнала для застрявшей очереди — «машина + счётчик строк».
    await collector.handleEvent(event({ id: 'evt-1', fingerprint: 'client|PC20|617' }));
    await collector.handleEvent(event({ id: 'evt-2', fingerprint: 'client|PC20|620' }));
    expect(calls).toHaveLength(2);
  });

  it('через четыре часа то же самое сообщение уходит снова', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 201, body: '{"id":1}' }));
    let clock = Date.parse('2026-11-28T10:00:00Z');
    const collector = createKarmanBasketCollector(
      collectorDeps(impl, { now: () => clock, windowMs: BASKET_DEDUP_WINDOW_MS }),
    );
    await collector.handleEvent(event({ id: 'evt-1', fingerprint: 'fp-same' }));
    clock += BASKET_DEDUP_WINDOW_MS - 60_000;
    await collector.handleEvent(event({ id: 'evt-2', fingerprint: 'fp-same' }));
    expect(calls).toHaveLength(1);
    clock += 2 * 60_000;
    await collector.handleEvent(event({ id: 'evt-3', fingerprint: 'fp-same' }));
    expect(calls).toHaveLength(2);
  });

  it('отпечаток включает машину и суть сообщения', () => {
    const a = basketFingerprint(event({ clientId: 'PC20', fingerprint: '' }));
    const b = basketFingerprint(event({ clientId: 'PC21', fingerprint: '' }));
    const c = basketFingerprint(event({ clientId: 'PC20', fingerprint: '', humanMessage: 'другая беда' }));
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });
});

describe('корзина недоступна — событие не теряется', () => {
  it('сервер не падает, а событие остаётся в журнале', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 503, body: 'канал не настроен' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    ingestClientCriticalEvent({
      eventCode: 'client.sync.stuck_pending',
      title: 'Очередь отправки на сервер застряла',
      humanMessage: 'Очередь застряла: 617 шт. (проба недоступности корзины)',
      category: 'sync',
      severity: 'error',
      clientId: 'PC20-test',
      username: 'oper',
      dedupMessage: 'PC20-test|617',
    });
    const result = await collector.handleEvent(
      event({ id: 'evt-fail', fingerprint: 'fp-fail', humanMessage: 'Очередь застряла: 617 шт. (проба недоступности корзины)' }),
    );
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(1);
    // Событие осталось в журнале: администратор его видит и может удалить.
    const inJournal = listCriticalEvents({ days: 3, limit: 100 });
    expect(inJournal.some((row) => row.eventCode === 'client.sync.stuck_pending')).toBe(true);
  });

  it('нет настройки канала — тихий отказ, а не ошибка', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 201 }));
    const collector = createKarmanBasketCollector(collectorDeps(impl, { config: null }));
    const result = await collector.handleEvent(event());
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe('внутренний поток промтов не тащится в корзину', () => {
  it('сборщик только пишет: список промтов он не читает', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 201, body: '{"id":1}' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    await collector.handleEvent(event());
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`https://karman.example/api/prompts`);
    expect(calls[0]?.init.method).toBe('POST');
    // Ни одного GET'а: раздел промтов сборщик не читает — оттуда приехала бы
    // внутренняя переписка программы, а она не критическая ошибка.
    expect(calls.some((call) => String(call.init.method ?? 'GET').toUpperCase() === 'GET')).toBe(false);
  });

  it('запись уходит в раздел «Матрица РМЗ» с секретом канала', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 201, body: '{"id":7}' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    await collector.handleEvent(event());
    const init = calls[0]?.init as { headers?: Record<string, string>; body?: string };
    expect(init.headers?.Authorization).toBe('Bearer secret');
    const body = JSON.parse(String(init.body ?? '{}')) as { project?: string; title?: string; body?: string };
    expect(body.project).toBe(PROJECT);
    expect(body.title).toContain('Критическое событие');
    expect(body.body).toContain('## Что делать');
  });
});

describe('адрес и секрет канала', () => {
  it('адрес берётся из настройки, иначе — из адреса хранилища', () => {
    expect(resolveKarmanPromptsBase({ MATRICA_KARMAN_PROMPTS_URL: 'https://karman.example/' } as NodeJS.ProcessEnv)).toBe(
      'https://karman.example',
    );
    expect(
      resolveKarmanPromptsBase({ SECRETS_VAULT_URL: 'https://karman.example/api/secrets' } as NodeJS.ProcessEnv),
    ).toBe('https://karman.example');
    expect(resolveKarmanPromptsBase({} as NodeJS.ProcessEnv)).toBe('');
  });
});

describe('проход по журналу', () => {
  it('новое событие уходит в корзину, а лежавшее до старта — нет', async () => {
    mkdirSync(dir, { recursive: true });
    // Событие, лежавшее в журнале ДО старта сборщика.
    writeFileSync(
      join(dir, 'critical-events.ndjson'),
      `${JSON.stringify(event({ id: 'old-evt', fingerprint: 'fp-old', createdAt: Date.now() - 60_000 }))}\n`,
      'utf-8',
    );
    const { impl, calls } = fakeFetch(() => ({ status: 201, body: '{"id":1}' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    collector.prime(listCriticalEvents({ days: 3, limit: 100 }));
    await collector.tick();
    expect(calls).toHaveLength(0);

    // Новое событие после старта — уходит.
    writeFileSync(
      join(dir, 'critical-events.ndjson'),
      `${JSON.stringify(event({ id: 'old-evt', fingerprint: 'fp-old', createdAt: Date.now() - 60_000 }))}\n${JSON.stringify(
        event({ id: 'new-evt', fingerprint: 'fp-new', createdAt: Date.now() }),
      )}\n`,
      'utf-8',
    );
    await collector.tick();
    expect(calls).toHaveLength(1);
    expect(String(calls[0]?.init.body)).toContain('Критическое событие');
  });

  it('журнал отправок лежит рядом с журналом событий и помнит, что ушло', async () => {
    const { impl } = fakeFetch(() => ({ status: 201, body: '{"id":9}' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    await collector.handleEvent(event({ id: 'evt-1', fingerprint: 'fp-write' }));
    const raw = readFileSync(join(dir, 'critical-events-basket.ndjson'), 'utf-8');
    const rows = raw
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { fingerprint: string; promptId: number | null });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.fingerprint).toBe('fp-write');
    expect(rows[0]?.promptId).toBe(9);
  });
});

/**
 * Промт КАРМАНА #949: событие `server.general.error` «graceful shutdown: drain timed out,
 * exiting» (03.12.2026 06:50:52 МСК, запись `8fb13eae-…`) доехало до владельца как
 * «критичная ошибка сервера».
 *
 * Строку записал УХОДЯЩИЙ инстанс старой сборки (журнал общий для обоих инстансов и
 * переживает перезапуск), а в корзину её унёс уже новый инстанс. Правка #677 закрыла запись
 * таких строк — но не доставку: запись, уже лежащая в журнале, доезжала до владельца как
 * задача. Ниже — вид записи с прода (без метаданных `drainTimeoutMs`, которые пишет уже
 * исправленная сборка).
 */
describe('плановый останов сервера не доезжает до владельца как задача (#949)', () => {
  const shutdownEvent = (overrides: Partial<CriticalEventRecord> = {}): CriticalEventRecord =>
    event({
      id: 'evt-shutdown',
      source: 'server',
      severity: 'error',
      category: 'backend',
      eventCode: 'server.general.error',
      title: 'Критичная ошибка сервера',
      humanMessage: 'Критичная ошибка сервера: graceful shutdown: drain timed out, exiting',
      aiDetails: JSON.stringify({
        source: 'server',
        level: 'error',
        message: 'graceful shutdown: drain timed out, exiting',
        metadata: { signal: 'SIGTERM' },
        timestamp: 1796269852292,
      }),
      username: null,
      clientId: null,
      fingerprint: 'server|null||server.general.error|graceful shutdown: drain timed out, exiting',
      ...overrides,
    });

  it('запись о плановом останове не проходит шлюз корзины', () => {
    expect(shouldSendEventToBasket(shutdownEvent())).toBe(false);
  });

  it('запись о плановом останове не уходит в корзину — ни одного запроса', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 201, body: '{"id":1}' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    const result = await collector.handleEvent(shutdownEvent());
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('настоящая серверная беда в корзину уходит (сторож не слепнет)', async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 201, body: '{"id":1}' }));
    const collector = createKarmanBasketCollector(collectorDeps(impl));
    const result = await collector.handleEvent(
      shutdownEvent({
        id: 'evt-real',
        humanMessage: 'Критичная ошибка сервера: db query failed: connection terminated unexpectedly',
        aiDetails: JSON.stringify({
          source: 'server',
          level: 'error',
          message: 'db query failed: connection terminated unexpectedly',
          metadata: { error: 'connection terminated unexpectedly' },
          timestamp: 1796269852292,
        }),
        fingerprint: 'server|null||server.general.error|db query failed',
      }),
    );
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('уведомление об отказе ИИ-звена (без метки, строка старой сборки) тоже не инцидент', () => {
    expect(
      shouldSendEventToBasket(
        shutdownEvent({
          id: 'evt-llm',
          humanMessage: `Критичная ошибка сервера: ${LLM_FAILOVER_NOTICE_MESSAGE}`,
          aiDetails: JSON.stringify({
            source: 'server',
            level: 'error',
            message: LLM_FAILOVER_NOTICE_MESSAGE,
            metadata: { scope: 'log-analysis', error: '503 pool_empty' },
            timestamp: 1796269852292,
          }),
          fingerprint: 'server|null||server.general.error|llm failover',
        }),
      ),
    ).toBe(false);
  });

  it('сводное событие сторожа (без исходной строки лога) — инцидент по построению', () => {
    expect(
      shouldSendEventToBasket(
        shutdownEvent({
          id: 'evt-summary',
          eventCode: 'server.ai.karman_failover',
          title: 'Пул Кармана пуст — запросы ИИ уходят на платного страхователя',
          humanMessage: 'Отказов воркера MiniMax за окно: 12. Причины: pool_empty — 12.',
          aiDetails: JSON.stringify({
            source: 'server',
            eventCode: 'server.ai.karman_failover',
            title: 'Пул Кармана пуст',
            humanMessage: 'Отказов воркера MiniMax за окно: 12.',
            timestamp: 1796269852292,
          }),
          fingerprint: 'server|null||server.ai.karman_failover|summary',
        }),
      ),
    ).toBe(true);
  });
});
