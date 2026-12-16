import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  anchoredPopupPlacement,
  POPUP_HIDDEN_STYLE,
  POPUP_SURFACE_STYLE,
  type AnchoredPlacement,
} from './PopupLayer.js';

// Промт КАРМАНА #1086: меню отбора по виду открывалось не под кнопкой, а у левого
// края окна, и было прозрачным.
//
// Два корня (живой факт на стенде, 03.12.2026):
// 1. ПРОЗРАЧНОСТЬ — фон меню был задан переменной `--panel`, которой нет ни в одной
//    теме; без запасного значения фон не применялся вовсе.
// 2. УЕЗД ВЛЕВО — координаты считались, когда у меню ещё не было `position: fixed`:
//    меню было обычным блоком в портале и растягивалось на ширину окна, зажим по
//    краям уводил его к левому краю.
//
// Здесь проверяются ПРАВИЛА расчёта места и стили плашки. Раскладку целиком живёт
// браузер — её проверяет стенд (`.verifier-electron/popup-harness/`), а в тестах
// размер окна подменяется.

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Окно нужного размера — расчёт места читает размер окна сам. */
function viewport(innerWidth: number, innerHeight: number): void {
  vi.stubGlobal('window', { innerWidth, innerHeight });
}

/** Кнопка-якорь: прямоугольник в системе окна. */
function anchorRect(overrides: Partial<{ left: number; right: number; top: number; bottom: number; width: number }> = {}) {
  return { left: 490, right: 590, top: 20, bottom: 48, width: 100, ...overrides };
}

function place(params: {
  anchor?: ReturnType<typeof anchorRect>;
  menu?: { width: number; height: number };
  align?: 'left' | 'right';
  gap?: number;
  matchAnchorWidth?: boolean;
}): AnchoredPlacement {
  return anchoredPopupPlacement({
    anchor: params.anchor ?? anchorRect(),
    menu: params.menu ?? { width: 200, height: 90 },
    align: params.align,
    gap: params.gap,
    matchAnchorWidth: params.matchAnchorWidth,
  });
}

describe('всплывающее меню меряется в своей раскладке', () => {
  it('скрытое меню сразу в системе окна — иначе замер берёт ширину окна', () => {
    // `position: fixed` даёт «ужимание по содержимому»: без него меню — обычный блок
    // в портале и растягивается на всю ширину окна (это и уводило меню влево).
    expect(POPUP_HIDDEN_STYLE.position).toBe('fixed');
    expect(POPUP_HIDDEN_STYLE.visibility).toBe('hidden');
  });

  it('плашка непрозрачна: фон из темы, а не из несуществующей переменной', () => {
    expect(POPUP_SURFACE_STYLE.background).toContain('var(--surface');
    expect(POPUP_SURFACE_STYLE.background).not.toContain('var(--panel');
    expect(POPUP_SURFACE_STYLE.color).toContain('var(--text');
  });
});

describe('меню встаёт под кнопку', () => {
  it('левым краем кнопки и под ней', () => {
    viewport(1600, 900);
    const p = place({});
    expect(p.left).toBe(490);
    expect(p.top).toBe(52); // низ кнопки 48 + зазор 4
  });

  it('у правого края окна — не уезжает за него', () => {
    viewport(1600, 900);
    const p = place({ anchor: anchorRect({ left: 1500, right: 1600, width: 100 }) });
    expect(p.left).toBe(1600 - 8 - 200);
    expect(p.left + 200).toBeLessThanOrEqual(1600 - 8);
  });

  it('у левого края окна — не уходит левее запаса', () => {
    viewport(1600, 900);
    const p = place({ anchor: anchorRect({ left: 2, right: 102 }) });
    expect(p.left).toBe(8);
  });

  it('прижатие к правому краю кнопки — по align', () => {
    viewport(1600, 900);
    const p = place({ align: 'right' });
    expect(p.left).toBe(590 - 200);
  });

  it('снизу не помещается — открывается вверх', () => {
    viewport(1600, 400);
    const p = place({ anchor: anchorRect({ top: 300, bottom: 328 }) });
    expect(p.top).toBeLessThan(300);
    expect(p.top).toBe(300 - 4 - 90);
  });

  it('потолок высоты — по окну, а не по содержимому', () => {
    viewport(1600, 900);
    const p = place({});
    expect(p.maxHeight).toBe(900 - 52 - 8);
  });
});

describe('ширина меню — его собственная', () => {
  it('берётся по содержимому меню, а не по ширине окна', () => {
    // Растянутое на окно меню (ширина 1600) уводило зажим к левому краю.
    // Собственная ширина 200 — зажим не трогает левый край.
    viewport(1600, 900);
    const p = place({ menu: { width: 200, height: 90 } });
    expect(p.left).toBe(490);
    expect(p.width).toBeUndefined();
  });

  it('по ширине кнопки — когда так сказано (отбор статусов)', () => {
    viewport(1600, 900);
    const p = place({ matchAnchorWidth: true });
    expect(p.width).toBe(100);
  });
});

