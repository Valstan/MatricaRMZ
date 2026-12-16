// Умный перенос данных двигателей из внешних файлов (голосовое владельца
// 09.12.2026 15:18).
//
// ЗАДАЧА. Программа сама обходит источники с данными по двигателям, сверяет их
// со всеми двигателями «Матрицы РМЗ» и переносит недостающее в карточки.
//
// ЧТО ЗДЕСЬ. Только оркестровка: проход по источникам, сопоставление с
// двигателями, решение по каждому расхождению и запись. Правила — в домене
// (`shared/src/domain/engineDataImport.ts`), файловая система и база — в
// портах.
//
// КЭША НЕТ. Содержимое источника читается заново на каждом проходе: файлы
// постоянно обновляются, и закешированное содержимое было бы враньём.
// Запоминаются ПУТИ (настройка машинно-локальная, у пользователя), а не байты.
//
// ПОРЯДОК РЕШЕНИЙ (владельца). Однозначное → пишем сами. Сомнительное →
// нейросеть («Иваныч»). Сомнение не снято → оператор: показать источник и
// цель, спросить, можно ли так записать. Только после подтверждения
// оператора данные заносятся в ячейку.
//
// ЗАПИСЬ — ТОЛЬКО ЧЕРЕЗ ЕДИНСТВЕННУЮ ДВЕРЬ (`saveEngineCardGated`). Второй
// вход в карточку разошёлся бы с гейтами дублей и авто-этапами (класс brain
// G363).

import {
  ENGINE_DATA_IMPORT_MAX_QUESTIONS,
  ENGINE_DATA_IMPORT_MAX_ROWS,
  buildEngineDataImportGaps,
  decideEngineDataImportGap,
  emptyEngineDataImportReport,
  emptyEngineDataImportMemory,
  engineDataImportCardValueText,
  engineDataImportDoubtText,
  engineDataImportFieldsFor,
  engineDataImportKnownFields,
  engineDataImportMemoryDone,
  engineDataImportMemoryEntry,
  engineDataImportMemoryRemember,
  engineDataImportMemoryTrim,
  engineDataImportProgressFromReport,
  engineDataImportQuestionOptions,
  engineDataImportTarget,
  engineDataImportTargetCodes,
  parseEngineDataImportRows,
  type ContractKind,
  type EngineDataImportAdvice,
  type EngineDataImportAiRequest,
  type EngineDataImportEngineMatch,
  type EngineDataImportGap,
  type EngineDataImportMemory,
  type EngineDataImportProgress,
  type EngineDataImportQuestion,
  type EngineDataImportReferenceMatch,
  type EngineDataImportReport,
  type EngineDataImportRow,
  type EngineDataImportTarget,
  type FileSearchExcelSheet,
  type FileSearchSource,
} from '@matricarmz/shared';

import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { pauseWhileOperatorIdle } from './operatorIdlePause.js';

/**
 * Двери, через которые перенос ходит наружу.
 *
 * Вынесены в порты намеренно: правила переноса проверяются без диска, без
 * сервера и без базы — иначе «спорное не угадываем» было бы нечем доказать.
 */
export type EngineDataImportPorts = {
  /** Листы источника. Читается заново каждый проход — кэша нет. */
  readSourceSheets: (source: FileSearchSource) => Promise<FileSearchExcelSheet[]>;
  /** Найти двигателей по номеру из файла (пусто — двигателя нет). */
  findEngines: (engineNumber: string) => Promise<EngineDataImportEngineMatch>;
  /** Записать поля в карточку (единственная дверь — `saveEngineCardGated`). */
  writeEngineFields: (engineId: string, fields: Record<string, unknown>) => Promise<void>;
  /**
   * Найти запись справочника по значению из файла (марка двигателя).
   *
   * null — соответствия нет: тогда значение молча не пишется, а расхождение
   * уходит на разбор (сначала нейросеть, потом оператор).
   */
  resolveReference?: (
    target: EngineDataImportTarget,
    text: string,
  ) => Promise<EngineDataImportReferenceMatch | null> | EngineDataImportReferenceMatch | null;
  /**
   * Память переноса: что уже сделано (переживает проход).
   *
   * Без неё каждый проход заново спрашивал бы модель и оператора про одни и те
   * же строки — от этого и появилось «показывает, что ищет, но непонятно, что
   * сделал» (аудит 10.12.2026).
   */
  memory?: {
    load: () => Promise<EngineDataImportMemory>;
    save: (memory: EngineDataImportMemory) => Promise<void>;
  };
  /**
   * Завести карточку двигателя, которого нет в программе (заказ владельца
   * 09.12.2026), и записать в неё поля — той же дверью `saveEngineCardGated`.
   */
  createEngineCard: (args: {
    engineNumber: string;
    fields: Record<string, unknown>;
  }) => Promise<{ ok: true; engineId: string } | { ok: false; error: string }>;
  /** Совет нейросети по сомнительному расхождению (серверный реестр инструментов). */
  askAi: (request: EngineDataImportAiRequest) => Promise<EngineDataImportAdvice | null>;
};

