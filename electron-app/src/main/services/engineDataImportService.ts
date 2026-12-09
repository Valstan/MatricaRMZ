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
  engineDataImportCardValueText,
  engineDataImportDoubtText,
  engineDataImportKnownFields,
  engineDataImportPayload,
  engineDataImportQuestionOptions,
  engineDataImportTarget,
  parseEngineDataImportRows,
  type EngineDataImportAdvice,
  type EngineDataImportAiRequest,
  type EngineDataImportEngineMatch,
  type EngineDataImportGap,
  type EngineDataImportQuestion,
  type EngineDataImportReport,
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
 */
async function writeGap(
  options: EngineDataImportOptions,
  gap: EngineDataImportGap,
  engineId: string,
  fieldCode: string,
  value: string,
): Promise<void> {
  const target = engineDataImportTarget(fieldCode);
  if (!target) throw new Error(`поле карточки «${fieldCode}» неизвестно`);
  const payload = engineDataImportPayload(target, value);
  if (payload == null) throw new Error(`значение «${value}» не приводится к виду поля «${target.label}»`);
  const fields: Record<string, unknown> = { [fieldCode]: payload };
  if (target.stageFlag) fields[target.stageFlag.code] = true;
  await options.ports.writeEngineFields(engineId, fields);
}

/** Вопрос оператору — с показом источника и цели. */
function buildQuestion(args: {
  gap: EngineDataImportGap;
  advice: EngineDataImportAdvice | null;
  now: number;
}): EngineDataImportQuestion {
  return {
    id: args.gap.id,
    gapId: args.gap.id,
    engineId: args.gap.engineId,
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
  if (sources.length === 0) {
    report.notes.push('Источники не добавлены — переносить нечего');
    return report;
  }

  let rowsTotal = 0;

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

    for (const sheet of sheets) {
      const { rows, rowsWithoutEngine } = parseEngineDataImportRows({
        sourceId: source.id,
        sourceName: source.name,
        sheet,
      });
      report.rowsParsed += rows.length;
      report.rowsWithoutEngine += rowsWithoutEngine;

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
        if (match.candidates.length === 1) report.enginesMatched += 1;

        const gaps = buildEngineDataImportGaps({ row, match, sourcePath: source.path });
        report.gapsFound += gaps.length;

        for (const gap of gaps) {
          const decision = decideEngineDataImportGap(gap);

          // Двигателя нет — писать некуда: это не вопрос о поле, а находка в
          // отчёт (карточку заводит человек).
          if (gap.doubt === 'engine_not_found') {
            report.skipped.push({
              engineNumber: gap.engineNumber,
              sourceName: gap.sourceName,
              sheetName: gap.sheetName,
              rowNumber: gap.rowNumber,
              columnHeader: gap.columnHeader,
              newValue: gap.newValue,
              reason: 'engine_not_found',
              detail: 'двигателя нет в программе — переносить некуда',
            });
            continue;
          }

          // Однозначное расхождение: поле известно, пустое, тип совпал.
          if (decision === 'auto' && gap.engineId && gap.fieldCode) {
            try {
              await writeGap(options, gap, gap.engineId, gap.fieldCode, gap.newValue);
              report.applied += 1;
              report.appliedList.push({
                engineId: gap.engineId,
                engineNumber: gap.engineNumber,
                fieldCode: gap.fieldCode,
                fieldLabel: gap.fieldLabel ?? gap.fieldCode,
                value: gap.newValue,
                sourceName: gap.sourceName,
                sheetName: gap.sheetName,
                rowNumber: gap.rowNumber,
                decidedBy: 'rule',
              });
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
              currentValue: gap.currentValue,
              doubt: gap.doubt,
              sourceName: gap.sourceName,
              sheetName: gap.sheetName,
              rowNumber: gap.rowNumber,
              knownFields: engineDataImportKnownFields(),
            };
            advice = await options.ports.askAi(request).catch(() => null);

            if (advice?.disposition === 'write') {
              const fieldCode = advice.fieldCode ?? gap.fieldCode;
              const engineId = advice.targetEngineId ?? gap.engineId;
              const target = fieldCode ? engineDataImportTarget(fieldCode) : null;
              const current = fieldCode ? cardValue(match.card, fieldCode) : null;
              // Записать можно только в ПУСТОЕ поле и только по правилу
              // (поле из известных + автоматическое). Занятое поле — это
              // решение человека: нейросеть не имеет права затереть ввод.
              const canWrite =
                !!target &&
                !!engineId &&
                target.auto &&
                current == null &&
                engineDataImportPayload(target, gap.newValue) != null;
              if (canWrite && fieldCode && engineId) {
                try {
                  await writeGap(options, gap, engineId, fieldCode, gap.newValue);
                  report.applied += 1;
                  report.appliedList.push({
                    engineId,
                    engineNumber: gap.engineNumber,
                    fieldCode,
                    fieldLabel: target.label,
                    value: gap.newValue,
                    sourceName: gap.sourceName,
                    sheetName: gap.sheetName,
                    rowNumber: gap.rowNumber,
                    decidedBy: 'ai',
                  });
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
          report.questions.push(buildQuestion({ gap, advice, now: now() }));
        }
      }
    }
  }

  report.finishedAt = now();
  options.log(
    `engine-data-import: источников ${report.sourcesScanned}, строк ${report.rowsParsed}, ` +
      `расхождений ${report.gapsFound}, записано ${report.applied}, ` +
      `нейросеть спрошена ${report.aiConsulted} раз, вопросов оператору ${report.questions.length}`,
  );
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