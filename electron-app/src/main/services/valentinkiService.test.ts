import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  findLegacyInstallDirs,
  matricarmzInstallDir,
  resolveValentinkiInstall,
  valentinkiInstallDir,
  valentinkiLegacyInstallDir,
  valentinkiSettingsPath,
} from './valentinkiLegacy.js';
import {
  VALENTINKI_AUTO_NEON_MODE,
  chooseValentinkiLegacy,
  getValentinkiState,
  launchValentinkiNative,
  prepareValentinkiNative,
  readValentinkiNativeMarker,
  writeValentinkiSettings,
  type ValentinkiNativeEnv,
  type ValentinkiNativePaths,
} from './valentinkiService.js';

/**
 * Праздничное оформление в нативном виде (переход на натив, 21.12.2026).
 *
 * Проверяется главное правило фазы: **натив не включается, пока на машине стоит прежняя
 * отдельная программа и оператор не выбрал, что с ней делать**. Второй источник оформления
 * на одной машине — это ровно то, чего переход запрещает.
 *
 * Окружение подменяется целиком: настоящий оверлей (электрон), настоящий реестр и настоящий
 * снос в тест не лезут.
 */

type FakeEnv = ValentinkiNativeEnv & {
  calls: string[];
  overlayRunning: boolean;
};

function fakeEnv(opts: { legacyRunning?: boolean; registryDir?: string; removeFails?: boolean } = {}): FakeEnv {
  const calls: string[] = [];
  const env: FakeEnv = {
    calls,
    overlayRunning: false,
    startOverlay: async () => {
      calls.push('startOverlay');
      env.overlayRunning = true;
      return { ok: true };
    },
    stopOverlay: () => {
      calls.push('stopOverlay');
      env.overlayRunning = false;
    },
    overlayStatus: () => ({
      running: env.overlayRunning,
      visible: env.overlayRunning,
      reason: env.overlayRunning ? 'ok' : 'выключено',
    }),
    readRegistryInstallDir: async () => opts.registryDir ?? '',
    probeProcess: async () => ({ running: opts.legacyRunning ?? false }),
    removeLegacy: async (args) => {
      calls.push('removeLegacy');
      if (opts.removeFails) return { ok: false, error: 'не удалось снести прежнюю установку «Валентинок»' };
      // Настоящий снос: файлы программы исчезают с диска — иначе контрольная проверка
      // в сервисе увидит «прежняя программа осталась» и откажется поднимать натив.
      for (const dir of findLegacyInstallDirs({ appDir: args.appDir, registryDir: args.registryDir })) {
        rmSync(dir, { recursive: true, force: true });
      }
      return { ok: true, removed: true };
    },
  };
  return env;
}

let localAppDataBackup: string | undefined;
let fakeLocalAppData = '';
let userDataDir = '';
let appDir = '';
let paths: ValentinkiNativePaths;

beforeEach(() => {
  localAppDataBackup = process.env.LOCALAPPDATA;
  fakeLocalAppData = mkdtempSync(join(tmpdir(), 'valentinki-native-'));
  process.env.LOCALAPPDATA = fakeLocalAppData;
  userDataDir = mkdtempSync(join(tmpdir(), 'valentinki-userdata-'));
  appDir = join(fakeLocalAppData, 'Programs', 'MatricaRMZ');
  mkdirSync(appDir, { recursive: true });
  paths = {
    appDir,
    userDataDir,
    appDataDir: join(fakeLocalAppData, 'Roaming'),
    desktopDir: join(fakeLocalAppData, 'Desktop'),
  };
});

afterEach(() => {
  if (localAppDataBackup === undefined) delete process.env.LOCALAPPDATA;
  else process.env.LOCALAPPDATA = localAppDataBackup;
  rmSync(fakeLocalAppData, { recursive: true, force: true });
  rmSync(userDataDir, { recursive: true, force: true });
});

/** Прежняя отдельная программа стоит в каталоге установки клиента. */
function installProgram(): string {
  const dir = valentinkiInstallDir(appDir);
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, 'Валентинки.exe');
  writeFileSync(exe, 'MZ');
  return exe;
}

/** Прежняя раскладка (до 07.12.2026): программа стояла рядом с клиентом. */
function installProgramLegacy(): string {
  const dir = valentinkiLegacyInstallDir();
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, 'Валентинки.exe');
  writeFileSync(exe, 'MZ');
  return exe;
}

