import { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage } from 'electron';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { ChatDeepLinkPayload } from '@matricarmz/shared';
import { formatAppVersionLabel } from '@matricarmz/shared';
import { dispatcherCheckin } from './services/dispatcherClient.js';

if (!process.env.TZ) {
  process.env.TZ = 'Europe/Moscow';
}

// Важно: НЕ импортируем SQLite/IPC сервисы на верхнем уровне.
// На Windows native-модуль (better-sqlite3) может падать при загрузке,
// из-за чего приложение не успевает создать окно/лог.
// Загружаем их динамически после app.whenReady().
import { initNetworkService } from './services/networkService.js';
import {
  applyPendingUpdateIfAny,
  configureUpdateService,
  initAutoUpdate,
  noteInstallTimingOnBoot,
  recoverStuckUpdateState,
  runAutoUpdateFlow,
  runUpdateHelperFlow,
  simulateUpdateBarForDev,
  simulateUpdateUiForDev,
  startBackgroundUpdatePolling,
} from './services/updateService.js';
import { applyRemoteClientSettings, getCachedClientSettings, setReportedActivity } from './services/clientAdminService.js';
import { installOperatorActivityWatch } from './services/operatorActivityService.js';
import { setLanShareEnabled } from './services/lanUpdateService.js';
import { readSidecarClientId, writeSidecarClientId } from './services/clientIdStore.js';
import { isSameMigrationFailure } from './services/dbSelfHealLoopDetector.js';
import { startClockChecks } from './services/clockSkewService.js';
import {
  checkValentinkiRelease,
  ensureValentinkiInstalled,
  matricarmzInstallDir,
  valentinkiSupply,
} from './services/valentinkiService.js';
import { tryEmergencyUpdate } from './services/emergencyUpdate.js';
import {
  finishStartupStatus,
  hideStartupStatus,
  raiseStartupStatus,
  setStartupStage,
  setStartupStatusSilent,
  showStartupStatus,
} from './services/startupStatusWindow.js';
import { appDirname, resolvePreloadPath, resolveRendererIndex } from './utils/appPaths.js';
import { ensureClientAutostart, isMinimizedLaunch, resolveStartupDir } from './services/clientAutostartService.js';
import { createFileLogger } from './utils/logger.js';
import { setupMenu } from './utils/menu.js';
import { registerInputContextMenu } from './utils/contextMenu.js';

let mainWindow: BrowserWindow | null = null;
let mainWindowReady = false;
let tray: Tray | null = null;
/**
 * Запуск свёрнуто в трей (C9): флаг `--minimized` ставит ярлык автозапуска,
 * env `MATRICA_START_MINIMIZED=1` — dev/стенд. Окно не показывается, пока оператор
 * сам не попросит (трей, повторный запуск, dock-активация).
 */
const minimizedLaunch = isMinimizedLaunch(process.argv);
let userRequestedShow = false;

/** Показать главное окно по просьбе оператора (трей, повторный запуск, dock). */
function requestMainWindowShow(): void {
  userRequestedShow = true;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  } else {
    maybeShowMainWindow();
  }
}

/** Иконка трея: в сборке — из ресурсов, в dev — коммиченная иконка окна. */
function trayIconPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'tray-icon.ico')
    : join(app.getAppPath(), 'build', 'icon.ico');
}

/**
 * Трей живёт у ВСЕХ клиентов (P3): «Открыть» показывает окно, «Выход» — единственный
 * способ действительно закрыть программу, крестик окна прячет её сюда. Без иконки
 * трея нет — тогда закрытие работает по-старому (подтверждение и выход), иначе
 * оператор получил бы невидимую программу без ручки.
 */
function ensureTray(): void {
  if (tray || process.platform !== 'win32') return;
  try {
    const image = nativeImage.createFromPath(trayIconPath());
    if (image.isEmpty()) {
      logToFile('tray: no icon, showing window instead');
      userRequestedShow = true;
      maybeShowMainWindow();
      return;
    }
    tray = new Tray(image);
    tray.setToolTip(APP_TITLE());
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Открыть Матрицу', click: () => requestMainWindowShow() },
        { type: 'separator' },
        { label: 'Выход', click: () => requestAppQuit('tray menu') },
      ]),
    );
    tray.on('click', () => requestMainWindowShow());
    logToFile('tray: created');
  } catch (e) {
    logToFile(`tray failed: ${String(e)}`);
    tray = null;
  }
}
let allowMainWindowShow = false;
let forceQuit = false;
let quitRequested = false;
let trayHintShown = false;

/**
 * Настоящий выход: сначала даём рендереру дописать карточку и толкнуть синк
 * (он отвечает `app:close-response`), но не ждём вечно — зависшее окно не должно
 * превращать «Выход» в ничто.
 */
function requestAppQuit(reason: string): void {
  if (quitRequested) return;
  quitRequested = true;
  logToFile(`quit requested (${reason})`);
  setTimeout(() => {
    logToFile('quit fallback: renderer did not confirm in 25s, quitting anyway');
    setForceQuit(true);
    app.quit();
  }, 25_000).unref();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:close-request');
    return;
  }
  setForceQuit(true);
  app.quit();
}
let writeSessionAuditEvent:
  | ((action: 'app.session.start' | 'app.session.stop') => Promise<void>)
  | null = null;
let stopAuditWritten = false;
let flushSyncBeforeQuit: (() => Promise<unknown>) | null = null;
let disposeSync: (() => void) | null = null;
let disposeData: (() => void) | null = null;
let quitSyncFlushDone = false;
const APP_TITLE = () => formatAppVersionLabel(app.getVersion());

const { logToFile, getLogPath } = createFileLogger(app);
const baseDir = appDirname(import.meta.url);

// Замер старта: «залипло на запуске» лечится не догадками, а строкой в логе —
// какой этап сколько съел (P3, диагностика).
const STARTED_AT = Date.now();
let stageClock = STARTED_AT;
async function markStage(stage: string, note?: string): Promise<void> {
  const spent = Date.now() - stageClock;
  stageClock = Date.now();
  logToFile(`startup-stage: ${spent}ms -> ${stage}`);
  await setStartupStage(stage, note);
}

