// Правила автосбора фотографий двигателей из сетевых папок (промт КАРМАНА #279).
//
// Здесь — только чистые правила: что считается папкой двигателя, как из её имени
// берётся номер, что берётся из папки, что считается дублем, что уходит на разбор.
// Файловую систему читает главный процесс (`main/services/enginePhotoCollectService.ts`),
// совет нейросети спрашивает сервер (`backend-api/src/services/ai/enginePhotoAdviceService.ts`).
//
// ГЛАВНОЕ ПРАВИЛО. Спорное — не угадываем: лучше разбор, чем фото чужого двигателя
// в чужой карточке. Поэтому здесь есть ровно четыре причины пропуска и одна
// причина «ИИ не решил — человеку».
//
// НОМЕР. Тот же путь, что и у поиска по папкам: оператор ищет «0889» и получает
// «Э06АТ0889» из локальной реплики карточек. Значит, и автосбор идёт от хвоста
// номера к подсказкам, а не ищет движок «как-нибудь»:
//   * цифровые серии имени (длиной не меньше 4) — кандидаты на хвост номера;
//   * номер двигателя считается подходящим папке, только если он ВСТОЧИТ в имя
//     папки ЦЕЛИКОЙ последовательностью блоков (цифры и буквы по очереди):
//     «Э06АТ0889» — это «Э06АТ0889», но не «Э06АТ08891» (тот другой двигатель)
//     и не «АТ0889» из той же папки (тот другой карточный номер).

import { FILE_SEARCH_ENGINE_SUGGEST_MIN_DIGITS } from './fileSearchEngineSuggest.js';
import type { FileRef } from './fileStorage.js';

/**
 * Причина, по которой находка НЕ добавлена в карточку.
 *
 * `multiple_engines` — номер подходит нескольким двигателям либо в папке видно
 * несколько номеров (в подпапках);
 * `engine_not_found` — подходящего двигателя в базе нет;
 * `not_engine_photo` — в папке нет ни одной фотографии (только документы и пр.);
 * `duplicate` — фотография уже лежит в карточке (повторный проход);
 * `upload_failed` — файл не удалось скопировать в хранилище программы;
 * `ai_undecided` — совет нейросети не дал однозначного решения: решает человек.
 */
export type EnginePhotoCollectSkipReason =
  | 'multiple_engines'
  | 'engine_not_found'
  | 'not_engine_photo'
  | 'duplicate'
  | 'upload_failed'
  | 'ai_undecided';

/** Допустимые причины пропуска — renderer и main читают один список. */
export const ENGINE_PHOTO_COLLECT_SKIP_REASONS: readonly EnginePhotoCollectSkipReason[] = [
  'multiple_engines',
  'engine_not_found',
  'not_engine_photo',
  'duplicate',
  'upload_failed',
  'ai_undecided',
];

/** Человеческий текст причины — его видит оператор в отчёте. */
export function enginePhotoSkipReasonText(reason: EnginePhotoCollectSkipReason): string {
  switch (reason) {
    case 'multiple_engines':
      return 'Номер подходит нескольким двигателям';
    case 'engine_not_found':
      return 'Двигатель не найден';
    case 'not_engine_photo':
      return 'В папке нет фотографий двигателя';
    case 'duplicate':
      return 'Такая фотография уже есть в карточке';
    case 'upload_failed':
      return 'Файл не удалось скопировать в хранилище';
    case 'ai_undecided':
      return 'Нейросеть не дала однозначного решения — решает человек';
    default:
      return 'Пропущено';
  }
}

/**
 * Куда положить находку.
 *
 * `engine_card` — в «Фото и документы» карточки двигателя;
 * `archive` — в архив (файл скопирован, но в карточку не положен);
 * `review` — на разбор человеку;
 * `skip` — не брать вовсе.
 */
export type EnginePhotoCollectDisposition = 'engine_card' | 'archive' | 'review' | 'skip';

/** Что делать с дублями: оставить прежнее, положить рядом или заменить. */
export type EnginePhotoDuplicatePolicy = 'keep_existing' | 'keep_both' | 'replace';

/** Совет по спорной находке — что спросили у нейросети и что она ответила. */
export type EnginePhotoCollectAdvice = {
  disposition: EnginePhotoCollectDisposition;
  /** Куда именно класть (id двигателя), если disposition = `engine_card`. */
  targetEngineId: string | null;
  duplicatePolicy: EnginePhotoDuplicatePolicy;
  /** Почему так — показывается оператору вместе с решением. */
  reason: string;
  /** Уверенность совета: 0..1. */
  confidence: number;
  /** Кто дал совет: нейросеть, человек или правило скрипта. */
  source: 'ai' | 'human' | 'rule';
  /** Когда спросили (мс). */
  askedAt: number;
};

