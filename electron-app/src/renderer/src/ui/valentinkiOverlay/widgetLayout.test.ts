import { describe, expect, it } from 'vitest';

import {
  clampValentinkiWidgetPosition,
  moveValentinkiWidget,
  resizeValentinkiWidget,
  VALENTINKI_WIDGET_SCALE_MAX,
  VALENTINKI_WIDGET_SCALE_MIN,
  type ValentinkiWidgetInteractionStart,
} from './widgetLayout.js';

const start: ValentinkiWidgetInteractionStart = {
  layout: { x: 500, y: 300, scale: 1 },
  rect: { x: 500, y: 300, width: 200, height: 100 },
};

describe('перемещение виджета', () => {
  it('левый верхний угол следует за мышью', () => {
    expect(moveValentinkiWidget(start, 120, -80, 1920, 1080)).toEqual({
      x: 620,
      y: 220,
      scale: 1,
    });
  });

  it('виджет нельзя утащить за пределы экрана', () => {
    expect(moveValentinkiWidget(start, -1000, -1000, 1920, 1080)).toEqual({
      x: 0,
      y: 0,
      scale: 1,
    });
    expect(moveValentinkiWidget(start, 5000, 5000, 1920, 1080)).toEqual({
      x: 1720,
      y: 980,
      scale: 1,
    });
  });

  it('позиция считается по фактическому размеру виджета', () => {
    expect(clampValentinkiWidgetPosition(1900, 1000, 200, 100, 1920, 1080)).toEqual({
      x: 1720,
      y: 980,
    });
  });
});

describe('изменение размера виджета', () => {
  it('потянуть за угол наружу — виджет увеличивается', () => {
    const next = resizeValentinkiWidget(start, { x: 700, y: 400 }, { x: 900, y: 500 }, 1920, 1080);
    expect(next.scale).toBeGreaterThan(1);
    expect(next.x).toBe(500);
    expect(next.y).toBe(300);
  });

  it('потянуть за угол внутрь — виджет уменьшается, но не меньше минимума', () => {
    const smaller = resizeValentinkiWidget(start, { x: 700, y: 400 }, { x: 600, y: 350 }, 1920, 1080);
    expect(smaller.scale).toBeLessThan(1);
    expect(smaller.scale).toBeGreaterThanOrEqual(VALENTINKI_WIDGET_SCALE_MIN);
    const minimum = resizeValentinkiWidget(start, { x: 700, y: 400 }, { x: 501, y: 301 }, 1920, 1080);
    expect(minimum.scale).toBe(VALENTINKI_WIDGET_SCALE_MIN);
  });

  it('виджет не растёт больше максимума и не вылезает за правый/нижний край', () => {
    const maximum = resizeValentinkiWidget(start, { x: 700, y: 400 }, { x: 7000, y: 4000 }, 1920, 1080);
    expect(maximum.scale).toBe(VALENTINKI_WIDGET_SCALE_MAX);
    const nearEdge: ValentinkiWidgetInteractionStart = {
      layout: { x: 1700, y: 900, scale: 1 },
      rect: { x: 1700, y: 900, width: 200, height: 100 },
    };
    const clamped = resizeValentinkiWidget(nearEdge, { x: 1900, y: 1000 }, { x: 1900, y: 1000 }, 1920, 1080);
    expect(clamped.scale).toBe(1);
    expect(clamped.scale).toBeLessThanOrEqual(VALENTINKI_WIDGET_SCALE_MAX);
  });
});
