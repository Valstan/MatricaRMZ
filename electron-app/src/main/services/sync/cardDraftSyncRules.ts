import { sql } from 'drizzle-orm';

import {
  CARD_DRAFTS_TABLE,
  cardDraftFreshLiveBeatsTombstone,
  cardDraftTombstoneKeepsPending,
  type CardDraftRowLike,
} from '@matricarmz/shared';

/**
 * ПРАВИЛА ЧЕРНОВИКОВ НА СТОРОНЕ КЛИЕНТА (вторая половина общих правил —
 * `shared/src/domain/cardDraftSyncRules.ts`; здесь только клиентские примитивы).
 *
 * Инцидент 03.12.2026 (PC76, оператор sapegin): карточка сохранена, а черновик
 * остался висеть в панели «Черновики» и не уезжал на сервер. Замер на проде:
 * `server.sync.conflict_resolved` по таблице `card_drafts` каждые несколько минут
 * (один и тот же отпечаток часами) — сервер отбивал СЪЁМ черновика гейтом
 * устаревания, клиент по общему правилу «серверная копия новее — снимаем `pending`»
 * выбрасывал съём молча, а pull привозил живую копию обратно — черновик
 * воскресал.
 *
 * Два клиентских правила:
 *   П2 «Живая копия не воскрешает снятый черновик» — pull не применяет живую
 *      серверную копию поверх локального съёма, который ещё не подтверждён.
 *   П3 «Отказ по съёму не снимает его с очереди» — отказанный съём ждёт
 *      подтверждения сервера.
 *
 * И третье (П4) — «свежая живая правка переживает старый тумстоун»: оператор
 * сохранил карточку (черновик снят), потом снова её правил. Старый серверный
 * тумстоун не должен затирать эту правку.
 */

/** Имя таблицы черновиков — из общего модуля (клиент и сервер читают одно). */
export const CARD_DRAFTS_SYNC_TABLE = CARD_DRAFTS_TABLE;

/**
 * П2. Набор колонок для ups'ерта реплики черновиков.
 *
 * Локальный съём, который сервер ещё не подтвердил (`sync_status = 'pending'` и
 * `deleted_at` задан), НЕ отменяется живой серверной копией: условие держит
 * локальные `deleted_at`/`updated_at`/`last_server_seq` и оставляет строку в
 * `pending`, чтобы съём ушёл следующим push'ом.
 *
 * Условие повторяет общее правило `shouldApplyIncomingCardDraft`
 * (`shared/src/domain/cardDraftSyncRules.ts`): серверная копия живая, а локальный
 * съём не подтверждён — значит, применять её рано.
 */
export function buildCardDraftPullConflictSet(cardDraftsTable: any): Record<string, unknown> {
  const keepLocalTombstone = sql`(
    ${cardDraftsTable.syncStatus} = 'pending'
    AND ${cardDraftsTable.deletedAt} IS NOT NULL
    AND excluded.deleted_at IS NULL
  )`;
  // П4. Свежая живая правка оператора переживает СТАРЫЙ серверный тумстоун:
  // оператор сохранил карточку (черновик снят), потом снова её правил. Без этого
  // условия старый серверный тумстоун затирал свежую правку, и она пропадала
  // молча (правило — `cardDraftFreshLiveBeatsTombstone` в общем модуле).
  const keepLocalFreshDraft = sql`(
    ${cardDraftsTable.deletedAt} IS NULL
    AND excluded.deleted_at IS NOT NULL
    AND ${cardDraftsTable.updatedAt} > excluded.updated_at
  )`;
  const keepLocal = sql`(${keepLocalTombstone} OR ${keepLocalFreshDraft})`;
  return {
    ownerUserId: sql`excluded.owner_user_id`,
    cardType: sql`excluded.card_type`,
    cardId: sql`excluded.card_id`,
    kind: sql`excluded.kind`,
    title: sql`excluded.title`,
    payloadJson: sql`excluded.payload_json`,
    baseUpdatedAt: sql`excluded.base_updated_at`,
    updatedAt: sql`CASE WHEN ${keepLocal} THEN ${cardDraftsTable.updatedAt} ELSE excluded.updated_at END`,
    lastServerSeq: sql`CASE WHEN ${keepLocal} THEN ${cardDraftsTable.lastServerSeq} ELSE excluded.last_server_seq END`,
    deletedAt: sql`CASE WHEN ${keepLocal} THEN ${cardDraftsTable.deletedAt} ELSE excluded.deleted_at END`,
    // П2: неподтверждённый съём ждёт подтверждения. П4: свежая правка, которую
    // сервер ещё не знает, тоже ждёт своего push'а — иначе она останется в
    // реплике навсегда и до сервера не дойдёт.
    syncStatus: sql`CASE WHEN ${keepLocal} THEN 'pending' ELSE 'synced' END`,
  };
}

/**
 * П3. Отказанные строки: съём черновика остаётся в очереди, остальное — снимается.
 *
 * Общее правило клиента: сервер отверг строку как устаревшую («серверная копия
 * новее — приедет pull'ом») ⇒ снять `pending`, иначе строка уходит в каждый push
 * снова (инцидент 02.12.2026, PC54/PC76). Для СЪЁМА черновика правило неверно:
 * серверная копия живая, pull привезёт её обратно, и черновик воскресится.
 *
 * Возвращает id, которые НАДО оставить в `pending`.
 */
export function draftTombstonesToKeepPending(
  table: string,
  refusedIds: readonly string[],
  localRows: readonly CardDraftRowLike[],
): string[] {
  if (String(table ?? '') !== CARD_DRAFTS_SYNC_TABLE) return [];
  const byId = new Map<string, CardDraftRowLike>();
  for (const row of localRows ?? []) {
    const id = String((row as { id?: unknown })?.id ?? '');
    if (id) byId.set(id, row);
  }
  return (refusedIds ?? []).filter((id) => cardDraftTombstoneKeepsPending(table, byId.get(String(id))));
}

/**
 * П4 с клиентской стороны: серверный тумстоун не затирает свежую живую правку.
 *
 * Тонкая обёртка над общим правилом
 * (`cardDraftFreshLiveBeatsTombstone`, `shared/src/domain/cardDraftSyncRules.ts`):
 * клиент не должен решать это правило сам — иначе стороны разойдутся (ADR-0011).
 * SQL-условие в `buildCardDraftPullConflictSet` повторяет это же правило, а тест
 * (`cardDraftSyncRules.test.ts`) сверяет оба на настоящей реплике SQLite.
 */
export function cardDraftPullKeepsLocalFreshDraft(
  incoming: CardDraftRowLike | null | undefined,
  local: CardDraftRowLike | null | undefined,
): boolean {
  return cardDraftFreshLiveBeatsTombstone(CARD_DRAFTS_SYNC_TABLE, local, incoming);
}
