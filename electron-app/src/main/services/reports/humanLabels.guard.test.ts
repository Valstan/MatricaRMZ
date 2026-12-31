/**
 * Тест-сторож правила проекта: **оператору никогда не показывают служебный код и никогда
 * не показывают идентификатор**. Гоняет пресеты отчётов на синтетической фикстуре и падает,
 * если такая строка доехала до ячейки, подзаголовка, подвала или подписи итога.
 *
 * ПОЧЕМУ СТОРОЖ, А НЕ ОБЫЧНЫЕ ТЕСТЫ. Правило нарушается не логикой, а фолбэком: `?? id`,
 * `|| code`, `.slice(0, 8)`. Такой фолбэк проходит любой тест на числа и любой typecheck —
 * тип у него строковый и верный. Ловится он только прогоном на данных с дырами.
 *
 * ЧЕТЫРЕ РЕШЕНИЯ, ПРИНЯТЫЕ ДО КОДА (иначе будут выдуманы заново):
 *
 * 1. **Гоняем через `buildReportByPreset`, а не билдеры напрямую.** Диспетчер — часть
 *    маршрута оператора, и у него своя ловушка: `getPreset` (`context.ts`) на неизвестный id
 *    возвращает ПЕРВОЕ определение каталога, а не ошибку. Билдер, забывший поменять
 *    `presetId`, отдал бы чужие колонки, а сторож этого бы не заметил — поэтому каждый
 *    прогон сверяет `report.presetId` с ожидаемым.
 * 2. **Никакого отсева «в тексте есть кириллица — значит человеческое».** Строка
 *    «Марка a3f19b2c-…: BOM не найден» содержит и кириллицу, и идентификатор; такой отсев
 *    пропускает половину нарушений. Детектор смотрит на форму подстрок, а не на алфавит ячейки.
 * 3. **Идентификаторы фикстуры известны сторожу поимённо.** Это ловит форму, которую общий
 *    детектор поймать не может в принципе: обрезок `id.slice(0, 8)` неотличим от артикула,
 *    если не знать исходный id. Мы его знаем — фикстуру пишем мы.
 * 4. **Две фикстуры на каждый пресет.** «Полная» (все справочники на месте) ловит эхо кодов,
 *    которое печатается даже при идеальных данных: статусы, типы операций, разделы. «Дырявая»
 *    (части справочников нет) ловит фолбэки `?? id`. Одной фикстурой ловится только половина.
 *
 * Пресет, который сторож не гоняет, обязан лежать в `humanLabelsExceptions.ts` с обоснованием:
 * молчаливого пропуска быть не должно.
 */
import { describe, expect, it, vi } from 'vitest';

// Диспетчер тянет `electron` ради журнала main-процесса; журнал глотает свои ошибки сам,
// поэтому пустого объекта достаточно — писать в файл на прогоне тестов и не надо.
vi.mock('electron', () => ({ app: {} }));

// Справочник складов приходит по сети (локальной реплики нет). Сторож раньше гонял билдеры
// офлайн и подсовывал в фикстуру движения поле `warehouseId` — колонки с таким именем в
// клиентской реплике не существует, то есть «второй путь» жил только в тесте и держал
// зелёным мёртвый код. Теперь справочник отвечает, как в жизни.
vi.mock('../httpClient.js', () => ({
  httpAuthed: async (_db: unknown, _base: string, path: string) =>
    path.startsWith('/warehouse-locations')
      ? {
          ok: true,
          json: { ok: true, rows: [{ id: 'w-1', code: 'workshop_3', name: 'Цех №3', type: 'workshop' }] },
        }
      : { ok: true, json: { ok: true, rows: [] } },
}));

import {
  REPORT_PRESET_DEFINITIONS,
  StockMovementType,
  WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_PART,
  WarehouseDocumentType,
  WarehouseDocumentWorkflowStatus,
  hasHumanLabel,
  HUMAN_LABEL_NO_NUMBER,
  looksLikeIdentifier,
  stripIdentifierTokens,
} from '@matricarmz/shared';

import {
  attributeDefs,
  attributeValues,
  directoryDepartments,
  directoryServices,
  entities,
  entityTypes,
  erpDocumentHeaders,
  erpEmployeeCards,
  erpEngineAssemblyBom,
  erpEngineAssemblyBomBrandLinks,
  erpEngineAssemblyBomLines,
  erpEngineNumbers,
  erpContractPaymentSlots,
  erpContractPayments,
  erpNomenclature,
  erpRegStockBalance,
  erpRegStockMovements,
  operations,
  ppeAbsences,
  ppeCardNorms,
  ppeCollectiveLines,
  ppeCollectives,
  ppeGroupMembers,
  ppeGroupNorms,
  ppeGroups,
  ppeIssueCards,
  ppeIssueEntries,
  ppeNormLines,
  ppeNormSets,
  erpEmployeeChildren,
  erpGiftRecords,
  erpToolInstances,
} from '../../database/schema.js';

import { buildReportByPreset } from './dispatch.js';
import { HUMAN_LABEL_GUARD_EXCEPTIONS, HUMAN_LABEL_GUARD_UNCOVERED_PRESETS, findGuardException } from './humanLabelsExceptions.js';

// ---------------------------------------------------------------------------
// Фикстура
// ---------------------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 4, 12);

/**
 * Идентификаторы фикстуры. Намеренно узнаваемые: сторож ищет в ячейках не только их целиком,
 * но и любой их префикс от 6 знаков — ровно так выглядит `id.slice(0, 8)` в колонке «Заявка».
 * Настоящих UUID из прода тут быть не должно, иначе поиск префикса начнёт ловить совпадения.
 */
