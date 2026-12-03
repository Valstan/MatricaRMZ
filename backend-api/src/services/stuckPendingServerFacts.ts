/**
 * Факты САМОГО сервера о машине — для отчёта «очередь отправки на сервер застряла».
 *
 * Зачем: инцидент 03.12.2026, машина PC76 (промт КАРМАНА #1033). Отчёт писал
 * «Ошибка синка: offline» — и playbook («починить очередь на машине, чаще всего —
 * пересобрать локальную базу») уводил владельца чинить связь и переустанавливать
 * клиент. На деле:
 *  - в 11:19:00 — через СЕКУНДУ после тревоги — сервер записал push этой машины
 *    ⇒ машина была на связи, «offline» было прошлым неудачным прогоном;
 *  - настоящей причиной было другое: сервер отвергал те же строки как устаревшие
 *    (`lww_rejected` — серверная копия новее), и они ходили по кругу.
 *
 * Сервер знает обе вещи точно и без участия клиента:
 *  - `sync_state.last_pushed_at` — когда машина последний раз пушила;
 *  - снимок `sync_skipped_rows` — что сервер ей отверг, в какой таблице и сколько.
 *
 * Отчёт обязан опираться на эти факты: без них он читается как приговор машине,
 * а он — список фактов (та же мысль, что в нитке #631 про «последний успешный
 * синк: не было»).
 */
import { desc, eq } from 'drizzle-orm';

import { describeSyncSkipReason, LWW_REJECTED_REASON, MISSING_DEPENDENCY_REASON } from '@matricarmz/shared';

import { db } from '../database/db.js';
import { diagnosticsSnapshots, syncState } from '../database/schema.js';
import type { StuckPendingServerFacts } from '@matricarmz/shared';

export type { StuckPendingServerFacts };

/**
 * Причина отказа по метрике снимка пропусков — словами.
 *
 * Метрика снимка называет КЛАСС отказа (`conflict` / `dependency`), а не причину из
 * закрытого набора. Класс переводится в причину набора, а та уже — в слова для
 * человека (`describeSyncSkipReason`). Одно место правды на обе стороны.
 */
export function describeSkippedRowsMetric(kind: string): string {
  const metric = String(kind ?? '').trim();
  if (metric === 'conflict') return describeSyncSkipReason(LWW_REJECTED_REASON) || 'серверная копия строки новее';
  if (metric === 'dependency') return describeSyncSkipReason(MISSING_DEPENDENCY_REASON) || 'не хватает зависимости';
  return '';
}

type SkippedRowsMetric = {
  kind?: string;
  table?: string;
  dependency?: string | null;
  count?: number;
};

type SkippedRowsSnapshot = {
  kind?: string;
  at?: number;
  metrics?: SkippedRowsMetric[];
};

/**
 * Последний отказ сервера по строке машины — из снимка пропусков.
 *
 * Снимок пишется на КАЖДЫЙ push с пропуском, поэтому последний из них — и есть
 * «что сервер отверг последний раз». Берём метрику с наибольшим числом строк:
 * обычно отказов несколько (по разным таблицам), и владельцу важна та, что
 * объясняет очередь.
 */
export function lastRefusalFromSnapshot(payloadJson: string | null | undefined): StuckPendingServerFacts['refusal'] {
  if (!payloadJson) return null;
  let parsed: SkippedRowsSnapshot;
  try {
    parsed = JSON.parse(payloadJson) as SkippedRowsSnapshot;
  } catch {
    return null;
  }
  if (parsed?.kind !== 'sync_skipped_rows') return null;
  const metrics = Array.isArray(parsed.metrics) ? parsed.metrics : [];
  let best: { reason: string; table: string; count: number; at: number } | null = null;
  for (const metric of metrics) {
    const count = Number(metric?.count ?? 0);
    if (!(count > 0)) continue;
    const reason = describeSkippedRowsMetric(String(metric?.kind ?? ''));
    if (!reason) continue;
    if (!best || count > best.count) {
      best = {
        reason,
        table: String(metric?.table ?? 'неизвестно'),
        count,
        at: Number(parsed.at ?? 0),
      };
    }
  }
  return best;
}

/**
 * Факты сервера о машине: когда она последний раз пушила и что он ей отверг.
 *
 * Ошибки чтения не поднимают: отчёт без этих фактов лучше, чем отчёт, который
 * не поднялся вовсе.
 */
export async function readStuckPendingServerFacts(clientId: string): Promise<StuckPendingServerFacts> {
  const id = String(clientId ?? '').trim();
  if (!id) return {};
  try {
    const stateRows = await db
      .select({ lastPushedAt: syncState.lastPushedAt, lastPulledAt: syncState.lastPulledAt })
      .from(syncState)
      .where(eq(syncState.clientId, id))
      .limit(1);
    const state = stateRows[0] ?? null;

    const snapshots = await db
      .select({ payloadJson: diagnosticsSnapshots.payloadJson })
      .from(diagnosticsSnapshots)
      .where(eq(diagnosticsSnapshots.clientId, id))
      .orderBy(desc(diagnosticsSnapshots.createdAt))
      .limit(20);
    let refusal: StuckPendingServerFacts['refusal'] = null;
    for (const row of snapshots) {
      const found = lastRefusalFromSnapshot(row?.payloadJson);
      if (found) {
        refusal = found;
        break;
      }
    }

    return {
      lastPushAt: state?.lastPushedAt == null ? null : Number(state.lastPushedAt),
      refusal,
    };
  } catch {
    return {};
  }
}
