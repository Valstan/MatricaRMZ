import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import type {
  ValentinkiEnsureResult,
  ValentinkiLaunchResult,
  ValentinkiOutcome,
  ValentinkiPhase,
  ValentinkiProgress,
  ValentinkiState,
} from '@matricarmz/shared';

import { readClientOpsArchive } from './clientOpsArchive.js';

/**
 * «Валентинки» — отдельная программа агента «Компик» (менеджер + утилиты) на машине оператора.
 *
 * Доставка — ВМЕСТЕ с клиентом (промт КАРМАНА #285): установщик неподписанный, и Касперский
 * забирает неподписанный .exe в момент появления на диске, ещё до того, как для него заведено
 * исключение (M94). Поэтому установщик едет в ресурсах клиента под паролем — тем же приёмом,
 * что помощник по Касперскому — и распаковывается на машине в папку данных клиента (её
 * переживает автообновление, и она уже стоит в списке исключений). Скачивания из интернета
 * на машине парка больше нет: способ доставки один на весь клиент.
 *
 * Настройки украшений живут в `%LOCALAPPDATA%\Валентинки\settings.ini` — их читают сами
 * утилиты и перечитывают раз в секунду. Клиент своего второго места настроек не заводит:
 * пункт в настройках открывает окно менеджера, где галочки каждого украшения. Значений у
 * клиента нет и быть не должно; при переустановке он только стирает этот файл — тогда
 * программа берёт дефолты из своего кода (02.12.2026, запись владельца).
 */

/** Папка установки программы — та же, что и по умолчанию у установщика «Компик». */
export const VALENTINKI_FOLDER_NAME = 'Валентинки';
export const VALENTINKI_EXE_NAME = 'Валентинки.exe';
/** Имя процесса менеджера — без расширения, как его видит `Get-Process`. */
export const VALENTINKI_PROCESS_NAME = 'Валентинки';
/** Ключ тихой установки установщика «Компик» (`Setup.cs`): `--install "<папка>"`. */
export const VALENTINKI_INSTALL_KEY = '--install';
/** Зашитый архив поставки в ресурсах клиента. */
export const VALENTINKI_SUPPLY_ARCHIVE = 'valentinki.zip';
/** Манифест поставки рядом с архивом: версия и ожидаемый sha256 установщика. */
export const VALENTINKI_SUPPLY_MANIFEST = 'valentinki-supply.json';
/** Пароль архива. Не секрет: он напечатан в коде и в памятке, его работа — сделать архив
 *  непрозрачным для сканера (как у `kaspersky-matrica.zip`). */
export const VALENTINKI_SUPPLY_PASSWORD = '111';
/** Установщик внутри архива. */
export const VALENTINKI_SETUP_FILE = 'Valentinki-Setup.exe';
/** Пометка «какую версию мы поставили» — в папке данных клиента. */
const VALENTINKI_INSTALLED_MARKER = 'installed.json';
/** Файл настроек самой программы «Валентинки» — там галочки каждого украшения. */
const VALENTINKI_SETTINGS_FILE = 'settings.ini';
/** Сколько ждём завершения установщика. */
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
/** Сколько ждём появления процесса менеджера после запуска. */
const LAUNCH_VERIFY_TIMEOUT_MS = 20_000;

/**
 * `%LOCALAPPDATA%` — единственное место, где стоит «Валентинки» по умолчанию. Проверка и ключ
 * `--install` обязаны смотреть в ОДНУ и ту же папку: иначе программа встанет в одно место, а
 * проверка будет искать в другом.
 */
export function valentinkiLocalAppData(): string {
  const fromEnv = process.env.LOCALAPPDATA?.trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), 'AppData', 'Local');
}

export function valentinkiInstallDir(): string {
  return join(valentinkiLocalAppData(), 'Programs', VALENTINKI_FOLDER_NAME);
}

export function valentinkiExePath(): string {
  return join(valentinkiInstallDir(), VALENTINKI_EXE_NAME);
}

/**
 * Файл настроек самой программы — тот же путь, что и у неё самой
 * (`%LOCALAPPDATA%\Валентинки\settings.ini`).
 *
 * Клиент его НЕ пишет: своего места настроек у него нет (ADR-0004). Он его только
 * стирает при переустановке — тогда программа берёт дефолты из своего кода.
 */
export function valentinkiSettingsPath(): string {
  return join(valentinkiLocalAppData(), VALENTINKI_FOLDER_NAME, VALENTINKI_SETTINGS_FILE);
}