/** Настройки на машине: файл прежней программы. */
function writeSettings(content = '[festive]\nneon=1\n'): string {
  const path = valentinkiSettingsPath();
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
  return path;
}

describe('нативное оформление: состояние на машине', () => {
  it('прежней программы нет — оформление нативное, решение не принято', async () => {
    const state = await getValentinkiState(paths, fakeEnv());
    expect(state.legacyInstalled).toBe(false);
    expect(state.legacyRunning).toBe(false);
    expect(state.legacyChoice).toBe('');
    expect(state.running).toBe(false);
    expect(state.unavailable).toBe(false);
  });

  it('прежняя программа на месте — это видно в состоянии', async () => {
    installProgram();
    const state = await getValentinkiState(paths, fakeEnv({ legacyRunning: true }));
    expect(state.legacyInstalled).toBe(true);
    expect(state.legacyRunning).toBe(true);
  });
});

describe('нативное оформление: при старте клиента', () => {
  it('прежней программы нет — натив поднимается сразу', async () => {
    const env = fakeEnv();
    const state = await prepareValentinkiNative({ paths, env });
    expect(env.calls).toContain('startOverlay');
    expect(state.running).toBe(true);
  });

  it('прежняя программа стоит, решения нет — натив НЕ поднимается', async () => {
    installProgram();
    const env = fakeEnv();
    const state = await prepareValentinkiNative({ paths, env });
    // Второй источник оформления на одной машине быть не должно.
    expect(env.calls).not.toContain('startOverlay');
    expect(state.running).toBe(false);
    expect(state.legacyInstalled).toBe(true);
    expect(state.legacyChoice).toBe('');
  });

  it('решение «оставить» — натив не поднимается, а программа ведёт оформление сама', async () => {
    installProgram();
    const env = fakeEnv();
    await chooseValentinkiLegacy({ choice: 'keep', paths, env });
    const state = await prepareValentinkiNative({ paths, env });
    expect(env.calls).not.toContain('startOverlay');
    expect(state.legacyChoice).toBe('keep');
    expect(state.running).toBe(false);
  });

  it('решение «заменить» — прежняя программа снесена, натив поднят', async () => {
    installProgram();
    const env = fakeEnv();
    await chooseValentinkiLegacy({ choice: 'replace', paths, env });
    const state = await prepareValentinkiNative({ paths, env });
    expect(env.calls).toContain('removeLegacy');
    expect(state.running).toBe(true);
    expect(state.legacyInstalled).toBe(false);
  });

  it('частичный снос — натив не поднимается, а оператору сказано почему', async () => {
    installProgram();
    const env = fakeEnv({ removeFails: true });
    const res = await chooseValentinkiLegacy({ choice: 'replace', paths, env });
    expect(res.ok).toBe(false);
    expect(env.calls).not.toContain('startOverlay');
  });

  it('прежняя программа стоит в ДВУХ раскладках — сносятся обе', async () => {
    installProgram();
    installProgramLegacy();
    const env = fakeEnv();
    const res = await chooseValentinkiLegacy({ choice: 'replace', paths, env });
    expect(res.ok).toBe(true);
    expect(findLegacyInstallDirs({ appDir })).toEqual([]);
    expect(existsSync(valentinkiInstallDir(appDir))).toBe(false);
    expect(existsSync(valentinkiLegacyInstallDir())).toBe(false);
  });
});

