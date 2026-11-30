import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Кнопка «Валентинки» в окне обслуживания клиента (промт КАРМАНА #268).
 *
 * Сторож держит связку целиком: кнопка в окне → IPC → сервис → честное состояние оператору.
 * Проверки по строкам файлов — потому что поломки тут не в алгоритме, а в «проводка есть,
 * а кнопки нет» (или наоборот): такое молча разъезжается, пока не придёт оператор с парка.
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

const SERVICE = src('./valentinkiService.ts');
const DIALOG = src('../../renderer/src/ui/components/ClientOpsDialog.tsx');
const IPC = src('../ipc/register/clientOps.ts');
const PRELOAD = src('../../preload/index.ts');
const TYPES = src('../../../../shared/src/ipc/types.ts');

/** Тело функции — между её объявлением и следующей экспортируемой функцией. */
function functionBody(text: string, name: string): string {
  const start = text.indexOf(`export async function ${name}`);
  if (start < 0) return '';
  const rest = text.slice(start + 1);
  const next = rest.search(/\nexport (async )?function /);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('кнопка «Валентинки» живёт в окне обслуживания', () => {
  it('пункт есть в окне и жмёт запускающий сценарий', () => {
    expect(DIALOG).toContain('💌 Валентинки');
    expect(DIALOG).toContain('window.matrica.clientOps.valentinki.launch()');
    expect(DIALOG).toContain('window.matrica.clientOps.valentinki.status()');
  });

  it('состояние и причина ошибки видны в том же окне, где нажали', () => {
    // Не плашкой поверх, а в окне: оператор должен видеть «проверяю… / ставлю…» и причину отказа.
    expect(DIALOG).toContain('valentinkiStatus');
    expect(DIALOG).toContain('valentinkiError');
    expect(DIALOG).toMatch(/clientOps\.valentinki\.onProgress/);
  });

  it('проводка IPC на месте с обеих сторон', () => {
    expect(IPC).toContain('clientOps:valentinki:status');
    expect(IPC).toContain('clientOps:valentinki:launch');
    expect(IPC).toContain('clientOps:valentinki:progress');
    expect(PRELOAD).toContain('clientOps:valentinki:status');
    expect(PRELOAD).toContain('clientOps:valentinki:launch');
    expect(PRELOAD).toContain('clientOps:valentinki:progress');
    expect(TYPES).toContain('ValentinkiLaunchResult');
    expect(TYPES).toContain('ValentinkiProgress');
  });

  it('пункт доступен любому вошедшему — гейта по правам нет намеренно', () => {
    // Как и остальные клиентские операции: своя машина — не привилегия, а программа ставится
    // в профиль пользователя, а не в Program Files.
    const handlers = IPC.slice(IPC.indexOf("ipcMain.handle('clientOps:valentinki:status'"));
    expect(handlers).not.toMatch(/actor|caps|permission|requireRight|admin/i);
  });
});

describe('«Валентинки»: сценарий по заказу владельца', () => {
  it('установщик — с релизов «Компик», установка тихая ключом --install', () => {
    expect(SERVICE).toContain(
      'https://github.com/Valstan/kompik-releases/releases/latest/download/Valentinki-Setup.exe',
    );
    expect(SERVICE).toContain("VALENTINKI_INSTALL_KEY = '--install'");
    expect(SERVICE).toContain('[VALENTINKI_INSTALL_KEY, installDir]');
  });

  it('проверка и установка смотрят в одну папку', () => {
    // Иначе программа встанет в одно место, а проверка будет искать в другом.
    expect(SERVICE).toContain("join(valentinkiLocalAppData(), 'Programs', VALENTINKI_FOLDER_NAME)");
    expect(SERVICE).toContain('env.install(installerPath, state.installDir)');
  });

  it('уже запущенная программа второй раз не запускается', () => {
    expect(SERVICE).toContain("if (state.running)");
    expect(SERVICE).toContain("outcome: 'already-running'");
  });

  it('менеджер запускается так, чтобы его окно БЫЛО видно (грабля M214)', () => {
    // `windowsHide`/`detached` убивают графическое окно — для менеджера это не годится.
    // Тихая УСТАНОВКА окна не показывает, поэтому там флаг нужен и остаётся.
    const start = functionBody(SERVICE, 'startValentinki');
    expect(start, 'startValentinki не найдена').not.toBe('');
    expect(start, 'windowsHide убивает окно менеджера — грабля M214').not.toMatch(/windowsHide/);
    expect(start, 'detached убивает окно менеджера — грабля M214').not.toMatch(/detached/);
    expect(functionBody(SERVICE, 'runSilentInstall')).toMatch(/windowsHide/);
  });

  it('в папку установки клиента ничего не пишется — установщик живёт во временной папке', () => {
    // Папку установки клиента целиком переписывает автообновление: лежащий там установщик
    // пережил бы обновление и сломал бы его.
    expect(SERVICE).not.toMatch(/process\.resourcesPath/);
    expect(SERVICE).not.toMatch(/app\.getPath\('userData'\)/);
    expect(SERVICE).not.toMatch(/process\.execPath/);
    expect(SERVICE).toContain("join(tmpdir(), 'MatricaRMZ-Valentinki')");
  });

  it('ошибка видна оператору словами, а не кодом', () => {
    expect(SERVICE).toContain('нет связи с интернетом');
    expect(SERVICE).toContain('установщик закончил с кодом');
    expect(SERVICE).toContain('программа не запустилась');
  });
});