const ID = {
  brand: 'aa110000-0000-4000-8000-000000000001',
  brandNameless: 'aa110000-0000-4000-8000-000000000002',
  /** Марки с таким id в справочнике нет вовсе — не «без названия», а висячая ссылка. */
  brandMissing: 'aa110000-0000-4000-8000-000000000003',
  engine: 'bb220000-0000-4000-8000-000000000001',
  engineNoNumber: 'bb220000-0000-4000-8000-000000000002',
  engineScrap: 'bb220000-0000-4000-8000-000000000003',
  contract: 'cc330000-0000-4000-8000-000000000001',
  counterparty: 'dd440000-0000-4000-8000-000000000001',
  employee: 'ee550000-0000-4000-8000-000000000001',
  /** Ребёнок сотрудника (детский модуль) и запись о выдаче подарка ему. */
  child: 'ee560000-0000-4000-8000-000000000001',
  gift: 'ee570000-0000-4000-8000-000000000001',
  /** Ребёнок с висячим родителем: сотрудника с таким id в справочнике нет. */
  childOrphan: 'ee560000-0000-4000-8000-000000000002',
  tool: 'ff660000-0000-4000-8000-000000000001',
  service: 'a1770000-0000-4000-8000-000000000001',
  product: 'b2880000-0000-4000-8000-000000000001',
  part: 'c3990000-0000-4000-8000-000000000001',
  /** Детали с таким id нет — висячая ссылка в списке `part_ids` услуги. */
  partMissing: 'c3990000-0000-4000-8000-000000000002',
  partLink: 'd4aa0000-0000-4000-8000-000000000001',
  /** Марки с таким id нет — висячая ссылка в СПИСКЕ марок карточки детали (`engine_brand_ids`). */
  brandMissingInList: 'aa110000-0000-4000-8000-000000000004',
  department: 'c3990000-0000-4000-8000-000000000009',
  /** Подразделения с таким id в справочнике нет — висячая ссылка в карточке сотрудника. */
  departmentMissing: 'c3990000-0000-4000-8000-00000000000b',
  partCard: 'c3990000-0000-4000-8000-00000000000a',
  nomenclature: 'e5bb0000-0000-4000-8000-000000000001',
  nomenclatureMissing: 'e5bb0000-0000-4000-8000-000000000002',
  /** Спецодежда: базовая модель и размер-вариант для отчётов Кладовщика. */
  ppeNomBase: 'e5bb0000-0000-4000-8000-000000000011',
  ppeNomSize: 'e5bb0000-0000-4000-8000-000000000012',
  ppeNormSet: 'aa770000-0000-4000-8000-000000000001',
  ppeGroupNormSet: 'aa770000-0000-4000-8000-000000000002',
  ppeGroup: 'aa770000-0000-4000-8000-000000000003',
  ppeCollective: 'aa770000-0000-4000-8000-000000000004',
  ppeCard: '9c880000-0000-4000-8000-000000000001',
  /** Вторая карточка — на сотрудника из справочника клиента (EAV), не из импорта ЗУП. */
  ppeEavCard: '9c880000-0000-4000-8000-000000000002',
  ppeEmployee: 'ee550000-0000-4000-8000-000000000007',
  /** Сотрудника с таким id в реплике нет — висячая ссылка в карточке СИЗ. */
  ppeEmployeeMissing: 'ee550000-0000-4000-8000-000000000008',
  warehouse: 'f6cc0000-0000-4000-8000-000000000001',
  docHeader: '07dd0000-0000-4000-8000-000000000001',
  docHeaderDrifted: '07dd0000-0000-4000-8000-000000000002',
  bom: '07dd0000-0000-4000-8000-00000000000b',
  operation: '18ee0000-0000-4000-8000-000000000001',
  operationCompleteness: '18ee0000-0000-4000-8000-000000000002',
  workOrder: '18ee0000-0000-4000-8000-000000000003',
  repairFundInstance: '18ee0000-0000-4000-8000-000000000004',
  supplyRequest: '29ff0000-0000-4000-8000-000000000001',
  workSheetRow: '3a000000-0000-4000-8000-000000000001',
  workSheetRowNoNumber: '3a000000-0000-4000-8000-000000000002',
  /** Цеха с таким id справочник не знает — висячая ссылка в строке этапа работ. */
  workshopMissing: '3a000000-0000-4000-8000-000000000003',
} as const;

const ALL_FIXTURE_IDS: string[] = Object.values(ID);

/**
 * Односложные служебные коды, которые фикстура кладёт в данные ИМЕННО ЭТИ и никакие другие.
 * Коды с подчёркиванием (`in_assembly`, `assembly_return_in_scrap`, `fulfilled_full`) сюда не
 * входят — их ловит общее правило ниже; а вот одиночное латинское слово общее правило от
 * артикула отличить не может, и единственное, что позволяет его судить, — знание фикстуры.
 *
 * Список обязан отражать фикстуру, а не пожелания: код, которого фикстура не кладёт, здесь
 * бесполезен и лжив — он создаёт впечатление проверки, которой нет.
 */
const SERVICE_CODES = [
  'received', // engine_phase двигателя
  'posted', // статус приходного документа
  'receipt', // тип движения и тип документа
  'primary', // ключ раздела контракта
  'material', // itemType номенклатуры
  'advance', // вид платежа
  'defect', // тип операции (акт дефектовки)
  'completeness', // тип операции (акт комплектности)
] as const;

/**
 * Код, которого клиентский словарь не знает. Не выдумка ради красного теста: клиент и сервер
 * выпускаются порознь, движения приезжают синхронизацией как есть, и ровно на этот случай в
 * коде живут фолбэки `?? code`. Фикстура моделирует «сервер ушёл вперёд», а не «ошибка в БД».
 */
const DRIFTED_MOVEMENT_TYPE = 'quarantine_in';
const DRIFTED_DOCUMENT_STATUS = 'awaiting_approval';
const DRIFTED_DOCUMENT_TYPE = 'quarantine_act';

type Row = Record<string, unknown>;

type FixtureShape = {
  /** Дырявая: справочники неполные, а часть кодов клиенту неизвестна — ловит фолбэки `?? id`. */
  leaky: boolean;
};

