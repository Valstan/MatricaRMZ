/**
 * Промт КАРМАНА #441 (находки F-A03 и F-A05 аудита 2026-11-29): неаутентифицированные
 * `/client/settings` и `/client/watchdog/report` принимали чужой ввод за свой.
 *
 * Тест на МАРШРУТЕ (не только на внутренних функциях): подменяются база, токен и
 * лента событий — а правило доверия, потолки потока, ответы и то, что попадает
 * в строку парка, остаются настоящими. Иначе правку можно было бы «заменить»
 * новым модулем, не включив его в путь клиента.
 *
 * Что проверяем:
 *  - подделка чужой машины (heartbeat с чужого адреса) НЕ меняет строку парка:
 *    ни версии, ни имени хоста, ни времени активности, ни адреса;
 *  - настоящий клиент (в том числе ДО логина) продолжает обновлять строку парка
 *    и получать настройки; GET без `hostname` (опрос сторожа) строку не трогает;
 *  - токен на тот же логин перезакрепляет адрес машины (путь возврата после смены
 *    адреса), а токен без совпадения признаков машины — нет;
 *  - произвольный текст постороннего НЕ попадает в ленту «Критические события»;
 *  - настоящие сигналы сторожа (recovered/failed/app_missing/autostart_broken)
 *    доходят и видны;
 *  - поток с одного адреса и с одного `clientId` ограничен настраиваемым
 *    потолком, при превышении — понятный отказ (429), а не тишина.
 *
 * Каждый тест — свой адрес и своя машина: счётчики потока живут в памяти процесса
 * (как бюджет строк push), и общий счётчик между тестами сделал бы их
 * зависимыми от порядка.
 */
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = {
  clientId: string;
  updatesEnabled: boolean;
  torrentEnabled: boolean;
  loggingEnabled: boolean;
  loggingMode: string;
  uiGlobalSettingsJson: string;
  bomRelationSchemaJson: string;
  uiDefaultsVersion: number;
  supportPhone: string | null;
  supportPerson: string | null;
  syncRequestId: string | null;
  syncRequestType: string | null;
  syncRequestAt: number | null;
  syncRequestPayload: string | null;
  lastSeenAt: number | null;
  lastVersion: string | null;
  lastIp: string | null;
  lastHostname: string | null;
  lastPlatform: string | null;
  lastArch: string | null;
  lastUsername: string | null;
  createdAt: number;
  updatedAt: number;
};

const h = vi.hoisted(() => ({
  /** Строки парка: clientId → строка. */
  rows: new Map<string, Record<string, unknown>>(),
  /** События, ушедшие в ленту «Критические события». */
  events: [] as Array<Record<string, unknown>>,
  /** Активное время, записанное в статистику. */
  active: [] as Array<Record<string, unknown>>,
}));

function defaults(clientId: string): Row {
  const ts = Date.now();
  return {
    clientId,
    updatesEnabled: true,
    torrentEnabled: true,
    loggingEnabled: true,
    loggingMode: 'dev',
    uiGlobalSettingsJson: '{}',
    bomRelationSchemaJson: '{}',
    uiDefaultsVersion: 1,
    supportPhone: null,
    supportPerson: null,
    syncRequestId: null,
    syncRequestType: null,
    syncRequestAt: null,
    syncRequestPayload: null,
    lastSeenAt: null,
    lastVersion: null,
    lastIp: null,
    lastHostname: null,
    lastPlatform: null,
    lastArch: null,
    lastUsername: null,
    createdAt: ts,
    updatedAt: ts,
  };
}

