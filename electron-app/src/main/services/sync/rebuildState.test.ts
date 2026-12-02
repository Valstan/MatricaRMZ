/**
 * Метка «идёт пересборка реплики» — на ней держится отсрочка счётчика «застряло».
 *
 * Инцидент 02.12.2026, PC79 (промт КАРМАНА #687): машина САМА ушла в пересборку
 * (собственный авто-ремонт на `sync_conflict` — курсор в ноль и полный pull журнала на
 * 6,5 млн записей), а метка на это не стояла. Пока шла пересборка, push не идёт ⇒
 * строки оператора копятся в очереди, и счётчик «застряло» считал их застрявшими:
 * тревога «строки не уходят — их не видит никто» ушла ложной (очередь обнулилась
 * сама в 10:52, потерь не было).
 *
 * Метка живёт в базе, а не в памяти: пересборка длинная (десятки минут), а снимок
 * диагностики и проба очереди идут из другого места программы.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ values: new Map<string, string>() }));

vi.mock('../settingsStore.js', () => ({
  SettingsKey: { RebuildStartedAt: 'sync.rebuild.startedAt' },
  settingsGetNumber: vi.fn(async (_db: unknown, key: string, fallback: number) => {
    const raw = state.values.get(key);
    if (raw == null) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }),
  settingsSetNumber: vi.fn(async (_db: unknown, key: string, value: number) => {
    state.values.set(key, String(value));
  }),
}));

const {
  REBUILD_MARK_TTL_MS,
  isRebuildMarkFresh,
  markRebuildFinished,
  markRebuildStarted,
  readRebuildStartedAt,
  readRebuildStartedAtExec,
} = await import('./rebuildState.js');

const db = {} as never;

describe('метка «идёт пересборка реплики»', () => {
  beforeEach(() => {
    state.values.clear();
  });

  it('метка ставится на время пересборки и снимается её концом', async () => {
    const startedAt = await markRebuildStarted(db);
    expect(startedAt).toBeGreaterThan(0);
    expect(await readRebuildStartedAt(db)).toBe(startedAt);

    await markRebuildFinished(db);
    expect(await readRebuildStartedAt(db)).toBeNull();
  });

  it('метки нет — пересборки нет', async () => {
    expect(await readRebuildStartedAt(db)).toBeNull();
  });

  // Программа может упасть посреди пересборки: `markRebuildFinished` не выполнится, и
  // метка останется в базе навсегда. А метка означает «очередь ждёт конца пересборки» ⇒
  // счётчик «застряло» на машине замолчал бы навсегда, и настоящая беда стала бы
  // невидимой.
  it('протухшая метка пересборкой не считается — сбой посреди пересборки не заглушит тревогу', async () => {
    const now = Date.now();
    state.values.set('sync.rebuild.startedAt', String(now - REBUILD_MARK_TTL_MS - 60_000));
    expect(await readRebuildStartedAt(db)).toBeNull();
  });

  it('метка на границе окна ещё живая — пересборка длинная', async () => {
    const now = Date.now();
    state.values.set('sync.rebuild.startedAt', String(now - REBUILD_MARK_TTL_MS + 60_000));
    expect(await readRebuildStartedAt(db)).not.toBeNull();
  });

  it('свежесть метки: мусор и ноль — не метка', () => {
    expect(isRebuildMarkFresh(null)).toBe(false);
    expect(isRebuildMarkFresh(undefined)).toBe(false);
    expect(isRebuildMarkFresh(0)).toBe(false);
    expect(isRebuildMarkFresh(Number.NaN)).toBe(false);
    expect(isRebuildMarkFresh(Date.now())).toBe(true);
  });
});

describe('метка через исполнитель запросов (проба очереди)', () => {
  beforeEach(() => {
    state.values.clear();
  });

  it('читает метку из `sync_state`', async () => {
    const at = Date.now();
    const exec = { get: vi.fn(async () => ({ value: String(at) })) } as never;
    expect(await readRebuildStartedAtExec(exec)).toBe(at);
  });

  it('протухшая метка и там не считается', async () => {
    const exec = { get: vi.fn(async () => ({ value: String(Date.now() - REBUILD_MARK_TTL_MS - 1_000) })) } as never;
    expect(await readRebuildStartedAtExec(exec)).toBeNull();
  });

  it('база закрыта — «не знаю», а не ноль', async () => {
    const exec = {
      get: vi.fn(async () => {
        throw new Error('db closed');
      }),
    } as never;
    expect(await readRebuildStartedAtExec(exec)).toBeNull();
  });
});
