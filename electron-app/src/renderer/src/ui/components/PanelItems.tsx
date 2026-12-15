import React, { useCallback, useEffect, useRef, useState } from 'react';

import { PopupLayer, useAnchoredPopup, usePointPopup } from './PopupLayer.js';

/**
 * Общее поведение переставляемого ряда (промт КАРМАНА #281).
 *
 * ОДИН модуль на две панели программы — ряд управляющих кнопок списка
 * (`PageToolbar.tsx`) и ряд плашек выбранных значений фильтра (`FacetFilter.tsx`).
 * Правило одно и одинаковое у обеих:
 *
 *  1. **Перетаскивание мышью** — элемент тянут и отпускают на новом месте;
 *  2. **Спойлер** — отпущенный прямо на кнопке-спойлере элемент улетает под него,
 *     а из спойлера его можно вытащить обратно (мышью или правой кнопкой);
 *  3. **Правая кнопка мыши** — контекстное меню с теми же действиями;
 *  4. **Запасной путь для тач-планшета** — ручка «⠿» (как у строк списка):
 *     клик по ручке → красная рамка → стрелки ←/→ двигают элемент. HTML5-перетаскивание
 *     на touch не работает, поэтому без ручки перестановка на планшете была бы недоступна.
 *
 * Почему HTML5-DnD, а не dnd-kit: так же устроен уже принятый в программе приём
 * перетаскивания плашек (`ListColumnChips.tsx`) и ручка строк (`ListReorderHandle.tsx`) —
 * «везде одинаково» в одном компоненте.
 */

/** Элемент переставляемого ряда. */
export type PanelItemSpec = {
  /** Стабильный ключ элемента — его id в раскладке. */
  id: string;
  /** Подпись для подсказок и контекстного меню. */
  label: string;
  /** Содержимое элемента (кнопка, плашка…). */
  node: React.ReactNode;
  /** Защищён: под спойлер не уходит (поиск и его спутники). */
  locked?: boolean;
};

/** Что делаем с элементом — решает владелец ряда (хост). */
export type PanelItemActions = {
  /** Поставить элемент перед указанным. */
  onMoveTo: (id: string, targetId: string) => void;
  /** Отправить элемент под спойлер. */
  onHide: (id: string) => void;
  /** Вернуть элемент из спойлера в ряд (мышью — с указанием места). */
  onShow: (id: string, targetId?: string) => void;
  /** Элемент сейчас под спойлером? (тогда бросок в ряд ВОЗВРАЩАЕТ его, а не двигает). */
  isHidden?: (id: string) => boolean;
  /**
   * Началось перетаскивание — хост закрывает то, что мешает.
   *
   * Промт КАРМАНА #881: у плашки фильтра по наведению открывается её меню, а меню
   * живёт ВНУТРИ перетаскиваемого элемента. Пока меню открыто, оно уезжает вместе с
   * плашкой (картинка переноса) и накрывает цель броска — бросок не доходит. Поэтому
   * начало переноса закрывает меню.
   */
  onDragStart?: () => void;
};

/** Свойства перетаскивания элемента ряда (HTML5-DnD). */
export type PanelDragProps = {
  draggable?: boolean;
  onDragStart?: (event: React.DragEvent<HTMLElement>) => void;
  onDragOver?: (event: React.DragEvent<HTMLElement>) => void;
  onDragLeave?: (event: React.DragEvent<HTMLElement>) => void;
  onDrop?: (event: React.DragEvent<HTMLElement>) => void;
  onDragEnd?: (event: React.DragEvent<HTMLElement>) => void;
};


/**
 * Состояние перетаскивания в ряду. Одно на ряд — и кнопки тулбара, и плашки
 * фильтров пользуются им одинаково.
 */