// Строка парка — подменяем: правило доверия проверяем на маршруте, а не на БД.
vi.mock('../services/clientSettingsService.js', () => ({
  findClientSettings: vi.fn(async (clientId: string) => (h.rows.get(clientId) as Row | undefined) ?? null),
  getOrCreateClientSettings: vi.fn(async (clientId: string) => {
    const existing = h.rows.get(clientId) as Row | undefined;
    if (existing) return existing;
    const row = defaults(clientId);
    h.rows.set(clientId, row);
    return row;
  }),
  defaultClientSettingsSnapshot: vi.fn((clientId: string) => defaults(clientId)),
  getGlobalUiDefaults: vi.fn(async () => ({ settings: '{"a":1}', version: 3, updatedAt: Date.now() })),
  touchClientSettings: vi.fn(async (clientId: string, args: Record<string, unknown>) => {
    const row = h.rows.get(clientId) as Row | undefined;
    if (!row) return;
    row.lastSeenAt = Date.now();
    if (args.version !== undefined) row.lastVersion = (args.version ?? null) as string | null;
    if (args.hostname !== undefined) row.lastHostname = (args.hostname ?? null) as string | null;
    if (args.platform !== undefined) row.lastPlatform = (args.platform ?? null) as string | null;
    if (args.arch !== undefined) row.lastArch = (args.arch ?? null) as string | null;
    if (args.ip !== undefined) row.lastIp = (args.ip ?? null) as string | null;
    if (args.username !== undefined) row.lastUsername = (args.username ?? null) as string | null;
    row.updatedAt = Date.now();
  }),
  recordClientActiveTime: vi.fn(async (args: Record<string, unknown>) => {
    h.active.push(args);
  }),
  acknowledgeClientSyncRequest: vi.fn(async (clientId: string) => h.rows.get(clientId) ?? defaults(clientId)),
}));

// Лента «Критические события» — подменяем: проверяем, ЧТО в неё попало.
vi.mock('../services/criticalEventsService.js', () => ({
  ingestServerCriticalEvent: vi.fn((args: Record<string, unknown>) => {
    h.events.push(args);
  }),
}));

// Токен доступа — подменяем: один «настоящий» токен на логин оператора.
vi.mock('../auth/jwt.js', () => ({
  verifyAccessToken: vi.fn(async (token: string) => {
    if (token === 'good-token') return { id: 'u1', username: 'operator1', role: 'operator' };
    throw new Error('bad token');
  }),
}));

const { clientSettingsRouter } = await import('./clientSettings.js');

function makeApp() {
  const app = express();
  // Как на проде: за nginx (1 хоп) адрес клиента берётся из X-Forwarded-For.
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use('/client', clientSettingsRouter);
  return app;
}

const app = makeApp();

/** Машина и адрес — свои на каждый тест (счётчики потока живут в памяти процесса). */
function machine(tag: string) {
  return {
    clientId: `PC-${tag}-11111111-1111-1111-1111-111111111111`,
    origin: `10.0.0.${tag.charCodeAt(0) % 200 + 20}`,
  };
}

/** Heartbeat настоящего клиента (до логина): адрес, имя хоста, версия. */
function heartbeat(origin: string, query: Record<string, string> = {}) {
  return request(app)
    .get('/client/settings')
    .query({
      clientId: 'PC-1-11111111-1111-1111-1111-111111111111',
      version: '3.150.0',
      hostname: 'PC-1',
      platform: 'win32',
      arch: 'x64',
      ...query,
    })
    .set('X-Forwarded-For', origin);
}

/** Отчёт сторожа (внешняя программа без сессионного токена). */
function watchdogReport(origin: string, body: Record<string, unknown>) {
  return request(app)
    .post('/client/watchdog/report')
    .set('X-Forwarded-For', origin)
    .send(body);
}

function row(clientId: string): Row {
  return h.rows.get(clientId) as Row;
}

