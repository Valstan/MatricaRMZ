import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  VALENTINKI_PROCESS_NAME,
  ensureValentinkiInstalled,
  getValentinkiState,
  launchValentinki,
  resetValentinkiSettings,
  valentinkiSettingsPath,
  valentinkiSupply,
  type ValentinkiEnv,
  type ValentinkiProgress,
  type ValentinkiSupply,
} from './valentinkiService.js';

/**
 * «Валентинки» на машине оператора (промт КАРМАНА #285).
 *
 * Поставка едет ВНУТРИ клиента: установщик лежит в ресурсах под паролем и распаковывается на
 * машине. Проверяются ОБЕ ветки: оформление уже стоит (нажатие ничего не ставит, только
 * показывает окно) и оформления нет (нажатие достаёт установщик из поставки, ставит тихо и
 * открывает окно). Окружение подменяется целиком: настоящая сеть, настоящий установщик и
 * настоящий процесс в тест не лезут — и сети тут вообще нет.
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
    prepare: async (supply) => {
      calls.push('prepare');
      if (!supply.archivePath) {
        return { ok: false, error: 'поставка «Валентинок» не входит в эту сборку клиента' };
      }
      return { ok: true, setupPath: join(supply.workDir, 'Valentinki-Setup.exe'), manifest: null };
    },
    install: async (_setupPath, installDir) => {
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
    // Остановка работающего менеджера: он держит старые файлы и старые настройки.
    stop: async () => {
      calls.push('stop');
      env.running = false;
      return { ok: true };
    },
    // Сброс настроек: файл стирается, программа возьмёт дефолты из своего кода.
    resetSettings: async () => {
      calls.push('reset');
      const path = valentinkiSettingsPath();
      if (!existsSync(path)) return { ok: true, removed: false };
      rmSync(path, { force: true });
      return { ok: true, removed: true };
    },
  };
  return env;
}

let localAppDataBackup: string | undefined;
let fakeLocalAppData = '';
let supplyDir = '';
let supply: ValentinkiSupply;

beforeEach(() => {
  localAppDataBackup = process.env.LOCALAPPDATA;
  fakeLocalAppData = mkdtempSync(join(tmpdir(), 'valentinki-test-'));
  process.env.LOCALAPPDATA = fakeLocalAppData;
  supplyDir = mkdtempSync(join(tmpdir(), 'valentinki-supply-'));
  const manifestPath = join(supplyDir, 'valentinki-supply.json');
  writeFileSync(
    manifestPath,
    JSON.stringify({ version: '1.7.1', file: 'Valentinki-Setup.exe', sha256: 'abc', size: 1, source: 'x' }),
    'utf8',
  );
  supply = {
    archivePath: join(supplyDir, 'valentinki.zip'),
    manifestPath,
    workDir: join(supplyDir, 'work'),
    password: '111',
  };
});

afterEach(() => {
  if (localAppDataBackup === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = localAppDataBackup;
  rmSync(fakeLocalAppData, { recursive: true, force: true });
  rmSync(supplyDir, { recursive: true, force: true });
});

/** Оформление стоит в папке установки. */
function installProgram(): string {
  const dir = join(fakeLocalAppData, 'Programs', 'Валентинки');
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, 'Валентинки.exe');
  writeFileSync(exe, 'MZ');
  return exe;
}

/** Пометка «мы ставили» — с версией, которая сейчас на машине. */
function markInstalled(version: string): void {
  mkdirSync(supply.workDir, { recursive: true });
  writeFileSync(join(supply.workDir, 'installed.json'), JSON.stringify({ version }), 'utf8');
}

/** Настройки на машине: файл в профиле, как его пишет сама программа. */
function writeSettings(content = '[festive]\nneon=1\n'): string {
  const dir = join(fakeLocalAppData, 'Валентинки');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'settings.ini');
  writeFileSync(path, content, 'utf8');
  return path;
}

