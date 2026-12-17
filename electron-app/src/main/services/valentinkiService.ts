import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import type {
  ValentinkiEnsureResult,
  ValentinkiInstallResult,
  ValentinkiLaunchResult,
  ValentinkiOutcome,
  ValentinkiPhase,
  ValentinkiProgress,
  ValentinkiReleaseCheckResult,
  ValentinkiReleaseInfo,
  ValentinkiState,
} from '@matricarmz/shared';

import releaseMeta from '../../../scripts/valentinki-release-meta.json';

import { readClientOpsArchive } from './clientOpsArchive.js';
import {
  readValentinkiSettingsFile,
  setValentinkiEntries,
  valentinkiDefaultEntries,
  writeValentinkiSettingsFile,
  type ValentinkiSettings,
} from './valentinkiSettings.js';
import {
  downloadValentinkiInstaller,
  fetchValentinkiReleaseManifest,
  isNewerValentinkiVersion,
  type FetchLike,
  type ValentinkiReleaseManifest,
  type ValentinkiReleaseStatus,
} from './valentinkiRelease.js';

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
 * ГДЕ ЖИВЁТ ПРОГРАММА (заказ владельца 07.12.2026): **в каталоге установки самой «Матрицы
 * РМЗ»** — `%LOCALAPPDATA%\Programs\MatricaRMZ\Валентинки`. Причина названа прямо: при
 * установке в другой каталог Касперский её блокирует. Там, где живёт сама программа, лежит
 * и весь её исполняемый контур, и этот каталог уже стоит в плане исключений антивируса
 * (`Get-ExclusionPlan`: `AppDir`) — то есть причина блокировки устраняется **положением
 * файла**, а не отключением или настройкой защиты. Прежний путь (`%LOCALAPPDATA%\Programs\
 * Валентинки`) снимаем при переезде, чтобы на парке не осталось двух копий.
 *
 * Настройки украшений живут в `%LOCALAPPDATA%\Валентинки\settings.ini` — их читают сами
 * утилиты и перечитывают раз в секунду. Клиент своего второго места настроек не заводит:
 * пункт в настройках открывает окно менеджера, где галочки каждого украшения.
 *
 * Что клиент делает с этим файлом:
 *  * **не стирает** — выбор оператора переживает выкатку (стирание ломало его потерями);
 *  * **накладывает свой набор ключей один раз** — при первой постановке (метка
 *    `defaultsApplied`): режим неоновой ленты «Автоматически (смена раз минуту)» и состав
 *    по умолчанию из заказа владельца 07.12.2026 — «Календарь РМЗ», неоновые нитки по краям
 *    экрана и случайные фейерверки раз в полчаса;
 *  * **не включает выключенное повторно** — после первого раза выбор оператора не трогаем,
 *    пока он сам не переключит тумблер в настройках «Матрицы РМЗ»;
 *  * пишет в **файл самой программы**, её секцией и её ключом; своего места настроек
 *    у клиента по-прежнему нет.
 *
 * РЕЛИЗЫ «ВАЛЕНТИНОК» (заказ владельца 07.12.2026): при выходе релиза «Матрицы РМЗ» клиент
 * проверяет опубликованные релизы «Валентинок» и, если вышел новый, **забирает его и
 * внедряет сам** — без отдельного действия оператора. Проверка — по манифесту релизов, забор
 * установщика — по sha256, и **в каталог установки «Матрицы РМЗ»** (см. `valentinkiRelease.ts`).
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
 * Режим неоновой ленты, который клиент накладывает как дефолт владельца:
 * «Автоматически (смена раз в минуту)».
 *
 * Значение — **имя режима в `settings.ini`**, а не подпись в окне: программа читает и
 * пишет именно его (`FestiveModes.AutoName = "auto"` у соседа). В опубликованной сборке
 * 1.8.0 такого режима ещё нет — программа такой ключ не знает и молча заменяет его
 * дефолтом («Волны»). Поэтому клиент **проверяет установленную сборку** и говорит
 * оператору прямо, если режим этой сборке незнаком (см. `supportsValentinkiAutoNeon`).
 */
export const VALENTINKI_AUTO_NEON_MODE = 'auto';
/** Секция файла настроек, где живёт режим неоновой ленты. */
const VALENTINKI_FESTIVE_SECTION = '[festive]';
/** Ключ режима неоновой ленты в секции `[festive]`. */
const VALENTINKI_NEONMODE_KEY = 'neonmode';
/**
 * Признак в бинаре утилиты: сборка знает режим «Автоматически (смена раз в минуту)».
 *
 * Строка лежит в .NET-куче программы как UTF-16 — ищем её прямо в файле утилиты.
 * Зачем: номер чужого релиза у нас не свой, а «знает / не знает» — вопрос к машине.
 *
 * Сама строка — в общем файле `electron-app/scripts/valentinki-release-meta.json`: раньше она
 * была написана в двух местах (здесь и в `check-valentinki-supply.mjs`), и проверка поставки
 * искала в бинаре не тот текст, о котором говорил клиент.
 */
const VALENTINKI_AUTO_NEON_MARKER = releaseMeta.autoNeonMarker;
/** Утилита, в которой живёт список режимов неоновой ленты. */
const VALENTINKI_FESTIVE_EXE_NAME = 'FestiveBorder.exe';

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

/**
 * Каталог установки «Матрицы РМЗ» — туда селяются «Валентинки».
 *
 * В собранной программе — папка, где лежит сам клиент (`dirname(app.getPath('exe'))`).
 * В запуске для разработки — стандартный каталог установки
 * (`%LOCALAPPDATA%\Programs\MatricaRMZ`): папку репозитория под установку не используем.
 */
export function matricarmzInstallDir(opts: {
  packagedExePath?: string | undefined;
  localAppData?: string | undefined;
}): string {
  if (opts.packagedExePath) return dirname(opts.packagedExePath);
  return join(opts.localAppData ?? valentinkiLocalAppData(), 'Programs', 'MatricaRMZ');
}

/**
 * Папка установки «Валентинок» — **внутри каталога установки «Матрицы РМЗ»**.
 *
 * Заказ владельца 07.12.2026: «устанавливались и обновления Валентинки, тоже в тот же
 * каталог, где и сама программа, иначе Касперский ее блокирует».
 *
 * Подкаталог, а не корень каталога установки: там лежат файлы самой программы («Матрица РМЗ»),
 * и сваливать туда десяток чужих неподписанных `.exe` — значит рисковать именами файлов и
 * содержимым каталога, который переписывает автообновление.
 */
export function valentinkiInstallDir(appDir: string): string {
  return join(appDir, VALENTINKI_FOLDER_NAME);
}

/**
 * Прежний путь установки — до 07.12.2026 программа стояла рядом с клиентом, а не в нём.
 *
 * Снимается при переезде: иначе на парке остаются две копии (одна — под антивирусом, одна
 * в теле клиента), и оператор не понимает, какая из них работает.
 */
export function valentinkiLegacyInstallDir(): string {
  return join(valentinkiLocalAppData(), 'Programs', VALENTINKI_FOLDER_NAME);
}

export function valentinkiExePath(appDir: string): string {
  return join(valentinkiInstallDir(appDir), VALENTINKI_EXE_NAME);
}

