/**
 * Публикатор зеркала реестра заездов двигателя (миграция 0152).
 *
 * Строки `erp_engine_visits` ведут триггеры PostgreSQL из карточки двигателя и очереди
 * рекламаций — мимо пути записи синхронизации. Такая строка не получает номера журнала,
 * а инкрементальный pull отбирает изменения условием `last_server_seq > since`:
 * без публикатора заезд не приедет клиенту НИКОГДА (тот же разрыв, что закрывают
 * публикаторы складов, рекламаций и производственных программ).
 *
 * Признак «не опубликовано» несёт сама строка (`sync_status = 'pending'`).
 * Штамп last_server_seq ставит сам журнал (stampRowSeq в ledgerService).
 *
 * Живёт только на primary (singleton): ledger-append не должен идти с двух инстансов сразу.
 */
import { SyncTableName, SyncTableRegistry } from '@matricarmz/shared';
import { ne } from 'drizzle-orm';

import { db } from '../../database/db.js';
import { erpEngineVisits } from '../../database/schema.js';
import { describeError, logError, logInfo } from '../../utils/logger.js';
import { writeSyncChanges, type SyncWriteInput } from './syncWriteService.js';

const PUBLISH_TICK_MS = 60_000;
const BATCH_LIMIT = 500;

const SYSTEM_ACTOR = { id: 'system', username: 'system', role: 'system' } as const;

let running = false;
let timer: NodeJS.Timeout | null = null;

type DbRow = Record<string, unknown>;

/** Строка реестра заездов → вход журнала (тот же маппинг полей, что в контракте). */
export function toEngineVisitInput(r: DbRow): SyncWriteInput {
  return {
    type: r['deletedAt'] == null ? 'upsert' : 'delete',
    table: SyncTableName.ErpEngineVisits,
    row_id: String(r['id']),
    row: SyncTableRegistry.toSyncRow(SyncTableName.ErpEngineVisits, r),
  };
}

/** Один проход: опубликовать строки, помеченные `pending`. Возвращает число опубликованных. */
export async function publishPendingEngineVisits(): Promise<number> {
  const rows = await db
    .select()
    .from(erpEngineVisits)
    .where(ne(erpEngineVisits.syncStatus, 'synced'))
    .limit(BATCH_LIMIT);
  if (rows.length === 0) return 0;
  const inputs = (rows as Array<DbRow>).map(toEngineVisitInput);
  await writeSyncChanges(inputs, SYSTEM_ACTOR, { allowSyncConflicts: true });
  return inputs.length;
}

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const total = await publishPendingEngineVisits();
    if (total > 0) logInfo('engine visit registry published', { rows: total });
  } catch (e) {
    logError('engine visit registry publish failed', describeError(e));
  } finally {
    running = false;
  }
}

export function startEngineVisitSyncPublisher(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), PUBLISH_TICK_MS);
  timer.unref?.();
  void tick();
  logInfo('engine visit sync publisher started', { tickMs: PUBLISH_TICK_MS });
}

export function stopEngineVisitSyncPublisher(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
