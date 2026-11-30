/**
 * Клиентский ответ локального звена (D-243/D-244): ответ, посчитанный компьютером
 * оператора — MiniMax Code или DeepSeek с машины — и его доставка на сервер.
 *
 * ЗАЧЕМ ОТВЕТ УХОДИТ ОТДЕЛЬНОЙ ОПЕРАЦИЕЙ И БЕЗ БАЗОВОГО seq
 * ────────────────────────────────────────────────────────────
 * Ответ — это ОБНОВЛЕНИЕ строки, которая уже уехала на сервер (вопрос клиент
 * отправил сразу, ответ досчитал минуту-две позже). Сервер сверяет версию
 * клиента (`last_server_seq` в исходящей строке) с текущей версией строки и
 * отклоняет устаревшую правку как `sync_conflict`.
 *
 * Проблема в том, что СЕРВЕР САМ проставляет `last_server_seq` PG-строке на
 * этапе подписи журнала (`ledgerService.appendBatch` → `stampRowSeq`), то есть
 * ДО проверки конфликта в `applyPushBatch.filterStaleBySeqOrUpdatedAt`.
 * Поэтому к моменту сверки версия строки на сервере уже на единицу новее той,
 * которую клиент видел: база клиента отстаёт ВСЕГДА, и любое обновление
 * ранее отправленной строки падает с `sync_conflict`, а вместе с ним падает
 * весь батч (HTTP 400). Это регресс F-D01 (аудит 29.11.2026, PR #2176).
 *
 * Проверено живьём на стенде lane1 30.11.2026: вопрос ушёл (seq 1315), ответ
 * локального агента пришёл в батче (seq 1316), сервер отверг батч
 * (`sync_conflict: ai_chat_requests (1)`), клиент ушёл в принудительный полный
 * pull — и ответ на сервере так и не появился.
 *
 * Что делает клиент:
 *  1. ответ едет ОТДЕЛЬНОЙ операцией (`/ledger/tx/submit` отдельным запросом) —
 *     отказ по ней не роняет обычный push/pull остальных таблиц;
 *  2. ответ едет БЕЗ базового seq (`last_server_seq = null`) — серверный гейт
 *     `aiChatPushPolicy` и сам решает, можно ли принять ответ: владелец,
 *     статус строки `processing`, непустой текст и клиентский источник ответа.
 *     Защита от отката чужой работы тут не теряется: автор своего вопроса
 *     отвечает только на строку, которую сервер ещё не отвечал.
 *
 * Чего клиент НЕ делает: не меняет формат sync-DTO и не трогает серверный слой.
 */

import { sql } from 'drizzle-orm';

/** Источники ответа, которые считает КЛИЕНТ. Сервер их не пишет — это его защита. */
export const CLIENT_ANSWER_SOURCES = ['local_minimax', 'deepseek_client'] as const;

export type ClientAnswerSource = (typeof CLIENT_ANSWER_SOURCES)[number];

function readAnswerSource(row: Record<string, unknown>): string {
  const raw = row.answerSource ?? row.answer_source;
  return typeof raw === 'string' ? raw : '';
}

/**
 * Строка реплики, в которой клиент записал ответ своего локального звена.
 *
 * Принимает и строку реплики (camelCase), и DTO-строку (snake_case) — по
 * одному и тому же признаку: ответ помечен клиентским источником.
 */
export function isClientAnswerRow(row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  const r = row as Record<string, unknown>;
  if (String(r.status ?? '') !== 'answered') return false;
  const source = readAnswerSource(r);
  return (CLIENT_ANSWER_SOURCES as readonly string[]).includes(source);
}

/**
 * Исходящая строка клиентского ответа: базовый seq снимается.
 *
 * База — это версия строки, которую клиент видел; сервер к моменту сверки
 * успел проставить свою (номер журнала), поэтому любая известная клиенту база
 * заведомо устарела. Ответ уходит без базы — решает серверный гейт.
 */
export function stripStaleBaseSeq(syncRow: Record<string, unknown>): Record<string, unknown> {
  return { ...syncRow, last_server_seq: null };
}

/**
 * Ответы клиента среди уже собранных строк реплики.
 *
 * Служебная функция отбора: в обычный push эти строки не попадают (они уходят
 * отдельной операцией), но в выгрузку перед полным pull — попадают, иначе
 * пересборка реплики съела бы неотправленный ответ оператора.
 */
export function selectClientAnswerRows<T extends Record<string, unknown>>(rows: T[]): T[] {
  return rows.filter((row) => isClientAnswerRow(row));
}

/**
 * Ответ сервера на этот вопрос уже есть — повторная доставка не нужна.
 *
 * Сервер отвечает `sync_policy_denied: ai_chat_not_pending`, когда строка на
 * сервере уже не `processing` (ответ забрал серверный воркер или он уже
 * приехал). Клиент в этом случае снимает `pending`: ответ на сервере есть,
 * повторно гонять ту же строку бессмысленно.
 */
export function isAlreadyAnsweredServerError(body: string): boolean {
  return /sync_policy_denied:\s*ai_chat_not_pending/.test(String(body ?? ''));
}

/**
 * Условие «локальный ответ ещё не подтверждён сервером — pull его не затирает».
 *
 * Серверная копия вопроса (status=processing, ответа нет) приезжает pull'ом
 * уже после того, как локальный агент посчитал ответ. Если её применить
 * как есть, минута работы агента пропадёт, а оператор увидит «вопрос в работе».
 */
export function keepLocalAnswerCondition(aiChatTable: any) {
  return sql`(
    ${aiChatTable.syncStatus} = 'pending'
    AND ${aiChatTable.answerSource} IN ('local_minimax', 'deepseek_client')
    AND excluded.answer_text IS NULL
  )`;
}

/**
 * Набор колонок для ups'ерта реплики AI-чата: серверная версия побеждает,
 * кроме тех полей, где сервер ответа ещё не привёз, а локальный ответ ждёт
 * отправки (см. `keepLocalAnswerCondition`).
 */
export function buildAiChatPullConflictSet(aiChatTable: any): Record<string, unknown> {
  const keep = keepLocalAnswerCondition(aiChatTable);
  return {
    userId: sql`excluded.user_id`,
    username: sql`excluded.username`,
    questionText: sql`excluded.question_text`,
    questionFileJson: sql`excluded.question_file_json`,
    status: sql`CASE WHEN ${keep} THEN ${aiChatTable.status} ELSE excluded.status END`,
    answerText: sql`CASE WHEN ${keep} THEN ${aiChatTable.answerText} ELSE excluded.answer_text END`,
    answerFilesJson: sql`CASE WHEN ${keep} THEN ${aiChatTable.answerFilesJson} ELSE excluded.answer_files_json END`,
    answeredAt: sql`CASE WHEN ${keep} THEN ${aiChatTable.answeredAt} ELSE excluded.answered_at END`,
    escalationNote: sql`excluded.escalation_note`,
    verdictText: sql`excluded.verdict_text`,
    answerSource: sql`CASE WHEN ${keep} THEN ${aiChatTable.answerSource} ELSE excluded.answer_source END`,
    updatedAt: sql`CASE WHEN ${keep} THEN ${aiChatTable.updatedAt} ELSE excluded.updated_at END`,
    lastServerSeq: sql`excluded.last_server_seq`,
    deletedAt: sql`excluded.deleted_at`,
    syncStatus: sql`CASE WHEN ${keep} THEN 'pending' ELSE 'synced' END`,
  };
}
