import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';

import {
  mergeStrictCardAttrs,
  readEngineCardStrict,
  saveEngineCardStrict,
  strictRowToSnake,
} from './engineCardsReplica.js';

const here = dirname(fileURLToPath(import.meta.url));

function makeDb() {
  const sqlite = new Database(':memory:');
  const sql = readFileSync(join(here, '../../../drizzle/0032_erp_engine_cards_replica.sql'), 'utf8');
  sqlite.exec(sql);
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0044_product_card_columns.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0045_product_card_name.sql'), 'utf8'));
  sqlite.exec(readFileSync(join(here, '../../../drizzle/0047_engine_card_attachments_replica.sql'), 'utf8'));
  return { sqlite, db: drizzle(sqlite) };
}

describe('engineCardsReplica (E3b)', () => {
  it('первая запись — insert pending', async () => {
    const { sqlite, db } = makeDb();
    const r = await saveEngineCardStrict(db as never, 'e-1', { engine_number: 'A-1', engine_note: 'n' }, 1000);
    expect(r.changed).toBe(true);
    const row = sqlite.prepare(`SELECT engine_number AS n, engine_note AS m, sync_status AS s FROM erp_engine_cards WHERE id='e-1'`).get() as any;
    expect(row).toMatchObject({ n: 'A-1', m: 'n', s: 'pending' });
    sqlite.close();
  });

  it('повтор тех же значений — changed:false', async () => {
    const { sqlite, db } = makeDb();
    await saveEngineCardStrict(db as never, 'e-1', { engine_number: 'A-1' }, 1000);
    const r = await saveEngineCardStrict(db as never, 'e-1', { engine_number: 'A-1' }, 2000);
    expect(r.changed).toBe(false);
    sqlite.close();
  });

  it('изменение — update pending, created_at не трогает', async () => {
    const { sqlite, db } = makeDb();
    await saveEngineCardStrict(db as never, 'e-1', { engine_number: 'A-1' }, 1000);
    const r = await saveEngineCardStrict(db as never, 'e-1', { engine_number: 'A-2', status_repaired: true }, 2000);
    expect(r.changed).toBe(true);
    const row = sqlite.prepare(`SELECT engine_number AS n, created_at AS c, updated_at AS u, sync_status AS s FROM erp_engine_cards WHERE id='e-1'`).get() as any;
    expect(row.n).toBe('A-2');
    expect(row.c).toBe(1000);
    expect(row.u).toBe(2000);
    expect(row.s).toBe('pending');
    const back = await readEngineCardStrict(db as never, 'e-1');
    expect(back?.statusRepaired).toBe(true);
    sqlite.close();
  });

  it('неизвестные коды игнорируются, пустой патч — changed:false', async () => {
    const { sqlite, db } = makeDb();
    const r = await saveEngineCardStrict(db as never, 'e-1', { hacker: 1 }, 1000);
    expect(r.changed).toBe(false);
    sqlite.close();
  });

  it('без реплики подложка берётся из EAV (не null-затирание канона)', async () => {
    const { sqlite, db } = makeDb();
    sqlite.exec(`
      CREATE TABLE entity_types (id text PRIMARY KEY NOT NULL, code text NOT NULL, name text NOT NULL,
        created_at integer NOT NULL, updated_at integer NOT NULL);
      CREATE TABLE entities (id text PRIMARY KEY NOT NULL, type_id text NOT NULL,
        created_at integer NOT NULL, updated_at integer NOT NULL, deleted_at integer);
      CREATE TABLE attribute_defs (id text PRIMARY KEY NOT NULL, entity_type_id text NOT NULL, code text NOT NULL,
        name text NOT NULL, data_type text NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, deleted_at integer);
      CREATE TABLE attribute_values (id text PRIMARY KEY NOT NULL, entity_id text NOT NULL, attribute_def_id text NOT NULL,
        value_json text, created_at integer NOT NULL, updated_at integer NOT NULL, deleted_at integer);
      INSERT INTO entity_types (id, code, name, created_at, updated_at) VALUES ('t-e', 'engine', 'E', 1, 1);
      INSERT INTO entities (id, type_id, created_at, updated_at) VALUES ('e-9', 't-e', 1, 1);
      INSERT INTO attribute_defs (id, entity_type_id, code, name, data_type, created_at, updated_at)
        VALUES ('d-1', 't-e', 'engine_number', 'N', 'text', 1, 1);
      INSERT INTO attribute_values (id, entity_id, attribute_def_id, value_json, created_at, updated_at)
        VALUES ('v-1', 'e-9', 'd-1', '"EAV-9"', 1, 1);
    `);
    const r = await saveEngineCardStrict(db as never, 'e-9', { engine_note: 'n' }, 1000);
    expect(r.changed).toBe(true);
    const row = sqlite.prepare(`SELECT engine_number AS n, engine_note AS m, sync_status AS s FROM erp_engine_cards WHERE id='e-9'`).get() as any;
    expect(row).toMatchObject({ n: 'EAV-9', m: 'n', s: 'pending' });
    sqlite.close();
  });
});

/**
 * КАРТОЧКА ПРОДУКЦИИ — клиентский write-путь (заказ владельца 17.12.2026, шаг Э2.4б).
 *
 * Эти поля живут в строгих колонках карточки, а НЕ в EAV-следе (EAV заморожен),
 * и клиент пишет их прямо в реплику. Без них переключатель вида в карточке был бы
 * пустым: значение уехало бы на сервер, а локально карточка осталась бы прежней.
 *
 * Тут же — нормализация: ломаное значение (вид вне списка, не-UUID позиции
 * номенклатуры) НЕ едет. Иначе DTO отбила бы весь батч карточки как
 * `sync_invalid_row` — молча пропала бы правка оператора вместе с остальными
 * полями карточки.
 */
