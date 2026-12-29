/**
 * Публикатор зеркала производственной программы (миграция 0124).
 *
 * План ведёт серверная дверь (`productionProgramService`) обычными insert/update —
 * мимо пути записи синхронизации. Такая строка не получает номера журнала, а
 * инкрементальный pull отбирает изменения условием `last_server_seq > since`:
 * в SQL `NULL > n` не TRUE, то есть строка не приезжает клиенту НИКОГДА (тот же
 * разрыв, что закрывают публикаторы складов, аккаунтов и умолчаний подписей).
 *
 * Признак «не опубликовано» несёт сама строка (`sync_status = 'pending'`).
 * Штамп last_server_seq ставит сам журнал (stampRowSeq в ledgerService).
 *
 * Живёт только на primary (singleton): ledger-append не должен идти с двух инстансов сразу.
 */
import { SyncTableName } from '@matricarmz/shared';
import { ne } from 'drizzle-orm';

import { db } from '../../database/db.js';
import { erpProductionProgramRows, erpProductionPrograms } from '../../database/schema.js';
import { logError, logInfo, describeError } from '../../utils/logger.js';
import { writeSyncChanges, type SyncWriteInput } from './syncWriteService.js';

/**
 * Период публикации зеркала ПП.
 *
 * Было 60 с — и правка шапки (в том числе состава подписей) доезжала до
 * остальных компьютеров минуту, а оператор на своём компьютере видел
 * «подпись то появляется, то исчезает» (жалоба владельца 24.11.2026).
 *
 * 10 с: публикуются только неопубликованные строки (`sync_status`), так что
 * нагрузка на журнал не растёт — растёт лишь частота опроса.
 */
const PUBLISH_TICK_MS = 10_000;
const BATCH_LIMIT = 500;

const SYSTEM_ACTOR = { id: 'system', username: 'system', role: 'system' } as const;

let running = false;
let timer: NodeJS.Timeout | null = null;

type DbRow = Record<string, unknown>;

export function toProductionProgramInput(r: DbRow): SyncWriteInput {
  return {
    type: r['deletedAt'] == null ? 'upsert' : 'delete',
    table: SyncTableName.ErpProductionPrograms,
    row_id: String(r['id']),
    row: {
      id: String(r['id']),
      period_start: Number(r['periodStart']),
      period_end: Number(r['periodEnd']),
      shop: String(r['shop']),
      // Связь с цехом по id: без неё в реплике нечем ни искать, ни фильтровать
      // программы по цехам (владелец 24.11.2026). null — связи пока нет.
      workshop_id: r['workshopId'] == null ? null : String(r['workshopId']),
      title: String(r['title']),
      status: String(r['status']),
      signature_slots: r['signatureSlots'] == null ? null : String(r['signatureSlots']),
      // Ссылка на шаблон подписей (промт КАРМАНА #120): null — шаблон не применялся.
      signature_template_id: r['signatureTemplateId'] == null ? null : String(r['signatureTemplateId']),
      // Фото и документы программы: перечень файлов (JSON-текст). Едет в зеркало,
      // потому что открытая программа читается клиентом из реплики — без этого
      // вкладка «Фото и документы» на чужой машине была бы пустой.
      attachments: r['attachments'] == null ? null : String(r['attachments']),
      created_at: Number(r['createdAt']),
      updated_at: Number(r['updatedAt']),
      deleted_at: r['deletedAt'] == null ? null : Number(r['deletedAt']),
    },
  };
}

export function toProductionProgramLineInput(r: DbRow): SyncWriteInput {
  return {
    type: r['deletedAt'] == null ? 'upsert' : 'delete',
    table: SyncTableName.ErpProductionProgramRows,
    row_id: String(r['id']),
    row: {
      id: String(r['id']),
      program_id: String(r['programId']),
      order_no: Number(r['orderNo']),
      contract_id: r['contractId'] == null ? null : String(r['contractId']),
      group_label: String(r['groupLabel']),
      contract_kind: r['contractKind'] == null ? null : String(r['contractKind']),
      engine_id: r['engineId'] == null ? null : String(r['engineId']),
      engine_mark: String(r['engineMark']),
      engine_number: String(r['engineNumber']),
      // Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13. null у
      // строки-двигателя.
      nomenclature_id: r['nomenclatureId'] == null ? null : String(r['nomenclatureId']),
      nomenclature_name: String(r['nomenclatureName'] ?? ''),
      // Карточка изделия — третий вид позиции готовой продукции.
      product_id: r['productId'] == null ? null : String(r['productId']),
      product_name: String(r['productName'] ?? ''),
      product_number: String(r['productNumber'] ?? ''),
      state: r['state'] == null ? null : String(r['state']),
      shipping_plan_at: r['shippingPlanAt'] == null ? null : Number(r['shippingPlanAt']),
      factors: String(r['factors']),
      note: String(r['note']),
      // Ручная отметка оператора ('attention') — едет вместе со строкой, иначе
      // отметка осталась бы на одном компьютере (а она как раз для обмена
      // данными между операторами).
      operator_note: r['operatorNote'] == null ? null : String(r['operatorNote']),
      // Пометка переноса строки на следующую половину месяца.
      carried_from: String(r['carriedFrom'] ?? ''),
      created_at: Number(r['createdAt']),
      updated_at: Number(r['updatedAt']),
      deleted_at: r['deletedAt'] == null ? null : Number(r['deletedAt']),
    },
  };
}

/** Один проход: опубликовать строки, помеченные `pending`. Возвращает число опубликованных. */
export async function publishPendingProductionPrograms(): Promise<number> {
  const programs = await db
    .select()
    .from(erpProductionPrograms)
    .where(ne(erpProductionPrograms.syncStatus, 'synced'))
    .limit(BATCH_LIMIT);
  const lines = await db
    .select()
    .from(erpProductionProgramRows)
    .where(ne(erpProductionProgramRows.syncStatus, 'synced'))
    .limit(BATCH_LIMIT);
  if (programs.length === 0 && lines.length === 0) return 0;
  const inputs = [
    ...(programs as Array<DbRow>).map(toProductionProgramInput),
    ...(lines as Array<DbRow>).map(toProductionProgramLineInput),
  ];
  await writeSyncChanges(inputs, SYSTEM_ACTOR, { allowSyncConflicts: true });
  return inputs.length;
}

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const total = await publishPendingProductionPrograms();
    if (total > 0) logInfo('production-program mirror published', { rows: total });
  } catch (e) {
    // Причина — через `describeError`, а не через `String(e)`: у запроса к базе
    // верхний текст всегда «Failed query: …», а настоящая причина (нет такой
    // колонки / нет такого индекса / обрыв связи) лежит в `cause` и в коде
    // SQLSTATE. Без неё событие в ленте владельца читалось как «зеркало ПП не
    // публикуется» — и разбирать его пришлось бы по журналу сервера.
    // Тот же урок уже применён к остальным публикаторам (промт КАРМАНА #915).
    logError('production-program mirror publish failed', describeError(e));
  } finally {
    running = false;
  }
}

export function startProductionProgramSyncPublisher(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), PUBLISH_TICK_MS);
  timer.unref?.();
  void tick();
  logInfo('production-program sync publisher started', { tickMs: PUBLISH_TICK_MS });
}

export function stopProductionProgramSyncPublisher(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
