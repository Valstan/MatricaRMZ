import {
  readValentinkiSettingsFile,
  readValentinkiWidgetAppearance,
  widgetFloorColor,
  type ValentinkiWidgetAppearance,
} from './valentinkiSettings.js';

/**
 * Нативный слой прозрачного оверлея «Валентинок» — единственный новый модуль порта.
 *
 * ЧТО ЭТО: одно сквозное окно на основной экран, которое рисует праздничное оформление
 * поверх чужих программ и само не перехватывает ни фокус, ни мышь.
 *
 * ПОЧЕМУ ОТДЕЛЬНЫЙ МОДУЛЬ: в клиенте не было ни одного прозрачного always-on-top окна
 * (проверено по `electron-app/src/main` 17.12.2026) — окна статуса, обновления и печати
 * так себя не ведут и вести не должны.
 *
 * ГРАНИЦЫ ФАЗЫ 1 (план `docs/plans/valentinki-native-port-2026-12.md`): хост окна + сцена
 * «Календарь РМЗ». Неон и фейерверки — фаза 2; переключение с `.exe` и вырезка контура —
 * фаза 3. Поэтому оверлей сам себя не запускает: его поднимает явный вызов.
 *
 * ЧЕСТНОЕ ПОДМНОЖЕСТВО: у программы «Календарь РМЗ» — прозрачные часы над панелью задач
 * из трёх этажей (день недели, время, дата). Перетаскивания, контекстного меню и окна
 * сетки месяца по двойному щелчку здесь не будет: сквозной оверлей клики не ловит.
 *
 * НАСТРОЙКИ: читаются из файла самой программы (`%LOCALAPPDATA%\Валентинки\settings.ini`)
 * существующими функциями `valentinkiSettings.ts` — второго места настроек не заводим.
 *
 * ПОЧЕМУ `electron` подгружается лениво: модуль содержит чистые функции (страница сцены,
 * решение о показе), которые проверяет тест в обычном node-окружении. Верхнеуровневый
 * `import { app } from 'electron'` в таком окружении не работает.
 */

/** Геометрия экрана для сцены: правый отступ и высота над панелью задач. */
export type ValentinkiOverlayGeometry = {
  /** Полная ширина экрана (с панелью задач), px. */
  screenWidth: number;
  /** Полная высота экрана, px. */
  screenHeight: number;
  /** Нижняя граница рабочей области — верх панели задач, если она внизу, px. */
  workAreaBottom: number;
};

/** Состояние сцены: что и как рисовать. */
export type ValentinkiOverlayState = {
  /** «Календарь РМЗ» включён в настройках (`[app] widget`). */
  clock: boolean;
  /** Внешний вид виджета — секция `[widget]` файла программы. */
  appearance: ValentinkiWidgetAppearance;
  /** Цвета этажей: цвет этажа → общий `fg` → цвет темы. */
  colors: { floor1: string; floor2: string; floor3: string };
  /** Геометрия экрана. */
  geometry: ValentinkiOverlayGeometry;
};

/** Причины, по которым оверлей прячется. */
export type ValentinkiOverlayHideReason = 'matrix-focused' | 'screen-locked' | 'idle' | 'disabled';

/** Вход для решения «показывать или прятать». */
export type ValentinkiOverlayShowInput = {
  /** Включено ли оформление вообще (есть что рисовать). */
  enabled: boolean;
  /** Окно «Матрицы» сейчас в фокусе. */
  matrixFocused: boolean;
  /** Экран заблокирован или система спит. */
  screenLocked: boolean;
  /** Простой системы дольше порога (секунды простоя и порог). */
  idleSeconds: number;
  idleThresholdSeconds: number;
};

/**
 * Сколько простоя системы считается «оператор отошёл».
 *
 * Берём глобальный простой ОС (`powerMonitor.getSystemIdleTime`), а не активность внутри
 * «Матрицы»: человек может работать в другой программе, и оформление тогда трогать нельзя.
 * Порог — те же пять минут, что у детектора простоя проекта.
 */
export const VALENTINKI_OVERLAY_IDLE_SECONDS = 5 * 60;

/** Цвет текста в тёмной теме. */
export const VALENTINKI_OVERLAY_DARK_COLOR = '#F0F0F0';
/** Цвет текста в светлой теме. */
export const VALENTINKI_OVERLAY_LIGHT_COLOR = '#202020';

