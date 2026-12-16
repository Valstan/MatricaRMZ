import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ComponentSuggestionsHintButton,
  ComponentSuggestionsPopupHeader,
  useComponentSuggestionSuppress,
} from './componentSuggestionHints.js';
import { useSuggestionDropdown } from '../hooks/useSuggestionDropdown.js';
import { buildLookupHighlightParts, normalizeLookupCompact, normalizeLookupText, rankLookupOptions } from '../utils/searchMatching.js';
import { usePickerRank } from '../hooks/usePickerRank.js';

export type SearchSelectOption = {
  id: string;
  label: string;
  hintText?: string;
  searchText?: string;
  /**
   * Строка видна, но выбрать её нельзя. Так показывают уволенных сотрудников (владелец
   * 20.10.2026): скрыть — значит потерять историю выдач, а дать выбрать — завести карточку
   * на человека, которого в цеху нет.
   */
  disabled?: boolean;
  /**
   * Значения ячеек колонок строки — по позициям колонок из `columnHeaders`.
   *
   * Нужно там, где по варианту нужно показать РАЗНЫЕ поля (заказ владельца
   * 10.12.2026: номер двигателя, марка, код договора, поставщик). Без колонок
   * строка показывается по-старому — крупной подписью и подсказкой.
   */
  columns?: string[];
  /** Подпись под строкой колонок — для вариантов, чьи данные в колонки не влезли. */
  subLabel?: string;
};

/** Шапка колонок строки меню: подпись и ширина колонки (в пикселях). */
export type SearchSelectColumnHeader = { label: string; width?: number };

type SourceLabel = 'database' | 'current' | 'autocomplete';

function formatCreateError(error: unknown): string {
  const raw = String(error ?? '').trim();
  if (!raw) return 'Не удалось создать элемент';
  return raw.replace(/^Error:\s*/i, '').trim() || 'Не удалось создать элемент';
}

function sourceBadge(label: SourceLabel): React.ReactNode {
  const styles: Record<SourceLabel, React.CSSProperties> = {
    database: { fontSize: 10, color: '#6b7280', background: '#f3f4f6', padding: '1px 5px', borderRadius: 4 },
    current: { fontSize: 10, color: '#2563eb', background: '#dbeafe', padding: '1px 5px', borderRadius: 4 },
    autocomplete: { fontSize: 10, color: '#059669', background: '#d1fae5', padding: '1px 5px', borderRadius: 4 },
  };
  const text: Record<SourceLabel, string> = {
    database: 'БД',
    current: 'Текущее',
    autocomplete: 'Авто',
  };
  return <span style={styles[label]}>{text[label]}</span>;
}

/** Сколько подсказок участвует в ранжировании (данные из переданного массива options). */
const MAX_RANKED_OPTIONS = 15;
/** Видимая высота списка — ~5 строк, остальное через прокрутку. */
const VISIBLE_ROWS_CAP = 5;
const ROW_APPROX_PX = 42;
const listViewportMaxPx = VISIBLE_ROWS_CAP * ROW_APPROX_PX;
const POPUP_HEADER_PX = 32;

