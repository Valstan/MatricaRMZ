import React, { useEffect, useMemo, useRef, useState } from 'react';

import {
  productionProgramSignaturesFrozen,
  resolveProductionProgramSignatureSlots,
  type PrintSignatureSlot,
  type ProductionProgramPrintInput,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { PrintSignatureBlockEditor } from './PrintSignatureBlockEditor.js';
import { productionProgramPrintHtml, productionProgramPrintPagination } from '../utils/productionProgramPrintHtml.js';
import { productionProgramPrintBase } from '../utils/productionProgramPrintBase.js';
import { getPrintTypography, loadPrintTypography } from '../utils/printTypographySettings.js';

/**
 * Ключ слота для вида печати: должность + сотрудник + ФИО.
 *
 * Это «содержание» подписи, а не её номер: номер сдвигается при правке блока,
 * и снятая подпись возвращалась бы сама. По содержанию снятая подпись переживает
 * правку соседней строки, добавление строки и перестановку.
 */
function printSlotKey(slot: PrintSignatureSlot): string {
  return `${String(slot.caption ?? '')}|${String(slot.employeeId ?? '')}|${String(slot.fullName ?? '')}`;
}

/**
 * Превью печатной формы производственной программы (владелец 10.11.2026).
 *
 * Проблема, которую снимает окно: кнопка «Печать» сразу открывала системный диалог
 * принтера — оператор не мог ни посмотреть форму, ни поправить её (закрытие окна
 * принтера закрывало и форму). Теперь между «Печать» и принтером есть промежуточный
 * этап: форма показана как будет на бумаге, и её можно настроить:
 *  · блок подписей — **редактируемый**: добавить, изменить и удалить подпись
 *    (заказ владельца 23.11.2026), снять галочку — подпись не печатается;
 *  · кегли разделов — шапка, список строк и подписи размером independently;
 *  · кнопка «Печать» отправляет на принтер именно то, что видно в превью.
 *
 * ЛИСТОВ — СТОЛЬКО, СКОЛЬКО ВЫЙДЕТ (промт КАРМАНА #876, п.3–4, п.9): разбивку
 * считает программа (`productionProgramPagination`) и вставляет в документ явные
 * разрывы, поэтому предпросмотр и бумага совпадают по построению, а оператор
 * видит заранее, сколько листов выйдет и где встанут подписи.
 *
 * КЕГЛЬ БЕРЁТСЯ ИЗ ОБЩЕЙ ТИПОГРАФИКИ ПЕЧАТИ: размер, выставленный в «Печатные
 * формы → Настройки печати», доходит до листа (раньше производственная программа
 * жила своими тремя кеглями и общую настройку не читала).
 *
 * Настройки кеглей и снятые подписи живут в состоянии окна: это вид печати, а не
 * данные плана. **Состав подписей и их порядок — данные программы**: их задают в
 * разделе «Подписи» производственной программы (заказ владельца 07.12.2026), а
 * здесь окно только показывает, что уйдёт на бумагу.
 */

/** A4 landscape в пикселях при 96 dpi — размер iframe с документом. */
const PAGE_WIDTH_PX = 1123;
const PAGE_HEIGHT_PX = 794;
/** Масштаб превью: лист целиком в окно, дальше — прокрутка. */
const PREVIEW_SCALE = 0.62;

const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 24;

export function ProductionProgramPrintPreview(props: {
  input: ProductionProgramPrintInput;
  onClose: () => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  // Кегли — из общей типографики печати: к первому открытию окна она уже в памяти
  // (`main.tsx` грузит её заранее), но подстрахуемся явной загрузкой.
  const [typographyReady, setTypographyReady] = useState(false);
  useEffect(() => {
    let alive = true;
    void loadPrintTypography().then(() => {
      if (alive) setTypographyReady(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const typography = getPrintTypography();
  /**
   * Базовые кегли и поля листа — из ОБЩЕГО помощника печати программы
   * (`productionProgramPrintBase`): те же числа считает список программ и
   * живой лист на вкладке «Как на печати», поэтому «листов: N» на экране и
   * число листов на бумаге не расходятся (промт КАРМАНА #1059, п.5).
   *
   * Ручные правки кегля оператором ложатся ПОВЕРХ базы: после них общая
   * настройка печати их не перебивает (переключатель кегля в этом окне).
   */
  const baseOptions = useMemo(() => productionProgramPrintBase(typography), [typography]);

  const [headerFontSize, setHeaderFontSize] = useState(() => baseOptions.headerFontSize);
  const [tableFontSize, setTableFontSize] = useState(() => baseOptions.tableFontSize);
  const [signatureFontSize, setSignatureFontSize] = useState(() => baseOptions.signatureFontSize);
  /** Правил ли оператор кегль руками: после этого настройка печати его не перебивает. */
  const fontTouchedRef = useRef(false);

  // Типографика могла прийти позже открытия окна: тогда кегли берём из неё —
  // но только пока оператор их не правил руками.
  useEffect(() => {
    if (!typographyReady || fontTouchedRef.current) return;
    setHeaderFontSize(baseOptions.headerFontSize);
    setTableFontSize(baseOptions.tableFontSize);
    setSignatureFontSize(baseOptions.signatureFontSize);
  }, [typographyReady, baseOptions]);

  // Слоты подписей документа: сохранённые оператором, иначе роли по умолчанию.
  const slots = useMemo(
    () => resolveProductionProgramSignatureSlots(props.input.signatureSlots ?? null),
    [props.input.signatureSlots],
  );
  /**
   * Программа УТВЕРЖДЕНА — подписи зафиксированы: печатаем снимок и править блок
   * не даём (иначе утверждённый документ поехал бы задним числом).
   */
  const frozen = productionProgramSignaturesFrozen(props.input.status);
  // Снятые подписи — по СОДЕРЖАНИЮ слота, а не по индексу. Индекс сдвигается при
  // любой правке блока (правка соседней строки, добавление строки, перестановка),
  // и снятая подпись возвращалась бы сама. По содержимому она переживает всё это:
  // снята подпись — значит снята до конца печати.
  const [skippedSlots, setSkippedSlots] = useState<string[]>([]);
  const printedIndexes = useMemo(
    () => slots.map((_slot, index) => index).filter((index) => !skippedSlots.includes(printSlotKey(slots[index]!))),
    [slots, skippedSlots],
  );

  const printOptions = useMemo(
    () => ({
      headerFontSize,
      tableFontSize,
      signatureFontSize,
      marginMm: typography.marginMm,
      signatureSlots: slots.filter((_slot, index) => printedIndexes.includes(index)),
    }),
    [headerFontSize, tableFontSize, signatureFontSize, typography.marginMm, slots, printedIndexes],
  );

  const html = useMemo(() => productionProgramPrintHtml(props.input, printOptions), [props.input, printOptions]);
  /** Разбивка по листам — та же, что в документе: предпросмотр и бумага совпадают. */
  const pagination = useMemo(
    () => productionProgramPrintPagination(props.input, printOptions),
    [props.input, printOptions],
  );

  const togglePrinted = (index: number) => {
    const key = printSlotKey(slots[index]!);
    setSkippedSlots((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const stepFont = (setter: (next: number) => void, value: number, delta: number) => {
    // Оператор правил кегль руками — дальше настройка печати его не перебивает.
    fontTouchedRef.current = true;
    setter(Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, value + delta)));
  };

  const fontRow = (label: string, value: number, onChange: (next: number) => void) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
      <span style={{ fontSize: 13 }}>{label}</span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Button variant="ghost" onClick={() => stepFont(onChange, value, -1)} title="Уменьшить кегль">
          −
        </Button>
        <span style={{ minWidth: 46, textAlign: 'center', fontSize: 13 }}>{value} pt</span>
        <Button variant="ghost" onClick={() => stepFont(onChange, value, 1)} title="Увеличить кегль">
          +
        </Button>
      </span>
    </div>
  );

  const pageCount = Math.max(1, pagination.pageCount);
  const framesHeight = PAGE_HEIGHT_PX * pageCount;

  return (
    <div
      data-pp-print-preview
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
        padding: 16,
      }}
    >
      <div
        style={{
          width: 'min(1180px, 97vw)',
          height: 'min(860px, 95vh)',
          background: 'var(--surface)',
          borderRadius: 12,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            padding: '10px 14px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <strong style={{ fontSize: 14 }}>Печатная форма — предпросмотр</strong>
          {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
              «Печать»/«Закрыть» — рядом с названием, не у правого края окна. */}
          <Button
            variant="primary"
            data-pp-print-preview-print
            onClick={() => {
              const frame = iframeRef.current?.contentWindow;
              if (!frame) return;
              frame.focus();
              frame.print();
            }}
          >
            Печать
          </Button>
          <Button variant="ghost" onClick={props.onClose}>
            Закрыть
          </Button>
          {/* Число листов — сразу видно: печать столько и выйдет. */}
          <span data-pp-print-preview-pages style={{ fontSize: 12, color: 'var(--subtle)' }}>
            Листов: {pageCount}
            {pageCount > 1 ? ` (подписи — на ${pageCount}-м)` : ''}
          </span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px, 300px) minmax(0, 1fr)', minHeight: 0, flex: 1 }}>
          <div style={{ borderRight: '1px solid var(--border)', overflow: 'auto', padding: 12, display: 'grid', gap: 14, alignContent: 'start' }}>
            <div style={{ display: 'grid', gap: 8 }}>
              <strong style={{ fontSize: 13 }}>Размеры шрифта</strong>
              <span style={{ fontSize: 12, color: 'var(--subtle)' }}>
                Взяты из «Печатные формы → Настройки печати». Их можно поправить здесь — разбивка по
                листам пересчитается сразу.
              </span>
              {fontRow('Шапка', headerFontSize, setHeaderFontSize)}
              {fontRow('Список готовой продукции', tableFontSize, setTableFontSize)}
              {fontRow('Подписи', signatureFontSize, setSignatureFontSize)}
            </div>

            <div style={{ display: 'grid', gap: 6 }}>
              <strong style={{ fontSize: 13 }}>Подписи</strong>
              <span style={{ fontSize: 12, color: 'var(--subtle)' }}>
                {frozen
                  ? 'Программа утверждена — подписи зафиксированы: печатаются как есть, изменить их нельзя.'
                  : 'Состав и порядок задаются в программе (раздел «Подписи»). Здесь — только галочка: снять подпись с этой печати.'}
              </span>
              <PrintSignatureBlockEditor
                slots={slots}
                employees={props.input.employees ?? []}
                onChange={() => undefined}
                mode="list"
                disabled
                frozen={frozen}
                printedIndexes={printedIndexes}
                onTogglePrinted={togglePrinted}
              />
            </div>
          </div>

          <div style={{ overflow: 'auto', padding: 12, background: 'var(--surface-sunken, #f8fafc)' }}>
            <div
              style={{
                width: PAGE_WIDTH_PX * PREVIEW_SCALE,
                height: framesHeight * PREVIEW_SCALE,
                overflow: 'hidden',
                boxShadow: '0 2px 12px rgba(15, 23, 42, 0.25)',
                background: '#fff',
              }}
            >
              <iframe
                ref={iframeRef}
                title="Предпросмотр печатной формы"
                srcDoc={html}
                style={{
                  width: PAGE_WIDTH_PX,
                  height: framesHeight,
                  border: 'none',
                  transform: `scale(${PREVIEW_SCALE})`,
                  transformOrigin: 'top left',
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