// Headless/CDP verification hook (verifier-electron skill, used by /verify):
// when MATRICA_CDP_PORT is set we expose the Chrome DevTools Protocol so the
// renderer can be driven without computer-use. Command-line switches are read
// once at startup, so this MUST run before the `ready` event (it does — this is
// top-level module code). No-op when the var is unset, so prod (whose .env never
// defines MATRICA_CDP_PORT) is completely unaffected.
const cdpPort = process.env.MATRICA_CDP_PORT?.trim();
if (cdpPort && app.isPackaged) {
  // Defense-in-depth: the CDP remote-debugging port must NEVER open in a packaged
  // (production) build, even if MATRICA_CDP_PORT somehow leaks into the prod
  // environment. The /verify flow runs an UNPACKAGED dev build (app.isPackaged ===
  // false), so it stays on the enabling branch below; a prod .exe ignores the var.
  logToFile(`CDP requested via MATRICA_CDP_PORT=${cdpPort} but IGNORED in packaged build (security)`);
} else if (cdpPort) {
  app.commandLine.appendSwitch('remote-debugging-port', cdpPort);
  // Permit the local ws driver to attach to the DevTools endpoint.
  app.commandLine.appendSwitch('remote-allow-origins', '*');
  // Isolate userData for the CDP/dev verifier instance, keyed by port. Without this
  // the dev instance shares %APPDATA%\@matricarmz\electron-app with an installed prod
  // client, which causes two verifier-rot failures: (1) requestSingleInstanceLock
  // collides → the dev instance self-quits or relaunches mid-run; (2) the prod client's
  // periodic auth sync rewrites the shared AuthSession with a prod user whose perms can
  // lack codes the verify user needs (e.g. engines.view), so the IPC guard denies the
  // freshly-logged-in verify session. A dedicated userData dir makes the verify login
  // authoritative and removes the single-instance contention. setPath must run before
  // app.whenReady / requestSingleInstanceLock — it does (top-level module code).
  const isolatedUserData = `${app.getPath('userData')}-cdp-${cdpPort}`;
  app.setPath('userData', isolatedUserData);
  logToFile(`CDP enabled: remote-debugging-port=${cdpPort}, isolated userData=${isolatedUserData}`);
}

// Reproduction/measurement hook for the "тормозит на слабой машине" thread: when
// MATRICA_FORCE_SOFTWARE_GPU=1 the dev client drops hardware acceleration entirely
// (SwiftShader), so the same screen can be measured on the same hardware with and
// without a GPU. Packaged builds ignore the var — prod behaviour is unchanged.
const forceSoftwareGpu = process.env.MATRICA_FORCE_SOFTWARE_GPU?.trim();
if (forceSoftwareGpu === '1' && !app.isPackaged) {
  app.commandLine.appendSwitch('disable-gpu');
  logToFile('GPU disabled via MATRICA_FORCE_SOFTWARE_GPU=1 (software rendering)');
}

export function setForceQuit(value: boolean) {
  forceQuit = value;
}

function maybeShowMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindowReady || !allowMainWindowShow) return;
  // Свёрнутый запуск молчит, пока оператор сам не попросит окно.
  if (minimizedLaunch && !userRequestedShow) {
    logToFile('startup: window stays hidden (minimized launch, tray holds the app)');
    return;
  }
  mainWindow.maximize();
  mainWindow.show();
  finishStartupStatus();
}

function scheduleShowMainWindow(delayMs = 0) {
  setTimeout(() => {
    allowMainWindowShow = true;
    maybeShowMainWindow();
  }, delayMs);
}

// Security: the renderer only ever legitimately loads our own origin — the dev
// vite URL (http://127.0.0.1:5173) in development, or a packaged file:// document
// in production. Any attempt to navigate the main window elsewhere, or to open a
// new in-app window, is treated as hostile (compromised renderer / injected link)
// and blocked; legitimate external links are routed to the OS browser instead.
function safeOrigin(u: string): string | null {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
}

function isAppNavigation(url: string, appOrigin: string | null): boolean {
  try {
    const t = new URL(url);
    if (t.protocol === 'file:') return true; // packaged renderer document
    if (appOrigin && t.origin === appOrigin) return true; // dev vite origin
    return false;
  } catch {
    return false;
  }
}

function openExternalIfSafe(url: string): void {
  try {
    const p = new URL(url).protocol;
    if (p === 'http:' || p === 'https:' || p === 'mailto:') void shell.openExternal(url);
  } catch {
    // ignore malformed url
  }
}

function installNavigationGuards(win: BrowserWindow): void {
  const appOrigin = process.env.ELECTRON_RENDERER_URL ? safeOrigin(process.env.ELECTRON_RENDERER_URL) : null;
  win.webContents.setWindowOpenHandler(({ url }) => {
    // The print/preview feature opens a blank same-process popup via
    // window.open('', '_blank') and writes its HTML into the returned handle — allow
    // those (url is '' / 'about:blank'). The child inherits the main window's locked
    // webPreferences (contextIsolation on, nodeIntegration off).
    if (url === '' || url === 'about:blank') return { action: 'allow' };
    // Any real URL is an external target: open it in the OS browser if safe, and
    // never spawn an in-app window for it.
    openExternalIfSafe(url);
    return { action: 'deny' };
  });
  // Block navigation away from our own origin; open safe external targets externally.
  win.webContents.on('will-navigate', (event, url) => {
    if (isAppNavigation(url, appOrigin)) return;
    event.preventDefault();
    openExternalIfSafe(url);
  });
}

