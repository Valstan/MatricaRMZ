/**
 * Правила экрана производственной программы: порядок плашек и раскладка
 * (промт КАРМАНА **#179**, зачитка владельца 27.11.2026).
 *
 * Правила живут здесь, а не в странице, потому что их держит сторож: «плашки
 * по свежести правки» и «программа занимает максимум экрана» — это два
 * проверяемых утверждения, и оба должны падать, если их вернули назад.
 *
 * Данных для этого не нужно новых: время последней правки программы
 * (`updatedAt`) и обе даты периода приезжают в реплике — ни новой таблицы,
 * ни новой серверной двери.
 */

import { productionProgramDayMonthLabel, productionProgramShopPart } from '@matricarmz/shared';

/** Программа в том виде, в каком её видит экран. */
export type ProductionProgramTile = {
  id: string;
  /** Время последней правки на сервере (приезжает в реплике). */
  updatedAt: number;
  /** Начало периода программы (мс) — по нему календарный порядок плашек. */
  periodStart: number;
  /** Конец периода программы (мс). */
  periodEnd: number;
};

/**
 * Клиентская метка правки: программа, которую оператор правит прямо сейчас.
 *
 * Серверное время ещё не обновилось (правка не уехала), поэтому «свежесть»
 * такой программы считаем по клиенту — иначе свежая правка осталась бы внизу
 * списка до прихода зеркала.
 */
export type ProductionProgramLocalEdit = {
  /** Когда оператор тронул программу (время клиента, мс). */
  at: number;
  /**
   * Какое серверное время программы было в тот момент.
   *
   * Это метка «зеркала»: как только реплика покажет другое серверное время,
   * зеркало догнало правку и клиентская метка больше не нужна. Сравнение по
   * значению, а не по «время правки позже времени сервера» — так правило не
   * зависит от расхождения часов клиента и сервера.
   */
  serverUpdatedAt: number;
};

/**
 * Время, по которому сортируем плашки: серверное, а поверх него — клиентское.
 *
 * Большее из двух: правка в руках оператора свежее всего, что есть.
 */
export function productionProgramFreshnessAt(
  program: ProductionProgramTile,
  localEdit?: ProductionProgramLocalEdit,
): number {
  const server = Number(program.updatedAt) || 0;
  const local = localEdit ? Number(localEdit.at) || 0 : 0;
  return Math.max(server, local);
}

/**
 * Порядок плашек: чем позже в программу вносили изменения, тем выше плашка.
 *
 * Порядок **тотальный**: при равенстве времён сравниваются сначала серверные
 * времена, потом id. Это не украшение: без последнего сравнения равные
 * программы менялись бы местами при каждом живом обновлении реплики, и
 * список «прыгал» бы под рукой у оператора.
 *
 * Исходный массив не трогаем — сортировка возвращает копию.
 */
