import { createHash } from 'node:crypto';

/**
 * Идентичность черновика — МАШИНА, а не логин.
 *
 * Что было (инцидент 03.12.2026, владелец: «я буду сидеть под своим логином на
 * двух машинах», PC79 + Computer): черновик искался по
 * `(owner_user_id, card_type, card_id)` — БЕЗ машины. Две машины под одним
 * логином правят ОДНУ строку `card_drafts`: сервер отдаёт одну из них по LWW,
 * правка второй теряется, а строка у проигравшей машины навсегда остаётся в
 * `pending` (сервер её отвергает как устаревшую) — «черновики висят и не уходят
 * на сервер».
 *
 * Что стало: id черновика — детерминированный uuid v5 от
 * (владелец, машина, тип карточки, карточка). Две машины ⇒ две разные строки ⇒
 * правки не затирают друг друга. Серверная схема и миграции не меняются: `id` —
 * обычный uuid, сервер и раньше принимал черновик per-row по id.
 *
 * Правило (навсегда): пространство имён и формат имени — НЕ МЕНЯТЬ. Смена
 * любого из них = новые id = дубли черновиков и потеря видимости старых.
 */

/** Пространство имён uuid v5. МЕНЯТЬ НЕЛЬЗЯ (см. правило выше). */
const CARD_DRAFT_ID_NAMESPACE = '9f6b1c34-8d2e-5a47-9f13-6c5d4e7a2b08';

/** uuid v5 по RFC 4122 (SHA-1 от пространства имён + имени). */
function uuidV5(namespace: string, name: string): string {
  const nsBytes = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const digest = createHash('sha1').update(nsBytes).update(Buffer.from(name, 'utf8')).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50; // версия 5
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80; // вариант RFC 4122
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export type CardDraftIdentity = {
  /** Владелец-оператор (id пользователя). */
  ownerUserId: string;
  /** Идентичность машины (clientId): одна машина — один id на всё время жизни программы. */
  deviceId: string;
  cardType: string;
  cardId: string;
};

/** Имя, из которого считается id. Формат менять нельзя (см. правило выше). */
function draftName(identity: CardDraftIdentity): string {
  return [identity.ownerUserId, identity.deviceId, identity.cardType, identity.cardId]
    .map((part) => String(part ?? '').trim())
    .join('|');
}

/** id черновика этой машины по этой карточке. */
export function cardDraftId(identity: CardDraftIdentity): string {
  return uuidV5(CARD_DRAFT_ID_NAMESPACE, draftName(identity));
}

/**
 * Черновик СТАРОЙ схемы — общий на логин: id был случайным (`randomUUID`, uuid v4).
 * Такие строки видны всем машинам логина (иначе несохранённая работа пропала бы
 * молча) и уходят в тумбоун, когда оператор сбрасывает черновик.
 */
export function isLegacySharedDraftId(id: string): boolean {
  const raw = String(id ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(raw)) return false;
  // 13-й символ — «версия» uuid: 4 = randomUUID (старая схема), 5 = машинная.
  return raw[14] === '4';
}

/** Этот id принадлежит этой машине? */
export function isOwnCardDraftId(id: string, identity: CardDraftIdentity): boolean {
  return String(id ?? '') === cardDraftId(identity);
}
