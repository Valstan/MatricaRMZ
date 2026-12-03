// Наполнение реплики масштаба парка: строки в таблицы клиентской схемы.
// Значения синтетические, но ЧИСЛО строк и их размер — по факту парка
// (bench/src/park-facts.ts): стенд меряет стоимость работы с репликой такого
// объёма, а не правдоподобие данных.
import type { AsyncSqlite } from './types.js';

/** Колонки реплики списка деталей двигателя (см. client-схему). */
const INVENTORY_COLUMNS = [
  'id',
  'operation_id',
  'engine_entity_id',
  'line_key',
  'sort_order',
  'part_id',
  'brand_managed',
  'part_name',
  'assembly_unit_number',
  'part_number',
  'stamped_number',
  'quantity',
  'present',
  'actual_qty',
  'repairable_qty',
  'scrap_qty',
  'replace_qty',
  'scrap_reason',
  'selected',
  'created_at',
  'updated_at',
  'sync_status',
] as const;

/** Операция — клиентская таблица; pending-строки завожем в ней. */
const OPERATIONS_COLUMNS = [
  'id',
  'engine_entity_id',
  'operation_type',
  'status',
  'created_at',
  'updated_at',
  'sync_status',
] as const;

function pad(n: number, len: number): string {
  return String(n).padStart(len, '0');
}

export type ScaleResult = {
  inventoryRows: number;
  pendingRows: number;
  insertMs: number;
};

/**
 * Наполнить реплику: `inventoryRows` строк в самой большой таблице и
 * `pendingRows` строк со `sync_status='pending'` (pending-очередь клиента).
 * Вставка пачками по несколько сотен строк — как у клиента при push-батче.
 */
export async function fillReplica(
  sqlite: AsyncSqlite,
  inventoryRows: number,
  pendingRows: number,
  chunk = 200,
): Promise<ScaleResult> {
  const started = performance.now();

  // --- pending-очередь: строки со sync_status='pending' -------------------
  const pendingCols = OPERATIONS_COLUMNS.join(', ');
  for (let start = 0; start < pendingRows; start += chunk) {
    const n = Math.min(chunk, pendingRows - start);
    const values: unknown[] = [];
    const tuples: string[] = [];
    for (let i = 0; i < n; i++) {
      const k = start + i;
      tuples.push('(?,?,?,?,?,?,?)');
      values.push(
        `pend-${pad(k, 9)}`,
        `ent-${pad(k % 6141, 9)}`,
        'operation_type_' + (k % 40),
        'completed',
        1_700_000_000_000 + k,
        1_700_000_000_000 + k,
        'pending',
      );
    }
    await sqlite.run(
      `INSERT INTO operations (${pendingCols}) VALUES ${tuples.join(',')}`,
      values as never[],
    );
  }

  // --- самая большая таблица: реплика списка деталей ----------------------
  const invCols = INVENTORY_COLUMNS.join(', ');
  for (let start = 0; start < inventoryRows; start += chunk) {
    const n = Math.min(chunk, inventoryRows - start);
    const values: unknown[] = [];
    const tuples: string[] = [];
    for (let i = 0; i < n; i++) {
      const k = start + i;
      tuples.push('(' + INVENTORY_COLUMNS.map(() => '?').join(',') + ')');
      values.push(
        `line-${pad(k, 9)}`,
        `op-${pad(k % 16291, 9)}`,
        `ent-${pad(k % 6141, 9)}`,
        `line-${pad(k % 900, 6)}`,
        k % 400,
        `part-${pad(k % 12000, 7)}`,
        k % 3 === 0 ? 1 : 0,
        'Деталь ремонта двигателя, наименование по номенклатуре завода',
        `Узел-${pad(k % 900, 6)}`,
        `НМ-${pad(k % 12000, 7)}`,
        '',
        k % 7,
        k % 5 === 0 ? 1 : 0,
        k % 7,
        0,
        0,
        0,
        '',
        0,
        1_700_000_000_000 + k,
        1_700_000_000_000 + k,
        'synced',
      );
    }
    await sqlite.run(
      `INSERT INTO erp_engine_inventory_lines (${invCols}) VALUES ${tuples.join(',')}`,
      values as never[],
    );
  }

  return {
    inventoryRows,
    pendingRows,
    insertMs: Math.round(performance.now() - started),
  };
}
