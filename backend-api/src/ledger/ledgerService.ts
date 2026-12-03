import { hashTxPayload, LedgerTableName, type LedgerSignedTx, type LedgerTxPayload } from '@matricarmz/ledger';
import { SyncTableRegistry, type SyncTableName } from '@matricarmz/shared';
import { inArray, sql } from 'drizzle-orm';

import { db } from '../database/db.js';
import { ledgerTxIndex, releaseRegistry } from '../database/schema.js';
import { PG_SYNC_TABLES } from '../services/sync/pgSyncTables.js';

/**
 * Журнал изменений в PostgreSQL (план docs/plans/_archive/ledger-journal-in-pg-2026-09.md).
 *
 * До 2026-09 здесь была цепочка блоков на диске: подпись, шифрование строк, проекция
 * state.json, чекпоинты. Клиенты её не читали (снапшот и инкремент идут из PG), а в пути
 * записи она стоила переписывания всей проекции на каждый блок (M79, M105) и гонок
 * писателей (M104). Решение владельца 05.09.2026: истина — PG, история — журнал в PG.
 *
 * Имена функций сохранены (signAndAppend*, getLedgerLastSeq, queryState) — это фасад,
 * через который пишут все сервисы и скрипты; семантика:
 *  - номер (seq) выдаёт SEQUENCE ledger_seq под advisory-lock одной константы на оба
 *    инстанса: порядок номеров = порядок записи, как давал файловый замок цепочки;
 *  - строка журнала несёт открытый текст payload СО штампом last_server_seq и актора;
 *  - `applied` = число записанных транзакций, `blockHeight` = 0 (поле оставлено в ответах
 *    ради формы контракта /ledger/tx/submit).
 */

// Один ключ на всю базу: писатели журнала сериализуются, как раньше замком .ledger.lock.
const LEDGER_LOCK_KEY = 7_311_2026;

/** Столько раз пробуем заново, если номер уже занят (см. `ensureSequenceAheadOfJournal`). */
const SEQ_RETRIES = 3;

export type LedgerAppendResult = { applied: number; lastSeq: number; blockHeight: number; signed: LedgerSignedTx[] };

/**
 * Как журнал ставит номер на PG-строку.
 *
 * `stampRows: true` (по умолчанию) — журнал штампует строку сам (`stampRowSeq`).
 * Нужен прямым писателям: склад, BOM, дедуп деталей, maintenance-скрипты — они
 * пишут строку в БД САМИ и потом журналируют её; без штампа их правки уезжают
 * клиентам только полным pull'ом (GOTCHAS M38).
 *
 * `stampRows: false` — канонический путь (`writeSyncChanges`): строку пишет
 * `applyPushBatch`, и номер ставит ОН — только той строке, которую РЕАЛЬНО
 * применил.
 *
 * Почему канонический путь штамп журнала отключает (промт КАРМАНА #1087, разбор
 * ветки `fix/draft-seq-stamp-1080`): `stampRowSeq` ставил номер ДО сверки
 * конфликта, поэтому номер серверной копии всегда оказывался свежее базы клиента
 * ⇒ отказ по устареванию срабатывал на КАЖДОМ обновлении уже отправленной строки,
 * а номер ОТВЕРГНУТОЙ строки уезжал вперёд — база клиента протухала навсегда.
 *
 * Замер на проде (03.12.2026, ПК76/оператор sapegin): строка черновика
 * `21a5915f-d863-5fb6-8968-730a37b253b5` — в журнале 55 записей (22 `upsert` и 33
 * `delete`, чередующихся), последняя — `delete`, а строка на сервере ЖИВА, и её
 * `last_server_seq` равен номеру именно этого отвергнутого `delete`. То есть
 * отвергнутая строка увозила номер журнала на сервере, и следующий push клиента
 * сравнивался с номером, который клиент никогда не видел ⇒ вечный отказ.
 *
 * Для ПРИНЯТОЙ строки поведение не меняется: `applyPushBatch` проставляет ей тот
 * же номер журнала (`updateSeqAndCollect` → `applyLastServerSeq`).
 */
