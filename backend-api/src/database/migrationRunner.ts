/**
 * Мигратор проекта: миграция применяется по СЛОТУ (её отметке в журнале), а не
 * по правилу drizzle «только новее последней применённой».
 *
 * ─────────────────────────────────────────────────────────────────────────
 * ЧТО БЫЛО (промт КАРМАНА #1095, инцидент 03.12.2026)
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Штатный `drizzle-orm` (pg-core, `dialect.migrate`) выбирает миграции так:
 *
 * ```js
 * const lastDbMigration = (await session.all(
 *   sql`select id, hash, created_at from drizzle.__drizzle_migrations order by created_at desc limit 1`))[0];
 * for (const migration of migrations) {
 *   if (!lastDbMigration || Number(lastDbMigration.created_at) < migration.folderMillis) { … применить … }
 * }
 * ```
 *
 * То есть «применить» = «отметка миграции НОВЕЕ отметки последней применённой».
 * Миграция, добавленная в `main` позже, но сгенерированная РАНЬШЕ последней
 * применённой, отметкой «старше» ⇒ мигратор её пропускает — и больше никогда
 * не применит: как только в журнале появится запись с более новой отметкой,
 * правило «только новее последней применённой» снова её пропустит.
 *
 * Так в проде пропала миграция `0143_production_program_nomenclature`
 * (две колонки `nomenclature_id`/`nomenclature_name` в
 * `erp_production_program_rows`): её отметка времени была старше уже применённой
 * `0144`. `db:migrate` отработал с кодом выхода 0 и напечатал «migrations
 * applied» — а колонок на сервере не было. Новый бэкенд читает эти колонки
 * списком (как строит drizzle), и любое чтение строк производственной программы
 * падало с `column "nomenclature_id" does not exist`.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * КАК ТЕПЕРЬ
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Миграция считается применённой, если на сервере есть запись журнала:
 *   - с той же отметкой времени (`created_at` = слот миграции) — это основной
 *     признак: drizzle пишет `created_at` = `folderMillis` при применении, и он
 *     не зависит от того, как файл прочитан (LF/CRLF) и правился ли он после;
 *   - или с тем же хэшем содержимого (`hash` = sha256 файла) — страховка на
 *     случай, если отметку переставили при пересборке журнала.
 *
 * Если ни того, ни другого нет — миграция НЕ применена, и она применяется
 * сейчас, даже если её отметка старее последней применённой (та самая
 * «пропущенная» миграция). Порядок — по журналу: сначала «должники» (те, чья
 * отметка старее последней применённой), потом обычная пачка.
 *
 * Почему это безопасно:
 *   - каждая миграция применяется в своей транзакции: упавшая откатывается
 *     целиком, «наполовину применённой» миграции не бывает;
 *   - миграция «из долга», чей DDL уже не нужен (заменён более поздней),
 *     обычно аддитивна ⇒ применение лишней колонки безвредно; если же она
 *     падает — runner падает с точным именем файла, а не «молча»;
 *   - после накатки сверяется схема (см. `schemaMigrationCheck.ts`): колонки,
 *     которые миграция обязана была создать, читаются из `information_schema`.
 *
 * Отдельная проверка «каждая миграция журнала применена» — это и есть тот
 * признак, который отсутствовал в инциденте: `db:migrate` печатал «applied»,
 * а миграция не была применена.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Запись журнала миграций в базе (`drizzle.__drizzle_migrations`). */
export type AppliedMigration = {
  id: number;
  hash: string;
  createdAt: number;
};

/** Миграция журнала: тег, отметка времени, хэш и куски SQL. */
export type JournalMigration = {
  /** Тег журнала (= имя файла без `.sql`). */
  tag: string;
  /** Отметка времени в журнале (`when`) — слот миграции. */
  when: number;
  /** sha256 содержимого файла. */
  hash: string;
  /** Куски SQL (файл разбит маркером `--> statement-breakpoint`). */
  statements: string[];
};

/** План накатки: что применять, что уже применено, что пропустил старый мигратор. */
export type MigrationPlan = {
  /** К применению — в порядке журнала. */
  pending: JournalMigration[];
  /**
   * Из `pending` — те, чья отметка старее последней применённой на сервере.
   * Их пропускал старый мигратор (инцидент 03.12.2026 с `0143`).
   */
  skippedByOldMigrator: JournalMigration[];
  /** Уже применённые на сервере. */
  applied: JournalMigration[];
  /** Максимальная отметка среди применённых на сервере (0 — сервер пуст). */
  maxAppliedAt: number;
};

/** Журнал миграций в виде, в котором его читает drizzle. */
export type JournalEntry = { idx: number; when: number; tag: string; breakpoints?: boolean };

/**
 * Читает журнал и файлы миграций из каталога.
 *
 * Свой читатель, а не `readMigrationFiles` из drizzle: нужен тег миграции
 * (в отчётности и в сообщениях об ошибке) и порядок «как в журнале».
 */
