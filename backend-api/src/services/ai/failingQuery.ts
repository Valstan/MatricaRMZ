/**
 * Разбор упавшего запроса: какая таблица и какая колонка.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * ЗАЧЕМ
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Отчёт ИИ-анализа (промт КАРМАНА #1095, `server.ai_log_analysis.report` от
 * 03.12.2026 18:01 МСК) назвал доминирующую группу падений «таблицей движений по
 * складу `erp_engine_inventory_lines`». На самом деле запрос был к
 * `erp_reg_stock_movements`:
 *
 * ```
 * Failed query: select "erp_reg_stock_movements"."id",
 *   "erp_reg_stock_movements"."nomenclature_id", … "erp_reg_stock_movements"."prev_hash", …
 *   from "erp_reg_stock_movements" order by "erp_reg_stock_movements"."performed_at" desc
 * ```
 *
 * Таблица `erp_engine_inventory_lines` не имеет ни `movement_type`, ни `qty`, ни
 * `prev_hash` — запрос к ней не мог выглядеть так. Название таблицы в отчёте
 * было **угадано моделью** по тексту запроса (в нём есть `engine_id`), а не
 * прочитано. Платим за это дважды: владельцу уходит проверка «сверь колонки
 * `erp_engine_inventory_lines`» — а падала другая таблица; и разбор инцидента
 * (#1087) уехал не туда (в handoff осталось неверное имя таблицы).
 *
 * Здесь таблица и колонка **разбираются из текста ошибки**, а не угадываются:
 * `from "таблица"`, `insert into "таблица"`, `column "таблица"."колонка" does
 * not exist`.
 */

/** Что удалось вынуть из текста ошибки. */
export type FailingQuery = {
  /** Таблица, к которой шёл запрос. */
  table: string | null;
  /** Колонка, которую PostgreSQL назвал отсутствующей. */
  missingColumn: string | null;
  /** Операция: select / insert / update / delete. */
  operation: string | null;
};

const EMPTY: FailingQuery = { table: null, missingColumn: null, operation: null };

/** Таблица из `from "t"`, `insert into "t"`, `update "t"`, `delete from "t"`. */
function tableOf(text: string): string | null {
  const patterns = [
    /\bfrom\s+"([a-z_][a-z0-9_]*)"/i,
    /\bjoin\s+"([a-z_][a-z0-9_]*)"/i,
    /\binsert\s+into\s+"([a-z_][a-z0-9_]*)"/i,
    /\bupdate\s+"([a-z_][a-z0-9_]*)"/i,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m?.[1]) return m[1];
  }
  return null;
}

/** Операция из начала запроса. */
function operationOf(text: string): string | null {
  const m = /\b(select|insert|update|delete)\b/i.exec(text);
  return m?.[1] ? m[1].toLowerCase() : null;
}

/**
 * Колонка, которой нет на сервере.
 *
 * PostgreSQL пишет её двумя формами: с именем таблицы
 * (`column "erp_reg_stock_movements"."prev_hash" does not exist`) и без
 * (`column "nomenclature_id" does not exist`).
 */
function missingColumnOf(text: string): string | null {
  const withTable = /column\s+"[a-z_][a-z0-9_]*"\."([a-z_][a-z0-9_]*)"\s+does not exist/i.exec(text);
  if (withTable?.[1]) return withTable[1];
  const plain = /column\s+"([a-z_][a-z0-9_]*)"\s+does not exist/i.exec(text);
  return plain?.[1] ?? null;
}

/**
 * Разбирает текст ошибки (или несколько текстов — верхний текст и причина).
 *
 * Порядок важен: сначала ищем недостающую колонку (она в причине), потом
 * таблицу (она в верхнем тексте запроса).
 */
export function parseFailingQuery(texts: string | string[]): FailingQuery {
  const list = Array.isArray(texts) ? texts : [texts];
  const joined = list.filter(Boolean).join('\n');
  if (!joined) return { ...EMPTY };
  return {
    table: tableOf(joined),
    missingColumn: missingColumnOf(joined),
    operation: operationOf(joined),
  };
}