describe('«Валентинки»: состояние на машине', () => {
  it('оформления нет — честный ответ «нет»', async () => {
    const state = await getValentinkiState({ env: fakeEnv(), supply });
    expect(state.installed).toBe(false);
    expect(state.running).toBe(false);
    expect(state.installDir).toBe(join(fakeLocalAppData, 'Programs', 'Валентинки'));
    expect(state.exePath.endsWith('Валентинки.exe')).toBe(true);
  });

  it('оформление установлено — наличие файла и работающий процесс различаются', async () => {
    installProgram();
    const state = await getValentinkiState({ env: fakeEnv({ running: true }), supply });
    expect(state.installed).toBe(true);
    expect(state.running).toBe(true);
  });

  it('состояние знает про поставку в клиенте и про установленную версию', async () => {
    const state = await getValentinkiState({ env: fakeEnv(), supply });
    expect(state.supplyAvailable).toBe(true);
    expect(state.supplyVersion).toBe('1.7.1');
    expect(state.installedVersion).toBe('');
  });

  it('на десктопе оформление доступно — «недоступно» бывает только на планшете', async () => {
    const state = await getValentinkiState({ env: fakeEnv(), supply });
    expect(state.unavailable).toBe(false);
    expect(state.unavailableReason).toBe('');
  });
});

describe('«Валентинки»: нажатие в окне обслуживания и в настройках', () => {
  it('оформление уже работает — заново не ставим, окно настроек показываем', async () => {
    installProgram();
    const env = fakeEnv({ running: true });
    const res = await launchValentinki({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.outcome).toBe('already-running');
    // Ничего не ставим и не качаем — но окно настроек показать надо.
    expect(env.calls).toEqual(['start']);
  });

  it('оформление установлено, но не запущено — просто открываем окно', async () => {
    installProgram();
    const env = fakeEnv();
    const res = await launchValentinki({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.outcome).toBe('launched');
    expect(env.calls).toEqual(['start']);
  });

  it('оформления нет — достаём установщик из поставки, ставим тихо и открываем окно', async () => {
    const env = fakeEnv();
    const phases: ValentinkiProgress['phase'][] = [];
    const res = await launchValentinki({ env, supply, onProgress: (p) => phases.push(p.phase) });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.outcome).toBe('installed-and-launched');
      expect(res.state.installed).toBe(true);
      expect(res.state.running).toBe(true);
    }
    // Распаковка → остановка прежней программы → установка → сброс настроек → запуск,
    // и ещё запуск: второй экземпляр менеджера только ПОКАЗЫВАЕТ окно уже запущенного.
    expect(env.calls).toEqual(['prepare', 'stop', 'install', 'reset', 'start', 'start']);
    // Оператор видит ход дела: проверка → распаковка поставки → установка → запуск → готово.
    expect(phases).toContain('checking');
    expect(phases).toContain('preparing');
    expect(phases).toContain('installing');
    expect(phases).toContain('launching');
    expect(phases[phases.length - 1]).toBe('done');
  });

  it('поставки в сборке нет — понятная причина, а не тишина', async () => {
    const env = fakeEnv();
    const res = await launchValentinki({ env, supply: { ...supply, archivePath: '', manifestPath: '' } });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('поставка «Валентинок» не входит в эту сборку клиента');
      expect(res.phase).toBe('preparing');
    }
    // Установщик не запускали — нечего ставить.
    expect(env.calls).toEqual(['prepare']);
  });

  it('установщик упал — причина видна оператору', async () => {
    const env = fakeEnv();
    env.install = async () => ({ ok: false, error: 'установщик закончил с кодом 1' });
    const res = await launchValentinki({ env, supply });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('кодом 1');
      expect(res.phase).toBe('installing');
    }
  });

  it('установщик отработал, а программы нет — так и говорим', async () => {
    const env = fakeEnv();
    env.install = async () => ({ ok: true });
    const res = await launchValentinki({ env, supply });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('программа не появилась');
  });
});

