import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { SearchFieldOption } from '@matricarmz/shared';

import { Input } from './Input.js';
import { SearchFieldScope, resolveSearchFieldOption } from './SearchFieldPicker.js';
import { type SearchFieldChoice } from '../hooks/useSearchField.js';

/**
 * Поле поиска в панели кнопок списка (владелец 13.11.2026, промты КАРМАНА #9 и #13;
 * владелец 24.11.2026, промт #118 — ряд кнопок влево и мельче на планшете;
 * промт КАРМАНА #881 — ряд не прыгает, поле не занимает пустое место, «Искать везде»
 * больше не отдельная кнопка в ряду).
 *
 * Правило одно и общее для всех списков: **поле раздвигается при фокусе и сжимается
 * обратно без фокуса**. Пока оператор не начал печатать, поле занимает в ряду скромное
 * место; при фокусе оно накладывается поверх соседних кнопок — так в поле влезает
 * длинный запрос, а ряд кнопок не пересчитывается (пересчёт по спрятанным элементам
 * отдал бы нулевые ширины и схлопнул ряд в одну кнопку — см. комментарий в
 * `PageToolbar.tsx`).
 *
 * ⚠️ **Ширина свёрнутого поля — ОТ СОДЕРЖИМОГО, а не доля от ширины ряда**
 * (промт КАРМАНА #881). Прежде было `clamp(140px, 24%, 280px)` в стилях, и это была
 * замкнутая петля: процент резолвился против ШИРИНЫ ПУНКТА ряда (тот сам, у которого
 * ширина считается от содержимого), поле резервировало под себя ширину встроенного
 * поля (`size=20` — 182 px), а при фокусе уходило из потока (`position: absolute`) —
 * пункт схлопывался, и соседняя кнопка («Искать везде») переносилась на вторую строку
 * ВНУТРИ пункта. Ряд от этого прыгал: высота 35 → 68 px, все кнопки смещались на
 * 16 px вниз. Теперь ширину поля задаёт содержимое (подсказка поля) — она не зависит
 * от ширины окна и не меняется при вводе, уходе из поля и пересчёте ряда.
 *
 * Отдельной кнопки «Искать везде» в ряду больше нет (промт КАРМАНА #881): выбор поля
 * живёт внутри поля — переключатель слева и правая кнопка мыши по полю.
 */

/** Потолок развёрнутого поля: больше — уже не поиск, а полоса во всю окна. */
const MAX_WIDTH = 480;
/** Резерв под кнопку «⋯» у края ряда: развёрнутое поле её не закрывает. */
const MENU_RESERVE = 54;
/** Высота поля — держим и когда поле ушло в накладку (в потоке его тогда нет). */
const FIELD_HEIGHT = 'var(--ui-input-height, 28px)';
/** Постоянный пустой список — чтобы мемои не пересчитывались на каждом рендере. */
const NO_OPTIONS: SearchFieldOption[] = [];

/**
 * Обрезать подсказку поля по месту, не разрывая слово.
 *
 * Подсказка вроде «Поиск по всем данным двигателя (и внутри карточек)…» длиннее, чем
 * место в ряду. Обрезать её надо по границе слова: обрезанная по середине подсказка
 * читается как поломка, а целая — как подсказка. Полный текст остаётся в подсказке
 * (tooltip) поля.
 */
export function fitPlaceholder(text: string, room: number, measure: (sample: string) => number): string {
  const clean = text.trim();
  if (!clean) return '';
  if (!Number.isFinite(room) || room <= 0) return clean;
  if (measure(clean) <= room) return clean;
  const words = clean.split(/\s+/);
  let fitted = '';
  for (let i = 1; i <= words.length; i += 1) {
    const candidate = `${words.slice(0, i).join(' ')}…`;
    if (measure(candidate) > room) break;
    fitted = candidate;
  }
  return fitted || '…';
}

