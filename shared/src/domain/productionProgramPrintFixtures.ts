/**
 * Пять фикстур разбивки печатной формы производственной программы.
 *
 * Зачем они в репозитории: сверка «модель разбивки = фактический PDF» — это
 * правило владельца, и проверять его надо ПОСТОЯННО, а не в папке артефактов.
 * До сих пор эти пять сценариев жили вне репозитория и генерировались скриптом,
 * который указывал на НЕСУЩЕСТВУЮЩИЙ путь другого worktree — воспроизвести
 * проверку было нельзя.
 *
 * Что здесь: пять вымышленных программ (фикстуры тестов — вымышленные, канон
 * репозитория), которые покрывают разные случаи разбивки:
 *
 *  1. `default-7-signers-40-rows`         — 40 строк, подписи по умолчанию (7);
 *  2. `five-signers-40-rows`              — 40 строк, пять подписей;
 *  3. `five-signers-90-rows`              — 90 строк, пять подписей (много листов);
 *  4. `one-signer-40-rows`                — 40 строк, одна подпись;
 *  5. `five-signers-40-rows-approved`     — 40 строк, пять подписей, программа УТВЕРЖДЕНА.
 *
 * Данные — те же, что давали «3 / 3 / 6 / 3 / 3» листа по модели. Менять их
 * нельзя молча: цифры в отчёте — это опора, на которой держатся и сверка с PDF.
 */
import type {
  ProductionProgramPrintInput,
  ProductionProgramSignatureSlot,
} from './productionProgram.js';
import type { WorkOrderSignatureEmployee } from './workOrderSignatures.js';

/** Виртуальные сотрудники (фикстуры — вымышленные). */
const EMPLOYEES: WorkOrderSignatureEmployee[] = [
  {
    id: 'e1',
    fullName: 'Петров Пётр Петрович',
    lastName: 'Петров',
    firstName: 'Пётр',
    middleName: 'Петрович',
    position: 'Начальник цеха №1',
    employmentStatus: 'working',
  },
  {
    id: 'e2',
    fullName: 'Иванова Мария Петровна',
    lastName: 'Иванова',
    firstName: 'Мария',
    middleName: 'Петровна',
    position: 'Главный инженер',
    employmentStatus: 'working',
  },
  {
    id: 'e3',
    fullName: 'Сидоров Сидор Сидорович',
    lastName: 'Сидоров',
    firstName: 'Сидор',
    middleName: 'Сидорович',
    position: 'Начальник отдела снабжения',
    employmentStatus: 'working',
  },
  {
    id: 'e4',
    fullName: 'Кузнецова Вера Николаевна',
    lastName: 'Кузнецова',
    firstName: 'Вера',
    middleName: 'Николаевна',
    position: 'Инженер по качеству',
    employmentStatus: 'working',
  },
  {
    id: 'e5',
    fullName: 'Орлов Олег Олегович',
    lastName: 'Орлов',
    firstName: 'Олег',
    middleName: 'Олегович',
    position: 'Мастер участка',
    employmentStatus: 'working',
  },
];

/** Слоты подписей (как их держит программа: caption/employeeId/fullName). */
const SLOTS: ProductionProgramSignatureSlot[] = [
  { caption: 'Коммерческий директор', employeeId: 'e1', fullName: '' },
  { caption: 'Главный инженер', employeeId: 'e2', fullName: '' },
  { caption: 'Начальник цеха №1', employeeId: 'e3', fullName: '' },
  { caption: 'Инженер по качеству', employeeId: 'e4', fullName: '' },
  { caption: 'Мастер участка', employeeId: 'e5', fullName: '' },
];

const LONG_NOTE =
  'Требует данных: не подтверждён год выпуска, отсрочка согласования с заказчиком до конца месяца';

function fixture(options: {
  rowCount: number;
  signatureSlots: ProductionProgramSignatureSlot[] | null;
  status?: string;
}): ProductionProgramPrintInput {
  const rows = [];
  for (let i = 0; i < options.rowCount; i += 1) {
    const contract = Math.floor(i / 12);
    rows.push({
      id: `r${i}`,
      contractId: `c${contract}`,
      groupLabel: `ООО «Заказчик ${contract}» № ${100 + contract}/2026`,
      contractKind: 'military' as const,
      engineId: `eng${i}`,
      engineMark: 'Д-245',
      engineNumber: String(i).padStart(3, '0'),
      state: i % 3 === 0 ? 'restoration' : 'repairable',
      note: i % 7 === 0 ? LONG_NOTE : i % 5 === 0 ? 'уже отгружен' : '',
    });
  }
  const engines = rows.map((r, i) => ({
    id: r.engineId!,
    engineNumber: r.engineNumber!,
    engineBrand: r.engineMark!,
    statusFlags: { status_repaired: i % 2 === 0 },
    lastStageCode: 'otk',
    lastStageAt: Date.UTC(2026, 10, 13, 12),
  }));
  return {
    title: 'ПРОИЗВОДСТВЕННАЯ ПРОГРАММА (ЦЕХ № 1)',
    shop: 'Цех № 1',
    period: { start: Date.UTC(2026, 10, 1, 12), end: Date.UTC(2026, 10, 15, 12) },
    rows,
    engines: engines as never,
    employees: EMPLOYEES,
    signatureSlots: options.signatureSlots,
    status: options.status ?? 'draft',
  };
}

/** Один сценарий сверки. */
export type ProductionProgramPrintFixture = {
  /** Имя сценария — оно же имя файла печатного HTML. */
  name: string;
  /** Что сценарий проверяет (словами — для отчёта). */
  covers: string;
  /** Данные программы. */
  input: ProductionProgramPrintInput;
  /** Сколько листов по модели разбивки. */
  modelPages: number;
};

/** Пять фикстур — по порядку проверки. */
export const PRODUCTION_PROGRAM_PRINT_FIXTURES: readonly ProductionProgramPrintFixture[] = [
  {
    name: 'default-7-signers-40-rows',
    covers: 'подписи по умолчанию (семь), 40 строк',
    input: fixture({ rowCount: 40, signatureSlots: null }),
    modelPages: 3,
  },
  {
    name: 'five-signers-40-rows',
    covers: 'пять подписей, 40 строк',
    input: fixture({ rowCount: 40, signatureSlots: SLOTS }),
    modelPages: 3,
  },
  {
    name: 'five-signers-90-rows',
    covers: 'пять подписей, 90 строк — много листов',
    input: fixture({ rowCount: 90, signatureSlots: SLOTS }),
    modelPages: 6,
  },
  {
    name: 'one-signer-40-rows',
    covers: 'одна подпись, 40 строк',
    input: fixture({ rowCount: 40, signatureSlots: [SLOTS[0]!] }),
    modelPages: 3,
  },
  {
    name: 'five-signers-40-rows-approved',
    covers: 'пять подписей, 40 строк, программа УТВЕРЖДЕНА (подписи зафиксированы)',
    input: fixture({ rowCount: 40, signatureSlots: SLOTS, status: 'approved' }),
    modelPages: 3,
  },
];
