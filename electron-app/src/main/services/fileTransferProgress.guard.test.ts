// Сторож прогресса передачи файлов.
//
// Проверяем по коду то, что нельзя проверить без живого клиента: что полоса идёт
// СОБЫТИЕМ из main, что процент настоящий (а не выдуманный таймером), что второй клик
// по уже качающемуся файлу не запускает вторую загрузку, и что ни один путь загрузки
// или скачивания не остался «молчащим».
//
// ПРАВИЛА ОКНА ПРОГРЕССА (владелец 15.12.2026):
// 1. развёрнутое окно — ТОЛЬКО в разделе «Поиск по файлам»;
// 2. фоновая автозакачка фото привязана к этому разделу, а не к вкладке, активной в
//    момент старта (иначе окно «гуляет» за оператором по программе);
// 3. на окне есть кнопка сворачивания, на свёрнутой полосе — кнопка разворачивания;
// 4. свёрнутая полоса живёт внизу окна программы и ничего не перекрывает.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(HERE, rel), 'utf8');

const BUS = read('./fileTransferProgress.ts');
const NET_FETCH = read('./netFetch.ts');
const FILE_SERVICE = read('./fileService.ts');
const CHAT_SERVICE = read('./chatService.ts');
const FILES_IPC = read('../ipc/register/files.ts');
const FILE_SEARCH_IPC = read('../ipc/register/fileSearch.ts');
const PRELOAD = read('../../preload/index.ts');
const UPLOAD_FLOW = read('../../renderer/src/ui/hooks/useFileUploadFlow.tsx');
const CHAT_PANEL = read('../../renderer/src/ui/components/ChatPanel.tsx');
const PANEL = read('../../renderer/src/ui/components/FileTransferProgressPanel.tsx');
const BAR = read('../../renderer/src/ui/components/FileTransferProgressBar.tsx');
const WINDOW_STORE = read('../../renderer/src/ui/hooks/fileTransferWindowStore.ts');
const SHELL = read('../../renderer/src/ui/shellV3/V3TabShell.tsx');
const SHELL_CSS = read('../../renderer/src/ui/shellV3/shellV3.css');
const DOMAIN = read('../../../../shared/src/domain/fileTransferProgress.ts');

