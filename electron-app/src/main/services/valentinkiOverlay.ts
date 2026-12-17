import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { ValentinkiOverlaySceneState, ValentinkiWidgetAppearance } from '@matricarmz/shared';

import {
  readValentinkiSettingsFile,
  readValentinkiWidgetAppearance,
  widgetFloorColor,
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
 * ГРАНИЦЫ ФАЗ: хост окна + сцены (календарь РМЗ — Ф1, неон — Ф2, фейерверки — Ф2);
 * переключение с `.exe` и вырезка контура — фаза 3. Поэтому оверлей сам себя не запускает:
 * его поднимает явный вызов.
 *
 * ЧЕСТНОЕ ПОДМНОЖЕСТВО: у программы «Календарь РМЗ» — прозрачные часы над панелью задач
 * из трёх этажей (день недели, время, дата). Перетаскивания, контекстного меню и окна
 * сетки месяца по двойному щелчку здесь не будет: сквозной оверлей клики не ловит.
 *
 * НАСТРОЙКИ: читаются из файла самой программы (`%LOCALAPPDATA%\Валентинки\settings.ini`)
 * существующими функциями `valentinkiSettings.ts` — второго места настроек не заводим.
 *
 * СЦЕНА — отдельная страница рендера (`src/renderer/overlay.html`): формулы рисунков
 * неона живут в её модуле `ui/valentinkiOverlay/neon.ts` и покрыты тестом. Строкой HTML
 * в этом модуле они стали бы дублем, который никто не проверяет.
 *
 * ПОЧЕМУ `electron` подгружается лениво: модуль содержит чистые функции (решение о показе,
 * цвета этажей), которые проверяет тест в обычном node-окружении. Верхнеуровневый
 * `import { app } from 'electron'` в таком окружении не работает.
 */

/** Сколько простоя системы считается «оператор отошёл». */
export const VALENTINKI_OVERLAY_IDLE_SECONDS = 5 * 60;

/** Цвет текста в тёмной теме. */
export const VALENTINKI_OVERLAY_DARK_COLOR = '#F0F0F0';
/** Цвет текста в светлой теме. */
export const VALENTINKI_OVERLAY_LIGHT_COLOR = '#202020';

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

/**
 * Адрес страницы сцены.
 *
 * По образцу окна статуса (`startupStatusWindow.ts`): в собранной программе — файл рядом с
 * рендером, в запуске для разработки — тот же адрес у dev-сервера.
 */
async function resolveOverlayHtmlUrl(): Promise<string> {
  const { app } = await import('electron');
  const appPath = app.getAppPath();
  const candidates = [
    join(appPath, 'dist/renderer/overlay.html'),
    join(process.resourcesPath, 'app/dist/renderer/overlay.html'),
    join(process.resourcesPath, 'app.asar/dist/renderer/overlay.html'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return `file:///${candidate.replaceAll('\\', '/')}`;
  }
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  return devUrl ? `${devUrl.replace(/\/+$/, '')}/overlay.html` : 'about:blank';
}

type OverlayHost = {
  win: import('electron').BrowserWindow;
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
    const electron = await import('electron');
    const { app: electronApp, BrowserWindow, nativeTheme, powerMonitor, screen } = electron;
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

    const themeColor = (): string =>
      nativeTheme.shouldUseDarkColors ? VALENTINKI_OVERLAY_DARK_COLOR : VALENTINKI_OVERLAY_LIGHT_COLOR;
    const state: ValentinkiOverlaySceneState = {
      clock: false,
      appearance: readValentinkiWidgetAppearance(options.settingsPath),
      colors: valentinkiOverlayFloorColors(readValentinkiWidgetAppearance(options.settingsPath), themeColor()),
      geometry: {
        screenWidth: bounds.width,
        screenHeight: bounds.height,
        workAreaBottom: display.workArea.y + display.workArea.height - bounds.y,
      },
      neon: { enabled: false, mode: 'waves' },
      fireworks: {
        enabled: false,
        intervalMinutes: 0,
        durationSeconds: 15,
        tempo: 3,
        size: 1,
        palette: 0,
        type: 1,
        brightness: 1,
        randomizeAll: false,
        repeatSame: false,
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
      state.neon = { enabled: settings.neonEdges, mode: settings.neonMode };
      state.fireworks = {
        enabled: settings.fireworks,
        intervalMinutes: settings.fireworksIntervalMinutes,
        durationSeconds: settings.fireworksDurationSeconds,
        tempo: settings.fireworksTempo,
        size: settings.fireworksSize,
        palette: settings.fireworksPalette,
        type: settings.fireworksType,
        brightness: settings.fireworksBrightness,
        randomizeAll: settings.fireworksRandom,
        repeatSame: settings.fireworksRepeatSame,
      };
      state.appearance = readValentinkiWidgetAppearance(options.settingsPath);
      state.colors = valentinkiOverlayFloorColors(state.appearance, themeColor());

      const matrixFocused = BrowserWindow.getAllWindows().some((w) => w !== win && !w.isDestroyed() && w.isFocused());
      const decision = valentinkiOverlayShowDecision({
        // Рисовать есть что, если включён хоть один слой: часы, лента или фейерверки.
        enabled: state.clock || state.neon.enabled || state.fireworks.enabled,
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

    electronApp.on('browser-window-focus', onFocus);
    electronApp.on('browser-window-blur', onFocus);
    powerMonitor.on('lock-screen', onLock);
    powerMonitor.on('unlock-screen', onUnlock);
    powerMonitor.on('suspend', onLock);
    powerMonitor.on('resume', onUnlock);
    screen.on('display-metrics-changed', onDisplayChange);
    screen.on('display-added', onDisplayChange);
    screen.on('display-removed', onDisplayChange);
    electronApp.on('before-quit', onQuit);

    host = {
      win,
      timer: setInterval(tick, 1000),
      visible: false,
      reason: 'disabled',
      dispose: () => {
        electronApp.off('browser-window-focus', onFocus);
        electronApp.off('browser-window-blur', onFocus);
        powerMonitor.off('lock-screen', onLock);
        powerMonitor.off('unlock-screen', onUnlock);
        powerMonitor.off('suspend', onLock);
        powerMonitor.off('resume', onUnlock);
        screen.off('display-metrics-changed', onDisplayChange);
        screen.off('display-added', onDisplayChange);
        screen.off('display-removed', onDisplayChange);
        electronApp.off('before-quit', onQuit);
      },
    };
    host.timer.unref?.();

    await win.loadURL(await resolveOverlayHtmlUrl());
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
