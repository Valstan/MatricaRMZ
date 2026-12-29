import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type {
  ValentinkiLaunchResult,
  ValentinkiLegacyChoice,
  ValentinkiLegacyChoiceResult,
  ValentinkiProgress,
  ValentinkiSettings,
  ValentinkiState,
} from '@matricarmz/shared';

import {
  VALENTINKI_FOLDER_NAME,
  VALENTINKI_PROCESS_NAME,
  findLegacyInstallDirs,
  probeProcess,
  readValentinkiRegistryInstallDir,
  removeLegacyValentinki,
  resolveValentinkiInstall,
  valentinkiSettingsPath,
} from './valentinkiLegacy.js';
import { startValentinkiOverlay, stopValentinkiOverlay, valentinkiOverlayStatus } from './valentinkiOverlay.js';
import {
  readValentinkiSettingsFile,
  setValentinkiEntries,
  valentinkiDefaultEntries,
  valentinkiWidgetVariantEntries,
  writeValentinkiSettingsFile,
} from './valentinkiSettings.js';

/**
 * Праздничное оформление рабочего стола — нативная часть (фаза 3 порта, 21.12.2026).
 *
 * Что изменилось с переходом на натив:
 *
 *  * оформление рисует **нативный оверлей** клиента (`valentinkiOverlay.ts`) — отдельная
 *    программа «Валентинки» больше не ставится и не запускается (поставка, установщик и
 *    сверка релизов вырезаны из сборки и из клиента);
 *  * настройки оформления живут в **том же файле** прежней программы
 *    (`%LOCALAPPDATA%\Валентинки\settings.ini`) — своего второго места настроек у клиента
 *    нет (ADR-0004, п.4), и выбор оператора переживает переход;
 *  * на машинах, где прежняя программа ещё стоит, сначала спрашиваем оператора: **заменить
 *    её нативной** или **оставить**. Пока ответа нет — натив не включается: двух источников
 *    оформления на одной машине быть не должно.
 *
 * Решение хранится в папке данных клиента (`valentinki-native.json`) — **не** в `settings.ini`:
 * файл настроек принадлежит прежней программе, и при варианте «оставить» клиент в него не
 * пишет вовсе.
 */

/**
 * Режим неоновой ленты, который клиент накладывает как дефолт владельца:
 * «Автоматически (смена раз в минуту)».
 *
 * Нативный оверлей понимает этот режим наравне с прежней программой (`neon.ts`).
 */
export const VALENTINKI_AUTO_NEON_MODE = 'auto';

/** Файл решения и отметки о дефолтах — в папке данных клиента. */
const VALENTINKI_NATIVE_MARKER = 'valentinki-native.json';

/** Что клиент помнит о переходе на натив. */
export type ValentinkiNativeMarker = {
  /** Решение оператора по прежней программе ('' — не принято). */
  choice: ValentinkiLegacyChoice;
  /** Когда решение принято (ISO). */
  decidedAt: string;
  /** Дефолт владельца уже наложен — второй раз не накладываем. */
  defaultsApplied: boolean;
  /** Когда дефолт наложен (ISO). */
  defaultsAppliedAt: string;
  /** Разовый перевод виджета на три этажа выполнен. */
  widgetVariantApplied?: boolean;
};

/** Пути, которые нужны сервису: где клиент, где его данные, где профиль пользователя. */
export type ValentinkiNativePaths = {
  /** Каталог установки клиента — там стояла прежняя программа. */
  appDir: string;
  /** Папка данных клиента: там маркер решения. */
  userDataDir: string;
  /** `%APPDATA%` профиля — там ярлык автозапуска прежней программы. */
  appDataDir: string;
  /** Рабочий стол — там ярлык прежней программы (если он есть). */
  desktopDir?: string | undefined;
};

/**
 * Окружение сервиса: всё, что трогает машину.
 *
 * По умолчанию — настоящее; тесты подставляют своё, чтобы обе ветки («есть прежняя
 * программа» / «нет») проверялись без электрона, без сети и без реального сноса.
 */
