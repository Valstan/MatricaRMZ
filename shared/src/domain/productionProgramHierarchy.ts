/**
 * Иерархия производственных программ: **год → месяц → половина месяца → цех → программа**.
 *
 * Задание владельца (04.12.2026): программы создаются на полмесяца (первая половина —
 * 1..15, вторая — 16..последний день) и по цехам; нужен каталог, в который можно
 * проваливаться, и счётчики «сколько заложено / сколько выполнено» без двойного
 * счёта переносов и повторных вносов.
 *
 * ## Что считаем и какими словами
 *
 * Три величины — три разные вещи, и путать их нельзя (совет 04.12.2026,
 * Производственник):
 *
 * 1. **«Заложено»** — по документам: строки плана (двигатели + детали).
 * 2. **«Выполнено в периоде»** — по факту: объект **отгружен внутри периода** той
 *    программы, которой он приписан. Это НЕ «в срок»: «в срок» — существующее
 *    правило строки (`отгрузка ≤ shippingPlanAt`, см. `productionProgramRowExecution`),
 *    оно живёт отдельно и здесь не переименовывается.
 * 3. **«В срок по сроку строки»** — существующее правило, в новых узлах показывается
 *    третьим числом и не смешивается с (2).
 *
 * ## Дедуп
 *
 * Один объект (двигатель — по `engineId`) считается **один раз**. Выполненным он
 * приписывается **той программе, чей период содержит дату отгрузки**; если таких
 * программ несколько — самой поздней по началу периода, потом по времени правки,
 * потом по id. Поэтому сумма «выполнено» по всем программам **не превышает
 * реальность**: каждый объект засчитан ровно один раз.
 *
 * Повторный внос (объект стоит в двух программах) — это **не ошибка и не перенос**:
 * переноса как события в домене нет (срок перезаписывается в строке). Повтор
 * **помечается** («повтор»), но не удаляется и не правится.
 *
 * ## Детали
 *
 * У строки-детали (`nomenclatureId`) нет ни даты выполнения, ни связи с нарядом —
 * «выполнено» по ней не вычислимо. Детали идут в «заложено» и **вне** счётчика
 * выполнения (отдельной строкой «деталей N»).
 *
 * ## Где живёт
 *
 * Правило «какая программа в каком узле и что в узле написано» лежит здесь, а не на
 * странице: его читают десктоп, планшет и веб-оболочка (одна и та же отрисовка).
 * Структура узлов строится **движком группировки кита** (`listGrouping.flattenGrouped`),
 * свои бакеризаторы не заводим.
 */

import type { EngineListItem } from '../ipc/types.js';

import {
  PRODUCTION_PROGRAM_HALF_BOUNDARY_DAY,
  productionProgramDayMonthLabel,
  productionProgramDayNumber,
  productionProgramEngineDates,
  productionProgramHalfKey,
  productionProgramHalfLabel,
  productionProgramHalfOf,
  productionProgramHalfPeriod,
  productionProgramMonthName,
  productionProgramRowExecution,
  type ProductionProgramHalf,
} from './productionProgram.js';
import { flattenGrouped, type GroupLevel } from './listGrouping.js';
import type { ProductionProgramPaletteLevel, ProductionProgramPaletteTarget } from './productionProgramPalette.js';

// ────────────────────────────────────────────────────────────
// Половина месяца
// ────────────────────────────────────────────────────────────

/** Примитивы половины (граница, даты, ключ, подпись) — в `productionProgram.ts`. */

/**
 * Примитивы половины (граница, даты, ключ, номер дня, подпись) — в productionProgram.ts: 
 * правило половины одно на весь раздел.
 */
/** Подпись месяца с годом: «Ноябрь 2026». */
export function productionProgramMonthYearLabel(year: number, month: number): string {
  return `${productionProgramMonthName(month)} ${year}`;
}

// ────────────────────────────────────────────────────────────
// Счётчики
// ────────────────────────────────────────────────────────────

/**
 * Счётчики узла или программы.
 *
 * `done` — **объекты, выполненные в периоде** (отгружены внутри окна программы).
 * Для деталей факта нет, поэтому в `done` попадают только двигатели; детали видны
 * в `plannedParts`.
 */
