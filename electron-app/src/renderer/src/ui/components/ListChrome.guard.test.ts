import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Обвязка списков после правок владельца 08.09.2026: тулбар в одну строку с меню переполнения,
// выбор колонок рядом плашек под шапкой списка (12.11.2026), однострочные заголовки и ширина
// колонок по данным.
// Всё это рвётся молча — вёрстка «работает», просто снова занимает две строки или снова
// растягивает колонку под длинную подпись.
// Перевод строки нормализуется: на рабочей копии с CRLF многострочные ожидания
// («блок правила CSS целиком») не совпадали ни при какой вёрстке, и сторож краснел
// от настройки Git, а не от кода.
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const TOOLBAR = src('./PageToolbar.tsx');
const CSS = src('../global.css');
const WIDTHS = src('../hooks/useAdaptiveListTables.ts');
const POPUP = src('./PopupLayer.tsx');
const KINDS = src('../utils/listColumnKinds.ts');
const ROW_NUMBER = src('./RowNumberCell.tsx');
const ROW_NUMBER_WIDTH = src('../utils/rowNumberWidth.ts');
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

// Разделы со списком, у которых печать и выгрузка есть, а хром списка — свой (не
// `PageToolbar`/`ListColumnHeaderCell`): «Остатки склада». Правила печати и выгрузки на
// них действуют те же, что на общих списках; правила общего хрома — нет (перевод раздела
// на общий хром — отдельная задача, а не побочный эффект выгрузки).
const CUSTOM_CHROME_LIST_PAGES = ['StockBalancesPage'].map((name) => [name, src(`../pages/${name}.tsx`)] as const);

describe('тулбар списка — влево и с переносом', () => {
  it('ряд прижат влево, а не поместившееся переносится, а не срезается', () => {
    // Владелец 24.11.2026 (промт КАРМАНА #118): «все управляющие кнопки нужно
    // прижать влево, и если они выходят за правый край — переносить их влево».
    expect(TOOLBAR).toContain("justifyContent: 'flex-start'");
    expect(TOOLBAR).toContain("flexWrap: 'wrap'");
    // Обрезки больше нет: перенесённая на вторую строку кнопка иначе срезалась бы
    // краем ряда и стала бы недоступна.
    expect(TOOLBAR).not.toContain("overflow: 'hidden'");
    expect(TOOLBAR).toContain('data-toolbar-overflow');
  });

  it('кнопка «⋯» стоит у левого края, а не прижата вправо', () => {
    // `marginLeft: 'auto'` прижимал «⋯» к правому краю — на планшете это и было
    // «кнопки уходят за край экрана».
    expect(TOOLBAR).not.toContain("marginLeft: 'auto'");
    expect(TOOLBAR).toContain('const MAX_ROWS = 2;');
  });

  it('правило переполнения с явным приоритетом: с конца ряда — в меню', () => {
    // Порядок ухода в меню задан явно (с конца ряда) и ограничен двумя строками:
    // выше тулбар съедал бы высоту списка и прятал таблицу под собой.
    expect(TOOLBAR).toContain('const budget = rowWidth * MAX_ROWS;');
    expect(TOOLBAR).toContain('for (let i = items.length - 1; i >= 0 && needed > budget; i -= 1) {');
    expect(TOOLBAR).toContain('if (!it || measured.pinned[it.key]) continue;');
  });

  it('ширины замеряются один раз на состав ряда', () => {
    // Повторный замер по спрятанным элементам дал бы нули и схлопнул ряд в одну кнопку.
    expect(TOOLBAR).toContain('const measuring = measured?.signature !== signature;');
    expect(TOOLBAR).toContain('useLayoutEffect(');
  });

  it('замер повторяется, когда вкладка оживает (иначе кнопки срезает краем окна)', () => {
    // Ряд, смонтированный в скрытой вкладке, отдаёт нулевые ширины — кэш не пишется. Пока
    // вкладка не открылась, лишнее уезжает за край и до него не добраться: на узком окне
    // кнопки просто пропадали. Ряд ожил — значит, меряем заново.
    expect(TOOLBAR).toContain('const measureItems = useCallback(');
    expect(TOOLBAR).toContain('measureRef.current();');
    expect(TOOLBAR).toContain('if (measuredRef.current?.signature === signature) return;');
    // Наблюдатель пересоздаётся вместе с замером: тот же ряд, то же правило.
    expect(TOOLBAR).toContain('const observer = new ResizeObserver(');
  });

  it('ширина окна входит в подпись замера — кэш не врёт после переезда окна', () => {
    // Ряд пересобирается при переезде окна: без ширины окна в подписи кэш остался бы
    // от старого размера (план #119, п.17). Поле поиска с промтом КАРМАНА #881 от
    // ширины окна больше не зависит, но сам ряд — зависит.
    expect(TOOLBAR).toContain('@${rowWidth}');
    // Уехавший в меню элемент в DOM не лежит: прежнюю мерку сохраняем, иначе он
    // считался бы бесплатным и ряд схлопнул бы в одну кнопку.
    expect(TOOLBAR).toContain('widths[it.key] = live > 0 ? live : prev;');
  });

  it('закреплённое в меню не уезжает', () => {
    expect(TOOLBAR).toContain('export function ToolbarPin');
    // Признак «не убирать» читается из РАЗМЕТКИ: сравнение по типу компонента ломается на
    // горячей перезагрузке, и тогда в меню уезжает даже поиск.
    expect(TOOLBAR).toContain('if (!it || measured.pinned[it.key]) continue;');
    expect(TOOLBAR).toContain('data-toolbar-pin');
  });

  it('уехавший элемент рисуется ровно в одном месте', () => {
    // Иначе диалог печати, живущий внутри кнопки, оказался бы на экране в двух копиях.
    expect(TOOLBAR).toContain('.filter((it) => !hiddenKeys.has(it.key))');
  });

  it('все списки с тулбаром переведены на общий ряд', () => {
    for (const [name, page] of PAGES) {
      expect(page, `${name}: тулбар не на PageToolbar`).toContain('<PageToolbar');
    }
  });
});

