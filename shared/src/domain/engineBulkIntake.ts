import {
  engineInternalNumberKey,
  formatEngineInternalNumber,
  normalizeEngineInternalNumber,
  parseEngineInternalNumberInput,
  resolveEngineInternalNumberYear,
} from './engineInternalNumber.js';
import { normalizeLookupCompact } from './lookupNormalize.js';

/**
 * Пакетный приём двигателей списком (накладная): оператор вставляет номера из
 * документа, а программа заводит по карточке на каждый.
 *
 * Разделитель — пробел, таб, запятая, точка с запятой, перевод строки (CR/LF).
 * Косая черта разделителем НЕ является: она встречается в номерах (внутренний
 * «41/26», заводские с дробью) — если резать по ней, один двигатель превратится
 * в два несуществующих.
 */
const NUMBER_SEPARATORS = /[\s,;]+/u;

/** Сколько номеров принимаем за один заход. Документ на 500+ позиций — это ошибка ввода, а не накладная. */
export const ENGINE_BULK_INTAKE_MAX = 500;

/**
 * Куда девать номер, который уже есть в базе.
 * - `skip` — ничего не делать; строку оператор пропустил осознанно;
 * - `update` — дописать в существующую карточку то, чего в ней нет (решение владельца
 *   20.10.2026: пачку заводят второй раз уже с внутренними номерами/договором);
 * - `repeat_arrival` — тот же двигатель вернулся, заводим НОВУЮ карточку с флагом.
 */
export type EngineBulkIntakeAction = 'create' | 'skip' | 'repeat_arrival' | 'update';

/** Канон-ключ номера: тот же, по которому карточка и сервер ловят дубли. */
export function engineBulkIntakeKey(engineNumber: string): string {
  return normalizeLookupCompact(String(engineNumber ?? ''));
}

export type EngineBulkIntakeParsed = {
  /** Уникальные номера в порядке ввода (в том виде, как их ввёл оператор). */
  numbers: string[];
  /** Номера, которые встретились в тексте повторно (как ввёл оператор). */
  repeated: string[];
};

/**
 * Токены списка КАК ЕСТЬ (без схлопывания повторов) — так вставляют колонку из
 * таблицы: оператор копирует столбец внутренних номеров и вставляет его в первую
 * строку превью, значения расходятся по строкам сверху вниз.
 */
