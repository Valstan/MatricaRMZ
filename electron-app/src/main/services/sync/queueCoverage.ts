/**
 * Покрытие очереди машины в снимке диагностики.
 *
 * Зачем: снимок клиента перечислял семь таблиц (`entity_types`, `entities`,
 * `attribute_defs`, `attribute_values`, `operations`, `erp_engine_inventory_lines`,
 * `audit_log`), а очередь машины живёт во всех таблицах контракта. Разбор «по
 * таблицам» у сервера получался **по построению неполным**: строка, застрявшая в
 * `chat_messages`, `notes`, `erp_contract_payment_slots`, `erp_contract_payments` или
 * `erp_engine_cards`, серверу не видна вообще — ни тревога, ни автолечение.
 *
 * Инцидент 04.12.2026 (промт КАРМАНА #1164, машина `COMPUTER`): сервер отверг этой
 * машине 2 строки `erp_contract_payment_slots` («серверная копия строки новее»), а
 * тревога показала только `audit_log: 1` — таблицы отказа в снимке не было, и разбор
 * уводил не туда. Этот класс уже был назван советом 25.11.2026
 * (`docs/council/2026-11-25-sync-stuck-queue-inventory-lines/`): «в снимке нет таблицы
 * ⇒ сервер не видит этот класс». Тогда закрыли две таблицы — а перечисление осталось,
 * и класс вернулся на каждой новой таблице контракта.
 *
 * Правило одно на клиенте: **какие таблицы в очереди** — это список пробы очереди
 * (`sync/localPending.ts`, по факту: все таблицы с колонками `sync_status` и
 * `updated_at`), и снимок берёт тот же список. Никакого второго перечисления.
 *
 * Считаем сырым SQL через `SqlExecutor` — тот же шов, что у пробы очереди: он работает
 * и на десктопе (better-sqlite3), и на планшете (async-исполнитель), и в браузере.
 */
import { STUCK_PENDING_MINUTES, stuckPendingCutoffSince } from '@matricarmz/shared';

import type { SqlExecutor } from '../../database/sqlExecutor.js';
import { deferredRowFilter, listStuckProbeTables } from './localPending.js';

/** Счёт по одной таблице очереди. */
export type QueueTableStat = {
  /** Строк в `pending` (живых, без надгробий) — сколько ждёт отправки. */
  pendingCount: number;
  /** Строк в `error` — сервер отверг, строка помечена карантином. */
  errorCount: number;
  /** Строк в `pending` старше порога — их машина не отдаёт. */
  stuckCount: number;
  /** Когда застряла самая старая из них (unix-мс). */
  oldestPendingAt: number | null;
};

/** Покрытие очереди по таблицам: имя таблицы → счёт. */
export type QueueCoverage = Record<string, QueueTableStat>;

function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/**
 * Счёт по одной таблице. `deleted_at` есть не у всякой таблицы реплики, поэтому
 * запрос с ним — первый, а без него — запасной: таблица без `deleted_at` посчитается
 * целиком (удалённых у неё и не бывает).
 */
async function countQueueTable(
  exec: SqlExecutor,
  table: string,
  cutoff: number,
): Promise<QueueTableStat> {
  const deferred = deferredRowFilter(table);
  const base = `
    SELECT
      coalesce(sum(case when sync_status = 'pending' then 1 else 0 end), 0) AS pendingCount,
      coalesce(sum(case when sync_status = 'error' then 1 else 0 end), 0) AS errorCount,
      coalesce(sum(case when sync_status = 'pending' and updated_at is not null and updated_at < ? then 1 else 0 end), 0) AS stuckCount,
      min(case when sync_status = 'pending' and updated_at is not null and updated_at < ? then updated_at end) AS oldestPendingAt
    FROM ${quoteIdent(table)} WHERE 1 = 1${deferred}`;
  const withDeleted = `
    SELECT
      coalesce(sum(case when sync_status = 'pending' and deleted_at is null then 1 else 0 end), 0) AS pendingCount,
      coalesce(sum(case when sync_status = 'error' and deleted_at is null then 1 else 0 end), 0) AS errorCount,
      coalesce(sum(case when sync_status = 'pending' and updated_at is not null and updated_at < ? then 1 else 0 end), 0) AS stuckCount,
      min(case when sync_status = 'pending' and updated_at is not null and updated_at < ? then updated_at end) AS oldestPendingAt
    FROM ${quoteIdent(table)} WHERE deleted_at is null${deferred}`;
  const params = [cutoff, cutoff];
  let row: Record<string, unknown> | undefined;
  try {
    row = await exec.get<Record<string, unknown>>(withDeleted, params);
  } catch {
    row = await exec.get<Record<string, unknown>>(base, params);
  }
  const oldest = row?.oldestPendingAt == null ? null : Number(row.oldestPendingAt);
  return {
    pendingCount: Math.max(0, Number(row?.pendingCount ?? 0) || 0),
    errorCount: Math.max(0, Number(row?.errorCount ?? 0) || 0),
    stuckCount: Math.max(0, Number(row?.stuckCount ?? 0) || 0),
    oldestPendingAt: oldest != null && Number.isFinite(oldest) ? oldest : null,
  };
}

/**
 * Покрытие очереди по таблицам — те же таблицы, что считает проба очереди на машине.
 *
 * `skipTables` — таблицы, которые снимок уже описал сам (типизированные секции):
 * они считаются там, чтобы не считать дважды.
 *
 * Пока идёт пересборка реплики, push не идёт: строки, появившиеся после её начала,
 * ждут конца пересборки, а не застряли (промт КАРМАНА #675 — PC78). Отсрочка та же,
 * что у пробы очереди: отсечка опускается к «началу пересборки минус порог».
 */
export async function countQueueCoverage(
  exec: SqlExecutor,
  opts?: {
    now?: number;
    minutes?: number;
    rebuildStartedAt?: number | null;
    skipTables?: readonly string[];
  },
): Promise<QueueCoverage> {
  const now = opts?.now ?? Date.now();
  const minutes = opts?.minutes ?? STUCK_PENDING_MINUTES;
  const cutoff = stuckPendingCutoffSince(now, minutes, opts?.rebuildStartedAt ?? null);
  const skip = new Set((opts?.skipTables ?? []).map((t) => String(t)));
  const tables = await listStuckProbeTables(exec);
  const coverage: QueueCoverage = {};
  for (const table of tables) {
    const name = String(table);
    if (skip.has(name)) continue;
    try {
      coverage[name] = await countQueueTable(exec, name, cutoff);
    } catch {
      // Таблица могла переехать/пересобраться — молча пропускаем её: счётчик врёт
      // меньше, чем падает весь снимок.
    }
  }
  return coverage;
}