export type ValentinkiNativeEnv = {
  /** Поднять нативный оверлей. */
  startOverlay: () => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Снять нативный оверлей. */
  stopOverlay: () => void;
  /** Состояние нативного оверлея. */
  overlayStatus: () => { running: boolean; visible: boolean; reason: string };
  /** Где прежняя программа сама себя поставила (её запись в реестре) — '' если записи нет. */
  readRegistryInstallDir: () => Promise<string>;
  /** Работает ли прежняя программа. */
  probeProcess: (processName: string) => Promise<{ running: boolean; error?: string }>;
  /** Снести прежнюю программу целиком. */
  removeLegacy: (opts: {
    appDir: string;
    registryDir?: string | undefined;
    appDataDir: string;
    desktopDir?: string | undefined;
    report?: (message: string) => void;
  }) => Promise<{ ok: true; removed: boolean; warning?: string | undefined } | { ok: false; error: string }>;
};

const REAL_ENV: ValentinkiNativeEnv = {
  startOverlay: () => startValentinkiOverlay({ settingsPath: valentinkiSettingsPath() }),
  stopOverlay: stopValentinkiOverlay,
  overlayStatus: valentinkiOverlayStatus,
  readRegistryInstallDir: readValentinkiRegistryInstallDir,
  probeProcess,
  removeLegacy: removeLegacyValentinki,
};

/** Путь файла решения. */
export function valentinkiNativeMarkerPath(userDataDir: string): string {
  return join(userDataDir, VALENTINKI_NATIVE_MARKER);
}

/** Прочитать решение оператора (null — решения ещё не было). */
export function readValentinkiNativeMarker(userDataDir: string): ValentinkiNativeMarker | null {
  try {
    const raw = JSON.parse(readFileSync(valentinkiNativeMarkerPath(userDataDir), 'utf8')) as Partial<
      ValentinkiNativeMarker
    >;
    if (!raw || typeof raw !== 'object') return null;
    const choice = raw.choice === 'replace' || raw.choice === 'keep' ? raw.choice : '';
    return {
      choice,
      decidedAt: typeof raw.decidedAt === 'string' ? raw.decidedAt : '',
      defaultsApplied: raw.defaultsApplied === true,
      defaultsAppliedAt: typeof raw.defaultsAppliedAt === 'string' ? raw.defaultsAppliedAt : '',
      widgetVariantApplied: raw.widgetVariantApplied === true,
    };
  } catch {
    return null;
  }
}

/** Записать решение оператора. */
async function writeValentinkiNativeMarker(
  userDataDir: string,
  marker: ValentinkiNativeMarker,
): Promise<ValentinkiNativeMarker> {
  try {
    await mkdir(userDataDir, { recursive: true });
    await writeFile(valentinkiNativeMarkerPath(userDataDir), JSON.stringify(marker, null, 2), 'utf8');
    return marker;
  } catch {
    return marker;
  }
}

/**
 * Прежняя метка прежнего клиента — оттуда берём «дефолты уже накладывались».
 *
 * Прежний клиент ставил её в папке данных (`Валентинки/installed.json`) — отдельным файлом
 * мы её не заводим: иначе отметка о дефолтах и отметка о решении разъедутся (ADR-0004, п.4).
 */
function legacyDefaultsApplied(userDataDir: string): boolean {
  try {
    const raw = JSON.parse(
      readFileSync(join(userDataDir, VALENTINKI_FOLDER_NAME, 'installed.json'), 'utf8'),
    ) as { defaultsApplied?: unknown };
    return raw?.defaultsApplied === true;
  } catch {
    return false;
  }
}

/**
 * Наложить дефолты владельца — один раз, при первом включении нативного оформления.
 *
 * Ключи, которых в файле **нет**, пишем; ключи, которые в файле **есть**, не трогаем: там
 * либо выбор оператора (выключил — принудительно включать нельзя, заказ владельца
 * 04.12.2026), либо значение самой программы. Файл читается и пишется как latin1 — байт в
 * байт: кодировку файла мы не угадываем, а чужие значения (шрифт, цвета) остаются как были.
 */