export type LedgerAppendOptions = {
  /** Штамповать номер журнала на PG-строку (`stampRowSeq`). По умолчанию — да. */
  stampRows?: boolean;
};

/**
 * Поднять `ledger_seq` до максимума журнала, если последовательность отстала.
 *
 * Отставание возможно ровно в одном случае — когда в таблицу писал КТО-ТО ЕЩЁ, минуя
 * последовательность. При выкате 2026-09 это была снятая цепочка блоков: она держала свой
 * счётчик в `index.json`, и пока старая сборка ещё работала, её номера продолжали ложиться в
 * `ledger_tx_index`. Номер — первичный ключ, поэтому совпадение роняло бы весь append.
 * Самолечение делает это восстановимым состоянием, а не отказом: подняли счётчик — и пишем
 * дальше. Дыры в номерах безвредны: курсор pull'а идёт по фактическому максимуму таблицы.
 */
async function ensureSequenceAheadOfJournal(): Promise<void> {
  await db.execute(
    sql`select setval('ledger_seq', greatest((select last_value from ledger_seq), (select coalesce(max(server_seq), 0) from ledger_tx_index)), true)`,
  );
}

/** Занятый номер журнала: PostgreSQL 23505 по первичному ключу `ledger_tx_index`. */
function isDuplicateSeqError(e: unknown): boolean {
  let cur: unknown = e;
  for (let depth = 0; cur && depth < 5; depth += 1) {
    const err = cur as { code?: unknown; constraint?: unknown; message?: unknown; cause?: unknown };
    if (String(err.code ?? '') === '23505') {
      const where = `${String(err.constraint ?? '')} ${String(err.message ?? '')}`;
      return where.includes('ledger_tx_index') || String(err.constraint ?? '') === '';
    }
    cur = err.cause;
  }
  return false;
}

function payloadRow(tx: LedgerSignedTx): Record<string, unknown> {
  if (tx.row) return { ...tx.row, last_server_seq: tx.seq };
  return {
    id: tx.row_id,
    deleted_at: tx.type === 'delete' ? tx.ts : null,
    updated_at: tx.ts,
    last_server_seq: tx.seq,
  };
}

function rowIdOf(tx: LedgerTxPayload): string {
  return String((tx.row as Record<string, unknown> | undefined)?.id ?? tx.row_id ?? '');
}

export async function signAndAppendDetailed(
  payloads: LedgerTxPayload[],
  opts: LedgerAppendOptions = {},
): Promise<LedgerAppendResult> {
  if (payloads.length === 0) return { applied: 0, lastSeq: await getLedgerLastSeq(), blockHeight: 0, signed: [] };
  for (const p of payloads) {
    if (!rowIdOf(p)) throw new Error(`ledger_tx_without_row_id: ${String(p.table)}`);
  }
  const now = Date.now();
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= SEQ_RETRIES; attempt += 1) {
    try {
      const signed = await appendBatch(payloads, now, opts);
      return { applied: signed.length, lastSeq: signed.at(-1)?.seq ?? 0, blockHeight: 0, signed };
    } catch (e) {
      // Занятый номер — единственная ошибка, которую лечим сами: поднимаем счётчик и пишем
      // заново. Всё остальное (валидация, FK, обрыв связи) отдаём наверх как было.
      if (!isDuplicateSeqError(e) || attempt === SEQ_RETRIES) throw e;
      lastError = e;
      await ensureSequenceAheadOfJournal();
    }
  }
  throw lastError;
}

