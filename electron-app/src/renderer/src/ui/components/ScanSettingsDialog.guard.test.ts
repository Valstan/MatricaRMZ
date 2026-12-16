import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Сторож окна сканирования.
//
// Заказ владельца (07.12.2026): сканирование переехало в МОДАЛЬНОЕ окно и стало
// единой системой для всех карточек. Окно одно на все карточки, набор кнопок
// один, и в нём — настройки, имя файла, «Сканировать», «Закрыть сканирование»,
// прогресс съёмки И сохранения.
//
// Сторож смотрит в КОД, а не в скриншот: правило «окно есть и оно правильное»
// нельзя проверить глазами на каждой правке, а вот «окно снова без настроек» или
// «кнопки разъехались по карточкам» — можно.

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

const DIALOG = src('./ScanSettingsDialog.tsx');
const MODULE = src('./ScanModule.tsx');
const PANEL = src('./AttachmentsPanel.tsx');
const SERVICE = src('../../../../main/services/scannerService.ts');
const SCANNER_IPC = src('../../../../main/ipc/register/scanner.ts');
const PRELOAD = src('../../../../preload/index.ts');
const DOMAIN = src('../../../../../../shared/src/domain/scanDocument.ts');

/**
 * Только скрипт СЪЁМА — без скрипта разведки.
 *
 * Разведка (caps) по праву перебирает разрешения: это ПРОБА, а не съёмка. Если
 * проверять по всему файлу, сторож увидит пробу и решит, что параметры задаются.
 */
const CAPTURE_SCRIPT = SERVICE.slice(
  SERVICE.indexOf('const WIA_CAPTURE_SCRIPT'),
  SERVICE.indexOf('/** Собрать команду PowerShell'),
);

describe('окно скана даёт выбрать настройки (промт КАРМАНА #178)', () => {
  it('в домене есть все три режима, оба разрешения и три размера', () => {
    // Критерий приёмки: «выбор разрешения: 150 и 300 dpi», «выбор режима: цветное,
    // чёрно-белое, серое», «выбор размера: A4, A3 и максимум».
    expect(DOMAIN).toContain("SCAN_RESOLUTION_CHOICES: readonly ScanResolutionChoice[] = [150, 300, 'max']");
    expect(DOMAIN).toContain("SCAN_MODE_CHOICES: readonly ScanMode[] = ['color', 'grayscale', 'blackwhite']");
    expect(DOMAIN).toContain("SCAN_SIZE_CHOICES: readonly ScanSize[] = ['a4', 'a3', 'max']");
  });

  it('окно рисует все эти варианты, а не один-два', () => {
    expect(DIALOG).toContain('SCAN_RESOLUTION_CHOICES');
    expect(DIALOG).toContain('SCAN_MODE_CHOICES');
    expect(DIALOG).toContain('SCAN_SIZE_CHOICES');
    expect(DIALOG).toContain('SCAN_MODE_LABELS[modeItem]');
    expect(DIALOG).toContain('SCAN_SIZE_LABELS[size]');
  });
});

describe('дефолты владельца: 300 dpi и A4 (заказ 07.12.2026)', () => {
  it('в домене по умолчанию 300 dpi, цвет и A4', () => {
    // Было: «максимум сканера» (потолок 600 dpi) и «во всю доступную величину».
    expect(DOMAIN).toContain('export const SCAN_DEFAULT_RESOLUTION_DPI = 300;');
    expect(DOMAIN).toContain('resolution: SCAN_DEFAULT_RESOLUTION_DPI');
    expect(DOMAIN).toContain("size: 'a4'");
    expect(DOMAIN).toContain("mode: 'color'");
  });

  it('«Быстрое сканирование» открывает окно именно с этими умолчаниями', () => {
    // Оператору не приходится ничего подбирать — но править он может.
    expect(MODULE).toContain("setMode('quick')");
    expect(MODULE).toContain("setMode('saved')");
    expect(DIALOG).toContain('SCAN_DEFAULT_SETTINGS');
    expect(DIALOG).toContain("mode === 'quick'");
  });
});

