import {
  valentinkiDayMonthLabel,
  type ValentinkiOverlayBounds,
  type ValentinkiOverlaySceneState,
  type ValentinkiOverlayWidgetLayout,
} from '@matricarmz/shared';

import {
  VALENTINKI_FIREWORK_FIRST_SALVO_DELAY_SECONDS,
  VALENTINKI_FIREWORK_FRAME_MS,
  VALENTINKI_FIREWORK_IDLE_FRAME_MS,
  VALENTINKI_FIREWORK_SPARKS,
  valentinkiFireworkNextSalvoDelayMs,
  valentinkiFireworkRescheduleAt,
  valentinkiFireworkPlan,
  valentinkiFireworkRandom,
  valentinkiFireworkRandomizeInPlace,
  valentinkiFireworkSparkColor,
  type ValentinkiFireworkBurst,
  type ValentinkiFireworkOptions,
} from './fireworks.js';
import {
  VALENTINKI_NEON_LEVEL_ALPHA,
  VALENTINKI_NEON_SEGMENT_STEP_PX,
  valentinkiNeonBandPoint,
  valentinkiNeonBottomEdge,
  valentinkiNeonColorIndex,
  valentinkiNeonEffectiveMode,
  valentinkiNeonLevel,
  valentinkiNeonLoop,
  valentinkiNeonModeIndex,
  valentinkiNeonSegmentColor,
} from './neon.js';
import {
  moveValentinkiWidget,
  resizeValentinkiWidget,
  type ValentinkiWidgetInteractionStart,
  type ValentinkiWidgetRect,
} from './widgetLayout.js';
import {
  valentinkiOverlayMenuModel,
  type ValentinkiOverlayMenuToggleKey,
} from './menu.js';

/**
 * Сцена нативного оверлея — то, что видно оператору поверх чужих программ.
 *
 * Две сцены в одном окне:
 *  * **«Календарь РМЗ»** — прозрачные часы над панелью задач (три этажа, как у программы);
 *  * **неоновая лента** — замкнутая лента по краям экрана с рисунком мигания.
 *
 * ПОЧЕМУ СЦЕНА ОТДЕЛЬНЫМ ФАЙЛОМ, А НЕ СТРОКОЙ HTML: формулы рисунков неона живут в
 * `neon.ts` и покрыты тестом. Если бы сцена была строкой в главном процессе, формулы
 * пришлось бы либо продублировать в строке (и тогда их никто не проверит), либо заводить
 * второй экземпляр кода в main — ровно то, что Ф1 вычистил из контура «Валентинок».
 *
 * КАК ПРИХОДИТ СОСТОЯНИЕ: главный процесс читает настройки программы (`settings.ini`) и раз
 * в секунду вызывает `window.__valentinkiApply(state)`. Никаких прав у сцены нет.
 */

/** Отступ виджета от верха панели задач, px (`MarginBottom` программы). */
const MARGIN_BOTTOM = 28;
/** Боковые этажи уже времени на 10 % (`SideWidthRatio` программы). */
const SIDE_WIDTH_RATIO = 0.9;
/** Границы кегля при подборе под ширину (`FitFontSize` программы). */
const FIT_SIZE_MIN = 5;
const FIT_SIZE_MAX = 160;

/** Текущее состояние сцены (последнее полученное от главного процесса). */
let state: ValentinkiOverlaySceneState | null = null;

type ValentinkiOverlayBridge = {
  reportBounds: (bounds: ValentinkiOverlayBounds) => void;
  commitLayout: (layout: ValentinkiOverlayWidgetLayout) => void;
  beginInteraction: () => void;
  endInteraction: () => void;
  setPointerInside: (inside: boolean) => void;
  setMenuOpen: (open: boolean) => void;
  openCalendar: () => void;
  setSetting: (key: ValentinkiOverlayMenuToggleKey, value: boolean) => void;
};

/** Элементы виджета «Календарь РМЗ». */
let clockEl: HTMLDivElement | null = null;
let clockFloorsEl: HTMLDivElement | null = null;
let clockResizeEl: HTMLDivElement | null = null;
let clockMenuEl: HTMLDivElement | null = null;
/** Меню виджета открыто (правый щелчок). */
let clockMenuOpen = false;
/** Точка, у которой открыто меню (для повторного рендера при смене настроек). */
let clockMenuAnchor: { x: number; y: number } | null = null;
/** Время и место прошлого клика по часам — для двойного щелчка. */
let lastClockClickAt = 0;
let lastClockClickX = 0;
let lastClockClickY = 0;
/** Локальная раскладка на время перетаскивания/изменения размера — чтобы не ждать тика. */
let activeLayout: ValentinkiOverlayWidgetLayout | null = null;
/** Текущее перетаскивание или изменение размера. */
let widgetInteraction: {
  kind: 'move' | 'resize';
  pointerId: number;
  startX: number;
  startY: number;
  start: ValentinkiWidgetInteractionStart;
  moved: boolean;
} | null = null;

function overlayBridge(): ValentinkiOverlayBridge | null {
  return window.matricaValentinkiOverlay ?? null;
}