function eavRows(shape: FixtureShape) {
  const types: Row[] = [
    'engine',
    'engine_brand',
    'contract',
    'counterparty',
    'employee',
    'department',
    'tool',
    'service',
    'product',
    'part',
    'part_engine_brand',
    'nomenclature',
  ].map((code) => ({ id: `T_${code}`, code }));

  const entityRows: Row[] = [
    { id: ID.brand, typeId: 'T_engine_brand' },
    { id: ID.brandNameless, typeId: 'T_engine_brand' },
    { id: ID.contract, typeId: 'T_contract' },
    { id: ID.counterparty, typeId: 'T_counterparty' },
    { id: ID.engine, typeId: 'T_engine' },
    { id: ID.engineNoNumber, typeId: 'T_engine' },
    { id: ID.engineScrap, typeId: 'T_engine' },
    { id: ID.employee, typeId: 'T_employee' },
    { id: ID.department, typeId: 'T_department' },
    { id: ID.tool, typeId: 'T_tool' },
    { id: ID.service, typeId: 'T_service' },
    { id: ID.product, typeId: 'T_product' },
    { id: ID.part, typeId: 'T_part' },
    { id: ID.partLink, typeId: 'T_part_engine_brand' },
    // Номенклатура спецодежды как EAV-сущность: цена для «Заявки» и «Потребности в год»
    // берётся из атрибута `price`, как у услуг. Дырявая — без цены, деньги обязаны стать прочерком.
    { id: ID.ppeNomSize, typeId: 'T_nomenclature' },
  ];

  const attrs: Record<string, Record<string, unknown>> = {
    [ID.brand]: { name: 'Д-245' },
    // Дырявая фикстура: у марки нет названия — именно здесь прежде печатался UUID.
    [ID.brandNameless]: shape.leaky ? {} : { name: 'ЯМЗ-238' },
    [ID.counterparty]: { name: 'ООО «Ремонтник»', inn: '4345000000' },
    [ID.contract]: {
      contract_sections: {
        primary: {
          number: '100/2026',
          internalNumber: 'вн-7',
          customerId: ID.counterparty,
          signedAt: T0,
          dueAt: T0 + 30 * DAY,
          engineBrands: [{ engineBrandId: ID.brand, qty: 4, unitPrice: 150_000 }],
          parts: [],
        },
        addons: [],
      },
      due_date: T0 + 30 * DAY,
      customer_id: ID.counterparty,
      contract_payments: {
        version: 1,
        slots: [
          {
            id: 'slot-1',
            sectionKey: 'primary',
            engineId: ID.engine,
            engineBrandId: shape.leaky ? ID.brandMissing : ID.brand,
            contractPriceKop: 15_000_000,
            payments: [{ id: 'p1', date: '2026-05-12', amountKop: 5_000_000, kind: 'advance', countdownStart: true }],
          },
        ],
      },
    },
    [ID.engine]: {
      engine_number: 'ДВ-1001',
      engine_brand_id: ID.brand,
      contract_id: ID.contract,
      arrival_date: T0,
      engine_phase: 'in_assembly',
      status_repaired: true,
    },
    [ID.engineNoNumber]: {
      // Дырявая: ни номера, ни имени — фолбэк прежде подставлял идентификатор.
      ...(shape.leaky ? {} : { engine_number: 'ДВ-1002' }),
      // Дырявая: марка ссылается на сущность, которой в справочнике нет вовсе. Это не то же
      // самое, что марка без названия: там снапшот отдаёт «(без названия)», а тут — ничего,
      // и фолбэк волен подставить сам идентификатор.
      engine_brand_id: shape.leaky ? ID.brandMissing : ID.brand,
      contract_id: ID.contract,
      arrival_date: T0 + DAY,
      engine_phase: 'received',
    },
    [ID.engineScrap]: {
      engine_number: 'ДВ-1003',
      engine_brand_id: shape.leaky ? ID.brandNameless : ID.brand,
      contract_id: ID.contract,
      arrival_date: T0 + DAY,
      status_scrap_confirmed: true,
    },
    [ID.employee]: {
      full_name: 'Иванов Иван Иванович',
      login: 'ivanov',
      personnel_number: 'ТН-15',
      position: 'Слесарь',
      // Дырявая: подразделение указано, но такой сущности нет — фолбэк волен подставить id.
      department_id: shape.leaky ? ID.departmentMissing : ID.department,
      is_working: true,
    },
    [ID.department]: { name: 'Ремонтный участок', code: 'РУ-1' },
    [ID.tool]: { name: 'Ключ динамометрический', inventory_number: 'ИНВ-12', status: 'in_inventory' },
    [ID.service]: {
      name: 'Шлифовка коленвала',
      price: 5000,
      // Дырявая: одна из привязанных деталей — висячая ссылка. Прежде фолбэк печатал в колонке
      // «Привязанные детали» сам идентификатор, и оператор читал его в одном ряду с названиями.
      part_ids: shape.leaky ? [ID.part, ID.partMissing] : [ID.part],
    },
    [ID.product]: { name: 'Прокладка ГБЦ', price: 320 },
    [ID.part]: {
      name: 'Коленвал',
      part_number: 'Д245-1005020',
      // Дырявая: вторая ветка «Совместимости» читает СПИСОК марок карточки детали, и марки из
      // списка в справочнике нет. Ветка отдельная от связки ниже — фолбэк в ней свой.
      ...(shape.leaky ? { engine_brand_ids: [ID.brandMissingInList] } : {}),
    },
    // Дырявая: связка «деталь ↔ марка» указывает на марку, которой в справочнике нет вовсе.
    [ID.partLink]: { part_id: ID.part, engine_brand_id: shape.leaky ? ID.brandMissing : ID.brand },
    [ID.ppeNomSize]: {
      name: 'Куртка зимняя утеплённая, р.52-54',
      ...(shape.leaky ? {} : { price: 1200 }),
    },
  };

  const codes = new Set<string>();
  for (const map of Object.values(attrs)) for (const code of Object.keys(map)) codes.add(code);
  const defRows: Row[] = [...codes].map((code) => ({ id: `D_${code}`, code }));

  const valueRows: Row[] = [];
  for (const [entityId, map] of Object.entries(attrs)) {
    for (const [code, value] of Object.entries(map)) {
      valueRows.push({ entityId, attributeDefId: `D_${code}`, valueJson: JSON.stringify(value) });
    }
  }
  return { types, entityRows, defRows, valueRows };
}

function operationRows(shape: FixtureShape): Row[] {
  const base = { performedBy: 'ivanov', createdAt: T0, updatedAt: T0, status: 'done' };
  return [
    {
      ...base,
      id: ID.operation,
      engineEntityId: ID.engine,
      operationType: 'defect',
      performedAt: T0 + DAY,
      metaJson: JSON.stringify({
        kind: 'repair_checklist',
        answers: {
          defect_items: {
            kind: 'table',
            rows: [{ part_name: 'Коленвал', part_number: 'Д245-1005020', scrap_qty: 1 }],
          },
        },
      }),
    },
    {
      ...base,
      id: ID.operationCompleteness,
      engineEntityId: ID.engine,
      operationType: 'completeness',
      performedAt: T0 + DAY,
      metaJson: JSON.stringify({
        kind: 'repair_checklist',
        answers: {
          completeness_items: {
            kind: 'table',
            rows: [{ part_name: 'Гильза', assembly_unit_number: 'Д245-1002021', quantity: 4, actual_qty: 1 }],
          },
        },
      }),
    },
    // Этапы работ (15.09.2026): строка — запись истории ремонта с meta.sheet. Дырявая:
    // цех ссылается на несуществующий, у второго двигателя нет номера — ровно тут фолбэки
    // печатали бы UUID и обрезок id.
    {
      ...base,
      id: ID.workSheetRow,
      engineEntityId: ID.engine,
      operationType: 'repair_history_entry',
      performedAt: T0 + 3 * DAY,
      metaJson: JSON.stringify({
        kind: 'repair_history',
        action: 'Обкатка',
        at: T0 + 3 * DAY,
        entryType: 'sheet',
        ...(shape.leaky ? { workshopId: ID.workshopMissing } : {}),
        sheet: { typeId: 'obk-type', typeCode: 'obkatka', typeName: 'Обкатка', fields: [{ code: 'hours', label: 'Часы обкатки', type: 'number', value: 4 }] },
      }),
    },
    {
      ...base,
      id: ID.workSheetRowNoNumber,
      engineEntityId: ID.engineNoNumber,
      operationType: 'repair_history_entry',
      performedAt: T0 + 4 * DAY,
      metaJson: JSON.stringify({
        kind: 'repair_history',
        action: 'Укладка',
        at: T0 + 4 * DAY,
        entryType: 'sheet',
        sheet: { typeId: 'ukl-type', typeCode: 'ukladka', typeName: 'Укладка', fields: [] },
      }),
    },
    {
      ...base,
      id: ID.supplyRequest,
      engineEntityId: ID.engine,
      operationType: 'supply_request',
      performedAt: T0 + 2 * DAY,
      metaJson: JSON.stringify({
        kind: 'supply_request',
        // Дырявая: номера у заявки нет — ровно тут фолбэк печатал огрызок идентификатора.
        ...(shape.leaky ? {} : { requestNumber: 'ЗАЯВКА-7' }),
        status: 'fulfilled_full',
        compiledAt: T0 + 2 * DAY,
        items: [{ name: 'Коленвал', qty: 3, deliveries: [{ qty: 3, deliveredAt: T0 + 3 * DAY }] }],
      }),
    },
    {
      ...base,
      id: ID.workOrder,
      engineEntityId: ID.engine,
      operationType: 'work_order',
      performedAt: T0 + 4 * DAY,
      // Дырявая: исполнителя нет среди карточек сотрудников — в колонку «Создал» уходит логин
      // вместо ФИО. Логин намеренно обычный: выдуманный `unknown_login` сторож поймал бы как
      // служебный код, и претензия оказалась бы к фикстуре, а не к коду.
      performedBy: shape.leaky ? 'petrov' : 'ivanov',
      metaJson: JSON.stringify({
        kind: 'work_order',
        workOrderNumber: 41,
        orderDate: T0 + 4 * DAY,
        partName: 'Коленвал',
        totalAmountRub: 5000,
        workGroups: [{ partName: 'Коленвал', lines: [{ serviceName: 'Шлифовка коленвала', qty: 1, amountRub: 5000 }] }],
        crew: [{ employeeId: ID.employee, employeeName: 'Иванов Иван Иванович', ktu: 1, payoutRub: 5000 }],
      }),
    },
    {
      ...base,
      id: ID.repairFundInstance,
      engineEntityId: ID.engine,
      operationType: 'repair_fund_instance',
      performedAt: T0 + 5 * DAY,
      metaJson: JSON.stringify({
        kind: 'repair_fund_instance',
        status: 'in_fund',
        // Дырявая: номенклатуры с таким id в справочнике нет — фолбэк печатает сам id.
        nomenclatureId: shape.leaky ? ID.nomenclatureMissing : ID.nomenclature,
        stampedNumber: 'К-12',
      }),
    },
  ];
}