export function usePanelItemDrag(actions: PanelItemActions) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [overSpoiler, setOverSpoiler] = useState(false);
  // Источник истины по перетаскиваемому элементу — ref, а НЕ state: между
  // `dragstart` и `drop` React не обязан успеть перерисоваться (state обновляется
  // батчем), и обработчик `drop`, читающий id из замыкания на state, увидел бы
  // `null` и потерял бы элемент. Ref обновляется сразу.
  const dragIdRef = useRef<string | null>(null);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const clear = useCallback(() => {
    dragIdRef.current = null;
    setDragId(null);
    setDropTargetId(null);
    setOverSpoiler(false);
  }, []);

  // Состояние гасится на уровне документа: `dragend` на элементе не срабатывает,
  // если drop прошёл мимо цели или оператор отменил перетаскивание Escape.
  // `drop` слушаем в фазе ВСПЛЫТИЯ — после обработчика ряда (иначе ряд не увидит
  // источник и перестановка не случится).
  useEffect(() => {
    const onEnd = () => clear();
    document.addEventListener('dragend', onEnd, true);
    document.addEventListener('drop', onEnd, false);
    return () => {
      document.removeEventListener('dragend', onEnd, true);
      document.removeEventListener('drop', onEnd, false);
    };
  }, [clear]);

  const itemProps = useCallback(
    (id: string) => ({
      draggable: true,
      onDragStart: (event: React.DragEvent<HTMLElement>) => {
        dragIdRef.current = id;
        setDragId(id);
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', id);
        // Хост закрывает то, что мешает переносу (меню плашки — см. PanelItemActions).
        actionsRef.current.onDragStart?.();
      },
      onDragOver: (event: React.DragEvent<HTMLElement>) => {
        const dragged = dragIdRef.current;
        if (!dragged || dragged === id) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setDropTargetId(id);
      },
      onDragLeave: () => {
        setDropTargetId((prev) => (prev === id ? null : prev));
      },
      onDrop: (event: React.DragEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        const dragged = dragIdRef.current;
        clear();
        if (!dragged || dragged === id) return;
        // Элемент, вытащенный ИЗ спойлера, возвращается в ряд на это место; элемент,
        // который уже в ряду, просто переставляется.
        if (actionsRef.current.isHidden?.(dragged)) {
          actionsRef.current.onShow(dragged, id);
          return;
        }
        actionsRef.current.onMoveTo(dragged, id);
      },
      onDragEnd: () => clear(),
    }),
    [clear],
  );

  /** Свойства кнопки-спойлера: принимает отпущенный элемент. */
  const spoilerProps = useCallback(
    () => ({
      onDragOver: (event: React.DragEvent<HTMLElement>) => {
        if (!dragIdRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        setOverSpoiler(true);
      },
      onDragLeave: () => setOverSpoiler(false),
      onDrop: (event: React.DragEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        const dragged = dragIdRef.current;
        clear();
        if (!dragged) return;
        actionsRef.current.onHide(dragged);
      },
    }),
    [clear],
  );

  /** Свойства элемента, лежащего В спойлере: его можно вытащить обратно в ряд. */
  const spoilerItemProps = useCallback(
    (id: string) => ({
      draggable: true,
      onDragStart: (event: React.DragEvent<HTMLElement>) => {
        dragIdRef.current = id;
        setDragId(id);
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', id);
        actionsRef.current.onDragStart?.();
      },
      onDragEnd: () => clear(),
    }),
    [clear],
  );

  return { dragId, dropTargetId, overSpoiler, itemProps, spoilerProps, spoilerItemProps, clear };
}

/**
 * Клавиатурный режим перемещения (запасной путь для тач-планшета): клик по
 * ручке → элемент краснеет → стрелки ←/→ двигают его, Escape снимает режим.
 *
 * Ровно как у ручки строк (`ListRowHandle.tsx`) — только ряд не строк, а кнопок
 * или плашек.
 */
export function usePanelMoveMode(onShift: (id: string, direction: -1 | 1) => void) {
  const [armedId, setArmedId] = useState<string | null>(null);
  const shiftRef = useRef(onShift);
  shiftRef.current = onShift;

  useEffect(() => {
    if (!armedId) return;
    // Копия id внутрь обработчика: сужение типа «не null» в замыкании не сохраняется.
    const id = armedId;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setArmedId(null);
        return;
      }
      // В поле ввода стрелки двигают курсор, а не элемент ряда: иначе оператор,
      // печатавший запрос, передвинул бы кнопку.
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        shiftRef.current(id, -1);
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        shiftRef.current(id, 1);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [armedId]);

  /** Включить режим перемещения для элемента. */
  const arm = useCallback((id: string) => setArmedId(id), []);

  /** Переключить режим перемещения (клик по ручке). */
  const toggle = useCallback((id: string) => {
    setArmedId((prev) => (prev === id ? null : id));
  }, []);

  const disarm = useCallback(() => setArmedId(null), []);

  return { armedId, arm, toggle, disarm };
}

/**
 * Ручка перемещения «⠿» — та же, что у строк списка. Клик по ней включает
 * клавиатурный режим (красная рамка), стрелки двигают элемент.
 *
 * Ручка живёт ОТДЕЛЬНО от кнопки (рядом, а не внутри): клик по кнопке должен
 * и дальше делать своё дело, а не включать перемещение.
 *
 * Видна она только при наведении мышью или в режиме перемещения — покойный вид
 * ряда не меняется (правило в `global.css`).
 */