/** Что переносу нужно снаружи. */
export type EngineDataImportOptions = {
  ports: EngineDataImportPorts;
  /** Источники (файлы), добавленные оператором (машинно-локальная настройка). */
  sources: readonly FileSearchSource[];
  /** Активность оператора — чтобы перенос вставал, пока он в программе работает. */
  activity?: import('@matricarmz/shared').EngineDataImportActivity | undefined;
  /** Журнал клиента. */
  log: (line: string) => void;
  /**
   * Снимок прогресса по ходу прохода — оператору.
   *
   * Не обязателен: без него проход идёт как раньше (итог — в отчёте). С ним
   * индикация в интерфейсе обновляется ВО ВРЕМЯ работы, а не после неё.
   * Снимок — это те же счётчики отчёта, ничего нового не выдумывается.
   */
  onProgress?: (progress: EngineDataImportProgress) => void;
  /** Часы (для тестов). */
  now?: () => number;
};

/** Значение поля карточки — строкой (как оператор видит на экране). */
function cardValue(card: Record<string, unknown> | null, code: string): string | null {
  if (!card) return null;
  return engineDataImportCardValueText(card[code]);
}

/**
 * Записать поле в карточку.
 *
 * Этап-флаг поднимается вместе с датой: дата отгрузки без флага «отгружен
 * заказчику» — это дата в пустоте (в карточке дата этапа и флаг — одно
 * целое).
 *
 * Значение вида двигателя идёт ссылкой на марку из справочника (решение
 * владельца 11.12.2026): `engineDataImportFieldsFor` собирает и вид, и
 * `engine_brand_id` с подписью — одним правилом, чтобы в одном пути не
 * оказалось 'military', а в другом — набранный текст.
 *
 * Возвращает записанные поля — их же кладём в память переноса.
 */
async function writeGap(
  options: EngineDataImportOptions,
  gap: EngineDataImportGap,
  engineId: string,
  fieldCode: string,
  value: string,
): Promise<Record<string, unknown>> {
  const target = engineDataImportTarget(fieldCode);
  if (!target) throw new Error(`поле карточки «${fieldCode}» неизвестно`);
  const fields = engineDataImportFieldsFor({ target, value, reference: gap.reference });
  if (!fields) throw new Error(`значение «${value}» не приводится к виду поля «${target.label}»`);
  await options.ports.writeEngineFields(engineId, fields);
  return fields;
}

/**
 * Ссылки на справочник для строки файла: вид двигателя → марка.
 *
 * Ищем ДО разбора расхождений: домен чист и синхронен, а справочник читает
 * главный процесс. Нет соответствия — ссылки нет, и модуль ничего молча не
 * пишет: расхождение уходит на разбор (сначала нейросеть, потом оператор).
 */
async function resolveRowReferences(
  options: EngineDataImportOptions,
  row: EngineDataImportRow,
): Promise<Map<string, EngineDataImportReferenceMatch | null>> {
  const out = new Map<string, EngineDataImportReferenceMatch | null>();
  const resolver = options.ports.resolveReference;
  if (!resolver) return out;
  for (const cell of row.cells) {
    const text = cell.value.trim();
    if (!text || out.has(text)) continue;
    const target = engineDataImportTargetCodes(cell.header)
      .map((code) => engineDataImportTarget(code))
      .find((item): item is EngineDataImportTarget => !!item && !!item.reference);
    if (!target) continue;
    out.set(text, (await resolver(target, text)) ?? null);
  }
  return out;
}

