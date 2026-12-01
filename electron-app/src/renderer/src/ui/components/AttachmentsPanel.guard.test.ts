import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Сторож кнопки «Взять с Верстака».
//
// Направление жеста здесь — не вкусовщина, а требование целостности: у контрагента,
// сотрудника и инструмента список вложений живёт в памяти ОТКРЫТОЙ карточки и уходит в БД
// снимком при её закрытии. Поэтому файл кладёт сама карточка через props.onChange, а не
// кто-то снаружи. Тест держит эту границу и три звена, которые рвутся молча.

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

const PANEL = src('./AttachmentsPanel.tsx');
const APP = src('../App.tsx');
const CONTEXT = src('./DesktopFilesContext.tsx');
const INTENT = src('./DesktopAttachIntent.ts');
const PRELOAD = src('../../../../preload/index.ts');
const IPC = src('../../../../main/ipc/register/files.ts');
const SCANNER_IPC = src('../../../../main/ipc/register/scanner.ts');
const SCANNER_SERVICE = src('../../../../main/services/scannerService.ts');
const SCAN_DIALOG = src('./ScanSettingsDialog.tsx');
const RENAME_DIALOG = src('./FileRenameUploadDialog.tsx');
const UPLOAD_FLOW = src('../hooks/useFileUploadFlow.tsx');
const ACTION_MENU = src('./FileActionsMenu.tsx');
const FILE_SEARCH_PAGE = src('../pages/FileSearchPage.tsx');
const FILE_SERVICE = src('../../../../main/services/fileService.ts');
const SERVER_FILES = src('../../../../../../backend-api/src/routes/files.ts');

describe('карточка берёт с Верстака, а не Верстак пишет в карточку', () => {
  it('панель кладёт файл собственным механизмом карточки', () => {
    expect(PANEL).toContain('props.onChange(merged)');
  });

  it('список ярлыков приходит контекстом, а не пропом', () => {
    // Проп пришлось бы прокинуть через девять страниц-карточек — девять мест, где его
    // можно забыть, и забытый проп не ломает ни типы, ни тесты.
    expect(PANEL).toContain('useDesktopFiles()');
    expect(PANEL).not.toContain('props.desktopFiles');
  });

  it('провайдер контекста действительно смонтирован в App', () => {
    // Контекст без провайдера молча отдаёт пустой список: кнопки просто не будет, и
    // ни типы, ни линт этого не заметят — ровно класс «вычислено и никуда не вставлено».
    expect(APP).toContain('<DesktopFilesProvider value={desktopFiles}>');
    expect(APP).toContain('</DesktopFilesProvider>');
    expect(APP).toContain('desktopLiveFileShortcuts(desktopUi)');
  });

  it('у контекста есть дефолт, чтобы панель вне провайдера не падала', () => {
    expect(CONTEXT).toContain('createContext<ReadonlyArray<DesktopFileShortcut>>([])');
  });
});

describe('приложить можно только то, что оператор вправе открыть', () => {
  it('карточка файла спрашивается у сервера, а не собирается из подписи плитки', () => {
    // Тем же вызовом сервер проверяет доступ: ярлык на Верстаке прав на файл НЕ даёт, а
    // вложение карточки — само по себе основание доступа. Собери мы FileRef из плитки —
    // «взять с Верстака» стало бы способом выдать себе чужой файл.
    expect(PANEL).toContain('window.matrica.files.meta({ fileId: f.fileId })');
  });

  it('отказ объясняется словами, а не сырым HTTP', () => {
    expect(PANEL).toContain('принадлежит другому сотруднику');
    expect(PANEL).toContain('файла больше нет в программе');
  });

  it('канал files:meta проведён через все слои', () => {
    // Мост держится строкой канала: забыть регистрацию в main — получить рантайм-ошибку,
    // которую typecheck не поймает.
    expect(PRELOAD).toContain("ipcRenderer.invoke('files:meta'");
    expect(IPC).toContain("ipcMain.handle('files:meta'");
    expect(IPC).toContain("requirePermOrResult(ctx, 'files.view')");
  });
});

