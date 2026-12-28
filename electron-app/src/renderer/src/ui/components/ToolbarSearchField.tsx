import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { SearchFieldOption } from '@matricarmz/shared';

import { Input } from './Input.js';
import { SearchFieldScope, resolveSearchFieldOption } from './SearchFieldPicker.js';
import { SearchModeToggle } from './SearchModeToggle.js';
import { type SearchFieldChoice } from '../hooks/useSearchField.js';

/**
 * Поле поиска в панели кнопок списка (владелец 13.11.2026, промты КАРМАНА #9 и #13;
 * владелец 24.11.2026, промт #118 — ряд кнопок влево и мельче на планшете;
 * промт КАРМАНА #881 — ряд не прыгает, «Искать везде» больше не отдельная кнопка в ряду;
 * заказ владельца 10.12.2026 — правая кнопка мыши в поле даёт обычное контекстное меню,
 * а выбор поля — только по кнопке «Везде»; владелец 29.12.2026 — поле больше не
 * «всплывает» над рядом, а остаётся на месте своего слота).
 *
 * **Правило одно и общее для всех списков: поле НИКОГДА не конфликтует с кнопками ряда.**
 * Пока оператор не печатает, поле занимает в ряду скромное место (ширина — от подсказки
 * поля, не от ширины ряда). При фокусе поле **остаётся на месте своего слота** (владелец
 * 29.12.2026: «нужно зафиксировать в том месте, где оно находится, чтобы там на месте всё
 * забивалось, чтоб оно не прыгало»): карточка уходит из потока (`position: fixed`), чтобы
 * ряд не пересчитывался (пересчёт по спрятанным элементам отдал бы нулевые ширины и
 * схлопнул ряд в одну кнопку — см. комментарий в `PageToolbar.tsx`), но её `left`/`top`
 * равны слоту. Прежнее «всплытие над рядом» (прыжок наверх, поверх фильтров и шапки)
 * убрано по заказу владельца.
 *
 * ⚠️ **Ширина свёрнутого поля — ОТ СОДЕРЖИМОГО, а не доля от ширины ряда**
 * (промт КАРМАНА #881). Прежде было `clamp(140px, 24%, 280px)` в стилях, и это была
 * замкнутая петля: процент резолвился против ШИРИНЫ ПУНКТА ряда (тот сам, у которого
 * ширина считается от содержимого), поле резервировало под себя ширину встроенного
 * поля (`size=20` — 182 px), а при фокусе уходило из потока (`position: absolute`) —
 * пункт схлопывался, и соседняя кнопка переносилась на вторую строку ВНУТРИ пункта.
 * Ряд от этого прыгал: высота 35 → 68 px, все кнопки смещались на 16 px вниз. Теперь
 * ширину поля задаёт содержимое (подсказка поля) — она не зависит от ширины окна и не
 * меняется при вводе, уходе из поля и пересчёте ряда.
 *
 * **Карточка — перетаскиваемая.** Ручка слева тянет поле в любое место окна (владелец
 * 10.12.2026: «может быть, его куда-то… передвигать, наверное, можно было… или просто
 * в пустом месте где-то плавать»). Положение живёт до конца сессии (`sessionStorage`),
 * поэтому припаркованное поле остаётся там, куда его оттащили. Клик по ручке без
 * перетаскивания возвращает поле на место по умолчанию (место слота).
 *
 * **Правая кнопка мыши в поле — обычное контекстное меню браузера** (владелец
 * 10.12.2026): оператор вставляет скопированный текст из буфера. Выбор поля («Везде»)
 * открывается ТОЛЬКО кнопкой переключателя — правой кнопкой поле больше не перехватывается.
 */

/** Потолок плавающего поля: больше — уже не поиск, а полоса во всю окна. */
const MAX_WIDTH = 480;
/** Запас от края окна — поле не прилипает к кромке. */
const EDGE = 8;
/** Ширина ручки перетаскивания — входит в ширину всплывшего поля. */
const GRIP_WIDTH = 18;
/** Высота поля — держим и когда поле ушло из потока ряда. */
const FIELD_HEIGHT = 'var(--ui-input-height, 28px)';
/** Постоянный пустой список — чтобы мемои не пересчитывались на каждом рендере. */
const NO_OPTIONS: SearchFieldOption[] = [];
/** Ключ парковки поля: положение живёт до конца сессии. */
const PARK_KEY = 'mx:toolbar-search-park';

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

