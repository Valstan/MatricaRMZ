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
