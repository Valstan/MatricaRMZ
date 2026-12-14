import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { POPUP_SURFACE_STYLE, PopupLayer, useAnchoredPopup } from './PopupLayer.js';
import { usePanelLayout } from '../hooks/usePanelLayout.js';
import {
  PanelItemContextMenu,
  PanelMoveHandle,
  PanelSpoiler,
  panelItemArmedStyle,
  panelItemDropStyle,
  usePanelItemDrag,
  usePanelMoveMode,
} from './PanelItems.js';

/**
 * Ряд кнопок списка (владелец 08.09.2026 — одна строка; владелец 24.11.2026, промт КАРМАНА #118
 * — «все управляющие кнопки прижать влево, и если они выходят за правый край — переносить их
 * влево»).
 *
 * Ряд прижат ВЛЕВО и переносится на вторую строку: кнопка, не поместившаяся по ширине, уезжает
 * на следующую строку, а не за правый край окна (на планшете справа кнопки уходили за край, и
 * оператору приходилось прокручивать экран). Меню «⋯» осталось как запасной путь для ряда, который
 * не влезает в ДВЕ строки: выше двух строк тулбар съедал бы высоту списка (решение владельца
 * 08.09.2026) и прятал таблицу под собой.
 *
 * Ширины замеряются один раз на состав ряда: первый проход рисует все элементы, `useLayoutEffect`
 * снимает их ширины ДО отрисовки на экране (поэтому мигания нет), дальше по ним считается, что
 * влезает. Пересчёт по ширине контейнера — из кэша, без повторного замера: спрятанный элемент
 * имеет нулевую ширину, и повторный замер схлопнул бы ряд в одну кнопку.
 *
 * ⚠️ **Перестановка мышью и спойлер (промт КАРМАНА #281).** Кнопки ряда переставляются мышью,
 * ненужные — уходят под спойлер (перетаскиванием на кнопку-спойлер или правой кнопкой мыши), и
 * возвращаются обратно. Порядок и состав — в профиле пользователя, поэтому перестановка едет на
 * любую машину и не затирает раскладку другого оператора.
 *
 * ДВА РАЗНЫХ «спойлера», и путать их нельзя:
 *  - **«⋯»** — про ШИРИНУ: ряд не влезает в две строки, кнопка уходит в меню «⋯» (запасной
 *    путь, поведение прежнее);
 *  - **спойлер «Ещё»** — про «МНЕ ЭТО НЕ НУЖНО»: элемент, который оператор снял с ряда сам.
 */

/**
 * Обёртка «не убирать в меню»: поиск и его спутники должны остаться в строке всегда.
 *
 * Признак ставится РАЗМЕТКОЙ, а не типом компонента: сравнение `child.type === ToolbarPin`
 * ломается на горячей перезагрузке (Fast Refresh подменяет функцию, и закреплённых не
 * остаётся вовсе — в меню уезжает и поиск) и на минификации имён. `display: contents`
 * означает, что обёртка не участвует в раскладке — ряд считается ровно как без неё.
 *
 * Закреплённый элемент под спойлер тоже не уходит: поиск и «искать везде» без него список
 * неуправляем. Признак `keep` — ОТДЕЛЬНЫЙ от закрепления: «Похожие» стоит рядом с поиском
 * и в ряду остаётся всегда, но оператор может убрать его под спойлер, если не нужен
 * (промт КАРМАНА #281).
 */
export function ToolbarPin(props: { children: React.ReactNode; keep?: boolean }) {
  return (
    <span data-toolbar-pin data-toolbar-keep={props.keep === true ? 'true' : undefined} style={{ display: 'contents' }}>
      {props.children}
    </span>
  );
}

/**
 * Правая кнопка мыши в текстовом поле — обычное контекстное меню браузера, а не меню
 * ряда (владелец 10.12.2026: «мы хотим вставить через правую кнопку… чтобы выскакивало
 * контекстное меню, чтобы нажать “Вставить” скопированное из буфера обмена»).
 *
 * Ряд открывает своё меню (переставить/спрятать кнопку) по правой кнопке — но перехват
 * `contextmenu` гасит штатное меню поля, и вставить скопированный текст в поиск
 * становится нечем. Поэтому в текстовом поле ряд своё меню не открывает.
 */
