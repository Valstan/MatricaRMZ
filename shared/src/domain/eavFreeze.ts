/**
 * Заморозка EAV-записи договоров, контрагентов, карточек двигателей, платежей, услуг и
 * складских справочников (C5, E5, шаг 5, B5a-2 и B5b-2 трека B, D-281).
 *
 * Ядро этих карточек пишется только строгими дверями (`contractStrictService`,
 * `engineStrictService`, `serviceStrictService`) в `erp_contracts` / `erp_counterparties` /
 * `erp_engine_cards` / `directory_services`. EAV-коды ниже закрыты для записи на всех слоях —
 * сервер, клиент, push старых клиентов. Вложения двигателя (`attachments`,
 * `passport_attachments`, `reclamation_attachments`), `photos` и `part_ids` закрыты
 * B6.2-1b; вложения договора (`has_files`, `attachments`) остаются в EAV. Платежи
 * (`contract_payments`) закрыты с шага 5: они живут в строгих
 * `erp_contract_payment_slots` / `erp_contract_payments`.
 *
 * Гейт — по паре (тип сущности, код): `customer_id` и `number` есть у разных
 * типов, и закрывать их «по коду» значило бы закрыть чужие карточки.
 */
export const ENGINE_CARD_EAV_CODES: readonly string[] = [
  'repeat_arrival_flag',
  'number_collision_flag',
  'engine_number',
  'engine_internal_number',
  'engine_internal_number_year',
  'engine_brand_id',
  'engine_brand',
  'arrival_date',
  'customer_id',
  'contract_id',
  'contract_section_number',
  'workshop_id',
  'status_rework_sent',
  'status_rework_sent_date',
  'status_scrap_confirmed',
  'status_scrap_confirmed_date',
  'status_repair_started',
  'status_repair_started_date',
  'status_repaired',
  'status_repaired_date',
  'status_customer_sent',
  'status_customer_sent_date',
  'status_customer_accepted',
  'status_customer_accepted_date',
  'status_storage_received',
  'status_storage_received_date',
  'status_rejected',
  'status_rejected_date',
  'scrap_reason',
  'reclamation_accepted_date',
  'reclamation_customer_reason',
  'reclamation_actual_defect',
  'reclamation_defect_nature',
  'reclamation_act_number',
  'reclamation_verdict_date',
  'reclamation_shipped_date',
  'reclamation_comment',
  'reclamation_verdict',
  'reclamation_repair_status',
  'reclamation_flag',
  'previous_arrival_id',
  'merged_into',
  'arrival_invoice',
  'shipment_invoice',
  'engine_note',
  'docs_state',
  'docs_aspvr_contractor_date',
  'docs_vp_sent_date',
  'docs_vp_returned_date',
  'docs_aspvr_customer_scan_date',
  'docs_aspvr_customer_original_date',
  'docs_track_or_act',
  'docs_aspvr_signed_customer_date',
  'docs_aspvr_customer_received',
  'docs_return_scan_date',
  'docs_return_original_date',
  'docs_note',
  // B6.2-1b: вложения двигателя, фото и part_ids — строгие колонки/двери; EAV-след закрыт.
  'attachments',
  'passport_attachments',
  'reclamation_attachments',
  'photos',
  'part_ids',
];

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
    'contract_payments',
    // B6.2-1b-iii: строгие колонки договора — источник правды, EAV-коды закрыты.
    'status',
    'engine_count_total',
    'contract_amount_rub',
  ],
  customer: ['name', 'short_name', 'inn', 'kpp', 'address', 'email', 'phone'],
  // B5a-2 2c: карточка услуги — строгая `directory_services`; EAV остаётся только у
  // `attachments` и `part_ids`.
  service: ['name', 'description', 'unit', 'price', 'engine_brand_ids'],
  // B5b-2: складские справочники — строгие таблицы; `warehouse_ref` выведен из клиентских
  // путей, склады живут в `warehouse_locations`.
  nomenclature_group: ['name', 'kind'],
  unit: ['name', 'short_code'],
  stock_write_off_reason: ['name', 'code', 'reason_class'],
  warehouse_ref: ['name', 'code', 'address'],
  // B5c-2: инструмент — строгая `erp_tool_instances`; фото и вложения остаются EAV.
  tool: [
    'name',
    'tool_number',
    'serial_number',
    'description',
    'tool_catalog_id',
    'department_id',
    'received_at',
    'retired_at',
    'retire_reason',
    'properties',
  ],
  // B5c-2: справочник свойств инструмента — строгая `directory_tool_properties`.
  tool_property: ['name', 'params'],
  // B5d: категории — строгая directory_categories; дерево parent_id и имя в EAV закрыты.
  category: ['name', 'parent_id'],
  // B5d: должности — строгая directory_positions; имя и категория в EAV закрыты.
  position_ref: ['name', 'category'],
  // B5d: подразделения — строгая directory_departments; имя и код в EAV закрыты.
  department: ['name', 'code'],
  // B5d: экраны конструктора — строгая ui_screens; все четыре EAV-атрибута закрыты.
  ui_screen: ['name', 'section_id', 'spec_json', 'created_by'],
  engine: ENGINE_CARD_EAV_CODES,
};

const FROZEN_SETS = new Map(
  Object.entries(FROZEN_EAV_ATTRS).map(([type, codes]) => [type.toLowerCase(), new Set(codes.map((c) => c.toLowerCase()))]),
);
const FROZEN_ATTR_CODES = new Set(Object.values(FROZEN_EAV_ATTRS).flat().map((c) => c.toLowerCase()));

/** Быстрая проверка: код вообще встречается в замороженных наборах (без запроса типа). */
export function isFrozenEavAttrCode(attrCode: string | null | undefined): boolean {
  return !!attrCode && FROZEN_ATTR_CODES.has(attrCode.toLowerCase());
}

/** Код атрибута этого типа закрыт для EAV-записи (C5/E5). */
export function isFrozenEavAttr(entityTypeCode: string | null | undefined, attrCode: string | null | undefined): boolean {
  if (!entityTypeCode || !attrCode) return false;
  return FROZEN_SETS.get(entityTypeCode.toLowerCase())?.has(attrCode.toLowerCase()) ?? false;
}

/** Причина отказа для skipped/логов — одна на все слои. */
export function frozenEavAttrReason(entityTypeCode: string | null | undefined, attrCode: string | null | undefined): string {
  return `forbidden:frozen_eav_attr:${String(entityTypeCode ?? '').toLowerCase()}.${String(attrCode ?? '').toLowerCase()}`;
}
