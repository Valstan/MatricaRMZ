import type { ValentinkiOverlayWidgetLayout } from '@matricarmz/shared';

/** Масштаб виджета относительно базовых размеров из `[widget]`. */
export const VALENTINKI_WIDGET_SCALE_MIN = 0.5;
export const VALENTINKI_WIDGET_SCALE_MAX = 3;

export type ValentinkiWidgetRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ValentinkiWidgetInteractionStart = {
  layout: ValentinkiOverlayWidgetLayout;
  rect: ValentinkiWidgetRect;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Держим виджет целиком в пределах основного экрана. */
export function clampValentinkiWidgetPosition(
  x: number,
  y: number,
  width: number,
  height: number,
  screenWidth: number,
  screenHeight: number,
): { x: number; y: number } {
  return {
    x: clamp(x, 0, Math.max(0, screenWidth - width)),
    y: clamp(y, 0, Math.max(0, screenHeight - height)),
  };
}

/** Перемещение: левый верхний угол следует за указателем, но не уезжает за экран. */
export function moveValentinkiWidget(
  start: ValentinkiWidgetInteractionStart,
  dx: number,
  dy: number,
  screenWidth: number,
  screenHeight: number,
): ValentinkiOverlayWidgetLayout {
  const position = clampValentinkiWidgetPosition(
    start.layout.x + dx,
    start.layout.y + dy,
    start.rect.width,
    start.rect.height,
    screenWidth,
    screenHeight,
  );
  return {
    x: Math.round(position.x),
    y: Math.round(position.y),
    scale: start.layout.scale,
  };
}

/**
 * Изменение размера за угол: масштаб следует отношению расстояний от угла виджета
 * до указателя. Тянуть можно по диагонали в любую сторону, а не только вправо-вниз.
 */
export function resizeValentinkiWidget(
  start: ValentinkiWidgetInteractionStart,
  startPointer: { x: number; y: number },
  currentPointer: { x: number; y: number },
  screenWidth: number,
  screenHeight: number,
): ValentinkiOverlayWidgetLayout {
  const originX = start.layout.x;
  const originY = start.layout.y;
  const startDistance = Math.hypot(startPointer.x - originX, startPointer.y - originY);
  const currentDistance = Math.hypot(currentPointer.x - originX, currentPointer.y - originY);
  let scale = startDistance > 0 ? (start.layout.scale * currentDistance) / startDistance : start.layout.scale;

  const maxByWidth =
    start.rect.width > 0
      ? (start.layout.scale * Math.max(0, screenWidth - originX)) / start.rect.width
      : VALENTINKI_WIDGET_SCALE_MAX;
  const maxByHeight =
    start.rect.height > 0
      ? (start.layout.scale * Math.max(0, screenHeight - originY)) / start.rect.height
      : VALENTINKI_WIDGET_SCALE_MAX;

  scale = clamp(
    scale,
    VALENTINKI_WIDGET_SCALE_MIN,
    Math.min(VALENTINKI_WIDGET_SCALE_MAX, maxByWidth, maxByHeight),
  );
  return {
    x: Math.round(originX),
    y: Math.round(originY),
    scale: Math.round(scale * 1000) / 1000,
  };
}
