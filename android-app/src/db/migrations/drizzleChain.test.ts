// Парити-гейт async-раннера: свежая БД, прокатанная нашим раннером
// (migrateSqliteAsync), обязана быть схемно идентичной свежей БД, прокатанной
// штатным путём Electron-клиента (migrateSqlite = drizzle-мигратор + parity +
// purge). Сравниваем sqlite_master и бухгалтерию __drizzle_migrations —
// расхождение цепочек ловится здесь, а не на планшете при холодном pull.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { migrateSqlite } from '../../../../electron-app/src/main/database/migrate.js';
import { entityTypes } from '../../../../electron-app/src/main/database/schema.js';
import { createBetterSqlite3AsyncAdapter } from '../testing/betterSqlite3Adapter.js';
import { createDrizzleAsync } from '../drizzleAsync.js';
import { migrateSqliteAsync } from '../migrate.js';
import { applyDrizzleChain } from './drizzleChain.js';
// Браузерный движок реплики (этап 2 нитки веб-паритета, гейт п. 9в): та же
// цепочка миграций должна дать ту же схему, что и штатный путь Electron.
import { createSqliteWasmAsyncAdapter } from '@matricarmz/client-core/sqlite/sqliteWasmAdapter';
import { openNodeSqliteWasmDatabase } from '@matricarmz/client-core/sqlite/sqliteWasmNode';
import type { AsyncSqlite } from '@matricarmz/client-core/db/asyncSqlite';

const here = fileURLToPath(new URL('.', import.meta.url));
const migrationsFolder = resolve(here, '../../../../electron-app/drizzle');

type MasterRow = { type: string; name: string; tbl_name: string; sql: string | null };

/** Запрос дампа схемы — общий для обоих движков. */
const MASTER_SQL = `SELECT type, name, tbl_name, sql FROM sqlite_master
       WHERE name NOT LIKE 'sqlite_%'
       ORDER BY type, name`;

/** Привести строки sqlite_master к сравнимому виду. */
function schemaDumpFromRows(rows: MasterRow[]): Array<{ key: string; sql: string }> {
  return rows.map((r) => ({
    key: `${r.type}:${r.name}`,
    sql: (r.sql ?? '').replace(/\s+/g, ' ').trim(),
  }));
}

function schemaDump(db: Database.Database): Array<{ key: string; sql: string }> {
  return schemaDumpFromRows(db.prepare(MASTER_SQL).all() as MasterRow[]);
}

/**
 * Тот же дамп, но через шов `AsyncSqlite` — так его читает любой движок,
 * включая браузерный sqlite-wasm.
 */
async function schemaDumpAsync(sqlite: AsyncSqlite): Promise<Array<{ key: string; sql: string }>> {
  return schemaDumpFromRows(await sqlite.all<MasterRow>(MASTER_SQL));
}

async function freshAsyncMigrated() {
  const adapter = createBetterSqlite3AsyncAdapter(':memory:');
  await migrateSqliteAsync(adapter);
  return adapter;
}

/**
 * Свежая БД, собранная БРАУЗЕРНЫМ движком (sqlite-wasm), прогнанная тем же
 * мигратором клиентской схемы.
 *
 * Транспорт браузера (Worker + OPFS) в CI не запустить, но ДВИЖОК — тот же
 * самый, что выбран замером (docs/plans/web-admin-parity-2026-12.md §Этап 2,
 * п. 2). В node-сборке он работает на VFS `memdb` (БД в памяти; VFS `memory`
 * в node-сборке отсутствует — проверено пробой).
 */
async function freshBrowserEngineMigrated() {
  const db = await openNodeSqliteWasmDatabase();
  const adapter = createSqliteWasmAsyncAdapter(db);
  await migrateSqliteAsync(adapter);
  return adapter;
}

function freshElectronMigrated(): Database.Database {
  const sqlite = new Database(':memory:');
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  migrateSqlite(drizzle(sqlite), sqlite, migrationsFolder);
  return sqlite;
}