async function applyValentinkiDefaultsOnce(
  userDataDir: string,
  marker: ValentinkiNativeMarker,
): Promise<ValentinkiNativeMarker> {
  if (marker.defaultsApplied || legacyDefaultsApplied(userDataDir)) {
    return marker.defaultsApplied ? marker : { ...marker, defaultsApplied: true };
  }
  const path = valentinkiSettingsPath();
  try {
    const current = existsSync(path) ? readFileSync(path).toString('latin1') : '';
    const entries = valentinkiDefaultEntries(current, { neonMode: VALENTINKI_AUTO_NEON_MODE });
    const updated = setValentinkiEntries(current, entries);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(updated, 'latin1'));
  } catch {
    // Дефолты не наложились — это не поломка: оформление всё равно рисуется, а дефолт
    // владельца клиент попробует наложить при следующем запуске.
    return marker;
  }
  return writeValentinkiNativeMarker(userDataDir, {
    ...marker,
    defaultsApplied: true,
    defaultsAppliedAt: new Date().toISOString(),
  });
}

/**
 * Одноразово перевести виджет «Календарь РМЗ» на три этажа (решение владельца
 * 29.12.2026): у кого вид однострочный (или не задан) — записать `variant=2`.
 * Остальные ключи файла программы не трогаем.
 */
async function applyValentinkiWidgetVariantOnce(userDataDir: string): Promise<void> {
  const marker = readValentinkiNativeMarker(userDataDir);
  if (marker?.widgetVariantApplied) return;
  try {
    const path = valentinkiSettingsPath();
    const current = existsSync(path) ? readFileSync(path).toString('latin1') : '';
    const entries = valentinkiWidgetVariantEntries(current);
    if (entries.length > 0) {
      const updated = setValentinkiEntries(current, entries);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, Buffer.from(updated, 'latin1'));
    }
  } catch {
    // Файл недоступен — попробуем в следующий запуск (метку не ставим).
    return;
  }
  await writeValentinkiNativeMarker(userDataDir, {
    ...(marker ?? { choice: '', decidedAt: '', defaultsApplied: false, defaultsAppliedAt: '' }),
    widgetVariantApplied: true,
  });
}

/**
 * Настройки оформления на машине — из файла прежней программы.
 *
 * Клиент своего места настроек не заводит: он читает и пишет файл программы (ADR-0004, п.4).
 */
export function readValentinkiSettings(): ValentinkiSettings {
  return readValentinkiSettingsFile(valentinkiSettingsPath());
}

/**
 * Состояние оформления на машине: нативный оверлей, настройки и судьба прежней программы.
 */
export async function getValentinkiState(
  paths: ValentinkiNativePaths,
  env?: Partial<ValentinkiNativeEnv>,
): Promise<ValentinkiState> {
  const e: ValentinkiNativeEnv = { ...REAL_ENV, ...env };
  const marker = readValentinkiNativeMarker(paths.userDataDir);
  const registryDir = await e.readRegistryInstallDir();
  // Наличие прежней программы — по факту: по её записи в реестре и по файлу менеджера.
  const location = resolveValentinkiInstall({ appDir: paths.appDir, registryDir });
  const legacy = await e.probeProcess(VALENTINKI_PROCESS_NAME);
  const overlay = e.overlayStatus();
  return {
    running: overlay.running,
    visible: overlay.visible,
    reason: overlay.reason,
    settings: readValentinkiSettings(),
    legacyInstalled: location.installed,
    legacyRunning: legacy.running,
    legacyChoice: marker?.choice ?? '',
    unavailable: false,
    unavailableReason: '',
  };
}

/**
 * Подготовить оформление при старте клиента.
 *
 * Порядок решения:
 *
 *  * решение «оставить» — натив не включаем, оформление ведёт прежняя программа;
 *  * решение «заменить» — прежнюю программу сносим (процессы, папки, ярлыки) и включаем
 *    натив;
 *  * решения нет, а прежняя программа на машине есть — **натив не включаем**: ждём ответа
 *    оператора (два источника оформления на одной машине быть не должно);
 *  * решения нет и прежней программы нет — включаем натив сразу.
 */
