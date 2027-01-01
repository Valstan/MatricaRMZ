import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';

import { listRepairStageRows } from './repairStageService.js';
import { saveEngineCardGated } from './engineCardWrite.js';

/**
 * Карточка двигателя и этапы ремонта (промты КАРМАНА #133/#136).
 *
 * Проверяем два обещания оператору:
 *  - дата карточки создаёт этап, который помнит свой источник;
 *  - отказ по правам на запись этапа ВИДЕН (предупреждение), а не проглочен молча.
 */

const here = dirname(fileURLToPath(import.meta.url));

const EAV_DDL = `
  CREATE TABLE entity_types (id text PRIMARY KEY NOT NULL, code text NOT NULL, name text NOT NULL,
    created_at integer NOT NULL, updated_at integer NOT NULL,
    last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE entities (id text PRIMARY KEY NOT NULL, type_id text NOT NULL,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE attribute_defs (id text PRIMARY KEY NOT NULL, entity_type_id text NOT NULL, code text NOT NULL,
    name text NOT NULL, data_type text NOT NULL, is_required integer NOT NULL DEFAULT 0, sort_order integer NOT NULL DEFAULT 0,
    meta_json text, created_at integer NOT NULL, updated_at integer NOT NULL,
    last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE attribute_values (id text PRIMARY KEY NOT NULL, entity_id text NOT NULL, attribute_def_id text NOT NULL,
    value_json text, created_at integer NOT NULL, updated_at integer NOT NULL,
    last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE operations (id text PRIMARY KEY, engine_entity_id text NOT NULL, operation_type text NOT NULL,
    status text NOT NULL, note text, performed_at integer, performed_by text, meta_json text, visit_id text,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
`;

const DAY1 = Date.UTC(2026, 8, 28, 9, 0, 0);
const SHIP_DATE = Date.UTC(2026, 9, 15, 0, 0, 0);

function makeDb() {
  const sqlite = new Database(':memory:');
  // Настоящая миграция реплики карточки — опечатка в файле обязана ронять тест.
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0032_erp_engine_cards_replica.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0044_product_card_columns.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0045_product_card_name.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0047_engine_card_attachments_replica.sql'), 'utf8'));
  sqlite.exec(EAV_DDL);
  sqlite.exec(`INSERT INTO entity_types (id, code, name, created_at, updated_at) VALUES ('t-engine', 'engine', 'Engine', 1, 1);`);
  sqlite.exec(`INSERT INTO entities (id, type_id, created_at, updated_at) VALUES ('e-1', 't-engine', 1, 1);`);
  // Номер двигателя в EAV: гейт дублей читает именно его (зеркало карточек).
  sqlite.exec(
    `INSERT INTO attribute_defs (id, entity_type_id, code, name, data_type, created_at, updated_at) VALUES ('def-number', 't-engine', 'engine_number', 'Номер двигателя', 'text', 1, 1);`,
  );
  return { sqlite, db: drizzle(sqlite) as never };
}

/** Номер двигателя в EAV (зеркало карточек) — его читает гейт дублей. */
function setEngineNumber(sqlite: Database.Database, entityId: string, number: string): void {
  sqlite
    .prepare(
      `INSERT INTO entities (id, type_id, created_at, updated_at) VALUES (?, 't-engine', 1, 1)
       ON CONFLICT(id) DO NOTHING`,
    )
    .run(entityId);
  sqlite
    .prepare(
      `INSERT INTO attribute_values (id, entity_id, attribute_def_id, value_json, created_at, updated_at)
       VALUES (?, ?, 'def-number', ?, 1, 1)`,
    )
    .run(`av-${entityId}`, entityId, JSON.stringify(number));
}