describe('съём идёт с заданными параметрами', () => {
  it('разрешение и тип данных ставятся ДО Transfer()', () => {
    // Главная проверка сторожа: если параметры будут ставиться после съёмы или
    // не будут вовсе — скан снова уйдёт в чёрно-белое и низком разрешении.
    const setRes = CAPTURE_SCRIPT.indexOf('TrySet $xres $t');
    const setType = CAPTURE_SCRIPT.indexOf('TrySet $dt $t');
    const transfer = CAPTURE_SCRIPT.indexOf('$item.Transfer()');
    expect(setRes, 'разрешение не задаётся при съёме').toBeGreaterThan(0);
    expect(setType, 'тип данных (режим) не задаётся при съёме').toBeGreaterThan(0);
    expect(transfer, 'съём не найден').toBeGreaterThan(0);
    expect(setRes, 'разрешение ставится ПОСЛЕ съёма').toBeLessThan(transfer);
    expect(setType, 'режим ставится ПОСЛЕ съёма').toBeLessThan(transfer);
  });

  it('размер области задаётся тоже — кадр не обрезается по листу', () => {
    expect(CAPTURE_SCRIPT).toContain('TrySet $xe $targetW');
    expect(CAPTURE_SCRIPT).toContain('TrySet $ye $targetH');
  });
});

describe('параметры устройства обновляются на лету (заказ 07.12.2026)', () => {
  it('устройство выбирается ЖИВОЕ: недоступное не отдаёт свои параметры', () => {
    // Прежний дефект: разведка брала ПЕРВОЕ устройство-сканер из списка WIA, и
    // выключенный МФУ или чужой принтер отдавали свои 200 dpi. Теперь устройство,
    // к которому нельзя подключиться, пропускается.
    expect(SERVICE).toContain('function SelectWiaScanner');
    expect(SERVICE).toContain('if ($null -eq $dev) { continue }');
  });

  it('съём идёт с того устройства, параметры которого прочитаны', () => {
    expect(CAPTURE_SCRIPT).toContain('MATRICA_SCAN_DEVICE_ID');
    expect(SERVICE).toContain('MATRICA_SCAN_DEVICE_ID: args.deviceId');
  });

  it('перед съёмкой параметры перечитываются заново, а не берутся из кэша', () => {
    // Ключевое: сканер включили после того, как окно показало старые числа.
    expect(SERVICE).toContain('export async function freshScanCapabilities');
    expect(SCANNER_IPC).toContain('const fresh = await freshScanCapabilities()');
    expect(SCANNER_IPC).toContain('capabilities: fresh.capabilities');
  });

  it('сторож следит за устройством и сообщает окну об изменениях', () => {
    expect(SERVICE).toContain('export function startScanDeviceWatch');
    expect(SERVICE).toContain('SCAN_DEVICE_POLL_FAST_MS');
    expect(SCANNER_IPC).toContain("ipcMain.handle('scan:watch'");
    expect(SCANNER_IPC).toContain('subscribeScanDevice');
    expect(SCANNER_IPC).toContain("webContents.send('scan:device'");
    expect(PRELOAD).toContain("ipcRenderer.on('scan:device'");
  });

  it('окно показывает оператору текущие параметры устройства', () => {
    expect(DIALOG).toContain('describeScanDevice');
    expect(DIALOG).toContain('data-scan-device');
    expect(DIALOG).toContain('window.matrica.scan.onDevice');
  });
});

