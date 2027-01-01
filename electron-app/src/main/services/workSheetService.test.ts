import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';

import { DEFAULT_REPAIR_STAGE_TEMPLATES, parseRepairHistoryMeta, type WorkSheetType } from '@matricarmz/shared';

import { deleteWorkSheetRow, listWorkSheetRows, saveWorkSheetRow } from './workSheetService.js';
import { deleteRepairStageRow, saveRepairStageRow } from './repairStageService.js';

// Этапы работ (15.09.2026): строка = запись истории ремонта, id даёт клиент, правка бьёт в
// ту же строку. Узел «завершает ремонт» при ДОБАВЛЕНИИ отмечает этап «Обкатка» в едином
// списке датой строки (шаг 8 плана: наследник «Отремонтирован») — один раз; утиль и уже
// обкатанное не трогаются. Флаги карточки этот путь больше не пишет.

const here = dirname(fileURLToPath(import.meta.url));

const DDL = `
  CREATE TABLE entity_types (id text PRIMARY KEY, code text NOT NULL, name text NOT NULL,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE entities (id text PRIMARY KEY, type_id text NOT NULL,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE attribute_defs (id text PRIMARY KEY, entity_type_id text NOT NULL, code text NOT NULL,
    name text NOT NULL, data_type text NOT NULL, is_required integer NOT NULL DEFAULT 0,
    sort_order integer NOT NULL DEFAULT 0, meta_json text, created_at integer NOT NULL,
    updated_at integer NOT NULL, last_server_seq integer, deleted_at integer,
    sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE attribute_values (id text PRIMARY KEY, entity_id text NOT NULL, attribute_def_id text NOT NULL,
    value_json text, created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE operations (id text PRIMARY KEY, engine_entity_id text NOT NULL, operation_type text NOT NULL,
    status text NOT NULL, note text, performed_at integer, performed_by text, meta_json text, visit_id text,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE erp_engine_reclamations (id text PRIMARY KEY NOT NULL, engine_id text NOT NULL,
    queue_no integer NOT NULL, accepted_at integer, shipped_at integer, customer_reason text,
    actual_defect text, defect_nature text, act_number text, act_date integer, comment text,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  -- Реплики строгих словарей: карты имён договоров и контрагентов читают их всегда
  -- (engineService), поэтому фикстура повторяет DDL клиента (migrate.ts).
  CREATE TABLE erp_counterparties (id text PRIMARY KEY NOT NULL, name text NOT NULL,
    short_name text, inn text, kpp text, address text, email text, phone text, engine_kind text,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE erp_contracts (id text PRIMARY KEY NOT NULL, number text, internal_number text,
    goz_name text, goz_igk text, goz_separate_account_number text, goz_separate_account_bank text,
    goz_separate_account text, signed_at integer, due_at integer, customer_id text, comment text,
    sections_json text, execution_parts_json text, payments_json text,
    status text, engine_count_total integer, contract_amount_rub integer,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
`;

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(DDL);
  // Реплика номеров РМЗ: карточка/список читают её всегда — фикстура повторяет миграцию клиента.
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0037_engine_rmz_numbers_replica.sql'), 'utf8'));
  sqlite.prepare(`INSERT INTO entity_types (id,code,name,created_at,updated_at) VALUES (?,?,?,?,?)`).run('et-engine', 'engine', 'Двигатель', 1, 1);
  const codes = [
    'status_repaired',
    'status_scrap_confirmed',
    'engine_number',
    'engine_brand',
    'contract_id',
    'customer_id',
    'contract_section_number',
    'reclamation_flag',
  ];
  for (const [i, code] of codes.entries()) {
    sqlite
      .prepare(`INSERT INTO attribute_defs (id,entity_type_id,code,name,data_type,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`)
      .run(`def-${code}`, 'et-engine', code, code, code.endsWith('_date') ? 'date' : 'text', i, i);
  }
  sqlite.prepare(`INSERT INTO entities (id,type_id,created_at,updated_at) VALUES (?,?,?,?)`).run('eng-1', 'et-engine', 1, 1);
  sqlite
    .prepare(`INSERT INTO attribute_values (id,entity_id,attribute_def_id,value_json,created_at,updated_at) VALUES (?,?,?,?,?,?)`)
    .run('v-num', 'eng-1', 'def-engine_number', JSON.stringify('ДВ-1'), 1, 1);
  return { sqlite, db: drizzle(sqlite) as never };
}

