import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { globalSearchKindLabel, searchFieldOptionsFor, type SearchFieldOption } from '@matricarmz/shared';

import { POPUP_SURFACE_STYLE, PopupLayer, useAnchoredPopup } from './PopupLayer.js';
import { type SearchFieldChoice } from '../hooks/useSearchField.js';

/**
 * Выбор поля поиска — «где искать» (владелец 25.11.2026, промт КАРМАНА #138).
 *
 * Смысл: поиск сам знает, в какой сущности он находится, и показывает доступные там
 * поля («номер двигателя», «внутренний номер», «номер контракта»…). Выбранное поле
 * сужает выдачу: остаются только совпадения ПО НЕМУ, остальные вхождения не
 * показываются вовсе (владелец: «тогда будут выдаваться только совпадение по номерам
 * двигателей, остальные вхождения он показывать не будет»).
 *
 * Правила выбора поля:
 * - по умолчанию — «Искать везде» (то есть поле не выбрано, выдача обычная);
 * - выбор поля ВИДЕН: без этого «пропавшие» совпадения читаются как поломка;
 * - сброс в «Искать везде» — одним кликом (первый пункт списка), а не перезапуском поиска;
 * - выбор НЕ трогает режим поиска («точный» / «≈ Похожие») — это независимый переключатель.
 *
 * ⚠️ **Промт КАРМАНА #881: в панели кнопок отдельной кнопки «Искать везде» больше нет.**
 * «Искать везде» — это режим по умолчанию (пустое поле = искать везде), а сама кнопка
 * занимала место в ряду, ничего не добавляя. Теперь выбор поля живёт ВНУТРИ самого
 * поля поиска: переключатель слева (`SearchFieldScope`).
 * Отдельная кнопка осталась только в глобальном поиске (Ctrl+K) — там она в своём
 * окошке, а не в ряду кнопок.
 *
 * ⚠️ **Заказ владельца 10.12.2026: правой кнопкой по полю выбор поля НЕ открывается.**
 * Правая кнопка в поле — обычное контекстное меню браузера: оператор вставляет
 * скопированный текст из буфера обмена. Выбор поля — только кнопкой «Везде».
 *
 * Метка в DOM (`data-search-field`) — обязательна: смоук ищет кнопку по метке, а не по
 * типу компонента (тип ломается на горячей перезагрузке, M120).
 */

/** Подпись режима по умолчанию. */
export const SEARCH_FIELD_EVERYWHERE = 'Искать везде';

/**
 * Что говорить, когда выдача сужена: часть слоёв (серверный поиск, поиск внутри
 * карточек) поля не знает — при выбранном поле они молча выключены. Молчать об этом
 * нельзя: оператор увидит «пропавшие» совпадения и решит, что поиск сломан.
 */
export const SEARCH_FIELD_NARROWED_NOTE =
  'Ищем только по выбранному полю. Серверный поиск и поиск внутри карточек выключены: они не умеют искать по полю.';

/**
 * Найти выбранное поле: сперва в списке экрана, а если его там больше нет — в реестре.
 *
 * Выбранное поле показываем ВСЕГДА — даже если его больше нет в списке (например, в
 * строках оно нигде не заполнено). Иначе переключатель говорил бы «искать везде», а
 * выдача осталась бы суженой: оператор решил бы, что это поломка.
 */
export function resolveSearchFieldOption(
  options: readonly SearchFieldOption[],
  choice: SearchFieldChoice | null | undefined,
): SearchFieldOption | undefined {
  if (!choice) return undefined;
  const inOptions = options.find((o) => o.id === choice.fieldId && o.kind === choice.kind);
  if (inOptions) return inOptions;
  return searchFieldOptionsFor(choice.kind).find((o) => o.id === choice.fieldId);
}

/** Подсказка переключателя: что ищем и как вернуть «искать везде». */
export function searchFieldScopeTitle(chosen: SearchFieldOption | undefined): string {
  return chosen
    ? `Ищем только по полю «${chosen.title}». Нажмите, чтобы вернуть «${SEARCH_FIELD_EVERYWHERE}»`
    : `${SEARCH_FIELD_EVERYWHERE}. Нажмите, чтобы сузить поиск по одному полю (номер двигателя, договор и т. п.)`;
}

/**
 * Меню выбора поля: «Искать везде» первым, дальше поля по видам.
 *
 * Общее для обоих переключателей (кнопка в глобальном поиске и переключатель внутри
 * поля в панели кнопок) — правило одно: первый пункт возвращает «искать везде».
 */
