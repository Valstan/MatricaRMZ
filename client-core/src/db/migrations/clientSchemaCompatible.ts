// Async-порт version-chained мигратора клиента
// (electron-app/src/main/services/migrations/clientSchemaMigrations.ts).
//
// Портирован МЕХАНИЗМ (baseline / цепочка / server-hash / rebuild-вердикт),
// а не исторические шаги 1→12: первая android-БД создавалась свежей и
// базлайнилась сразу на 12 — исторический SQL на ней не исполняется никогда.
// ЗЕРКАЛИТЬ сюда нужно шаги НОВЕЕ 12 (12→13 уже здесь): планшет обновляется
// поверх своей БД, и без шага buildMigrationChain вернёт null — клиент уйдёт в
// rebuild (пересоздание БД + полный pull), как на десктопе; данные не теряются,
// но холодный pull прод-масштаба планшету дорог.
// Синхронность констант держит тест clientSchemaCompatible.test.ts.
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  SettingsKey,
  settingsGetNumber,
  settingsGetString,
  settingsSetNumber,
  settingsSetString,
} from '../../../../electron-app/src/main/services/settingsStore.js';
import type {
  SyncSchemaSnapshot,
  SyncSchemaTable,
} from '../../../../electron-app/src/main/services/migrations/clientSchemaMigrations.js';

import type { AsyncSqlite } from '../asyncSqlite.js';
import type { AsyncDrizzleDb } from '../drizzleAsync.js';
import { sha256Hex } from '../../core/hex.js';

// Должна совпадать с electron-app (гейт — тест рядом). Не импортируем значение
// напрямую: electron-файл тянет better-sqlite3/node:crypto и в браузерный бандл не годится.
//
// 18 → 20: шаг 18→19 лежал в цепочке, но не выполнялся (версия стояла на 18).
// Поднятие до 20 оживляет и его, и добавляет шаг 19→20 (колонка `attachments` —
// фото и документы программы, заказ владельца 04.12.2026). Путь 18→19→20
// непрерывный: разрыв обернулся бы пересборкой локальной БД у части парка.
//
// 20 → 21: карточка продукции (заказ владельца 17.12.2026) — три колонки карточки
// двигателя: позиция номенклатуры, вид экземпляра, вид работ.
export const CURRENT_CLIENT_SCHEMA_VERSION = 25;

type Migration = {
  from: number;
  to: number;
  name: string;
  up: (db: AsyncDrizzleDb, sqlite: AsyncSqlite) => Promise<void>;
};

