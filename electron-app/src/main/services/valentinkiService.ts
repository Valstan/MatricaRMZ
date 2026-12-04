import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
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
 * пункт в настройках открывает окно менеджера, где галочки каждого украшения.
 *
 * Что клиент делает с этим файлом (заказ владельца 04.12.2026):
 *  * **не стирает** — выбор оператора переживает выкатку (стирание ломало его потерями);
 *  * **пишет один ключ и один раз** — `[festive] neonmode=auto` («Автоматически (смена раз
 *    минуту)»). Остальные дефолты (Календарь РМЗ, три этажа, три цвета, автозапуск) —
 *    дефолты **самой программы**, клиент их не дублирует: дублирование сделало бы его
 *    вторым источником дефолтов и он тихо переписывал бы выбор оператора;
 *  * **не включает выключенное** — `neon`, `widget`, `autostart` клиент не пишет, поэтому
 *    выключенный оператором виджет останется выключенным;
 *  * пишет в **файл самой программы**, её секцией и её ключом; своего места настроек
 *    у клиента по-прежнему нет.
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
 */
const VALENTINKI_AUTO_NEON_MARKER = 'Автоматически (смена раз в минуту)';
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
 * Снять ВСЕ процессы, запущенные из папки установки «Валентинок».
 *
 * Зачем по пути, а не по списку имён: список утилит принадлежит соседней программе
 * («Компик» снимает девять процессов, `Setup.cs:221-234`), а список в нашем NSIS уже
 * разошёлся с ним (`Fireworks.exe` там отсутствовал). Свой список здесь — значит ещё одно
 * место, которое разъедется. По пути запуска снимается всё: и нынешние утилиты, и любые
 * будущие.
 *
 * Имя папки кириллическое — как и в пробах, передаём его переменной окружения.
 */
const PS_STOP_IN_DIR = [
  '$dir = $env:VALENTINKI_INSTALL_DIR',
  'Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |',
  '  Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dir, [System.StringComparison]::OrdinalIgnoreCase) } |',
  '  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }',
].join(' ');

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
 * Наложить дефолт владельца: режим неоновой ленты «Автоматически (смена раз в минуту)».
 *
 * Ключ **один**, и он единственный, что отличается от дефолта программы: Календарь РМЗ
 * (трёхэтажный, разноцветный) и автозапуск — это дефолты самой «Валентинок»
 * (`ValentinkiDefaults.cs`, `WinTweaks.cs:640`), дублировать их у клиента нельзя.
 *
 * Файл читается и пишется как latin1 — байт в байт: кодировку файла мы не угадываем, а
 * все прочие байты (значения, которые на машине выбрал оператор) остаются как были.
 *
 * Выключенное оператором мы не включаем: `neon`, `widget`, `autostart` не пишем.
 */
export async function applyValentinkiDefaults(): Promise<
  { ok: true; applied: boolean } | { ok: false; error: string }
> {
  const path = valentinkiSettingsPath();
  try {
    const current = existsSync(path) ? readFileSync(path).toString('latin1') : '';
    const updated = setValentinkiNeonMode(current, VALENTINKI_AUTO_NEON_MODE);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(updated, 'latin1'));
    return { ok: true, applied: true };
  } catch (e) {
    return { ok: false, error: `не удалось наложить дефолты оформления: ${String(e)}` };
  }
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
}): Promise<ValentinkiState> {
  const env: ValentinkiEnv = { ...REAL_ENV, ...opts.env };
  const exePath = valentinkiExePath();
  const installDir = valentinkiInstallDir();
  const probe = await env.probeProcess(VALENTINKI_PROCESS_NAME);
  return {
    installed: existsSync(exePath),
    running: probe.running,
    exePath,
    installDir,
    supplyAvailable: Boolean(opts.supply.archivePath),
    supplyVersion: readSupplyVersion(opts.supply),
    installedVersion: readInstalledVersion(opts.supply.workDir),
    // Знает ли установленная сборка режим «Автоматически (смена раз в минуту)». Ответ
    // оператору нужен честный: на старой сборке режима нет, и молчаливый откат на
    // «Волны» выглядел бы как «не работает» (ADR-0004: либо стоит всё, либо говорим).
    autoNeonSupported: supportsValentinkiAutoNeon(installDir),
    // На десктопе оформление доступно всегда; «недоступно» — честный ответ планшета,
    // где украшать нечего (там канала нет, и мост отвечает отказом).
    unavailable: false,
    unavailableReason: '',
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
  report: (p: ValentinkiProgress) => void;
}): Promise<
  { ok: true; warning?: string | undefined } | { ok: false; error: string; phase: ValentinkiPhase }
