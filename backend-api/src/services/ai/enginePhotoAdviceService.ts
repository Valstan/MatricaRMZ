// Совет нейросети по спорной находке автосбора фотографий двигателей
// (промт КАРМАНА #279).
//
// ЗАЧЕМ. Сбор по сетевым папкам умеет разбираться сам: номер из имени папки
// («0889» из «Э06АТ0889») ищется существующим сервисом подсказок, и если
// подошёл ровно один двигатель — фотографии кладутся в его карточку. Спорные
// случаи (номер подходит нескольким, движок не найден) программа НЕ угадывает:
// она спрашивает нейросеть, куда такую находку положить.
//
// НЕЙРОСЕТЬ — СОВЕТЧИК, А НЕ СУДЬЯ. Совет не может выбрать двигателя, которого
// не было среди кандидатов: выдуманный id — это фото в чужой карточке. Поэтому
// ответ проверяется: `targetEngineId` обязан быть одним из кандидатов, иначе
// решение downgrad'ится до «на разбор» (человеку).
//
// ПРОМПТ. System — константа (без даты и без живых чисел: иначе пропадает кэш
// запроса, см. `aiPromptPrefix.guard.test.ts`). Все переменные величины — в
// user-сообщении.

import type { EnginePhotoAiRequest, EnginePhotoCollectAdvice } from '@matricarmz/shared';

import { AI_MODEL_CHAT, AI_TIMEOUT_MS, isAiEnabled } from './common.js';
import { callLlmJson, isLlmConfigured } from './llmProvider.js';

/** Имя инструмента, которым модель отвечает. */
export const ENGINE_PHOTO_ADVICE_TOOL = 'advise_engine_photo_folder';

/** Куда можно положить находку — тот же список, что и в домене. */
const DISPOSITIONS = ['engine_card', 'archive', 'review', 'skip'] as const;
/** Что делать с дублями. */
const DUPLICATE_POLICIES = ['keep_existing', 'keep_both', 'replace'] as const;

/** Сколько символов оставляем от объяснения нейросети. */
const REASON_MAX_CHARS = 500;

/**
 * System-промпт совета — КОНСТАНТА.
 *
 * Ни даты, ни номеров двигателей: всё переменное уходит в user-сообщение, иначе
 * префикс запроса перестаёт быть кэшируемым.
 */
const ADVICE_SYSTEM = [
  'Ты — советчик по автосбору фотографий двигателей в программе «Матрица РМЗ».',
  'Программа нашла папку с фотографиями двигателей и не может однозначно решить, что с ней делать.',
  'Отвечай ОДНИМ вызовом инструмента advise_engine_photo_folder и больше ничем.',
  '',
  'Правила ответа:',
  '· disposition — куда положить находку:',
  '  · engine_card — в «Фото и документы» карточки двигателя; выбирай ТОЛЬКО если номер подходит',
  '    ровно одному из кандидатов и сомнения малы;',
  '  · archive — файлы стоит сохранить, но в карточку их класть нельзя;',
  '  · review — находка спорная, решает человек;',
  '  · skip — брать нечего (например, это не фотографии двигателя).',
  '· targetEngineId — id двигателя из списка кандидатов, и только из него. Другого id не бывает.',
  '· duplicatePolicy — что делать с файлом, который уже есть в карточке:',
  '  · keep_existing — оставить прежний; keep_both — положить рядом; replace — заменить прежний.',
  '· reason — коротко по-русски, почему такое решение (видно оператору).',
  '· confidence — насколько уверен: от 0 до 1.',
  '',
  'Если сомневаешься — бери review: фото чужого двигателя в чужой карточке хуже, чем отсутствие фото.',
].join('\n');

