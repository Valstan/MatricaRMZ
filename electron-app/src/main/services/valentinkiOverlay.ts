import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type {
  ValentinkiOverlayBounds,
  ValentinkiOverlayMenuToggleKey,
  ValentinkiOverlaySceneState,
  ValentinkiOverlayWidgetLayout,
  ValentinkiWidgetAppearance,
} from '@matricarmz/shared';

import {
  readValentinkiSettingsFile,
  readValentinkiWidgetAppearance,
  writeValentinkiSettingsFile,
  widgetFloorColor,
} from './valentinkiSettings.js';
import { closeValentinkiCalendar, openValentinkiCalendar } from './valentinkiCalendar.js';
import { appendMainLogLine } from '../utils/logger.js';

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
 * ЧЕСТНОЕ ПОДМНОЖЕСТВО: у программы «Календарь РМЗ» — прозрачные часы из трёх этажей
 * (день недели, время, дата). Виджет можно перетащить по рабочему столу и изменить его
 * размер за угол; остальное пространство оверлея остаётся сквозным для мыши.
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

/** Цвет текста в тёмной теме. */
export const VALENTINKI_OVERLAY_DARK_COLOR = '#F0F0F0';
/** Цвет текста в светлой теме. */
export const VALENTINKI_OVERLAY_LIGHT_COLOR = '#202020';

/** Причины, по которым оверлей прячется. */
export type ValentinkiOverlayHideReason = 'screen-locked' | 'disabled';

/** Вход для решения «показывать или прятать». */
export type ValentinkiOverlayShowInput = {
  /** Включено ли оформление вообще (есть что рисовать). */
  enabled: boolean;
  /** Экран заблокирован или система спит. */
  screenLocked: boolean;
};

/**
 * Решение «показывать оверлей или прятать».
 *
 * Приоритет причин важен для честного статуса: сначала «выключено», потом «нечего рисовать»,
 * затем блокировка экрана. Фокус другого окна и простой оверлей не прячут: часы должны быть
 * видны всегда, в том числе поверх окна «Матрицы».
 */
export function valentinkiOverlayShowDecision(input: ValentinkiOverlayShowInput): {
  visible: boolean;
  reason: ValentinkiOverlayHideReason | 'ok';
} {
  if (!input.enabled) return { visible: false, reason: 'disabled' };
  if (input.screenLocked) return { visible: false, reason: 'screen-locked' };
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

/* ───────────────────────── Место и размер виджета ───────────────────────── */

/** Файл нативного размещения виджета в папке данных клиента (не `settings.ini`). */
export const VALENTINKI_OVERLAY_LAYOUT_FILE = 'valentinki-overlay-layout.json';
/** Границы масштаба виджета относительно размеров из `[widget]`. */
export const VALENTINKI_WIDGET_SCALE_MIN = 0.5;
export const VALENTINKI_WIDGET_SCALE_MAX = 3;
/** Небольшой запас вокруг виджета, чтобы за него было легко зацепиться мышью. */
export const VALENTINKI_WIDGET_HIT_PADDING_PX = 3;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Путь файла нативного размещения виджета. */
export function valentinkiOverlayLayoutPath(userDataDir: string): string {
  return join(userDataDir, VALENTINKI_OVERLAY_LAYOUT_FILE);
}

/** Проверить и нормализовать раскладку виджета; мусор — `null`. */
export function normalizeValentinkiWidgetLayout(raw: unknown): ValentinkiOverlayWidgetLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as { x?: unknown; y?: unknown; scale?: unknown };
  if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y) || !isFiniteNumber(value.scale)) return null;
  return {
    x: Math.max(0, Math.round(value.x)),
    y: Math.max(0, Math.round(value.y)),
    scale: Math.round(
      Math.min(VALENTINKI_WIDGET_SCALE_MAX, Math.max(VALENTINKI_WIDGET_SCALE_MIN, value.scale)) * 1000,
    ) / 1000,
  };
}

