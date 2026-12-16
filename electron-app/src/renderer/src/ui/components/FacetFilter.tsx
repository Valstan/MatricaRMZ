import React from 'react';

import {
  activeFacetCount,
  clearFacet,
  createEmptyFacetUsage,
  facetOptions,
  facetRangeOf,
  facetUsageBump,
  facetUsageScore,
  facetValueScore,
  facetValueUsageId,
  normalizeLookupCompact,
  rankByUsage,
  sanitizeFacetUsage,
  setFacetDateBound,
  setFacetDay,
  toggleFacetValue,
  type FacetDescriptor,
  type FacetOption,
  type FacetSelection,
  type FacetUsage,
} from '@matricarmz/shared';

import { Input } from './Input.js';
import { PopupLayer, useAnchoredPopup } from './PopupLayer.js';
import { setFacetPanelActiveCount, useFacetPanelState } from '../hooks/facetPanelStore.js';
import { usePanelLayout } from '../hooks/usePanelLayout.js';
import {
  PanelItemContextMenu,
  PanelMoveHandle,
  PanelSpoiler,
  panelItemArmedStyle,
  panelItemDropStyle,
  usePanelItemDrag,
  usePanelMoveMode,
} from './PanelItems.js';
import { emojiAttrs } from '../utils/labelEmoji.js';
import { FALLBACK_FACET_TONE, facetTones, type FacetTone } from '../utils/facetTone.js';
import { listCountLabel } from '../utils/listCount.js';

/** Значений больше — в меню ступени появляется поле «Найти…». */
const FACET_VALUE_SEARCH_THRESHOLD = 10;

/** Плашка не шире этого — длинное значение обрезается многоточием, полный текст — в подсказке. */
const FACET_CHIP_MAX_WIDTH = 200;

/**
 * Сколько ждать перед закрытием наведённого меню, когда курсор ушёл с плашки.
 *
 * Меню живёт в портале, и курсор идёт к нему через зазор: без этого ожидания меню
 * закрывалось бы, пока курсор до него не дошёл.
 */
const MENU_HOVER_GRACE_MS = 120;

/** Хранилище рейтинга ступеней: своё у каждого списка (`usageKey`). */
const FACET_USAGE_STORAGE_PREFIX = 'facetUsage:';

/**
 * Открытое меню ступени: по ячейке первого уровня или по плашке выбранного значения.
 * `anchor` — что именно открыто: `'cell'` (ячейка ступени) либо значение плашки.
 */
type FacetMenu = { facetId: string; anchor: 'cell' | string };

/** Плашка выбранного значения: значение + подпись (у «сейчас»-варианта подпись своя). */
type SelectedChip = { value: string; label: string };

/**
 * Плашка панели фильтров (промт КАРМАНА #281): ступень-владелец, значение и ключ
 * в раскладке. Плашки идут ПЛОСКИМ списком: порядок задаёт оператор, и плашка может
 * встать в любое место ряда, а не внутри «своей» ступени.
 */
type FacetChipSpec<Row> = {
  facet: FacetDescriptor<Row>;
  option: SelectedChip;
  /** Ключ раскладки: `ступень:значение`. */
  key: string;
  /** Плашка периода: снимает отбор по датам целиком. */
  isRange?: boolean;
};

/** Меню: выбранное значение — синее с белыми буквами, под курсором — серое. */
const MENU_SELECTED = 'hsl(221 83% 53%)';
const MENU_SELECTED_HOVER = 'hsl(221 83% 45%)';
const MENU_HOVER = 'rgba(127, 127, 127, 0.18)';

function readFacetUsage(usageKey: string | undefined): FacetUsage {
  if (!usageKey) return createEmptyFacetUsage();
  try {
    const raw = window.localStorage.getItem(FACET_USAGE_STORAGE_PREFIX + usageKey);
    return raw ? sanitizeFacetUsage(JSON.parse(raw)) : createEmptyFacetUsage();
  } catch {
    return createEmptyFacetUsage();
  }
}

/**
 * Ступенчатый фильтр списка — под панелью управляющих кнопок. Общий для двигателей и
 * контрактов: ступени приходят описанием, компонент о предметной области ничего не знает.
 *
 * **С 25.11.2026 (промт КАРМАНА #151) панель открывается и сворачивается кнопкой «Фильтры» в
 * верхней панели управляющих кнопок** (владелец: «кнопка „Фильтры“ в верхней панели, свёрнутая
 * панель исчезает совсем»). Свёрнутая панель исчезает с экрана ЦЕЛИКОМ: ни рамки, ни кнопки
 * «Сбросить фильтры», ни плашек выбранных значений. Признак отбора при этом остаётся на виду —
 * числом активных ступеней на кнопке «Фильтры» в тулбаре (иначе оператор не поймёт, почему
 * список короче).
 *
 * Открытая панель — **один ряд**: [сворачивание] [«Сбросить фильтры (N)»] [ступени отбора]
 * [плашки выбранных значений], с переносом на вторую строку, если в экран не влезает.
 *
 * Это СОЗНАТЕЛЬНЫЙ разворот двух прошлых решений владельца: 12.11.2026 («убери кнопку „Фильтры“
 * отовсюду, пусть панель фильтров будет всегда открыта») и 24.11.2026 (при сворачивании отбор
 * остаётся видимым, чтобы не было ловушки «почему тут не все?»).
 *
 * Раньше панель пряталась под кнопку в тулбаре (просьба владельца 08.09.2026: тулбар оброс
 * кнопками, и все отборы должны жить в одном месте).
 *
 * Вид панели (владелец 12.11.2026: «пусть это будут просто надписи на квадратных ячейках,
 * практически без полей»):
 *
 * - **Первый уровень** — ряд компактных ячеек: только надпись ступени, поля в пару пикселей,
 *   фон — бледный цвет своей ступени (`facetTone.ts`). Рамки нет: цвет и есть опознание.
 * - **Меню ступени** — выпадает ПОД ячейкой по наведению мыши (и по щелчку: на планшете
 *   наведения нет). Первая строка меню — «Сбросить фильтр»: снимает ЭТУ ступень. Сбросить
 *   всё — отдельная кнопка в начале ряда. Фон меню **непрозрачный** (владелец 12.11.2026:
 *   сквозь полупрозрачную выпадашку просвечивал список под ней).
 * - **Второй уровень** — выбранные значения стоят плашками ПОД своей ячейки, цветом той же
 *   ступени. Наведение на плашку открывает то же меню ступени — так набирают несколько
 *   значений, не возвращаясь к ячейке. **Щелчок по плашке снимает значение** (владелец
 *   12.11.2026: «наводишь мышку, хочешь отключить данный фильтр, а он не отключается, а только
 *   выпадашка меню выпала и в ней можно только его выбрать и отключить — это лишнее движение»).
 *
 * Числа рядом со значениями — сколько строк останется, и считаются они по строкам, прошедшим
 * ОСТАЛЬНЫЕ ступени. Отсюда следствие, ради которого всё и затевалось: выбор в одной ступени
 * сужает варианты в других, и порядок щелчков ни на что не влияет.
 *
 * Два свойства для узнаваемости (владелец 25.10.2026, «когда открыто много фильтров — каша»):
 * у каждой ступени свой цвет (`facetTone.ts`), и ряд кнопок отсортирован по рейтингу
 * использования (`facetUsage.ts`) — частые слева.
 *
 * Четвёртое (владелец 12.11.2026, после компактной переделки): спойлера «Ещё N» больше нет —
 * показываются ВСЕ ступени сразу. Рейтинг по-прежнему задаёт порядок, но ничего не прячет:
 * панель стала компактной, и стена из двух десятков кнопок больше не пугает.
 *
 * ⚠️ **Разворот 30.11.2026 (промт КАРМАНА #277): спойлер ВЕРНУЛСЯ** — но не «стена кнопок
 * обратно», а выборочно: лишние ступени (заезд, даты приёмки/отправки по рекламации,
 * начало и окончание ремонта, повторный заход) уходят ПОД СПОЙЛЕР, а основные остаются в
 * ряду. Раскрытие спойлера — ВНУТРИ уже открытой панели (панель и так сворачивается
 * кнопкой «Фильтры» в тулбаре), второго раскрытия подряд не получается. Выбранные
 * значения спрятанных ступеней видны СРАЗУ (плашки в ряду), а счётчик активных ступеней
 * на кнопке «Фильтры» считает и спрятанные — спрятать отбор молча нельзя.
 *
 * Пятое (владелец 12.11.2026): ширина плашек выбранных значений НЕ влияет на ширину
 * кнопки-родителя. Раньше колонка была `flex column` с `maxWidth`, и длинное название
 * выбранного значения раздвигало соседние кнопки — общий ряд «расползался в ширину».
 *
 * Шестое (владелец 12.11.2026): выпадашка непрозрачная, щелчок по плашке снимает значение.
 *
 * Седьмое (владелец 12.11.2026): плашки разных ступеней больше НЕ наезжают друг на друга.
 * Раньше каждая висела плавающим слоем под своей кнопкой, и широкая плашка наезжала на
 * соседнюю — «прочитать невозможно, что выбрано, и отключить невозможно».
 *
 * Восьмое (владелец 25.11.2026, промт КАРМАНА #151): плашки переехали В РЯД ПАНЕЛИ — рядом с
 * кнопкой сворачивания и «Сбросить фильтры», а не отдельной строкой под кнопками-ступенями.
 * Ряд один и переносится, если не влезает; замер и раскладка плашек по кнопкам-родителям
 * (`utils/facetChipLayout.ts`) больше не нужны — плашки идут обычным потоком.
 *
 * Девятое (владелец 30.11.2026, промт КАРМАНА #266): **все команды отбора — в одной строке.**
 * Раньше ряд делился надвое: «сворачивание» и «Сбросить фильтры» стояли одной строкой, а
 * ступени отбора — другой, ниже. Владелец: «▲ Сбросить фильтры / Вид контракта / Заказчик /
 * Марка в контракте / … — эти команды должны быть в одной строке, ну когда в ширину открытого
 * окна нек входит то переносится на вторую строку». Теперь ряд панели один: ступени стоят в
 * нём сразу за кнопкой сброса, плашки выбранных значений — в конце ряда. Перенос на вторую
 * строку случается ТОЛЬКО по нехватке ширины окна (`flexWrap: 'wrap'`), а не устройством панели.
 * Ни одна команда не убрана, не спрятана и не переименована: набор, названия, порядок и
 * поведение прежние — изменилась только раскладка.
 */