describe('оператору не врут об исходе', () => {
  it('правка, ушедшая на утверждение, не называется успехом', () => {
    // Карточка с чужим владельцем строки возвращает {ok:true, queued:true}: файла на
    // карточке ещё нет. Все остальные пути записи в этой панели ветку queued имеют.
    // Ветка разобрана в общем честном ответе (attachmentWriteOutcome) — он живёт
    // в этом же файле, поэтому и проверяется здесь.
    expect(PANEL).toContain('result.queued');
    expect(PANEL).toContain('Отправлено на утверждение');
  });

  it('при частичном успехе называется и удача, и неудача', () => {
    // Иначе оператор с пятью ярлыками, из которых два мертвы, увидит только список
    // отказов и решит, что не приложилось ничего.
    expect(PANEL).toContain('Не приложены:');
    expect(PANEL).toContain('${taken.length > 0 ?');
  });

  it('выбор гейтится тем же правом, что и кнопка', () => {
    // Право могло уйти, пока выбор открыт: «Приложить» иначе молча ничего не делает.
    expect(PANEL).toContain('desktopPickerOpen && props.canUpload && !isAndroid');
  });

  it('кнопка не показывается на планшете — канала files.meta там нет', () => {
    // Якорь — сама кнопка (с эмодзи), а не первое упоминание фразы: выше по файлу она
    // встречается в комментарии к обработчику.
    const at = PANEL.indexOf('🖥 Взять с Верстака');
    expect(at, 'кнопка не найдена — сторож смотрит не туда').toBeGreaterThan(0);
    expect(PANEL.slice(0, at)).toContain('props.canUpload && !isAndroid && (');
  });

  it('в выборе видно и подпись плитки, и настоящее имя файла', () => {
    expect(PANEL).toContain('f.label !== f.name');
  });
});

describe('повторное взятие не плодит дублей', () => {
  it('добавление идёт с дедупом по id', () => {
    // Ветка uploadBlobs в этой же панели дедупа НЕ делает — копировать её было нельзя.
    expect(PANEL).toContain('if (!merged.find((x) => x.id === f.id)) merged.push(f)');
  });

  it('уже приложенный файл в списке выбора недоступен', () => {
    expect(PANEL).toContain('уже приложен');
  });
});

describe('«Открыть» на планшете открывает файл В ПРОГРАММЕ (27.11.2026)', () => {
  const VIEWER = src('./AttachmentOriginalViewer.tsx');
  const TABLET_DOMAINS = src('../../../../../../android-app/src/core/tabletDomains.ts');
  const FILES_BRIDGE = src('../../../../../../android-app/src/core/filesBridge.ts');

  it('на планшете берётся оригинал, а не файловая система', () => {
    // Канала files:open на планшете нет (шим отвечает «канал не заведён на
    // планшете»), и оператор видел внутренний текст вместо результата. Оригинал
    // программа умеет — тем же путём, что галерея фото двигателей.
    expect(PANEL).toContain('files.originalGet');
    expect(PANEL).toContain('openFileOnTablet');
  });

  it('компьютер открывает файл в системе — как было', () => {
    expect(PANEL).toContain('window.matrica.files.open({ fileId: f.id })');
  });

  it('просмотр оригинала рисуется порталом поверх окна', () => {
    // На планшете `position: fixed` внутри прокручиваемого предка рисуется в слое
    // предка — без портала просмотр уехал бы под панель.
    expect(PANEL).toContain('AttachmentOriginalViewer');
    expect(VIEWER).toContain('PopupLayer');
  });

  it('прочий файл на планшете объясняется словами, а не техническим отказом', () => {
    expect(PANEL).toContain('На планшете открываются фото');
    // Отказ оператору показывается словами: служебная приставка шима
    // («канал не заведён на планшете: …») в экран не попадает. Сырой ответ
    // сервера уходит в лог клиента — инженеру, а не оператору.
    const openOnTablet = PANEL.slice(PANEL.indexOf('async function openFileOnTablet'));
    expect(openOnTablet, 'оператору сказано словами').toContain('Файл не открылся');
    expect(openOnTablet, 'сырой ответ сервера ушёл в лог клиента').toContain(
      "console.warn('[files] оригинал вложения не открылся:', r.error)",
    );
    // В ветке отказа ответ сервера не подставляется в сообщение оператору.
    const failBranch = openOnTablet.slice(
      openOnTablet.indexOf('if (!r.ok)'),
      openOnTablet.indexOf('if (!isImageFile(file))'),
    );
    const shown = (failBranch.match(/setBusy\(([^)]*)\)/g) ?? []).join(' ');
    expect(shown, 'отказ на планшете показан сырым текстом шима').not.toContain('r.error');
  });

  it('канал оригинала на планшете действительно заведён', () => {
    // Правка панели бессмысленна, если мост планшета его не отдаёт.
    expect(FILES_BRIDGE).toContain("ipcMain.handle('files:original:get'");
    // И если канал попал в список «каналов Files, которых на планшете нет» — шим
    // откажет раньше, чем мост ответит. Значит, в блоке Files его быть не должно.
    const filesBlock = TABLET_DOMAINS.split("domain: 'Files'")[1]?.split('domain:')[0] ?? '';
    expect(filesBlock, 'files:original:get попал в список недоступных на планшете').not.toContain(
      'files:original:get',
    );
  });
});

