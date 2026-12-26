import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  normalizeValentinkiOverlayBounds,
  normalizeValentinkiWidgetLayout,
  parseValentinkiOverlayLayout,
  VALENTINKI_OVERLAY_DARK_COLOR,
  VALENTINKI_OVERLAY_LIGHT_COLOR,
  VALENTINKI_WIDGET_SCALE_MAX,
  VALENTINKI_WIDGET_SCALE_MIN,
  valentinkiOverlayFloorColors,
  valentinkiOverlayPointHitsWidget,
  valentinkiOverlayShowDecision,
} from './valentinkiOverlay.js';
import { VALENTINKI_WIDGET_DEFAULTS } from './valentinkiSettings.js';

/**
 * Нативный оверлей «Валентинок» — хост окна и решение о показе.
 *
 * Electron в тесте не поднимается: проверяются чистые решения модуля — когда оверлей
 * показывается, какие цвета у виджета, где он стоит и куда попадает мышь. Поведение окна
 * (прозрачность, сквозной ввод, always-on-top) проверяется стендом и CI-сборкой.
 */

/** Файл страницы сцены — в репозитории, а не в собранном клиенте. */
const SCENE_HTML = readFileSync(fileURLToPath(new URL('../../renderer/overlay.html', import.meta.url)), 'utf8');
const SCENE_SOURCE = readFileSync(
  fileURLToPath(new URL('../../renderer/src/ui/valentinkiOverlay/scene.ts', import.meta.url)),
  'utf8',
);
const PRELOAD_SOURCE = readFileSync(fileURLToPath(new URL('../../preload/overlay.ts', import.meta.url)), 'utf8');
const CALENDAR_HTML = readFileSync(fileURLToPath(new URL('../../renderer/calendar.html', import.meta.url)), 'utf8');
const CALENDAR_SOURCE = readFileSync(
  fileURLToPath(new URL('../../renderer/src/ui/valentinkiCalendar/calendar.ts', import.meta.url)),
  'utf8',
);
const CALENDAR_PRELOAD = readFileSync(
  fileURLToPath(new URL('../../preload/calendar.ts', import.meta.url)),
  'utf8',
);
const CALENDAR_HOST = readFileSync(
  fileURLToPath(new URL('./valentinkiCalendar.ts', import.meta.url)),
  'utf8',
);
const VITE_CONFIG = readFileSync(
  fileURLToPath(new URL('../../../electron.vite.config.ts', import.meta.url)),
  'utf8',
);

describe('решение «показывать оверлей или прятать»', () => {
  const base = {
    enabled: true,
    screenLocked: false,
  };

  it('включено, никто не мешает — показываем', () => {
    expect(valentinkiOverlayShowDecision(base)).toEqual({ visible: true, reason: 'ok' });
  });

  it('оформление выключено — прячем с честной причиной', () => {
    expect(valentinkiOverlayShowDecision({ ...base, enabled: false })).toEqual({
      visible: false,
      reason: 'disabled',
    });
  });

  it('экран заблокирован — прячем', () => {
    expect(valentinkiOverlayShowDecision({ ...base, screenLocked: true })).toEqual({
      visible: false,
      reason: 'screen-locked',
    });
  });

  it('фокус другого окна и простой не прячут: решение зависит только от включённости и блокировки', () => {
    expect(valentinkiOverlayShowDecision({ enabled: true, screenLocked: false })).toEqual({
      visible: true,
      reason: 'ok',
    });
  });

  it('приоритет причин: выключено важнее блокировки', () => {
    expect(valentinkiOverlayShowDecision({ enabled: false, screenLocked: true })).toEqual({
      visible: false,
      reason: 'disabled',
    });
    expect(valentinkiOverlayShowDecision({ enabled: true, screenLocked: true })).toEqual({
      visible: false,
      reason: 'screen-locked',
    });
  });
});

