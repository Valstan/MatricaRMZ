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
  createCategoryViaDoor,
  deleteCategoryViaDoor,
  getCategoryDetailsReplica,
  listCategoriesReplica,
  patchCategoryViaDoor,
} from './directoryCategoriesReplica.js';

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE entity_types (id text PRIMARY KEY NOT NULL, code text NOT NULL, name text NOT NULL, deleted_at integer);
    CREATE TABLE entities (
      id text PRIMARY KEY NOT NULL, type_id text NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL,
      last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE directory_categories (
      id text PRIMARY KEY NOT NULL, name text NOT NULL, parent_id text, created_at integer NOT NULL,
      updated_at integer NOT NULL, last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
  `);
  sqlite.prepare("INSERT INTO entity_types (id, code, name) VALUES ('t-cat', 'category', 'Категории')").run();
  return { sqlite, db: drizzle(sqlite) };
}

function ctx(sqlite: Database.Database) {
  return { sysDb: drizzle(sqlite), mgr: { getApiBaseUrl: () => 'http://test' } } as any;
}

const row = {
  id: 'c1',
  name: 'Детали',
  parentId: null as string | null,
  createdAt: 100,
  updatedAt: 200,
  deletedAt: null as number | null,
};

beforeEach(() => {
  calls.length = 0;
  response = { ok: true, status: 200, json: { ok: true, row } };
});

describe('directoryCategoriesReplica', () => {
  it('создание идёт дверью /categories и пишет строгую строку + entities-строку', async () => {
    const { sqlite, db } = makeDb();
    const r = await createCategoryViaDoor(ctx(sqlite), db, {}, 't-cat');
    expect(r.ok).toBe(true);
    expect(calls).toEqual([{ url: '/categories', method: 'POST', body: {} }]);
    const local = sqlite
      .prepare("SELECT name, parent_id AS p, sync_status AS s FROM directory_categories WHERE id='c1'")
      .get() as any;
    expect(local).toEqual({ name: 'Детали', p: null, s: 'synced' });
    const entity = sqlite.prepare("SELECT type_id AS t, sync_status AS s FROM entities WHERE id='c1'").get() as any;
    expect(entity).toEqual({ t: 't-cat', s: 'synced' });
  });

  it('патч и удаление идут дверью и обновляют реплику', async () => {
    const { sqlite, db } = makeDb();
    await createCategoryViaDoor(ctx(sqlite), db, {}, 't-cat');
    response = { ok: true, status: 200, json: { ok: true, row: { ...row, name: 'Прочее', parentId: 'p1', updatedAt: 300 } } };
    const p = await patchCategoryViaDoor(ctx(sqlite), db, 'c1', { name: 'Прочее', parentId: 'p1' });
    expect(p.ok).toBe(true);
    expect(calls[1]).toEqual({ url: '/categories/c1/patch', method: 'POST', body: { name: 'Прочее', parentId: 'p1' } });
    let local = sqlite.prepare("SELECT name, parent_id AS p FROM directory_categories WHERE id='c1'").get() as any;
    expect(local).toEqual({ name: 'Прочее', p: 'p1' });

    response = { ok: true, status: 200, json: { ok: true, row: { ...row, name: 'Прочее', parentId: 'p1', updatedAt: 400, deletedAt: 400 } } };
    const d = await deleteCategoryViaDoor(ctx(sqlite), db, 'c1');
    expect(d.ok).toBe(true);
    expect(calls[2]).toEqual({ url: '/categories/c1/delete', method: 'POST', body: {} });
    local = sqlite.prepare("SELECT deleted_at AS d FROM directory_categories WHERE id='c1'").get() as any;
    expect(local).toEqual({ d: 400 });
  });

  it('список и карточка читаются из реплики, удалённые не показываются', async () => {
    const { sqlite, db } = makeDb();
    await createCategoryViaDoor(ctx(sqlite), db, {}, 't-cat');
    sqlite.prepare("INSERT INTO directory_categories (id, name, parent_id, created_at, updated_at, deleted_at) VALUES ('c2','Удалённая',NULL,1,1,1)").run();
    const list = await listCategoriesReplica(db, 't-cat');
    expect(list.map((x) => x.id)).toEqual(['c1']);
    expect(list[0]?.displayName).toBe('Детали');
    const details = await getCategoryDetailsReplica(db, 'c1');
    expect(details?.typeId).toBe('t-cat');
    expect(details?.attributes).toEqual({ name: 'Детали', parent_id: null });
  });

  it('ошибка двери возвращается и реплика не меняется', async () => {
    const { sqlite, db } = makeDb();
    response = { ok: true, status: 400, json: { ok: false, error: 'категория не найдена' } };
    const r = await patchCategoryViaDoor(ctx(sqlite), db, 'c1', { name: 'X' });
    expect(r).toEqual({ ok: false, error: 'категория не найдена' });
    const cnt = sqlite.prepare('SELECT count(*) AS n FROM directory_categories').get() as any;
    expect(cnt.n).toBe(0);
  });
});