describe('прикрепление выделенного с Верстака (промт КАРМАНА #144)', () => {
  it('панель забирает намерение по своему scope — чужая карточка его не примет', () => {
    // У карточки свой `scope` (род, id, категория). Без сверки записка уехала бы в первую же
    // открытую карточку и приложила файлы не туда.
    expect(PANEL).toContain('useDesktopAttachIntent(props.scope)');
    expect(INTENT).toContain('intent.ownerType !== scope.ownerType');
    expect(INTENT).toContain('intent.category !== scope.category');
  });

  it('файлы приходят уже отмеченными — оператору не надо отмечать их заново', () => {
    expect(PANEL).toContain('setDesktopPicked(new Set(attachIntent.fileIds))');
    expect(PANEL).toContain('setDesktopPickerOpen(true)');
  });

  it('записка одноразовая: забравший её снимает', () => {
    expect(PANEL).toContain('takeDesktopAttachIntent()');
    expect(INTENT).toContain('export function takeDesktopAttachIntent');
  });

  it('доступ к файлу всё равно проверяет сервер — записка его не обходит', () => {
    // Записка говорит «какие файлы», но не «можно ли их приложить»: проверка остаётся в
    // files.meta, иначе «прикрепить с Верстака» стало бы способом выдать себе чужой файл.
    expect(PANEL).toContain('window.matrica.files.meta({ fileId: f.fileId })');
  });
});