function setFlag(sqlite: Database.Database, engineId: string, code: string, v: unknown) {
  sqlite
    .prepare(`INSERT INTO attribute_values (id,entity_id,attribute_def_id,value_json,created_at,updated_at) VALUES (?,?,?,?,?,?)`)
    .run(`v-${code}`, engineId, `def-${code}`, JSON.stringify(v), 1, 1);
}

const OBKATKA: SaveInputType = {
  id: 't-obk',
  code: 'obkatka',
  name: 'Обкатка',
  completesRepair: true,
  workshopId: null,
  columns: [{ code: 'hours', label: 'Часы', type: 'number' }],
};
const UKLADKA: SaveInputType = { id: 't-ukl', code: 'ukladka', name: 'Укладка', completesRepair: false, workshopId: 'W1', columns: [] };
type SaveInputType = Pick<WorkSheetType, 'id' | 'code' | 'name' | 'completesRepair' | 'columns' | 'workshopId'>;

const AT = Date.parse('2026-09-10T00:00:00');

/**
 * Договор с заказчиком и привязка к двигателю. Заказчик ДОГОВОРА важнее поля карточки —
 * это единое правило проекта (`resolveEngineCustomer`), и этап работ обязан его соблюдать,
 * иначе он назовёт заказчика иначе, чем список двигателей и отчёты.
 */
function seedContract(sqlite: any, opts: { number: string; section?: string; short: string; full: string }) {
  const attrDef = (id: string, typeId: string, code: string) =>
    sqlite
      .prepare(`INSERT INTO attribute_defs (id,entity_type_id,code,name,data_type,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`)
      .run(id, typeId, code, code, 'text', 1, 1);
  const value = (id: string, entityId: string, defId: string, v: unknown) =>
    sqlite
      .prepare(`INSERT INTO attribute_values (id,entity_id,attribute_def_id,value_json,created_at,updated_at) VALUES (?,?,?,?,?,?)`)
      .run(id, entityId, defId, JSON.stringify(v), 1, 1);

  sqlite.prepare(`INSERT INTO entity_types (id,code,name,created_at,updated_at) VALUES (?,?,?,?,?)`).run('et-contract', 'contract', 'Договор', 1, 1);
  sqlite.prepare(`INSERT INTO entity_types (id,code,name,created_at,updated_at) VALUES (?,?,?,?,?)`).run('et-customer', 'customer', 'Заказчик', 1, 1);
  attrDef('def-c-number', 'et-contract', 'number');
  attrDef('def-c-customer', 'et-contract', 'customer_id');
  attrDef('def-cu-name', 'et-customer', 'name');
  attrDef('def-cu-short', 'et-customer', 'short_name');
  sqlite.prepare(`INSERT INTO entities (id,type_id,created_at,updated_at) VALUES (?,?,?,?)`).run('con-1', 'et-contract', 1, 1);
  sqlite.prepare(`INSERT INTO entities (id,type_id,created_at,updated_at) VALUES (?,?,?,?)`).run('cus-1', 'et-customer', 1, 1);
  value('v-c-number', 'con-1', 'def-c-number', opts.number);
  value('v-c-customer', 'con-1', 'def-c-customer', 'cus-1');
  value('v-cu-name', 'cus-1', 'def-cu-name', opts.full);
  value('v-cu-short', 'cus-1', 'def-cu-short', opts.short);
  value('v-eng-contract', 'eng-1', 'def-contract_id', 'con-1');
  if (opts.section) value('v-eng-section', 'eng-1', 'def-contract_section_number', opts.section);
}

