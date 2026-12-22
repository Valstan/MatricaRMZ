import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Управление колонками в шапках (владелец 10.12.2026, голосовое 11:49 и 14:33).
//
// Правило нитки: ряд плашек колонок убран, всё управление живёт в шапках:
// перетаскивание шапки меняет порядок, крестик прячет колонку, правая кнопка
// открывает меню ВСЕХ колонок с галочками (единственный способ вернуть скрытую).
// Шапка нарисована как ячейка Excel, ширина тянется за боковую границу, колонки
// справа поровну забирают/отдают место, а последняя колонка забирает остаток
// ширины — пустого места между колонками не остаётся.
//
// Всё это ломается молча: список «работает», просто колонки опять уезжают
// вправо, а скрытую колонку вернуть нечем.
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const HEADER = src('./ListColumnHeader.tsx');
const STATE = src('./listColumnHeaderState.ts');
const HANDLE = src('./ColumnResizeHandle.tsx');
const REDISTRIBUTION = src('../utils/columnWidthRedistribution.ts');
const METRICS = src('../utils/listColumnMetrics.ts');
const LAYOUT = src('../hooks/useColumnLayout.ts');
const STORE = src('../hooks/columnLayoutStore.ts');
const TOGGLE = src('./ColumnToggleButton.tsx');
const CSS = src('../global.css');

const PAGES = [
  'EnginesPage',
  'ContractsPage',
  'WorkOrdersPage',
  'CounterpartiesPage',
  'EmployeesPage',
  'StockDocumentsPage',
  'SupplyRequestsPage',
  'NomenclaturePage',
  'NomenclatureDirectoryPage',
  'WorkSheetsPage',
  'PpeCardsPage',
  'reports/EnginesReportPage',
  'reports/WorkSheetsReportPage',
].map((name) => [name, src(`../pages/${name}.tsx`)] as const);

describe('шапка колонки — единый экран управления колонками', () => {
  it('ряд плашек убран, шапки — на общем компоненте', () => {
    expect(HEADER).toContain('export function ListColumnHeaderCell');
    for (const [name, page] of PAGES) {
      expect(page, `${name}: ряд плашек колонок вернулся бы`).not.toContain('<ListColumnChips');
      expect(page, `${name}: шапки не на общем компоненте`).toContain('<ListColumnHeaderCell');
    }
  });

  it('перетаскивание шапки меняет порядок колонок', () => {
    // Владелец 22.12.2026: в реальном окне нативный HTML5-drag табличной ячейки не
    // поднимался — тянем шапку pointer-событиями (как ручку ширины), с pointer capture.
    expect(HEADER).toContain('onPointerDown');
    expect(HEADER).toContain('onPointerMove');
    expect(HEADER).toContain('onPointerUp');
    expect(HEADER).toContain('setPointerCapture');
    expect(HEADER).not.toContain('draggable');
    // Порядок меняет раскладка, а не компонент: состояние — в общем хранилище.
    expect(LAYOUT).toContain('moveColumnTo');
    expect(STATE).toContain('export function setHeaderDragState');
    expect(STATE).toContain('export function headerDropTarget');
  });

  it('с крестика и с ручки ширины колонку не перетаскивают', () => {
    // Владелец: «за перетаскивание НЕ считать клик по кнопке-крестику».
    expect(HEADER).toContain('[data-list-col-hide], [data-col-resize]');
    expect(TOGGLE).toContain('data-list-col-hide={props.colId}');
    expect(HANDLE).toContain('data-col-resize={props.columnId}');
  });

  it('крестик на шапке прячет колонку', () => {
    expect(HEADER).toContain('<ColumnToggleButton');
    expect(HEADER).toContain('onToggle={() => props.layout.setVisible(props.columnId, false)}');
    // Подсказка говорит, где колонка возвращается (ряда плашек больше нет).
    expect(TOGGLE).toContain('правой кнопкой по шапке');
  });

  it('правая кнопка по шапке открывает меню всех колонок с галочками', () => {
    expect(HEADER).toContain('onContextMenu');
    expect(HEADER).toContain('export function ColumnVisibilityMenu');
    expect(HEADER).toContain('type="checkbox"');
    // Меню показывает ВСЕ колонки списка, включая скрытые: иначе скрытую колонку
    // не вернуть — это единственный путь возврата.
    expect(HEADER).toContain('props.columns.map');
    expect(HEADER).toContain('props.isVisible(column.id)');
    expect(HEADER).toContain('props.onToggle(column.id, !visible)');
  });

  it('сортировка по клику на шапку не сломана', () => {
    // Клик по шапке сортирует — значит, перетаскивание не должно съедать клик.
    expect(HEADER).toContain('onClick={props.onClick}');
    expect(HEADER).toContain('swallowNextClick');
    for (const [name, page] of PAGES) {
      expect(page, `${name}: у шапки нет обработчика сортировки`).toContain('onClick=');
    }
  });

  it('формат сохранённой компоновки прежний — мастер печати её видит', () => {
    // Хранилище раскладки не трогаем: тот же набор полей едет и в профиль, и в
    // мастер печати (nimt печати читает ту же раскладку оператора).
    expect(STORE).toContain('order: string[]');
    expect(STORE).toContain('hidden: string[]');
    expect(STORE).toContain('widths?: Record<string, number>');
    expect(STORE).toContain('export function hydrateColumnLayouts');
    expect(LAYOUT).toContain("writeColumnLayout(layoutId, next)");
  });
});

describe('шапка нарисована как ячейка Excel, ширина тянется границей', () => {
  it('у шапки видны границы ячейки', () => {
    expect(CSS).toContain('table.list-table th[data-list-col-header] {');
    expect(CSS).toContain('border: 1px solid color-mix(in srgb, currentColor 28%, transparent);');
  });

  it('последняя колонка забирает остаток ширины — пустоты между колонками нет', () => {
    // Владелец 10.12.2026, 14:33: «всё прижимать влево, ширину каждой колонки — по
    // вместимому содержимому; самый правый (последний) столбец забирает весь остаток
    // ширины… пустого места между колонками не остаётся».
    expect(CSS).toContain('table.list-table thead tr:last-child > th:last-child:not([data-manual-w]) {');
    expect(CSS).toContain('width: 100% !important;');
    // Пустой филлер-колонки в списках больше нет: остаток забирает последняя
    // реальная колонка. (Класс в стилях остался — на него завязаны правила плана
    // ширин соседней нитки.)
    expect(
      PAGES.map(([, text]) => text).join('\n'),
      'пустая филлер-колонка осталась в списках — остаток должен забирать последняя колонка',
    ).not.toContain('list-col-filler');
  });

  it('ширина колонки тянется за боковую границу шапки', () => {
    expect(HANDLE).toContain('data-col-resize={props.columnId}');
    expect(HANDLE).toContain('cursor: \'col-resize\'');
  });

  it('колонки справа поровну забирают и отдают место', () => {
    // Расчёт вынесен в чистую функцию и покрыт тестом — логику видно и можно проверить.
    expect(REDISTRIBUTION).toContain('export function planColumnResize');
    expect(REDISTRIBUTION).toContain('const share = -delta / right.length;');
    expect(REDISTRIBUTION).toContain('const take = Math.min(capacity, need / right.length);');
    // Ширины меряются по шапкам (они задают ширину колонки), окно — по прокрутке.
    expect(METRICS).toContain('export function measureListColumns');
    expect(METRICS).toContain('COLUMN_HEADER_ATTR');
    expect(HANDLE).toContain('planColumnResize({');
    expect(HANDLE).toContain('setWidthsLive');
  });
});
