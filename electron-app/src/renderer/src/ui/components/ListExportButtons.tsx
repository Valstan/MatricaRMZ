import React, { useState } from 'react';

import type { ListExportSpec } from '@matricarmz/shared';

import { isAndroidPlatform } from '../platform.js';
import { resolvePrintColumnIds } from '../utils/listColumnSelection.js';
import { hasPrintColumnMismatch, printColumnMismatch } from '../utils/printColumnMismatch.js';
import { listSpecToText } from '../utils/mailText.js';
import type { ListPrintItem, ListPrintNumberColumns } from '../utils/listPrintTable.js';
import { Button } from './Button.js';
import { ListPrintDialog, type ListPrintColumn, type ListPrintTarget } from './ListPrintDialog.js';
import { MailComposeDialog } from './MailComposeDialog.js';

/** Правильное окончание: «1 строка», «2 строки», «5 строк». */
function pluralRows(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'строка';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'строки';
  return 'строк';
}

/**
 * Выгрузка списка в Excel и Word — рядом с «Печать списка», из того же модельного слоя:
 * колонки те же, что печатаются (общее хранение выбора — `listColumnSelection.ts`), строки —
 * текущий отбор, «№» первой.
 *
 * **Перед выгрузкой показывается ПЕЧАТНАЯ ФОРМА** (владелец 05.12.2026): оператор сначала
 * выбирает состав колонок и блоков и оценивает результат в предпросмотре, потом файл уходит.
 * Окно — то же, что у печати (`ListPrintDialog`), второй копии диалога нет: этот компонент
 * монтирует его сам, а файл собирается из ТОГО ЖЕ плана, что и лист.
 *
 * **Почта идёт через ту же форму** («перед любым выводом»): сначала состав и блоки, потом
 * окно письма. Текст письма строится из готовой спецификации — письмо и вложение говорят
 * одно и то же.
 *
 * По умолчанию выгружается выделение, если оно есть, — как в печати. Подтверждение на
 * большой объём не ритуал: список на десятки тысяч строк передаётся в main целиком, и на
 * слабой машине это заметная пауза.
 */