/** Отступ виджета от правого края панели задач, px (`MarginRight` программы). */
const MARGIN_RIGHT = 10;
/** Отступ виджета от верха панели задач, px (`MarginBottom` программы). */
const MARGIN_BOTTOM = 28;
/** Сдвиг тени: +1 px по X, +2 px по Y (`ShadowOffset` программы). */
const SHADOW_OFFSET_X = 1;
const SHADOW_OFFSET_Y = 2;
/** Прозрачность тени: ARGB(130, 0, 0, 0) — 130/255. */
const SHADOW_ALPHA = 0.51;
/** Боковые этажи уже времени на 10 % (`SideWidthRatio` программы). */
const SIDE_WIDTH_RATIO = 0.9;
/** Границы кегля при подборе под ширину (`FitFontSize` программы). */
const FIT_SIZE_MIN = 5;
const FIT_SIZE_MAX = 160;

/**
 * Решение «показывать оверлей или прятать».
 *
 * Приоритет причин важен для честного статуса: сначала «выключено», потом «нечего рисовать»,
 * затем блокировка экрана, фокус «Матрицы» и простой. Возвращаем причину — её видит
 * оператор в статусе, а не «просто скрыто».
 */
export function valentinkiOverlayShowDecision(input: ValentinkiOverlayShowInput): {
  visible: boolean;
  reason: ValentinkiOverlayHideReason | 'ok';
} {
  if (!input.enabled) return { visible: false, reason: 'disabled' };
  if (input.screenLocked) return { visible: false, reason: 'screen-locked' };
  if (input.matrixFocused) return { visible: false, reason: 'matrix-focused' };
  if (input.idleSeconds >= input.idleThresholdSeconds) return { visible: false, reason: 'idle' };
  return { visible: true, reason: 'ok' };
}

/**
 * Страница сцены: прозрачный холст, на котором живёт виджет «Календарь РМЗ».
 *
 * Страница самодостаточна: ни файлов, ни сети, ни прав — только разметка и сценарий.
 * Состояние приходит из главного процесса вызовом `window.__valentinkiApply(state)`,
 * поэтому preload и второй вход сборки не нужны.
 *
 * Раскладка виджета повторяет программу: три этажа в столбик, каждый центрируется по
 * горизонтали; время вписывается в `width`, боковые этажи — в 0,9 ширины времени;
 * у каждой строки тень со сдвигом +1/+2 px.
 */
export function valentinkiOverlayHtml(): string {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; background: transparent; overflow: hidden; }
  body { cursor: default; user-select: none; -webkit-user-select: none; }
  #clock {
    position: absolute;
    right: ${MARGIN_RIGHT}px;
    display: flex;
    flex-direction: column;
    align-items: center;
    line-height: 1;
    white-space: nowrap;
  }
  #clock > div { text-shadow: ${SHADOW_OFFSET_X}px ${SHADOW_OFFSET_Y}px 0 rgba(0, 0, 0, ${SHADOW_ALPHA}); }
  #clock.oneline { display: block; }