/** Манифест поставки: версия и ожидаемый хэш установщика. */
export type ValentinkiSupplyManifest = {
  version: string;
  file: string;
  sha256: string;
  size: number;
  source: string;
};

/** Где лежит поставка «Валентинок» на этой машине. */
export type ValentinkiSupply = {
  /** Зашитый архив поставки; пусто — в этой сборке клиента поставки нет. */
  archivePath: string;
  /** Манифест поставки (версия и sha256); пусто — неизвестно. */
  manifestPath: string;
  /** Куда распаковывать установщик: папка данных клиента (её не переписывает автообновление). */
  workDir: string;
  password: string;
};

/**
 * Найти поставку: в собранном клиенте — в ресурсах, в dev-запуске — в `build/valentinki`.
 *
 * Путь до `userData` задаёт вызывающий: сервис не знает про electron и остаётся проверяемым
 * без окна (тесты подставляют свою папку).
 */
export function valentinkiSupply(userDataDir: string): ValentinkiSupply {
  const candidates = [
    process.resourcesPath ? join(process.resourcesPath, VALENTINKI_SUPPLY_ARCHIVE) : '',
    join(process.cwd(), 'build', 'valentinki', VALENTINKI_SUPPLY_ARCHIVE),
    join(process.cwd(), 'electron-app', 'build', 'valentinki', VALENTINKI_SUPPLY_ARCHIVE),
  ].filter((p) => p && !p.startsWith(VALENTINKI_SUPPLY_ARCHIVE));
  const archivePath = candidates.find((p) => existsSync(p)) ?? '';
  const manifestPath = archivePath ? join(dirname(archivePath), VALENTINKI_SUPPLY_MANIFEST) : '';
  return {
    archivePath,
    manifestPath: manifestPath && existsSync(manifestPath) ? manifestPath : '',
    workDir: join(userDataDir, VALENTINKI_FOLDER_NAME),
    password: VALENTINKI_SUPPLY_PASSWORD,
  };
}

function parseManifest(raw: string): ValentinkiSupplyManifest | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ValentinkiSupplyManifest>;
    if (!parsed || typeof parsed.version !== 'string') return null;
    return {
      version: parsed.version,
      file: typeof parsed.file === 'string' ? parsed.file : VALENTINKI_SETUP_FILE,
      sha256: typeof parsed.sha256 === 'string' ? parsed.sha256 : '',
      size: typeof parsed.size === 'string' || typeof parsed.size === 'number' ? Number(parsed.size) : 0,
      source: typeof parsed.source === 'string' ? parsed.source : '',
    };
  } catch {
    return null;
  }
}

/** Версия поставки в этой сборке клиента ('' — неизвестна). */
export function readSupplyVersion(supply: ValentinkiSupply): string {
  if (!supply.manifestPath) return '';
  try {
    return parseManifest(readFileSync(supply.manifestPath, 'utf8'))?.version ?? '';
  } catch {
    return '';
  }
}

/** Какую версию мы поставили на эту машину ('' — ставили не мы, версию не знаем). */
export function readInstalledVersion(workDir: string): string {
  try {
    return parseManifest(readFileSync(join(workDir, VALENTINKI_INSTALLED_MARKER), 'utf8'))?.version ?? '';
  } catch {
    return '';
  }
}

/**
 * Распаковать поставку в папку данных клиента и проверить установщик по sha256 из манифеста.
 *
 * Папка данных клиента выбрана не случайно: её НЕ переписывает автообновление (в отличие от
 * каталога установки) и она уже стоит в списке исключений Касперского (`UserDataDir`).
 */
export async function prepareValentinkiSupply(
  supply: ValentinkiSupply,
): Promise<
  { ok: true; setupPath: string; manifest: ValentinkiSupplyManifest | null } | { ok: false; error: string }