export async function prepareValentinkiNative(opts: {
  paths: ValentinkiNativePaths;
  env?: Partial<ValentinkiNativeEnv>;
  onProgress?: (progress: ValentinkiProgress) => void;
}): Promise<ValentinkiState> {
  const report = opts.onProgress ?? (() => {});
  const e: ValentinkiNativeEnv = { ...REAL_ENV, ...opts.env };
  const paths = opts.paths;
  const marker = readValentinkiNativeMarker(paths.userDataDir);
  const choice = marker?.choice ?? '';
  const registryDir = await e.readRegistryInstallDir();
  const location = resolveValentinkiInstall({ appDir: paths.appDir, registryDir });

  if (choice === 'keep') {
    // Отдельную программу оставили: натив выключен, а её файл настроек мы не трогаем.
    e.stopOverlay();
    return getValentinkiState(paths, e);
  }

  if (choice === 'replace' && location.installed) {
    // Программа появилась снова (поставили руками) — а оператор уже выбрал «заменить».
    report({ phase: 'removing', message: 'Убираю прежнюю программу оформления…' });
    const removed = await e.removeLegacy({
      appDir: paths.appDir,
      registryDir,
      appDataDir: paths.appDataDir,
      desktopDir: paths.desktopDir,
      report: (message) => report({ phase: 'removing', message }),
    });
    if (!removed.ok) {
      report({ phase: 'error', message: removed.error });
      return getValentinkiState(paths, e);
    }
    // Частичный снос (файлы держал процесс) — натив не поднимаем: пока прежняя программа на
    // машине, двух источников оформления быть не должно.
    const left = findLegacyInstallDirs({ appDir: paths.appDir, registryDir });
    if (left.length > 0) {
      report({
        phase: 'error',
        message: `прежняя программа осталась на месте (${left.join('; ')}) — нативное оформление не запущено`,
      });
      return getValentinkiState(paths, e);
    }
  }

  if (choice === '' && location.installed) {
    // Решения нет — натив не включаем, пока оператор не выберет.
    return getValentinkiState(paths, e);
  }

  report({ phase: 'starting', message: 'Запускаю нативное оформление…' });
  const started = await e.startOverlay();
  if (!started.ok) {
    report({ phase: 'error', message: started.error });
    return getValentinkiState(paths, e);
  }
  await applyValentinkiDefaultsOnce(
    paths.userDataDir,
    marker ?? { choice: '', decidedAt: '', defaultsApplied: false, defaultsAppliedAt: '' },
  );
  await applyValentinkiWidgetVariantOnce(paths.userDataDir);
  report({ phase: 'done', message: 'Оформление запущено.' });
  return getValentinkiState(paths, e);
}

/**
 * Поднять нативное оформление (по явному действию оператора).
 *
 * Отказ — честный и с причиной: при варианте «оставить» оформление ведёт прежняя
 * программа, а без решения мы не знаем, что выбрать, и второй источник оформления
 * поднимать нельзя.
 */
export async function launchValentinkiNative(opts: {
  paths: ValentinkiNativePaths;
  env?: Partial<ValentinkiNativeEnv>;
}): Promise<ValentinkiLaunchResult> {
  const e: ValentinkiNativeEnv = { ...REAL_ENV, ...opts.env };
  const state = await getValentinkiState(opts.paths, e);
  if (state.legacyChoice === 'keep') {
    return {
      ok: false,
      error: 'оформление ведёт отдельная программа «Валентинки» — нативное оформление выключено',
    };
  }
  if (state.legacyChoice === '' && state.legacyInstalled) {
    return {
      ok: false,
      error:
        'на машине стоит отдельная программа «Валентинки» — сначала выберите, заменить её нативным оформлением или оставить',
    };
  }
  const started = await e.startOverlay();
  if (!started.ok) return { ok: false, error: started.error };
  await applyValentinkiWidgetVariantOnce(opts.paths.userDataDir);
  return { ok: true, state: await getValentinkiState(opts.paths, e) };
}

/** Снять нативное оформление. */
export function stopValentinkiNative(env?: Partial<ValentinkiNativeEnv>): { ok: true } {
  const e: ValentinkiNativeEnv = { ...REAL_ENV, ...env };
  e.stopOverlay();
  return { ok: true };
}

