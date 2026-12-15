import { and, inArray, lt, sql } from 'drizzle-orm';

import { db } from '../database/db.js';
import { diagnosticsSnapshots } from '../database/schema.js';
import { describeError, logInfo, logWarn } from '../utils/logger.js';

// Ретенция diagnostics_snapshots (решение владельца 04.09.2026: 90 дней). До этого таблица
// росла с января без единого читателя старых строк — 202 МБ к сентябрю. Режутся только
// scope'ы с известным потребителем «свежего»: server / client (экран диагностики) и
// ai_agent_event (метрики агента). Корпус чата и RAG-факты (ai_agent_chat_corpus,
// ai_agent_rag_fact) — не ретенция, а вопрос «нужны ли вообще» (PENDING §«Спорное»).

export const DEFAULT_DIAGNOSTICS_RETENTION_DAYS = 90;
export const DIAGNOSTICS_RETENTION_SCOPES = ['server', 'client', 'ai_agent_event'] as const;
const DAY_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FIRST_SWEEP_DELAY_MS = 10 * 60 * 1000;

/**
 * Сколько строк сносим за один проход (одна транзакция на порцию).
 *
 * Прежняя уборка была одним `DELETE` на все подходящие строки: на проде (1.5 ГБ RAM, swap
 * нет) это одна большая транзакция и массив из сотен тысяч id в Node. Порциями — короткие
 * транзакции, каждая освобождает замки сразу, и процесс уборки не встаёт колом.
 */
export const DIAGNOSTICS_SWEEP_BATCH_SIZE = 2000;
/** Потолок проходов за один запуск: уборка не должна крутиться вечно, остаток — на следующий день. */
export const DIAGNOSTICS_SWEEP_MAX_BATCHES = 1000;

let timer: NodeJS.Timeout | null = null;

export function parseRetentionDays(raw: string | undefined, name = 'MATRICA_DIAGNOSTICS_RETENTION_DAYS'): number {
  const s = (raw ?? '').trim();
  if (!s) return DEFAULT_DIAGNOSTICS_RETENTION_DAYS;
  if (!/^\d+$/.test(s) || Number(s) < 1) throw new Error(`${name}: ожидается целое число дней ≥ 1, получено "${s}"`);
  return Number(s);
}

export function retentionCutoffMs(now: number, days: number): number {
  return now - days * DAY_MS;
}

/**
 * Снос снимков старше порога — порциями.
 *
 * Правило владельца (какие scope'ы и сколько дней) задаёт вызывающий: здесь только механика
 * «снести всё старше порога из этих scope'ов». Каждая порция — отдельная транзакция.
 */
export async function deleteDiagnosticsSnapshotsOlderThan(opts: {
  scopes?: readonly string[];
  cutoff: number;
  batchSize?: number;
  maxBatches?: number;
}): Promise<{ removed: number; batches: number }> {
  const scopes = [...(opts.scopes ?? DIAGNOSTICS_RETENTION_SCOPES)].map((s) => String(s).trim()).filter(Boolean);
  if (scopes.length === 0) return { removed: 0, batches: 0 };
  const batchSize = Math.max(1, Math.floor(opts.batchSize ?? DIAGNOSTICS_SWEEP_BATCH_SIZE));
  const maxBatches = Math.max(1, Math.floor(opts.maxBatches ?? DIAGNOSTICS_SWEEP_MAX_BATCHES));

  let removed = 0;
  let batches = 0;
  while (batches < maxBatches) {
    const doomed = await db
      .select({ id: diagnosticsSnapshots.id })
      .from(diagnosticsSnapshots)
      .where(and(inArray(diagnosticsSnapshots.scope, scopes), lt(diagnosticsSnapshots.createdAt, opts.cutoff)))
      .limit(batchSize);
    if (doomed.length === 0) break;
    const gone = await db
      .delete(diagnosticsSnapshots)
      .where(inArray(diagnosticsSnapshots.id, doomed.map((row) => row.id)))
      .returning({ id: diagnosticsSnapshots.id });
    removed += gone.length;
    batches += 1;
    // Последняя порция была неполной — под порогом больше нечего сносить.
    if (doomed.length < batchSize) break;
  }
  return { removed, batches };
}