// Панель кнопок над списком (владелец 13.11.2026, промты КАРМАНА #9 и #13): длинные подписи
// сокращены, поле поиска раздвигается при фокусе и сжимается обратно. Ломается молча: панель
// «работает», просто поле осталось узким, а кнопка с длинным текстом отжала соседей.
const SEARCH_FIELD = src('./ToolbarSearchField.tsx');
const TOGGLE = src('./SearchModeToggle.tsx');
/** Список, который тоже панель над списком, но в общий перечень выше не входит. */
const REPAIR_FUND_PAGE = src('../pages/RepairFundAuditPage.tsx');
const EXTRA_LIST_PAGES = [['RepairFundAuditPage', REPAIR_FUND_PAGE] as const];

/** Блок панели кнопок на странице — всё, что внутри `PageToolbar`. */
function toolbarOf(page: string): string {
  return page.slice(page.indexOf('<PageToolbar'), page.indexOf('</PageToolbar>'));
}

describe('панель кнопок: общее поле поиска и короткие подписи', () => {
  it('поле одно на все списки и при фокусе остаётся на месте слота (29.12.2026)', () => {
    expect(SEARCH_FIELD).toContain('export function ToolbarSearchField');
    expect(SEARCH_FIELD).toContain('data-toolbar-search');
    expect(SEARCH_FIELD).toContain('data-toolbar-search-expanded');
    // Всплытие, а не перестройка ряда: карточка уходит из потока (`position: fixed`),
    // пересчёт ширин по спрятанным элементам отдал бы нули и схлопнул ряд в одну кнопку
    // (см. комментарий в PageToolbar).
    expect(SEARCH_FIELD).toContain("position: 'fixed'");
    expect(SEARCH_FIELD).toContain("position: 'relative'");
    // Карточка — на месте слота: без «всплытия над рядом» и без прыжка к шапке.
    expect(SEARCH_FIELD).toContain('const EDGE = 8;');
    expect(SEARCH_FIELD).not.toContain('const FLOAT_GAP = 6;');
    expect(SEARCH_FIELD).not.toContain('const above = s.top - height - FLOAT_GAP;');
    expect(SEARCH_FIELD).toContain('top = clamp(s.top, EDGE, Math.max(EDGE, window.innerHeight - height - EDGE));');
  });

  it('всплывшее поле не перекрывает кнопки ряда — слот в ряду держит ширину', () => {
    // Ряд кнопок не прыгает: слот поля в ряду сохраняет ширину, а сама карточка
    // (с «Везде» и полем ввода) уходит из потока и встаёт на месте слота.
    expect(SEARCH_FIELD).toContain('data-toolbar-search-slot');
    expect(SEARCH_FIELD).toContain('width: collapsedWidth ?? undefined');
    expect(SEARCH_FIELD).toContain('left = clamp(s.left, EDGE, Math.max(EDGE, window.innerWidth - EDGE));');
    // Поле растёт по набранному тексту, но не шире потолка.
    expect(SEARCH_FIELD).toContain('const MAX_WIDTH = 480;');
    expect(SEARCH_FIELD).toContain('setTextWidth(');
  });

  it('поле можно перетащить и вернуть на место (10.12.2026)', () => {
    // Владелец 10.12.2026: «может быть, его куда-то… передвигать, наверное, можно было…
    // или просто в пустом месте где-то плавать».
    expect(SEARCH_FIELD).toContain('data-toolbar-search-grip');
    expect(SEARCH_FIELD).toContain('onPointerDown={onGripDown}');
    expect(SEARCH_FIELD).toContain('onPointerMove={onGripMove}');
    expect(SEARCH_FIELD).toContain('onPointerUp={onGripUp}');
    // Припаркованное место живёт до конца сессии.
    expect(SEARCH_FIELD).toContain("const PARK_KEY = 'mx:toolbar-search-park';");
  });

  it('ширина поля поиска — от содержимого, а не доля от ширины ряда (промт КАРМАНА #881)', () => {
    // Доля от ширины ряда была замкнутой петлёй: ширина поля → перенос ряда → ширина
    // ряда. Живой замер: при фокусе поле уходило из потока, пункт ряда схлопывался,
    // соседний элемент переносился на вторую строку — ряд прыгал (35 → 68 px).
    const rule = CSS.match(/\.mx-toolbar-search\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rule, 'правило поля поиска в стилях не найдено').not.toBe('');
    expect(rule, 'в поле вернулась доля от ширины ряда').not.toMatch(/width:\s*[^;}]*%/);
    expect(rule, 'у поля нет потолка').toMatch(/max-width:/);
    expect(rule, 'у поля нет пола').toMatch(/min-width:/);
    // Ширину задаёт содержимое (подсказка поля), а не доля ряда и не константа.
    expect(SEARCH_FIELD).toContain('className="mx-toolbar-search"');
    expect(SEARCH_FIELD).toContain('fitPlaceholder(');
    expect(SEARCH_FIELD).toContain('setCollapsedWidth(');
    // Единиц от окна (`vw`) в компоненте быть не должно.
    expect(SEARCH_FIELD).not.toMatch(/vw/);
  });

  it('поле держит ширину при фокусе — ряд не прыгает (промт КАРМАНА #881)', () => {
    // Развёрнутое поле уходит из потока, но слот в ряду сохраняет ширину: иначе пункт
    // ряда схлопывается и соседний элемент переносится на вторую строку.
    expect(SEARCH_FIELD).toContain('width: collapsedWidth ?? undefined');
    expect(SEARCH_FIELD).toContain("position: 'fixed'");
    expect(SEARCH_FIELD).toContain('onBlur={() => setExpanded(false)}');
    // Ширина поля не зависит от ширины окна: подпись замера её не знает.
    expect(SEARCH_FIELD).not.toContain('rowWidth');
    // Ширину задаёт набранный текст; окно участвует только в прижиме карточки к краям.
    expect(SEARCH_FIELD).toContain('const need = scopeWidth + modeWidth + textWidth + chromeWidth + GRIP_WIDTH;');
    expect(SEARCH_FIELD).toContain('window.innerWidth - width - EDGE');
  });

  it('кнопки «≈ Похожие» в общем ряду управляющих кнопок больше нет (10.12.2026)', () => {
    // Владелец 10.12.2026: кнопка «Похожие» наезжала на поле поиска — ряд выглядел
    // неопрятно. Кнопка убрана из общего ряда; функция (поиск по опечатке) осталась
    // в глобальном поиске (Ctrl+K), вернуть кнопку — одна строка на экран.
    for (const [name, page] of PAGES) {
      const toolbar = toolbarOf(page);
      if (!toolbar.includes('<PageToolbar')) continue;
      expect(toolbar, `${name}: кнопка «Похожие» вернулась в общий ряд`).not.toContain('<SearchModeToggle');
    }
    // Сама кнопка не удалена из программы: глобальный поиск и диалоги её используют.
    expect(TOGGLE).toContain('export function SearchModeToggle');
    expect(TOGGLE).toContain('data-search-similar');
  });

  it('ни один список не заводит своё поле поиска в тулбаре', () => {
    for (const [name, page] of [...PAGES, ...EXTRA_LIST_PAGES]) {
      const toolbar = toolbarOf(page);
      if (!toolbar.includes('placeholder="Поиск') && !toolbar.includes('searchPlaceholder')) continue;
      expect(toolbar, `${name}: в тулбаре своё поле вместо общего`).toContain('<ToolbarSearchField');
      // Прочие поля в тулбаре (дата, месяц) — можно; нельзя только голое поле поиска.
      expect(toolbar, `${name}: в тулбаре осталось голое поле поиска`).not.toMatch(/<Input[^>]*placeholder="Поиск/);
    }
  });

  it('длинные подписи сокращены, полная осталась в подсказке', () => {
    const engines = PAGES.find(([name]) => name === 'EnginesPage')![1];
    const toolbar = toolbarOf(engines);
    expect(toolbar).toContain('Бирки');
    expect(toolbar, 'длинная подпись «Бирки на двигатели» вернулась бы').not.toContain('Бирки на двигатели');
    expect(toolbar).toContain('Печать');
    expect(toolbar, 'длинная подпись «Печать списка» вернулась бы').not.toContain('Печать списка');
    // Подсказка по наведению остаётся полной — по ней оператор понимает, что печатает.
    expect(toolbar).toContain('title="Печать текущего списка');
  });

  it('кнопка печати помечена меткой — смоук ищет её по метке, а не по тексту', () => {
    // Подписи у списков разные («Печать списка», «Печать») и меняются; смоук обязан находить
    // кнопку по метке, иначе гейт падает от переименования, а не от поломки.
    for (const [name, page] of [...PAGES, ...EXTRA_LIST_PAGES]) {
      if (!page.includes('Печать текущего списка')) continue;
      expect(page, `${name}: кнопка печати без метки data-list-print`).toContain('data-list-print');
    }
  });

  it('список ревизии фонда стоит на общей панели', () => {
    // Свой flex-ряд переполнения не умеет: кнопки уезжали за правый край окна.
    expect(REPAIR_FUND_PAGE).toContain('<PageToolbar');
  });
});

