/**
 * ledgerTxService -- processes incoming ledger transactions from /ledger/tx/submit.
 *
 * Delegates to SyncWriteService for the unified write path.
 */
import { SyncTableName, INVALID_ROW_REASON, isPermanentSkipReason as isPermanentSkipReasonShared } from '@matricarmz/shared';
import type { LedgerTableName } from '@matricarmz/ledger';

import { recordLedgerAuthzDenial, recordLedgerReferenceDenial } from '../authzDenialLog.js';
import { logWarn } from '../../utils/logger.js';
import { partitionEngineCardGates } from './engineCardPushGuard.js';
import { partitionEngineDeletesByReason } from './engineDeleteReasonGuard.js';
import { partitionLedgerInputsByAuthz } from './ledgerAuthzGuard.js';
import { partitionByReferenceIntegrity } from './entityReferenceGuard.js';
import { enforceWorkOrderNumberImmutability, reportWorkOrderNumberHeals } from './workOrderNumberGuard.js';
import { writeSyncChanges, type SyncWriteInput, type SyncWriteActor } from './syncWriteService.js';
import { buildPushBudgetPlan } from './pushBudgetService.js';

type LedgerTxInput = {
  type: 'upsert' | 'delete' | 'grant' | 'revoke' | 'presence' | 'chat';
  table: LedgerTableName;
  row?: Record<string, unknown>;
  row_id?: string;
};

type SyncActor = { id: string; username: string; role?: string };

/**
 * Постоянный отказ (09.10.2026): ретрай не поможет — клиент такие строки больше не шлёт.
 * `reserved:` — временный замок, не permanent. `forbidden:*` — права ретраем не появляются.
 * `invalid_reference` — только на удалённое (`"reason":"deleted"`): отсутствующее ещё
 * может дозреть и приехать pull'ом.
 * `engine_number_dup` / `engine_pair_dup` (10.10.2026, b34e8518): номер/пара клейма
 * заняты другим живым двигателем — сами не освободятся; повтор слать бессмысленно,
 * оператор правит номер в карточке или удаляет дубликат (карантин + баннер).
 *
 * `lww_rejected` («строка отвергнута как устаревшая») — permanent НЕ является и в
 * карантин не попадает: серверная копия строки новее, ретрай её не изменит, а данные
 * не потеряны — серверная версия приедет pull'ом. Клиент по этому ответу снимает
 * `pending` (письмо проекта в Мозг 24.11.2026, п.2; класс «строка создана локально,
 * а на сервер не уехала»).
 *
 * Правило живёт в `shared/src/domain/syncSkipReasons.ts`: набор причин отказа
 * ЗАКРЫТ и общий для сервера и клиента (промт КАРМАНА #637). Сервер ставит флаг
 * `permanent` по этому правилу, клиент по тому же правилу кладёт строку в карантин
 * и показывает оператору баннер — иначе неизвестная клиенту причина читалась бы
 * как «ждёт зависимости», и строка висела бы в очереди вечно (инцидент 02.12.2026,
 * машины PC76 и PC78).
 */
export function isPermanentSkipReason(reason: string): boolean {
  return isPermanentSkipReasonShared(reason);
}

function ensureSyncTable(table: LedgerTableName): SyncTableName | null {
  return Object.values(SyncTableName).includes(table as SyncTableName) ? (table as SyncTableName) : null;
}