describe('сканирование документа в объект (промт КАРМАНА #148)', () => {
  it('в панели есть действие «Со сканера»', () => {
    expect(PANEL).toContain('Со сканера');
  });

  it('выбор «с диска / со сканера» разруливает ОДНА кнопка', () => {
    // Не двумя кнопками «Добавить файл» и «Со сканера»: оператор говорит «со
    // сканера» и не знает, где сканер. Одна кнопка открывает выбор источника.
    expect(PANEL).toContain('data-attachments-add-choice');
    expect(PANEL).toContain('С диска');
    expect(PANEL).toContain('🖨 Со сканера');
    expect(PANEL).toContain('setAddChoiceOpen((v) => !v)');
    // Файловый диалог зовётся из одного места: кнопка «Добавить файл» сначала
    // спрашивает источник, и только потом открывает диалог выбора файла.
    const picks = PANEL.match(/window\.matrica\.files\.pick\(\)/g) ?? [];
    expect(picks.length, 'файловый диалог зовётся из одного места').toBe(1);
  });

  it('подсказка говорит оператору, что делать, и ждёт его', () => {
    // Окно скана с настройками живёт отдельным компонентом (промт КАРМАНА #178),
    // но открывает его именно панель вложений — она одна на все карточки.
    expect(SCAN_DIALOG).toContain('положите документ в сканер и нажмите');
    expect(SCAN_DIALOG).toContain('Сканировать');
    expect(PANEL).toContain('setScanDialogOpen(true)');
    expect(PANEL).toContain('<ScanSettingsDialog');
  });

  it('имя файла правится прямо в окне скана, а не в отдельном диалоге', () => {
    // Промт #178: «имя редактируется прямо в окне». Отдельного окна имени для скана
    // больше нет — оно было отдельным диалогом и путало оператора.
    expect(SCAN_DIALOG).toContain('buildScanFileName');
    expect(SCAN_DIALOG).toContain('Стереть резинку');
    expect(PANEL).not.toContain('uploadFlow.promptName(shot.fileName');
    // Окно имени осталось для файла с диска и для съёмки с камеры.
    expect(RENAME_DIALOG).toContain('input.select()');
    expect(UPLOAD_FLOW).toContain('FileRenameUploadDialog');
    expect(UPLOAD_FLOW).toContain('async function promptName(');
  });

  it('скан идёт в объект тем же путём, что и файл с диска', () => {
    // Общий шаг загрузки и записи в карточку — один на оба источника. Свой путь
    // у скана означал бы, что синк его не утащит.
    expect(PANEL).toContain('async function uploadTasks(');
    expect(PANEL).toContain('await uploadTasks([{ path: file.path, fileName: file.fileName }])');
    expect(PANEL).toContain('await uploadTasks(uploads)');
  });

  it('канал скана живёт в main и проходит через preload', () => {
    // WIA — COM-объект Windows: в renderer его нет, нативные возможности живут
    // в main-процессе.
    expect(SCANNER_IPC).toContain("ipcMain.handle('scan:document'");
    expect(SCANNER_IPC).toContain("ipcMain.handle('scan:place'");
    expect(PRELOAD).toContain("ipcRenderer.invoke('scan:document'");
    expect(PRELOAD).toContain("ipcRenderer.invoke('scan:place'");
    expect(SCANNER_SERVICE).toContain('WIA.DeviceManager');
  });

  it('скан не обходит право на загрузку', () => {
    // Скан — это вложение: право на загрузку то же, что у файла с диска.
    expect(SCANNER_IPC).toContain("requirePermOrResult(ctx, 'files.upload')");
  });

  it('на планшете недоступность скана названа прямо', () => {
    // Не «кнопка пропала» (оператор решит, что функцию забыли) и не «ошибка»,
    // а объяснение: сканера на планшете нет, сканировать надо на компьютере.
    expect(PANEL).toContain('Сканера на планшете нет');
    expect(PANEL).toContain('void runScan()');
  });

  it('отменённый скан не оставляет мусора в папке объекта', () => {
    // Убирает кадр, который оператор не сохранил, — окно скана.
    expect(SCAN_DIALOG).toContain('window.matrica.scan.discard');
  });
});