// Только шаги новее baseline 12 (см. шапку файла) — зеркало одноимённых шагов
// electron-файла.
const MIGRATIONS: Migration[] = [
  {
    from: 12,
    to: 13,
    name: 'erp_nomenclature parent_nomenclature_id (обобщённая позиция)',
    up: async (_db, sqlite) => {
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_nomenclature')`);
      if (!cols.some((c) => c.name === 'parent_nomenclature_id')) {
        await sqlite.exec(`ALTER TABLE erp_nomenclature ADD COLUMN parent_nomenclature_id text;`);
      }
      await sqlite.exec(
        `CREATE INDEX IF NOT EXISTS erp_nomenclature_parent_idx ON erp_nomenclature(parent_nomenclature_id);`,
      );
    },
  },
  {
    from: 21,
    to: 22,
    name: 'erp_engine_cards product_name (наименование изделия)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: колонка аддитивная и nullable
      // (миграция сервера 0149) — иначе checkReplicaStrictness уронит pull.
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_engine_cards')`);
      // Таблица реплики карточек приходит из безусловного DDL (migrate.ts); на
      // клиенте без неё шаг не нужен.
      if (cols.length === 0) return;
      if (!cols.some((c) => c.name === 'product_name')) {
        await sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN product_name text;`);
      }
    },
  },
  {
    from: 22,
    to: 23,
    name: 'erp_part_instances lot_id (ярлык экземпляра внутри партии)',
    up: async (_db, sqlite) => {
      // Колонка аддитивная и nullable: номерной экземпляр входит в партию как
      // ярлык, количество ведёт журнал партии (миграция сервера 0160).
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_part_instances')`);
      if (cols.length === 0) return;
      if (!cols.some((c) => c.name === 'lot_id')) {
        await sqlite.exec(`ALTER TABLE erp_part_instances ADD COLUMN lot_id text;`);
      }
      await sqlite.exec(`CREATE INDEX IF NOT EXISTS erp_part_instances_lot_idx ON erp_part_instances(lot_id);`);
    },
  },
  {
    from: 23,
    to: 24,
    name: 'erp_engine_cards attachments (вложения карточки двигателя)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: колонки аддитивные и nullable
      // (миграция сервера 0179) — иначе checkReplicaStrictness уронит pull.
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_engine_cards')`);
      if (cols.length === 0) return;
      for (const column of ['attachments_json', 'passport_attachments_json', 'reclamation_attachments_json']) {
        if (!cols.some((c) => c.name === column)) {
          await sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN ${column} text;`);
        }
      }
    },
  },
  {
    from: 24,
    to: 25,
    name: 'erp_contracts strict columns (status, engine_count_total, contract_amount_rub)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: колонки аддитивные и nullable
      // (миграция сервера 0180) — иначе checkReplicaStrictness уронит pull.
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_contracts')`);
      if (cols.length === 0) return;
      for (const [column, type] of [
        ['status', 'text'],
        ['engine_count_total', 'integer'],
        ['contract_amount_rub', 'integer'],
      ] as const) {
        if (!cols.some((c) => c.name === column)) {
          await sqlite.exec(`ALTER TABLE erp_contracts ADD COLUMN ${column} ${type};`);
        }
      }
    },
  },
  {
    from: 13,
    to: 14,
    name: 'notes multiple reminder points (reminders_json)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: колонка аддитивная и nullable,
      // старые строки остаются со своим `due_at` (он считается одной точкой —
      // правило чтения в shared/src/domain/notes.ts).
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('notes')`);
      if (!cols.some((c) => c.name === 'reminders_json')) {
        await sqlite.exec(`ALTER TABLE notes ADD COLUMN reminders_json text;`);
      }
    },
  },
  {
    from: 14,
    to: 15,
    name: 'engine_kind: ручной вид двигателя (карточка и контрагент)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: колонка аддитивная и nullable,
      // '' — вид сняли оператором, null — вида не было. Различать их нужно только
      // ради COALESCE на сервере: старый клиент без колонки не должен затирать вид,
      // который поставил оператор.
      for (const table of ['erp_engine_cards', 'erp_counterparties'] as const) {
        const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('${table}')`);
        // Таблицы реплик приходят из drizzle-цепочки; на клиенте без них шаг не нужен.
        if (cols.length === 0) continue;
        if (!cols.some((c) => c.name === 'engine_kind')) {
          await sqlite.exec(`ALTER TABLE ${table} ADD COLUMN engine_kind text;`);
        }
      }
    },
  },
  {
    from: 15,
    to: 16,
    name: 'erp_production_program_rows operator_note (отметка оператора)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: колонка аддитивная и nullable —
      // признак отметки ('attention') либо null (отметки нет). Значение — признак,
      // а не цвет: цвет выводится из него в домене.
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_production_program_rows')`);
      // Таблица реплики ПП приходит из безусловного DDL (migrate.ts); на клиенте без
      // неё шаг не нужен.
      if (cols.length === 0) return;
      if (!cols.some((c) => c.name === 'operator_note')) {
        await sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN operator_note text;`);
      }
    },
  },
  {
    from: 16,
    to: 17,
    name: 'erp_production_programs workshop_id (цех из справочника)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: колонка аддитивная и nullable —
      // id цеха из `directory_workshops` либо null (связи пока нет).
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_production_programs')`);
      // Таблица реплики ПП приходит из безусловного DDL (migrate.ts); на клиенте без
      // неё шаг не нужен.
      if (cols.length === 0) return;
      if (!cols.some((c) => c.name === 'workshop_id')) {
        await sqlite.exec(`ALTER TABLE erp_production_programs ADD COLUMN workshop_id text;`);
      }
    },
  },
  {
    from: 17,
    to: 18,
    name: 'erp_production_programs signature_template_id (шаблон подписей ПП)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: колонка аддитивная и nullable —
      // ссылка на шаблон подписей, из которого взяли состав (промт КАРМАНА #120),
      // либо null (шаблон не применялся).
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_production_programs')`);
      // Таблица реплики ПП приходит из безусловного DDL (migrate.ts); на клиенте без
      // неё шаг не нужен.
      if (cols.length === 0) return;
      if (!cols.some((c) => c.name === 'signature_template_id')) {
        await sqlite.exec(`ALTER TABLE erp_production_programs ADD COLUMN signature_template_id text;`);
      }
    },
  },
  {
    from: 18,
    to: 19,
    name: 'erp_production_program_rows nomenclature_id / nomenclature_name (деталь в плане)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: id позиции номенклатуры (nullable)
      // и её наименование (NOT NULL DEFAULT ''). У строк, заведённых до миграции
      // сервера 0143, деталей нет — они остаются строками-двигателями.
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_production_program_rows')`);
      // Таблица реплики ПП приходит из безусловного DDL (migrate.ts); на клиенте без
      // неё шаг не нужен.
      if (cols.length === 0) return;
      if (!cols.some((c) => c.name === 'nomenclature_id')) {
        await sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN nomenclature_id text;`);
      }
      if (!cols.some((c) => c.name === 'nomenclature_name')) {
        await sqlite.exec(`ALTER TABLE erp_production_program_rows ADD COLUMN nomenclature_name text NOT NULL DEFAULT '';`);
      }
    },
  },
  {
    from: 19,
    to: 20,
    name: 'erp_production_programs attachments (фото и документы программы)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: колонка аддитивная и nullable —
      // перечень файлов программы (JSON-текст со ссылками FileRef). У программ,
      // заведённых до миграции сервера 0145, файлов нет (NULL).
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_production_programs')`);
      // Таблица реплики ПП приходит из безусловного DDL (migrate.ts); на клиенте без
      // неё шаг не нужен.
      if (cols.length === 0) return;
      if (!cols.some((c) => c.name === 'attachments')) {
        await sqlite.exec(`ALTER TABLE erp_production_programs ADD COLUMN attachments text;`);
      }
    },
  },
  {
    from: 20,
    to: 21,
    name: 'erp_engine_cards: карточка продукции (позиция номенклатуры, вид экземпляра, вид работ)',
    up: async (_db, sqlite) => {
      // Зеркало одноимённого шага electron-файла: колонки аддитивные и nullable
      // (заказ владельца 17.12.2026, миграция сервера 0148) — иначе
      // checkReplicaStrictness уронит pull.
      const cols = await sqlite.all<{ name: string }>(`PRAGMA table_info('erp_engine_cards')`);
      // Таблица реплики приходит из безусловного DDL (migrate.ts); на клиенте без
      // неё шаг не нужен.
      if (cols.length === 0) return;
      for (const [column, type] of [
        ['nomenclature_id', 'text'],
        ['product_type', 'text'],
        ['work_kind', 'text'],
      ] as const) {
        if (!cols.some((c) => c.name === column)) {
          await sqlite.exec(`ALTER TABLE erp_engine_cards ADD COLUMN ${column} ${type};`);
        }
      }
    },
  },
];

