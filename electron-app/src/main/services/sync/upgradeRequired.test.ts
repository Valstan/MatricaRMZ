import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Состояние «требуется обновление»: разбор записи и правило «после обновления сигнал
 * устарел». Настройки подменены памятью — проверяем правило, а не SQLite.
 */
const store = new Map<string, string>();

vi.mock('../settingsStore.js', () => ({
  SettingsKey: { SyncUpgradeRequired: 'sync.upgradeRequired' },
  settingsGetString: vi.fn(async (_db: unknown, key: string) => store.get(key) ?? null),
  settingsSetString: vi.fn(async (_db: unknown, key: string, value: string) => {
    if (value === '') store.delete(key);
    else store.set(key, value);
  }),
}));

const { markUpgradeRequired, parseUpgradeRequired, readUpgradeRequired, serializeUpgradeRequired } = await import('./upgradeRequired.js');

const db = {} as never;

beforeEach(() => {
  store.clear();
});

describe('состояние «требуется обновление»', () => {
  it('мусор и пустая строка — состояния нет', () => {
    expect(parseUpgradeRequired(null)).toBeNull();
    expect(parseUpgradeRequired('')).toBeNull();
    expect(parseUpgradeRequired('не json')).toBeNull();
    expect(parseUpgradeRequired('{"surface":"push"}')).toBeNull();
  });

  it('запись переживает разбор и сериализацию', () => {
    const state = { requiredVersion: '3.177.0', clientVersion: '3.176.0', surface: 'push' as const, at: 1_700_000_000_000 };
    expect(parseUpgradeRequired(serializeUpgradeRequired(state))).toEqual(state);
  });

  it('состояние читается, пока версия программы та же', async () => {
    await markUpgradeRequired(db, { requiredVersion: '3.177.0', clientVersion: '3.176.0', surface: 'push', at: 1_700_000_000_000 });
    const state = await readUpgradeRequired(db, '3.176.0');
    expect(state?.requiredVersion).toBe('3.177.0');
  });

  it('после обновления состояние устарело — его нет и запись снята', async () => {
    await markUpgradeRequired(db, { requiredVersion: '3.177.0', clientVersion: '3.176.0', surface: 'push', at: 1_700_000_000_000 });
    expect(await readUpgradeRequired(db, '3.177.0')).toBeNull();
    expect(store.has('sync.upgradeRequired')).toBe(false);
  });
});
