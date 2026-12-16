import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Шифрование секретов машины: настоящий `safeStorage` в тестах недоступен, а
 * токен-стор профиля лежит под ним (промт КАРМАНА #405). Заглушка шифрует по-настоящему,
 * но без участия ОС.
 */
const storageMock = vi.hoisted(() => {
  const key = 0x5a;
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from([...Buffer.from(plain, 'utf8')].map((b) => b ^ key)),
    decryptString: (data: Buffer) => Buffer.from([...data].map((b) => b ^ key)).toString('utf8'),
  };
});

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP || process.env.TMP || '.' },
  safeStorage: storageMock,
}));

import type { LocalMiniMaxConfig } from './config.js';
import type { KarmanPoolClient } from './karmanPool.js';
import { profileDirs, readCredential } from './agentProfile.js';
import { answerQuestionLocally, getLocalLinkStatus } from './localMiniMaxEngine.js';

// Оркестратор локального звена. Здесь решается, что оператор увидит: ответ
// локального MiniMax, резерв с клиента или честный отказ с причиной. Плюс главное
// правило пула: аккаунт берётся ЛЕНИВО — на первый вопрос, а не заранее.

const created: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mrz-lmm-eng-'));
  created.push(dir);
  return dir;
}

afterEach(() => {
  while (created.length) rmSync(created.pop()!, { recursive: true, force: true });
});

function config(overrides: Partial<LocalMiniMaxConfig> = {}): LocalMiniMaxConfig {
  const root = tempDir();
  return {
    configured: true,
    cause: null,
    reason: 'локальный модуль готов',
    runtime: {
      karmanUrl: 'https://karman.test',
      karmanToken: 'skm_test',
      project: 'matricarmz-clients',
      deepseekApiKey: '',
      nodePath: 'node.exe',
      mcodePath: 'mcode.cmd',
      dbMcpPath: 'matrica-db-mcp.mjs',
      actionsMcpPath: 'matrica-actions-mcp.mjs',
    },
    profileDir: join(root, 'profile'),
    workspaceDir: join(root, 'workspace'),
    ...overrides,
  };
}

function fakePool(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    available: async () => ({
      ok: true as const,
      value: {
        account: { id: 67 },
        reason: null,
        accessToken: 'access-1',
        expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
      },
    }),
    renew: async () => ({ ok: true as const, value: { accessToken: 'access-2', expiresAtMs: Date.now() + 8 * 60 * 60 * 1000 } }),
    reportActivation: async () => undefined,
    ...overrides,
  } as unknown as KarmanPoolClient;
}