/** Двигатель-кандидат: id и номер. */
export type EnginePhotoEngineCandidate = {
  engineId: string;
  engineNumber: string;
};

/**
 * Цифровые серии имени — кандидаты на хвост номера.
 *
 * Берём серии длиной не меньше `FILE_SEARCH_ENGINE_SUGGEST_MIN_DIGITS`: «0889» —
 * да, «06» из «Э06АТ» — рано, номер по такой серии не ищется.
 */
export function enginePhotoNumberTokens(name: string): string[] {
  const text = String(name ?? '');
  const out: string[] = [];
  for (const match of text.matchAll(/\d+/g)) {
    const digits = match[0] ?? '';
    if (digits.length < FILE_SEARCH_ENGINE_SUGGEST_MIN_DIGITS) continue;
    if (!out.includes(digits)) out.push(digits);
  }
  return out;
}

/**
 * Хвост номера — последняя цифровая серия, длинная достаточно.
 *
 * «Э06АТ0889» → «0889». Имя без длинной серии (например «Фото двигателя») →
 * null: такая папка не папка двигателя.
 */
export function enginePhotoNumberTail(name: string): string | null {
  const tokens = enginePhotoNumberTokens(name);
  return tokens.length > 0 ? tokens[tokens.length - 1]! : null;
}

/**
 * Номер и имя папки — в сравнимом виде: верхний регистр, без пробелов и знаков.
 *
 * «Э06АТ 0889» и «Э06АТ0889» — одно и то же.
 */
export function normalizeEnginePhotoNumber(raw: string): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^0-9A-ZА-ЯЁ]/g, '');
}

/**
 * Блоки имени: подряд идущие цифры и подряд идущие буквы.
 *
 * «Э06АТ0889» → [Э][06][АТ][0889]. По блокам сравнивать надёжнее, чем по
 * «куску строки»: два номера в одной папке («Э06АТ0889-Э06АТ0890») видны как
 * два числа, а не как один длинный хвост цифр.
 */
export function enginePhotoNameBlocks(raw: string): string[] {
  const text = normalizeEnginePhotoNumber(raw);
  const out: string[] = [];
  for (const match of text.matchAll(/\d+|[A-ZА-ЯЁ]+/g)) {
    const block = match[0];
    if (block) out.push(block);
  }
  return out;
}

/**
 * Номер двигателя встречается в имени папки — как целая последовательность блоков.
 *
 * Сравнение по блокам, а не «цифра к цифре»: «Э06АТ0889» не подходит папке
 * «Э06АТ08891» (другой двигатель — последний блок другой), зато в папке
 * «Э06АТ0889-Э06АТ0890» подходят оба номера — и такая находка уходит на разбор,
 * а не делится молча между двумя карточками.
 */
export function folderNameContainsEngineNumber(folderName: string, engineNumber: string): boolean {
  const nameBlocks = enginePhotoNameBlocks(folderName);
  const numberBlocks = enginePhotoNameBlocks(engineNumber);
  if (numberBlocks.length === 0 || nameBlocks.length === 0) return false;
  if (numberBlocks.length > nameBlocks.length) return false;
  for (let i = 0; i + numberBlocks.length <= nameBlocks.length; i += 1) {
    let same = true;
    for (let j = 0; j < numberBlocks.length; j += 1) {
      if (nameBlocks[i + j] !== numberBlocks[j]) {
        same = false;
        break;
      }
    }
    if (same) return true;
  }
  return false;
}

/**
 * Что нашлось по номеру из имени папки.
 *
 * `unique` — подошёл ровно один двигатель: находка идёт в его карточку;
 * `ambiguous` — подошло несколько: разбор, а не угадывание;
 * `not_found` — не подошёл никто: разбор.
 */
export type EnginePhotoResolveResult =
  | { status: 'unique'; candidates: EnginePhotoEngineCandidate[] }
  | { status: 'ambiguous'; candidates: EnginePhotoEngineCandidate[] }
  | { status: 'not_found'; candidates: EnginePhotoEngineCandidate[] };

/**
 * Определить двигателя по имени папки — из подсказок по номеру.
 *
 * Подсказки приходят готовыми (сервис подсказок по номеру: локальная реплика
 * карточек, ранжирование «точное → хвост → вхождение»). Здесь только отбор:
 * берём те, чей номер ВСТОЧИТ в имя папки, и считаем их.
 */