/**
 * Владелец 09.12.2026: контекстное меню плашки фильтра уезжало вправо и вниз за
 * пределы окна — нижние пункты («Отгрузка двигателя», «Выходной контроль»)
 * обрезались краем экрана.
 *
 * Меню обязано помещаться в окно ПО ВСЕМ ЧЕТЫРЁМ СТОРОНАМ при любом размере окна:
 * не хватило места справа — сдвиг влево; не хватило снизу — переворот вверх; не
 * хватило высоты — прокрутка внутри, а не обрезка краем окна.
 */
const WINDOW_SIZES = [
  { w: 1920, h: 1080 },
  { w: 1600, h: 900 },
  { w: 1366, h: 768 },
  { w: 1280, h: 720 },
  { w: 1024, h: 600 },
  { w: 800, h: 480 },
  { w: 640, h: 400 },
] as const;

/** Прямоугольник меню после раскладки: высота — измеренная, но не выше потолка. */
function menuBox(p: AnchoredPlacement, menu: { width: number; height: number }) {
  const height = Math.min(menu.height, p.maxHeight);
  return { left: p.left, top: p.top, right: p.left + menu.width, bottom: p.top + height };
}

/** Меню целиком в окне — по всем четырём сторонам, с запасом от края. */
function expectInsideWindow(box: { left: number; top: number; right: number; bottom: number }, w: number, h: number) {
  expect(box.left, 'меню ушло левее края окна').toBeGreaterThanOrEqual(8);
  expect(box.top, 'меню ушло выше края окна').toBeGreaterThanOrEqual(8);
  expect(box.right, 'меню ушло за правый край окна').toBeLessThanOrEqual(w - 8);
  expect(box.bottom, 'меню ушло за нижний край окна').toBeLessThanOrEqual(h - 8);
}

describe('меню целиком в окне — по всем четырём сторонам', () => {
  for (const size of WINDOW_SIZES) {
    it(`окно ${size.w}×${size.h}: ступень у правого и нижнего края`, () => {
      viewport(size.w, size.h);
      const menu = { width: 240, height: 420 };
      // Худший случай: ступень стоит у ПРАВОГО и НИЖНЕГО края окна.
      const p = place({
        anchor: anchorRect({
          left: size.w - 120,
          right: size.w - 20,
          top: size.h - 60,
          bottom: size.h - 30,
          width: 100,
        }),
        menu,
      });
      expectInsideWindow(menuBox(p, menu), size.w, size.h);
    });

    it(`окно ${size.w}×${size.h}: ступень у левого и верхнего края`, () => {
      viewport(size.w, size.h);
      const menu = { width: 240, height: 420 };
      const p = place({
        anchor: anchorRect({ left: 4, right: 104, top: 4, bottom: 32, width: 100 }),
        menu,
      });
      expectInsideWindow(menuBox(p, menu), size.w, size.h);
    });

    it(`окно ${size.w}×${size.h}: контекстное меню по точке щелчка у правого и нижнего края`, () => {
      viewport(size.w, size.h);
      const menu = { width: 240, height: 420 };
      const p = anchoredPopupPlacement({
        point: { x: size.w - 12, y: size.h - 8 },
        menu,
      });
      expectInsideWindow(menuBox(p, menu), size.w, size.h);
    });
  }
});

describe('контекстное меню по точке щелчка', () => {
  it('у правого края окна — сдвигается влево', () => {
    viewport(1600, 900);
    const p = anchoredPopupPlacement({ point: { x: 1580, y: 100 }, menu: { width: 240, height: 200 } });
    expect(p.left).toBe(1600 - 8 - 240);
    expect(p.left + 240).toBeLessThanOrEqual(1600 - 8);
  });

  it('снизу не помещается — переворачивается вверх: якорем становится НИЗ меню', () => {
    viewport(1600, 500);
    const p = anchoredPopupPlacement({ point: { x: 100, y: 460 }, menu: { width: 240, height: 300 } });
    expect(p.top).toBe(460 - 300);
    expect(p.top + 300).toBeLessThanOrEqual(460);
  });

  it('не помещается ни снизу, ни сверху — прокручивается внутри, а не обрезается', () => {
    viewport(800, 300);
    const p = anchoredPopupPlacement({ point: { x: 100, y: 150 }, menu: { width: 240, height: 900 } });
    expect(p.maxHeight).toBeLessThan(900);
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(300 - 8);
  });

  it('у левого края окна — не уходит левее запаса', () => {
    viewport(1600, 900);
    const p = anchoredPopupPlacement({ point: { x: 2, y: 100 }, menu: { width: 240, height: 200 } });
    expect(p.left).toBe(8);
  });
});

describe('меню не перекрывает свой якорь', () => {
  it('открытое снизу — начинается ПОД якорем, с зазором', () => {
    viewport(1600, 900);
    const p = place({ anchor: anchorRect({ top: 100, bottom: 128 }) });
    expect(p.top).toBeGreaterThanOrEqual(128);
  });

  it('перевёрнутое вверх — заканчивается НАД якорем, с зазором', () => {
    viewport(1600, 400);
    const p = place({ anchor: anchorRect({ top: 300, bottom: 328 }) });
    expect(p.top + 90).toBeLessThanOrEqual(300 - 4);
  });
});