describe('строка этапа работ', () => {
  it('признак рекламации приезжает из очереди рекламаций в строку', async () => {
    const { sqlite, db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    let listed = await listWorkSheetRows(db);
    expect(listed.rows[0]?.engineIsReclamation).toBe(false);
    // Признак берётся из очереди заездов (источник правды), а не из EAV-зеркала:
    // зеркало поддерживалось только при сохранении карточки, и в ведомостях
    // рекламационных двигателей не было.
    sqlite
      .prepare(
        `INSERT INTO erp_engine_reclamations (id, engine_id, queue_no, accepted_at, created_at, updated_at) VALUES (?,?,?,?,?,?)`,
      )
      .run('rec-1', 'eng-1', 1, AT, 1, 1);
    listed = await listWorkSheetRows(db);
    expect(listed.rows[0]?.engineIsReclamation).toBe(true);
  });

  it('ложится записью истории с полями узла и датой строки', async () => {
    const { sqlite, db } = makeDb();
    const r = await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    expect(r).toMatchObject({ ok: true, created: true, repair: null });
    const op = sqlite.prepare(`SELECT * FROM operations WHERE id = 'row-1'`).get() as any;
    expect(op.operation_type).toBe('repair_history_entry');
    expect(op.sync_status).toBe('pending');
    const meta = parseRepairHistoryMeta(op.meta_json)!;
    expect(meta.entryType).toBe('sheet');
    expect(meta.sheet?.typeCode).toBe('ukladka');
    expect(meta.at).toBe(AT);
    expect(meta.workshopId).toBe('W1');
  });

  it('двигатель без документного номера называется номером карточки (РМЗ)', async () => {
    const { sqlite, db } = makeDb();
    // Документного номера у карточки нет — так выглядит двигатель, пришедший без документов.
    sqlite.prepare(`DELETE FROM attribute_values WHERE id = 'v-num'`).run();
    setFlag(sqlite, 'eng-1', 'engine_brand', 'ЯМЗ');
    sqlite
      .prepare(`INSERT INTO erp_engine_numbers (id,seq,status,created_at,updated_at) VALUES (?,?,?,?,?)`)
      .run('eng-1', 451, 'active', 1, 1);
    await saveWorkSheetRow(db, { id: 'row-rmz', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    const listed = await listWorkSheetRows(db);
    expect(listed.rows[0]?.engineNumber).toBe('RMZ451');
  });

  it('повторное сохранение с тем же id — правка, не дубль', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: '4' } }, 'ivanov');
    const r = await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: '6' } }, 'ivanov');
    expect(r).toMatchObject({ ok: true, created: false });
    const { rows } = await listWorkSheetRows(db);
    expect(rows.filter((x) => x.origin === 'sheet' && x.typeCode === 'obkatka')).toHaveLength(1);
    expect(rows.find((x) => x.id === 'row-1')?.fields).toEqual([{ code: 'hours', label: 'Часы', type: 'number', value: 6 }]);
    expect(rows.find((x) => x.id === 'row-1')?.engineNumber).toBe('ДВ-1');
  });

  it('обкатка отмечает «Обкатку» в едином списке датой строки — один раз, флаги не пишутся', async () => {
    const { sqlite, db } = makeDb();
    const r = await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: 4 } }, 'ivanov');
    expect(r).toMatchObject({ ok: true, repair: { applied: true } });
    const stageRowId = (r as { repair: { stageRowId: string } }).repair.stageRowId;
    expect(typeof stageRowId).toBe('string');
    const marked = sqlite.prepare(`SELECT meta_json FROM operations WHERE id = ?`).get(stageRowId) as { meta_json: string };
    const meta = parseRepairHistoryMeta(marked.meta_json)!;
    expect(meta.entryType).toBe('stage');
    expect(meta.stage?.code).toBe('obkatka');
    expect(meta.at).toBe(AT);
    expect(sqlite.prepare(`SELECT count(*) AS n FROM attribute_values WHERE entity_id = 'eng-1'`).get()).toMatchObject({ n: 1 });

    // Правка строки и вторая обкатка отметку не двигают: дата ремонта — первая обкатка.
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT + 1000, values: { hours: 5 } }, 'ivanov');
    const second = await saveWorkSheetRow(db, { id: 'row-2', engineId: 'eng-1', type: OBKATKA, atMs: AT + 86_400_000, values: { hours: 2 } }, 'ivanov');
    expect(second).toMatchObject({ ok: true, repair: { applied: false, reason: 'already-repaired' } });
    const kept = sqlite.prepare(`SELECT meta_json FROM operations WHERE id = ?`).get(stageRowId) as { meta_json: string };
    expect(parseRepairHistoryMeta(kept.meta_json)!.at).toBe(AT);
    expect((sqlite.prepare(`SELECT count(*) AS n FROM operations`).get() as { n: number }).n).toBe(3);
  });

  // Откат честен только со следом: строка запоминает id авто-отметки сама.
  it('удаление строки обкатки с подтверждением гасит авто-отметку «Обкатка»', async () => {
    const { sqlite, db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: 4 } }, 'ivanov');
    const listed = await listWorkSheetRows(db);
    expect(listed.rows.find((r) => r.id === 'row-1')?.repairStageRowId, 'строка знает, что ей есть что откатывать').toEqual(expect.any(String));

    const r = await deleteWorkSheetRow(db, 'row-1', { rollbackRepair: true });
    expect(r).toMatchObject({ ok: true, repairRolledBack: true });
    const live = sqlite.prepare(`SELECT count(*) AS n FROM operations WHERE deleted_at IS NULL`).get() as { n: number };
    expect(live.n, 'авто-отметка гаснет вместе со строкой').toBe(0);
  });

  // Правка пересобирает meta целиком: без явного переноса следа он молча пропадал, и удаление
  // ПОСЛЕ правки уже нечего было откатывать. Поймано живым смоуком, не юнит-тестом.
  it('след переживает правку строки — откат после правки всё ещё возможен', async () => {
    const { sqlite, db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: 4 } }, 'ivanov');
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: 6 } }, 'ivanov');
    const { rows } = await listWorkSheetRows(db);
    expect(rows.find((r) => r.id === 'row-1')?.repairStageRowId, 'после правки строка всё ещё знает свой след').toEqual(expect.any(String));

    const r = await deleteWorkSheetRow(db, 'row-1', { rollbackRepair: true });
    expect(r).toMatchObject({ ok: true, repairRolledBack: true });
    expect(sqlite.prepare(`SELECT count(*) AS n FROM operations WHERE deleted_at IS NULL`).get()).toMatchObject({ n: 0 });
  });

  it('без подтверждения удаляется только строка — отметка остаётся решением оператора', async () => {
    const { sqlite, db } = makeDb();
    const r = await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: 4 } }, 'ivanov');
    const stageRowId = (r as { repair: { stageRowId: string } }).repair.stageRowId;
    const del = await deleteWorkSheetRow(db, 'row-1', { rollbackRepair: false });
    expect(del).toMatchObject({ ok: true, repairRolledBack: false });
    expect(sqlite.prepare(`SELECT deleted_at FROM operations WHERE id = ?`).get(stageRowId)).toMatchObject({ deleted_at: null });
  });

  it('отметку после строки правили в другом месте — откат её не затирает', async () => {
    const { sqlite, db } = makeDb();
    const r = await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: 4 } }, 'ivanov');
    const stageRowId = (r as { repair: { stageRowId: string } }).repair.stageRowId;
    // Оператор передвинул авто-отметку на день позже — теперь это его решение, не строки.
    const moved = parseRepairHistoryMeta((sqlite.prepare(`SELECT meta_json FROM operations WHERE id = ?`).get(stageRowId) as { meta_json: string }).meta_json)!;
    sqlite.prepare(`UPDATE operations SET meta_json = ? WHERE id = ?`).run(JSON.stringify({ ...moved, at: AT + 86_400_000 }), stageRowId);

    const del = await deleteWorkSheetRow(db, 'row-1', { rollbackRepair: true });
    expect(del).toMatchObject({ ok: true, repairRolledBack: false, reason: 'changed-elsewhere' });
    expect(sqlite.prepare(`SELECT deleted_at FROM operations WHERE id = ?`).get(stageRowId), 'чужое значение не тронуто').toMatchObject({ deleted_at: null });
  });

  it('строка, которая этап не отмечала, следа не несёт и откатывать ей нечего', async () => {
    const { sqlite, db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: 4 } }, 'ivanov');
    const second = await saveWorkSheetRow(db, { id: 'row-2', engineId: 'eng-1', type: OBKATKA, atMs: AT + 86_400_000, values: { hours: 2 } }, 'ivanov');
    expect(second).toMatchObject({ repair: { applied: false, reason: 'already-repaired' } });
    const { rows } = await listWorkSheetRows(db);
    expect(rows.find((x) => x.id === 'row-2')?.repairStageRowId).toBeNull();

    const r = await deleteWorkSheetRow(db, 'row-2', { rollbackRepair: true });
    expect(r).toMatchObject({ ok: true, repairRolledBack: false });
    expect(sqlite.prepare(`SELECT count(*) AS n FROM operations WHERE deleted_at IS NULL`).get(), 'чужая «Обкатка» цела').toMatchObject({ n: 2 });
  });

  it('замороженный флаг «Отремонтирован» тоже держит пропуск — история не врёт', async () => {
    const { sqlite, db } = makeDb();
    setFlag(sqlite, 'eng-1', 'status_repaired', true);
    const r = await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: 4 } }, 'ivanov');
    expect(r).toMatchObject({ ok: true, repair: { applied: false, reason: 'already-repaired' } });
    expect(sqlite.prepare(`SELECT count(*) AS n FROM operations`).get()).toMatchObject({ n: 1 });
  });

  it('утильный двигатель обкаткой не «ремонтируется»', async () => {
    const { sqlite, db } = makeDb();
    sqlite
      .prepare(`INSERT INTO attribute_values (id,entity_id,attribute_def_id,value_json,created_at,updated_at) VALUES (?,?,?,?,?,?)`)
      .run('v-scrap', 'eng-1', 'def-status_scrap_confirmed', 'true', 1, 1);
    const r = await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: {} }, 'ivanov');
    expect(r).toMatchObject({ ok: true, repair: { applied: false, reason: 'scrap-engine' } });
    expect(sqlite.prepare(`SELECT count(*) AS n FROM operations`).get()).toMatchObject({ n: 1 });
  });

  it('обязательная колонка без значения не даёт сохранить', async () => {
    const { db } = makeDb();
    const type: SaveInputType = { ...UKLADKA, columns: [{ code: 'master', label: 'Мастер', type: 'text', required: true }] };
    const r = await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type, atMs: AT, values: {} }, 'ivanov');
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toContain('Мастер');
  });

  it('ручную запись истории через этап работ не переписать и не удалить', async () => {
    const { sqlite, db } = makeDb();
    sqlite
      .prepare(`INSERT INTO operations (id,engine_entity_id,operation_type,status,meta_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`)
      .run('manual-1', 'eng-1', 'repair_history_entry', 'done', JSON.stringify({ kind: 'repair_history', action: 'Своё' }), 1, 1);
    const r = await saveWorkSheetRow(db, { id: 'manual-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    expect(r.ok).toBe(false);
    expect((await deleteWorkSheetRow(db, 'manual-1')).ok).toBe(false);
  });

  // Строку заводят задним числом: запись, сделанную вчера о событии двухлетней давности,
  // «за последний год» показывать нельзя — иначе кнопка обещает одно, а показывает другое.
  it('окно «за год» считается по дате строки, а не по времени правки', async () => {
    const { db } = makeDb();
    const year = 365 * 24 * 60 * 60 * 1000;
    const now = AT;
    await saveWorkSheetRow(db, { id: 'row-old', engineId: 'eng-1', type: UKLADKA, atMs: now - 2 * year, values: {} }, 'ivanov');
    await saveWorkSheetRow(db, { id: 'row-new', engineId: 'eng-1', type: UKLADKA, atMs: now - 10 * 60 * 1000, values: {} }, 'ivanov');

    const windowed = await listWorkSheetRows(db, { sinceMs: now - year });
    expect(windowed.rows.map((r) => r.id)).toEqual(['row-new']);
    expect(windowed.truncated).toBe(false);

    // Обе строки правились только что — по времени правки в окно попали бы обе.
    expect((await listWorkSheetRows(db)).rows.map((r) => r.id).sort()).toEqual(['row-new', 'row-old']);
  });

  it('в строке — заказчик кратким именем и короткий номер договора из карточки двигателя', async () => {
    const { sqlite, db } = makeDb();
    seedContract(sqlite, {
      number: '2325187913551442245231239/27/ГОЗ-24',
      short: 'АО «Ромашка»',
      full: 'Акционерное общество «Ромашка»',
    });
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');

    const { rows } = await listWorkSheetRows(db);
    expect(rows[0]?.customerName, 'в строке — краткое имя').toBe('АО «Ромашка»');
    expect(rows[0]?.customerFullName, 'полное остаётся для подсказки').toBe('Акционерное общество «Ромашка»');
    expect(rows[0]?.contractNumber).toBe('2325187913551442245231239/27/ГОЗ-24');
    expect(rows[0]?.contractShortLabel, 'три последние цифры части до «/»').toBe('*239');
  });

  it('раздел договора попадает в короткую метку', async () => {
    const { sqlite, db } = makeDb();
    seedContract(sqlite, { number: '239/27', section: 'ДС 2', short: 'АО «Р»', full: 'АО «Р»' });
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    expect((await listWorkSheetRows(db)).rows[0]?.contractShortLabel).toBe('*239 / ДС 2');
  });

  it('двигатель без договора — пустые реквизиты, а не прочерк-заглушка', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    const { rows } = await listWorkSheetRows(db);
    expect(rows[0]?.customerName).toBe('');
    expect(rows[0]?.contractShortLabel).toBe('');
  });

  it('имя цеха читается снимком из самой строки — без справочника', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(
      db,
      { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, workshopId: 'W1', workshopName: 'Цех № 4', values: {} },
      'ivanov',
    );
    const { rows } = await listWorkSheetRows(db);
    expect(rows[0]?.workshopId).toBe('W1');
    expect(rows[0]?.workshopName).toBe('Цех № 4');
  });

  it('правка без имени не роняет снимок того же цеха; смена цеха без имени — роняет', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(
      db,
      { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, workshopId: 'W9', workshopName: 'Цех № 9', values: {} },
      'ivanov',
    );
    // Правка примечания тем же цехом, имя не прислали — снимок цел.
    await saveWorkSheetRow(
      db,
      { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, workshopId: 'W9', note: 'уточнили', values: {} },
      'petrov',
    );
    let rows = (await listWorkSheetRows(db)).rows;
    expect(rows[0]?.workshopId).toBe('W9');
    expect(rows[0]?.workshopName).toBe('Цех № 9');
    // Смена цеха без имени — чужой снимок стёрт, а не приклеен к новому цеху.
    await saveWorkSheetRow(
      db,
      { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, workshopId: 'W8', values: {} },
      'petrov',
    );
    rows = (await listWorkSheetRows(db)).rows;
    expect(rows[0]?.workshopId).toBe('W8');
    expect(rows[0]?.workshopName).toBe('');
  });

  it('удаление — мягкое, строка уходит из списка', async () => {
    const { sqlite, db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    expect((await deleteWorkSheetRow(db, 'row-1')).ok).toBe(true);
    expect((await listWorkSheetRows(db)).rows).toHaveLength(0);
    expect((sqlite.prepare(`SELECT deleted_at FROM operations WHERE id = 'row-1'`).get() as any).deleted_at).toBeTruthy();
  });
});