</style>
</head>
<body>
<div id="clock"></div>
<script>
(function () {
  var FIT_MIN = ${FIT_SIZE_MIN};
  var FIT_MAX = ${FIT_SIZE_MAX};
  var SIDE_RATIO = ${SIDE_WIDTH_RATIO};
  var MARGIN_BOTTOM = ${MARGIN_BOTTOM};

  var canvas = document.createElement('canvas');
  var ctx = canvas.getContext('2d');

  /** Ширина строки в пикселях при заданном кегле и жирности. */
  function measure(text, font, weight, sizePx) {
    ctx.font = weight + ' ' + sizePx + 'px "' + font + '", "Segoe UI", sans-serif';
    return ctx.measureText(text).width;
  }

  /** Кегль, при котором строка занимает ровно целевую ширину (как FitFontSize программы). */
  function fitSize(text, font, weight, targetWidth) {
    var base = measure(text, font, weight, 100);
    if (!(base > 0)) return FIT_MIN;
    var size = (100 * targetWidth) / base;
    return Math.min(FIT_MAX, Math.max(FIT_MIN, size));
  }

  function capitalize(text) {
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  }

  function floorDiv(text, color, weight, sizePx) {
    var el = document.createElement('div');
    el.textContent = text;
    el.style.color = color;
    el.style.fontWeight = weight;
    el.style.fontSize = sizePx + 'px';
    return el;
  }

  function apply(state) {
    var root = document.getElementById('clock');
    if (!root) return;
    root.textContent = '';
    root.className = '';
    if (!state || !state.clock) return;

    var a = state.appearance;
    var colors = state.colors;
    var now = new Date();
    var font = a.font || 'Segoe UI';
    var weekdayLong = capitalize(new Intl.DateTimeFormat('ru-RU', { weekday: 'long' }).format(now));
    var weekdayShort = capitalize(new Intl.DateTimeFormat('ru-RU', { weekday: 'short' }).format(now));
    var monthShort = new Intl.DateTimeFormat('ru-RU', { month: 'short' }).format(now).replace(/\\.$/, '');
    var dayNumber = new Intl.DateTimeFormat('ru-RU', { day: 'numeric' }).format(now);
    var timeText = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
    var dayMonth = dayNumber + ' ' + new Intl.DateTimeFormat('ru-RU', { month: 'long' }).format(now);

    root.style.fontFamily = '"' + font + '", "Segoe UI", sans-serif';
    root.style.bottom = (state.geometry.screenHeight - state.geometry.workAreaBottom + MARGIN_BOTTOM) + 'px';

    if (a.variant === 1) {
      root.className = 'oneline';
      var oneLine = weekdayShort + ', ' + dayNumber + ' ' + monthShort + ', ' + timeText;
      root.appendChild(floorDiv(oneLine, colors.floor2, a.bold ? '700' : '400', Math.round(a.size * 1.3333)));
      return;
    }

    var sideWeight = a.bold ? '700' : '400';
    var timeSize = fitSize(timeText, font, '700', a.width);
    var timeWidth = measure(timeText, font, '700', timeSize);
    var sideSize = Math.min(
      fitSize(weekdayLong, font, sideWeight, timeWidth * SIDE_RATIO),
      fitSize(dayMonth, font, sideWeight, timeWidth * SIDE_RATIO)
    );
    root.appendChild(floorDiv(weekdayLong, colors.floor1, sideWeight, sideSize));
    root.appendChild(floorDiv(timeText, colors.floor2, '700', timeSize));
    root.appendChild(floorDiv(dayMonth, colors.floor3, sideWeight, sideSize));
  }

  window.__valentinkiApply = apply;
  apply(null);
})();
</script>
</body>
</html>
`;
}

/** Страница сцены как `data:`-URL — окну не нужны ни файлы, ни сеть. */
export function valentinkiOverlayDataUrl(): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(valentinkiOverlayHtml())}`;
}

/** Цвета этажей для состояния — те же правила, что у виджета программы. */
export function valentinkiOverlayFloorColors(
  appearance: ValentinkiWidgetAppearance,
  themeColor: string,
): { floor1: string; floor2: string; floor3: string } {
  return {
    floor1: widgetFloorColor(appearance, 1, themeColor),
    floor2: widgetFloorColor(appearance, 2, themeColor),
    floor3: widgetFloorColor(appearance, 3, themeColor),
  };
}

/* ───────────────────────── Хост окна ───────────────────────── */

type OverlayHost = {
  win: import('electron').BrowserWindow;
  settingsPath: string;
  timer: NodeJS.Timeout;
  visible: boolean;
  reason: string;
  dispose: () => void;
};

let host: OverlayHost | null = null;

/** Статус оверлея для интерфейса. */
export function valentinkiOverlayStatus(): { running: boolean; visible: boolean; reason: string } {
  if (!host) return { running: false, visible: false, reason: 'выключен' };
  return { running: true, visible: host.visible, reason: host.reason };
}

/**
 * Поднять оверлей: одно прозрачное сквозное окно на основной экран.
 *
 * Окно создаётся скрытым и показывается только когда есть что рисовать: пустой оверлей
 * на экране — это лишний процесс без пользы.
 */
export async function startValentinkiOverlay(options: { settingsPath: string }): Promise<
  { ok: true } | { ok: false; error: string }
