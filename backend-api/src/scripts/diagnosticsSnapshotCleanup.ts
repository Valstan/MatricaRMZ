/**
 * Замер и уборка снимков диагностики (`diagnostics_snapshots`).
 *
 * Зачем. Таблица — общая свалка: серверные и клиентские снимки, телеметрия ИИ, корпус чата.
 * Правило хранения владельца (04.09.2026) — 90 дней по трём scope'ам (`server`, `client`,
 * `ai_agent_event`); остальные scope'ы живут без правила. На 07.12.2026 таблица — 231 597
 * строк / 228 МБ, и по журналу не видно, что именно в ней лежит и сколько освободится.
 *
 * Этот инструмент даёт владельцу цифры и безопасный путь уборки:
 *   * сухой прогон по умолчанию — только отчёт, ничего не сносится;
 *   * `--apply` — снос порциями по правилу «старше N суток» (или по 90 дням);
 *   * `--vacuum-full` — отдельный явный флаг: место на диске возвращает только VACUUM FULL,
 *     и он переписывает таблицу под замком (на проде это окно недоступности таблицы).
 *
 *   pnpm -F @matricarmz/backend-api diagnostics:snapshots
 *   pnpm -F @matricarmz/backend-api diagnostics:snapshots:apply
 *   pnpm -F @matricarmz/backend-api diagnostics:snapshots:apply -- --scope=ai_agent_rag_fact --older-than-days=30
 */
import 'dotenv/config';

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sql } from 'drizzle-orm';

import { db, pool } from '../database/db.js';
import {
  countDiagnosticsSnapshotsOlderThan,
  deleteDiagnosticsSnapshotsOlderThan,
  DIAGNOSTICS_RETENTION_SCOPES,
  parseRetentionDays,
  retentionCutoffMs,
  summarizeDiagnosticsSnapshots,
} from '../services/diagnosticsRetentionService.js';

export type CleanupArgs = {
  /** Сносить ли (без этого флага — сухой прогон). */
  apply: boolean;
  /** Переписать таблицу после сноса, чтобы место вернулось на диск. */
  vacuumFull: boolean;
  /** Scope'ы, из которых сносим. Пусто — правило владельца (server/client/ai_agent_event). */
  scopes: string[];
  /** Сколько суток хранить. null — по правилу владельца (90 дней или env). */
  days: number | null;
};

/** Разбор флагов запуска — чистая функция, чтобы правила проверялись тестом, а не глазом. */
export function parseCleanupArgs(argv: string[]): CleanupArgs {
  const scopes: string[] = [];
  let apply = false;
  let vacuumFull = false;
  let days: number | null = null;

  for (const arg of argv) {
    const raw = String(arg);
    // pnpm передаёт разделитель `--` в скрипт как есть (`pnpm run x -- --flag`) — это не флаг.
    if (raw === '--') continue;
    if (raw === '--apply') {
      apply = true;
      continue;
    }
    if (raw === '--vacuum-full') {
      vacuumFull = true;
      continue;
    }
    if (raw.startsWith('--older-than-days=')) {
      const value = raw.slice('--older-than-days='.length).trim();
      if (!/^\d+$/.test(value) || Number(value) < 1) {
        throw new Error(`--older-than-days: ожидается целое число суток ≥ 1, получено "${value}"`);
      }
      days = Number(value);
      continue;
    }
    if (raw.startsWith('--scope=')) {
      for (const part of raw.slice('--scope='.length).split(',')) {
        const scope = part.trim();
        if (scope && !scopes.includes(scope)) scopes.push(scope);
      }
      continue;
    }
    throw new Error(`неизвестный флаг: "${raw}"`);
  }

  return { apply, vacuumFull, scopes: scopes.length > 0 ? scopes : [...DIAGNOSTICS_RETENTION_SCOPES], days };
}

const mb = (bytes: number) => (bytes / 1048576).toFixed(1);
const stamp = (ms: number | null) => (ms == null ? '—' : `${new Date(ms).toISOString().replace('T', ' ').slice(0, 19)} UTC`);

