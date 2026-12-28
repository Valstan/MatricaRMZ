/**
 * Заморозка EAV-записи договоров и контрагентов (C5 трека B, D-281).
 *
 * Ядро этих карточек пишется только строгими дверями (`contractStrictService`) в
 * `erp_contracts` / `erp_counterparties`. EAV-коды ниже закрыты для записи на всех
 * слоях — сервер, клиент, push старых клиентов; вложения/`has_files` и платежи
 * (`contract_payments`) сюда НЕ входят: у вложений EAV остаётся, у платежей своя
 * заморозка (шаг 5 плана).
 *
 * Гейт — по паре (тип сущности, код): `customer_id` и `number` есть у разных
 * типов, и закрывать их «по коду» значило бы закрыть чужие карточки.
 */
export const FROZEN_EAV_ATTRS: Readonly<Record<string, readonly string[]>> = {
  contract: [
    'number',
    'internal_number',
    'goz_name',
    'goz_igk',
    'goz_separate_account_number',
    'goz_separate_account_bank',
    'goz_separate_account',
    'date',
    'due_date',
    'customer_id',
    'comment',
    'contract_sections',
    'contract_execution_parts',
  ],
  customer: ['name', 'short_name', 'inn', 'kpp', 'address', 'email', 'phone'],
};

const FROZEN_SETS = new Map(
  Object.entries(FROZEN_EAV_ATTRS).map(([type, codes]) => [type.toLowerCase(), new Set(codes.map((c) => c.toLowerCase()))]),
);
const FROZEN_ATTR_CODES = new Set(Object.values(FROZEN_EAV_ATTRS).flat().map((c) => c.toLowerCase()));

/** Быстрая проверка: код вообще встречается в замороженных наборах (без запроса типа). */
export function isFrozenEavAttrCode(attrCode: string | null | undefined): boolean {
  return !!attrCode && FROZEN_ATTR_CODES.has(attrCode.toLowerCase());
}

/** Код атрибута этого типа закрыт для EAV-записи (C5). */
export function isFrozenEavAttr(entityTypeCode: string | null | undefined, attrCode: string | null | undefined): boolean {
  if (!entityTypeCode || !attrCode) return false;
  return FROZEN_SETS.get(entityTypeCode.toLowerCase())?.has(attrCode.toLowerCase()) ?? false;
}

/** Причина отказа для skipped/логов — одна на все слои. */
export function frozenEavAttrReason(entityTypeCode: string | null | undefined, attrCode: string | null | undefined): string {
  return `forbidden:frozen_eav_attr:${String(entityTypeCode ?? '').toLowerCase()}.${String(attrCode ?? '').toLowerCase()}`;
}