describe('локальное звено ИИваныча', () => {
  it('модуль не настроен — честный отказ, а не тишина', async () => {
    const cfg = config({ configured: false, reason: 'нет токена комнаты', runtime: null });
    const outcome = await answerQuestionLocally('вопрос', { config: cfg });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('not_configured');
    expect(getLocalLinkStatus({ config: cfg }).state).toBe('off');
  });

  it('модуля нет на машине — «не работает», а не «не настроен» (промт КАРМАНА #397)', async () => {
    // Файлов поставки (рантайма) нет ⇒ настроить на машине оператора нечего, и
    // слово «не настроен» увело бы его и владельца не туда. Причина — машинным
    // кодом, слова собирает домен («расчёт на этом компьютере не работает»).
    const cfg = config({
      configured: false,
      cause: 'module_failed',
      reason: 'локальный модуль не готов: нет рантайм MiniMax Code',
      runtime: null,
    });
    const outcome = await answerQuestionLocally('вопрос', { config: cfg });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('module_failed');
    const status = getLocalLinkStatus({ config: cfg });
    expect(status.state).toBe('off');
    expect(status.cause).toBe('module_failed');
    expect(status.configured).toBe(false);
  });

  it('локальный MiniMax ответил — источник «этот компьютер»', async () => {
    const outcome = await answerQuestionLocally('вопрос', {
      config: config(),
      pool: fakePool(),
      run: async () => ({ ok: true as const, answer: 'ответ локального агента', details: {} }),
    });
    expect(outcome).toEqual({ ok: true, source: 'local_minimax', answer: 'ответ локального агента' });
  });

  it('агенту едут ДВА сервера: чтение базы и действия — раздельно', async () => {
    // Мост к базе read-only по замыслу, а действия идут отдельным каналом со своим
    // токеном (промт КАРМАНА #176). Смешать их нельзя — это ломало бы границу.
    let seen: { dbMcp?: unknown; actionsMcp?: unknown } = {};
    const outcome = await answerQuestionLocally('вопрос', {
      config: config(),
      pool: fakePool(),
      bridge: { pipePath: 'db-pipe', token: 'db-token', close: () => {} },
      actionBridge: { pipePath: 'actions-pipe', token: 'actions-token', close: () => {} },
      run: async (req) => {
        seen = { dbMcp: req.dbMcp, actionsMcp: req.actionsMcp };
        return { ok: true as const, answer: 'ответ', details: {} };
      },
    });
    expect(outcome.ok).toBe(true);
    expect((seen.dbMcp as { name: string }).name).toBe('matrica-db');
    expect((seen.actionsMcp as { name: string }).name).toBe('matrica-actions');
    // Токены — разные: у каждого канала свой.
    expect((seen.actionsMcp as { env: Record<string, string> }).env.MATRICA_ACTIONS_TOKEN).toBe(
      'actions-token',
    );
    expect((seen.dbMcp as { env: Record<string, string> }).env.MATRICA_DB_TOKEN).toBe('db-token');
  });

  it('пул пуст — «аккаунты кончились», а не «ИИваныч думает»', async () => {
    const cfg = config();
    const outcome = await answerQuestionLocally('вопрос', {
      config: cfg,
      pool: fakePool({
        available: async () => ({
          ok: true as const,
          value: { account: null, reason: 'no_free_accounts', accessToken: null, expiresAtMs: null },
        }),
      }),
      run: async () => ({ ok: true as const, answer: 'не должно случиться', details: {} }),
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('no_free_accounts');
    expect(getLocalLinkStatus({ config: cfg }).state).toBe('no_accounts');
  });

  it('локальный агент не ответил — резерв с клиента (свой ключ DeepSeek)', async () => {
    const outcome = await answerQuestionLocally('вопрос', {
      config: config({
        runtime: {
          karmanUrl: 'https://karman.test',
          karmanToken: 'skm_test',
          project: 'matricarmz-clients',
          deepseekApiKey: 'client-key',
          nodePath: 'node.exe',
          mcodePath: 'mcode.cmd',
          dbMcpPath: 'matrica-db-mcp.mjs',
          actionsMcpPath: 'matrica-actions-mcp.mjs',
        },
      }),
      pool: fakePool(),
      run: async () => ({ ok: false as const, reason: 'exec_failed', message: 'агент упал', details: {} }),
      deepseek: async () => ({ ok: true as const, answer: 'ответ резервного движка' }),
    });
    expect(outcome).toEqual({ ok: true, source: 'deepseek_client', answer: 'ответ резервного движка' });
  });

  it('оба звена не ответили — вопрос уходит серверу (честный отказ)', async () => {
    const cfg = config();
    const outcome = await answerQuestionLocally('вопрос', {
      config: cfg,
      pool: fakePool(),
      run: async () => ({ ok: false as const, reason: 'exec_failed', message: 'агент упал', details: {} }),
      deepseek: async () => ({ ok: false as const, reason: 'forbidden', message: 'ключа нет' }),
    });
    expect(outcome.ok).toBe(false);
    expect(getLocalLinkStatus({ config: cfg }).state).toBe('broken');
  });

  it('claim ленивый: живой вход не берёт новый аккаунт', async () => {
    let availableCalls = 0;
    const pool = fakePool({
      available: async () => {
        availableCalls += 1;
        return {
          ok: true as const,
          value: {
            account: { id: 67 },
            reason: null,
            accessToken: 'access-1',
            expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
          },
        };
      },
    });
    const run = async () => ({ ok: true as const, answer: 'ответ', details: {} });
    const cfg = config();

    await answerQuestionLocally('первый вопрос', { config: cfg, pool, run });
    await answerQuestionLocally('второй вопрос', { config: cfg, pool, run });

    expect(availableCalls).toBe(1);
  });

  it('вход протух — берём свежий аккаунт и повторяем прогон (продлений нет)', async () => {
    let availableCalls = 0;
    let runs = 0;
    const outcome = await answerQuestionLocally('вопрос', {
      config: config(),
      pool: fakePool({
        available: async () => {
          availableCalls += 1;
          // Первый вызов — текущий аккаунт, второй — СВЕЖИЙ (продлить уже нельзя).
          const id = availableCalls === 1 ? 67 : 68;
          return {
            ok: true as const,
            value: {
              account: { id },
              reason: null,
              accessToken: `access-${id}`,
              expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
            },
          };
        },
      }),
      run: async () => {
        runs += 1;
        if (runs === 1) {
          return { ok: false as const, reason: 'auth', message: 'stored oauth credential record is invalid', details: {} };
        }
        return { ok: true as const, answer: 'ответ со свежим аккаунтом', details: {} };
      },
    });

    // Продлений нет (контракт выдачи от 15.12.2026): протухший вход заменяется
    // следующим аккаунтом по кругу, а не обновляется тем же.
    expect(availableCalls).toBe(2);
    expect(runs).toBe(2);
    expect(outcome.ok).toBe(true);
  });

  // ── Промт КАРМАНА #176: аккаунт по надобности, перебор и тишина ─────────────

  it('при простое запросов к пулу нет: статус спрашивается — аккаунт не берётся', () => {
    let availableCalls = 0;
    const pool = fakePool({
      available: async () => {
        availableCalls += 1;
        return {
          ok: true as const,
          value: {
            account: { id: 67 },
            reason: null,
            accessToken: 'access-1',
            expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
          },
        };
      },
    });
    const cfg = config();

    // Так панель спрашивает статус при монтировании и по таймеру: это НЕ задание.
    getLocalLinkStatus({ config: cfg, pool });
    getLocalLinkStatus({ config: cfg, pool });

    expect(availableCalls).toBe(0);
  });

  it('аккаунт отказал — агент берёт свежий и доводит задание сам', async () => {
    let availableCalls = 0;
    let runs = 0;
    const pool = fakePool({
      available: async () => {
        availableCalls += 1;
        return {
          ok: true as const,
          value: {
            account: { id: availableCalls === 1 ? 67 : 68 },
            reason: null,
            accessToken: `access-${availableCalls}`,
            expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
          },
        };
      },
      // Свой аккаунт продлить не вышло — значит, нужен свежий.
      renew: async () => ({ ok: false as const, reason: 'not_found' as const, message: 'продлить не вышло' }),
    });

    const outcome = await answerQuestionLocally('вопрос', {
      config: config(),
      pool,
      run: async () => {
        runs += 1;
        if (runs === 1) {
          return { ok: false as const, reason: 'auth', message: 'stored oauth credential record is invalid', details: {} };
        }
        return { ok: true as const, answer: 'ответ со вторым аккаунтом', details: {} };
      },
    });

    expect(outcome).toEqual({ ok: true, source: 'local_minimax', answer: 'ответ со вторым аккаунтом' });
    expect(availableCalls).toBe(2);
    expect(runs).toBe(2);
  });

  it('перебор ограничен: два отказа подряд — дальше не крутимся', async () => {
    let availableCalls = 0;
    let runs = 0;
    const pool = fakePool({
      available: async () => {
        availableCalls += 1;
        return {
          ok: true as const,
          value: {
            account: { id: availableCalls === 1 ? 67 : 68 },
            reason: null,
            accessToken: `access-${availableCalls}`,
            expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
          },
        };
      },
    });

    const outcome = await answerQuestionLocally('вопрос', {
      config: config(),
      pool,
      run: async () => {
        runs += 1;
        return { ok: false as const, reason: 'auth', message: 'token has expired', details: {} };
      },
    });

    // Свой прогон → свежий аккаунт → и всё: дальше крутиться нечем.
    expect(runs).toBe(2);
    expect(availableCalls).toBe(2);
    expect(outcome.ok).toBe(false);
  });

  it('причина пустоты доезжает: «нет готовых» ≠ «нет свободных»', async () => {
    const cfg = config();
    const outcome = await answerQuestionLocally('вопрос', {
      config: cfg,
      pool: fakePool({
        available: async () => ({
          ok: true as const,
          value: { account: null, reason: 'no_tokens_ready', accessToken: null, expiresAtMs: null },
        }),
      }),
      run: async () => ({ ok: true as const, answer: 'не должно случиться', details: {} }),
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('no_tokens_ready');
    const status = getLocalLinkStatus({ config: cfg });
    expect(status.state).toBe('no_accounts');
    expect(status.cause).toBe('no_tokens_ready');
  });

  it('отказ вендора доезжает как своя причина, а не «сломался модуль»', async () => {
    // Отказ вендора — это не причина пула: аккаунт выдан, а сеть до MiniMax не
    // прошла (вендор режет по IP). Пул такой причины не отдаёт — её ставим мы.
    const cfg = config();
    const outcome = await answerQuestionLocally('вопрос', {
      config: cfg,
      pool: fakePool(),
      run: async () => ({
        ok: false as const,
        reason: 'exec_failed',
        message: 'HTTP 429: Too Many Requests',
        details: {},
      }),
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.cause).toBe('vendor_unavailable');
    const status = getLocalLinkStatus({ config: cfg });
    expect(status.state).toBe('broken');
    expect(status.cause).toBe('vendor_unavailable');
  });

  it('отказ аккаунта не выдаётся за отказ вендора', async () => {
    // Текст про 500 и протухший вход — это про АККАУНТ: следующий помогает.
    // Называть это «вендор не отвечает» нельзя — задача у них разная.
    const cfg = config();
    const outcome = await answerQuestionLocally('вопрос', {
      config: cfg,
      pool: fakePool(),
      run: async () => ({
        ok: false as const,
        reason: 'exec_failed',
        message: 'HTTP 500: select * from erp_engines — token has expired',
        details: {},
      }),
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.cause).not.toBe('vendor_unavailable');
    expect(getLocalLinkStatus({ config: cfg }).cause).toBe('module_failed');
  });

  it('пул недоступен — это поломка, а не «аккаунтов нет»', async () => {
    const cfg = config();
    const outcome = await answerQuestionLocally('вопрос', {
      config: cfg,
      pool: fakePool({
        available: async () => ({ ok: false as const, reason: 'network' as const, message: '«Карман» недоступен: fetch failed' }),
      }),
      run: async () => ({ ok: true as const, answer: 'не должно случиться', details: {} }),
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('network');
    const status = getLocalLinkStatus({ config: cfg });
    expect(status.state).toBe('broken');
    expect(status.cause).toBe('pool_unavailable');
  });

  it('в строке статуса нет служебных подробностей — только код причины', async () => {
    const cfg = config();
    const logged: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    };
    try {
      const outcome = await answerQuestionLocally('вопрос', {
        config: cfg,
        pool: fakePool(),
        run: async () => ({
          ok: false as const,
          reason: 'exec_failed',
          message: 'HTTP 500: select * from erp_engines — token has expired',
          details: {},
        }),
      });

      expect(outcome.ok).toBe(false);
      const status = getLocalLinkStatus({ config: cfg });
      expect(status.state).toBe('broken');
      expect(status.cause).toBe('module_failed');
      // В статусе нет ни текста ошибки, ни кодов: только код причины.
      expect(JSON.stringify(status)).not.toContain('HTTP');
      expect(JSON.stringify(status)).not.toContain('select');
      // Подробность не потерялась — она ушла в лог, где её и разбирают.
      expect(logged.join('\n')).toContain('HTTP 500: select * from erp_engines');
    } finally {
      console.warn = warn;
    }
  });

  it('давний отказ протухает: строка не врёт и claim оживает', async () => {
    const cfg = config();
    let clock = 1_000_000;
    const now = () => clock;
    const outcome = await answerQuestionLocally('вопрос', {
      config: cfg,
      pool: fakePool(),
      run: async () => ({ ok: false as const, reason: 'exec_failed', message: 'агент упал', details: {} }),
      now,
    });
    expect(outcome.ok).toBe(false);
    expect(getLocalLinkStatus({ config: cfg, now }).state).toBe('broken');

    // Через час «аккаунтов нет» уже неправда: причина протухает, «считает сервер» — нет.
    clock += 60 * 60 * 1000;
    const stale = getLocalLinkStatus({ config: cfg, now });
    expect(stale.state).toBe('off');
    expect(stale.cause).toBeNull();
  });

  it('тот же аккаунт от пула — не крутимся', async () => {
    let availableCalls = 0;
    let runs = 0;
    const pool = fakePool({
      available: async () => {
        availableCalls += 1;
        return {
          ok: true as const,
          value: {
            account: { id: 67 },
            reason: null,
            accessToken: `access-${availableCalls}`,
            expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
          },
        };
      },
    });

    const outcome = await answerQuestionLocally('вопрос', {
      config: config(),
      pool,
      run: async () => {
        runs += 1;
        return { ok: false as const, reason: 'auth', message: 'token has expired', details: {} };
      },
    });

    // Свой прогон → пул вернул тот же id → стоп (продлений нет).
    expect(runs).toBe(1);
    expect(availableCalls).toBe(2);
    expect(outcome.ok).toBe(false);
  });

  it('отказ во входе, написанный рантаймом в stderr, виден как отказ во входе', async () => {
    // Рантайм отвечает «Sign in to MiniMax» в stderr прогона, а результат несёт общий
    // текст. Если это не увидеть, клиент не берёт свежий аккаунт (живой прогон 28.11.2026).
    const cfg = config();
    let runs = 0;
    let availableCalls = 0;
    const pool = fakePool({
      renew: async () => ({ ok: false as const, reason: 'not_found' as const, message: 'продлить не вышло' }),
      available: async () => {
        availableCalls += 1;
        // Первый вызов — текущий аккаунт, второй — СВЕЖИЙ (тот же крутить бессмысленно).
        const id = availableCalls === 1 ? 77 : 78;
        return {
          ok: true as const,
          value: { account: { id, title: 'аккаунт' }, reason: null, accessToken: `access-${id}`, expiresAtMs: Date.now() + 1000 },
        };
      },
    });

    await answerQuestionLocally('вопрос', {
      config: cfg,
      pool,
      run: async () => {
        runs += 1;
        return {
          ok: false as const,
          reason: 'no_result',
          message: 'локальный агент не вернул результат',
          details: { exitCode: 3, stderr: 'mcode exec failed: Sign in to MiniMax to use Agent features.' },
        };
      },
    });

    // Первый прогон — отказ во входе; дальше клиент берёт свежий аккаунт и повторяет.
    expect(runs).toBeGreaterThanOrEqual(2);
    expect(availableCalls).toBeGreaterThanOrEqual(1);
  });

  it('отказавший вход не остаётся в профиле — следующий вопрос его не переиспользует', async () => {    const cfg = config();
    await answerQuestionLocally('вопрос', {
      config: cfg,
      pool: fakePool({
        renew: async () => ({ ok: false as const, reason: 'not_found' as const, message: 'продлить не вышло' }),
        available: async () => ({
          ok: true as const,
          value: { account: null, reason: 'no_free_accounts', accessToken: null, expiresAtMs: null },
        }),
      }),
      run: async () => ({ ok: false as const, reason: 'auth', message: 'token has expired', details: {} }),
    });

    expect(readCredential(profileDirs(cfg.profileDir), storageMock)).toBeNull();
  });

  // ── Отказ по квоте: аккаунт живой, очки кончились ─────────────────────────

  it('аккаунт без очков — берём свежий и доводим задание', async () => {
    // Отказ по квоте — НЕ отказ во входе: аккаунт живой, баланс ноль. Если бы мы
    // ждали только отказа во входе, клиент сидел бы на мёртвом аккаунте до
    // перезапуска: токен ещё часами живой, и каждый следующий вопрос падал бы так же.
    let runs = 0;
    let availableCalls = 0;
    const pool = fakePool({
      available: async () => {
        availableCalls += 1;
        return {
          ok: true as const,
          value: {
            account: { id: availableCalls === 1 ? 67 : 68 },
            reason: null,
            accessToken: `access-${availableCalls}`,
            expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
          },
        };
      },
    });

    const outcome = await answerQuestionLocally('вопрос', {
      config: config(),
      pool,
      run: async () => {
        runs += 1;
        if (runs === 1) {
          return { ok: false as const, reason: 'exec_failed', message: 'insufficient balance (1008)', details: {} };
        }
        return { ok: true as const, answer: 'ответ со вторым аккаунтом', details: {} };
      },
    });

    expect(outcome).toEqual({ ok: true, source: 'local_minimax', answer: 'ответ со вторым аккаунтом' });
    expect(runs).toBe(2);
    expect(availableCalls).toBe(2);
  });

  it('кончившийся аккаунт уходит в «Карман» списком исключений', async () => {
    // Без exclude «Карман» отдаёт тот же id — и мы опять получим «insufficient
    // balance» (живой факт 16.11 у «Сарафана»: 69 → 70 → 71 подряд).
    const excludes: number[][] = [];
    let availableCalls = 0;
    const pool = fakePool({
      available: async (exclude?: number[]) => {
        excludes.push(exclude ?? []);
        availableCalls += 1;
        return {
          ok: true as const,
          value: {
            account: { id: availableCalls === 1 ? 67 : 68 },
            reason: null,
            accessToken: `access-${availableCalls}`,
            expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
          },
        };
      },
    });

    await answerQuestionLocally('вопрос', {
      config: config(),
      pool,
      run: async () => ({ ok: false as const, reason: 'exec_failed', message: 'insufficient balance (1008)', details: {} }),
    });

    expect(excludes[0]).toEqual([]);
    expect(excludes[1]).toEqual([67]);
  });

  it('кончилась квота — оператору видно отдельную причину, а не «модуль сломан»', async () => {
    const cfg = config();
    let availableCalls = 0;
    const pool = fakePool({
      available: async () => {
        availableCalls += 1;
        return {
          ok: true as const,
          value: {
            account: { id: availableCalls === 1 ? 67 : 68 },
            reason: null,
            accessToken: `access-${availableCalls}`,
            expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
          },
        };
      },
    });

    const outcome = await answerQuestionLocally('вопрос', {
      config: cfg,
      pool,
      run: async () => ({ ok: false as const, reason: 'exec_failed', message: 'insufficient balance (1008)', details: {} }),
    });

    expect(outcome.ok).toBe(false);
    const status = getLocalLinkStatus({ config: cfg });
    expect(status.state).toBe('broken');
    expect(status.cause).toBe('quota_exhausted');
  });

  it('отказ по квоте в stderr виден так же, как в сообщении', async () => {
    // Рантайм пишет причину в stderr прогона, а результат несёт общий текст.
    const cfg = config();
    let runs = 0;
    const pool = fakePool({
      available: async () => {
        runs += 1;
        return {
          ok: true as const,
          value: {
            account: { id: runs === 1 ? 67 : 68 },
            reason: null,
            accessToken: `access-${runs}`,
            expiresAtMs: Date.now() + 8 * 60 * 60 * 1000,
          },
        };
      },
    });

    const outcome = await answerQuestionLocally('вопрос', {
      config: cfg,
      pool,
      run: async () => {
        runs += 1;
        if (runs === 1) {
          return {
            ok: false as const,
            reason: 'no_result',
            message: 'локальный агент не вернул результат',
            details: { exitCode: 1, stderr: 'mcode exec failed: error_code = 50110 insufficient balance (1008)' },
          };
        }
        return { ok: true as const, answer: 'ответ после смены аккаунта', details: {} };
      },
    });

    expect(outcome.ok).toBe(true);
  });
});
