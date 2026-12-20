/**
 * Причины отказа сервера на строку батча синка — те, что клиент обязан понимать
 * по-разному.
 *
 * Почему отдельный файл: строка «отвергнута как устаревшая» — это не отказ по
 * правам (`forbidden:*`) и не отсутствующая зависимость (`missing_dependency`).
 * Сервер в этом случае просто оставляет свою (более новую) копию строки, а
 * клиент раньше об этом не узнавал: строка навсегда оставалась `pending` и уходила
 * в каждый push снова и снова (письмо проекта в Мозг 24.11.2026, п.2). Класс
 * «строка создана локально, а на сервер не уехала» — из этого и вырос.
 *
 * Теперь отказ назван (`lww_rejected`), и по нему клиент снимает `pending`:
 * серверная копия новее, её привезёт pull. Строка не уходит в `error` и не
 * попадает в карантин — там ей нечего делать, ретрай только мусорит в журнале.
 *
 * ПОЧЕМУ НАБОР ЗАКРЫТ (промт КАРМАНА #637, инцидент 02.12.2026 — машины PC76 и
 * PC78). Список причин был ОТКРЫТ: любая причина, которую клиент не знает,
 * читалась как «ждёт зависимости» — а это вечное ожидание. Ровно на этом стояли
 * обе машины: сервер 3.152.0 (до правки #633) отвергал строки безымянно —
 * причиной `conflict` («серверная копия новее»), — а клиент 3.152.0 читал
 * `conflict` как «ждёт зависимости» и держал строки в `pending` вечно. Счётчик
 * застрявших строк рос, тревога «очередь отправки на сервер застряла» срабатывала
 * каждые полчаса, а работа оператора (у PC76 — 129 строк списка деталей, у PC78 —
 * значение атрибута) лежала в очереди, хотя сервер её уже принял.
 *
 * Теперь набор причин закрыт и лежит здесь, а КЛАССИФИКАТОР ОДИН на обе стороны:
 * сервер называет причину из набора, клиент по тому же набору решает, что делать
 * со строкой. Причина, которую клиент не знает, — НЕ повод ждать вечно: строка
 * уходит в `error` + карантин и видна оператору (счётчик застрявших строк тогда
 * может обнулиться), вместо того чтобы молча крутиться в очереди.
 */

/** Строка отвергнута сервером как устаревшая: серверная копия новее присланной. */
export const LWW_REJECTED_REASON = 'lww_rejected';

/**
 * Безымянный отказ сервера версии до 3.153.0: строка отвергнута, причина не
 * названа. По смыслу — ровно `lww_rejected` (серверная копия новее): сервер
 * отсеивал по seq и звал это `conflict`, а клиент читал как «ждёт зависимости»
 * (инцидент 02.12.2026, PC76 и PC78 — 46 `entity_types` + 317 `attribute_defs`
 * на каждой машине висели сутки).
 *
 * Клиент понимает эту причину как «серверная копия новее»: снимает `pending` и
 * берёт серверную копию pull'ом. Старый сервер (3.152.0 и раньше) без правки
 * #633 — безымянный, и новый клиент обязан понимать его иначе класс вернётся.
 */
export const LEGACY_CONFLICT_REASON = 'conflict';

/** Не хватает зависимости: строка ждёт pull'а (зависимость придёт из сети). */
export const MISSING_DEPENDENCY_REASON = 'missing_dependency';

/** Строка не проходит проверку сервера: повтор не поможет — данные надо править. */
export const INVALID_ROW_REASON = 'invalid_row';

/** Отказ по правам/политике: клиенту писать в эту таблицу нельзя. */
export const FORBIDDEN_REASON = 'forbidden';

/** Временный замок двигателя: строка дождётся своего часа. */
export const RESERVED_REASON_PREFIX = 'reserved:';

/** Номер двигателя занят другим живым двигателем (гейт карточек двигателей). */
export const ENGINE_NUMBER_DUP_REASON = 'engine_number_dup';

/** Пара клейма занята другим двигателем (гейт карточек двигателей). */
export const ENGINE_PAIR_DUP_REASON = 'engine_pair_dup';

