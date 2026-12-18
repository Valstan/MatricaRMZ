// Сторож умного переноса данных двигателей (голосовое владельца 09.12.2026).
//
// Что сторож держит (и почему это нельзя менять молча):
//   · запись в карточку идёт ТОЛЬКО через `saveEngineCardGated` — второй вход
//     разошёлся бы с гейтами дублей и авто-этапами (класс brain G363);
//   · спорное уходит сначала в нейросеть, и только потом — оператору;
//   · оператор видит ИСТОК (файл, строка, столбец) и ЦЕЛЬ (поле карточки и его
//     текущее значение);
//   · содержимое источников не кэшируется: файлы постоянно обновляются;
//   · пока оператор работает в программе — перенос встаёт (то же правило паузы,
//     что у автосбора фото).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO = resolve(__dirname, '../../../..');

function src(rel: string): string {
  return readFileSync(resolve(REPO, rel), 'utf8').replace(/\r\n/g, '\n');
}

const DOMAIN = src('shared/src/domain/engineDataImport.ts');
const SERVICE = src('electron-app/src/main/services/engineDataImportService.ts');
const LOOKUP = src('electron-app/src/main/services/engineDataImportLookupService.ts');
const IPC = src('electron-app/src/main/ipc/register/fileSearch.ts');
const PANEL = src('electron-app/src/renderer/src/ui/components/EngineDataImportPanel.tsx');
const ADVICE = src('backend-api/src/services/ai/engineDataImportAdviceService.ts');
const PRELOAD = src('electron-app/src/preload/index.ts');
const SHARED_TYPES = src('shared/src/ipc/types.ts');

describe('умный перенос: запись в карточку идёт единственной дверью', () => {
  it('обвязка пишет через saveEngineCardGated', () => {
    expect(IPC).toContain('saveEngineCardGated(');
  });

  it('сервис переноса не ходит в базу напрямую', () => {
    expect(SERVICE).not.toMatch(/attributeValues|db\.insert|db\.update|erpEngineCards/);
  });

  it('поиск карточек — только чтение', () => {
    expect(LOOKUP).not.toMatch(/db\.insert|db\.update|db\.delete/);
  });
});

describe('умный перенос: порядок решений владельца', () => {
  it('сомнение решается нейросетью, и только потом — оператором', () => {
    expect(DOMAIN).toContain('decideEngineDataImportGap');
    expect(SERVICE).toContain("if (decision === 'auto'");
    expect(SERVICE).toContain("if (decision === 'ai')");
    expect(SERVICE).toContain('report.questions.push');
    // Вопрос о ПОЛЕ оператору — после нейросети. (Вопрос о ЗАВЕДЕНИИ карточки —
    // другой вопрос и стоит раньше: он не о поле.)
    expect(SERVICE.indexOf("if (decision === 'ai')")).toBeLessThan(
      SERVICE.indexOf('buildQuestion({ gap, advice'),
    );
  });

  it('карточка заводится только через ту же дверь записи', () => {
    expect(IPC).toContain('createEngineCard: async ({ engineNumber, fields, otherVisitOf }) =>');
    // Заведение идёт через saveEngineCardGated — второй вход в карточку
    // разошёлся бы с гейтами дублей, вида и авто-этапами.
    const createAt = IPC.indexOf('createEngineCard: async');
    const gateAt = IPC.indexOf('saveEngineCardGated(', createAt);
    expect(gateAt).toBeGreaterThan(createAt);
  });

  it('без вида двигателя карточка не заводится — вид выбирает человек', () => {
    expect(SERVICE).toContain("doubt: 'kind_required'");
    expect(SERVICE).toContain('buildCreateCardQuestion');
    // Правило разбора вида — в домене (своё: `parseContractKind` разбирает уже
    // сохранённое значение, а в файле лежит слово).
    expect(DOMAIN).toContain('parseEngineKindFromText');
    expect(DOMAIN).toContain("'engine_kind'");
  });

  it('запись без вопроса — только в пустое поле автоматического списка', () => {
    expect(SERVICE).toContain('target.auto');
    expect(SERVICE).toContain('current == null');
  });

  it('нейросеть — советчик: её ответ проверяется', () => {
    expect(ADVICE).toContain('knownCodes.has(fieldRaw)');
    expect(ADVICE).toContain('candidateIds.has(engineRaw)');
  });
});

