import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type {
  ValentinkiLaunchResult,
  ValentinkiOutcome,
  ValentinkiPhase,
  ValentinkiProgress,
  ValentinkiState,
} from '@matricarmz/shared';

import { downloadToFileWithProgress } from './netFetch.js';

/**
 * «Валентинки» — отдельная программа агента «Компик» (менеджер + утилиты) на машине оператора.
 *
 * Кнопка в окне обслуживания должна делать ровно три вещи: проверить, установлена ли программа,
 * и — если да — просто её открыть; если нет — тихо поставить и открыть. Всё это делает клиент,
 * поэтому здесь нужен честный ответ по каждому шагу: «установлена / не установлена», «запущена /
 * не запущена». Наличие файла и наличие процесса — разные вещи: если файла нет, а процесс висит
 * (установка в другой папке), второй экземпляр запускать нельзя.
 *
 * Ставится программа в профиль пользователя (`%LOCALAPPDATA%\Programs\Валентинки`), а не в
 * `Program Files`, поэтому права администратора не нужны — пункт открыт любому вошедшему,
 * как и остальные клиентские операции.
 */

/** Установщик — из релизов репозитория агента «Компик» (заказ владельца 30.11.2026). */
export const VALENTINKI_INSTALLER_URL =
  'https://github.com/Valstan/kompik-releases/releases/latest/download/Valentinki-Setup.exe';
export const VALENTINKI_FOLDER_NAME = 'Валентинки';
export const VALENTINKI_EXE_NAME = 'Валентинки.exe';
/** Имя процесса менеджера — без расширения, как его видит `Get-Process`. */
export const VALENTINKI_PROCESS_NAME = 'Валентинки';
/** Ключ тихой установки установщика «Компик» (`Setup.cs`): `--install "<папка>"`. */
export const VALENTINKI_INSTALL_KEY = '--install';
/** Сколько ждём завершения установщика. */
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
/** Сколько ждём появления процесса менеджера после запуска. */
const LAUNCH_VERIFY_TIMEOUT_MS = 20_000;

/** Куда кладём скачанный установщик. Не папка установки клиента: её целиком переписывает
 *  автообновление, а установщик там не нужен ни секунды. */
function tempWorkDir(): string {
  return join(tmpdir(), 'MatricaRMZ-Valentinki');
}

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
 * Скачать установщик во временную папку. Проверка «файл пришёл и это исполняемый файл» — здесь:
 * битый файл запускать нельзя, оператор увидел бы «ничего не произошло».
 */
export async function downloadValentinkiInstaller(
  destPath: string,
  onProgress?: (transferred: number, total: number | null) => void,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await downloadToFileWithProgress(VALENTINKI_INSTALLER_URL, destPath, {
    attempts: 2,
    timeoutMs: 180_000,
    onProgress: (transferred, total) => onProgress?.(transferred, total),
  });
  if (!res.ok) {
    return {
      ok: false,
      error:
        res.error === 'offline'
          ? 'нет связи с интернетом — установщик скачать не удалось'
          : `не удалось скачать установщик: ${res.error}`,
    };
  }
  const checked = await isExecutableFile(destPath);
  if (!checked.ok) return checked;
  return { ok: true };
}