> {
  if (!supply.archivePath) {
    return { ok: false, error: 'поставка «Валентинок» не входит в эту сборку клиента' };
  }
  try {
    const entries = readClientOpsArchive(readFileSync(supply.archivePath), supply.password);
    const setup = entries.find((e) => e.name === VALENTINKI_SETUP_FILE);
    if (!setup) return { ok: false, error: 'в поставке «Валентинок» нет установщика' };
    const manifestEntry = entries.find((e) => e.name === VALENTINKI_SUPPLY_MANIFEST);
    const manifest = manifestEntry ? parseManifest(manifestEntry.data.toString('utf8')) : null;

    if (manifest?.sha256) {
      const got = createHash('sha256').update(setup.data).digest('hex');
      if (got !== manifest.sha256) {
        return { ok: false, error: 'установщик «Валентинок» не совпал с манифестом поставки' };
      }
    }

    await mkdir(supply.workDir, { recursive: true });
    const setupPath = join(supply.workDir, VALENTINKI_SETUP_FILE);
    await writeFile(setupPath, setup.data);
    if (manifestEntry) {
      await writeFile(join(supply.workDir, VALENTINKI_SUPPLY_MANIFEST), manifestEntry.data);
    }
    return { ok: true, setupPath, manifest };
  } catch (e) {
    return { ok: false, error: `не удалось распаковать поставку «Валентинок»: ${String(e)}` };
  }
}

/** Запомнить, какую версию поставили — по ней клиент узнаёт, что пора обновить оформление. */
async function writeInstalledMarker(workDir: string, manifest: ValentinkiSupplyManifest | null): Promise<void> {
  if (!manifest) return;
  try {
    await mkdir(workDir, { recursive: true });
    await writeFile(
      join(workDir, VALENTINKI_INSTALLED_MARKER),
      JSON.stringify({ version: manifest.version, sha256: manifest.sha256, installedAt: new Date().toISOString() }, null, 2),
      'utf8',
    );
  } catch {
    // Пометка — вспомогательная: без неё клиент просто не заметит новую версию.
  }
}

/**
 * Поиск процесса по имени — через PowerShell, имя передаём переменной окружения.
 *
 * Почему так: имя кириллическое, а `tasklist`/`Get-Process` с именем в командной строке зависят
 * от кодовой страницы консоли — на машине парка с CP866 имя превращается в мусор и процесс не
 * находится. Имя в переменной окружения доезжает как есть (Unicode), а на выходе PowerShell
 * отдаёт только PID — чистый ASCII, который одинаково читается везде.
 */
const PS_PROCESS_LOOKUP = [
  '$name = $env:VALENTINKI_PROC_NAME',
  '$p = Get-Process -Name $name -ErrorAction SilentlyContinue',
  "if ($p) { $p | ForEach-Object { $_.Id } } else { 'NONE' }",
].join('; ');

export type ProcessProbe = { running: boolean; /** Не удалось спросить — значит, «не запущена» знать нельзя. */ error?: string };

export async function probeProcess(processName: string): Promise<ProcessProbe> {
  if (process.platform !== 'win32') return { running: false };
  return new Promise((resolve) => {
    try {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', PS_PROCESS_LOOKUP],
        {
          env: { ...process.env, VALENTINKI_PROC_NAME: processName },
          // Окно PowerShell оператору не нужно — только ответ.
          windowsHide: true,
          timeout: 20_000,
          maxBuffer: 1024 * 1024,
        },
        (err, stdout) => {
          if (err) {
            resolve({ running: false, error: 'не удалось проверить, запущена ли программа' });
            return;
          }
          const out = String(stdout).trim();
          resolve({ running: out.length > 0 && out !== 'NONE' });
        },
      );
    } catch {
      resolve({ running: false, error: 'не удалось проверить, запущена ли программа' });
    }
  });
}

/** Ждать появления процесса. Короткий цикл: менеджер поднимается за доли секунды. */
async function waitForProcess(
  probe: (processName: string) => Promise<ProcessProbe>,
  processName: string,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await probe(processName);
    if (res.running) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * Остановка работающего менеджера «Валентинок».
 *
 * Зачем: работающий менеджер держит в памяти СТАРЫЕ настройки и СТАРЫЙ exe. Переустановка
 * без остановки обернулась бы двумя бедами: установщик не смог бы переписать занятый файл,
 * а менеджер записал бы прежние настройки обратно поверх только что стёртых.
 *
 * Имя процесса кириллическое — как и в пробе, передаём его переменной окружения.
 */
const PS_PROCESS_STOP = [
  '$name = $env:VALENTINKI_PROC_NAME',
  'Get-Process -Name $name -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue',
].join('; ');

export async function stopValentinki(processName: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (process.platform !== 'win32') return { ok: true };
  return new Promise((resolve) => {
    try {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', PS_PROCESS_STOP],
        {
          env: { ...process.env, VALENTINKI_PROC_NAME: processName },
          windowsHide: true,
          timeout: 20_000,
          maxBuffer: 1024 * 1024,
        },
        (err) => {
          // Процесса нет — это не ошибка: останавливать было некого.
          if (err) {
            resolve({ ok: false, error: 'не удалось остановить программу «Валентинки»' });
            return;
          }
          resolve({ ok: true });
        },
      );
    } catch {
      resolve({ ok: false, error: 'не удалось остановить программу «Валентинки»' });
    }
  });
}

