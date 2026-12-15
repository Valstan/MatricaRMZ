import { describe, expect, it } from 'vitest';

import {
  buildProductionProgramPrintModel,
  productionProgramSignatureEffectiveSlots,
  productionProgramSignatureSnapshot,
  productionProgramSignaturesFrozen,
  type ProductionProgramPrintModel,
  type ProductionProgramSignatureSlot,
} from './productionProgram.js';
import type { WorkOrderSignatureEmployee } from './workOrderSignatures.js';

// ПОДПИСИ ПЕЧАТНОЙ ФОРМЫ ПП — СОБИРАЮТСЯ ИЗ БАЗЫ СОТРУДНИКОВ (заказ владельца 07.12.2026).
//
// Правило двумя строками:
//  · программа-ЧЕРНОВИК — подписи живые: берутся из текущей базы сотрудников,
//    поэтому смена должности меняет подпись сама, без участия оператора;
//  · программа-«УТВЕРЖДЕНО» — подписи зафиксированы снимком на момент
//    утверждения: их не переобновляет ни печать, ни изменение данных сотрудника.
//
// Данные тестовые — виртуальные сотрудники (никаких реальных ФИО клиента).

const PERIOD = { start: Date.UTC(2026, 10, 1, 12), end: Date.UTC(2026, 10, 15, 12) };

/** Тестовый сотрудник: карточка с раздельными полями имени. */
function employee(overrides: Partial<WorkOrderSignatureEmployee> = {}): WorkOrderSignatureEmployee {
  return {
    id: 'emp-1',
    fullName: 'Петров Пётр Петрович',
    lastName: 'Петров',
    firstName: 'Пётр',
    middleName: 'Петрович',
    position: 'Мастер участка',
    employmentStatus: 'working',
    ...overrides,
  };
}

/** Слот подписи, как его сохраняет программа. */
function slot(overrides: Partial<ProductionProgramSignatureSlot> = {}): ProductionProgramSignatureSlot {
  return { caption: 'Мастер участка', employeeId: 'emp-1', fullName: 'П.П. Петров', ...overrides };
}

function model(args: {
  slots?: readonly ProductionProgramSignatureSlot[] | null;
  employees?: readonly WorkOrderSignatureEmployee[] | null;
  status?: string | null;
}): ProductionProgramPrintModel {
  return buildProductionProgramPrintModel({
    title: 'Производственная программа — цех № 1',
    shop: 'Цех № 1',
    period: PERIOD,
    rows: [],
    signatureSlots: args.slots ?? null,
    employees: args.employees ?? null,
    status: args.status ?? null,
  });
}