describe('действия над отмеченными файлами (промт КАРМАНА #160)', () => {
  const MENU = src('./FileActionsMenu.tsx');
  const IPC_FILES = src('../../../../main/ipc/register/files.ts');

  it('меню одно на все точки включения — второго не заводим', () => {
    // Набор действий — продуктовое решение: две копии разъезжаются (в одной
    // появится «отправить», в другой забудут). Панель вложений берёт тот же
    // компонент, что и выдача «Поиска по файлам».
    expect(PANEL).toContain("from './FileActionsMenu.js'");
    expect(PANEL).toContain('<FileActionsMenu');
    expect(MENU).toContain('export const FILE_ACTIONS');
  });

  it('меню открывается и правой кнопкой по строке, и кнопкой над отметками', () => {
    expect(PANEL).toContain('onContextMenu={(e) => onRowContextMenu(f, e)}');
    expect(PANEL).toContain('Действия…');
    expect(PANEL).toContain('openFileMenuFromButton');
  });

  it('правой кнопкой по неотмеченному файлу отметка ДОБАВЛЯЕТСЯ, а не теряется', () => {
    // Оператор отметил пять файлов и ткнул правой кнопкой в шестой — он хочет
    // шесть. Сбрасывать отметки здесь означало бы «потерять работу».
    expect(PANEL).toContain('setSelected((prev) => new Set(prev).add(file.id))');
  });

  it('печать — та же дверь, что у кнопки «Печать…», а не второй механизм', () => {
    expect(PANEL).toContain("if (id === 'print')");
    expect(PANEL).toContain('setPrintDialogOpen(true)');
  });

  it('почта готовит файлы и открывает клиент — и говорит, что вложений не будет', () => {
    expect(PANEL).toContain('mail.prepareLocalAttachment');
    expect(PANEL).toContain('draft.note');
    expect(PANEL).toContain('Письмо открыто без вложений');
  });

  it('ИИваныч получает файл по «выданному» пути, а вопрос спрашивает у оператора', () => {
    // ИИваныч берёт файл по пути, который выдал главный процесс: иначе вопрос
    // уехал бы без файла («путь не из диалога выбора файлов»).
    expect(PANEL).toContain('files.stageForShare');
    expect(PANEL).toContain('aiChat');
    expect(PANEL).toContain('create({ questionText: question, filePath: path })');
    expect(PANEL).toContain('Вопрос ИИванычу по файлу');
  });

  it('отправка коллеге доступна из карточки — раньше только с Верстака', () => {
    expect(PANEL).toContain('desktopTransfer');
    expect(PANEL).toContain('sendToColleague');
    expect(PANEL).toContain('SendFileToColleagueDialog');
  });

  it('личные сообщения чата — тоже файлом', () => {
    expect(PANEL).toContain('chat.sendFile');
  });

  it('файл можно положить на верстак прямо из вложений', () => {
    expect(PANEL).toContain('requestDesktopPutFiles');
  });

  it('каждое действие доводит файл до конца и говорит результат', () => {
    // Молчать нельзя: оператор не отличит «ушло» от «зависло».
    expect(PANEL).toContain('Отправлено коллеге файлов:');
    expect(PANEL).toContain('Отправлено в личные сообщения:');
    expect(PANEL).toContain('Вопрос отправлен ИИванычу');
    expect(PANEL).toContain('На Верстак отправлено файлов:');
  });

  it('на планшете недоступность названа, а не спрятана', () => {
    expect(PANEL).toContain('На планшете доступны только отправка коллеге');
    expect(PANEL).toContain("return id === 'colleague' || id === 'desktop'");
  });

  it('новый файловый слой живёт в main и проходит через preload', () => {
    // Копии для почты/чата/ИИ собирает главный процесс: renderer не ходит на диск.
    expect(IPC_FILES).toContain("ipcMain.handle('files:stageForShare'");
    expect(IPC_FILES).toContain("requirePermOrResult(ctx, 'files.view')");
    expect(PRELOAD).toContain("ipcRenderer.invoke('files:stageForShare'");
    expect(PANEL).toContain('files.stageForShare');
  });

  it('меню рисуется порталом — правило проекта', () => {
    // Гейт `popupLayer.guard.test.ts` требует портал у самого компонента меню.
    expect(MENU).toContain('PopupLayer');
  });
});

describe('мастер печати фотографий для вложений карточки (промт КАРМАНА #159 + #160)', () => {
  const IPC_FILES = src('../../../../main/ipc/register/files.ts');
  const PHOTO_PRINT = src('../../../../main/services/photoPrint.ts');

  it('пункт открыт — печать фото работает и из карточки', () => {
    // Раньше пункт был скрыт: вложение лежит на СЕРВЕРЕ, а мастеру нужен файл на
    // диске. Теперь копии собирает главный процесс — значит пункт доступен.
    expect(PANEL).toContain("if (id === 'printWizard') return osPrintWizard;");
  });

  it('способность спрашивается у main, а не угадывается в renderer', () => {
    // Renderer про ОС ничего не знает: на машине без мастера пункт обязан
    // спрятаться сам (правило промта #158), а не предлагать заведомо
    // неработающее действие.
    expect(PANEL).toContain('window.matrica.fileSearch.printCapabilities()');
    expect(PANEL).toContain('setOsPrintWizard(c.osPrintWizard)');
  });

  it('дверь печати мастером живёт в main и проходит через preload', () => {
    // Мост держится строкой канала: забыть регистрацию в main — получить
    // рантайм-ошибку, которую typecheck не поймает.
    expect(IPC_FILES).toContain("ipcMain.handle('files:printWizard'");
    expect(IPC_FILES).toContain("requirePermOrResult(ctx, 'files.view')");
    expect(PRELOAD).toContain("ipcRenderer.invoke('files:printWizard'");
    expect(PANEL).toContain('files.printWizard');
  });

  it('вложения копируются на диск оператора — мастеру нужен файл, а не id', () => {
    // Без копии мастер нечего открывать: он работает с путями на диске.
    expect(IPC_FILES).toContain('filesStageForShare');
    expect(IPC_FILES).toContain('printPhotos(copies, { mode: \'os\' })');
  });

  it('печать идёт тем же общим шагом, что и в выдаче «Поиска по файлам»', () => {
    // Второй механизм печати не заводим: общий шаг `printPhotos` — один на всю
    // программу (реестр глобальных модулей, `docs/GLOBAL_MODULES.md`).
    expect(PHOTO_PRINT).toContain('export async function printPhotos');
    expect(IPC_FILES).toContain("from '../../services/photoPrint.js'");
  });

  it('неудача мастера называется словами, а не молчит', () => {
    // Оператор должен отличить «не открылось» от «ушло на печать».
    expect(PANEL).toContain('Мастер печати не открылся:');
  });
});

