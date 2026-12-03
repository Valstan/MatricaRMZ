/**
 * Накатка миграций.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * ПОЧЕМУ НЕ ШТАТНЫЙ `migrate()` DRIZZLE
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Штатный мигратор выбирает миграции по отметке времени: применяет только те,
 * у которых `when` новее `created_at` последней применённой на сервере. Отсюда
 * класс аварий, который уже случался трижды (`0122` — файл стёрся сборкой,
 * `0134` — файл вне журнала, `0143` — отметка старше уже применённой).
 *
 * 03.12.2026 (промт КАРМАНА #1095) это стоило суток: миграция
 * `0143_production_program_nomenclature` не была применена, `db:migrate` отработал
 * с кодом 0 и напечатал «migrations applied», а новый бэкенд (который читает
 * колонки списком, как их строит drizzle) падал на
 * `column "nomenclature_id" does not exist` — 134 раза за три часа, падали
 * экраны остатков и движений по складу.
 *
 * Здесь миграция считается применённой по СЛОТУ (её отметке в журнале) или по
 * хэшу содержимого, а не по отметке времени — см. `migrationRunner.ts`.
 * Дальше, после накатки, идёт сверка схемы: колонки, которые миграции
 * обязаны были создать, читаются из `information_schema`. «Мигратор отработал»
 * — не доказательство; доказательство — колонка на сервере.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { pool } from './db.js';
import {
  applyMigrationPlan,
  ensureMigrationsTable,
  planMigrations,
  readAppliedMigrations,
  readJournal,
  type MigrationClient,
} from './migrationRunner.js';
import { collectSchemaFromMigrations, findSchemaGaps } from './migrationSchema.js';

/** Каталог миграций — рядом с пакетом, а не «где запустили». */
const migrationsFolder = fileURLToPath(new URL('../../drizzle/', import.meta.url));

/** Колонки, которые есть на сервере: таблица → множество колонок. */
async function readLiveColumns(client: MigrationClient): Promise<Map<string, Set<string>>> {
  const { rows } = await client.query(
    `select table_name, column_name from information_schema.columns where table_schema = 'public'`,
  );
  const map = new Map<string, Set<string>>();
  for (const row of rows as { table_name: string; column_name: string }[]) {
    const set = map.get(row.table_name) ?? new Set<string>();
    set.add(row.column_name);
    map.set(row.table_name, set);
  }
  return map;
}

async function main() {
  const journal = readJournal(migrationsFolder);
  const client = await pool.connect();
  try {
    await ensureMigrationsTable(client);
    const applied = await readAppliedMigrations(client);
    const plan = planMigrations(journal, applied);

    console.log(
      `[backend-api] журнал: ${journal.length} миграций, на сервере применено ${plan.applied.length}, к применению ${plan.pending.length}`,
    );
    if (plan.skippedByOldMigrator.length > 0) {
      // Именно этот случай и был аварией 03.12.2026: миграция есть в журнале,
      // но сервер её пропустил (отметка старше последней применённой).
      console.warn(
        `[backend-api] ВНИМАНИЕ: сервер пропустил ${plan.skippedByOldMigrator.length} миграци(й) — их отметка времени старее последней применённой: ${plan.skippedByOldMigrator.map((m) => m.tag).join(', ')}`,
      );
    }

    const result = await applyMigrationPlan(client, plan, (message, meta) => {
      console.log(`[backend-api] ${message}`, meta ?? '');
    });

    // Сверка схемы: колонки, которые создают миграции, должны быть на сервере.
    const files = journal.map((entry) => ({
      tag: entry.tag,
      sql: readFileSync(join(migrationsFolder, `${entry.tag}.sql`), 'utf8'),
    }));
    const expected = collectSchemaFromMigrations(files);
    const expectedItems = [...expected.entries()].flatMap(([table, cols]) =>
      [...cols].map((column) => ({ table, column })),
    );
    const live = await readLiveColumns(client);
    const gaps = findSchemaGaps(expectedItems, live);

    if (gaps.length > 0) {
      const shown = gaps.slice(0, 30).map((g) => `${g.table}.${g.column}`);
      console.error(
        `[backend-api] СХЕМА РАСХОДИТСЯ: ${gaps.length} колонок, которые создают миграции, на сервере нет: ${shown.join(', ')}${gaps.length > shown.length ? ' …' : ''}`,
      );
      console.error(
        '[backend-api] код читает эти колонки списком (drizzle) — чтение упадёт с `column … does not exist`. Тот же класс, что 03.12.2026.',
      );
      process.exitCode = 1;
      return;
    }

    console.log(
      `[backend-api] migrations applied: ${result.applied.length} (из них пропущенных сервером ранее: ${result.skippedByOldMigrator.length}), схема сверена — расхождений нет`,
    );
    if (result.failed.length > 0) {
      for (const failure of result.failed) console.error(`[backend-api] не применена ${failure.tag}: ${failure.error}`);
      process.exitCode = 1;
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(async (e) => {
  console.error(e);
  await pool.end();
  process.exit(1);
});
