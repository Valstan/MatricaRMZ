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

import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  normalizeLookupCompact,
  type EngineDataImportEngineCandidate,
  type EngineDataImportEngineMatch,
  type EngineDataImportReferenceMatch,
} from '@matricarmz/shared';

import {
  attributeDefs,
  attributeValues,
  directoryEngineBrands,
  entities,
  erpEngineCards,
} from '../database/schema.js';
import { getEngineDetails } from './engineService.js';

/** Код атрибута с номером двигателя. */
const ENGINE_NUMBER_CODE = 'engine_number';

/**
 * Все двигатели с таким номером (по каноническому ключу).
 *
 * Ищем в ДВУХ источниках:
 * - EAV — там лежат карточки, заведённые до появления строгой реплики, и она
 *   приезжает с сервера (зеркало);
 * - строгая реплика — туда пишет модуль переноса, и только что заведённая
 *   карточка (например, карточка прошлого заезда) видна там сразу, а в EAV
 *   приедет только с сервера. Без этого модуль заводил бы такую карточку
 *   заново на каждом проходе.
 */
async function findEngineIdsByNumber(
  db: BetterSQLite3Database,
  engineNumber: string,
): Promise<{ id: string; engineNumber: string }[]> {
  const key = normalizeLookupCompact(engineNumber);
  if (!key) return [];

  const out: { id: string; engineNumber: string }[] = [];
  const add = (id: string, num: string): void => {
    const cleanId = String(id ?? '').trim();
    if (!cleanId) return;
    if (out.some((item) => item.id === cleanId)) return;
    out.push({ id: cleanId, engineNumber: num });
  };

  const defs = await db
    .select({ id: attributeDefs.id })
    .from(attributeDefs)
    .where(eq(attributeDefs.code, ENGINE_NUMBER_CODE));
  const defId = defs[0]?.id;
  if (defId) {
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

    for (const row of rows) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(String(row.valueJson ?? ''));
      } catch {
        parsed = String(row.valueJson ?? '').trim();
      }
      const num = typeof parsed === 'string' ? parsed.trim() : '';
      if (!num || normalizeLookupCompact(num) !== key) continue;
      add(String(row.entityId ?? ''), num);
    }
  }

  // Строгая реплика: номер записан в колонку, а не в EAV. Ищем по вариантам
  // написания (как в файле, капсом и без пробелов — индекс по колонке), а
  // канон сверяем в JS: SQL-LOWER кириллицу не сворачивает.
  const raw = engineNumber.trim();
  const variants = [
    raw,
    raw.toUpperCase(),
    raw.replace(/\s+/g, ''),
    raw.replace(/\s+/g, '').toUpperCase(),
  ].filter((v, i, arr) => !!v && arr.indexOf(v) === i);
  if (variants.length > 0) {
    const strictRows = await db
      .select({ id: erpEngineCards.id, number: erpEngineCards.engineNumber })
      .from(erpEngineCards)
      .where(inArray(erpEngineCards.engineNumber, variants));
    for (const row of strictRows) {
      const num = String(row.number ?? '').trim();
      if (!num || normalizeLookupCompact(num) !== key) continue;
      add(String(row.id ?? ''), num);
    }
  }

  return out;
}

/**
 * Дата прихода заезда из значений карточки (мс).
 *
 * null — прихода в карточке нет: заезд по дате не опознать (см. правило
 * сверки в `shared/src/domain/engineDataImport.ts`).
 */
function arrivalDateMs(card: Record<string, unknown> | null | undefined): number | null {
  const raw = card?.arrival_date;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.trunc(raw);
  if (typeof raw === 'string') {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.trunc(n);
  }
  return null;
}

/**
 * Найти двигателя по номеру из файла и прочитать его карточку.
 *
 * Карточка читается в том виде, в каком её видит оператор: строгая реплика,
 * поверх — EAV (как в `engines:card:get`).
 *
 * ЗАЕЗДЫ. У одного номера бывает несколько карточек (повторные заезды), и
 * строка файла относится к одному из них. Поэтому читаются ВСЕ карточки
 * номера: у каждой — своя дата приезда, и по ней строка узнаёт свой заезд.
 */
export async function findEnginesForDataImport(
  db: BetterSQLite3Database,
  engineNumber: string,
): Promise<EngineDataImportEngineMatch> {
  const found = await findEngineIdsByNumber(db, engineNumber);
  const cards: Record<string, Record<string, unknown>> = {};
  const candidates: EngineDataImportEngineCandidate[] = [];
  for (const item of found) {
    const details = await getEngineDetails(db, item.id).catch(() => null);
    const card = (details?.attributes ?? {}) as Record<string, unknown>;
    cards[item.id] = card;
    candidates.push({
      engineId: item.id,
      engineNumber: item.engineNumber,
      arrivalDate: arrivalDateMs(card),
    });
  }
  // Карточка одна — она и есть карточка заезда. Карточек несколько — заезд
  // выбирает правило сверки дат, а пока карточка не выбрана.
  const single = candidates.length === 1 ? candidates[0]! : null;
  return {
    engineNumber: String(engineNumber ?? '').trim(),
    candidates,
    cards,
    card: single ? cards[single.engineId] ?? null : null,
  };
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