/** Ответ модели в сыром виде. */
type RawAdvice = {
  disposition?: unknown;
  targetEngineId?: unknown;
  duplicatePolicy?: unknown;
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
 * Всё, что модель ответила не по списку или не по кандидатам, — не решение:
 * такой ответ превращается в «на разбор» (человеку), а не в запись в карточку.
 */
export function normalizeEnginePhotoAdvice(
  raw: unknown,
  request: EnginePhotoAiRequest,
): EnginePhotoCollectAdvice {
  const input = (raw && typeof raw === 'object' ? raw : {}) as RawAdvice;
  const askedAt = Date.now();

  const dispositionRaw = String(input.disposition ?? '').trim();
  const disposition = (DISPOSITIONS as readonly string[]).includes(dispositionRaw)
    ? (dispositionRaw as EnginePhotoCollectAdvice['disposition'])
    : 'review';

  const candidateIds = new Set((request.candidates ?? []).map((item) => String(item.engineId ?? '').trim()));
  const targetRaw = String(input.targetEngineId ?? '').trim();
  const targetEngineId = candidateIds.has(targetRaw) ? targetRaw : null;

  const duplicateRaw = String(input.duplicatePolicy ?? '').trim();
  const duplicatePolicy = (DUPLICATE_POLICIES as readonly string[]).includes(duplicateRaw)
    ? (duplicateRaw as EnginePhotoCollectAdvice['duplicatePolicy'])
    : 'keep_existing';

  const reasonRaw = String(input.reason ?? '').trim();
  const reason = reasonRaw.length > REASON_MAX_CHARS ? `${reasonRaw.slice(0, REASON_MAX_CHARS)}…` : reasonRaw || 'решения нет';

  // Совет «положить в карточку» без подходящего кандидата — не совет, а шум.
  const finalDisposition =
    disposition === 'engine_card' && !targetEngineId ? 'review' : disposition;

  return {
    disposition: finalDisposition,
    targetEngineId: finalDisposition === 'engine_card' ? targetEngineId : null,
    duplicatePolicy,
    reason:
      disposition === 'engine_card' && !targetEngineId
        ? `${reason} (двигатель не назван — на разбор человеку)`
        : reason,
    confidence: clampConfidence(input.confidence),
    source: 'ai',
    askedAt,
  };
}

/**
 * Спросить нейросеть по спорной находке.
 *
 * null — ответа нет (ИИ выключен, не настроен или не ответил): тогда решает
 * человек, и это видно в отчёте.
 */
export async function adviseEnginePhotoFolder(
  request: EnginePhotoAiRequest,
): Promise<EnginePhotoCollectAdvice | null> {
  if (!isAiEnabled()) return null;
  if (!isLlmConfigured()) return null;

  const user = [
    `Папка: ${request.folderName}`,
    `Хвост номера: ${request.numberTail ?? 'не распознан'}`,
    `Почему спорно: ${request.reason}`,
    `Фотографий в папке: ${request.photoCount}`,
    `Имена файлов: ${(request.fileNames ?? []).slice(0, 20).join(', ') || '—'}`,
    `Кандидаты двигателей: ${
      (request.candidates ?? []).map((item) => `${item.engineNumber} (${item.engineId})`).join(', ') || '—'
    }`,
    request.duplicateNote ? `Про дубли: ${request.duplicateNote}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const raw = await callLlmJson<RawAdvice>({
      model: AI_MODEL_CHAT,
      system: ADVICE_SYSTEM,
      user,
      toolName: ENGINE_PHOTO_ADVICE_TOOL,
      toolDescription:
        'Совет по спорной находке автосбора фотографий двигателей: куда положить находку, что делать с дублями.',
      schema: {
        properties: {
          disposition: {
            type: 'string',
            enum: DISPOSITIONS,
            description: 'Куда положить находку: engine_card, archive, review или skip.',
          },
          targetEngineId: {
            type: 'string',
            description: 'Id двигателя из списка кандидатов (только из него).',
          },
          duplicatePolicy: {
            type: 'string',
            enum: DUPLICATE_POLICIES,
            description: 'Что делать с файлом, который уже есть в карточке.',
          },
          reason: { type: 'string', description: 'Короткое объяснение решения по-русски.' },
          confidence: { type: 'number', description: 'Уверенность от 0 до 1.' },
        },
        required: ['disposition', 'reason'],
      },
      scope: 'engine_photo_advice',
      options: { timeoutMs: AI_TIMEOUT_MS },
    });
    if (!raw) return null;
    return normalizeEnginePhotoAdvice(raw, request);
  } catch {
    // Нейросеть промолчала — это не ошибка сбора: решает человек.
    return null;
  }
}
