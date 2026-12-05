/**
 * Номер своей строки после успешного push'а (промт КАРМАНА #1080, п. F.4).
 *
 * ЗАЧЕМ. База правки клиента — это `last_server_seq` строки: версия, которую
 * клиент видел, когда правил. Сервер сверяет по ней: «база клиента старше
 * серверной копии ⇒ отказ». Если клиент своего номера не знает, база протухает:
 * сервер принял правку и поставил строке свежий номер журнала, а клиент об
 * этом номере ещё не знает (номер придёт только с pull'ом) ⇒ следующая правка
 * той же строки уходит в отказ «серверная копия новее», клиент роняет её с
 * очереди — и правка оператора теряется.
 *
 * Откуда номер берётся:
 *  - pull привозит номер строки (он едет в `last_server_seq` вместе с содержимым);
 *  - push подтверждает строку (`applied_rows[].serverSeq`) — и с этого момента
 *    клиент знает её версию, не дожидаясь pull'а. Между push'ом и pull'ом
 *    клиент может править строку снова, и без номера эта правка ушла бы в отказ
 *    по устареванию.
 *
 * Правило: номер МОЖЕТ только вырасти. Меньший номер не пишем — иначе база
 * клиента откатилась бы назад и правка потеряла бы смысл.
 */

import { SyncTableName } from '@matricarmz/shared';
import { inArray, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { DRIZZLE_TABLE_MAP } from './errorRecovery.js';

/** Сколько id в одном `UPDATE` (потолок параметров SQLite). */
const CHUNK = 400;

/** Строка подтверждения push'а: таблица, строка и её номер на сервере. */
export type AppliedSeqRow = {
  table?: string | null;
  rowId?: string | null;
  row_id?: string | null;
  serverSeq?: number | null;
  server_seq?: number | null;
};

/**
 * Разобрать подтверждение push'а: таблица → (id строки → её номер на сервере).
 *
 * Строки без номера (no-op: сервер не менял строку) пропускаем — там номера нет.
 */
export function collectAppliedSeqs(rows: readonly AppliedSeqRow[] | null | undefined): Map<SyncTableName, Map<string, number>> {
  const out = new Map<SyncTableName, Map<string, number>>();
  for (const row of rows ?? []) {
    const table = String(row?.table ?? '') as SyncTableName;
    const id = String(row?.rowId ?? row?.row_id ?? '');
    if (!table || !id) continue;
    const seq = Number(row?.serverSeq ?? row?.server_seq ?? NaN);
    if (!Number.isFinite(seq) || seq <= 0) continue;
    let bucket = out.get(table);
    if (!bucket) {
      bucket = new Map<string, number>();
      out.set(table, bucket);
    }
    // Номер строки в подтверждении один; если вдруг два — берём свежий.
    const prev = bucket.get(id);
    if (prev == null || seq > prev) bucket.set(id, seq);
  }
  return out;
}

/**
 * Записать номер серверной копии в локальную реплику.
 *
 * Номер только вырастает: `max(локальный, серверный)`. Локальный номер может
 * быть свежее серверного (строка переписана локально после последнего pull'а) —
 * тогда затирать его нельзя.
 */
export async function writeAppliedSeqs(
  db: BetterSQLite3Database,
  table: SyncTableName,
  seqById: Map<string, number>,
): Promise<number> {
  const drizzleTable = DRIZZLE_TABLE_MAP[table];
  if (!drizzleTable || seqById.size === 0) return 0;
  const entries = Array.from(seqById.entries());
  let written = 0;
  for (let i = 0; i < entries.length; i += CHUNK) {
    const chunk = entries.slice(i, i + CHUNK);
    const ids = chunk.map(([id]) => id);
    const cases = sql.join(
      chunk.map(([id, seq]) => sql`when ${drizzleTable.id} = ${id} then ${Number(seq)}`),
      sql.raw(' '),
    );
    await db
      .update(drizzleTable)
      // `coalesce` обязателен: в SQLite скалярный `max(NULL, 5)` — это NULL,
      // то есть номер строки без номера (NULL) потерял бы новый номер.
      .set({ lastServerSeq: sql`max(coalesce(${drizzleTable.lastServerSeq}, 0), coalesce(case ${cases} end, 0))` })
      .where(inArray(drizzleTable.id, ids));
    written += chunk.length;
  }
  return written;
}
