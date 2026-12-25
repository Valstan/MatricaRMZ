import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { getTableConfig } from 'drizzle-orm/sqlite-core';

import { erpEngineCards } from '../../main/database/schema.js';

/**
 * КАРТОЧКА ПРОДУКЦИИ — колонки в реплике (заказ владельца 17.12.2026).
 *
 * Позиция номенклатуры, вид экземпляра, вид работ и наименование изделия живут
 * в строгой карточке `erp_engine_cards` — и появляются в реплике ВСЕХ клиентов:
 * десктоп, планшет и веб. Если хоть одна реплика останется без колонок,
 * `checkReplicaStrictness` уронит pull — молча, без внятной причины.
 *
 * Сторож держит ЧЕТЫРЕ вещи:
 *  1) колонки есть в схеме реплики десктопа (drizzle) и в DDL всех трёх клиентов;
 *  2) колонки nullable — ровно как на сервере (миграции `0148`/`0149`);
 *  3) имена колонок совпадают с именами на сервере (контракт синка);
 *  4) DDL клиента ИДЕМПОТЕНТЕН (ALTER под проверкой наличия): в SQLite нет
 *     `ADD COLUMN IF NOT EXISTS`, а повторный ALTER уронил бы транзакцию.
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const ELECTRON_MIGRATE = src('../../main/database/migrate.ts');
const ELECTRON_SCHEMA_MIGRATIONS = src('../../main/services/migrations/clientSchemaMigrations.ts');
const ANDROID_MIGRATE = src('../../../../android-app/src/db/migrate.ts');
const ANDROID_SCHEMA_COMPAT = src('../../../../android-app/src/db/migrations/clientSchemaCompatible.ts');
const WEB_COMPAT = src('../../../../client-core/src/db/migrations/clientSchemaCompatible.ts');
const WEB_MIGRATE = src('../../../../client-core/src/db/migrate.ts');

const COLUMNS = ['nomenclature_id', 'product_type', 'work_kind', 'product_name'] as const;

describe('карточка продукции: колонки в реплике', () => {
  it('в схеме десктопа есть все три колонки', () => {
    const columns = getTableConfig(erpEngineCards).columns;
    for (const name of COLUMNS) {
      const column = columns.find((c) => c.name === name);
      expect(column, `в клиентской схеме нет ${name}`).toBeTruthy();
      // Nullable — ровно как на сервере, иначе checkReplicaStrictness уронит pull.
      expect(column?.notNull, `${name} должен быть nullable`).toBe(false);
    }
  });

  it('DDL всех трёх клиентов содержит колонки', () => {
    for (const text of [ELECTRON_MIGRATE, ANDROID_MIGRATE, WEB_MIGRATE, WEB_COMPAT]) {
      for (const name of COLUMNS) {
        expect(text, `в DDL клиента нет ${name}`).toContain(name);
      }
    }
  });

  it('ALTER идемпотентен: колонка добавляется под проверкой наличия', () => {
    // В SQLite нет `ADD COLUMN IF NOT EXISTS`, а повторный ALTER уронил бы
    // транзакцию миграции ⇒ колонку добавляют только если её ещё нет.
    //
    // Два вида записи, и это не одно и то же:
    //  · безусловный DDL (миграция) — колонки перечислены явно;
    //  · версионные цепочки — цикл по списку (`ADD COLUMN ${column}`), там
    //    литерала с именем колонки нет и быть не должно.
    for (const text of [ELECTRON_MIGRATE, ANDROID_MIGRATE]) {
      for (const name of COLUMNS) {
        expect(text, `в DDL клиента нет ${name}`).toContain(`ALTER TABLE erp_engine_cards ADD COLUMN ${name}`);
      }
    }
    for (const text of [ELECTRON_SCHEMA_MIGRATIONS, ANDROID_SCHEMA_COMPAT, WEB_COMPAT]) {
      expect(text).toContain('ALTER TABLE erp_engine_cards ADD COLUMN');
      for (const name of COLUMNS) {
        expect(text, `в версионной цепочке нет ${name}`).toContain(`'${name}'`);
      }
    }
    // Проверка наличия — по-разному в оболочках: десктоп/планшет через
    // `columnNames(...).has(...)`, веб — через `cols.some(c => c.name === ...)`.
    expect(ELECTRON_MIGRATE).toContain(`has('${COLUMNS[0]}')`);
    expect(ANDROID_MIGRATE).toContain(`cols.has('${COLUMNS[0]}')`);
    expect(WEB_COMPAT).toContain('c.name === column');
  });

  it('веб-клиент поднял версию схемы и добавил шаг', () => {
    // Разрыв в цепочке обернулся бы пересборкой локальной БД у части парка.
    expect(WEB_COMPAT).toContain('from: 21');
    expect(WEB_COMPAT).toContain('to: 22');
    expect(WEB_COMPAT).toContain('from: 22');
    expect(WEB_COMPAT).toContain('to: 23');
    expect(WEB_COMPAT).toContain('CURRENT_CLIENT_SCHEMA_VERSION = 23');
  });

  it('десктоп поднял версию схемы и добавил шаг', () => {
    expect(ELECTRON_SCHEMA_MIGRATIONS).toContain('from: 21');
    expect(ELECTRON_SCHEMA_MIGRATIONS).toContain('to: 22');
    expect(ELECTRON_SCHEMA_MIGRATIONS).toContain('from: 22');
    expect(ELECTRON_SCHEMA_MIGRATIONS).toContain('to: 23');
    expect(ELECTRON_SCHEMA_MIGRATIONS).toContain('CURRENT_CLIENT_SCHEMA_VERSION = 23');
  });

  it('планшет поднял версию схемы и добавил шаг (зеркало десктопа)', () => {
    // Устав десктопной цепочки: шаг НОВЕЕ 12 зеркаль в android, константу
    // версии сверяет тест android-app. Без зеркала планшет остался бы на 20.
    expect(ANDROID_SCHEMA_COMPAT).toContain('from: 21');
    expect(ANDROID_SCHEMA_COMPAT).toContain('to: 22');
    expect(ANDROID_SCHEMA_COMPAT).toContain('from: 22');
    expect(ANDROID_SCHEMA_COMPAT).toContain('to: 23');
    expect(ANDROID_SCHEMA_COMPAT).toContain('CURRENT_CLIENT_SCHEMA_VERSION = 23');
  });
});