export function splitEngineBulkIntakeNumbers(text: string): string[] {
  const out: string[] = [];
  for (const token of String(text ?? '').split(NUMBER_SEPARATORS)) {
    const trimmed = token.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

/**
 * Разбор вставленного текста. Внутренние повторы схлопываются по канон-ключу:
 * «1234», «1234,» и «1234» в другом регистре — один и тот же номер, вторая
 * карточка не нужна.
 */
export function parseEngineBulkIntake(text: string): EngineBulkIntakeParsed {
  const numbers: string[] = [];
  const repeated: string[] = [];
  const seen = new Set<string>();
  for (const number of splitEngineBulkIntakeNumbers(text)) {
    const key = engineBulkIntakeKey(number);
    if (!key) continue;
    if (seen.has(key)) {
      if (!repeated.some((n) => engineBulkIntakeKey(n) === key)) repeated.push(number);
      continue;
    }
    seen.add(key);
    numbers.push(number);
  }
  return { numbers, repeated };
}

/** Двигатель с этим номером, уже лежащий в базе (для превью и решения по дублю). */
export type EngineBulkIntakeExisting = {
  id: string;
  engineNumber: string;
  arrivalDate: number | null;
  engineBrandId: string | null;
  engineBrand: string | null;
  customerId: string | null;
  contractId: string | null;
  /** Внутренний номер как в журнале ('41'), без года. */
  internalNumber: string | null;
  internalNumberYear: number | null;
  /** Номер накладной прихода (`arrival_invoice`) — своя у каждого двигателя. */
  waybillNumber: string | null;
  /**
   * У двигателя уже есть строка этапа «Разборка/Дефектовка». Дату дефектовки
   * дописываем только туда, где этапа нет: `ensureRepairStageRow` идемпотентен, но
   * оператору надо видеть, что дописывать нечего.
   */
  hasDefectStage: boolean;
};

export type EngineBulkIntakePreviewRow = {
  number: string;
  key: string;
  /** Есть в базе — оператор выбирает «пропустить», «обновить» или «повторный заезд». */
  existing: EngineBulkIntakeExisting | null;
  /** Тот же номер встретился в этом же тексте выше. */
  repeatedInBatch: boolean;
  /**
   * Похожие номера из базы (не точные совпадения): «возможно, опечатка». Оператор
   * привязывает строку к найденному двигателю вместо заведения двойника.
   */
  similar: EngineBulkIntakeSimilar[];
};

/** Кандидат «возможно, вы имели в виду этот двигатель». */
export type EngineBulkIntakeSimilar = { id: string; engineNumber: string };

export type EngineBulkIntakePreview = {
  rows: EngineBulkIntakePreviewRow[];
  /** Уникальных номеров больше лимита — приём заблокирован, пока список не разделят. */
  overflow: number;
};

/**
 * Что оператор предлагает карточке. Все поля необязательны (решение владельца
 * 20.10.2026): можно принять пачку «только с номерами заказчика» и дозаполнить
 * карточки позже тем же списком.
 */
export type EngineBulkIntakeOffer = {
  brandId: string | null;
  customerId: string | null;
  contractId: string | null;
  /**
   * Ручной вид двигателя ('military' | 'civil') — общий на пачку (промты КАРМАНА
   * #36/#37: при заведении вид обязателен). Нужен только когда договора нет: с
   * договором вид берётся из него, и спрашивать оператора не надо.
   */
  engineKind: string | null;
  /**
   * «Входной контроль ОТК» — ОДНА дата на три действия (владелец 21.10.2026):
   * дата прихода на завод, дата акта комплектности и дата этапа «Входной контроль ОТК».
   */
  arrivalDate: number | null;
  internalNumber: string | null;
  internalNumberYear: number | null;
  /** Дата этапа «Разборка/Дефектовка» — отдельного поля в карточке нет с 01.10.2026. */
  defectDate: number | null;
  /**
   * Номер накладной прихода: общий на пачку. Если в пачке несколько накладных,
   * строка перекрывает его своим номером (`EngineBulkIntakeRowInput.waybillNumber`).
   */
  waybillNumber: string | null;
};

/** Поле карточки, которое приём может дописать. */
export type EngineBulkIntakeField =
  | 'engineBrand'
  | 'customer'
  | 'contract'
  | 'arrivalDate'
  | 'internalNumber'
  | 'defectDate'
  | 'waybillNumber';

export const ENGINE_BULK_INTAKE_FIELD_LABELS: Readonly<Record<EngineBulkIntakeField, string>> = {
  engineBrand: 'марка',
  customer: 'контрагент',
  contract: 'договор',
  arrivalDate: 'входной контроль ОТК',
  internalNumber: 'внутренний номер',
  defectDate: 'дата дефектовки',
  waybillNumber: 'номер накладной',
};

/** «марка, договор» — для строки превью и для итога. */
export function engineBulkIntakeFieldList(fields: readonly EngineBulkIntakeField[]): string {
  return fields.map((field) => ENGINE_BULK_INTAKE_FIELD_LABELS[field]).join(', ');
}

/**
 * Чего в карточке НЕТ из того, что предлагает форма. Именно это дописывает
 * действие «обновить»: заполненное не перезаписываем — в карточке могла быть
 * ручная правка, которой оператор пачки не видел.
 */
export function engineBulkIntakeMissingFields(
  existing: EngineBulkIntakeExisting,
  offer: EngineBulkIntakeOffer,
): EngineBulkIntakeField[] {
  const missing: EngineBulkIntakeField[] = [];
  if (offer.brandId && !existing.engineBrandId) missing.push('engineBrand');
  if (offer.customerId && !existing.customerId) missing.push('customer');
  if (offer.contractId && !existing.contractId) missing.push('contract');
  if (offer.arrivalDate && !existing.arrivalDate) missing.push('arrivalDate');
  if (offer.internalNumber && !existing.internalNumber) missing.push('internalNumber');
  if (offer.defectDate && !existing.hasDefectStage) missing.push('defectDate');
  if (offer.waybillNumber && !existing.waybillNumber) missing.push('waybillNumber');
  return missing;
}

/**
 * Где карточка и форма расходятся — там «обновить» промолчит. Оператору это
 * показываем: иначе он решит, что пачка переписала договор, а она его не тронула.
 */
export function engineBulkIntakeConflictingFields(
  existing: EngineBulkIntakeExisting,
  offer: EngineBulkIntakeOffer,
): EngineBulkIntakeField[] {
  const out: EngineBulkIntakeField[] = [];
  if (offer.brandId && existing.engineBrandId && offer.brandId !== existing.engineBrandId) {
    out.push('engineBrand');
  }
  if (offer.customerId && existing.customerId && offer.customerId !== existing.customerId) {
    out.push('customer');
  }
  if (offer.contractId && existing.contractId && offer.contractId !== existing.contractId) {
    out.push('contract');
  }
  const offered = normalizeEngineInternalNumber(offer.internalNumber ?? '');
  const card = normalizeEngineInternalNumber(existing.internalNumber ?? '');
  if (offered && card && offered !== card) out.push('internalNumber');
  const offeredWaybill = String(offer.waybillNumber ?? '').trim();
  const cardWaybill = String(existing.waybillNumber ?? '').trim();
  if (offeredWaybill && cardWaybill && offeredWaybill !== cardWaybill) out.push('waybillNumber');
  return out;
}

/**
 * Внутренний номер из ввода строки. Оператор пишет и короткий «41», и полный
 * «41/26» (как в журнале). Год без подсказки — ТЕКУЩИЙ: номер берут из журнала
 * в момент ввода, а не в момент прихода двигателя (`resolveEngineInternalNumberYear`).
 */
export function readBulkIntakeInternalNumber(
  raw: string,
  nowMs: number,
): { number: string | null; year: number | null } {
  const parsed = parseEngineInternalNumberInput(raw);
  if (!parsed.number) return { number: null, year: null };
  return { number: parsed.number, year: parsed.year ?? resolveEngineInternalNumberYear(nowMs) };
}

/**
 * Пары (номер, год), которые в пачке повторяются. Гейт в main отбил бы вторую
 * строку посреди пачки — оператору честнее увидеть это до нажатия кнопки.
 */
export function engineBulkIntakeInternalNumberDuplicates(
  entries: ReadonlyArray<{ number: string; year: number | null }>,
): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const entry of entries) {
    const key = engineInternalNumberKey(entry.number, entry.year);
    if (!key) continue;
    if (seen.has(key)) repeated.add(formatEngineInternalNumber(entry.number, entry.year));
    seen.add(key);
  }
  return [...repeated];
}