describe('умный перенос: оператору показывают источник и цель', () => {
  it('в вопросе есть источник (файл, путь, лист, строка, столбец)', () => {
    expect(DOMAIN).toContain('sourcePath: string;');
    expect(DOMAIN).toContain('rowNumber: number;');
    expect(DOMAIN).toContain('columnHeader: string;');
  });

  it('в вопросе есть цель (поле карточки и его текущее значение)', () => {
    expect(DOMAIN).toContain('fieldLabel: string | null;');
    expect(DOMAIN).toContain('currentValue: string | null;');
  });

  it('панель показывает и то, и другое, и кнопки решения', () => {
    expect(PANEL).toContain('Источник:');
    expect(PANEL).toContain('Цель:');
    expect(PANEL).toContain('Записать в карточку');
    expect(PANEL).toContain('Не записывать');
  });

  it('запись по ответу оператора идёт той же дверью', () => {
    expect(IPC).toContain("'fileSearch:dataImport:answer'");
    expect(IPC).toContain('saveEngineCardGated(');
  });
});

describe('умный перенос: заезды не смешиваются', () => {
  // Правка 17.12.2026 (голосовое владельца): в карточку двигателя с приездом
  // 2026 года модуль записывал отгрузку 2024 года — данные ПРОШЛОГО заезда.
  // Правило сверки дат живёт в домене, и три вещи под него завязаны:
  //  1. заезд строки опознаётся по датам — не по одному номеру;
  //  2. поле прошлого заезда в карточку текущего не пишется;
  //  3. карточка прошлого заезда заводится, а текущая становится «повторным
  //     заездом» со ссылкой на неё.
  it('заезд строки сверяется с заездами карточек — правило в домене', () => {
    expect(DOMAIN).toContain('resolveEngineDataImportVisit');
    expect(DOMAIN).toContain('ENGINE_DATA_IMPORT_VISIT_TOLERANCE_MS');
    expect(SERVICE).toContain('resolveEngineDataImportVisit');
  });

  it('карточки номера видны и по строгой реплике — только что заведённая сразу', () => {
    // Иначе модуль завёл бы карточку прошлого заезда заново на каждом
    // проходе: в EAV-зеркале она появится только с сервера.
    expect(LOOKUP).toContain('erpEngineCards');
  });

  it('поле прошлого заезда в карточку текущего не пишется', () => {
    expect(DOMAIN).toContain('ENGINE_DATA_IMPORT_SHIPMENT_VISIT_FIELDS');
    expect(SERVICE).toContain('visit.earlierVisitFieldCodes.includes(gap.fieldCode)');
  });

  it('прошлый заезд заводится карточкой, текущий — «повторным заездом»', () => {
    expect(SERVICE).toContain('otherVisitOf');
    expect(SERVICE).toContain('repeat_arrival_flag');
    expect(SERVICE).toContain('previous_arrival_id');
  });

  it('карточка другого заезда проходит гейт дублей только по явному указанию', () => {
    const door = src('electron-app/src/main/services/engineCardWrite.ts');
    expect(door).toContain('otherVisitOf');
    expect(door).toContain('isOtherVisitOfSameNumber');
  });

  it('ответ оператора на вопрос о заведении заезда идёт той же дверью', () => {
    expect(IPC).toContain('visitLink');
    expect(IPC).toContain('otherVisitOf: visitLink.otherEngineId');
    // Флаг заездов на карточке прошлого заезда: без него серверный гейт
    // номера карточку не примет (отклонение — в PENDING).
    expect(IPC).toContain('repeat_arrival_flag = true');
  });
});

describe('умный перенос: кэша содержимого нет', () => {
  it('источник читается заново на каждом проходе', () => {
    expect(SERVICE).toContain('options.ports.readSourceSheets(source)');
    // Своего кэша содержимого у сервиса нет: он не хранит ни строк, ни листов.
    expect(SERVICE).not.toMatch(/contentCache|sheetCache|cachedSheets/);
  });

  it('память хранит ПУТИ, а не содержимое', () => {
    expect(IPC).toContain('SettingsKey.FileSearchSources');
  });
});

describe('умный перенос: пауза при работе оператора', () => {
  it('перенос встаёт на том же правиле, что автосбор фото', () => {
    expect(SERVICE).toContain('pauseWhileOperatorIdle');
    expect(SERVICE).toContain('activity:');
  });

  it('правило паузы одно на все фоновые задачи', () => {
    expect(src('electron-app/src/main/services/operatorIdlePause.ts')).toContain(
      'export async function pauseWhileOperatorIdle',
    );
  });
});

