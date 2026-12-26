import {
  VALENTINKI_WEEKDAYS_SHORT,
  valentinkiHolidayDescription,
  valentinkiHolidayTitle,
  valentinkiIsWeekendColumn,
  valentinkiMonthName,
  valentinkiMonthWeeks,
  valentinkiNeighborMonth,
  valentinkiPeriodLabel,
  valentinkiPeriodMonths,
  valentinkiShiftedFrom,
  valentinkiViewDescription,
  type ValentinkiCalendarCell,
  type ValentinkiCalendarLayout,
} from '@matricarmz/shared';

import './calendar.css';

/**
 * Окно производственного календаря «Валентинок» (заказ владельца 26.12.2026).
 *
 * Перенесено из `CalendarWindow.cs` программы «Валентинки»: месячный и годовой вид
 * (год / полугодие / квартал), праздники РФ с переносами, пятидневка/шестидневка,
 * подсказки о праздниках, печать и выгрузка Word/Excel. Правила дат и праздников —
 * в `shared/src/domain/valentinkiCalendar.ts`, чтобы виджет и календарь не разошлись.
 */

type CalendarState = {
  year: number;
  month: number;
  yearView: boolean;
  layout: ValentinkiCalendarLayout;
  period: number;
  sixDayWeek: boolean;
};