/** Разобрать сохранённую раскладку; нет файла или битый JSON — умолчание (`null`). */
export function parseValentinkiOverlayLayout(text: string | null | undefined): ValentinkiOverlayWidgetLayout | null {
  if (!text) return null;
  try {
    return normalizeValentinkiWidgetLayout(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Проверить и нормализовать прямоугольник виджета, который сообщила сцена. */
export function normalizeValentinkiOverlayBounds(raw: unknown): ValentinkiOverlayBounds | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
  if (
    !isFiniteNumber(value.x) ||
    !isFiniteNumber(value.y) ||
    !isFiniteNumber(value.width) ||
    !isFiniteNumber(value.height) ||
    value.width < 0 ||
    value.height < 0
  ) {
    return null;
  }
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}

/** Попадает ли точка курсора в виджет (с небольшим запасом вокруг). */
export function valentinkiOverlayPointHitsWidget(
  point: { x: number; y: number },
  bounds: ValentinkiOverlayBounds | null,
  padding = 0,
): boolean {
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) return false;
  return (
    point.x >= bounds.x - padding &&
    point.x <= bounds.x + bounds.width + padding &&
    point.y >= bounds.y - padding &&
    point.y <= bounds.y + bounds.height + padding
  );
}

function readOverlayLayout(path: string): ValentinkiOverlayWidgetLayout | null {
  try {
    return parseValentinkiOverlayLayout(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function writeOverlayLayout(path: string, layout: ValentinkiOverlayWidgetLayout): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(layout, null, 2), 'utf8');
  } catch {
    // Не записали место виджета — он останется на месте до следующего запуска, не прячем его.
  }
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

/** Адрес preload-моста сцены: без него виджет не сможет сообщать о перетаскивании. */
function resolveOverlayPreloadPath(appPath: string): string | null {
  const candidates = [
    join(appPath, 'dist/preload/overlay.cjs'),
    join(process.resourcesPath, 'app/dist/preload/overlay.cjs'),
    join(process.resourcesPath, 'app.asar/dist/preload/overlay.cjs'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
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
    const { app: electronApp, BrowserWindow, ipcMain, nativeTheme, powerMonitor, screen } = electron;
    const display = screen.getPrimaryDisplay();
    const bounds = display.bounds;
    const preload = resolveOverlayPreloadPath(electronApp.getAppPath());
    const layoutPath = join(electronApp.getPath('userData'), VALENTINKI_OVERLAY_LAYOUT_FILE);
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
        ...(preload ? { preload } : {}),
      },
    });
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setAlwaysOnTop(true, 'screen-saver');
    const contentBounds = win.getContentBounds();

    const themeColor = (): string =>
      nativeTheme.shouldUseDarkColors ? VALENTINKI_OVERLAY_DARK_COLOR : VALENTINKI_OVERLAY_LIGHT_COLOR;
    const state: ValentinkiOverlaySceneState = {
      clock: false,
      appearance: readValentinkiWidgetAppearance(options.settingsPath),
      layout: readOverlayLayout(layoutPath),
      colors: valentinkiOverlayFloorColors(readValentinkiWidgetAppearance(options.settingsPath), themeColor()),
      geometry: {
        // Рисуем и считаем место по фактическому окну, а не по всему экрану: прозрачное
        // окно на Windows может быть ограничено рабочей областью, и виджет, выставленный
        // за её низ, оказался бы за пределами видимой сцены.
        screenWidth: contentBounds.width,
        screenHeight: contentBounds.height,
        workAreaBottom: display.workArea.y + display.workArea.height - contentBounds.y,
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
    let widgetBounds: ValentinkiOverlayBounds | null = null;
    let menuOpen = false;
    let pointerInteracting = false;
    let ignoringMouse = true;
    let layoutWriteTimer: NodeJS.Timeout | null = null;
    let pendingLayout: ValentinkiOverlayWidgetLayout | null = null;

    const setIgnoreMouse = (ignore: boolean): void => {
      if (ignoringMouse === ignore || win.isDestroyed()) return;
      ignoringMouse = ignore;
      if (ignore) win.setIgnoreMouseEvents(true, { forward: true });
      else win.setIgnoreMouseEvents(false);
    };

    const updateMouseHit = (): void => {
      if (win.isDestroyed()) return;
      if (pointerInteracting) {
        setIgnoreMouse(false);
        return;
      }
      if (menuOpen) {
        // Меню открыто — окно ловит мышь целиком, как обычное контекстное меню:
        // клик мимо закрывает его в сцене. Курсор может быть вне виджета (меню
        // стоит рядом), поэтому hit-test по виджету здесь не применяем.
        setIgnoreMouse(false);
        return;
      }
      const cursor = screen.getCursorScreenPoint();
      const windowBounds = win.getBounds();
      const point = { x: cursor.x - windowBounds.x, y: cursor.y - windowBounds.y };
      if (!win.isVisible() || !state.clock) {
        setIgnoreMouse(true);
        return;
      }
      if (!widgetBounds || widgetBounds.width <= 0 || widgetBounds.height <= 0) {
        setIgnoreMouse(true);
        return;
      }
      const inside = valentinkiOverlayPointHitsWidget(
        point,
        widgetBounds,
        VALENTINKI_WIDGET_HIT_PADDING_PX,
      );
      setIgnoreMouse(!inside);
    };

    const flushLayout = (): void => {
      if (layoutWriteTimer) {
        clearTimeout(layoutWriteTimer);
        layoutWriteTimer = null;
      }
      if (pendingLayout) {
        writeOverlayLayout(layoutPath, pendingLayout);
        pendingLayout = null;
      }
    };

    const fromOverlay = (event: import('electron').IpcMainEvent): boolean => event.sender === win.webContents;
    const onOverlayBounds = (event: import('electron').IpcMainEvent, payload: unknown): void => {
      if (!fromOverlay(event)) return;
      widgetBounds = normalizeValentinkiOverlayBounds(payload);
    };
    const onOverlayLayout = (event: import('electron').IpcMainEvent, payload: unknown): void => {
      if (!fromOverlay(event)) return;
      const layout = normalizeValentinkiWidgetLayout(payload);
      if (!layout) return;
      state.layout = layout;
      pendingLayout = layout;
      if (layoutWriteTimer) clearTimeout(layoutWriteTimer);
      layoutWriteTimer = setTimeout(() => {
        layoutWriteTimer = null;
        if (pendingLayout) {
          writeOverlayLayout(layoutPath, pendingLayout);
          pendingLayout = null;
        }
      }, 150);
      layoutWriteTimer.unref?.();
    };
    const onOverlayInteraction = (event: import('electron').IpcMainEvent, active: unknown): void => {
      if (!fromOverlay(event)) return;
      pointerInteracting = active === true;
      if (pointerInteracting) setIgnoreMouse(false);
      else updateMouseHit();
    };
    const onOverlayPointerInside = (event: import('electron').IpcMainEvent, inside: unknown): void => {
      if (!fromOverlay(event) || pointerInteracting || menuOpen) return;
      setIgnoreMouse(inside !== true);
    };
    const onOverlayMenuOpen = (event: import('electron').IpcMainEvent, open: unknown): void => {
      if (!fromOverlay(event)) return;
      menuOpen = open === true;
      if (menuOpen) {
        setIgnoreMouse(false);
        return;
      }
      updateMouseHit();
    };
    const onOverlayOpenCalendar = (event: import('electron').IpcMainEvent): void => {
      if (!fromOverlay(event)) return;
      void openValentinkiCalendar().then((result) => {
        if (!result.ok) appendMainLogLine(electronApp, `valentinki calendar: ${result.error}`);
      });
    };
    const onOverlaySetSetting = async (
      event: import('electron').IpcMainEvent,
      payload: unknown,
    ): Promise<void> => {
      if (!fromOverlay(event)) return;
      const value = payload as { key?: unknown; value?: unknown } | null;
      const key = String(value?.key ?? '') as ValentinkiOverlayMenuToggleKey;
      if (key !== 'calendarWidget' && key !== 'neonEdges' && key !== 'fireworks') return;
      if (typeof value?.value !== 'boolean') return;
      const result = await writeValentinkiSettingsFile(options.settingsPath, { [key]: value.value });
      if (!result.ok) appendMainLogLine(electronApp, `valentinki overlay settings: ${result.error}`);
      tick();
    };

    ipcMain.on('valentinki-overlay:bounds', onOverlayBounds);
    ipcMain.on('valentinki-overlay:layout', onOverlayLayout);
    ipcMain.on('valentinki-overlay:interaction', onOverlayInteraction);
    ipcMain.on('valentinki-overlay:pointer-inside', onOverlayPointerInside);
    ipcMain.on('valentinki-overlay:menu-open', onOverlayMenuOpen);
    ipcMain.on('valentinki-overlay:open-calendar', onOverlayOpenCalendar);
    ipcMain.on('valentinki-overlay:set-setting', onOverlaySetSetting);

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
      widgetBounds = null;
      win.setBounds(next.bounds);
      const content = win.getContentBounds();
      state.geometry = {
        screenWidth: content.width,
        screenHeight: content.height,
        workAreaBottom: next.workArea.y + next.workArea.height - content.y,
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

      const decision = valentinkiOverlayShowDecision({
        // Рисовать есть что, если включён хоть один слой: часы, лента или фейерверки.
        enabled: state.clock || state.neon.enabled || state.fireworks.enabled,
        screenLocked,
      });

      host.visible = decision.visible;
      host.reason = decision.reason;
      if (decision.visible) {
        if (!win.isVisible()) win.showInactive();
        win.setAlwaysOnTop(true, 'screen-saver');
        win.moveTop();
        updateMouseHit();
      } else {
        if (win.isVisible()) win.hide();
        setIgnoreMouse(true);
      }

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

    const hitTimer = setInterval(updateMouseHit, 30);
    hitTimer.unref?.();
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
        ipcMain.off('valentinki-overlay:bounds', onOverlayBounds);
        ipcMain.off('valentinki-overlay:layout', onOverlayLayout);
        ipcMain.off('valentinki-overlay:interaction', onOverlayInteraction);
        ipcMain.off('valentinki-overlay:pointer-inside', onOverlayPointerInside);
        ipcMain.off('valentinki-overlay:menu-open', onOverlayMenuOpen);
        ipcMain.off('valentinki-overlay:open-calendar', onOverlayOpenCalendar);
        ipcMain.off('valentinki-overlay:set-setting', onOverlaySetSetting);
        clearInterval(hitTimer);
        flushLayout();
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
  closeValentinkiCalendar();
  const current = host;
  host = null;
  if (!current) return;
  clearInterval(current.timer);
  current.dispose();
  if (!current.win.isDestroyed()) current.win.destroy();
}