export async function applyLedgerTxs(txs: LedgerTxInput[], actor: SyncActor, clientId: string | null = null) {
  const inputs: SyncWriteInput[] = [];
  // Отказы по строкам — ПОИМЁННО, а не падением всего батча (промт КАРМАНА #1033).
  //
  // Что было: одна битая транзакция в батче роняла ВЕСЬ push (500 на весь батч) —
  // клиент терял всю пачку и держал её в `pending` вечно, следующий push приносил
  // ту же самую строку и снова ронял батч. Одна проблемная строка блокировала все
  // остальные строки машины.
  //
  // Теперь: строка без payload отклоняется поимённо и с причиной из ЗАКРЫТОГО
  // набора (`shared/src/domain/syncSkipReasons.ts`) — клиент её понимает. Таблица,
  // которой сервер не знает, в набор не входит и поимённо не называется: такую
  // строку просто выбрасываем с громким логом (клиент её всё равно не снимет с
  // очереди поимённо), но батч из-за неё не роняем.
  const txSkipped: Array<{ table: SyncTableName; row_id: string; reason: string; permanent?: boolean }> = [];
  for (const tx of txs) {
    const table = ensureSyncTable(tx.table);
    if (!table) {
      logWarn('sync push: unknown table in batch, row dropped', {
        table: String(tx.table),
        client_id: clientId ?? undefined,
        actor: actor.username,
      });
      continue;
    }
    if (!tx.row || typeof tx.row !== 'object') {
      txSkipped.push({
        table,
        row_id: String(tx.row_id ?? ''),
        reason: INVALID_ROW_REASON,
        permanent: true,
      });
      continue;
    }
    const op = tx.type === 'delete' ? 'delete' : 'upsert';
    inputs.push({
      type: op,
      table,
      row: tx.row,
      row_id: String(tx.row_id ?? (tx.row as Record<string, unknown>).id ?? ''),
    });
  }

  const writeActor: SyncWriteActor = {
    id: actor.id,
    username: actor.username,
    role: actor.role,
    ...(clientId ? { clientId } : {}),
  };

  // RBAC #474: per-operation authz on the ledger write path. Forbidden writes
  // are dropped to `skipped` (not failed) so the offline queue is not poisoned.
  const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs, writeActor);
  if (denied.length > 0) recordLedgerAuthzDenial(writeActor, denied);

  // Номер наряда неизменяем для всех, кроме суперадмина. Лечим строку ДО подписи в ledger,
  // иначе ledger и PG разъедутся, и replay вернул бы неправильный номер.
  const numberHeals = await enforceWorkOrderNumberImmutability(allowed, writeActor);
  reportWorkOrderNumberHeals(writeActor, numberHeals);
  // Гейты уникальности карточек двигателей — тоже до подписи: отбитую строку в PG
  // не будет, а подписанная разъехалась бы с базой (то же правило, что у номеров
  // нарядов выше). Отказ — per-row skip, очередь клиента не отравляется.
  const engineGate = await partitionEngineCardGates(allowed);
  // Удаление карточки двигателя без причины — отказ (правило владельца 27.10, серверная
  // половина 28.10). Тот же per-row skip: старая версия клиента, у которой нет поля
  // причины, не отравит очередь, а получит внятный отказ в баннере.
  const deleteGate = await partitionEngineDeletesByReason(engineGate.allowed);
  // Ссылочная целостность — тоже per-row (не throw): одна невалидная ссылка не
  // должна блокировать push всей машины (инцидент Я01АТ7829, см. entityReferenceGuard).
  let writable = deleteGate.allowed;
  let referenceDenied: typeof denied = [];
  if (actor.username !== 'ledger-replay') {
    const partition = await partitionByReferenceIntegrity(deleteGate.allowed);
    writable = partition.allowed;
    referenceDenied = partition.denied;
    if (referenceDenied.length > 0) recordLedgerReferenceDenial(writeActor, referenceDenied);
  }

  // Бюджет строк клиентского push (промт КАРМАНА #429, находка F-D07): считаем по
  // машине (`client_id`), а без него — по аккаунту (молча пропускать push без
  // `client_id` нельзя — это и есть обход гейта). Реплей канонического состояния —
  // серверная операция, а не клиентский push: потолок к нему не применяется.
  const pushBudget =
    actor.username === 'ledger-replay' ? null : buildPushBudgetPlan(clientId, actor);

  const result = await writeSyncChanges(writable, writeActor, pushBudget ? { pushBudget } : {});

  return {
    dbApplied: result.dbApplied,
    ledgerApplied: result.ledgerApplied,
    lastSeq: result.lastSeq,
    blockHeight: result.blockHeight,
    appliedRows: result.appliedRows.map((r) => ({
      table: r.table as unknown as SyncTableName,
      rowId: r.rowId,
      op: r.op,
    })),
    idRemaps: result.idRemaps,
    skipped: [
      ...result.skipped,
      ...txSkipped.map((r) => (isPermanentSkipReason(r.reason) ? { ...r, permanent: true as const } : r)),
      ...denied.map((r) => (isPermanentSkipReason(r.reason) ? { ...r, permanent: true as const } : r)),
      ...engineGate.skipped.map((r) => (isPermanentSkipReason(r.reason) ? { ...r, permanent: true as const } : r)),
      ...deleteGate.skipped.map((r) => (isPermanentSkipReason(r.reason) ? { ...r, permanent: true as const } : r)),
      ...referenceDenied.map((r) => (isPermanentSkipReason(r.reason) ? { ...r, permanent: true as const } : r)),
    ],
  };
}