describe('«Валентинки»: постановка при старте клиента', () => {
  it('в сборке для разработки поставки нет — молча выходим, парк не трогаем', async () => {
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply: { ...supply, archivePath: '', manifestPath: '' } });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('no-supply');
    expect(env.calls).toEqual([]);
  });

  it('оформления нет — ставим при первом запуске и запускаем', async () => {
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('installed');
    expect(env.calls).toEqual(['prepare', 'stop', 'install', 'reset', 'start']);
  });

  it('оформление уже стоит — ничего не трогаем', async () => {
    installProgram();
    markInstalled('1.7.1');
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('already-installed');
    expect(env.calls).toEqual([]);
  });

  it('оформление поставили не мы — свою копию не навязываем', async () => {
    installProgram();
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('already-installed');
    expect(env.calls).toEqual([]);
  });

  it('в клиенте новее, чем на машине — обновляем оформление', async () => {
    installProgram();
    markInstalled('1.6.0');
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('updated');
    expect(env.calls).toEqual(['prepare', 'stop', 'install', 'reset', 'start']);
  });

  it('установка не удалась — клиент говорит об этом прямо', async () => {
    const env = fakeEnv();
    env.install = async () => ({ ok: false, error: 'установщик закончил с кодом 1' });
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('кодом 1');
      expect(res.action).toBe('failed');
    }
  });
});

/**
 * Переустановка «Валентинок» со стиранием настроек.
 *
 * Запись владельца 02.12.2026: «установка Матрицы переустановит Валентинки с новыми
 * настройками — то есть удалит их и поставит по новой, с новыми настройками и дефолтами».
 * Настройки лежат в профиле, а программа обновление переживает, поэтому без сброса старая
 * сборка оставила бы старые значения и новые дефолты не применились бы.
 */
describe('«Валентинки»: переустановка стирает настройки, чтобы применились дефолты', () => {
  it('при обновлении настройки стираются — дефолты новой сборки применяются', async () => {
    installProgram();
    markInstalled('1.6.0');
    const settings = writeSettings('[festive]\nneon=0\ntree=1\n');
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('updated');
    expect(existsSync(settings)).toBe(false);
  });

  it('если программу не переустанавливаем — настройки оператора остаются', async () => {
    installProgram();
    markInstalled('1.7.1');
    const settings = writeSettings('[festive]\nneon=0\n');
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('already-installed');
    expect(existsSync(settings)).toBe(true);
  });

  it('работающего менеджера останавливают до установки — иначе он вернёт старые настройки', async () => {
    installProgram();
    markInstalled('1.6.0');
    const env = fakeEnv({ running: true });
    await ensureValentinkiInstalled({ env, supply });
    expect(env.calls.indexOf('stop')).toBeLessThan(env.calls.indexOf('install'));
    expect(env.calls.indexOf('reset')).toBeLessThan(env.calls.indexOf('start'));
  });

  it('сброс настроек: файл стирается, второй раз — уже нечего стирать', async () => {
    const settings = writeSettings();
    const first = await resetValentinkiSettings();
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.removed).toBe(true);
    expect(existsSync(settings)).toBe(false);
    const second = await resetValentinkiSettings();
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.removed).toBe(false);
  });

  it('путь настроек — тот же, что у самой программы', () => {
    expect(valentinkiSettingsPath()).toBe(join(fakeLocalAppData, 'Валентинки', 'settings.ini'));
  });
});

describe('«Валентинки»: где искать поставку', () => {
  it('поставка ищется в ресурсах клиента, распаковка — в папке данных клиента', () => {
    const found = valentinkiSupply(join(fakeLocalAppData, 'userdata'));
    expect(found.workDir).toBe(join(fakeLocalAppData, 'userdata', 'Валентинки'));
    expect(found.password).toBe('111');
  });

  it('имя процесса менеджера — кириллическое, как его видит Get-Process', () => {
    expect(VALENTINKI_PROCESS_NAME).toBe('Валентинки');
  });
});

describe('«Валентинки»: установленная версия запоминается', () => {
  it('после установки клиент знает, какую версию поставил', async () => {
    const env = fakeEnv();
    env.prepare = async (s) => ({
      ok: true,
      setupPath: join(s.workDir, 'Valentinki-Setup.exe'),
      manifest: { version: '1.7.1', file: 'Valentinki-Setup.exe', sha256: 'abc', size: 1, source: 'x' },
    });
    await ensureValentinkiInstalled({ env, supply });
    const marker = JSON.parse(readFileSync(join(supply.workDir, 'installed.json'), 'utf8'));
    expect(marker.version).toBe('1.7.1');
  });
});