export function PanelMoveHandle(props: {
  /** Ключ элемента. */
  id: string;
  /** Элемент в режиме перемещения — ручка краснеет. */
  armed: boolean;
  onArm: (id: string) => void;
  title?: string;
}) {
  return (
    <span
      data-panel-move-handle={props.id}
      data-armed={props.armed ? '1' : undefined}
      role="button"
      tabIndex={0}
      aria-pressed={props.armed ? true : undefined}
      aria-label="Перемещение: стрелки влево/вправо двигают"
      title={props.title ?? 'Перетащите мышью или нажмите — включится перемещение стрелками'}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        props.onArm(props.id);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        props.onArm(props.id);
      }}
      style={{
        position: 'absolute',
        left: -11,
        top: '50%',
        transform: 'translateY(-50%)',
        zIndex: 3,
        cursor: 'grab',
        userSelect: 'none',
        lineHeight: 1,
        fontSize: 10,
        color: props.armed ? 'var(--danger)' : 'var(--muted)',
        fontWeight: props.armed ? 700 : 400,
      }}
    >
      ⠿
    </span>
  );
}

/**
 * Контекстное меню элемента ряда (правая кнопка мыши; на тач-планшете — долгое
 * нажатие). Те же действия, что и мышью: переместить, убрать под спойлер, вернуть.
 *
 * Место считает ОБЩИЙ механизм клиента (`PopupLayer` → `usePointPopup`): меню
 * привязано к точке щелчка и целиком помещается в окно по всем четырём сторонам —
 * при нехватке места справа сдвигается влево, при нехватке места снизу
 * переворачивается вверх, а при нехватке высоты прокручивается внутри.
 */