/**
 * Ячейка ступени: только надпись, поля в пару пикселей, фон — бледный цвет ступени.
 * Рамки нет (владелец 12.11.2026: «рамочка невнятная — надо, чтоб просто фон»).
 */
function facetCellStyle(tone: FacetTone, active: boolean): React.CSSProperties {
  return {
    padding: '2px 4px',
    borderRadius: 4,
    border: 'none',
    background: tone.tint,
    color: 'var(--text)',
    fontWeight: active ? 700 : 400,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    lineHeight: 1.25,
  };
}

/** Плашка выбранного значения: тот же цвет, что у ячейки ступени, и так же компактна. */
function facetChipStyle(tone: FacetTone, maxWidth: number): React.CSSProperties {
  return {
    padding: '1px 4px',
    borderRadius: 3,
    border: 'none',
    background: tone.tint,
    color: 'var(--text)',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    fontSize: 12,
    maxWidth,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    lineHeight: 1.25,
  };
}

export function FacetFilter<Row>(props: {
  facets: readonly FacetDescriptor<Row>[];
  rows: readonly Row[];
  selection: FacetSelection;
  /** Какие ступени ступени были открыты. Хранится снаружи: состояние списка роумится вместе с фильтром. */
  fields: string[];
  /** Ключ списка для рейтинга ступеней (`list:engines`, `report:engines:ui`, …) — своё у каждого ряда. */
  usageKey?: string;
  onChangeSelection: (next: FacetSelection) => void;
  onChangeFields: (next: string[]) => void;
  onReset: () => void;
  /**
   * Шапка ступени — что рисуется ВВЕРХУ меню ступени (переключатель режима, счётчик).
   *
   * ЗАЧЕМ. Владелец 05.12.2026: «нужно просто сделать вверху этого списка один большой
   * переключатель, сейчас на заводе» — переключатель режима живёт в шапке ступени, а не
   * в ряду управляющих кнопок. Виджет про предметную область ничего не знает: узел
   * даёт список, к какой ступени что показывать.
   */
  stepHeader?: (facetId: string) => React.ReactNode;
  /**
   * Как рисуется пометка «сейчас N» у значения: кнопкой (по умолчанию — выбор «сейчас
   * на этом этапе») или подписью.
   *
   * Подпись — там, где выбор «сейчас» делает переключатель всей ступени (список
   * двигателей, владелец 05.12.2026): кнопка у каждого этапа тогда лишняя, а счётчик
   * «сейчас» оператору по-прежнему нужен.
   */
  nowBadge?: 'button' | 'label';
  /**
   * Статистика списка — «Всего: N · Показано: M» (владелец 10.12.2026).
   *
   * Живёт ВНУТРИ панели, в её ряду: плашки, потом «Ещё», потом статистика. Отдельной
   * строкой ПОД панелью она стояла до 10.12.2026 — и список читался как три полосы.
   *
   * Источник данных: `total` — строк ВСЕГО (до поиска и отбора), `shown` — строк ПОСЛЕ
   * (поиск + ступени отбора). Значения приходят от списка: он знает и полный набор, и
   * отфильтрованный.
   */
  count?: { total?: number | null; shown: number; extra?: React.ReactNode };
  // Пропа `open` больше нет: раскрытость панели живёт в общем сторе (`facetPanelStore.ts`) —
  // там же, откуда её читает кнопка «Фильтры» в тулбаре.
  // Кнопки колонок здесь тоже нет (владелец 16.09.2026): она жила в панели с 08.09, но панель
  // сворачивалась, и «Колонки списка» пропадали вместе с ней. Настройка колонок вернулась
  // в тулбар — постоянно на виду.
}) {
  const activeCount = activeFacetCount(props.facets, props.selection);
  const chosen = new Set(props.fields);

  // ── Раскрытость панели (владелец 25.11.2026, промт КАРМАНА #151) ────────────────────────
  // Общий источник с подпиской: кнопка «Фильтры» в тулбаре и сама панель читают ОДНО
  // состояние. Своё состояние у каждой из них разошлось бы (кнопка переключила своё, панель
  // — своё), а `useListUiState` на внешние изменения не подписан.
  const panel = useFacetPanelState(props.usageKey);
  const expanded = panel.expanded;

  // Счётчик активных ступеней — на кнопке «Фильтры» в тулбаре: свёрнутая панель исчезает
  // с экрана целиком, и без числа оператор не поймёт, почему список короче.
  React.useEffect(() => {
    setFacetPanelActiveCount(props.usageKey, activeCount);
  }, [props.usageKey, activeCount]);

  // Цвет ступени — от её id, а не от места в ряду: фильтр узнаётся по цвету, даже когда
  // рейтинг переставил кнопки.
  const tones = React.useMemo(() => facetTones(props.facets.map((f) => f.id)), [props.facets]);

  // Рейтинг щелчков. Счёт — в ref: он меняет ПОРЯДОК кнопок, а порядок фиксируется на открытии
  // панели. Сдвинь кнопки в момент щелчка — и ряд перетасуется под курсором, оператор щёлкнет
  // не ту ступень (владелец: «при следующем открытии смотрится рейтинг»).
  const usageRef = React.useRef<FacetUsage>(createEmptyFacetUsage());
  const usageKeyRef = React.useRef<string | undefined>(undefined);
  if (usageKeyRef.current !== props.usageKey) {
    usageRef.current = readFacetUsage(props.usageKey);
    usageKeyRef.current = props.usageKey;
  }

  const idsRef = React.useRef<string[]>([]);
  idsRef.current = props.facets.map((f) => f.id);
  const idsSignature = idsRef.current.join('|');

  // Снимок счёта на момент появления панели. По нему считаются и порядок кнопок, и порядок
  // значений в меню: щелчок внутри панели счёт копит, но ряд под курсором не перетасовывается —
  // новый рейтинг оператор увидит, когда панель пересоберётся.
  const [rating, setRating] = React.useState<{ usage: FacetUsage; at: number }>(() => ({
    usage: usageRef.current,
    at: Date.now(),
  }));

  React.useEffect(() => {
    const at = Date.now();
    setRating({ usage: usageRef.current, at });
  }, [idsSignature]);

  /** Щелчок по ступени и по её значению копит счёт: у значения — свой ключ в той же карте. */
  function bumpFacet(facetId: string, value?: string) {
    const now = Date.now();
    usageRef.current = facetUsageBump(usageRef.current, facetId, now);
    if (value !== undefined) {
      usageRef.current = facetUsageBump(usageRef.current, facetValueUsageId(facetId, value), now);
    }
    if (!props.usageKey) return;
    try {
      window.localStorage.setItem(
        FACET_USAGE_STORAGE_PREFIX + props.usageKey,
        JSON.stringify(usageRef.current),
      );
    } catch {
      // Хранилище недоступно — рейтинг просто не переживёт перезапуск; фильтр работает.
    }
  }

  const pickedCount = (id: string): number => {
    const raw = props.selection[id];
    if (Array.isArray(raw)) return raw.length;
    return facetRangeOf(props.selection, id) == null ? 0 : 1;
  };

  // Поиск по значениям ступени (владелец 02.10.2026: 50 заказчиков глазами не
  // найти). Локально в меню, в отбор и роуминг не едет.
  const [valueQuery, setValueQuery] = React.useState<Record<string, string>>({});

  function matchValueOption(option: FacetOption, query: string): boolean {
    if (option.selected) return true;
    const q = normalizeLookupCompact(query);
    if (!q) return true;
    return normalizeLookupCompact(option.label).includes(q);
  }

  // Порядок ступеней в ряду — по рейтингу (частые слева).
  const rankedFields = React.useMemo(
    () => rankByUsage(props.facets, (facet) => facetUsageScore(rating.usage, facet.id, rating.at)),
    [props.facets, rating],
  );

  /**
   * Спойлер лишних ступеней (промт КАРМАНА #277).
   *
   * Владелец: «в принципе, это всё можно убрать, или, по крайней мере, скрыть под спойлер,
   * чтобы не мешало». Раскрытие спойлера — ВНУТРИ уже открытой панели: панель и так
   * сворачивается кнопкой «Фильтры» в тулбаре, и второго раскрытия подряд не получается.
   *
   * Выбранные значения спрятанных ступеней остаются видны СРАЗУ (плашки в ряду панели) —
   * иначе оператор не поймёт, почему список короче. Счётчик активных ступеней на кнопке
   * «Фильтры» считает и спрятанные: ступени остаются в наборе (`props.facets`), просто не
   * рисуются кнопкой в основном ряду.
   */
  const mainFields = React.useMemo(() => rankedFields.filter((f) => !f.secondary), [rankedFields]);
  const spoilerFields = React.useMemo(() => rankedFields.filter((f) => f.secondary), [rankedFields]);
  const [spoilerOpen, setSpoilerOpen] = React.useState(false);
  // Сколько спрятанных ступеней реально отбирает: помечаем кнопку спойлера, чтобы
  // «почему список короче» не искалось по всему экрану.
  const hiddenActiveCount = spoilerFields.filter((f) => {
    const raw = props.selection[f.id];
    if (Array.isArray(raw)) return raw.length > 0;
    return facetRangeOf(props.selection, f.id) != null;
  }).length;

  // Открытое меню: наведение открывает, щелчок «прикалывает» (на планшете наведения нет).
  // Приколотое меню главнее наведённого: пока оно не отпущено, наведение его не вытесняет.
  const [pinned, setPinned] = React.useState<FacetMenu | null>(null);
  const [hovered, setHovered] = React.useState<FacetMenu | null>(null);
  const openMenuTarget = pinned ?? hovered;
  const openFacetId = openMenuTarget?.facetId ?? null;

  /** Открытая ступень — описание ступени, к которой открыто меню. */
  const openFacet = React.useMemo(
    () => (openFacetId ? (props.facets.find((f) => f.id === openFacetId) ?? null) : null),
    [openFacetId, props.facets],
  );

  // ── Меню ступени живёт в портале — общий механизм клиента (`PopupLayer`) ────
  //
  // Раньше меню стояло ВНУТРИ плашки (`position: absolute`), и у края окна уезжало
  // вправо и вниз: нижние пункты («Отгрузка двигателя», «Выходной контроль»)
  // обрезались краем экрана (владелец 09.12.2026).
  //
  // Теперь координаты считает общий механизм — по ИЗМЕРЕННОМУ размеру меню, с
  // запасом от края окна: не хватило места справа — сдвиг влево; не хватило снизу —
  // переворот вверх (якорем становится низ меню); не хватило высоты — прокрутка
  // внутри меню, а не обрезка краем окна.
  //
  // Якорь меню — элемент, к которому оно привязано: кнопка ступени (`cell`) или
  // плашка выбранного значения. Элементы помнятся по ключу `ступень:якорь`.
  const anchorEls = React.useRef(new Map<string, HTMLElement>());
  const anchorRefs = React.useRef(new Map<string, (el: HTMLElement | null) => void>());
  const [menuAnchorEl, setMenuAnchorEl] = React.useState<HTMLElement | null>(null);
  // Ключ открытого меню — «последнее значение» (как `actionsRef` в общем модуле ряда):
  // обработчик ref должен знать, КАКОЙ якорь сейчас открыт, и обновить его, если
  // плашку перерисовали и DOM-узел сменился.
  const openKeyRef = React.useRef<string | null>(null);

  /** Стабильный обработчик ref для якоря: React зовёт его только при mount/unmount. */
  function anchorRefFor(key: string): (el: HTMLElement | null) => void {
    let cb = anchorRefs.current.get(key);
    if (!cb) {
      cb = (el: HTMLElement | null) => {
        if (el) anchorEls.current.set(key, el);
        else anchorEls.current.delete(key);
        // Перерисовали якорь открытого меню — меню должно мериться по новому узлу,
        // а не по отсоединённому старому.
        if (openKeyRef.current === key) setMenuAnchorEl(el);
      };
      anchorRefs.current.set(key, cb);
    }
    return cb;
  }

  const openMenuKey = openMenuTarget ? `${openMenuTarget.facetId}:${openMenuTarget.anchor}` : null;
  openKeyRef.current = openMenuKey;

  // Якорь подставляем, когда DOM уже готов: ref-обработчики к этому моменту
  // отработали, и меню меряется по СВОЕМУ размеру — без «прыжка» при открытии.
  React.useLayoutEffect(() => {
    setMenuAnchorEl(openMenuKey ? (anchorEls.current.get(openMenuKey) ?? null) : null);
  }, [openMenuKey]);

  const menuPopup = useAnchoredPopup(openMenuTarget != null, menuAnchorEl);

  // Таймер отложенного закрытия наведённого меню (курсор ушёл с плашки).
  const closeTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  // Щелчок мимо меню закрывает его. Внутри меню — не закрывает: иначе нельзя было бы выбрать
  // несколько значений подряд (выбор не закрывает меню, закрывает только щелчок снаружи).
  // Щелчок по ячейке или плашке — тоже не закрывает: их обработчик сам решает, открыть или
  // отпустить, иначе повторный щелчок по ячейке открывал бы меню заново вместо закрытия.
  React.useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest('[data-facet-menu]')) return;
      if (target.closest('[data-facet-field]')) return;
      if (target.closest('[data-facet-chip]')) return;
      setPinned(null);
      setHovered(null);
    };
    document.addEventListener('mousedown', onPointerDown, true);
    return () => document.removeEventListener('mousedown', onPointerDown, true);
  }, []);

  /** Наведение открывает меню. Приколотое меню наведением не вытесняется. */
  function openMenu(facetId: string, anchor: 'cell' | string) {
    setHovered((prev) => {
      if (prev && prev.facetId === facetId && prev.anchor === anchor) return prev;
      return { facetId, anchor };
    });
  }

  /**
   * Уход курсора закрывает наведённое меню: приколотое живёт до щелчка.
   *
   * Закрытие отложено на короткий срок: меню теперь в портале, и курсор идёт от
   * плашки к меню через зазор в несколько пикселей — мгновенное закрытие убивало бы
   * меню, пока курсор до него не дошёл. По истечении срока смотрим, где курсор:
   * над меню — оставляем открытым, иначе закрываем.
   */
  function closeMenuOnLeave() {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      if (menuPopup.node?.matches(':hover')) return;
      setHovered(null);
    }, MENU_HOVER_GRACE_MS);
  }

  /** Курсор над меню — отложенное закрытие отменяется. */
  function keepMenuOnEnter() {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  /** Щелчок прикалывает меню (повторный — отпускает). */
  function togglePin(facetId: string, anchor: 'cell' | string) {
    bumpFacet(facetId);
    setPinned((prev) => {
      if (prev && prev.facetId === facetId && prev.anchor === anchor) return null;
      return { facetId, anchor };
    });
  }

  /**
   * Щелчок по плашке выбранного значения — **снимает значение из отбора**
   * (владелец 12.11.2026: «сделай так, чтобы при нажатии на плашку фильтра он активировался и
   * деактивировался… наводишь мышку, хочешь отключить данный фильтр, а он не отключается, а
   * только выпадашка меню выпала и в ней можно только его выбрать и отключить — это лишнее
   * движение»).
   *
   * Раньше щелчок по плашке прикалывал меню, и снять значение можно было только заходом в
   * выпадашку — два лишних движения. Теперь один щелчок по плашке — и значения в отборе нет.
   * **Сама выпадашка не тронута**: по наведению она открывается как прежде.
   */
  function toggleChip(facetId: string, value: string) {
    bumpFacet(facetId, value);
    props.onChangeSelection(toggleFacetValue(props.selection, facetId, value));
    // Меню, привязанное к этой плашке, закрываем: плашка могла исчезнуть, а приколотое меню
    // осталось бы висеть на несуществующем элементе и блокировать меню других ступеней.
    setPinned((prev) => (prev && prev.facetId === facetId && prev.anchor === value ? null : prev));
    setHovered((prev) => (prev && prev.facetId === facetId && prev.anchor === value ? null : prev));
  }

  /**
   * Щелчок по плашке периода — **снимает отбор по датам**. У ступени-диапазона отбор и есть
   * период, поэтому снимается он целиком (значений у такой ступени нет).
   */
  function clearRangeChip(facetId: string) {
    bumpFacet(facetId);
    props.onChangeSelection(clearFacet(props.selection, facetId));
    setPinned((prev) => (prev && prev.facetId === facetId && prev.anchor === 'range' ? null : prev));
    setHovered((prev) => (prev && prev.facetId === facetId && prev.anchor === 'range' ? null : prev));
  }

  /** Сбросить ветку ступени: снимает её значения и убирает ступень из открытых. */
  function resetFacet(facetId: string) {
    props.onChangeSelection(clearFacet(props.selection, facetId));
    if (chosen.has(facetId)) props.onChangeFields(props.fields.filter((x) => x !== facetId));
    setValueQuery((prev) => {
      if (!(facetId in prev)) return prev;
      const next = { ...prev };
      delete next[facetId];
      return next;
    });
  }

  /** Ступень с выбором запоминается открытой — иначе её ячейка уехала бы в спойлер. */
  function rememberField(facetId: string) {
    if (chosen.has(facetId)) return;
    props.onChangeFields([...props.fields, facetId]);
  }

  /** Варианты открытой ступени — по рейтингу: частые выше (рейтинг значений общий со ступенями). */
  const menuOptions = React.useMemo(() => {
    if (!openFacetId) return [] as FacetOption[];
    const facet = props.facets.find((f) => f.id === openFacetId);
    if (!facet || facet.kind !== 'values') return [];
    return facetOptions(props.facets, props.rows, props.selection, openFacetId)
      .map((option, index) => ({
        option,
        index,
        score: facetValueScore(rating.usage, openFacetId, option.value, rating.at),
      }))
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((x) => x.option);
  }, [openFacetId, props.facets, props.rows, props.selection, rating]);

  /** Выбранные значения ступени — плашки в ряду панели (владелец 12.11.2026). */
  const selectedOptions = React.useMemo(() => {
    const out = new Map<string, SelectedChip[]>();
    for (const facet of props.facets) {
      if (facet.kind !== 'values') continue;
      const raw = props.selection[facet.id];
      if (!Array.isArray(raw) || raw.length === 0) continue;
      const options = facetOptions(props.facets, props.rows, props.selection, facet.id);
      const chips: SelectedChip[] = [];
      for (const option of options) {
        if (option.selected) chips.push({ value: option.value, label: option.label });
        // «Сейчас на этом этапе» — отдельное значение той же ступени: плашка своя, с
        // пометкой «сейчас». Видна сразу, даже когда ступень спрятана под спойлер.
        if (option.now?.selected) chips.push({ value: option.now.value, label: `${option.label} · сейчас` });
      }
      out.set(facet.id, chips);
    }
    return out;
  }, [props.facets, props.rows, props.selection]);

  /** Есть ли где-то выбранные значения — от этого зависит, рисовать ли строку плашек. */
  const hasAnyChips = React.useMemo(() => {
    for (const facet of props.facets) {
      if ((selectedOptions.get(facet.id) ?? []).length > 0) return true;
      if (facet.kind === 'dateRange' && facetRangeOf(props.selection, facet.id) != null) return true;
    }
    return false;
  }, [props.facets, props.selection, selectedOptions]);

  /**
   * Плашки панели — плоским списком (промт КАРМАНА #281). Ступень-владелец у плашки
   * остаётся (по ней цвет и меню), но порядок в ряду — операторский: плашка может
   * встать где угодно.
   */
  const chipSpecs = React.useMemo<FacetChipSpec<Row>[]>(() => {
    const out: FacetChipSpec<Row>[] = [];
    for (const facet of rankedFields) {
      for (const option of selectedOptions.get(facet.id) ?? []) {
        out.push({ facet, option, key: `${facet.id}:${option.value}` });
      }
      if (facet.kind === 'dateRange') {
        const range = facetRangeOf(props.selection, facet.id);
        if (range) {
          out.push({
            facet,
            option: {
              value: 'range',
              label:
                range.from && range.from === range.to ? range.from : `${range.from ?? '…'} — ${range.to ?? '…'}`,
            },
            key: `${facet.id}:range`,
            isRange: true,
          });
        }
      }
    }
    // Умолчание — по частоте САМИХ плашек (владелец 09.12.2026): «чем чаще фильтр
    // применяют, тем ближе он к левому краю». Рейтинг ступеней (rankedFields) — это
    // про кнопки фильтра; плашка же — это конкретный выбранный фильтр, и частым
    // должен быть именно он.
    //
    // Порядок с равным счётом сохраняется прежним (частотой ступеней) — иначе ряд
    // «прыгал» бы при каждом пересчёте рейтинга.
    //
    // РУЧНОЙ порядок (сохранённая раскладка) побеждает частотный: плашка, которую
    // оператор перетащил, остаётся на своём месте — иначе перетаскивание тут же
    // переставлялось бы обратно (см. orderedChips: сперва сохранённый порядок, потом
    // остальные — в порядке частотном).
    return out
      .map((spec, index) => ({
        spec,
        index,
        score: spec.isRange
          ? 0
          : facetValueScore(rating.usage, spec.facet.id, spec.option.value, rating.at),
      }))
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((x) => x.spec);
  }, [rankedFields, selectedOptions, props.selection, rating]);

  /**
   * Раскладка плашек: порядок + состав (что под спойлером). Ключ — по списку, у
   * которого плашки живут, поэтому у каждого списка своя раскладка.
   */
  const chipLayoutId = props.usageKey ? `facetchips:${props.usageKey}` : '';
  const chipLayout = usePanelLayout(chipLayoutId, chipSpecs.map((c) => c.key));
  const orderedChips = React.useMemo(() => {
    const byKey = new Map(chipSpecs.map((c) => [c.key, c]));
    const out: FacetChipSpec<Row>[] = [];
    for (const key of chipLayout.order) {
      const spec = byKey.get(key);
      if (spec) {
        out.push(spec);
        byKey.delete(key);
      }
    }
    for (const spec of chipSpecs) if (byKey.has(spec.key)) out.push(spec);
    return out;
  }, [chipSpecs, chipLayout.order]);

  /** Перетаскивание плашек, спойлер и правая кнопка — как у кнопок тулбара. */
  const chipDrag = usePanelItemDrag({
    onMoveTo: chipLayout.moveTo,
    onHide: chipLayout.hide,
    onShow: (id, targetId) => chipLayout.show(id, targetId),
    isHidden: (id) => chipLayout.hidden.includes(id),
    // Перенос начался — меню плашки закрываем (промт КАРМАНА #881). Меню живёт
    // ВНУТРИ перетаскиваемой плашки: пока оно открыто, оно уезжает вместе с ней
    // (картинка переноса) и накрывает цель броска — бросок не доходит, а оператор
    // видит «плашка не тянется». Обычная работа плашки (клик снимает значение,
    // меню открывается по наведению) от этого не меняется.
    onDragStart: () => {
      setPinned(null);
      setHovered(null);
    },
  });
  const chipMoveMode = usePanelMoveMode((id, direction) => chipLayout.shift(id, direction));
  const [chipMenu, setChipMenu] = React.useState<{ id: string; x: number; y: number } | null>(null);

  /**
   * Кнопка сворачивания панели (владелец 25.11.2026, промт КАРМАНА #151).
   *
   * Живёт в ряду панели и стоит В НЁМ ПЕРВОЙ: сперва сворачивание, потом «Сбросить фильтры»,
   * потом плашки выбранных значений. Знак — треугольник вверх: он означает «свернётся», а не
   * «развернётся» (владелец 25.11.2026: «давай треугольник этот сделаем… или, например,
   * стрелку вверх, чтобы было понятно, что если ты её нажмешь, то панель свернется»).
   *
   * Развернуть панель обратно — кнопка «Фильтры» в тулбаре: свёрнутая панель исчезает с экрана
   * целиком, и кнопки внутри неё больше нет.
   */
  function renderCollapseButton() {
    return (
      <button
        type="button"
        data-facet-collapse
        aria-expanded={expanded}
        onClick={() => panel.setExpanded(false)}
        title="Свернуть панель фильтров — освободит место под список"
        style={{
          padding: '2px 4px',
          borderRadius: 4,
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          color: 'var(--text)',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          lineHeight: 1.25,
        }}
      >
        ▲
      </button>
    );
  }

  /**
   * Кнопка «Сбросить фильтры» — вторая в ряду панели, сразу за сворачиванием (владелец
   * 25.11.2026: «сперва сворачивание, потом „Сбросить фильтры“, потом плашки»). Выход из
   * фильтра ищут в начале панели, а не в её хвосте, который на узком окне уезжает под перенос
   * ступеней. Снимает ВСЁ (владелец 12.11.2026); сброс одной ступени живёт в её меню.
   */
  function renderResetButton() {
    const idle = activeCount === 0 && props.fields.length === 0;
    return (
      <button
        type="button"
        data-facet-reset
        onClick={props.onReset}
        disabled={idle}
        title="Снять все ступени и вернуть полный список"
        style={{
          padding: '2px 4px',
          borderRadius: 4,
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          color: 'var(--text)',
          cursor: idle ? 'default' : 'pointer',
          whiteSpace: 'nowrap',
          lineHeight: 1.25,
        }}
      >
        Сбросить фильтры{activeCount > 0 ? ` (${activeCount})` : ''}
      </button>
    );
  }

  /** Меню ступени: сброс этой ветки, а дальше — варианты (или поля дат). */
  function renderFacetMenu(facet: FacetDescriptor<Row>, anchor: 'cell' | string) {
    if (!openMenuTarget || openMenuTarget.facetId !== facet.id || openMenuTarget.anchor !== anchor) return null;
    const tone = tones[facet.id] ?? FALLBACK_FACET_TONE;
    const fieldId = facet.id;
    const header = props.stepHeader?.(facet.id) ?? null;
    return (
      // Портал в `body` + координаты от общего механизма (`PopupLayer`): меню стоит в
      // системе окна, целиком в границах окна по всем четырём сторонам и не перекрывает
      // саму плашку (зазор от якоря — в расчёте места).
      <PopupLayer>
        <div
          ref={menuPopup.ref}
          data-facet-menu={facet.id}
          onMouseEnter={keepMenuOnEnter}
          style={{
            ...menuPopup.style,
            minWidth: 200,
            maxWidth: 320,
            // Потолок высоты приходит от механизма (по высоте окна) — лишнее прокручивается
            // внутри меню, а не обрезается краем экрана.
            overflowY: 'auto',
            padding: 2,
            border: '1px solid var(--border)',
            borderLeft: `3px solid ${tone.accent}`,
            borderRadius: 6,
            // Фон НЕПРОЗРАЧНЫЙ (владелец 12.11.2026: «прозрачность выпадающего меню фильтров
            // убери»): сквозь полупрозрачную выпадашку просвечивал список под ней. Цвет ступени
            // остаётся виден по полосе слева и по цвету выбранного значения.
            background: 'var(--surface)',
            boxShadow: '0 8px 20px rgba(15, 23, 42, 0.18)',
          }}
        >
        {/* Шапка ступени — переключатель режима (владелец 05.12.2026): он ВЫШЕ сброса, потому
            что режим меняет смысл самой ступени, а сброс — только значения. */}
        {header ? (
          <div data-facet-step-header={facet.id} style={{ padding: '2px 4px 6px' }}>
            {header}
          </div>
        ) : null}
        <button
          type="button"
          data-facet-menu-reset={facet.id}
          onClick={() => resetFacet(facet.id)}
          title="Снять отбор по этой ступени"
          onMouseEnter={(e) => {
            e.currentTarget.style.background = MENU_HOVER;
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = 'transparent';
          }}
          style={{
            display: 'block',
            width: '100%',
            textAlign: 'left',
            padding: '2px 4px',
            border: 'none',
            borderRadius: 3,
            background: 'transparent',
            color: 'var(--subtle)',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          }}
        >
          Сбросить фильтр
        </button>
        {renderMenuBody(facet, fieldId)}
        </div>
      </PopupLayer>
    );
  }

  /** Тело меню: у ступени-диапазона — поля дат, у ступени-значений — список вариантов. */
  function renderMenuBody(facet: FacetDescriptor<Row>, fieldId: string) {
    if (facet.kind === 'dateRange') {
      return renderDateMenu(facet, fieldId);
    }
    return renderValueMenu(facet, fieldId);
  }

  /** Поля дат ступени-диапазона: вариантов у неё нет — есть две границы. */
  function renderDateMenu(facet: FacetDescriptor<Row>, fieldId: string) {
    const range = facetRangeOf(props.selection, fieldId) ?? {};
    const sameDay = range.from && range.from === range.to ? range.from : '';
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '2px 4px' }}>
        <span className="ui-muted">день</span>
        <Input
          type="date"
          data-facet-day={fieldId}
          value={sameDay}
          onChange={(e) => {
            bumpFacet(fieldId);
            props.onChangeSelection(setFacetDay(props.selection, fieldId, e.target.value));
          }}
          title={`${facet.label}: ровно этот день`}
        />
        <span className="ui-muted">или период</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <div style={{ width: 132 }}>
            <Input
              type="date"
              data-facet-date={`${fieldId}:from`}
              value={range.from ?? ''}
              onChange={(e) => {
                bumpFacet(fieldId);
                props.onChangeSelection(setFacetDateBound(props.selection, fieldId, 'from', e.target.value));
              }}
              title={`${facet.label}: с`}
            />
          </div>
          <span className="ui-muted">—</span>
          <div style={{ width: 132 }}>
            <Input
              type="date"
              data-facet-date={`${fieldId}:to`}
              value={range.to ?? ''}
              onChange={(e) => {
                bumpFacet(fieldId);
                props.onChangeSelection(setFacetDateBound(props.selection, fieldId, 'to', e.target.value));
              }}
              title={`${facet.label}: по`}
            />
          </div>
        </div>
      </div>
    );
  }

  /** Варианты ступени в меню: все, что она предлагает (владелец 12.11.2026). */
  function renderValueMenu(facet: FacetDescriptor<Row>, fieldId: string) {
    const options = menuOptions;
    const query = valueQuery[fieldId] ?? '';
    const shown = options.filter((option) => matchValueOption(option, query));
    /**
     * Строка варианта: кнопка значения + ПОМЕТКА «сейчас» (сколько строк СЕЙЧАС на этом
     * этапе) + заметка (например «повторов 3»).
     *
     * Пометка «сейчас» — отдельная кнопка: она выбирает «СЕЙЧАС на этом этапе», а не
     * «проходил когда-то» (промт КАРМАНА #277). Значение у неё своё (`stageNow:<код>`),
     * но ряд остаётся один — этап не выводится вторым списком с другими цифрами.
     */
    const valueButton = (option: FacetOption) => (
      <div
        key={option.value}
        style={{ display: 'flex', alignItems: 'center', gap: 4, width: '100%' }}
      >
        <button
          type="button"
          data-facet-value={`${fieldId}:${option.value}`}
          onClick={() => {
            bumpFacet(fieldId, option.value);
            props.onChangeSelection(toggleFacetValue(props.selection, fieldId, option.value));
            rememberField(fieldId);
          }}
          title={option.selected ? 'Убрать значение из отбора' : 'Оставить только это (и другие выбранные)'}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = option.selected ? MENU_SELECTED_HOVER : MENU_HOVER;
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = option.selected ? MENU_SELECTED : 'transparent';
          }}
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flex: '1 1 auto',
            minWidth: 0,
            padding: '2px 4px',
            border: 'none',
            borderRadius: 3,
            textAlign: 'left',
            background: option.selected ? MENU_SELECTED : 'transparent',
            color: option.selected ? '#ffffff' : 'var(--text)',
            cursor: 'pointer',
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {option.label}
          </span>
          <span style={{ color: option.selected ? 'rgba(255, 255, 255, 0.75)' : 'var(--subtle)' }}>
            {option.count}
          </span>
        </button>
        {option.now && (option.now.count > 0 || option.now.selected) ? (
          props.nowBadge === 'label' ? (
            // ПОМЕТКА, а не кнопка: выбор «сейчас» делает переключатель всей ступени
            // (список двигателей, владелец 05.12.2026), и кнопка у каждого этапа лишняя.
            // Счётчик «сейчас» оператору по-прежнему нужен — он показывает, скольких ждёт.
            <span
              data-facet-now-label={`${fieldId}:${option.now.value}`}
              style={{
                flex: '0 0 auto',
                padding: '1px 4px',
                border: '1px solid var(--border)',
                borderRadius: 3,
                background: 'var(--surface)',
                color: 'var(--subtle)',
                whiteSpace: 'nowrap',
                fontSize: 11,
                lineHeight: 1.25,
              }}
            >
              сейчас {option.now.count}
            </span>
          ) : (
            <button
              type="button"
              data-facet-now={`${fieldId}:${option.now.value}`}
              onClick={() => {
                const nowValue = option.now?.value;
                if (!nowValue) return;
                bumpFacet(fieldId, nowValue);
                props.onChangeSelection(toggleFacetValue(props.selection, fieldId, nowValue));
                rememberField(fieldId);
              }}
              title={
                option.now.selected
                  ? 'Убрать «сейчас на этом этапе» из отбора'
                  : 'Оставить только тех, кто СЕЙЧАС на этом этапе'
              }
              style={{
                flex: '0 0 auto',
                padding: '1px 4px',
                border: '1px solid var(--border)',
                borderRadius: 3,
                background: option.now.selected ? MENU_SELECTED : 'var(--surface)',
                color: option.now.selected ? '#ffffff' : 'var(--subtle)',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                fontSize: 11,
                lineHeight: 1.25,
              }}
            >
              сейчас {option.now.count}
            </button>
          )
        ) : null}
        {option.note ? (
          <span
            className="ui-muted"
            data-facet-note={`${fieldId}:${option.value}`}
            style={{ flex: '0 0 auto', fontSize: 11, whiteSpace: 'nowrap' }}
          >
            {option.note}
          </span>
        ) : null}
      </div>
    );
    return (
      <>
        {options.length > FACET_VALUE_SEARCH_THRESHOLD ? (
          <div style={{ padding: '2px 4px' }}>
            <Input
              value={query}
              onChange={(e) => setValueQuery((prev) => ({ ...prev, [fieldId]: e.target.value }))}
              placeholder="Найти…"
              title={`Найти значение: ${facet.label}`}
              data-facet-value-search={fieldId}
            />
          </div>
        ) : null}
        {options.length === 0 ? (
          <span className="ui-muted" style={{ padding: '2px 4px' }}>
            нет значений при текущем отборе
          </span>
        ) : shown.length === 0 ? (
          <span className="ui-muted" style={{ padding: '2px 4px' }}>
            по запросу ничего нет
          </span>
        ) : (
          shown.map(valueButton)
        )}
      </>
    );
  }

  /**
   * Ячейка ступени — кнопка-родитель. Плашек выбранных значений здесь нет: они стоят
   * общим рядом ПОД рядом кнопок (см. `renderChipGroup`), чтобы плашки соседних ступеней
   * не наезжали друг на друга.
   */
  function renderFacetColumn(facet: FacetDescriptor<Row>) {
    const tone = tones[facet.id] ?? FALLBACK_FACET_TONE;
    const picked = pickedCount(facet.id);
    return (
      <div
        key={facet.id}
        data-facet-column={facet.id}
        style={{
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
          alignItems: 'flex-start',
        }}
      >
        <div
          ref={anchorRefFor(`${facet.id}:cell`)}
          style={{ position: 'relative' }}
          onMouseEnter={() => openMenu(facet.id, 'cell')}
          onMouseLeave={closeMenuOnLeave}
        >
          <button
            type="button"
            data-facet-field={facet.id}
            onClick={() => togglePin(facet.id, 'cell')}
            title={facet.modeBadge ? `Показать варианты фильтра (режим: ${facet.modeBadge})` : 'Показать варианты фильтра'}
            {...emojiAttrs(facet.label)}
            style={facetCellStyle(tone, picked > 0)}
          >
            {facet.label}
            {picked > 0 ? ` (${picked})` : ''}
            {/* Признак режима ступени — на самой кнопке: панель сворачивается за кнопку
                «Фильтры», а список при этом укорочен (владелец 05.12.2026). Поясняющей
                надписи под рядом кнопок быть не может (решение владельца 18.11.2026). */}
            {facet.modeBadge ? (
              <span
                data-facet-mode-badge={facet.id}
                style={{ color: 'var(--info)', fontWeight: 700, marginLeft: 4 }}
              >
                ●
              </span>
            ) : null}
          </button>
        </div>
      </div>
    );
  }

  /**
   * Кнопка спойлера лишних ступеней (промт КАРМАНА #277).
   *
   * Стоит в ряду панели — то есть ВНУТРИ уже открытой панели: второго раскрытия подряд
   * не получается (панель сворачивается кнопкой «Фильтры» в тулбаре). Показывает, сколько
   * спрятанных ступеней отбирает прямо сейчас, — иначе «почему список короче» искалось
   * бы вслепую.
   */
  function renderSpoilerButton() {
    if (spoilerFields.length === 0) return null;
    return (
      <button
        type="button"
        data-facet-spoiler
        aria-expanded={spoilerOpen}
        onClick={() => setSpoilerOpen((prev) => !prev)}
        title="Показать лишние ступени отбора"
        style={{
          padding: '2px 4px',
          borderRadius: 4,
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          color: hiddenActiveCount > 0 ? 'var(--text)' : 'var(--subtle)',
          fontWeight: hiddenActiveCount > 0 ? 700 : 400,
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          lineHeight: 1.25,
        }}
      >
        {spoilerOpen ? '▲ Скрыть лишние' : `Ещё ${spoilerFields.length}`}
        {hiddenActiveCount > 0 ? ` (${hiddenActiveCount})` : ''}
      </button>
    );
  }

  /**
   * Плашка панели: значение выбранного фильтра. Стоит в ряду панели, цветом своей ступени.
   *
   * Плашка переставляется мышью (промт КАРМАНА #281) и уходит под спойлер — тем же
   * приёмом, что и кнопки тулбара: перетаскиванием на кнопку-спойлер или правой кнопкой.
   */
  function renderChip(spec: FacetChipSpec<Row>) {
    const { facet, option, key } = spec;
    const tone = tones[facet.id] ?? FALLBACK_FACET_TONE;
    const armed = chipMoveMode.armedId === key;
    const dragProps = chipDrag.itemProps(key);
    // Плашка периода — снимает отбор по датам целиком (у ступени-диапазона отбор и есть период).
    const chipButton = spec.isRange ? (
      <button
        type="button"
        data-facet-chip={`${facet.id}:${option.value}`}
        onClick={() => clearRangeChip(facet.id)}
        title={`${facet.label}: ${option.label} — нажмите, чтобы снять период`}
        style={facetChipStyle(tone, FACET_CHIP_MAX_WIDTH)}
      >
        {option.label}
      </button>
    ) : (
      <button
        type="button"
        data-facet-chip={`${facet.id}:${option.value}`}
        onClick={() => toggleChip(facet.id, option.value)}
        title={`${option.label} — нажмите, чтобы снять значение из отбора`}
        style={facetChipStyle(tone, FACET_CHIP_MAX_WIDTH)}
      >
        {option.label}
      </button>
    );
    return (
      <div
        key={key}
        ref={anchorRefFor(key)}
        data-facet-chip-group={facet.id}
        data-panel-item={key}
        data-armed={armed ? '1' : undefined}
        style={{
          position: 'relative',
          ...panelItemArmedStyle(armed),
          ...panelItemDropStyle(chipDrag.dropTargetId === key),
          ...(chipDrag.dragId === key ? { opacity: 0.5 } : {}),
        }}
        onMouseEnter={() => openMenu(facet.id, option.value)}
        onMouseLeave={closeMenuOnLeave}
        {...dragProps}
        onContextMenu={(event) => {
          event.preventDefault();
          chipMoveMode.arm(key);
          setChipMenu({ id: key, x: event.clientX, y: event.clientY });
        }}
      >
        {chipButton}
        <PanelMoveHandle id={key} armed={armed} onArm={chipMoveMode.toggle} />
      </div>
    );
  }

  /**
   * Ряд плашек выбранных значений — часть ряда панели: [сворачивание] [«Сбросить фильтры (N)»]
   * [ступени отбора] [плашки] [«Ещё»] [статистика]. Плашки идут обычным потоком и переносятся,
   * если ряд не влезает в экран (владелец 30.11.2026, промт КАРМАНА #266 — ступени переехали в
   * этот же ряд).
   *
   * Порядок плашек — операторский (промт КАРМАНА #281): перетаскиванием или стрелками,
   * а ненужные уходят под спойлер (кнопка «Скрытые» рядом с плашками).
   */
  function renderChipRow() {
    const hiddenChips = orderedChips.filter((c) => chipLayout.hidden.includes(c.key));
    const visibleChips = orderedChips.filter((c) => !chipLayout.hidden.includes(c.key));
    // Ряд нужен и без плашек — ради статистики (владелец 10.12.2026: счётчик переехал в панель).
    if (!hasAnyChips && !props.count) return null;
    return (
      <div
        data-facet-chip-row
        onDragOver={(event) => {
          // Плашку, вытащенную из спойлера, можно отпустить и на пустом месте ряда —
          // тогда она вернётся на своё прежнее место.
          if (chipDrag.dragId && chipLayout.hidden.includes(chipDrag.dragId)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
          }
        }}
        onDrop={(event) => {
          const dragged = chipDrag.dragId;
          chipDrag.clear();
          if (!dragged || !chipLayout.hidden.includes(dragged)) return;
          event.preventDefault();
          chipLayout.show(dragged);
        }}
        style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', flex: '1 1 auto', minWidth: 0 }}
      >
        {visibleChips.map(renderChip)}
        {chipLayoutId ? (
          <PanelSpoiler
            items={hiddenChips.map((c) => ({ id: c.key, label: c.option.label, node: renderChip(c) }))}
            alwaysVisible
            count={hiddenChips.length}
            hot={chipDrag.overSpoiler}
            dragProps={chipDrag.spoilerProps()}
            itemDragProps={(id) => chipDrag.spoilerItemProps(id)}
            onRestore={(id) => chipLayout.show(id)}
            onItemContextMenu={(id, event) => {
              event.preventDefault();
              chipMoveMode.arm(id);
              setChipMenu({ id, x: event.clientX, y: event.clientY });
            }}
          />
        ) : null}
        {/* Статистика списка — В РЯДУ ПАНЕЛИ, после «Ещё» (владелец 10.12.2026). Отдельной
            строкой под панелью она стояла до этого — и список читался как три полосы.
            Счётчик прижат к правому краю ряда и не сжимается: плашки переносятся внутри
            своего ряда, а счётчик остаётся с ними в одной полосе. */}
        {props.count ? (
          <span
            data-list-count
            className="muted list-count"
            style={{
              fontSize: 12,
              whiteSpace: 'nowrap',
              marginLeft: 'auto',
              flex: '0 0 auto',
              alignSelf: 'center',
            }}
          >
            {listCountLabel(props.count.total, props.count.shown)}
            {props.count.extra ? (
              <span style={{ marginLeft: 10, color: 'var(--muted)' }}>{props.count.extra}</span>
            ) : null}
          </span>
        ) : null}
      </div>
    );
  }

  // Свёрнутая панель исчезает с экрана ЦЕЛИКОМ (владелец 25.11.2026): ни рамки, ни кнопки
  // «Сбросить фильтры», ни плашек выбранных значений — иначе панель занимала бы место под
  // себя, но ничего не говорила бы. Развернуть её — кнопка «Фильтры» в тулбаре.
  //
  // Все хуки выше по тексту уже вызваны (ранний выход стоит после них), а отбор живёт в
  // состоянии списка — сворачивание его не теряет.
  if (!expanded) return null;

  return (
    <div
      data-engine-facets
      style={{
        display: 'grid',
        gap: 6,
        padding: 6,
        border: '1px solid var(--border)',
        borderRadius: 8,
        background: 'var(--surface-2)',
      }}
    >
      {/* Ряд команд панели — ОДИН (владелец 30.11.2026, промт КАРМАНА #266):
          [сворачивание] [«Сбросить фильтры»] [все ступени отбора] [плашки выбранных
          значений]. Перенос на вторую строку — ТОЛЬКО по нехватке ширины окна: ни одна
          команда не убирается, не прячется и не теряет смысла. */}
      <div
        data-facet-panel-bar
        style={{ display: 'flex', alignItems: 'flex-start', gap: 4, flexWrap: 'wrap', minWidth: 0 }}
      >
        {/* Подписи у ряда нет: кнопка «Фильтры» в тулбаре уже сказала, что это фильтры, а сами
            кнопки названы столбцами (владелец 08.09.2026). Порядок ряда — владелец 25.11.2026:
            сперва сворачивание, потом «Сбросить фильтры»; 30.11.2026 (промт КАРМАНА #266) —
            сразу за ними ступени отбора, а плашки выбранных значений — в конце ряда. */}
        {renderCollapseButton()}
        {renderResetButton()}
        {/* Основные ступени — в ряд. Лишние (заезд, даты рекламации, начало/окончание
            ремонта, повторный заход) — под спойлером ВНУТРИ этой же панели: панель уже
            раскрыта кнопкой «Фильтры», второго раскрытия подряд не получается
            (промт КАРМАНА #277). Рейтинг по-прежнему задаёт порядок — частые слева. */}
        {mainFields.map(renderFacetColumn)}
        {renderSpoilerButton()}
        {spoilerOpen ? spoilerFields.map(renderFacetColumn) : null}
        {renderChipRow()}
      </div>
      {/* Меню ступени — в портале, поверх окна (общий механизм `PopupLayer`): координаты
          считаются по ИЗМЕРЕННОМУ размеру меню, поэтому оно целиком помещается в окно по
          всем четырём сторонам и не перекрывает саму плашку. */}
      {openFacet && openMenuTarget ? renderFacetMenu(openFacet, openMenuTarget.anchor) : null}
      {/* Правая кнопка мыши по плашке — те же действия, что и мышью (промт КАРМАНА #281). */}
      <PanelItemContextMenu
        state={
          chipMenu
            ? {
                id: chipMenu.id,
                label: chipMenu.id,
                x: chipMenu.x,
                y: chipMenu.y,
                hidden: chipLayout.hidden.includes(chipMenu.id),
              }
            : null
        }
        canMoveLeft={chipLayout.order.indexOf(chipMenu?.id ?? '') > 0}
        canMoveRight={
          chipLayout.order.indexOf(chipMenu?.id ?? '') >= 0 &&
          chipLayout.order.indexOf(chipMenu?.id ?? '') < chipLayout.order.length - 1
        }
        onMove={(id, direction) => chipLayout.shift(id, direction)}
        onHide={(id) => chipLayout.hide(id)}
        onShow={(id) => chipLayout.show(id)}
        onReset={chipLayout.reset}
        onClose={() => setChipMenu(null)}
      />
    </div>
  );
}