function paymentRows(shape: FixtureShape) {
  // Строгая реплика платежей — то же содержимое, что EAV contract_payments выше:
  // отчёты читают strict, EAV остаётся только переходным фолбэком по свежести.
  const slots: Row[] = [
    {
      id: 'slot-1',
      contractId: ID.contract,
      sectionKey: 'primary',
      engineBrandId: shape.leaky ? ID.brandMissing : ID.brand,
      engineId: ID.engine,
      contractPriceKop: 15_000_000,
      createdAt: T0,
      updatedAt: T0,
      lastServerSeq: null,
      deletedAt: null,
      syncStatus: 'synced',
    },
  ];
  const pays: Row[] = [
    {
      id: 'p1',
      slotId: 'slot-1',
      date: '2026-05-12',
      amountKop: 5_000_000,
      kind: 'advance',
      note: null,
      countdownStart: true,
      createdAt: T0,
      updatedAt: T0,
      lastServerSeq: null,
      deletedAt: null,
      syncStatus: 'synced',
    },
  ];
  return { slots, pays };
}

function erpRows(shape: FixtureShape) {
  const nomenclature: Row[] = [
    {
      id: ID.nomenclature,
      code: 'НОМ-001',
      name: 'Коленвал Д-245',
      itemType: 'material',
      // Зеркало детали: остаток той же детали числится и по номенклатуре, и по карточке —
      // строка «двойного учёта» в аудите путей склада.
      specJson: JSON.stringify({ source: WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_PART, partId: ID.partCard, article: 'Д245-1005020' }),
      isActive: true,
      createdAt: T0,
      updatedAt: T0,
    },
    // Кладовщик: базовая модель и размер-вариант (parent_nomenclature_id, category workwear).
    {
      id: ID.ppeNomBase,
      code: 'СИЗ-КУРТ',
      name: 'Куртка зимняя утеплённая',
      itemType: 'material',
      category: 'workwear',
      isActive: true,
      createdAt: T0,
      updatedAt: T0,
    },
    {
      id: ID.ppeNomSize,
      code: 'СИЗ-КУРТ-52',
      name: 'Куртка зимняя утеплённая, р.52-54',
      itemType: 'material',
      category: 'workwear',
      parentNomenclatureId: ID.ppeNomBase,
      isActive: true,
      createdAt: T0,
      updatedAt: T0,
    },
  ];
  const headers: Row[] = [
    {
      id: ID.docHeader,
      docType: WarehouseDocumentType.PurchaseReceipt,
      docNo: 'ПР-15',
      docDate: T0 + 3 * DAY,
      status: shape.leaky ? DRIFTED_DOCUMENT_STATUS : WarehouseDocumentWorkflowStatus.Posted,
      // Приход сшивается с заявкой снабжения через идентификатор в ссылке — это ключ, не показ.
      payloadJson: JSON.stringify({ sourceRef: `supply_request:${ID.supplyRequest}` }),
      createdAt: T0,
      updatedAt: T0,
    },
  ];
  if (shape.leaky) {
    // Документ с типом, которого клиентский словарь ещё не знает: тот же «сервер ушёл вперёд»,
    // что и у типа движения, но отдельной шапкой — иначе пропал бы приход, на котором держится
    // отчёт «Заявки без прихода» (он отбирает шапки строго по типу `purchase_receipt`).
    headers.push({
      id: ID.docHeaderDrifted,
      docType: DRIFTED_DOCUMENT_TYPE,
      docNo: 'КАР-2',
      docDate: T0 + 3 * DAY,
      status: WarehouseDocumentWorkflowStatus.Posted,
      createdAt: T0,
      updatedAt: T0,
    });
  }
  const movements: Row[] = [
    {
      id: 'm1',
      // Дырявая: движение ссылается на номенклатуру, которой нет в справочнике.
      nomenclatureId: shape.leaky ? ID.nomenclatureMissing : ID.nomenclature,
      warehouseLocationId: ID.warehouse,
      documentHeaderId: ID.docHeader,
      movementType: StockMovementType.Receipt,
      qty: 5,
      direction: 'in',
      engineId: ID.engine,
      performedAt: T0 + DAY,
      performedBy: 'ivanov',
      createdAt: T0,
    },
    {
      id: 'm2',
      nomenclatureId: shape.leaky ? ID.nomenclatureMissing : ID.nomenclature,
      warehouseLocationId: ID.warehouse,
      documentHeaderId: ID.docHeader,
      movementType: StockMovementType.AssemblyReturnInScrap,
      qty: 2,
      direction: 'out',
      engineId: ID.engine,
      reason: 'Брак литья',
      performedAt: T0 + 2 * DAY,
      performedBy: 'ivanov',
      createdAt: T0,
    },
  ];
  // Выпуск цеха. Признак цеха — тип локации из справочника (замокан выше): другого источника
  // у клиента нет, поэтому и в фикстуре его быть не должно.
  movements.push({
    id: 'm4',
    nomenclatureId: ID.nomenclature,
    warehouseLocationId: 'w-1',
    documentHeaderId: ID.docHeader,
    movementType: StockMovementType.RepairIn,
    qty: 4,
    direction: 'in',
    performedAt: T0 + 4 * DAY,
    performedBy: 'ivanov',
    createdAt: T0,
  });
  movements.push(
    {
      // Кладовщик, фаза 2: списание спецодежды — «Списания СИЗ» и «Складские операции СИЗ»
      // отбирают строки именно по типу движения и категории номенклатуры.
      id: 'm5',
      nomenclatureId: ID.ppeNomSize,
      warehouseLocationId: ID.warehouse,
      documentHeaderId: ID.docHeader,
      movementType: StockMovementType.Writeoff,
      qty: 1,
      direction: 'out',
      reason: 'Износ',
      performedAt: T0 + 5 * DAY,
      performedBy: 'ivanov',
      createdAt: T0,
    },
    {
      id: 'm6',
      nomenclatureId: shape.leaky ? ID.nomenclatureMissing : ID.ppeNomSize,
      warehouseLocationId: ID.warehouse,
      documentHeaderId: ID.docHeader,
      movementType: StockMovementType.Receipt,
      qty: 3,
      direction: 'in',
      performedAt: T0 + 6 * DAY,
      performedBy: 'ivanov',
      createdAt: T0,
    },
  );
  if (shape.leaky) {
    // Движение с кодом, которого клиентский словарь ещё не знает. Отдельной строкой, а не
    // подменой типа у `m2`: сводка возвратов брака отбирает строки ИМЕННО по типу, и подмена
    // оставила бы её без данных — сторож проверял бы пустоту вместо подписей.
    movements.push({
      id: 'm3',
      nomenclatureId: ID.nomenclature,
      warehouseLocationId: ID.warehouse,
      documentHeaderId: ID.docHeaderDrifted,
      movementType: DRIFTED_MOVEMENT_TYPE,
      qty: 1,
      direction: 'in',
      engineId: ID.engine,
      performedAt: T0 + 3 * DAY,
      performedBy: 'ivanov',
      createdAt: T0,
    });
  }
  // BOM марки: офлайн-путь «Комплектования двигателя». Строки-варианты одной позиции несут
  // машинный ключ редактора (`pos-…`) и подпись оператора — сторож следит, чтобы в ячейку
  // уходила подпись.
  const bomHeaders: Row[] = [
    { id: ID.bom, name: 'Сборка Д-245', status: 'active', isDefault: true, updatedAt: T0, createdAt: T0 },
  ];
  const bomBrandLinks: Row[] = [{ id: 'bl1', bomId: ID.bom, engineBrandId: ID.brand, isDefaultForBrand: true, createdAt: T0, updatedAt: T0 }];
  const bomLines: Row[] = [
    {
      id: 'bomline1',
      bomId: ID.bom,
      componentNomenclatureId: ID.nomenclature,
      componentType: 'part',
      qtyPerUnit: 6,
      variantGroup: 'поршневая-группа',
      positionKey: 'pos-x7k2m9q',
      positionLabel: shape.leaky ? null : 'Поршневая группа',
      isRequired: true,
      priority: 100,
      isDefaultOption: true,
      createdAt: T0,
      updatedAt: T0,
    },
  ];

  const balances: Row[] = [
    {
      id: 'b1',
      nomenclatureId: shape.leaky ? ID.nomenclatureMissing : ID.nomenclature,
      partCardId: null,
      warehouseLocationId: ID.warehouse,
      qty: 3,
      reservedQty: 0,
      updatedAt: T0,
    },
    {
      id: 'b2',
      nomenclatureId: null,
      partCardId: ID.partCard,
      warehouseLocationId: ID.warehouse,
      qty: 2,
      reservedQty: 0,
      updatedAt: T0,
    },
    // Кладовщик: остаток размера спецодежды.
    {
      id: 'b3',
      nomenclatureId: ID.ppeNomSize,
      partCardId: null,
      warehouseLocationId: ID.warehouse,
      qty: 5,
      reservedQty: 1,
      updatedAt: T0,
    },
  ];
  return { nomenclature, headers, movements, balances, bomHeaders, bomBrandLinks, bomLines };
}

