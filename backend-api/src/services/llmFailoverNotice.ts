/**
 * Уведомление ИИ-звена о переходе на запасное (fail-open, D-243).
 *
 * Живёт отдельным файлом, потому что его читают два слоя:
 *  - producer (`services/ai/llmProvider.ts`) — пишет строку в лог сервера;
 *  - лента тревог (`services/criticalEventsService.ts`) — решает, станет ли эта
 *    строка «критичной ошибкой сервера» (⇒ уйдёт в корзину промтов КАРМАНА и
 *    в запись промта владельцу).
 *
 * Своя копия текста в двух местах расходится молча (ADR-0011): producer перепишет
 * формулировку, а лента тревог продолжит искать прежнюю — и уведомление снова
 * станет инцидентом (промт КАРМАНА #937: событие `server.general.error` от
 * 03.12.2026). Поэтому источник один.
 *
 * Признак уведомления — метка в метаданных (`llmFailover`), а не текст: текст
 * можно менять, метку — нет.
 */

/** Текст уведомления: воркер не ответил, запрос уходит к платному страхователю. */
export const LLM_FAILOVER_NOTICE_MESSAGE = 'llm: воркер MiniMax не ответил — ухожу на платного страхователя';

/** Ключ метки в метаданных строки лога. */
export const LLM_FAILOVER_NOTICE_MARKER_KEY = 'llmFailover';

/** Значение метки: какое звено деградировало. */
export const LLM_FAILOVER_NOTICE_MARKER_VALUE = 'minimax-worker';

/** Метаданные строки уведомления: сфера, причина отказа, текст отказа и метка. */
export function llmFailoverNoticeMetadata(args: { scope: string; reason: string; error: string }): Record<string, unknown> {
  return {
    scope: args.scope,
    reason: args.reason,
    error: args.error,
    [LLM_FAILOVER_NOTICE_MARKER_KEY]: LLM_FAILOVER_NOTICE_MARKER_VALUE,
  };
}

/**
 * Это уведомление о переходе на запасное? Проверка идёт по метке, а не по тексту:
 * формулировку можно менять. Целичное совпадение текста — запас для строки без
 * метки (написанной старым кодом).
 *
 * ⚠️ Совпадение текста — ЦЕЛИКОЕ: строка, к которой добавили ещё что-то
 * (например, «…; страхователь тоже не ответил»), уведомлением НЕ считается:
 * там вопрос оператора остался без ответа — это настоящая беда, и она должна
 * остаться в ленте тревог.
 */
export function isLlmFailoverNotice(text: string, meta?: Record<string, unknown>): boolean {
  const marker = String(meta?.[LLM_FAILOVER_NOTICE_MARKER_KEY] ?? '').trim();
  if (marker === LLM_FAILOVER_NOTICE_MARKER_VALUE) return true;
  return String(text ?? '').trim() === LLM_FAILOVER_NOTICE_MESSAGE;
}