export type EngineBulkIntakeRowInput = {
  number: string;
  action: EngineBulkIntakeAction;
  /** Для «повторного заезда»: карточка прежнего заезда с этим номером. */
  previousEngineId?: string;
  /** Внутренний номер ЭТОГО двигателя ('41' или '41/26') — один на пачку не бывает. */
  internalNumber?: string;
  /**
   * Блок «Индивидуально по каждому» (владелец 21.10.2026): марка, дата входного
   * контроля ОТК, номер накладной и дата дефектовки — у каждого двигателя свои,
   * и перекрывают общие поля пачки.
   */
  brandId?: string | null;
  customerId?: string | null;
  contractId?: string | null;
  incomingOtkDate?: number | null;
  /** Номер накладной этой строки; пусто — берётся общий номер пачки. */
  waybillNumber?: string | null;
  defectDate?: number | null;
};

/**
 * Поля, которые можно раскладывать массово (владелец 02.11.2026): общие поля
 * пачки — это шаблон, и по нему можно разложить значения сразу по всем
 * двигателям или по отмеченным. Номер накладной тоже может быть общим на пачку;
 * строка при необходимости перекрывает его своим (владелец 22.12.2026).
 */
export type EngineBulkIntakeMassField =
  | 'engineBrand'
  | 'customer'
  | 'contract'
  | 'arrivalDate'
  | 'defectDate'
  | 'internalNumber'
  | 'waybillNumber';

export const ENGINE_BULK_INTAKE_MASS_FIELD_LABELS: Readonly<Record<EngineBulkIntakeMassField, string>> = {
  engineBrand: 'марка двигателя',
  customer: 'контрагент',
  contract: 'договор',
  arrivalDate: 'входной контроль ОТК',
  defectDate: 'дата дефектовки',
  internalNumber: 'внутренний номер',
  waybillNumber: 'номер накладной',
};

/** Как вводится значение поля: ссылка на справочник, дата или текст. */
export type EngineBulkIntakeMassValueKind = 'ref' | 'date' | 'text';

export type EngineBulkIntakeMassValue = {
  field: EngineBulkIntakeMassField;
  kind: EngineBulkIntakeMassValueKind;
  /** Значение в его естественном виде: id справочника, мс даты или текст. */
  value: string | number;
};

/**
 * Значения общих полей пачки для раскладки по строкам — только те, что заданы:
 * пустое поле раскладывать нечего, иначе пустая ячейка стёрла бы своё значение.
 */