/** Что в таблице: по каждому scope — строки, байты payload'ов, самая старая и самая новая строка. */
export type DiagnosticsScopeSummary = {
  scope: string;
  rows: number;
  bytes: number;
  oldestAt: number | null;
  newestAt: number | null;
};

/**
 * Сводка по таблице — чтобы «что в ней лежит» было измеримым, а не «заметили по месту».
 *
 * Считает полный проход по таблице (сумма длин payload'ов), поэтому зовётся из инструмента
 * владельца, а не из суточного джоба: джоб на боксе с 1.5 ГБ RAM лишний скан не нужен.
 */
export async function summarizeDiagnosticsSnapshots(): Promise<DiagnosticsScopeSummary[]> {
  const rows = await db
    .select({
      scope: diagnosticsSnapshots.scope,
      rows: sql<number>`count(*)::int`,
      bytes: sql<string>`coalesce(sum(octet_length(${diagnosticsSnapshots.payloadJson})), 0)::bigint`,
      oldestAt: sql<string | null>`min(${diagnosticsSnapshots.createdAt})`,
      newestAt: sql<string | null>`max(${diagnosticsSnapshots.createdAt})`,
    })
    .from(diagnosticsSnapshots)
    .groupBy(diagnosticsSnapshots.scope);

  return rows.map((row) => ({
    scope: String(row.scope ?? ''),
    rows: Number(row.rows ?? 0),
    bytes: Number(row.bytes ?? 0),
    oldestAt: row.oldestAt == null ? null : Number(row.oldestAt),
    newestAt: row.newestAt == null ? null : Number(row.newestAt),
  }));
}

/** Сколько строк попадёт под снос по правилу «старше порога» (без самого сноса). */
export async function countDiagnosticsSnapshotsOlderThan(opts: { scopes?: readonly string[]; cutoff: number }): Promise<number> {
  const scopes = [...(opts.scopes ?? DIAGNOSTICS_RETENTION_SCOPES)].map((s) => String(s).trim()).filter(Boolean);
  if (scopes.length === 0) return 0;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(diagnosticsSnapshots)
    .where(and(inArray(diagnosticsSnapshots.scope, scopes), lt(diagnosticsSnapshots.createdAt, opts.cutoff)));
  return Number(row?.n ?? 0);
}

/**
 * Суточная уборка по правилу владельца: 90 дней (или `MATRICA_DIAGNOSTICS_RETENTION_DAYS`)
 * по scope'ам `server` / `client` / `ai_agent_event`.
 *
 * Само правило не меняется — меняется только механика (порциями) и появляется счётчик проходов
 * в логе. Правило владельца 04.09.2026 — 90 дней по этим трём scope'ам.
 */
export async function sweepDiagnosticsSnapshots(now = Date.now()): Promise<number> {
  const days = parseRetentionDays(process.env.MATRICA_DIAGNOSTICS_RETENTION_DAYS);
  const cutoff = retentionCutoffMs(now, days);
  const { removed, batches } = await deleteDiagnosticsSnapshotsOlderThan({ scopes: DIAGNOSTICS_RETENTION_SCOPES, cutoff });
  if (removed > 0) logInfo('diagnostics_snapshots retention', { removed, batches, days, scopes: DIAGNOSTICS_RETENTION_SCOPES.join(',') });
  return removed;
}

export function startDiagnosticsRetentionJob() {
  if (timer) return;
  // Кривое значение должно уронить старт, а не молча оставить таблицу расти.
  parseRetentionDays(process.env.MATRICA_DIAGNOSTICS_RETENTION_DAYS);
  const tick = () => {
    sweepDiagnosticsSnapshots().catch((e) => logWarn('diagnostics_snapshots retention failed', describeError(e)));
  };
  timer = setInterval(tick, SWEEP_INTERVAL_MS);
  timer.unref?.();
  setTimeout(tick, FIRST_SWEEP_DELAY_MS).unref?.();
}

export function stopDiagnosticsRetentionJob() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