/** Припаркованное положение поля — читаем из sessionStorage (переживает переходы по спискам). */
function readPark(): { left: number; top: number } | null {
  try {
    const raw = sessionStorage.getItem(PARK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { left?: unknown; top?: unknown };
    if (typeof parsed.left !== 'number' || typeof parsed.top !== 'number') return null;
    return { left: parsed.left, top: parsed.top };
  } catch {
    return null;
  }
}

function writePark(park: { left: number; top: number } | null): void {
  try {
    if (park) sessionStorage.setItem(PARK_KEY, JSON.stringify(park));
    else sessionStorage.removeItem(PARK_KEY);
  } catch {
    // Приватный режим или запрет хранилища — парковка просто не переживёт перезагрузку.
  }
}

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
  /** Режим поиска и тумблер: кнопка живёт внутри всплывшего поля (T6, вариант 3). */
  searchSimilar?: boolean;
  onToggleSearchMode?: () => void;
}) {
  const [collapsedWidth, setCollapsedWidth] = useState<number | null>(null);
  const [scopeWidth, setScopeWidth] = useState(0);
  const [modeWidth, setModeWidth] = useState(0);
  const [chromeWidth, setChromeWidth] = useState(0);
  const [textWidth, setTextWidth] = useState(0);
  const [fittedPlaceholder, setFittedPlaceholder] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [box, setBox] = useState<{ left: number; top: number; width: number } | null>(null);
  const [park, setPark] = useState<{ left: number; top: number } | null>(() => readPark());

  const slotRef = useRef<HTMLSpanElement | null>(null);
  const cardRef = useRef<HTMLSpanElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const probeRef = useRef<HTMLSpanElement | null>(null);
  const scopeRef = useRef<HTMLButtonElement | null>(null);
  const modeRef = useRef<HTMLSpanElement | null>(null);
  const dragRef = useRef<{ pointerId: number; dx: number; dy: number; moved: boolean } | null>(null);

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
    const wrap = slotRef.current;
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
    setChromeWidth(chrome);
    setCollapsedWidth(Math.min(maxWidth, Math.ceil(measureText(fitted) + chrome + scope)));
    // Ширина набранного текста — по ней всплывшее поле растягивается (владелец
    // 10.12.2026: «если слишком много вставляется в поле информации, тогда немножко
    // увеличить его можно»).
    setTextWidth(Math.ceil(measureText(props.value ?? '')));
  }, [props.placeholder, props.value, optionKey, chosen?.kind, chosen?.id, measureText]);

  /** Ширина кнопки «≈ Похожие», когда она показана внутри всплывшего поля. */
  useLayoutEffect(() => {
    setModeWidth(expanded && props.onToggleSearchMode ? (modeRef.current?.getBoundingClientRect().width ?? 0) : 0);
  }, [expanded, props.onToggleSearchMode, props.searchSimilar]);

  /** Ширина всплывшего поля: по набранному тексту, но не шире потолка. */
  const expandedWidth = useMemo(() => {
    const base = collapsedWidth ?? 0;
    const need = scopeWidth + modeWidth + textWidth + chromeWidth + GRIP_WIDTH;
    return Math.max(base, Math.min(MAX_WIDTH, need));
  }, [collapsedWidth, scopeWidth, modeWidth, textWidth, chromeWidth]);

  /**
   * Место плавающего поля. Ряд кнопок при этом не трогаем: карточка ушла из потока,
   * а её слот в ряду сохраняет прежнюю ширину — ряд не прыгает.
   */
  useLayoutEffect(() => {
    if (!expanded) {
      setBox(null);
      return;
    }
    const slot = slotRef.current;
    const card = cardRef.current;
    if (!slot || !card) return;

    const place = () => {
      const s = slot.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      const height = c.height || 28;
      let left: number;
      let top: number;
      let width: number;
      if (park) {
        // Припаркованное поле живёт там, куда его оттащили.
        width = Math.min(expandedWidth, Math.max(0, window.innerWidth - EDGE * 2));
        left = clamp(park.left, EDGE, Math.max(EDGE, window.innerWidth - width - EDGE));
        top = clamp(park.top, EDGE, Math.max(EDGE, window.innerHeight - height - EDGE));
      } else {
        // Владелец 29.12.2026: поле остаётся ровно на месте своего слота и растёт вправо
        // в пределах окна — не уезжает наверх, на фильтры и шапку.
        left = clamp(s.left, EDGE, Math.max(EDGE, window.innerWidth - EDGE));
        top = clamp(s.top, EDGE, Math.max(EDGE, window.innerHeight - height - EDGE));
        width = Math.min(expandedWidth, Math.max(0, window.innerWidth - left - EDGE));
      }
      setBox((prev) =>
        prev && prev.left === left && prev.top === top && prev.width === width ? prev : { left, top, width },
      );
    };

    place();
    // Ряд и окно ездят — поле обязано ехать за ними.
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [expanded, park, expandedWidth]);

  /** Новое место поля из указателя — с прижимом к краям окна. */
  const parkFromEvent = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    const card = cardRef.current;
    if (!drag || !card) return null;
    const rect = card.getBoundingClientRect();
    return {
      left: clamp(event.clientX - drag.dx, EDGE, Math.max(EDGE, window.innerWidth - rect.width - EDGE)),
      top: clamp(event.clientY - drag.dy, EDGE, Math.max(EDGE, window.innerHeight - rect.height - EDGE)),
    };
  }, []);

  const onGripDown = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      // Ручка тянет поле, а не выбирает текст в нём и не уводит курсор из поля.
      event.preventDefault();
      event.stopPropagation();
      const card = cardRef.current;
      if (!card) return;
      const rect = card.getBoundingClientRect();
      dragRef.current = {
        pointerId: event.pointerId,
        dx: event.clientX - rect.left,
        dy: event.clientY - rect.top,
        moved: false,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [],
  );

  const onGripMove = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      drag.moved = true;
      const next = parkFromEvent(event);
      if (next) setPark(next);
    },
    [parkFromEvent],
  );

  const onGripUp = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (!drag.moved) {
        // Клик без перетаскивания — вернуть поле на место по умолчанию.
        setPark(null);
        writePark(null);
        return;
      }
      const next = parkFromEvent(event);
      if (next) {
        setPark(next);
        writePark(next);
      }
    },
    [parkFromEvent],
  );

  const placeholder = fittedPlaceholder ?? props.placeholder;

  return (
    <span
      ref={slotRef}
      data-toolbar-search-slot
      className="mx-toolbar-search"
      style={{
        // Слот в ряду: держит ширину поля, когда карточка всплыла. Поэтому ряд
        // кнопок не прыгает ни при фокусе, ни при перетаскивании поля.
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        minWidth: 0,
        height: FIELD_HEIGHT,
        width: collapsedWidth ?? undefined,
      }}
    >
      <span
        ref={cardRef}
        data-toolbar-search
        data-toolbar-search-expanded={expanded ? 'on' : 'off'}
        className="mx-toolbar-search-card"
        style={
          expanded && box
            ? {
                // Всплывшее поле: вне потока ряда и над ним — ни одна кнопка ряда
                // не перекрывается и ни одна не сдвигается.
                position: 'fixed',
                left: box.left,
                top: box.top,
                width: box.width,
                height: FIELD_HEIGHT,
                zIndex: 900,
                display: 'inline-flex',
                alignItems: 'center',
                minWidth: 0,
              }
            : {
                display: 'inline-flex',
                alignItems: 'center',
                minWidth: 0,
                width: '100%',
                height: FIELD_HEIGHT,
              }
        }
      >
        {expanded ? (
          <button
            type="button"
            data-toolbar-search-grip
            title="Перетащить поле поиска. Нажмите без перетаскивания — вернуть на место"
            aria-label="Перетащить поле поиска"
            onPointerDown={onGripDown}
            onPointerMove={onGripMove}
            onPointerUp={onGripUp}
            onPointerCancel={onGripUp}
            style={{
              flex: '0 0 auto',
              width: GRIP_WIDTH,
              height: FIELD_HEIGHT,
              marginRight: 2,
              padding: 0,
              border: 'none',
              background: 'transparent',
              color: 'var(--muted)',
              fontSize: 13,
              lineHeight: 1,
              cursor: 'grab',
              touchAction: 'none',
            }}
          >
            ⠿
          </button>
        ) : null}
        {hasScope ? (
          <SearchFieldScope
            options={options}
            choice={props.fieldChoice ?? null}
            onSelect={props.onSelectField ?? (() => {})}
            buttonRef={scopeRef}
          />
        ) : null}
        {expanded && props.onToggleSearchMode ? (
          <span
            ref={modeRef}
            onMouseDown={(event) => event.preventDefault()}
            style={{ flex: '0 0 auto', marginRight: 2 }}
          >
            <SearchModeToggle
              compact
              similar={props.searchSimilar === true}
              onToggle={props.onToggleSearchMode}
            />
          </span>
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
          onFocus={() => setExpanded(true)}
          onBlur={() => setExpanded(false)}
          style={{ flex: '1 1 auto', minWidth: 0, width: 'auto' }}
        />
      </span>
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