/** Удаление карточки без причины: сервер такое удаление не принимает. */
export const ENGINE_DELETE_REASON_REQUIRED_REASON = 'engine_delete_reason_required';

/**
 * У карточки изделия нет наименования (Э5.2a).
 *
 * Изделие называется своим именем (двигатель — маркой), и карточка изделия без
 * имени — не изделие. Отказ ПОСТОЯННЫЙ: ретрай не поможет, надо назвать изделие.
 */
export const PRODUCT_CARD_NAME_MISSING_REASON = 'product_card_name_missing';

/** Ссылочная целостность: строка ссылается на отсутствующее. */
export const INVALID_REFERENCE_REASON = 'invalid_reference';

/**
 * Почему ссылка битая — словами, а не JSON.
 *
 * Промт КАРМАНА #883, п.7: отказ по ссылке приходил одним текстом
 * `invalid_reference: [{"path":…,"reason":"deleted"}]` — чтобы понять, что делать,
 * приходилось РАЗБИРАТЬ JSON. Различать надо три вещи, и они лечатся по-разному:
 *
 *  - `удалено` — цель стёрта: ссылка не дозреет НИКОГДА, ретрай бесполезен;
 *  - `не найдено` — цели ещё нет на сервере: она может приехать приходом, строка
 *    дождётся её сама (это временный отказ, не permanent);
 *  - `не того типа` — цель живая, но это другая сущность: ссылку должен поправить
 *    оператор, приходом это не вылечится.
 *
 * Слова — потому что причину читает оператор в журнале и в баннере карантина, а
 * не инженер, который готов разбирать JSON. Машинный кусок (путь, тип, id) остаётся
 * в JSON-хвосте причины: он нужен сторожу и разбору, но читать его не обязаны.
 */
export const INVALID_REFERENCE_REASON_TEXT = {
  deleted: 'удалено',
  not_found: 'не найдено',
  wrong_type: 'не того типа',
  not_allowed: 'не разрешено',
  missing_id: 'не указан',
  unresolved_text: 'не разрешённый текст',
} as const;

export type InvalidReferenceReasonKind = keyof typeof INVALID_REFERENCE_REASON_TEXT;

/**
 * Причина отказа по ссылке — словами: `invalid_reference: удалено (путь, тип, id)`.
 *
 * Разбор JSON остаётся в хвосте — ради машины, но человек видит первое слово.
 * Старый формат (`invalid_reference: [{…}]`) тоже понимается: сервер и клиент
 * могут быть разных версий (парк обновляется не одновременно), и причина,
 * пришедшая от старого сервера, обязана читаться так же.
 */
export function formatInvalidReferenceReason(issue: {
  path: string;
  expectedType?: string;
  referenceId?: string | null;
  reason: string;
}): string {
  const kind = (issue.reason in INVALID_REFERENCE_REASON_TEXT ? issue.reason : 'not_found') as InvalidReferenceReasonKind;
  const text = INVALID_REFERENCE_REASON_TEXT[kind];
  const detail = JSON.stringify([issue]);
  return `${INVALID_REFERENCE_REASON}: ${text} ${detail}`;
}

/**
 * Причина битой ссылки из текста отказа — для классификатора (permanent или нет).
 *
 * Разбирать JSON не нужно: слово «удалено» стоит сразу после двоеточия. Старый
 * формат (`invalid_reference: [{…,"reason":"deleted"}]`) разбирается как раньше —
 * по `'reason':'deleted'` внутри JSON.
 */