> {
  const { env, supply, state, report } = opts;

  report({ phase: 'preparing', message: 'Распаковываю поставку «Валентинок»…' });
  const prepared = await env.prepare(supply);
  if (!prepared.ok) return { ok: false, error: prepared.error, phase: 'preparing' };

  report({ phase: 'installing', message: 'Останавливаю праздничное оформление…' });
  const stopped = await env.stop(VALENTINKI_PROCESS_NAME);
  if (!stopped.ok) return { ok: false, error: stopped.error, phase: 'installing' };

  const stoppedAll = await env.stopProcesses(state.installDir);
  if (!stoppedAll.ok) return { ok: false, error: stoppedAll.error, phase: 'installing' };

  report({ phase: 'installing', message: 'Сношу прежнюю установку…' });
  const removed = await env.removeInstallDir(state.installDir);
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
  const installed = await env.install(prepared.setupPath, state.installDir);
  if (!installed.ok) return { ok: false, error: installed.error, phase: 'installing' };

  // Установщик отчитался «готово», а программы на месте нет — так бывает, когда установщик
  // принял ключ, но ничего не положил. Ловим это здесь, а не словами «запущено».
  if (!existsSync(state.exePath)) {
    return { ok: false, error: 'установщик отработал, но программа не появилась', phase: 'installing' };
  }

  // Метка — вспомогательная: сама установка уже состоялась. Но если метка не записалась,
  // клиент на следующем запуске решит, что программа «не наша», и поставит её заново —
  // то есть «переустанавливается само по себе». Молчать об этом нельзя: предупреждение
  // уходит вызывающему, который допишет его к ПОСЛЕДНЕМУ сообщению (рендер показывает
  // только последнее — иначе предупреждение перетёрлось бы следующей строкой прогресса).
  const markerWritten = await writeInstalledMarker(
    supply.workDir,
    prepared.manifest,
    defaultsApplied,
    readSupplyVersion(supply),
  );

  report({ phase: 'launching', message: 'Запускаю программу…' });
  const started = await env.start(state.exePath);
  if (!started.ok) return { ok: false, error: started.error, phase: 'launching' };
  return { ok: true, warning: markerWritten ? undefined : VALENTINKI_MARKER_WARNING };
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
  let warning = '';
  const wasRunning = state.running;
  const exePath = state.exePath;

  if (!state.installed) {
    const reinstalled = await reinstallValentinki({ env, supply: opts.supply, state, report });
    if (!reinstalled.ok) return fail(reinstalled.error, reinstalled.phase);
    installedNow = true;
    warning = reinstalled.warning ?? '';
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
  report({ phase: 'done', message: warning ? `Программа запущена. Внимание: ${warning}.` : 'Программа запущена.' });
  return { ok: true, outcome: installedNow ? 'installed-and-launched' : wasRunning ? 'already-running' : 'launched', state: finalState };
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
 * Постановка при старте клиента: на чистой машине оформление должно быть уже готово.
 *
 * Исходы честно разведены:
 *  * поставки в сборке нет (сборка для разработки) — молча выходим, мимо;
 *  * программа уже стоит и наша, версия та же — ничего не делаем (настройки оператора
 *    не трогаем);
 *  * программа стоит, но **версия неизвестна** (ставили руками, не мы) — ставим **свою**:
 *    заказ владельца 04.12.2026 — «удаляла старую версию Валентинок и ставила новую».
 *    Раньше такая машина вечно оставалась «нашей не считается», и новая версия на неё
 *    не попадала никогда;
 *  * версия нашей поставки новее установленной — переустанавливаем: файлы новые, а
 *    настройки оператора **не стираются** (выбор переживает выкатку), и дефолт владельца
 *    накладывается **один раз** (метка в `installed.json`).
 *
 * При неудаче возвращаем текст ошибки: клиент говорит об этом прямо, а не молчит.
 * При успехе, но неудачной записи метки, возвращаем `warning` — установка состоялась,
 * но без метки она повторится при следующем запуске, и оператор должен об этом знать.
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
    report({ phase: 'done', message: doneMessage('Праздничное оформление установлено.', reinstalled.warning) });
    return { ok: true, action: 'installed', warning: reinstalled.warning };
  }

  const supplyVersion = state.supplyVersion;
  const installedVersion = state.installedVersion;
  if (!installedVersion) {
    // Стоит, но версии мы не знаем — значит, ставили руками. Заказ владельца: «новая
    // вместо старой». Ставим свою (снос папки + тихая установка) — и дальше версия
    // известна, поэтому эта ветка сработает один раз на машину.
    const reinstalled = await reinstallValentinki({ env, supply: opts.supply, state, report });
    if (!reinstalled.ok) return { ok: false, error: reinstalled.error, action: 'failed' };
    report({ phase: 'done', message: doneMessage('Праздничное оформление обновлено.', reinstalled.warning) });
    return { ok: true, action: 'updated', warning: reinstalled.warning };
  }
  if (!supplyVersion || supplyVersion === installedVersion) {
    // Версия та же — настройки оператора не трогаем: программу не переустанавливаем.
    return { ok: true, action: 'already-installed' };
  }

  const reinstalled = await reinstallValentinki({ env, supply: opts.supply, state, report });
  if (!reinstalled.ok) return { ok: false, error: reinstalled.error, action: 'failed' };
  report({ phase: 'done', message: doneMessage('Праздничное оформление обновлено.', reinstalled.warning) });
  return { ok: true, action: 'updated', warning: reinstalled.warning };
}