export function ToolbarSearchField(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  /** Поля текущей сущности — из них переключатель и предлагает выбор. */
  fieldOptions?: SearchFieldOption[];
  /** Выбранное поле; `null` — «искать везде». */
  fieldChoice?: SearchFieldChoice | null;
  onSelectField?: (choice: SearchFieldChoice | null) => void;
}) {
  const [expandedWidth, setExpandedWidth] = useState<number | null>(null);
  const [collapsedWidth, setCollapsedWidth] = useState<number | null>(null);
  const [scopeWidth, setScopeWidth] = useState(0);
  const [fittedPlaceholder, setFittedPlaceholder] = useState<string | null>(null);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const probeRef = useRef<HTMLSpanElement | null>(null);
  const scopeRef = useRef<HTMLButtonElement | null>(null);

  const options = props.fieldOptions ?? NO_OPTIONS;
  const optionKey = options.map((o) => `${o.kind}|${o.id}`).join(',');
  const chosen = useMemo(
    () => resolveSearchFieldOption(options, props.fieldChoice ?? null),
    // optionKey — стабильный признак набора полей: сам массив может приходить новым.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [optionKey, props.fieldChoice],
  );
  const hasScope = options.length > 0;

  /** Ширина текста — той же пробой, что и замер поля. */
  const measureText = useCallback((sample: string) => {
    const probe = probeRef.current;
    if (!probe) return 0;
    probe.textContent = sample;
    return probe.getBoundingClientRect().width;
  }, []);

  /**
   * Ширина свёрнутого поля — от подсказки поля (её реальная ширина) и ширины
   * переключателя. Ни от ширины ряда, ни от ширины окна она не зависит: потому ряд
   * не прыгает ни при вводе, ни при уходе из поля, ни при пересчёте.
   */
  useLayoutEffect(() => {
    const probe = probeRef.current;
    const input = inputRef.current;
    const wrap = wrapRef.current;
    if (!probe || !input || !wrap) return;
    const cs = getComputedStyle(input);
    // Проба меряет текст ТЕМ ЖЕ шрифтом, что и поле.
    probe.style.fontSize = cs.fontSize;
    probe.style.fontFamily = cs.fontFamily;
    probe.style.fontWeight = cs.fontWeight;
    probe.style.fontStyle = cs.fontStyle;
    probe.style.letterSpacing = cs.letterSpacing;
    // Плюс «обвязка» поля: отступы и рамка — из стилей самого поля, без констант.
    const chrome = (['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'] as const).reduce(
      (sum, key) => sum + (parseFloat(cs[key]) || 0),
      0,
    );
    const scope = scopeRef.current?.getBoundingClientRect().width ?? 0;
    // Потолок поля — из стилей (`.mx-toolbar-search`), компонент его не дублирует.
    const maxWidth = parseFloat(getComputedStyle(wrap).maxWidth);
    const room = Number.isFinite(maxWidth) ? maxWidth - chrome - scope : Number.POSITIVE_INFINITY;
    const fitted = fitPlaceholder(props.placeholder ?? '', room, measureText);
    setFittedPlaceholder(fitted);
    setScopeWidth(scope);
    setCollapsedWidth(Math.ceil(measureText(fitted) + chrome + scope));
  }, [props.placeholder, optionKey, chosen?.kind, chosen?.id, measureText]);

  const expand = useCallback(() => {
    const wrap = wrapRef.current;
    const row = wrap?.closest('[data-page-toolbar]');
    if (!wrap || !row) return;
    const rowRect = row.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    // Слева — край ряда, справа — кнопка «⋯»: поле может закрыть всё между ними.
    const left = wrapRect.left - rowRect.left - row.clientLeft;
    const room = row.clientWidth - left - MENU_RESERVE;
    const collapsed = Math.round(wrapRect.width);
    setExpandedWidth(Math.max(collapsed, Math.min(MAX_WIDTH, Math.round(room))));
  }, []);

  const placeholder = fittedPlaceholder ?? props.placeholder;

  return (
    <span
      ref={wrapRef}
      data-toolbar-search
      data-toolbar-search-expanded={expandedWidth != null ? 'on' : 'off'}
      className="mx-toolbar-search"
      style={{
        // Обёртка — containing block накладки: развёрнутое поле растёт вправо от своего места.
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        minWidth: 0,
        height: FIELD_HEIGHT,
        // Ширина — от содержимого (см. замер выше). Потолок и пол — в стилях.
        width: collapsedWidth ?? undefined,
      }}
      onContextMenu={(event) => {
        // Правая кнопка по полю — тот же выбор поля, что и переключатель слева.
        if (!hasScope) return;
        event.preventDefault();
        event.stopPropagation();
        scopeRef.current?.click();
      }}
    >
      {hasScope ? (
        <SearchFieldScope
          options={options}
          choice={props.fieldChoice ?? null}
          onSelect={props.onSelectField ?? (() => {})}
          buttonRef={scopeRef}
        />
      ) : null}
      <Input
        ref={inputRef}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={props.ariaLabel}
        // Полный текст подсказки — в подсказке поля: обрезанную часть видно при наведении.
        title={props.value || props.placeholder || undefined}
        onKeyDown={(e) => {
          // Escape убирает курсор из поиска и возвращает ряд — как в любом поле с отменой.
          if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
          props.onKeyDown?.(e);
        }}
        onFocus={expand}
        onBlur={() => setExpandedWidth(null)}
        style={
          expandedWidth != null
            ? {
                position: 'absolute',
                // Развёрнутое поле начинается после переключателя — он остаётся видимым.
                left: scopeWidth,
                top: 0,
                width: Math.max(0, expandedWidth - scopeWidth),
                height: FIELD_HEIGHT,
                zIndex: 5,
              }
            : { flex: '1 1 auto', minWidth: 0, width: 'auto' }
        }
      />
      {/* Проба для замера подсказки: та же ширина шрифта, что у поля, — из его стилей. */}
      <span
        ref={probeRef}
        aria-hidden="true"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          visibility: 'hidden',
          pointerEvents: 'none',
          whiteSpace: 'pre',
        }}
      />
    </span>
  );
}
