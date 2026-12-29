// Гейт уникальности внутреннего номера договора («20/ГОЗ-25»). Смысл номера и
// почему он обязан быть уникальным — shared/src/domain/contractInternalNumber.ts.
// Leaf-модуль по образцу engineNumberGuard: импортируется гейтом записи
// (adminMasterdataService) и не тянет за собой сервисы.
import {
  contractInternalNumberKey,
  type ContractInternalNumberDuplicate,
} from '@matricarmz/shared';
import { isNull } from 'drizzle-orm';

import { db } from '../database/db.js';
import { erpContracts } from '../database/schema.js';

/**
 * Живой договор, уже занявший этот внутренний номер, — или null.
 *
 * Сравнение по нормализованному ключу, а не по строке: «20/ГОЗ-25» и «20 гоз 25»
 * должны считаться одним номером. Удалённые записи (`deleted_at`) не мешают:
 * освободить номер, удалив договор, — законный сценарий.
 *
 * B2 (миграция 0084): читает строгую erp_contracts — триггерное зеркало EAV,
 * синхронное с любым путём записи, — вместо скана attribute_values. Нормализация
 * ключа остаётся в TS (contractInternalNumberKey), поэтому сравниваем в памяти:
 * живых договоров десятки, полный проход дешевле дублирования нормализации в SQL.
 */
export async function findContractInternalNumberDuplicate(
  internalNumber: unknown,
  excludeEntityId?: string,
): Promise<ContractInternalNumberDuplicate | null> {
  const key = contractInternalNumberKey(internalNumber);
  if (!key) return null;

  const rows = await db
    .select({ id: erpContracts.id, internalNumber: erpContracts.internalNumber, number: erpContracts.number })
    .from(erpContracts)
    .where(isNull(erpContracts.deletedAt));

  for (const row of rows) {
    const id = String(row.id);
    if (excludeEntityId && id === excludeEntityId) continue;
    const number = String(row.internalNumber ?? '').trim();
    if (!number || contractInternalNumberKey(number) !== key) continue;
    return { id, internalNumber: number, contractNumber: String(row.number ?? '').trim() };
  }
  return null;
}

/**
 * Ключ основного номера договора для сравнения: пробелы схлопываются, регистр не важен.
 * Та же нормализация, что у клиента (`normalizeContractNumber` в карточке договора), —
 * иначе «2224…/2026-2027» и «2224…/2026-2027 » считались бы разными номерами.
 */
function contractNumberKey(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Живой договор с тем же ОСНОВНЫМ номером — или null.
 *
 * Уникальность основного номера на сервере не держалась вовсе, и 29.12.2026 оператор
 * завёл второй договор с тем же номером: в поле выбора договора карточки двигателя
 * договор назывался внутренним номером, оператор не нашёл его по основному и создал
 * заново. Дальше двигатель цеплялся к дублю, а настоящий договор «терял» двигателя.
 * Удалённые записи (`deleted_at`) не мешают.
 */
export async function findContractNumberDuplicate(
  number: unknown,
  excludeEntityId?: string,
): Promise<{ id: string; number: string } | null> {
  const key = contractNumberKey(number);
  if (!key) return null;

  const rows = await db
    .select({ id: erpContracts.id, number: erpContracts.number })
    .from(erpContracts)
    .where(isNull(erpContracts.deletedAt));

  for (const row of rows) {
    const id = String(row.id);
    if (excludeEntityId && id === excludeEntityId) continue;
    const value = String(row.number ?? '').trim();
    if (!value || contractNumberKey(value) !== key) continue;
    return { id, number: value };
  }
  return null;
}