function createWindow(): void {
  const preloadPath = resolvePreloadPath(baseDir);
  const rendererIndex = resolveRendererIndex(baseDir);

  logToFile(`createWindow: preload=${preloadPath}`);
  logToFile(`createWindow: renderer=${rendererIndex}`);

  // In a packaged build the window inherits the executable's icon (set via
  // electron-builder `win.icon`). In dev there is no packaged exe, so point the
  // window at the committed icon directly for taskbar/title-bar parity.
  const devWindowIcon = process.env.ELECTRON_RENDERER_URL ? join(app.getAppPath(), 'build', 'icon.ico') : undefined;
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    title: APP_TITLE(),
    ...(devWindowIcon ? { icon: devWindowIcon } : {}),
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      // В sandbox режиме preload требует CommonJS. Явно отключаем sandbox для стабильности.
      sandbox: false,
      nodeIntegration: false,
    },
  });
  registerInputContextMenu(mainWindow);
  installNavigationGuards(mainWindow);

  // Не даём web-странице менять title — фиксируем заголовок окна.
  mainWindow.on('page-title-updated', (e) => {
    e.preventDefault();
    mainWindow?.setTitle(APP_TITLE());
  });

  // electron-vite 2.x выставляет переменную ELECTRON_RENDERER_URL в dev режиме.
  const devUrl = process.env.ELECTRON_RENDERER_URL;

  if (devUrl) {
    void mainWindow.loadURL(devUrl);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    void mainWindow.loadFile(rendererIndex);
  }

  mainWindow.webContents.on('did-finish-load', async () => {
    try {
      const href = mainWindow?.webContents.getURL() ?? '';
      logToFile(`renderer did-finish-load: href=${href}`);
    } catch (e) {
      logToFile(`renderer did-finish-load inspect failed: ${String(e)}`);
    }
  });

  mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    logToFile(`renderer console[level=${level}] ${message} (line=${line} src=${sourceId})`);
  });

  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    logToFile(`renderer process gone: reason=${details.reason} exitCode=${details.exitCode}`);
  });

  mainWindow.webContents.on('preload-error', (_e, preloadPath, error) => {
    logToFile(`preload-error: path=${preloadPath} err=${String(error)}`);
  });

  mainWindow.once('ready-to-show', () => {
    mainWindowReady = true;
    maybeShowMainWindow();
  });

  mainWindow.on('focus', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.focus();
    }
  });

  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    logToFile(`did-fail-load: code=${code} desc=${desc} url=${url}`);
    void dialog.showMessageBox(mainWindow!, {
      type: 'error',
      title: 'Ошибка запуска',
      message: 'Не удалось загрузить интерфейс приложения.',
      detail: `code=${code}\n${desc}\n${url}\n\nЛог: ${getLogPath()}`,
    });
  });

  mainWindow.on('close', (event) => {
    if (forceQuit) return;
    event.preventDefault();
    // Крестик прячет программу в трей (P3, требование владельца): открытая карточка
    // и синк живут дальше, а следующий запуск не ждёт старта. Настоящий выход —
    // «Выход» в меню трея, там же досинхронизация.
    if (tray) {
      mainWindow?.hide();
      logToFile('window closed to tray');
      if (!trayHintShown) {
        trayHintShown = true;
        try {
          tray?.displayBalloon({
            title: APP_TITLE(),
            content: 'Матрица свёрнута в трей. Клик по иконке вернёт окно, «Выход» — в её меню.',
          });
        } catch {
          // Шарик — подсказка, а не условие работы.
        }
      }
      return;
    }
    mainWindow?.webContents.send('app:close-request');
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function getArgValue(argv: string[], key: string) {
  const idx = argv.indexOf(key);
  if (idx < 0) return null;
  return argv[idx + 1] ?? null;
}

/**
 * Восстановление ярлыков без окна: `MatricaRMZ.exe --restore-shortcuts`.
 *
 * Раньше это делал сторож — скрытым `powershell -Command` с COM `WScript.Shell`
 * раз в 15 минут. Неподписанный агент, поднимающий powershell по расписанию, —
 * сильнейшая из оставшихся поведенческих эвристик (AMSI / Script Block Logging),
 * поэтому создание .lnk переехало сюда, на нативный `shell.writeShortcutLink`.
 * Тихая переустановка ярлыки не возвращает: one-click-апдейтер electron-builder
 * считает удалённый ярлык осознанным выбором оператора (живая приёмка 25.07).
 */
function restoreShortcutsHeadless(): boolean {
  if (process.platform !== 'win32') return false;
  const exe = process.execPath;
  const targets = [
    join(app.getPath('desktop'), 'MatricaRMZ.lnk'),
    join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'MatricaRMZ.lnk'),
  ];
  let ok = false;
  for (const shortcutPath of targets) {
    try {
      // ТОЛЬКО 'create' — он и создаёт отсутствующий ярлык, и перезаписывает
      // существующий. 'replace' ведёт себя ровно наоборот: на отсутствующем файле
      // возвращает false, не создавая ничего (проверено эмпирически на Electron 43).
      // Сюда попадают ровно тогда, когда ярлыков НЕТ, поэтому с 'replace' функция
      // не работала бы никогда, а сторож уходил бы в переустановку 136 МБ по кругу.
      const written = shell.writeShortcutLink(shortcutPath, 'create', {
        target: exe,
        cwd: dirname(exe),
        appUserModelId: 'ru.matricarmz.app',
      });
      if (written) ok = true;
      else logToFile(`restore-shortcuts: writeShortcutLink returned false for ${shortcutPath}`);
    } catch (e) {
      logToFile(`restore-shortcuts: ${shortcutPath} failed: ${String(e)}`);
    }
  }
  // Аварийная кнопка «Восстановить Матрицу РМЗ» снята (C9): ярлык больше не
  // создаётся установщиком и чисткой при обновлении, клиент его не возвращает.
  return ok;
}

/**
 * Каталог установки «Матрицы РМЗ» — «Валентинки» живут в нём (заказ владельца 07.12.2026).
 *
 * В собранной программе — папка, где лежит сам клиент; в запуске для разработки —
 * стандартный каталог установки (`%LOCALAPPDATA%\Programs\MatricaRMZ`).
 */
function valentinkiAppDir(): string {
  return matricarmzInstallDir({ packagedExePath: app.isPackaged ? app.getPath('exe') : undefined });
}

/**
 * «Валентинки» в поставке клиента (промт КАРМАНА #285): праздничное оформление едет внутри
 * клиента и ставится при первом запуске — тихо, без вопросов оператору и без интернета.
 *
 * Неудача показывается ОДИН раз: модальный диалог на каждом входе в систему превращается в
 * помеху, а молчать нельзя — оператор должен знать, что оформления нет. Показ повторится, если
 * причина изменилась.
 */
async function ensureValentinkiOnBoot(): Promise<void> {
  const supply = valentinkiSupply(app.getPath('userData'));
  try {
    const res = await ensureValentinkiInstalled({ supply, appDir: valentinkiAppDir() });
    if (res.ok) {
      logToFile(`valentinki: ${res.action}`);
      // Установка состоялась, но метку версии записать не удалось ⇒ без метки клиент
      // на следующем запуске поставит программу заново. Прогресс-строку на старте никто
      // не видит (окна ещё нет) — значит, предупреждение надо показать здесь. Показываем
      // ОДИН раз на ту же причину: диалог на каждом входе — помеха, а молчать нельзя.
      if (res.warning) await reportValentinkiWarning(supply, res.warning);
      return;
    }
    logToFile(`valentinki install failed: ${res.error}`);
    const marker = join(supply.workDir, 'install-failure.txt');
    let alreadyReported = false;
    try {
      alreadyReported = (await readFile(marker, 'utf8')).trim() === res.error;
    } catch {
      alreadyReported = false;
    }
    if (alreadyReported) return;
    try {
      await mkdir(supply.workDir, { recursive: true });
      await writeFile(marker, res.error, 'utf8');
    } catch {
      // Пометка — вспомогательная: без неё сообщение просто покажется снова.
    }
    const options = {
      type: 'warning' as const,
      title: 'Праздничное оформление не поставилось',
      message: 'Не удалось поставить «Валентинки» — праздничное оформление рабочего стола.',
      detail: `${res.error}\n\nОформление можно поставить позже: Настройки → Валентинки.\n\nЛог: ${getLogPath()}`,
    };
    if (mainWindow && !mainWindow.isDestroyed()) await dialog.showMessageBox(mainWindow, options);
    else await dialog.showMessageBox(options);
  } catch (e) {
    logToFile(`valentinki install error: ${String(e)}`);
  }
}

/**
 * Как часто клиент проверяет опубликованные релизы «Валентинок».
 *
 * Раз в шесть часов — тот же ритм, что у самой программы («Компик» проверяет свои обновления
 * раз в шесть часов). Чаще незачем: релиз «Валентинок» приезжает с обновлением «Матрицы РМЗ».
 */
const VALENTINKI_RELEASE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Проверка опубликованных релизов «Валентинок» — в фоне, без вопросов оператору.
 *
 * Заказ владельца 07.12.2026: «при релизе программы Матрицы РМЗ, чтобы она проверяла релизы
 * Валентинок, если там обновления выходили, то она их забирала и внедряла в свою программу
 * автоматически».
 *
 * Неудача — не повод для модального окна: оформление работает и на прежней версии. Пишем
 * в журнал, а оператору показываем честную строку в настройках («Валентинки»).
 */
async function checkValentinkiReleaseInBackground(): Promise<void> {
  try {
    const supply = valentinkiSupply(app.getPath('userData'));
    const res = await checkValentinkiRelease({ supply, appDir: valentinkiAppDir() });
    if (res.ok) {
      logToFile(
        `valentinki release check: published ${res.status.publishedVersion || '?'}, updated=${res.updated}`,
      );
      // Проверка без сети — не поломка: клиент ответил тем, что знает, и объяснил, что
      // свежие сборки не проверены. В лог это идёт заметкой, а не «failed».
      if (res.note) logToFile(`valentinki release check note: ${res.note}`);
    } else {
      logToFile(`valentinki release check failed: ${res.error}`);
    }
  } catch (e) {
    logToFile(`valentinki release check error: ${String(e)}`);
  }
}

/**
 * Предупреждение о праздничном оформлении при старте клиента — один раз на причину.
 *
 * Отдельный файл-метка: у неудачной установки своя метка (`install-failure.txt`), и
 * смешивать их нельзя — иначе предупреждение переживёт неудачу и наоборот.
 */
async function reportValentinkiWarning(
  supply: { workDir: string },
  warning: string,
): Promise<void> {
  logToFile(`valentinki warning: ${warning}`);
  const marker = join(supply.workDir, 'install-warning.txt');
  try {
    if ((await readFile(marker, 'utf8')).trim() === warning) return;
  } catch {
    // Метки нет — показываем.
  }
  try {
    await mkdir(supply.workDir, { recursive: true });
    await writeFile(marker, warning, 'utf8');
  } catch {
    // Метка — вспомогательная: без неё предупреждение просто покажется снова.
  }
  const options = {
    type: 'warning' as const,
    title: 'Праздничное оформление установлено с оговоркой',
    message: '«Валентинки» поставлены, но клиент не запомнил их версию.',
    detail: `${warning}.\n\nОформление можно переставить вручную: Настройки → Валентинки.\n\nЛог: ${getLogPath()}`,
  };
  if (mainWindow && !mainWindow.isDestroyed()) await dialog.showMessageBox(mainWindow, options);
  else await dialog.showMessageBox(options);
}

function getUpdateHelperArgs(argv: string[]) {
  if (!argv.includes('--update-helper')) return null;
  const installerPath = getArgValue(argv, '--installer');
  const launchPath = getArgValue(argv, '--launch');
  if (!installerPath || !launchPath) return null;
  const version = getArgValue(argv, '--version') ?? undefined;
  const parentPidRaw = getArgValue(argv, '--parent-pid');
  const parentPid = parentPidRaw ? Number.parseInt(parentPidRaw, 10) : undefined;
  return { installerPath, launchPath, version, parentPid };
}

app.whenReady().then(() => {
  // Режим сторожа: чинит ярлыки и сразу выходит. Стоит ДО сетевого бутстрапа и
  // до single-instance-lock — окно не создаётся, синк не поднимается, работающему
  // клиенту этот запуск не мешает.
  if (process.argv.includes('--restore-shortcuts')) {
    const ok = restoreShortcutsHeadless();
    logToFile(`restore-shortcuts headless run: ${ok ? 'ok' : 'failed'}`);
    app.exit(ok ? 0 : 1);
    return;
  }

  // Логи Chromium/Electron в stderr (в Windows можно потом смотреть через event viewer / debug tools).
  app.commandLine.appendSwitch('enable-logging');
  app.commandLine.appendSwitch('v', '1');

  // Замер пауз главного потока — до тяжёлого старта базы: иначе первые замирания
  // (миграции, ANALYZE, первый pull) не попадут в гистограмму.
  void import('./services/eventLoopLag.js').then((m) => m.startEventLoopLagMonitor());

  // Детектор активности оператора: сигналы САМОЙ программы (ввод в окне, фокус
  // окна). По нему автозакачка фотографий двигателей встаёт, пока оператор в
  // программе работает, и идёт сама, когда тот отошёл. Ставим ДО создания
  // окна: событие `web-contents-created` иначе прошло бы мимо.
  installOperatorActivityWatch();

  // Временные копии снимков (промт КАРМАНА #158): папки прошлой смены убираем на
  // старте — копиться не должны. Оригиналы остаются у оператора в своих папках.
  void import('./services/localFileStaging.js')
    .then((m) => m.cleanupStaleStagingFolders())
    .catch(() => undefined);

  // Network bootstrap: proxy/PAC + ipv4first + online monitor.
  const apiBaseUrl = process.env.MATRICA_API_URL ?? 'https://a6fd55b8e0ae.vps.myjino.ru';
  void initNetworkService({ probeUrl: `${apiBaseUrl.replace(/\/+$/, '')}/health` });

  initAutoUpdate();
  // Приветствие Диспетчера: сообщаем версию/hostname, получаем план обновления.
  void dispatcherCheckin(apiBaseUrl);
  process.on('uncaughtException', (e) => logToFile(`uncaughtException: ${String(e)}`));
  process.on('unhandledRejection', (e) => logToFile(`unhandledRejection: ${String(e)}`));
  setupMenu();

  const helperArgs = getUpdateHelperArgs(process.argv);
  if (helperArgs) {
    void runUpdateHelperFlow(helperArgs as any);
    return;
  }

  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    userRequestedShow = true;
    // allowMainWindowShow, а не isVisible(): у свёрнутого окна isVisible() отдаёт false,
    // и самый частый повторный клик («свернул и щёлкнул ярлык») уводило бы в ветку
    // окна статуса вместо разворота главного окна.
    if (mainWindow && !mainWindow.isDestroyed() && allowMainWindowShow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    // Главного окна ещё нет (идёт долгий старт): повторный клик по ярлыку не должен
    // гаснуть молча — поднимаем окно статуса немедленно, без задержки.
    raiseStartupStatus();
  });

  // Security: clear any plaintext full-DB backup snapshots left in userData from a
  // prior session that exited while viewing a backup (stolen-laptop hygiene). Only
  // the primary instance runs this, after acquiring the single-instance lock.
  void import('./services/backupService.js')
    .then(({ sweepBackupCache }) => sweepBackupCache(app.getPath('userData')))
    .catch((e) => logToFile(`backup cache sweep failed: ${String(e)}`));

  // Mutual heal (win32, packaged only, best-effort): the watchdog restores a
  // lost app; the app restores a lost watchdog exe / scheduled tasks. The same
  // antivirus sweep that took the owner's entire install can take the watchdog
  // too — and then nobody heals anybody.
  void import('./services/watchdogHandshakeService.js')
    .then(({ ensureWatchdogInstalled }) => ensureWatchdogInstalled((line) => logToFile(line)))
    .catch((e) => logToFile(`watchdog heal failed: ${String(e)}`));

  // Автозапуск клиента (C9): только primary-инстанс, только упакованный Windows.
  // Чинит отсутствующую/сломанную запись (требование владельца). Dev-стенд и тесты
  // сюда не ходят: isPackaged=false. Никогда не бросает.
  try {
    const healed = ensureClientAutostart({
      isPackaged: app.isPackaged,
      execPath: process.execPath,
      startupDir: resolveStartupDir(app.getPath('appData')),
    });
    if (healed) logToFile('client-autostart: shortcut ensured');
  } catch (e) {
    logToFile(`client-autostart failed: ${String(e)}`);
  }

  // Разовая подчистка прежнего кэша обновлений в «Загрузках» (ADR-0002). Делает
  // клиент, а не установщик: установщик запущен ИЗ этого каталога и удалить свой
  // же образ не может. Здесь — после single-instance-lock, установщик уже завершён.
  void import('./services/updatePaths.js')
    .then(({ sweepLegacyDownloadsCache, sweepLegacyInstallDir }) => {
      sweepLegacyDownloadsCache((line) => logToFile(line));
      // Тем же порядком — прежний каталог установки `Programs\@matricarmzelectron-app`.
      sweepLegacyInstallDir((line) => logToFile(line));
    })
    .catch((e) => logToFile(`legacy updates cache sweep failed: ${String(e)}`));

  // Следы вырезанного OpenCode-узла (19.10.2026): код модуля снесён, а его файлы
  // в профиле оператора остались от прежних версий. Убирает клиент — тем же
  // порядком, что и кэш выше: тихо, best-effort, в лог — только когда что-то
  // действительно нашлось. Подчистка идемпотентна, на чистой машине молчит.
  void import('./services/opencodeTracesCleanup.js')
    .then(({ removeOpencodeTraces }) =>
      removeOpencodeTraces().then((removed) => {
        for (const target of removed) logToFile(`opencode cleanup: removed ${target}`);
      }),
    )
    .catch((e) => logToFile(`opencode cleanup failed: ${String(e)}`));

  // По умолчанию — адрес вашего VPS (чтобы Windows-клиент сразу мог синхронизироваться).
  // Можно переопределить переменной окружения MATRICА_API_URL при запуске.
  // В проде обычно ходим через reverse-proxy (nginx) на 80/443, поэтому порт 3001 не указываем.
  // apiBaseUrl defined above for network/bootstrap and IPC.

  // Инициализируем SQLite + IPC асинхронно (до создания окна).
  void (async () => {
    // Взводим окно ПЕРЕД первой тяжёлой работой: нативный SQLite и ключ базы уже
    // могут занять секунды. Само окно всплывёт только если старт затянется.
    // Свёрнутый запуск молчит целиком: ни сплэша, ни окна этапов — только трей
    // (P3, шаг 2: раньше окно всё равно всплывало по таймеру 3.5 с).
    setStartupStatusSilent(minimizedLaunch);
    if (!minimizedLaunch) showStartupStatus('Запускаю программу');
    try {
      const { loadRuntimeInitDeps } = await import('./bootstrap/runtimeInitDeps.js');
      const {
        alignSchemaWithServer,
        getSqliteHandle,
        openSqlite,
        migrateSqlite,
        seedIfNeeded,
        registerIpc,
        SettingsKey,
        settingsGetString,
        settingsSetString,
        getSession,
        addAudit,
        installElectronSyncHost,
      } = loadRuntimeInitDeps();

      const userData = app.getPath('userData');
      mkdirSync(userData, { recursive: true });
      const dbPath = join(userData, 'matricarmz.sqlite');
      let dbRecovered = false;

      // Незавершённая уборка материалов клиента (промт КАРМАНА #287): команда снятия
      // убирает всё, кроме живой базы — её в тот момент держит сам процесс. Здесь, ДО
      // открытия базы и чтения её ключа, её уже никто не держит ⇒ снимаем начисто.
      try {
        const { finishPendingClientRemoval } = await import('./services/clientRemovalService.js');
        const finished = await finishPendingClientRemoval({ userDataDir: userData, log: logToFile });
        if (finished) {
          logToFile(
            `client removal (deferred): снято ${finished.removed.length}, не снято ${finished.failed.length}` +
              (finished.failed.length ? ` (${finished.failed.join(', ')})` : ''),
          );
        }
      } catch (e) {
        logToFile(`client removal (deferred) failed: ${String(e)}`);
      }

      // Ключ шифрования локальной базы (SQLCipher-класс, план sqlcipher-client-db-2026-07).
      // null = хост без OS-keyring → работаем плейнтекстом (залогировано в dbKeyService).
      const { loadOrCreateDbKey } = await import('./services/dbKeyService.js');
      const dbEncryptionKey = loadOrCreateDbKey(logToFile);

      const openMigrateSeed = async (recovery = false) => {
        // При лечении базы в шапке окна остаётся «Восстанавливаю базу данных», а шаг
        // уходит во вторую строку: владельцу важнее понять, что идёт долгое лечение.
        const stage = (text: string) =>
          recovery
            ? markStage('Восстанавливаю базу данных', `${text} — это может занять несколько минут`)
            : markStage(text);
        await stage('Открываю базу данных');
        const opened = openSqlite(dbPath, dbEncryptionKey);
        const migrationsFolder = join(app.getAppPath(), 'drizzle');
        logToFile(`sqlite migrationsFolder=${migrationsFolder}`);
        await stage('Обновляю структуру базы');
        migrateSqlite(opened.db, opened.sqlite, migrationsFolder);
        await stage('Сверяю структуру с сервером');
        // Короткий бюджет (P3): на мёртвой сети 2 попытки по 20 с держали старт
        // минутой без единого окна. Не сверилось — досверяется синком, работа идёт.
        const alignResult = await alignSchemaWithServer(opened.db, apiBaseUrl, {
          allowUnauthenticated: true,
          attempts: 1,
          timeoutMs: 4_000,
        }).catch((e) => ({ ok: false as const, reason: String(e) }));
        if (!alignResult.ok && alignResult.reason !== 'auth_required') {
          logToFile(`schema align before seed skipped: ${alignResult.reason}`);
        }
        await stage('Проверяю данные');
        await seedIfNeeded(opened.db);
        return opened.db;
      };

      let db!: Awaited<ReturnType<typeof openMigrateSeed>>;
      try {
        db = await openMigrateSeed();
      } catch (initError) {
        logToFile(`sqlite init failed, attempting self-heal: ${String(initError)}`);
        // Лечение базы — самый долгий сценарий (владелец ждал полчаса на пустом
        // экране): окно поднимаем сразу, не дожидаясь таймера.
        raiseStartupStatus();
        await setStartupStage('Восстанавливаю базу данных', 'Это может занять несколько минут');

        try {
          const broken = getSqliteHandle();
          if (broken) {
            try {
              broken.pragma('wal_checkpoint(TRUNCATE)');
            } catch {
              logToFile('failed to checkpoint WAL during db recovery');
            }
            try {
              broken.close();
            } catch {
              logToFile('failed to close broken db handle during recovery');
            }
          }
        } catch {
          logToFile('failed to load or close existing sqlite handle during recovery');
        }

        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        for (const suffix of ['', '-wal', '-shm']) {
          await rename(`${dbPath}${suffix}`, `${dbPath}${suffix}.corrupted-${ts}`).catch(() => {});
        }
        await rm(join(userData, 'ledger'), { recursive: true, force: true }).catch(() => {});
        await rm(join(userData, 'ledger-client-key.json'), { force: true }).catch(() => {});
        logToFile(`corrupted db backed up (.corrupted-${ts})`);

        try {
          db = await openMigrateSeed(true);
          dbRecovered = true;
          logToFile('DB self-heal succeeded — fresh database created');
          // Модальный диалог без родителя уйдёт за окно статуса — сначала гасим окно.
          hideStartupStatus();
          await dialog.showMessageBox({
            type: 'warning',
            title: 'База данных восстановлена',
            message: 'Локальная база данных была повреждена и автоматически пересоздана.',
            detail:
              'Вход обычно сохраняется автоматически; если программа попросит — войдите заново.\n' +
              'Данные будут загружены с сервера при синхронизации.\n\n' +
              'Резервная копия повреждённой базы сохранена в папке приложения.',
          });
        } catch (retryError) {
          logToFile(`DB self-heal failed: ${String(retryError)}`);

          // Loop detection: if the SAME migration failed on a fresh empty DB,
          // there is nothing self-heal can do — the migration is structurally
          // broken on this version. The only recovery is to install a newer
          // release that ships a fixed migration. Try to do that automatically
          // before giving up.
          if (isSameMigrationFailure(initError, retryError)) {
            logToFile(
              'DB self-heal LOOP detected (same migration failed twice on fresh DB) — entering emergency update mode',
            );
            const emergency = await tryEmergencyUpdate({
              apiBaseUrl,
              currentVersion: app.getVersion(),
              onLog: (line) => logToFile(line),
            });
            if (emergency.launched) {
              logToFile(`emergency installer launched (version=${emergency.version}); quitting`);
              setForceQuit(true);
              app.quit();
              return;
            }
            logToFile(`emergency update did not run: ${emergency.reason}`);
            hideStartupStatus();
            await dialog.showMessageBox({
              type: 'error',
              title: 'Критическая ошибка базы данных',
              message:
                'Локальная база данных не может быть инициализирована: миграция повторно упала на пустой базе. ' +
                'Это значит, что в установленной версии клиента миграция структурно битая.',
              detail:
                `Автоматическая попытка скачать и установить более свежий релиз не удалась: ${emergency.reason}\n\n` +
                'Что делать:\n' +
                '1) Скачайте и установите свежую версию клиента вручную с сервера обновлений.\n' +
                '2) Если на сервере ещё нет фикса — обратитесь к администратору.\n\n' +
                `Исходная ошибка: ${String(initError)}\n` +
                `Лог: ${getLogPath()}`,
            });
            app.quit();
            return;
          }

          hideStartupStatus();
          await dialog.showMessageBox({
            type: 'error',
            title: 'Ошибка базы данных',
            message: 'Не удалось инициализировать базу данных.\nАвтоматическое восстановление не помогло.',
            detail:
              `Исходная ошибка: ${String(initError)}\n` +
              `Повторная ошибка: ${String(retryError)}\n\n` +
              `Лог: ${getLogPath()}`,
          });
          app.quit();
          return;
        }
      }

      // Стабильный clientId (один раз на рабочее место): нужен для корректного sync_state на сервере и диагностики.
      if (dbRecovered) {
        logToFile('database recovered on startup; startup sync may repopulate data');
      }
      let stableClientId = (await settingsGetString(db, SettingsKey.ClientId).catch(() => null)) ?? '';
      stableClientId = String(stableClientId).trim();
      if (!stableClientId) {
        // Пересборка БД (self-heal / schema-rebuild) стирает settings — восстанавливаем
        // идентичность из sidecar, чтобы клиент не рождался на сервере заново.
        stableClientId = readSidecarClientId();
        if (stableClientId) {
          await settingsSetString(db, SettingsKey.ClientId, stableClientId).catch(() => {});
          logToFile(`restored stable clientId from sidecar=${stableClientId}`);
        }
      }
      if (!stableClientId) {
        const prefix = String(process.env.COMPUTERNAME ?? 'pc').trim() || 'pc';
        stableClientId = `${prefix}-${randomUUID()}`;
        await settingsSetString(db, SettingsKey.ClientId, stableClientId).catch(() => {});
        logToFile(`generated stable clientId=${stableClientId}`);
      }
      writeSidecarClientId(stableClientId);

      writeSessionAuditEvent = async (action) => {
        try {
          const session = await getSession(db);
          const actor = String(session?.user?.username ?? '').trim();
          if (!actor) return;
          await addAudit(db, {
            actor,
            action,
            payload: {
              clientId: stableClientId,
              version: app.getVersion(),
              platform: process.platform,
              hostname: process.env.COMPUTERNAME || process.env.HOSTNAME || null,
            },
          });
        } catch {
          // ignore audit write failures
        }
      };

      installElectronSyncHost(app);
      ({ flushSyncBeforeQuit, disposeSync, disposeData } = registerIpc(db, {
        clientId: stableClientId,
        apiBaseUrl,
        dbPath,
        dbKey: dbEncryptionKey,
        workerPath: join(baseDir, 'syncWorker.js'),
        dataWorkerPath: join(baseDir, 'dataWorker.js'),
        // Процесс индексации дерева папок (промт КАРМАНА #180): обход сетевой
        // папки не должен замирать в главном процессе.
        folderIndexWorkerPath: join(baseDir, 'folderIndexWorker.js'),
      }));
      logToFile('IPC registered, SQLite ready');
      configureUpdateService({ apiBaseUrl, db });
      await writeSessionAuditEvent('app.session.start');

      const remote = await applyRemoteClientSettings({
        db,
        apiBaseUrl,
        clientId: stableClientId,
        version: app.getVersion(),
        log: logToFile,
      });
      const cached = remote ?? (await getCachedClientSettings(db));

      const updatesEnabled = cached.updatesEnabled !== false;
      // Раздача установщика соседним машинам цеха включается ровно этой настройкой — до update-flow,
      // потому что именно он и регистрирует машину пиром. Прежде настройка доезжала и не читалась.
      setLanShareEnabled(cached.torrentEnabled !== false);

      await markStage('Проверяю обновления');

      // Dev-only верификация окна обновления симуляцией (в проде env не выставлен).
      const simUpdate = process.env.MATRICA_SIMULATE_UPDATE;
      if (process.env.MATRICA_SIMULATE_UPDATE_BAR) {
        // Имитация обновления в главном окне: полоса (bar) или тихий режим (quiet).
        simulateUpdateBarForDev();
      }
      if (simUpdate) {
        const simScenario = simUpdate === 'error' ? 'error' : simUpdate === 'loop' ? 'loop' : 'happy';
        void simulateUpdateUiForDev(simScenario);
      } else if (updatesEnabled) {
        // Замер прошлой установки: по нему полоса обновления сможет сказать «осталось N с».
        await noteInstallTimingOnBoot();
        // Применение уже скачанного обновления — локальная операция: делаем до окна,
        // чтобы окно не мелькнуло и не погасло. Сетевая проверка — после окна.
        await recoverStuckUpdateState();
        const pendingApplied = await applyPendingUpdateIfAny(null);
        if (pendingApplied) return;
      }

      // Окно не ждёт сети (P3, шаг 3): проверка обновлений на плохой связи тянется
      // десятками секунд, и всё это время оператор видел «Запускаю программу».
      await markStage('Загружаю окно');
      createWindow();
      // Трей — у всех клиентов (P3): крестик прячет окно, программа живёт и синкается.
      ensureTray();
      scheduleShowMainWindow(updatesEnabled ? 800 : 0);
      logToFile(`startup: window created after ${Date.now() - STARTED_AT}ms`);

      // Праздничное оформление ставится в фоне: запуск клиента не ждёт установщик, а на чистой
      // машине оформление всё равно готово к первому входу оператора.
      void ensureValentinkiOnBoot().then(() => {
        // Релизы «Валентинок» (заказ владельца 07.12.2026): проверяем опубликованные
        // релизы и, если вышел новый, забираем и внедряем его сами — отдельного действия
        // оператора не требуется. Идёт в фоне, без вопросов и без модальных окон.
        void checkValentinkiReleaseInBackground();
        const timer = setInterval(() => {
          void checkValentinkiReleaseInBackground();
        }, VALENTINKI_RELEASE_CHECK_INTERVAL_MS);
        timer.unref?.();
      });

      if (!simUpdate && updatesEnabled) {
        void runAutoUpdateFlow({ reason: 'startup', parentWindow: null })
          .then((updateResult) => {
            if (updateResult?.action === 'update_started') {
              app.quit();
              return;
            }
            startBackgroundUpdatePolling();
          })
          .catch((e) => logToFile(`startup update flow failed: ${String(e)}`));
      }

      // Ииваныч считает только сервер (решение владельца 23.10.2026): локальный движок
      // с клиента снят, готовить на этой машине нечего.

      // Часы компьютера сверяем с часами сервера: расхождение больше двух минут
      // ломает подписи и свежесть записей. Проверка раз в два часа, в фоне.
      startClockChecks(() => apiBaseUrl);
    } catch (e) {
      logToFile(`fatal init failed: ${String(e)}`);
      hideStartupStatus();
      await dialog.showMessageBox({
        type: 'error',
        title: 'Ошибка запуска',
        message: 'Приложение не может запуститься на этом компьютере.',
        detail: `Лог: ${getLogPath()}\n\n${String(e)}`,
      });
      app.quit();
    }
  })();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform === 'darwin') return;
  // Живой трей держит приложение: закрытые окна при свёрнутом запуске — штат.
  if (tray) return;
  // During startup update flow, the update window can be the only window.
  // Prevent quitting before the main window is ready.
  if (!allowMainWindowShow) return;
  app.quit();
});