/**
 * Стереть настройки «Валентинок» — чтобы применились дефолты новой сборки.
 *
 * Настройки живут в профиле пользователя, а программа переживает обновление: без сброса
 * старая сборка оставила бы после себя старые значения, и новая программа подхватила бы
 * их вместо своих дефолтов. Стирание файла возвращает машину к состоянию «как после
 * установки»: программа читает значения из своего кода.
 *
 * Клиент настройки не пишет — только стирает: своих значений у него нет и быть не должно
 * (ADR-0004, п.4). Поэтому и «дефолты» живут в программе, а не здесь.
 */
export async function resetValentinkiSettings(): Promise<
  { ok: true; removed: boolean } | { ok: false; error: string }
> {
  const path = valentinkiSettingsPath();
  try {
    if (!existsSync(path)) return { ok: true, removed: false };
    await unlink(path);
    return { ok: true, removed: true };
  } catch (e) {
    return { ok: false, error: `не удалось сбросить настройки «Валентинок»: ${String(e)}` };
  }
}

/**
 * Тихая установка: `Valentinki-Setup.exe --install "<папка>"`, ждём завершения.
 *
 * Окно установщика оператору не показывается — установка идёт тихо, как и заказано.
 * Таймаут большой: установщик может копировать файлы на медленном диске.
 */
export async function runSilentInstall(
  installerPath: string,
  installDir: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(installerPath, [VALENTINKI_INSTALL_KEY, installDir], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch (e) {
      resolve({ ok: false, error: `не удалось запустить установщик: ${String(e)}` });
      return;
    }
    let settled = false;
    const finish = (result: { ok: true } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      // Установщика не убиваем: он может быть в середине копирования файлов, а убитый
      // установщик оставляет после себя битую папку. Оператор увидит текст и доделает руками.
      finish({ ok: false, error: 'установщик не закончил работу за 10 минут — возможно, он ждёт подтверждения' });
    }, INSTALL_TIMEOUT_MS);
    child.on('error', (e) => finish({ ok: false, error: `не удалось запустить установщик: ${String(e)}` }));
    child.on('exit', (code) => {
      if (code === 0) finish({ ok: true });
      else finish({ ok: false, error: `установщик закончил с кодом ${code ?? 'нет'}` });
    });
  });
}

/**
 * Запуск менеджера «Валентинок».
 *
 * ⚠️ БЕЗ `windowsHide` и БЕЗ `detached` — грабля M214: с этими флагами у процесса нет консоли,
 * и графическое окно не появляется (проверено на живом клиенте 19.11.2026). Программа «Валентинки»
 * — оконное приложение со значком в трее, и оператор должен получить живое окно.
 *
 * Повторный запуск — не «вторая копия»: менеджер один, и второй экземпляр только ПОКАЗЫВАЕТ
 * окно уже запущенного (так устроен сам «Компик»). На этом держится пункт «Валентинки» в
 * настройках клиента: окно настроек виджетов открывается даже когда программа давно в трее.
 */
export async function startValentinki(exePath: string): Promise<{ ok: true } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(exePath, [], { stdio: 'ignore', cwd: dirname(exePath) });
    } catch (e) {
      resolve({ ok: false, error: `не удалось запустить программу: ${String(e)}` });
      return;
    }
    let settled = false;
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: `не удалось запустить программу: ${String(e)}` });
    });
    child.unref();
    if (!settled) {
      settled = true;
      resolve({ ok: true });
    }
  });
}

export type { ValentinkiEnsureResult, ValentinkiLaunchResult, ValentinkiOutcome, ValentinkiPhase, ValentinkiProgress, ValentinkiState };

/**
 * Окружение, через которое сервис говорит с машиной. По умолчанию — настоящее; тесты подставляют
 * своё, чтобы обе ветки («есть»/«нет») проверялись без сети и без установки по-настоящему.
 */
