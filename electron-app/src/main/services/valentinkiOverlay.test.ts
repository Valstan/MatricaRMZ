import { describe, expect, it } from 'vitest';

import {
  VALENTINKI_OVERLAY_DARK_COLOR,
  VALENTINKI_OVERLAY_IDLE_SECONDS,
  VALENTINKI_OVERLAY_LIGHT_COLOR,
  valentinkiOverlayDataUrl,
  valentinkiOverlayFloorColors,
  valentinkiOverlayHtml,
  valentinkiOverlayShowDecision,
} from './valentinkiOverlay.js';
import { VALENTINKI_WIDGET_DEFAULTS } from './valentinkiSettings.js';

/**
 * Нативный оверлей «Валентинок» — фаза 1 (хост окна + сцена «Календарь РМЗ»).
 *
 * Electron в тесте не поднимается: проверяются чистые решения модуля — когда оверлей
 * показывается, что уходит в сцену и как страница сцены устроена. Поведение окна
 * (прозрачность, сквозной ввод, always-on-top) проверено стендом Ф0 17.12.2026.
 */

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

describe('страница сцены', () => {
  const html = valentinkiOverlayHtml();

  it('самодостаточна: ни файлов, ни сети', () => {
    expect(html).toContain('<!doctype html>');
    expect(html).not.toMatch(/src=|href=|https?:\/\//i);
  });

  it('принимает состояние из главного процесса', () => {
    expect(html).toContain('window.__valentinkiApply = apply');
  });

  it('рисует виджет справа над панелью задач', () => {
    expect(html).toContain('right: 10px');
    expect(html).toContain('MARGIN_BOTTOM = 28');
  });

  it('тень та же, что у программы: сдвиг +1/+2 px и полупрозрачный чёрный', () => {
    expect(html).toContain('text-shadow: 1px 2px 0 rgba(0, 0, 0, 0.51)');
  });

  it('три этажа: день недели, время, дата — по-русски', () => {
    expect(html).toContain("weekday: 'long'");
    expect(html).toContain("month: 'long'");
    expect(html).toContain("hour: '2-digit', minute: '2-digit', hour12: false");
    expect(html).toContain("'ru-RU'");
  });

  it('есть вариант одной строкой', () => {
    expect(html).toContain('oneline');
  });

  it('data-URL декодируется обратно в ту же страницу', () => {
    const url = valentinkiOverlayDataUrl();
    expect(url.startsWith('data:text/html;charset=utf-8,')).toBe(true);
    expect(decodeURIComponent(url.slice('data:text/html;charset=utf-8,'.length))).toBe(html);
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
    const colors = valentinkiOverlayFloorColors(
      { ...VALENTINKI_WIDGET_DEFAULTS, fg1: '', fg: '' },
      VALENTINKI_OVERLAY_DARK_COLOR,
    );
    expect(colors.floor1).toBe(VALENTINKI_OVERLAY_DARK_COLOR);
    // Тема светлая — тёмный текст.
    const light = valentinkiOverlayFloorColors(
      { ...VALENTINKI_WIDGET_DEFAULTS, fg1: '', fg: '' },
      VALENTINKI_OVERLAY_LIGHT_COLOR,
    );
    expect(light.floor1).toBe(VALENTINKI_OVERLAY_LIGHT_COLOR);
  });
});