/**
 * Реестр номеров карточек (`erp_engine_numbers` — реплика с сервера). Строки стоят в ОБЕИХ
 * формах фикстуры намеренно: проверяется не наличие номера, а правило подстановки. Номер
 * карточки запасной — он называет двигатель только там, где документного нет, и обязан
 * уступить, когда документный появился.
 */
function rmzRows(): Row[] {
  return [
    { id: ID.engineNoNumber, seq: 451, status: 'active', createdAt: T0, updatedAt: T0 },
    { id: ID.engine, seq: 452, status: 'active', createdAt: T0, updatedAt: T0 },
  ];
}

/**
 * Детский модуль: карточка ребёнка сотрудника и запись о выдаче ему подарка.
 * В дырявой форме — ребёнок с висячим родителем: отчёт обязан показать прочерк,
 * а не идентификатор сотрудника.
 */
function childrenRows(shape: FixtureShape): { children: Row[]; gifts: Row[] } {
  const children: Row[] = [
    {
      id: ID.child,
      employeeId: ID.employee,
      fullName: 'Сидоров Пётр Петрович',
      birthDate: T0 - 9 * 365 * DAY,
      gender: 'male',
      tagsJson: JSON.stringify(['svo']),
      note: '',
      createdAt: T0,
      updatedAt: T0,
    },
  ];
  if (shape.leaky) {
    children.push({
      id: ID.childOrphan,
      employeeId: 'ee550000-0000-4000-8000-0000000099',
      fullName: 'Кузнецов Артём Игоревич',
      birthDate: T0 - 5 * 365 * DAY,
      gender: 'female',
      tagsJson: null,
      note: '',
      createdAt: T0,
      updatedAt: T0,
    });
  }
  const gifts: Row[] = [
    {
      id: ID.gift,
      eventId: null,
      recipientKind: 'child',
      recipientEmployeeId: null,
      recipientChildId: ID.child,
      kind: 'gift',
      title: 'Конструктор',
      place: '',
      givenAt: T0 - 20 * DAY,
      note: '',
      createdAt: T0,
      updatedAt: T0,
    },
  ];
  return { children, gifts };
}

/**
 * Кладовщик (СИЗ): набор норм, карточка сотрудника, выдача 13-месячной давности
 * при сроке носки 12 мес — строка «просрочено». В дырявой форме строка нормы
 * ссылается на отсутствующую номенклатуру — билдеры обязаны показать прочерк, а не id.
 */