export type ValentinkiEnv = {
  probeProcess: (processName: string) => Promise<ProcessProbe>;
  prepare: (
    supply: ValentinkiSupply,
  ) => Promise<
    { ok: true; setupPath: string; manifest: ValentinkiSupplyManifest | null } | { ok: false; error: string }
  >;
  install: (setupPath: string, installDir: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  start: (exePath: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Остановить работающий менеджер — иначе он держит старые файлы и старые настройки. */
  stop: (processName: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Стереть настройки программы: применится дефолт новой сборки. */
  resetSettings: () => Promise<{ ok: true; removed: boolean } | { ok: false; error: string }>;
};

const REAL_ENV: ValentinkiEnv = {
  probeProcess: probeProcess,
  prepare: prepareValentinkiSupply,
  install: runSilentInstall,
  start: startValentinki,
  stop: stopValentinki,
  resetSettings: resetValentinkiSettings,
};

export async function getValentinkiState(opts: {
  env?: Partial<ValentinkiEnv>;
  supply: ValentinkiSupply;
}): Promise<ValentinkiState> {
  const env: ValentinkiEnv = { ...REAL_ENV, ...opts.env };
  const exePath = valentinkiExePath();
  const probe = await env.probeProcess(VALENTINKI_PROCESS_NAME);
  return {
    installed: existsSync(exePath),
    running: probe.running,
    exePath,
    installDir: valentinkiInstallDir(),
    supplyAvailable: Boolean(opts.supply.archivePath),
    supplyVersion: readSupplyVersion(opts.supply),
    installedVersion: readInstalledVersion(opts.supply.workDir),
    // На десктопе оформление доступно всегда; «недоступно» — честный ответ планшета,
    // где украшать нечего (там канала нет, и мост отвечает отказом).
    unavailable: false,
    unavailableReason: '',
  };
}

/**
 * Переустановка «Валентинок» под новую поставку: остановить → поставить → стереть
 * настройки → запустить заново.
 *
 * Порядок важен, и каждое звено отвечает за своё:
 *  * **распаковка поставки** — она ничего не трогает на машине, и если поставки в сборке
 *    нет, до остановки программы дело не доходит (нечего останавливать из-за пустоты);
 *  * **остановка** — работающий менеджер держит старый exe (его нельзя переписать) и
 *    старые настройки в памяти (он записал бы их обратно поверх стёртых);
 *  * **установка** — файлы новой сборки на месте;
 *  * **стирание настроек** — новая сборка принесла новые дефолты, а старый файл в
 *    профиле перебил бы их (программа переживает обновление, настройки — в профиле);
 *  * **запуск** — программа читает дефолты из своего кода.
 *
 * Положение виджета (`clock-position.txt`) при этом не трогаем: это не настройка, а
 * место, куда оператор поставил часы; сбрасывать его — значит ломать удобство.
 */
export async function reinstallValentinki(opts: {
  env: ValentinkiEnv;
  supply: ValentinkiSupply;
  state: ValentinkiState;
  report: (p: ValentinkiProgress) => void;
}): Promise<{ ok: true } | { ok: false; error: string; phase: ValentinkiPhase }> {
  const { env, supply, state, report } = opts;

  report({ phase: 'preparing', message: 'Распаковываю поставку «Валентинок»…' });
  const prepared = await env.prepare(supply);
  if (!prepared.ok) return { ok: false, error: prepared.error, phase: 'preparing' };

  report({ phase: 'installing', message: 'Переустанавливаю праздничное оформление…' });
  const stopped = await env.stop(VALENTINKI_PROCESS_NAME);
  if (!stopped.ok) return { ok: false, error: stopped.error, phase: 'installing' };

  report({ phase: 'installing', message: 'Устанавливаю программу…' });
  const installed = await env.install(prepared.setupPath, state.installDir);
  if (!installed.ok) return { ok: false, error: installed.error, phase: 'installing' };

  // Установщик отчитался «готово», а программы на месте нет — так бывает, когда установщик
  // принял ключ, но ничего не положил. Ловим это здесь, а не словами «запущено».
  if (!existsSync(state.exePath)) {
    return { ok: false, error: 'установщик отработал, но программа не появилась', phase: 'installing' };
  }

  report({ phase: 'installing', message: 'Сбрасываю настройки оформления…' });
  const reset = await env.resetSettings();
  if (!reset.ok) return { ok: false, error: reset.error, phase: 'installing' };

  await writeInstalledMarker(supply.workDir, prepared.manifest);

  report({ phase: 'launching', message: 'Запускаю программу…' });
  const started = await env.start(state.exePath);
  if (!started.ok) return { ok: false, error: started.error, phase: 'launching' };
  return { ok: true };
}

/**
 * Полный сценарий нажатия: проверить → поставить из поставки клиента (если нет) → открыть окно.
 *
 * Ни одного вопроса оператору: программа ставится в профиль пользователя и поднимается сама.
 * Всё, что происходит, отдаётся в `onProgress`, чтобы в окне было видно «проверяю… / ставлю…».
 */
export async function launchValentinki(opts: {
  env?: Partial<ValentinkiEnv>;
  supply: ValentinkiSupply;
  onProgress?: (p: ValentinkiProgress) => void;
}): Promise<ValentinkiLaunchResult> {
  const env: ValentinkiEnv = { ...REAL_ENV, ...opts.env };
  const report = opts.onProgress ?? (() => {});
  const fail = (error: string, phase: ValentinkiPhase = 'error'): ValentinkiLaunchResult => {
    report({ phase, message: error });
    return { ok: false, error, phase };
  };

  report({ phase: 'checking', message: 'Проверяю, установлена ли программа…' });
  const state = await getValentinkiState({ env, supply: opts.supply });

  let installedNow = false;
  const wasRunning = state.running;
  const exePath = state.exePath;

  if (!state.installed) {
    const reinstalled = await reinstallValentinki({ env, supply: opts.supply, state, report });
    if (!reinstalled.ok) return fail(reinstalled.error, reinstalled.phase);
    installedNow = true;
  }

  report({ phase: 'launching', message: 'Открываю окно «Валентинок»…' });
  const started = await env.start(exePath);
  if (!started.ok) return fail(started.error, 'launching');

  // Обещание «программа запущена» проверяем по факту появления процесса, а не по факту
  // успешного `spawn` — правило из грабли M214.
  const running = await waitForProcess(env.probeProcess, VALENTINKI_PROCESS_NAME, LAUNCH_VERIFY_TIMEOUT_MS);
  if (!running) {
    return fail('программа не запустилась: процесс не появился');
  }

  const finalState: ValentinkiState = {
    ...state,
    installed: true,
    running: true,
    installedVersion: state.installedVersion || readInstalledVersion(opts.supply.workDir),
  };
  report({ phase: 'done', message: 'Программа запущена.' });
  return { ok: true, outcome: installedNow ? 'installed-and-launched' : wasRunning ? 'already-running' : 'launched', state: finalState };
}

/**
 * Постановка при старте клиента: на чистой машине оформление должно быть уже готово.
 *
 * Три исхода честно разведены:
 *  * поставки в сборке нет (сборка для разработки) — молча выходим, мимо;
 *  * программа уже стоит и наша — ничего не делаем (и не трогаем чужую установку: поставка
 *    «Валентинок» может быть старше, чем та, что поставил оператор руками);
 *  * версия нашей поставки новее установленной — переустанавливаем: файлы новые И настройки
 *    в профиле стираются, чтобы применились дефолты новой сборки (02.12.2026, запись
 *    владельца: «установка Матрицы переустанавливает Валентинки с новыми настройками»).
 *
 * При неудаче возвращаем текст ошибки: клиент говорит об этом прямо, а не молчит.
 */
export async function ensureValentinkiInstalled(opts: {
  env?: Partial<ValentinkiEnv>;
  supply: ValentinkiSupply;
  onProgress?: (p: ValentinkiProgress) => void;
}): Promise<ValentinkiEnsureResult> {
  const env: ValentinkiEnv = { ...REAL_ENV, ...opts.env };
  const report = opts.onProgress ?? (() => {});
  if (!opts.supply.archivePath) return { ok: true, action: 'no-supply' };

  report({ phase: 'checking', message: 'Проверяю праздничное оформление…' });
  const state = await getValentinkiState({ env, supply: opts.supply });

  if (!state.installed) {
    const reinstalled = await reinstallValentinki({ env, supply: opts.supply, state, report });
    if (!reinstalled.ok) return { ok: false, error: reinstalled.error, action: 'failed' };
    report({ phase: 'done', message: 'Праздничное оформление установлено.' });
    return { ok: true, action: 'installed' };
  }

  const supplyVersion = state.supplyVersion;
  const installedVersion = state.installedVersion;
  if (!supplyVersion || !installedVersion || supplyVersion === installedVersion) {
    // Версия та же — настройки оператора не трогаем: программу не переустанавливаем.
    return { ok: true, action: 'already-installed' };
  }

  const reinstalled = await reinstallValentinki({ env, supply: opts.supply, state, report });
  if (!reinstalled.ok) return { ok: false, error: reinstalled.error, action: 'failed' };
  report({ phase: 'done', message: 'Праздничное оформление обновлено.' });
  return { ok: true, action: 'updated' };
}