export type ProductionProgramPlanFact = {
  /** Строк плана всего (двигатели + детали). */
  planned: number;
  /** Из них двигателей. */
  plannedEngines: number;
  /** Из них деталей. */
  plannedParts: number;
  /** Уникальных объектов: объект, попавший в две программы, считается один раз. */
  plannedUnique: number;
  /** Повторных вносов: объект уже стоял в более ранней программе. */
  repeats: number;
  /** Выполнено в периоде (по факту отгрузки, уникальные объекты). */
  done: number;
  /** «В срок по сроку строки» — существующее правило, отдельно от `done`. */
  onTimeByRow: number;
  /** Просрочено по сроку строки. */
  overdueByRow: number;
};

export function emptyProductionProgramPlanFact(): ProductionProgramPlanFact {
  return {
    planned: 0,
    plannedEngines: 0,
    plannedParts: 0,
    plannedUnique: 0,
    repeats: 0,
    done: 0,
    onTimeByRow: 0,
    overdueByRow: 0,
  };
}

function addProductionProgramPlanFact(
  into: ProductionProgramPlanFact,
  from: ProductionProgramPlanFact,
): void {
  into.planned += from.planned;
  into.plannedEngines += from.plannedEngines;
  into.plannedParts += from.plannedParts;
  into.plannedUnique += from.plannedUnique;
  into.repeats += from.repeats;
  into.done += from.done;
  into.onTimeByRow += from.onTimeByRow;
  into.overdueByRow += from.overdueByRow;
}

// ────────────────────────────────────────────────────────────
// Входные данные
// ────────────────────────────────────────────────────────────

/** Программа в том виде, в каком её видит иерархия. */
export type ProductionProgramHierarchyProgram = {
  id: string;
  /** Снимок имени цеха (как в шапке программы). */
  shop: string;
  periodStart: number;
  periodEnd: number;
  /** Время последней правки — для устойчивого порядка при равных периодах. */
  updatedAt?: number | null;
};

/** Строка плана в том виде, в каком её видит иерархия. */
export type ProductionProgramHierarchyLine = {
  programId: string;
  engineId?: string | null;
  nomenclatureId?: string | null;
  /** Плановая дата отгрузки строки — по ней судится «в срок по сроку строки». */
  shippingPlanAt?: number | null;
};

export type ProductionProgramPlanFactsArgs = {
  programs: readonly ProductionProgramHierarchyProgram[];
  lines: readonly ProductionProgramHierarchyLine[];
  engines?: readonly EngineListItem[] | null | undefined;
  /**
   * Готовый индекс двигателей (не строим карту на каждый вызов — её считают
   * один раз на весь экран).
   */
  engineById?: ReadonlyMap<string, EngineListItem> | null | undefined;
  /** Текущее время (мс) — для проверки «срок вышел». */
  now?: number | undefined;
};

export type ProductionProgramPlanFacts = {
  /** Счётчики по программам — по id программы. */
  byProgram: Map<string, ProductionProgramPlanFact>;
  /** Счётчики по половинам месяца — по ключу «год-месяц-половина». */
  byHalf: Map<string, ProductionProgramPlanFact>;
  /** Ключ половины каждой программы — по id программы. */
  halfKeyByProgram: Map<string, string>;
};

function objectKeyOfLine(line: ProductionProgramHierarchyLine): string | null {
  const engineId = String(line.engineId ?? '').trim();
  if (engineId) return `e:${engineId}`;
  const nomenclatureId = String(line.nomenclatureId ?? '').trim();
  if (nomenclatureId) return `n:${nomenclatureId}`;
  return null;
}

/** Хронологический порядок программ: по началу периода, потом по правке, потом по id. */
function compareProgramsChronologically(
  a: ProductionProgramHierarchyProgram,
  b: ProductionProgramHierarchyProgram,
): number {
  if (a.periodStart !== b.periodStart) return a.periodStart - b.periodStart;
  const ua = Number(a.updatedAt ?? 0) || 0;
  const ub = Number(b.updatedAt ?? 0) || 0;
  if (ua !== ub) return ua - ub;
  return a.id.localeCompare(b.id);
}

/**
 * Счётчики «заложено / выполнено в периоде» по программам и половинам месяца.
 *
 * Один проход по строкам (движок — одна карта на все программы): иначе счётчики
 * по узлам считались бы в «программы × двигатели» раз.
 */
