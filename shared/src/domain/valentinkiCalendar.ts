/**
 * Производственный календарь «Валентинок» — чистые правила без DOM.
 *
 * Перенесено из программы «Валентинки» (`knowledge/tools/clock/CalendarWindow.cs`):
 * месячный и годовой вид, праздники РФ и переносы выходных, пятидневка/шестидневка.
 * Сцена виджета берёт отсюда название месяца в родительном падеже, а окно календаря —
 * разметку месяца, подписи и выгрузку. Один источник на оба места: иначе виджет и
 * календарь разошлись бы в том, какой день выходной.
 */

export type ValentinkiCalendarLayout = 'year' | 'half' | 'quarter';

export type ValentinkiCalendarDate = { year: number; month: number; day: number };

/** Полные названия месяцев — в именительном падеже (заголовок месяца, годовой вид). */
export const VALENTINKI_MONTH_NAMES = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
] as const;

/** Названия месяцев в родительном падеже: «25 декабря», «перенесено с 8 марта». */
export const VALENTINKI_MONTH_NAMES_GENITIVE = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
] as const;

export const VALENTINKI_WEEKDAYS_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'] as const;

/** Отдельные праздники РФ (кроме новогодних каникул 1–8 января). */
const FIXED_HOLIDAYS: ReadonlyArray<readonly [number, number]> = [
  [2, 23],
  [3, 8],
  [5, 1],
  [5, 9],
  [6, 12],
  [11, 4],
];

function isValidMonth(month: number): boolean {
  return Number.isInteger(month) && month >= 1 && month <= 12;
}

/** Название месяца: `genitive` — «декабря», иначе «Декабрь». */
export function valentinkiMonthName(month: number, genitive = false): string {
  if (!isValidMonth(month)) return '';
  return (genitive ? VALENTINKI_MONTH_NAMES_GENITIVE : VALENTINKI_MONTH_NAMES)[month - 1] ?? '';
}

/** «25 декабря» — дата для виджета: месяц всегда в родительном падеже. */
export function valentinkiDayMonthLabel(date: Date): string {
  const month = date.getMonth() + 1;
  return `${date.getDate()} ${valentinkiMonthName(month, true)}`;
}

/** Дней в месяце по календарю (без JS-ловушки с нулевым днём следующего месяца). */
export function valentinkiDaysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

function dateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Праздничный день по производственному календарю РФ (без переносов). */
export function valentinkiIsHoliday(month: number, day: number): boolean {
  if (month === 1 && day >= 1 && day <= 8) return true;
  return FIXED_HOLIDAYS.some(([m, d]) => m === month && d === day);
}

/** Название праздника (null — не праздник). */
export function valentinkiHolidayTitle(month: number, day: number): string | null {
  if (month === 1) {
    if (day >= 1 && day <= 6) return 'Новогодние каникулы';
    if (day === 7) return 'Рождество Христово';
    if (day === 8) return 'Новогодние каникулы';
    return null;
  }
  if (month === 2 && day === 23) return 'День защитника Отечества';
  if (month === 3 && day === 8) return 'Международный женский день';
  if (month === 5 && day === 1) return 'Праздник Весны и Труда';
  if (month === 5 && day === 9) return 'День Победы';
  if (month === 6 && day === 12) return 'День России';
  if (month === 11 && day === 4) return 'День народного единства';
  return null;
}

/** Короткое описание праздника для подсказки (null — не праздник). */
export function valentinkiHolidayDescription(month: number, day: number): string | null {
  if (month === 1) {
    if (day === 1) return 'Новый год. Начало новогодних каникул — самого длинного праздника в году.';
    if (day >= 2 && day <= 6) return 'Новогодние каникулы продолжаются: выходные, подарки и праздничная программа.';
    if (day === 7) return 'Рождество Христово — православный праздник, входит в новогодние каникулы.';
    if (day === 8) return 'Последний день новогодних каникул.';
    return null;
  }
  if (month === 2 && day === 23) return 'День защитника Отечества — праздник военнослужащих, в России нерабочий.';
  if (month === 3 && day === 8) return 'Международный женский день — в России нерабочий праздник.';
  if (month === 5 && day === 1) return 'Праздник Весны и Труда — праздник труда, в России нерабочий.';
  if (month === 5 && day === 9) return 'День Победы — праздник победы в Великой Отечественной войне 1941–1945 годов.';
  if (month === 6 && day === 12) return 'День России — государственный праздник, день принятия Декларации о государственном суверенитете.';
  if (month === 11 && day === 4) return 'День народного единства — праздник единства народа России.';
  return null;
}

/**
 * Перенесённые выходные: праздник, выпавший на субботу или воскресенье, переносится
 * на следующий понедельник (как в постановлениях Правительства). Ключ — перенесённый
 * день, значение — праздник, с которого он перенесён.
 *
 * Как в исходнике: переносятся только отдельные праздники (`FIXED_HOLIDAYS`), не
 * новогодние каникулы; занятый день пропускается вперёд.
 */
export function valentinkiHolidayShifts(year: number): Map<string, ValentinkiCalendarDate> {
  const map = new Map<string, ValentinkiCalendarDate>();
  for (const [month, day] of FIXED_HOLIDAYS) {
    const weekday = new Date(year, month - 1, day).getDay();
    if (weekday !== 0 && weekday !== 6) continue;
    let move = new Date(year, month - 1, day);
    move = new Date(year, month - 1, day + ((8 - weekday) % 7));
    while (valentinkiIsHoliday(move.getMonth() + 1, move.getDate()) || map.has(dateKey(move.getFullYear(), move.getMonth() + 1, move.getDate()))) {
      move = new Date(move.getFullYear(), move.getMonth(), move.getDate() + 1);
    }
    map.set(dateKey(move.getFullYear(), move.getMonth() + 1, move.getDate()), { year, month, day });
  }
  return map;
}