export function resolveEnginePhotoCandidates(args: {
  folderName: string;
  suggestions: ReadonlyArray<{ id: string; engineNumber: string }>;
}): EnginePhotoResolveResult {
  const byId = new Map<string, EnginePhotoEngineCandidate>();
  for (const item of args.suggestions ?? []) {
    const engineId = String(item?.id ?? '').trim();
    const engineNumber = String(item?.engineNumber ?? '').trim();
    if (!engineId || !engineNumber) continue;
    if (!folderNameContainsEngineNumber(args.folderName, engineNumber)) continue;
    const prev = byId.get(engineId);
    // Номер у карточки один; если подсказка пришла с разными написаниями — берём
    // самое длинное (оно различает «Э06АТ0889» и «Э06АТ0889A»).
    if (!prev || engineNumber.length > prev.engineNumber.length) {
      byId.set(engineId, { engineId, engineNumber });
    }
  }
  const candidates = [...byId.values()].sort((a, b) =>
    a.engineNumber === b.engineNumber ? a.engineId.localeCompare(b.engineId) : a.engineNumber.localeCompare(b.engineNumber),
  );
  if (candidates.length === 0) return { status: 'not_found', candidates };
  if (candidates.length === 1) return { status: 'unique', candidates };
  return { status: 'ambiguous', candidates };
}

/**
 * Чужие номера внутри папки — «в папке сразу несколько двигателей».
 *
 * Смотрим только подпапки: файл может быть назван как угодно (внутри номера
 * есть и год, и заказ), а папка внутри папки двигателя — почти всегда другое
 * изделие. Найденные чужие номера — причина «разбор», а не тихая догадка.
 */
export function folderForeignEngineNumbers(args: {
  folderName: string;
  childFolderNames: readonly string[];
}): string[] {
  const own = enginePhotoNumberTokens(args.folderName);
  const foreign: string[] = [];
  for (const child of args.childFolderNames ?? []) {
    for (const token of enginePhotoNumberTokens(child)) {
      if (own.includes(token)) continue;
      if (!foreign.includes(token)) foreign.push(token);
    }
  }
  return foreign;
}

/**
 * Добавление файлов во вложения карточки — без дублей.
 *
 * Дубль отсекается дважды: по id файла и по его содержимому (sha256). Второй
 * проход сбора поэтому ничего не меняет: файлы те же, значит и вложения те же.
 */
export function mergeEnginePhotoAttachments(
  existing: readonly FileRef[],
  added: readonly FileRef[],
): FileRef[] {
  const out: FileRef[] = [];
  const seenIds = new Set<string>();
  const seenHashes = new Set<string>();
  for (const file of [...(existing ?? []), ...(added ?? [])]) {
    if (!file || typeof file !== 'object') continue;
    const id = String(file.id ?? '').trim();
    if (!id) continue;
    const sha = String(file.sha256 ?? '').trim();
    if (seenIds.has(id)) continue;
    if (sha && seenHashes.has(sha)) continue;
    seenIds.add(id);
    if (sha) seenHashes.add(sha);
    out.push(file);
  }
  return out;
}

/**
 * Тот же файл уже лежит в карточке?
 *
 * Сверка идёт по имени и размеру: они известны из карты индекса, и файл
 * заново читать и пересчитывать не надо. Файл с тем же именем и тем же
 * размером — это тот же снимок; переименованный копией считается не тем же
 * файлом, и его видно оператору отдельной строкой.
 */
export function attachmentAlreadyInCard(
  existing: readonly FileRef[],
  candidate: { name: string; size: number | null },
): boolean {
  const name = String(candidate?.name ?? '').trim();
  if (!name) return false;
  const size = candidate?.size == null ? null : Number(candidate.size);
  for (const file of existing ?? []) {
    if (!file || typeof file !== 'object') continue;
    if (String(file.name ?? '').trim() !== name) continue;
    if (size == null) return true;
    if (Number(file.size ?? -1) === size) return true;
  }
  return false;
}

/** Одна пропущенная находка — со списком «почему» и советом нейросети, если он был. */
export type EnginePhotoCollectSkip = {
  /** Полный путь папки на диске оператора (видно в журнале и отчёте). */
  folderPath: string;
  folderName: string;
  reason: EnginePhotoCollectSkipReason;
  /** Подробности причины — что именно не сошлось. */
  detail: string;
  /** Двигатели-кандидаты, если номер был, но спорный. */
  candidates: EnginePhotoEngineCandidate[];
  /** Что спросили у нейросети и что она ответила (null — не спрашивали). */
  advice: EnginePhotoCollectAdvice | null;
};