export function productionProgramPlanFacts(
  args: ProductionProgramPlanFactsArgs,
): ProductionProgramPlanFacts {
  const now = typeof args.now === 'number' ? args.now : Date.now();
  const programs = [...(args.programs ?? [])].sort(compareProgramsChronologically);
  const programById = new Map<string, ProductionProgramHierarchyProgram>();
  for (const p of programs) programById.set(p.id, p);

  const engineById = new Map<string, EngineListItem>();
  if (args.engineById) {
    for (const [id, e] of args.engineById) engineById.set(id, e);
  } else {
    for (const e of args.engines ?? []) {
      const id = String(e.id ?? '').trim();
      if (id) engineById.set(id, e);
    }
  }

  const linesByProgram = new Map<string, ProductionProgramHierarchyLine[]>();
  for (const line of args.lines ?? []) {
    const pid = String(line.programId ?? '').trim();
    if (!pid) continue;
    const list = linesByProgram.get(pid);
    if (list) list.push(line);
    else linesByProgram.set(pid, [line]);
  }

  const byProgram = new Map<string, ProductionProgramPlanFact>();
  for (const p of programs) byProgram.set(p.id, emptyProductionProgramPlanFact());

  /** Объект → программы, в которых он заложен (в хронологическом порядке). */
  const programsByObject = new Map<string, string[]>();
  /** Объект → его первая программа (для «повтора»). */
  const seenObjects = new Set<string>();

  for (const p of programs) {
    const fact = byProgram.get(p.id);
    if (!fact) continue;
    for (const line of linesByProgram.get(p.id) ?? []) {
      fact.planned += 1;
      const engineId = String(line.engineId ?? '').trim();
      const nomenclatureId = String(line.nomenclatureId ?? '').trim();
      if (engineId) fact.plannedEngines += 1;
      else if (nomenclatureId) fact.plannedParts += 1;

      const key = objectKeyOfLine(line);
      if (!key) continue;
      const list = programsByObject.get(key);
      if (list) list.push(p.id);
      else programsByObject.set(key, [p.id]);
      if (seenObjects.has(key)) fact.repeats += 1;
      else {
        seenObjects.add(key);
        fact.plannedUnique += 1;
      }

      // «В срок по сроку строки» — существующее правило, считаем как есть.
      const engine = engineId ? engineById.get(engineId) ?? null : null;
      const execution = productionProgramRowExecution({
        engine,
        shippingPlanAt: line.shippingPlanAt ?? null,
        now,
      });
      if (execution.onTime === true) fact.onTimeByRow += 1;
      if (execution.overdue) fact.overdueByRow += 1;
    }
  }

  // Выполнение в периоде: объект приписывается программе, чей период содержит
  // дату отгрузки; при нескольких кандидатах побеждает самая поздняя по периоду.
  for (const [key, programIds] of programsByObject) {
    if (!key.startsWith('e:')) continue; // у деталей даты выполнения нет
    const engineId = key.slice(2);
    const engine = engineById.get(engineId) ?? null;
    const shippedAt = productionProgramEngineDates(engine).shippingDate;
    if (shippedAt == null) continue;
    const day = productionProgramDayNumber(shippedAt);
    let winner: string | null = null;
    for (const pid of programIds) {
      const p = programById.get(pid);
      if (!p) continue;
      const from = productionProgramDayNumber(Math.min(p.periodStart, p.periodEnd));
      const to = productionProgramDayNumber(Math.max(p.periodStart, p.periodEnd));
      if (day >= from && day <= to) winner = pid; // programIds уже по хронологии
    }
    const fact = winner ? byProgram.get(winner) : null;
    if (fact) fact.done += 1;
  }

  // По половинам месяца — сумма программ этой половины.
  const byHalf = new Map<string, ProductionProgramPlanFact>();
  const halfKeyByProgram = new Map<string, string>();
  for (const p of programs) {
    const key = productionProgramHalfKeyOfProgram(p);
    halfKeyByProgram.set(p.id, key);
    const fact = byProgram.get(p.id);
    if (!fact) continue;
    const half = byHalf.get(key);
    if (half) addProductionProgramPlanFact(half, fact);
    else byHalf.set(key, { ...fact });
  }

  return { byProgram, byHalf, halfKeyByProgram };
}

