// Сторож «схема покрыта миграциями» (промт КАРМАНА #1095).
//
// Инцидент 03.12.2026: миграция `0143_production_program_nomenclature` не была
// применена на сервере (её отметка времени в журнале drizzle оказалась старше
// уже применённой `0144`, а мигратор выбирает миграции по отметке). Новый
// бэкенд читает колонки списком — как их строит drizzle, — и любое чтение
// строк производственной программы падало с
// `column "nomenclature_id" does not exist`. `db:migrate` отработал с кодом
// выхода 0.
//
// Сторож ловит ту же дыру ДО выкатки: если колонка есть в drizzle-схеме
// сервера, но ни одна миграция её не создаёт — на сервере её не будет, и
// код прочитает её тем же SELECT'ом. Молчание тут стоило суток работы парка.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { collectSchemaFromMigrations } from '../database/migrationSchema.js';
import * as serverSchema from '../database/schema.js';

const drizzleDir = fileURLToPath(new URL('../../drizzle/', import.meta.url));

type SchemaTable = { name: string; columns: string[] };

/** Таблицы и колонки drizzle-схемы сервера. */
function schemaTables(): SchemaTable[] {
  const out: SchemaTable[] = [];
  for (const value of Object.values(serverSchema)) {
    if (typeof value !== 'object' || value === null) continue;
    try {
      const config = getTableConfig(value as never);
      const columns = config.columns.map((c) => (c as { name: string }).name);
      out.push({ name: config.name, columns });
    } catch {
      // Не таблица (функция, константа, перечисление) — не наша забота.
    }
  }
  return out;
}

const migrationFiles = readdirSync(drizzleDir)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => ({
    tag: f.replace(/\.sql$/, ''),
    sql: readFileSync(join(drizzleDir, f), 'utf8').replace(/\r\n/g, '\n'),
  }));

const fromMigrations = collectSchemaFromMigrations(migrationFiles);
const tables = schemaTables();

/**
 * Колонки, которые создаёт не миграция, а сам код при старте.
 *
 * Исключение называется явно, чтобы сторож не молчал про дыру: у каждой
 * строки — где именно колонка обеспечивается.
 */
const ENSURED_BY_CODE: Record<string, string> = {
  'client_settings.bom_relation_schema_json':
    'backend-api/src/services/clientSettingsService.ts — `ensureClientSettingsSchemaReady` (самовосстановление схемы при старте; в миграциях колонки нет)',
};

describe('миграции покрывают схему сервера', () => {
  it('схема сервера не пуста (сторож проверяет настоящие таблицы)', () => {
    expect(tables.length).toBeGreaterThan(20);
  });

  it('у каждой таблицы схемы есть миграция, создающая её', () => {
    const missing = tables.filter((t) => !fromMigrations.has(t.name)).map((t) => t.name);
    expect(missing).toEqual([]);
  });

  it('каждая колонка схемы создаётся какой-то миграцией', () => {
    const gaps: string[] = [];
    for (const table of tables) {
      const created = fromMigrations.get(table.name) ?? new Set<string>();
      for (const column of table.columns) {
        if (!created.has(column)) gaps.push(`${table.name}.${column}`);
      }
    }
    expect(gaps.filter((g) => !(g in ENSURED_BY_CODE))).toEqual([]);
  });

  it('исключения «колонку создаёт код» — с именем места, а не молча', () => {
    // Пустой список исключений — тоже плохо: значит, кто-то завёл колонку в
    // схеме и забыл про неё. Список не пустой ⇒ на каждую колонку есть ссылка.
    for (const [key, where] of Object.entries(ENSURED_BY_CODE)) {
      expect(where.length).toBeGreaterThan(10);
      expect(key).toContain('.');
    }
  });
});