/** Вопрос оператору — с показом источника и цели. */
function buildQuestion(args: {
  gap: EngineDataImportGap;
  advice: EngineDataImportAdvice | null;
  now: number;
  engineId?: string | null;
  createCard?: boolean;
  kind?: ContractKind | null;
  plannedFields?: { code: string; label: string; value: string }[];
}): EngineDataImportQuestion {
  return {
    id: args.gap.id,
    gapId: args.gap.id,
    engineId: args.engineId ?? args.gap.engineId,
    engineNumber: args.gap.engineNumber,
    sourceName: args.gap.sourceName,
    sourcePath: args.gap.sourcePath,
    sheetName: args.gap.sheetName,
    rowNumber: args.gap.rowNumber,
    columnHeader: args.gap.columnHeader,
    newValue: args.gap.newValue,
    fieldCode: args.gap.fieldCode,
    fieldLabel: args.gap.fieldLabel,
    currentValue: args.gap.currentValue,
    doubt: args.gap.doubt,
    doubtText: engineDataImportDoubtText(args.gap.doubt),
    aiAdvice: args.advice,
    options: engineDataImportQuestionOptions(),
    createdAt: args.now,
    createCard: args.createCard === true,
    kind: args.kind ?? null,
    plannedFields: args.plannedFields ?? [],
  };
}

/**
 * Вопрос о заведении карточки.
 *
 * Отдельный вид вопроса: карточки двигателя нет, а завести её без вида нельзя
 * (гейт владельца). Оператору показывают источник (файл, лист, строка), номер
 * двигателя и перечень полей, которые поедут в новую карточку, и предлагают
 * выбрать вид.
 */
function buildCreateCardQuestion(args: {
  gap: EngineDataImportGap;
  now: number;
  plannedFields: { code: string; label: string; value: string }[];
}): EngineDataImportQuestion {
  return {
    id: `create:${args.gap.id}`,
    gapId: args.gap.id,
    engineId: null,
    engineNumber: args.gap.engineNumber,
    sourceName: args.gap.sourceName,
    sourcePath: args.gap.sourcePath,
    sheetName: args.gap.sheetName,
    rowNumber: args.gap.rowNumber,
    columnHeader: args.gap.columnHeader,
    newValue: args.gap.newValue,
    fieldCode: null,
    fieldLabel: null,
    currentValue: null,
    doubt: 'kind_required',
    doubtText: engineDataImportDoubtText('kind_required'),
    aiAdvice: null,
    options: engineDataImportQuestionOptions(),
    createdAt: args.now,
    createCard: true,
    kind: null,
    plannedFields: args.plannedFields,
  };
}

/**
 * Один проход умного переноса.
 *
 * Возвращает отчёт: что прочитано, что нашлось, что записано, что спросили у
 * нейросети и что осталось ждать оператора.
 */
