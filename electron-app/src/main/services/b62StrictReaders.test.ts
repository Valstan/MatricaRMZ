import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';

import { readEngineCardStrict, saveEngineCardStrict } from './engineCardsReplica.js';
import { findEngineDuplicateByNumber } from './engineService.js';
import { findEngineByExactNumber } from './engineExactLookupService.js';
import { readEngineScrapGateState } from './engineScrapStageGateService.js';
import { clearEngineScrapFlag } from './repairStageService.js';

/**
 * B6.2-0 — читатели уже мигрированных доменов (совет 01.01.2027, обратимая часть).
 *
 * Коды карточки двигателя заморожены для EAV-записи (`shared/src/domain/eavFreeze.ts`),
 * дверь карточки пишет только строгую реплику `erp_engine_cards`. Значит читатель на
 * одном EAV видит вчерашнее значение. Здесь проверяем ровно это: строгая реплика
 * главнее EAV, а EAV остаётся подложкой для карточек без строгой строки.
 */

const here = dirname(fileURLToPath(import.meta.url));

const EAV_DDL = `
  CREATE TABLE entity_types (id text PRIMARY KEY NOT NULL, code text NOT NULL, name text NOT NULL,
    created_at integer NOT NULL, updated_at integer NOT NULL,
    last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE entities (id text PRIMARY KEY NOT NULL, type_id text NOT NULL,
    created_at integer NOT NULL, updated_at integer NOT NULL,
    last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE attribute_defs (id text PRIMARY KEY NOT NULL, entity_type_id text NOT NULL,
    code text NOT NULL, name text NOT NULL, data_type text NOT NULL, is_required integer NOT NULL DEFAULT 0,
    sort_order integer NOT NULL DEFAULT 0, meta_json text,
    created_at integer NOT NULL, updated_at integer NOT NULL,
    last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE attribute_values (id text PRIMARY KEY NOT NULL, entity_id text NOT NULL,
    attribute_def_id text NOT NULL, value_json text,
    created_at integer NOT NULL, updated_at integer NOT NULL,
    last_server_seq integer, deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE operations (id text PRIMARY KEY, engine_entity_id text NOT NULL, operation_type text NOT NULL,
    status text NOT NULL, note text, performed_at integer, performed_by text, meta_json text, visit_id text,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
`;

const DEF_CODES = [
  'engine_number',
  'engine_internal_number',
  'engine_internal_number_year',
  'status_scrap_confirmed',
  'status_scrap_confirmed_date',
  'status_rework_sent',
  'status_rejected',
  'defect_date',
];

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(EAV_DDL);
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0032_erp_engine_cards_replica.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0044_product_card_columns.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0045_product_card_name.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0047_engine_card_attachments_replica.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0037_engine_rmz_numbers_replica.sql'), 'utf8'));
  sqlite.exec(`INSERT INTO entity_types (id, code, name, created_at, updated_at) VALUES ('t-engine', 'engine', 'Двигатель', 1, 1)`);
  for (const code of DEF_CODES) {
    sqlite.exec(
      `INSERT INTO attribute_defs (id, entity_type_id, code, name, data_type, created_at, updated_at)
       VALUES ('d-${code}', 't-engine', '${code}', '${code}', 'text', 1, 1)`,
    );
  }
  return { sqlite, db: drizzle(sqlite) as never };
}

function addEngine(sqlite: Database.Database, id: string): void {
  sqlite.exec(`INSERT INTO entities (id, type_id, created_at, updated_at) VALUES ('${id}', 't-engine', 1, 1)`);
}

/** Мягкое удаление двигателя — как делает `softDeleteEntity` (гасит только `entities`). */
function softDeleteEngine(sqlite: Database.Database, engineId: string): void {
  sqlite.exec(`UPDATE entities SET deleted_at = 5 WHERE id = '${engineId}'`);
}

function putEav(sqlite: Database.Database, engineId: string, code: string, value: unknown): void {
  sqlite
    .prepare(
      `INSERT INTO attribute_values (id, entity_id, attribute_def_id, value_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 1)`,
    )
    .run(`v-${engineId}-${code}`, engineId, `d-${code}`, JSON.stringify(value));
}

describe('B6.2-0: гейт дубля номера двигателя', () => {
  it('видит дубль, заведённый после заморозки (номер только в строгой реплике)', async () => {
    const { sqlite, db } = makeDb();
    addEngine(sqlite, 'e-1');
    await saveEngineCardStrict(db, 'e-1', { engine_number: 'Д-777' }, 1000);

    const dup = await findEngineDuplicateByNumber(db, 'д 777');
    expect(dup).toEqual({ id: 'e-1', engineNumber: 'Д-777' });
    sqlite.close();
  });

  it('не считает дублем саму карточку (excludeEngineId)', async () => {
    const { sqlite, db } = makeDb();
    addEngine(sqlite, 'e-1');
    await saveEngineCardStrict(db, 'e-1', { engine_number: 'Д-777' }, 1000);

    expect(await findEngineDuplicateByNumber(db, 'Д-777', 'e-1')).toBeNull();
    sqlite.close();
  });

  it('удалённый двигатель не считается дублем (строгая строка пережила удаление)', async () => {
    const { sqlite, db } = makeDb();
    addEngine(sqlite, 'e-del');
    await saveEngineCardStrict(db, 'e-del', { engine_number: 'Д-888' }, 1000);
    softDeleteEngine(sqlite, 'e-del');

    expect(await findEngineDuplicateByNumber(db, 'Д-888')).toBeNull();
    sqlite.close();
  });

  it('легаси-карточка без строгой строки по-прежнему видна через EAV', async () => {
    const { sqlite, db } = makeDb();
    addEngine(sqlite, 'e-2');
    putEav(sqlite, 'e-2', 'engine_number', 'Д-100');

    expect(await findEngineDuplicateByNumber(db, 'Д-100')).toEqual({ id: 'e-2', engineNumber: 'Д-100' });
    sqlite.close();
  });
});

