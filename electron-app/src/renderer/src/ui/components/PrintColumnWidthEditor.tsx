import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { mmToPx, PRINT_MIN_COLUMN_MM, pxToMm } from '@matricarmz/shared';

import {
  columnWidthsOverflowMm,
  moveColumnBoundaryMm,
  roundColumnWidthsMm,
  setColumnWidthMm,
} from '../utils/printColumnWidths.js';

/**
 * Единый редактор ширины колонок печатной формы — перетаскивание мышью.
 *
 * ЗАДАЧА ВЛАДЕЛЬЦА (09.12.2026): «передвинуть ширину колонок руками, чтобы мышкой
 * можно было передвинуть… чтобы всю структуру документа можно было подредактировать».
 *
 * Как это работает:
 *
 *  · сверху — полоса листа: колонки в масштабе 1:1 (миллиметры → пиксели), между
 *    соседними колонками — разделитель, который тянется мышью;
 *  · тянем разделитель — левая колонка становится уже, правая — шире; СУММА ширин
 *    всё время равна полосе набора, поэтому таблица никогда не уедет за край
 *    листа (ровно то, из-за чего колонка «№» уезжала в многоточие);
 *  · под полосой — точные значения в миллиметрах (можно править и цифрами) и
 *    галочка «печатать» у каждой колонки (снятая колонка не печатается вовсе);
 *  · колонки, которым места не хватило, подсвечены — оператор видит, что
 *    «не влезает», ещё до печати.
 *
 * Почему миллиметры, а не «знаки» или пиксели: вся геометрия печати в программе
 * живёт в миллиметрах (`printSheet.ts`, `listPrintLayout`, раскладка ПП). Редактор
 * не должен заводить вторую систему координат — иначе расхождение «модель ↔ бумага»
 * вернётся (его чинили уже дважды).
 */

/** Колонка в редакторе ширин. */
export type PrintColumnWidthEditorColumn = {
  /** Идентификатор колонки — по нему шаблон её находит. */
  id: string;
  /** Название глазами оператора. */
  label: string;
  /** Текущая ширина, мм. */
  widthMm: number;
  /** Печатать ли колонку. */
  enabled: boolean;
  /** Ширина, посчитанная раскладкой (основа, если в шаблоне ничего не задано). */
  baseWidthMm?: number;
  /** Значение не влезает в колонку — на бумаге будет многоточие. */
  overflowing?: boolean;
};

type DragState = {
  /** Индекс колонки слева от разделителя. */
  index: number;
  /** Начальная позиция мыши, px. */
  startX: number;
  /** Ширины на момент начала перетаскивания, мм. */
  startWidths: number[];
};

/** Насколько один щелчок стрелкой меняет ширину, мм. */
const KEY_STEP_MM = 1;
const KEY_STEP_BIG_MM = 5;