export function sortProductionProgramsByFreshness<T extends ProductionProgramTile>(
  programs: readonly T[],
  localEdits?: ReadonlyMap<string, ProductionProgramLocalEdit>,
): T[] {
  return [...programs].sort((a, b) => {
    const freshA = productionProgramFreshnessAt(a, localEdits?.get(a.id));
    const freshB = productionProgramFreshnessAt(b, localEdits?.get(b.id));
    if (freshA !== freshB) return freshB - freshA;
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Порядок плашек **по календарю**: от старших к более новым.
 *
 * Решение владельца 04.12.2026: программы идут «по календарному расположению, сверху
 * вниз, то есть от старших к более новым» — чтобы по рельсу можно было листать
 * вперёд по времени и видеть, чья это программа. Это перекрыло решение 28.11.2026
 * («плашки по свежести правки») **для рельса и каталога**; карточки плоского списка
 * по-прежнему идут по свежести (см. `sortProductionProgramsByFreshness`).
 *
 * Порядок **тотальный**: при равных периодах сравниваются конец периода, потом время
 * правки, потом id — иначе равные программы менялись бы местами при живом обновлении
 * реплики, и список «прыгал» бы под рукой у оператора.
 */
export function sortProductionProgramsByPeriod<T extends ProductionProgramTile>(
  programs: readonly T[],
): T[] {
  return [...programs].sort((a, b) => {
    const startA = Number(a.periodStart ?? 0) || 0;
    const startB = Number(b.periodStart ?? 0) || 0;
    if (startA !== startB) return startA - startB;
    const endA = Number(a.periodEnd ?? 0) || 0;
    const endB = Number(b.periodEnd ?? 0) || 0;
    if (endA !== endB) return endA - endB;
    const freshA = Number(a.updatedAt ?? 0) || 0;
    const freshB = Number(b.updatedAt ?? 0) || 0;
    if (freshA !== freshB) return freshB - freshA;
    return a.id.localeCompare(b.id);
  });
}

/** Левая колонка с карточками программ (как было до сжатия). */
export const PRODUCTION_PROGRAM_LIST_CARD_COLUMN = 'minmax(260px, 340px)';
/**
 * Левая колонка с **каталогом** (год → месяц → половина → цех → программа).
 *
 * Каталог — не рельс: четыре уровня в полоске 88 px не читаются. Ширина — как у
 * карточек, но чуть шире: в узле стоят подпись периода и счётчики.
 */
export const PRODUCTION_PROGRAM_LIST_CATALOG_COLUMN = 'minmax(300px, 420px)';
/**
 * Левая колонка с вертикальными полосками — узкая, программа забирает остаток.
 *
 * 88 px, а не «сколько выйдет»: в полоске живут кнопки («К списку», «Развернуть»)
 * — при 72 px надпись переключателя не влезала и рельс показывал горизонтальную
 * прокрутку (проверено CDP-смоуком).
 */
export const PRODUCTION_PROGRAM_LIST_STRIP_COLUMN = '88px';
/** Правая колонка: программа занимает всё, что осталось. */
export const PRODUCTION_PROGRAM_PROGRAM_COLUMN = 'minmax(0, 1fr)';

/** Вид списка программ: каталог (дерево по периодам), карточки или полоски. */
export type ProductionProgramListView = 'catalog' | 'cards' | 'strip';

/** Раскладка экрана производственной программы. */
export type ProductionProgramLayout = {
  /** Ширина левой колонки (рельс плашек). */
  listColumn: string;
  /** Ширина правой колонки (программа). */
  programColumn: string;
  /** Что показывает рельс: каталог, карточки или вертикальные полоски. */
  railView: ProductionProgramListView;
  /** Развёрнутый список плавает поверх программы (программа сохраняет ширину). */
  listPanelOpen: boolean;
};

/**
 * Раскладка экрана: программа открыта или мы в списке.
 *
 * Правило одно: **открытая программа занимает максимум экрана.** Поэтому в
 * режиме программы левая колонка — всегда узкий рельс с вертикальными
 * полосками (в календарном порядке), а развёрнутый список (по требованию
 * оператора) плавает поверх программы и ширину ей не отбирает.
 *
 * В режиме списка левая колонка — **каталог** (год → месяц → половина → цех →
 * программа): искать «программу цеха 2 за ноябрь» перебором больше не нужно.
 * Плоский список (карточки/полоски) остаётся как второй вид.
 */
export function productionProgramLayout(input: {
  /** Открыта ли программа (на весь экран). */
  programOpen: boolean;
  /** Показывать ли список развёрнутым (карточками). */
  listCards: boolean;
  /** Каталог по периодам вместо плоского списка. */
  catalog: boolean;
}): ProductionProgramLayout {
  if (input.programOpen) {
    return {
      listColumn: PRODUCTION_PROGRAM_LIST_STRIP_COLUMN,
      programColumn: PRODUCTION_PROGRAM_PROGRAM_COLUMN,
      railView: 'strip',
      listPanelOpen: input.listCards,
    };
  }
  if (input.catalog) {
    return {
      listColumn: PRODUCTION_PROGRAM_LIST_CATALOG_COLUMN,
      programColumn: PRODUCTION_PROGRAM_PROGRAM_COLUMN,
      railView: 'catalog',
      listPanelOpen: false,
    };
  }
  return {
    listColumn: input.listCards
      ? PRODUCTION_PROGRAM_LIST_CARD_COLUMN
      : PRODUCTION_PROGRAM_LIST_STRIP_COLUMN,
    programColumn: PRODUCTION_PROGRAM_PROGRAM_COLUMN,
    railView: input.listCards ? 'cards' : 'strip',
    listPanelOpen: false,
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Дата «дд.мм» — из домена ПП (`productionProgramDayMonthLabel`).
 *
 * Свою копию форматтера здесь больше нет: подпись полоски и подпись половины
 * месяца в иерархии должны называть дату одинаково.
 */
const dayMonth = productionProgramDayMonthLabel;

function fullDate(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`;
}

/**
 * Подпись периода для вертикальной полоски: диапазон и год.
 *
 * Формат — решение владельца (промт #179 отдал его нам): по умолчанию
 * «01.11–15.11» и год на второй строке. Вертикально читается «01.11–15.11»
 * плохо, а год без месяцев не сказателен — обе строки вместе отвечают на
 * вопрос «какая это программа» без названия.
 *
 * ЦЕХ (промт КАРМАНА #1059, п.1): в полоске видно было только период, и «чьё это
 * программа» приходилось выяснять, открывая карточку. Номер цеха берётся из
 * карточки цеха программы (`productionProgramShopPart`: «Цех № 2» → «цех № 2») и
 * встаёт ПЕРВОЙ строкой: в узкой вертикальной полоске глаз идёт слева направо,
 * и цех — главный признак, по которому полоску и различают.
 */
export function productionProgramStripLabel(
  period: { start: number; end: number },
  shop?: string | null | undefined,
): string {
  const startYear = new Date(period.start).getFullYear();
  const endYear = new Date(period.end).getFullYear();
  const range = `${dayMonth(period.start)}–${dayMonth(period.end)}`;
  const years = startYear === endYear ? String(startYear) : `${startYear}–${endYear}`;
  const shopPart = productionProgramShopPart(String(shop ?? ''));
  // Пустой цех — пустой строки не оставляем: иначе в полоске зияет колонка.
  return shopPart ? `${shopPart}\n${range}\n${years}` : `${range}\n${years}`;
}

/**
 * Крупная строка периода в шапке программы: вид периода и обе даты.
 *
 * Вид периода («Две недели», «Месяц», «Свои даты») — из того же домена, что и
 * подпись для печати: на экране и на бумаге период должен называться одинаково.
 */
export function productionProgramPeriodLine(
  period: { start: number; end: number },
  kindLabel: string,
): string {
  return `${kindLabel} · ${fullDate(period.start)} — ${fullDate(period.end)}`;
}