async function appendBatch(
  payloads: LedgerTxPayload[],
  now: number,
  opts: LedgerAppendOptions = {},
): Promise<LedgerSignedTx[]> {
  return await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LEDGER_LOCK_KEY})`);
    const seqRes = await tx.execute(sql`select nextval('ledger_seq')::bigint as seq from generate_series(1, ${payloads.length})`);
    const seqs = (seqRes.rows as Array<{ seq: unknown }>).map((r) => Number(r.seq));
    if (seqs.length !== payloads.length || seqs.some((n) => !Number.isFinite(n) || n <= 0)) {
      throw new Error('ledger_seq_allocation_failed');
    }
    const out: LedgerSignedTx[] = payloads.map((p, i) => ({ ...p, seq: seqs[i]!, tx_id: hashTxPayload(p) }));
    await tx.insert(ledgerTxIndex).values(
      out.map((t) => ({
        serverSeq: t.seq,
        tableName: String(t.table),
        rowId: rowIdOf(t) as any,
        op: t.type === 'delete' ? 'delete' : 'upsert',
        payloadJson: JSON.stringify(payloadRow(t)),
        createdAt: Number.isFinite(Number(t.ts)) && Number(t.ts) > 0 ? Number(t.ts) : now,
        actorUserId: t.actor?.userId ?? null,
        actorUsername: t.actor?.username ?? null,
      })),
    );
    // Штамп номера на PG-строку — только когда пишущий сам её не применяет
    // (прямые писатели). Канонический путь штампует `applyPushBatch` — и только
    // реально применённые строки (см. `LedgerAppendOptions.stampRows`).
    if (opts.stampRows !== false) await stampRowSeq(tx, out);
    return out;
  });
}

/**
 * Номер журнала ставится и на саму строку PG. Инкрементальный pull читает таблицы по
 * `last_server_seq > since`, и строка без штампа не доедет до клиентов никогда (`NULL > n`
 * в SQL не TRUE). До 17.09.2026 штамп ставил только `applyPushBatch` (канонический путь
 * `writeSyncChanges`), а прямые писатели — `upsertWarehouseNomenclature`, BOM, дедуп деталей,
 * maintenance-скрипты — журналировали без него: их правки уезжали клиентам только полным
 * pull'ом (GOTCHAS M38). Раз номер выдаёт журнал, журнал его и штампует — тогда обойти
 * доставку нельзя ни одним писателем. Строки, которых в PG ещё нет (канонический путь пишет
 * журнал раньше таблицы), UPDATE не находит — их проштампует `applyPushBatch` тем же номером.
 *
 * С 03.12.2026 (промт КАРМАНА #1087) канонический путь журнал НЕ штампует
 * (`LedgerAppendOptions.stampRows = false`): строку пишет `applyPushBatch`, и номер ставит
 * он — только реально применённой строке. Иначе номер ОТВЕРГНУТОЙ строки уезжал вперёд, и
 * база клиента протухала навсегда (вечный отказ по устареванию; замер на проде 03.12.2026 —
 * строка черновика `21a5915f-…` жива, а её `last_server_seq` равен номеру отвергнутого
 * `delete`). Прямые писатели, которые пишут строку САМИ, штамп по-прежнему получают.
 */
async function stampRowSeq(tx: Pick<typeof db, 'update'>, signed: LedgerSignedTx[]): Promise<void> {
  const byTable = new Map<string, Array<{ rowId: string; seq: number }>>();
  for (const t of signed) {
    const entry = PG_SYNC_TABLES[String(t.table)];
    if (!entry || !('lastServerSeq' in entry.drizzle)) continue;
    const rowId = rowIdOf(t);
    if (!rowId) continue;
    const list = byTable.get(String(t.table)) ?? [];
    list.push({ rowId, seq: t.seq });
    byTable.set(String(t.table), list);
  }
  for (const [table, pairs] of [...byTable.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const drizzle = PG_SYNC_TABLES[table]!.drizzle;
    const cases = sql.join(
      pairs.map((p) => sql`when ${drizzle.id} = ${p.rowId} then ${p.seq}::bigint`),
      sql.raw(' '),
    );
    await tx
      .update(drizzle)
      .set({ lastServerSeq: sql`case ${cases} end` })
      .where(inArray(drizzle.id, pairs.map((p) => p.rowId) as any));
  }
}

export async function signAndAppend(payloads: LedgerTxPayload[]): Promise<{ applied: number; lastSeq: number; blockHeight: number }> {
  const r = await signAndAppendDetailed(payloads);
  return { applied: r.applied, lastSeq: r.lastSeq, blockHeight: r.blockHeight };
}

/**
 * Верхняя граница журнала — максимум ЗАПИСАННЫХ строк, а не `last_value` последовательности.
 *
 * Разница принципиальна, потому что это число клиент сохраняет как курсор. `nextval` не
 * транзакционен: откат сжигает номера, и `last_value` навсегда уходит выше последней
 * записанной строки. Отдав такой номер курсором, мы бы двигали клиента ЗА пределы того, что
 * вообще существует, а на пустой странице (`nextPullCursor`) — перепрыгивали бы строки,
 * которые ещё коммитятся. Максимум таблицы такого свойства не имеет: строки журнала пишутся
 * под `pg_advisory_xact_lock`, то есть коммитятся в порядке номеров.
 */
export async function getLedgerLastSeq(): Promise<number> {
  const r = await db.execute(sql`select coalesce(max(server_seq), 0)::bigint as seq from ledger_tx_index`);
  return Number((r.rows?.[0] as { seq?: unknown } | undefined)?.seq ?? 0) || 0;
}

/**
 * Сожжённые номера: последовательность выдала, а строки в журнале нет.
 *
 * Диагностический счётчик, НЕ повод для тревоги сам по себе: `nextval` не транзакционен,
 * поэтому каждый откат писателя оставляет дыру, и величина только растёт. Годится как
 * наблюдение («сегодня откатов больше обычного»), не годится как гейт — порог по ней
 * сработал бы один раз и навсегда.
 */
export async function getLedgerSeqGap(): Promise<number> {
  const r = await db.execute(
    sql`select greatest((select last_value from ledger_seq) - (select coalesce(max(server_seq), 0) from ledger_tx_index), 0)::bigint as gap`,
  );
  return Number((r.rows?.[0] as { gap?: unknown } | undefined)?.gap ?? 0) || 0;
}

function releaseRegistryRow(r: Record<string, unknown>): Record<string, unknown> {
  return {
    id: String(r.id),
    version: r.version,
    notes: r.notes ?? null,
    sha256: r.sha256 ?? null,
    file_name: r.fileName ?? null,
    size: r.size == null ? null : Number(r.size),
    payload_json: r.payloadJson ?? null,
    created_at: Number(r.createdAt),
    created_by_user_id: r.createdByUserId ?? null,
    created_by_username: r.createdByUsername ?? null,
    updated_at: Number(r.updatedAt),
    deleted_at: r.deletedAt == null ? null : Number(r.deletedAt),
  };
}

async function loadTableRows(table: LedgerTableName): Promise<Array<Record<string, unknown>>> {
  if (table === LedgerTableName.ReleaseRegistry) {
    const rows = await db.select().from(releaseRegistry);
    return (rows as Array<Record<string, unknown>>).map(releaseRegistryRow);
  }
  const entry = PG_SYNC_TABLES[table as string];
  if (!entry) return [];
  const rows = await db.select().from(entry.drizzle);
  return (rows as Array<Record<string, unknown>>).map((r) => entry.toSyncRow(r));
}

/**
 * Все строки таблицы в DTO-форме за один проход по PostgreSQL.
 *
 * Для диагностики, которая считает или сверяет таблицу ЦЕЛИКОМ. Постраничный обход через
 * `queryState` для этого не годится: каждая страница заново тянет всю таблицу из PG, то есть
 * работа растёт квадратично по числу строк, а у `operations` каждая строка несёт ещё и
 * `meta_json` в десятки килобайт.
 */
export async function loadLedgerTableRows(
  table: LedgerTableName,
  opts: { includeDeleted?: boolean } = {},
): Promise<Array<Record<string, unknown>>> {
  const rows = await loadTableRows(table);
  return opts.includeDeleted ? rows : rows.filter((r) => r.deleted_at == null);
}

export type QueryStateOptions = {
  id?: string;
  filter?: Record<string, string>;
  orFilter?: Array<Record<string, string>>;
  limit?: number;
  offset?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  includeDeleted?: boolean;
  dateField?: string;
  dateFrom?: number;
  dateTo?: number;
  likeField?: string;
  like?: string;
  regexField?: string;
  regex?: string;
  regexFlags?: string;
  cursorValue?: string | number;
  cursorId?: string;
};

/**
 * Чтение таблицы в DTO-форме синка с фильтрами/сортировкой/курсором — прежний контракт
 * /ledger/state/query и диагностики, теперь поверх PG (sync-таблицы — той же картой, что
 * снапшот; release_registry — своя таблица; прочие имена журнала данных не имеют).
 */
export async function queryState(table: LedgerTableName, opts: QueryStateOptions): Promise<Array<Record<string, unknown>>> {
  const list = await loadTableRows(table);
  if (opts.id) return list.filter((row) => String(row.id ?? '') === String(opts.id));
  let filtered = list;
  if (opts.filter) {
    filtered = filtered.filter((row) => Object.entries(opts.filter ?? {}).every(([k, v]) => String(row[k] ?? '') === String(v)));
  }
  if (opts.orFilter && opts.orFilter.length > 0) {
    const clauses = opts.orFilter.filter((c) => c && Object.keys(c).length > 0);
    if (clauses.length > 0) {
      filtered = filtered.filter((row) => clauses.some((clause) => Object.entries(clause).every(([k, v]) => String(row[k] ?? '') === String(v))));
    }
  }
  if (opts.like && opts.likeField) {
    const needle = String(opts.like).toLowerCase();
    const field = String(opts.likeField);
    filtered = filtered.filter((row) => String(row[field] ?? '').toLowerCase().includes(needle));
  }
  if (opts.regex && opts.regexField) {
    try {
      const field = String(opts.regexField);
      const re = new RegExp(String(opts.regex), opts.regexFlags ? String(opts.regexFlags) : 'i');
      filtered = filtered.filter((row) => re.test(String(row[field] ?? '')));
    } catch {
      // невалидный regex — как и раньше, фильтр не применяется
    }
  }
  if (opts.dateFrom != null || opts.dateTo != null) {
    const field = opts.dateField ?? 'created_at';
    const from = opts.dateFrom != null ? Number(opts.dateFrom) : null;
    const to = opts.dateTo != null ? Number(opts.dateTo) : null;
    filtered = filtered.filter((row) => {
      const value = Number(row[field]);
      if (!Number.isFinite(value)) return false;
      if (from != null && value < from) return false;
      if (to != null && value > to) return false;
      return true;
    });
  }
  if (!opts.includeDeleted) filtered = filtered.filter((row) => row.deleted_at == null);
  if (opts.sortBy) {
    const dir = opts.sortDir === 'asc' ? 1 : -1;
    const keyName = opts.sortBy;
    filtered = [...filtered].sort((a, b) => {
      const av = a[keyName] as string | number | null | undefined;
      const bv = b[keyName] as string | number | null | undefined;
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (av === bv) return 0;
      return av > bv ? dir : -dir;
    });
  }
  if (opts.cursorValue != null && opts.sortBy) {
    const dir = opts.sortDir === 'asc' ? 1 : -1;
    const cursorVal = opts.cursorValue;
    const cursorId = opts.cursorId ? String(opts.cursorId) : null;
    const keyName = opts.sortBy;
    filtered = filtered.filter((row) => {
      const value = row[keyName] as string | number | null | undefined;
      const rowId = String(row.id ?? '');
      if (value == null) return false;
      if (value === cursorVal) return cursorId ? (dir === 1 ? rowId > cursorId : rowId < cursorId) : false;
      return dir === 1 ? value > cursorVal : value < cursorVal;
    });
  }
  const offset = Math.max(0, Number(opts.offset ?? 0));
  const limit = Math.max(1, Math.min(20000, Number(opts.limit ?? 5000)));
  return filtered.slice(offset, offset + limit);
}

/** Имя sync-таблицы → имя журнала (одно и то же значение; оставлено ради читаемости вызовов). */
export function ledgerTableOf(table: SyncTableName): LedgerTableName {
  return SyncTableRegistry.toLedgerName(table) as LedgerTableName;
}
