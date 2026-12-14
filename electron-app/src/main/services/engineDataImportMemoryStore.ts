// Память переноса — на диске, рядом с отчётами проходов (машинно-локально).
//
// ЗАЧЕМ. Аудит 10.12.2026: у модуля не было памяти, и каждый проход заново
// спрашивал модель (8 вызовов) и оператора (9 вопросов) про одни и те же строки
// — отсюда и «показывает, что ищет, но непонятно, что сделал». Память лежит на
// диске, поэтому переживает проход и перезапуск программы.
//
// ЧТО В НЕЙ. По ключу расхождения (файл + лист + строка + столбец + двигатель +
// поле) — что с ним сделали: записали, спросили или отказались. Значение из
// файла тоже запоминается: если книгу поправили, расхождение разбирается
// заново (новые данные из того же файла переносить нельзя запретить).
//
// В СИНК ЭТО НЕ ИДЁТ: память — машинно-локальная история фоновой задачи, как и
// отчёты рядом.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  emptyEngineDataImportMemory,
  engineDataImportMemoryRemember,
  engineDataImportMemoryTrim,
  type EngineDataImportMemory,
} from '@matricarmz/shared';

/** Файл памяти рядом с отчётами проходов. */
export const ENGINE_DATA_IMPORT_MEMORY_FILE = 'memory.json';

/** Прочитать память переноса. Битый или отсутствующий файл — пустая память. */
export async function loadEngineDataImportMemory(storageDir: string): Promise<EngineDataImportMemory> {
  try {
    const raw = await readFile(join(storageDir, ENGINE_DATA_IMPORT_MEMORY_FILE), 'utf8');
    const parsed = JSON.parse(raw) as Partial<EngineDataImportMemory> | null;
    if (!parsed || parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object') {
      return emptyEngineDataImportMemory();
    }
    return { version: 1, entries: parsed.entries as EngineDataImportMemory['entries'] };
  } catch {
    return emptyEngineDataImportMemory();
  }
}

/** Сохранить память переноса. */
export async function saveEngineDataImportMemory(
  storageDir: string,
  memory: EngineDataImportMemory,
): Promise<void> {
  try {
    await mkdir(storageDir, { recursive: true });
    await writeFile(join(storageDir, ENGINE_DATA_IMPORT_MEMORY_FILE), JSON.stringify(memory), 'utf8');
  } catch {
    // Память — не дело жизни и смерти: не сохранилась — проход повторит работу.
  }
}

/**
 * Запомнить решение по расхождению (ответ оператора или снятый вопрос).
 *
 * Вызывается из ответа оператора: вопрос снят — в следующем проходе он не
 * задаётся заново.
 */
export async function rememberEngineDataImportDecision(args: {
  storageDir: string;
  gapId: string;
  newValue: string;
  status: 'applied' | 'skipped';
  writtenValue?: string | null;
  engineId?: string | null;
  decidedBy?: 'rule' | 'ai' | 'operator';
  now?: number;
}): Promise<void> {
  const memory = await loadEngineDataImportMemory(args.storageDir);
  const next = engineDataImportMemoryRemember({
    memory,
    gapId: args.gapId,
    newValue: args.newValue,
    status: args.status,
    writtenValue: args.writtenValue ?? null,
    engineId: args.engineId ?? null,
    decidedBy: args.decidedBy ?? null,
    now: args.now ?? Date.now(),
  });
  await saveEngineDataImportMemory(args.storageDir, engineDataImportMemoryTrim(next));
}