/**
 * Спорная находка, которую РЕШИЛИ (по совету нейросети).
 *
 * Её тоже видно: по промту видно, что спросили и какое решение принято — даже
 * когда находка в карточку попала.
 */
export type EnginePhotoCollectResolved = EnginePhotoCollectSkip & {
  /** Куда положили (id двигателя) — если положили. */
  targetEngineId: string | null;
  /** Сколько фотографий ушло в карточку. */
  photosAdded: number;
};

/**
 * Вопрос нейросети по спорной находке.
 *
 * Один контракт на клиента и сервер: клиент спрашивает серверный реестр
 * инструментов, сервер отдаёт совет по этому же набору полей.
 */
export type EnginePhotoAiRequest = {
  /** Имя папки — как в сети. */
  folderName: string;
  /** Хвост номера («0889» из «Э06АТ0889»), если он распознан. */
  numberTail: string | null;
  /** Почему находка спорная. */
  reason: EnginePhotoCollectSkipReason;
  /** Сколько фотографий в папке. */
  photoCount: number;
  /** Имена файлов (первые двадцать) — чтобы нейросеть видела, что это. */
  fileNames: string[];
  /** Двигатели-кандидаты, если номер подошёл нескольким. */
  candidates: EnginePhotoEngineCandidate[];
  /** Заметка про дубли, если она есть. */
  duplicateNote: string | null;
};

/**
 * Порог простоя оператора по умолчанию: 5 минут.
 *
 * Столько тишины в программе считается «оператор отошёл» — после этого автозакачка
 * фотографий двигателей идёт сама. Владелец может порог менять (см.
 * `resolveEnginePhotoIdleMs`).
 */
export const ENGINE_PHOTO_COLLECT_IDLE_MINUTES_DEFAULT = 5;

/** Порог простоя по умолчанию в миллисекундах. */
export const ENGINE_PHOTO_COLLECT_IDLE_MS_DEFAULT = ENGINE_PHOTO_COLLECT_IDLE_MINUTES_DEFAULT * 60_000;

/** Ниже минуты порог бессмыслен: закачка встаёт и тут же встаёт снова. */
export const ENGINE_PHOTO_COLLECT_IDLE_MS_MIN = 60_000;

/** Выше суток — закачка почти не идёт: так оператору неловко, порог не разумный. */
export const ENGINE_PHOTO_COLLECT_IDLE_MS_MAX = 24 * 60 * 60_000;

/** Откуда взят порог простоя: переменная окружения, настройка машины или умолчание. */
export type EnginePhotoIdleSource = 'env' | 'settings' | 'default';

/**
 * Привести порог простоя к разумным границам.
 */
export function clampEnginePhotoIdleMs(ms: number): number {
  if (!Number.isFinite(ms)) return ENGINE_PHOTO_COLLECT_IDLE_MS_DEFAULT;
  return Math.min(
    ENGINE_PHOTO_COLLECT_IDLE_MS_MAX,
    Math.max(ENGINE_PHOTO_COLLECT_IDLE_MS_MIN, Math.round(ms)),
  );
}

/**
 * Порог простоя оператора: переменная окружения → настройка этой машины → умолчание.
 *
 * И то и другое задаётся в МИНУТАХ (так владельцу понятнее): «5» = пять минут.
 * Переменная окружения сильнее настройки — её кладёт тот, кто ставит программу
 * на машину; настройка машины — то, что владелец меняет сам.
 */
export function resolveEnginePhotoIdleMs(args: {
  envValue?: string | null;
  settingsValue?: number | null | undefined;
  defaultMs?: number;
}): { idleMs: number; source: EnginePhotoIdleSource } {
  const env = String(args.envValue ?? '').trim();
  if (env) {
    const minutes = Number(env);
    if (Number.isFinite(minutes) && minutes > 0) {
      return { idleMs: clampEnginePhotoIdleMs(minutes * 60_000), source: 'env' };
    }
  }
  const settings = Number(args.settingsValue);
  if (Number.isFinite(settings) && settings > 0) {
    return { idleMs: clampEnginePhotoIdleMs(settings * 60_000), source: 'settings' };
  }
  return {
    idleMs: clampEnginePhotoIdleMs(args.defaultMs ?? ENGINE_PHOTO_COLLECT_IDLE_MS_DEFAULT),
    source: 'default',
  };
}

/**
 * Оператор простаивает дольше порога?
 *
 * Активности не было ни разу (только что запустили программу) — считаем простой
 * с самого старта: оператор в программе пока не работал.
 */