/** Праздник, с которого перенесён этот день (null — день не перенесённый). */
export function valentinkiShiftedFrom(
  year: number,
  month: number,
  day: number,
): ValentinkiCalendarDate | null {
  return valentinkiHolidayShifts(year).get(dateKey(year, month, day)) ?? null;
}

/** Выходной ли день по режиму недели, праздникам и переносам. */
export function valentinkiIsOffDay(
  year: number,
  month: number,
  day: number,
  sixDayWeek: boolean,
): boolean {
  if (valentinkiIsHoliday(month, day)) return true;
  if (valentinkiShiftedFrom(year, month, day)) return true;
  const weekday = new Date(year, month - 1, day).getDay();
  if (weekday === 0) return true;
  if (!sixDayWeek && weekday === 6) return true;
  return false;
}

/** Выходной ли столбец подписей «пн…вс»: воскресенье всегда, суббота — в пятидневке. */
export function valentinkiIsWeekendColumn(col: number, sixDayWeek: boolean): boolean {
  if (col === 6) return true;
  return !sixDayWeek && col === 5;
}

export type ValentinkiCalendarCell = {
  day: number | null;
  date: ValentinkiCalendarDate | null;
  holiday: boolean;
  shiftedFrom: ValentinkiCalendarDate | null;
  off: boolean;
};

/** Сетка месяца: шесть недель по семь дней, неделя с понедельника. */
export function valentinkiMonthWeeks(
  year: number,
  month: number,
  sixDayWeek: boolean,
): ValentinkiCalendarCell[][] {
  const weeks: ValentinkiCalendarCell[][] = Array.from({ length: 6 }, () =>
    Array.from({ length: 7 }, () => ({ day: null, date: null, holiday: false, shiftedFrom: null, off: false })),
  );
  const first = new Date(year, month - 1, 1);
  const startCol = (first.getDay() + 6) % 7;
  const days = valentinkiDaysInMonth(year, month);
  for (let d = 1; d <= days; d += 1) {
    const idx = startCol + d - 1;
    const row = Math.floor(idx / 7);
    const col = idx % 7;
    weeks[row]![col] = {
      day: d,
      date: { year, month, day: d },
      holiday: valentinkiIsHoliday(month, d),
      shiftedFrom: valentinkiShiftedFrom(year, month, d),
      off: valentinkiIsOffDay(year, month, d, sixDayWeek),
    };
  }
  return weeks;
}

/** Соседний месяц и его подпись для кнопки листания: «Январь 2027». */
export function valentinkiNeighborMonth(
  year: number,
  month: number,
  delta: number,
): { year: number; month: number; label: string } {
  let m = month + delta;
  let y = year;
  while (m < 1) {
    m += 12;
    y -= 1;
  }
  while (m > 12) {
    m -= 12;
    y += 1;
  }
  const name = valentinkiMonthName(m);
  return { year: y, month: m, label: y === year ? name : `${name} ${y}` };
}

/** Первый месяц периода годового вида (1..12). */
export function valentinkiFirstMonthOfPeriod(
  layout: ValentinkiCalendarLayout,
  period: number,
): number {
  if (layout === 'year') return 1;
  if (layout === 'half') return period * 6 + 1;
  return period * 3 + 1;
}

/** Сколько месяцев в периоде годового вида. */
export function valentinkiMonthsInPeriod(layout: ValentinkiCalendarLayout): number {
  if (layout === 'year') return 12;
  if (layout === 'half') return 6;
  return 3;
}

/** Подпись соседнего периода для кнопки листания (с годом). */
export function valentinkiPeriodLabel(
  year: number,
  layout: ValentinkiCalendarLayout,
  period: number,
  delta: number,
): string {
  const arrow = delta < 0 ? '‹ ' : '';
  const tail = delta > 0 ? ' ›' : '';
  if (layout === 'year') return `${arrow}${year + delta}${tail}`;
  if (layout === 'half') {
    let p = period + delta;
    let y = year;
    while (p < 0) {
      p += 2;
      y -= 1;
    }
    while (p > 1) {
      p -= 2;
      y += 1;
    }
    return `${arrow}${p === 0 ? 'I' : 'II'} полугодие ${y}${tail}`;
  }
  let q = period + delta;
  let yq = year;
  while (q < 0) {
    q += 4;
    yq -= 1;
  }
  while (q > 3) {
    q -= 4;
    yq += 1;
  }
  return `${arrow}${q + 1} квартал ${yq}${tail}`;
}

/** Месяцы периода годового вида (для раскладки и выгрузки). */
export function valentinkiPeriodMonths(
  year: number,
  layout: ValentinkiCalendarLayout,
  period: number,
): Array<{ year: number; month: number }> {
  const first = valentinkiFirstMonthOfPeriod(layout, period);
  const count = valentinkiMonthsInPeriod(layout);
  return Array.from({ length: count }, (_v, i) => ({ year, month: first + i }));
}

/** Текстовое описание текущего вида — для заголовка выгрузки и имени файла. */
export function valentinkiViewDescription(
  year: number,
  month: number,
  yearView: boolean,
  layout: ValentinkiCalendarLayout,
  period: number,
): string {
  if (!yearView) return `${valentinkiMonthName(month)} ${year}`;
  if (layout === 'year') return `${year} год`;
  if (layout === 'half') return `${year} год, ${period === 0 ? 'I' : 'II'} полугодие`;
  return `${year} год, ${period + 1} квартал`;
}