/**
 * Шаблонные этапы из карточек двигателей в списке (владелец 01.10.2026): этап,
 * отмеченный в карточке, виден и в общем списке — своей карточки у него нет,
 * открывается он из карточки двигателя, а не отсюда.
 */
describe('шаблонный этап из карточки в списке', () => {
  it('этап виден как stage без полей, строка этапа работ — как sheet', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    const s = await saveRepairStageRow(
      db,
      { id: 'st-1', engineId: 'eng-1', code: 'sborka', atMs: AT },
      'petrov',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(s.ok).toBe(true);
    const { rows } = await listWorkSheetRows(db);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === 'st-1')).toMatchObject({
      origin: 'stage',
      typeCode: 'sborka',
      typeName: 'Сборка',
      fields: [],
      engineNumber: 'ДВ-1',
    });
    expect(rows.find((r) => r.id === 'row-1')).toMatchObject({ origin: 'sheet' });
  });

  it('погашенный этап из списка уходит', async () => {
    const { db } = makeDb();
    const s = await saveRepairStageRow(
      db,
      { id: 'st-1', engineId: 'eng-1', code: 'sborka', atMs: AT },
      'petrov',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(s.ok).toBe(true);
    expect((await listWorkSheetRows(db)).rows).toHaveLength(1);
    expect((await deleteRepairStageRow(db, 'st-1')).ok).toBe(true);
    expect((await listWorkSheetRows(db)).rows).toHaveLength(0);
  });
});