export function PrintColumnWidthEditor(props: {
  columns: readonly PrintColumnWidthEditorColumn[];
  /** Полоса набора листа, мм: сумма ширин держится равной ей. */
  stripWidthMm: number;
  onChange: (columns: PrintColumnWidthEditorColumn[]) => void;
  disabled?: boolean;
  /** Подпись над редактором. */
  title?: string;
}) {
  const { columns, stripWidthMm, onChange, disabled } = props;
  const [drag, setDrag] = useState<DragState | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);

  const enabledColumns = useMemo(() => columns.filter((c) => c.enabled), [columns]);

  /** Применить новые ширины: сумма держится равной полосе набора. */
  const applyWidths = useCallback(
    (nextWidths: number[]) => {
      if (nextWidths.length !== columns.length) return;
      onChange(
        columns.map((c, i) => ({
          ...c,
          widthMm: roundColumnWidthsMm([nextWidths[i] ?? c.widthMm])[0]!,
        })),
      );
    },
    [columns, onChange],
  );

  /** Перенос ширины между соседними колонками: delta — в миллиметрах. */
  const moveBoundary = useCallback(
    (index: number, deltaMm: number, startWidths?: number[]) => {
      const widths = startWidths ?? columns.map((c) => c.widthMm);
      applyWidths(moveColumnBoundaryMm(widths, index, deltaMm));
    },
    [applyWidths, columns],
  );

  // Перетаскивание мышью: движение считаем от начала, а не от прошлой точки —
  // иначе при быстром движении накапливается ошибка и колонка «уезжает».
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: MouseEvent) => {
      const deltaMm = pxToMm(e.clientX - drag.startX);
      moveBoundary(drag.index, deltaMm, drag.startWidths);
    };
    const onUp = () => setDrag(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [drag, moveBoundary]);

  const startDrag = (index: number) => (e: React.MouseEvent) => {
    if (disabled) return;
    e.preventDefault();
    setDrag({ index, startX: e.clientX, startWidths: columns.map((c) => c.widthMm) });
  };

  const onHandleKeyDown = (index: number) => (e: React.KeyboardEvent) => {
    if (disabled) return;
    const step = e.shiftKey ? KEY_STEP_BIG_MM : KEY_STEP_MM;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      moveBoundary(index, -step);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      moveBoundary(index, step);
    }
  };

  const setWidth = (index: number, widthMm: number) => {
    applyWidths(setColumnWidthMm(columns.map((c) => c.widthMm), index, widthMm));
  };

  const toggleEnabled = (id: string) => {
    onChange(columns.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c)));
  };

  const reset = () => {
    onChange(
      columns.map((c) => ({
        ...c,
        widthMm: c.baseWidthMm ?? c.widthMm,
      })),
    );
  };

  const totalMm = columns.reduce((sum, c) => sum + (c.enabled ? c.widthMm : 0), 0);
  const overflowMm = enabledColumns.length ? columnWidthsOverflowMm(
    enabledColumns.map((c) => c.widthMm),
    stripWidthMm,
  ) : 0;

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {props.title ? (
        <div style={{ fontSize: 13, fontWeight: 600 }}>{props.title}</div>
      ) : null}

      {/* Полоса листа: колонки в масштабе 1:1, между ними — разделители. */}
      <div
        ref={stripRef}
        style={{
          display: 'flex',
          alignItems: 'stretch',
          width: '100%',
          overflow: 'hidden',
          border: '1px solid var(--border, #e5e7eb)',
          borderRadius: 6,
          background: '#fff',
          minHeight: 56,
        }}
      >
        {columns.map((c, index) => {
          const handleBefore = index > 0;
          const boxWidth = c.enabled ? Math.max(6, mmToPx(c.widthMm)) : 0;
          return (
            <React.Fragment key={c.id}>
              {handleBefore ? (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={`Граница между колонками: ${columns[index - 1]?.label ?? ''} и ${c.label}`}
                  tabIndex={disabled ? -1 : 0}
                  onMouseDown={startDrag(index - 1)}
                  onKeyDown={onHandleKeyDown(index - 1)}
                  style={{
                    width: 7,
                    flex: '0 0 7px',
                    cursor: disabled ? 'not-allowed' : 'col-resize',
                    background: drag?.index === index - 1 ? '#2563eb' : '#dbe3f4',
                    borderLeft: '1px solid #fff',
                    borderRight: '1px solid #fff',
                  }}
                />
              ) : null}
              <div
                title={`${c.label} — ${c.widthMm} мм`}
                style={{
                  width: boxWidth,
                  flex: `0 0 ${boxWidth}px`,
                  minWidth: 0,
                  overflow: 'hidden',
                  padding: '4px 2px',
                  textAlign: 'center',
                  fontSize: 10,
                  lineHeight: 1.15,
                  color: c.enabled ? '#0b1220' : '#9ca3af',
                  background: c.overflowing ? '#fee2e2' : c.enabled ? '#f8fafc' : '#f3f4f6',
                  textDecoration: c.enabled ? 'none' : 'line-through',
                }}
              >
                {c.label}
              </div>
            </React.Fragment>
          );
        })}
      </div>

      <div style={{ fontSize: 11, color: 'var(--subtle)' }}>
        Потяните разделитель между колонками мышью (или стрелками, когда разделитель в фокусе) —
        ширина колонок поменяется, сумма останется равной полосе набора ({stripWidthMm} мм).
        {' '}Сейчас сумма ширин печатаемых колонок — {Math.round(totalMm * 10) / 10} мм.
      </div>

      {overflowMm > 0.5 ? (
        <div style={{ fontSize: 12, color: '#991b1b', background: '#fee2e2', border: '1px solid #fecaca', borderRadius: 6, padding: '6px 8px' }}>
          Ширины не помещаются в полосу набора: лишних {overflowMm.toFixed(1)} мм. Лист уедет под обрез —
          уменьшите колонку или снимите лишнюю.
        </div>
      ) : null}

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr style={{ textAlign: 'left', color: 'var(--subtle)' }}>
            <th style={{ padding: '2px 4px' }}>Колонка</th>
            <th style={{ padding: '2px 4px', width: 90 }}>Ширина, мм</th>
            <th style={{ padding: '2px 4px', width: 70 }}>Печатать</th>
          </tr>
        </thead>
        <tbody>
          {columns.map((c, index) => (
            <tr key={c.id}>
              <td style={{ padding: '2px 4px' }}>
                <span style={{ color: c.enabled ? undefined : '#9ca3af' }}>{c.label}</span>
                {c.overflowing ? (
                  <span style={{ marginLeft: 6, color: '#991b1b', fontSize: 11 }}>не влезает</span>
                ) : null}
              </td>
              <td style={{ padding: '2px 4px' }}>
                <input
                  type="number"
                  step="0.5"
                  min={PRINT_MIN_COLUMN_MM}
                  value={Math.round(c.widthMm * 10) / 10}
                  disabled={disabled || !c.enabled}
                  onChange={(e) => setWidth(index, Number(e.target.value) || PRINT_MIN_COLUMN_MM)}
                  style={{ width: '100%', padding: '2px 4px' }}
                />
              </td>
              <td style={{ padding: '2px 4px' }}>
                <input
                  type="checkbox"
                  checked={c.enabled}
                  disabled={disabled}
                  onChange={() => toggleEnabled(c.id)}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div>
        <button
          type="button"
          disabled={disabled}
          onClick={reset}
          style={{ padding: '4px 10px', border: '1px solid #cbd5f5', background: '#fff', borderRadius: 6, cursor: disabled ? 'not-allowed' : 'pointer' }}
        >
          Вернуть ширины раскладки
        </button>
      </div>
    </div>
  );
}