type CalendarBridge = {
  close: () => void;
  resize: (width: number, height: number) => void;
  print: () => void;
  saveFile: (payload: {
    defaultName: string;
    content: string;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => Promise<{ ok: true; canceled?: boolean; path?: string } | { ok: false; error: string }>;
};

declare global {
  interface Window {
    matricaValentinkiCalendar?: CalendarBridge;
  }
}

const rootElement = document.getElementById('calendar-root');
if (!rootElement) throw new Error('calendar-root не найден');
const root: HTMLElement = rootElement;
const bridge = window.matricaValentinkiCalendar;

const now = new Date();
const state: CalendarState = {
  year: now.getFullYear(),
  month: now.getMonth() + 1,
  yearView: false,
  layout: 'year',
  period: 0,
  sixDayWeek: false,
};

let statusText = '';
let lastSize = '';

function monthTitle(year: number, month: number): string {
  return `${valentinkiMonthName(month).toUpperCase()} ${year}`;
}

function yearViewTitle(): string {
  if (state.layout === 'half') {
    return `Календарь на ${state.year} год, ${state.period === 0 ? 'I' : 'II'} полугодие`;
  }
  if (state.layout === 'quarter') {
    return `Календарь на ${state.year} год, ${state.period + 1} квартал`;
  }
  return `Календарь на ${state.year} год`;
}

function cellClasses(cell: ValentinkiCalendarCell, year: number, month: number): string {
  const classes = ['cal-cell'];
  if (cell.holiday) classes.push('holiday');
  if (cell.off) classes.push('off');
  if (cell.day != null) {
    const weekday = new Date(year, month - 1, cell.day).getDay();
    if (cell.holiday) {
      classes.push(weekday === 0 || weekday === 6 ? 'holiday-weekend' : 'holiday-work');
    }
  }
  return classes.join(' ');
}

function dayCellHtml(cell: ValentinkiCalendarCell, year: number, month: number): string {
  if (cell.day == null) return '<div class="cal-cell cal-cell-empty"></div>';
  const date = `${year}-${String(month).padStart(2, '0')}-${String(cell.day).padStart(2, '0')}`;
  return `<div class="${cellClasses(cell, year, month)}" data-cal-day="1" data-date="${date}"><span class="cal-day-num">${cell.day}</span></div>`;
}

function weekdayRowHtml(sixDayWeek: boolean): string {
  return VALENTINKI_WEEKDAYS_SHORT.map((label, col) => {
    const off = valentinkiIsWeekendColumn(col, sixDayWeek);
    return `<div class="cal-dow${off ? ' cal-dow-off' : ''}">${label}</div>`;
  }).join('');
}

function monthGridHtml(year: number, month: number, sixDayWeek: boolean): string {
  const weeks = valentinkiMonthWeeks(year, month, sixDayWeek);
  return weeks.map((week) => week.map((cell) => dayCellHtml(cell, year, month)).join('')).join('');
}

function monthBlockHtml(year: number, month: number): string {
  return `
    <div class="cal-month-block" data-month="${month}">
      <div class="cal-month-name">${valentinkiMonthName(month)}</div>
      <div class="cal-mini-weekdays">${weekdayRowHtml(state.sixDayWeek)}</div>
      <div class="cal-mini-grid">${monthGridHtml(year, month, state.sixDayWeek)}</div>
    </div>
  `;
}

function layoutChipsHtml(): string {
  const layouts: Array<{ id: ValentinkiCalendarLayout; label: string }> = [
    { id: 'year', label: 'Год' },
    { id: 'half', label: 'Полгода' },
    { id: 'quarter', label: 'Квартал' },
  ];
  return layouts
    .map(
      (layout) =>
        `<button type="button" class="cal-chip${state.layout === layout.id ? ' cal-chip-on' : ''}" data-action="layout-${layout.id}">${layout.label}</button>`,
    )
    .join('');
}

function render(): void {
  const prevLabel = state.yearView
    ? valentinkiPeriodLabel(state.year, state.layout, state.period, -1)
    : `‹ ${valentinkiNeighborMonth(state.year, state.month, -1).label}`;
  const nextLabel = state.yearView
    ? valentinkiPeriodLabel(state.year, state.layout, state.period, 1)
    : `${valentinkiNeighborMonth(state.year, state.month, 1).label} ›`;
  const title = state.yearView ? yearViewTitle() : `Открыть годовой календарь на ${state.year}`;
  const subtitle = state.yearView ? layoutChipsHtml() : monthTitle(state.year, state.month);
  const body = state.yearView
    ? `<div class="cal-year" style="--cols:${state.layout === 'quarter' ? 1 : 4}">
        ${valentinkiPeriodMonths(state.year, state.layout, state.period)
          .map((m) => monthBlockHtml(m.year, m.month))
          .join('')}
      </div>`
    : `<div class="cal-month">
        <div class="cal-weekdays">${weekdayRowHtml(state.sixDayWeek)}</div>
        <div class="cal-grid">${monthGridHtml(state.year, state.month, state.sixDayWeek)}</div>
      </div>`;

  root.innerHTML = `
    <div class="cal-window">
      <div class="cal-top">
        <button type="button" class="cal-title" data-action="title">${title}</button>
        <button type="button" class="cal-close" data-action="close" aria-label="Закрыть календарь">✕</button>
      </div>
      <div class="cal-subhead">
        <button type="button" class="cal-nav" data-action="prev">${prevLabel}</button>
        <div class="cal-subtitle">${subtitle}</div>
        <button type="button" class="cal-nav" data-action="next">${nextLabel}</button>
      </div>
      <div class="cal-body">${body}</div>
      <div class="cal-footer">
        <div class="cal-footer-group">
          <button type="button" class="cal-chip${!state.sixDayWeek ? ' cal-chip-on' : ''}" data-action="five">5-дневка</button>
          <button type="button" class="cal-chip${state.sixDayWeek ? ' cal-chip-on' : ''}" data-action="six">6-дневка</button>
        </div>
        <div class="cal-footer-group">
          <button type="button" class="cal-chip" data-action="print">Печать</button>
          <button type="button" class="cal-chip" data-action="word">Word</button>
          <button type="button" class="cal-chip" data-action="excel">Excel</button>
        </div>
      </div>
      <div class="cal-status" hidden></div>
      <div class="cal-tooltip" hidden>
        <div class="cal-tooltip-title"></div>
        <div class="cal-tooltip-desc"></div>
      </div>
    </div>
  `;
  setStatus(statusText);
  resizeForView();
}

function resizeForView(): void {
  const availW = window.screen.availWidth || window.innerWidth;
  const availH = window.screen.availHeight || window.innerHeight;
  let width = Math.floor(Math.min(availW, availH) * 0.88);
  let height = width;
  if (state.yearView) {
    if (state.layout === 'half') {
      width = 1448;
      height = 560;
    } else if (state.layout === 'quarter') {
      width = 966;
      height = 760;
    } else {
      width = 1448;
      height = 760;
    }
    width = Math.min(width, availW);
    height = Math.min(height, availH);
  }
  const key = `${width}x${height}`;
  if (key === lastSize) return;
  lastSize = key;
  bridge?.resize(width, height);
}

function setStatus(text: string): void {
  statusText = text;
  const el = root.querySelector('.cal-status');
  if (el) {
    el.textContent = text;
    el.toggleAttribute('hidden', !text);
  }
}

function shiftMonth(delta: number): void {
  let month = state.month + delta;
  let year = state.year;
  while (month < 1) {
    month += 12;
    year -= 1;
  }
  while (month > 12) {
    month -= 12;
    year += 1;
  }
  state.month = month;
  state.year = year;
}

function stepPeriod(delta: number): void {
  if (state.layout === 'year') {
    state.year += delta;
  } else if (state.layout === 'half') {
    let p = state.period + delta;
    while (p < 0) {
      p += 2;
      state.year -= 1;
    }
    while (p > 1) {
      p -= 2;
      state.year += 1;
    }
    state.period = p;
  } else {
    let p = state.period + delta;
    while (p < 0) {
      p += 4;
      state.year -= 1;
    }
    while (p > 3) {
      p -= 4;
      state.year += 1;
    }
    state.period = p;
  }
}

function step(delta: number): void {
  if (state.yearView) stepPeriod(delta);
  else shiftMonth(delta);
  render();
}

function parseDate(value: string | undefined): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function tooltipFor(date: { year: number; month: number; day: number }): {
  title: string;
  desc: string;
  accent: 'holiday' | 'weekend';
} | null {
  const holidayTitle = valentinkiHolidayTitle(date.month, date.day);
  if (holidayTitle) {
    const weekday = new Date(date.year, date.month - 1, date.day).getDay();
    return {
      title: holidayTitle,
      desc: valentinkiHolidayDescription(date.month, date.day) ?? '',
      accent: weekday === 0 || weekday === 6 ? 'weekend' : 'holiday',
    };
  }
  const shifted = valentinkiShiftedFrom(date.year, date.month, date.day);
  if (shifted) {
    return {
      title: `Выходной: перенесено с ${shifted.day} ${valentinkiMonthName(shifted.month, true)}`,
      desc: valentinkiHolidayDescription(shifted.month, shifted.day) ?? '',
      accent: 'weekend',
    };
  }
  return null;
}

function hideTooltip(): void {
  const tip = root.querySelector<HTMLElement>('.cal-tooltip');
  if (tip) tip.hidden = true;
}

function showTooltip(cell: HTMLElement): void {
  const tip = root.querySelector<HTMLElement>('.cal-tooltip');
  if (!tip) return;
  const date = parseDate(cell.dataset.date);
  const content = date ? tooltipFor(date) : null;
  if (!date || !content) {
    tip.hidden = true;
    return;
  }
  const titleEl = tip.querySelector<HTMLElement>('.cal-tooltip-title');
  const descEl = tip.querySelector<HTMLElement>('.cal-tooltip-desc');
  if (titleEl) titleEl.textContent = content.title;
  if (descEl) descEl.textContent = content.desc;
  tip.classList.toggle('cal-tooltip-weekend', content.accent === 'weekend');
  tip.hidden = false;
  const cellRect = cell.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();
  const left = Math.min(
    Math.max(4, cellRect.left + cellRect.width / 2 - tipRect.width / 2),
    Math.max(4, window.innerWidth - tipRect.width - 4),
  );
  const top = Math.min(
    Math.max(4, cellRect.bottom + 6),
    Math.max(4, window.innerHeight - tipRect.height - 4),
  );
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function safeName(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    out += code < 32 || '<>:"/\\|?*'.includes(ch) ? '-' : ch;
  }
  return out;
}

function usedWeeks(year: number, month: number): ValentinkiCalendarCell[][] {
  return valentinkiMonthWeeks(year, month, state.sixDayWeek).filter((week) =>
    week.some((cell) => cell.day != null),
  );
}

function buildRows(): string[][] {
  if (!state.yearView) {
    const rows: string[][] = [['Неделя', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']];
    for (const [weekIdx, week] of usedWeeks(state.year, state.month).entries()) {
      const row = [`неделя ${weekIdx + 1}`, '', '', '', '', '', '', ''];
      for (const [col, cell] of week.entries()) {
        if (cell.day == null) continue;
        let label = String(cell.day);
        if (cell.holiday) {
          const title = valentinkiHolidayTitle(state.month, cell.day);
          label += title ? ` (${title})` : ' (праздник)';
        } else if (cell.shiftedFrom) {
          label += ' (перенос)';
        } else if (cell.off) {
          label += ' (выходной)';
        }
        row[col + 1] = label;
      }
      rows.push(row);
    }
    return rows;
  }

  const rows: string[][] = [];
  for (const { year, month } of valentinkiPeriodMonths(state.year, state.layout, state.period)) {
    rows.push([`${valentinkiMonthName(month)} ${year}`]);
    rows.push(['', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс']);
    for (const [weekIdx, week] of usedWeeks(year, month).entries()) {
      const row = [`неделя ${weekIdx + 1}`, '', '', '', '', '', '', ''];
      for (const [col, cell] of week.entries()) {
        if (cell.day == null) continue;
        let label = String(cell.day);
        if (cell.holiday) label += '*';
        else if (cell.shiftedFrom) label += '(п)';
        else if (cell.off) label += '(в)';
        row[col + 1] = label;
      }
      rows.push(row);
    }
    rows.push(['']);
  }
  return rows;
}

function buildCsv(): string {
  const lines: string[] = [];
  lines.push(`Календарь; ${valentinkiViewDescription(state.year, state.month, state.yearView, state.layout, state.period)}`);
  lines.push(`Режим недели; ${state.sixDayWeek ? 'шестидневка' : 'пятидневка'}`);
  lines.push('Праздники; 1-8 января, 23 февраля, 8 марта, 1 мая, 9 мая, 12 июня, 4 ноября');
  lines.push('Переносы; выходной с праздника на субботе/воскресенье переносится на понедельник');
  lines.push('');
  for (const row of buildRows()) {
    lines.push(row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(';'));
  }
  return lines.join('\r\n');
}

function rtfEscape(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\\' || ch === '{' || ch === '}') out += `\\${ch}`;
    else if (code < 128) out += ch;
    else out += `\\u${code > 32767 ? code - 65536 : code}?`;
  }
  return out;
}

function buildRtf(): string {
  let out = '{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Segoe UI;}}';
  out += `\\fs32\\b ${rtfEscape(valentinkiViewDescription(state.year, state.month, state.yearView, state.layout, state.period))}\\b0\\par`;
  out += `\\fs18 ${rtfEscape(state.sixDayWeek ? 'Режим: шестидневка' : 'Режим: пятидневка')}\\par\\par`;
  for (const row of buildRows()) {
    out += '\\fs18 ';
    row.forEach((cell, index) => {
      if (index > 0) out += '\\tab ';
      out += rtfEscape(cell);
    });
    out += '\\par';
  }
  out += '}';
  return out;
}

async function exportWord(): Promise<void> {
  const result = await bridge?.saveFile({
    defaultName: `Календарь ${safeName(valentinkiViewDescription(state.year, state.month, state.yearView, state.layout, state.period))}.rtf`,
    content: buildRtf(),
    filters: [{ name: 'Документ Word', extensions: ['rtf'] }],
  });
  if (!result) return;
  if (!result.ok) setStatus(`Ошибка выгрузки Word: ${result.error}`);
  else if (!result.canceled) setStatus(`Сохранено: ${result.path ?? ''}`);
}

async function exportExcel(): Promise<void> {
  const result = await bridge?.saveFile({
    defaultName: `Календарь ${safeName(valentinkiViewDescription(state.year, state.month, state.yearView, state.layout, state.period))}.csv`,
    content: `\uFEFF${buildCsv()}`,
    filters: [{ name: 'Книга Excel', extensions: ['csv'] }],
  });
  if (!result) return;
  if (!result.ok) setStatus(`Ошибка выгрузки Excel: ${result.error}`);
  else if (!result.canceled) setStatus(`Сохранено: ${result.path ?? ''}`);
}

function onClick(event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  if (!target) return;
  const actionEl = target.closest<HTMLElement>('[data-action]');
  if (actionEl) {
    const action = actionEl.dataset.action;
    if (action === 'close') {
      bridge?.close();
      return;
    }
    if (action === 'title') {
      if (state.yearView) {
        state.yearView = false;
      } else {
        state.yearView = true;
        if (state.layout === 'half') state.period = state.month <= 6 ? 0 : 1;
        if (state.layout === 'quarter') state.period = Math.floor((state.month - 1) / 3);
      }
      render();
      return;
    }
    if (action === 'prev') {
      step(-1);
      return;
    }
    if (action === 'next') {
      step(1);
      return;
    }
    if (action === 'five') {
      state.sixDayWeek = false;
      render();
      return;
    }
    if (action === 'six') {
      state.sixDayWeek = true;
      render();
      return;
    }
    if (action === 'print') {
      bridge?.print();
      return;
    }
    if (action === 'word') {
      void exportWord();
      return;
    }
    if (action === 'excel') {
      void exportExcel();
      return;
    }
    if (action === 'layout-year' || action === 'layout-half' || action === 'layout-quarter') {
      state.layout = action === 'layout-year' ? 'year' : action === 'layout-half' ? 'half' : 'quarter';
      state.period = 0;
      render();
      return;
    }
  }
  const monthBlock = target.closest<HTMLElement>('.cal-month-block');
  if (monthBlock && state.yearView) {
    const month = Number(monthBlock.dataset.month);
    if (month >= 1 && month <= 12) {
      state.month = month;
      state.yearView = false;
      render();
    }
  }
}

root.addEventListener('click', onClick);
root.addEventListener('mousemove', (event) => {
  const cell = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-cal-day]');
  if (cell) showTooltip(cell);
  else hideTooltip();
});
root.addEventListener('mouseleave', hideTooltip);

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    bridge?.close();
    return;
  }
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    step(-1);
    return;
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    step(1);
  }
});

render();
