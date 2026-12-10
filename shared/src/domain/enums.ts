// Общие перечисления домена MatricaRMZ (используются на клиенте и на сервере).

export const EntityTypeCode = {
  Engine: 'engine',
  EngineBrand: 'engine_brand',
  Customer: 'customer',
  Contract: 'contract',
  WorkOrder: 'work_order',
  Workshop: 'workshop',
  Section: 'section',
  Department: 'department',
  Product: 'product',
  Service: 'service',
  Category: 'category',
  Employee: 'employee',
  Part: 'part',
  PartTemplate: 'part_template',
  Unit: 'unit',
  Store: 'store',
  EngineNode: 'engine_node',
  LinkFieldRule: 'link_field_rule',
  Tool: 'tool',
  ToolProperty: 'tool_property',
  ToolCatalog: 'tool_catalog',
  PartEngineBrand: 'part_engine_brand',
  Nomenclature: 'nomenclature',
  EngineBrandGroup: 'engine_brand_group',
  /** Operator-built screens (UI builder pilot) — spec in `spec_json`, access via `section_id`. */
  UiScreen: 'ui_screen',
  /**
   * Изделие (продукция) — заказ владельца 09.12.2026: редукторы, каркасы и прочая
   * продукция ведутся по своим этапам, отдельно от двигателей.
   *
   * ⚠️ НЕ `product`: тот код занят номенклатурой/товарами
   * (`linkFieldRules.ts` — «номенклатур|товар|издели|продукт» → `product`).
   */
  ProductItem: 'product_item',
} as const;

export type EntityTypeCode = (typeof EntityTypeCode)[keyof typeof EntityTypeCode];

export const AttributeDataType = {
  Text: 'text',
  Number: 'number',
  Boolean: 'boolean',
  Date: 'date',
  Json: 'json',
  Link: 'link',
} as const;

export type AttributeDataType = (typeof AttributeDataType)[keyof typeof AttributeDataType];

export const OperationTypeCode = {
  Acceptance: 'acceptance', // приемка
  Kitting: 'kitting', // комплектовка
  Defect: 'defect', // дефектовка
  Repair: 'repair', // ремонт
  Completeness: 'completeness', // акт комплектности
  Test: 'test', // испытания
  Disassembly: 'disassembly', // разборка (передача на разборку)
  Otk: 'otk', // ОТК (контроль комплектности/разрешение)
  Packaging: 'packaging', // упаковка + место хранения
  Shipment: 'shipment', // отгрузка
  CustomerDelivery: 'customer_delivery', // подтверждение доставки/претензии
  SupplyRequest: 'supply_request', // заявки в снабжение
  ToolMovement: 'tool_movement', // движение инструмента
  StockReceipt: 'stock_receipt', // приход на склад
  StockIssue: 'stock_issue', // расход со склада
  StockTransfer: 'stock_transfer', // перемещение между складами
  WorkshopTransfer: 'workshop_transfer', // передача двигателя между цехами (межцеховая, «отдал»)
} as const;

export type OperationTypeCode = (typeof OperationTypeCode)[keyof typeof OperationTypeCode];


