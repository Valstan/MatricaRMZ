import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  VALENTINKI_OVERLAY_DARK_COLOR,
  VALENTINKI_OVERLAY_IDLE_SECONDS,
  VALENTINKI_OVERLAY_LIGHT_COLOR,
  valentinkiOverlayFloorColors,
  valentinkiOverlayShowDecision,
} from './valentinkiOverlay.js';
import { VALENTINKI_WIDGET_DEFAULTS } from './valentinkiSettings.js';

/**
 * Нативный оверлей «Валентинок» — хост окна и решение о показе.
 *
 * Electron в тесте не поднимается: проверяются чистые решения модуля — когда оверлей
 * показывается и какие цвета у виджета. Поведение окна (прозрачность, сквозной ввод,
 * always-on-top) проверено стендом Ф0 17.12.2026, а сама сцена — отдельным тестом.
 */

/** Файл страницы сцены — в репозитории, а не в собранном клиенте. */
const SCENE_HTML = readFileSync(fileURLToPath(new URL('../../renderer/overlay.html', import.meta.url)), 'utf8');

describe('решение «показывать оверлей или прятать»', () => {
  const base = {
    enabled: true,
    matrixFocused: false,
    screenLocked: false,
    idleSeconds: 0,
    idleThresholdSeconds: VALENTINKI_OVERLAY_IDLE_SECONDS,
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

  it('окно «Матрицы» в фокусе — прячем', () => {
    expect(valentinkiOverlayShowDecision({ ...base, matrixFocused: true })).toEqual({
      visible: false,
      reason: 'matrix-focused',
    });
  });

  it('простой дольше порога — прячем; меньше порога — показываем', () => {
    expect(valentinkiOverlayShowDecision({ ...base, idleSeconds: VALENTINKI_OVERLAY_IDLE_SECONDS })).toEqual({
      visible: false,
      reason: 'idle',
    });
    expect(
      valentinkiOverlayShowDecision({ ...base, idleSeconds: VALENTINKI_OVERLAY_IDLE_SECONDS - 1 }),
    ).toEqual({ visible: true, reason: 'ok' });
  });

  it('приоритет причин: выключено важнее блокировки, блокировка — фокуса', () => {
    expect(
      valentinkiOverlayShowDecision({ ...base, enabled: false, screenLocked: true, matrixFocused: true }),
    ).toEqual({ visible: false, reason: 'disabled' });
    expect(valentinkiOverlayShowDecision({ ...base, screenLocked: true, matrixFocused: true })).toEqual({
      visible: false,
      reason: 'screen-locked',
    });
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
    const scene = readFileSync(
      fileURLToPath(new URL('../../renderer/src/ui/valentinkiOverlay/scene.ts', import.meta.url)),
      'utf8',
    );
    expect(scene).toContain('window.__valentinkiApply');
    // Формулы рисунков — из модуля, а не продублированы в сцене.
    expect(scene).toContain("from './neon.js'");
    expect(scene).not.toContain('function valentinkiNeonLevel');
  });
});
