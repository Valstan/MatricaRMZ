import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Отдельная программа «Валентинки» — всё, что от неё осталось в клиенте после перехода
 * на нативное оформление (фаза 3 порта, 21.12.2026).
 *
 * Что здесь и почему:
 *
 *  * клиент больше **не ставит** и **не запускает** эту программу — установщик, поставка и
 *    сверка релизов вырезаны из сборки и из клиента;
 *  * но на машинах парка программа ещё стоит (её ставил прежний клиент), и пока решение
 *    оператора не принято, нативное оформление не включается: двух источников оформления
 *    на одной машине быть не должно;
 *  * решение «заменить нативной» означает снос: процессы, папка установки, ярлыки
 *    (включая автозапуск). **Настройки (`settings.ini`) сохраняются** — это выбор
 *    оператора, а не мусор: нативный оверлей читает тот же файл.
 *
 * Имя модуля честное: это не «сервис программы», а разовый переход и уборка.
 */

/** Папка установки программы — та же, что и по умолчанию у установщика «Компик». */
export const VALENTINKI_FOLDER_NAME = 'Валентинки';
/** Имя менеджера прежней программы. */
export const VALENTINKI_EXE_NAME = 'Валентинки.exe';
/** Имя процесса менеджера — без расширения, как его видит `Get-Process`. */
export const VALENTINKI_PROCESS_NAME = 'Валентинки';
/** Файл настроек прежней программы — его переживает переход на натив. */
export const VALENTINKI_SETTINGS_FILE = 'settings.ini';
/** Ярлык автозапуска прежней программы. */
export const VALENTINKI_SHORTCUT_NAME = 'Валентинки.lnk';

/**
 * `%LOCALAPPDATA%` — единственное место, где стояли «Валентинки» по умолчанию.
 *
 * Важно: в этом же каталоге лежит папка `Валентинки` с файлом настроек — её мы НЕ сносим
 * (см. `valentinkiSettingsPath`).
 */
export function valentinkiLocalAppData(): string {
  const fromEnv = process.env.LOCALAPPDATA?.trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), 'AppData', 'Local');
}

/**
 * Каталог установки «Матрицы РМЗ» — туда прежняя программа была посажена (заказ владельца
 * 07.12.2026: «в тот же каталог, где и сама программа, иначе Касперский её блокирует»).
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
 * Папка установки прежней программы — **внутри каталога установки «Матрицы РМЗ»**.
 *
 * Подкаталог, а не корень каталога установки: там лежат файлы самой «Матрицы РМЗ».
 */
export function valentinkiInstallDir(appDir: string): string {
  return join(appDir, VALENTINKI_FOLDER_NAME);
}

/**
 * Прежний путь установки — до 07.12.2026 программа стояла рядом с клиентом, а не в нём.
 *
 * Снимается при переходе: иначе на парке остаются две копии, и оператор не понимает,
 * какая из них работает.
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
 * который читается одинаково везде.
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

/** Где прежняя программа стоит на этой машине — и откуда мы это узнали. */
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
 * Все раскладки, где может стоять прежняя программа.
 *
 * Их может быть **несколько сразу**: переезд 07.12.2026 оставил на парке машины, где
 * программа стоит и в каталоге клиента, и в прежнем месте (запись программы в реестре
 * указывает на один путь, а копия могла остаться в другом). Сносить надо **все**: оставшаяся
 * копия — это и есть «второй источник оформления», который переход на натив запрещает.
 */
export function findLegacyInstallDirs(opts: {
  /** Каталог установки клиента — туда «Валентинки» ставились. */
  appDir: string;
  /** Путь из реестра программы (пусто — записи нет). */
  registryDir?: string | undefined;
  /** Проверка файла (в тестах — подставная). */
  exists?: ((filePath: string) => boolean) | undefined;
}): string[] {
  const exists = opts.exists ?? existsSync;
  const candidates: string[] = [];
  const registryDir = (opts.registryDir ?? '').trim();
  if (registryDir) candidates.push(registryDir);
  candidates.push(valentinkiInstallDir(opts.appDir));
  candidates.push(valentinkiLegacyInstallDir());

  const dirs: string[] = [];
  for (const dir of candidates) {
    if (dirs.some((d) => d.toLowerCase() === dir.toLowerCase())) continue;
    if (exists(join(dir, VALENTINKI_EXE_NAME))) dirs.push(dir);
  }
  return dirs;
}