describe('engineCardsReplica: поля карточки продукции', () => {
  const NOMENCLATURE_UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

  it('вид экземпляра, вид работ, имя и позиция номенклатуры пишутся в реплику', async () => {
    const { sqlite, db } = makeDb();
    const r = await saveEngineCardStrict(
      db as never,
      'e-1',
      {
        product_type: 'product',
        work_kind: 'repair',
        product_name: 'Редуктор',
        nomenclature_id: NOMENCLATURE_UUID,
      },
      1000,
    );
    expect(r.changed).toBe(true);
    const row = sqlite
      .prepare(
        `SELECT product_type AS t, work_kind AS k, product_name AS n, nomenclature_id AS m FROM erp_engine_cards WHERE id='e-1'`,
      )
      .get() as any;
    expect(row).toMatchObject({ t: 'product', k: 'repair', n: 'Редуктор', m: NOMENCLATURE_UUID });
    sqlite.close();
  });

  it('пустое имя изделия — «снято оператором» (пустая строка едет, а не null)', async () => {
    const { sqlite, db } = makeDb();
    await saveEngineCardStrict(db as never, 'e-1', { product_name: 'Редуктор' }, 1000);
    await saveEngineCardStrict(db as never, 'e-1', { product_name: '' }, 2000);
    const row = sqlite.prepare(`SELECT product_name AS n FROM erp_engine_cards WHERE id='e-1'`).get() as any;
    expect(row.n).toBe('');
    sqlite.close();
  });

  it('ломаный вид и не-UUID позиции не едут: поле остаётся прежним', async () => {
    const { sqlite, db } = makeDb();
    await saveEngineCardStrict(db as never, 'e-1', { product_type: 'product', nomenclature_id: NOMENCLATURE_UUID }, 1000);
    await saveEngineCardStrict(db as never, 'e-1', { product_type: 'мотор', nomenclature_id: 'не-uuid' }, 2000);
    const row = sqlite
      .prepare(`SELECT product_type AS t, nomenclature_id AS m FROM erp_engine_cards WHERE id='e-1'`)
      .get() as any;
    expect(row).toMatchObject({ t: 'product', m: NOMENCLATURE_UUID });
    sqlite.close();
  });
});

describe('engineCardsReplica: вложения карточки (B6.2-1b-ii)', () => {
  const FILE = { id: 'file-1', name: 'photo.jpg', size: 10, url: '/files/file-1' };

  it('список FileRef пишется JSON-текстом и читается обратно массивом', async () => {
    const { sqlite, db } = makeDb();
    const r = await saveEngineCardStrict(db as never, 'e-1', { attachments: [FILE] }, 1000);
    expect(r.changed).toBe(true);
    const row = sqlite.prepare(`SELECT attachments_json AS a FROM erp_engine_cards WHERE id='e-1'`).get() as any;
    expect(JSON.parse(row.a)).toEqual([FILE]);
    const strict = await readEngineCardStrict(db as never, 'e-1');
    expect(strictRowToSnake(strict!).attachments).toEqual([FILE]);
    sqlite.close();
  });

  it('без реплики EAV-массив вложений становится подложкой, а не теряется', async () => {
    const { sqlite, db } = makeDb();
    sqlite.exec(`
      CREATE TABLE entity_types (id text PRIMARY KEY NOT NULL, code text NOT NULL, name text NOT NULL,
        created_at integer NOT NULL, updated_at integer NOT NULL);
      CREATE TABLE entities (id text PRIMARY KEY NOT NULL, type_id text NOT NULL,
        created_at integer NOT NULL, updated_at integer NOT NULL, deleted_at integer);
      CREATE TABLE attribute_defs (id text PRIMARY KEY NOT NULL, entity_type_id text NOT NULL, code text NOT NULL,
        name text NOT NULL, data_type text NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, deleted_at integer);
      CREATE TABLE attribute_values (id text PRIMARY KEY NOT NULL, entity_id text NOT NULL, attribute_def_id text NOT NULL,
        value_json text, created_at integer NOT NULL, updated_at integer NOT NULL, deleted_at integer);
      INSERT INTO entity_types (id, code, name, created_at, updated_at) VALUES ('t-e', 'engine', 'E', 1, 1);
      INSERT INTO entities (id, type_id, created_at, updated_at) VALUES ('e-9', 't-e', 1, 1);
      INSERT INTO attribute_defs (id, entity_type_id, code, name, data_type, created_at, updated_at)
        VALUES ('d-att', 't-e', 'attachments', 'Вложения', 'json', 1, 1);
      INSERT INTO attribute_values (id, entity_id, attribute_def_id, value_json, created_at, updated_at)
        VALUES ('v-att', 'e-9', 'd-att', '[{"id":"file-1","name":"photo.jpg","size":10,"url":"/files/file-1"}]', 1, 1);
    `);
    await saveEngineCardStrict(db as never, 'e-9', { engine_note: 'n' }, 1000);
    const row = sqlite.prepare(`SELECT attachments_json AS a FROM erp_engine_cards WHERE id='e-9'`).get() as any;
    expect(JSON.parse(row.a)).toEqual([FILE]);
    sqlite.close();
  });

  it('null в строгой колонке не прячет EAV-вложения, а снятие [] — перезаписывает', () => {
    const eav = { attachments: { value: [FILE], updatedAt: 1000 } };
    const legacy = mergeStrictCardAttrs(eav, { attachmentsJson: null, updatedAt: 2000 } as never, 2000);
    expect(legacy.attachments).toEqual([FILE]);
    const cleared = mergeStrictCardAttrs(eav, { attachmentsJson: '[]', updatedAt: 2000 } as never, 2000);
    expect(cleared.attachments).toEqual([]);
  });
});