describe('имя файла: программа предлагает, оператор правит (владелец 27.11.2026)', () => {
  it('снимок с камеры спрашивает имя до загрузки — и предлагает своё', () => {
    // Раньше камера молча грузила «Фото 27.11.2026 10-33-12.jpg», и в карточке лежало
    // имя, по которому ничего не найти. Теперь имя спрашивается, предложенное
    // выделено целиком (печатать новое можно сразу).
    expect(PANEL).toContain('uploadCameraShots');
    expect(PANEL).toContain('uploadFlow.promptName(suggested');
    expect(PANEL).toContain('autoSelect: true');
    // Имя, которое оператор написал, и есть имя файла при загрузке.
    expect(PANEL).toContain('new File([shot], chosen');
  });

  it('переименование — в общем меню действий, одним файлом', () => {
    // Набор действий один на все точки включения (правило промта КАРМАНА #160), и
    // недоступное в меню НЕ показывается (правило #158).
    expect(ACTION_MENU).toContain("'rename'");
    expect(ACTION_MENU).toContain('Переименовать');
    expect(PANEL).toContain("if (id === 'rename') return menuFiles.length === 1;");
    // В выдаче «Поиска по файлам» файлы лежат на диске оператора — там это другая
    // механика, и пункт не показывается.
    expect(FILE_SEARCH_PAGE).toContain("if (id === 'rename') return false;");
  });

  it('имя меняется и в записи файла, и в списке карточки — одно и то же', () => {
    // По записи на сервере называется скачанная копия, список карточки видит
    // оператор (и он уезжает в реплику на другие машины). Одно имя в двух местах.
    expect(PANEL).toContain('window.matrica.files');
    expect(PANEL).toContain('.rename({ fileId: file.id, name: chosen })');
    expect(PANEL).toContain('props.onChange(list.map((f) => (f.id === file.id ? { ...f, name: chosen } : f)))');
  });

  it('дверь переименования: право на загрузку, имя чистится, сервер проверяет доступ', () => {
    expect(IPC).toContain("ipcMain.handle('files:rename'");
    expect(IPC).toContain("requirePermOrResult(ctx, 'files.upload')");
    expect(FILE_SERVICE).toContain('export async function filesRename');
    // Сервер: имя записи меняется, а сам файл в хранилище не трогается.
    expect(SERVER_FILES).toContain("filesRouter.patch('/:id'");
    expect(SERVER_FILES).toContain('canAccessFile');
  });

  it('окно имени одно на оба случая — загрузка и переименование', () => {
    // Второе окно имени было бы второй копией правила («как называется файл»).
    expect(UPLOAD_FLOW).toContain('async function promptRename(');
    expect(UPLOAD_FLOW).toContain("submitLabel: 'Переименовать'");
    expect(RENAME_DIALOG).toContain('submitLabel');
  });
});

