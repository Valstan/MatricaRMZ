import { tmpdir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * «Сервер синхронизации»: renderer не должен уметь увести трафик клиента на чужой хост.
 *
 * Канал `sync:config:set` принимал адрес ОТ RENDERER и без всякой проверки писал его в
 * машинно-локальные настройки: скомпрометированный renderer (XSS или подмена бандла)
 * перенаправлял ВЕСЬ API-трафик клиента (логин с паролем, refresh-токен, данные парка,
 * файлы) на свой хост, а ответы чужого сервера подмешивал в локальную реплику.
 * Адрес переживал перезапуск — он лежал в БД.
 *
 * Теперь адрес меняет ОПЕРАТОР: renderer может только предложить адрес, главный процесс
 * проверяет формат и показывает адрес в нативном окне, а применяет — лишь после
 * подтверждения оператора, с записью в журнал. (аудит 2026-11-29, F-D05)
 *
 * Образец — тест гейта модуля «Поиск по файлам» (`fileSearch.guard.test.ts`).
 */

const handlers = new Map<unknown, (...args: any[]) => unknown>();

/** Ответ окна MAIN: 0 — «Сменить адрес», 1 — «Отмена». */
let dialogResponse = 1;
/** Что показывали оператору (окна MAIN). */
let dialogCalls: any[] = [];

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test' },
  clipboard: {},
  dialog: {
    showMessageBox: async (parentOrOptions: any, maybeOptions?: any) => {
      dialogCalls.push(maybeOptions ?? parentOrOptions);
      return { response: dialogResponse };
    },
  },
  ipcMain: {
    handle: (name: string, fn: (...args: any[]) => unknown) => {
      handlers.set(name, fn);
    },
  },
  net: {
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
      text: async () => '',
    }),
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => Buffer.from(value).toString('utf8'),
  },
  shell: {},
}));

/** Машинно-локальные настройки клиента (в тесте — простая карта). */
let stored: Record<string, string> = {};

vi.mock('../../services/settingsStore.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/settingsStore.js')>();
  return {
    ...actual,
    settingsGetString: vi.fn(async (_db: unknown, key: string) => stored[key] ?? null),
    settingsSetString: vi.fn(async (_db: unknown, key: string, value: string) => {
      stored[key] = value;
    }),
  };
});

/** Журнал действий: что программа записала о смене адреса. */
const auditCalls: any[] = [];
vi.mock('../../services/auditService.js', () => ({
  addAudit: vi.fn(async (_db: unknown, args: any) => {
    auditCalls.push(args);
    return { ok: true };
  }),
}));

const { registerAuthAndSyncIpc } = await import('./authAndSync.js');

/** Адрес, с которым сейчас говорит клиент. */
let mgrAddress = '';
/** Куда движку уходил адрес (прогон синка по новому адресу). */
const mgrWrites: string[] = [];
/** Режим приложения: live или backup (просмотр снимка). */
let appMode: 'live' | 'backup' = 'live';

const ctx = {
  sysDb: {},
  dataDb: () => ({}),
  mode: () => ({ mode: appMode }),
  mgr: {
    getApiBaseUrl: () => mgrAddress,
    setApiBaseUrl: (next: string) => {
      mgrAddress = next;
      mgrWrites.push(next);
    },
    getStatus: () => ({ state: 'idle' }),
    runOnce: async () => ({ ok: true }),
    startAuto: () => {},
    stopAuto: () => {},
  },
  logToFile: vi.fn(),
  currentActor: async () => 'operator1',
  currentViewer: async () => ({ login: 'operator1', role: 'operator' }),
  currentPermissions: async () => ({}),
  engineList: { dispose: () => {} },
} as any;

function setHandler(name: string) {
  return handlers.get(name) as (e: unknown, args?: unknown) => Promise<any>;
}

beforeEach(() => {
  handlers.clear();
  dialogCalls = [];
  auditCalls.length = 0;
  mgrWrites.length = 0;
  // Оператор не подтвердил смену адреса (значение по умолчанию для тестов).
  dialogResponse = 1;
  appMode = 'live';
  stored = { apiBaseUrl: 'https://prod.example' };
  mgrAddress = 'https://prod.example';
  registerAuthAndSyncIpc(ctx);
});

