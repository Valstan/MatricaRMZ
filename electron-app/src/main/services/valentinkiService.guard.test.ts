import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Поставка «Валентинок» в клиенте (промт КАРМАНА #285).
 *
 * Сторож держит связку целиком: сборка → ресурсы → сервис → пункт в настройках → чистка при
 * удалении. Проверки по строкам файлов — потому что поломки тут не в алгоритме, а в «проводка
 * есть, а кнопки нет» (или наоборот): такое молча разъезжается, пока не придёт оператор с парка.
 *
 * Главное, что сторож запрещает: возврат пути «скачать с GitHub на машине парка». Способ
 * доставки на клиент один — запароленный архив в ресурсах (как `kaspersky-matrica.zip`).
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

const SERVICE = src('./valentinkiService.ts');
const DIALOG = src('../../renderer/src/ui/components/ClientOpsDialog.tsx');
const SETTINGS = src('../../renderer/src/ui/pages/SettingsPage.tsx');
const IPC = src('../ipc/register/clientOps.ts');
const PRELOAD = src('../../preload/index.ts');
const TYPES = src('../../../../shared/src/ipc/types.ts');
const MAIN = src('../index.ts');
const BUILDER = src('../../../scripts/build-valentinki-zip.mjs');
const BEFORE_PACK = src('../../../build/before-pack.cjs');
const INSTALLER = src('../../../installer/installer.nsh');
const PKG = JSON.parse(src('../../../package.json')) as {
  scripts: Record<string, string>;
  build: { win: { extraResources: Array<{ from: string; to: string }> } };
};

/** Тело функции — между её объявлением и следующей экспортируемой функцией. */
function functionBody(text: string, name: string): string {
  const start = text.indexOf(`export async function ${name}`);
  if (start < 0) return '';
  const rest = text.slice(start + 1);
  const next = rest.search(/\nexport (async )?function /);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('поставка «Валентинок» едет вместе с клиентом', () => {
  it('установщик НЕ качается с GitHub на машине парка', () => {
    // Способ доставки один на весь клиент: запароленный архив в ресурсах. Возврат скачивания
    // означает возврат блокировок Касперского на каждой машине парка.
    expect(SERVICE).not.toContain('github.com/Valstan/kompik-releases');
    expect(SERVICE).not.toContain('downloadToFileWithProgress');
    expect(SERVICE).not.toContain('netFetch');
  });

  it('архив поставки едет в ресурсах клиента', () => {
    const resources = PKG.build.win.extraResources.map((r) => r.to);
    expect(resources).toContain('valentinki.zip');
    expect(resources).toContain('valentinki-supply.json');
    expect(SERVICE).toContain("VALENTINKI_SUPPLY_ARCHIVE = 'valentinki.zip'");
    expect(SERVICE).toContain("VALENTINKI_SUPPLY_PASSWORD = '111'");
  });

  it('сборщик поставки проверяет установщик по манифесту и кладёт его под пароль', () => {
    expect(BEFORE_PACK).toContain('build-valentinki-zip.mjs');
    expect(BUILDER).toContain('kompik-releases');
    expect(BUILDER).toContain('sha256');
    expect(BUILDER).toContain('-mem=ZipCrypto');
    expect(BUILDER).toContain('Valentinki-Setup.exe');
    // Манифест нужен клиенту: по нему он знает версию поставки и сверяет установщик.
    expect(BUILDER).toContain('valentinki-supply.json');
  });

  it('установка тихая ключом --install, в папку профиля пользователя', () => {
    expect(SERVICE).toContain("VALENTINKI_INSTALL_KEY = '--install'");
    expect(SERVICE).toContain('[VALENTINKI_INSTALL_KEY, installDir]');
    expect(SERVICE).toContain("join(valentinkiLocalAppData(), 'Programs', VALENTINKI_FOLDER_NAME)");
  });

  it('установщик распаковывается в папку данных клиента, а не в папку установки', () => {
    // Папку установки целиком переписывает автообновление; папка данных клиента переживает
    // обновление и стоит в списке исключений Касперского.
    expect(SERVICE).toContain('workDir: join(userDataDir, VALENTINKI_FOLDER_NAME)');
    expect(SERVICE).not.toContain('process.execPath');
  });

  it('клиент не заводит второго места настроек украшений', () => {
    // Настройки живут в `%LOCALAPPDATA%\Валентинки\settings.ini` и читают их утилиты.
    // Своя копия в клиенте разошлась бы с тем, что читает сама программа: клиент может
    // стереть этот файл (сброс к дефолтам новой сборки), но записывать в него значения —
    // не должен. Дефолты живут в программе, а не в клиенте.
    expect(SETTINGS).not.toMatch(/['"`]settings\.ini/);
    expect(SERVICE).not.toMatch(/writeFile[^)]*settings\.ini/);
    expect(SERVICE).not.toMatch(/writeFileSync[^)]*settings\.ini/);
  });

  it('переустановка идёт по порядку: стоп → установка → сброс настроек → запуск', () => {
    // Запись владельца 02.12.2026: «установка Матрицы переустановит Валентинки с новыми
    // настройками». Порядок важен: работающий менеджер держит старый exe и старые настройки
    // в памяти — без остановки он записал бы прежние значения обратно поверх стёртых.
    expect(SERVICE).toContain('resetValentinkiSettings');
    expect(SERVICE).toContain('stopValentinki');
    const body = functionBody(SERVICE, 'reinstallValentinki');
    expect(body, 'reinstallValentinki не найдена').not.toBe('');
    expect(body.indexOf('env.stop')).toBeGreaterThan(-1);
    expect(body.indexOf('env.stop')).toBeLessThan(body.indexOf('env.install'));
    expect(body.indexOf('env.install')).toBeLessThan(body.indexOf('env.resetSettings'));
    expect(body.indexOf('env.resetSettings')).toBeLessThan(body.indexOf('env.start'));
  });

  it('менеджер запускается так, чтобы его окно БЫЛО видно (грабля M214)', () => {
    const start = functionBody(SERVICE, 'startValentinki');
    expect(start, 'startValentinki не найдена').not.toBe('');
    expect(start, 'windowsHide убивает окно менеджера — грабля M214').not.toMatch(/windowsHide/);
    expect(start, 'detached убивает окно менеджера — грабля M214').not.toMatch(/detached/);
    expect(functionBody(SERVICE, 'runSilentInstall')).toMatch(/windowsHide/);
  });
});

describe('пункт «Валентинки» в настройках клиента', () => {
  it('пункт есть рядом с «Интерфейсом» и открывает окно настроек виджетов', () => {
    expect(SETTINGS).toContain('Валентинки');
    expect(SETTINGS).toContain('window.matrica.clientOps.valentinki.launch()');
    // Рядом с «Интерфейсом»: блок «Валентинки» идёт сразу за блоком «Интерфейс».
    const interfaceIdx = SETTINGS.indexOf('>Интерфейс<');
    const valentinkiIdx = SETTINGS.indexOf('>Валентинки<');
    const passwordIdx = SETTINGS.indexOf('>Смена пароля<');
    expect(interfaceIdx).toBeGreaterThan(-1);
    expect(valentinkiIdx).toBeGreaterThan(interfaceIdx);
    expect(valentinkiIdx).toBeLessThan(passwordIdx);
  });

  it('настройки программы не дублируются: клиент открывает окно самой программы', () => {
    expect(SETTINGS).toContain('Открыть настройки «Валентинок»');
    expect(SETTINGS).toContain('Переключение действует сразу');
  });

  it('состояние и причина ошибки видны в том же окне, где нажали', () => {
    expect(DIALOG).toContain('💌 Валентинки');
    expect(DIALOG).toContain('window.matrica.clientOps.valentinki.launch()');
    expect(DIALOG).toContain('valentinkiStatus');
    expect(DIALOG).toContain('valentinkiError');
    expect(DIALOG).toMatch(/clientOps\.valentinki\.onProgress/);
    expect(SETTINGS).toContain('clientOps.valentinki.onProgress');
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
    expect(TYPES).toContain('ValentinkiEnsureResult');
  });

  it('пункт доступен любому вошедшему — гейта по правам нет намеренно', () => {
    // Как и остальные клиентские операции: своя машина — не привилегия, а программа ставится
    // в профиль пользователя, а не в Program Files.
    const handlers = IPC.slice(IPC.indexOf("ipcMain.handle('clientOps:valentinki:status'"));
    expect(handlers).not.toMatch(/actor|caps|permission|requireRight|admin/i);
  });
});

describe('«Валентинки» ставятся вместе с клиентом, а не «когда-нибудь потом»', () => {
  it('клиент ставит оформление при первом запуске', () => {
    expect(MAIN).toContain('ensureValentinkiOnBoot');
    expect(MAIN).toContain('ensureValentinkiInstalled');
    expect(MAIN).toMatch(/void ensureValentinkiOnBoot\(\)/);
  });

  it('об отказе клиент говорит прямо, а не молчит', () => {
    expect(MAIN).toContain('dialog.showMessageBox');
    expect(MAIN).toContain('Праздничное оформление не поставилось');
  });

  it('при удалении клиента оформление и ярлыки убираются — мусор на парке не копится', () => {
    expect(INSTALLER).toContain('RemoveValentinki');
    expect(INSTALLER).toContain('RMDir /r "$LOCALAPPDATA\\Programs\\Валентинки"');
    expect(INSTALLER).toContain('Delete "$SMSTARTUP\\Валентинки.lnk"');
    // При обновлении uninstaller тоже выполняется — чистить оформление там нельзя.
    const macro = INSTALLER.slice(INSTALLER.indexOf('!macro RemoveValentinki'));
    expect(macro.slice(0, macro.indexOf('!macroend'))).toContain('${ifNot} ${isUpdated}');
  });
});

/**
 * Честность на планшете (промт КАРМАНА #285).
 *
 * Рендерер у десктопа и у планшета ОДИН, а канала `clientOps:valentinki:*` на планшете
 * нет — мост отвечает отказом. Раньше renderer читал у такого ответа `installed ===
 * undefined` и обещал оператору «поставится из поставки клиента»: на планшете этого не
 * бывает никогда, и обещание было враньём. Теперь отказ приводится к честному состоянию
 * «недоступно» с причиной, а кнопки установки там, где оформления не бывает, нет.
 */
describe('планшету не обещают то, чего на планшете не бывает', () => {
  const TABLET_DOMAINS = src('../../../../android-app/src/core/tabletDomains.ts');

  it('ответ канала приводится к состоянию — отказ моста не остаётся «неизвестным»', () => {
    expect(PRELOAD).toContain('normalizeValentinkiState');
    expect(PRELOAD).toMatch(/normalizeValentinkiState\(await ipcRenderer\.invoke\('clientOps:valentinki:status'\)\)/);
    expect(TYPES).toContain('unavailable: boolean');
    expect(TYPES).toContain('unavailableReason: string');
  });

  it('настройки не обещают установку там, где оформления нет', () => {
    expect(SETTINGS).toContain('valentinki?.unavailable ? null : (');
    expect(SETTINGS).toContain('state.unavailable');
    // Обещание установки остаётся — но только для устройства, где установка бывает.
    expect(SETTINGS).toContain('поставится из поставки клиента');
  });

  it('окно обслуживания — тоже: на планшете кнопки запуска нет', () => {
    expect(DIALOG).toContain('valentinki?.unavailable ? null : (');
    expect(DIALOG).toContain('state.unavailable');
  });

  it('планшет получает отказ с названной причиной', () => {
    expect(TABLET_DOMAINS).toContain('clientOps:valentinki:status');
    expect(TABLET_DOMAINS).toContain('clientOps:valentinki:launch');
    expect(TABLET_DOMAINS).toContain('на планшете украшать нечего');
  });
});
