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
const SETTINGS_MODULE = src('./valentinkiSettings.ts');
const RELEASE_MODULE = src('./valentinkiRelease.ts');
const DIALOG = src('../../renderer/src/ui/components/ClientOpsDialog.tsx');
const SETTINGS = src('../../renderer/src/ui/pages/SettingsPage.tsx');
const SHARED_STATE = src('../../../../shared/src/domain/valentinkiState.ts');
const IPC = src('../ipc/register/clientOps.ts');
const PRELOAD = src('../../preload/index.ts');
const TYPES = src('../../../../shared/src/ipc/types.ts');
const MAIN = src('../index.ts');
const BUILDER = src('../../../scripts/build-valentinki-zip.mjs');
const CHECK_SCRIPT = src('../../../scripts/check-valentinki-supply.mjs');
const RELEASE_META = src('../../../scripts/valentinki-release-meta.json');
const BEFORE_PACK = src('../../../build/before-pack.cjs');
const INSTALLER = src('../../../installer/installer.nsh');
const AGENTS = src('../../../../AGENTS.md');
const RELIZ = src('../../../../.claude/commands/reliz.md');
const RELEASE_WORKFLOW = src('../../../../.github/workflows/release-electron-windows.yml');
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

/** Тело функции — до её собственной закрывающей скобки (в отличие от functionBody: та берёт до следующей экспортируемой). */
function ownFunctionBody(text: string, name: string): string {
  const start = text.indexOf(`export async function ${name}`);
  if (start < 0) return '';
  const rest = text.slice(start);
  const match = /\n\}\r?\n/.exec(rest);
  return match ? rest.slice(0, match.index + match[0].length) : rest;
}