describe('у окна есть полоса прогресса — в два слоя', () => {
  it('окно подписывается на прогресс и рисует полосу', () => {
    expect(DIALOG).toContain('window.matrica.scan.onProgress');
    expect(DIALOG).toContain('data-scan-progress');
    expect(DIALOG).toContain('progressPercent');
  });

  it('этапы съёма объявлены в домене — «ищем сканер → снимаем → сохраняем»', () => {
    expect(DOMAIN).toContain("SCAN_PROGRESS_STAGES: readonly ScanProgressStage[] = ['searching', 'capturing', 'saving']");
  });

  it('второй слой — сохранение файла: «сохраняется» и «сохранено с именем»', () => {
    // Оператор должен видеть всю последовательность: съёмка прошла → файл
    // сохранился → вот под каким именем.
    expect(DOMAIN).toContain("export const SCAN_SAVE_STAGE_LABEL = 'Файл сохраняется…'");
    expect(DOMAIN).toContain('export function scanSavedLabel');
    expect(DIALOG).toContain('SCAN_SAVE_STAGE_LABEL');
    expect(DIALOG).toContain('scanSavedLabel');
  });

  it('главный процесс шлёт прогресс в окна', () => {
    expect(SCANNER_IPC).toContain("webContents.send('scan:progress'");
    expect(PRELOAD).toContain("ipcRenderer.on('scan:progress'");
  });
});

describe('окно — модальное, и оно не исчезает само', () => {
  it('окно помечено как диалог и рисуется порталом поверх страницы', () => {
    expect(DIALOG).toContain('role="dialog"');
    expect(DIALOG).toContain('aria-modal="true"');
    expect(DIALOG).toContain('PopupLayer');
    expect(DIALOG).toContain('data-scan-dialog');
  });

  it('закрывает окно только оператор — кнопкой «Закрыть сканирование»', () => {
    // Никаких таймеров авто-закрытия: окно живёт, пока оператор его не закрыл.
    expect(DIALOG).toContain('Закрыть сканирование');
    expect(DIALOG).not.toContain('setTimeout(() => props.onClose');
    expect(DIALOG).not.toMatch(/setTimeout\([^)]*onClose/);
  });

  it('в окне есть настройки, имя файла и кнопка «Сканировать»', () => {
    expect(DIALOG).toContain('Сканировать');
    expect(DIALOG).toContain('Имя файла');
    expect(DIALOG).toContain('EraserButton');
  });

  it('после сохранения подставляется следующее имя — листы можно брать подряд', () => {
    expect(DOMAIN).toContain('export function buildNextScanFileName');
    expect(DIALOG).toContain('buildNextScanFileName');
    expect(DIALOG).toContain('можно сканировать следующий лист');
  });

  it('что добавили — видно и в окне, и в списке на странице', () => {
    expect(DIALOG).toContain('data-scan-saved');
    expect(DIALOG).toContain('Добавлено в карточку');
    // Список вложений на странице обновляется тем же путём, что и для файла с диска.
    expect(PANEL).toContain('async function saveScanFile');
    expect(PANEL).toContain('await uploadTasks([{ path: file.path, fileName: file.fileName }])');
  });
});

describe('имя файла правится прямо в окне', () => {
  it('в окне есть поле имени и кнопка-ластик «Стереть резинку»', () => {
    expect(DIALOG).toContain('Стереть резинку');
    expect(DIALOG).toContain('EraserButton');
    expect(DIALOG).toContain("setFileName('')");
  });

  it('имя, предложенное программой, сохраняется, если оператор его не трогал', () => {
    expect(DIALOG).toContain('nameTouched.current');
    expect(DIALOG).toContain('buildNextScanFileName');
  });
});