/** Ключ половины месяца программы — по дате начала периода. */
export function productionProgramHalfKeyOfProgram(
  program: ProductionProgramHierarchyProgram,
): string {
  const d = new Date(program.periodStart);
  return productionProgramHalfKey(d.getFullYear(), d.getMonth() + 1, productionProgramHalfOf(program.periodStart));
}

// ────────────────────────────────────────────────────────────
// Иерархия
// ────────────────────────────────────────────────────────────

export type ProductionProgramHierarchyLevel = ProductionProgramPaletteLevel;

/**
 * Координаты узла для палитры.
 *
 * Палитра (`productionProgramPalette.ts`) — единственное место, где считаются цвета;
 * здесь узел получает измерения, из которых палитра их считает: свой год, месяц,
 * половину и **порядковый номер цеха в своей половине**.
 *
 * Номер цеха считается в иерархии, а не в палитре: иначе компонент пришлось бы знать,
 * как устроен порядок цехов, — а это домен.
 */
export function productionProgramHierarchyPaletteTarget(
  item: Extract<ProductionProgramHierarchyItem, { kind: 'group' }>,
): ProductionProgramPaletteTarget {
  return {
    level: item.level,
    year: item.year ?? null,
    month: item.month ?? null,
    half: item.half ?? null,
    shopIndex: item.shopIndex ?? null,
  };
}

/** Период узла — половина месяца, к которой узел относится. */
export type ProductionProgramHierarchyPeriod = {
  year: number;
  month: number;
  half: ProductionProgramHalf;
};

export type ProductionProgramHierarchyItem =
  | {
      kind: 'group';
      /** Путь узла от корня — ключ узла (как в ките группировки). */
      key: string;
      label: string;
      depth: number;
      level: ProductionProgramHierarchyLevel;
      stats: ProductionProgramPlanFact;
      /** Сколько программ в узле. */
      programCount: number;
      /** Период узла (у года и месяца — половина не задана). */
      period?: ProductionProgramHierarchyPeriod;
      /** Цех узла (только у уровня «цех»). */
      shop?: string;
      /** Год узла (у года — его год; у месяца и ниже — год родителя). */
      year?: number;
      /** Месяц узла (у месяца и ниже). */
      month?: number;
      /** Половина месяца узла (у половины и цеха). */
      half?: ProductionProgramHalf;
      /**
       * Порядковый номер цеха **в своей половине** (1, 2, …) — по нему палитра берёт
       * градацию цеховой гаммы.
       *
       * Номер считается здесь, а не в палитре: порядок цехов — свойство дерева, и в
       * другой половине тот же цех получает тот же номер (набор 1..8 повторяется в
       * каждой половине).
       */
      shopIndex?: number;
    }
  | {
      kind: 'program';
      key: string;
      label: string;
      depth: number;
      program: ProductionProgramHierarchyProgram;
      stats: ProductionProgramPlanFact;
    };

export type ProductionProgramHierarchy = {
  /**
   * Плоский список узлов и листьев — для «матрёшки»: вложенность задаёт `depth`.
   *
   * Порядок: календарные узлы **от новых к старым** (чтобы «сейчас» был сверху),
   * программы внутри узла — **по периоду, от старых к новым** (как рельс экрана).
   */
  items: ProductionProgramHierarchyItem[];
  /** Ключи узлов текущего периода (год → месяц → половина) — их раскрываем сразу. */
  openKeys: string[];
  /** Ключ текущей половины месяца. */
  currentHalfKey: string;
  /** Счётчики по программам и половинам. */
  facts: ProductionProgramPlanFacts;
};

