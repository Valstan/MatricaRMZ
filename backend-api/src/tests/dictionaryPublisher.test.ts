import { SyncTableName, SyncTableRegistry, syncRowSchemaByTable } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

import {
  toContractInput,
  toCounterpartyInput,
  toEngineBrandInput,
  toNomenclatureGroupInput,
  toPaymentInput,
  toPaymentSlotInput,
  toServiceInput,
  toDirectoryCategoryInput,
  toDirectoryPositionInput,
  toDirectoryDepartmentInput,
  toEmployeeInput,
  toUiScreenInput,
  toStockWriteOffReasonInput,
  toToolInstanceInput,
  toToolPropertyInput,
  toUnitInput,
} from '../services/sync/dictionarySyncPublisherService.js';

// Словарные зеркала ведут триггеры EAV (0083/0084) мимо пути записи синхронизации —
// тот же разрыв, что у складов и аккаунтов: без seq строка не доедет pull'ом никогда.
// Входная строка публикатора обязана проходить схему контракта, иначе разрыв сменится
// молчаливым отказом валидации уже на применении.
const counterpartyRow = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Acme',
  shortName: 'AC',
  inn: '1234567890',
  kpp: null,
  address: null,
  email: null,
  phone: null,
  // Ручной вид двигателя по умолчанию для заказчика (миграция 0133): колонка в строгой
  // таблице есть всегда, поэтому и в фикстуре строки она есть.
  engineKind: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const contractRow = {
  id: '22222222-2222-4222-8222-222222222222',
  number: '20/GOZ-25',
  internalNumber: '20/GOZ-25',
  gozName: 'ГОЗ',
  gozIgk: null,
  gozSeparateAccountNumber: null,
  gozSeparateAccountBank: null,
  gozSeparateAccount: null,
  signedAt: 1_700_000_000_000,
  dueAt: null,
  customerId: '11111111-1111-4111-8111-111111111111',
  comment: null,
  sectionsJson: null,
  executionPartsJson: null,
  paymentsJson: null,
  status: 'active',
  engineCountTotal: 5,
  contractAmountRub: 1_000_000,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const brandRow = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'V-59',
  isActive: true,
  metadataJson: null,
  deprecatedAt: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const serviceRow = {
  id: '66666666-6666-4666-8666-666666666666',
  name: 'Ремонт вала',
  isActive: true,
  metadataJson: null,
  deprecatedAt: null,
  description: 'Шлифовка и правка вала',
  unit: 'шт',
  price: 12_500.5,
  engineBrandIdsJson: '["33333333-3333-4333-8333-333333333333"]',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const groupRow = {
  id: '77777777-7777-4777-8777-777777777777',
  name: 'Запасные части',
  kind: 'Запчасти',
  isActive: true,
  metadataJson: null,
  deprecatedAt: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const unitRow = {
  id: '88888888-8888-4888-8888-888888888888',
  name: 'штука',
  shortCode: 'шт',
  isActive: true,
  metadataJson: null,
  deprecatedAt: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const writeoffReasonRow = {
  id: '99999999-9999-4999-8999-999999999999',
  name: 'Списание по договору',
  code: 'CONTRACT_WRITEOFF',
  reasonClass: 'contract',
  isActive: true,
  metadataJson: null,
  deprecatedAt: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const directoryCategoryRow = {
  id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  name: 'Детали',
  parentId: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const directoryPositionRow = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  name: 'Токарь',
  category: 'Рабочий',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const directoryDepartmentRow = {
  id: '12121212-1212-4212-8212-121212121212',
  name: 'Производство',
  code: 'PROD',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const employeeRow = {
  id: '13131313-1313-4313-8313-131313131313',
  lastName: 'Иванов',
  firstName: 'Иван',
  middleName: 'Иванович',
  fullName: 'Иванов Иван Иванович',
  role: 'Слесарь',
  employmentStatus: 'working',
  birthDate: 1_700_000_000_000,
  hireDate: 1_700_100_000_000,
  terminationDate: null,
  personnelNumber: 'ТН-15',
  workshopId: null,
  departmentId: null,
  categoryId: null,
  sectionId: null,
  ceh: 2,
  attachmentsJson: null,
  transfersJson: null,
  ppeSizeClothes: '52',
  ppeHeight: '176',
  ppeSizeShoes: '43',
  telegramLogin: null,
  maxLogin: null,
  mergedInto: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const uiScreenRow = {
  id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
  name: 'Мониторинг',
  sectionId: 'production',
  specJson: '{"blocks":[]}',
  createdBy: 'operator',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const toolPropertyRow = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Радиус',
  params: '0.4',
  isActive: true,
  metadataJson: null,
  deprecatedAt: null,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const toolInstanceRow = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  name: 'Шуруповерт',
  toolNumber: '1',
  serialNumber: '1234567890',
  description: 'зеленый шуруповерт Бош',
  nomenclatureId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  departmentId: null,
  receivedAt: 1_770_584_400_000,
  retiredAt: null,
  retireReason: null,
  propertiesJson: '[{"propertyId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","value":"1,4"}]',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_001_000,
  deletedAt: null,
  syncStatus: 'pending',
  lastServerSeq: null,
};

const cases = [
  { table: SyncTableName.ErpCounterparties, convert: toCounterpartyInput, row: counterpartyRow },
  { table: SyncTableName.ErpContracts, convert: toContractInput, row: contractRow },
  { table: SyncTableName.DirectoryEngineBrands, convert: toEngineBrandInput, row: brandRow },
  { table: SyncTableName.DirectoryServices, convert: toServiceInput, row: serviceRow },
  { table: SyncTableName.DirectoryNomenclatureGroups, convert: toNomenclatureGroupInput, row: groupRow },
  { table: SyncTableName.DirectoryUnits, convert: toUnitInput, row: unitRow },
  { table: SyncTableName.DirectoryStockWriteOffReasons, convert: toStockWriteOffReasonInput, row: writeoffReasonRow },
  { table: SyncTableName.DirectoryCategories, convert: toDirectoryCategoryInput, row: directoryCategoryRow },
  { table: SyncTableName.DirectoryPositions, convert: toDirectoryPositionInput, row: directoryPositionRow },
  { table: SyncTableName.DirectoryDepartments, convert: toDirectoryDepartmentInput, row: directoryDepartmentRow },
  { table: SyncTableName.Employees, convert: toEmployeeInput, row: employeeRow },
  { table: SyncTableName.UiScreens, convert: toUiScreenInput, row: uiScreenRow },
  { table: SyncTableName.DirectoryToolProperties, convert: toToolPropertyInput, row: toolPropertyRow },
  { table: SyncTableName.ErpToolInstances, convert: toToolInstanceInput, row: toolInstanceRow },
  {
    table: SyncTableName.ErpContractPaymentSlots,
    convert: toPaymentSlotInput,
    row: {
      id: '44444444-4444-4444-8444-444444444444',
      contractId: '22222222-2222-4222-8222-222222222222',
      sectionKey: 'primary',
      engineBrandId: null,
      engineId: null,
      contractPriceKop: 5_000_000,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_001_000,
      deletedAt: null,
      syncStatus: 'pending',
      lastServerSeq: null,
    },
  },
  {
    table: SyncTableName.ErpContractPaymentPayments,
    convert: toPaymentInput,
    row: {
      id: '55555555-5555-4555-8555-555555555555',
      slotId: '44444444-4444-4444-8444-444444444444',
      date: '2026-09-01',
      amountKop: 1_000_000,
      kind: 'advance',
      note: null,
      countdownStart: true,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_001_000,
      deletedAt: null,
      syncStatus: 'pending',
      lastServerSeq: null,
    },
  },
] as const;

describe('публикация словарных зеркал', () => {
  it.each(cases)('строка публикации $table проходит схему контракта', ({ table, convert, row }) => {
    const input = convert(row as unknown as Record<string, unknown>);
    const parsed = syncRowSchemaByTable[table].safeParse(input.row);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
  });

  it.each(cases)('живая строка $table публикуется как upsert, снятая — как delete', ({ convert, row }) => {
    const base = row as unknown as Record<string, unknown>;
    expect(convert(base).type).toBe('upsert');
    expect(convert({ ...base, deletedAt: 1_700_000_002_000 }).type).toBe('delete');
  });

  it.each(cases)('поля $table переименованы в snake_case ровно так, как ждёт реестр', ({ table, convert, row }) => {
    const base = row as unknown as Record<string, unknown>;
    const input = convert(base);
    const fromRegistry = SyncTableRegistry.toSyncRow(table, base);
    // Два поля публикация не отдаёт намеренно, как и публикаторы складов/аккаунтов:
    // `last_server_seq` раздаёт журнал, а `sync_status` — местная пометка «опубликовать».
    const ledgerOwned = new Set(['last_server_seq', 'sync_status']);
    const expected = Object.keys(fromRegistry).filter((key) => !ledgerOwned.has(key));
    expect(Object.keys(input.row).sort()).toEqual(expected.sort());
  });

  it('контроль формы: битый uuid заказчика договор не проходит', () => {
    // Имя в схеме намеренно plain string без min(1) (в БД нет CHECK на непустоту),
    // поэтому контроль «тест краснеет на мусоре» идёт по customer_id договора.
    const brokenContract = toContractInput({ ...contractRow, customerId: 'not-a-uuid' });
    expect(syncRowSchemaByTable[SyncTableName.ErpContracts].safeParse(brokenContract.row).success).toBe(false);
  });
});