function ppeRows(shape: FixtureShape) {
  const employees = [{ id: ID.ppeEmployee, personnelNo: 'ТН-207', fullName: 'Петров Иван Сидорович', createdAt: T0, updatedAt: T0 }];
  const sets = [
    // Фаза 2: у набора есть условия (пол/сезон/дежурная) и подразделение — отчёты их не печатают,
    // но карточка и группы живут с ними, и фикстура обязана повторять форму данных.
    { id: ID.ppeNormSet, name: 'Слесарь РМЦ', postTitle: 'Слесарь', gender: 'M', season: 'winter', isDuty: false, departmentId: null, validFrom: T0 - 30 * DAY, validTo: null, createdAt: T0, updatedAt: T0 },
    { id: ID.ppeGroupNormSet, name: 'Зимний комплект группы', postTitle: null, gender: 'M', season: 'winter', isDuty: false, departmentId: null, validFrom: T0 - 30 * DAY, validTo: null, createdAt: T0, updatedAt: T0 },
  ];
  const lines: Array<{ id: string; normSetId: string; nomenclatureId: string; qty: number; wearMonths: number; createdAt: number; updatedAt: number }> = [
    { id: 'ppenl1', normSetId: ID.ppeNormSet, nomenclatureId: ID.ppeNomSize, qty: 2, wearMonths: 12, createdAt: T0, updatedAt: T0 },
    { id: 'ppenl3', normSetId: ID.ppeGroupNormSet, nomenclatureId: shape.leaky ? ID.nomenclatureMissing : ID.ppeNomBase, qty: 1, wearMonths: 24, createdAt: T0, updatedAt: T0 },
  ];
  if (shape.leaky) {
    lines.push({ id: 'ppenl2', normSetId: ID.ppeNormSet, nomenclatureId: ID.nomenclatureMissing, qty: 1, wearMonths: 6, createdAt: T0, updatedAt: T0 });
  }
  const cards = [
    { id: ID.ppeCard, employeeId: shape.leaky ? ID.ppeEmployeeMissing : ID.ppeEmployee, openedAt: T0 - 400 * DAY, closedAt: null, createdAt: T0, updatedAt: T0 },
    // Карточка на сотрудника из справочника клиента (EAV): живые люди лежат там, а строгая
    // `erp_employee_cards` приезжает только импортом ЗУП. Имя обязано находиться в обоих случаях.
    { id: ID.ppeEavCard, employeeId: ID.employee, openedAt: T0 - 200 * DAY, closedAt: null, createdAt: T0, updatedAt: T0 },
  ];
  const cardNorms = [
    { id: 'ppencn1', cardId: ID.ppeCard, normSetId: ID.ppeNormSet, assignedAt: T0 - 400 * DAY, createdAt: T0, updatedAt: T0 },
    { id: 'ppencn2', cardId: ID.ppeEavCard, normSetId: ID.ppeNormSet, assignedAt: T0 - 200 * DAY, createdAt: T0, updatedAt: T0 },
  ];
  const entries = [
    { id: 'ppene1', cardId: ID.ppeCard, nomenclatureId: ID.ppeNomSize, qty: 2, issuedAt: T0 - 400 * DAY, documentId: ID.docHeader, createdAt: T0, updatedAt: T0 },
    // Выдача без документа склада (фаза 2: импортная история, `document_id = NULL`).
    { id: 'ppene2', cardId: ID.ppeEavCard, nomenclatureId: ID.ppeNomSize, qty: 1, issuedAt: T0 - 200 * DAY, documentId: null, createdAt: T0, updatedAt: T0 },
  ];
  const groups = [{ id: ID.ppeGroup, name: 'Слесари участка', createdAt: T0, updatedAt: T0 }];
  const groupMembers = [{ id: 'ppegm1', groupId: ID.ppeGroup, employeeId: ID.ppeEmployee, createdAt: T0, updatedAt: T0 }];
  const groupNorms = [{ id: 'ppegn1', groupId: ID.ppeGroup, normSetId: ID.ppeGroupNormSet, createdAt: T0, updatedAt: T0 }];
  const absences = [
    { id: 'ppeab1', employeeId: ID.ppeEmployee, fromMs: T0 - 500 * DAY, toMs: T0 - 480 * DAY, kind: 'vacation', createdAt: T0, updatedAt: T0 },
  ];
  const collectives = [
    { id: ID.ppeCollective, departmentId: ID.department, warehouseId: ID.warehouse, documentId: null, distributedAt: null, createdAt: T0, updatedAt: T0 },
  ];
  const collectiveLines = [
    { id: 'ppecoll1', collectiveId: ID.ppeCollective, employeeId: ID.ppeEmployee, nomenclatureId: ID.ppeNomSize, qty: 1, createdAt: T0, updatedAt: T0 },
  ];
  return { employees, sets, lines, cards, cardNorms, entries, groups, groupMembers, groupNorms, absences, collectives, collectiveLines };
}

/**
 * Стаб БД. Билдеры ходят в drizzle цепочками разной длины (`.where()`, `.orderBy()`,
 * `.limit()`, иногда ничего), поэтому цепочка сделана «ленивой и обещающей»: любой метод
 * возвращает её же, а `await` отдаёт строки таблицы. Фильтры стаб не исполняет — фикстуру
 * пишем мы, лишних строк в ней нет.
 */
