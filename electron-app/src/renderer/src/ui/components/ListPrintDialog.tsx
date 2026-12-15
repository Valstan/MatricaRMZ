import React, { useEffect, useRef, useState } from 'react';

import {
  DEFAULT_LIST_NUMBER_COLUMNS,
  parsePrintTemplateLayout,
  printSectionTypographyCss,
  printTemplateDisabledColumns,
  resolvePrintTemplate,
  resolvePrintTypographySizes,
  type ListExportSpec,
  type PrintTemplateRow,
  type PrintTypography,
  type PrintTypographyPatch,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { PrintColumnWidthEditor, type PrintColumnWidthEditorColumn } from './PrintColumnWidthEditor.js';
import {
  persistPrintColumnIds,
  persistPrintListLayout,
  resolvePrintColumnIds,
  type PrintSortState,
} from '../utils/listColumnSelection.js';
import {
  hasPrintColumnMismatch,
  printColumnIdsWithMissing,
  printColumnIdsWithoutExtra,
  printColumnMismatch,
} from '../utils/printColumnMismatch.js';
import { planListPrintLayout, printableHeightMm, type PrintColumnSpec, type PrintLayoutPlan, type PrintOrientationChoice } from '../utils/listPrintLayout.js';
import {
  PRINT_GROUP_NUMBER_COLUMN_ID,
  PRINT_NUMBER_COLUMN_ID,
} from '../utils/printColumnWidths.js';
import {
  buildListPrintTableHtml,
  filterPrintItemsBySelection,
  flatRowsToPrintItems,
  limitPrintItems,
  type ListPrintItem,
  type ListPrintNumberColumns,
} from '../utils/listPrintTable.js';
import { buildListExportSpec } from '../utils/listExportSpec.js';
import { escapeHtml, formatMomentLabel, openPrintPreview, type PrintPreviewState } from '../utils/printPreview.js';
import { getPrintTypography, loadPrintTypography } from '../utils/printTypographySettings.js';

export type ListPrintColumn<T> = {
  id: string;
  label: string;
  /** Печатное представление ячейки. Печать берёт текст, а не разметку списка. */
  printValue: (row: T) => string;
};

/**
 * Куда ведёт подтверждение печатной формы.
 *
 * `print` — предпросмотр и печать; `xlsx` / `docx` — файл; `mail` — письмо с вложением.
 * Владелец 05.12.2026: перед ЛЮБЫМ выводом показывается печатная форма — состав колонок
 * и блоков, — чтобы оценить результат до того, как он уйдёт.
 */
export type ListPrintTarget = 'print' | 'xlsx' | 'docx' | 'mail';

/**
 * Блоки печатной формы: что выводить, а что не выводить (владелец 05.12.2026).
 *
 * `legend` — описание отбора («легенда»): она длинная, сверху съедала место, ради которого
 * список печатают, и потому стоит ПОД таблицей; галочка снимает её совсем.
 */
export type ListPrintBlocks = {
  /** Название списка — шапка документа. */
  title: boolean;
  /** Описание отбора (легенда) — под таблицей. */
  legend: boolean;
  /** Итоговая строка «Итого: N строк». */
  total: boolean;
};

/**
 * Строк на лист: считается по кеглю и ориентации, потому что от них зависит высота строки.
 * Число приблизительное и подписано таковым: браузер разложит по-своему, но порядок величины
 * («две страницы» против «шестидесяти») оно передаёт честно, а именно это и нужно оператору.
 * 24мм — шапка документа и строка итогов, которые уходят с первой страницы.
 */
function rowsPerPage(plan: PrintLayoutPlan): number {
  const rowMm = plan.fontSizePt * 0.3528 * 1.25 + 4.2;
  return Math.max(1, Math.floor((printableHeightMm(plan.orientation, plan.marginMm) - 24) / rowMm));
}

/** Больше этого — спрашиваем подтверждение: дальше начинается лоток бумаги, а не список. */
const PAGES_WARN_THRESHOLD = 10;

/**
 * Больше этого строк — спрашиваем подтверждение перед сборкой файла: список на десятки
 * тысяч строк уходит в main целиком, и на слабой машине это заметная пауза.
 */
const BIG_EXPORT_ROWS = 10_000;

/**
 * Сколько строк просматриваем, чтобы понять «сколько знаков в колонке». Список бывает в
 * тысячи строк, а решение «влезает ли колонка» от хвоста не зависит: длинные значения
 * встречаются в первых же записях, и запас по ширине это учитывает.
 */
const PRINT_SAMPLE_ROWS = 200;

const ORIENTATION_OPTIONS: Array<{ value: PrintOrientationChoice; label: string }> = [
  { value: 'auto', label: 'Авто' },
  { value: 'portrait', label: 'Книжная' },
  { value: 'landscape', label: 'Альбомная' },
];

function pluralPages(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'лист';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'листа';
  return 'листов';
}

/**
 * Разметка печатной таблицы: `table-layout: fixed` плюс ширины из `<colgroup>` делают результат
 * предсказуемым — сумма ширин равна печатной области, поэтому уезжать за правый край нечему.
 * Колонкам, которым места не хватило, режем содержимое многоточием: оператор предупреждён в
 * шапке, а наложение текста на соседнюю колонку хуже обрезки.
 */
function listPrintCss(plan: PrintLayoutPlan, sectionTypographyCss?: string): string {
  const clippedCss =
    plan.clippedLabels.length > 0 || plan.truncatedLabels.length > 0
      ? 'table.list-print td { overflow: hidden; text-overflow: ellipsis; }'
      : '';
  return `table.list-print { table-layout: fixed; width: ${plan.tableWidthMm}mm; }
    table.list-print th, table.list-print td { font-size: ${plan.fontSizePt}pt; }
    table.list-print th { font-size: ${plan.columnHeaderFontSizePt}pt; white-space: normal; overflow-wrap: anywhere; }
    table.list-print td { font-size: ${plan.fontSizePt}pt; white-space: nowrap; }
    table.list-print th.print-num, table.list-print td.print-num { font-size: ${plan.rowNumberFontSizePt}pt; }
    /* Сетка ЧЁРНАЯ (владелец 05.12.2026: «линии, таблицы нужно сделать чёрными, чтобы
       их было видно»): общий стиль печати даёт бледную рамку, на принтере она пропадала.
       Правка — здесь, а не в общем CSS: тот общий для всех форм программы. */
    table.list-print th, table.list-print td { border-color: #000000; }
    ${clippedCss}
    ${sectionTypographyCss ? sectionTypographyCss : ''}`;
}

/**
 * Печать текущего списка: состав колонок, объём и предупреждение об объёме.
 *
 * По умолчанию печатаются ровно те колонки, что видны на экране — оператор настроил список
 * под себя, и печать не должна приносить обратно то, что он убрал. Набор можно поправить
 * здесь же, и правка запоминается отдельно от экранной раскладки: «посмотреть» и
 * «распечатать» — разные задачи с разными наборами полей.
 */
export function ListPrintDialog<T>(props: {
  title: string;
  columns: ListPrintColumn<T>[];
  visibleColumnIds: string[];
  rows: T[];
  selectedRows: T[];
  storageKey: string;
  onClose: () => void;
  /**
   * Подпись группы строки — для списков с группировкой (отчёт «этапы на заводе»): строки
   * приходят уже в порядке групп, и перед первой строкой каждой новой группы печатается
   * строка-заголовок на всю ширину. Нумерация сквозная, заголовки её не сбивают.
   */
  rowGroupLabel?: (row: T) => string | null;
  /**
   * Строки отбора для шапки печати — человеческим языком (`describeFacetSelection`
   * плюс поиск/период страницы). Пустой список означает «отбора нет»: шапка тогда
   * честно молчит, а не пишет «Фильтры: нет».
   */
  filtersSummary?: string[];
  /**
   * Фон строки на бумаге — например, розовая пометка утильного двигателя
   * (`engineScrapRowBackgroundPrint`). Не задан — строка обычная.
   *
   * ЗАЧЕМ это в самом диалоге. Печатная модель списка не несла строковый фон: движок
   * печати собирает таблицу из колонок и строк, и места «эта строка — утиль» в ней не
   * было. Поэтому на бумаге утильный двигатель выглядел как обычный. Один пропс в
   * движке печати покрывает ВСЕ списки, а не каждый по отдельности.
   */
  rowBackground?: (row: T) => string | undefined;
  /**
   * Сгруппированный ряд печати (промт КАРМАНА #164): заголовки групп и строки в порядке
   * групп — как на экране. Задан — печатается он; не задан — список печатается плоским,
   * как раньше (отчёты, чей вид менять нельзя).
   */
  series?: readonly ListPrintItem<T>[];
  /**
   * Колонки-номера на листе: сквозная и групповая. Обе настраиваемые — как остальные
   * колонки: отключённая не печатается вовсе (в том числе в шапке).
   */
  numberColumns?: ListPrintNumberColumns;
  /**
   * Отобрана ли строка. По умолчанию — по ссылке на строку из `selectedRows`; список, у
   * которого строки пересобираются, отдаёт правило сам.
   */
  rowSelected?: (row: T) => boolean;
  /**
   * Куда ведёт кнопка подтверждения (владелец 05.12.2026): печать, Excel, Word или почта.
   * По умолчанию — печать (предпросмотр).
   */
  target?: ListPrintTarget;
  /**
   * Выгрузка файла: окно печати САМО собирает спецификацию — один план на все выводы
   * (лист, Excel, Word берут одну раскладку), иначе файл и лист разъезжаются.
   */
  onExport?: (args: { format: 'xlsx' | 'docx'; spec: ListExportSpec }) => Promise<void> | void;
  /** Письмо с вложением — сборку делает страница (у неё свой почтовый диалог). */
  onMail?: (args: { spec: ListExportSpec }) => Promise<void> | void;
  /** Имя файла без расширения. */
  fileBaseName?: string;
  /**
   * Вид объекта, к которому привязан шаблон печатной формы.
   *
   * Задан — окно умеет применять и сохранять шаблон: ширины колонок из шаблона
   * едут в печать, а правку можно записать обратно («сохранить как шаблон»).
   * Не задан — печать работает как раньше: ширины считает раскладка, без шаблона.
   */
  templateEntityKey?: string;
  /**
   * Параметры отображения списка глазами оператора: сортировка и группировка.
   *
   * Мастер печати их ПОМНИТ — в своей записи и в шаблоне печатной формы, — а
   * вывод идёт по строкам, которые страница уже отсортировала и сгруппировала.
   * Правило владельца (10.12.2026): «что видит оператор на экране, то и должно
   * выводиться» — и на лист, и в файл, и в письмо.
   */
  listUiState?: {
    /** Поле сортировки списка. */
    sortKey?: string;
    /** Направление сортировки. */
    sortDir?: 'asc' | 'desc';
    /** Поле группировки списка. */
    groupBy?: string;
  };
}) {
  const [columnIds, setColumnIds] = useState<string[]>(() =>
    resolvePrintColumnIds({ storageKey: props.storageKey, columns: props.columns, visibleColumnIds: props.visibleColumnIds }),
  );
  /**
   * Колонки, снятые печатной формой (шаблоном): их нет ни на листе, ни в файле.
   *
   * Форма может колонку убрать — но не может ни добавить, ни переставить: порядок и
   * состав — это раскладка СПИСКА оператора (правило владельца 10.12.2026).
   */
  const [templateDisabledColumns, setTemplateDisabledColumns] = useState<string[]>([]);
  /**
   * Блоки печатной формы (владелец 05.12.2026): что выводить, а что не выводить.
   * По умолчанию всё включено — снятая галочка убирает блок совсем (и с листа, и из файла).
   */
  const [blocks, setBlocks] = useState<ListPrintBlocks>({ title: true, legend: true, total: true });
  const hasSelection = props.selectedRows.length > 0;
  const [scope, setScope] = useState<'selected' | 'all'>(hasSelection ? 'selected' : 'all');
  const [limitEnabled, setLimitEnabled] = useState(false);
  const [limitText, setLimitText] = useState('100');
  const [pendingConfirm, setPendingConfirm] = useState<number | null>(null);
  const [orientation, setOrientation] = useState<PrintOrientationChoice>('auto');
  const [printedBy, setPrintedBy] = useState('');
  /**
   * Типографика печати — общая настройка программы (кегль и начертание по ролям,
   * ориентация, поля). Промт КАРМАНА #271: правка, сделанная один раз, применяется
   * ко всем печатным формам, а не только к одному отчёту.
   */
  const [typography, setTypography] = useState<PrintTypography>(() => getPrintTypography());
  /**
   * Ширины колонок, заданные оператором (из шаблона печатной формы), мм:
   * идентификатор колонки → ширина.
   *
   * Это то, что владелец просил уметь двигать мышью (09.12.2026). Пусто — ширины
   * считает раскладка, как раньше: без шаблона печать выглядит ровно так же.
   */
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  /** Показан ли редактор ширин. */
  const [columnEditorOpen, setColumnEditorOpen] = useState(false);
  /** Шаблон применён (ширины приехали из базы) — показываем это оператору. */
  const [templateApplied, setTemplateApplied] = useState(false);
  /** Типографика по разделам из шаблона: id раздела → кегль и начертание. */
  const [sectionTypography, setSectionTypography] = useState<Record<string, PrintTypographyPatch>>({});
  const [templateSaving, setTemplateSaving] = useState(false);
  const [templateError, setTemplateError] = useState('');
  /** Ориентацию оператор ещё не трогал — тогда её можно взять из настройки печати. */
  const orientationTouched = useRef(false);

  /**
   * Сортировка и группировка списка — как их видит оператор (заказ 10.12.2026).
   *
   * Мастер печати их ПОМНИТ: записывает в свою запись и в шаблон печатной формы.
   * Сами строки уже отсортированы и сгруппированы страницей — мастер берёт их
   * готовыми, поэтому «что видит оператор, то и выводится» сходится без пересчёта.
   */
  const listSort: PrintSortState | undefined = props.listUiState?.sortKey
    ? {
        key: String(props.listUiState.sortKey),
        dir: props.listUiState.sortDir === 'desc' ? 'desc' : 'asc',
      }
    : undefined;
  /** Группировка «none» — это «без группировки», а не поле группировки. */
  const listGroupBy =
    props.listUiState?.groupBy && props.listUiState.groupBy !== 'none'
      ? String(props.listUiState.groupBy)
      : undefined;
  /**
   * Ключ раскладки списка: видимые колонки одной строкой.
   *
   * Сам массив `visibleColumnIds` страница собирает заново каждый рендер, и следить
   * за ним в зависимостях — значит писать в хранилище на каждом рендере. Ключ меняется
   * только когда меняется состав или порядок колонок.
   */
  const screenColumnKey = props.visibleColumnIds.join('|');

  /**
   * Запомнить сортировку и группировку рядом с набором колонок: одна запись — одна
   * раскладка. Без этого форма знала бы набор колонок, но не знала бы, в каком
   * порядке и по каким группам шли строки.
   */
  useEffect(() => {
    persistPrintListLayout(
      props.storageKey,
      {
        ...(listSort ? { sort: listSort } : {}),
        ...(listGroupBy ? { groupBy: listGroupBy } : {}),
      },
      props.visibleColumnIds,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `props.visibleColumnIds` — новый массив каждый рендер; следим за ключом
  }, [props.storageKey, screenColumnKey, listSort?.key, listSort?.dir, listGroupBy]);

  useEffect(() => {
    let alive = true;
    void loadPrintTypography().then((loaded) => {
      if (!alive) return;
      setTypography(loaded);
      if (!orientationTouched.current && loaded.orientation !== 'auto') {
        setOrientation(loaded.orientation);
      }
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    void window.matrica.auth
      .profileGet()
      .then((result) => {
        if (!alive || !result.ok) return;
        const name = String(result.profile.fullName ?? '').trim();
        if (name) setPrintedBy(name);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  /**
   * Шаблон печатной формы: из него едут в печать ширины колонок и снятые формой
   * колонки.
   *
   * Шаблон выбирается общим правилом (`resolvePrintTemplate`): личный перекрывает
   * общий, внутри уровня — помеченный «по умолчанию». Без шаблона печать
   * работает ровно как раньше (ширины считает раскладка) — обратная совместимость.
   */
  useEffect(() => {
    const entityKey = props.templateEntityKey;
    if (!entityKey) return;
    let alive = true;
    void window.matrica.printForms.templates
      .list({ entityKey })
      .then((result) => {
        if (!alive || !result.ok) return;
        const raw = result as unknown as { rows?: unknown[]; templates?: unknown[] };
        const rows = (raw.rows ?? raw.templates ?? []) as PrintTemplateRow[];
        const template = resolvePrintTemplate(rows);
        if (!template) return;
        const layout = parsePrintTemplateLayout(template.layoutJson);
        const widths: Record<string, number> = {};
        for (const column of layout.columns ?? []) {
          if (typeof column.width === 'number' && column.width > 0) widths[String(column.id)] = column.width;
        }
        if (Object.keys(widths).length) setColumnWidths(widths);
        // Типографика по разделам — тоже из шаблона: «список одним шрифтом, шапка другим».
        const sectionPatch = layout.sectionTypography ?? {};
        if (Object.keys(sectionPatch).length) setSectionTypography(sectionPatch);
        // Колонки, которые форма сняла, не печатаются. Порядок шаблон НЕ задаёт:
        // порядок — это раскладка списка оператора (правило владельца 10.12.2026).
        const disabled = printTemplateDisabledColumns(layout);
        if (disabled.length) setTemplateDisabledColumns(disabled);
        if (Object.keys(widths).length || Object.keys(sectionPatch).length || disabled.length) setTemplateApplied(true);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [props.templateEntityKey]);

  /**
   * Сохранить раскладку печати как личный шаблон формы — «в следующий раз уже так».
   *
   * В шаблон едут: ширины колонок, СОСТАВ и ПОРЯДОК колонок, сортировка и
   * группировка. Заказ владельца 10.12.2026: «мастер печати должен запоминать»
   * эти параметры — а сохранить их больше некуда, кроме формы.
   *
   * Название шаблона прежнее («Ширины колонок»): иначе рядом появился бы второй
   * личный шаблон по умолчанию, а сервер берёт по умолчанию ровно один на пару
   * «владелец + вид объекта + форма» — новый вытеснил бы старый, а тот остался
   * бы в списке форм.
   */
  const saveColumnWidthsAsTemplate = async () => {
    const entityKey = props.templateEntityKey;
    if (!entityKey) return;
    setTemplateSaving(true);
    setTemplateError('');
    try {
      const printed = new Set(printedColumnIds);
      const columns: Array<{ id: string; enabled: boolean; order?: number; width?: number }> = printedColumnIds.map(
        (id, index) => {
          const width = columnWidths[id];
          return {
            id,
            enabled: true,
            order: index + 1,
            ...(typeof width === 'number' && width > 0 ? { width: Math.round(width * 10) / 10 } : {}),
          };
        },
      );
      // Колонки, снятые формой, — тоже в шаблоне: форма помнит свой состав.
      for (const column of props.columns) {
        if (printed.has(column.id)) continue;
        columns.push({ id: column.id, enabled: false });
      }
      const result = await window.matrica.printForms.templates.save({
        ownerId: 'personal',
        entityKey,
        formKey: entityKey,
        name: 'Ширины колонок',
        layoutJson: JSON.stringify({
          columns,
          ...(listSort ? { sort: listSort } : {}),
          ...(listGroupBy ? { groupBy: listGroupBy } : {}),
        }),
        isDefault: true,
      });
      if (!result.ok) {
        setTemplateError(result.error);
        return;
      }
      setTemplateApplied(true);
    } catch (e) {
      setTemplateError(String(e));
    } finally {
      setTemplateSaving(false);
    }
  };

  const scopeRows = scope === 'selected' && hasSelection ? props.selectedRows : props.rows;
  const limit = Math.max(1, Math.trunc(Number(limitText) || 0));
  const rows = limitEnabled && Number.isFinite(limit) ? scopeRows.slice(0, limit) : scopeRows;

  /**
   * Колонки печати — в ПОРЯДКЕ ПЕЧАТИ.
   *
   * Порядок берётся из раскладки списка оператора (`columnIds` — их принёс
   * `resolvePrintColumnIds`), а не из порядка объявления колонок в коде страницы.
   * Раньше порядок объявления и побеждал, и перестановка колонок мышью в списке до
   * печати не доезжала вовсе — ни на лист, ни в Excel, ни в письмо.
   */
  const printColumnIds = columnIds.filter((id) => !templateDisabledColumns.includes(id));
  const fields = printColumnIds
    .map((id) => props.columns.find((c) => c.id === id))
    .filter((c): c is ListPrintColumn<T> => Boolean(c));
  /**
   * Все колонки мастера — сначала видимые в списке (в его порядке), потом остальные.
   *
   * Так список галочек в мастере читается как сам список: видно, что порядок
   * колонок — тот же, что на экране.
   */
  const orderedColumns: ListPrintColumn<T>[] = (() => {
    const byId = new Map(props.columns.map((c) => [c.id, c]));
    const visible = props.visibleColumnIds
      .map((id) => byId.get(id))
      .filter((c): c is ListPrintColumn<T> => Boolean(c));
    const visibleIds = new Set(visible.map((c) => c.id));
    return [...visible, ...props.columns.filter((c) => !visibleIds.has(c.id))];
  })();
  /**
   * Колонки-номера на листе. По умолчанию — сквозная «№» (как печатали все списки до сих
   * пор). Список может прислать свои: нумерация стала обычной колонкой, значит, её можно
   * отключить — и отключённая не печатается вовсе.
   */
  const [numberColumns, setNumberColumns] = useState<ListPrintNumberColumns>(
    () => props.numberColumns ?? DEFAULT_LIST_NUMBER_COLUMNS,
  );
  /**
   * Раскладка листа считается по тем колонкам, что реально поедут на печать. Колонки-номера
   * раскладка считает сама (промт КАРМАНА #271): раньше они попадали в расчёт ещё и отдельной
   * колонкой «№», и ширины уезжали на колонку вбок — колонки наезжали друг на друга.
   */
  const columnSpecs: PrintColumnSpec[] = fields.map((field) => {
    let valueChars = 0;
    for (const row of rows.slice(0, PRINT_SAMPLE_ROWS)) {
      valueChars = Math.max(valueChars, field.printValue(row).length);
    }
    // Ширина из шаблона (если оператор её задал) — раскладка уступает оператору.
    const widthMm = columnWidths[field.id];
    return {
      id: field.id,
      label: field.label,
      valueChars,
      ...(typeof widthMm === 'number' && widthMm > 0 ? { widthMm } : {}),
    };
  });
  /** Сколько знаков в номере строки — по этому считается ширина колонки «№». */
  const numberChars = String(Math.max(rows.length, 1)).length;
  const layout = planListPrintLayout({
    columns: columnSpecs,
    numberColumns,
    numberChars,
    orientation,
    typography,
    // Колонки-номера: ширину тоже можно задать вручную — редактор видит и их.
    numberWidths: {
      ...(typeof columnWidths[PRINT_NUMBER_COLUMN_ID] === 'number'
        ? { number: columnWidths[PRINT_NUMBER_COLUMN_ID] }
        : {}),
      ...(typeof columnWidths[PRINT_GROUP_NUMBER_COLUMN_ID] === 'number'
        ? { groupNumber: columnWidths[PRINT_GROUP_NUMBER_COLUMN_ID] }
        : {}),
    },
  });
  const pages = Math.max(1, Math.ceil(rows.length / rowsPerPage(layout)));
  const canPrint = fields.length > 0 && rows.length > 0;

  /**
   * Раскладка БЕЗ правок оператора — основа, к которой он может вернуться.
   *
   * Нужна редактору ширин: «Вернуть ширины раскладки» должно снимать правку, а
   * не ставить то же значение, что и сейчас.
   */
  const autoLayout = planListPrintLayout({
    columns: columnSpecs.map((spec) => {
      const clean: PrintColumnSpec = { label: spec.label, valueChars: spec.valueChars };
      if (spec.id) clean.id = spec.id;
      if (spec.allowWrap) clean.allowWrap = true;
      return clean;
    }),
    numberColumns,
    numberChars,
    orientation,
    typography,
  });

  /**
   * Колонки для редактора ширин — в порядке печати: сначала колонки-номера,
   * потом колонки списка. Идентификаторы совпадают с теми, что кладутся в шаблон,
   * поэтому сохранённая ширина едет в печать, а не остаётся в окне.
   */
  const printedColumnIds: string[] = [
    ...(numberColumns.number ? [PRINT_NUMBER_COLUMN_ID] : []),
    ...(numberColumns.groupNumber ? [PRINT_GROUP_NUMBER_COLUMN_ID] : []),
    ...fields.map((f) => f.id),
  ];
  const printedColumnLabels: Record<string, string> = {
    [PRINT_NUMBER_COLUMN_ID]: '№',
    [PRINT_GROUP_NUMBER_COLUMN_ID]: '№ в группе',
    ...Object.fromEntries(fields.map((f) => [f.id, f.label])),
  };
  const editorColumns: PrintColumnWidthEditorColumn[] = printedColumnIds.map((id, index) => {
    const label = printedColumnLabels[id] ?? id;
    return {
      id,
      label,
      widthMm: layout.widthsMm[index] ?? 0,
      baseWidthMm: autoLayout.widthsMm[index] ?? 0,
      enabled: true,
      overflowing: layout.truncatedLabels.includes(label),
    };
  });

  /** Правка ширин из редактора: меняем только те колонки, что действительно сдвинули. */
  const applyEditorWidths = (next: PrintColumnWidthEditorColumn[]) => {
    setColumnWidths((prev) => {
      const out = { ...prev };
      for (const column of next) {
        const base = autoLayout.widthsMm[printedColumnIds.indexOf(column.id)] ?? column.widthMm;
        if (Math.abs(base - column.widthMm) > 0.05) out[column.id] = column.widthMm;
        else delete out[column.id];
      }
      return out;
    });
    // Галочка «печатать» в редакторе — это состав колонок листа: снятая колонка
    // не печатается вовсе (и в шапке тоже). Колонки-номера — отдельные переключатели.
    const disabledFields = next.filter((c) => !c.enabled && c.id !== PRINT_NUMBER_COLUMN_ID && c.id !== PRINT_GROUP_NUMBER_COLUMN_ID);
    const enabledFields = next.filter((c) => c.enabled && c.id !== PRINT_NUMBER_COLUMN_ID && c.id !== PRINT_GROUP_NUMBER_COLUMN_ID);
    if (disabledFields.length > 0 || enabledFields.length > 0) {
      setColumnIds((prev) => {
        const removed = new Set(disabledFields.map((c) => c.id));
        const added = enabledFields.map((c) => c.id);
        const nextIds = prev.filter((id) => !removed.has(id));
        for (const id of added) if (!nextIds.includes(id)) nextIds.push(id);
        if (nextIds.length === prev.length && nextIds.every((id, i) => id === prev[i])) return prev;
        persistPrintColumnIds(props.storageKey, nextIds, props.visibleColumnIds);
        return nextIds;
      });
    }
    if (next.some((c) => c.id === PRINT_NUMBER_COLUMN_ID && !c.enabled)) {
      setNumberColumns((prev) => ({ ...prev, number: false }));
    }
    if (next.some((c) => c.id === PRINT_NUMBER_COLUMN_ID && c.enabled)) {
      setNumberColumns((prev) => ({ ...prev, number: true }));
    }
    if (next.some((c) => c.id === PRINT_GROUP_NUMBER_COLUMN_ID && !c.enabled)) {
      setNumberColumns((prev) => ({ ...prev, groupNumber: false }));
    }
    if (next.some((c) => c.id === PRINT_GROUP_NUMBER_COLUMN_ID && c.enabled)) {
      setNumberColumns((prev) => ({ ...prev, groupNumber: true }));
    }
  };

  /**
   * Включить/выключить колонку в мастере.
   *
   * Отсчёт идёт от НАПЕЧАТАННОГО набора: колонку, снятую формой, оператор всё равно
   * может включить — его действие сильнее сохранённого в шаблоне.
   */
  const toggleColumn = (id: string) => {
    const isPrinted = printColumnIds.includes(id);
    setColumnIds((prev) => {
      const next = isPrinted ? prev.filter((v) => v !== id) : [...prev, id];
      persistPrintColumnIds(props.storageKey, next, props.visibleColumnIds);
      return next;
    });
    if (!isPrinted) setTemplateDisabledColumns((prev) => prev.filter((v) => v !== id));
  };

  /**
   * Расхождение между тем, что видно в списке, и тем, что пойдёт на печать (владелец
   * 12.11.2026). Теперь печать идёт по раскладке списка, и разница — это ровно
   * сознательный выбор оператора: снял колонку в мастере или оставил в печати то,
   * чего в списке нет. Вопрос задаём прямо здесь: показываем разницу и предлагаем
   * включить недостающие или отключить лишние.
   */
  const mismatch = printColumnMismatch({
    columns: props.columns,
    printColumnIds: printColumnIds,
    visibleColumnIds: props.visibleColumnIds,
  });
  const mismatchVisible = hasPrintColumnMismatch(mismatch);

  /** Заменить набор печати и запомнить его: печать и выгрузка держат один и тот же набор. */
  const applyPrintColumnIds = (next: string[]) => {
    persistPrintColumnIds(props.storageKey, next, props.visibleColumnIds);
    setColumnIds(next);
  };

  /**
   * Ряд печати.
   *
   * Сгруппированный ряд приходит от страницы (заголовки групп, порядок групп, номера) —
   * печатается ровно он, как на экране. Ряда нет — список печатается плоским, а заголовок
   * группы появляется там, где меняется подпись (`rowGroupLabel`): так печатались отчёты
   * до сих пор, и их вид менять нельзя.
   */
  const buildPrintItems = (): ListPrintItem<T>[] => {
    const source = props.series
      ? scope === 'selected' && hasSelection
        ? filterPrintItemsBySelection(props.series, props.selectedRows, props.rowSelected)
        : [...props.series]
      : flatRowsToPrintItems(rows, props.rowGroupLabel);
    return limitEnabled && Number.isFinite(limit) ? limitPrintItems(source, limit) : source;
  };

  const openPreview = () => {
    const summary = props.filtersSummary ?? [];
    const planFor = (state: PrintPreviewState): PrintLayoutPlan =>
      planListPrintLayout({
        columns: columnSpecs,
        numberColumns,
        numberChars,
        orientation: state.orientation,
        // Пока оператор не тронул переключатель кегля, его подбирает раскладка под выбранный
        // лист: иначе на книжном листе остались бы колонки от альбомных 12 pt и все обрезались.
        ...(state.fontSizePinned ? { fontSizePt: state.fontSizePt } : {}),
        typography,
      });
    /**
     * Типографика ПО РАЗДЕЛАМ из шаблона: «список двигателей одним шрифтом, шапка —
     * другим, подписи — третьим» (заказ 09.12.2026).
     *
     * Правила строятся поверх общей типографики и действуют только на свой раздел
     * (`[data-print-section="list"]`), поэтому остальные блоки листа не трогаются.
     */
    const sectionCssFor = (state: PrintPreviewState): string => {
      if (Object.keys(sectionTypography).length === 0) return '';
      const plan = planFor(state);
      const resolved = resolvePrintTypographySizes(typography, plan.fontSizePt, {
        row: plan.fontSizePt,
        columnHeader: plan.columnHeaderFontSizePt,
        rowNumber: plan.rowNumberFontSizePt,
      });
      return printSectionTypographyCss({ sectionTypography }, resolved);
    };
    // Колонки-номера и заголовки групп собирает общий сборщик (`listPrintTable.ts`): печать
    // из тулбара, печать из контекстного меню и выгрузка в файл берут ОДИН ряд — иначе
    // группировка снова останется только на экране (промт КАРМАНА #164).
    const { thead, tbody } = buildListPrintTableHtml({
      items: buildPrintItems(),
      fields,
      numberColumns,
      ...(props.rowBackground ? { rowBackground: props.rowBackground } : {}),
    });
    // Таблица собирается на каждую перерисовку: переключатели в окне предпросмотра меняют
    // ширины колонок, поэтому `<col>` из старого плана («книжный» на альбомном листе оставил
    // бы узкую полосу) на новом листе были бы неправдой.
    const tableHtml = (plan: PrintLayoutPlan): string => {
      const colgroup = `<colgroup>${plan.widthsMm.map((w) => `<col style="width:${w}mm"/>`).join('')}</colgroup>`;
      return `<table class="list-print">${colgroup}<thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table>
${blocks.total ? `<div class="muted" style="margin-top:8px">Итого: ${rows.length}</div>` : ''}`;
    };
    // Легенда (описание отбора) — ПОД таблицей (владелец 05.12.2026): сверху она длинная и
    // съедала ровно то место, ради которого список печатают. В шапке остаются только
    // предупреждения о не поместившихся колонках — их терять нельзя.
    const legendHtml = (): string =>
      blocks.legend && summary.length > 0
        ? `<div class="muted" style="font-size:11pt;margin-top:8px">${summary.map((line) => escapeHtml(line)).join('<br/>')}</div>`
        : '';

    openPrintPreview({
      title: props.title,
      typography,
      printHeader: (state) => {
        const plan = planFor(state);
        return {
          title: blocks.title ? props.title : '',
          lines: [
            // Кегль в окне предпросмотра оператор может увеличить: тогда часть колонок
            // перестаёт помещаться, и шапка обязана назвать их — иначе лист обрежет молча.
            ...(plan.clippedLabels.length > 0
              ? [`Не поместились колонки: ${plan.clippedLabels.join(', ')}`]
              : []),
            ...(plan.truncatedLabels.length > 0
              ? [`Обрезаны значения в колонках: ${plan.truncatedLabels.join(', ')}`]
              : []),
          ],
          // «Кто и когда печатал» — это подвал: у него своя роль типографики (кегль и
          // начертание задаются отдельно от шапки).
          footer: `Печать: ${formatMomentLabel(new Date())}${printedBy ? ` · ${printedBy}` : ''}`,
        };
      },
      orientation: layout.orientation,
      orientationSwitch: true,
      fontSizePt: layout.fontSizePt,
      fontSizeSwitch: true,
      plan: (state) => {
        const plan = planFor(state);
        return {
          orientation: plan.orientation,
          fontSizePt: plan.fontSizePt,
          roleSizes: {
            row: plan.fontSizePt,
            columnHeader: plan.columnHeaderFontSizePt,
            rowNumber: plan.rowNumberFontSizePt,
          },
        };
      },
      extraCss: (state) => listPrintCss(planFor(state), sectionCssFor(state)),
      sections: (state) => [
        {
          id: 'list',
          title: props.title,
          hideTitle: true,
          html: tableHtml(planFor(state)),
        },
        // Легенда — отдельной секцией ПОД таблицей (владелец 05.12.2026).
        ...(legendHtml()
          ? [{ id: 'legend', title: 'Отбор', hideTitle: true, html: legendHtml() }]
          : []),
      ],
    });
  };

  /** Печать: предпросмотр и отправка на принтер — окно после этого закрывается. */
  const emit = () => {
    openPreview();
    props.onClose();
  };

  /**
   * Спецификация файла — из ТОГО ЖЕ плана, что и лист (владелец 05.12.2026: раньше
   * выгрузка считала свою раскладку без типографики, и файл не совпадал с листом).
   */
  const buildSpec = (): ListExportSpec => {
    const items = props.series
      ? scope === 'selected' && hasSelection
        ? filterPrintItemsBySelection(props.series, props.selectedRows, props.rowSelected)
        : [...props.series]
      : undefined;
    const limited = items
      ? limitEnabled && Number.isFinite(limit)
        ? limitPrintItems(items, limit)
        : items
      : undefined;
    return buildListExportSpec({
      // Название — блок печатной формы: снятая галочка убирает его и из файла.
      title: blocks.title ? props.title : '',
      fields,
      rows: scopeRows,
      ...(limited ? { items: limited } : {}),
      ...(props.numberColumns ? { numberColumns } : {}),
      // Легенда — только если галочка включена; снятая галочка убирает её и из файла.
      filters: blocks.legend ? (props.filtersSummary ?? []) : [],
      columnWidthsMm: layout.widthsMm,
      page: { orientation: layout.orientation, marginMm: layout.marginMm },
      ...(blocks.total ? { total: { rows: rows.length } } : {}),
      meta: `Выгружено: ${formatMomentLabel(new Date())}`,
      ...(props.fileBaseName ? { fileBaseName: props.fileBaseName } : {}),
    });
  };

  /** Подтверждение печатной формы: печать, файл или письмо — по цели окна. */
  const target = props.target ?? 'print';
  /**
   * Почта без обработчика — окно честно печатает: отправлять письмо некому, и молча
   * закрыть окно, ничего не сделав, — худший ответ.
   */
  const effectiveTarget: ListPrintTarget = target === 'mail' && !props.onMail ? 'print' : target;

  const runExport = async (format: 'xlsx' | 'docx') => {
    const spec = buildSpec();
    if (props.onExport) {
      await props.onExport({ format, spec });
    } else {
      // Обычный путь: файл собирает main-процесс (`exports.list`), окно печати отдаёт ему
      // спецификацию, собранную из ТОГО ЖЕ плана, что и лист.
      await window.matrica.exports.list({ format, spec });
    }
    props.onClose();
  };

  const runMail = async () => {
    if (!props.onMail) return;
    await props.onMail({ spec: buildSpec() });
    props.onClose();
  };

  const requestPrint = () => {
    if (!canPrint) return;
    const isFile = effectiveTarget === 'xlsx' || effectiveTarget === 'docx';
    if (isFile) {
      // Большой файл спрашиваем ДО сборки: список на десятки тысяч строк уходит в main
      // целиком, и на слабой машине это заметная пауза.
      if (rows.length > BIG_EXPORT_ROWS) {
        setPendingConfirm(pages);
        return;
      }
      void runExport(effectiveTarget);
      return;
    }
    if (effectiveTarget === 'mail') {
      void runMail();
      return;
    }
    if (pages > PAGES_WARN_THRESHOLD) {
      setPendingConfirm(pages);
      return;
    }
    emit();
  };

  /** Подтверждение объёма: по цели окна — печать или файл. */
  const confirmPending = () => {
    if (effectiveTarget === 'xlsx' || effectiveTarget === 'docx') {
      void runExport(effectiveTarget);
      return;
    }
    if (effectiveTarget === 'mail') {
      void runMail();
      return;
    }
    emit();
  };

  /** Подпись кнопки подтверждения — по цели окна. */
  const actionLabel =
    effectiveTarget === 'xlsx'
      ? 'В Excel'
      : effectiveTarget === 'docx'
        ? 'В Word'
        : effectiveTarget === 'mail'
          ? 'Отправить почтой'
          : 'Печать…';

  if (pendingConfirm != null) {
    const isFile = effectiveTarget === 'xlsx' || effectiveTarget === 'docx';
    return (
      <Backdrop onClose={props.onClose}>
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontWeight: 700, fontSize: 16 }}>
            {isFile
              ? `В файл уйдёт ${rows.length} строк`
              : `Это примерно ${pendingConfirm} ${pluralPages(pendingConfirm)}`}
          </div>
          <div style={{ fontSize: 13, lineHeight: 1.5 }}>
            {isFile ? (
              <>
                Сборка файла на таком объёме занимает время, а Excel или Word на слабой машине будут
                открывать его небыстро.
                <br />
                <br />
                Если нужен не весь список — вернитесь и сократите: примените фильтр в списке,
                выделите нужные строки или ограничьте число строк здесь же.
              </>
            ) : (
              <>
                На печать уйдёт {rows.length} строк — это около {pendingConfirm} {pluralPages(pendingConfirm)} бумаги.
                Уверены, что нужен такой объём?
                <br />
                <br />
                Если нет — вернитесь и сократите: примените фильтр в списке, выделите нужные строки
                или ограничьте число строк здесь же.
              </>
            )}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button onClick={() => setPendingConfirm(null)}>Вернуться и уточнить</Button>
            <Button variant="ghost" onClick={confirmPending}>
              {isFile ? 'Всё равно выгрузить' : 'Всё равно печатать'}
            </Button>
          </div>
        </div>
      </Backdrop>
    );
  }

  return (
    <Backdrop onClose={props.onClose}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
          padding: '14px 16px',
          borderBottom: '1px solid rgba(15,23,42,0.12)',
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 16 }}>
          {effectiveTarget === 'xlsx'
            ? `Выгрузка в Excel: ${props.title.toLowerCase()}`
            : effectiveTarget === 'docx'
              ? `Выгрузка в Word: ${props.title.toLowerCase()}`
              : effectiveTarget === 'mail'
                ? `Письмо со списком: ${props.title.toLowerCase()}`
                : `Печать: ${props.title.toLowerCase()}`}
        </div>
        {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
            «Закрыть» — рядом с названием, не у правого края окна печати. */}
        <Button variant="ghost" onClick={props.onClose}>
          Закрыть
        </Button>
      </div>

      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontWeight: 600 }}>Что печатать</div>
          {hasSelection ? (
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input type="radio" checked={scope === 'selected'} onChange={() => setScope('selected')} />
              Только выделенные ({props.selectedRows.length})
            </label>
          ) : null}
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} />
            Весь список по текущему фильтру ({props.rows.length})
          </label>
          {hasSelection ? null : (
            <div className="muted" style={{ fontSize: 12 }}>
              Чтобы напечатать только часть — выделите строки в списке (Shift+клик) или примените фильтр.
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={limitEnabled} onChange={(e) => setLimitEnabled(e.target.checked)} />
            Ограничить число строк
          </label>
          {limitEnabled ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 22 }}>
              <span style={{ fontSize: 13 }}>первые</span>
              <input
                type="number"
                min={1}
                value={limitText}
                onChange={(e) => setLimitText(e.target.value)}
                style={{ width: 90, padding: '4px 6px' }}
              />
              <span style={{ fontSize: 13 }}>строк — в том порядке, что на экране</span>
            </div>
          ) : null}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontWeight: 600 }}>Лист</div>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            {ORIENTATION_OPTIONS.map((option) => (
              <label key={option.value} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="radio"
                  checked={orientation === option.value}
                  onChange={() => {
                    orientationTouched.current = true;
                    setOrientation(option.value);
                  }}
                />
                {option.label}
              </label>
            ))}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {layout.orientation === 'landscape' ? 'Альбомная' : 'Книжная'} · кегль {layout.fontSizePt} pt ·{' '}
            {fields.length} колонок на {layout.tableWidthMm} мм
          </div>
          {layout.clippedLabels.length > 0 ? (
            <div style={{ fontSize: 12, color: '#b91c1c', lineHeight: 1.45 }}>
              Не хватает места колонкам: {layout.clippedLabels.join(', ')}. Снимите лишние колонки или выберите
              альбомную — иначе их содержимое напечатается обрезанным.
            </div>
          ) : null}
          {layout.truncatedLabels.length > 0 ? (
            <div style={{ fontSize: 12, color: '#b91c1c', lineHeight: 1.45 }}>
              Значения не помещаются целиком в колонках: {layout.truncatedLabels.join(', ')}. На листе они
              закончатся многоточием — снимите колонку или уменьшите кегль.
            </div>
          ) : null}
          {layout.overflowMm > 0.5 ? (
            <div style={{ fontSize: 12, color: '#b91c1c', lineHeight: 1.45 }}>
              Ширины колонок выходят за полосу набора на {layout.overflowMm} мм — на бумаге таблица уедет под
              обрез. Уменьшите колонку или снимите лишнюю.
            </div>
          ) : null}
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
            <Button variant="ghost" onClick={() => setColumnEditorOpen((v) => !v)} data-print-column-editor="1">
              {columnEditorOpen ? 'Скрыть ширины колонок' : 'Ширины колонок (тянуть мышью)'}
            </Button>
            {Object.keys(columnWidths).length > 0 ? (
              <span style={{ fontSize: 12, color: 'var(--subtle)' }}>
                Задано вручную: {Object.keys(columnWidths).length} колонок(и)
              </span>
            ) : null}
            {props.templateEntityKey ? (
              <Button
                variant="ghost"
                onClick={() => void saveColumnWidthsAsTemplate()}
                disabled={templateSaving || Object.keys(columnWidths).length === 0}
                data-print-column-template-save="1"
                title="Сохранить раскладку печати как шаблон — колонки, порядок, ширины, сортировка и группировка применятся сами"
              >
                {templateSaving ? 'Сохраняем…' : 'Сохранить как шаблон'}
              </Button>
            ) : null}
            {templateApplied ? (
              <span style={{ fontSize: 12, color: 'var(--subtle)' }}>ширины — из шаблона</span>
            ) : null}
          </div>
          {templateError ? (
            <div style={{ fontSize: 12, color: '#b91c1c' }}>{templateError}</div>
          ) : null}
          {columnEditorOpen ? (
            <div data-print-column-editor-panel="1" style={{ marginTop: 8 }}>
              <PrintColumnWidthEditor
                columns={editorColumns}
                stripWidthMm={layout.tableWidthMm}
                onChange={applyEditorWidths}
              />
            </div>
          ) : null}
        </div>

        <div>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Блоки (что выводить)</div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
            Снятая галочка убирает блок и с листа, и из файла.
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
              <input
                type="checkbox"
                checked={blocks.title}
                onChange={(e) => setBlocks((prev) => ({ ...prev, title: e.target.checked }))}
                data-print-block="title"
              />
              Название (шапка)
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
              <input
                type="checkbox"
                checked={blocks.legend}
                onChange={(e) => setBlocks((prev) => ({ ...prev, legend: e.target.checked }))}
                data-print-block="legend"
              />
              Отбор (легенда)
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
              <input
                type="checkbox"
                checked={blocks.total}
                onChange={(e) => setBlocks((prev) => ({ ...prev, total: e.target.checked }))}
                data-print-block="total"
              />
              Итого (строк)
            </label>
          </div>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            Легенда — описание отбора. Она печатается ПОД таблицей: сверху она длинная и
            съедала место, ради которого список печатают.
          </div>
        </div>

        <div>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>
            Колонки ({fields.length} из {props.columns.length})
          </div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
            Те же, что в списке, и в том же порядке.
            {listSort
              ? ` Сортировка: ${listSort.key}, ${listSort.dir === 'desc' ? 'по убыванию' : 'по возрастанию'}.`
              : ''}
            {listGroupBy ? ` Группировка: ${listGroupBy}.` : ''}
          </div>
          {mismatchVisible ? (
            <div
              data-print-column-mismatch
              style={{
                marginBottom: 8,
                padding: '6px 8px',
                borderRadius: 6,
                border: '1px solid rgba(217, 119, 6, 0.45)',
                background: 'rgba(245, 158, 11, 0.12)',
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              <div style={{ fontWeight: 700 }}>
                Колонки в списке и на печати расходятся — проверьте состав файла
              </div>
              {mismatch.missing.length > 0 ? (
                <div>
                  В списке, но не в печати: <b>{mismatch.missing.map((c) => c.label).join(', ')}</b>
                </div>
              ) : null}
              {mismatch.extra.length > 0 ? (
                <div>
                  В печати, но не в списке: <b>{mismatch.extra.map((c) => c.label).join(', ')}</b>
                </div>
              ) : null}
              <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                {mismatch.missing.length > 0 ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-print-column-mismatch-add
                    onClick={() => applyPrintColumnIds(printColumnIdsWithMissing(columnIds, mismatch.missing))}
                    title="Добавить в печать колонки, которые видны в списке"
                  >
                    Включить недостающие
                  </Button>
                ) : null}
                {mismatch.extra.length > 0 ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    data-print-column-mismatch-drop
                    onClick={() => applyPrintColumnIds(printColumnIdsWithoutExtra(columnIds, mismatch.extra))}
                    title="Убрать из печати колонки, которых нет в списке"
                  >
                    Отключить лишние
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, maxHeight: 240, overflowY: 'auto' }}>
            {orderedColumns.map((c) => (
              <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
                <input type="checkbox" checked={printColumnIds.includes(c.id)} onChange={() => toggleColumn(c.id)} />
                {c.label}
              </label>
            ))}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 10px',
            borderRadius: 8,
            background: pages > PAGES_WARN_THRESHOLD ? 'rgba(220,38,38,0.10)' : 'rgba(15,23,42,0.05)',
            fontSize: 13,
          }}
        >
          <span>
            К печати: <b>{rows.length}</b> строк — примерно <b>{pages}</b> {pluralPages(pages)}
          </span>
          {pages > PAGES_WARN_THRESHOLD ? <span style={{ color: '#b91c1c' }}>— много, спросим подтверждение</span> : null}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          {/* ПРЕДПРОСМОТР — для любой цели (владелец 05.12.2026: «оценить, как это будет
              выглядеть в итоге»). Файл собирается из ТОГО ЖЕ плана, что и лист, поэтому
              предпросмотр показывает ровно то, что уйдёт в Excel или Word. */}
          <Button variant="ghost" onClick={openPreview} disabled={!canPrint} data-print-preview="1">
            Предпросмотр
          </Button>
          <Button variant="ghost" onClick={props.onClose}>
            Отмена
          </Button>
          <Button onClick={requestPrint} disabled={!canPrint} data-print-confirm={effectiveTarget}>
            {actionLabel}
          </Button>
        </div>
      </div>
    </Backdrop>
  );
}

function Backdrop(props: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div
      onClick={props.onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.4)',
        zIndex: 1000,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: 24,
        overflow: 'auto',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--card-bg, #fff)',
          color: 'var(--text)',
          borderRadius: 12,
          width: 'min(560px, 96vw)',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 10px 40px rgba(0,0,0,0.3)',
        }}
      >
        {props.children}
      </div>
    </div>
  );
}
