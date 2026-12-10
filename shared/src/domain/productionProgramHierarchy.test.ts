import { describe, expect, it } from 'vitest';

import type { EngineListItem } from '../ipc/types.js';

import {
  productionProgramDayNumber,
  productionProgramHalfKey,
  productionProgramHalfLabel,
  productionProgramHalfOf,
  productionProgramHalfPeriod,
} from './productionProgram.js';
import {
  productionProgramHalfTimeline,
  productionProgramHierarchy,
  productionProgramPlanFacts,
} from './productionProgramHierarchy.js';

// Каталог производственных программ (задание владельца 04.12.2026, совет того
// же дня): иерархия «год → месяц → половина месяца → цех → программа» и счётчики
// «заложено / выполнено в периоде» без двойного счёта переносов и повторов.
//
// Проверяем ПРАВИЛА, а не картинку: граница половины, привязка программы к узлу,
// припись выполнения к одной программе и отсутствие двойного счёта.

function ms(year: number, month: number, day: number, hour = 12): number {
  return new Date(year, month - 1, day, hour, 0, 0, 0).getTime();
}

function engine(id: string, shippingDate: number | null = null): EngineListItem {
  return {
    id,
    arrivalDate: ms(2026, 1, 1),
    shippingDate,
    statusFlags: {},
    lastStageCode: null,
    lastStageAt: null,
    isScrap: false,
  } as EngineListItem;
}

function program(
  id: string,
  shop: string,
  periodStart: number,
  periodEnd: number,
  updatedAt = 1,
) {
  return { id, shop, periodStart, periodEnd, updatedAt };
}

describe('половина месяца', () => {
  it('граница — 15-е число', () => {
    expect(productionProgramHalfOf(ms(2026, 11, 1))).toBe(1);
    expect(productionProgramHalfOf(ms(2026, 11, 15))).toBe(1);
    expect(productionProgramHalfOf(ms(2026, 11, 16))).toBe(2);
    expect(productionProgramHalfOf(ms(2026, 11, 30))).toBe(2);
  });

  it('даты половины: 1–15 и 16–последний день', () => {
    const first = productionProgramHalfPeriod(2026, 11, 1);
    expect(new Date(first.start).getDate()).toBe(1);
    expect(new Date(first.end).getDate()).toBe(15);

    const second = productionProgramHalfPeriod(2026, 11, 2);
    expect(new Date(second.start).getDate()).toBe(16);
    expect(new Date(second.end).getDate()).toBe(30);

    // Февраль — короткий месяц: вторая половина заканчивается 28-го.
    const february = productionProgramHalfPeriod(2026, 2, 2);
    expect(new Date(february.end).getDate()).toBe(28);
  });

  it('подписи и ключи половины', () => {
    expect(productionProgramHalfLabel(1)).toBe('1-я половина');
    expect(productionProgramHalfLabel(2)).toBe('2-я половина');
    expect(productionProgramHalfKey(2026, 11, 2)).toBe('2026-11-2');
  });

  it('сравнение факта с периодом идёт по дням, а не по времени суток', () => {
    // Отгрузка 15-го в 23:00 внутри первой половины, даже если период начинался
    // в 12:00 — по миллисекундам она «выпадала» бы из окна.
    expect(productionProgramDayNumber(ms(2026, 11, 15, 23))).toBe(
      productionProgramDayNumber(ms(2026, 11, 15, 0)),
    );
  });
});

