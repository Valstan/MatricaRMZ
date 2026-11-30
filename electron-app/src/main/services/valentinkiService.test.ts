import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  VALENTINKI_INSTALLER_URL,
  VALENTINKI_PROCESS_NAME,
  getValentinkiState,
  launchValentinki,
  type ValentinkiEnv,
  type ValentinkiProgress,
} from './valentinkiService.js';

/**
 * «Валентинки» на машине оператора (промт КАРМАНА #268).
 *
 * Проверяются ОБЕ ветки: программа уже стоит (нажатие ничего не качает и просто открывает её) и
 * программы нет (нажатие качает установщик, ставит тихо и открывает). Окружение подменяется целиком:
 * настоящая сеть, настоящий установщик и настоящий процесс в тест не лезут.
 */

type FakeEnv = ValentinkiEnv & {
  calls: string[];
  running: boolean;
};

function fakeEnv(opts: { running?: boolean } = {}): FakeEnv {
  const calls: string[] = [];
  const env: FakeEnv = {
    calls,
    running: opts.running ?? false,
    probeProcess: async () => ({ running: env.running }),
    download: async (destPath) => {
      calls.push('download');
      // Настоящий PE-заголовок: сервис проверяет, что скачался исполняемый файл.
      const buf = Buffer.alloc(20_000);
      buf.write('MZ', 0, 'latin1');
      writeFileSync(destPath, buf);
      return { ok: true };
    },
    install: async (_installerPath, installDir) => {
      calls.push('install');
      mkdirSync(installDir, { recursive: true });
      writeFileSync(join(installDir, 'Валентинки.exe'), 'MZ');
      return { ok: true };
    },
    start: async () => {
      calls.push('start');
      env.running = true;
      return { ok: true };
    },
  };
  return env;
}

let localAppDataBackup: string | undefined;
let fakeLocalAppData = '';

beforeEach(() => {
  localAppDataBackup = process.env.LOCALAPPDATA;
  fakeLocalAppData = mkdtempSync(join(tmpdir(), 'valentinki-test-'));
  process.env.LOCALAPPDATA = fakeLocalAppData;
});

afterEach(() => {
  if (localAppDataBackup === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = localAppDataBackup;
  rmSync(fakeLocalAppData, { recursive: true, force: true });
});

/** Программа стоит в папке установки. */
function installProgram(): string {
  const dir = join(fakeLocalAppData, 'Programs', 'Валентинки');
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, 'Валентинки.exe');
  writeFileSync(exe, 'MZ');
  return exe;
}

describe('«Валентинки»: состояние на машине', () => {
  it('программа не установлена — честный ответ «нет»', async () => {
    const state = await getValentinkiState(fakeEnv());
    expect(state.installed).toBe(false);
    expect(state.running).toBe(false);
    expect(state.installDir).toBe(join(fakeLocalAppData, 'Programs', 'Валентинки'));
    expect(state.exePath.endsWith('Валентинки.exe')).toBe(true);
  });

  it('программа установлена — наличие файла и работающий процесс различаются', async () => {
    installProgram();
    const state = await getValentinkiState(fakeEnv({ running: true }));
    expect(state.installed).toBe(true);
    expect(state.running).toBe(true);
  });
});

describe('«Валентинки»: нажатие в окне обслуживания', () => {
  it('программа уже запущена — второй раз не запускаем', async () => {
    const env = fakeEnv({ running: true });
    const res = await launchValentinki({ env });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.outcome).toBe('already-running');
    // Ничего не качаем и не запускаем — копия не плодится.
    expect(env.calls).toEqual([]);
  });

  it('программа установлена, но не запущена — просто запускаем, ничего не качая', async () => {
    installProgram();
    const env = fakeEnv();
    const res = await launchValentinki({ env });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.outcome).toBe('launched');
    expect(env.calls).toEqual(['start']);
  });

  it('программы нет — качаем установщик, ставим тихо и запускаем', async () => {
    const env = fakeEnv();
    const phases: ValentinkiProgress['phase'][] = [];
    const res = await launchValentinki({ env, onProgress: (p) => phases.push(p.phase) });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.outcome).toBe('installed-and-launched');
      expect(res.state.installed).toBe(true);
      expect(res.state.running).toBe(true);
    }
    expect(env.calls).toEqual(['download', 'install', 'start']);
    // Оператор видит ход дела: проверка → скачивание → установка → запуск → готово.
    expect(phases).toContain('checking');
    expect(phases).toContain('downloading');
    expect(phases).toContain('installing');
    expect(phases).toContain('launching');
    expect(phases[phases.length - 1]).toBe('done');
  });

  it('скачанный установщик после установки не остаётся на диске', async () => {
    const env = fakeEnv();
    await launchValentinki({ env });
    const workDir = join(tmpdir(), 'MatricaRMZ-Valentinki');
    expect(existsSync(workDir)).toBe(false);
  });

  it('сеть недоступна — понятная причина, а не запуск битого файла', async () => {
    const env = fakeEnv();
    env.download = async () => {
      env.calls.push('download');
      return { ok: false, error: 'нет связи с интернетом — установщик скачать не удалось' };
    };
    const res = await launchValentinki({ env });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('нет связи с интернетом');
      expect(res.phase).toBe('downloading');
    }
    // Установщик не запускали — нечего ставить.
    expect(env.calls).toEqual(['download']);
  });

  it('установщик отработал, а программы нет — так и говорим', async () => {
    const env = fakeEnv();
    env.install = async () => ({ ok: true });
    const res = await launchValentinki({ env });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('программа не появилась');
  });

  it('установщик упал — причина видна оператору', async () => {
    const env = fakeEnv();
    env.install = async () => ({ ok: false, error: 'установщик закончил с кодом 1' });
    const res = await launchValentinki({ env });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('кодом 1');
      expect(res.phase).toBe('installing');
    }
  });
});

describe('«Валентинки»: константы по заказу владельца', () => {
  it('установщик качается с релизов «Компик» и ставится ключом --install', () => {
    expect(VALENTINKI_INSTALLER_URL).toBe(
      'https://github.com/Valstan/kompik-releases/releases/latest/download/Valentinki-Setup.exe',
    );
    expect(VALENTINKI_PROCESS_NAME).toBe('Валентинки');
  });
});