export async function runEngineDataImport(
  options: EngineDataImportOptions,
): Promise<EngineDataImportReport> {
  const now = options.now ?? (() => Date.now());
  const report = emptyEngineDataImportReport(now());
  const sources = options.sources ?? [];
  // ПАМЯТЬ ПЕРЕНОСА: что уже сделано в прошлых проходах. Лежит на диске и
  // переживает проход — иначе каждый проход заново спрашивал бы модель и
  // оператора про одни и те же строки.
  const loadedMemory = await options.ports.memory?.load().catch(() => emptyEngineDataImportMemory());
  let memory: EngineDataImportMemory = loadedMemory ?? emptyEngineDataImportMemory();
  if (sources.length === 0) {
    report.notes.push('Источники не добавлены — переносить нечего');
    return report;
  }

  /**
   * Отдать оператору снимок того, что уже сделано.
   *
   * Снимок строится ИЗ ОТЧЁТА — того же, что уходит в журнал и на диск. Значит
   * индикация и журнал не могут разойтись: числа в строке — это ровно то, что
   * модуль реально сделал. Порта `onProgress` может не быть (тогда проход идёт
   * как раньше), а вот ломать его нельзя — поэтому ошибка порта молча
   * игнорируется: индикация не должна ронять перенос.
   */
  const emitProgress = (running: boolean): void => {
    if (!options.onProgress) return;
    try {
      options.onProgress(engineDataImportProgressFromReport(report, running));
    } catch {
      // индикация не должна ронять перенос
    }
  };

  let rowsTotal = 0;

  emitProgress(true);

  for (const source of sources) {
    const gate = await pauseWhileOperatorIdle({
      activity: options.activity,
      pauses: report.pauses,
      notes: report.notes,
      log: options.log,
      context: `источник «${source.name}»`,
      label: 'engine-data-import',
      now,
    });
    if (gate === 'stop') break;

    let sheets: FileSearchExcelSheet[] = [];
    try {
      sheets = await options.ports.readSourceSheets(source);
    } catch (e) {
      report.notes.push(`«${source.name}»: прочитать не удалось — ${String(e)}`);
      continue;
    }
    report.sourcesScanned += 1;
    emitProgress(true);

    for (const sheet of sheets) {
      const { rows, rowsWithoutEngine } = parseEngineDataImportRows({
        sourceId: source.id,
        sourceName: source.name,
        sheet,
      });
      report.rowsParsed += rows.length;
      report.rowsWithoutEngine += rowsWithoutEngine;
      emitProgress(true);

      for (const row of rows) {
        if (rowsTotal >= ENGINE_DATA_IMPORT_MAX_ROWS) {
          report.notes.push(
            `Строк больше ${ENGINE_DATA_IMPORT_MAX_ROWS} за проход — остальные ждут следующего`,
          );
          break;
        }
        rowsTotal += 1;

        const rowGate = await pauseWhileOperatorIdle({
          activity: options.activity,
          pauses: report.pauses,
          notes: report.notes,
          log: options.log,
          context: `строка ${row.rowNumber} файла «${source.name}»`,
          label: 'engine-data-import',
          now,
        });
        if (rowGate === 'stop') break;

        const match = await options.ports.findEngines(row.engineNumber).catch(() => ({
          engineNumber: row.engineNumber,
          candidates: [],
          card: null,
        }));

        // Ссылка на справочник (марка двигателя) ищется ДО разбора расхождений:
        // домен чист и синхронен, а справочник читает главный процесс.
        const references = await resolveRowReferences(options, row);
        const gaps = buildEngineDataImportGaps({
          row,
          match,
          sourcePath: source.path,
          resolveReference: (_target, text) => references.get(text) ?? null,
        });
        report.gapsFound += gaps.length;

        // КАРТОЧКИ НЕТ (заказ владельца 09.12.2026): её предлагается завести и
        // заполнить теми данными из файла, которые однозначно соответствуют
        // полям карточки.
        let engineId = match.candidates.length === 1 ? match.candidates[0]!.engineId : null;
        let card = match.card;
        /** Расхождения, уже записанные вместе с заведением карточки. */
        const writtenGapIds = new Set<string>();

        if (match.candidates.length === 0) {
          const kindGap = gaps.find((gap) => gap.fieldCode === 'engine_kind');
          const kind = typeof kindGap?.payload === 'string' ? (kindGap.payload as ContractKind) : null;
          const planned = gaps.filter(
            (gap) =>
              gap.doubt === 'none' &&
              gap.fieldCode &&
              gap.fieldCode !== 'engine_kind' &&
              gap.payload != null,
          );
          const plannedFields = planned.map((gap) => ({
            code: gap.fieldCode!,
            label: gap.fieldLabel ?? gap.fieldCode!,
            value: gap.newValue,
          }));

          if (!kind) {
            // Вида двигателя в файле нет, а без него карточку завести нельзя
            // (гейт владельца). Решает человек: вид выбирает он.
            if (report.questions.length >= ENGINE_DATA_IMPORT_MAX_QUESTIONS) {
              report.skipped.push({
                engineNumber: row.engineNumber,
                sourceName: source.name,
                sheetName: row.sheetName,
                rowNumber: row.rowNumber,
                columnHeader: 'вид двигателя',
                newValue: '—',
                reason: 'over_limit',
                detail: `вопросов уже ${ENGINE_DATA_IMPORT_MAX_QUESTIONS} за проход — карточка ждёт следующего`,
              });
              continue;
            }
            report.questions.push(
              buildCreateCardQuestion({
                gap: gaps[0] ?? {
                  id: `create:${row.engineNumber}`,
                  engineNumber: row.engineNumber,
                  engineId: null,
                  engineCandidates: [],
                  sourceId: source.id,
                  sourceName: source.name,
                  sourcePath: source.path,
                  sheetName: row.sheetName,
                  rowNumber: row.rowNumber,
                  columnIndex: -1,
                  columnHeader: 'вид двигателя',
                  fieldCode: null,
                  fieldLabel: null,
                  fieldKind: null,
                  currentValue: null,
                  newValue: '',
                  payload: null,
                  doubt: 'kind_required',
                  reference: null,
                  cardMissing: true,
                  rowCells: [],
                },
                now: now(),
                plannedFields,
              }),
            );
            report.skipped.push({
              engineNumber: row.engineNumber,
              sourceName: source.name,
              sheetName: row.sheetName,
              rowNumber: row.rowNumber,
              columnHeader: 'вид двигателя',
              newValue: '—',
              reason: 'kind_required',
              detail: 'двигателя нет в программе, вида двигателя в файле нет — карточка ждёт решения оператора',
            });
            continue;
          }

          // Вид из файла — карточка заводится сама, и в неё пишутся только
          // однозначные поля (сомнительные — отдельно, через нейросеть и
          // оператора).
          const fields: Record<string, unknown> = {
            engine_number: row.engineNumber,
            engine_kind: kind,
          };
          // Вид из файла — это МАРКА: в карточку кладём ссылку на запись
          // справочника марок (решение владельца 11.12.2026), а не текст.
          const kindTarget = engineDataImportTarget('engine_kind');
          if (kindGap?.reference && kindTarget?.reference) {
            fields[kindTarget.reference.idCode] = kindGap.reference.id;
            fields[kindTarget.reference.nameCode] = kindGap.reference.name;
          }
          for (const gap of planned) {
            const target = engineDataImportTarget(gap.fieldCode!);
            if (!target) continue;
            fields[gap.fieldCode!] = gap.payload;
            if (target.stageFlag) fields[target.stageFlag.code] = true;
            writtenGapIds.add(gap.id);
          }
          // Вид ушёл в карточку вместе с заведением — второй раз не пишем.
          if (kindGap) writtenGapIds.add(kindGap.id);
          const created = await options.ports
            .createEngineCard({ engineNumber: row.engineNumber, fields })
            .catch((e) => ({ ok: false as const, error: String(e) }));
          if (!created.ok) {
            report.skipped.push({
              engineNumber: row.engineNumber,
              sourceName: source.name,
              sheetName: row.sheetName,
              rowNumber: row.rowNumber,
              columnHeader: 'карточка двигателя',
              newValue: row.engineNumber,
              reason: 'write_failed',
              detail: `карточку завести не удалось: ${created.error}`,
            });
            continue;
          }
          engineId = created.engineId;
          card = {};
          report.cardsCreated += 1;
          report.createdList.push({
            engineId,
            engineNumber: row.engineNumber,
            kind,
            fields: plannedFields,
            decidedBy: 'rule',
            sourceName: source.name,
            sheetName: row.sheetName,
            rowNumber: row.rowNumber,
          });
          for (const gap of planned) {
            report.applied += 1;
            report.appliedList.push({
              engineId,
              engineNumber: gap.engineNumber,
              fieldCode: gap.fieldCode!,
              fieldLabel: gap.fieldLabel ?? gap.fieldCode!,
              value: gap.newValue,
              sourceName: gap.sourceName,
              sheetName: gap.sheetName,
              rowNumber: gap.rowNumber,
              decidedBy: 'rule',
            });
          }
          emitProgress(true);
        } else if (match.candidates.length === 1) {
          report.enginesMatched += 1;
        }

        for (const gap of gaps) {
          // Поле, уже записанное вместе с заведением карточки, — не трогаем.
          if (writtenGapIds.has(gap.id)) continue;

          // ПАМЯТЬ ПЕРЕНОСА: это расхождение уже разбирали в прошлом проходе, и
          // с тех пор книга не менялась. Повторно ни модель, ни оператора не
          // спрашиваем (аудит 10.12.2026: «непонятно, что модуль уже сделал»).
          const memoryEntry = engineDataImportMemoryEntry(memory, gap);
          if (engineDataImportMemoryDone({ entry: memoryEntry, currentValue: gap.currentValue })) {
            report.alreadyDone += 1;
            continue;
          }

          const decision = decideEngineDataImportGap(gap);

          // Однозначное расхождение: поле известно, пустое, тип совпал.
          if (decision === 'auto' && engineId && gap.fieldCode) {
            try {
              const written = await writeGap(options, gap, engineId, gap.fieldCode, gap.newValue);
              memory = engineDataImportMemoryRemember({
                memory,
                gapId: gap.id,
                newValue: gap.newValue,
                status: 'applied',
                writtenValue: engineDataImportCardValueText(written[gap.fieldCode] ?? null),
                engineId,
                decidedBy: 'rule',
                now: now(),
              });
              report.applied += 1;
              report.appliedList.push({
                engineId,
                engineNumber: gap.engineNumber,
                fieldCode: gap.fieldCode,
                fieldLabel: gap.fieldLabel ?? gap.fieldCode,
                value: gap.newValue,
                sourceName: gap.sourceName,
                sheetName: gap.sheetName,
                rowNumber: gap.rowNumber,
                decidedBy: 'rule',
              });
              emitProgress(true);
              continue;
            } catch (e) {
              report.skipped.push({
                engineNumber: gap.engineNumber,
                sourceName: gap.sourceName,
                sheetName: gap.sheetName,
                rowNumber: gap.rowNumber,
                columnHeader: gap.columnHeader,
                newValue: gap.newValue,
                reason: 'write_failed',
                detail: String(e),
              });
              continue;
            }
          }

          // Сомнительное: сначала нейросеть.
          let advice: EngineDataImportAdvice | null = null;
          if (decision === 'ai') {
            report.aiConsulted += 1;
            const request: EngineDataImportAiRequest = {
              engineNumber: gap.engineNumber,
              engineCandidates: gap.engineCandidates,
              columnHeader: gap.columnHeader,
              newValue: gap.newValue,
              rowCells: gap.rowCells,
              currentValue: gap.currentValue,
              doubt: gap.doubt,
              sourceName: gap.sourceName,
              sheetName: gap.sheetName,
              rowNumber: gap.rowNumber,
              knownFields: engineDataImportKnownFields(),
              cardMissing: gap.cardMissing,
            };
            advice = await options.ports.askAi(request).catch(() => null);

            if (advice?.disposition === 'write') {
              const fieldCode = advice.fieldCode ?? gap.fieldCode;
              const targetEngineId = advice.targetEngineId ?? engineId;
              const target = fieldCode ? engineDataImportTarget(fieldCode) : null;
              const current = fieldCode ? cardValue(card, fieldCode) : null;
              // Записать можно только в ПУСТОЕ поле и только по правилу
              // (поле из известных + автоматическое). Занятое поле — это
              // решение человека: нейросеть не имеет права затереть ввод.
              const canWrite =
                !!target &&
                !!targetEngineId &&
                target.auto &&
                current == null &&
                engineDataImportFieldsFor({ target, value: gap.newValue, reference: gap.reference }) != null;
              if (canWrite && fieldCode && targetEngineId) {
                try {
                  const written = await writeGap(options, gap, targetEngineId, fieldCode, gap.newValue);
                  memory = engineDataImportMemoryRemember({
                    memory,
                    gapId: gap.id,
                    newValue: gap.newValue,
                    status: 'applied',
                    writtenValue: engineDataImportCardValueText(written[fieldCode] ?? null),
                    engineId: targetEngineId,
                    decidedBy: 'ai',
                    now: now(),
                  });
                  report.applied += 1;
                  report.appliedList.push({
                    engineId: targetEngineId,
                    engineNumber: gap.engineNumber,
                    fieldCode,
                    fieldLabel: target.label,
                    value: gap.newValue,
                    sourceName: gap.sourceName,
                    sheetName: gap.sheetName,
                    rowNumber: gap.rowNumber,
                    decidedBy: 'ai',
                  });
                  emitProgress(true);
                  continue;
                } catch (e) {
                  report.skipped.push({
                    engineNumber: gap.engineNumber,
                    sourceName: gap.sourceName,
                    sheetName: gap.sheetName,
                    rowNumber: gap.rowNumber,
                    columnHeader: gap.columnHeader,
                    newValue: gap.newValue,
                    reason: 'write_failed',
                    detail: String(e),
                  });
                  continue;
                }
              }
            } else if (advice?.disposition === 'skip') {
              memory = engineDataImportMemoryRemember({
                memory,
                gapId: gap.id,
                newValue: gap.newValue,
                status: 'skipped',
                engineId,
                decidedBy: 'ai',
                now: now(),
              });
              report.skipped.push({
                engineNumber: gap.engineNumber,
                sourceName: gap.sourceName,
                sheetName: gap.sheetName,
                rowNumber: gap.rowNumber,
                columnHeader: gap.columnHeader,
                newValue: gap.newValue,
                reason: 'ai_skipped',
                detail: advice.reason,
              });
              continue;
            }
          }

          // Сомнение не снято — решает оператор.
          if (report.questions.length >= ENGINE_DATA_IMPORT_MAX_QUESTIONS) {
            report.skipped.push({
              engineNumber: gap.engineNumber,
              sourceName: gap.sourceName,
              sheetName: gap.sheetName,
              rowNumber: gap.rowNumber,
              columnHeader: gap.columnHeader,
              newValue: gap.newValue,
              reason: 'over_limit',
              detail: `вопросов уже ${ENGINE_DATA_IMPORT_MAX_QUESTIONS} за проход — остальные ждут следующего`,
            });
            continue;
          }
          // Вопрос задан — запомнили: в следующем проходе тот же вопрос
          // оператору и модели не задаётся заново.
          memory = engineDataImportMemoryRemember({
            memory,
            gapId: gap.id,
            newValue: gap.newValue,
            status: 'asked',
            engineId,
            decidedBy: advice ? 'ai' : null,
            now: now(),
          });
          report.questions.push(buildQuestion({ gap, advice, now: now(), engineId }));
        }
      }
    }
  }

  report.finishedAt = now();
  // Память переноса сохраняем: она должна пережить проход.
  if (options.ports.memory) {
    await options.ports.memory.save(engineDataImportMemoryTrim(memory)).catch(() => undefined);
  }
  options.log(
    `engine-data-import: источников ${report.sourcesScanned}, строк ${report.rowsParsed}, ` +
      `расхождений ${report.gapsFound}, карточек заведено ${report.cardsCreated}, ` +
      `записано ${report.applied}, уже перенесено ${report.alreadyDone}, ` +
      `нейросеть спрошена ${report.aiConsulted} раз, ` +
      `вопросов оператору ${report.questions.length}`,
  );
  // Финальный снимок: проход закончен, но числа те же — из отчёта.
  emitProgress(false);
  return report;
}