export function invalidReferenceReasonKind(reason: unknown): InvalidReferenceReasonKind | null {
  const text = String(reason ?? '');
  if (!text.startsWith(INVALID_REFERENCE_REASON)) return null;
  const afterColon = text.slice(INVALID_REFERENCE_REASON.length + 1).trim();
  const word = afterColon.split(/[\s(]/, 1)[0] ?? '';
  for (const kind of Object.keys(INVALID_REFERENCE_REASON_TEXT) as InvalidReferenceReasonKind[]) {
    if (INVALID_REFERENCE_REASON_TEXT[kind] === word) return kind;
  }
  // Старый формат: причина спрятана в JSON.
  if (text.includes('"reason":"deleted"')) return 'deleted';
  if (text.includes('"reason":"not_found"')) return 'not_found';
  if (text.includes('"reason":"wrong_type"')) return 'wrong_type';
  if (text.includes('"reason":"not_allowed"')) return 'not_allowed';
  if (text.includes('"reason":"unresolved_text"')) return 'unresolved_text';
  if (text.includes('"reason":"missing_id"')) return 'missing_id';
  return null;
}

/**
 * Что клиент делает с отказом сервера по конкретной строке.
 *
 *  - `superseded` — серверная копия новее: клиент СНИМАЕТ `pending` (не error,
 *    не ретрай) — серверная версия приедет pull'ом;
 *  - `dependency` — не хватает зависимости: строка ждёт pull'а;
 *  - `reserved` — временный замок двигателя: строка ждёт своего часа;
 *  - `permanent` — отказ, который ретраем не лечится: карантин и баннер оператору.
 */
export type SyncSkipAction = 'superseded' | 'dependency' | 'reserved' | 'permanent';

/** Временный замок двигателя? */
export function isReservedSkipReason(reason: unknown): boolean {
  return String(reason ?? '').trim().startsWith(RESERVED_REASON_PREFIX);
}

/**
 * Отказ постоянный (ретрай не поможет)?
 *
 * Правило сервера и клиента должно быть ОДНО: сервер по этой функции ставит
 * клиенту флаг `permanent`, клиент по той же функции кладёт строку в карантин.
 * Правило владельца (09.10.2026): отказ по правам (`forbidden:*`) и гейты
 * дублей карточки — постоянные; временный замок (`reserved:*`) — нет;
 * `invalid_reference` — постоянный только на удалённое (`"reason":"deleted"`):
 * отсутствующее ещё может дозреть и приехать pull'ом.
 */
export function isPermanentSkipReason(reason: unknown): boolean {
  const text = String(reason ?? '');
  if (text.startsWith(RESERVED_REASON_PREFIX)) return false;
  if (text === FORBIDDEN_REASON || text.startsWith(`${FORBIDDEN_REASON}:`)) return true;
  if (text === ENGINE_NUMBER_DUP_REASON || text === ENGINE_PAIR_DUP_REASON) return true;
  if (text === ENGINE_DELETE_REASON_REQUIRED_REASON) return true;
  if (text === PRODUCT_CARD_NAME_MISSING_REASON) return true;
  if (text === INVALID_ROW_REASON) return true;
  // Битая ссылка: постоянна ТОЛЬКО удалённая цель. «Не найдено» и «не того типа»
  // лечатся иначе: первая может дозреть приходом, вторую правит оператор.
  // Причина приходит словами (`invalid_reference: удалено …`) либо, от старого
  // сервера, старым JSON — разбираются оба.
  if (invalidReferenceReasonKind(text) === 'deleted') return true;
  return text.includes('"reason":"deleted"');
}

/**
 * Причина отказа «строка отвергнута как устаревшая»?
 */
export function isLwwRejectedReason(reason: unknown): boolean {
  return String(reason ?? '').trim() === LWW_REJECTED_REASON;
}

/**
 * Отказ, который клиент решает сам (без действия оператора): серверная копия
 * новее, её привезёт pull — `pending` снимается, ретрай не нужен.
 */
export function isSelfResolvingSkipReason(reason: unknown): boolean {
  const text = String(reason ?? '').trim();
  return text === LWW_REJECTED_REASON || text === LEGACY_CONFLICT_REASON;
}

/**
 * Причина из закрытого набора? (сторож на стороне сервера)
 *
 * Сервер не должен называть отказ причиной, которой клиент не знает: неизвестная
 * причина у клиента — это вечное ожидание (см. `classifySyncSkipReason`). Сторож
 * `backend-api/src/tests/syncSkipReasonSet.guard.test.ts` проверяет по исходникам,
 * что каждая названная сервером причина — из набора.
 */
export function isKnownSyncSkipReason(reason: unknown): boolean {
  const text = String(reason ?? '').trim();
  if (!text) return false;
  if (text.startsWith(RESERVED_REASON_PREFIX)) return true;
  if (text === LWW_REJECTED_REASON || text === LEGACY_CONFLICT_REASON) return true;
  if (text === MISSING_DEPENDENCY_REASON || text === INVALID_ROW_REASON) return true;
  if (text === FORBIDDEN_REASON || text.startsWith(`${FORBIDDEN_REASON}:`)) return true;
  if (text === ENGINE_NUMBER_DUP_REASON || text === ENGINE_PAIR_DUP_REASON) return true;
  if (text === ENGINE_DELETE_REASON_REQUIRED_REASON) return true;
  if (text === PRODUCT_CARD_NAME_MISSING_REASON) return true;
  if (text.startsWith(INVALID_REFERENCE_REASON)) return true;
  return false;
}

/**
 * Классификатор отказа: что клиент делает со строкой.
 *
 * Порядок проверок важен:
 *  1. флаг `permanent` от сервера — он главнее текста причины;
 *  2. временный замок — строка дождётся своего часа;
 *  3. «серверная копия новее» (`lww_rejected` и безымянный `conflict` старого
 *     сервера) — снять `pending`;
 *  4. не хватает зависимости — ждать pull;
 *  5. постоянные отказы (права, гейты дублей, битая строка) — `error`+карантин;
 *  6. причина, которую клиент не знает, — ТОЖЕ permanent, а не «вечное ожидание».
 *
 * Пункт 6 — тот самый класс инцидента 02.12.2026 (PC76, PC78): безымянный отказ
 * сервера клиент читал как «ждёт зависимости», и строка висела в `pending` сутки,
 * уезжая в push снова и снова (журнал сервера пух, счётчик застрявших строк не
 * падал). Молчаливое ожидание — худший исход: оператор не видит ничего, счётчик
 * не обнуляется, данные в очереди не видны никому.
 */
export function classifySyncSkipReason(
  reason: unknown,
  opts?: { permanent?: boolean | null },
): SyncSkipAction {
  const text = String(reason ?? '').trim();
  if (opts?.permanent === true) return 'permanent';
  if (text.startsWith(RESERVED_REASON_PREFIX)) return 'reserved';
  if (isSelfResolvingSkipReason(text)) return 'superseded';
  if (text === MISSING_DEPENDENCY_REASON) return 'dependency';
  if (isPermanentSkipReason(text)) return 'permanent';
  return 'permanent';
}

/**
 * Причина отказа — словами, для журнала и для оператора.
 *
 * Промт КАРМАНА #883, п.6–7: по отказу надо сказать, что с ним делать, и сказать
 * это ТЕКСТОМ, а не машинным кодом, который читает только инженер. Здесь одно
 * место правды для серверного журнала и клиентского `client-*.log` — раньше
 * каждый писал свой текст, и оператор получал три разных формулировки одного
 * и того же отказа.
 *
 * Возвращает пустую строку для причины, которой нет в наборе: незнакомую причину
 * показывать словом «неизвестно» нельзя — её разбирают по месту.
 */
export function describeSyncSkipReason(reason: unknown): string {
  const text = String(reason ?? '').trim();
  if (!text) return '';
  if (text.startsWith(RESERVED_REASON_PREFIX)) return 'двигатель занят другой работой';
  if (text === LWW_REJECTED_REASON) return 'серверная копия строки новее';
  if (text === LEGACY_CONFLICT_REASON) return 'серверная копия строки новее';
  if (text === MISSING_DEPENDENCY_REASON) return 'не хватает зависимости';
  if (text === INVALID_ROW_REASON) return 'строка не проходит проверку сервера';
  if (text === ENGINE_NUMBER_DUP_REASON) return 'номер двигателя занят другим двигателем';
  if (text === ENGINE_PAIR_DUP_REASON) return 'пара клейма занята другим двигателем';
  if (text === ENGINE_DELETE_REASON_REQUIRED_REASON) return 'удаление двигателя без причины';
  if (text === PRODUCT_CARD_NAME_MISSING_REASON) return 'у карточки изделия нет наименования';
  if (text === FORBIDDEN_REASON || text.startsWith(`${FORBIDDEN_REASON}:`)) return 'запрет по правам';
  const referenceKind = invalidReferenceReasonKind(text);
  if (referenceKind) return INVALID_REFERENCE_REASON_TEXT[referenceKind];
  return '';
}