describe('зона клиента: доверие неаутентифицированному каналу (промт КАРМАНА #441)', () => {
  const envBackup: Record<string, string | undefined> = {};

  beforeEach(() => {
    h.rows.clear();
    h.events.length = 0;
    h.active.length = 0;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(envBackup)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    for (const key of Object.keys(envBackup)) delete envBackup[key];
  });

  function setEnv(key: string, value: string) {
    if (!(key in envBackup)) envBackup[key] = process.env[key];
    process.env[key] = value;
  }

  it('настоящий клиент ДО логина обновляет строку парка и получает настройки', async () => {
    const m = machine('a');
    const res = await heartbeat(m.origin, { clientId: m.clientId });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.settings.uiDefaultsVersion).toBe(3);

    const stored = row(m.clientId);
    expect(stored.lastHostname).toBe('PC-1');
    expect(stored.lastVersion).toBe('3.150.0');
    expect(stored.lastPlatform).toBe('win32');
    expect(stored.lastArch).toBe('x64');
    expect(stored.lastIp).toBe(m.origin);
    expect(stored.lastSeenAt).toBeTruthy();
    expect(h.events).toHaveLength(0);
  });

  it('подделка чужой машины НЕ попадает в строку парка как достоверные данные', async () => {
    const m = machine('b');
    await heartbeat(m.origin, { clientId: m.clientId });
    const before = { ...row(m.clientId) };

    // Посторонний дотянулся до маршрута и назвался чужой машиной.
    const res = await request(app)
      .get('/client/settings')
      .query({
        clientId: m.clientId,
        version: '99.0.0',
        hostname: 'ЧУЖОЙ-ХОСТ',
        platform: 'linux',
        arch: 'arm64',
      })
      .set('X-Forwarded-For', '203.0.113.9');

    // Функция не снята: клиент получает настройки и 200.
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.settings.uiDefaultsVersion).toBe(3);

    // А строка парка — не тронута: ни версии, ни имени хоста, ни адреса, ни времени.
    const after = row(m.clientId);
    expect(after.lastHostname).toBe(before.lastHostname);
    expect(after.lastVersion).toBe(before.lastVersion);
    expect(after.lastPlatform).toBe(before.lastPlatform);
    expect(after.lastArch).toBe(before.lastArch);
    expect(after.lastIp).toBe(before.lastIp);
    expect(after.lastSeenAt).toBe(before.lastSeenAt);

    // Владелец видит попытку (помеченное событие, чужой текст туда не идёт).
    expect(h.events.length).toBeGreaterThan(0);
    expect(String(h.events[0]?.eventCode)).toContain('unverified');
  });

  it('опрос сторожа и запрос без hostname не помечают строку парка как «клиент жив»', async () => {
    const m = machine('c');
    await heartbeat(m.origin, { clientId: m.clientId });
    const before = { ...row(m.clientId) };

    const watchdog = await request(app)
      .get('/client/settings')
      .query({ clientId: m.clientId, version: '3.150.0', hostname: 'PC-1', platform: 'windows', arch: 'amd64', source: 'watchdog' })
      .set('X-Forwarded-For', m.origin);
    expect(watchdog.status).toBe(200);
    expect(watchdog.body.ok).toBe(true);

    const plain = await request(app).get('/client/settings').query({ clientId: m.clientId }).set('X-Forwarded-For', m.origin);
    expect(plain.status).toBe(200);

    const after = row(m.clientId);
    expect(after.lastSeenAt).toBe(before.lastSeenAt);
  });

  it('токен на тот же логин перезакрепляет адрес машины (путь возврата после смены адреса)', async () => {
    const m = machine('d');
    await heartbeat(m.origin, { clientId: m.clientId });
    expect(row(m.clientId).lastIp).toBe(m.origin);

    // Машина получила новый адрес и пришла с действующим токеном оператора.
    const res = await request(app)
      .get('/client/settings')
      .query({
        clientId: m.clientId,
        version: '3.151.0',
        hostname: 'PC-1',
        platform: 'win32',
        arch: 'x64',
        username: 'operator1',
      })
      .set('X-Forwarded-For', '10.9.9.9')
      .set('Authorization', 'Bearer good-token');

    expect(res.status).toBe(200);
    expect(row(m.clientId).lastIp).toBe('10.9.9.9');
    expect(row(m.clientId).lastVersion).toBe('3.151.0');
    expect(row(m.clientId).lastUsername).toBe('operator1');
  });

  it('токен без совпадения признаков машины адрес не перезакрепляет', async () => {
    const m = machine('e');
    await heartbeat(m.origin, { clientId: m.clientId });

    const res = await request(app)
      .get('/client/settings')
      .query({
        clientId: m.clientId,
        version: '3.151.0',
        hostname: 'ЧУЖОЙ-ХОСТ',
        platform: 'linux',
        arch: 'arm64',
        username: 'operator1',
      })
      .set('X-Forwarded-For', '10.9.9.8')
      .set('Authorization', 'Bearer good-token');

    expect(res.status).toBe(200);
    expect(row(m.clientId).lastIp).toBe(m.origin);
    expect(row(m.clientId).lastHostname).toBe('PC-1');
  });

  it('атрибуция пользователя принимается только с токеном на тот же логин', async () => {
    const m = machine('f');
    await heartbeat(m.origin, { clientId: m.clientId, username: 'operator1' });
    expect(row(m.clientId).lastUsername).toBeNull();

    await request(app)
      .get('/client/settings')
      .query({
        clientId: m.clientId,
        version: '3.150.0',
        hostname: 'PC-1',
        platform: 'win32',
        arch: 'x64',
        username: 'operator1',
      })
      .set('X-Forwarded-For', m.origin)
      .set('Authorization', 'Bearer good-token');
    expect(row(m.clientId).lastUsername).toBe('operator1');
  });

  it('активное время пишется только от доверенного heartbeat с токеном', async () => {
    const m = machine('g');
    await request(app)
      .get('/client/settings')
      .query({
        clientId: m.clientId,
        version: '3.150.0',
        hostname: 'PC-1',
        platform: 'win32',
        arch: 'x64',
        username: 'operator1',
        activeDate: '2026-12-01',
        activeMs: 1000,
      })
      .set('X-Forwarded-For', m.origin)
      .set('Authorization', 'Bearer good-token');
    expect(h.active).toHaveLength(1);

    // Посторонний с чужого адреса и без токена: ни метаданные, ни активное время.
    await request(app)
      .get('/client/settings')
      .query({
        clientId: m.clientId,
        version: '3.150.0',
        hostname: 'PC-1',
        platform: 'win32',
        arch: 'x64',
        username: 'operator1',
        activeDate: '2026-12-01',
        activeMs: 999999,
      })
      .set('X-Forwarded-For', '203.0.113.9');
    expect(h.active).toHaveLength(1);
    expect(row(m.clientId).lastSeenAt).toBeTruthy();
  });

  it('GET не создаёт строку парка: чужой clientId не плодит строки', async () => {
    const res = await request(app).get('/client/settings').query({ clientId: 'ЧУЖОЙ-9999' }).set('X-Forwarded-For', '203.0.113.9');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(h.rows.has('ЧУЖОЙ-9999')).toBe(false);
  });

  it('живые клиенты парка продолжают обновляться, а подделка — нет (снимок «до/после»)', async () => {
    // Парк за офисным NAT: все машины приходят с одного адреса.
    const plantOrigin = '10.0.5.1';
    const live = ['PC-L1', 'PC-L2', 'PC-L3', 'PC-L4', 'PC-L5'];
    for (const tag of live) {
      const res = await heartbeat(plantOrigin, { clientId: `${tag}-11111111-1111-1111-1111-111111111111`, hostname: tag });
      expect(res.status).toBe(200);
    }
    const updated = live.filter((tag) => Boolean(row(`${tag}-11111111-1111-1111-1111-111111111111`).lastSeenAt));
    expect(updated).toHaveLength(live.length);

    // Посторонний подделывает одну из машин парка с чужого адреса.
    const victim = `${live[0]}-11111111-1111-1111-1111-111111111111`;
    const before = { ...row(victim) };
    const forged = await request(app)
      .get('/client/settings')
      .query({ clientId: victim, version: '0.0.1', hostname: 'ПОДДЕЛКА', platform: 'linux', arch: 'arm64' })
      .set('X-Forwarded-For', '203.0.113.77');
    expect(forged.status).toBe(200);

    const after = row(victim);
    expect(after.lastHostname).toBe(before.lastHostname);
    expect(after.lastVersion).toBe(before.lastVersion);
    expect(after.lastIp).toBe(before.lastIp);
    expect(after.lastSeenAt).toBe(before.lastSeenAt);
    // Остальные живые машины продолжают обновляться.
    expect(live.filter((tag) => Boolean(row(`${tag}-11111111-1111-1111-1111-111111111111`).lastSeenAt))).toHaveLength(live.length);
  });

  it('перезакрепление адреса выдерживает разницу платформ приложения и сторожа', async () => {
    const m = machine('l');
    await heartbeat(m.origin, { clientId: m.clientId });
    // Старый сторож (без метки `source=watchdog`) попадает в heartbeat и пишет в
    // строку парки свои значения: `windows`/`amd64` вместо `win32`/`x64`. Имя хоста
    // у них совпадает — сверять надо его, а не платформу, иначе путь возврата
    // после смены адреса ломался бы через раз.
    const stored = row(m.clientId);
    stored.lastPlatform = 'windows';
    stored.lastArch = 'amd64';

    const res = await request(app)
      .get('/client/settings')
      .query({
        clientId: m.clientId,
        version: '3.151.0',
        hostname: 'PC-1',
        platform: 'win32',
        arch: 'x64',
        username: 'operator1',
      })
      .set('X-Forwarded-For', '10.9.9.7')
      .set('Authorization', 'Bearer good-token');

    expect(res.status).toBe(200);
    expect(row(m.clientId).lastIp).toBe('10.9.9.7');
  });

  it('поток heartbeat с одного адреса ограничен настраиваемым потолком — отказ понятный', async () => {
    setEnv('MATRICA_CLIENT_RATE_LIMIT_HEARTBEAT', '2');
    const first = await heartbeat('10.0.1.1');
    expect(first.status).toBe(200);
    const second = await heartbeat('10.0.1.1');
    expect(second.status).toBe(200);
    const third = await heartbeat('10.0.1.1');
    expect(third.status).toBe(429);
    expect(third.body.ok).toBe(false);
    expect(String(third.body.error)).toContain('Слишком много');
    expect(third.body.reason).toBe('client_heartbeat_rate_limit');
    expect(Number(third.body.retryAfterMs)).toBeGreaterThan(0);
  });

  it('поток новых машин с одного адреса ограничен — строки парка не плодятся', async () => {
    setEnv('MATRICA_CLIENT_RATE_LIMIT_NEW_MACHINES', '1');
    const first = await heartbeat('10.0.2.1', { clientId: 'PC-A-11111111-1111-1111-1111-111111111111' });
    expect(first.status).toBe(200);
    const second = await heartbeat('10.0.2.1', { clientId: 'PC-B-22222222-2222-2222-2222-222222222222' });
    expect(second.status).toBe(429);
    expect(second.body.reason).toBe('client_new_machine_rate_limit');
    expect(h.rows.has('PC-B-22222222-2222-2222-2222-222222222222')).toBe(false);
  });

  it('произвольный текст постороннего НЕ попадает в ленту «Критические события»', async () => {
    const m = machine('h');
    await heartbeat(m.origin, { clientId: m.clientId });

    const res = await watchdogReport('203.0.113.9', {
      clientId: m.clientId,
      kind: 'failed',
      version: '3.150.0',
      detail: 'ПОСТОРОННИЙ ТЕКСТ: взломан, отправьте пароль',
      logTail: 'ПОСТОРОННИЙ ХВОСТ ЛОГА',
    });
    expect(res.status).toBe(200);

    const feed = JSON.stringify(h.events);
    expect(feed).not.toContain('ПОСТОРОННИЙ ТЕКСТ');
    expect(feed).not.toContain('ПОСТОРОННИЙ ХВОСТ ЛОГА');
    expect(h.events.length).toBeGreaterThan(0);
    expect(String(h.events[0]?.eventCode)).toBe('client.watchdog.unverified');
  });

  it('настоящий сигнал сторожа доходит и виден владельцу', async () => {
    const m = machine('i');
    await heartbeat(m.origin, { clientId: m.clientId });

    const res = await watchdogReport(m.origin, {
      clientId: m.clientId,
      kind: 'recovered',
      version: '3.150.0',
      detail: 'installer=MatricaRMZ-Setup-3.150.0.exe exit=0',
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(h.events).toHaveLength(1);
    expect(h.events[0]?.eventCode).toBe('client.watchdog.recovered');
    expect(String(h.events[0]?.humanMessage)).toContain('Watchdog переустановил приложение');
    // Подробности доверенной машины сохраняются (в машинной части события).
    expect(JSON.stringify(h.events[0]?.aiDetails)).toContain('installer=MatricaRMZ-Setup-3.150.0.exe');
  });

  it('все четыре вида сигналов сторожа доходят', async () => {
    const m = machine('j');
    await heartbeat(m.origin, { clientId: m.clientId });
    for (const kind of ['recovered', 'failed', 'app_missing', 'autostart_broken']) {
      const res = await watchdogReport(m.origin, { clientId: m.clientId, kind, version: '3.150.0' });
      expect(res.status).toBe(200);
    }
    const codes = h.events.map((e) => String(e.eventCode));
    expect(codes).toContain('client.watchdog.recovered');
    expect(codes).toContain('client.watchdog.recovery_failed');
    expect(codes).toContain('client.watchdog.app_missing');
    expect(codes).toContain('client.watchdog.autostart_broken');
  });

  it('поток отчётов сторожа с одного clientId ограничен — отказ понятный', async () => {
    const m = machine('k');
    await heartbeat(m.origin, { clientId: m.clientId });
    setEnv('MATRICA_CLIENT_RATE_LIMIT_WATCHDOG', '1');
    const first = await watchdogReport(m.origin, { clientId: m.clientId, kind: 'recovered' });
    expect(first.status).toBe(200);
    const second = await watchdogReport(m.origin, { clientId: m.clientId, kind: 'recovered' });
    expect(second.status).toBe(429);
    expect(second.body.reason).toBe('client_watchdog_report_rate_limit');
    expect(String(second.body.error)).toContain('Слишком много');
  });
});
