/**
 * B6.2-1 — строгая реплика карточки двигателя становится БАЗОЙ значений.
 *
 * Помощник: наложение строгой реплики на EAV-значения по кодам карточки.
 */
import { ENGINE_CARD_EAV_CODES } from '@matricarmz/shared';

export type EngineCardValue = { json: string | null; updatedAt: number };
export type EngineCardValueMap = Map<string, EngineCardValue>;

/**
 * Наложить строгую реплику на EAV-значения карточки.
 *
 * Правила (B6.2-1, замер по проде 01.01.2027):
 *  - **значение (текст/дата/ссылка):** строка реплики — источник правды; `null` в ней
 *    означает «не задано», и тогда пробел закрывает EAV (легаси-карточка, заведённая
 *    до появления реплики). На проде таких 638 по `arrival_date` и 10 по `contract_id` —
 *    их закрывает серверный бэкфилл (миграция следующего шага), а до него EAV остаётся
 *    подложкой ИМЕННО для пробелов.
 *  - **флаг:** строка реплики — источник правды целиком, включая `false`. EAV-подложка
 *    флаг не воскрешает: после заморозки EAV-след не пишется, и старый `true` в EAV —
 *    это устаревший след, а не состояние карточки. Замер по проду: двигателей, где EAV
 *    говорит «отгружен», а строгая строка — нет, НОЛЬ.
 */
export function overlayStrictEngineCardValues(params: {
  values: EngineCardValueMap;
  /** Код атрибута → id определения (из `getEngineAttrDefs`). */
  defs: Record<string, string>;
  /** Строгая строка в snake_case (`strictRowToSnake`). */
  snake: Record<string, unknown>;
  /** Время строки реплики — для порядка «что свежее». */
  updatedAt: number;
}): void {
  const { values, defs, snake, updatedAt } = params;
  for (const code of ENGINE_CARD_EAV_CODES) {
    const defId = defs[code];
    if (!defId) continue;
    const value = snake[code];
    if (value === undefined || value === null) continue; // реплика молчит — пробел закрывает EAV
    values.set(defId, { json: JSON.stringify(value), updatedAt });
  }
}