describe('android drizzle chain runner', () => {
  it('схема свежей БД идентична штатному пути Electron-клиента', async () => {
    const android = await freshAsyncMigrated();
    const electron = freshElectronMigrated();
    expect(schemaDump(android.raw)).toEqual(schemaDump(electron));
    electron.close();
    await android.close();
  });

  it('схема БД, собранной браузерным движком, идентична штатному пути Electron-клиента', async () => {
    // Гейт этапа 2 (п. 9в): мигратор клиентской схемы переиспользуется как
    // есть, значит схема реплики в браузере обязана совпасть с десктопной —
    // иначе веб-реплика получит свой (тихий) дрейф схемы.
    const browser = await freshBrowserEngineMigrated();
    const electron = freshElectronMigrated();
    expect(await schemaDumpAsync(browser)).toEqual(schemaDump(electron));
    electron.close();
    await browser.close();
  });

  it('бухгалтерия __drizzle_migrations совпадает со штатной (hash + created_at)', async () => {
    const android = await freshAsyncMigrated();
    const electron = freshElectronMigrated();
    const q = `SELECT hash, created_at FROM "__drizzle_migrations" ORDER BY created_at`;
    expect(await android.all(q)).toEqual(electron.prepare(q).all());
    electron.close();
    await android.close();
  });

  it('повторный прогон идемпотентен и применяет 0 миграций', async () => {
    const android = await freshAsyncMigrated();
    const second = await applyDrizzleChain(android);
    expect(second.applied).toEqual([]);
    await migrateSqliteAsync(android); // parity-шаг тоже обязан быть идемпотентным
    await android.close();
  });

  it('PRAGMA из 0007 реально исполняется: foreign_keys снова ON после цепочки', async () => {
    const android = await freshAsyncMigrated();
    const rows = await android.values('PRAGMA foreign_keys');
    expect(Number(rows[0]?.[0])).toBe(1);
    await android.close();
  });

  it('drizzle sqlite-proxy поверх фасада: run/all/get работают на мигрированной БД', async () => {
    const adapter = await freshAsyncMigrated();
    const db = createDrizzleAsync(adapter);
    await db.run(
      sql`INSERT INTO entity_types (id, code, name, created_at, updated_at) VALUES ('t-1', 'test_type', 'Тип', 1, 1)`,
    );
    // Сырой sql через proxy отдаёт позиционные строки…
    const rawRows = await db.all<[string]>(sql`SELECT code FROM entity_types WHERE id = 't-1'`);
    expect(rawRows).toEqual([['test_type']]);
    // …а объектный маппинг делает select-билдер по схеме (реальный путь сервисов).
    const selected = await db
      .select({ code: entityTypes.code, name: entityTypes.name })
      .from(entityTypes);
    expect(selected).toEqual([{ code: 'test_type', name: 'Тип' }]);
    // Промах raw-get через proxy — пустой массив (не undefined, как у better-sqlite3).
    const missing = await db.get(sql`SELECT name FROM entity_types WHERE id = 'nope'`);
    expect(missing).toEqual([]);
    await adapter.close();
  });
});

describe('корпус миграций безопасен для Android-плагина (M145)', () => {
  it('ни один чанк цепочки не даёт плагину пустой оператор', async () => {
    const { readdir, readFile } = await import('node:fs/promises');
    const { stripSqlLineComments } = await import('../selectAliasing.js');
    const dir = resolve(here, '../../../../electron-app/drizzle');
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    expect(files.length).toBeGreaterThan(0);
    const bad = [];
    for (const f of files) {
      const text = await readFile(resolve(dir, f), 'utf8');
      for (const chunk of text.split('--> statement-breakpoint')) {
        // Тот же порядок, что в applyDrizzleChain: сначала чистка, потом в exec.
        // Плагин внутри режет по точке с запятой с переводом строки — после
        // чистки там не должно остаться пустых элементов (иначе execSQL(";")
        // с not an error).
        const stripped = stripSqlLineComments(chunk).trim();
        if (!stripped) continue;
        for (const el of stripped.replace(/end;/g, 'END;').split(';\n')) {
          if (!el.trim()) bad.push(f + ': пустой оператор для execSQL');
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