describe('карточка двигателя и этапы ремонта', () => {
  it('дата в карточке создаёт этап, который помнит источник', async () => {
    const { sqlite, db } = makeDb();
    sqlite
      .prepare(`INSERT INTO erp_engine_cards (id, arrival_date, created_at, updated_at) VALUES (?,?,?,?)`)
      .run('e-1', DAY1, 10, 20);

    const res = await saveEngineCardGated({ db, actor: 'tester', canWriteStageRow: true }, 'e-1', {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.warnings ?? []).toEqual([]);

    const stages = await listRepairStageRows(db, 'e-1');
    const arrival = stages.find((r) => r.code === 'arrival');
    expect(arrival?.at).toBe(DAY1);
    expect(arrival?.source).toEqual({ kind: 'card_date', attr: 'arrival_date' });
    sqlite.close();
  });

  it('дата отгрузки поднимает этап «Отгрузка двигателя заказчику» — так и должно быть', async () => {
    const { sqlite, db } = makeDb();
    sqlite.prepare(`INSERT INTO erp_engine_cards (id, created_at, updated_at) VALUES (?,?,?)`).run('e-1', 10, 20);

    // Решение владельца 11.12.2026: запись даты отгрузки САМА поднимает этап
    // отгрузки. Это ожидаемое поведение, и тест его держит: правка флага
    // «отгружен заказчику» его не должна сломать.
    const res = await saveEngineCardGated(
      { db, actor: 'tester', canWriteStageRow: true },
      'e-1',
      { status_customer_sent_date: SHIP_DATE, status_customer_sent: true },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.warnings ?? []).toEqual([]);

    const stages = await listRepairStageRows(db, 'e-1');
    const shipped = stages.find((r) => r.code === 'shipped');
    expect(shipped?.at).toBe(SHIP_DATE);
    expect(shipped?.source).toEqual({ kind: 'card_date', attr: 'status_customer_sent_date' });

    // И флаг на месте: дата отгрузки и флаг «отгружен заказчику» — одно целое.
    const row = sqlite
      .prepare(
        `SELECT status_customer_sent AS s, status_customer_sent_date AS d FROM erp_engine_cards WHERE id='e-1'`,
      )
      .get() as { s: number; d: number };
    expect(Number(row.s)).toBe(1);
    expect(Number(row.d)).toBe(SHIP_DATE);
    sqlite.close();
  });

  it('нет права на запись этапов — предупреждение видно, дата сохранена', async () => {
    const { sqlite, db } = makeDb();
    sqlite
      .prepare(`INSERT INTO erp_engine_cards (id, arrival_date, created_at, updated_at) VALUES (?,?,?,?)`)
      .run('e-1', DAY1, 10, 20);

    const res = await saveEngineCardGated({ db, actor: 'tester', canWriteStageRow: false }, 'e-1', {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Отказ по правам раньше проглатывался молча: дата сохранилась, этап не появился,
    // и оператор об этом не узнавал.
    expect((res.warnings ?? []).join(' ')).toContain('Нет права на запись этапов');
    const stages = await listRepairStageRows(db, 'e-1');
    expect(stages.find((r) => r.code === 'arrival')).toBeUndefined();
    sqlite.close();
  });

  it('без дат в карточке и без права — предупреждения нет (этап и не нужен был)', async () => {
    const { sqlite, db } = makeDb();
    sqlite.prepare(`INSERT INTO erp_engine_cards (id, created_at, updated_at) VALUES (?,?,?)`).run('e-1', 10, 20);

    const res = await saveEngineCardGated({ db, actor: 'tester', canWriteStageRow: false }, 'e-1', {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.warnings ?? []).toEqual([]);
    sqlite.close();
  });
});

// Гейт номера и ЗАЕЗДЫ (заказ владельца 17.12.2026): двигатель вернулся на
// завод, и карточка прошлого заезда — не дубль номера, а другая карточка
// того же номера. Пропускается такой случай только по явному указанию
// соседнего заезда (и только если он правда другой).
describe('карточка другого заезда того же номера', () => {
  const CURRENT_ARRIVAL = Date.UTC(2026, 2, 1);
  const PREVIOUS_ARRIVAL = Date.UTC(2024, 4, 1);

  function withCurrentVisit(sqlite: Database.Database) {
    sqlite
      .prepare(
        `INSERT INTO erp_engine_cards (id, engine_number, arrival_date, created_at, updated_at) VALUES (?,?,?,?,?)`,
      )
      .run('e-1', 'Э06АТ0889', CURRENT_ARRIVAL, 10, 20);
    setEngineNumber(sqlite, 'e-1', 'Э06АТ0889');
  }

  it('с явным указанием соседнего заезда — карточка заводится', async () => {
    const { sqlite, db } = makeDb();
    withCurrentVisit(sqlite);

    const res = await saveEngineCardGated(
      { db, actor: 'tester', canWriteStageRow: true },
      'e-2',
      { engine_number: 'Э06АТ0889', engine_kind: 'military', arrival_date: PREVIOUS_ARRIVAL },
      { otherVisitOf: 'e-1' },
    );
    expect(res.ok).toBe(true);
    const row = sqlite
      .prepare(`SELECT engine_number AS n, arrival_date AS d FROM erp_engine_cards WHERE id='e-2'`)
      .get() as { n: string; d: number };
    expect(row.n).toBe('Э06АТ0889');
    expect(row.d).toBe(PREVIOUS_ARRIVAL);
    sqlite.close();
  });

  it('без указания соседнего заезда — дубль номера: гейт закрыт', async () => {
    const { sqlite, db } = makeDb();
    withCurrentVisit(sqlite);

    const res = await saveEngineCardGated(
      { db, actor: 'tester', canWriteStageRow: true },
      'e-2',
      { engine_number: 'Э06АТ0889', engine_kind: 'military', arrival_date: PREVIOUS_ARRIVAL },
    );
    expect(res.ok).toBe(false);
    sqlite.close();
  });

  it('указание на карточку ДРУГОГО номера — гейт закрыт', async () => {
    const { sqlite, db } = makeDb();
    withCurrentVisit(sqlite);
    sqlite
      .prepare(
        `INSERT INTO erp_engine_cards (id, engine_number, arrival_date, created_at, updated_at) VALUES (?,?,?,?,?)`,
      )
      .run('e-3', 'Э99АТ7777', PREVIOUS_ARRIVAL, 10, 20);
    setEngineNumber(sqlite, 'e-3', 'Э99АТ7777');

    const res = await saveEngineCardGated(
      { db, actor: 'tester', canWriteStageRow: true },
      'e-2',
      { engine_number: 'Э06АТ0889', engine_kind: 'military', arrival_date: PREVIOUS_ARRIVAL },
      { otherVisitOf: 'e-3' },
    );
    expect(res.ok).toBe(false);
    sqlite.close();
  });

  it('дубль номера без явного указания — отказ с понятным текстом', async () => {
    const { sqlite, db } = makeDb();
    withCurrentVisit(sqlite);

    const res = await saveEngineCardGated(
      { db, actor: 'tester', canWriteStageRow: true },
      'e-2',
      { engine_number: 'Э06АТ0889', engine_kind: 'military', arrival_date: PREVIOUS_ARRIVAL },
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('уже существует');
    sqlite.close();
  });
});

describe('наименование продукции при записи карточки', () => {
  it('массовый ввод без product_name: марка заполняет пустое наименование', async () => {
    const { sqlite, db } = makeDb();
    sqlite
      .prepare(
        `INSERT INTO erp_engine_cards (id, engine_brand, product_type, created_at, updated_at) VALUES (?,?,?,?,?)`,
      )
      .run('p-1', 'В-84 АМС', 'product', 10, 20);

    const res = await saveEngineCardGated(
      { db, actor: 'tester', canWriteStageRow: true },
      'p-1',
      { engine_brand: 'В-84 АМС' },
    );
    expect(res.ok).toBe(true);
    const row = sqlite.prepare(`SELECT product_name FROM erp_engine_cards WHERE id='p-1'`).get() as {
      product_name: string | null;
    };
    expect(row.product_name).toBe('В-84 АМС');
    sqlite.close();
  });

  it('заполненное наименование не перетирается маркой', async () => {
    const { sqlite, db } = makeDb();
    sqlite
      .prepare(
        `INSERT INTO erp_engine_cards (id, engine_brand, product_type, product_name, created_at, updated_at) VALUES (?,?,?,?,?,?)`,
      )
      .run('p-2', 'В-59 УМС', 'product', 'Редуктор РМ-1', 10, 20);

    const res = await saveEngineCardGated(
      { db, actor: 'tester', canWriteStageRow: true },
      'p-2',
      { engine_brand: 'В-59 УМС' },
    );
    expect(res.ok).toBe(true);
    const row = sqlite.prepare(`SELECT product_name FROM erp_engine_cards WHERE id='p-2'`).get() as {
      product_name: string | null;
    };
    expect(row.product_name).toBe('Редуктор РМ-1');
    sqlite.close();
  });

  it('явно пустое наименование при заполненной марке — сохранение отбито', async () => {
    const { sqlite, db } = makeDb();
    sqlite
      .prepare(
        `INSERT INTO erp_engine_cards (id, engine_brand, product_type, product_name, created_at, updated_at) VALUES (?,?,?,?,?,?)`,
      )
      .run('p-3', 'В-84 АМС', 'product', 'Редуктор РМ-1', 10, 20);

    const res = await saveEngineCardGated(
      { db, actor: 'tester', canWriteStageRow: true },
      'p-3',
      { engine_brand: 'В-84 АМС', product_name: '' },
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('наименование');
    sqlite.close();
  });
});