describe('место и размер виджета', () => {
  it('нормализует раскладку и ограничивает масштаб разумными границами', () => {
    expect(normalizeValentinkiWidgetLayout({ x: 100.4, y: 200.6, scale: 1.23456 })).toEqual({
      x: 100,
      y: 201,
      scale: 1.235,
    });
    expect(normalizeValentinkiWidgetLayout({ x: -5, y: -6, scale: 99 })).toEqual({
      x: 0,
      y: 0,
      scale: VALENTINKI_WIDGET_SCALE_MAX,
    });
    expect(normalizeValentinkiWidgetLayout({ x: 10, y: 20, scale: 0.01 })?.scale).toBe(
      VALENTINKI_WIDGET_SCALE_MIN,
    );
    expect(normalizeValentinkiWidgetLayout(null)).toBeNull();
    expect(normalizeValentinkiWidgetLayout({ x: '10', y: 20, scale: 1 })).toBeNull();
  });

  it('битый файл раскладки не роняет оверлей — берётся умолчание', () => {
    expect(parseValentinkiOverlayLayout('{"x":12,"y":34,"scale":1.5}')).toEqual({
      x: 12,
      y: 34,
      scale: 1.5,
    });
    expect(parseValentinkiOverlayLayout('not json')).toBeNull();
    expect(parseValentinkiOverlayLayout(undefined)).toBeNull();
  });

  it('прямоугольник виджета принимается только с неотрицательными размерами', () => {
    expect(normalizeValentinkiOverlayBounds({ x: 1, y: 2, width: 3, height: 4 })).toEqual({
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    });
    expect(normalizeValentinkiOverlayBounds({ x: 1, y: 2, width: -1, height: 4 })).toBeNull();
    expect(normalizeValentinkiOverlayBounds({ x: 1, y: 2, width: '3', height: 4 })).toBeNull();
  });

  it('мышь ловит только виджет с небольшим запасом, а не весь экран', () => {
    const bounds = { x: 100, y: 200, width: 50, height: 40 };
    expect(valentinkiOverlayPointHitsWidget({ x: 125, y: 220 }, bounds, 3)).toBe(true);
    expect(valentinkiOverlayPointHitsWidget({ x: 98, y: 220 }, bounds, 3)).toBe(true);
    expect(valentinkiOverlayPointHitsWidget({ x: 96, y: 220 }, bounds, 3)).toBe(false);
    expect(valentinkiOverlayPointHitsWidget({ x: 125, y: 220 }, null, 3)).toBe(false);
    expect(valentinkiOverlayPointHitsWidget({ x: 125, y: 220 }, { ...bounds, width: 0 }, 3)).toBe(false);
  });
});

describe('цвета этажей', () => {
  it('по умолчанию — цвета программы', () => {
    const colors = valentinkiOverlayFloorColors(VALENTINKI_WIDGET_DEFAULTS, VALENTINKI_OVERLAY_LIGHT_COLOR);
    expect(colors).toEqual({
      floor1: VALENTINKI_WIDGET_DEFAULTS.fg1,
      floor2: VALENTINKI_WIDGET_DEFAULTS.fg2,
      floor3: VALENTINKI_WIDGET_DEFAULTS.fg3,
    });
  });

  it('невалидный цвет этажа откатывается на общий', () => {
    const colors = valentinkiOverlayFloorColors(
      { ...VALENTINKI_WIDGET_DEFAULTS, fg1: '', fg: '#111111', fg2: '' },
      VALENTINKI_OVERLAY_DARK_COLOR,
    );
    expect(colors.floor1).toBe('#111111');
    expect(colors.floor2).toBe('#111111');
    expect(colors.floor3).toBe(VALENTINKI_WIDGET_DEFAULTS.fg3);
  });

  it('невалидный этаж и невалидный общий цвет — цвет темы', () => {
    const dark = valentinkiOverlayFloorColors(
      { ...VALENTINKI_WIDGET_DEFAULTS, fg1: '', fg: '' },
      VALENTINKI_OVERLAY_DARK_COLOR,
    );
    expect(dark.floor1).toBe(VALENTINKI_OVERLAY_DARK_COLOR);
    const light = valentinkiOverlayFloorColors(
      { ...VALENTINKI_WIDGET_DEFAULTS, fg1: '', fg: '' },
      VALENTINKI_OVERLAY_LIGHT_COLOR,
    );
    expect(light.floor1).toBe(VALENTINKI_OVERLAY_LIGHT_COLOR);
  });
});