export function engineBulkIntakeMassValues(
  fields: readonly EngineBulkIntakeMassField[],
  offer: EngineBulkIntakeOffer,
): EngineBulkIntakeMassValue[] {
  const out: EngineBulkIntakeMassValue[] = [];
  for (const field of fields) {
    if (field === 'engineBrand') {
      const value = trimOrNullValue(offer.brandId);
      if (value) out.push({ field, kind: 'ref', value });
    } else if (field === 'customer') {
      const value = trimOrNullValue(offer.customerId);
      if (value) out.push({ field, kind: 'ref', value });
    } else if (field === 'contract') {
      const value = trimOrNullValue(offer.contractId);
      if (value) out.push({ field, kind: 'ref', value });
    } else if (field === 'arrivalDate') {
      if (offer.arrivalDate != null && offer.arrivalDate > 0) out.push({ field, kind: 'date', value: offer.arrivalDate });
    } else if (field === 'defectDate') {
      if (offer.defectDate != null && offer.defectDate > 0) out.push({ field, kind: 'date', value: offer.defectDate });
    } else if (field === 'internalNumber') {
      const value = trimOrNullValue(offer.internalNumber);
      if (value) out.push({ field, kind: 'text', value });
    } else if (field === 'waybillNumber') {
      const value = trimOrNullValue(offer.waybillNumber);
      if (value) out.push({ field, kind: 'text', value });
    }
  }
  return out;
}

function trimOrNullValue(value: unknown): string | null {
  const text = String(value ?? '').trim();
  return text ? text : null;
}

/**
 * Порядок действий по умолчанию (владелец 21.10.2026): у нового двигателя —
 * «Создать», у уже заведённого — «Обновить» (дозаполнение), а не «Пропустить».
 * Пропуск без изменений остаётся, когда дописывать нечего: иначе итог обещал бы
 * работу, которой нет.
 */
export function effectiveEngineBulkIntakeAction(
  existing: EngineBulkIntakeExisting | null,
  decision: EngineBulkIntakeAction | null | undefined,
  hasSomethingToAdd: boolean,
): EngineBulkIntakeAction {
  if (!existing) return 'create';
  if (decision) return decision;
  return hasSomethingToAdd ? 'update' : 'skip';
}

/** Меньше этого числа символов в номере — «похожесть» уже не подсказка, а шум. */
const SIMILAR_MIN_KEY_LENGTH = 3;

/**
 * Расстояние Левенштейна с отсечкой: как только ясно, что больше `max`, считаем
 * «далеко» и не тратим время. Номера короткие, но кандидатов тысячи.
 */
export function engineBulkIntakeKeyDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = new Array<number>(b.length + 1);
  let cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    cur[0] = i;
    let best = Number.POSITIVE_INFINITY;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min((prev[j]! + 1), (cur[j - 1]! + 1), (prev[j - 1]! + cost));
      cur[j] = value;
      if (value < best) best = value;
    }
    if (best > max) return max + 1;
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  return prev[b.length]!;
}

/**
 * Похожие номера: «возможно, опечатка» (владелец 21.10.2026). Точное совпадение —
 * это гейт дублей, а не подсказка, поэтому своей же пары в кандидатах нет.
 * Нормализация та же, что у гейта (`engineBulkIntakeKey`), так что «АБ-12» и
 * «аб 12» считаются одним номером, а не «похожими».
 */
export function engineBulkIntakeSimilarNumbers(
  rows: ReadonlyArray<{ key: string }>,
  candidates: ReadonlyArray<{ id: string; engineNumber: string; key?: string }>,
  options?: { maxDistance?: number; limitPerRow?: number },
): Map<string, EngineBulkIntakeSimilar[]> {
  const maxDistance = options?.maxDistance ?? 2;
  const limitPerRow = options?.limitPerRow ?? 3;
  const out = new Map<string, EngineBulkIntakeSimilar[]>();
  const prepared = candidates
    .map((c) => ({ id: c.id, engineNumber: c.engineNumber, key: c.key ?? engineBulkIntakeKey(c.engineNumber) }))
    .filter((c) => c.key);
  for (const row of rows) {
    const key = String(row.key ?? '');
    if (key.length < SIMILAR_MIN_KEY_LENGTH) continue;
    const found: Array<EngineBulkIntakeSimilar & { distance: number }> = [];
    for (const candidate of prepared) {
      if (candidate.key === key) continue;
      const distance = engineBulkIntakeKeyDistance(key, candidate.key, maxDistance);
      if (distance > maxDistance) continue;
      found.push({ id: candidate.id, engineNumber: candidate.engineNumber, distance });
    }
    if (found.length === 0) continue;
    found.sort((a, b) => a.distance - b.distance || a.engineNumber.localeCompare(b.engineNumber, 'ru'));
    out.set(
      key,
      found.slice(0, limitPerRow).map(({ id, engineNumber }) => ({ id, engineNumber })),
    );
  }
  return out;
}