describe('поставка «Валентинок» едет вместе с клиентом', () => {
  it('поставка НЕ качается с GitHub на машине парка — она едет в ресурсах', () => {
    // Способ доставки один на весь клиент: запароленный архив в ресурсах. Возврат скачивания
    // поставки означает возврат блокировок Касперского на каждой машине парка.
    expect(SERVICE).not.toContain('github.com/Valstan/kompik-releases');
    expect(SERVICE).not.toContain('downloadToFileWithProgress');
    expect(SERVICE).not.toContain('netFetch');
  });

  it('обновление оформления забирается по манифесту и проверяется по sha256', () => {
    // Заказ владельца 07.12.2026: программа сама проверяет релизы «Валентинок» и внедряет
    // их. Проверка файла по хэшу из манифеста — обязательна: файл из сети не запускают.
    // Адрес манифеста — в общем файле (см. блок «дубли не вернулись» ниже).
    expect(RELEASE_MODULE).toContain('releaseMeta.manifestUrl');
    expect(RELEASE_MODULE).toContain('sha256');
    expect(RELEASE_MODULE).toContain('createHash');
    expect(RELEASE_MODULE).toContain('не совпал с манифестом');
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
    expect(BUILDER).toContain('valentinki-release-meta.json');
    expect(BUILDER).toContain('sha256');
    expect(BUILDER).toContain('-mem=ZipCrypto');
    expect(BUILDER).toContain('Valentinki-Setup.exe');
    // Манифест нужен клиенту: по нему он знает версию поставки и сверяет установщик.
    expect(BUILDER).toContain('valentinki-supply.json');
  });

  it('установка тихая ключом --install, в каталог установки самой «Матрицы РМЗ»', () => {
    // Заказ владельца 07.12.2026: «устанавливались и обновления Валентинки, тоже в тот же
    // каталог, где и сама программа, иначе Касперский ее блокирует».
    expect(SERVICE).toContain("VALENTINKI_INSTALL_KEY = '--install'");
    expect(SERVICE).toContain('[VALENTINKI_INSTALL_KEY, installDir]');
    expect(SERVICE).toContain('join(appDir, VALENTINKI_FOLDER_NAME)');
    // Прежний путь (рядом с клиентом) остаётся только как «снести при переезде».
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
    // Своя копия в клиенте разошлась бы с тем, что читает сама программа. Писать можно
    // ТОЛЬКО в файл самой программы, её же секцией и её же ключом — и свой файл настроек
    // в папке данных клиента не заводим.
    expect(SETTINGS).not.toMatch(/['"`]settings\.ini/);
    // Место настроек — ровно одно, и оно у программы.
    expect(SERVICE).toContain("join(valentinkiLocalAppData(), VALENTINKI_FOLDER_NAME, VALENTINKI_SETTINGS_FILE)");
    // Второго места (свой файл с ключами украшений) у клиента нет.
    expect(SERVICE).not.toMatch(/neonmode[^\n]*\.json/i);
    expect(SERVICE).not.toMatch(/writeFile[^)]*neonmode/i);
  });

  it('клиент пишет в настройки программы только свои ключи, и только недостающие', () => {
    // Заказ владельца 04.12.2026: «только во время установки включать виджеты один раз, если
    // их пользователь выключил сам — принудительно включать не надо». Значит:
    //  * пишем ТОЛЬКО недостающие ключи — те, которых в файле нет (там либо выбор
    //    оператора, либо значение самой программы; оба переписывать нельзя);
    //  * НЕ пишем `autostart`/`focus`/`variant`/`font` — это не наши настройки;
    //  * пишем ОДИН раз — метка в `installed.json`.
    expect(SERVICE).toContain("VALENTINKI_NEONMODE_KEY = 'neonmode'");
    expect(SERVICE).toContain("VALENTINKI_AUTO_NEON_MODE = 'auto'");
    expect(SETTINGS_MODULE).toContain('hasValentinkiEntry');
    expect(SETTINGS_MODULE).toContain('valentinkiDefaultEntries');
    for (const forbidden of ["'autostart='", '"autostart="', "'focus='", '"focus="', "'variant='", '"variant="']) {
      expect(SETTINGS_MODULE, `клиент не должен писать ключ ${forbidden}`).not.toContain(forbidden);
    }
    expect(SERVICE).toContain('defaultsApplied');
    expect(SERVICE).toContain('readInstalledMarker');
  });

  it('состав по умолчанию — календарь РМЗ, неоновые нитки и случайные фейерверки раз в полчаса', () => {
    // Заказ владельца 07.12.2026: «По умолчанию при обновлении программы должен быть включён
    // виджет календарь РМЗ, и неоновые нитки по краям экрана, и фейерверки рандомные… один раз
    // в полчаса… с разными настройками».
    expect(SETTINGS_MODULE).toContain('calendarWidget: true');
    expect(SETTINGS_MODULE).toContain('neonEdges: true');
    expect(SETTINGS_MODULE).toContain('fireworks: true');
    expect(SETTINGS_MODULE).toContain('fireworksIntervalMinutes: 30');
    expect(SETTINGS_MODULE).toContain('fireworksRandom: true');
    // Интервал и рандом — ключи программы: без них парк получил бы «как есть», молча.
    expect(SETTINGS_MODULE).toContain("'fwinterval'");
    expect(SETTINGS_MODULE).toContain("'fwrandom'");
  });

  it('настройки оператора не стираются — выбор переживает выкатку', () => {
    // Стирание ломало обещание владельца: при каждой выкатке выбор мастера (кто-то выключил
    // фейерверки, кто-то поставил «Заливку») обнулялся без объяснимой причины.
    expect(SERVICE).not.toContain('resetValentinkiSettings');
    expect(SERVICE).not.toMatch(/unlink\([^)]*settings/i);
  });

  it('переустановка идёт по порядку: стоп → снос прежней установки → дефолт → установка → запуск', () => {
    // Запись владельца 02.12.2026: «установка Матрицы переустановит Валентинки с новыми
    // настройками». Порядок важен: работающий менеджер держит старый exe и старые настройки
    // в памяти — без остановки он записал бы прежние значения обратно.
    expect(SERVICE).toContain('stopValentinki');
    expect(SERVICE).toContain('stopValentinkiProcesses');
    expect(SERVICE).toContain('removeValentinkiInstallDir');
    const body = functionBody(SERVICE, 'reinstallValentinki');
    expect(body, 'reinstallValentinki не найдена').not.toBe('');
    expect(body.indexOf('env.stop')).toBeGreaterThan(-1);
    expect(body.indexOf('env.stop')).toBeLessThan(body.indexOf('env.stopProcesses'));
    // Прежняя установка сносится ДО установки: иначе «новая вместо старой» не получается
    // (установщик «Компик» оставляет файлы, исчезнувшие из новой сборки).
    expect(body.indexOf('env.removeInstallDir')).toBeGreaterThan(-1);
    expect(body.indexOf('env.removeInstallDir')).toBeLessThan(body.indexOf('env.install'));
    // Дефолт накладывается, пока программа не запущена: иначе она перезапишет файл своим
    // старым значением.
    expect(body.indexOf('env.applyDefaults')).toBeGreaterThan(-1);
    expect(body.indexOf('env.applyDefaults')).toBeLessThan(body.indexOf('env.install'));
    expect(body.indexOf('env.install')).toBeLessThan(body.indexOf('env.start'));
  });

  it('метка установки не записалась — клиент говорит об этом видимой строкой', () => {
    // Без метки клиент считает установку «не нашей» и переустанавливает программу при
    // каждом запуске. Молчание здесь выглядело бы как «переустанавливается само по себе».
    expect(SERVICE).toContain('версию запомнить не удалось');
  });

  it('утилиты снимаются по пути запуска — свой список процессов клиент не заводит', () => {
    // Список утилит принадлежит соседней программе («Компик» снимает девять процессов,
    // `Setup.cs:221-234`), и наш NSIS с ним уже разошёлся: `Fireworks.exe` там не было.
    // Ещё один список — ещё одно место, которое разъедется.
    expect(SERVICE).toContain('VALENTINKI_INSTALL_DIR');
    expect(SERVICE).toContain('ExecutablePath');
    // Списка утилит в клиенте нет — снимаем по пути запуска. Единственная утилита, чьё имя
    // в клиенте есть, — та, чей бинарь мы ЧИТАем (проверка режима «Автоматически»).
    expect(SERVICE).not.toMatch(/const\s+\w*(NAMES|EXES|UTILS|UTILITY)\w*\s*=\s*\[/);
    expect(SERVICE).not.toMatch(/'(DateWidget|TreeWidget|WindowFrames|Blizzard|TaskbarFocus|Fireworks)\.exe'/);
  });

  it('команды PowerShell склеены точкой с запятой — иначе они не разбираются', () => {
    // Пробелом получается `$dir = $env:… Get-CimInstance …`: PowerShell считает команду
    // продолжением присваивания и падает с «UnexpectedToken» (код 1). Дефект пойман на
    // живой машине 07.12.2026: переустановка «новой вместо старой» упиралась в «не удалось
    // снять утилиты «Валентинок»» — и на парке переустановка была невозможна вовсе.
    expect(SERVICE).not.toContain(".join(' ');");
    expect(SERVICE).toContain(".join('; ');");
  });

  it('установщик NSIS снимает все процессы утилит, включая фейерверки', () => {
    // `Fireworks.exe` в списке не было, а процесс на живой машине работает: папку
    // установки держал, и RMDir её не сносил ⇒ на парке копились мусор и две копии.
    const macro = INSTALLER.slice(INSTALLER.indexOf('!macro StopValentinkiProcesses'));
    expect(macro.slice(0, macro.indexOf('!macroend'))).toContain('/IM "Fireworks.exe"');
  });

  it('процессы оформления снимаются и при обновлении клиента — файлы не держат каталог', () => {
    // Оформление живёт внутри каталога установки клиента, а этот каталог при обновлении
    // переписывается. Работающая утилита держит свои файлы — без снятия процессов замена
    // каталога сорвалась бы на каждой машине парка.
    const init = INSTALLER.slice(INSTALLER.indexOf('!macro customInit'));
    expect(init.slice(0, init.indexOf('!macroend'))).toContain('!insertmacro StopValentinkiProcesses');
  });

  it('шаг выкатки: поставка «Валентинок» проверяется на свежесть — и в инструкции, и в CI', () => {
    // Поставка едет в клиенте под паролем и при недоступной сети собирается из прошлой
    // копии: релиз со старой сборкой уехал бы молча. Проверка обязана быть в машине —
    // авто-релиз по порогу инструкцию не читает.
    expect(AGENTS).toContain('check-valentinki-supply.mjs');
    expect(RELIZ).toContain('check-valentinki-supply.mjs');
    expect(RELEASE_WORKFLOW).toContain('check-valentinki-supply.mjs');
    expect(RELEASE_WORKFLOW).toContain('Verify Valentinki supply is current');
  });

  it('гейт отрабатывает на той поставке, что реально пакуется', () => {
    // Шаг CI проверяет копию, собранную ДО упаковки, а перед упаковкой сборщик пересобирает
    // архив заново (и при недоступной сети берёт прошлую копию). Поэтому гейт есть и внутри
    // beforePack — на ровно той поставке, что уедет в resources.
    expect(BEFORE_PACK).toContain('check-valentinki-supply.mjs');
    expect(BEFORE_PACK).toContain('isReleaseBuild');
  });

  it('шаг выкатки: бумага описывает обе проверки — как их и делает машина', () => {
    // Гейт проверяет две вещи: свежесть поставки И возможности (знает ли опубликованная
    // сборка режим «Автоматически»). Если инструкция упоминает только свежесть, человек
    // увидит красный шаг с незнакомым сообщением и не поймёт, что делать.
    expect(AGENTS).toContain('--allow-missing-auto-mode');
    expect(RELIZ).toContain('--allow-missing-auto-mode');
    expect(AGENTS).toContain('Автоматически (смена раз в минуту)');
    expect(RELIZ).toContain('Автоматически (смена раз в минуту)');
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

  it('настройки оформления — переключателями прямо в настройках аккаунта клиента', () => {
    // Заказ владельца 07.12.2026: «все настройки Валентинок должны быть в настройке аккаунта
    // клиента Матрицы РМЗ, чтобы он прямо в программе мог эти Валентинки настраивать».
    expect(SETTINGS).toContain('clientOps.valentinki.setSettings');
    expect(SETTINGS).toContain('clientOps.valentinki.settings');
    // Переключатели — ровно те возможности, что реально есть у программы.
    expect(SETTINGS).toContain('Виджет «Календарь РМЗ»');
    expect(SETTINGS).toContain('Неоновые нитки по краям экрана');
    expect(SETTINGS).toContain('Фейерверки');
    expect(SETTINGS).toContain('Фейерверки случайные');
    // Интервал запуска — выбором, а не одной строкой.
    expect(SETTINGS).toContain('VALENTINKI_FIREWORK_INTERVALS');
    // Каналы — с обеих сторон.
    expect(IPC).toContain('clientOps:valentinki:settings');
    expect(IPC).toContain('clientOps:valentinki:settings-set');
    expect(PRELOAD).toContain('clientOps:valentinki:settings');
    expect(PRELOAD).toContain('clientOps:valentinki:settings-set');
    expect(TYPES).toContain('ValentinkiSettings');
  });

  it('проверка релизов «Валентинок» — на месте и с обеих сторон', () => {
    // Заказ владельца 07.12.2026: программа сама проверяет релизы «Валентинок». Уточнение
    // 15.12.2026: проверка только проверяет — ставит оператор, отдельной кнопкой.
    expect(SERVICE).toContain('checkValentinkiRelease');
    expect(IPC).toContain('clientOps:valentinki:check-release');
    expect(PRELOAD).toContain('clientOps:valentinki:check-release');
    expect(MAIN).toContain('checkValentinkiRelease');
    // Проверка идёт на старте и дальше по таймеру — в фоне, без модальных окон.
    expect(MAIN).toContain('VALENTINKI_RELEASE_CHECK_INTERVAL_MS');
  });

  it('пункт доступен любому вошедшему — гейта по правам нет намеренно', () => {
    // Как и остальные клиентские операции: своя машина — не привилегия, а программа ставится
    // в профиль пользователя, а не в Program Files.
    const handlers = IPC.slice(IPC.indexOf("ipcMain.handle('clientOps:valentinki:status'"));
    expect(handlers).not.toMatch(/actor|caps|permission|requireRight|admin/i);
  });

  it('сборка без режима «Автоматически» — оператору говорится прямо, а не молчком', () => {
    // На старой сборке режима нет: клиент, молча наложивший дефолт, выглядел бы как «не
    // работает». Правило проекта: либо стоит всё, либо клиент об этом честно говорит.
    expect(TYPES).toContain('autoNeonSupported');
    expect(SETTINGS).toContain('autoNeonSupported');
    expect(SETTINGS).toContain('не знает режима');
    expect(DIALOG).toContain('autoNeonSupported');
  });
});

describe('«Валентинки» ставятся по явному действию, а не «когда-нибудь потом»', () => {
  it('при старте клиент только проверяет — установщик не запускается', () => {
    // Живой дефект 15.12.2026: клиент при каждом входе распаковывал установщик, сносил прежнюю
    // копию оформления и запускал неподписанный `.exe`, который снимал антивирус («spawn
    // UNKNOWN»). Уточнение владельца: установка и обновление — только по явному действию.
    expect(MAIN).toContain('ensureValentinkiOnBoot');
    expect(MAIN).toContain('ensureValentinkiInstalled');
    expect(MAIN).toMatch(/void ensureValentinkiOnBoot\(\)/);
    // У стартовой проверки нет права трогать установщик.
    const boot = functionBody(SERVICE, 'ensureValentinkiInstalled');
    expect(boot, 'ensureValentinkiInstalled не найдена').not.toBe('');
    expect(boot).not.toContain('reinstallValentinki');
    expect(boot).not.toContain('env.install');
  });

  it('установка и обновление — только отдельной кнопкой оператора', () => {
    expect(SERVICE).toContain('installValentinki');
    expect(IPC).toContain('clientOps:valentinki:install');
    expect(PRELOAD).toContain('clientOps:valentinki:install');
    expect(TYPES).toContain('ValentinkiInstallResult');
    // Кнопка установки — в настройках, и она явно называется.
    expect(SETTINGS).toContain('clientOps.valentinki.install');
    expect(SETTINGS).toContain('Установить оформление');
  });

  it('при удалении клиента оформление и ярлыки убираются — мусор на парке не копится', () => {
    expect(INSTALLER).toContain('RemoveValentinki');
    expect(INSTALLER).toContain('RMDir /r "$LOCALAPPDATA\\Programs\\Валентинки"');
    expect(INSTALLER).toContain('Delete "$SMSTARTUP\\Валентинки.lnk"');
    // При обновлении uninstaller тоже выполняется — чистить оформление там нельзя.
    const macro = INSTALLER.slice(INSTALLER.indexOf('!macro RemoveValentinki'));
    expect(macro.slice(0, macro.indexOf('!macroend'))).toContain('${ifNot} ${isUpdated}');
  });

  it('программа оформления живёт в каталоге установки клиента — иначе её блокирует антивирус', () => {
    // Заказ владельца 07.12.2026: «устанавливались и обновления Валентинки, тоже в тот же
    // каталог, где и сама программа, иначе Касперский ее блокирует». Причина устраняется
    // ПОЛОЖЕНИЕМ ФАЙЛА, а не настройками антивируса.
    expect(SERVICE).toContain('matricarmzInstallDir');
    expect(SERVICE).toContain('valentinkiInstallDir');
    expect(SERVICE).toContain('join(appDir, VALENTINKI_FOLDER_NAME)');
    // Прежний путь (рядом с клиентом) — только «снести при переезде», не место установки.
    expect(SERVICE).toContain('valentinkiLegacyInstallDir');
    // И в главном процессе, и в канале настроек каталог берётся один и тот же.
    expect(MAIN).toContain('matricarmzInstallDir');
    expect(IPC).toContain('matricarmzInstallDir');
  });
});

/**
 * Кнопка «Открыть настройки «Валентинок»» — это «покажи окно», а не «поставь программу».
 *
 * Живой факт 15.12.2026 (жалоба владельца): клик по кнопке «Открыть настройки «Валентинок»»
 * вместо окна с галочками пытался запустить установщик новой версии и упал с
 * «не удалось запустить установщик „Валентинок“: … — UNKNOWN: spawn UNKNOWN». Проверка
 * удостоверяет, что установщик на этом пути появиться не может — ни в одной ветке.
 */
describe('кнопка настроек открывает окно и не запускает установщик', () => {
  it('на пути «открыть настройки» нет ни установки, ни переустановки', () => {
    const body = functionBody(SERVICE, 'openValentinkiSettings');
    expect(body, 'openValentinkiSettings не найдена').not.toBe('');
    expect(body).not.toContain('reinstallValentinki');
    expect(body).not.toContain('env.install');
    expect(body).not.toContain('env.prepare');
    expect(body).not.toContain('VALENTINKI_SETUP_FILE');
  });

  it('программы нет — честный отказ с предложением поставить её', () => {
    const body = functionBody(SERVICE, 'openValentinkiSettings');
    expect(body).toContain('needsInstall');
    expect(body).toContain('не установлены');
  });

  it('наличие программы определяется по факту — по записи программы в реестре и по файлу', () => {
    // «Валентинки» сама пишет свой путь в `HKCU\Software\Валентинки\InstallDir`. Это и есть
    // признак «установлена»: не наличие установщика в поставке, а наличие самой программы.
    expect(SERVICE).toContain('VALENTINKI_REGISTRY_KEY');
    expect(SERVICE).toContain('VALENTINKI_REGISTRY_VALUE');
    expect(SERVICE).toContain('readValentinkiRegistryInstallDir');
    expect(SERVICE).toContain('resolveValentinkiInstall');
    // Проверка — по файлу менеджера, а не по установщику.
    expect(SERVICE).toContain('VALENTINKI_EXE_NAME');
  });

  it('проверка обновлений не обновляет молча: свежий релиз — только сообщение', () => {
    const body = ownFunctionBody(SERVICE, 'checkValentinkiRelease');
    expect(body, 'checkValentinkiRelease не найдена').not.toBe('');
    // Недостающее оформление кнопка проверки ставит (заказ владельца, PR #2462) — это явное
    // действие оператора.
    expect(body).toContain('installMissingValentinki');
    // А вот обновление уже стоящего — только сообщение: скачивать и запускать установщик
    // без явного действия нельзя (уточнение владельца 15.12.2026).
    const reportOnly = body.slice(body.indexOf('const fetched = await fetchValentinkiReleaseManifest'));
    expect(reportOnly, 'не нашёл ветку «после забора манифеста»').not.toBe('');
    expect(reportOnly).not.toContain('downloadValentinkiInstaller');
    expect(reportOnly).not.toContain('reinstallValentinki');
    expect(body).toContain('Вышла свежая сборка оформления');
  });

  it('установщик запускается только из явного действия установки', () => {
    const body = functionBody(SERVICE, 'installValentinki');
    expect(body, 'installValentinki не найдена').not.toBe('');
    expect(body).toContain('reinstallValentinki');
  });
});

/**
 * Кнопка «Проверить обновления оформления» обязана работать и без сети (живой факт 15.12.2026).
 *
 * На парковой машине `fetch` к манифесту релизов рвался (TUN/TLS), и оператор увидел
 * «не удалось взять манифест релизов „Валентинок“» — будто программа сломалась. На деле сеть —
 * только подсказка «есть свежая сборка»: манифест поставки едет в самом клиенте, и ответ «что
 * стоит на машине» сеть не отменяет.
 */
describe('проверка обновлений оформления работает и без сети', () => {
  it('ответ по машине берётся из поставки клиента, а сеть — только подсказка', () => {
    const body = functionBody(SERVICE, 'checkValentinkiRelease');
    expect(body, 'checkValentinkiRelease не найдена').not.toBe('');
    // Непрошедшая проверка — заметка, а не отказ: иначе оператор считает программу сломанной.
    expect(body).toContain('note:');
    expect(body).not.toMatch(/if\s*\(!fetched\.ok\)\s*\{\s*return\s*\{\s*ok:\s*false/);
    // Манифест поставки едет в клиенте — версия на машине и в клиенте известны без сети.
    expect(SERVICE).toContain('state.supplyVersion');
    expect(TYPES).toContain('note?: string');
  });

  it('непрошедшая проверка показывается тихо, а не красной полосой', () => {
    expect(SETTINGS).toContain('valentinkiNote');
    expect(SETTINGS).toContain('data-valentinki-note');
    expect(SETTINGS).toMatch(/if\s*\(res\.note\)/);
  });

  it('ошибка запуска называет путь и что с файлом — «spawn UNKNOWN» больше не показываем', () => {
    // Живой факт: «не удалось запустить установщик: Error: spawn UNKNOWN» — ни пути, ни кода,
    // ни причины (на той машине установщик снимал Defender сразу после распаковки).
    expect(SERVICE).toContain('describeValentinkiLaunchFailure');
    expect(SERVICE).toContain('не найден');
    expect(SERVICE).toContain('антивирус');
    expect(SERVICE).not.toContain('не удалось запустить установщик: ${String(e)}');
    expect(SERVICE).not.toContain('не удалось запустить программу: ${String(e)}');
  });

  it('переключатели украшений живут своим каналом и от проверки релизов не зависят', () => {
    // Галочки пишутся прямо в файл программы (ADR-0004, п.4) и применяются сразу: проверка
    // обновлений не должна быть их единственным путём.
    expect(SETTINGS).toContain('clientOps.valentinki.setSettings');
    expect(SETTINGS).toContain('clientOps.valentinki.checkRelease');
    expect(SETTINGS).toContain('window.matrica.clientOps.valentinki.setSettings');
  });
});

/**
 * Кнопка «Проверить обновления оформления» — это просьба «поставь оформление» (живой факт
 * 15.12.2026).
 *
 * Метка версии переживает обновление клиента, а программа живёт в каталоге установки, который
 * обновление переписывает. Без проверки «есть ли программа на машине» кнопка отвечала «обновлений
 * нет» на машине, где оформления нет, — и оператору нечего было нажать. Сторож держит три
 * вещи: решение по наличию программы, разницу «кнопка ставит / фоновая сверка смотрит» и след
 * в журнале клиента.
 */
describe('кнопка проверки оформления ставит оформление, которого нет', () => {
  it('решение — по наличию программы на машине, а не по метке версии', () => {
    expect(SERVICE).toContain('installIfMissing');
    expect(SERVICE).toContain('installMissingValentinki');
    expect(SERVICE).toContain('!state.installed');
    expect(TYPES).toContain('installed: boolean');
  });

  it('кнопка оператора ставит, а фоновая сверка — только смотрит версии', () => {
    expect(IPC).toContain('installIfMissing: true');
    // И след в журнале: нажатие оператора не должно оставаться без следа (фоновая проверка
    // пишет, а ручная до сих пор не оставляла ничего).
    expect(IPC).toContain('valentinki release check (кнопка)');
    // Обе кнопки раздела оформления оставляют след: «Открыть настройки „Валентинок“» —
    // нажатие 15.12.2026 15:35 МСК в журнале не появилось вовсе.
    expect(IPC).toContain('valentinki launch:');
    expect(IPC).toContain('valentinki launch failed:');
  });

  it('оператору говорится прямо: оформление поставлено', () => {
    expect(SETTINGS).toContain('res.installed');
    expect(SETTINGS).toContain('Праздничное оформление установлено');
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
    // Обещание «поставится само» убрано: установка — явное действие оператора, а на
    // устройствах, где оформления нет, её не бывает вовсе.
    expect(SETTINGS).not.toContain('поставится из поставки клиента');
    // Текст состояния живёт в `shared` — обе копии в интерфейсе сведены в одну.
    expect(SHARED_STATE).toContain('поставьте его отдельной кнопкой');
    expect(SETTINGS).toContain('valentinkiStateText');
  });

  it('окно обслуживания — тоже: на планшете кнопки запуска нет', () => {
    expect(DIALOG).toContain('valentinki?.unavailable ? null : (');
    // Признак «недоступно» разбирает общий текст состояния.
    expect(SHARED_STATE).toContain('state.unavailable');
  });

  it('планшет получает отказ с названной причиной', () => {
    expect(TABLET_DOMAINS).toContain('clientOps:valentinki:status');
    expect(TABLET_DOMAINS).toContain('clientOps:valentinki:launch');
    expect(TABLET_DOMAINS).toContain('на планшете украшать нечего');
  });
});

/**
 * Дубли, сведённые в Ф1 (17.12.2026), не возвращаются.
 *
 * Пока каждый из них жил в двух-трёх местах, правка одного молча разъезжала остальные:
 * текст состояния читался оператору по-разному в двух окнах, набор дефолтов — в главном
 * процессе и в рендере, адрес манифеста — в клиенте, сборщике и проверке поставки.
 */
describe('дубли не возвращаются', () => {
  it('текст состояния — один, в shared; в интерфейсе своих копий нет', () => {
    expect(SHARED_STATE).toContain('export function valentinkiStateText');
    expect(SETTINGS).not.toMatch(/function valentinkiStateText\s*\(/);
    expect(DIALOG).not.toMatch(/function valentinkiStateText\s*\(/);
    // Оба места берут общий текст.
    expect(SETTINGS).toMatch(/valentinkiStateText/);
    expect(DIALOG).toMatch(/valentinkiStateText/);
  });

  it('набор дефолтов программы — один, в shared', () => {
    expect(SHARED_STATE).toContain('export const DEFAULT_VALENTINKI_SETTINGS');
    // В главном процессе своего второго набора нет: он берёт общий.
    expect(SETTINGS_MODULE).not.toContain('VALENTINKI_PROGRAM_DEFAULTS');
    expect(SETTINGS_MODULE).toContain('DEFAULT_VALENTINKI_SETTINGS');
  });

  it('адрес манифеста и строка режима — в одном файле, читают его все трое', () => {
    expect(RELEASE_META).toContain('kompik-releases');
    expect(RELEASE_META).toContain('Автоматически (смена раз в минуту)');
    // Клиент, сборщик и проверка поставки — все ссылаются на общий файл, а не на литерал.
    expect(RELEASE_MODULE).toContain('valentinki-release-meta.json');
    expect(BUILDER).toContain('valentinki-release-meta.json');
    expect(CHECK_SCRIPT).toContain('valentinki-release-meta.json');
    expect(SERVICE).toContain('valentinki-release-meta.json');
    // Литерал адреса и строки маркера больше нигде не написан.
    expect(RELEASE_MODULE).not.toContain('kompik-releases');
    expect(BUILDER).not.toContain('kompik-releases');
    expect(CHECK_SCRIPT).not.toContain('kompik-releases');
    expect(RELEASE_MODULE).not.toContain('Автоматически (смена раз в минуту)');
    expect(BUILDER).not.toContain('Автоматически (смена раз в минуту)');
  });
});