function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

const GAP = 8;
/** Ширина кнопки «⋯» вместе с зазором — резерв, чтобы она сама не оказалась за краем. */
const MENU_WIDTH = 46;
/**
 * Сколько строк занимает ряд. Две — потому что выше тулбар съедал бы высоту списка
 * и прятал таблицу под собой (решение владельца 08.09.2026). Всё, что не влезает
 * в две строки, уходит в меню «⋯» — но «⋯» стоит СЛЕВА, рядом с кнопками.
 */
const MAX_ROWS = 2;

type ToolbarItem = { key: string; node: React.ReactNode };

/**
 * Элементы ряда и их СТАБИЛЬНЫЕ ключи.
 *
 * Ключ берётся из `key` элемента (его задаёт страница): без явного `key` id был бы
 * позиционным, и релиз, добавивший кнопку, сдвинул бы чужие раскладки (id-чурн
 * релизов). Ключи читаются через `React.Children.forEach` — он отдаёт элементы с
 * ИСХОДНЫМИ ключами, тогда как `toArray` их переписывает (`.key`).
 */
function collectToolbarItems(children: React.ReactNode): ToolbarItem[] {
  const out: ToolbarItem[] = [];
  let index = 0;
  React.Children.forEach(children, (child) => {
    if (child === null || child === undefined || typeof child === 'boolean') return;
    if (!React.isValidElement(child)) return;
    const raw = child.key != null ? String(child.key).trim() : '';
    const key = raw || `i${index}`;
    index += 1;
    out.push({ key, node: child });
  });
  return out;
}

