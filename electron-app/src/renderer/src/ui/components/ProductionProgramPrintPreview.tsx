import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  PRODUCTION_PROGRAM_SIGNATURE_SLOTS,
  PRODUCTION_PROGRAM_DEFAULT_FONT_SIZE_PT,
  PRINT_TYPOGRAPHY_AUTO_FALLBACK_PT,
  resolveProductionProgramSignatureSlots,
  type PrintSignatureSlot,
  type ProductionProgramPrintInput,
  type ProductionProgramSignatureTemplate,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { PrintSignatureBlockEditor } from './PrintSignatureBlockEditor.js';
import { useConfirm } from './ConfirmContext.js';
import { productionProgramPrintHtml, productionProgramPrintPagination } from '../utils/productionProgramPrintHtml.js';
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
 * данные плана. А вот **состав подписей** — данные программы: правка уходит в
 * документ (`onSignatureSlotsChange`), иначе добавленная подпись не печаталась бы
 * в следующий раз.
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
  /**
   * Правка состава подписей. Уходит в документ (программу), а не остаётся в окне:
   * иначе добавленная подпись не печаталась бы в следующий раз.
   */
  onSignatureSlotsChange?: (slots: readonly PrintSignatureSlot[]) => void;
  /**
   * Шаблон подписей ПП (промт КАРМАНА #120): общий для завода набор подписей.
   *
   * Блок показывается ТОЛЬКО при праве `production_program.signature_templates.edit`:
   * без права оператор не видит ни списка шаблонов, ни кнопок их применения.
   */
  signatureTemplates?: readonly ProductionProgramSignatureTemplate[];
  /** Шаблон, из которого взят текущий состав программы. */
  signatureTemplateId?: string | null;
  /** Есть ли право вести шаблон подписей. */
  canEditTemplates?: boolean;
  /** Применить шаблон к программе (состав + ссылка на шаблон). */
  onApplyTemplate?: (id: string) => void;
  /** Сохранить текущий состав программы как шаблон по умолчанию. */
  onSaveAsTemplate?: (name: string) => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const { promptText } = useConfirm();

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
   * Кегль роли типографики или её запасной размер (роль «по ширине»).
   *
   * Для СТРОК запасной размер — базовый кегль программы (10 pt), а не общий
   * запасной размер роли: подсчёт листов в списке программ считается тем же
   * base-кеглем (`resolvePrintTypographySizes(…, PRODUCTION_PROGRAM_DEFAULT_FONT_SIZE_PT)`),
   * иначе «листов: 1» на экране разошлось бы с двумя листами на бумаге
   * (промт КАРМАНА #1059, п.5). Шапка и подвал — как в общей типографике.
   */
  const roleFontSize = useCallback(
    (role: 'docHeader' | 'row' | 'footer'): number => {
      const size = typography.roles[role].fontSizePt;
      if (size != null) return size;
      return role === 'row' ? PRODUCTION_PROGRAM_DEFAULT_FONT_SIZE_PT : PRINT_TYPOGRAPHY_AUTO_FALLBACK_PT[role];
    },
    [typography],
  );

  const [headerFontSize, setHeaderFontSize] = useState(() => roleFontSize('docHeader'));
  const [tableFontSize, setTableFontSize] = useState(() => roleFontSize('row'));
  const [signatureFontSize, setSignatureFontSize] = useState(() => roleFontSize('footer'));
  /** Правил ли оператор кегль руками: после этого настройка печати его не перебивает. */
  const fontTouchedRef = useRef(false);

  // Типографика могла прийти позже открытия окна: тогда кегли берём из неё —
  // но только пока оператор их не правил руками.
  useEffect(() => {
    if (!typographyReady || fontTouchedRef.current) return;
    setHeaderFontSize(roleFontSize('docHeader'));
    setTableFontSize(roleFontSize('row'));
    setSignatureFontSize(roleFontSize('footer'));
  }, [typographyReady, roleFontSize]);
  /** Выбранный в списке шаблон подписей (применяется кнопкой). */
  const [templateId, setTemplateId] = useState<string>('');

  // Слоты подписей документа: сохранённые оператором, иначе роли по умолчанию.
  const slots = useMemo(
    () => resolveProductionProgramSignatureSlots(props.input.signatureSlots ?? null),
    [props.input.signatureSlots],
  );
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

  /**
   * Имя шаблона спрашиваем СВОИМ диалогом программы (промт КАРМАНА #876, п.1).
   *
   * Системный `window.prompt` в окне Electron не работает: обработчик выходил по
   * «пустое имя — и всё», и кнопка «Сохранить как шаблон по умолчанию» молча
   * ничего не делала. Общий механизм подтверждений (`ConfirmContext`) работает
   * везде — как в `promptNomenclatureArticle`.
   */
  const saveAsTemplate = async () => {
    const name = await promptText({
      title: 'Название шаблона подписей',
      detail:
        'Шаблон сохранится под этим именем и появится в списке выбора. Имя можно поменять позже.',
      placeholder: 'Подписи ПП',
      confirmLabel: 'Сохранить',
    });
    if (name == null) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    props.onSaveAsTemplate?.(trimmed);
  };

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
                Добавьте, измените или уберите подпись — состав уходит в программу и печатается на
                бумаге. Галочка снимает подпись только с этой печати.
              </span>
              <PrintSignatureBlockEditor
                slots={slots}
                employees={props.input.employees ?? []}
                onChange={(next) => props.onSignatureSlotsChange?.(next)}
                suggestions={PRODUCTION_PROGRAM_SIGNATURE_SLOTS.map((def) => def.caption)}
                disabled={!props.onSignatureSlotsChange}
                printedIndexes={printedIndexes}
                onTogglePrinted={togglePrinted}
                rankKey="employee:production-program-signature"
              />
            </div>

            {props.canEditTemplates ? (
              <div style={{ display: 'grid', gap: 6 }}>
                <strong style={{ fontSize: 13 }}>Шаблон подписей</strong>
                <span style={{ fontSize: 12, color: 'var(--subtle)' }}>
                  Общий для завода набор подписей: применяется к программе одним движением и
                  подставляется в новые планы.
                </span>
                <select
                  data-pp-signature-template-select
                  value={templateId || props.signatureTemplateId || ''}
                  onChange={(e) => setTemplateId(String(e.target.value ?? ''))}
                  style={{ fontSize: 13, padding: 6, borderRadius: 6, border: '1px solid var(--border)' }}
                >
                  <option value="">— выберите шаблон —</option>
                  {(props.signatureTemplates ?? []).map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                      {tpl.isDefault ? ' (по умолчанию)' : ''}
                    </option>
                  ))}
                </select>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Button
                    variant="ghost"
                    data-pp-signature-template-apply
                    disabled={!(templateId || props.signatureTemplateId)}
                    onClick={() => {
                      const id = templateId || props.signatureTemplateId || '';
                      if (!id) return;
                      props.onApplyTemplate?.(id);
                    }}
                  >
                    Применить шаблон
                  </Button>
                  <Button
                    variant="ghost"
                    data-pp-signature-template-save-default
                    onClick={() => {
                      void saveAsTemplate();
                    }}
                  >
                    Сохранить как шаблон по умолчанию
                  </Button>
                </div>
              </div>
            ) : null}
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
