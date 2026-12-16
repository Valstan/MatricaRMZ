// Совет нейросети по сомнительному расхождению умного переноса данных
// двигателей (голосовое владельца 09.12.2026 15:18).
//
// ЗАЧЕМ. Программа читает внешние файлы с данными по двигателям и сверяет их
// с карточками. Однозначное она догадывается сама (пустое поле, подходящий
// тип, ровно один двигатель). Сомнительное — нет: заголовок столбца подходит
// нескольким полям, значение не приводится к виду поля, номер двигателя
// подходит нескольким карточкам. Тогда она спрашивает нейронку: «вот строка
// из файла и вот карточка — какое поле заполнить?».
//
// НЕЙРОСЕТЬ — СОВЕТЧИК, А НЕ СУДЬЯ. Совет не может назвать поле, которого нет
// в списке полей карточки, и не может выбрать двигателя, которого не было
// среди кандидатов: выдуманное значение — это запись в чужую карточку. Поэтому
// ответ проверяется, а несоответствие downgrad'ится до «на разбор» (человеку).
//
// ПРОМПТ. System — константа (без даты и без живых чисел: иначе пропадает кэш
// запроса, см. `aiPromptPrefix.guard.test.ts`). Все переменные величины — в
// user-сообщении.

import type { EngineDataImportAdvice, EngineDataImportAiRequest } from '@matricarmz/shared';

import { AI_MODEL_CHAT, AI_TIMEOUT_MS, isAiEnabled } from './common.js';
import { callLlmJson, isLlmConfigured } from './llmProvider.js';

/** Имя инструмента, которым модель отвечает. */
export const ENGINE_DATA_IMPORT_ADVICE_TOOL = 'advise_engine_data_import';

/** Что можно ответить — тот же список, что и в домене. */
const DISPOSITIONS = ['write', 'skip', 'review'] as const;

/** Сколько символов оставляем от объяснения нейросети. */
const REASON_MAX_CHARS = 500;

/** Сколько символов оставляем от «что это может быть». */
const WHAT_IT_IS_MAX_CHARS = 200;

/**
 * System-промпт совета — КОНСТАНТА.
 *
 * Ни даты, ни номеров двигателей: всё переменное уходит в user-сообщение,
 * иначе префикс запроса перестаёт быть кэшируемым.
 */
const ADVICE_SYSTEM = [
  'Ты — советчик по умному переносу данных двигателей в программе «Матрица РМЗ».',
  'Программа читает внешние файлы (книги Excel) с данными по двигателям, сверяет их с карточками двигателей',
  'и хочет донести недостающие сведения до карточек. Однозначное она решает сама; к тебе она',
  'приходит с тем, в чём сама не уверена.',
  'Отвечай ОДНИМ вызовом инструмента advise_engine_data_import и больше ничем.',
  '',
  'Ты отвечаешь на ТРИ вопроса:',
  '· whatItIs — что это вообще может быть (например «дата отгрузки двигателя», «реквизит накладной»);',
  '· fieldCode — в какое поле карточки это положить, код только из списка knownFields;',
  '· shouldEnter — вносить ли это значение в программу вообще (true — да, false — нет, не нужно).',
  '',
  'Правила ответа:',
  '· disposition — итог решения:',
  '  · write — значение верное, его можно записать в названное поле карточки;',
  '  · skip — значение к этой карточке не относится, записывать нечего;',
  '  · review — сомнение осталось, решает человек.',
  '· fieldCode — код поля карточки из списка knownFields, и только из него. Другого кода не бывает.',
  '· targetEngineId — id двигателя из списка кандидатов, и только из него.',
  '· reason — коротко по-русски, почему такое решение (это видит оператор).',
  '· confidence — насколько уверен: от 0 до 1.',
  '',
  'Если сомневаешься — бери review: лишняя запись в карточке хуже, чем отсутствие записи.',
].join('\n');

/** Ответ модели в сыром виде. */
type RawAdvice = {
  disposition?: unknown;
  whatItIs?: unknown;
  fieldCode?: unknown;
  shouldEnter?: unknown;
  targetEngineId?: unknown;
  reason?: unknown;
  confidence?: unknown;
};

function clampConfidence(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0.5;
  if (num < 0) return 0;
  if (num > 1) return 1;
  return num;
}

/**
 * Привести ответ модели к совету.
 *
 * Всё, что модель ответила не по списку полей или не по кандидатам, — не
 * решение: такой ответ превращается в «на разбор» (человеку), а не в запись
 * в карточку.
 */