export function PageToolbar(props: {
  children: React.ReactNode;
  className?: string;
  /**
   * Ключ раскладки в профиле пользователя («toolbar:list:engines»). Без него ряд
   * не переставляется (старое поведение) — но во всех списках ключ задан.
   */
  layoutId?: string;
}) {
  const allItems = useMemo(() => collectToolbarItems(props.children), [props.children]);
  const itemIds = useMemo(() => allItems.map((it) => it.key), [allItems]);
  const layout = usePanelLayout(props.layoutId ?? '', itemIds);

  // Ряд в порядке оператора: сохранённый порядок, а новые кнопки — в конец.
  const items: ToolbarItem[] = useMemo(() => {
    const byKey = new Map(allItems.map((it) => [it.key, it]));
    const out: ToolbarItem[] = [];
    for (const key of layout.order) {
      const item = byKey.get(key);
      if (item) {
        out.push(item);
        byKey.delete(key);
      }
    }
    for (const item of allItems) if (byKey.has(item.key)) out.push(item);
    return out;
  }, [allItems, layout.order]);

  // Под спойлером — то, что оператор снял с ряда сам. В ряду таких кнопок нет.
  const spoilered = useMemo(() => new Set(layout.hidden), [layout.hidden]);
  const visibleItems = useMemo(() => items.filter((it) => !spoilered.has(it.key)), [items, spoilered]);
  const spoilerItems = useMemo(
    () => items.filter((it) => spoilered.has(it.key)).map((it) => ({ id: it.key, label: it.key, node: it.node })),
    [items, spoilered],
  );

  const rowRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef(new Map<string, HTMLElement>());
  const [measured, setMeasured] = useState<{
    signature: string;
    widths: Record<string, number>;
    pinned: Record<string, boolean>;
  } | null>(null);
  // Тот же замер и та же функция замера — но «нативно», без перерисовки: ими пользуется
  // ResizeObserver, когда ряд оживает (вкладка открыта, окно переехало).
  const measuredRef = useRef<typeof measured>(null);
  const measureRef = useRef<() => void>(() => {});
  const [rowWidth, setRowWidth] = useState(0);
  // Подпись замера — состав ряда И ширина окна: поле поиска адаптивно (на узком экране
  // оно мельче), и без перезамера кэш ширин после изменения размера окна врал бы
  // (план #119, п.17). Видимый состав — тоже: вернувшийся из спойлера элемент снова
  // измеряется, иначе он встал бы в ряд «бесплатным» (ширины ноль).
  const signature = `${items.map((it) => it.key).join('|')}@${rowWidth}|${visibleItems
    .map((it) => it.key)
    .join(',')}`;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Кнопка «⋯» стоит в конце ряда — но ряд прижат влево, поэтому и «⋯» у левого края
  // (владелец 24.11.2026: «⋯» — слева). Меню «Ещё кнопки» уезжает порталом в body:
  // тулбар липкий и со своим z-index, внутри него меню оказывалось под соседней
  // шапкой (PopupLayer). Меню раскрывается вправо от кнопки — справа от неё пусто.
  const [menuAnchor, setMenuAnchor] = useState<HTMLDivElement | null>(null);
  const popup = useAnchoredPopup(menuOpen, menuAnchor, { align: 'left' });

  const setItemRef = useCallback((key: string, el: HTMLElement | null) => {
    if (el) itemRefs.current.set(key, el);
    else itemRefs.current.delete(key);
  }, []);

  const measuring = measured?.signature !== signature;

  // Замер ширин элементов ряда. Вынесен в функцию, потому что мерять надо дважды: при смене
  // состава ряда и тогда, когда ряд измерился, пока вкладка была скрыта (см. ниже).
  const measureItems = useCallback(() => {
    // Этот состав ряда уже меряли — повторный замер дал бы нули (спрятанные элементы из
    // ряда убраны) и сломал бы счётку переполнения.
    if (measuredRef.current?.signature === signature) return;
    const row = rowRef.current;
    if (!row || row.clientWidth <= 0) return;
    const widths: Record<string, number> = {};
    const pinned: Record<string, boolean> = {};
    for (const it of items) {
      const el = itemRefs.current.get(it.key);
      const live = el ? Math.ceil(el.getBoundingClientRect().width) : 0;
      // Элемент, уехавший в меню, в DOM не лежит — его ширина нулевая. Прежнюю мерку
      // сохраняем: иначе пересчёт счёл бы его бесплатным, и ряд «схлопнул» бы в одну кнопку.
      const prev = measuredRef.current?.widths[it.key] ?? 0;
      widths[it.key] = live > 0 ? live : prev;
      pinned[it.key] = el
        ? Boolean(el.querySelector('[data-toolbar-pin]'))
        : Boolean(measuredRef.current?.pinned[it.key]);
    }
    if (items.length > 0 && Object.values(widths).every((w) => w <= 0)) return;
    const next = { signature, widths, pinned };
    measuredRef.current = next;
    setMeasured(next);
  }, [items, signature]);

  useEffect(() => {
    measureRef.current = measureItems;
  }, [measureItems]);

  useLayoutEffect(() => {
    if (!measuring) return;
    // Скрытая вкладка отдаёт нулевые ширины, а кэш пишется один раз на состав ряда: замер
    // «в темноте» навсегда сделал бы ряд шириной 0, и в меню не уезжало бы ничего. Пока ряд
    // не на экране — не запоминаем; как только вкладка станет видимой, ряд получит размер —
    // и тогда мы перемерим (это делает ResizeObserver ниже).
    measureItems();
  }, [measuring, measureItems]);

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    setRowWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setRowWidth(el.clientWidth);
      // Ряд измерился, пока вкладка была скрыта: кэша нет, а лишние кнопки без него просто
      // срезаются краем окна — и до них нельзя добраться. Ряд получил размер (вкладка
      // открылась или окно переехало) — меряем по-настоящему.
      measureRef.current();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const hiddenKeys = useMemo(() => {
    const empty = new Set<string>();
    if (measuring || rowWidth <= 0 || !measured) return empty;
    const widthOf = (key: string) => measured.widths[key] ?? 0;
    let needed =
      visibleItems.reduce((sum, it) => sum + widthOf(it.key), 0) + GAP * Math.max(0, visibleItems.length - 1);
    // Ряд переносится на вторую строку (владелец 24.11.2026) — но не выше: тулбар выше
    // двух строк съедал бы высоту списка. Всё, что в две строки не влезает, уходит в меню.
    const budget = rowWidth * MAX_ROWS;
    if (needed <= budget) return empty;
    const hidden = new Set<string>();
    needed += GAP + MENU_WIDTH;
    // Приоритет ЯВНЫЙ: с конца ряда (самое младшее) — в меню «⋯» первым. Раньше это
    // читалось как «кнопки исчезли», теперь они рядом, в меню слева от ряда.
    for (let i = items.length - 1; i >= 0 && needed > budget; i -= 1) {
      const it = items[i];
      if (!it || measured.pinned[it.key]) continue;
      // Под спойлером оператора кнопка в ряду не стоит — в меню переполнения ей не место.
      if (spoilered.has(it.key)) continue;
      hidden.add(it.key);
      needed -= widthOf(it.key) + GAP;
    }
    return hidden;
  }, [measuring, rowWidth, measured, items, visibleItems, spoilered]);

  useEffect(() => {
    if (hiddenKeys.size === 0) setMenuOpen(false);
  }, [hiddenKeys]);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(ev: PointerEvent) {
      const target = ev.target as Node | null;
      if (target && menuRef.current && menuRef.current.contains(target)) return;
      if (target && popup.node?.contains(target)) return;
      setMenuOpen(false);
    }
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === 'Escape') setMenuOpen(false);
    }
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen, popup.node]);

  const hiddenItems = items.filter((it) => hiddenKeys.has(it.key));

  // ── Перестановка мышью, спойлер и правая кнопка (промт КАРМАНА #281) ────────────────────
  /**
   * Защищена ли кнопка от спойлера (поиск и «искать везде»). Отличается от закрепления
   * в ряду: «Похожие» в ряду остаётся всегда, но спрятать его оператор может.
   */
  const isKept = useCallback((key: string) => {
    const el = itemRefs.current.get(key);
    return el ? Boolean(el.querySelector('[data-toolbar-keep]')) : false;
  }, []);

  const drag = usePanelItemDrag({
    onMoveTo: layout.moveTo,
    onHide: (id) => {
      // Поиск и «искать везде» под спойлер не уходят: без них список неуправляем.
      if (isKept(id)) return;
      layout.hide(id);
    },
    onShow: (id, targetId) => layout.show(id, targetId),
    isHidden: (id) => spoilered.has(id),
  });
  const moveMode = usePanelMoveMode((id, direction) => layout.shift(id, direction));
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);

  const orderIndex = useCallback((key: string) => layout.order.indexOf(key), [layout.order]);

  return (
    <div
      ref={rowRef}
      className={props.className ? `mx-page-toolbar ${props.className}` : 'mx-page-toolbar'}
      data-page-toolbar
      onDragOver={(event) => {
        // Элемент, вытащенный из спойлера, можно отпустить и на пустом месте ряда —
        // тогда он вернётся на своё прежнее место.
        if (drag.dragId && spoilered.has(drag.dragId)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
        }
      }}
      onDrop={(event) => {
        const dragged = drag.dragId;
        drag.clear();
        if (!dragged || !spoilered.has(dragged)) return;
        event.preventDefault();
        layout.show(dragged);
      }}
      style={{
        display: 'flex',
        gap: GAP,
        alignItems: 'center',
        // Ряд прижат влево (владелец 24.11.2026) и переносится на вторую строку:
        // кнопка, не поместившаяся по ширине, уходит влево-вниз, а не за правый край.
        justifyContent: 'flex-start',
        flex: '0 0 auto',
        flexWrap: 'wrap',
        rowGap: GAP,
        // Обрезки больше нет: перенесённая на вторую строку кнопка иначе срезалась бы
        // краем ряда (и была бы недоступна).
        overflow: 'visible',
      }}
    >
      {/* Уехавший в меню элемент из строки убирается совсем, а не прячется стилем: иначе диалоги
          и всплывающие панели, живущие внутри кнопок, оказались бы на экране в двух копиях. */}
      {visibleItems
        .filter((it) => !hiddenKeys.has(it.key))
        .map((it) => {
          const dragProps = drag.itemProps(it.key);
          const armed = moveMode.armedId === it.key;
          return (
            <div
              key={it.key}
              ref={(el) => setItemRef(it.key, el)}
              data-toolbar-item={it.key}
              data-panel-item={it.key}
              data-armed={armed ? '1' : undefined}
              style={{
                flex: '0 0 auto',
                position: 'relative',
                ...panelItemArmedStyle(armed),
                ...panelItemDropStyle(drag.dropTargetId === it.key),
                ...(drag.dragId === it.key ? { opacity: 0.5 } : {}),
              }}
              {...dragProps}
              onContextMenu={(event) => {
                // В текстовом поле (поиск, дата) — штатное контекстное меню: вставка
                // из буфера обмена. Меню ряда там только мешает.
                if (isTextEntryTarget(event.target)) return;
                event.preventDefault();
                moveMode.arm(it.key);
                setMenu({ id: it.key, x: event.clientX, y: event.clientY });
              }}
            >
              {it.node}
              <PanelMoveHandle id={it.key} armed={armed} onArm={moveMode.toggle} />
            </div>
          );
        })}
      {/* Спойлер «Ещё» — про «мне это не нужно». Кнопка всегда на виду: она же цель для
          броска (первый элемент некуда спрятать, пока спойлера нет). */}
      {props.layoutId ? (
        <PanelSpoiler
          items={spoilerItems}
          alwaysVisible
          count={spoilerItems.length}
          hot={drag.overSpoiler}
          dragProps={drag.spoilerProps()}
          itemDragProps={(id) => drag.spoilerItemProps(id)}
          onRestore={(id) => layout.show(id)}
          onItemContextMenu={(id, event) => {
            event.preventDefault();
            moveMode.arm(id);
            setMenu({ id, x: event.clientX, y: event.clientY });
          }}
        />
      ) : null}
      {hiddenItems.length > 0 && (
        <div
          ref={(el) => {
            menuRef.current = el;
            setMenuAnchor(el);
          }}
          style={{ position: 'relative', flex: '0 0 auto' }}
        >
          <button
            type="button"
            data-toolbar-overflow
            onClick={() => setMenuOpen((v) => !v)}
            title={`Не поместились в строку (${hiddenItems.length})`}
            aria-label={`Ещё кнопки: ${hiddenItems.length}`}
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            ⋯
          </button>
          {menuOpen && (
            <PopupLayer>
            <div
              role="menu"
              data-toolbar-overflow-menu
              ref={popup.ref}
              style={{
                ...popup.style,
                display: 'grid',
                gap: 6,
                justifyItems: 'stretch',
                minWidth: 200,
                overflowY: 'auto',
                padding: 8,
                ...POPUP_SURFACE_STYLE,
                border: '1px solid var(--border)',
                borderRadius: 8,
                boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
              }}
            >
              {hiddenItems.map((it) => (
                <div key={it.key} onClick={() => setMenuOpen(false)}>
                  {it.node}
                </div>
              ))}
            </div>
            </PopupLayer>
          )}
        </div>
      )}
      <PanelItemContextMenu
        state={menu ? { id: menu.id, label: menu.id, x: menu.x, y: menu.y, hidden: spoilered.has(menu.id) } : null}
        canMoveLeft={orderIndex(menu?.id ?? '') > 0}
        canMoveRight={
          orderIndex(menu?.id ?? '') >= 0 && orderIndex(menu?.id ?? '') < layout.order.length - 1
        }
        onMove={(id, direction) => layout.shift(id, direction)}
        onHide={(id) => {
          if (isKept(id)) return;
          layout.hide(id);
        }}
        onShow={(id) => layout.show(id)}
        onReset={layout.reset}
        onClose={() => setMenu(null)}
      />
    </div>
  );
}
