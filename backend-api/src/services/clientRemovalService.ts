// Снятие клиента на сервере: убрать след клиента (промт КАРМАНА #287).
//
// «Клиент» — установка «Матрицы РМЗ» на машине парка. Его след на сервере —
// записи, keyed по `client_id`: сама запись клиента, курсор синхронизации,
// статистика его работы, его диагностика и журнал идемпотентности команд.
// Ни одна из этих строк после снятия машины не нужна, но все они копились годами —
// тот самый мусор, о котором говорит владелец.
//
// ЧТО СЕРВЕР УБРАТЬ НЕ МОЖЕТ. Файлы (`file_assets`) принадлежат не машине, а
// людям: загрузил оператор — лежит в карточке двигателя и принадлежит учёту
// завода. Снятие клиента их не трогает (иначе снос машины съел бы чужие фото).
// Локальные материалы машины (реплика базы, собранные фотографии, журналы)
// сервер тоже не видит — их снимает сама машина.
//
// ЧЕСТНОСТЬ. Отчёт говорит, что снято, что осталось и что сервер убрать не мог.
// Молчаливое «снято» здесь обернулось бы ложью: снятый клиент должен быть виден
// как снятый (промт #287, п. 4).

import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import type { ClientLocalCleanupReport } from '@matricarmz/shared';

import { db } from '../database/db.js';
import {
  auditLog,
  clientSettings,
  commandIdempotency,
  diagnosticsEntityDiffs,
  diagnosticsSnapshots,
  statisticsActiveTime,
  syncState,
} from '../database/schema.js';
import { logInfo, logWarn } from '../utils/logger.js';

export type ClientRemovalActor = { id: string; username: string; role?: string };

/** Таблицы, где след клиента keyed по `client_id`. */
export const CLIENT_TRACE_TABLES = [
  'client_settings',
  'sync_state',
  'statistics_active_time',
  'diagnostics_snapshots',
  'diagnostics_entity_diffs',
  'command_idempotency',
] as const;

export type ClientTraceTable = (typeof CLIENT_TRACE_TABLES)[number];

export type ClientRemovalReport = {
  clientId: string;
  /** Сколько строк снято в каждой таблице. */
  removed: Record<string, number>;
  /** Сколько строк по клиенту осталось после снятия (счётчик «осиротевших»). */
  leftover: Record<string, number>;
  /** Предупреждения: что сервер убрать не мог и что должен сделать человек. */
  warnings: string[];
  /** Отчёт МАШИНЫ об уборке её локальных материалов (если машина отчиталась). */
  localCleanup: ClientLocalCleanupReport | null;
  /** Имя машины (для человека). */
  hostname: string | null;
  /** Машина на связи (heartbeat не старше 5 минут). */
  online: boolean;
  at: number;
};

/** Машина считается на связи, если от неё был heartbeat не старше 5 минут. */
const ONLINE_WINDOW_MS = 5 * 60_000;

/** Отчёт машины лежит в payload подтверждения команды (JSON). */
function readLocalCleanupReport(payloadJson: string | null | undefined): ClientLocalCleanupReport | null {
  if (!payloadJson) return null;
  try {
    const parsed = JSON.parse(String(payloadJson)) as { report?: ClientLocalCleanupReport };
    const report = parsed?.report;
    if (!report || typeof report !== 'object') return null;
    return report;
  } catch {
    return null;
  }
}

/**
 * Счётчик следа клиента: сколько строк о нём ещё помнит сервер.
 *
 * Это и есть проверка «данные в БД и данные на диске согласованы»: после снятия
 * клиента по его материалам не должно остаться НИ ОДНОЙ строки. Ноль — это
 * проверяемый факт, а не обещание.
 */
export async function countClientTrace(clientId: string): Promise<Record<string, number>> {
  const id = String(clientId ?? '').trim();
  const out: Record<string, number> = {};
  if (!id) return out;

  const [settings, sync, active, snapshots, diffs, commands] = await Promise.all([
    db.select({ id: clientSettings.clientId }).from(clientSettings).where(eq(clientSettings.clientId, id)).limit(1),
    db.select({ id: syncState.clientId }).from(syncState).where(eq(syncState.clientId, id)).limit(1),
    db.select({ id: statisticsActiveTime.clientId }).from(statisticsActiveTime).where(eq(statisticsActiveTime.clientId, id)).limit(1),
    db.select({ id: diagnosticsSnapshots.clientId }).from(diagnosticsSnapshots).where(eq(diagnosticsSnapshots.clientId, id)).limit(1),
    db.select({ id: diagnosticsEntityDiffs.clientId }).from(diagnosticsEntityDiffs).where(eq(diagnosticsEntityDiffs.clientId, id)).limit(1),
    db.select({ id: commandIdempotency.clientId }).from(commandIdempotency).where(eq(commandIdempotency.clientId, id)).limit(1),
  ]);

  out.client_settings = settings.length;
  out.sync_state = sync.length;
  out.statistics_active_time = active.length;
  out.diagnostics_snapshots = snapshots.length;
  out.diagnostics_entity_diffs = diffs.length;
  out.command_idempotency = commands.length;
  return out;
}