describe('подписи печатной формы ПП — из базы сотрудников', () => {
  it('(а) выбрали сотрудника — подпись заполнилась сама: должность и «И.О. Фамилия»', () => {
    // Слот сохранили в момент выбора сотрудника (как это делает редактор блока).
    const slots = [slot()];
    const printed = model({ slots, employees: [employee()], status: 'draft' });

    expect(printed.signatures).toHaveLength(1);
    expect(printed.signatures[0]?.caption).toBe('Мастер участка');
    expect(printed.signatures[0]?.name).toBe('П.П. Петров');
    expect(printed.signatures[0]?.source).toBe('employee');
  });

  it('(б) смена должности у черновика — подпись обновилась сама', () => {
    const slots = [slot()];
    // Карточка та же, должность сменилась (перевод мастера на старшего).
    const afterPromotion = model({
      slots,
      employees: [employee({ position: 'Старший мастер участка' })],
      status: 'draft',
    });

    expect(afterPromotion.signatures[0]?.caption).toBe('Старший мастер участка');
    expect(afterPromotion.signatures[0]?.name).toBe('П.П. Петров');
  });

  it('(в) утверждённая программа — подпись осталась прежней, карточка её не тронула', () => {
    // Снимок, зафиксированный при утверждении.
    const frozenSlots = [slot({ caption: 'Мастер участка', fullName: 'П.П. Петров' })];
    // Карточка сотрудника после утверждения изменилась: и должность, и имя.
    const changedCard = employee({ position: 'Старший мастер участка', lastName: 'Петров', firstName: 'Пётр' });
    const printed = model({ slots: frozenSlots, employees: [changedCard], status: 'approved' });

    expect(printed.signatures[0]?.caption).toBe('Мастер участка');
    expect(printed.signatures[0]?.name).toBe('П.П. Петров');
    // Источник — документ, а не карточка: утверждённая программа не «живая».
    expect(printed.signatures[0]?.source).toBe('document');
  });

  it('(г) порядок расшифровки — «инициалы, пробел, фамилия»', () => {
    const printed = model({ slots: [slot()], employees: [employee()], status: 'draft' });
    const name = printed.signatures[0]?.name ?? '';
    expect(name).toBe('П.П. Петров');
    // Инициалы — перед фамилией, между ними пробел, после инициалов — точка.
    expect(name).toMatch(/^[А-ЯЁ]\.[А-ЯЁ]\.\s\S/);
  });

  it('(д) двойная фамилия и фамилия с дефисом — печатаются целиком', () => {
    // Дефис: «Петров-Водкин» — одно слово, инициалы отдельно.
    const hyphen = model({
      slots: [slot({ employeeId: 'emp-h', fullName: 'П.В. Петров-Водкин' })],
      employees: [
        employee({
          id: 'emp-h',
          fullName: 'Петров-Водкин Пётр Петрович',
          lastName: 'Петров-Водкин',
          firstName: 'Пётр',
          middleName: 'Петрович',
        }),
      ],
      status: 'draft',
    });
    expect(hyphen.signatures[0]?.name).toBe('П.П. Петров-Водкин');

    // Двойная фамилия через пробел — в карточке полем фамилии: целиком.
    const double = model({
      slots: [slot({ employeeId: 'emp-d', fullName: 'П.П. Петров Водкин' })],
      employees: [
        employee({
          id: 'emp-d',
          fullName: 'Петров Водкин Пётр Петрович',
          lastName: 'Петров Водкин',
          firstName: 'Пётр',
          middleName: 'Петрович',
        }),
      ],
      status: 'draft',
    });
    expect(double.signatures[0]?.name).toBe('П.П. Петров Водкин');

    // Двойная фамилия в ФИО одной строкой: узнаётся по двум первым словам.
    const plain = model({
      slots: [slot({ employeeId: 'emp-s', fullName: 'П.П. Петров Водкин' })],
      employees: [
        employee({
          id: 'emp-s',
          fullName: 'Петров Водкин Пётр Петрович',
          lastName: '',
          firstName: '',
          middleName: '',
        }),
      ],
      status: 'draft',
    });
    expect(plain.signatures[0]?.name).toBe('П.П. Петров Водкин');
  });

  it('введённая руками должность не переобновляется карточкой', () => {
    // Пометка «должность вручную» — её не перебивает ни карточка, ни печать.
    const slots = [slot({ caption: 'Мастер смены', captionManual: true })];
    const printed = model({
      slots,
      employees: [employee({ position: 'Старший мастер участка' })],
      status: 'draft',
    });

    expect(printed.signatures[0]?.caption).toBe('Мастер смены');
    // ФИО при этом — живое: карточка отдаёт его, а не снимок.
    expect(printed.signatures[0]?.name).toBe('П.П. Петров');
  });

  it('подпись без сотрудника печатается как в документе — её нечему перечитывать', () => {
    const slots = [{ caption: 'Начальник цеха', employeeId: null, fullName: 'И.К. Мухаммадиев' }];
    const printed = model({ slots, employees: [employee()], status: 'draft' });

    expect(printed.signatures[0]?.caption).toBe('Начальник цеха');
    expect(printed.signatures[0]?.name).toBe('И.К. Мухаммадиев');
    expect(printed.signatures[0]?.source).toBe('document');
  });

  it('сотрудник удалён из базы — подпись падает на снимок, а не пустеет', () => {
    const slots = [slot({ caption: 'Мастер участка', fullName: 'П.П. Петров' })];
    const printed = model({ slots, employees: [], status: 'draft' });

    expect(printed.signatures[0]?.name).toBe('П.П. Петров');
    expect(printed.signatures[0]?.source).toBe('document');
  });
});

describe('заморозка подписей при утверждении программы', () => {
  it('снимок фиксирует текущие должность и ФИО из карточки', () => {
    const slots = [slot()];
    const snapshot = productionProgramSignatureSnapshot(slots, [employee()]);

    expect(snapshot[0]?.caption).toBe('Мастер участка');
    expect(snapshot[0]?.fullName).toBe('П.П. Петров');
  });

  it('после смены должности утверждённая программа печатает снимок, а не новую должность', () => {
    const snapshot = productionProgramSignatureSnapshot([slot()], [employee()]);
    const printed = model({
      slots: snapshot,
      employees: [employee({ position: 'Старший мастер участка' })],
      status: 'approved',
    });

    expect(printed.signatures[0]?.caption).toBe('Мастер участка');
  });

  it('статус «Утверждено» — подписи зафиксированы, любой другой — живые', () => {
    expect(productionProgramSignaturesFrozen('approved')).toBe(true);
    expect(productionProgramSignaturesFrozen('draft')).toBe(false);
    expect(productionProgramSignaturesFrozen(null)).toBe(false);
    expect(productionProgramSignaturesFrozen('')).toBe(false);
  });

  it('живые слоты отличаются от зафиксированных ровно обновлением должности', () => {
    const slots = [slot()];
    const employees = [employee({ position: 'Старший мастер участка' })];

    const live = productionProgramSignatureEffectiveSlots({ slots, employees, frozen: false });
    const frozen = productionProgramSignatureEffectiveSlots({ slots, employees, frozen: true });

    expect(live[0]?.caption).toBe('Старший мастер участка');
    expect(frozen[0]?.caption).toBe('Мастер участка');
  });
});