describe('координаты узла для палитры', () => {
  // Правило цветов живёт в `productionProgramPalette.ts`; здесь — только измерения,
  // из которых палитра их считает. Если узел перестанет их нести, палитра не
  // сможет отличить, например, зиму от лета.
  const programs = [
    program('p1', 'Цех №1', ms(2026, 12, 1), ms(2026, 12, 15)),
    program('p2', 'Цех №2', ms(2026, 12, 1), ms(2026, 12, 15)),
    program('p3', 'Цех №1', ms(2026, 12, 16), ms(2026, 12, 31)),
  ];
  const hierarchy = productionProgramHierarchy({ programs, engines: [], now: ms(2026, 12, 20) });
  const groups = hierarchy.items.filter((i) => i.kind === 'group');

  it('узел несёт свой год, месяц и половину', () => {
    const year = groups.find((g) => g.kind === 'group' && g.level === 'year');
    expect(year?.kind === 'group' && year.year).toBe(2026);
    const month = groups.find((g) => g.kind === 'group' && g.level === 'month');
    expect(month?.kind === 'group' && month.month).toBe(12);
    const halves = groups.filter((g) => g.kind === 'group' && g.level === 'half');
    expect(halves.map((g) => (g.kind === 'group' ? g.half : null)).sort()).toEqual([1, 2]);
  });

  it('номер цеха — по порядку в своей половине, и в другой половине набор повторяется', () => {
    const shops = groups
      .filter((g) => g.kind === 'group' && g.level === 'shop')
      .map((g) => (g.kind === 'group' ? { half: g.half, shop: g.shop, index: g.shopIndex } : null));
    // В первой половине два цеха: №1 и №2 — номера 1 и 2.
    const firstHalf = shops.filter((s) => s?.half === 1);
    expect(firstHalf.map((s) => s?.index)).toEqual([1, 2]);
    // Во второй половине набор повторяется: тот же цех №1 — снова номер 1.
    const secondHalf = shops.filter((s) => s?.half === 2);
    expect(secondHalf.map((s) => s?.index)).toEqual([1]);
    expect(secondHalf[0]?.shop).toBe('Цех №1');
  });
});

describe('счётчики: заложено, выполнено в периоде, повторы', () => {
  const firstHalf = program('p1', 'Цех № 1', ms(2026, 11, 1), ms(2026, 11, 15));
  const secondHalf = program('p2', 'Цех № 1', ms(2026, 11, 16), ms(2026, 11, 30));

  it('двигатель, перенесённый во вторую половину, засчитан в ней один раз', () => {
    // e1 заложен в первой половине и продублирован во второй; отгружен 20.11 —
    // то есть внутри второй половины. В первой он «не выполнен».
    const facts = productionProgramPlanFacts({
      programs: [firstHalf, secondHalf],
      lines: [
        { programId: 'p1', engineId: 'e1' },
        { programId: 'p2', engineId: 'e1' },
      ],
      engines: [engine('e1', ms(2026, 11, 20))],
    });

    expect(facts.byProgram.get('p1')!.planned).toBe(1);
    expect(facts.byProgram.get('p1')!.done).toBe(0);
    expect(facts.byProgram.get('p2')!.planned).toBe(1);
    expect(facts.byProgram.get('p2')!.done).toBe(1);
    // Повтор — внесённый во второй программе объект.
    expect(facts.byProgram.get('p1')!.repeats).toBe(0);
    expect(facts.byProgram.get('p2')!.repeats).toBe(1);
    // Уникальный объект — один: первый, у кого он появился.
    expect(facts.byProgram.get('p1')!.plannedUnique).toBe(1);
    expect(facts.byProgram.get('p2')!.plannedUnique).toBe(0);
  });

  it('общий итог выполнения не превышает реальность', () => {
    const facts = productionProgramPlanFacts({
      programs: [firstHalf, secondHalf],
      lines: [
        { programId: 'p1', engineId: 'e1' },
        { programId: 'p2', engineId: 'e1' },
      ],
      engines: [engine('e1', ms(2026, 11, 20))],
    });
    let totalDone = 0;
    let totalUnique = 0;
    for (const fact of facts.byProgram.values()) {
      totalDone += fact.done;
      totalUnique += fact.plannedUnique;
    }
    expect(totalDone).toBe(1);
    expect(totalUnique).toBe(1);
  });

  it('объект, выполненный после своего периода, не засчитывается никому', () => {
    // e2 заложен только в первой половине, отгружен 20.11 — позже. Ни одна
    // программа его period не содержит ⇒ «выполнено» ни у кого не появляется.
    const facts = productionProgramPlanFacts({
      programs: [firstHalf],
      lines: [{ programId: 'p1', engineId: 'e2' }],
      engines: [engine('e2', ms(2026, 11, 20))],
    });
    expect(facts.byProgram.get('p1')!.done).toBe(0);
    expect(facts.byProgram.get('p1')!.planned).toBe(1);
  });

  it('детали идут в «заложено», но не в «выполнено»', () => {
    const facts = productionProgramPlanFacts({
      programs: [firstHalf],
      lines: [
        { programId: 'p1', engineId: 'e1' },
        { programId: 'p1', nomenclatureId: 'n1' },
      ],
      engines: [engine('e1', ms(2026, 11, 10))],
    });
    const fact = facts.byProgram.get('p1')!;
    expect(fact.planned).toBe(2);
    expect(fact.plannedEngines).toBe(1);
    expect(fact.plannedParts).toBe(1);
    expect(fact.done).toBe(1);
  });

  it('по половинам: заложено — по программе, выполнено — тоже по программе', () => {
    const facts = productionProgramPlanFacts({
      programs: [firstHalf, secondHalf],
      lines: [
        { programId: 'p1', engineId: 'e1' },
        { programId: 'p2', engineId: 'e1' },
      ],
      engines: [engine('e1', ms(2026, 11, 20))],
    });
    const h1 = facts.byHalf.get('2026-11-1')!;
    const h2 = facts.byHalf.get('2026-11-2')!;
    expect(h1.planned).toBe(1);
    expect(h1.done).toBe(0);
    expect(h2.planned).toBe(1);
    expect(h2.done).toBe(1);
    expect(h2.repeats).toBe(1);
  });

  it('«в срок по сроку строки» считается отдельно от выполнения в периоде', () => {
    const facts = productionProgramPlanFacts({
      programs: [firstHalf],
      lines: [{ programId: 'p1', engineId: 'e1', shippingPlanAt: ms(2026, 11, 10) }],
      engines: [engine('e1', ms(2026, 11, 20))],
      now: ms(2026, 12, 1),
    });
    const fact = facts.byProgram.get('p1')!;
    // Отгрузка позже срока строки ⇒ «просрочено». Но в ПЕРИОД программы
    // (1..15.11) объект не выполнен — это разные величины, и они не смешиваются.
    expect(fact.overdueByRow).toBe(1);
    expect(fact.done).toBe(0);
    expect(fact.planned).toBe(1);
  });
});