describe('B6.2-0: точный поиск по внутреннему номеру', () => {
  it('находит клеймо, записанное только в строгую реплику', async () => {
    const { sqlite, db } = makeDb();
    addEngine(sqlite, 'e-3');
    await saveEngineCardStrict(db, 'e-3', { engine_number: 'Д-300', engine_internal_number: '41', engine_internal_number_year: 2026 }, 1000);

    const found = await findEngineByExactNumber(db, '41/26');
    expect(found.engine?.id).toBe('e-3');
    expect(found.engine?.matchedBy).toBe('internal_number');
    expect(found.engine?.internalNumberFull).toBe('41/26');
    sqlite.close();
  });
});

describe('B6.2-0: точный поиск не выдаёт удалённый двигатель', () => {
  it('клеймо удалённого двигателя не находится', async () => {
    const { sqlite, db } = makeDb();
    addEngine(sqlite, 'e-gone');
    await saveEngineCardStrict(db, 'e-gone', { engine_number: 'Д-900', engine_internal_number: '55', engine_internal_number_year: 2026 }, 1000);
    softDeleteEngine(sqlite, 'e-gone');

    const found = await findEngineByExactNumber(db, '55/26');
    expect(found.engine).toBeNull();
    sqlite.close();
  });
});

describe('B6.2-0: гейт утиля', () => {
  it('снятие утиля в строгой реплике главнее устаревшего EAV-флага', async () => {
    const { sqlite, db } = makeDb();
    addEngine(sqlite, 'e-4');
    putEav(sqlite, 'e-4', 'engine_number', 'Д-400');
    putEav(sqlite, 'e-4', 'status_scrap_confirmed', true);
    putEav(sqlite, 'e-4', 'status_scrap_confirmed_date', 1_700_000_000_000);
    await saveEngineCardStrict(db, 'e-4', { status_scrap_confirmed: false }, 2000);

    const state = await readEngineScrapGateState(db, 'e-4', []);
    expect(state.isScrap).toBe(false);
    sqlite.close();
  });

  it('утиль, записанный только в строгую реплику, держит гейт', async () => {
    const { sqlite, db } = makeDb();
    addEngine(sqlite, 'e-5');
    await saveEngineCardStrict(
      db,
      'e-5',
      { engine_number: 'Д-500', status_scrap_confirmed: true, status_scrap_confirmed_date: 1_700_000_000_000 },
      2000,
    );

    const state = await readEngineScrapGateState(db, 'e-5', []);
    expect(state.isScrap).toBe(true);
    expect(state.engineNumber).toBe('Д-500');
    sqlite.close();
  });

  it('без строгой строки гейт работает по EAV, как раньше', async () => {
    const { sqlite, db } = makeDb();
    addEngine(sqlite, 'e-6');
    putEav(sqlite, 'e-6', 'status_scrap_confirmed', true);

    const state = await readEngineScrapGateState(db, 'e-6', []);
    expect(state.isScrap).toBe(true);
    sqlite.close();
  });
});

describe('B6.2-0: снятие утиля пишет в строгую реплику', () => {
  it('clearEngineScrapFlag снимает замороженные флаги и в реплике, и в EAV', async () => {
    const { sqlite, db } = makeDb();
    addEngine(sqlite, 'e-7');
    putEav(sqlite, 'e-7', 'engine_number', 'Д-700');
    putEav(sqlite, 'e-7', 'status_scrap_confirmed', true);
    putEav(sqlite, 'e-7', 'status_rework_sent', true);
    putEav(sqlite, 'e-7', 'status_rejected', true);

    await clearEngineScrapFlag(db, 'e-7');

    const strict = await readEngineCardStrict(db, 'e-7');
    expect(strict).not.toBeNull();
    expect(strict?.statusScrapConfirmed).toBe(false);
    expect(strict?.statusReworkSent).toBe(false);
    expect(strict?.statusRejected).toBe(false);
    expect(strict?.syncStatus).toBe('pending');

    const eav = sqlite
      .prepare(
        `SELECT a.code AS code, v.value_json AS value
         FROM attribute_values v JOIN attribute_defs a ON a.id = v.attribute_def_id
         WHERE v.entity_id = 'e-7' AND a.code LIKE 'status_%'`,
      )
      .all() as Array<{ code: string; value: string }>;
    expect(eav.every((row) => row.value === 'false')).toBe(true);
    sqlite.close();
  });
});
