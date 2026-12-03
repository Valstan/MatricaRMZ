// Факты о парке, снятые с прод-реплики 03.12.2026 (read-only).
// Это эталон масштаба: стенд наполняет реплику ровно этими числами строк.
export const PARK = {
  measuredAt: '2026-12-03',
  source: 'прод, read-only (bench/client-tables-total.sql)',
  /** Сколько таблиц в клиентской схеме (electron-app/src/main/database/schema.ts). */
  clientTables: 60,
  /** Строк во всех 60 клиентских таблицах парка. */
  clientRows: 654_349,
  /** Сколько эти строки занимают в PostgreSQL (с индексами). */
  clientPgBytes: 460_218_368,
  /** Самая большая клиентская таблица — реплика списка деталей двигателя. */
  biggestTable: 'erp_engine_inventory_lines',
  biggestRows: 471_165,
  biggestPgBytes: 328_228_864,
};