export function ListExportButtons<T>(props: {
  title: string;
  columns: ListPrintColumn<T>[];
  visibleColumnIds: string[];
  rows: T[];
  selectedRows: T[];
  /** Тот же ключ, что у диалога печати: печатается и выгружается один набор колонок. */
  storageKey: string;
  /**
   * Вид объекта для шаблона печатной формы — передаётся в окно печати: ширины
   * колонок из шаблона едут и в лист, и в файл.
   */
  templateEntityKey?: string;
  filtersSummary?: string[];
  fileBaseName?: string;
  /** Страницы отчётов держат выгрузку под правом `reports.export` — там оно приходит сюда. */
  enabled?: boolean;
  /**
   * Сгруппированный ряд списка (промт КАРМАНА #164): заголовки групп и строки внутри
   * своих групп — как на экране и на листе. Нет — файл плоский, как был.
   */
  series?: readonly ListPrintItem<T>[];
  /** Колонки-номера в файле: по умолчанию — сквозная «№». */
  numberColumns?: ListPrintNumberColumns;
  /** Отобрана ли строка (для ряда из `series`). */
  rowSelected?: (row: T) => boolean;
  /**
   * Печатную форму показывает страница (у неё своё окно печати) — тогда кнопка зовёт её.
   * Не задана — форма монтируется здесь.
   */
  onOpenForm?: (target: ListPrintTarget) => void;
  /**
   * Параметры отображения списка (сортировка, группировка) — чтобы окно печати их
   * помнило вместе с набором колонок (заказ владельца 10.12.2026).
   */
  listUiState?: {
    sortKey?: string;
    sortDir?: 'asc' | 'desc';
    groupBy?: string;
  };
}) {
  /** Цель открытой печатной формы: `null` — окно закрыто. */
  const [formTarget, setFormTarget] = useState<ListPrintTarget | null>(null);
  /** Спецификация вложения — из печатной формы: оператор выбрал состав ДО отправки. */
  const [mailSpec, setMailSpec] = useState<ListExportSpec | null>(null);

  // На планшете выгрузка в Word/Excel не поддерживается: кнопки, которые не могут работать,
  // хуже их отсутствия.
  if (props.enabled === false || isAndroidPlatform()) return null;

  const columnIds = resolvePrintColumnIds({
    storageKey: props.storageKey,
    columns: props.columns,
    visibleColumnIds: props.visibleColumnIds,
  });
  const scopeRows = props.selectedRows.length > 0 ? props.selectedRows : props.rows;
  const canExport = columnIds.length > 0 && scopeRows.length > 0;

  /**
   * Расхождение между экраном и файлом (владелец 12.11.2026): выгрузка берёт тот же набор
   * колонок, что и печать, а он живёт своей жизнью. Без вопроса оператор выводит файл,
   * состав которого уже не сверял с экраном.
   */
  const mismatch = printColumnMismatch({
    columns: props.columns,
    printColumnIds: columnIds,
    visibleColumnIds: props.visibleColumnIds,
  });
  const mismatchVisible = hasPrintColumnMismatch(mismatch);
  const mismatchHint = mismatchVisible
    ? `Колонки в списке и в файле расходятся — проверьте состав перед выгрузкой. В списке, но не в файле: ${mismatch.missing
        .map((c) => c.label)
        .join(', ') || '—'}. В файле, но не в списке: ${mismatch.extra.map((c) => c.label).join(', ') || '—'}`
    : 'Те же колонки, что показаны в списке';

  const start = (target: ListPrintTarget) => {
    if (!canExport) return;
    // Печатная форма перед выгрузкой (владелец 05.12.2026): оператор сначала выбирает
    // состав колонок и блоков и оценивает результат, потом файл уходит.
    if (props.onOpenForm) {
      props.onOpenForm(target);
      return;
    }
    setFormTarget(target);
  };

  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <Button
        variant="ghost"
        disabled={!canExport}
        onClick={() => start('xlsx')}
        data-list-export="xlsx"
        data-list-export-columns={mismatchVisible ? 'mismatch' : 'same'}
        title={mismatchHint}
      >
        В Excel
        {mismatchVisible ? ' ⚠' : ''}
      </Button>
      <Button
        variant="ghost"
        disabled={!canExport}
        onClick={() => start('docx')}
        data-list-export="docx"
        data-list-export-columns={mismatchVisible ? 'mismatch' : 'same'}
        title={mismatchHint}
      >
        В Word
        {mismatchVisible ? ' ⚠' : ''}
      </Button>
      {/* Почта — тоже через печатную форму: «перед любым выводом» (владелец 05.12.2026). */}
      <Button
        variant="ghost"
        disabled={!canExport}
        onClick={() => start('mail')}
        data-list-export="mail"
        data-list-export-columns={mismatchVisible ? 'mismatch' : 'same'}
        title={mismatchHint}
      >
        {mismatchVisible ? 'Почта ⚠' : 'Почта'}
      </Button>
      {formTarget ? (
        <ListPrintDialog
          title={props.title}
          columns={props.columns}
          visibleColumnIds={props.visibleColumnIds}
          rows={props.rows}
          selectedRows={props.selectedRows}
          storageKey={props.storageKey}
          {...(props.templateEntityKey ? { templateEntityKey: props.templateEntityKey } : {})}
          {...(props.series ? { series: props.series } : {})}
          {...(props.numberColumns ? { numberColumns: props.numberColumns } : {})}
          {...(props.rowSelected ? { rowSelected: props.rowSelected } : {})}
          {...(props.filtersSummary ? { filtersSummary: props.filtersSummary } : {})}
          {...(props.fileBaseName ? { fileBaseName: props.fileBaseName } : {})}
          {...(props.listUiState ? { listUiState: props.listUiState } : {})}
          target={formTarget}
          onMail={({ spec }) => {
            setMailSpec(spec);
          }}
          onClose={() => setFormTarget(null)}
        />
      ) : null}
      {mailSpec ? (
        <MailComposeDialog
          subject={`${props.title} — Матрица`}
          summary={[
            props.title,
            `${mailSpec.rows.length} ${pluralRows(mailSpec.rows.length)}`,
            // Легенда — из спецификации: снятая в печатной форме галочка убирает её и из письма.
            ...mailSpec.filters,
          ]}
          body={listSpecToText(mailSpec)}
          attachment={{ kind: 'list', format: 'docx', spec: mailSpec }}
          onClose={() => setMailSpec(null)}
        />
      ) : null}
    </div>
  );
}
