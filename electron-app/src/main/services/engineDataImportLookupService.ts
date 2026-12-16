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

import {
  normalizeLookupCompact,
  type EngineDataImportEngineMatch,
  type EngineDataImportReferenceMatch,
} from '@matricarmz/shared';

import { attributeDefs, attributeValues, directoryEngineBrands, entities } from '../database/schema.js';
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

/**
 * Найти марку двигателя в справочнике по значению из файла.
 *
 * Справочник марок — `directory_engine_brands`: на сервере это
 * `directory_engine_brands`, на клиенте — его реплика (сервер публикует, клиент
 * читает). Сравнение каноническое — `normalizeLookupCompact`, тот же ключ, что
 * у гейта дублей: «ГОЗ » и «гоз» — одна марка.
 *
 * null — соответствия нет (или оно неоднозначно): тогда значение из файла
 * молча не пишется, а расхождение уходит на разбор (сначала нейросеть, потом
 * оператор) — решение владельца 11.12.2026: вид двигателя в карточке это
 * ССЫЛКА на существующую марку, а не набранный текст.
 */
export async function findEngineBrandByName(
  db: BetterSQLite3Database,
  text: string,
): Promise<EngineDataImportReferenceMatch | null> {
  const key = normalizeLookupCompact(text);
  if (!key) return null;
  const rows = await db
    .select({ id: directoryEngineBrands.id, name: directoryEngineBrands.name })
    .from(directoryEngineBrands)
    .where(and(isNull(directoryEngineBrands.deletedAt), eq(directoryEngineBrands.isActive, true)));
  const hits = rows.filter((row) => normalizeLookupCompact(row.name) === key);
  if (hits.length !== 1) return null;
  return { id: String(hits[0]!.id), name: String(hits[0]!.name) };
}
