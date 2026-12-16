import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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

/**
 * Точка в системе окна — координаты щелчка мыши.
 *
 * Второй вид якоря: меню, открытое ПРАВОЙ кнопкой мыши, привязано не к элементу,
 * а к точке щелчка. Правила зажима — те же, что у кнопки: меню целиком в окне.
 */
export type PopupPoint = { x: number; y: number };

/** Где поставить меню: координаты и потолок высоты. */
export type AnchoredPlacement = {
  left: number;
  top: number;
  maxHeight: number;
  /** Задаётся, только когда меню растягивается по ширине кнопки. */
  width?: number;
};

/**
 * Куда поставить меню в СИСТЕМЕ ОКНА (`position: fixed`).
 *
 * Меню привязано либо к ЭЛЕМЕНТУ (кнопка, плашка), либо к ТОЧКЕ (щелчок правой
 * кнопкой мыши). Правила — одни и те же для обоих якорей, и все четыре стороны
 * окна учтены:
 *
 * - запасной край окна `margin = 8`;
 * - меню не уезжает за правый край окна и не уходит левее него;
 * - если снизу не помещается — открывается НАД якорем (`putAbove`), якорем становится
 *   нижний край меню;
 * - если и сверху не помещается — у меню есть потолок высоты (`maxHeight`), лишнее
 *   ПРОКРУЧИВАЕТСЯ внутри, а не обрезается краем окна.
 *
 * Ширина — из САМОГО меню (`menu.width`), то есть из его раскладки, а не из ширины
 * окна: растянутое на окно меню зажим уводит к левому краю (см. `POPUP_HIDDEN_STYLE`).
 *
 * Функция читает размер окна сама — так правила зажима остаются в одном файле и в том
 * же виде, в каком их держит сторож; в тестах окно подменяется (`vi.stubGlobal`).
 */