describe('панель говорит правду о записи вложений (промт КАРМАНА #485)', () => {
  const EMPLOYEE_PAGE = src('../pages/EmployeeDetailsPage.tsx');
  const COUNTERPARTY_PAGE = src('../pages/CounterpartyDetailsPage.tsx');
  const TOOL_PAGE = src('../pages/ToolDetailsPage.tsx');

  it('(а) гейт карточки сотрудника требует и право на файлы, и право редактирования', () => {
    // Без права редактирования карточка вложения НЕ пишет (saveAllAndClose их
    // пропускает), а кнопки добавления были видны: оператор получал «Успешно» и
    // терял файл при закрытии.
    expect(EMPLOYEE_PAGE).toContain('canUpload={props.canUploadFiles && props.canEdit}');
    expect(EMPLOYEE_PAGE, 'старая форма гейта вернулась').not.toContain('canUpload={props.canUploadFiles}');
  });

  it('(а) карточка без права редактирования отказывает и называет причину', () => {
    expect(EMPLOYEE_PAGE).toContain('if (!props.canEdit) {');
    expect(EMPLOYEE_PAGE).toContain('нет права редактирования карточки');
    // Отказ возвращается ДО setAttachments: файл не показывается присоединённым и
    // не теряется молча при закрытии.
    const at = EMPLOYEE_PAGE.indexOf('title="Вложения сотрудника"');
    expect(at, 'панель вложений сотрудника не найдена').toBeGreaterThan(0);
    const block = EMPLOYEE_PAGE.slice(at, at + 1400);
    const refuseAt = block.indexOf('if (!props.canEdit) {');
    const setAt = block.indexOf('setAttachments(next)');
    expect(refuseAt, 'отказа нет').toBeGreaterThan(0);
    expect(setAt, 'записи вложений нет').toBeGreaterThan(0);
    expect(refuseAt, 'отказ обязан быть до записи вложений').toBeLessThan(setAt);
  });

  it('карточки, которые пишут вложения при закрытии, объявляют путь записи', () => {
    for (const [name, page] of [
      ['сотрудник', EMPLOYEE_PAGE],
      ['контрагент', COUNTERPARTY_PAGE],
      ['инструмент', TOOL_PAGE],
    ] as const) {
      expect(page, `${name}: путь записи не объявлен`).toContain('writeMode="onClose"');
      expect(page, `${name}: карточка не сказала, что записи ещё нет`).toContain('persisted: false');
    }
  });

  it('оператор видит разницу путей записи, а не только инженер', () => {
    expect(PANEL).toContain('data-attachments-write-mode="onClose"');
    expect(PANEL).toContain('Вложения сохранятся при закрытии карточки');
  });

  it('старая ложь «Успешно» с числом файлов из панели ушла', () => {
    expect(PANEL).not.toContain('Успешно: прикреплено файлов');
  });

  it('каждая ветка записи идёт через общий честный ответ', () => {
    // Четыре места, где карточка отвечает на запись: файл с диска/скана, пометка
    // «устаревшая версия», планшетный путь и «взять с Верстака». Новая ветка без
    // общего ответа снова станет «всем успешно».
    const uses = PANEL.match(/attachmentWriteOutcome\(/g) ?? [];
    expect(uses.length, 'веток записи больше, чем ответов').toBeGreaterThanOrEqual(4);
  });

  it('формулировка «на утверждение» прежняя', () => {
    expect(PANEL).toContain('Успешно: отправлено на утверждение (см. «Изменения»)');
    expect(PANEL).toContain('Отправлено на утверждение (см. «Изменения»)');
  });

  it('набор операций панели прежний — исчезло только ложное обещание', () => {
    // Снимок «до/после»: возможности панели не убавились.
    for (const operation of [
      'Добавить файл',
      'С диска',
      '🖨 Со сканера',
      '📷 Сделать фото',
      'Вставить из буфера',
      '🖥 Взять с Верстака',
      'Папка файлов',
      'Сменить папку загрузок…',
      'Действия…',
      'Печать…',
      'Копировать в папку…',
      'Отправить…',
      'Снять выбор',
      'Приложить (',
    ]) {
      expect(PANEL, `операция «${operation}» пропала`).toContain(operation);
    }
  });
});