describe('нативное оформление: решение оператора', () => {
  it('«Заменить нативной» — прежняя программа убрана, решение записано', async () => {
    installProgram();
    const env = fakeEnv();
    const res = await chooseValentinkiLegacy({ choice: 'replace', paths, env });
    if (!res.ok) throw new Error(`ожидался успех, а пришло: ${res.error}`);
    expect(res.choice).toBe('replace');
    expect(res.removed).toBe(true);
    expect(res.state.legacyChoice).toBe('replace');
    // Решение живёт в данных клиента, а не в файле настроек прежней программы.
    expect(readValentinkiNativeMarker(userDataDir)?.choice).toBe('replace');
  });

  it('«Оставить отдельную» — натив выключен, в настройки прежней программы не пишем', async () => {
    installProgram();
    const env = fakeEnv();
    const res = await chooseValentinkiLegacy({ choice: 'keep', paths, env });
    if (!res.ok) throw new Error(`ожидался успех, а пришло: ${res.error}`);
    expect(res.choice).toBe('keep');
    expect(res.state.legacyChoice).toBe('keep');
    expect(res.state.running).toBe(false);
    expect(env.calls).toContain('stopOverlay');

    const write = await writeValentinkiSettings({ patch: { fireworks: false }, paths });
    expect(write.ok).toBe(false);
    if (!write.ok) expect(write.error).toContain('не пишет');
  });

  it('настройки при выборе «оставить» не меняются — выбор оператора цел', async () => {
    installProgram();
    const path = writeSettings('[festive]\nfireworks=1\n');
    await chooseValentinkiLegacy({ choice: 'keep', paths, env: fakeEnv() });
    await writeValentinkiSettings({ patch: { fireworks: false }, paths });
    expect(readFileSync(path, 'utf8')).toContain('fireworks=1');
  });
});

describe('нативное оформление: запуск по явному действию', () => {
  it('прежняя программа стоит, решения нет — честный отказ с подсказкой', async () => {
    installProgram();
    const env = fakeEnv();
    const res = await launchValentinkiNative({ paths, env });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('сначала выберите');
    expect(env.calls).not.toContain('startOverlay');
  });

  it('программа оставлена — отказ с честной причиной', async () => {
    installProgram();
    const env = fakeEnv();
    await chooseValentinkiLegacy({ choice: 'keep', paths, env });
    const res = await launchValentinkiNative({ paths, env });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain('нативное оформление выключено');
  });

  it('прежней программы нет — оформление поднимается', async () => {
    const env = fakeEnv();
    const res = await launchValentinkiNative({ paths, env });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.state.running).toBe(true);
  });
});

describe('настройки оформления: дефолт владельца один раз, выбор оператора цел', () => {
  it('дефолт накладывается при первом включении натива', async () => {
    const path = writeSettings('[festive]\n');
    await prepareValentinkiNative({ paths, env: fakeEnv() });
    const text = readFileSync(path, 'latin1');
    expect(text).toContain(`neonmode=${VALENTINKI_AUTO_NEON_MODE}`);
    expect(text).toContain('fwinterval=30');
  });

  it('второй раз дефолт не накладывается — режим оператора не перебивается', async () => {
    const path = writeSettings('[festive]\n');
    await prepareValentinkiNative({ paths, env: fakeEnv() });
    // Оператор выбрал режим сам — натив его не трогает.
    writeFileSync(path, '[festive]\nneonmode=fill\n', 'latin1');
    await prepareValentinkiNative({ paths, env: fakeEnv() });
    expect(readFileSync(path, 'latin1')).toContain('neonmode=fill');
  });

  it('прежняя метка прежнего клиента — дефолты второй раз не накладываются', async () => {
    const path = writeSettings('[festive]\n');
    const markerDir = join(userDataDir, 'Валентинки');
    mkdirSync(markerDir, { recursive: true });
    writeFileSync(join(markerDir, 'installed.json'), JSON.stringify({ version: '1.8.0', defaultsApplied: true }));
    await prepareValentinkiNative({ paths, env: fakeEnv() });
    expect(readFileSync(path, 'latin1')).not.toContain('neonmode=');
  });
});

describe('пути прежней программы', () => {
  it('каталог установки клиента — тот же, что у установщика «Матрицы РМЗ»', () => {
    expect(matricarmzInstallDir({ localAppData: 'C:\\Users\\x\\AppData\\Local' })).toBe(
      join('C:\\Users\\x\\AppData\\Local', 'Programs', 'MatricaRMZ'),
    );
  });

  it('поиск идёт: реестр → каталог клиента → прежний каталог', () => {
    const dir = valentinkiLegacyInstallDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'Валентинки.exe'), 'MZ');
    const location = resolveValentinkiInstall({ appDir, registryDir: '' });
    expect(location.installed).toBe(true);
    expect(location.source).toBe('legacy');
  });

  it('обе раскладки находятся сразу — сносить надо обе', () => {
    installProgram();
    installProgramLegacy();
    const dirs = findLegacyInstallDirs({ appDir });
    expect(dirs.length).toBe(2);
  });
});