export function isOperatorIdleSince(args: {
  lastActivityAt: number;
  now: number;
  idleMs: number;
}): boolean {
  const idleMs = Math.max(0, Number(args.idleMs) || 0);
  const now = Number(args.now) || 0;
  const last = Number(args.lastActivityAt) || 0;
  if (last <= 0) return true;
  return now - last >= idleMs;
}

/**
 * Вид активности оператора — что именно было видно в программе.
 *
 * Только события самой программы: ввод, фокус окна, переход между страницами.
 * Ни «нагрузка на процесс», ни «двигается мышь»: и то и другое поймает и фоновая
 * закачка — тогда модуль встанет навсегда.
 */
export type EnginePhotoOperatorActivityKind =
  | 'keyboard'
  | 'pointer'
  | 'wheel'
  | 'focus'
  | 'navigation';

/** Человеческий текст вида активности — его видно в журнале и в отчёте. */
export function enginePhotoOperatorActivityKindText(kind: EnginePhotoOperatorActivityKind): string {
  switch (kind) {
    case 'keyboard':
      return 'набор текста';
    case 'pointer':
      return 'щелчок мышью';
    case 'wheel':
      return 'прокрутка';
    case 'focus':
      return 'окно программы в фокусе';
    case 'navigation':
      return 'переход между страницами';
    default:
      return 'работа в программе';
  }
}

/**
 * Активность оператора — как её видит сбор.
 *
 * Порт (а не прямой доступ к детектору): правила сбора проверяются без Electron,
 * без окна и без таймеров — как и остальные правила этого модуля.
 */
export type EnginePhotoOperatorActivity = {
  /** Когда была последняя активность оператора (unix-мс). `0` — активности не было. */
  lastActivityAt: () => number;
  /** Чем была последняя активность (для журнала). */
  lastActivityKind: () => EnginePhotoOperatorActivityKind | null;
  /** Порог простоя: столько тишины считается «оператор отошёл» (мс). */
  idleMs: () => number;
  /** Дождаться простоя оператора — авто-возобновление закачки. */
  waitUntilIdle?: () => Promise<{ idleMs: number; at: number }>;
};

/**
 * Событие паузы или возобновления автозакачки — видно в журнале и в отчёте.
 *
 * `paused` — оператор застал закачку за работой; `resumed` — тишина длилась
 * дольше порога, закачка пошла сама.
 */
export type EnginePhotoCollectPauseEvent = {
  kind: 'paused' | 'resumed';
  /** Когда (unix-мс). */
  at: number;
  /** Сколько простоя на этот момент (мс). */
  idleMs: number;
  /** Почему: что было видно активности оператора. */
  reason: string;
};

/** Отчёт о проходе сбора: что собрано, что пропущено и почему. */
export type EnginePhotoCollectReport = {
  startedAt: number;
  finishedAt: number;
  /** Сколько папок-источников просмотрено. */
  sourcesScanned: number;
  /** Сколько папок оказались папками двигателя. */
  engineFolders: number;
  /** Сколько фотографий добавлено в карточки. */
  photosAdded: number;
  /** Сколько фотографий пропущено (дубли, спорные, не загрузились). */
  photosSkipped: number;
  /** Сколько фотографий ушло в архив (по совету нейросети). */
  photosArchived: number;
  /** Сколько карточек двигателей затронуто. */
  enginesTouched: number;
  /** Сколько раз спрашивали нейросеть. */
  aiConsulted: number;
  /** Пропущенные находки — список «пропущено — с какой причиной». */
  skipped: EnginePhotoCollectSkip[];
  /** Спорные находки, решённые по совету нейросети. */
  advised: EnginePhotoCollectResolved[];
  /** Паузы и возобновления из-за работы оператора (хронология). */
  pauses: EnginePhotoCollectPauseEvent[];
  /** Замечания к проходу: «карта папки ещё строится», «нет прав». */
  notes: string[];
};

/** Пустой отчёт — чтобы форма отчёта была одна и не менялась от прохода к проходу. */
export function emptyEnginePhotoCollectReport(nowMs = Date.now()): EnginePhotoCollectReport {
  return {
    startedAt: nowMs,
    finishedAt: nowMs,
    sourcesScanned: 0,
    engineFolders: 0,
    photosAdded: 0,
    photosSkipped: 0,
    photosArchived: 0,
    enginesTouched: 0,
    aiConsulted: 0,
    skipped: [],
    advised: [],
    pauses: [],
    notes: [],
  };
}
