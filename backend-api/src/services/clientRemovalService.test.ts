import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Снятие клиента на сервере (промт КАРМАНА #287).
 *
 * Тест проверяет главное свойство каскада: снятие клиента убирает его след, и
 * счётчик «осиротевших» строк после снятия — НОЛЬ. И второе: сервер не выдаёт
 * «снято по умолчанию» — если машина не подтвердила уборку своих материалов, это
 * сказано словами в отчёте.
 *
 * БД — мок с очередью выборок по таблицам (как в соседних тестах): первая выборка
 * отдаёт строку клиента, повторные (пересчёт после снятия) — пусто.
 */

const state = vi.hoisted(() => ({
  selectByTable: new Map<unknown, any[][]>(),
  deletedTables: [] as unknown[],
  inserted: [] as Array<{ table: unknown; values: unknown }>,
}));

vi.mock('../database/db.js', () => {
  const db = {
    select: vi.fn(() => {
      let currentTable: unknown = undefined;
      const chain: any = {
        from: vi.fn((table: unknown) => {
          currentTable = table;
          return chain;
        }),
        innerJoin: vi.fn(() => chain),
        leftJoin: vi.fn(() => chain),
        where: vi.fn(() => chain),
        orderBy: vi.fn(() => chain),
        groupBy: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        then: (resolve: (v: any[]) => any, reject?: (e: any) => any) => {
          const queue = state.selectByTable.get(currentTable);
          const result = queue && queue.length > 0 ? queue.shift()! : [];
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return chain;
    }),
    delete: vi.fn((table: unknown) => ({
      where: vi.fn(() => ({
        returning: vi.fn(() => {
          state.deletedTables.push(table);
          return Promise.resolve([{ id: 'row-1' }]);
        }),
      })),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((values: unknown) => {
        state.inserted.push({ table, values });
        return Promise.resolve(undefined);
      }),
    })),
    update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn(() => Promise.resolve(undefined)) })) })),
    transaction: vi.fn(),
  };
  return { db, pool: { query: vi.fn(async () => ({ rows: [] })) } };
});

import { auditLog, clientSettings } from '../database/schema.js';
import { countClientTrace, removeClient } from './clientRemovalService.js';

const ACTOR = { id: '11111111-1111-4111-8111-111111111111', username: 'owner1', role: 'superadmin' };

function clientRow(overrides: Record<string, unknown> = {}) {
  return {
    clientId: 'machine-1',
    updatesEnabled: true,
    torrentEnabled: false,
    loggingEnabled: true,
    loggingMode: 'prod',
    uiGlobalSettingsJson: null,
    bomRelationSchemaJson: null,
    uiDefaultsVersion: 1,
    supportPhone: null,
    supportPerson: null,
    syncRequestId: null,
    syncRequestType: null,
    syncRequestAt: null,
    syncRequestPayload: null,
    lastSeenAt: Date.now() - 60_000,
    lastVersion: '3.151.0',
    lastIp: '10.0.0.9',
    lastHostname: 'RMZ-09',
    lastPlatform: 'win32',
    lastArch: 'x64',
    lastUsername: 'operator1',
    createdAt: Date.now() - 86_400_000,
    updatedAt: Date.now() - 60_000,
    ...overrides,
  };
}

describe('снятие клиента убирает его след', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.selectByTable = new Map();
    state.deletedTables = [];
    state.inserted = [];
  });

  it('после снятия по клиенту не остаётся ни одной строки', async () => {
    state.selectByTable.set(clientSettings, [[clientRow()]]);
    const res = await removeClient(ACTOR, 'machine-1');
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Счётчик «осиротевших» — ноль по всем таблицам следа.
    for (const [table, count] of Object.entries(res.report.leftover)) {
      expect(`${table}=${count}`).toBe(`${table}=0`);
    }
    // И след снятия виден в журнале действий.
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]?.table).toBe(auditLog);
    expect((state.inserted[0]?.values as { action: string }).action).toBe('client.removed');
  });

  it('счётчик следа клиента считает то, что сервер помнит', async () => {
    state.selectByTable.set(clientSettings, [[clientRow()]]);
    const counts = await countClientTrace('machine-1');
    expect(counts.client_settings).toBe(1);
    expect(counts.sync_state).toBe(0);
  });

  it('машина, не подтвердившая уборку, названа в отчёте — «снято по умолчанию» не выдаётся', async () => {
    state.selectByTable.set(clientSettings, [[clientRow()]]);
    const res = await removeClient(ACTOR, 'machine-1');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.report.localCleanup).toBeNull();
    expect(res.report.online).toBe(true);
    expect(res.report.warnings.join(' ')).toContain('не подтвердила');
  });

  it('отчёт машины о снятых материалах доезжает и читается', async () => {
    const payload = JSON.stringify({
      ackStatus: 'ok',
      report: {
        at: Date.now(),
        summary: 'снято 5, оставлено 2, не снято 0',
        removed: [{ name: 'engine-photo-collect' }],
        kept: [{ name: 'matricarmz.sqlite', reason: 'живая база программы' }],
        failed: [],
        pending: ['matricarmz.sqlite'],
      },
    });
    state.selectByTable.set(clientSettings, [[clientRow({ syncRequestPayload: payload })]]);
    const res = await removeClient(ACTOR, 'machine-1');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.report.localCleanup?.summary).toContain('снято 5');
    expect(res.report.warnings.join(' ')).toContain('оставлено намеренно');
  });

  it('не снятые машиной материалы названы отдельным предупреждением', async () => {
    const payload = JSON.stringify({
      ackStatus: 'ok',
      report: { summary: 'снято 4, не снято 1', removed: [], kept: [], failed: [{ name: 'matricarmz.log', reason: 'файл занят' }] },
    });
    state.selectByTable.set(clientSettings, [[clientRow({ syncRequestPayload: payload })]]);
    const res = await removeClient(ACTOR, 'machine-1');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.report.warnings.join(' ')).toContain('снять не удалось');
  });

  it('офлайн-машина: сказано, что её материалы снимаются снятием установки', async () => {
    state.selectByTable.set(clientSettings, [[clientRow({ lastSeenAt: Date.now() - 86_400_000 })]]);
    const res = await removeClient(ACTOR, 'machine-1');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.report.online).toBe(false);
    expect(res.report.warnings.join(' ')).toContain('снятие установки');
  });

  it('чужие файлы карточек не тронуты — об этом сказано прямо', async () => {
    state.selectByTable.set(clientSettings, [[clientRow()]]);
    const res = await removeClient(ACTOR, 'machine-1');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.report.warnings.join(' ')).toContain('учёту завода');
  });

  it('несуществующий клиент — честная ошибка, а не пустой успех', async () => {
    state.selectByTable.set(clientSettings, [[]]);
    const res = await removeClient(ACTOR, 'machine-404');
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('не найдена');
  });
});