/**
 * Гейт дублей (просьба владельца 18.09.2026). Оператор дважды нажал «Добавить» — в списке два
 * одинаковых этапа. Гейт не запрещает: двигатель реально возвращается на тот же этап, и запрет
 * оператор обошёл бы сдвигом даты. Он ОТКАЗЫВАЕТ записи и возвращает описание совпавших строк,
 * а решение принимает человек в интерфейсе.
 */
describe('гейт дублей этапов работ', () => {
  it('вторую одинаковую строку не пишет и называет совпавшую', async () => {
    const { sqlite, db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');

    const r = await saveWorkSheetRow(db, { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'petrov');

    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('гейт пропустил дубль');
    expect(r.duplicate?.refs).toHaveLength(1);
    expect(r.duplicate?.refs[0]?.id).toBe('row-1');
    expect(r.duplicate?.nextPass).toBe(2);
    // Главное: отказ — это НЕ запись. Иначе гейт лишь переименовывал бы дубль.
    expect(sqlite.prepare(`SELECT COUNT(*) c FROM operations`).get()).toMatchObject({ c: 1 });
  });

  it('с подтверждением оператора пишет строку и помечает её проходом № 2', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');

    const r = await saveWorkSheetRow(db, { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, repeatPass: 2, values: {} }, 'petrov');

    expect(r).toMatchObject({ ok: true, created: true });
    const { rows } = await listWorkSheetRows(db);
    expect(rows.map((x) => x.repeatPass).sort()).toEqual([1, 2]);
  });

  it('третья строка того же дня получает проход № 3, а не № 2', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    await saveWorkSheetRow(db, { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, repeatPass: 2, values: {} }, 'petrov');

    const r = await saveWorkSheetRow(db, { id: 'row-3', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'petrov');

    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('гейт пропустил дубль');
    expect(r.duplicate?.refs).toHaveLength(2);
    expect(r.duplicate?.nextPass).toBe(3);
  });

  it('правка своей же строки дублем не считается', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');

    const r = await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, note: 'уточнил', values: {} }, 'ivanov');

    expect(r).toMatchObject({ ok: true, created: false });
  });

  it('правка помеченного возврата не переспрашивает и не разжалует его в первый проход', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    await saveWorkSheetRow(db, { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, repeatPass: 2, values: {} }, 'petrov');

    // Правка БЕЗ repeatPass — интерфейс его не шлёт, вопрос уже был задан один раз.
    const r = await saveWorkSheetRow(db, { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, note: 'уточнил', values: {} }, 'petrov');

    expect(r).toMatchObject({ ok: true, created: false });
    const { rows } = await listWorkSheetRows(db);
    expect(rows.find((x) => x.id === 'row-2')?.repeatPass).toBe(2);
  });

  it('галочка «Возврат» пишет флаг и причину, номер прохода считает main', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');

    const r = await saveWorkSheetRow(
      db,
      { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, repeat: true, repeatReason: 'ОТК вернул', values: {} },
      'petrov',
    );

    expect(r).toMatchObject({ ok: true, created: true });
    const { rows } = await listWorkSheetRows(db);
    expect(rows.find((x) => x.id === 'row-2')).toMatchObject({ repeatPass: 2, repeatReason: 'ОТК вернул' });
  });

  it('снятая галочка возврата сдвигает нумерацию следующих проходов', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    await saveWorkSheetRow(db, { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, repeat: true, values: {} }, 'petrov');
    await saveWorkSheetRow(db, { id: 'row-3', engineId: 'eng-1', type: UKLADKA, atMs: AT, repeat: true, values: {} }, 'petrov');

    let rows = (await listWorkSheetRows(db)).rows;
    expect(rows.find((x) => x.id === 'row-3')?.repeatPass).toBe(3);

    const r = await saveWorkSheetRow(
      db,
      { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, repeat: false, values: {} },
      'petrov',
    );

    expect(r).toMatchObject({ ok: true });
    rows = (await listWorkSheetRows(db)).rows;
    expect(rows.find((x) => x.id === 'row-2')).toMatchObject({ repeatPass: 1, repeatReason: '' });
    expect(rows.find((x) => x.id === 'row-3')).toMatchObject({ repeatPass: 2, repeatReason: '' });
  });

  it('правка причины возврата без повторного номера сохраняет флаг', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    await saveWorkSheetRow(
      db,
      { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, repeat: true, repeatReason: 'ОТК вернул', values: {} },
      'petrov',
    );

    await saveWorkSheetRow(
      db,
      { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, repeatReason: 'Заменили сальник', values: {} },
      'petrov',
    );

    const { rows } = await listWorkSheetRows(db);
    expect(rows.find((x) => x.id === 'row-2')).toMatchObject({ repeatPass: 2, repeatReason: 'Заменили сальник' });
  });

  it('другой день и другой вид работ гейт не трогает', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');

    const otherDay = await saveWorkSheetRow(
      db,
      { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: Date.parse('2026-09-11T00:00:00'), values: {} },
      'ivanov',
    );
    const otherType = await saveWorkSheetRow(db, { id: 'row-3', engineId: 'eng-1', type: OBKATKA, atMs: AT, values: { hours: 1 } }, 'ivanov');

    expect(otherDay).toMatchObject({ ok: true, created: true });
    expect(otherType).toMatchObject({ ok: true, created: true });
  });

  it('удалённая строка дублем быть перестаёт', async () => {
    const { db } = makeDb();
    await saveWorkSheetRow(db, { id: 'row-1', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');
    expect((await deleteWorkSheetRow(db, 'row-1')).ok).toBe(true);

    const r = await saveWorkSheetRow(db, { id: 'row-2', engineId: 'eng-1', type: UKLADKA, atMs: AT, values: {} }, 'ivanov');

    expect(r).toMatchObject({ ok: true, created: true });
  });
});

