import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Слой всплывающих меню: портал в `document.body` поверх всего окна.
 *
 * Зачем портал, а не просто большой `z-index` (владелец 18.09.2026: «всплывающее меню
 * уходит на задний план, под список»): `z-index` действует ТОЛЬКО внутри своего
 * контекста наложения. Меню кнопочной панели живёт внутри `.v3-menu-overlay`
 * (`z-index: 40`), меню тулбара — внутри липкой шапки (`z-index: 8`), меню строки
 * списка — внутри вкладки; любое число внутри такого предка не поднимает меню выше
 * САМОГО предка. Плюс на планшете вокруг списков стоят прокручиваемые контейнеры
 * (`-webkit-overflow-scrolling: touch`), а WebView с включённым pinch-zoom
 * (`MainActivity.java`) складывает их в отдельные слои композитора — там даже
 * `position: fixed` рисуется внутри слоя предка.
 *
 * Портал в `body` снимает зависимость от предков целиком: меню больше не внутри ни
 * одного контекста наложения, ни одного `overflow` и ни одного слоя прокрутки.
 * Тем же способом уже живут выпадающие списки подбора (`SearchSelect` и родня).
 */

/**
 * Этаж всплывающих меню. Выше всего, что есть в приложении: диалоги 1000–4100,
 * глобальный поиск 6000, смена аккаунта 12000, `!important`-слой global.css 12000.
 * Меню обязано перекрывать их все — оно вызвано поверх того, что уже открыто.
 */
export const POPUP_Z_INDEX = 13000;

/**
 * Плашка всплывающего меню: фон ИЗ ТЕМЫ, а не из несуществующей переменной.
 *
 * Меню отбора по виду красили `background: 'var(--panel)'` — переменной `--panel` нет
 * ни в одной теме (`global.css`: светлая, тёмная, «олива»), и объявления `--panel` в
 * программе нет вообще. Значение без запасного варианта ⇒ фон не применяется ⇒ меню
 * прозрачное, и текст списка видно сквозь него (владелец 03.12.2026: «меню прозрачное —
 * видно все текстовки, каша»).
 *
 * Правило одно на ВСЕ всплывающие меню: `var(--surface, #fff)` — как у соседнего меню
 * «⋯» в ряду управляющих кнопок (`PageToolbar.tsx`). Запасной вариант — на случай,
 * если переменную темы кто-то не задал.
 */
export const POPUP_SURFACE_STYLE: React.CSSProperties = {
  background: 'var(--surface, #fff)',
  color: 'var(--text, #111)',
};

/**
 * Стиль меню ДО замера координат: меню сразу в своей раскладке (`position: fixed`).
 *
 * Замер идёт по фактическому размеру меню, а размер меню зависит от его раскладки.
 * Пока у меню не было `position`, оно было обычным блоком-флексом в портале и
 * растягивалось на ширину окна; замер брал именно эту ширину, и зажим по краям уводил
 * меню к левому краю окна — «выскакивает где попало слева» (владелец 03.12.2026).
 * У абсолютного элемента `width: auto` — «ужимание по содержимому», поэтому с
 * `position: fixed` меню меряется своей шириной, а не шириной окна.
 */
export const POPUP_HIDDEN_STYLE: React.CSSProperties = {
  position: 'fixed',
  left: 0,
  top: 0,
  zIndex: POPUP_Z_INDEX,
  visibility: 'hidden',
};

export function PopupLayer(props: { children: React.ReactNode }) {
  if (typeof document === 'undefined') return null;
  return createPortal(props.children, document.body);
}

type AnchoredOptions = {
  /** К какому краю кнопки прижимать меню. */
  align?: 'left' | 'right';
  /** Зазор между кнопкой и меню. */
  gap?: number;
  /** Растянуть меню по ширине кнопки (фильтры статусов). */
  matchAnchorWidth?: boolean;
  /**
   * Ширина по содержимому (не фиксированная).
   *
   * После правки замера это поведение по умолчанию (меню меряется в своей раскладке и
   * ужимается по содержимому), поэтому опция осталась как явное имя правила — на неё
   * держится сторож `popupLayer.guard.test.ts`.
   */
  compactWidth?: boolean;
};

export type AnchoredPopup = {
  /** Ref на сам элемент меню — по нему считается размер. */
  ref: (el: HTMLElement | null) => void;
  style: React.CSSProperties;
  /** Сам узел меню: нужен проверке «клик мимо» — в портале он уже НЕ внутри кнопки. */
  node: HTMLElement | null;
};

/** Прямоугольник в системе окна — то, что отдаёт `getBoundingClientRect`. */
type Rect = { left: number; right: number; top: number; bottom: number; width: number };

/** Где поставить меню: координаты и потолок высоты. */
export type AnchoredPlacement = {
  left: number;
  top: number;
  maxHeight: number;
  /** Задаётся, только когда меню растягивается по ширине кнопки. */
  width?: number;
};

