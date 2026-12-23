/**
 * Публикатор зеркала реестра экземпляров деталей (миграция 0154, этап B плана
 * engine-visits-and-part-instances-2026-12).
 *
 * Строки `erp_part_instances` и `erp_part_instance_events` пишет серверная дверь
 * (partInstanceService), миграция 0154 (бэкфилл) — они помечают строку
 * `sync_status='pending'`. Без публикатора инкрементальный pull (условие
 * `last_server_seq > since`) не отдал бы такую строку клиенту никогда.
 *
 * Живёт только на primary (singleton): ledger-append не должен идти с двух инстансов.
 */
import { SyncTableName, SyncTableRegistry } from '@matricarmz/shared';
import { ne } from 'drizzle-orm';

import { db } from '../../database/db.js';
import { erpPartInstanceEvents, erpPartInstances } from '../../database/schema.js';
import { describeError, logError, logInfo } from '../../utils/logger.js';
import { writeSyncChanges, type SyncWriteInput } from './syncWriteService.js';

const PUBLISH_TICK_MS = 60_000;
const BATCH_LIMIT = 500;

const SYSTEM_ACTOR = { id: 'system', username: 'system', role: 'system' } as const;

let running = false;
let timer: NodeJS.Timeout | null = null;

type DbRow = Record<string, unknown>;

export function toPartInstanceInput(r: DbRow): SyncWriteInput {
  return {
    type: r['deletedAt'] == null ? 'upsert' : 'delete',
    table: SyncTableName.ErpPartInstances,
    row_id: String(r['id']),
    row: SyncTableRegistry.toSyncRow(SyncTableName.ErpPartInstances, r),
  };
}

export function toPartInstanceEventInput(r: DbRow): SyncWriteInput {
  return {
    type: r['deletedAt'] == null ? 'upsert' : 'delete',
    table: SyncTableName.ErpPartInstanceEvents,
    row_id: String(r['id']),
    row: SyncTableRegistry.toSyncRow(SyncTableName.ErpPartInstanceEvents, r),
  };
}

/** Один проход: опубликовать строки, помеченные `pending`. Возвращает число опубликованных. */
export async function publishPendingPartInstances(): Promise<number> {
  const instances = await db
    .select()
    .from(erpPartInstances)
    .where(ne(erpPartInstances.syncStatus, 'synced'))
    .limit(BATCH_LIMIT);
  const events = await db
    .select()
    .from(erpPartInstanceEvents)
    .where(ne(erpPartInstanceEvents.syncStatus, 'synced'))
    .limit(BATCH_LIMIT);
  const inputs = [
    ...(instances as Array<DbRow>).map(toPartInstanceInput),
    ...(events as Array<DbRow>).map(toPartInstanceEventInput),
  ];
  if (inputs.length === 0) return 0;
  await writeSyncChanges(inputs, SYSTEM_ACTOR, { allowSyncConflicts: true });
  return inputs.length;
}

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const total = await publishPendingPartInstances();
    if (total > 0) logInfo('part instance registry published', { rows: total });
  } catch (e) {
    logError('part instance registry publish failed', describeError(e));
  } finally {
    running = false;
  }
}

export function startPartInstanceSyncPublisher(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), PUBLISH_TICK_MS);
  timer.unref?.();
  void tick();
  logInfo('part instance sync publisher started', { tickMs: PUBLISH_TICK_MS });
}

export function stopPartInstanceSyncPublisher(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