describe('иерархия: год → месяц → половина → цех → программа', () => {
  const programs = [
    program('p1', 'Цех № 1', ms(2026, 11, 1), ms(2026, 11, 15)),
    program('p2', 'Цех № 2', ms(2026, 11, 16), ms(2026, 11, 30)),
    program('p3', 'Цех № 1', ms(2025, 12, 16), ms(2025, 12, 31)),
  ];
  const lines = [
    { programId: 'p1', engineId: 'e1' },
    { programId: 'p2', engineId: 'e2' },
    { programId: 'p3', engineId: 'e3' },
  ];
  const engines = [
    engine('e1', ms(2026, 11, 10)),
    engine('e2', ms(2026, 11, 20)),
    engine('e3', ms(2025, 12, 20)),
  ];

  it('узлы идут от новых к старым: год, месяц, половина', () => {
    const hierarchy = productionProgramHierarchy({ programs, lines, engines });
    const groups = hierarchy.items.filter((i) => i.kind === 'group');
    expect(groups.map((g) => g.label)).toEqual([
      '2026 год',
      'Ноябрь',
      '2-я половина',
      'Цех № 2',
      '1-я половина',
      'Цех № 1',
      '2025 год',
      'Декабрь',
      '2-я половина',
      'Цех № 1',
    ]);
  });

  it('вложенность узлов задаёт depth: год → месяц → половина → цех → программа', () => {
    const hierarchy = productionProgramHierarchy({ programs, lines, engines });
    const depths = hierarchy.items.map((i) => i.depth);
    expect(depths).toEqual([0, 1, 2, 3, 4, 2, 3, 4, 0, 1, 2, 3, 4]);
  });

  it('счётчики узла — сумма программ под ним', () => {
    const hierarchy = productionProgramHierarchy({ programs, lines, engines });
    const year2026 = hierarchy.items.find((i) => i.kind === 'group' && i.label === '2026 год');
    expect(year2026 && year2026.kind === 'group' ? year2026.stats.planned : 0).toBe(2);
    expect(year2026 && year2026.kind === 'group' ? year2026.stats.done : 0).toBe(2);
    const year2025 = hierarchy.items.find((i) => i.kind === 'group' && i.label === '2025 год');
    expect(year2025 && year2025.kind === 'group' ? year2025.stats.planned : 0).toBe(1);
  });

  it('программа попадает в узел по дате начала периода', () => {
    // p2 начат 16.11 ⇒ вторая половина ноября, хотя период тянется до 30-го.
    const hierarchy = productionProgramHierarchy({ programs, lines, engines });
    const leaf = hierarchy.items.find((i) => i.kind === 'program' && i.program.id === 'p2');
    expect(leaf).toBeTruthy();
    const index = hierarchy.items.indexOf(leaf!);
    // Перед листом — узел «2-я половина» и узел цеха.
    expect(hierarchy.items[index - 1].kind).toBe('group');
    expect((hierarchy.items[index - 1] as { label: string }).label).toBe('Цех № 2');
    expect((hierarchy.items[index - 2] as { label: string }).label).toBe('2-я половина');
  });

  it('раскрытым идёт текущий период: год → месяц → половина и цеха половины', () => {
    const hierarchy = productionProgramHierarchy({
      programs,
      lines,
      engines,
      now: ms(2026, 11, 20),
    });
    // Ключи узлов — как у движка группировки кита: путь от корня, корень пустой
    // ⇒ ключ начинается со «/» («/2026/11/2»). Свой формат ключа был бы вторым
    // правилом группировки, и узлы не раскрылись бы.
    expect(hierarchy.openKeys).toContain('/2026');
    expect(hierarchy.openKeys).toContain('/2026/11');
    expect(hierarchy.openKeys).toContain('/2026/11/2');
    // Цеха текущей половины раскрыты тоже — программа цеха видна сразу.
    expect(hierarchy.openKeys).toContain('/2026/11/2/Цех № 2');
    // Чужие периоды (2025 год, 1-я половина ноября) раскрытыми не идут.
    expect(hierarchy.openKeys).not.toContain('/2025');
    expect(hierarchy.openKeys).not.toContain('/2026/11/1');
    expect(hierarchy.currentHalfKey).toBe('2026-11-2');
  });
});