export function PanelItemContextMenu(props: {
  /** Что открыто: элемент и координаты. `null` — меню закрыто. */
  state: { id: string; label: string; x: number; y: number; hidden: boolean } | null;
  /** Можно ли двигать элемент влево. */
  canMoveLeft: boolean;
  /** Можно ли двигать элемент вправо. */
  canMoveRight: boolean;
  onMove: (id: string, direction: -1 | 1) => void;
  onHide: (id: string) => void;
  onShow: (id: string) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const state = props.state;
  const popup = usePointPopup(state != null, state ? { x: state.x, y: state.y } : null);

  useEffect(() => {
    if (!state) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (target && popup.node?.contains(target)) return;
      props.onClose();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') props.onClose();
    }
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [state, props, popup.node]);

  if (!state) return null;

  const item = (label: string, disabled: boolean, action: () => void) => (
    <button
      type="button"
      role="menuitem"
      data-panel-menu-item={label}
      disabled={disabled}
      onClick={() => {
        action();
        props.onClose();
      }}
      style={{
        display: 'block',
        width: '100%',
        textAlign: 'left',
        padding: '4px 8px',
        border: 'none',
        borderRadius: 4,
        background: 'transparent',
        color: disabled ? 'var(--muted)' : 'var(--text)',
        cursor: disabled ? 'default' : 'pointer',
        whiteSpace: 'nowrap',
        fontSize: 12,
      }}
    >
      {label}
    </button>
  );

  return (
    <PopupLayer>
      <div
        role="menu"
        data-panel-context-menu
        ref={popup.ref}
        style={{
          ...popup.style,
          display: 'grid',
          gap: 2,
          minWidth: 200,
          padding: 6,
          background: 'var(--surface)',
          color: 'var(--text)',
          border: '1px solid var(--border)',
          borderRadius: 8,
          boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
          // Потолок высоты приходит от механизма (по высоте окна) — лишнее прокручивается
          // внутри меню, а не обрезается краем экрана.
          overflowY: 'auto',
        }}
      >
        {item('Переместить левее', !props.canMoveLeft, () => props.onMove(state.id, -1))}
        {item('Переместить правее', !props.canMoveRight, () => props.onMove(state.id, 1))}
        {state.hidden
          ? item('Вернуть в ряд', false, () => props.onShow(state.id))
          : item('Убрать под спойлер', false, () => props.onHide(state.id))}
        {item('Вернуть порядок по умолчанию', false, () => props.onReset())}
      </div>
    </PopupLayer>
  );
}

/**
 * Кнопка-спойлер и список спрятанного (общая часть для кнопок тулбара и плашек
 * фильтров). Кнопка принимает отпущенный элемент — тот улетает под спойлер.
 */
export function PanelSpoiler(props: {
  /** Спрятанные элементы (в порядке ряда). */
  items: PanelItemSpec[];
  /** Показать ли кнопку, когда под спойлером пусто (нужна как цель для броска). */
  alwaysVisible?: boolean;
  /** Подпись кнопки. */
  label?: string;
  /** Счётчик спрятанного. */
  count: number;
  /** Свойства кнопки (приём броска). */
  dragProps: PanelDragProps;
  /** Свойства элемента в списке спойлера (его можно вытащить обратно). */
  itemDragProps: (id: string) => PanelDragProps;
  /** Вернуть элемент из спойлера в ряд (кнопка «↩»). */
  onRestore: (id: string) => void;
  /** Правая кнопка мыши по элементу списка спойлера. */
  onItemContextMenu: (id: string, event: React.MouseEvent) => void;
  /** Подсветка: элемент летит на кнопку. */
  hot?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);
  // Список спойлера — то же всплывающее меню, что и остальные: портал в окно и зажим
  // по всем четырём сторонам (у края окна список уезжал за экран и обрезался).
  const popup = useAnchoredPopup(open, anchorEl, { align: 'left' });

  const setAnchor = useCallback((el: HTMLDivElement | null) => {
    anchorRef.current = el;
    setAnchorEl(el);
  }, []);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (target && popup.node?.contains(target)) return;
      if (target && anchorRef.current?.contains(target)) return;
      setOpen(false);
    }
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, popup.node]);

  if (props.items.length === 0 && !props.alwaysVisible) return null;

  return (
    <div ref={setAnchor} style={{ position: 'relative', flex: '0 0 auto' }}>
      <button
        type="button"
        data-panel-spoiler
        aria-expanded={open}
        title="Ненужное — сюда: отпустите элемент на кнопке или выберите «Убрать под спойлер» правой кнопкой мыши"
        onClick={() => setOpen((v) => !v)}
        {...props.dragProps}
        style={{
          padding: '2px 6px',
          borderRadius: 6,
          border: props.hot ? '1px solid var(--accent, #2563eb)' : '1px solid var(--border)',
          background: props.hot ? 'rgba(37, 99, 235, 0.15)' : 'var(--surface)',
          color: 'var(--text)',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          lineHeight: 1.25,
          fontSize: 12,
        }}
      >
        {props.label ?? 'Ещё'}
        {props.count > 0 ? ` (${props.count})` : ''}
      </button>
      {open && props.items.length > 0 ? (
        <PopupLayer>
          <div
            data-panel-spoiler-list
            ref={popup.ref}
            style={{
              ...popup.style,
              display: 'grid',
              gap: 4,
              minWidth: 180,
              maxWidth: 320,
              // Потолок высоты приходит от механизма (по высоте окна) — лишнее прокручивается
              // внутри списка, а не обрезается краем экрана.
              overflowY: 'auto',
              padding: 6,
              background: 'var(--surface)',
              color: 'var(--text)',
              border: '1px solid var(--border)',
              borderRadius: 8,
              boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
            }}
          >
          {props.items.map((item) => (
            <div
              key={item.id}
              data-panel-spoiler-item={item.id}
              style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 4 }}
              onContextMenu={(event) => props.onItemContextMenu(item.id, event)}
              {...props.itemDragProps(item.id)}
            >
              <span style={{ flex: '1 1 auto', minWidth: 0 }}>{item.node}</span>
              <button
                type="button"
                data-panel-spoiler-restore={item.id}
                title="Вернуть в ряд"
                aria-label={`Вернуть в ряд: ${item.label}`}
                onClick={() => props.onRestore(item.id)}
                style={{
                  flex: '0 0 auto',
                  padding: '0 4px',
                  border: '1px solid var(--border)',
                  borderRadius: 4,
                  background: 'var(--surface)',
                  color: 'var(--text)',
                  cursor: 'pointer',
                  lineHeight: 1.4,
                }}
              >
                ↩
              </button>
            </div>
          ))}
          </div>
        </PopupLayer>
      ) : null}
    </div>
  );
}

/** Стиль элемента ряда в режиме перемещения (красная рамка — как у строк). */
export function panelItemArmedStyle(armed: boolean): React.CSSProperties {
  return armed
    ? { outline: '2px solid var(--danger)', outlineOffset: 1, borderRadius: 4 }
    : {};
}

/** Подсветка элемента, на который сейчас опущен курсор с перетаскиванием. */
export function panelItemDropStyle(isTarget: boolean): React.CSSProperties {
  return isTarget ? { outline: '2px dashed var(--accent, #2563eb)', outlineOffset: 1 } : {};
}