function safeGroupKey(value: string): string {
  // Ключ узла входит в путь «год/месяц/половина/цех» — слешей в нём быть не должно.
  return String(value ?? '')
    .trim()
    .replace(/\//g, '⁄');
}

/**
 * Дерево программ: год → месяц → половина месяца → цех → программа.
 *
 * Структуру собирает **движок группировки кита** (`listGrouping.flattenGrouped`):
 * уровней он держит сколько угодно (ограничение «два» — только в докстринге), а
 * хронологию задаёт `rank`. Своей бакеризации здесь нет.
 */
export function productionProgramHierarchy(
  args: ProductionProgramPlanFactsArgs & { now?: number | undefined },
): ProductionProgramHierarchy {
  const facts = productionProgramPlanFacts(args);
  const programs = [...(args.programs ?? [])].sort(compareProgramsChronologically);

  const levels: GroupLevel<ProductionProgramHierarchyProgram>[] = [
    {
      keyOf: (p) => {
        const d = new Date(p.periodStart);
        return { key: String(d.getFullYear()), label: `${d.getFullYear()} год`, rank: d.getFullYear() };
      },
    },
    {
      keyOf: (p) => {
        const d = new Date(p.periodStart);
        return {
          key: String(d.getMonth() + 1),
          label: productionProgramMonthName(d.getMonth() + 1),
          rank: d.getMonth() + 1,
        };
      },
    },
    {
      keyOf: (p) => {
        const half = productionProgramHalfOf(p.periodStart);
        return { key: String(half), label: productionProgramHalfLabel(half), rank: half };
      },
    },
    {
      keyOf: (p) => ({
        key: safeGroupKey(p.shop) || 'цех не указан',
        label: String(p.shop ?? '').trim() || 'Цех не указан',
      }),
    },
  ];

  const flat = flattenGrouped(programs, levels);

  // Счётчики узла — сумма программ под ним. Идём по плоскому списку и держим
  // стек открытых узлов: у каждой программы прибавляем её счётчики ко всем
  // открытым узлам на пути.
  const statsByKey = new Map<string, ProductionProgramPlanFact>();
  const items: ProductionProgramHierarchyItem[] = [];
  const openStack: string[] = [];
  /** Период половины, в которую мы сейчас входим — он достаётся узлам «цех». */
  let halfContext: ProductionProgramHierarchyPeriod | null = null;
  /**
   * Порядковый номер цеха в своей половине — по нему палитра берёт градацию.
   *
   * Ключ — путь родителя (половины месяца): в каждой половине набор цехов свой и
   * нумерация начинается заново, поэтому один и тот же цех в разных половинах
   * получает одну и ту же градацию (заказ владельца 09.12.2026).
   */
  const shopCounterByParent = new Map<string, number>();

  for (const item of flat) {
    if (item.kind === 'group') {
      openStack.length = item.depth;
      openStack.push(item.key);
      statsByKey.set(item.key, emptyProductionProgramPlanFact());
      const level = levelOfDepth(item.depth);
      if (level === 'half') {
        halfContext = halfContextOfGroup(item.key);
      }
      const coordinates = coordinatesOfGroup(item.key);
      let shopIndex: number | undefined;
      if (level === 'shop') {
        const parentPath = String(item.key)
          .split('/')
          .filter(Boolean)
          .slice(0, -1)
          .join('/');
        const next = (shopCounterByParent.get(parentPath) ?? 0) + 1;
        shopCounterByParent.set(parentPath, next);
        shopIndex = next;
      }
      items.push({
        kind: 'group',
        key: item.key,
        label: item.label,
        depth: item.depth,
        level,
        stats: statsByKey.get(item.key)!,
        programCount: item.count,
        ...coordinates,
        ...(shopIndex !== undefined ? { shopIndex } : {}),
        ...(level === 'half' && halfContext ? { period: halfContext } : {}),
        ...(level === 'shop' ? { shop: item.label, ...(halfContext ? { period: halfContext } : {}) } : {}),
      });
      continue;
    }
    const program = item.row;
    const fact = facts.byProgram.get(program.id) ?? emptyProductionProgramPlanFact();
    for (const key of openStack) {
      const acc = statsByKey.get(key);
      if (acc) addProductionProgramPlanFact(acc, fact);
    }
    items.push({
      kind: 'program',
      key: `программа:${program.id}`,
      label: program.shop,
      depth: 4,
      program,
      stats: fact,
    });
  }

  // Текущий период — по текущей дате: год → месяц → половина.
  //
  // Ключи узлов — как у движка группировки кита: путь от корня, и путь корня
  // пустой ⇒ ключ начинается со «/» («/2026», «/2026/12/2»). Свой формат ключа
  // здесь был бы вторым правилом группировки — и узлы не раскрывались бы.
  const now = typeof args.now === 'number' ? args.now : Date.now();
  const today = new Date(now);
  const currentYear = today.getFullYear();
  const currentMonth = today.getMonth() + 1;
  const currentHalf: ProductionProgramHalf = today.getDate() <= PRODUCTION_PROGRAM_HALF_BOUNDARY_DAY ? 1 : 2;
  const halfPath = `/${currentYear}/${currentMonth}/${currentHalf}`;
  const openKeys = [`/${currentYear}`, `/${currentYear}/${currentMonth}`, halfPath];
  // Цеха текущей половины — тоже раскрыты: иначе до программы нужно было бы
  // проваливаться ещё одним щелчком, а оператор ищет программу цеха за период.
  for (const item of items) {
    if (item.kind === 'group' && item.key.startsWith(`${halfPath}/`)) openKeys.push(item.key);
  }

  return {
    items,
    openKeys,
    currentHalfKey: productionProgramHalfKey(currentYear, currentMonth, currentHalf),
    facts,
  };
}

function levelOfDepth(depth: number): ProductionProgramHierarchyLevel {
  if (depth <= 0) return 'year';
  if (depth === 1) return 'month';
  if (depth === 2) return 'half';
  return 'shop';
}

/**
 * Координаты узла по пути («/2026/12/2/Цех №1» → год 2026, месяц 12, половина 2).
 *
 * Путь строит движок группировки кита: год/месяц/половина/цех. Из него же палитра
 * берёт градацию: год — свой оттенок, месяц — сезонный, половина — своя из двух,
 * цех — номер по порядку в половине.
 */
function coordinatesOfGroup(key: string): { year?: number; month?: number; half?: ProductionProgramHalf } {
  const parts = String(key ?? '')
    .split('/')
    .filter(Boolean);
  const year = Number(parts[0]);
  const month = parts.length > 1 ? Number(parts[1]) : Number.NaN;
  const half = parts.length > 2 ? Number(parts[2]) : Number.NaN;
  return {
    ...(Number.isFinite(year) ? { year } : {}),
    ...(Number.isFinite(month) ? { month } : {}),
    ...(half === 1 || half === 2 ? { half: half as ProductionProgramHalf } : {}),
  };
}

/**
 * Период половины по пути узла («2026/11/2» → ноябрь 2026, вторая половина).
 *
 * Путь строит движок группировки кита: год/месяц/половина/цех.
 */
function halfContextOfGroup(key: string): ProductionProgramHierarchyPeriod | null {
  const parts = String(key ?? '')
    .split('/')
    .filter(Boolean);
  if (parts.length < 3) return null;
  const year = Number(parts[parts.length - 3]);
  const month = Number(parts[parts.length - 2]);
  const half = Number(parts[parts.length - 1]);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return null;
  if (half !== 1 && half !== 2) return null;
  return { year, month, half };
}

// ────────────────────────────────────────────────────────────
// График: план и выполнение по половинам месяца
// ────────────────────────────────────────────────────────────

export type ProductionProgramHalfPoint = {
  key: string;
  year: number;
  month: number;
  half: ProductionProgramHalf;
  /** Подпись периода половины: «01.11–15.11». */
  label: string;
  /** Заложено двигателей. */
  plannedEngines: number;
  /** Заложено деталей. */
  plannedParts: number;
  /** Выполнено в периоде. */
  done: number;
};

/**
 * Ряд точек для графика «план и выполнение» по половинам месяца.
 *
 * Ряд **непрерывный**: пустые половины тоже есть (ноль), иначе ось графика
 * «рвётся» и провал читается как обрыв, а не как ноль.
 */
export function productionProgramHalfTimeline(args: {
  facts: ProductionProgramPlanFacts;
  year: number;
  /** С какого месяца включительно (1..12). */
  fromMonth?: number;
  /** По какой месяц включительно (1..12). */
  toMonth?: number;
}): ProductionProgramHalfPoint[] {
  const from = Math.min(Math.max(args.fromMonth ?? 1, 1), 12);
  const to = Math.min(Math.max(args.toMonth ?? 12, 1), 12);
  const points: ProductionProgramHalfPoint[] = [];
  for (let month = from; month <= to; month += 1) {
    for (const half of [1, 2] as const) {
      const key = productionProgramHalfKey(args.year, month, half);
      const fact = args.facts.byHalf.get(key);
      const period = productionProgramHalfPeriod(args.year, month, half);
      points.push({
        key,
        year: args.year,
        month,
        half,
        label: `${productionProgramDayMonthLabel(period.start)}–${productionProgramDayMonthLabel(period.end)}`,
        plannedEngines: fact?.plannedEngines ?? 0,
        plannedParts: fact?.plannedParts ?? 0,
        done: fact?.done ?? 0,
      });
    }
  }
  return points;
}
