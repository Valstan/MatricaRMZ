import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: any[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...args: any[]) => unknown) => void handlers.set(ch, fn) },
}));

const httpCalls: Array<{ url: string; method?: string; body?: unknown }> = [];
let getResponse: { ok: boolean; status: number; json?: unknown; text?: string } = {
  ok: false,
  status: 404,
  json: { ok: false, error: 'not found' },
};
let postResponse: { ok: boolean; status: number; json?: unknown; text?: string } = {
  ok: true,
  status: 200,
  json: { ok: true, row: {} },
};

vi.mock('../../services/httpClient.js', () => ({
  httpAuthed: async (_db: unknown, _base: string, url: string, opts?: { method?: string; body?: string }) => {
    const method = opts?.method ?? 'GET';
    httpCalls.push({ url, method, body: opts?.body ? JSON.parse(opts.body) : undefined });
    return method === 'GET' ? getResponse : postResponse;
  },
}));

import { registerServicesIpc } from './services.js';

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE directory_services (
      id text PRIMARY KEY NOT NULL,
      name text NOT NULL,
      is_active integer NOT NULL DEFAULT 1,
      metadata_json text,
      deprecated_at integer,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced',
      description text,
      unit text,
      price real,
      engine_brand_ids_json text
    );
    CREATE TABLE entities (
      id text PRIMARY KEY NOT NULL,
      type_id text NOT NULL,
      created_at integer NOT NULL,
      updated_at integer NOT NULL,
      last_server_seq integer,
      deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE entity_types (id text PRIMARY KEY NOT NULL, code text NOT NULL, name text NOT NULL DEFAULT '',
      created_at integer NOT NULL DEFAULT 0, updated_at integer NOT NULL DEFAULT 0, last_server_seq integer,
      deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
    INSERT INTO entity_types (id, code, name) VALUES ('et-service', 'service', 'Услуга');
  `);
  return { sqlite };
}

function makeCtx(sqlite: Database.Database, permissions: Record<string, boolean> = { 'services.edit': true }) {
  const db = drizzle(sqlite);
  return {
    sysDb: db,
    dataDb: () => db,
    mode: () => ({ mode: 'live' }) as const,
    mgr: { getApiBaseUrl: () => 'http://test' },
    currentPermissions: async () => permissions,
  } as any;
}

function serverRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'svc-1',
    name: 'Диагностика',
    description: 'Проверка',
    unit: 'шт',
    price: 1200,
    engine_brand_ids: ['brand-1'],
    is_active: true,
    created_at: 10,
    updated_at: 20,
    deleted_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  handlers.clear();
  httpCalls.length = 0;
  getResponse = { ok: false, status: 404, json: { ok: false, error: 'not found' } };
  postResponse = { ok: true, status: 200, json: { ok: true, row: serverRow() } };
});

describe('admin:services:save IPC', () => {
  it('существующая услуга идёт в patch и делает write-through в реплику и entities', async () => {
    const { sqlite } = makeDb();
    registerServicesIpc(makeCtx(sqlite));
    getResponse = { ok: true, status: 200, json: { ok: true, row: serverRow() } };
    postResponse = {
      ok: true,
      status: 200,
      json: { ok: true, row: serverRow({ name: 'Новая диагностика', price: 1500 }) },
    };
    const save = handlers.get('admin:services:save')!;
    const r = (await save({}, { id: 'svc-1', fields: { name: 'Новая диагностика', price: 1500 } })) as {
      ok: boolean;
      row?: { name: string; price: number; engineBrandIds: string[] };
    };
    expect(r.ok).toBe(true);
    expect(r.row?.name).toBe('Новая диагностика');
    expect(r.row?.engineBrandIds).toEqual(['brand-1']);
    expect(httpCalls.map((c) => c.method + ' ' + c.url)).toEqual(['GET /services/svc-1', 'POST /services/svc-1/patch']);
    const local = sqlite
      .prepare(`SELECT name, price, engine_brand_ids_json AS brands, sync_status AS s FROM directory_services WHERE id='svc-1'`)
      .get() as any;
    expect(local).toEqual({ name: 'Новая диагностика', price: 1500, brands: '["brand-1"]', s: 'synced' });
    const entity = sqlite.prepare(`SELECT type_id, sync_status FROM entities WHERE id='svc-1'`).get() as any;
    expect(entity).toEqual({ type_id: 'et-service', sync_status: 'synced' });
  });

  it('новая услуга с id: GET 404 → create с этим id', async () => {
    const { sqlite } = makeDb();
    registerServicesIpc(makeCtx(sqlite));
    const save = handlers.get('admin:services:save')!;
    const r = (await save({}, { id: 'svc-1', fields: { name: 'Диагностика', unit: 'шт', price: 1200 } })) as { ok: boolean };
    expect(r.ok).toBe(true);
    expect(httpCalls.map((c) => c.method + ' ' + c.url)).toEqual(['GET /services/svc-1', 'POST /services']);
    expect(httpCalls[1]?.body).toMatchObject({ id: 'svc-1', name: 'Диагностика', unit: 'шт', price: 1200 });
    const local = sqlite.prepare(`SELECT count(*) AS c FROM directory_services WHERE id='svc-1'`).get() as any;
    expect(local.c).toBe(1);
  });

  it('новая услуга без id: один POST /services, без GET-пробы', async () => {
    const { sqlite } = makeDb();
    registerServicesIpc(makeCtx(sqlite));
    const save = handlers.get('admin:services:save')!;
    const r = (await save({}, { fields: { name: 'Диагностика' } })) as { ok: boolean };
    expect(r.ok).toBe(true);
    expect(httpCalls.map((c) => c.method + ' ' + c.url)).toEqual(['POST /services']);
  });

  it('без права services.edit дверь не ходит в сеть', async () => {
    const { sqlite } = makeDb();
    registerServicesIpc(makeCtx(sqlite, { 'masterdata.edit': true }));
    const save = handlers.get('admin:services:save')!;
    const r = (await save({}, { id: 'svc-1', fields: { name: 'Диагностика' } })) as { ok: boolean; error: string };
    expect(r.ok).toBe(false);
    expect(r.error).toContain('services.edit');
    expect(httpCalls).toHaveLength(0);
  });

  it('ошибка сервера на patch возвращается текстом и не пишет локальную реплику', async () => {
    const { sqlite } = makeDb();
    registerServicesIpc(makeCtx(sqlite));
    getResponse = { ok: true, status: 200, json: { ok: true, row: serverRow() } };
    postResponse = { ok: false, status: 400, json: { ok: false, error: 'Дубликат: уже существует объект svc-2' } };
    const save = handlers.get('admin:services:save')!;
    const r = (await save({}, { id: 'svc-1', fields: { name: 'Дубликат' } })) as { ok: boolean; error: string };
    expect(r.ok).toBe(false);
    expect(r.error).toContain('Дубликат');
    const local = sqlite.prepare(`SELECT count(*) AS c FROM directory_services WHERE id='svc-1'`).get() as any;
    expect(local.c).toBe(0);
  });
});
