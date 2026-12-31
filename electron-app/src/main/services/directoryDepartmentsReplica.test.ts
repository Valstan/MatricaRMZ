import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
let response: { ok: boolean; status: number; json?: unknown; text?: string } = { ok: true, status: 200, json: {} };

vi.mock('./httpClient.js', () => ({
  httpAuthed: async (_db: unknown, _base: string, url: string, opts?: { method?: string; body?: string }) => {
    calls.push({ url, method: opts?.method ?? 'GET', body: opts?.body ? JSON.parse(opts.body) : undefined });
    return response;
  },
}));

import {
  createDepartmentViaDoor,
  deleteDepartmentViaDoor,
  getDepartmentDetailsReplica,
  listDepartmentsReplica,
  patchDepartmentViaDoor,
} from './directoryDepartmentsReplica.js';

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE entity_types (id text PRIMARY KEY NOT NULL, code text NOT NULL, name text NOT NULL, deleted_at integer);
    CREATE TABLE entities (
      id text PRIMARY KEY NOT NULL, type_id text NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL,
      last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE attribute_defs (
      id text PRIMARY KEY NOT NULL, entity_type_id text NOT NULL, code text NOT NULL, name text NOT NULL,
      data_type text NOT NULL, sort_order integer, created_at integer NOT NULL, updated_at integer NOT NULL,
      last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE attribute_values (
      id text PRIMARY KEY NOT NULL, entity_id text NOT NULL, attribute_def_id text NOT NULL, value_json text,
      created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer, deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE directory_departments (
      id text PRIMARY KEY NOT NULL, name text NOT NULL, code text, created_at integer NOT NULL,
      updated_at integer NOT NULL, last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
  `);
  sqlite.prepare("INSERT INTO entity_types (id, code, name) VALUES ('t-dep', 'department', 'Подразделения')").run();
  sqlite.prepare("INSERT INTO attribute_defs (id, entity_type_id, code, name, data_type, created_at, updated_at) VALUES ('d-file', 't-dep', 'attachments', 'Вложения', 'json', 1, 1)").run();
  return { sqlite, db: drizzle(sqlite) };
}

function ctx(sqlite: Database.Database) {
  return { sysDb: drizzle(sqlite), mgr: { getApiBaseUrl: () => 'http://test' } } as any;
}

const row = {
  id: 'd1',
  name: 'Производство',
  code: 'PROD' as string | null,
  createdAt: 100,
  updatedAt: 200,
  deletedAt: null as number | null,
};

beforeEach(() => {
  calls.length = 0;
  response = { ok: true, status: 200, json: { ok: true, row, existing: false } };
});

describe('directoryDepartmentsReplica', () => {
  it('создание идёт дверью /departments и пишет реплику + entities-строку', async () => {
    const { sqlite, db } = makeDb();
    const r = await createDepartmentViaDoor(ctx(sqlite), db, { name: 'Производство' }, 't-dep');
    expect(r.ok).toBe(true);
    expect(calls).toEqual([{ url: '/departments', method: 'POST', body: { name: 'Производство' } }]);
    const local = sqlite
      .prepare("SELECT name, code, sync_status AS s FROM directory_departments WHERE id='d1'")
      .get() as any;
    expect(local).toEqual({ name: 'Производство', code: 'PROD', s: 'synced' });
    const entity = sqlite.prepare("SELECT type_id AS t FROM entities WHERE id='d1'").get() as any;
    expect(entity).toEqual({ t: 't-dep' });
  });

  it('дубль возвращается как existing, не создаётся второй', async () => {
    const { sqlite, db } = makeDb();
    await createDepartmentViaDoor(ctx(sqlite), db, { name: 'Производство' }, 't-dep');
    response = { ok: true, status: 200, json: { ok: true, row: { ...row, updatedAt: 250 }, existing: true } };
    const again = await createDepartmentViaDoor(ctx(sqlite), db, { name: 'производство' }, 't-dep');
    expect(again.ok && again.existing).toBe(true);
    expect((sqlite.prepare('SELECT count(*) AS n FROM directory_departments').get() as any).n).toBe(1);
  });

  it('патч и удаление идут дверью и обновляют реплику', async () => {
    const { sqlite, db } = makeDb();
    await createDepartmentViaDoor(ctx(sqlite), db, { name: 'Производство' }, 't-dep');
    response = { ok: true, status: 200, json: { ok: true, row: { ...row, name: 'Склад', code: 'WH', updatedAt: 300 } } };
    const p = await patchDepartmentViaDoor(ctx(sqlite), db, 'd1', { name: 'Склад', code: 'WH' });
    expect(p.ok).toBe(true);
    expect(calls[1]).toEqual({ url: '/departments/d1/patch', method: 'POST', body: { name: 'Склад', code: 'WH' } });
    let local = sqlite.prepare("SELECT name, code FROM directory_departments WHERE id='d1'").get() as any;
    expect(local).toEqual({ name: 'Склад', code: 'WH' });

    response = { ok: true, status: 200, json: { ok: true, row: { ...row, name: 'Склад', code: 'WH', updatedAt: 400, deletedAt: 400 } } };
    const d = await deleteDepartmentViaDoor(ctx(sqlite), db, 'd1');
    expect(d.ok).toBe(true);
    local = sqlite.prepare("SELECT deleted_at AS d FROM directory_departments WHERE id='d1'").get() as any;
    expect(local).toEqual({ d: 400 });
  });

  it('список и карточка читаются из реплики, вложения — из EAV-остатка', async () => {
    const { sqlite, db } = makeDb();
    await createDepartmentViaDoor(ctx(sqlite), db, { name: 'Производство' }, 't-dep');
    sqlite
      .prepare("INSERT INTO attribute_values (id, entity_id, attribute_def_id, value_json, created_at, updated_at) VALUES ('v1','d1','d-file','\"scan.pdf\"',1,1)")
      .run();
    const list = await listDepartmentsReplica(db, 't-dep');
    expect(list.map((x) => x.id)).toEqual(['d1']);
    expect(list[0]?.displayName).toBe('Производство');
    const details = await getDepartmentDetailsReplica(db, 'd1');
    expect(details?.typeId).toBe('t-dep');
    expect(details?.attributes).toEqual({ name: 'Производство', code: 'PROD', attachments: 'scan.pdf' });
  });

  it('ошибка двери возвращается и реплика не меняется', async () => {
    const { sqlite, db } = makeDb();
    response = { ok: true, status: 400, json: { ok: false, error: 'подразделение не найдено' } };
    const r = await patchDepartmentViaDoor(ctx(sqlite), db, 'd1', { name: 'X' });
    expect(r).toEqual({ ok: false, error: 'подразделение не найдено' });
    expect((sqlite.prepare('SELECT count(*) AS n FROM directory_departments').get() as any).n).toBe(0);
  });
});