/**
 * Найти прежнюю программу **по факту** — по тому, что реально лежит на диске.
 *
 * Порядок проверки:
 *  1. **запись самой программы в реестре** (`HKCU\Software\Валентинки\InstallDir`) — так
 *     программа говорит, где стоит;
 *  2. каталог установки клиента (`%LOCALAPPDATA%\Programs\MatricaRMZ\Валентинки`) — куда
 *     её ставили по заказу владельца 07.12.2026;
 *  3. прежний каталог (рядом с клиентом) — программа могла остаться там со старой раскладки.
 *
 * Проверяется не «есть ли установщик в поставке», а **есть ли сам менеджер**
 * (`Валентинки.exe`): поставки у клиента больше нет вовсе.
 */
export function resolveValentinkiInstall(opts: {
  /** Каталог установки клиента — туда «Валентинки» ставились. */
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
 * Файл настроек прежней программы — тот же путь, что и у неё самой
 * (`%LOCALAPPDATA%\Валентинки\settings.ini`).
 *
 * Клиент его НЕ стирает: выбор оператора переживает переход на натив, а нативный оверлей
 * читает этот же файл. Второго места настроек у клиента нет (ADR-0004, п.4).
 */
export function valentinkiSettingsPath(): string {
  return join(valentinkiLocalAppData(), VALENTINKI_FOLDER_NAME, VALENTINKI_SETTINGS_FILE);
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
 * ничего, хотя `-ErrorAction SilentlyContinue` сообщение и подавил. С `exit 0` код означает
 * одно: «PowerShell отработал».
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

/**
 * Снять ВСЕ процессы, запущенные из папки установки прежней программы.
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
 * «UnexpectedToken», код возврата 1 — и снятие процессов не работает ВООБЩЕ (живой факт
 * 07.12.2026: переустановка «новой вместо старой» упиралась в «не удалось снять утилиты
 * «Валентинок»»).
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
 * Снять процесс менеджера прежней программы по имени.
 *
 * Отдельно от снятия по папке: менеджер мог остаться запущенным из прежнего каталога
 * (`%LOCALAPPDATA%\Programs\Валентинки`), которого мы тоже чистим, — но имя нужно и для
 * снятия «по имени», когда папки уже нет, а процесс жив (живой факт: процесс пережил
 * снос папки и держал mutex).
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
 * Снести папку установки прежней программы — чтобы на машине не осталось её файлов.
 *
 * Снос делает клиент, а не установщик соседа: свой список файлов чужой программы мы знать
 * не должны.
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
 * Каталог автозагрузки профиля — там лежит ярлык прежней программы.
 *
 * Ярлык создаёт **сам установщик «Компик»** (`Setup.cs:122` → `CreateShortcut`), и на
 * живой машине он проверен: `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\
 * Валентинки.lnk` → на менеджер. Значит, снос программы без этого ярлыка оставил бы на
 * парке автозапуск того, чего уже нет (программа не стартует, оператор видит ошибку).
 */
export function valentinkiStartupDir(appDataDir: string): string {
  return join(appDataDir, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

/** Ярлык автозапуска прежней программы (в каталоге автозагрузки профиля). */
export function valentinkiAutostartShortcutPath(appDataDir: string): string {
  return join(valentinkiStartupDir(appDataDir), VALENTINKI_SHORTCUT_NAME);
}

/**
 * Убрать ярлыки прежней программы: автозапуск и ярлык на рабочем столе.
 *
 * Настройки (`settings.ini`) здесь не трогаются — это выбор оператора, и нативный оверлей
 * читает тот же файл.
 */
export async function removeValentinkiShortcuts(opts: {
  appDataDir: string;
  desktopDir?: string | undefined;
}): Promise<{ removed: string[]; warning?: string }> {
  const targets: string[] = [valentinkiAutostartShortcutPath(opts.appDataDir)];
  if (opts.desktopDir) targets.push(join(opts.desktopDir, VALENTINKI_SHORTCUT_NAME));
  const removed: string[] = [];
  const failed: string[] = [];
  for (const target of targets) {
    try {
      if (!existsSync(target)) continue;
      await unlink(target);
      removed.push(target);
    } catch (e) {
      failed.push(`${target}: ${String(e)}`);
    }
  }
  return failed.length > 0
    ? { removed, warning: `не все ярлыки прежней программы убраны — ${failed.join('; ')}` }
    : { removed };
}

/**
 * Снести прежнюю программу целиком: процессы, папки установки, ярлыки (включая автозапуск).
 *
 * Порядок важен: у работающей программы заняты файлы, и папка без снятия процессов не
 * сносится. Сносятся **все** найденные раскладки (см. `findLegacyInstallDirs`): оставшаяся
 * копия — это второй источник оформления, который переход на натив запрещает. Настройки
 * оформления (`settings.ini`) остаются — их читает нативный оверлей.
 *
 * Возвращает признак «что-то не получилось» (`warning`), а не молчит: оператор должен
 * видеть, что на машине осталась часть прежней программы.
 */
export async function removeLegacyValentinki(opts: {
  /** Каталог установки клиента — по нему ищем оставшиеся копии. */
  appDir: string;
  /** Путь из реестра программы (пусто — записи нет). */
  registryDir?: string | undefined;
  /** Каталог автозагрузки профиля (`%APPDATA%`) — там ярлык автозапуска. */
  appDataDir: string;
  /** Каталог рабочего стола — там ярлык программы (если есть). */
  desktopDir?: string | undefined;
  /** Что происходит прямо сейчас — для журнала и строки в интерфейсе. */
  report?: (message: string) => void;
}): Promise<{ ok: true; removed: boolean; warning?: string | undefined } | { ok: false; error: string }> {
  const report = opts.report ?? (() => {});
  const warnings: string[] = [];
  try {
    const dirs = findLegacyInstallDirs({ appDir: opts.appDir, registryDir: opts.registryDir });
    if (dirs.length > 0) {
      report('Останавливаю прежнюю программу…');
      for (const dir of dirs) {
        const stop = await stopValentinkiProcesses(dir);
        if (!stop.ok) warnings.push(stop.error);
      }
      // Менеджер по имени: он мог остаться запущенным из прежнего каталога.
      const stopByName = await stopValentinki(VALENTINKI_PROCESS_NAME);
      if (!stopByName.ok) warnings.push(stopByName.error);

      report('Убираю прежнюю программу…');
      for (const dir of dirs) {
        const removed = await removeValentinkiInstallDir(dir);
        if (!removed.ok) {
          warnings.push(removed.error);
          continue;
        }
        // Снос неполный (файлы держал процесс) — говорим правду, а не «убрали».
        if (existsSync(join(dir, VALENTINKI_EXE_NAME))) {
          warnings.push(`прежняя программа осталась в ${dir} — снимите её окно и повторите`);
        }
      }
    }
    report('Убираю ярлыки прежней программы…');
    const shortcuts = await removeValentinkiShortcuts({
      appDataDir: opts.appDataDir,
      desktopDir: opts.desktopDir,
    });
    if (shortcuts.warning) warnings.push(shortcuts.warning);

    // Контрольная проверка: после сноса прежней программы быть не должно вовсе.
    const left = findLegacyInstallDirs({ appDir: opts.appDir, registryDir: opts.registryDir });
    if (left.length > 0) {
      warnings.push(`прежняя программа всё ещё на месте: ${left.join('; ')}`);
    }
    return { ok: true, removed: true, warning: warnings.length > 0 ? warnings.join('; ') : undefined };
  } catch (e) {
    return { ok: false, error: `не удалось убрать прежнюю программу «Валентинки»: ${String(e)}` };
  }
}