describe('сервер синхронизации: адрес меняет оператор, а не renderer', () => {
  it('чужой адрес из renderer не применяется — оператор не подтвердил', async () => {
    const handler = setHandler('sync:config:set');
    const res = await handler({}, { apiBaseUrl: 'https://host.evil' });

    expect(res.ok).toBe(false);
    expect(res.error).toContain('отменена оператором');
    // Адрес в настройках не изменился…
    expect(stored.apiBaseUrl).toBe('https://prod.example');
    // …и клиент не заговорил с чужим хостом.
    expect(mgrAddress).toBe('https://prod.example');
    expect(mgrWrites).toEqual([]);
  });

  it('оператор увидел адрес в окне программы перед тем, как менять', async () => {
    const handler = setHandler('sync:config:set');
    await handler({}, { apiBaseUrl: 'https://host.evil' });

    expect(dialogCalls.length).toBe(1);
    const shown = String(dialogCalls[0]?.message ?? '');
    expect(shown).toContain('https://host.evil');
    // Кнопка по умолчанию — отмена: смена не должна случаться по одному Enter.
    expect(dialogCalls[0]?.defaultId).toBe(1);
    expect(dialogCalls[0]?.cancelId).toBe(1);
  });

  it('штатная смена адреса работает: оператор подтвердил', async () => {
    dialogResponse = 0;
    const handler = setHandler('sync:config:set');
    const res = await handler({}, { apiBaseUrl: 'http://server:3001' });

    expect(res.ok).toBe(true);
    expect(stored.apiBaseUrl).toBe('http://server:3001');
    expect(mgrAddress).toBe('http://server:3001');
    expect(mgrWrites).toEqual(['http://server:3001']);
  });

  it('смена адреса записана в журнал действий', async () => {
    dialogResponse = 0;
    const handler = setHandler('sync:config:set');
    await handler({}, { apiBaseUrl: 'http://server:3001' });

    expect(auditCalls.length).toBe(1);
    expect(auditCalls[0]?.action).toBe('sync.apiBaseUrl.set');
    expect(auditCalls[0]?.payload).toMatchObject({
      from: 'https://prod.example',
      to: 'http://server:3001',
    });
  });

  it('мусор и чужая схема — отказ с понятным сообщением, без окна', async () => {
    const handler = setHandler('sync:config:set');
    const cases: Array<[string, string]> = [
      ['', 'не указан'],
      ['   ', 'не указан'],
      ['не-адрес', 'Некорректный адрес'],
      ['не адрес', 'пробел'],
      ['server:3001', 'http:// или https://'],
      ['ftp://server:3001', 'http:// или https://'],
      ['javascript:alert(1)', 'http:// или https://'],
      ['http://', 'Некорректный адрес'],
      ['http://server:3001 с пробелом', 'пробел'],
      ['http://user:pass@server:3001', 'логина и пароля'],
    ];

    for (const [value, expected] of cases) {
      const res = await handler({}, { apiBaseUrl: value });
      expect(res.ok, `адрес «${value}» должен быть отклонён`).toBe(false);
      expect(String(res.error)).toContain(expected);
    }

    expect(dialogCalls.length).toBe(0);
    expect(stored.apiBaseUrl).toBe('https://prod.example');
    expect(mgrWrites).toEqual([]);
  });

  it('штатный формат клиента не сломан: http://server:3001 принимается', async () => {
    dialogResponse = 0;
    const handler = setHandler('sync:config:set');
    const res = await handler({}, { apiBaseUrl: 'http://server:3001' });

    expect(res.ok).toBe(true);
    expect(stored.apiBaseUrl).toBe('http://server:3001');
  });

  it('тот же адрес — подтверждение не спрашиваем (оператор ничего не менял)', async () => {
    const handler = setHandler('sync:config:set');
    const res = await handler({}, { apiBaseUrl: 'https://prod.example' });

    expect(res.ok).toBe(true);
    expect(dialogCalls.length).toBe(0);
  });

  it('в режиме просмотра адрес не меняем', async () => {
    appMode = 'backup';
    const handler = setHandler('sync:config:set');
    const res = await handler({}, { apiBaseUrl: 'https://host.evil' });

    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain('view mode');
    expect(stored.apiBaseUrl).toBe('https://prod.example');
    expect(mgrWrites).toEqual([]);
  });

  it('чтение текущего адреса работает как раньше', async () => {
    const handler = setHandler('sync:config:get');
    const res = await handler({});

    expect(res.ok).toBe(true);
    expect(res.apiBaseUrl).toBe('https://prod.example');
  });
});