describe('страница сцены', () => {
  it('отдельный вход рендера: не data-URL, а файл', () => {
    // Сцена — обычная страница рендера: формулы рисунков неона живут в её модуле и
    // покрыты тестом, а не в строке HTML главного процесса.
    expect(SCENE_HTML).toContain('<canvas id="neon">');
    expect(SCENE_HTML).toContain('/src/ui/valentinkiOverlay/scene.ts');
  });

  it('сцена принимает состояние из главного процесса', () => {
    expect(SCENE_SOURCE).toContain('window.__valentinkiApply');
    // Формулы рисунков — из модуля, а не продублированы в сцене.
    expect(SCENE_SOURCE).toContain("from './neon.js'");
    expect(SCENE_SOURCE).not.toContain('function valentinkiNeonLevel');
  });

  it('у виджета есть ручка изменения размера и перетаскивание', () => {
    expect(SCENE_HTML).toContain('id="clock-resize"');
    expect(SCENE_HTML).toContain('id="clock-floors"');
    expect(SCENE_HTML).toContain('id="clock-menu"');
    expect(SCENE_HTML).toContain('cursor: nwse-resize');
    expect(SCENE_HTML).toContain('pointer-events: none');
    expect(SCENE_SOURCE).toContain('beginWidgetInteraction');
    expect(SCENE_SOURCE).toContain('resizeValentinkiWidget');
    expect(SCENE_SOURCE).toContain('setPointerCapture');
    expect(SCENE_SOURCE).toContain('reportBounds');
    expect(SCENE_SOURCE).toContain('commitLayout');
  });

  it('виджет пишет месяц в родительном падеже и показывает меню модулей', () => {
    expect(SCENE_SOURCE).toContain('valentinkiDayMonthLabel');
    expect(SCENE_SOURCE).toContain('valentinkiOverlayMenuModel');
    expect(SCENE_SOURCE).toContain("addEventListener('contextmenu'");
    expect(SCENE_SOURCE).toContain('openCalendar');
    expect(SCENE_SOURCE).toContain('setSetting');
  });

  it('сцена и главный процесс связаны отдельным preload-мостом', () => {
    expect(PRELOAD_SOURCE).toContain("exposeInMainWorld('matricaValentinkiOverlay'");
    expect(PRELOAD_SOURCE).toContain('valentinki-overlay:layout');
    expect(PRELOAD_SOURCE).toContain('valentinki-overlay:bounds');
    expect(PRELOAD_SOURCE).toContain('valentinki-overlay:interaction');
    expect(PRELOAD_SOURCE).toContain('valentinki-overlay:pointer-inside');
    expect(PRELOAD_SOURCE).toContain('valentinki-overlay:menu-open');
    expect(PRELOAD_SOURCE).toContain('valentinki-overlay:open-calendar');
    expect(PRELOAD_SOURCE).toContain('valentinki-overlay:set-setting');
    expect(VITE_CONFIG, 'overlay.cjs должен собираться вместе с остальными preload').toContain(
      "overlay: resolve(__dirname, 'src/preload/overlay.ts')",
    );
  });

  it('производственный календарь — отдельное окно рендера и отдельный preload', () => {
    expect(CALENDAR_HTML).toContain('id="calendar-root"');
    expect(CALENDAR_HTML).toContain('/src/ui/valentinkiCalendar/calendar.ts');
    expect(CALENDAR_SOURCE).toContain('5-дневка');
    expect(CALENDAR_SOURCE).toContain('6-дневка');
    expect(CALENDAR_SOURCE).toContain('Печать');
    expect(CALENDAR_SOURCE).toContain('Word');
    expect(CALENDAR_SOURCE).toContain('Excel');
    expect(CALENDAR_SOURCE).toContain('valentinkiMonthWeeks');
    expect(CALENDAR_SOURCE).toContain('cal-month-block');
    expect(CALENDAR_SOURCE).toContain('valentinkiHolidayTitle');
    expect(CALENDAR_SOURCE).toContain('valentinkiShiftedFrom');
    expect(CALENDAR_PRELOAD).toContain("exposeInMainWorld('matricaValentinkiCalendar'");
    expect(CALENDAR_PRELOAD).toContain('valentinki-calendar:resize');
    expect(CALENDAR_PRELOAD).toContain('valentinki-calendar:save-file');
    expect(CALENDAR_HOST).toContain('openValentinkiCalendar');
    expect(CALENDAR_HOST).toContain('valentinki-calendar:save-file');
    expect(VITE_CONFIG).toContain("calendar: resolve(__dirname, 'src/renderer/calendar.html')");
    expect(VITE_CONFIG).toContain("calendar: resolve(__dirname, 'src/preload/calendar.ts')");
  });
});