describe('прогресс передачи файлов', () => {
  it('main шлёт событие прогресса в окна — по образцу sync:progress', () => {
    expect(BUS).toContain("webContents.send('files:progress'");
    expect(BUS).toContain('BrowserWindow.getAllWindows()');
  });

  it('окно может запросить текущие передачи (открылось посреди операции)', () => {
    expect(FILES_IPC).toContain("ipcMain.handle('files:progress:list'");
    expect(PRELOAD).toContain('progressList');
    expect(PRELOAD).toContain('onProgress');
  });

  it('скачивание идёт потоком с честным счётчиком байт, а не «буфер в память и тишина»', () => {
    expect(NET_FETCH).toContain('downloadToFileWithProgress');
    expect(FILE_SERVICE).toContain('downloadToFileWithProgress');
    // Прежний путь держал файл целиком в памяти и не сообщал ни о чём.
    const downloadBody = FILE_SERVICE.slice(FILE_SERVICE.indexOf('export async function filesDownload'));
    expect(downloadBody.slice(0, 4000)).not.toContain('arrayBuffer()');
  });

  it('отправка идёт через net.request — у него есть настоящий счётчик байт', () => {
    expect(NET_FETCH).toContain('putBufferWithProgress');
    expect(NET_FETCH).toContain('getUploadProgress');
    expect(CHAT_SERVICE).toContain('putBufferWithProgress');
    expect(FILE_SERVICE).toContain('putBufferWithProgress');
  });

  it('выдуманного прогресса больше нет: полоса в загрузках считается по событию', () => {
    // Прежде здесь был таймер «+2% каждые 120 мс» — оператор не мог отличить его от
    // настоящей передачи.
    expect(UPLOAD_FLOW).not.toContain('animatedPercent');
    expect(UPLOAD_FLOW).toContain('fileTransferPercent');
    expect(UPLOAD_FLOW).toContain('transferId');
  });

  it('идентификатор операции задаёт инициатор — renderer знает свою операцию', () => {
    expect(CHAT_SERVICE).toContain('beginFileTransfer');
    expect(CHAT_SERVICE).toContain('transferId');
    expect(CHAT_PANEL).toContain('transferId: crypto.randomUUID()');
  });

  it('второй клик по уже качающемуся файлу не запускает вторую загрузку', () => {
    expect(CHAT_PANEL).toContain('Уже качается');
    expect(CHAT_PANEL).toContain('transferById(running)');
  });

  it('полоса видна в той вкладке, из которой вызвана, и по центру её области', () => {
    // Владелец 10.12.2026: полоса загрузки больше не висит в углу поверх всего окна —
    // она живёт в панели ВКЛАДКИ, из которой пошла передача, и в других вкладках её нет.
    expect(SHELL).toContain('<FileTransferProgressPanel scope={tab.id}');
    // В корне оболочки развёрнутого окна больше нет — иначе она была бы видна всегда.
    expect(SHELL).not.toMatch(/^\s*<FileTransferProgressPanel \/>$/m);
    // Окно — по центру: абсолютное позиционирование внутри вьюпорта вкладки.
    expect(PANEL).toContain('data-file-progress-panel');
    expect(PANEL).toContain('alignItems: \'center\'');
    expect(PANEL).toContain('justifyContent: \'center\'');
    // Процент известен не всегда — тогда «крутилка», а не выдуманные нули.
    expect(PANEL).toContain('fileTransferPercent');
    expect(PANEL).toContain('mx-file-progress-indeterminate');
  });

  it('передача знает вкладку, из которой пошла, — и по ней же отбирается', () => {
    expect(BUS).toContain('scope');
    expect(BUS).toContain('setActiveFileTransferScope');
    expect(FILES_IPC).toContain("ipcMain.handle('files:progress:scope'");
    expect(PRELOAD).toContain('setProgressScope');
    expect(PANEL).toContain('transfersForProgressWindow');
  });

  // Владелец 15.12.2026: «окна прогресса должны появляться только во вкладке “Поиск
  // файлов”, но они появляются везде и в других вкладках, мешают работать».
  // Дефект был не в отрисовке, а в ПРИВЯЗКЕ: фоновая автозакачка фото начинается в
  // главном процессе, своей вкладки у неё нет — и она цеплялась к вкладке, активной
  // в момент старта (`activeScope`). Оператор уходил в другую вкладку — окно
  // появлялось там, а следующий файл закачки привязывался уже к новой вкладке.
  it('фоновая автозакачка фото привязана к разделу «Поиск по файлам», а не к активной вкладке', () => {
    expect(DOMAIN).toContain('FILE_TRANSFER_SCOPE_FILE_SEARCH');
    expect(DOMAIN).toContain('FILE_TRANSFER_WINDOW_SECTION');
    // Автосбор отдаёт загрузке постоянный дом, а не наследует активную вкладку.
    expect(FILE_SEARCH_IPC).toContain('transferScope: FILE_TRANSFER_SCOPE_FILE_SEARCH');
    // Загрузка умеет принять область прогресса и передаёт её в реестр передач.
    expect(FILE_SERVICE).toContain('transferScope');
    expect(FILE_SERVICE).toContain('scope: args.transferScope ?? null');
  });

  it('окно прогресса получает раздел-хозяина — иначе фильтр не знает, где ему жить', () => {
    expect(SHELL).toContain('section={tab.tabId ?? null}');
    expect(PANEL).toContain('section');
    expect(PANEL).toContain('transfersForProgressWindow');
    // Прежнее правило («передача без привязки видна ВЕЗДЕ») было причиной жалобы.
    expect(DOMAIN).not.toContain('t.scope == null ||');
  });

  it('на окне есть кнопка сворачивания, на полосе — кнопка разворачивания', () => {
    expect(PANEL).toContain('data-file-progress-collapse');
    expect(PANEL).toContain('collapseFileTransferWindow');
    expect(BAR).toContain('data-file-progress-expand');
    expect(BAR).toContain('expandFileTransferWindow');
    // Режим — общий для окна и полосы, иначе кнопки не видят друг друга.
    expect(WINDOW_STORE).toContain('useSyncExternalStore');
    expect(PANEL).toContain('useFileTransferWindowMode');
    expect(BAR).toContain('useFileTransferWindowMode');
  });

  it('свёрнутая полоса — внизу окна программы: общий прогресс и число одновременных загрузок', () => {
    expect(SHELL).toContain('<FileTransferProgressBar onExpand={expandProgressWindow} />');
    expect(BAR).toContain('fileTransferTotals');
    expect(BAR).toContain('data-file-progress-active-count');
    // Кнопка «Развернуть» открывает раздел, где живёт развёрнутое окно.
    expect(SHELL).toContain('FILE_TRANSFER_WINDOW_SECTION');
  });

  it('свёрнутая полоса ничего не перекрывает: она — элемент колонки, а не накладка', () => {
    // Полоса — ПОСЛЕДНИЙ элемент `.v3-shell` (flex-column): занимает свою высоту.
    expect(SHELL_CSS).toContain('.v3-file-progress-bar {');
    expect(SHELL_CSS).toContain('flex: 0 0 auto;');
    // Никаких position:fixed/absolute — иначе она легла бы поверх содержимого.
    const barBlock = SHELL_CSS.slice(SHELL_CSS.indexOf('.v3-file-progress-bar {'));
    expect(barBlock.slice(0, 600)).not.toContain('position: fixed');
    expect(barBlock.slice(0, 600)).not.toContain('position: absolute');
    // Полоса узкая — 26 px.
    expect(barBlock).toContain('min-height: 26px');
  });

  it('окно прогресса не блокирует работу: клики проходят насквозь', () => {
    expect(PANEL).toContain("pointerEvents: 'none'");
    // А кнопка сворачивания — наоборот, кликабельна.
    expect(PANEL).toContain("pointerEvents: 'auto'");
  });
});