// normalizeSchema — порт 1:1 (parity держит тест: хэши должны совпадать с electron).
function normalizeSchema(snapshot: SyncSchemaSnapshot) {
  const tables: Record<string, SyncSchemaTable> = {};
  const tableNames = Object.keys(snapshot.tables || {}).sort((a, b) => a.localeCompare(b));
  for (const table of tableNames) {
    const info = snapshot.tables[table];
    const columns = (info?.columns ?? [])
      .map((c) => ({
        name: String(c.name),
        notNull: !!c.notNull,
        dataType: c.dataType ?? null,
        default: c.default ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const foreignKeys = (info?.foreignKeys ?? [])
      .map((fk) => ({
        column: String(fk.column),
        refTable: String(fk.refTable),
        refColumn: String(fk.refColumn),
        onUpdate: fk.onUpdate ?? null,
        onDelete: fk.onDelete ?? null,
      }))
      .sort((a, b) => {
        const ak = `${a.column}:${a.refTable}:${a.refColumn}`;
        const bk = `${b.column}:${b.refTable}:${b.refColumn}`;
        return ak.localeCompare(bk);
      });
    const uniqueConstraints = (info?.uniqueConstraints ?? [])
      .map((uq) => ({
        columns: Array.isArray(uq.columns) ? uq.columns.map(String).sort() : [],
        isPrimary: !!uq.isPrimary,
      }))
      .filter((uq) => uq.columns.length > 0)
      .sort((a, b) => {
        const ak = `${a.isPrimary ? 1 : 0}:${a.columns.join(',')}`;
        const bk = `${b.isPrimary ? 1 : 0}:${b.columns.join(',')}`;
        return ak.localeCompare(bk);
      });
    tables[table] = { columns, foreignKeys, uniqueConstraints };
  }
  return { tables };
}

export async function hashServerSchema(snapshot: SyncSchemaSnapshot): Promise<string> {
  const raw = JSON.stringify(normalizeSchema(snapshot));
  return sha256Hex(raw);
}

function buildMigrationChain(fromVersion: number, toVersion: number): Migration[] | null {
  if (fromVersion === toVersion) return [];
  const chain: Migration[] = [];
  let current = fromVersion;
  for (let i = 0; i < 1000 && current < toVersion; i += 1) {
    const next = MIGRATIONS.find((m) => m.from === current);
    if (!next) return null;
    chain.push(next);
    current = next.to;
  }
  return current === toVersion ? chain : null;
}

// settingsStore типизирован под BetterSQLite3Database, но по коду — чистый
// drizzle await-стиль и работает поверх sqlite-proxy. Единая точка приведения.
function asSettingsDb(db: AsyncDrizzleDb): BetterSQLite3Database {
  return db as unknown as BetterSQLite3Database;
}

export async function ensureClientSchemaCompatible(
  db: AsyncDrizzleDb,
  sqlite: AsyncSqlite,
  serverSchema: SyncSchemaSnapshot | null,
  opts?: { log?: (message: string) => void },
): Promise<{ action: 'ok' | 'migrated' | 'rebuild' | 'server_schema_changed'; reason?: string; serverHash?: string | null }> {
  const log = opts?.log ?? (() => {});
  const settingsDb = asSettingsDb(db);
  const storedVersion = await settingsGetNumber(settingsDb, SettingsKey.ClientSchemaVersion, 0);
  const storedHash = await settingsGetString(settingsDb, SettingsKey.ServerSchemaHash);
  const serverHash = serverSchema ? await hashServerSchema(serverSchema) : null;

  if (storedVersion === 0) {
    await settingsSetNumber(settingsDb, SettingsKey.ClientSchemaVersion, CURRENT_CLIENT_SCHEMA_VERSION);
    if (serverHash) await settingsSetString(settingsDb, SettingsKey.ServerSchemaHash, serverHash);
    return { action: 'ok', reason: 'baseline', serverHash };
  }

  if (storedVersion > CURRENT_CLIENT_SCHEMA_VERSION) {
    return { action: 'rebuild', reason: 'client schema downgrade detected', serverHash };
  }

  if (storedVersion < CURRENT_CLIENT_SCHEMA_VERSION) {
    const chain = buildMigrationChain(storedVersion, CURRENT_CLIENT_SCHEMA_VERSION);
    if (!chain) {
      return { action: 'rebuild', reason: `missing migrations ${storedVersion} -> ${CURRENT_CLIENT_SCHEMA_VERSION}`, serverHash };
    }
    try {
      for (const m of chain) {
        log(`schema migration ${m.from} -> ${m.to}: ${m.name}`);
        await m.up(db, sqlite);
      }
      await settingsSetNumber(settingsDb, SettingsKey.ClientSchemaVersion, CURRENT_CLIENT_SCHEMA_VERSION);
      if (serverHash) await settingsSetString(settingsDb, SettingsKey.ServerSchemaHash, serverHash);
      return { action: 'migrated', reason: `migrated ${storedVersion} -> ${CURRENT_CLIENT_SCHEMA_VERSION}`, serverHash };
    } catch (e) {
      return { action: 'rebuild', reason: `migration failed: ${String(e)}`, serverHash };
    }
  }

  if (serverHash && storedHash && serverHash !== storedHash) {
    // Mirror of the electron decision (v3.5.0): a changed server hash must not
    // wipe the local DB — rebuild recreates the same schema while destroying
    // unpushed rows. Absorb and continue; align/repair handles additive drift.
    await settingsSetString(settingsDb, SettingsKey.ServerSchemaHash, serverHash);
    return { action: 'server_schema_changed', reason: 'server schema hash changed', serverHash };
  }

  if (serverHash && serverHash !== storedHash) {
    await settingsSetString(settingsDb, SettingsKey.ServerSchemaHash, serverHash);
  }

  return { action: 'ok', reason: 'compatible', serverHash };
}