describe('умный перенос: оператор видит, что модуль сделал', () => {
  // Правка 10.12.2026 (голосовое владельца): модуль «показывает, что ищет»,
  // но непонятно, что он РЕАЛЬНО сделал. Три правила, которые легко сломать
  // правкой и которые потом стоят оператору дорого:
  //  1. цифры в индикации — из ОТЧЁТА, а не из отдельных счётчиков (иначе
  //     индикация разойдётся с журналом);
  //  2. вторая строка — про ПОСЛЕДНИЙ двигатель, а не про все;
  //  3. обновление идёт ПО ХОДУ прохода (в т.ч. фонового, по расписанию) —
  //     иначе строка теряет смысл: в конце прохода она уже не «живая».
  it('снимок индикации строится из отчёта', () => {
    expect(DOMAIN).toContain('engineDataImportProgressFromReport');
    expect(DOMAIN).toContain('sourcesScanned: report.sourcesScanned');
    expect(DOMAIN).toContain('recordsAdded: report.applied');
    // Свойх счётчиков у индикации быть не должно: числа — те же, что в отчёте.
    expect(DOMAIN).not.toMatch(/progressCounters|ownCounters/);
  });

  it('вторая строка — про последний двигатель с перечнем добавленного', () => {
    expect(DOMAIN).toContain('engineDataImportLastEngine');
    expect(DOMAIN).toContain('report.appliedList[report.appliedList.length - 1]');
    expect(DOMAIN).toContain('formatEngineDataImportLastEngine');
    expect(DOMAIN).toContain('formatEngineDataImportStats');
  });

  it('сервис отдаёт снимок по ходу прохода, а не только в конце', () => {
    expect(SERVICE).toContain('onProgress?: (progress: EngineDataImportProgress) => void');
    // Снимок отдаётся и ВО ВРЕМЯ работы (running = true), и в конце.
    expect(SERVICE).toContain('emitProgress(true)');
    expect(SERVICE).toContain('emitProgress(false)');
    // Порт индикации не должен ронять перенос.
    expect(SERVICE).toContain('индикация не должна ронять перенос');
  });

  it('индикация едет в окно по событию и запрашивается по требованию', () => {
    // Фоновый проход: оператор открыл панель ПОСЛЕ его начала — тогда
    // подписки мало, нужен ещё и запрос текущего состояния.
    expect(IPC).toContain("'fileSearch:dataImport:progress'");
    expect(IPC).toContain('win.webContents.send(\'fileSearch:dataImport:progress\'');
    expect(PRELOAD).toContain("ipcRenderer.on('fileSearch:dataImport:progress'");
    expect(SHARED_TYPES).toContain('onProgress: (handler: (progress: EngineDataImportProgress) => void)');
  });

  it('панель показывает обе строки и подписана на живое обновление', () => {
    expect(PANEL).toContain('data-data-import-stats');
    expect(PANEL).toContain('data-data-import-last-engine');
    expect(PANEL).toContain('formatEngineDataImportStats');
    expect(PANEL).toContain('formatEngineDataImportLastEngine');
    expect(PANEL).toContain('fileSearch.dataImport.onProgress');
  });

  // Правка 10.12.2026 (найдена живой проверкой): порты дёргали `report.notes`
  // ВО ВРЕМЯ `await runEngineDataImport(...)`, а `report` объявлен через `const`
  // и в этот момент ещё не инициализирован. Отлов — ReferenceError, который
  // гасился как «запись не удалась», ХОТЯ ЗАПИСЬ ПРОШЛА: оператор видел
  // «перенесено: 0», а в карточке стояла новая дата. Порты собирают
  // замечания отдельно и кладут их в отчёт после прохода.
  it('порты не трогают отчёт во время прохода (иначе — ReferenceError)', () => {
    const runAt = IPC.indexOf('runEngineDataImport({');
    const portsStart = IPC.indexOf('ports: {', runAt);
    const portsEnd = IPC.indexOf('onProgress: (progress)', portsStart);
    expect(runAt).toBeGreaterThan(0);
    expect(portsStart).toBeGreaterThan(runAt);
    expect(portsEnd).toBeGreaterThan(portsStart);
    const ports = IPC.slice(portsStart, portsEnd);
    expect(ports).not.toContain('report.');
    expect(IPC).toContain('const passNotes: string[] = [];');
    expect(IPC).toContain('report.notes.push(...passNotes);');
  });
});