/** Холст неоновой ленты. */
let canvas: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
/** Отдельный холст для измерения текста (как у программы — измерения не влияют на вид). */
let measureCtx: CanvasRenderingContext2D | null = null;
/** Идентификатор кадра анимации неона. */
let rafHandle = 0;
/** Время последнего нарисованного кадра, мс. */
let lastFrameAt = 0;
/**
 * Счётчик реальных отрисовок ленты.
 *
 * Нужен для приёмки: «частота кадров» по `requestAnimationFrame` ничего не говорит — сам
 * браузер зовёт его 60–100 раз в секунду, а рисовать ленту 60 раз в секунду не нужно
 * (бюджет Ф0 — не выше примерно 30 отрисовок в секунду).
 */
let neonDraws = 0;

/** Сколько раз лента нарисована с последнего запроса (счётчик живёт в окне). */
export function valentinkiNeonDraws(): number {
  return neonDraws;
}
/** Режим неона, посчитанный на текущую минуту (в «авто»-режиме он меняется раз в минуту). */
let neonMode = 0;
/** Минута, на которой посчитан режим. */
let neonModeMinute = -1;

/** Ширина строки в пикселях при заданном кегле и жирности. */
function measure(text: string, font: string, weight: string, sizePx: number): number {
  if (!measureCtx) return 0;
  measureCtx.font = `${weight} ${sizePx}px "${font}", "Segoe UI", sans-serif`;
  return measureCtx.measureText(text).width;
}

/** Кегль, при котором строка занимает ровно целевую ширину (как `FitFontSize` программы). */
function fitSize(text: string, font: string, weight: string, targetWidth: number): number {
  const base = measure(text, font, weight, 100);
  if (!(base > 0)) return FIT_SIZE_MIN;
  const size = (100 * targetWidth) / base;
  return Math.min(FIT_SIZE_MAX, Math.max(FIT_SIZE_MIN, size));
}