> {
  if (host) return { ok: true };
  try {
    const { app, BrowserWindow, nativeTheme, powerMonitor, screen } = await import('electron');
    const display = screen.getPrimaryDisplay();
    const bounds = display.bounds;
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      show: false,
      transparent: true,
      frame: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      resizable: false,
      hasShadow: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setAlwaysOnTop(true, 'screen-saver');

    const themeColor = nativeTheme.shouldUseDarkColors
      ? VALENTINKI_OVERLAY_DARK_COLOR
      : VALENTINKI_OVERLAY_LIGHT_COLOR;
    const state: ValentinkiOverlayState = {
      clock: false,
      appearance: readValentinkiWidgetAppearance(options.settingsPath),
      colors: valentinkiOverlayFloorColors(readValentinkiWidgetAppearance(options.settingsPath), themeColor),
      geometry: {
        screenWidth: bounds.width,
        screenHeight: bounds.height,
        workAreaBottom: display.workArea.y + display.workArea.height - bounds.y,
      },
    };

    let screenLocked = false;
    const onFocus = () => {
      tick();
    };
    const onLock = () => {
      screenLocked = true;
      tick();
    };
    const onUnlock = () => {
      screenLocked = false;
      tick();
    };
    const onDisplayChange = () => {
      const next = screen.getPrimaryDisplay();
      win.setBounds(next.bounds);
      state.geometry = {
        screenWidth: next.bounds.width,
        screenHeight: next.bounds.height,
        workAreaBottom: next.workArea.y + next.workArea.height - next.bounds.y,
      };
      tick();
    };
    const onQuit = () => {
      stopValentinkiOverlay();
    };

    function tick() {
      if (!host) return;
      const settings = readValentinkiSettingsFile(options.settingsPath);
      state.clock = settings.calendarWidget;
      state.appearance = readValentinkiWidgetAppearance(options.settingsPath);
      state.colors = valentinkiOverlayFloorColors(
        state.appearance,
        nativeTheme.shouldUseDarkColors ? VALENTINKI_OVERLAY_DARK_COLOR : VALENTINKI_OVERLAY_LIGHT_COLOR,
      );

      const matrixFocused = BrowserWindow.getAllWindows().some((w) => w !== win && !w.isDestroyed() && w.isFocused());
      const decision = valentinkiOverlayShowDecision({
        enabled: state.clock,
        matrixFocused,
        screenLocked,
        idleSeconds: powerMonitor.getSystemIdleTime(),
        idleThresholdSeconds: VALENTINKI_OVERLAY_IDLE_SECONDS,
      });

      host.visible = decision.visible;
      host.reason = decision.reason;
      if (decision.visible && !win.isVisible()) win.showInactive();
      if (!decision.visible && win.isVisible()) win.hide();

      const payload = JSON.stringify(state);
      void win.webContents
        .executeJavaScript(`window.__valentinkiApply && window.__valentinkiApply(${payload});`)
        .catch(() => {});
    }

    app.on('browser-window-focus', onFocus);
    app.on('browser-window-blur', onFocus);
    powerMonitor.on('lock-screen', onLock);
    powerMonitor.on('unlock-screen', onUnlock);
    powerMonitor.on('suspend', onLock);
    powerMonitor.on('resume', onUnlock);
    screen.on('display-metrics-changed', onDisplayChange);
    screen.on('display-added', onDisplayChange);
    screen.on('display-removed', onDisplayChange);
    app.on('before-quit', onQuit);

    host = {
      win,
      settingsPath: options.settingsPath,
      timer: setInterval(tick, 1000),
      visible: false,
      reason: 'disabled',
      dispose: () => {
        app.off('browser-window-focus', onFocus);
        app.off('browser-window-blur', onFocus);
        powerMonitor.off('lock-screen', onLock);
        powerMonitor.off('unlock-screen', onUnlock);
        powerMonitor.off('suspend', onLock);
        powerMonitor.off('resume', onUnlock);
        screen.off('display-metrics-changed', onDisplayChange);
        screen.off('display-added', onDisplayChange);
        screen.off('display-removed', onDisplayChange);
        app.off('before-quit', onQuit);
      },
    };
    host.timer.unref?.();

    await win.loadURL(valentinkiOverlayDataUrl());
    tick();
    return { ok: true };
  } catch (e) {
    stopValentinkiOverlay();
    return { ok: false, error: `не удалось запустить оформление: ${String(e)}` };
  }
}

/** Снять оверлей и все его слушатели. */
export function stopValentinkiOverlay(): void {
  const current = host;
  host = null;
  if (!current) return;
  clearInterval(current.timer);
  current.dispose();
  if (!current.win.isDestroyed()) current.win.destroy();
}
