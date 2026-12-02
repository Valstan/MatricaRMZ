import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';

import { markAllAttributeDefsPending, markAllEntityTypesPending } from './errorRecovery.js';

/**
 * Инцидент 02.12.2026, машины PC76 и PC34 (промт КАРМАНА #635): после пересборки
 * реплики клиент отправлял заново ВСЕ строки мастер-данных — включая те, что сервер
 * только что прислал и подтвердил. Сервер отвергал их как устаревшие (безымянный
 * отказ), клиент держал их в `pending` вечно, они съедали бюджет push'а каждый тик —
 * и таблицы за ними (`erp_engine_inventory_lines`, `audit_log`) не уезжали вовсе.
 * Дрейф с машины уходил в `critical`, сервер заказывал ей ещё одну пересборку — и так
 * по кругу (у PC76 вышло одиннадцать пересборок и одиннадцать тревог «очередь
 * застряла» за сутки).
 *
 * Правило: в очередь возвращаются только строки, которых сервер НЕ подтвердил
 * (`last_server_seq` пуст). Подтверждённые сервером остаются `synced` — слать их
 * снова бессмысленно, сервер их не примет.
 */
function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE entity_types (id text PRIMARY KEY, code text NOT NULL, name text NOT NULL,
      created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
      deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
    CREATE TABLE attribute_defs (id text PRIMARY KEY, entity_type_id text NOT NULL, code text NOT NULL,
      name text NOT NULL, data_type text NOT NULL, is_required integer NOT NULL DEFAULT false,
      sort_order integer NOT NULL DEFAULT 0, meta_json text,
      created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
      deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  `);
  return { sqlite, db: drizzle(sqlite) as any };
}

function seed(sqlite: Database.Database) {
  const insType = sqlite.prepare(
    `INSERT INTO entity_types (id,code,name,created_at,updated_at,last_server_seq,sync_status) VALUES (?,?,?,?,?,?,?)`,
  );
  insType.run('et-confirmed', 'confirmed', 'Подтверждён сервером', 1, 1, 4242, 'synced');
  insType.run('et-local', 'local', 'Только у машины', 1, 1, null, 'synced');
  insType.run('et-pending', 'pending', 'Уже в очереди', 1, 1, null, 'pending');

  const insDef = sqlite.prepare(
    `INSERT INTO attribute_defs (id,entity_type_id,code,name,data_type,created_at,updated_at,last_server_seq,sync_status)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  );
  insDef.run('ad-confirmed', 'et-confirmed', 'c1', 'Подтверждён сервером', 'text', 1, 1, 4242, 'synced');
  insDef.run('ad-local', 'et-confirmed', 'c2', 'Только у машины', 'text', 1, 1, null, 'synced');
  insDef.run('ad-pending', 'et-confirmed', 'c3', 'Уже в очереди', 'text', 1, 1, null, 'pending');
}

function statuses(sqlite: Database.Database, table: string): Record<string, string> {
  const rows = sqlite.prepare(`SELECT id, sync_status FROM ${table}`).all() as Array<{ id: string; sync_status: string }>;
  return Object.fromEntries(rows.map((r) => [r.id, r.sync_status]));
}

describe('возврат мастер-данных в очередь после пересборки реплики', () => {
  it('entity_types: подтверждённые сервером остаются synced, неподтверждённые — в очереди', async () => {
    const { sqlite, db } = makeDb();
    seed(sqlite);
    await markAllEntityTypesPending(db);
    expect(statuses(sqlite, 'entity_types')).toEqual({
      'et-confirmed': 'synced',
      'et-local': 'pending',
      'et-pending': 'pending',
    });
    sqlite.close();
  });

  it('attribute_defs: подтверждённые сервером остаются synced, неподтверждённые — в очереди', async () => {
    const { sqlite, db } = makeDb();
    seed(sqlite);
    await markAllAttributeDefsPending(db);
    expect(statuses(sqlite, 'attribute_defs')).toEqual({
      'ad-confirmed': 'synced',
      'ad-local': 'pending',
      'ad-pending': 'pending',
    });
    sqlite.close();
  });
});