describe('график: план и выполнение по половинам месяца', () => {
  it('ряд непрерывный: пустые половины тоже есть (год — 24 половины)', () => {
    const facts = productionProgramPlanFacts({ programs: [], lines: [], engines: [] });
    const points = productionProgramHalfTimeline({ facts, year: 2026 });
    expect(points).toHaveLength(24);
    expect(points[0].key).toBe('2026-1-1');
    expect(points[23].key).toBe('2026-12-2');
    expect(points.every((p) => p.plannedEngines === 0 && p.done === 0)).toBe(true);
  });

  it('полугодие — двенадцать половин', () => {
    const facts = productionProgramPlanFacts({ programs: [], lines: [], engines: [] });
    const points = productionProgramHalfTimeline({ facts, year: 2026, fromMonth: 1, toMonth: 6 });
    expect(points).toHaveLength(12);
    expect(points[0].key).toBe('2026-1-1');
    expect(points[11].key).toBe('2026-6-2');
  });

  it('в точке — заложено и выполнено по своей половине', () => {
    const programs = [program('p1', 'Цех № 1', ms(2026, 11, 1), ms(2026, 11, 15))];
    const lines = [
      { programId: 'p1', engineId: 'e1' },
      { programId: 'p1', engineId: 'e2' },
    ];
    const engines = [engine('e1', ms(2026, 11, 10)), engine('e2', null)];
    const facts = productionProgramPlanFacts({ programs, lines, engines });
    const points = productionProgramHalfTimeline({ facts, year: 2026 });
    const point = points.find((p) => p.key === '2026-11-1')!;
    expect(point.plannedEngines).toBe(2);
    expect(point.done).toBe(1);
    expect(point.label).toBe('01.11–15.11');
  });
});