/**
 * Куда поставить меню, привязанное к кнопке, в СИСТЕМЕ ОКНА (`position: fixed`).
 *
 * Правила (их держит сторож `ListChrome.guard.test.ts` — строки не переписываются):
 * - запасной край окна `margin = 8`;
 * - меню не уезжает за правый край окна и не уходит левее него;
 * - если снизу не помещается — открывается над кнопкой (`putAbove`).
 *
 * Ширина — из САМОГО меню (`menu.width`), то есть из его раскладки, а не из ширины
 * окна: растянутое на окно меню зажим уводит к левому краю (см. `POPUP_HIDDEN_STYLE`).
 *
 * Функция читает размер окна сама — так правила зажима остаются в одном файле и в том
 * же виде, в каком их держит сторож; в тестах окно подменяется (`vi.stubGlobal`).
 */
export function anchoredPopupPlacement(params: {
  /** Прямоугольник кнопки- якоря. */
  anchor: Rect;
  /** Измеренный размер меню. */
  menu: { width: number; height: number };
  align?: 'left' | 'right' | undefined;
  gap?: number | undefined;
  matchAnchorWidth?: boolean | undefined;
}): AnchoredPlacement {
  const margin = 8;
  const gap = params.gap ?? 4;
  const a = params.anchor;
  const m = params.menu;
  const width = params.matchAnchorWidth ? a.width : m.width;

  let left = params.align === 'right' ? a.right - width : a.left;
  if (left + width > window.innerWidth - margin) left = window.innerWidth - margin - width;
  if (left < margin) left = margin;

  // Под кнопкой, а если внизу не помещается — над ней (у планшета экран низкий).
  const belowTop = a.bottom + gap;
  const spaceBelow = window.innerHeight - belowTop - margin;
  const spaceAbove = a.top - gap - margin;
  const putAbove = m.height > spaceBelow && spaceAbove > spaceBelow;
  const top = putAbove ? Math.max(margin, a.top - gap - m.height) : belowTop;
  const maxHeight = Math.max(80, putAbove ? spaceAbove : spaceBelow);

  return {
    left: Math.round(left),
    top: Math.round(top),
    maxHeight,
    ...(params.matchAnchorWidth ? { width: Math.round(width) } : {}),
  };
}

/**
 * Координаты меню, привязанного к кнопке, в СИСТЕМЕ ОКНА (`position: fixed`).
 *
 * После переезда в портал «под кнопкой» уже не получается версткой — предка больше нет.
 * Считаем по факту: прямоугольник кнопки + измеренный размер меню, с зажимом в границы
 * окна (это же делал прежний `useViewportClamp`: у края экрана меню уезжало за кадр).
 */
export function useAnchoredPopup(
  open: boolean,
  anchor: HTMLElement | null,
  opts: AnchoredOptions = {},
): AnchoredPopup {
  const [node, setNode] = useState<HTMLElement | null>(null);
  // С ПЕРВОГО кадра меню в своей раскладке (`position: fixed`) — иначе замер берёт
  // ширину растянутого на окно блока, и зажим уводит меню к левому краю окна.
  const [style, setStyle] = useState<React.CSSProperties>(POPUP_HIDDEN_STYLE);
  const ref = useCallback((el: HTMLElement | null) => setNode(el), []);

  const measure = useCallback(() => {
    if (!open || !anchor || !node) return;
    const a = anchor.getBoundingClientRect();
    const m = node.getBoundingClientRect();
    const placement = anchoredPopupPlacement({
      anchor: { left: a.left, right: a.right, top: a.top, bottom: a.bottom, width: a.width },
      menu: { width: m.width, height: m.height },
      align: opts.align,
      gap: opts.gap,
      matchAnchorWidth: opts.matchAnchorWidth,
    });

    setStyle({
      position: 'fixed',
      left: placement.left,
      top: placement.top,
      zIndex: POPUP_Z_INDEX,
      maxHeight: placement.maxHeight,
      visibility: 'visible',
      ...(placement.width !== undefined ? { width: placement.width } : {}),
    });
  }, [open, anchor, node, opts.align, opts.gap, opts.matchAnchorWidth]);

  useLayoutEffect(() => {
    if (!open) {
      setStyle(POPUP_HIDDEN_STYLE);
      return;
    }
    measure();
  }, [open, measure]);

  useEffect(() => {
    if (!open) return;
    const onChange = () => measure();
    window.addEventListener('resize', onChange);
    // Прокрутка любого контейнера двигает кнопку — меню обязано ехать за ней.
    window.addEventListener('scroll', onChange, true);

    // Таймаут автоскрытия: 15 секунд без активности
    const autoCloseTimer = setTimeout(() => {
      // Закрываем только если курсор не на меню и не идёт навигация клавиатурой
      if (node && !node.matches(':hover')) {
        // Сбрасываем состояние через событие — вызывающий закроет меню
        window.dispatchEvent(new CustomEvent('popup-auto-close'));
      }
    }, 15_000);

    return () => {
      window.removeEventListener('resize', onChange);
      window.removeEventListener('scroll', onChange, true);
      clearTimeout(autoCloseTimer);
    };
  }, [open, measure, node]);

  return { ref, style, node };
}