/**
 * Ключ реестра, который пишет **сама программа «Валентинки»** (её установщик `Setup.cs`):
 * `HKCU\Software\Валентинки\InstallDir` — путь, куда она поставила себя.
 *
 * Зачем он нам: это единственная запись о месте установки, которую ведёт не клиент, а сама
 * программа. По ней мы узнаём, где «Валентинки» стоят **по факту**, — а не выводим это из
 * «каталога установки клиента» (тот путь переписывает автообновление клиента, и после него
 * папки программы может не быть вовсе — живой факт 15.12.2026: реестр указывал на
 * `%LOCALAPPDATA%\Programs\MatricaRMZ\Валентинки`, а папки там уже не было).
 */
export const VALENTINKI_REGISTRY_KEY = 'HKCU\\Software\\Валентинки';
export const VALENTINKI_REGISTRY_VALUE = 'InstallDir';

/**
 * Прочитать путь установки из реестра программы (пусто — записи нет).
 *
 * Ключ кириллический, поэтому в командную строку он не идёт: передаём его переменной
 * окружения — так имя доезжает как есть (Unicode), а в ответе остаётся чистый путь (ASCII),
 * который читается одинаково везде (та же приёмка, что с именем процесса).
 */
const PS_REGISTRY_INSTALL_DIR = [
  '$key = $env:VALENTINKI_REG_KEY',
  '$name = $env:VALENTINKI_REG_VALUE',
  '$p = Get-ItemProperty -Path $key -Name $name -ErrorAction SilentlyContinue',
  'if ($p) { $p.PSObject.Properties[$name].Value }',
].join('; ');

export async function readValentinkiRegistryInstallDir(): Promise<string> {
  if (process.platform !== 'win32') return '';
  return new Promise((resolve) => {
    try {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', PS_REGISTRY_INSTALL_DIR],
        {
          env: {
            ...process.env,
            VALENTINKI_REG_KEY: VALENTINKI_REGISTRY_KEY,
            VALENTINKI_REG_VALUE: VALENTINKI_REGISTRY_VALUE,
          },
          windowsHide: true,
          timeout: 20_000,
          maxBuffer: 1024 * 1024,
        },
        (err, stdout) => {
          // Записи нет — это не поломка: программа просто ещё не ставилась (или её снесли).
          if (err) {
            resolve('');
            return;
          }
          resolve(String(stdout).trim());
        },
      );
    } catch {
      resolve('');
    }
  });
}

/** Где программа «Валентинки» стоит на этой машине — и откуда мы это узнали. */
export type ValentinkiInstallLocation = {
  /** Стоит ли программа (факт: менеджер лежит на диске). */
  installed: boolean;
  /** Каталог установки по факту ('' — программы на машине нет). */
  dir: string;
  /** Путь к менеджеру по факту ('' — программы на машине нет). */
  exePath: string;
  /** Откуда взялся путь: запись программы в реестре, каталог клиента, прежний каталог, нигде. */
  source: 'registry' | 'app-dir' | 'legacy' | 'none';
};

/**
 * Найти установленную «Валентинки» **по факту** — по тому, что реально лежит на диске.
 *
 * Порядок проверки:
 *  1. **запись самой программы в реестре** (`HKCU\Software\Валентинки\InstallDir`) — так
 *     программа говорит, где стоит;
 *  2. каталог установки клиента (`%LOCALAPPDATA%\Programs\MatricaRMZ\Валентинки`) — куда
 *     ставим по заказу владельца 07.12.2026;
 *  3. прежний каталог (рядом с клиентом) — программа могла остаться там со старой раскладки.
 *
 * Проверяется не «есть ли установщик в поставке», а **есть ли сам менеджер** (`Валентинки.exe`).
 * Это и есть разница между прежним поведением и этим: раньше клиент судил о программе по
 * файлу установщика, а тот живёт в папке данных клиента и к наличию программы отношения
 * не имеет.
 */