describe('одна система сканирования на все карточки', () => {
  it('набор кнопок — один компонент, а не копии по карточкам', () => {
    // Ключевое требование заказа: единая система, а не «починили одну карточку».
    expect(MODULE).toContain('export function ScanModule');
    expect(MODULE).toContain('Сканировать');
    expect(MODULE).toContain('Быстрое сканирование');
    expect(PANEL).toContain("from './ScanModule.js'");
    expect(PANEL).toContain('<ScanModule');
  });

  it('панель вложений ставит модуль — значит кнопки есть в каждой карточке', () => {
    // Все карточки с файлами ставят `AttachmentsPanel` (двигатель, договор,
    // контрагент, сотрудник, инструмент, деталь, заявка, программа).
    expect(PANEL).toContain('<ScanModule');
    expect(PANEL).toContain('canUpload={props.canUpload}');
    expect(PANEL).toContain('objectLabel={objectLabel}');
  });

  it('три кнопки файлов видны СРАЗУ, без спойлера', () => {
    // Заказ владельца: «Отдельные кнопки, сразу видные». Спойлера «Добавить
    // файл» больше нет — он и прятал кнопку скана.
    expect(PANEL).toContain('Добавить файл');
    expect(PANEL).toContain('Вставить файл из буфера');
    expect(PANEL).not.toContain('data-attachments-add-choice');
    expect(PANEL).not.toContain('setAddChoiceOpen');
    expect(PANEL).not.toContain('Со сканера');
  });

  it('файловый диалог зовётся из одного места', () => {
    const picks = PANEL.match(/window\.matrica\.files\.pick\(\)/g) ?? [];
    expect(picks.length, 'файловый диалог зовётся из одного места').toBe(1);
  });

  it('на планшете недоступность скана названа прямо', () => {
    // Не «кнопка пропала» (оператор решит, что функцию забыли) и не «ошибка»,
    // а объяснение: сканера на планшете нет, сканировать надо на компьютере.
    expect(PANEL).toContain('Сканера на планшете нет');
  });
});

describe('настройки оператора помнятся', () => {
  it('настройки читаются и пишутся машинно (сканер привязан к рабочему месту)', () => {
    expect(SCANNER_IPC).toContain("ipcMain.handle('scan:settings:get'");
    expect(SCANNER_IPC).toContain("ipcMain.handle('scan:settings:set'");
    expect(SCANNER_IPC).toContain('SettingsKey.ScanSettings');
    expect(PRELOAD).toContain("ipcRenderer.invoke('scan:settings:get'");
    expect(PRELOAD).toContain("ipcRenderer.invoke('scan:settings:set'");
  });

  it('окно помнит выбранное и показывают его в следующий раз', () => {
    expect(DIALOG).toContain('window.matrica.scan.settingsGet');
    expect(DIALOG).toContain('window.matrica.scan.settingsSet');
  });
});

describe('потолок разрешения: окно и главный процесс считают одинаково', () => {
  it('в домене есть потолок 600 dpi — решение владельца 28.11.2026', () => {
    expect(DOMAIN).toContain('export const SCAN_MAX_RESOLUTION_DPI = 600;');
  });

  it('окно берёт максимум через домен, а не напрямую из ответа сканера', () => {
    // Иначе окно обещало бы оператору одно разрешение, а кадр вышел бы другим.
    expect(DIALOG).toContain('resolveScanMaxResolution(device?.capabilities ?? null)');
    expect(DIALOG).not.toContain('capabilities?.maxResolution');
  });

  it('главный процесс берёт максимум через то же доменное правило', () => {
    expect(SERVICE).toContain('resolveScanMaxResolution(caps)');
  });

  it('таймаут съёма — пять минут: три были ложным отказом на большом кадре', () => {
    expect(SERVICE).toContain('SCAN_TIMEOUT_MS = 300_000');
  });

  it('перебор разрешений у драйвера не лезет выше потолка', () => {
    expect(SERVICE).toContain('SCAN_RESOLUTION_CANDIDATES = [SCAN_MAX_RESOLUTION_DPI');
  });
});

describe('каналы проходят через preload', () => {
  it('все каналы скана заведены в main и в мосте', () => {
    expect(SCANNER_IPC).toContain("ipcMain.handle('scan:capabilities'");
    expect(SCANNER_IPC).toContain("ipcMain.handle('scan:document'");
    expect(SCANNER_IPC).toContain("ipcMain.handle('scan:place'");
    expect(PRELOAD).toContain("ipcRenderer.invoke('scan:capabilities'");
    expect(PRELOAD).toContain("ipcRenderer.invoke('scan:document'");
  });

  it('скан не обходит право на загрузку', () => {
    expect(SCANNER_IPC).toContain("requirePermOrResult(ctx, 'files.upload')");
  });
});