export function readJournal(folder: string): JournalMigration[] {
  const journalPath = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: JournalEntry[] };
  return journal.entries.map((entry) => {
    const file = join(folder, `${entry.tag}.sql`);
    const raw = readFileSync(file, 'utf8');
    return {
      tag: entry.tag,
      when: Number(entry.when),
      hash: createHash('sha256').update(raw).digest('hex'),
      statements: raw.split('--> statement-breakpoint').map((s) => s),
    };
  });
}

/** Теги всех файлов миграций каталога (без `.sql`). */
export function listMigrationFiles(folder: string): string[] {
  return readdirSync(folder)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.replace(/\.sql$/, ''));
}

/**
 * Признак «миграция уже применена на сервере».
 *
 * Два независимых признака (слот и хэш) — чтобы ни перестановка отметок в
 * журнале, ни правка файла миграции после её применения не заставляли мигратор
 * применять её повторно.
 */
export function isMigrationApplied(entry: JournalMigration, applied: AppliedMigration[]): boolean {
  return applied.some((a) => a.createdAt === entry.when || a.hash === entry.hash);
}

/**
 * План накатки: что применять, что уже применено, что старый мигратор
 * пропустил.
 *
 * Чистая функция — без базы; её и проверяет тест (инцидент 03.12.2026 —
 * в тесте как раз).
 */
export function planMigrations(journal: JournalMigration[], applied: AppliedMigration[]): MigrationPlan {
  const maxAppliedAt = applied.reduce((max, a) => Math.max(max, a.createdAt), 0);
  const alreadyApplied: JournalMigration[] = [];
  const pending: JournalMigration[] = [];
  for (const entry of journal) {
    if (isMigrationApplied(entry, applied)) alreadyApplied.push(entry);
    else pending.push(entry);
  }
  return {
    pending,
    skippedByOldMigrator: pending.filter((m) => maxAppliedAt > 0 && m.when <= maxAppliedAt),
    applied: alreadyApplied,
    maxAppliedAt,
  };
}

/** Итог накатки — для отчёта и для сообщения об ошибке. */
export type ApplyResult = {
  /** Теги применённых миграций (в порядке применения). */
  applied: string[];
  /** Теги «должников» — пропущенных старым мигратором (применены сейчас). */
  skippedByOldMigrator: string[];
  /** Теги, которые не удалось применить (с причиной). */
  failed: { tag: string; error: string }[];
};

/** Минимальный интерфейс клиента PostgreSQL, нужный мигратору. */
export type MigrationClient = {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
};

const MIGRATIONS_SCHEMA = 'drizzle';
const MIGRATIONS_TABLE = '__drizzle_migrations';

/** Читает применённые миграции с сервера. */
export async function readAppliedMigrations(client: MigrationClient): Promise<AppliedMigration[]> {
  const { rows } = await client.query(
    `select id, hash, created_at from "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}" order by id`,
  );
  return (rows as { id: unknown; hash: unknown; created_at: unknown }[]).map((r) => ({
    id: Number(r.id),
    hash: String(r.hash ?? ''),
    createdAt: Number(r.created_at ?? 0),
  }));
}

/** Создаёт таблицу журнала миграций, если её нет (как это делает drizzle). */
export async function ensureMigrationsTable(client: MigrationClient): Promise<void> {
  await client.query(`CREATE SCHEMA IF NOT EXISTS "${MIGRATIONS_SCHEMA}"`);
  await client.query(
    `CREATE TABLE IF NOT EXISTS "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}" ("id" SERIAL PRIMARY KEY, "hash" text NOT NULL, "created_at" bigint)`,
  );
}

/**
 * Применяет миграции по плану.
 *
 * Порядок: сначала «должники» (отметка старее последней применённой — их
 * пропустил старый мигратор), потом обычная пачка. Каждая миграция — в своей
 * транзакции: упавшая откатывается целиком и не тянет за собой остальные.
 */
export async function applyMigrationPlan(
  client: MigrationClient & { release?: () => void },
  plan: MigrationPlan,
  onLog?: (message: string, meta?: Record<string, unknown>) => void,
): Promise<ApplyResult> {
  const result: ApplyResult = { applied: [], skippedByOldMigrator: [], failed: [] };
  const order = [...plan.skippedByOldMigrator, ...plan.pending.filter((m) => !plan.skippedByOldMigrator.includes(m))];

  for (const migration of order) {
    const isDebt = plan.skippedByOldMigrator.includes(migration);
    try {
      await client.query('BEGIN');
      for (const statement of migration.statements) {
        const sql = statement.trim();
        if (!sql) continue;
        await client.query(sql);
      }
      await client.query(
        `insert into "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}" ("hash", "created_at") values ($1, $2)`,
        [migration.hash, migration.when],
      );
      await client.query('COMMIT');
      result.applied.push(migration.tag);
      if (isDebt) result.skippedByOldMigrator.push(migration.tag);
      onLog?.('migration applied', { tag: migration.tag, outOfOrder: isDebt });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      const message = e instanceof Error ? e.message : String(e);
      result.failed.push({ tag: migration.tag, error: message });
      onLog?.('migration failed', { tag: migration.tag, error: message, outOfOrder: isDebt });
      if (isDebt) continue; // «долж» не должен закрывать обычные миграции
      throw new Error(`миграция ${migration.tag} не применилась: ${message}`);
    }
  }
  return result;
}
