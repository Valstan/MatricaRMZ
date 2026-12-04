import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  VALENTINKI_AUTO_NEON_MODE,
  VALENTINKI_PROCESS_NAME,
  applyValentinkiDefaults,
  ensureValentinkiInstalled,
  getValentinkiState,
  launchValentinki,
  readInstalledMarker,
  setValentinkiNeonMode,
  supportsValentinkiAutoNeon,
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
    // Остановка работающего менеджера: он держит старые файлы.
    stop: async () => {
      calls.push('stop');
      env.running = false;
      return { ok: true };
    },
    // Снятие утилит из папки установки: иначе папку держат и снести её нельзя.
    stopProcesses: async () => {
      calls.push('stopProcesses');
      return { ok: true };
    },
    // Снос прежней установки целиком — «новая вместо старой».
    removeInstallDir: async (installDir) => {
      calls.push('removeInstallDir');
      rmSync(installDir, { recursive: true, force: true });
      return { ok: true };
    },
    // Дефолт владельца: режим неоновой ленты «Автоматически», один ключ и один раз.
    applyDefaults: async () => {
      calls.push('applyDefaults');
      const res = await applyValentinkiDefaults();
      return res;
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
function markInstalled(version: string, defaultsApplied = false): void {
  mkdirSync(supply.workDir, { recursive: true });
  writeFileSync(
    join(supply.workDir, 'installed.json'),
    JSON.stringify({ version, defaultsApplied }),
    'utf8',
  );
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

  it('сборка без режима «Автоматически» — честный признак, а не молчок', async () => {
    const dir = join(fakeLocalAppData, 'Programs', 'Валентинки');
    mkdirSync(dir, { recursive: true });
    // Утилита без строки режима: такую сборку программа не знает.
    writeFileSync(join(dir, 'FestiveBorder.exe'), 'MZ');
    expect(supportsValentinkiAutoNeon(dir)).toBe(false);
    // А с настоящей строкой режима (UTF-16, как в бинаре) — знает.
    writeFileSync(
      join(dir, 'FestiveBorder.exe'),
      Buffer.concat([Buffer.from('MZ'), Buffer.from('Автоматически (смена раз в минуту)', 'utf16le')]),
    );
    expect(supportsValentinkiAutoNeon(dir)).toBe(true);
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
    // Распаковка → стоп менеджера → стоп утилит → снос прежней установки → дефолт →
    // установка → запуск, и ещё запуск: второй экземпляр менеджера только ПОКАЗЫВАЕТ окно
    // уже запущенного.
    expect(env.calls).toEqual([
      'prepare',
      'stop',
      'stopProcesses',
      'removeInstallDir',
      'applyDefaults',
      'install',
      'start',
      'start',
    ]);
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
    expect(env.calls).toEqual([
      'prepare',
      'stop',
      'stopProcesses',
      'removeInstallDir',
      'applyDefaults',
      'install',
      'start',
    ]);
  });

  it('оформление уже стоит и версия та же — ничего не трогаем', async () => {
    installProgram();
    markInstalled('1.7.1');
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('already-installed');
    expect(env.calls).toEqual([]);
  });

  it('оформление поставили не мы — ставим своё: заказ «новая вместо старой»', async () => {
    // Раньше такая машина вечно оставалась «нашей не считается», и новая версия на неё не
    // попадала никогда.
    installProgram();
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('updated');
    expect(env.calls).toContain('removeInstallDir');
    expect(env.calls).toContain('install');
  });

  it('«поставили не мы» — это один раз: версия запомнилась, второй раз не переустанавливаем', async () => {
    installProgram();
    const env = fakeEnv();
    await ensureValentinkiInstalled({ env, supply });
    // Метка должна появиться: без неё клиент считал бы установку «не нашей» и переустанавливал
    // бы программу при каждом запуске.
    expect(readInstalledMarker(supply.workDir)?.version).toBe('1.7.1');
    const env2 = fakeEnv();
    const res = await ensureValentinkiInstalled({ env: env2, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('already-installed');
    expect(env2.calls).toEqual([]);
  });

  it('поставка без манифеста — версию всё равно запоминаем (иначе вечная переустановка)', async () => {
    const env = fakeEnv();
    // Манифеста в архиве нет — версию берём из манифеста поставки в клиенте.
    env.prepare = async (s) => ({ ok: true, setupPath: join(s.workDir, 'Valentinki-Setup.exe'), manifest: null });
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    expect(readInstalledMarker(supply.workDir)?.version).toBe('1.7.1');
  });

  it('в клиенте новее, чем на машине — обновляем оформление', async () => {
    installProgram();
    markInstalled('1.6.0');
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('updated');
    expect(env.calls).toEqual([
      'prepare',
      'stop',
      'stopProcesses',
      'removeInstallDir',
      'applyDefaults',
      'install',
      'start',
    ]);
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

  it('прежняя установка сносится целиком — мусор от старой версии не остаётся', async () => {
    const dir = join(fakeLocalAppData, 'Programs', 'Валентинки');
    installProgram();
    // Файл, которого нет в новой сборке: установщик «Компик» такие оставляет.
    writeFileSync(join(dir, 'Obsolete.exe'), 'MZ');
    markInstalled('1.6.0');
    const env = fakeEnv();
    await ensureValentinkiInstalled({ env, supply });
    expect(existsSync(join(dir, 'Obsolete.exe'))).toBe(false);
    expect(existsSync(join(dir, 'Валентинки.exe'))).toBe(true);
  });

  it('метка не записалась — клиент говорит об этом прямо, а не молчит', async () => {
    // Папка поставки занята файлом: запись метки падает. Сама установка при этом состоялась —
    // и именно это клиент обязан сказать, иначе на следующем запуске программа переустановится
    // «сама по себе», а оператор об этом не узнает.
    writeFileSync(supply.workDir, 'это не папка', 'utf8');
    const env = fakeEnv();
    const messages: string[] = [];
    const res = await ensureValentinkiInstalled({
      env,
      supply,
      onProgress: (p) => messages.push(p.message),
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.warning).toContain('версию запомнить не удалось');
    // Рендер показывает только ПОСЛЕДНЕЕ сообщение — предупреждение обязано быть в нём,
    // иначе следующая строка прогресса его перетрёт.
    const last = messages[messages.length - 1] ?? '';
    expect(last).toContain('версию запомнить не удалось');
  });

  it('без проблем с меткой финальное сообщение остаётся коротким', async () => {
    const env = fakeEnv();
    const messages: string[] = [];
    const res = await ensureValentinkiInstalled({ env, supply, onProgress: (p) => messages.push(p.message) });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.warning).toBeUndefined();
    expect(messages[messages.length - 1]).toBe('Праздничное оформление установлено.');
  });
});

/**
 * Настройки оператора: выбор переживает выкатку.
 *
 * Запись владельца 04.12.2026: «только во время установки включать виджеты один раз, если их
 * пользователь выключил сам — принудительно включать не надо». Значит: стирать настройки
 * нельзя (оператор терял бы свой выбор при каждой выкатке), а дефолт накладывается один раз
 * и только своим ключом.
 */
describe('«Валентинки»: дефолт владельца — один ключ, один раз', () => {
  it('при обновлении настройки НЕ стираются — выбор оператора переживает выкатку', async () => {
    installProgram();
    markInstalled('1.6.0');
    const settings = writeSettings('[festive]\nneon=0\ntree=1\n');
    const env = fakeEnv();
    const res = await ensureValentinkiInstalled({ env, supply });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.action).toBe('updated');
    expect(existsSync(settings)).toBe(true);
    const after = readFileSync(settings, 'utf8');
    // Выбор оператора на месте, а режим ленты — наш.
    expect(after).toContain('neon=0');
    expect(after).toContain('tree=1');
    expect(after).toContain(`neonmode=${VALENTINKI_AUTO_NEON_MODE}`);
  });

  it('выключенное оператором не включается — клиент пишет только режим ленты', async () => {
    const settings = writeSettings('[app]\nwidget=0\nautostart=0\n\n[festive]\nneon=0\n');
    const env = fakeEnv();
    await ensureValentinkiInstalled({ env, supply });
    const after = readFileSync(settings, 'utf8');
    expect(after).toContain('widget=0');
    expect(after).toContain('autostart=0');
    expect(after).toContain('neon=0');
    expect(after).toContain(`neonmode=${VALENTINKI_AUTO_NEON_MODE}`);
  });

  it('дефолт накладывается один раз — второй раз ключ не трогается', async () => {
    installProgram();
    markInstalled('1.6.0');
    const settings = writeSettings('[festive]\nneon=1\nneonmode=fill\n');
    const env = fakeEnv();
    await ensureValentinkiInstalled({ env, supply });
    // Первый раз — наложили.
    expect(readFileSync(settings, 'utf8')).toContain('neonmode=auto');
    // Оператор выбрал другое — клиент второй раз не навязывает своё.
    writeFileSync(settings, '[festive]\nneon=1\nneonmode=waves\n', 'utf8');
    const env2 = fakeEnv();
    await ensureValentinkiInstalled({ env: env2, supply });
    expect(env2.calls).not.toContain('applyDefaults');
    expect(readFileSync(settings, 'utf8')).toContain('neonmode=waves');
  });

  it('метка «дефолты применены» живёт рядом с версией — в одном файле', async () => {
    const env = fakeEnv();
    env.prepare = async (s) => ({
      ok: true,
      setupPath: join(s.workDir, 'Valentinki-Setup.exe'),
      manifest: { version: '1.7.1', file: 'Valentinki-Setup.exe', sha256: 'abc', size: 1, source: 'x' },
    });
    await ensureValentinkiInstalled({ env, supply });
    const marker = readInstalledMarker(supply.workDir);
    expect(marker?.version).toBe('1.7.1');
    expect(marker?.defaultsApplied).toBe(true);
  });

  it('путь настроек — тот же, что у самой программы', () => {
    expect(valentinkiSettingsPath()).toBe(join(fakeLocalAppData, 'Валентинки', 'settings.ini'));
  });
});

describe('«Валентинки»: запись режима в файл настроек программы', () => {
  it('ключ ставится в секцию [festive]', () => {
    const text = setValentinkiNeonMode('[app]\nwidget=1\n\n[festive]\nneon=1\n', 'auto');
    expect(text).toContain('[festive]');
    expect(text).toContain('neonmode=auto');
    expect(text).toContain('neon=1');
  });

  it('прежнее значение режима заменяется, а не дублируется', () => {
    const text = setValentinkiNeonMode('[festive]\nneon=1\nneonmode=fill\n', 'auto');
    expect(text).toContain('neonmode=auto');
    expect(text).not.toContain('neonmode=fill');
    expect(text.match(/neonmode=/g)?.length).toBe(1);
  });

  it('секции нет — она дописывается', () => {
    const text = setValentinkiNeonMode('[app]\nwidget=1\n', 'auto');
    expect(text).toContain('[festive]');
    expect(text).toContain('neonmode=auto');
  });

  it('остальные строки файла не меняются', () => {
    const src = '[app]\nfocus=1\nwidget=1\n\n[widget]\nfont=Segoe UI\nfg=#FFFF00\n\n[festive]\nmode=on\n\n[meta]\nschema=6\n';
    const text = setValentinkiNeonMode(src, 'auto');
    expect(text).toContain('font=Segoe UI');
    expect(text).toContain('fg=#FFFF00');
    expect(text).toContain('schema=6');
    expect(text).toContain('mode=on');
  });

  it('настоящая запись в файл программы: ключ есть, чужие значения целы', async () => {
    const settings = writeSettings('[app]\nfocus=0\nwidget=0\n\n[festive]\nneon=0\nfireworks=1\n');
    const res = await applyValentinkiDefaults();
    expect(res.ok).toBe(true);
    const after = readFileSync(settings, 'utf8');
    expect(after).toContain('focus=0');
    expect(after).toContain('widget=0');
    expect(after).toContain('neon=0');
    expect(after).toContain('fireworks=1');
    expect(after).toContain('neonmode=auto');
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