export function anchoredPopupPlacement(params: {
  /** Прямоугольник кнопки-якоря. */
  anchor?: Rect;
  /** Точка-якорь (щелчок мыши). Задаётся вместо прямоугольника. */
  point?: PopupPoint;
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
  const width = params.matchAnchorWidth && a ? a.width : m.width;

  // ── Горизонталь ────────────────────────────────────────────────────────────
  // Меню открывается левым краем по левому краю якоря; у точки-якоря — в самой точке.
  let left = params.point
    ? params.point.x
    : a
      ? params.align === 'right'
        ? a.right - width
        : a.left
      : margin;
  if (left + width > window.innerWidth - margin) left = window.innerWidth - margin - width;
  if (left < margin) left = margin;

  // ── Вертикаль ──────────────────────────────────────────────────────────────
  // Две границы якоря: нижняя — на что меню опирается, раскрываясь ВНИЗ; верхняя —
  // на что оно опирается, перевернувшись ВВЕРХ. У точки-якоря обе границы совпадают:
  // щелчок — это точка, и меню раскрывается от неё вниз либо вверх.
  const belowY = params.point ? params.point.y : a ? a.bottom + gap : margin;
  const aboveY = params.point ? params.point.y : a ? a.top - gap : margin;
  const spaceBelow = window.innerHeight - margin - belowY;
  const spaceAbove = aboveY - margin;
  // Под якорем, а если внизу не помещается — над ним (у планшета экран низкий).
  const putAbove = m.height > spaceBelow && spaceAbove > spaceBelow;

  let top = putAbove ? aboveY - m.height : belowY;
  if (top < margin) top = margin;
  if (top > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - margin);

  // Потолок высоты — по месту, где меню раскрыто: до края окна снизу либо до якоря
  // сверху. Лишнее прокручивается ВНУТРИ меню, а не срезается краем окна.
  let maxHeight = putAbove ? aboveY - top : window.innerHeight - margin - top;
  if (maxHeight <= 0) {
    // Совсем тесно (якорь почти за краем окна) — меню занимает окно от верхнего края.
    top = margin;
    maxHeight = Math.max(0, window.innerHeight - 2 * margin);
  }

  return {
    left: Math.round(left),
    top: Math.round(top),
    maxHeight: Math.floor(maxHeight),
    ...(params.matchAnchorWidth && a ? { width: Math.round(width) } : {}),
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
  return usePopupPlacement(open, anchor, null, opts);
}

/**
 * Координаты меню, привязанного к ТОЧКЕ (контекстное меню по правой кнопке мыши).
 *
 * Правила — те же, что у `useAnchoredPopup`, потому что это тот же механизм:
 * меню целиком помещается в окно по всем четырём сторонам — при нехватке места
 * справа сдвигается влево, при нехватке места снизу переворачивается вверх, а при
 * нехватке высоты прокручивается внутри.
 */
export function usePointPopup(
  open: boolean,
  point: PopupPoint | null,
  opts: AnchoredOptions = {},
): AnchoredPopup {
  return usePopupPlacement(open, null, point, opts);
}

/**
 * Общий механизм: измерить меню в его собственной раскладке и поставить его в окно.
 *
 * Меню меряется ПОСЛЕ того, как оно отрисовано (и до того, как его увидит оператор):
 * до замера оно скрыто (`POPUP_HIDDEN_STYLE`), а показывается уже с готовыми
 * координатами — мерцания в другой позиции не бывает.
 */
function usePopupPlacement(
  open: boolean,
  anchor: HTMLElement | null,
  point: PopupPoint | null,
  opts: AnchoredOptions,
): AnchoredPopup {
  const [node, setNode] = useState<HTMLElement | null>(null);
  // С ПЕРВОГО кадра меню в своей раскладке (`position: fixed`) — иначе замер берёт
  // ширину растянутого на окно блока, и зажим уводит меню к левому краю окна.
  const [style, setStyle] = useState<React.CSSProperties>(POPUP_HIDDEN_STYLE);
  const ref = useCallback((el: HTMLElement | null) => setNode(el), []);
  // Последние вычисленные координаты: по ним видно, что место НЕ изменилось, и
  // перерисовка не нужна (иначе получился бы «дребезг» при перезамерах).
  const lastPlacementRef = useRef<string>('');

  // Точку-якорь берём ЧИСЛАМИ: объект `{x, y}` меняется на каждом рендере, и хук
  // перезамерял бы (и перерисовывал) меню без нужды.
  const pointX = point?.x;
  const pointY = point?.y;
  const align = opts.align;
  const gap = opts.gap;
  const matchAnchorWidth = opts.matchAnchorWidth;

  const measure = useCallback(() => {
    if (!open || !node) return;
    const m = node.getBoundingClientRect();

    let placement: AnchoredPlacement | null = null;
    if (anchor) {
      const a = anchor.getBoundingClientRect();
      placement = anchoredPopupPlacement({
        anchor: { left: a.left, right: a.right, top: a.top, bottom: a.bottom, width: a.width },
        menu: { width: m.width, height: m.height },
        align,
        gap,
        matchAnchorWidth,
      });
    } else if (pointX !== undefined && pointY !== undefined) {
      placement = anchoredPopupPlacement({
        point: { x: pointX, y: pointY },
        menu: { width: m.width, height: m.height },
      });
    }
    if (!placement) return;

    // Те же координаты — перерисовывать нечего: это же защищает от «дребезга»
    // при перезамерех (см. ResizeObserver ниже).
    const signature = `${placement.left}|${placement.top}|${placement.maxHeight}|${placement.width ?? ''}`;
    if (signature === lastPlacementRef.current) return;
    lastPlacementRef.current = signature;

    setStyle({
      position: 'fixed',
      left: placement.left,
      top: placement.top,
      zIndex: POPUP_Z_INDEX,
      maxHeight: placement.maxHeight,
      visibility: 'visible',
      ...(placement.width !== undefined ? { width: placement.width } : {}),
    });
  }, [open, anchor, node, pointX, pointY, align, gap, matchAnchorWidth]);

  // Узел меню сменился (меню перерисовали) — старое место может быть чужим, поэтому
  // до нового замера меню скрыто. Мерцания в другой позиции не бывает.
  //
  // Эффект стоит ПЕРЕД замером: сначала «забываем» прежние координаты, потом меряем.
  const lastNodeRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (lastNodeRef.current === node) return;
    lastNodeRef.current = node;
    lastPlacementRef.current = '';
    if (node && open) setStyle(POPUP_HIDDEN_STYLE);
  }, [node, open]);

  useLayoutEffect(() => {
    if (!open) {
      lastPlacementRef.current = '';
      setStyle(POPUP_HIDDEN_STYLE);
      return;
    }
    measure();
  }, [open, measure]);

  // Размер меню может измениться ПОСЛЕ замера: подгрузилась шапка ступени, появился
  // поиск, встал шрифт. Тогда зажим посчитан по устаревшему размеру, и меню может
  // вылезти за край окна (вправо — на ширину, которая прибавилась). Наблюдаем за
  // размером и перемеряем, когда он изменился.
  useEffect(() => {
    if (!open || !node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      measure();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, node, measure]);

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