describe('этапы из акта (унификация актов, 10.10.2026)', () => {
  const dateAnswer = (ms: number) => ({ kind: 'date', value: ms });
  function seedAct(sqlite: any, id: string, answers: Record<string, unknown>) {
    sqlite
      .prepare(
        `INSERT INTO operations (id,engine_entity_id,operation_type,status,performed_at,performed_by,meta_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        'eng-1',
        'engine_inventory',
        'done',
        AT,
        'ivanov',
        JSON.stringify({ kind: 'repair_checklist', answers }),
        AT,
        AT,
      );
  }

  it('даты акта дают строки origin act без записи', async () => {
    const { sqlite, db } = makeDb();
    seedAct(sqlite, 'act-1', { defect_start_date: dateAnswer(AT) });
    const { rows } = await listWorkSheetRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'act:eng-1:disassembly_defect',
      engineId: 'eng-1',
      typeCode: 'disassembly_defect',
      origin: 'act',
      note: 'Из акта',
      repairStageRowId: null,
      repeatPass: 1,
    });
    expect(rows[0]?.engineStageCodes).toContain('disassembly_defect');
  });

  it('хранимая строка того же кода в тот же день скрывается', async () => {
    const { sqlite, db } = makeDb();
    seedAct(sqlite, 'act-1', { defect_start_date: dateAnswer(AT) });
    const saved = await saveRepairStageRow(
      db,
      { id: 'st-1', engineId: 'eng-1', code: 'disassembly_defect', atMs: AT },
      'ivanov',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(saved.ok).toBe(true);
    const { rows } = await listWorkSheetRows(db);
    expect(rows.map((r) => r.id)).toEqual(['act:eng-1:disassembly_defect']);
  });

  it('хранимая строка другим днём остаётся рядом', async () => {
    const { sqlite, db } = makeDb();
    seedAct(sqlite, 'act-1', { defect_start_date: dateAnswer(AT) });
    const saved = await saveRepairStageRow(
      db,
      { id: 'st-1', engineId: 'eng-1', code: 'disassembly_defect', atMs: AT - 86_400_000 },
      'ivanov',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(saved.ok).toBe(true);
    const { rows } = await listWorkSheetRows(db);
    expect(rows.map((r) => r.id).sort()).toEqual(['act:eng-1:disassembly_defect', 'st-1']);
  });

  it('фильтр по виду работ скрывает выведенные, как хранимые stage', async () => {
    const { sqlite, db } = makeDb();
    seedAct(sqlite, 'act-1', { defect_start_date: dateAnswer(AT) });
    const { rows } = await listWorkSheetRows(db, { typeCode: 'ukladka' });
    expect(rows).toHaveLength(0);
  });
});