export function resolveValentinkiInstall(opts: {
  /** Каталог установки клиента — туда «Валентинки» ставятся. */
  appDir: string;
  /** Путь из реестра программы (пусто — записи нет). */
  registryDir?: string | undefined;
  /** Проверка файла (в тестах — подставная). */
  exists?: ((filePath: string) => boolean) | undefined;
}): ValentinkiInstallLocation {
  const exists = opts.exists ?? existsSync;
  const candidates: Array<{ dir: string; source: 'registry' | 'app-dir' | 'legacy' }> = [];
  const registryDir = (opts.registryDir ?? '').trim();
  if (registryDir) candidates.push({ dir: registryDir, source: 'registry' });
  candidates.push({ dir: valentinkiInstallDir(opts.appDir), source: 'app-dir' });
  candidates.push({ dir: valentinkiLegacyInstallDir(), source: 'legacy' });

  for (const candidate of candidates) {
    const exePath = join(candidate.dir, VALENTINKI_EXE_NAME);
    if (exists(exePath)) {
      return { installed: true, dir: candidate.dir, exePath, source: candidate.source };
    }
  }
  return { installed: false, dir: '', exePath: '', source: 'none' };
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

/**
 * Метка установки: какую версию поставили и накладывали ли дефолты владельца.
 *
 * Живёт в папке данных клиента (её не переписывает автообновление) и **одна**: отдельного
 * файла «дефолты применены» не заводим — иначе метка о применении дефолтов и метка о
 * версии разъедутся (ADR-0004, п.4).
 */
export type ValentinkiInstalledMarker = {
  version: string;
  sha256: string;
  installedAt: string;
  /** Дефолт владельца уже наложен — второй раз не накладываем. */
  defaultsApplied: boolean;
  defaultsAppliedAt: string;
};

/** Какую версию мы поставили на эту машину ('' — ставили не мы, версию не знаем). */
export function readInstalledVersion(workDir: string): string {
  return readInstalledMarker(workDir)?.version ?? '';
}

/** Прочитать метку установки целиком (null — метки нет: ставили не мы). */
export function readInstalledMarker(workDir: string): ValentinkiInstalledMarker | null {
  try {
    const raw = JSON.parse(readFileSync(join(workDir, VALENTINKI_INSTALLED_MARKER), 'utf8')) as Partial<ValentinkiInstalledMarker>;
    if (!raw || typeof raw.version !== 'string' || !raw.version) return null;
    return {
      version: raw.version,
      sha256: typeof raw.sha256 === 'string' ? raw.sha256 : '',
      installedAt: typeof raw.installedAt === 'string' ? raw.installedAt : '',
      defaultsApplied: raw.defaultsApplied === true,
      defaultsAppliedAt: typeof raw.defaultsAppliedAt === 'string' ? raw.defaultsAppliedAt : '',
    };
  } catch {
    return null;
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
    // Файл мог исчезнуть сразу после записи: неподписанный .exe антивирус забирает на лету
    // (живой факт 15.12.2026 — Defender снял установщик, а клиент сказал «spawn UNKNOWN»).
    // Тогда правда — «файла нет», и путь надо назвать.
    if (!existsSync(setupPath)) {
      return {
        ok: false,
        error:
          `установщик «Валентинок» не сохранился: ${setupPath}. ` +
          'Его снял антивирус при записи (файл неподписанный) — добавьте папку данных клиента в исключения.',
      };
    }
    if (manifestEntry) {
      await writeFile(join(supply.workDir, VALENTINKI_SUPPLY_MANIFEST), manifestEntry.data);
    }
    return { ok: true, setupPath, manifest };
  } catch (e) {
    return { ok: false, error: `не удалось распаковать поставку «Валентинок»: ${String(e)}` };
  }
}

/**
 * Запомнить, какую версию поставили — по ней клиент узнаёт, что пора обновить оформление.
 *
 * Заодно помнит, **накладывались ли дефолты владельца**: отметка переживает обновление
 * программы, поэтому дефолт не накладывается второй раз (выбор оператора не перебивается).
 *
 * Возвращает признак «записали». Метка — вспомогательная, и ошибку её записи глотать нельзя:
 * без метки клиент считает установку «не нашей» и переустанавливает программу **при каждом
 * запуске** — а это уже не «оформилось», а «переустанавливается само по себе».
 */
async function writeInstalledMarker(
  workDir: string,
  manifest: ValentinkiSupplyManifest | null,
  defaultsApplied: boolean,
  fallbackVersion = '',
): Promise<boolean> {
  // Версию знаем и без манифеста (по самой поставке в клиенте): без метки клиент считал бы
  // установку «не нашей» и переустанавливал бы программу при каждом запуске.
  const version = manifest?.version || fallbackVersion;
  if (!version) return false;
  try {
    await mkdir(workDir, { recursive: true });
    const previous = readInstalledMarker(workDir);
    const alreadyApplied = previous?.defaultsApplied === true;
    const marker: ValentinkiInstalledMarker = {
      version,
      sha256: manifest?.sha256 ?? '',
      installedAt: new Date().toISOString(),
      defaultsApplied: alreadyApplied || defaultsApplied,
      defaultsAppliedAt: alreadyApplied
        ? previous?.defaultsAppliedAt ?? ''
        : defaultsApplied
          ? new Date().toISOString()
          : '',
    };
    await writeFile(join(workDir, VALENTINKI_INSTALLED_MARKER), JSON.stringify(marker, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Поиск процесса по имени — через PowerShell, имя передаём переменной окружения.
 *
 * Почему так: имя кириллическое, а `tasklist`/`Get-Process` с именем в командной строке зависят
 * от кодовой страницы консоли — на машине парка с CP866 имя превращается в мусор и процесс не
 * находится. Имя в переменной окружения доезжает как есть (Unicode), а на выходе PowerShell
 * отдаёт только PID — чистый ASCII, который одинаково читается везде.
 *
 * ⚠️ Команда заканчивается `exit 0` — и это не украшение, а необходимость (грабля, пойманная
 * на живой машине 07.12.2026): PowerShell возвращает код 1, когда в конвейере отработал
 * `Stop-Process` (убитый процесс даёт ненулевой код) или когда `Get-Process` не нашёл
 * ничего, хотя `-ErrorAction SilentlyContinue` сообщение и подавил. Клиент читает код как
 * «команда провалилась» — и объявлял неудачей снятие, которое на самом деле прошло успешно.
 * С `exit 0` код означает одно: «PowerShell отработал». А правда ли снятие — покажет
 * следующий шаг: снос папки установки не пройдёт, если файлы заняты.
 */
const PS_PROCESS_LOOKUP = [
  '$name = $env:VALENTINKI_PROC_NAME',
  '$p = Get-Process -Name $name -ErrorAction SilentlyContinue',
  "if ($p) { $p | ForEach-Object { $_.Id } } else { 'NONE' }",
  'exit 0',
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
 *
 * ⚠️ `exit 0` в конце — обязателен (грабля, пойманная на живой машине 07.12.2026): после
 * `Stop-Process` PowerShell возвращает код 1 (убитый процесс — ненулевой код конвейера),
 * и клиент объявлял неудачей снятие, которое на самом деле прошло успешно: переустановка
 * «новой вместо старой» на парке была невозможна. PID собираем списком и снимаем пачкой,
 * а код выхода означает только «PowerShell отработал» — правду покажет снос папки: занятые
 * файлы он не снесёт.
 */
const PS_PROCESS_STOP = [
  '$name = $env:VALENTINKI_PROC_NAME',
  '$ids = @(Get-Process -Name $name -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)',
  'if ($ids.Count -gt 0) { Stop-Process -Id $ids -Force -ErrorAction SilentlyContinue }',
  'exit 0',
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
 * Снять ВСЕ процессы, запущенные из папки установки «Валентинок».
 *
 * Зачем по пути, а не по списку имён: список утилит принадлежит соседней программе
 * («Компик» снимает девять процессов, `Setup.cs:221-234`), а список в нашем NSIS уже
 * разошёлся с ним (`Fireworks.exe` там отсутствовал). Свой список здесь — значит ещё одно
 * место, которое разъедется. По пути запуска снимается всё: и нынешние утилиты, и любые
 * будущие.
 *
 * Имя папки кириллическое — как и в пробах, передаём его переменной окружения.
 *
 * ⚠️ Строки склеиваются **точкой с запятой**, а не пробелом (как в двух других командах
 * выше). Пробелом получается `$dir = $env:VALENTINKI_INSTALL_DIR Get-CimInstance …`, и
 * PowerShell считает `Get-CimInstance` продолжением присваивания: команда падает с
 * «UnexpectedToken», код возврата 1 — и снятие процессов не работает ВООБЩЕ. Дефект был
 * незаметен, пока снятие не понадобилось на живой машине (07.12.2026): переустановка
 * «новой вместо старой» упиралась в «не удалось снять утилиты «Валентинок»».
 *
 * И `exit 0` в конце — обязателен по той же причине, что и в команде снятия по имени:
 * `Stop-Process` в конвейере даёт код 1, и клиент принимал успешное снятие за провал.
 */
const PS_STOP_IN_DIR = [
  '$dir = $env:VALENTINKI_INSTALL_DIR',
  '$ids = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase) } | Select-Object -ExpandProperty ProcessId)',
  'if ($ids.Count -gt 0) { Stop-Process -Id $ids -Force -ErrorAction SilentlyContinue }',
  'exit 0',
].join('; ');

export async function stopValentinkiProcesses(installDir: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (process.platform !== 'win32') return { ok: true };
  return new Promise((resolve) => {
    try {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', PS_STOP_IN_DIR],
        {
          env: { ...process.env, VALENTINKI_INSTALL_DIR: installDir },
          windowsHide: true,
          timeout: 30_000,
          maxBuffer: 1024 * 1024,
        },
        (err) => {
          // Процессов нет — это не ошибка: снимать было некого.
          if (err) {
            resolve({ ok: false, error: 'не удалось остановить утилиты «Валентинок»' });
            return;
          }
          resolve({ ok: true });
        },
      );
    } catch {
      resolve({ ok: false, error: 'не удалось остановить утилиты «Валентинок»' });
    }
  });
}

/**
 * Снести папку установки «Валентинок» — чтобы старая версия ушла целиком.
 *
 * Зачем: установщик «Компик» перезаписывает файлы своей сборки (`Setup.cs:180-191`),
 * но **файлы, исчезнувшие из новой сборки, оставляет** ⇒ без сноса на парке копится мусор
 * и две копии программы. Снос делает клиент, а не установщик соседа: свой список файлов
 * чужой программы мы знать не должны.
 */
export async function removeValentinkiInstallDir(installDir: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await rm(installDir, { recursive: true, force: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `не удалось снести прежнюю установку «Валентинок»: ${String(e)}` };
  }
}

/**
 * Поставить режим неоновой ленты в тексте файла настроек программы.
 *
 * Работа идёт построчно: секция `[festive]`, в ней — строка `neonmode=`. Если ключа нет —
 * он вставляется сразу за заголовком секции; если секции нет — она дописывается в конец.
 * Остальные строки файла остаются **без единого изменения**.
 *
 * Функция чистая (текст → текст), поэтому её и проверяют тестом.
 */
export function setValentinkiNeonMode(text: string, mode: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const value = `${VALENTINKI_NEONMODE_KEY}=${mode}`;
  const sectionIdx = lines.findIndex((l) => l.trim().toLowerCase() === VALENTINKI_FESTIVE_SECTION);
  if (sectionIdx < 0) {
    return [...lines, VALENTINKI_FESTIVE_SECTION, value, ''].join(eol);
  }
  let sectionEnd = lines.length;
  for (let i = sectionIdx + 1; i < lines.length; i += 1) {
    if (/^\s*\[.*\]\s*$/.test(lines[i] ?? '')) {
      sectionEnd = i;
      break;
    }
  }
  for (let i = sectionIdx + 1; i < sectionEnd; i += 1) {
    if (new RegExp(`^\\s*${VALENTINKI_NEONMODE_KEY}\\s*=`, 'i').test(lines[i] ?? '')) {
      lines[i] = value;
      return lines.join(eol);
    }
  }
  lines.splice(sectionIdx + 1, 0, value);
  return lines.join(eol);
}

/**
 * Наложить дефолты владельца — один раз, при первой постановке.
 *
 * Состав (заказ владельца 07.12.2026): «По умолчанию при обновлении программы должен быть
 * включён виджет календарь РМЗ, и неоновые нитки по краям экрана, и фейерверки рандомные»,
 * а фейерверки — «раз в полчаса с каждый раз разными настройками».
 *
 * Ключи, которых в файле **нет**, пишем; ключи, которые в файле **есть**, не трогаем: там
 * либо выбор оператора (выключил — принудительно включать нельзя, заказ владельца 04.12.2026),
 * либо значение самой программы. Исключение — режим неоновой ленты: это наш ключ, и он
 * отличается от дефолта программы («Волны» вместо «Автоматически (смена раз в минуту)»).
 *
 * Файл читается и пишется как latin1 — байт в байт: кодировку файла мы не угадываем, а
 * все прочие байты (значения, которые на машине выбрал оператор) остаются как были.
 */
export async function applyValentinkiDefaults(): Promise<
  { ok: true; applied: boolean } | { ok: false; error: string }
> {
  const path = valentinkiSettingsPath();
  try {
    const current = existsSync(path) ? readFileSync(path).toString('latin1') : '';
    const entries = valentinkiDefaultEntries(current, { neonMode: VALENTINKI_AUTO_NEON_MODE });
    const updated = setValentinkiEntries(current, entries);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(updated, 'latin1'));
    return { ok: true, applied: true };
  } catch (e) {
    return { ok: false, error: `не удалось наложить дефолты оформления: ${String(e)}` };
  }
}

/**
 * Настройки оформления на машине — из файла самой программы.
 *
 * Клиент своего места настроек не заводит: он читает и пишет файл программы (ADR-0004, п.4).
 */
export function readValentinkiSettings(): ValentinkiSettings {
  return readValentinkiSettingsFile(valentinkiSettingsPath());
}

/**
 * Переключить настройки оформления из «Матрицы РМЗ».
 *
 * Пишем в файл самой программы её секциями и её ключами. Утилиты перечитывают файл раз в
 * секунду — значит, переключение действует сразу, без перезапуска программы.
 */
export async function writeValentinkiSettings(
  patch: Partial<ValentinkiSettings>,
): Promise<{ ok: true; settings: ValentinkiSettings } | { ok: false; error: string }> {
  return writeValentinkiSettingsFile(valentinkiSettingsPath(), patch);
}

/**
 * Знает ли установленная сборка оформления режим «Автоматически (смена раз в минуту)».
 *
 * Проверка по бинарю утилиты, а не по номеру чужого релиза: номер у нас не свой, а
 * «знает / не знает» — вопрос к машине. В опубликованной сборке 1.8.0 режима нет (в
 * бинаре только `Waves` и `Fill`), и программа такой ключ молча заменяет дефолтом.
 */
export function supportsValentinkiAutoNeon(installDir: string): boolean {
  try {
    const exe = join(installDir, VALENTINKI_FESTIVE_EXE_NAME);
    if (!existsSync(exe)) return false;
    return readFileSync(exe).includes(Buffer.from(VALENTINKI_AUTO_NEON_MARKER, 'utf16le'));
  } catch {
    return false;
  }
}

/**
 * Стереть настройки «Валентинок» — **больше не делаем**.
 *
 * Раньше клиент стирал файл при каждой переустановке, чтобы применились дефолты новой
 * сборки. Это ломало заказ владельца: выбор оператора (кто-то выключил фейерверки, кто-то
 * поставил «Заливку») обнулялся **каждой выкаткой** без объяснимой причины. Теперь
 * дефолт владельца накладывается один раз и одним ключом (см. `applyValentinkiDefaults`),
 * а файл в остальном не трогается.
 */

/**
 * Ошибка запуска файла — с путём, кодом и версией «что с файлом».
 *
 * Зачем так подробно (живой факт 15.12.2026): оператор увидел «не удалось запустить
 * установщик: Error: spawn UNKNOWN» — и не понял ничего. На деле на этой машине
 * **Windows Defender** снимал неподписанный установщик сразу после распаковки
 * (`Trojan:Win32/Yomal!rfn`, журнал Defender 1116/1117), а Node отдавал это без пути и без
 * кода. Оператору нужен ответ на два вопроса: **какой файл искали** и **что с ним**.
 *
 * Текст один на все случаи: файл есть (его держит антивирус) или файла нет (его забрали).
 */
export function describeValentinkiLaunchFailure(
  what: string,
  file: string,
  err: unknown,
): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  const codeText = typeof code === 'string' && code ? `${code}: ` : '';
  const message = err instanceof Error ? err.message : String(err);
  const onDisk = existsSync(file);
  const fileState = onDisk
    ? 'файл на месте — его, скорее всего, держит антивирус (неподписанный .exe он блокирует)'
    : 'файла на месте нет — его забрал антивирус сразу после распаковки';
  return `не удалось запустить ${what}: ${file} — ${codeText}${message}. ${fileState}`;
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
  // Файла нет — запускать нечего, и «spawn UNKNOWN» тут неправда: правда — «файла нет, вот
  // где искали». Так и говорим (живой факт 15.12.2026: антивирус снимал установщик с диска).
  if (!existsSync(installerPath)) {
    return {
      ok: false,
      error:
        `установщик «Валентинок» не найден: ${installerPath}. ` +
        'Файла на месте нет — скорее всего, его забрал антивирус сразу после распаковки.',
    };
  }
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(installerPath, [VALENTINKI_INSTALL_KEY, installDir], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch (e) {
      resolve({ ok: false, error: describeValentinkiLaunchFailure('установщик «Валентинок»', installerPath, e) });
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
    child.on('error', (e) =>
      finish({ ok: false, error: describeValentinkiLaunchFailure('установщик «Валентинок»', installerPath, e) }),
    );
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
  // Файла нет — говорим, что искали, а не «spawn UNKNOWN».
  if (!existsSync(exePath)) {
    return { ok: false, error: `программа «Валентинки» не найдена: ${exePath}` };
  }
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(exePath, [], { stdio: 'ignore', cwd: dirname(exePath) });
    } catch (e) {
      resolve({ ok: false, error: describeValentinkiLaunchFailure('программу «Валентинок»', exePath, e) });
      return;
    }
    let settled = false;
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: describeValentinkiLaunchFailure('программу «Валентинок»', exePath, e) });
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
  /** Где программа сама себя поставила (её запись в реестре) — '' если записи нет. */
  readRegistryInstallDir: () => Promise<string>;
  prepare: (
    supply: ValentinkiSupply,
  ) => Promise<
    { ok: true; setupPath: string; manifest: ValentinkiSupplyManifest | null } | { ok: false; error: string }
  >;
  install: (setupPath: string, installDir: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  start: (exePath: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Остановить работающий менеджер — иначе он держит старые файлы. */
  stop: (processName: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Снять всё, что запущено из папки установки: утилиты держат папку и не дают её снести. */
  stopProcesses: (installDir: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Снести прежнюю установку целиком — «новая вместо старой». */
  removeInstallDir: (installDir: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Наложить дефолт владельца: режим неоновой ленты «Автоматически». */
  applyDefaults: () => Promise<{ ok: true; applied: boolean } | { ok: false; error: string }>;
};

const REAL_ENV: ValentinkiEnv = {
  probeProcess: probeProcess,
  readRegistryInstallDir: readValentinkiRegistryInstallDir,
  prepare: prepareValentinkiSupply,
  install: runSilentInstall,
  start: startValentinki,
  stop: stopValentinki,
  stopProcesses: stopValentinkiProcesses,
  removeInstallDir: removeValentinkiInstallDir,
  applyDefaults: applyValentinkiDefaults,
};

export async function getValentinkiState(opts: {
  env?: Partial<ValentinkiEnv>;
  supply: ValentinkiSupply;
  /** Каталог установки «Матрицы РМЗ» — «Валентинки» живут в нём (заказ владельца 07.12.2026). */
  appDir: string;
}): Promise<ValentinkiState> {
  const env: ValentinkiEnv = { ...REAL_ENV, ...opts.env };
  // Наличие программы — по факту: где она стоит (запись программы в реестре, каталог клиента,
  // прежний каталог) и лежит ли там сам менеджер. Наличие установщика в поставке — не признак
  // установленной программы (живой факт 15.12.2026: установщик в поставке был, а программы
  // на машине не было — и кнопка настроек уходила в установщик вместо окна).
  const registryDir = await env.readRegistryInstallDir();
  const location = resolveValentinkiInstall({ appDir: opts.appDir, registryDir });
  const probe = await env.probeProcess(VALENTINKI_PROCESS_NAME);
  const installedVersion = readInstalledVersion(opts.supply.workDir);
  return {
    installed: location.installed,
    running: probe.running,
    // Пути — по факту ('' — программы на машине нет).
    exePath: location.exePath,
    installDir: location.dir,
    supplyAvailable: Boolean(opts.supply.archivePath),
    supplyVersion: readSupplyVersion(opts.supply),
    installedVersion,
    // Знает ли установленная сборка режим «Автоматически (смена раз в минуту)». Ответ
    // оператору нужен честный: на старой сборке режима нет, и молчаливый откат на
    // «Волны» выглядел бы как «не работает» (ADR-0004: либо стоит всё, либо говорим).
    autoNeonSupported: location.installed ? supportsValentinkiAutoNeon(location.dir) : false,
    // На десктопе оформление доступно всегда; «недоступно» — честный ответ планшета,
    // где украшать нечего (там канала нет, и мост отвечает отказом).
    unavailable: false,
    unavailableReason: '',
    // Настройки — из файла самой программы: своего места настроек у клиента нет.
    settings: readValentinkiSettings(),
    // Что известно об опубликованных релизах «Валентинок» (заполняет проверка релизов).
    release: {
      publishedVersion: '',
      updateAvailable: false,
      checkedAt: '',
      error: '',
    },
  };
}

/**
 * Переустановка «Валентинок» под новую поставку: снести старую → поставить новую →
 * наложить дефолт владельца (один раз) → запустить заново.
 *
 * Порядок важен, и каждое звено отвечает за своё:
 *  * **распаковка поставки** — она ничего не трогает на машине, и если поставки в сборке
 *    нет, до остановки программы дело не доходит (нечего останавливать из-за пустоты);
 *  * **остановка менеджера** — работающий менеджер держит старый exe (его нельзя переписать);
 *  * **остановка утилит из папки установки** — иначе папку держат (`Fireworks.exe` в списке
 *    установщика «Компик» есть, а снос папки без снятия процессов не пройдёт);
 *  * **снос папки установки** — «новая вместо старой»: установщик «Компик» перезаписывает
 *    файлы своей сборки, но файлы, исчезнувшие из новой сборки, оставляет;
 *  * **дефолт владельца** — один ключ и **один раз** (метка в `installed.json`); настройки
 *    при этом **не стираются**, выбор оператора переживает выкатку;
 *  * **запуск** — программа читает дефолты из своего кода, а режим неоновой ленты — из
 *    нашего ключа.
 *
 * Положение виджета (`clock-position.txt`) при этом не трогаем: это не настройка, а
 * место, куда оператор поставил часы; сбрасывать его — значит ломать удобство.
 */
export async function reinstallValentinki(opts: {
  env: ValentinkiEnv;
  supply: ValentinkiSupply;
  state: ValentinkiState;
  /** Каталог установки «Матрицы РМЗ» — куда ставим, если программы на машине нет. */
  appDir: string;
  report: (p: ValentinkiProgress) => void;
  /**
   * Установщик, который уже лежит на диске (забран из опубликованного релиза).
   *
   * Пусто — берём установщик из поставки клиента (зашитый архив в ресурсах).
   */
  installerPath?: string;
  /** Манифест забранного релиза — он же версия, которую запомним. */
  manifest?: ValentinkiSupplyManifest | null;
}): Promise<
  { ok: true; warning?: string | undefined } | { ok: false; error: string; phase: ValentinkiPhase }
> {
  const { env, supply, state, report } = opts;
  // Ставим в каталог установки «Матрицы РМЗ» (заказ владельца 07.12.2026: «в тот же
  // каталог, где и сама программа»). Прежние копии — те, что нашлись по факту, — сносим.
  const targetDir = valentinkiInstallDir(opts.appDir);
  const targetExe = valentinkiExePath(opts.appDir);
  const previousDirs = [valentinkiLegacyInstallDir(), state.installDir].filter(
    (dir): dir is string => Boolean(dir) && dir !== targetDir,
  );

  let setupPath = opts.installerPath ?? '';
  let manifest = opts.manifest ?? null;
  if (!setupPath) {
    report({ phase: 'preparing', message: 'Распаковываю поставку «Валентинок»…' });
    const prepared = await env.prepare(supply);
    if (!prepared.ok) return { ok: false, error: prepared.error, phase: 'preparing' };
    setupPath = prepared.setupPath;
    manifest = prepared.manifest;
  }

  report({ phase: 'installing', message: 'Останавливаю праздничное оформление…' });
  const stopped = await env.stop(VALENTINKI_PROCESS_NAME);
  if (!stopped.ok) return { ok: false, error: stopped.error, phase: 'installing' };

  const stoppedAll = await env.stopProcesses(targetDir);
  if (!stoppedAll.ok) return { ok: false, error: stoppedAll.error, phase: 'installing' };

  // Прежняя раскладка — программа стояла рядом с клиентом, а не в нём (до 07.12.2026), —
  // либо в папке, о которой программа сама записала в реестр. Снимаем её тем же порядком:
  // сначала процессы из той папки (они держат файлы), потом папку. Иначе на парке остаются
  // две копии, и оператор не понимает, какая из них работает.
  for (const previousDir of previousDirs) {
    if (!existsSync(previousDir)) continue;
    report({ phase: 'installing', message: 'Убираю прежнюю установку оформления…' });
    const stoppedPrevious = await env.stopProcesses(previousDir);
    if (!stoppedPrevious.ok) return { ok: false, error: stoppedPrevious.error, phase: 'installing' };
    const removedPrevious = await env.removeInstallDir(previousDir);
    if (!removedPrevious.ok) return { ok: false, error: removedPrevious.error, phase: 'installing' };
  }

  report({ phase: 'installing', message: 'Сношу прежнюю установку…' });
  const removed = await env.removeInstallDir(targetDir);
  if (!removed.ok) return { ok: false, error: removed.error, phase: 'installing' };

  // Дефолт владельца накладываем ДО установки: программа ещё не запущена, значит и
  // переписать файл своим старым значением не может (гонка «стоп → запись → старт»).
  const marker = readInstalledMarker(supply.workDir);
  const alreadyApplied = marker?.defaultsApplied === true;
  let defaultsApplied = alreadyApplied;
  if (!alreadyApplied) {
    report({ phase: 'installing', message: 'Настраиваю оформление по умолчанию…' });
    const defaults = await env.applyDefaults();
    if (!defaults.ok) return { ok: false, error: defaults.error, phase: 'installing' };
    defaultsApplied = defaults.applied;
  }

  report({ phase: 'installing', message: 'Устанавливаю программу…' });
  const installed = await env.install(setupPath, targetDir);
  if (!installed.ok) return { ok: false, error: installed.error, phase: 'installing' };

  // Установщик отчитался «готово», а программы на месте нет — так бывает, когда установщик
  // принял ключ, но ничего не положил. Ловим это здесь, а не словами «запущено».
  if (!existsSync(targetExe)) {
    return { ok: false, error: 'установщик отработал, но программа не появилась', phase: 'installing' };
  }

  // Метка — вспомогательная: сама установка уже состоялась. Но если метка не записалась,
  // клиент на следующем запуске решит, что программа «не наша», и поставит её заново —
  // то есть «переустанавливается само по себе». Молчать об этом нельзя: предупреждение
  // уходит вызывающему, который допишет его к ПОСЛЕДНЕМУ сообщению (рендер показывает
  // только последнее — иначе предупреждение перетёрлось бы следующей строкой прогресса).
  const markerWritten = await writeInstalledMarker(
    supply.workDir,
    manifest,
    defaultsApplied,
    manifest?.version || readSupplyVersion(supply),
  );

  report({ phase: 'launching', message: 'Запускаю программу…' });
  const started = await env.start(targetExe);
  if (!started.ok) return { ok: false, error: started.error, phase: 'launching' };
  return { ok: true, warning: markerWritten ? undefined : VALENTINKI_MARKER_WARNING };
}

/**
 * Кнопка «Открыть настройки «Валентинок»» — **открыть окно программы, а не поставить её**.
 *
 * Живой факт 15.12.2026 (жалоба владельца): клик по кнопке «Открыть настройки «Валентинок»»
 * вместо окна с галочками пытался **запустить установщик новой версии** и упал с
 * «не удалось запустить установщик „Валентинок“: … — UNKNOWN: spawn UNKNOWN». Причина была
 * не в антивирусе: эти два смысла были слиты в одну функцию — клик по кнопке настроек
 * уводил в `reinstallValentinki` (распаковать установщик → снести прежнюю копию → `spawn`).
 *
 * Теперь смысла два, и они разведены:
 *  * **здесь** — открыть окно уже установленной программы. Установщик не запускается НИКОГДА:
 *    ни в одной ветке, ни при каких состояниях машины;
 *  * **установка** — отдельное явное действие оператора (`installValentinki`).
 *
 * Наличие программы определяется **по факту** (см. `resolveValentinkiInstall`): есть ли на
 * диске сам менеджер. Если программы нет — говорим об этом прямо и предлагаем установку,
 * но установщик из этой кнопки не запускаем.
 */
export async function openValentinkiSettings(opts: {
  env?: Partial<ValentinkiEnv>;
  supply: ValentinkiSupply;
  /** Каталог установки «Матрицы РМЗ» — там, где «Валентинки» стоят по умолчанию. */
  appDir: string;
  onProgress?: (p: ValentinkiProgress) => void;
}): Promise<ValentinkiLaunchResult> {
  const env: ValentinkiEnv = { ...REAL_ENV, ...opts.env };
  const report = opts.onProgress ?? (() => {});
  const fail = (error: string, phase: ValentinkiPhase = 'error'): ValentinkiLaunchResult => {
    report({ phase, message: error });
    return { ok: false, error, phase };
  };

  report({ phase: 'checking', message: 'Проверяю, установлена ли программа…' });
  const state = await getValentinkiState({ env, supply: opts.supply, appDir: opts.appDir });
  const wasRunning = state.running;

  if (!state.installed) {
    // Программы на машине нет. Честно говорим об этом — и предлагаем поставить её отдельной
    // кнопкой. Установщик отсюда не запускается: «открыть настройки» и «поставить программу»
    // — разные действия, и второе не должно случаться вместо первого.
    const error =
      '«Валентинки» на этой машине не установлены — открыть настройки пока нечем. Поставьте оформление отдельной кнопкой «Установить оформление».';
    report({ phase: 'error', message: error });
    return { ok: false, error, phase: 'error', needsInstall: true };
  }

  report({ phase: 'launching', message: 'Открываю окно «Валентинок»…' });
  const started = await env.start(state.exePath);
  if (!started.ok) return fail(started.error, 'launching');

  // Обещание «программа запущена» проверяем по факту появления процесса, а не по факту
  // успешного `spawn` — правило из грабли M214.
  const running = await waitForProcess(env.probeProcess, VALENTINKI_PROCESS_NAME, LAUNCH_VERIFY_TIMEOUT_MS);
  if (!running) {
    return fail('программа не запустилась: процесс не появился', 'launching');
  }

  const finalState: ValentinkiState = {
    ...state,
    installed: true,
    running: true,
    installedVersion: state.installedVersion || readInstalledVersion(opts.supply.workDir),
  };
  report({ phase: 'done', message: 'Окно «Валентинок» открыто.' });
  return { ok: true, outcome: wasRunning ? 'already-running' : 'launched', state: finalState };
}

/**
 * Явное действие оператора: **поставить или обновить** праздничное оформление.
 *
 * Отдельное действие — потому что установка меняет машину: сносит прежнюю копию и запускает
 * неподписанный `.exe`, который антивирус на машинах парка снимает. Молчаливый запуск
 * установщика из кнопки «Открыть настройки» и давал «UNKNOWN: spawn UNKNOWN» (живой факт
 * 15.12.2026).
 *
 * Ставим из поставки клиента (она едет в ресурсах, интернет не нужен).
 */
export async function installValentinki(opts: {
  env?: Partial<ValentinkiEnv>;
  supply: ValentinkiSupply;
  /** Каталог установки «Матрицы РМЗ» — «Валентинки» ставятся в него. */
  appDir: string;
  onProgress?: (p: ValentinkiProgress) => void;
  fetchImpl?: FetchLike;
}): Promise<ValentinkiInstallResult> {
  const env: ValentinkiEnv = { ...REAL_ENV, ...opts.env };
  const report = opts.onProgress ?? (() => {});
  const fail = (error: string, phase: ValentinkiPhase = 'error'): ValentinkiInstallResult => {
    report({ phase, message: error });
    return { ok: false, error, phase };
  };

  report({ phase: 'checking', message: 'Проверяю, стоит ли оформление…' });
  const state = await getValentinkiState({ env, supply: opts.supply, appDir: opts.appDir });
  const current = state.installedVersion || state.supplyVersion;

  // Сначала — свежая опубликованная сборка (файл проверяется по sha256 из манифеста).
  // Если сеть недоступна или свежего релиза нет — ставим поставку, которая едет в клиенте.
  let installerPath = '';
  let manifest: ValentinkiSupplyManifest | null = null;
  const notes: string[] = [];
  const fetched = await fetchValentinkiReleaseManifest({ fetchImpl: opts.fetchImpl });
  if (fetched.ok && isNewerValentinkiVersion(fetched.manifest.version, current)) {
    report({ phase: 'preparing', message: `Забираю обновление оформления ${fetched.manifest.version}…` });
    const downloaded = await downloadValentinkiInstaller(fetched.manifest, opts.supply.workDir, {
      fetchImpl: opts.fetchImpl,
    });
    if (downloaded.ok) {
      installerPath = downloaded.path;
      manifest = valentinkiManifestFromRelease(fetched.manifest);
    } else {
      // Не забрали — ставим поставку клиента, а причину говорим оператору. Причина не
      // пропадает: рендер показывает только последнее сообщение, поэтому она попадает в
      // финальную строку.
      notes.push(`свежую сборку забрать не удалось: ${downloaded.error}`);
      report({ phase: 'preparing', message: `Свежую сборку забрать не удалось: ${downloaded.error}` });
    }
  }

  if (!installerPath && !opts.supply.archivePath) {
    return fail('поставка «Валентинок» не входит в эту сборку клиента', 'preparing');
  }

  const reinstalled = await reinstallValentinki({
    env,
    supply: opts.supply,
    state,
    appDir: opts.appDir,
    report,
    installerPath,
    manifest,
  });
  if (!reinstalled.ok) return fail(reinstalled.error, reinstalled.phase);

  const finalState = await getValentinkiState({ env, supply: opts.supply, appDir: opts.appDir });
  if (reinstalled.warning) notes.unshift(reinstalled.warning);
  report({
    phase: 'done',
    message: doneMessage(
      state.installed ? 'Праздничное оформление обновлено.' : 'Праздничное оформление установлено.',
      notes.join('; '),
    ),
  });
  return {
    ok: true,
    action: state.installed ? 'updated' : 'installed',
    state: finalState,
    warning: notes.join('; ') || undefined,
  };
}

/**
 * Предупреждение, которое должно **дожить до экрана**.
 *
 * Рендер показывает только последнее сообщение прогресса («Устанавливаю программу…»,
 * «Запускаю программу…» перетирают всё, что было раньше). Поэтому предупреждение
 * возвращается вызывающему и дописывается к ПОСЛЕДНЕМУ сообщению — иначе оператор
 * его не увидит вовсе.
 */
const VALENTINKI_MARKER_WARNING =
  'версию запомнить не удалось — установка повторится при следующем запуске';

/**
 * Последнее сообщение прогресса — с предупреждением, если оно есть.
 *
 * Рендер показывает только последнее сообщение («Запускаю программу…» перетирает всё,
 * что было раньше), поэтому предупреждение дописывается именно сюда. Иначе оператор
 * увидит «Праздничное оформление установлено.» и ничего не узнает.
 */
function doneMessage(base: string, warning?: string): string {
  return warning ? `${base} Внимание: ${warning}.` : base;
}

/**
 * Проверка при старте клиента: **оформление не ставим, только говорим**.
 *
 * Раньше здесь стояла постановка «на чистой машине оформление должно быть уже готово», и она
 * стояла неверно: клиент при каждом входе пытался поставить программу, а неподписанный
 * установщик антивирус снимает — выходило «UNKNOWN: spawn UNKNOWN» в журнале клиента и
 * модальное окно владельцу (живой факт 15.12.2026 на PC79: три попытки за утро).
 *
 * Теперь при старте мы только смотрим факт: стоит ли программа, и пишем это в журнал.
 * Установка — только по явному действию оператора (`installValentinki`).
 */
export async function ensureValentinkiInstalled(opts: {
  env?: Partial<ValentinkiEnv>;
  supply: ValentinkiSupply;
  /** Каталог установки «Матрицы РМЗ» — «Валентинки» ставятся в него. */
  appDir: string;
  onProgress?: (p: ValentinkiProgress) => void;
}): Promise<ValentinkiEnsureResult> {
  const env: ValentinkiEnv = { ...REAL_ENV, ...opts.env };
  const report = opts.onProgress ?? (() => {});
  if (!opts.supply.archivePath) return { ok: true, action: 'no-supply' };

  report({ phase: 'checking', message: 'Проверяю праздничное оформление…' });
  const state = await getValentinkiState({ env, supply: opts.supply, appDir: opts.appDir });

  // Не стоит — говорим об этом (в журнал и в настройки), но не ставим: установка — явное
  // действие оператора, а установщик на машинах парка снимает антивирус.
  if (!state.installed) {
    return { ok: true, action: 'not-installed' };
  }
  return { ok: true, action: 'already-installed' };
}

/**
 * Проверить опубликованные релизы «Валентинок» — **и НИЧЕГО не ставить**.
 *
 * Заказ владельца 07.12.2026 был: «программа сама проверяет релизы Валентинок… и внедряет их
 * автоматически». Уточнение владельца 15.12.2026 (по живому дефекту): **установка и
 * обновление — только по явному действию пользователя**. Поэтому проверка теперь только
 * говорит:
 *  * «установлена актуальная версия (1.22.0)» — обновлять нечего;
 *  * «вышла свежая сборка X» — обновить можно отдельной кнопкой.
 *
 * Забор и запуск установщика из проверки убраны: неподписанный `.exe` антивирус на машинах
 * парка снимает, и «проверка обновлений» превращалась в тихую поломку с «spawn UNKNOWN».
 *
 * Порядок:
 *  1. **Ответ по машине — из поставки клиента.** Что стоит на машине и что есть в этой сборке
 *     клиента — известно без сети: манифест поставки (`valentinki-supply.json`) едет в ресурсах
 *     клиента. Это и есть ответ кнопки «Проверить обновления оформления».
 *  2. **Сеть — только подсказка.** Опубликованный манифест (маленький JSON) говорит, есть ли
 *     свежая сборка. Если сеть недоступна, это НЕ поломка программы: клиент отвечает тем, что
 *     знает наверняка, и честно говорит, что свежие сборки не проверены (живой факт 15.12.2026:
 *     на парковой машине `fetch` к `raw.githubusercontent.com` рвался из-за TUN, и оператор видел
 *     «не удалось взять манифест релизов» — будто программа сломалась).
 */
export async function checkValentinkiRelease(opts: {
  env?: Partial<ValentinkiEnv>;
  supply: ValentinkiSupply;
  /** Каталог установки «Матрицы РМЗ» — туда ставится обновлённая программа. */
  appDir: string;
  onProgress?: (p: ValentinkiProgress) => void;
  fetchImpl?: FetchLike;
  /**
   * Ставить ли оформление, **которого на машине нет**.
   *
   * Фоновая проверка (раз в шесть часов) — только сверяет версии: поставку из клиента и так
   * ставит старт клиента. А кнопка оператора «Проверить обновления оформления» — это явная
   * просьба «поставь/обнови оформление»: оформления нет — молчать об этом нельзя (живой факт
   * 15.12.2026: программы на машине нет, метка врёт, а кнопка отвечала «обновлений нет»).
   */
  installIfMissing?: boolean;
}): Promise<ValentinkiReleaseCheckResult> {
  const env: ValentinkiEnv = { ...REAL_ENV, ...opts.env };
  const report = opts.onProgress ?? (() => {});
  const checkedAt = new Date().toISOString();

  const state = await getValentinkiState({ env, supply: opts.supply, appDir: opts.appDir });
  const current = state.installedVersion || state.supplyVersion;

  const status = (patch: Partial<ValentinkiReleaseInfo>): ValentinkiReleaseInfo => ({
    publishedVersion: '',
    updateAvailable: false,
    checkedAt,
    error: '',
    ...patch,
  });

  // Оформления на машине нет — метка («installed.json») тут врёт: она переживает обновление
  // клиента, а программа живёт в каталоге установки, который обновление переписывает.
  // Ответ «обновлений нет» в этом случае — враньё: оформление надо поставить.
  if (opts.installIfMissing && !state.installed) {
    return installMissingValentinki({
      env,
      supply: opts.supply,
      state,
      appDir: opts.appDir,
      report,
      fetchImpl: opts.fetchImpl,
      status,
    });
  }

  const fetched = await fetchValentinkiReleaseManifest({ fetchImpl: opts.fetchImpl });
  if (!fetched.ok) {
    // Сети нет — это НЕ поломка. Отвечаем тем, что знаем наверняка (поставка в клиенте и
    // установленная версия), и говорим прямо: свежие сборки не проверены. Кнопка проверки
    // обязана работать и без сети.
    // Версии различаем: «на машине» — что стоит, «в клиенте» — что едет в поставке.
    const known: string[] = [];
    if (state.installedVersion) known.push(`на машине версия ${state.installedVersion}`);
    if (state.supplyVersion) known.push(`в клиенте версия ${state.supplyVersion}`);
    return {
      ok: true,
      updated: false,
      installed: state.installed,
      version: current,
      note: `Проверка свежих сборок не прошла: ${fetched.error}. ${
        known.length ? known.join(', ') : 'установленную версию узнать не удалось'
      }.`,
      status: status({ error: fetched.error }),
    };
  }
  const manifest = fetched.manifest;

  if (!isNewerValentinkiVersion(manifest.version, current)) {
    // Версия актуальная — установщик не запускаем (и раньше не запускали: он запускался
    // только когда релиз был новее).
    return {
      ok: true,
      updated: false,
      installed: state.installed,
      version: manifest.version,
      status: status({ publishedVersion: manifest.version }),
    };
  }

  // Вышла свежая сборка — говорим об этом и предлагаем обновление отдельной кнопкой.
  // Установщик отсюда НЕ запускается: обновление — явное действие оператора.
  return {
    ok: true,
    updated: false,
    installed: state.installed,
    version: current,
    note: `Вышла свежая сборка оформления ${manifest.version} — обновить оформление можно кнопкой «Обновить оформление».`,
    status: status({ publishedVersion: manifest.version, updateAvailable: true }),
  };
}

/**
 * Поставить оформление, **которого на машине нет**.
 *
 * Откуда берём: сначала свежий опубликованный релиз (если сеть ответила и он новее того, что
 * едет в клиенте), иначе — поставку из самого клиента. **Сеть для этого не нужна**: установщик
 * лежит в ресурсах клиента, и кнопка «Проверить обновления оформления» обязана работать без
 * сети (живой факт 15.12.2026: сеть на парковой машине рвётся, а оформление надо поставить).
 *
 * Метка «installed.json» в этом сценарии — враньё: она переживает обновление клиента, а
 * программа живёт в каталоге установки, который обновление переписывает. Поэтому «поставили»
 * здесь означает «на машине появилась программа», а не «в метке стоит версия».
 */
async function installMissingValentinki(args: {
  env: ValentinkiEnv;
  supply: ValentinkiSupply;
  state: ValentinkiState;
  /** Каталог установки «Матрицы РМЗ» — куда ставим, если программы на машине нет. */
  appDir: string;
  report: (p: ValentinkiProgress) => void;
  fetchImpl?: FetchLike | undefined;
  status: (patch: Partial<ValentinkiReleaseInfo>) => ValentinkiReleaseInfo;
}): Promise<ValentinkiReleaseCheckResult> {
  const { env, supply, state, report, status } = args;

  let installerPath = '';
  let manifest: ValentinkiSupplyManifest | null = null;
  let publishedVersion = '';
  let note = '';

  const fetched = await fetchValentinkiReleaseManifest({ fetchImpl: args.fetchImpl });
  if (fetched.ok) {
    publishedVersion = fetched.manifest.version;
    // Опубликованный релиз новее того, что едет в клиенте — берём его (он свежее).
    if (isNewerValentinkiVersion(publishedVersion, state.supplyVersion)) {
      const downloaded = await downloadValentinkiInstaller(fetched.manifest, supply.workDir, {
        fetchImpl: args.fetchImpl,
      });
      if (!downloaded.ok) {
        return {
          ok: false,
          error: downloaded.error,
          status: status({ publishedVersion, updateAvailable: true, error: downloaded.error }),
        };
      }
      installerPath = downloaded.path;
      manifest = {
        version: fetched.manifest.version,
        file: fetched.manifest.file,
        sha256: fetched.manifest.sha256,
        size: fetched.manifest.size,
        source: fetched.manifest.url,
      };
    }
  } else {
    // Сети нет — это не поломка: ставим поставку из клиента и говорим, что свежие сборки
    // не проверены (отдельной тихой строкой, а не красной полосой).
    note = `Проверка свежих сборок не прошла: ${fetched.error}. Оформление поставлено из поставки клиента.`;
  }

  report({ phase: 'preparing', message: 'Ставлю праздничное оформление…' });
  const reinstalled = await reinstallValentinki({
    env,
    supply,
    state,
    appDir: args.appDir,
    report,
    installerPath,
    manifest,
  });
  if (!reinstalled.ok) {
    return {
      ok: false,
      error: reinstalled.error,
      status: status({ publishedVersion, updateAvailable: Boolean(installerPath), error: reinstalled.error }),
    };
  }

  const version = manifest?.version || state.supplyVersion;
  report({ phase: 'done', message: `Праздничное оформление установлено (версия ${version}).` });
  return {
    ok: true,
    updated: false,
    installed: true,
    installedNow: true,
    version,
    note,
    status: status({ publishedVersion, updateAvailable: false }),
  };
}

/**
 * Что известно о релизах «Валентинок» — для показа в настройках (без сети и без забора).
 */
export function valentinkiReleaseStatus(
  installedVersion: string,
  supplyVersion: string,
  published: ValentinkiReleaseStatus | null,
): ValentinkiReleaseInfo {
  if (!published) {
    return {
      publishedVersion: '',
      updateAvailable: false,
      checkedAt: '',
      error: '',
    };
  }
  return {
    publishedVersion: published.publishedVersion,
    updateAvailable: published.updateAvailable,
    checkedAt: published.checkedAt,
    error: published.error,
  };
}

/** Манифест релиза, который едет в поставку клиента, — в том же виде, что и в файле. */
export function valentinkiManifestFromRelease(manifest: ValentinkiReleaseManifest): ValentinkiSupplyManifest {
  return {
    version: manifest.version,
    file: manifest.file,
    sha256: manifest.sha256,
    size: manifest.size,
    source: manifest.url,
  };
}