async function tableSize(): Promise<{ bytes: number; pretty: string }> {
  const r = await db.execute(sql`select pg_total_relation_size('diagnostics_snapshots')::bigint as bytes`);
  const bytes = Number((r.rows?.[0] as { bytes?: unknown } | undefined)?.bytes ?? 0) || 0;
  return { bytes, pretty: `${mb(bytes)} МБ` };
}

async function printReport() {
  const summary = await summarizeDiagnosticsSnapshots();
  const size = await tableSize();

  console.log('');
  console.log('scope                     строк        МБ  самая старая              самая новая');
  console.log('---------------------- --------- ---------  ------------------------  ------------------------');
  let totalRows = 0;
  let totalBytes = 0;
  for (const row of summary.sort((a, b) => b.bytes - a.bytes)) {
    totalRows += row.rows;
    totalBytes += row.bytes;
    console.log(
      `${row.scope.padEnd(22)} ${String(row.rows).padStart(9)} ${mb(row.bytes).padStart(9)}  ${stamp(row.oldestAt)}  ${stamp(row.newestAt)}`,
    );
  }
  console.log('---------------------- --------- ---------');
  console.log(
    `${'ИТОГО'.padEnd(22)} ${String(totalRows).padStart(9)} ${mb(totalBytes).padStart(9)}   таблица на диске: ${size.pretty}`,
  );
  return { totalRows, totalBytes, size };
}

async function main() {
  const args = parseCleanupArgs(process.argv.slice(2));
  const days = args.days ?? parseRetentionDays(process.env.MATRICA_DIAGNOSTICS_RETENTION_DAYS);
  const cutoff = retentionCutoffMs(Date.now(), days);

  const dbRow = await db.execute(sql`select current_database() as name`);
  const dbName = String((dbRow.rows?.[0] as { name?: unknown } | undefined)?.name ?? '?');

  console.log(`база: ${dbName}`);
  console.log(args.apply ? 'режим: СНОС (--apply)' : 'режим: сухой прогон (ничего не сносится)');

  await printReport();

  const doomed = await countDiagnosticsSnapshotsOlderThan({ scopes: args.scopes, cutoff });
  console.log('');
  console.log(`под правило (${days} суток) попадает: ${doomed} строк, scope'ы: ${args.scopes.join(', ')}`);

  if (!args.apply) {
    console.log('');
    console.log('сухой прогон — ничего не снесено. Повторите с --apply.');
    await pool.end();
    return;
  }

  if (doomed === 0) {
    console.log('');
    console.log('сносить нечего.');
    await pool.end();
    return;
  }

  console.log('');
  const { removed, batches } = await deleteDiagnosticsSnapshotsOlderThan({ scopes: args.scopes, cutoff });
  console.log(`снято: ${removed} строк за ${batches} проход(ов)`);
  await printReport();

  if (args.vacuumFull) {
    console.log('');
    console.log('VACUUM FULL: таблица переписывается — место на диске вернётся после этого (окно недоступности таблицы).');
    try {
      // VACUUM не идёт в транзакции — зовём пул напрямую, без обёртки драйвера.
      await pool.query('vacuum full diagnostics_snapshots');
      const size = await tableSize();
      console.log(`VACUUM FULL выполнен, таблица на диске: ${size.pretty}`);
    } catch (e) {
      console.error(`VACUUM FULL не выполнен: ${String(e)}`);
      console.error('Место на диске вернётся позже: DELETE освобождает пространство для новых строк, а наружу его отдаёт VACUUM FULL.');
    }
  } else {
    console.log('');
    console.log('VACUUM FULL не выполнялся (нужен явный --vacuum-full): снос освободил место в файле, но наружу его не отдал.');
  }

  await pool.end();
}

/** Импорт ради функции не должен запускать уборку. */
function isEntryPoint(): boolean {
  const argv = process.argv[1];
  if (!argv) return false;
  try {
    return realpathSync(resolve(argv)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch(async (e) => {
    console.error(e);
    await pool.end().catch(() => undefined);
    process.exit(1);
  });
}
