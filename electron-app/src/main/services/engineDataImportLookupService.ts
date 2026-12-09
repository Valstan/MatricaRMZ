// Сопоставление двигателя из файла с карточками «Матрицы РМЗ» (умный перенос
// данных двигателей).
//
// ЗАЧЕМ ОТДЕЛЬНО. Сопоставление — единственное место, где умный перенос
// касается базы: по номеру из строки файла найти карточку (или карточки) и
// прочитать её значения. Правила «что считать расхождением» живут в домене,
// база — здесь.
//
// КЛЮЧ СПОСОБА. Номер двигателя сравнивается канонически — `normalizeLookupCompact`
// (тот же ключ, что у гейта дублей в `engineCardWrite.ts`): «Э06АТ 0889» и
// «Э06АТ0889» — один двигатель.
//
// НЕСКОЛЬКО КАРТОЧЕК. Номер может совпасть с несколькими двигателями (коллизия
// номера). Тогда карточка не выбирается: расхождение уходит на разбор, а не
// делится молча между двумя карточками.

import { and, eq, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { normalizeLookupCompact, type EngineDataImportEngineMatch } from '@matricarmz/shared';

import { attributeDefs, attributeValues, entities } from '../database/schema.js';
import { getEngineDetails } from './engineService.js';

/** Код атрибута с номером двигателя. */
const ENGINE_NUMBER_CODE = 'engine_number';

/**
 * Все двигатели с таким номером (по каноническому ключу).
 *
 * Ищем по EAV: строгая реплика есть не у всех карточек (двигатели, заведённые
 * до её появления), а перенос должен видеть их все.
 */
async function findEngineIdsByNumber(
  db: BetterSQLite3Database,
  engineNumber: string,
): Promise<{ id: string; engineNumber: string }[]> {
  const key = normalizeLookupCompact(engineNumber);
  if (!key) return [];

  const defs = await db
    .select({ id: attributeDefs.id })
    .from(attributeDefs)
    .where(eq(attributeDefs.code, ENGINE_NUMBER_CODE));
  const defId = defs[0]?.id;
  if (!defId) return [];

  const rows = await db
    .select({ entityId: attributeValues.entityId, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .innerJoin(entities, eq(entities.id, attributeValues.entityId))
    .where(
      and(
        eq(attributeValues.attributeDefId, defId),
        isNull(attributeValues.deletedAt),
        isNull(entities.deletedAt),
      ),
    );

  const out: { id: string; engineNumber: string }[] = [];
  for (const row of rows) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(String(row.valueJson ?? ''));
    } catch {
      parsed = String(row.valueJson ?? '').trim();
    }
    const num = typeof parsed === 'string' ? parsed.trim() : '';
    if (!num || normalizeLookupCompact(num) !== key) continue;
    const id = String(row.entityId ?? '').trim();
    if (!id) continue;
    if (out.some((item) => item.id === id)) continue;
    out.push({ id, engineNumber: num });
  }
  return out;
}

/**
 * Найти двигателя по номеру из файла и прочитать его карточку.
 *
 * Карточка читается в том виде, в каком её видит оператор: строгая реплика,
 * поверх — EAV (как в `engines:card:get`).
 */
export async function findEnginesForDataImport(
  db: BetterSQLite3Database,
  engineNumber: string,
): Promise<EngineDataImportEngineMatch> {
  const found = await findEngineIdsByNumber(db, engineNumber);
  const candidates = found.map((item) => ({ engineId: item.id, engineNumber: item.engineNumber }));
  if (candidates.length !== 1) {
    return { engineNumber: String(engineNumber ?? '').trim(), candidates, card: null };
  }
  const details = await getEngineDetails(db, candidates[0]!.engineId).catch(() => null);
  const card = (details?.attributes ?? {}) as Record<string, unknown>;
  return { engineNumber: String(engineNumber ?? '').trim(), candidates, card };
}