/**
 * Что приходит в main. Все общие поля необязательны: пачку можно принять без
 * марки, контрагента, договора и дат — так завели двигатели в первый раз, а
 * второй заход тем же списком их дополнит.
 */
export type EngineBulkIntakeApplyInput = {
  brandId?: string | null;
  customerId?: string | null;
  contractId?: string | null;
  /**
   * Ручной вид двигателя для карточек пачки, у которых нет договора
   * (промты КАРМАНА #36/#37). С договором вид возьмётся из него — тогда поле не нужно.
   */
  engineKind?: string | null;
  /** Дата прихода одна на весь пакет, мс. */
  arrivalDate?: number | null;
  /** Дата этапа «Разборка/Дефектовка» одна на пакет, мс. */
  defectDate?: number | null;
  /** Номер накладной прихода один на пакет; строка может перекрыть своим. */
  waybillNumber?: string | null;
  rows: EngineBulkIntakeRowInput[];
};

export type EngineBulkIntakeApplyResult =
  | {
      ok: true;
      created: number;
      updated: number;
      skipped: number;
      createdIds: string[];
      /** Дополненные карточки — по ним обновляем список на экране. */
      updatedIds: string[];
      /** Из дополненных: получили договор, значит должны занять место в его плане. */
      contractedIds: string[];
      /** Дата дефектовки была, а этап не встал (нет права, дата раньше прихода). */
      defectStageMissed: number;
      defectStageError: string | null;
      /** Акт комплектности (входной контроль ОТК) поставлен датой пачки. */
      otkApplied: number;
      /** Входной контроль нужен был, а акт не создан (нет права, шаблона, другой акт). */
      otkMissed: number;
      otkError: string | null;
      /** В карточке уже другой входной контроль — не перезаписывали. */
      otkConflicts: number;
      /**
       * Акт комплектности лёг, а этап «Входной контроль ОТК» не встал (отказ
       * субординации дат). Итог пачки обязан сказать это вслух: иначе оператор
       * считает, что след работы есть, а в истории ремонта его нет.
       */
      otkStageMissed: number;
      otkStageError: string | null;
      /**
       * Что с какой строкой стало: номер списка → карточка. Нужно тем, кто после пачки
       * дописывает в карточку своё (утиль верхнего картера) — по номеру, а не по порядку.
       */
      applied?: Array<{ number: string; engineId: string; action: EngineBulkIntakeAction }>;
    }
  /** Отказ в середине пачки: сколько успело завестись, чтобы окно не потеряло эти карточки. */
  | {
      ok: false;
      error: string;
      created?: number;
      updated?: number;
      createdIds?: string[];
      updatedIds?: string[];
      contractedIds?: string[];
      defectStageMissed?: number;
      defectStageError?: string | null;
      otkApplied?: number;
      otkMissed?: number;
      otkError?: string | null;
      otkConflicts?: number;
      otkStageMissed?: number;
      otkStageError?: string | null;
      applied?: Array<{ number: string; engineId: string; action: EngineBulkIntakeAction }>;
    };

/**
 * «Заведём N · дополним M · пропустим K» — одна подпись на кнопку и на итог.
 *
 * Привязанная строка («возможно, опечатка» → «дополняем этот двигатель») приходит
 * с `existing: null` — карточку оператор выбрал из подсказки, а не из точного
 * совпадения. Считать её пропуском нельзя: иначе кнопка гаснет («Завести карточки: 0»)
 * и привязка не применяется никогда (найдено смоуком 21.10.2026).
 */
export function engineBulkIntakeSummary(
  rows: ReadonlyArray<{ action: EngineBulkIntakeAction; existing: EngineBulkIntakeExisting | null }>,
): {
  create: number;
  skip: number;
  repeat: number;
  update: number;
} {
  let create = 0;
  let skip = 0;
  let repeat = 0;
  let update = 0;
  for (const row of rows) {
    if (row.action === 'create' && !row.existing) create += 1;
    else if (row.action === 'repeat_arrival' && row.existing) repeat += 1;
    else if (row.action === 'update') update += 1;
    else skip += 1;
  }
  return { create, skip, repeat, update };
}