/** Первая буква заглавная — «пятница» → «Пятница». */
function capitalize(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/* ───────────────────────── Сцена «Календарь РМЗ» ───────────────────────── */

/**
 * Три этажа виджета — как у программы: день недели, время, дата.
 *
 * Раскладка повторяет её: время вписывается в ширину из настроек, боковые этажи — в 0,9
 * ширины времени, у каждой строки тень со сдвигом +1/+2 px.
 */
function effectiveLayout(): ValentinkiOverlayWidgetLayout | null {
  return activeLayout ?? state?.layout ?? null;
}

function widgetRect(rect: DOMRect): ValentinkiWidgetRect {
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

function renderClock(): void {
  const root = clockEl;
  const floors = clockFloorsEl;
  if (!root || !floors || !state) return;
  floors.textContent = '';
  if (!state.clock) {
    root.style.display = 'none';
    root.classList.remove('oneline');
    overlayBridge()?.reportBounds({ x: 0, y: 0, width: 0, height: 0 });
    return;
  }
  root.style.display = 'block';

  const layout = effectiveLayout();
  const scale = layout?.scale ?? 1;
  const a = state.appearance;
  const colors = state.colors;
  const now = new Date();
  const font = a.font || 'Segoe UI';
  const weekdayLong = capitalize(new Intl.DateTimeFormat('ru-RU', { weekday: 'long' }).format(now));
  const weekdayShort = capitalize(new Intl.DateTimeFormat('ru-RU', { weekday: 'short' }).format(now));
  const monthShort = new Intl.DateTimeFormat('ru-RU', { month: 'short' }).format(now).replace(/\.$/, '');
  const dayNumber = new Intl.DateTimeFormat('ru-RU', { day: 'numeric' }).format(now);
  const timeText = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
  // Месяц — в родительном падеже: «25 декабря», а не «25 декабрь».
  const dayMonth = valentinkiDayMonthLabel(now);

  root.style.fontFamily = `"${font}", "Segoe UI", sans-serif`;
  if (layout) {
    root.style.left = `${layout.x}px`;
    root.style.top = `${layout.y}px`;
    root.style.right = 'auto';
    root.style.bottom = 'auto';
  } else {
    root.style.left = 'auto';
    root.style.top = 'auto';
    root.style.right = '10px';
    root.style.bottom = `${state.geometry.screenHeight - state.geometry.workAreaBottom + MARGIN_BOTTOM}px`;
  }
  root.classList.toggle('oneline', a.variant === 1);

  const floor = (text: string, color: string, weight: string, sizePx: number): HTMLDivElement => {
    const el = document.createElement('div');
    el.textContent = text;
    el.style.color = color;
    el.style.fontWeight = weight;
    el.style.fontSize = `${sizePx}px`;
    return el;
  };

  if (a.variant === 1) {
    floors.appendChild(
      floor(
        `${weekdayShort}, ${dayNumber} ${monthShort}, ${timeText}`,
        colors.floor2,
        a.bold ? '700' : '400',
        a.size * 1.3333 * scale,
      ),
    );
  } else {
    const sideWeight = a.bold ? '700' : '400';
    const timeSize = fitSize(timeText, font, '700', a.width * scale);
    const timeWidth = measure(timeText, font, '700', timeSize);
    const sideSize = Math.min(
      fitSize(weekdayLong, font, sideWeight, timeWidth * SIDE_WIDTH_RATIO),
      fitSize(dayMonth, font, sideWeight, timeWidth * SIDE_WIDTH_RATIO),
    );
    floors.appendChild(floor(weekdayLong, colors.floor1, sideWeight, sideSize));
    floors.appendChild(floor(timeText, colors.floor2, '700', timeSize));
    floors.appendChild(floor(dayMonth, colors.floor3, sideWeight, sideSize));
  }

  let rect = root.getBoundingClientRect();
  if (layout) {
    const x = Math.min(Math.max(0, layout.x), Math.max(0, state.geometry.screenWidth - rect.width));
    const y = Math.min(Math.max(0, layout.y), Math.max(0, state.geometry.screenHeight - rect.height));
    const clamped = { x: Math.round(x), y: Math.round(y), scale: layout.scale };
    if (clamped.x !== layout.x || clamped.y !== layout.y) {
      if (activeLayout) activeLayout = clamped;
      else state.layout = clamped;
      root.style.left = `${clamped.x}px`;
      root.style.top = `${clamped.y}px`;
      rect = root.getBoundingClientRect();
      overlayBridge()?.commitLayout(clamped);
    }
  }
  overlayBridge()?.reportBounds({
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height,
  });
}

/* ───────────────────────── Меню виджета (правый щелчок) ───────────────────────── */

function applyMenuToggle(key: ValentinkiOverlayMenuToggleKey, value: boolean): void {
  if (state) {
    if (key === 'calendarWidget') state.clock = value;
    if (key === 'neonEdges') state.neon.enabled = value;
    if (key === 'fireworks') state.fireworks.enabled = value;
  }
  overlayBridge()?.setSetting(key, value);
  if (key === 'calendarWidget' && !value) {
    closeClockMenu();
  } else {
    renderClockMenu();
    positionClockMenu();
  }
  renderClock();
  syncAnimation();
}

function renderClockMenu(): void {
  if (!clockMenuEl || !state) return;
  clockMenuEl.textContent = '';
  const model = valentinkiOverlayMenuModel({
    clock: state.clock,
    neonEnabled: state.neon.enabled,
    fireworksEnabled: state.fireworks.enabled,
  });
  for (const item of model) {
    if (item.type === 'separator') {
      const sep = document.createElement('div');
      sep.className = 'clock-menu-sep';
      sep.setAttribute('role', 'separator');
      clockMenuEl.appendChild(sep);
      continue;
    }
    if (item.type === 'action') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'clock-menu-item clock-menu-action';
      button.textContent = item.label;
      button.addEventListener('click', () => {
        closeClockMenu();
        if (item.action === 'openCalendar') overlayBridge()?.openCalendar();
      });
      clockMenuEl.appendChild(button);
      continue;
    }
    const row = document.createElement('label');
    row.className = 'clock-menu-item clock-menu-toggle';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = item.checked;
    checkbox.dataset.setting = item.key;
    checkbox.addEventListener('change', () => applyMenuToggle(item.key, checkbox.checked));
    const text = document.createElement('span');
    text.textContent = item.label;
    row.append(checkbox, text);
    clockMenuEl.appendChild(row);
  }
}

function positionClockMenu(): void {
  if (!clockMenuEl || !clockMenuOpen || !clockMenuAnchor) return;
  const rect = clockMenuEl.getBoundingClientRect();
  const x = Math.min(Math.max(0, clockMenuAnchor.x), Math.max(0, window.innerWidth - rect.width));
  const y = Math.min(Math.max(0, clockMenuAnchor.y), Math.max(0, window.innerHeight - rect.height));
  clockMenuEl.style.left = `${Math.round(x)}px`;
  clockMenuEl.style.top = `${Math.round(y)}px`;
}

function openClockMenu(x: number, y: number): void {
  if (!state?.clock || !clockMenuEl) return;
  clockMenuOpen = true;
  clockMenuAnchor = { x, y };
  clockMenuEl.hidden = false;
  renderClockMenu();
  positionClockMenu();
  overlayBridge()?.setMenuOpen(true);
}

function closeClockMenu(): void {
  if (!clockMenuOpen && (!clockMenuEl || clockMenuEl.hidden)) return;
  clockMenuOpen = false;
  clockMenuAnchor = null;
  if (clockMenuEl) {
    clockMenuEl.hidden = true;
    clockMenuEl.textContent = '';
  }
  overlayBridge()?.setMenuOpen(false);
}

/** Свернуть галочки меню с состоянием, пришедшим из главного процесса. */
function syncClockMenuChecks(): void {
  if (!clockMenuEl || !state) return;
  for (const input of clockMenuEl.querySelectorAll<HTMLInputElement>('input[data-setting]')) {
    const key = input.dataset.setting as ValentinkiOverlayMenuToggleKey | undefined;
    if (!key) continue;
    const value =
      key === 'calendarWidget'
        ? state.clock
        : key === 'neonEdges'
          ? state.neon.enabled
          : state.fireworks.enabled;
    input.checked = value;
  }
}

/* ───────────────────────── Перетаскивание и размер виджета ───────────────────────── */

function beginWidgetInteraction(kind: 'move' | 'resize', event: PointerEvent): void {
  if (!state?.clock || !clockEl || event.button !== 0 || widgetInteraction) return;
  const rect = clockEl.getBoundingClientRect();
  const layout = effectiveLayout() ?? {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    scale: 1,
  };
  widgetInteraction = {
    kind,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    start: { layout: { ...layout }, rect: widgetRect(rect) },
    moved: false,
  };
  activeLayout = { ...layout };
  overlayBridge()?.beginInteraction();
  clockEl.setPointerCapture?.(event.pointerId);
  clockEl.dataset[kind === 'move' ? 'dragging' : 'resizing'] = '1';
  event.preventDefault();
  event.stopPropagation();
}

function onWidgetPointerMove(event: PointerEvent): void {
  const interaction = widgetInteraction;
  if (!interaction || event.pointerId !== interaction.pointerId || !state) return;
  if (Math.abs(event.clientX - interaction.startX) > 4 || Math.abs(event.clientY - interaction.startY) > 4) {
    interaction.moved = true;
  }
  const next =
    interaction.kind === 'move'
      ? moveValentinkiWidget(
          interaction.start,
          event.clientX - interaction.startX,
          event.clientY - interaction.startY,
          state.geometry.screenWidth,
          state.geometry.screenHeight,
        )
      : resizeValentinkiWidget(
          interaction.start,
          { x: interaction.startX, y: interaction.startY },
          { x: event.clientX, y: event.clientY },
          state.geometry.screenWidth,
          state.geometry.screenHeight,
        );
  activeLayout = next;
  renderClock();
  overlayBridge()?.commitLayout(activeLayout ?? next);
  event.preventDefault();
}

function endWidgetInteraction(event: PointerEvent): void {
  const interaction = widgetInteraction;
  if (!interaction || event.pointerId !== interaction.pointerId) return;
  widgetInteraction = null;
  const wasClick = interaction.kind === 'move' && !interaction.moved && event.type === 'pointerup';
  if (clockEl?.hasPointerCapture(event.pointerId)) clockEl.releasePointerCapture(event.pointerId);
  if (clockEl) {
    delete clockEl.dataset.dragging;
    delete clockEl.dataset.resizing;
  }
  if (activeLayout) overlayBridge()?.commitLayout(activeLayout);
  overlayBridge()?.endInteraction();
  if (wasClick) {
    const now = performance.now();
    const isDouble =
      now - lastClockClickAt < 450 &&
      Math.abs(event.clientX - lastClockClickX) < 6 &&
      Math.abs(event.clientY - lastClockClickY) < 6;
    if (isDouble) {
      lastClockClickAt = 0;
      overlayBridge()?.openCalendar();
    } else {
      lastClockClickAt = now;
      lastClockClickX = event.clientX;
      lastClockClickY = event.clientY;
    }
  }
  event.preventDefault();
}

/* ───────────────────────── Сцена неоновой ленты ───────────────────────── */

/**
 * Перерисовать ленту.
 *
 * Лента — **одна замкнутая петля**: верх → право → низ → лево. Ячейки считаются от
 * начала петли, поэтому в углах рисунок не рвётся (запись владельца, 04.12.2026: «надо их
 * закольцеовать, чтобы рисунок мигания работал как на единой ленте»).
 */
function renderNeon(time: number): void {
  if (!ctx || !canvas || !state) return;
  const width = state.geometry.screenWidth;
  const height = state.geometry.screenHeight;
  if (!state.neon.enabled) return;

  // Нижний край экрана для неона — верх панели задач (или низ экрана, если панели нет).
  const bottomEdge = valentinkiNeonBottomEdge(state.geometry.workAreaBottom, height);
  const screen = { left: 0, top: 0, width, height };
  const loop = valentinkiNeonLoop(screen, bottomEdge);

  // Режим: в «авто» — рисунок текущей минуты, он меняется раз в минуту.
  const minute = Math.floor(Date.now() / 60000);
  if (minute !== neonModeMinute) {
    neonModeMinute = minute;
    neonMode = valentinkiNeonEffectiveMode(valentinkiNeonModeIndex(state.neon.mode), minute);
  }
  const mode = neonMode;

  // Подложка-лента: тёмная полоса, чтобы свет читался как лента (сначала она, потом свет).
  ctx.lineCap = 'butt';
  ctx.strokeStyle = 'rgba(26, 24, 30, 0.43)';
  ctx.lineWidth = 2.8;
  for (const band of loop.bands) {
    const [x0, y0] = valentinkiNeonBandPoint(band, 0, screen, bottomEdge);
    const [x1, y1] = valentinkiNeonBandPoint(band, 1, screen, bottomEdge);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  // Свет: широкий ореол, потом тонкое ядро. Каждый сегмент — отдельным отрезком, иначе
  // лента слилась бы в сплошную нить и рисунка не было бы видно.
  const step = VALENTINKI_NEON_SEGMENT_STEP_PX;
  for (const band of loop.bands) {
    const s0 = band.reverse ? band.start + band.length : band.start;
    const s1 = band.reverse ? band.start : band.start + band.length;
    const sFrom = Math.min(s0, s1);
    const sTo = Math.max(s0, s1);
    const kFirst = Math.floor(sFrom / step);
    const kLast = Math.floor((sTo - 0.001) / step);

    for (let k = kFirst; k <= kLast; k += 1) {
      const cellS = k * step;
      const cellEnd = cellS + step * 0.62;
      const d0 = band.reverse ? band.start + band.length - cellEnd : cellS - band.start;
      const d1 = band.reverse ? band.start + band.length - cellS : cellEnd - band.start;
      const a = Math.max(0, Math.min(d0, d1));
      const b = Math.min(band.length, Math.max(d0, d1));
      if (b - a < 0.5) continue;

      // Положение на петле — по нему считается рисунок (длина волны задаётся долей ленты).
      const u = cellS / loop.total;
      let level = valentinkiNeonLevel(mode, k, u, time);
      if (level <= 0.04) continue;
      level = level * level;

      const colorIndex = valentinkiNeonColorIndex(mode, k, u, time);
      const [cr, cg, cb] = valentinkiNeonSegmentColor(mode, colorIndex);
      const lit = VALENTINKI_NEON_LEVEL_ALPHA[Math.min(3, Math.round(level * 3))] ?? 1;

      const [x0, y0] = valentinkiNeonBandPoint(band, a / band.length, screen, bottomEdge);
      const [x1, y1] = valentinkiNeonBandPoint(band, b / band.length, screen, bottomEdge);

      // Ореол: чем ярче сегмент, тем шире и плотнее свечение вокруг него.
      const bloom = Math.round(52 * lit);
      if (bloom > 3) {
        ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${bloom / 255})`;
        ctx.lineWidth = 7;
        strokeSegment(x0, y0, x1, y1);
      }
      const glow = Math.round(70 * lit);
      if (glow > 4) {
        ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${glow / 255})`;
        ctx.lineWidth = 3.4;
        strokeSegment(x0, y0, x1, y1);
      }
      ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${lit})`;
      ctx.lineWidth = 1.8;
      strokeSegment(x0, y0, x1, y1);
    }
  }
}

/** Один отрезок сегмента — отдельным штрихом (иначе сегменты слиплись бы в нить). */
function strokeSegment(x0: number, y0: number, x1: number, y1: number): void {
  if (!ctx) return;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

/* ───────────────────────── Сцена фейерверков ───────────────────────── */

/** План текущего салюта (взрывы с их местами и временем). */
let salvoPlan: ValentinkiFireworkBurst[] = [];
/** Когда начался текущий салют, мс. */
let salvoStart = 0;
/** Когда начинать следующий салют, мс. */
let nextSalvoAt = 0;
/** Сколько салютов началось (диагностика для приёмки). */
let salvoCount = 0;
/** Когда начинались салюты, мс (performance.now) — диагностика расписания. */
const salvoStarts: number[] = [];
/** Планы прошедших салютов — диагностика воспроизводимости. */
const salvoPlans: { x: number; y: number; time: number; type: number; radius: number }[][] = [];
/** Интервал, под который салют был запланирован (для перепланирования при смене). */
let lastIntervalMinutes: number | null = null;

/**
 * Настройки салюта из состояния сцены.
 *
 * «Рандомизировать всё» перемешивает выбор в начале салюта — иначе ручной выбор оператора
 * и «случайный» спорят друг с другом (как у программы). Перемешивание идёт **по зерну салюта**,
 * а не по часам: иначе «повторять один и тот же салют» не повторялся бы.
 */
function currentSalvoOptions(seed: number): ValentinkiFireworkOptions {
  const f = state?.fireworks;
  const base: ValentinkiFireworkOptions = {
    durationSec: f?.durationSeconds ?? 15,
    tempo: f?.tempo ?? 3,
    size: f?.size ?? 1,
    type: f?.type ?? 1,
    palette: f?.palette ?? 0,
    brightness: f?.brightness ?? 1,
    randomizeAll: f?.randomizeAll ?? false,
  };
  if (!base.randomizeAll) return base;
  return valentinkiFireworkRandomizeInPlace(base, valentinkiFireworkRandom(seed));
}

/** Начать салют: построить план и назначить время следующего. */
function startSalvo(now: number, seed: number): void {
  const options = currentSalvoOptions(seed);
  salvoPlan = valentinkiFireworkPlan(
    { width: state?.geometry.screenWidth ?? 1920, height: state?.geometry.screenHeight ?? 1080 },
    options,
    seed,
  );
  salvoStart = now;
  salvoCount += 1;
  salvoStarts.push(now);
  salvoPlans.push(
    salvoPlan.map((b) => ({
      x: Math.round(b.x * 100) / 100,
      y: Math.round(b.y * 100) / 100,
      time: Math.round(b.time * 1000) / 1000,
      type: b.type,
      radius: Math.round(b.radius * 100) / 100,
    })),
  );
  // Следующий салют — через интервал ОТ НАЧАЛА текущего (как у программы).
  nextSalvoAt = now + valentinkiFireworkNextSalvoDelayMs(state?.fireworks.intervalMinutes ?? 0);
}

/**
 * Нарисовать один взрыв.
 *
 * Четыре типа — как у программы: кольцо (искры по кругу), сфера (искры по шару),
 * ива (ветки внид с провисанием) и осколки (линии с ярким концом).
 */
function drawBurst(burst: ValentinkiFireworkBurst, age: number): void {
  if (!ctx) return;
  const t = age / burst.life;
  const fade = Math.pow(1 - t, 1.4);
  const alpha = Math.max(0, Math.min(255, 255 * fade * burst.brightness));
  if (alpha <= 3) return;
  const r = burst.radius;

  if (burst.type === 0) {
    // Кольцо: искры по кругу, у каждой — короткий след.
    const radius = r * t;
    const spin = (burst.seed % 100) * 0.0011;
    for (let i = 0; i < VALENTINKI_FIREWORK_SPARKS; i += 1) {
      const ang = (i * 2 * Math.PI) / VALENTINKI_FIREWORK_SPARKS + spin * t * 6;
      const [cr, cg, cb] = valentinkiFireworkSparkColor(burst.palette, i, burst.seed);
      for (let k = 0; k < 3; k += 1) {
        const rr = radius * (1 - k * 0.09);
        const x = burst.x + Math.cos(ang) * rr;
        const y = burst.y + Math.sin(ang) * rr * 0.92;
        const a = alpha * (k === 0 ? 1 : k === 1 ? 0.5 : 0.22);
        if (a <= 3) continue;
        const s = k === 0 ? 3 : 2.2;
        ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${a / 255})`;
        ctx.beginPath();
        ctx.arc(x, y, s / 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    return;
  }

  if (burst.type === 2) {
    // Ива: ветки падают вниз и оставляют за собой полосу.
    const gravity = 190;
    const trail = 8;
    const time = t * 1.15;
    for (let i = 0; i < VALENTINKI_FIREWORK_SPARKS; i += 1) {
      const ang = (i * 2 * Math.PI) / VALENTINKI_FIREWORK_SPARKS + (burst.seed % 61) * 0.017;
      const vx = Math.cos(ang) * r * 0.42;
      const vy = Math.sin(ang) * r * 0.12 - r * 0.08;
      const [cr, cg, cb] = valentinkiFireworkSparkColor(burst.palette, i, burst.seed);
      // Точки следа — от самой старой к самой новой (как у программы): иначе получился бы
      // луч из центра, а не ветка.
      let px = 0;
      let py = 0;
      let have = false;
      for (let k = trail - 1; k >= 0; k -= 1) {
        const dt = time - k * 0.085;
        if (dt < 0) continue;
        const x = burst.x + vx * dt;
        const y = burst.y + vy * dt + 0.5 * gravity * dt * dt;
        if (y - burst.y > r * 0.95) continue;
        if (y - burst.y < -r * 0.8) continue;
        const a = alpha * (k === 0 ? 1 : 0.5 - k * 0.045);
        if (a <= 3) continue;
        if (have) {
          ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${a / 255})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(x, y);
          ctx.stroke();
        }
        px = x;
        py = y;
        have = true;
      }
    }
    return;
  }

  if (burst.type === 3) {
    // Осколки: звезда с разлетающимися осколками (десять, как у программы).
    const shards = 10;
    const radius = r * t;
    for (let i = 0; i < shards; i += 1) {
      const ang = (i * 2 * Math.PI) / shards + (burst.seed % 53) * 0.021;
      const len = radius * (0.72 + (0.28 * ((i * 37) % 11)) / 10);
      const [cr, cg, cb] = valentinkiFireworkSparkColor(burst.palette, i, burst.seed);
      const a = alpha * 0.9;
      if (a <= 3) continue;
      const x0 = burst.x + Math.cos(ang) * len * 0.55;
      const y0 = burst.y + Math.sin(ang) * len * 0.55;
      const x1 = burst.x + Math.cos(ang) * len;
      const y1 = burst.y + Math.sin(ang) * len;
      ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${a / 255})`;
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      // Осколок на конце — острее и ярче.
      ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${Math.min(255, a + 40) / 255})`;
      ctx.beginPath();
      ctx.arc(x1, y1, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
    // Звезда в центре в начале взрыва.
    if (t < 0.35) {
      const a = Math.max(0, alpha * (1 - t / 0.35));
      ctx.fillStyle = `rgba(255, 246, 210, ${a / 255})`;
      ctx.beginPath();
      for (let i = 0; i < 10; i += 1) {
        const ang = -Math.PI / 2 + (i * Math.PI) / 5;
        const rad = i % 2 === 0 ? 9 : 4;
        const x = burst.x + Math.cos(ang) * rad;
        const y = burst.y + Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
    return;
  }

  // Сфера: искры, равномерно разложенные по шару (золотой угол).
  const radius = r * t;
  const golden = 2.399963;
  for (let i = 0; i < VALENTINKI_FIREWORK_SPARKS; i += 1) {
    const z = 1 - (2 * (i + 0.5)) / VALENTINKI_FIREWORK_SPARKS;
    const rad = Math.sqrt(Math.max(0, 1 - z * z));
    const ang = i * golden + (burst.seed % 97) * 0.01;
    const dx = rad * Math.cos(ang);
    const dy = rad * Math.sin(ang);
    const [cr, cg, cb] = valentinkiFireworkSparkColor(burst.palette, i, burst.seed);
    // Искры «сзади» — тусклее и мельче: видна объёмность шара.
    const depth = (z + 1) * 0.5;
    const a = alpha * (0.45 + 0.55 * depth);
    if (a <= 3) continue;
    const s = 2 + 1.9 * depth;
    for (let k = 0; k < 2; k += 1) {
      const rr = radius * (1 - k * 0.1);
      ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${(a * (k === 0 ? 1 : 0.45)) / 255})`;
      ctx.beginPath();
      ctx.arc(burst.x + dx * rr, burst.y + dy * rr, s / 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

/**
 * Нарисовать текущий салют.
 *
 * Взрыв живёт `burst.life` секунд после своего времени; всё, что не попало в окно, не рисуется.
 */
function renderFireworks(now: number): void {
  if (!state?.fireworks.enabled) return;
  const intervalMs = (state.fireworks.intervalMinutes ?? 0) * 60000;
  if (intervalMs <= 0) return;
  // Поменяли интервал — следующий салют планируется по новому значению (как у программы):
  // иначе переключение действовало бы только со следующего салюта. Первое чтение интервала
  // ничего не перепланирует: первый салют и так стоит через пять секунд.
  if (lastIntervalMinutes === null) {
    lastIntervalMinutes = state.fireworks.intervalMinutes;
  } else if (lastIntervalMinutes !== state.fireworks.intervalMinutes) {
    lastIntervalMinutes = state.fireworks.intervalMinutes;
    nextSalvoAt = valentinkiFireworkRescheduleAt(now, state.fireworks.intervalMinutes);
  }
  if (now >= nextSalvoAt) {
    // Первый салют — через пять секунд после включения (как `FirstSalvoDelay` программы:
    // владелец должен сразу увидеть, что фейерверки работают), дальше — по интервалу.
    const seed = state.fireworks.repeatSame ? 12345 : Math.floor(now / 1000);
    startSalvo(now, seed);
  }
  const t = (now - salvoStart) / 1000;
  const c = ctx;
  if (!c) return;
  for (const burst of salvoPlan) {
    const age = t - burst.time;
    if (age < 0 || age > burst.life) continue;
    drawBurst(burst, age);
    // Вспышка в самом начале взрыва — как у программы.
    if (age / burst.life < 0.22) {
      const a = Math.min(255, 255 * (1 - age / burst.life / 0.22) * Math.min(1.2, burst.brightness));
      c.fillStyle = `rgba(255, 250, 220, ${a / 255})`;
      c.beginPath();
      c.arc(burst.x, burst.y, 6, 0, Math.PI * 2);
      c.fill();
    }
  }
}

/**
 * Кадр анимации сцены: очистка холста → лента → фейерверки.
 *
 * Частота ограничена: `requestAnimationFrame` на 60-герцевом экране даёт 60 кадров в секунду,
 * а бюджет Ф0 — «не выше примерно 30 к/с» (лишние кадры только жгут процессор, лента
 * мигает с той же скоростью).
 */
function animationFrame(): void {
  rafHandle = requestAnimationFrame(animationFrame);
  const now = performance.now();
  // Темп: включён неон — общий кадр всегда около 25 к/с (лента мигает непрерывно).
  // Только фейерверки — между салютами можно медленнее (у программы так же: 40 мс во время
  // салюта и 250 мс между ними).
  const intervalMs =
    state?.neon.enabled || salvoActive(now) ? VALENTINKI_FIREWORK_FRAME_MS : VALENTINKI_FIREWORK_IDLE_FRAME_MS;
  if (now - lastFrameAt < intervalMs) return;
  lastFrameAt = now;
  if (!ctx || !state) return;
  // Размер холста — по экрану, независимо от того, включён неон или нет: иначе при одних
  // фейерверках рисование шло бы в холст 300×150 по умолчанию.
  if (canvas) {
    if (canvas.width !== state.geometry.screenWidth) canvas.width = state.geometry.screenWidth;
    if (canvas.height !== state.geometry.screenHeight) canvas.height = state.geometry.screenHeight;
  }
  ctx.clearRect(0, 0, canvas?.width ?? 0, canvas?.height ?? 0);
  if (state.neon.enabled) {
    neonDraws += 1;
    renderNeon(now / 1000);
  }
  renderFireworks(now);
}

/** Идёт ли сейчас салют (есть живые взрывы). */
function salvoActive(now: number): boolean {
  if (!state?.fireworks.enabled) return false;
  const t = (now - salvoStart) / 1000;
  return salvoPlan.some((burst) => {
    const age = t - burst.time;
    return age >= 0 && age <= burst.life;
  });
}

/** Запустить или остановить анимацию сцены — по состоянию, а не всегда. */
function syncAnimation(): void {
  const wanted = Boolean(state?.neon.enabled || state?.fireworks.enabled);
  if (wanted && !rafHandle) {
    rafHandle = requestAnimationFrame(animationFrame);
  }
  if (!wanted && rafHandle) {
    cancelAnimationFrame(rafHandle);
    rafHandle = 0;
  }
}

/**
 * Принять состояние от главного процесса.
 *
 * Единственная точка входа сцены: виджет, лента и фейерверки смотрят только на неё.
 */
export function applyState(next: ValentinkiOverlaySceneState | null): void {
  const wasFireworks = Boolean(state?.fireworks.enabled);
  state = next;
  if (clockMenuOpen && (!state || !state.clock)) closeClockMenu();
  if (clockMenuOpen) syncClockMenuChecks();
  if (
    activeLayout &&
    next?.layout &&
    next.layout.x === activeLayout.x &&
    next.layout.y === activeLayout.y &&
    next.layout.scale === activeLayout.scale
  ) {
    activeLayout = null;
  }
  renderClock();
  syncAnimation();
  if (state?.neon.enabled) {
    // Рисуем ленту сразу, не дожидаясь кадра анимации. Холст чистим здесь же: очистку
    // делает и кадр, а без неё второй слой ленты лёг бы поверх первого.
    if (ctx && canvas) {
      if (canvas.width !== state.geometry.screenWidth) canvas.width = state.geometry.screenWidth;
      if (canvas.height !== state.geometry.screenHeight) canvas.height = state.geometry.screenHeight;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    renderNeon(performance.now() / 1000);
  }
  // Фейерверки только что включили — первый салют показываем через пять секунд, как у
  // программы (`FirstSalvoDelay`), и забываем прежний интервал: иначе перезапуск оформления
  // отменил бы первый салют и ждал бы целый интервал.
  if (state?.fireworks.enabled && !wasFireworks) {
    nextSalvoAt = performance.now() + VALENTINKI_FIREWORK_FIRST_SALVO_DELAY_SECONDS * 1000;
    lastIntervalMinutes = null;
  }
}

/** Подготовка сцены: холсты и измеритель текста. */
function boot(): void {
  canvas = document.getElementById('neon') as HTMLCanvasElement | null;
  ctx = canvas?.getContext('2d') ?? null;
  const measureCanvas = document.createElement('canvas');
  measureCtx = measureCanvas.getContext('2d');
  clockEl = document.getElementById('clock') as HTMLDivElement | null;
  clockFloorsEl = document.getElementById('clock-floors') as HTMLDivElement | null;
  clockResizeEl = document.getElementById('clock-resize') as HTMLDivElement | null;
  clockMenuEl = document.getElementById('clock-menu') as HTMLDivElement | null;
  clockEl?.addEventListener('pointerdown', (event) => {
    if (event.target === clockResizeEl) return;
    beginWidgetInteraction('move', event);
  });
  clockResizeEl?.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
    beginWidgetInteraction('resize', event);
  });
  clockEl?.addEventListener('contextmenu', (event) => {
    if (!state?.clock) return;
    event.preventDefault();
    event.stopPropagation();
    openClockMenu(event.clientX, event.clientY);
  });
  clockMenuEl?.addEventListener('contextmenu', (event) => event.preventDefault());
  window.addEventListener('pointerdown', (event) => {
    if (!clockMenuOpen) return;
    if (clockMenuEl && event.target instanceof Node && clockMenuEl.contains(event.target)) return;
    closeClockMenu();
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && clockMenuOpen) closeClockMenu();
  });
  window.addEventListener('pointermove', onWidgetPointerMove);
  window.addEventListener('pointerup', endWidgetInteraction);
  window.addEventListener('pointercancel', endWidgetInteraction);
  clockEl?.addEventListener('pointerenter', () => overlayBridge()?.setPointerInside(true));
  clockEl?.addEventListener('pointerleave', () => {
    if (!widgetInteraction) overlayBridge()?.setPointerInside(false);
  });
  applyState(null);
}

// Сцена живёт в отдельном окне; состояние приходит вызовом из главного процесса, а жесты
// виджета уходят в него через узкий preload-мост (`src/preload/overlay.ts`).
declare global {
  interface Window {
    matricaValentinkiOverlay?: ValentinkiOverlayBridge;
    __valentinkiApply?: (state: ValentinkiOverlaySceneState | null) => void;
    __valentinkiNeonDraws?: () => number;
    __valentinkiSalvoCount?: () => number;
    __valentinkiNextSalvoAt?: () => number;
    __valentinkiSalvoStarts?: () => number[];
    __valentinkiLastPlan?: () => { x: number; y: number; time: number; type: number; radius: number }[];
    __valentinkiSalvoPlans?: () => { x: number; y: number; time: number; type: number; radius: number }[][];
    __valentinkiCloseMenu?: () => void;
  }
}

window.__valentinkiApply = applyState;
window.__valentinkiNeonDraws = valentinkiNeonDraws;
window.__valentinkiSalvoCount = () => salvoCount;
window.__valentinkiNextSalvoAt = () => nextSalvoAt;
window.__valentinkiSalvoStarts = () => salvoStarts.slice();
window.__valentinkiSalvoPlans = () => salvoPlans;
window.__valentinkiLastPlan = () =>
  salvoPlan.map((b) => ({
    x: Math.round(b.x * 100) / 100,
    y: Math.round(b.y * 100) / 100,
    time: Math.round(b.time * 1000) / 1000,
    type: b.type,
    radius: Math.round(b.radius * 100) / 100,
  }));
window.__valentinkiCloseMenu = closeClockMenu;
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