/**
 * Решение оператора по прежней программе: **заменить нативной** или **оставить**.
 *
 * При «заменить» снимаются процессы, сносятся папки установки и убираются ярлыки (включая
 * автозапуск); `settings.ini` сохраняется — нативный оверлей читает его дальше.
 *
 * При «оставить» натив остаётся выключенным, а клиент в файл настроек прежней программы
 * не пишет (оформление ведёт она).
 */
export async function chooseValentinkiLegacy(opts: {
  choice: Exclude<ValentinkiLegacyChoice, ''>;
  paths: ValentinkiNativePaths;
  env?: Partial<ValentinkiNativeEnv>;
  onProgress?: (progress: ValentinkiProgress) => void;
}): Promise<ValentinkiLegacyChoiceResult> {
  const report = opts.onProgress ?? (() => {});
  const e: ValentinkiNativeEnv = { ...REAL_ENV, ...opts.env };
  const paths = opts.paths;
  const marker = readValentinkiNativeMarker(paths.userDataDir) ?? {
    choice: '' as ValentinkiLegacyChoice,
    decidedAt: '',
    defaultsApplied: false,
    defaultsAppliedAt: '',
  };
  let removed = false;
  let warning = '';

  if (opts.choice === 'replace') {
    const registryDir = await e.readRegistryInstallDir();
    const location = resolveValentinkiInstall({ appDir: paths.appDir, registryDir });
    if (location.installed) {
      report({ phase: 'removing', message: 'Убираю прежнюю программу оформления…' });
      const res = await e.removeLegacy({
        appDir: paths.appDir,
        registryDir,
        appDataDir: paths.appDataDir,
        desktopDir: paths.desktopDir,
        report: (message) => report({ phase: 'removing', message }),
      });
      if (!res.ok) {
        report({ phase: 'error', message: res.error });
        return { ok: false, error: res.error };
      }
      removed = true;
      if (res.warning) warning = res.warning;
      // Частичный снос — натив не поднимаем: пока прежняя программа на машине, двух
      // источников оформления быть не должно.
      const left = findLegacyInstallDirs({ appDir: paths.appDir, registryDir });
      if (left.length > 0) {
        const error = `прежняя программа осталась на месте (${left.join('; ')}) — закройте её и повторите`;
        report({ phase: 'error', message: error });
        return { ok: false, error };
      }
    }
    const withChoice = await writeValentinkiNativeMarker(paths.userDataDir, {
      ...marker,
      choice: 'replace',
      decidedAt: new Date().toISOString(),
    });
    await applyValentinkiDefaultsOnce(paths.userDataDir, withChoice);
    await applyValentinkiWidgetVariantOnce(paths.userDataDir);
    report({ phase: 'starting', message: 'Запускаю нативное оформление…' });
    const started = await e.startOverlay();
    if (!started.ok) {
      report({ phase: 'error', message: started.error });
      return { ok: false, error: started.error };
    }
    report({ phase: 'done', message: 'Прежняя программа убрана, нативное оформление запущено.' });
  } else {
    e.stopOverlay();
    await writeValentinkiNativeMarker(paths.userDataDir, {
      ...marker,
      choice: 'keep',
      decidedAt: new Date().toISOString(),
    });
    report({ phase: 'done', message: 'Отдельная программа оставлена, нативное оформление выключено.' });
  }

  return {
    ok: true,
    choice: opts.choice,
    state: await getValentinkiState(paths, e),
    removed,
    warning: warning || undefined,
  };
}

/**
 * Переключить настройки оформления из «Матрицы РМЗ».
 *
 * Пишем в файл прежней программы её секциями и её ключами — своего места настроек у
 * клиента нет. При выборе «оставить» не пишем вовсе: оформление ведёт отдельная программа.
 */
export async function writeValentinkiSettings(opts: {
  patch: Partial<ValentinkiSettings>;
  paths: ValentinkiNativePaths;
}): Promise<{ ok: true; settings: ValentinkiSettings } | { ok: false; error: string }> {
  const marker = readValentinkiNativeMarker(opts.paths.userDataDir);
  if (marker?.choice === 'keep') {
    return {
      ok: false,
      error: 'оформление ведёт отдельная программа «Валентинки» — клиент в её настройки не пишет',
    };
  }
  return writeValentinkiSettingsFile(valentinkiSettingsPath(), opts.patch);
}
