import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';

import { getEmployeeDetailsReplica, mirrorEmployeeReplicaFromEav } from './employeeReplica.js';
import {
  employeeDisplayNameFromRow,
  getEmployeeRowReplica,
  getEmployeeRowsByIdsReplica,
  listEmployeeRowsReplica,
  overlayEmployeeAttributes,
} from './employeeReplica.js';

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
    CREATE TABLE employees (
      id text PRIMARY KEY NOT NULL, last_name text, first_name text, middle_name text, full_name text, role text,
      employment_status text, birth_date integer, hire_date integer, termination_date integer, personnel_number text,
      workshop_id text, department_id text, category_id text, section_id text, ceh integer, attachments_json text,
      transfers_json text, ppe_size_clothes text, ppe_height text, ppe_size_shoes text, telegram_login text, max_login text,
      merged_into text, created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer, deleted_at integer,
      sync_status text NOT NULL DEFAULT 'synced'
    );
  `);
  sqlite.prepare("INSERT INTO entity_types (id, code, name) VALUES ('t-emp', 'employee', 'Сотрудник')").run();
  sqlite.prepare("INSERT INTO entity_types (id, code, name) VALUES ('t-eng', 'engine', 'Двигатель')").run();
  const def = (id: string, code: string, dataType = 'text') =>
    sqlite.prepare("INSERT INTO attribute_defs (id, entity_type_id, code, name, data_type, created_at, updated_at) VALUES (?, 't-emp', ?, ?, ?, 1, 1)").run(id, code, code, dataType);
  def('d-last', 'last_name');
  def('d-full', 'full_name');
  def('d-role', 'role');
  def('d-dept', 'department_id', 'link');
  def('d-birth', 'birth_date', 'date');
  def('d-ceh', 'ceh', 'number');
  def('d-att', 'attachments', 'json');
  def('d-trans', 'transfers', 'json');
  sqlite.prepare("INSERT INTO entities (id, type_id, created_at, updated_at) VALUES ('e1', 't-emp', 100, 200)").run();
  return { sqlite, db: drizzle(sqlite) };
}

function setAttr(sqlite: Database.Database, entityId: string, defId: string, value: unknown, updatedAt = 200) {
  sqlite
    .prepare("INSERT INTO attribute_values (id, entity_id, attribute_def_id, value_json, created_at, updated_at) VALUES (?, ?, ?, ?, 100, ?)")
    .run(`${entityId}-${defId}`, entityId, defId, JSON.stringify(value), updatedAt);
}

describe('employeeReplica', () => {
  it('зеркалит EAV-атрибуты employee в employees и читает карточку из реплики', async () => {
    const { sqlite, db } = makeDb();
    setAttr(sqlite, 'e1', 'd-last', 'Иванов');
    setAttr(sqlite, 'e1', 'd-full', 'Иванов Иван Иванович');
    setAttr(sqlite, 'e1', 'd-role', 'Слесарь');
    setAttr(sqlite, 'e1', 'd-dept', 'd-1');
    setAttr(sqlite, 'e1', 'd-birth', 1_700_000_000_000);
    setAttr(sqlite, 'e1', 'd-ceh', 2);
    setAttr(sqlite, 'e1', 'd-att', [{ id: 'f1', name: 'scan.pdf' }]);
    setAttr(sqlite, 'e1', 'd-trans', [{ id: 't1', kind: 'transfer', date: 1, value: 'Кадры' }]);
    await mirrorEmployeeReplicaFromEav(db, 'e1');
    const row = sqlite.prepare("SELECT last_name AS ln, department_id AS dep, birth_date AS bd, ceh, attachments_json AS att FROM employees WHERE id='e1'").get() as any;
    expect(row).toEqual({ ln: 'Иванов', dep: 'd-1', bd: 1_700_000_000_000, ceh: 2, att: '[{"id":"f1","name":"scan.pdf"}]' });
    const details = await getEmployeeDetailsReplica(db, 'e1');
    expect(details?.typeId).toBe('t-emp');
    expect(details?.attributes).toMatchObject({
      last_name: 'Иванов',
      full_name: 'Иванов Иван Иванович',
      role: 'Слесарь',
      department_id: 'd-1',
      birth_date: 1_700_000_000_000,
      ceh: 2,
      attachments: [{ id: 'f1', name: 'scan.pdf' }],
      transfers: [{ id: 't1', kind: 'transfer', date: 1, value: 'Кадры' }],
    });
  });

  it('повторное зеркало обновляет изменённое поле и игнорирует не-employee', async () => {
    const { sqlite, db } = makeDb();
    setAttr(sqlite, 'e1', 'd-last', 'Иванов');
    await mirrorEmployeeReplicaFromEav(db, 'e1');
    sqlite.prepare("UPDATE attribute_values SET value_json=? WHERE id='e1-d-last'").run(JSON.stringify('Петров'));
    await mirrorEmployeeReplicaFromEav(db, 'e1');
    expect((sqlite.prepare("SELECT last_name AS ln FROM employees WHERE id='e1'").get() as any).ln).toBe('Петров');
    sqlite.prepare("INSERT INTO entities (id, type_id, created_at, updated_at) VALUES ('g1', 't-eng', 1, 1)").run();
    await mirrorEmployeeReplicaFromEav(db, 'g1');
    expect((sqlite.prepare("SELECT count(*) AS n FROM employees WHERE id='g1'").get() as any).n).toBe(0);
  });

  it('B6.1b-3c: читатели строгой реплики (список, строка, пачка по id)', async () => {
    const { sqlite, db } = makeDb();
    setAttr(sqlite, 'e1', 'd-last', 'Иванов');
    setAttr(sqlite, 'e1', 'd-full', 'Иванов Иван Иванович');
    setAttr(sqlite, 'e1', 'd-dept', 'd-1');
    await mirrorEmployeeReplicaFromEav(db, 'e1');

    const rows = await listEmployeeRowsReplica(db);
    expect(rows?.length).toBe(1);
    const row = await getEmployeeRowReplica(db, 'e1');
    expect(row?.fullName).toBe('Иванов Иван Иванович');
    expect(await getEmployeeRowReplica(db, 'нет-такого')).toBeNull();
    const byIds = await getEmployeeRowsByIdsReplica(db, ['e1', 'нет-такого']);
    expect(byIds.map((r) => String(r.id))).toEqual(['e1']);
    expect(employeeDisplayNameFromRow(row!)).toBe('Иванов Иван Иванович');
  });

  it('B6.1b-3c: overlayEmployeeAttributes заменяет HR-коды и не трогает auth/custom', async () => {
    const { sqlite, db } = makeDb();
    setAttr(sqlite, 'e1', 'd-full', 'Иванов Иван Иванович');
    setAttr(sqlite, 'e1', 'd-role', 'Слесарь');
    await mirrorEmployeeReplicaFromEav(db, 'e1');
    const row = await getEmployeeRowReplica(db, 'e1');
    const attrs: Record<string, unknown> = {
      full_name: 'Старое ФИО',
      role: 'Старая должность',
      login: 'oper',
      system_role: 'employee',
      custom_code: 'x',
      middle_name: 'Лишнее',
    };
    overlayEmployeeAttributes(attrs, row!);
    expect(attrs).toEqual({
      full_name: 'Иванов Иван Иванович',
      role: 'Слесарь',
      login: 'oper',
      system_role: 'employee',
      custom_code: 'x',
    });
  });

  it('B6.1b-3c: без таблицы employees читатели отдают пусто (читатель падает на EAV)', async () => {
    const sqlite = new Database(':memory:');
    const db = drizzle(sqlite);
    expect(await listEmployeeRowsReplica(db)).toBeNull();
    expect(await getEmployeeRowReplica(db, 'e1')).toBeNull();
    expect(await getEmployeeRowsByIdsReplica(db, ['e1'])).toEqual([]);
  });
});