describe('выбор колонок', () => {
  it('управление колонками живёт в шапках, а не отдельным рядом плашек', () => {
    // Владелец 12.11.2026: кнопка «Колонки списка» из панели убрана, колонками
    // управлял ряд плашек между фильтрами и шапкой списка.
    // Владелец 10.12.2026: «не нужно нам такого двойного показа этих колонок» —
    // ряд плашек убран, всё управление переехало в шапки колонок.
    const HEADER = src('./ListColumnHeader.tsx');
    expect(HEADER).toContain('export function ListColumnHeaderCell');
    for (const [name, page] of PAGES) {
      expect(page, `${name}: ряд плашек колонок вернулся бы`).not.toContain('<ListColumnChips');
      expect(page, `${name}: шапки не на общем компоненте`).toContain('<ListColumnHeaderCell');
      expect(page, `${name}: кнопка колонок вернулась бы в тулбар`).not.toContain('ColumnSettingsButton');
    }
  });

  it('статистика списка живёт В ПАНЕЛИ фильтров, а не отдельной строкой под ней (10.12.2026)', () => {
    // Владелец 10.12.2026: счётчик «Всего: N · Показано: M» переехал ВНУТРЬ панели
    // фильтров — в её ряд, после плашек и кнопки «Ещё». Отдельной строкой под панелью
    // список читался как три полосы.
    const FILTER = src('./FacetFilter.tsx');
    expect(FILTER, 'счётчика в панели нет').toContain('data-list-count');
    expect(FILTER, 'счётчик не берёт общий формат подписи').toContain(
      'listCountLabel(props.count.total, props.count.shown)',
    );
    for (const [name, page] of [...PAGES, ...EXTRA_LIST_PAGES]) {
      const panelAt = [page.indexOf('<FacetFilter'), page.indexOf('<EngineFacetFilter')].filter((i) => i >= 0)[0];
      if (panelAt === undefined) continue;
      expect(page, `${name}: счётчик не передан в панель фильтров`).toMatch(/count=\{\{\s*total:/);
      const countAt = page.indexOf('<ListCount');
      // Отдельной строки под панелью больше нет: счётчик живёт внутри панели.
      expect(countAt === -1 || countAt < panelAt, `${name}: счётчик остался отдельной строкой под панелью`).toBe(true);
    }
  });

  it('включённая колонка уходит и в список, и в печать', () => {
    // Печать и выгрузка берут по умолчанию ровно те колонки, что видны на экране.
    const PRINT_SELECTION = src('../utils/listColumnSelection.ts');
    expect(PRINT_SELECTION).toContain('config.visibleColumnIds.filter((id) => known.has(id))');
  });
});

describe('выпадающие панели остаются на экране', () => {
  it('меню тулбара и выбор колонок зажаты в границы окна', () => {
    // Владелец 09.09.2026: кнопка стоит у правого края, панель уезжала за экран, и выбрать
    // в ней было нечего. Зажим считается ПОСЛЕ отрисовки — ширина панели зависит от состава.
    // С 18.09.2026 зажим живёт в `useAnchoredPopup`: панели уехали порталом в body
    // (иначе их перекрывал интерфейс на планшете), и координаты считаются от кнопки.
    expect(POPUP).toContain('export function useAnchoredPopup');
    expect(POPUP).toContain('if (left + width > window.innerWidth - margin)');
    expect(POPUP, 'без запасного края панель прилипает к самой кромке').toContain('const margin = 8;');
    expect(TOOLBAR).toContain('useAnchoredPopup(menuOpen, menuAnchor');
    expect(TOOLBAR).toContain('...popup.style,');
  });

  it('панель, не влезающая вниз, открывается вверх (низкий экран планшета)', () => {
    expect(POPUP).toContain('const putAbove =');
  });
});

describe('шапка колонки — одна строка', () => {
  it('заголовок обрезается, а не переносится', () => {
    // Сравниваем блок целиком: подстрока «table.list-table th {» встречается и в планшетном
    // правиле, и срез по ней захватил бы чужие объявления.
    const NL = String.fromCharCode(10);
    expect(CSS).toContain(
      ['table.list-table th {', '  white-space: nowrap;', '  overflow: hidden;', '  text-overflow: ellipsis;', '}'].join(NL),
    );
    expect(CSS, 'перенос заголовков съедал по две строки высоты у каждого списка').not.toContain(
      `table.list-table th {${NL}  white-space: normal;`,
    );
  });

  it('ширину колонки задают данные строк, а не длина подписи', () => {
    expect(WIDTHS, 'подпись снова раздувала бы колонку').not.toContain('lengths.push(headerText.length);');
    expect(WIDTHS).toContain('headerCell.setAttribute(\'title\', headerText);');
  });

  it('полная подпись доступна по наведению у любой колонки', () => {
    // title у ЛЮБОГО вида колонки (значок data-emoji — рядом, подпись не трогает).
    expect(KINDS).toContain("const base = kind ? { 'data-col-kind': kind, title: label } : { title: label };");
  });
});

// Счётчик и нумерация (владелец 15.09.2026): над каждым списком «Всего: N · Показано: M»,
// слева колонка «№», собираемая при каждом построении. Оба ломаются молча — список
// «работает», просто снова не видно, сколько строк осталось после фильтра.
const VIRTUAL_TABLE = src('./VirtualTable.tsx');
const PRINT_DIALOG = src('./ListPrintDialog.tsx');
const PRINT_TABLE = src('../utils/listPrintTable.ts');
const COUNTED_PAGES = [
  ...PAGES,
  ...['EngineBrandsPage', 'ChangesPage', 'StockBalancesPage', 'EngineAssemblyBomPage'].map(
    (name) => [name, src(`../pages/${name}.tsx`)] as const,
  ),
];

describe('счётчик и нумерация строк', () => {
  it('у каждого списка счётчик «Всего · Показано» и колонка «№»', () => {
    for (const [name, page] of COUNTED_PAGES) {
      // Счётчик живёт либо отдельной строкой (<ListCount>), либо В ПАНЕЛИ фильтров
      // (владелец 10.12.2026) — но он есть у каждого списка.
      const hasPanel = page.includes('<FacetFilter') || page.includes('<EngineFacetFilter');
      const hasCounter = page.includes('<ListCount') || (hasPanel && /count=\{\{\s*total:/.test(page));
      expect(hasCounter, `${name}: нет счётчика «Всего · Показано»`).toBe(true);
      expect(page, `${name}: нет заголовка колонки №`).toContain('<RowNumberHeaderCell');
    }
  });

  it('виртуальные списки нумеруют строки через VirtualTable', () => {
    expect(VIRTUAL_TABLE).toContain('rowNumbers?: boolean | { offset?: number }');
    // Сквозная нумерация по умолчанию; `rowNumberOf` отдаёт свой номер или null (черновик,
    // заголовок группы) — ячейка «№» при этом остаётся, чтобы колонки не съезжали.
    expect(VIRTUAL_TABLE).toContain('<RowNumberCell n={rowNumberOf ? rowNumberOf(vi.index) : rowNumberOffset + vi.index + 1} />');
    // Спейсеры и пустое состояние обязаны накрыть и колонку «№», иначе шапка съезжает.
    expect(VIRTUAL_TABLE).toContain('baseColCount + 1');
    for (const [name, page] of COUNTED_PAGES) {
      if (!page.includes('<VirtualTable')) continue;
      // Список двигателей — исключение: нумерация стала ОБЫЧНОЙ колонкой (промт КАРМАНА
      // #164), её рисует страница, и отключить её можно как любую другую колонку.
      if (name === 'EnginesPage') continue;
      expect(page, `${name}: VirtualTable без rowNumbers`).toContain('rowNumbers');
    }
  });

  it('список двигателей рисует колонки-номера сам — они обычные колонки списка', () => {
    const engines = COUNTED_PAGES.find(([name]) => name === 'EnginesPage')?.[1] ?? '';
    expect(engines).toContain('renderNumberCells');
    expect(engines).toContain('<RowNumberCell');
    expect(engines).toContain('leadingColumns={1 + numberColumnCount}');
  });

  it('колонка «№» не исчезает, не меряется хуком ширин и раздвигается мышью', () => {
    expect(CSS).toContain("table.list-table td[data-col-kind='rownum']");
    expect(CSS).toContain('--ui-list-rownum-w');
    expect(CSS).toContain('display: table-cell !important');
    expect(WIDTHS).toContain("getAttribute('data-col-kind') === 'rownum'");
    expect(KINDS).toContain("'rownum'");
    expect(ROW_NUMBER).toContain('data-rownum-resize="true"');
    expect(ROW_NUMBER).toContain('readStoredRowNumberWidth');
    expect(ROW_NUMBER_WIDTH).toContain("ROW_NUMBER_WIDTH_STORAGE_KEY = 'matrica:list-rownum-width'");
  });

  it('старый счётчик двигателей, знавший только текстовый поиск, снят', () => {
    // Он показывал «M из N» лишь при непустом запросе; сужение фасетами выглядело как полный список.
    const engines = COUNTED_PAGES.find(([name]) => name === 'EnginesPage')![1];
    expect(engines).not.toContain('`${displayRows.length} из ${props.engines.length}`');
  });

  it('печать списка ведёт колонку «№» первой', () => {
    // Колонку-номер печатает общий сборщик печатной таблицы (`listPrintTable.ts`) — печать
    // из тулбара, печать из контекстного меню и выгрузка берут ОДИН код (промт КАРМАНА #164).
    // У колонок-номеров своя роль типографики (кегль и начертание) — помечает класс.
    expect(PRINT_TABLE).toContain('<th class="print-num" style="text-align:right">№</th>');
    expect(PRINT_TABLE).toContain('<td class="print-num" style="text-align:right">${item.number}</td>');
    expect(PRINT_DIALOG).toContain('buildListPrintTableHtml');
  });
});

// Sweep подтаблиц (владелец 15.09.2026: «вообще все таблицы»): карточки, диалоги, панели.
const SUBTABLE_PAGES = [
  'AdminPage', 'ContractDetailsPage', 'EngineBrandGroupsPage', 'MasterdataWorkshopsPage', 'NomenclatureDetailsPage',
  'RepairFundAuditPage', 'ReportPresetPage', 'ServicesByBrandPage', 'StockDocumentDetailsPage', 'StockInventoryPage',
  'SuperadminAuditPage', 'SupplyRequestDetailsPage', 'SupplyToolMovementsPage', 'ToolDetailsPage', 'ToolPropertiesPage',
  'WarehouseLocationsAdminPage', 'WarehouseLocationsPage', 'WorkOrderDetailsPage', 'WorkOrderTemplatesPage',
  'ServicePriceOrdersPage', 'TimesheetsPage', 'PpeNormsPage', 'PpeStockPage',
].map((name) => [name, src(`../pages/${name}.tsx`)] as const);
const SUBTABLE_COMPONENTS = [
  'AssemblyReturnDialog', 'DocumentHistoryPanel', 'EngineDismantlePreviewDialog', 'NomenclatureTemplateCompositionEditor',
  'RepairChecklistPanel', 'WorkOrderTemplateEditorDialog', 'WorkshopTemplateDialog', 'AttachmentsPanel',
].map((name) => [name, src(`./${name}.tsx`)] as const);

describe('счётчик и нумерация — подтаблицы карточек и диалогов', () => {
  it('каждая таблица карточки/диалога несёт ListCount и колонку «№»', () => {
    for (const [name, text] of [...SUBTABLE_PAGES, ...SUBTABLE_COMPONENTS]) {
      expect(text, `${name}: нет ListCount`).toContain('<ListCount');
      expect(text, `${name}: нет RowNumberHeaderCell`).toContain('<RowNumberHeaderCell');
      expect(text, `${name}: нет RowNumberCell в строках`).toContain('<RowNumberCell');
    }
  });

  it('старые самодельные «№» и счётчики «Показано … из» сняты', () => {
    // Самодельные `<th>№</th>` остались только в print-HTML строках (шаблонные литералы), не в JSX.
    for (const [name, text] of [...SUBTABLE_PAGES, ...SUBTABLE_COMPONENTS]) {
      const jsxOnly = text.replace(/`[\s\S]*?`/g, '');
      expect(jsxOnly, `${name}: самодельная колонка № в JSX`).not.toMatch(/<th[^>`]*>№<\/th>/);
    }
    expect(SUBTABLE_COMPONENTS.find(([n]) => n === 'AttachmentsPanel')![1]).not.toContain('Показано: {filteredList.length}');
    expect(SUBTABLE_PAGES.find(([n]) => n === 'ServicesByBrandPage')![1]).not.toContain('Услуг в списке:');
  });
});

const HANDLE = src('./ColumnResizeHandle.tsx');
const LAYOUT_STORE = src('../hooks/columnLayoutStore.ts');
const LAYOUT_HOOK = src('../hooks/useColumnLayout.ts');

// Ресайз колонок мышью (владелец 01.10.2026): тянуть за правый край шапки.
// Ручка одна на всех, ширины — в том же LWW-хранилище, что порядок и скрытые.
describe('ширина колонки тянется мышью', () => {
  it('ручка: drag пишет ширину, клик после drag не тогглит сортировку, двойной клик — авто', () => {
    expect(HANDLE).toContain('data-col-resize={props.columnId}');
    expect(HANDLE).toContain("cursor: 'col-resize'");
    expect(HANDLE).toContain('setPointerCapture');
    expect(HANDLE).toContain('commitWidths()');
    expect(HANDLE).toContain('props.layout.clearWidth(props.columnId)');
    expect(HANDLE).toContain('swallowNextClick');
  });

  it('ручка A1: тяга не вешает программу — дроссель и конец по всем путям', () => {
    // Живые ширины — не чаще кадра (шторм pointermove не громоздит рендеры).
    expect(HANDLE).toContain('requestAnimationFrame');
    expect(HANDLE).toContain('cancelAnimationFrame');
    // Чистая машина тяги: порог, идемпотентный finish, пусто после конца.
    expect(HANDLE).toContain('columnResizeDrag');
    expect(HANDLE).toContain('drag().finish()');
    // Конец тяги един на все пути: up, cancel, потеря capture, blur окна.
    expect(HANDLE).toContain('onPointerCancel=');
    expect(HANDLE).toContain('onLostPointerCapture=');
    expect(HANDLE).toContain("addEventListener('blur'");
    expect(HANDLE).toContain("removeEventListener('blur'");
    // Capture отпускается явно, взятие — под страховкой от бросающего pointer.
    expect(HANDLE).toContain('releasePointerCapture');
    expect(HANDLE).toContain('hasPointerCapture');
  });

  it('хранилище и хук несут ширины: нормализация, персист, сброс', () => {
    expect(LAYOUT_STORE).toContain('widths: normalizeColumnWidths(');
    expect(LAYOUT_STORE).toContain('widths: Record<string, number>');
    expect(LAYOUT_HOOK).toContain('widthOf');
    expect(LAYOUT_HOOK).toContain('setWidthLive');
    expect(LAYOUT_HOOK).toContain('commitWidths');
    expect(LAYOUT_HOOK).toContain('clearWidth');
  });

  it('все списки рисуют ручку и отдают ширины в таблицу', () => {
    // Ручку ресайза, якорь шапки и ширины теперь рисует общая шапка (владелец
    // 10.12.2026): страница зовёт общий компонент, а не собирает шапку сама.
    const HEADER = src('./ListColumnHeader.tsx');
    expect(HEADER).toContain('<ColumnResizeHandle columnId={props.columnId} layout={props.layout} />');
    expect(HEADER).toContain('manualThAnchor()');
    expect(HEADER).toContain('props.layout.widthOf(props.columnId)');
    for (const [name, text] of PAGES) {
      expect(text, `${name}: шапка не на общем компоненте`).toContain('<ListColumnHeaderCell');
      // Ширина прибивается <col> внутри таблицы: в automatic-раскладке min/max
      // на ячейках резина игнорирует (поймано смоуком: 339px рисовались как 512),
      // а fixed делит остаток поровну и уродует соседей — поэтому auto + colgroup.
      expect(text, `${name}: раскладка не передана в шапку`).toContain('layout={columnLayout}');
    }
  });
});

const PRINT_PREVIEW = src('../utils/printPreview.ts');
const PRINT_LAYOUT = src('../utils/listPrintLayout.ts');

// Печать списка (владелец 15.09.2026, план batch-pain-print-and-filters-2026-10): лист не
// обрезает колонки и не молчит об отборе. Контракт проверяем по исходникам — вёрсткой он не
// проверяется, а рвётся молча: список «печатается», просто снова уезжает за правый край.
describe('печать списка', () => {
  it('диалог печати считает раскладку сам, а не отдаёт её браузеру', () => {
    expect(PRINT_DIALOG).toContain('planListPrintLayout({');
    expect(PRINT_DIALOG).toContain('columns: columnSpecs,');
    expect(PRINT_DIALOG).toContain('<colgroup>');
    expect(PRINT_DIALOG).toContain('table-layout: fixed');
    // Обрезанным колонкам оператор назван поимённо, а не оставлен догадываться по листу.
    expect(PRINT_DIALOG).toContain('layout.clippedLabels');
    expect(PRINT_DIALOG).toContain('Не хватает места колонкам');
  });

  it('каждая страница со списком называет отбор в шапке печати', () => {
    for (const [name, text] of [...PAGES, ...CUSTOM_CHROME_LIST_PAGES]) {
      expect(text, `${name}: нет диалога печати`).toContain('<ListPrintDialog');
      expect(text, `${name}: шапка листа не узнает, что отобрано`).toContain('filtersSummary={');
      expect(text, `${name}: отбор собран руками вместо общего описания`).toContain('describeFacetSelection');
    }
  });

  it('окно предпросмотра печатает лист той ориентации, что выбрал оператор', () => {
    expect(PRINT_PREVIEW).toContain('@page { size: A4 ');
    expect(PRINT_PREVIEW).toContain('orientationSwitch');
    expect(PRINT_PREVIEW).toContain('fontSizeSwitch');
    expect(PRINT_PREVIEW).toContain('renderPrintHeader');
  });

  it('переключатели в окне предпросмотра пересчитывают раскладку, а не только CSS', () => {
    // Ширины колонок живут в `<colgroup>` внутри разметки: без пересборки разделов и разметки
    // альбомный лист остался бы с колонками книжного, а крупный кегль — с прежними ширинами.
    expect(PRINT_PREVIEW).toContain("typeof opts.extraCss === 'function'");
    expect(PRINT_PREVIEW).toContain("typeof opts.sections === 'function'");
    expect(PRINT_PREVIEW).toContain("typeof opts.printHeader === 'function'");
    expect(PRINT_PREVIEW).toContain('resolvePlan');
    // CSS листа считается ИЗ ПЛАНА для текущего состояния окна (второй аргумент —
    // типографика разделов из шаблона; план остаётся первым аргументом).
    expect(PRINT_DIALOG).toContain('extraCss: (state) => listPrintCss(planFor(state)');
    expect(PRINT_DIALOG).toContain('sectionCssFor(state)');
    expect(PRINT_DIALOG).toContain('sections: (state) => [');
    expect(PRINT_DIALOG).toContain('orientation: state.orientation,');
  });

  it('кегль остаётся «авто», пока оператор не тронул переключатель', () => {
    // Иначе на книжном листе остались бы колонки от альбомных 12 pt и обрезались бы все —
    // при том что раскладка для того же листа сама подобрала бы 10 pt.
    expect(PRINT_DIALOG).toContain('...(state.fontSizePinned ? { fontSizePt: state.fontSizePt } : {})');
    expect(PRINT_DIALOG).toContain('plan: (state) => {');
    expect(PRINT_PREVIEW).toContain('fontSizePinned = true');
  });

  it('планировщик держит печатную ширину, колонку «№» и ступени кегля', () => {
    expect(PRINT_LAYOUT).toContain('printableWidthMm');
    expect(PRINT_LAYOUT).toContain('ROW_NUMBER_COLUMN_MM');
    expect(PRINT_LAYOUT).toContain('PRINT_FONT_STEPS');
    // Ширина колонки считается по начертанию роли: шапка жирная, значение — нет; без
    // поправки слово шапки вылезало из своей колонки. Множитель — общий контракт.
    expect(PRINT_LAYOUT).toContain('PRINT_FONT_WEIGHT_WIDTH_FACTOR');
    // Шапка столбцов переносится (это разрешено явно), значение в строке — нет.
    expect(PRINT_DIALOG).toContain('table.list-print th {');
    expect(PRINT_DIALOG).toContain('white-space: normal; overflow-wrap: anywhere;');
    expect(PRINT_DIALOG).toContain('table.list-print td {');
    expect(PRINT_DIALOG).toContain('white-space: nowrap;');
  });

  it('типографика печати — общая настройка программы, роли разные', () => {
    // Промт КАРМАНА #271: кегль и начертание по ролям (шапка, шапки столбцов, строки,
    // колонка «№», подвал) — и одна настройка на все печатные формы.
    expect(PRINT_DIALOG).toContain('typography');
    expect(PRINT_PREVIEW).toContain('printTypographyCss');
    expect(PRINT_PREVIEW).toContain('.print-sheet');
    // Обрезанные значения называются вслух, а не молча уезжают за край.
    expect(PRINT_DIALOG).toContain('plan.truncatedLabels');
  });
});

const EXPORT_BUTTONS = src('./ListExportButtons.tsx');

// Выгрузка списка в Word и Excel (владелец 19.10.2026, план batch-pain-print-and-filters-2026-10):
// файл собирается из ТОГО ЖЕ модельного слоя, что печать, — колонки, строки и отбор одни и те же,
// иначе Excel расходится с листом, который владелец только что настроил. Проверяем по исходникам:
// разъехавшиеся пропсы видно только глазами, а в списке выгрузка «работает» — просто не с теми
// колонками, и обнаружится это у оператора в файле.
describe('выгрузка списка в Word и Excel', () => {
  it('кнопки стоят на всех списках, где есть печать', () => {
    for (const [name, text] of [...PAGES, ...CUSTOM_CHROME_LIST_PAGES]) {
      expect(text, `${name}: нет кнопок выгрузки`).toContain('<ListExportButtons');
    }
  });

  it('печать и выгрузка помнят один и тот же набор колонок', () => {
    for (const [name, text] of [...PAGES, ...CUSTOM_CHROME_LIST_PAGES]) {
      const keys = [...text.matchAll(/storageKey=(\{[^}]*\}?"[^"]*"|\{[^}]*\}|"[^"]*")/g)].map((m) => m[1]);
      expect(keys.length, `${name}: ключей памяти колонок не два`).toBe(2);
      expect(new Set(keys).size, `${name}: печать и выгрузка помнят колонки порознь`).toBe(1);
    }
  });

  it('строки, колонки и отбор выгрузка берёт те же, что печать', () => {
    for (const [name, text] of [...PAGES, ...CUSTOM_CHROME_LIST_PAGES]) {
      const exportBlock = text.slice(text.indexOf('<ListExportButtons'));
      const block = exportBlock.slice(0, exportBlock.indexOf('/>') + 2);
      expect(block, `${name}: колонки выгрузки собраны мимо модельного слоя печати`).toMatch(
        /columns=\{(?:printColumns|buildListPrintColumns\(columns\))\}/,
      );
      expect(block, `${name}: выгрузка не знает, какие строки выгружать`).toContain('rows={');
      expect(block, `${name}: выгрузка игнорирует выделение, а печать его уважает`).toContain('selectedRows={');
      expect(block, `${name}: колонки на экране у выгрузки свои`).toContain('visibleColumnIds=');
      expect(block, `${name}: выгрузка не называет отбор`).toContain('filtersSummary={describeFacetSelection');
    }
  });

  it('на страницах отчётов выгрузка под тем же правом, что печать', () => {
    for (const [name, text] of PAGES) {
      if (!name.startsWith('reports/')) continue;
      expect(text, `${name}: выгрузка отчёта без права reports.export`).toContain('enabled={props.canExport}');
    }
  });

  it('кнопки не показываются там, где выгрузка не работает', () => {
    expect(EXPORT_BUTTONS).toContain('isAndroidPlatform()');
    expect(EXPORT_BUTTONS).toContain('props.enabled === false');
  });

  it('файл собирает main, а рендерер отдаёт только спецификацию', () => {
    // Сборщики (exceljs, docx) живут в main: их место у файловой системы, а не в окне.
    // С выводом 05.12.2026 файл собирает ПЕЧАТНАЯ ФОРМА (окно печати) — она одна на печать,
    // Excel и Word, и берёт тот же план, что и лист.
    expect(PRINT_DIALOG).toContain('window.matrica.exports.list');
    // Спецификацию собирает окно печати: кнопки выгрузки его только поднимают. Второй
    // сборщик спеки разъехался бы с листом — это ровно то, что было сначала.
    expect(PRINT_DIALOG).toContain('buildListExportSpec');
    expect(EXPORT_BUTTONS).not.toContain('buildListExportSpec');
  });

  it('перед выгрузкой показывается печатная форма — состав колонок и блоков', () => {
    // Владелец 05.12.2026: «перед любым выводом нужно показывать печатную форму с
    // галочками, чтобы отключить лишний столбец».
    expect(EXPORT_BUTTONS).toContain('<ListPrintDialog');
    expect(PRINT_DIALOG).toContain('data-print-block="title"');
    expect(PRINT_DIALOG).toContain('data-print-block="legend"');
    expect(PRINT_DIALOG).toContain('data-print-block="total"');
  });

  it('о большом файле спрашивают до сборки', () => {
    expect(PRINT_DIALOG).toContain('BIG_EXPORT_ROWS');
    expect(PRINT_DIALOG).toContain('Всё равно');
  });

  it('почта идёт через ту же печатную форму', () => {
    // Владелец 05.12.2026: «перед любым выводом». Почта — тоже вывод: сначала состав
    // и блоки, потом окно письма.
    expect(EXPORT_BUTTONS).toContain("start('mail')");
    expect(EXPORT_BUTTONS).toContain('onMail={');
    expect(PRINT_DIALOG).toContain('Отправить почтой');
  });

  it('результат можно оценить ДО вывода: предпросмотр доступен для любой цели', () => {
    // «…чтобы это правки вносить, оценить, как это будет выглядеть в итоге». Файл
    // собирается из того же плана, что и лист, — предпросмотр показывает ровно то,
    // что уйдёт в Excel или Word.
    expect(PRINT_DIALOG).toContain('data-print-preview="1"');
    expect(PRINT_DIALOG).toContain('openPreview');
  });

  it('снятая галочка убирает блок и из файла, а не только с листа', () => {
    // Галочка «Название» обязана убирать название и в Excel, и в Word — иначе окно
    // обещает одно, а файл делает другое.
    expect(PRINT_DIALOG).toContain("title: blocks.title ? props.title : ''");
  });

  it('легенда печатается под таблицей, а не над ней', () => {
    // Владелец 05.12.2026: легенда длинная и сверху съедала ровно то место, ради
    // которого список печатают.
    expect(PRINT_DIALOG).toContain("id: 'legend'");
    expect(PRINT_DIALOG.indexOf("id: 'legend'")).toBeGreaterThan(PRINT_DIALOG.indexOf("id: 'list'"));
  });

  it('сетка списка чёрная — правка в списке, а не в общем CSS печати', () => {
    // Владелец 05.12.2026: «линии, таблицы нужно сделать чёрными, чтобы их было видно».
    expect(PRINT_DIALOG).toContain('border-color: #000000');
    // Общий CSS печати — для всех форм программы (карточки, бланки): его не трогаем.
    expect(PRINT_PREVIEW).not.toContain('border-color: #000000');
  });
});

const MISMATCH = src('../utils/printColumnMismatch.ts');

// Печать и выгрузка помнят СВОЙ набор колонок, и он разъезжается с тем, что на экране
// (владелец 12.11.2026): «надо тут вопрос задавать оператору о том, что просмотр и шаблон
// печати расходятся в наличии столбцов, и предлагать включить или отключить их, показать
// разницу». Молчаливый файл читают как «вот что в списке» — и это ловушка.
describe('печать спрашивает оператора, когда колонки разошлись', () => {
  it('разница считается отдельным модулем (у него есть свои тесты)', () => {
    expect(MISMATCH).toContain('export function printColumnMismatch');
    expect(MISMATCH).toContain('export function printColumnIdsWithMissing');
    expect(MISMATCH).toContain('export function printColumnIdsWithoutExtra');
  });

  it('в диалоге печати — вопрос с разницей и двумя кнопками', () => {
    expect(PRINT_DIALOG).toContain('data-print-column-mismatch');
    expect(PRINT_DIALOG).toContain('Включить недостающие');
    expect(PRINT_DIALOG).toContain('Отключить лишние');
    expect(PRINT_DIALOG, 'разница показывается словами').toContain('В списке, но не в печати');
    expect(PRINT_DIALOG, 'разница показывается словами').toContain('В печати, но не в списке');
  });

  it('вопрос задаёт печатная форма — она одна на печать, на файл и на почту', () => {
    // С выводом 05.12.2026 перед ЛЮБЫМ выводом показывается печатная форма — значит,
    // и вопрос о разнице колонок задаёт она, а не кнопки выгрузки.
    expect(PRINT_DIALOG).toContain('data-print-column-mismatch');
    expect(PRINT_DIALOG).toContain('data-print-column-mismatch-add');
    expect(PRINT_DIALOG).toContain('data-print-column-mismatch-drop');
    // Кнопки выгрузки по-прежнему помечают расхождение — оператор видит его на тулбаре.
    expect(EXPORT_BUTTONS).toContain("data-list-export-columns={mismatchVisible ? 'mismatch' : 'same'}");
  });

  it('выравнивание набора запоминается: печать и файл держат один и тот же список', () => {
    expect(PRINT_DIALOG).toContain('persistPrintColumnIds(props.storageKey, next, props.visibleColumnIds)');
    // Набор хранит печатная форма — одна на печать, на файл и на почту. Своего второго
    // хранилища в кнопках выгрузки нет: иначе печать и файл разъедутся по колонкам.
    expect(EXPORT_BUTTONS).not.toContain('persistPrintColumnIds(');
  });
});

// Мастер печати идёт по раскладке СПИСКА оператора (заказ владельца 10.12.2026:
// «что видит оператор на экране, то и должно выводиться» — на лист, в Word, в Excel,
// в буфер и почтой). Раньше порядок колонок печати брался из порядка ОБЪЯВЛЕНИЯ
// колонок в коде страницы, и перестановка мышью в списке не доезжала никуда.
describe('мастер печати помнит раскладку списка', () => {
  const PRINT_SELECTION = src('../utils/listColumnSelection.ts');

  it('порядок колонок печати — из раскладки списка, а не из порядка объявления', () => {
    expect(PRINT_DIALOG).toContain('const printColumnIds = columnIds.filter((id) => !templateDisabledColumns.includes(id));');
    expect(PRINT_DIALOG).toContain('.map((id) => props.columns.find((c) => c.id === id))');
    // Прежний способ — порядок объявления страницы — больше не используется.
    expect(PRINT_DIALOG).not.toContain('const fields = props.columns.filter((c) => columnIds.includes(c.id));');
  });

  it('состав печати — раскладка списка плюс сознательные отклонения оператора', () => {
    expect(PRINT_SELECTION).toContain('export function resolvePrintColumnIds');
    expect(PRINT_SELECTION).toContain('export function persistPrintColumnIds');
    // Снятое и включённое в мастере — отклонения от раскладки списка, а не свой набор.
    expect(PRINT_SELECTION).toContain('off: string[]');
    expect(PRINT_SELECTION).toContain('on: string[]');
  });

  it('сортировка и группировка запоминаются мастером и уходят в шаблон формы', () => {
    expect(PRINT_DIALOG).toContain('persistPrintListLayout(');
    expect(PRINT_DIALOG).toContain('listUiState?: {');
    expect(PRINT_DIALOG).toContain('...(listSort ? { sort: listSort } : {})');
    expect(PRINT_DIALOG).toContain('...(listGroupBy ? { groupBy: listGroupBy } : {})');
  });

  it('форма помнит снятые ею колонки, но не переставляют их', () => {
    // Форма может убрать колонку; порядок — это раскладка списка, и шаблон его не перебивает.
    expect(PRINT_DIALOG).toContain('printTemplateDisabledColumns');
  });

  it('страницы отдают мастеру сортировку и группировку списка', () => {
    for (const [name, page] of [...PAGES, ...CUSTOM_CHROME_LIST_PAGES]) {
      expect(page, `${name}: мастер печати не знает раскладки списка`).toContain('listUiState={');
    }
  });

  it('буфер обмена и печать из контекстного меню идут в порядке списка', () => {
    const engines = src('../pages/EnginesPage.tsx');
    expect(engines).toContain('.map((v) => byId.get(v.id))');
    expect(engines).not.toContain('printColumns.filter((c) => visibleColumns.some((v) => v.id === c.id))');
  });
});