export function SearchSelect(props: {
  value: string | null;
  options: SearchSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  showAllWhenEmpty?: boolean;
  emptyQueryLimit?: number;
  query?: string;
  onQueryChange?: (next: string) => void;
  onInputBlur?: (query: string) => void;
  inputRef?: React.Ref<HTMLInputElement>;
  onChange: (next: string | null) => void;
  onCreate?: (label: string) => Promise<string | null>;
  createLabel?: string;
  /**
   * Шапка колонок строки меню. Задана — варианты с `columns` показываются
   * колонками (заказ владельца 10.12.2026: в меню выбора двигателя нужны номер
   * двигателя, марка, код договора и поставщик). Не задана — всё как было.
   */
  columnHeaders?: SearchSelectColumnHeader[];
  /**
   * Точка выбора для рейтинга «кого/что оператор выбирает чаще» (§D4). Задан — часто
   * выбираемые поднимаются наверх, и каждый выбор поднимает счётчик. Не задан — порядок
   * ровно тот, что пришёл от вызывающего. Тот же проп есть у `EntityReferenceField`.
   */
  rankKey?: string;
}) {
  const disabled = props.disabled === true;
  const rank = usePickerRank(props.rankKey);
  // Рейтинг переставляет опции ДО списка: при пустом запросе виден только его первый десяток,
  // и нужный человек иначе в этот десяток не попадал. При набранном запросе порядок держит
  // поиск, рейтинг там разводит только равные совпадения.
  const options = useMemo(() => rank.rankOptions(props.options), [props.options, rank]);
  const dropdown = useSuggestionDropdown(options);
  // Hoisted so the effects below can depend on the setters themselves instead of the
  // whole `dropdown` object (which is a fresh object on every render). Both are raw
  // useState setters from useSuggestionDropdown, so they are referentially stable.
  const setDropdownQuery = dropdown.setQuery;
  const setDropdownActiveIdx = dropdown.setActiveIdx;
  const hints = useComponentSuggestionSuppress();
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  function assignInputRef(node: HTMLInputElement | null) {
    searchInputRef.current = node;
    const forwarded = props.inputRef;
    if (typeof forwarded === 'function') forwarded(node);
    else if (forwarded) (forwarded as React.MutableRefObject<HTMLInputElement | null>).current = node;
  }

  const openDropdown = useCallback(() => {
    if (disabled || hints.suppressed) return;
    dropdown.setOpen(true);
  }, [disabled, dropdown, hints.suppressed]);

  const hideSuggestions = useCallback(() => {
    hints.suppress();
    dropdown.closeDropdown();
    searchInputRef.current?.focus();
  }, [dropdown, hints]);

  const selected = useMemo(() => {
    if (!props.value) return null;
    return options.find((o) => o.id === props.value) ?? null;
  }, [options, props.value]);

  const normalizedQuery = useMemo(() => normalizeLookupText(dropdown.query), [dropdown.query]);

  const similarMatches = useMemo(() => {
    if (!normalizedQuery) return [];
    return rankLookupOptions(options, normalizedQuery).slice(0, MAX_RANKED_OPTIONS);
  }, [normalizedQuery, options]);

  const showAllWhenEmpty = props.showAllWhenEmpty !== false;

  const emptyQueryItems = useMemo(() => {
    if (normalizedQuery) return [];
    if (!showAllWhenEmpty) return [];
    const limit = Math.max(1, Math.min(500, Math.trunc(Number(props.emptyQueryLimit ?? MAX_RANKED_OPTIONS))));
    return options.slice(0, limit).map((option) => ({ option, source: 'database' as SourceLabel }));
  }, [normalizedQuery, props.emptyQueryLimit, options, showAllWhenEmpty]);

  // Compact ("в84" == «В-84»): spacing/punctuation differences must neither hide
  // the existing element nor allow creating its duplicate.
  const exactMatch = useMemo(() => {
    const compactQuery = normalizeLookupCompact(dropdown.query);
    if (!compactQuery) return null;
    return options.find((option) => normalizeLookupCompact(option.label) === compactQuery) ?? null;
  }, [dropdown.query, options]);

  const visibleItems = useMemo(() => {
    if (!normalizedQuery) return emptyQueryItems;
    // Если есть exactMatch — показываем его первым
    if (exactMatch) {
      return [{ option: exactMatch, source: 'current' as SourceLabel }];
    }
    // Иначе — top ranked из БД
    return similarMatches.map((o) => ({ option: o, source: 'database' as SourceLabel }));
  }, [emptyQueryItems, exactMatch, normalizedQuery, similarMatches]);

  function setQuery(next: string) {
    dropdown.setQuery(next);
    props.onQueryChange?.(next);
  }

  function close(nextLabel?: string) {
    dropdown.closeDropdown();
    dropdown.setQuery(nextLabel ?? selected?.label ?? '');
    setCreateBusy(false);
    setCreateError('');
  }

  function pickByIndex(idx: number) {
    const item = visibleItems[idx];
    if (!item) return;
    // Недоступная строка (уволенный) видна, чтобы оператор дочитал историю, но не выбирается.
    if (item.option.disabled) return;
    // Единственная воронка настоящего выбора (клик по строке и Enter с клавиатуры идут сюда).
    rank.bump(item.option.id);
    props.onChange(item.option.id);
    close(item.option.label);
  }

  /** Шаг клавиатуры через недоступные строки: курсор не должен застревать на уволенном. */
  function stepEnabled(from: number, dir: 1 | -1): number {
    if (visibleItems.length === 0) return -1;
    let idx = from;
    for (let i = 0; i < visibleItems.length; i += 1) {
      idx = idx < 0 ? (dir > 0 ? 0 : visibleItems.length - 1) : idx + dir;
      if (idx < 0) idx = visibleItems.length - 1;
      if (idx >= visibleItems.length) idx = 0;
      if (!visibleItems[idx]?.option.disabled) return idx;
    }
    return from;
  }

  useEffect(() => {
    if (!dropdown.open) return;
    const input = searchInputRef.current;
    if (!input) return;
    input.focus();
    // Select-all ONLY when the input shows the committed selection label (so the first
    // keystroke replaces it). Do NOT select when the dropdown re-opens mid-typing
    // (inactivity auto-hide → next keystroke re-opens) — otherwise the whole partial
    // query gets selected and the next character wipes it down to one char.
    if (input.value.trim() && selected && input.value === selected.label) input.select();
  }, [dropdown.open, selected]);

  useEffect(() => {
    if (props.query !== undefined) {
      if (dropdown.query !== props.query) setDropdownQuery(props.query);
      return;
    }
    if (!dropdown.open) {
      // Inactivity auto-hide must keep the user's typed text in place — only an
      // explicit close (pick / click-away / Escape) reverts to the selected label.
      if (dropdown.autoHidden) return;
      const next = selected?.label ?? '';
      if (dropdown.query !== next) setDropdownQuery(next);
      return;
    }
    const next = String(dropdown.query ?? '').trim() ? dropdown.query : (selected?.label ?? '');
    if (dropdown.query !== next) setDropdownQuery(next);
  }, [dropdown.open, dropdown.autoHidden, dropdown.query, props.query, selected?.label, setDropdownQuery]);

  useEffect(() => {
    if (!dropdown.open) return;
    setDropdownActiveIdx((idx) => {
      if (visibleItems.length === 0) return -1;
      if (exactMatch) return 0;
      if (idx < 0) {
        // Курсор встаёт на первую ДОСТУПНУЮ строку: уволенный в начале списка не должен
        // перехватывать Enter сразу после открытия.
        const firstEnabled = visibleItems.findIndex((it) => !it.option.disabled);
        return firstEnabled >= 0 ? firstEnabled : 0;
      }
      if (idx >= visibleItems.length) return visibleItems.length - 1;
      return idx;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- юзаем массив только чтобы выбрать стартовую строку; зависимость от самого массива перезапускала бы эффект на каждый ввод и сбрасывала курсор
  }, [dropdown.open, setDropdownActiveIdx, exactMatch, visibleItems.length]);

  async function submitCreate() {
    if (!props.onCreate || createBusy) return;
    const label = dropdown.query.trim();
    if (!label) return;
    if (exactMatch) {
      setCreateError(`Похожий элемент уже существует: ${exactMatch.label}`);
      return;
    }
    setCreateBusy(true);
    setCreateError('');
    let id: string | null = null;
    let errorText = '';
    try {
      id = await props.onCreate(label);
    } catch (error) {
      errorText = formatCreateError(error);
    }
    setCreateBusy(false);
    if (!id) {
      setCreateError(errorText || 'Не удалось создать элемент');
      return;
    }
    props.onChange(id);
    close(label);
  }

  // Обработка клавиш для видимых элементов
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!dropdown.open) { openDropdown(); return; }
      if (visibleItems.length === 0) return;
      dropdown.setActiveByKeyboard((p) => (p < 0 ? Math.max(0, stepEnabled(-1, 1)) : Math.max(0, stepEnabled(p, 1))));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!dropdown.open) { openDropdown(); return; }
      if (visibleItems.length === 0) return;
      dropdown.setActiveByKeyboard((p) => (p <= 0 ? Math.max(0, stepEnabled(visibleItems.length, -1)) : Math.max(0, stepEnabled(p, -1))));
    } else if (e.key === 'Enter') {
      if (!dropdown.open) return;
      e.preventDefault();
      if (e.ctrlKey && props.onCreate && dropdown.query.trim()) {
        void submitCreate();
      } else if (dropdown.activeIdx >= 0 && dropdown.activeIdx < visibleItems.length) {
        pickByIndex(dropdown.activeIdx);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- close/pickByIndex/submitCreate are plain component-body functions re-created on every render; this callback already re-computes every render (dropdown is a fresh object), so it never reads a stale one, and listing them would force a useCallback cascade over all three
  }, [disabled, dropdown, openDropdown, visibleItems, props.onCreate, exactMatch]);

  const createBtnHeight = props.onCreate ? 52 : 0;
  // Шапка колонок — она тоже занимает место в попапе: без её учёта список
  // позиций уезжает под низ окна.
  const columnHeaderHeight = props.columnHeaders && props.columnHeaders.length > 0 ? 26 : 0;
  // Один и тот же шаблон сетки — и для шапки, и для строк: иначе колонки
  // разъезжаются по ширине и меню перестаёт читаться как таблица.
  const columnTemplate = (props.columnHeaders ?? []).map((header) => `${header.width ?? 140}px`).join(' ');
  // Минимальная ширина попапа под колонки: шаблон сетки не должен сжиматься
  // шириной поля (иначе колонки наезжают друг на друга).
  const columnMinWidth =
    columnHeaderHeight > 0
      ? (props.columnHeaders ?? []).reduce((sum, header) => sum + (header.width ?? 140), 0) +
        8 * Math.max(0, (props.columnHeaders?.length ?? 0) - 1) +
        24
      : 0;

  return (
    <div ref={dropdown.rootRef} style={{ position: 'relative', width: '100%', minWidth: 0 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%', minWidth: 0 }}>
        <input
          ref={assignInputRef}
          data-input-assist="component-suggestions"
          value={dropdown.query}
          placeholder={props.placeholder ?? '(не выбрано)'}
          disabled={disabled}
          onFocus={() => {
            if (disabled) return;
            hints.onFocus(openDropdown);
          }}
          onBlur={() => {
            if (disabled) return;
            hints.onBlur();
            props.onInputBlur?.(dropdown.query);
          }}
          onClick={() => {
            if (disabled) return;
            if (hints.suppressed) {
              hints.setHintVisible(true);
              return;
            }
            openDropdown();
          }}
          onChange={(e) => {
            if (disabled) return;
            if (!dropdown.open && hints.shouldOpenDropdown()) openDropdown();
            setQuery(e.target.value);
          }}
          onKeyDown={handleKeyDown}
          style={{
            flex: 1,
            minWidth: 0,
            padding: '8px 10px',
            borderRadius: 10,
            border: '1px solid var(--input-border)',
            background: disabled ? 'var(--input-bg-disabled)' : 'var(--input-bg)',
            color: 'var(--text)',
            minHeight: 36,
            outline: 'none',
          }}
          title={selected?.label ?? ''}
        />

        {!disabled && (
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => { props.onChange(null); props.onQueryChange?.(''); close(''); }}
            style={{
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '6px 9px',
              borderRadius: 10,
              border: '1px solid var(--button-ghost-border)',
              background: 'var(--button-ghost-bg)',
              cursor: 'pointer',
              color: 'var(--muted)',
              minHeight: 36,
            }}
            title="Очистить"
            aria-label="Очистить"
          >
            {/* Красно-белая «стирательная резинка» вместо крестика: наклонный ластик,
                красный рабочий торец + белый корпус, тёмно-красный контур. */}
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <g transform="rotate(-45 12 12)">
                <rect x="3" y="9" width="18" height="8" rx="1.6" fill="#ffffff" stroke="#9f1239" strokeWidth="1.5" />
                <path d="M3 10.6 a1.6 1.6 0 0 1 1.6 -1.6 H10 v8 H4.6 A1.6 1.6 0 0 1 3 15.4 Z" fill="#e11d48" stroke="#9f1239" strokeWidth="1.5" strokeLinejoin="round" />
              </g>
            </svg>
          </button>
        )}
      </div>

      <ComponentSuggestionsHintButton
        anchor={searchInputRef.current}
        visible={!disabled && hints.hintVisible && !dropdown.open}
        onShow={() => {
          hints.restore();
          dropdown.setOpen(true);
          searchInputRef.current?.focus();
        }}
      />

      {dropdown.open && !disabled && dropdown.popupRect
        ? createPortal(
            <div
              ref={dropdown.popupRef}
              data-entity-lookup-popup=""
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              style={{
                position: 'fixed',
                left: dropdown.popupRect.left,
                ...(dropdown.popupRect.placement === 'above'
                  ? { bottom: dropdown.popupRect.bottom }
                  : { top: dropdown.popupRect.top }),
                width: Math.min(
                  Math.max(dropdown.popupRect.width, columnMinWidth),
                  Math.max(320, window.innerWidth - 16),
                ),

                maxHeight: dropdown.popupRect.maxHeight,
                height: Math.min(
                  POPUP_HEADER_PX
                    + columnHeaderHeight
                    + createBtnHeight
                    + Math.min(
                        listViewportMaxPx,
                        Math.max(
                          ROW_APPROX_PX,
                          dropdown.popupRect.maxHeight - createBtnHeight - POPUP_HEADER_PX - columnHeaderHeight - 6,
                        ),
                      ),
                  dropdown.popupRect.maxHeight,
                ),
                zIndex: 5000,
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 12,
                boxShadow: 'var(--chat-menu-shadow)',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <ComponentSuggestionsPopupHeader onHide={hideSuggestions} />
              {/* Шапка колонок — над списком, не в прокрутке: колонки должны
                  читаться как таблица, а не как часть прокручиваемых строк. */}
              {columnHeaderHeight > 0 ? (
                <div
                  data-search-select-column-headers=""
                  style={{
                    display: 'grid',
                    gridTemplateColumns: columnTemplate,
                    gap: 8,
                    padding: '5px 12px',
                    borderBottom: '1px solid var(--border)',
                    background: 'var(--surface)',
                    flexShrink: 0,
                  }}
                >
                  {(props.columnHeaders ?? []).map((header, headerIdx) => (
                    <div
                      key={`${header.label}-${headerIdx}`}
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        color: 'var(--muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {header.label}
                    </div>
                  ))}
                </div>
              ) : null}
              <div
                ref={dropdown.listRef}
                style={{
                  flex: '1 1 auto',
                  minHeight: 0,
                  maxHeight: Math.min(
                    listViewportMaxPx,
                    Math.max(
                      ROW_APPROX_PX,
                      dropdown.popupRect.maxHeight - createBtnHeight - POPUP_HEADER_PX - columnHeaderHeight - 6,
                    ),
                  ),
                  overflowY: 'auto',
                }}
              >
                {visibleItems.length === 0 && !props.onCreate && (
                  <div style={{ padding: 12, color: 'var(--muted)' }}>Ничего не найдено</div>
                )}
                {visibleItems.map((item, idx) => {
                  const { option, source } = item;
                  const active = props.value === option.id;
                  const focused = dropdown.activeIdx === idx;
                  const unavailable = option.disabled === true;
                  const highlightParts = buildLookupHighlightParts(option.label, dropdown.query);
                  const hintParts = option.hintText ? buildLookupHighlightParts(option.hintText, dropdown.query) : null;
                  return (
                    // Мышь идёт ТОЙ ЖЕ воронкой, что и Enter: у выбора один путь, а не два.
                    // Раньше здесь был свой `props.onChange` — и всё, что вешается на выбор
                    // (с §D4 — счётчик рейтинга), работало с клавиатуры и молчало на клике.
                    <div
                      key={option.id}
                      data-idx={idx}
                      data-disabled={unavailable ? '1' : undefined}
                      onClick={() => pickByIndex(idx)}
                      onMouseEnter={() => dropdown.setActiveIdx(idx)}
                      style={{
                        padding: '8px 12px',
                        cursor: unavailable ? 'not-allowed' : 'pointer',
                        borderBottom: props.onCreate ? '1px solid var(--border)' : 'none',
                        background: focused ? 'rgba(96, 165, 250, 0.18)' : active ? 'rgba(129, 140, 248, 0.18)' : 'transparent',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        minHeight: 38,
                        color: unavailable ? 'var(--muted)' : undefined,
                        opacity: unavailable ? 0.6 : 1,
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        {option.columns ? (
                          // Строка КОЛОНКАМИ: по каждому варианту видно свои поля
                          // (номер двигателя, марка, код договора, поставщик).
                          <div
                            data-search-select-row-columns=""
                            style={{
                              display: 'grid',
                              gridTemplateColumns:
                                columnTemplate || `repeat(${option.columns.length}, minmax(0, 1fr))`,
                              gap: 8,
                              alignItems: 'center',
                            }}
                          >
                            {option.columns.map((value, cellIdx) => {
                              const cellParts = buildLookupHighlightParts(value, dropdown.query);
                              return (
                                <div
                                  key={`${option.id}-cell-${cellIdx}`}
                                  style={{
                                    fontSize: 12,
                                    fontWeight: cellIdx === 0 ? 700 : 500,
                                    color: unavailable
                                      ? 'var(--muted)'
                                      : value === '—' || value === ''
                                        ? 'var(--muted)'
                                        : 'var(--text)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                  title={value}
                                >
                                  {cellParts.map((part, partIdx) => (
                                    <span
                                      key={`${option.id}-cell-${cellIdx}-part-${partIdx}`}
                                      style={
                                        part.matched && !unavailable
                                          ? { background: 'rgba(250, 204, 21, 0.28)', borderRadius: 3 }
                                          : undefined
                                      }
                                    >
                                      {part.text}
                                    </span>
                                  ))}
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <div style={{ minWidth: 'min-content' }}>
                            <div style={{ fontWeight: 700, color: unavailable ? 'var(--muted)' : 'var(--text)', whiteSpace: 'nowrap' }}>
                              {highlightParts.map((part, partIdx) => (
                                <span
                                  key={`${option.id}-part-${partIdx}`}
                                  style={part.matched && !unavailable ? { background: 'rgba(250, 204, 21, 0.28)', borderRadius: 3 } : undefined}
                                >
                                  {part.text}
                                </span>
                              ))}
                              {unavailable ? <span style={{ marginLeft: 6, fontSize: 11 }}>· недоступен</span> : null}
                            </div>
                            {hintParts && hintParts.some((part) => part.text) ? (
                              <div style={{ marginTop: 1, fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                                {hintParts.map((part, partIdx) => (
                                  <span
                                    key={`${option.id}-hint-${partIdx}`}
                                    style={part.matched ? { background: 'rgba(250, 204, 21, 0.2)', borderRadius: 3 } : undefined}
                                  >
                                    {part.text}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        )}
                        {option.subLabel ? (
                          <div style={{ marginTop: 2, fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                            {option.subLabel}
                          </div>
                        ) : null}
                      </div>
                      {sourceBadge(source)}
                    </div>
                  );
                })}
              </div>

              {/* Кнопка «+Создать и Вставить» — закреплена внизу попапа */}
              {props.onCreate && (
                <div style={{ borderTop: '1px dashed var(--border)', padding: '8px 10px', flexShrink: 0, background: 'var(--surface)' }}>
                  <button
                    type="button"
                    onClick={() => void submitCreate()}
                    disabled={createBusy || !dropdown.query.trim() || !!exactMatch}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '6px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--input-border)',
                      background: (!dropdown.query.trim() || exactMatch) ? 'var(--surface2)' : 'var(--input-bg)',
                      color: (!dropdown.query.trim() || exactMatch) ? 'var(--muted)' : 'var(--text)',
                      cursor: createBusy || !dropdown.query.trim() || exactMatch ? 'default' : 'pointer',
                      fontSize: 13,
                      fontWeight: 500,
                    }}
                  >
                    {createBusy ? 'Создание…' : !dropdown.query.trim() ? 'Введите название и нажмите Ctrl+Enter' : '+Создать и Вставить (Ctrl+Enter)'}
                  </button>
                  {exactMatch ? (
                    <div style={{ marginTop: 4, fontSize: 11, color: 'var(--warning, #b45309)' }}>
                      Такой элемент уже есть.{' '}
                      <button
                        type="button"
                        onClick={() => { props.onChange(exactMatch.id); close(exactMatch.label); }}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          color: 'var(--accent, #2563eb)',
                          cursor: 'pointer',
                          padding: 0,
                          fontSize: 11,
                        }}
                      >
                        Выбрать: {exactMatch.label}
                      </button>
                    </div>
                  ) : null}
                  {!exactMatch && createError ? (
                    <div style={{ marginTop: 4, fontSize: 11, color: 'var(--danger)' }}>{createError}</div>
                  ) : null}
                  {props.createLabel && !exactMatch && !createError ? (
                    <div style={{ marginTop: 4, fontSize: 11, color: 'var(--muted)' }}>{props.createLabel}</div>
                  ) : null}
                </div>
              )}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
