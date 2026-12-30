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
  createPositionViaDoor,
  deletePositionViaDoor,
  getPositionDetailsReplica,
  listPositionsReplica,
  patchPositionViaDoor,
} from './directoryPositionsReplica.js';

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE entity_types (id text PRIMARY KEY NOT NULL, code text NOT NULL, name text NOT NULL, deleted_at integer);
    CREATE TABLE entities (
      id text PRIMARY KEY NOT NULL, type_id text NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL,
      last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
    CREATE TABLE directory_positions (
      id text PRIMARY KEY NOT NULL, name text NOT NULL, category text, created_at integer NOT NULL,
      updated_at integer NOT NULL, last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
  `);
  sqlite.prepare("INSERT INTO entity_types (id, code, name) VALUES ('t-pos', 'position_ref', 'Должности')").run();
  return { sqlite, db: drizzle(sqlite) };
}

function ctx(sqlite: Database.Database) {
  return { sysDb: drizzle(sqlite), mgr: { getApiBaseUrl: () => 'http://test' } } as any;
}

const row = {
  id: 'p1',
  name: 'Токарь',
  category: 'Рабочий' as string | null,
  createdAt: 100,
  updatedAt: 200,
  deletedAt: null as number | null,
};

beforeEach(() => {
  calls.length = 0;
  response = { ok: true, status: 200, json: { ok: true, row, existing: false } };
});

describe('directoryPositionsReplica', () => {
  it('создание идёт дверью /positions и пишет реплику + entities-строку', async () => {
    const { sqlite, db } = makeDb();
    const r = await createPositionViaDoor(ctx(sqlite), db, { name: 'Токарь' }, 't-pos');
    expect(r.ok).toBe(true);
    expect(calls).toEqual([{ url: '/positions', method: 'POST', body: { name: 'Токарь' } }]);
    const local = sqlite
      .prepare("SELECT name, category, sync_status AS s FROM directory_positions WHERE id='p1'")
      .get() as any;
    expect(local).toEqual({ name: 'Токарь', category: 'Рабочий', s: 'synced' });
    const entity = sqlite.prepare("SELECT type_id AS t FROM entities WHERE id='p1'").get() as any;
    expect(entity).toEqual({ t: 't-pos' });
  });

  it('дубль возвращается как existing, не создаётся второй', async () => {
    const { sqlite, db } = makeDb();
    await createPositionViaDoor(ctx(sqlite), db, { name: 'Токарь' }, 't-pos');
    response = { ok: true, status: 200, json: { ok: true, row: { ...row, updatedAt: 250 }, existing: true } };
    const again = await createPositionViaDoor(ctx(sqlite), db, { name: 'токарь' }, 't-pos');
    expect(again.ok && again.existing).toBe(true);
    expect((sqlite.prepare('SELECT count(*) AS n FROM directory_positions').get() as any).n).toBe(1);
  });

  it('патч и удаление идут дверью и обновляют реплику', async () => {
    const { sqlite, db } = makeDb();
    await createPositionViaDoor(ctx(sqlite), db, { name: 'Токарь' }, 't-pos');
    response = { ok: true, status: 200, json: { ok: true, row: { ...row, name: 'Фрезеровщик', category: null, updatedAt: 300 } } };
    const p = await patchPositionViaDoor(ctx(sqlite), db, 'p1', { name: 'Фрезеровщик', category: null });
    expect(p.ok).toBe(true);
    expect(calls[1]).toEqual({ url: '/positions/p1/patch', method: 'POST', body: { name: 'Фрезеровщик', category: null } });
    let local = sqlite.prepare("SELECT name, category FROM directory_positions WHERE id='p1'").get() as any;
    expect(local).toEqual({ name: 'Фрезеровщик', category: null });

    response = { ok: true, status: 200, json: { ok: true, row: { ...row, name: 'Фрезеровщик', category: null, updatedAt: 400, deletedAt: 400 } } };
    const d = await deletePositionViaDoor(ctx(sqlite), db, 'p1');
    expect(d.ok).toBe(true);
    local = sqlite.prepare("SELECT deleted_at AS d FROM directory_positions WHERE id='p1'").get() as any;
    expect(local).toEqual({ d: 400 });
  });

  it('список и карточка читаются из реплики', async () => {
    const { sqlite, db } = makeDb();
    await createPositionViaDoor(ctx(sqlite), db, { name: 'Токарь' }, 't-pos');
    const list = await listPositionsReplica(db, 't-pos');
    expect(list.map((x) => x.id)).toEqual(['p1']);
    expect(list[0]?.displayName).toBe('Токарь');
    const details = await getPositionDetailsReplica(db, 'p1');
    expect(details?.typeId).toBe('t-pos');
    expect(details?.attributes).toEqual({ name: 'Токарь', category: 'Рабочий' });
  });

  it('ошибка двери возвращается и реплика не меняется', async () => {
    const { sqlite, db } = makeDb();
    response = { ok: true, status: 400, json: { ok: false, error: 'должность не найдена' } };
    const r = await patchPositionViaDoor(ctx(sqlite), db, 'p1', { name: 'X' });
    expect(r).toEqual({ ok: false, error: 'должность не найдена' });
    expect((sqlite.prepare('SELECT count(*) AS n FROM directory_positions').get() as any).n).toBe(0);
  });
});
