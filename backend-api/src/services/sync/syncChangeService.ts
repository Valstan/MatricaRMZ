/**
 * syncChangeService -- public API for recording sync changes from server-side code.
 *
 * All writes now delegate to SyncWriteService (unified path: ledger -> index -> PG).
 * The change_log table is no longer written to.
 */
import { SyncTableName, SyncTableRegistry } from '@matricarmz/shared';
import type { LedgerTxPayload } from '@matricarmz/ledger';

import { signAndAppendDetailed } from '../../ledger/ledgerService.js';
import { writeSyncChanges, type SyncWriteInput, type SyncWriteActor, type SyncWriteOptions } from './syncWriteService.js';

type SyncActor = { id: string; username: string; role?: string };

export type SyncChange = {
  tableName: SyncTableName;
  rowId: string;
  op: 'upsert' | 'delete';
  payload: Record<string, unknown>;
  ts?: number;
};

export type SyncChangeJson = {
  tableName: SyncTableName;
  rowId: string;
  op: 'upsert' | 'delete';
  payloadJson: string;
};

function guardMode() {
  const raw = String(process.env.MATRICA_SYNC_GUARD ?? 'warn').toLowerCase();
  if (raw === 'off' || raw === 'false' || raw === '0') return 'off';
  if (raw === 'strict' || raw === 'hard') return 'strict';
  return 'warn';
}

export function assertSyncMapCoverage() {
  const mode = guardMode();
  if (mode === 'off') return;
  const syncValues = Object.values(SyncTableName);
  const missingRegistry = syncValues.filter((t) => !SyncTableRegistry.get(t as SyncTableName));
  if (missingRegistry.length === 0) return;
  const msg = `syncChangeService missing registry entries for: ${missingRegistry.join(', ')}`;
  console.error(msg);
  if (mode === 'strict') throw new Error(msg);
}

assertSyncMapCoverage();

/**
 * Record sync changes through the unified write path (ledger -> index -> PG).
 *
 * Это дверь СЕРВЕРНЫХ писателей (справочники, карточки, сотрудники, фазы двигателя,
 * чат, заметки) — не клиентский push. Поэтому базовая линия правила «содержимое не
 * изменилось» здесь — последняя ПУБЛИКАЦИЯ строки в журнале, а не текущая строка БД:
 * дверь пишет строку в БД и лишь потом публикует payload из этой же строки, поэтому
 * сравнение с текущей строкой всегда совпадало бы ⇒ правка выпадала из журнала и не
 * доезжала до машин парка (промт КАРМАНА #503).
 *
 * Клиентский push (`/ledger/tx/submit` → `applyLedgerTxs` → `writeSyncChanges`) сюда не
 * ходит: его правило остаётся прежним (сравнение с текущей строкой БД) — иначе машина
 * с зависшим pending раздула бы журнал (инцидент 03.11.2026).
 */
export async function recordSyncChanges(actor: SyncActor, changes: SyncChange[], opts: SyncWriteOptions = {}) {
  if (!changes.length) return;

  const inputs: SyncWriteInput[] = changes.map((ch) => ({
    type: ch.op,
    table: ch.tableName,
    row: ch.payload,
    row_id: ch.rowId,
  }));

  const writeActor: SyncWriteActor = {
    id: actor.id,
    username: actor.username,
    role: actor.role,
  };

  await writeSyncChanges(inputs, writeActor, { noopBaseline: 'published-row', ...opts });
}

/**
 * @deprecated Use recordSyncChangesJson instead. Kept for backward compatibility.
 * Synchronously appends changes to ledger only (no PG projection).
 * Only used by legacy tests.
 */
export async function appendLedgerChanges(actor: SyncActor, changes: SyncChangeJson[]) {
  if (!changes.length) return { applied: 0, lastSeq: 0, blockHeight: 0 };

  const payloads: LedgerTxPayload[] = [];
  for (const ch of changes) {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(ch.payloadJson) as Record<string, unknown>;
    } catch {
      continue;
    }
    payloads.push({
      type: ch.op,
      table: SyncTableRegistry.toLedgerName(ch.tableName) as LedgerTxPayload['table'],
      row: payload,
      row_id: ch.rowId,
      actor: {
        userId: actor.id,
        username: actor.username,
        role: actor.role ?? 'user',
      },
      ts: Number(payload.updated_at ?? Date.now()),
    });
  }
  if (payloads.length === 0) return { applied: 0, lastSeq: 0, blockHeight: 0 };
  return await signAndAppendDetailed(payloads);
}

/**
 * Record sync changes from JSON payloads through the unified write path.
 */
export async function recordSyncChangesJson(actor: SyncActor, changes: SyncChangeJson[]) {
  if (!changes.length) return;

  const syncChanges: SyncChange[] = [];
  for (const ch of changes) {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(ch.payloadJson) as Record<string, unknown>;
    } catch {
      continue;
    }
    syncChanges.push({
      tableName: ch.tableName,
      rowId: ch.rowId,
      op: ch.op,
      payload,
    });
  }

  await recordSyncChanges(actor, syncChanges);
}