/** След снятия клиента в журнале действий: снятие необратимо, след должен остаться. */
async function writeRemovalAudit(actor: ClientRemovalActor, args: { clientId: string; hostname: string | null; removed: Record<string, number> }): Promise<void> {
  const ts = Date.now();
  await db.insert(auditLog).values({
    id: randomUUID(),
    actor: actor.username,
    action: 'client.removed',
    entityId: null,
    tableName: 'client_settings',
    payloadJson: JSON.stringify({
      clientId: args.clientId,
      hostname: args.hostname,
      removed: args.removed,
      removedAt: ts,
    }),
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'synced',
    lastServerSeq: null,
  });
}

/**
 * Снять клиента: убрать его след на сервере.
 *
 * Порядок: сначала читаем, что о машине известно (имя, отчёт об уборке), потом
 * снимаем строки, потом пишем след в журнал действий, потом пересчитываем счётчик
 * «осиротевших» — и возвращаем честный отчёт.
 */
export async function removeClient(
  actor: ClientRemovalActor,
  clientId: string,
): Promise<{ ok: true; report: ClientRemovalReport } | { ok: false; error: string }> {
  const id = String(clientId ?? '').trim();
  if (!id) return { ok: false, error: 'clientId обязателен' };

  const rows = await db.select().from(clientSettings).where(eq(clientSettings.clientId, id)).limit(1);
  const row = rows[0];
  if (!row) return { ok: false, error: 'Запись клиента не найдена' };

  const hostname = String(row.lastHostname ?? '').trim() || null;
  const lastSeenAt = Number(row.lastSeenAt ?? 0);
  const online = lastSeenAt > 0 && Date.now() - lastSeenAt <= ONLINE_WINDOW_MS;
  const localCleanup = readLocalCleanupReport(row.syncRequestPayload);

  const removed: Record<string, number> = {};

  const removedSettings = await db.delete(clientSettings).where(eq(clientSettings.clientId, id)).returning({ id: clientSettings.clientId });
  removed.client_settings = removedSettings.length;

  const removedSync = await db.delete(syncState).where(eq(syncState.clientId, id)).returning({ id: syncState.clientId });
  removed.sync_state = removedSync.length;

  const removedActive = await db.delete(statisticsActiveTime).where(eq(statisticsActiveTime.clientId, id)).returning({ id: statisticsActiveTime.clientId });
  removed.statistics_active_time = removedActive.length;

  const removedSnapshots = await db.delete(diagnosticsSnapshots).where(eq(diagnosticsSnapshots.clientId, id)).returning({ id: diagnosticsSnapshots.clientId });
  removed.diagnostics_snapshots = removedSnapshots.length;

  const removedDiffs = await db.delete(diagnosticsEntityDiffs).where(eq(diagnosticsEntityDiffs.clientId, id)).returning({ id: diagnosticsEntityDiffs.clientId });
  removed.diagnostics_entity_diffs = removedDiffs.length;

  const removedCommands = await db.delete(commandIdempotency).where(eq(commandIdempotency.clientId, id)).returning({ id: commandIdempotency.clientId });
  removed.command_idempotency = removedCommands.length;

  await writeRemovalAudit(actor, { clientId: id, hostname, removed });

  const leftover = await countClientTrace(id);

  const warnings: string[] = [];
  if (localCleanup) {
    const failed = Array.isArray(localCleanup.failed) ? localCleanup.failed.length : 0;
    const kept = Array.isArray(localCleanup.kept) ? localCleanup.kept.length : 0;
    if (failed > 0) {
      warnings.push(`Машина отчиталась об уборке, но ${failed} материал(ов) снять не удалось — снимите их на месте.`);
    } else if (kept > 0) {
      warnings.push(`Машина сняла свои материалы; ${kept} оставлено намеренно (с причиной в её отчёте).`);
    }
  } else if (online) {
    warnings.push('Машина на связи, но уборку своих материалов не подтвердила — отправьте ей команду «Убрать материалы с машины».');
  } else {
    warnings.push('Машина не на связи: её локальные материалы (реплика базы, собранные фотографии) снимаются на месте — снятие установки убирает папку данных клиента.');
  }
  warnings.push('Файлы и вложения карточек не тронуты: они принадлежат учёту завода, а не машине.');

  const report: ClientRemovalReport = {
    clientId: id,
    removed,
    leftover,
    warnings,
    localCleanup,
    hostname,
    online,
    at: Date.now(),
  };

  const totalLeftover = Object.values(leftover).reduce((sum, n) => sum + n, 0);
  if (totalLeftover > 0) {
    logWarn('client removal: после снятия остались строки', { clientId: id, leftover });
  } else {
    logInfo('client removal: клиент снят, следов не осталось', { clientId: id, removed });
  }

  return { ok: true, report };
}

/** Отчёт машины об уборке её материалов (для админки). */
export async function getClientLocalCleanupReport(clientId: string): Promise<ClientLocalCleanupReport | null> {
  const id = String(clientId ?? '').trim();
  if (!id) return null;
  const rows = await db
    .select({ payload: clientSettings.syncRequestPayload })
    .from(clientSettings)
    .where(and(eq(clientSettings.clientId, id)))
    .limit(1);
  return readLocalCleanupReport(rows[0]?.payload);
}