export function normalizeEngineDataImportAdvice(
  raw: unknown,
  request: EngineDataImportAiRequest,
): EngineDataImportAdvice {
  const input = (raw && typeof raw === 'object' ? raw : {}) as RawAdvice;
  const askedAt = Date.now();

  const dispositionRaw = String(input.disposition ?? '').trim();
  const disposition = (DISPOSITIONS as readonly string[]).includes(dispositionRaw)
    ? (dispositionRaw as EngineDataImportAdvice['disposition'])
    : 'review';

  const knownCodes = new Set((request.knownFields ?? []).map((item) => String(item.code ?? '').trim()));
  const fieldRaw = String(input.fieldCode ?? '').trim();
  const fieldCode = knownCodes.has(fieldRaw) ? fieldRaw : null;

  const candidateIds = new Set((request.engineCandidates ?? []).map((item) => String(item.engineId ?? '').trim()));
  const engineRaw = String(input.targetEngineId ?? '').trim();
  const targetEngineId = candidateIds.has(engineRaw) ? engineRaw : null;

  const whatItIsRaw = String(input.whatItIs ?? '').trim();
  const whatItIs = whatItIsRaw ? (whatItIsRaw.length > WHAT_IT_IS_MAX_CHARS ? `${whatItIsRaw.slice(0, WHAT_IT_IS_MAX_CHARS)}…` : whatItIsRaw) : null;

  // «Вносить ли вовсе»: ответ модели — если она ответила. Итоговый disposition
  // и shouldEnter должны совпадать, иначе решение противоречиво — тогда
  // сомнение остаётся и решает человек.
  const shouldEnterRaw = input.shouldEnter;
  let shouldEnter: boolean | null = null;
  if (typeof shouldEnterRaw === 'boolean') shouldEnter = shouldEnterRaw;
  const reasonRaw = String(input.reason ?? '').trim();
  const reason =
    reasonRaw.length > REASON_MAX_CHARS ? `${reasonRaw.slice(0, REASON_MAX_CHARS)}…` : reasonRaw || 'решения нет';

  // Совет «записать» без названного поля или с выдуманным полем — не совет, а
  // шум: downgrad до «на разбор».
  let finalDisposition = disposition;
  let finalReason = reason;
  if (disposition === 'write' && !fieldCode) {
    finalDisposition = 'review';
    finalReason = `${reason} (поле не названо — на разбор человеку)`;
  }
  if (finalDisposition === 'review') shouldEnter = null;
  else if (shouldEnter == null) shouldEnter = finalDisposition === 'write';

  return {
    disposition: finalDisposition,
    whatItIs,
    fieldCode: finalDisposition === 'write' ? fieldCode : null,
    shouldEnter,
    targetEngineId: finalDisposition === 'write' ? targetEngineId : null,
    reason: finalReason,
    confidence: clampConfidence(input.confidence),
    source: 'ai',
    askedAt,
  };
}

/**
 * Спросить нейросеть по сомнительному расхождению.
 *
 * null — ответа нет (ИИ выключен, не настроен или не ответил): тогда решает
 * человек, и это видно в отчёте.
 */
export async function adviseEngineDataImport(
  request: EngineDataImportAiRequest,
): Promise<EngineDataImportAdvice | null> {
  if (!isAiEnabled()) return null;
  if (!isLlmConfigured()) return null;

  const user = [
    `Файл: ${request.sourceName}`,
    `Лист: ${request.sheetName || '—'}`,
    `Строка: ${request.rowNumber}`,
    `Номер двигателя: ${request.engineNumber}`,
    request.cardMissing ? 'Карточки двигателя в программе нет — её предлагается завести.' : '',
    `Заголовок столбца: ${request.columnHeader || '—'}`,
    `Значение из файла: ${request.newValue}`,
    `Текущее значение в карточке: ${request.currentValue ?? '—'}`,
    `В чём сомнение: ${request.doubt}`,
    `Вся строка файла: ${
      (request.rowCells ?? [])
        .map((cell) => `${cell.header || '—'}: ${cell.value}`)
        .join('; ') || '—'
    }`,
    `Кандидаты двигателей: ${
      (request.engineCandidates ?? []).map((item) => `${item.engineNumber} (${item.engineId})`).join(', ') || '—'
    }`,
    `Поля карточки: ${
      (request.knownFields ?? []).map((item) => `${item.code} — ${item.label}`).join('; ') || '—'
    }`,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const raw = await callLlmJson<RawAdvice>({
      model: AI_MODEL_CHAT,
      system: ADVICE_SYSTEM,
      user,
      toolName: ENGINE_DATA_IMPORT_ADVICE_TOOL,
      toolDescription:
        'Совет по сомнительному расхождению умного переноса данных двигателей: какое поле карточки заполнить и можно ли записать.',
      schema: {
        properties: {
          disposition: {
            type: 'string',
            enum: DISPOSITIONS,
            description: 'Что делать со значением: write, skip или review.',
          },
          whatItIs: {
            type: 'string',
            description: 'Что это, по-твоему, может быть (например «дата отгрузки двигателя»).',
          },
          fieldCode: {
            type: 'string',
            description: 'Код поля карточки из списка knownFields (только из него).',
          },
          shouldEnter: {
            type: 'boolean',
            description: 'Вносить ли это значение в программу вообще.',
          },
          targetEngineId: {
            type: 'string',
            description: 'Id двигателя из списка кандидатов (только из него).',
          },
          reason: { type: 'string', description: 'Короткое объяснение решения по-русски.' },
          confidence: { type: 'number', description: 'Уверенность от 0 до 1.' },
        },
        required: ['disposition', 'reason'],
      },
      scope: 'engine_data_import_advice',
      options: { timeoutMs: AI_TIMEOUT_MS },
    });
    if (!raw) return null;
    return normalizeEngineDataImportAdvice(raw, request);
  } catch {
    // Нейросеть промолчала — это не ошибка переноса: решает человек.
    return null;
  }
}