function SearchFieldMenu(props: {
  options: SearchFieldOption[];
  chosen: SearchFieldOption | undefined;
  onSelect: (choice: SearchFieldChoice | null) => void;
  onClose: () => void;
  /** Ссылка на корневой узел меню — по нему его позиционируют (портал в body). */
  menuRef: (el: HTMLDivElement | null) => void;
  /**
   * Стиль позиционирования от общего хука (`useAnchoredPopup`): координаты, этаж и
   * потолок высоты по окну.
   *
   * Раньше меню получало только `ref` — координаты не применялись, и меню выбора поля
   * открывалось вообще не под своей кнопкой (промт КАРМАНА #1086). Стиль хука
   * разворачивается ПОСЛЕДНИМ: его зажим по высоте окна — правило, а не украшение.
   */
  menuStyle: React.CSSProperties;
}) {
  // Группировка по сущности: в палитре полей много, и без заголовков они неразличимы.
  const groups: Array<{ kind: string; title: string; items: SearchFieldOption[] }> = [];
  for (const option of props.options) {
    const last = groups[groups.length - 1];
    if (last && last.kind === option.kind) last.items.push(option);
    else groups.push({ kind: option.kind, title: globalSearchKindLabel(option.kind), items: [option] });
  }
  const singleGroup = groups.length <= 1;

  return (
    <div
      role="menu"
      data-search-field-menu
      ref={props.menuRef}
      style={{
        display: 'grid',
        gap: 4,
        justifyItems: 'stretch',
        minWidth: 220,
        overflowY: 'auto',
        padding: 8,
        ...POPUP_SURFACE_STYLE,
        border: '1px solid var(--border)',
        borderRadius: 8,
        boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
        // Стиль хука — последним: координаты и потолок высоты по окну важнее своих.
        ...props.menuStyle,
      }}
    >
      <button
        type="button"
        data-search-field-option="all"
        onClick={() => {
          props.onSelect(null);
          props.onClose();
        }}
        style={{
          textAlign: 'left',
          padding: '6px 8px',
          borderRadius: 6,
          border: 'none',
          background: !props.chosen ? 'rgba(37, 99, 235, 0.15)' : 'transparent',
          color: 'var(--text)',
          cursor: 'pointer',
        }}
      >
        {SEARCH_FIELD_EVERYWHERE}
      </button>
      {groups.map((group) => (
        <div key={group.kind} style={{ display: 'grid', gap: 2 }}>
          {!singleGroup && (
            <div style={{ padding: '4px 8px 0', fontSize: 11, color: 'var(--muted)' }}>{group.title}</div>
          )}
          {group.items.map((option) => {
            const active = props.chosen?.kind === option.kind && props.chosen?.id === option.id;
            return (
              <button
                key={`${option.kind}|${option.id}`}
                type="button"
                data-search-field-option={option.id}
                data-search-field-kind={option.kind}
                onClick={() => {
                  props.onSelect({ kind: option.kind, fieldId: option.id });
                  props.onClose();
                }}
                style={{
                  textAlign: 'left',
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: 'none',
                  background: active ? 'rgba(37, 99, 235, 0.15)' : 'transparent',
                  color: 'var(--text)',
                  cursor: 'pointer',
                }}
              >
                {option.title}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * Общее состояние меню выбора поля: открыто/закрыто, якорь, «клик мимо — закрыть».
 */
function useSearchFieldMenu(
  options: readonly SearchFieldOption[],
  choice: SearchFieldChoice | null | undefined,
  onSelect: (choice: SearchFieldChoice | null) => void,
) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const popup = useAnchoredPopup(open, anchor, { align: 'left' });
  const chosen = useMemo(() => resolveSearchFieldOption(options, choice), [options, choice]);

  // Клик мимо — закрыть. Меню живёт в портале, поэтому слушаем документ, а не предка.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(ev: PointerEvent) {
      const target = ev.target as Node | null;
      if (target && popup.node?.contains(target)) return;
      setOpen(false);
    }
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === 'Escape') setOpen(false);
    }
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, popup.node]);

  const menu = open ? (
    <PopupLayer>
      <SearchFieldMenu
        options={[...options]}
        chosen={chosen}
        onSelect={onSelect}
        onClose={() => setOpen(false)}
        menuRef={popup.ref}
        menuStyle={popup.style}
      />
    </PopupLayer>
  ) : null;

  return { open, setOpen, anchor, setAnchor, chosen, menu };
}

/**
 * Кнопка «где искать» отдельной кнопкой — так живёт глобальный поиск (Ctrl+K).
 *
 * В панели кнопок списка такой кнопки больше нет: см. `SearchFieldScope`.
 */
export function SearchFieldPicker(props: {
  /** Поля, которые доступны в текущей сущности (или в сущностях палитры). */
  options: SearchFieldOption[];
  /** Выбранное поле; `null` — «искать везде». */
  choice: SearchFieldChoice | null;
  onSelect: (choice: SearchFieldChoice | null) => void;
}) {
  const { setOpen, setAnchor, chosen, menu } = useSearchFieldMenu(
    props.options,
    props.choice,
    props.onSelect,
  );

  return (
    <>
      <span ref={setAnchor} style={{ position: 'relative', zIndex: 6, display: 'inline-flex', flex: '0 0 auto' }}>
        <button
          type="button"
          data-search-field="button"
          data-search-field-state={chosen ? 'field' : 'all'}
          onClick={() => setOpen((v) => !v)}
          title={searchFieldScopeTitle(chosen)}
          style={{
            padding: '6px 10px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: chosen ? 'rgba(37, 99, 235, 0.15)' : 'var(--surface)',
            fontWeight: chosen ? 700 : 400,
            whiteSpace: 'nowrap',
            cursor: 'pointer',
            // Меню открывается порталом поверх всего окна — отдельный слой кнопке не нужен.
            position: 'relative',
          }}
        >
          {chosen ? `По ${chosen.title}` : SEARCH_FIELD_EVERYWHERE}
        </button>
      </span>
      {menu}
    </>
  );
}

/**
 * Переключатель «где искать» ВНУТРИ самого поля поиска (промт КАРМАНА #881).
 *
 * Отдельной кнопки в ряду панели больше нет — «Искать везде» это режим по умолчанию,
 * а не действие. Переключатель живёт в поле: слева от запроса, всегда на виду, и по
 * нему сразу видно, сужена ли выдача («Везде» — ищем везде, «номер двигателя» — ищем
 * только по нему). Сброс к «искать везде» — одним кликом по первому пункту меню.
 */
export function SearchFieldScope(props: {
  /** Поля, которые доступны в текущей сущности (или в сущностях палитры). */
  options: SearchFieldOption[];
  /** Выбранное поле; `null` — «искать везде». */
  choice: SearchFieldChoice | null;
  onSelect: (choice: SearchFieldChoice | null) => void;
  /** Ссылка на кнопку — по ней поле меряет свою ширину. */
  buttonRef?: React.Ref<HTMLButtonElement>;
}) {
  const { setOpen, setAnchor, chosen, menu } = useSearchFieldMenu(props.options, props.choice, props.onSelect);

  // Кнопка — и якорь меню, и тот узел, по которому поле меряет свою ширину.
  const buttonRef = useCallback(
    (el: HTMLButtonElement | null) => {
      setAnchor(el);
      const ref = props.buttonRef;
      if (typeof ref === 'function') ref(el);
      else if (ref) (ref as React.MutableRefObject<HTMLButtonElement | null>).current = el;
    },
    [setAnchor, props.buttonRef],
  );

  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        data-search-field="scope"
        data-search-field-state={chosen ? 'field' : 'all'}
        onClick={(event) => {
          // Клик по переключателю не должен уводить курсор из поля.
          event.preventDefault();
          event.stopPropagation();
          setOpen((v) => !v);
        }}
        // Уводить курсор из поля нельзя и по нажатию: поле поиска в списке всплывает
        // над рядом при фокусе, и потеря фокуса уронила бы его обратно в ряд вместе с
        // набранным текстом. `mousedown` по умолчанию и переводит фокус на кнопку.
        onMouseDown={(event) => event.preventDefault()}
        title={searchFieldScopeTitle(chosen)}
        style={{
          flex: '0 0 auto',
          maxWidth: 140,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          padding: '0 6px',
          marginRight: 2,
          height: 'calc(var(--ui-input-height, 28px) - 10px)',
          borderRadius: 6,
          border: `1px solid ${chosen ? 'var(--accent, #2563eb)' : 'var(--border)'}`,
          background: chosen ? 'rgba(37, 99, 235, 0.15)' : 'transparent',
          color: chosen ? 'var(--text)' : 'var(--muted)',
          fontWeight: chosen ? 700 : 400,
          fontSize: 12,
          lineHeight: 1.2,
          cursor: 'pointer',
          // Переключатель лежит в одном ряду с полем — отдельный слой ему не нужен.
          position: 'relative',
        }}
      >
        {chosen ? chosen.title : 'Везде'}
      </button>
      {menu}
    </>
  );
}