/** Папка рядом с программой, где лежат отчёты проходов (машинно-локально). */
export const ENGINE_DATA_IMPORT_DIR_NAME = 'engine-data-import';

/** Сколько отчётов храним рядом с программой. */
export const ENGINE_DATA_IMPORT_REPORT_HISTORY = 20;

/**
 * Сохранить отчёт прохода.
 *
 * Отчёт лежит рядом с программой, а не в базе: это машинно-локальная история
 * фоновой задачи, и в синк она попадать не должна.
 */
export async function saveEngineDataImportReport(
  storageDir: string,
  report: EngineDataImportReport,
): Promise<void> {
  try {
    await mkdir(storageDir, { recursive: true });
    await writeFile(join(storageDir, 'last-report.json'), JSON.stringify(report), 'utf8');
    await writeFile(
      join(storageDir, `report-${report.startedAt}.json`),
      JSON.stringify(report),
      'utf8',
    );
    // История не растёт бесконечно: старые отчёты убираем.
    const files = await readdir(storageDir).catch(() => [] as string[]);
    const reports = files.filter((name) => /^report-\d+\.json$/.test(name)).sort();
    for (const name of reports.slice(0, Math.max(0, reports.length - ENGINE_DATA_IMPORT_REPORT_HISTORY))) {
      await rm(join(storageDir, name), { force: true }).catch(() => undefined);
    }
  } catch {
    // Отчёт — не дело жизни и смерти: его не удалось сохранить — пишем в журнал.
  }
}

/** Прочитать сохранённые отчёты (новые сверху). */
export async function readEngineDataImportReports(
  storageDir: string,
  limit = ENGINE_DATA_IMPORT_REPORT_HISTORY,
): Promise<EngineDataImportReport[]> {
  try {
    const files = await readdir(storageDir);
    const names = files.filter((name) => /^report-\d+\.json$/.test(name)).sort().reverse().slice(0, limit);
    const out: EngineDataImportReport[] = [];
    for (const name of names) {
      const raw = await readFile(join(storageDir, name), 'utf8').catch(() => '');
      if (!raw) continue;
      try {
        out.push(JSON.parse(raw) as EngineDataImportReport);
      } catch {
        // битый отчёт — пропускаем
      }
    }
    return out;
  } catch {
    return [];
  }
}