app.on('before-quit', (event) => {
  // Движка нейросети на клиенте больше нет (23.10.2026): гасить нечего — процесс,
  // оставшийся от прежних версий, снимает уборка следов при старте.
  if (tray) {
    tray.destroy();
    tray = null;
  }
  if (!stopAuditWritten) {
    stopAuditWritten = true;
    if (writeSessionAuditEvent) void writeSessionAuditEvent('app.session.stop');
  }
  // Last-chance sync push: pending drafts (and draft tombstones after «Сохранить»)
  // otherwise sit in the local queue until the NEXT launch, and the operator's other
  // machine keeps resurrecting the stale draft. Capped so a dead network can't hang
  // the exit; the second quit() passes straight through via quitSyncFlushDone.
  if (quitSyncFlushDone || !flushSyncBeforeQuit) return;
  quitSyncFlushDone = true;
  event.preventDefault();
  logToFile('quit-flush: pushing pending sync before exit');
  const startedAt = Date.now();
  const proceed = (how: string) => {
    logToFile(`quit-flush: ${how} after ${Date.now() - startedAt}ms`);
    // Движок в отдельном процессе держит своё соединение SQLite: гасим его до выхода,
    // иначе Electron снимает дочерний процесс без WAL-checkpoint.
    try {
      disposeSync?.();
    } catch {
      // ignore
    }
    try {
      disposeData?.();
    } catch {
      // ignore
    }
    app.quit();
  };
  Promise.race([
    flushSyncBeforeQuit()
      .catch(() => undefined)
      .then(() => 'done'),
    new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 8_000)),
  ]).then(proceed, () => proceed('error'));
});

// Тестовый IPC: проверяем связку renderer -> main.
ipcMain.handle('app:ping', async () => {
  return { ok: true, ts: Date.now() };
});

ipcMain.handle('app:version', async () => {
  return { ok: true, version: app.getVersion() };
});

// «Активное» время от renderer: кладём последнее значение, оно поедет на ближайшем heartbeat'е.
ipcMain.on('activity:report', (_event, args: { activeDate?: unknown; activeMs?: unknown }) => {
  setReportedActivity(args ?? null);
});

ipcMain.handle('app:navigateDeepLink', async (_event, link: ChatDeepLinkPayload) => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { ok: false as const, error: 'Main window not available' };
  }
  mainWindow.webContents.send('app:deep-link-event', link);
  return { ok: true as const };
});

ipcMain.on('app:close-response', (_event, args: { allowClose: boolean }) => {
  if (!args?.allowClose) return;
  // Трей переживает закрытие окна, поэтому одного `mainWindow.close()` мало:
  // выходим явно, а before-quit досинхронизирует очередь.
  setForceQuit(true);
  app.quit();
});


