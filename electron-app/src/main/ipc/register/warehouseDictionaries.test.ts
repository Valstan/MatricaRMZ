import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: any[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...args: any[]) => unknown) => void handlers.set(ch, fn) },
}));

const httpCalls: Array<{ url: string; method?: string; body?: unknown }> = [];
let postResponse: { ok: boolean; status: number; json?: unknown; text?: string } = {
  ok: true,
  status: 200,
  json: { ok: true, row: { id: 'x', name: 'X' }, existing: false },
};

vi.mock('../../services/httpClient.js', () => ({
  httpAuthed: async (_db: unknown, _base: string, url: string, opts?: { method?: string; body?: string }) => {
    httpCalls.push({ url, method: opts?.method ?? 'GET', body: opts?.body ? JSON.parse(opts.body) : undefined });
    return postResponse;
  },
}));

import { registerWarehouseDictionariesIpc } from './warehouseDictionaries.js';

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE directory_nomenclature_groups (
      id text PRIMARY KEY NOT NULL, name text NOT NULL, kind text,
      is_active integer NOT NULL DEFAULT 1, metadata_json text, deprecated_at integer,
      created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
      deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE directory_units (
      id text PRIMARY KEY NOT NULL, name text NOT NULL, short_code text,
      is_active integer NOT NULL DEFAULT 1, metadata_json text, deprecated_at integer,
      created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
      deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE directory_stock_write_off_reasons (
      id text PRIMARY KEY NOT NULL, name text NOT NULL, code text, reason_class text,
      is_active integer NOT NULL DEFAULT 1, metadata_json text, deprecated_at integer,
      created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
      deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
  `);
  return { sqlite };
}

function makeCtx(sqlite: Database.Database, permissions: Record<string, boolean> = { 'erp.dictionary.edit': true }) {
  const db = drizzle(sqlite);
  return {
    sysDb: db,
    dataDb: () => db,
    mode: () => ({ mode: 'live' }) as const,
    mgr: { getApiBaseUrl: () => 'http://test' },
    currentPermissions: async () => permissions,
  } as any;
}

beforeEach(() => {
  handlers.clear();
  httpCalls.length = 0;
  postResponse = { ok: true, status: 200, json: { ok: true, row: { id: 'g1', name: 'Группа', kind: 'Запчасти', updatedAt: 10 }, existing: false } };
});

describe('warehouse dictionary IPC', () => {
  it('группа создаётся дверью и пишется в локальную реплику', async () => {
    const { sqlite } = makeDb();
    registerWarehouseDictionariesIpc(makeCtx(sqlite));
    const create = handlers.get('warehouse:nomenclatureGroup:create')!;
    const r = (await create({}, { name: 'Группа', kind: 'Запчасти' })) as { ok: boolean; row?: { id: string } };
    expect(r.ok).toBe(true);
    expect(r.row?.id).toBe('g1');
    expect(httpCalls).toEqual([{ url: '/warehouse/nomenclature-groups', method: 'POST', body: { name: 'Группа', kind: 'Запчасти' } }]);
    const local = sqlite.prepare(`SELECT name, kind, sync_status AS s FROM directory_nomenclature_groups WHERE id='g1'`).get() as any;
    expect(local).toEqual({ name: 'Группа', kind: 'Запчасти', s: 'synced' });
  });

  it('единица и причина пишутся своими дверями', async () => {
    const { sqlite } = makeDb();
    registerWarehouseDictionariesIpc(makeCtx(sqlite));
    postResponse = { ok: true, status: 200, json: { ok: true, row: { id: 'u1', name: 'штука', shortCode: 'шт', updatedAt: 11 }, existing: false } };
    const unitCreate = handlers.get('warehouse:unit:create')!;
    const u = (await unitCreate({}, { name: 'штука', shortCode: 'шт' })) as { ok: boolean };
    expect(u.ok).toBe(true);
    postResponse = { ok: true, status: 200, json: { ok: true, row: { id: 'r1', name: 'Списание по договору', code: 'CONTRACT_WRITEOFF', reasonClass: 'contract', updatedAt: 12 }, existing: false } };
    const reasonCreate = handlers.get('warehouse:writeoffReason:create')!;
    const rr = (await reasonCreate({}, { name: 'Списание по договору', code: 'CONTRACT_WRITEOFF', reasonClass: 'contract' })) as { ok: boolean };
    expect(rr.ok).toBe(true);
    expect(httpCalls.map((c) => c.url)).toEqual(['/warehouse/units', '/warehouse/stock-write-off-reasons']);
  });

  it('без erp.dictionary.edit дверь не ходит в сеть', async () => {
    const { sqlite } = makeDb();
    registerWarehouseDictionariesIpc(makeCtx(sqlite, { 'masterdata.edit': true }));
    const create = handlers.get('warehouse:nomenclatureGroup:create')!;
    const r = (await create({}, { name: 'Группа' })) as { ok: boolean; error: string };
    expect(r.ok).toBe(false);
    expect(r.error).toContain('erp.dictionary.edit');
    expect(httpCalls).toHaveLength(0);
  });
});