function stubDb(shape: FixtureShape): any {
  const eav = eavRows(shape);
  const erp = erpRows(shape);
  const ppe = ppeRows(shape);
  const services: Row[] = [
    {
      id: ID.service,
      name: 'Шлифовка коленвала',
      isActive: true,
      metadataJson: null,
      deprecatedAt: null,
      createdAt: T0,
      updatedAt: T0,
      lastServerSeq: null,
      deletedAt: null,
      syncStatus: 'synced',
      description: null,
      unit: 'шт',
      price: 5000,
      engineBrandIdsJson: '[]',
    },
  ];
  const departments: Row[] = [
    {
      id: ID.department,
      name: 'Ремонтный участок',
      code: 'РУ-1',
      createdAt: T0,
      updatedAt: T0,
      lastServerSeq: null,
      deletedAt: null,
      syncStatus: 'synced',
    },
  ];
  const toolInstances: Row[] = [
    {
      id: ID.tool,
      name: 'Ключ динамометрический',
      toolNumber: 'ИНВ-12',
      serialNumber: null,
      description: null,
      nomenclatureId: null,
      departmentId: null,
      receivedAt: T0,
      retiredAt: null,
      retireReason: null,
      propertiesJson: null,
      createdAt: T0,
      updatedAt: T0,
      deletedAt: null,
      syncStatus: 'synced',
    },
  ];
  const byTable = new Map<unknown, Row[]>([
    [entityTypes, eav.types],
    [entities, eav.entityRows],
    [attributeDefs, eav.defRows],
    [attributeValues, eav.valueRows],
    [directoryDepartments, departments],
    [directoryServices, services],
    [erpToolInstances, toolInstances],
    [operations, operationRows(shape)],
    [erpNomenclature, erp.nomenclature],
    [erpDocumentHeaders, erp.headers],
    [erpRegStockMovements, erp.movements],
    [erpRegStockBalance, erp.balances],
    [erpEngineAssemblyBom, erp.bomHeaders],
    [erpEngineAssemblyBomBrandLinks, erp.bomBrandLinks],
    [erpEngineAssemblyBomLines, erp.bomLines],
    [erpEngineNumbers, rmzRows()],
    [erpContractPaymentSlots, paymentRows(shape).slots],
    [erpContractPayments, paymentRows(shape).pays],
    [erpEmployeeCards, ppe.employees],
    [ppeNormSets, ppe.sets],
    [ppeNormLines, ppe.lines],
    [ppeIssueCards, ppe.cards],
    [ppeCardNorms, ppe.cardNorms],
    [ppeIssueEntries, ppe.entries],
    [ppeGroups, ppe.groups],
    [ppeGroupMembers, ppe.groupMembers],
    [ppeGroupNorms, ppe.groupNorms],
    [ppeAbsences, ppe.absences],
    [ppeCollectives, ppe.collectives],
    [ppeCollectiveLines, ppe.collectiveLines],
    [erpEmployeeChildren, childrenRows(shape).children],
    [erpGiftRecords, childrenRows(shape).gifts],
  ]);

  return {
    select() {
      return {
        from(table: unknown) {
          const rows = byTable.get(table) ?? [];
          const chain: any = new Proxy(
            {},
            {
              get(_target, prop) {
                if (prop === 'then') {
                  return (resolve: (value: Row[]) => unknown) => resolve(rows);
                }
                return () => chain;
              },
            },
          );
          return chain;
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Детектор
// ---------------------------------------------------------------------------

type Leak = { kind: string; detail: string };

/** Токен «служебный код»: латиница в нижнем регистре хотя бы с одним подчёркиванием. */
const SNAKE_CASE_TOKEN = /(?:^|[\s:,;·([«"'/])([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?=[\s:,;·)\]»"'/.]|$)/;

/** Минимальная длина префикса идентификатора, которую считаем утечкой (`slice(0, 8)` и короче). */
const ID_PREFIX_MIN = 6;

function detectLeaks(raw: unknown): Leak[] {
  if (typeof raw !== 'string' && typeof raw !== 'number') return [];
  const text = String(raw).trim();
  if (!text) return [];
  const leaks: Leak[] = [];

  if (looksLikeIdentifier(text)) {
    leaks.push({ kind: 'идентификатор целиком', detail: text });
  } else if (stripIdentifierTokens(text) !== text) {
    leaks.push({ kind: 'идентификатор внутри текста', detail: text });
  } else {
    // Огрызок идентификатора. Общий детектор такую форму поймать не может — она
    // неотличима от артикула; ловится только знанием собственной фикстуры.
    const fragment = ALL_FIXTURE_IDS.find((id) => {
      for (let len = id.length; len >= ID_PREFIX_MIN; len -= 1) {
        if (text.includes(id.slice(0, len))) return true;
      }
      return false;
    });
    if (fragment) leaks.push({ kind: 'обрезанный идентификатор', detail: text });
  }

  const snake = SNAKE_CASE_TOKEN.exec(text);
  if (snake) leaks.push({ kind: 'служебный код', detail: snake[1] ?? text });

  for (const code of SERVICE_CODES) {
    const asToken = new RegExp(`(?:^|[\\s:,;·(\\[«"'/])${code}(?=[\\s:,;·)\\]»"'/.]|$)`);
    if (asToken.test(text)) leaks.push({ kind: 'служебный код из фикстуры', detail: code });
  }

  return leaks;
}

// ---------------------------------------------------------------------------
// Прогон
// ---------------------------------------------------------------------------

type Violation = { presetId: string; column: string; value: string; kind: string };

/**
 * Пресеты, которые сторож гоняет. Всё, чего тут нет, обязано лежать в списке непокрытых.
 * `filters` — только там, где без них билдер честно не отдаёт строк (не «удобнее», а «иначе
 * ветка недостижима»); значения фильтров не подгоняются под желаемый результат.
 */
const COVERED_PRESETS: Array<{ presetId: string; filters?: Record<string, unknown> }> = [
  { presetId: 'employees_roster' },
  { presetId: 'children_roster' },
  { presetId: 'organization_structure' },
  { presetId: 'tools_inventory' },
  { presetId: 'services_pricelist' },
  { presetId: 'products_catalog' },
  { presetId: 'parts_compatibility' },
  { presetId: 'counterparties_summary' },
  { presetId: 'contracts_finance' },
  { presetId: 'contracts_deadlines' },
  { presetId: 'contracts_requisites' },
  { presetId: 'engine_stages' },
  { presetId: 'work_sheets' },
  { presetId: 'engine_flow_by_counterparty' },
  { presetId: 'engine_readiness_to_assemble' },
  { presetId: 'scrap_register' },
  { presetId: 'parts_demand' },
  { presetId: 'supply_fulfillment' },
  { presetId: 'supply_receipt_gap' },
  { presetId: 'part_movement_journal' },
  { presetId: 'stock_turnover' },
  { presetId: 'workshop_throughput' },
  { presetId: 'defect_returns_summary' },
  { presetId: 'warehouse_stock_path_audit' },
  { presetId: 'repair_fund_reconciliation' },
  // Ветка «до включения проверки» — единственная, куда доходят движения без хеш-цепочки,
  // и она закрыта фильтром: без него отчёт честно пуст.
  { presetId: 'movement_integrity_audit', filters: { includePreChain: true } },
  { presetId: 'work_order_costs' },
  { presetId: 'work_orders_report' },
  { presetId: 'work_order_payroll' },
  { presetId: 'work_order_payroll_summary' },
  // «Комплектование» строится по одному двигателю — id двигателя тут разрез, а не удобство.
  { presetId: 'engine_kitting', filters: { engineId: ID.engine } },
  // Матрица платежей строится по одному контракту — id контракта тут разрез, а не фильтр-удобство.
  { presetId: 'contract_payments_matrix', filters: { contractId: ID.contract } },
  { presetId: 'payments_overview' },
  { presetId: 'ppe_summary_sheet' },
  { presetId: 'ppe_issue_by_person' },
  { presetId: 'ppe_by_size' },
  { presetId: 'ppe_unissued' },
  { presetId: 'ppe_stock_list' },
  { presetId: 'ppe_request_sheet' },
  { presetId: 'ppe_issued' },
  { presetId: 'ppe_writeoffs' },
  { presetId: 'ppe_operations' },
  { presetId: 'ppe_recipients' },
  { presetId: 'ppe_coverage' },
  { presetId: 'ppe_annual_need' },
];

async function runPreset(presetId: string, shape: FixtureShape, filters?: Record<string, unknown>) {
  return buildReportByPreset(
    stubDb(shape),
    { presetId: presetId as never, ...(filters ? { filters } : {}) },
    { sysDb: {} as never, apiBaseUrl: 'http://reports.test.invalid' },
  );
}

/**
 * Какие исключения сегодня реально сработали. Фикстура детерминированная, поэтому
 * несработавшее исключение означает не «повезло», а «место починили, строку забыли убрать»;
 * такая строка через полгода прикроет уже настоящий дефект в той же ячейке.
 */
const usedExceptions = new Set<string>();
const exceptionKey = (item: { presetId: string; column: string; kind: string }) =>
  `${item.presetId}.${item.column}.${item.kind}`;

function collectViolations(presetId: string, report: Extract<Awaited<ReturnType<typeof runPreset>>, { ok: true }>): Violation[] {
  const out: Violation[] = [];
  const push = (column: string, value: unknown, leaks: Leak[]) => {
    for (const leak of leaks) out.push({ presetId, column, value: String(value), kind: leak.kind });
  };

  // Только объявленные колонки. Строка носит и служебные поля (`contractId` в потребности
  // деталей — ключ фильтра, не ячейка), но ни таблица, ни CSV, ни 1С-XML, ни «Мои отчёты»
  // их не печатают: все четыре проекции идут строго через `report.columns`
  // (`render.ts:45-48,298-301`, `customReport.ts:373-378`). Проверять их — плодить ложные
  // срабатывания на данных, которых оператор не видит.
  const shownKeys = report.columns.map((column) => column.key);
  for (const row of report.rows) {
    for (const key of shownKeys) push(key, row[key], detectLeaks(row[key]));
  }
  push('subtitle', report.subtitle ?? '', detectLeaks(report.subtitle));
  push('title', report.title ?? '', detectLeaks(report.title));
  for (const note of report.footerNotes ?? []) push('footerNote', note, detectLeaks(note));
  for (const group of report.totalsByGroup ?? []) push('totalsGroup', group.group, detectLeaks(group.group));
  return out;
}

describe('сторож человеко-понятных названий: ни один отчёт не показывает служебный код', () => {
  it('каталог пресетов разложен на покрытые и непокрытые — молчаливого пропуска нет', () => {
    const catalogIds = REPORT_PRESET_DEFINITIONS.map((preset) => String(preset.id));
    const accounted = new Set([
      ...COVERED_PRESETS.map((item) => item.presetId),
      ...HUMAN_LABEL_GUARD_UNCOVERED_PRESETS.map((item) => item.presetId),
    ]);
    const forgotten = catalogIds.filter((id) => !accounted.has(id));
    expect(forgotten, 'пресет не покрыт сторожем и не занесён в список непокрытых с обоснованием').toEqual([]);
  });

  it('список непокрытых не содержит пресетов, которых больше нет в каталоге', () => {
    const catalogIds = new Set(REPORT_PRESET_DEFINITIONS.map((preset) => String(preset.id)));
    const stale = HUMAN_LABEL_GUARD_UNCOVERED_PRESETS.filter((item) => !catalogIds.has(item.presetId));
    expect(stale.map((item) => item.presetId), 'пресет снят с производства — уберите строку').toEqual([]);
  });

  for (const shape of [{ leaky: false }, { leaky: true }] as FixtureShape[]) {
    const flavour = shape.leaky ? 'дырявая фикстура' : 'полная фикстура';

    for (const { presetId, filters } of COVERED_PRESETS) {
      it(`${presetId} (${flavour}): строится, отвечает своим presetId и не печатает кодов`, async () => {
        const report = await runPreset(presetId, shape, filters);
        expect(report.ok, `отчёт не построился: ${report.ok ? '' : report.error}`).toBe(true);
        if (!report.ok) return;

        // Ловушка `getPreset`: на неизвестный id он отдаёт ПЕРВОЕ определение каталога.
        // Без этой сверки сторож молча проверял бы чужие колонки.
        expect(report.presetId).toBe(presetId);

        // Пресет без строк проверяет пустоту и зеленеет ни на чём. Это и есть тот молчаливый
        // пропуск, ради которого пишется явный список непокрытых: не строится — уходи в список.
        expect(report.rows.length, `фикстура не дала ни одной строки — сторож проверяет пустоту`).toBeGreaterThan(0);

        const violations = collectViolations(presetId, report)
          .filter((v) => {
            const exception = findGuardException(presetId, v.column, v.kind);
            if (exception) usedExceptions.add(exceptionKey(exception));
            return !exception;
          })
          .map((v) => `${v.column}: ${v.kind} — «${v.value}»`);
        expect(violations, `служебные коды в отчёте ${presetId}`).toEqual([]);
      });
    }
  }

  // Люди живут в справочнике клиента (EAV), а строгая `erp_employee_cards` приезжает только
  // импортом ЗУП: колонка «Сотрудник» обязана называть человека из любого из двух источников.
  it('сотрудник находится по обоим источникам: импорт ЗУП и справочник клиента', async () => {
    const report = await runPreset('ppe_summary_sheet', { leaky: false });
    expect(report.ok, `отчёт не построился: ${report.ok ? '' : report.error}`).toBe(true);
    if (!report.ok) return;
    const names = new Set(report.rows.map((row) => String(row.employee)));
    expect(names, 'карточка из строгой таблицы (импорт ЗУП)').toContain('Петров Иван Сидорович');
    expect(names, 'карточка на сотрудника из справочника клиента').toContain('Иванов Иван Иванович');
  });

  // Третий номер двигателя (`RMZ451`) — запасной. Обе половины правила проверяются на одной
  // и той же карточке, потому что разойтись они могут только вместе: ослабь подстановку —
  // оператор увидит «(без номера)» у живого двигателя; сделай её жадной — потеряет
  // документный номер, по которому сверяется с заводом.
  it('дырявая фикстура: двигатель без документного номера называется номером карточки (РМЗ)', async () => {
    const report = await runPreset('work_sheets', { leaky: true });
    expect(report.ok, `отчёт не построился: ${report.ok ? '' : report.error}`).toBe(true);
    if (!report.ok) return;
    const numbers = report.rows.map((row) => String(row.engineNumber));
    expect(numbers, 'номер карточки — запасной номер двигателя').toContain('RMZ451');
    expect(numbers, 'у живого двигателя номер есть — заглушка «(без номера)» не нужна').not.toContain(
      HUMAN_LABEL_NO_NUMBER,
    );
  });

  it('полная фикстура: номер карточки не вытесняет документный', async () => {
    const report = await runPreset('work_sheets', { leaky: false });
    expect(report.ok, `отчёт не построился: ${report.ok ? '' : report.error}`).toBe(true);
    if (!report.ok) return;
    const numbers = report.rows.map((row) => String(row.engineNumber));
    expect(numbers, 'документный номер остаётся основным').toContain('ДВ-1002');
    expect(numbers, 'номер карточки уступает документному').not.toContain('RMZ451');
  });

  // Прогоняется по ВСЕМУ каталогу, а не только по покрытым: объект итогов билдеры формируют
  // и на пустом наборе строк, поэтому подписи проверяются даже там, где фикстура строк не даёт.
  it('каждый ключ строки «Итого» имеет подпись', async () => {
    const uncovered: string[] = [];
    const filtersById = new Map(COVERED_PRESETS.map((item) => [item.presetId, item.filters]));
    for (const preset of REPORT_PRESET_DEFINITIONS) {
      const presetId = String(preset.id);
      const report = await runPreset(presetId, { leaky: false }, filtersById.get(presetId));
      if (!report.ok) continue;
      const keys = new Set<string>(Object.keys(report.totals ?? {}));
      for (const group of report.totalsByGroup ?? []) for (const key of Object.keys(group.totals)) keys.add(key);
      for (const key of keys) {
        if (!hasHumanLabel('report_total', key)) uncovered.push(`${presetId}.${key}`);
      }
    }
    expect(uncovered, 'ключ итога без подписи печатается оператору прочерком вместо названия').toEqual([]);
  });

  // Последним по счёту: к этому моменту прогоны выше уже отметили, какие исключения сработали.
  it('в списке исключений нет строк, которые больше ничего не прощают', () => {
    const dead = HUMAN_LABEL_GUARD_EXCEPTIONS.filter((item) => !usedExceptions.has(exceptionKey(item)));
    expect(
      dead.map(exceptionKey),
      'место починили — уберите исключение, иначе оно прикроет следующий дефект в той же ячейке',
    ).toEqual([]);
  });
});