/** Похоже ли на PE-файл (сигнатура `MZ`) и не пустой ли. */
async function isExecutableFile(path: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const st = await stat(path);
    if (!st.isFile() || st.size < 10_000) {
      return { ok: false, error: 'скачался нерабочий файл установщика — установка невозможна' };
    }
    const handle = await open(path, 'r');
    try {
      const head = Buffer.alloc(2);
      await handle.read(head, 0, 2, 0);
      if (head.toString('latin1') !== 'MZ') {
        return { ok: false, error: 'скачался не исполняемый файл — установка невозможна' };
      }
    } finally {
      await handle.close();
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `не удалось проверить файл установщика: ${String(e)}` };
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

export type { ValentinkiLaunchResult, ValentinkiOutcome, ValentinkiPhase, ValentinkiProgress, ValentinkiState };

/**
 * Окружение, через которое сервис говорит с машиной. По умолчанию — настоящее; тесты подставляют
 * своё, чтобы обе ветки («есть»/«нет») проверялись без скачивания и без установки по-настоящему.
 */
export type ValentinkiEnv = {
  probeProcess: (processName: string) => Promise<ProcessProbe>;
  download: (destPath: string, onProgress?: (transferred: number, total: number | null) => void) => Promise<{ ok: true } | { ok: false; error: string }>;
  install: (installerPath: string, installDir: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  start: (exePath: string) => Promise<{ ok: true } | { ok: false; error: string }>;
};

const REAL_ENV: ValentinkiEnv = {
  probeProcess: probeProcess,
  download: downloadValentinkiInstaller,
  install: runSilentInstall,
  start: startValentinki,
};

export async function getValentinkiState(env: ValentinkiEnv = REAL_ENV): Promise<ValentinkiState> {
  const exePath = valentinkiExePath();
  const probe = await env.probeProcess(VALENTINKI_PROCESS_NAME);
  return {
    installed: existsSync(exePath),
    running: probe.running,
    exePath,
    installDir: valentinkiInstallDir(),
  };
}

function progressText(transferred: number, total: number | null): string {
  if (!total || total <= 0) return 'Скачиваю установщик…';
  const pct = Math.min(99, Math.floor((transferred / total) * 100));
  return `Скачиваю установщик… ${pct}%`;
}

/**
 * Полный сценарий нажатия: проверить → запустить или поставить тихо → запустить.
 *
 * Ни одного вопроса оператору: программа ставится в профиль пользователя и поднимается сама.
 * Всё, что происходит, отдаётся в `onProgress`, чтобы в окне было видно «проверяю… / ставлю…».
 */
export async function launchValentinki(
  opts: { env?: Partial<ValentinkiEnv>; onProgress?: (p: ValentinkiProgress) => void } = {},
): Promise<ValentinkiLaunchResult> {
  const env: ValentinkiEnv = { ...REAL_ENV, ...opts.env };
  const report = opts.onProgress ?? (() => {});
  const fail = (error: string, phase: ValentinkiPhase = 'error'): ValentinkiLaunchResult => {
    report({ phase, message: error });
    return { ok: false, error, phase };
  };

  report({ phase: 'checking', message: 'Проверяю, установлена ли программа…' });
  const state = await getValentinkiState(env);

  if (state.running) {
    report({ phase: 'done', message: 'Программа уже запущена — второй раз не открываю.' });
    return { ok: true, outcome: 'already-running', state };
  }

  let installedNow = false;
  let exePath = state.exePath;

  if (!state.installed) {
    report({ phase: 'downloading', message: 'Программа не установлена — скачиваю установщик…' });
    const workDir = tempWorkDir();
    const installerPath = join(workDir, 'Valentinki-Setup.exe');
    try {
      await mkdir(workDir, { recursive: true });
    } catch (e) {
      return fail(`не удалось подготовить временную папку для установщика: ${String(e)}`);
    }

    const downloaded = await env.download(installerPath, (transferred, total) => {
      report({ phase: 'downloading', message: progressText(transferred, total) });
    });
    if (!downloaded.ok) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
      return fail(downloaded.error, 'downloading');
    }

    report({ phase: 'installing', message: 'Устанавливаю программу…' });
    const installed = await env.install(installerPath, state.installDir);
    if (!installed.ok) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
      return fail(installed.error, 'installing');
    }
    installedNow = true;

    // Установщик отчитался «готово», а программы на месте нет — так бывает, когда установщик
    // принял ключ, но ничего не положил. Ловим это здесь, а не словами «запущено».
    if (!existsSync(exePath)) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
      return fail('установщик отработал, но программа не появилась', 'installing');
    }

    // Установщик сам запускает менеджер — второй раз запускать нельзя.
    const afterInstall = await env.probeProcess(VALENTINKI_PROCESS_NAME);
    if (!afterInstall.running) {
      report({ phase: 'launching', message: 'Запускаю программу…' });
      const started = await env.start(exePath);
      if (!started.ok) {
        await rm(workDir, { recursive: true, force: true }).catch(() => {});
        return fail(started.error, 'launching');
      }
    }
    // Установщик на диске больше не нужен — и в папку установки клиента мы не пишем ничего.
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  } else {
    report({ phase: 'launching', message: 'Запускаю программу…' });
    const started = await env.start(exePath);
    if (!started.ok) return fail(started.error, 'launching');
  }

  // Обещание «программа запущена» проверяем по факту появления процесса, а не по факту
  // успешного `spawn` — правило из грабли M214.
  const running = await waitForProcess(env.probeProcess, VALENTINKI_PROCESS_NAME, LAUNCH_VERIFY_TIMEOUT_MS);
  if (!running) {
    return fail('программа не запустилась: процесс не появился');
  }

  const finalState: ValentinkiState = { installed: true, running: true, exePath, installDir: state.installDir };
  report({ phase: 'done', message: 'Программа запущена.' });
  return { ok: true, outcome: installedNow ? 'installed-and-launched' : 'launched', state: finalState };
}
