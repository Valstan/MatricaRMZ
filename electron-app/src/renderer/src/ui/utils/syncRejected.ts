/**
 * Подписи rejected-строк синка для баннера (09.10.2026): что за строка и почему
 * сервер её не примет. Сырые `table:reason` оператору ничего не говорят.
 *
 * Причины битой ссылки разбирает ОБЩИЙ разборчик (`@matricarmz/shared`), а не
 * этот файл: раньше каждая сторона искала `"reason":"deleted"` в JSON своими
 * руками, и различать «удалено» / «не найдено» / «не того типа» умела только
 * одна — а лечатся они по-разному (промт КАРМАНА #883, п.7).
 */

import { describeSyncSkipReason, invalidReferenceReasonKind } from '@matricarmz/shared';

const TABLE_LABELS: Record<string, string> = {
  operations: 'Операция',
  entities: 'Карточка',
  attribute_values: 'Поле карточки',
  work_orders: 'Наряд',
  chat_messages: 'Сообщение',
  erp_engine_cards: 'Карточка двигателя',
};

export function syncTableLabel(table: string): string {
  return TABLE_LABELS[String(table ?? '').trim()] ?? String(table ?? '');
}

export function syncRejectReasonLabel(reason: string): string {
  const text = String(reason ?? '').trim();
  if (!text) return 'причина неизвестна';
  if (text.startsWith('reserved:')) return 'двигатель занят другим — уйдёт само';
  // Замороженный EAV-код (B6.1c-0): это НЕ отсутствие прав, а переезд поля в строгую
  // таблицу. Подпись «нет прав на запись» вела оператора к администратору, который
  // ничем не мог помочь.
  if (text.startsWith('forbidden:frozen_eav_attr:')) {
    return 'поле переехало в строгую таблицу — обновите программу, повтор не поможет';
  }
  if (text.startsWith('forbidden:')) return 'нет прав на запись';
  // Битая ссылка: что именно не так и что делать оператору.
  const referenceKind = invalidReferenceReasonKind(text);
  if (referenceKind === 'deleted') return 'ссылка на удалённое — поправьте ссылку или удалите строку';
  if (referenceKind === 'not_found') return 'ссылка на ещё не созданную запись — дождётся прихода';
  if (referenceKind === 'wrong_type') return 'ссылка ведёт на запись другого типа — поправьте ссылку';
  if (referenceKind) return 'битая ссылка — проверьте данные';
  if (text.startsWith('invalid_reference')) return 'битая ссылка — проверьте данные';
  if (text.startsWith('missing_dependency')) return 'ждёт данные (возможно, двигатель)';
  // Дубль номера/пары клейма (b34e8518, 10.10.2026): строка в карантине, повтор не
  // поможет — оператору чинить номер в карточке или удалять дубликат штатным UI.
  if (text === 'engine_number_dup') return 'номер занят другим двигателем — исправьте номер в карточке или удалите дубликат';
  if (text === 'engine_pair_dup') return 'пара клейма занята другим двигателем — исправьте клеймо в карточке или удалите дубликат';
  // Удаление без причины сервер не принимает (28.10.2026): карточка остаётся живой,
  // и её вернёт ближайший pull. Причина спрашивается на карточке — повторить удаление
  // оттуда, а не ждать, что строка «дойдёт сама».
  if (text === 'engine_delete_reason_required') return 'удаление без причины не принято — удалите карточку ещё раз, указав причину';
  if (text.startsWith('engine_')) return 'гейт карточки двигателя';
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

export function describeRejectedRow(row: { table: string; rowId: string; reason: string }): string {
  const id = String(row.rowId ?? '');
  const short = id.length > 8 ? `${id.slice(0, 8)}…` : id;
  return `${syncTableLabel(row.table)} ${short} — ${syncRejectReasonLabel(row.reason)}`;
}

/**
 * Подпись строки, отбитой как УСТАРЕВШАЯ (`lww_rejected`).
 *
 * Чем она отличается от rejected-строки: данные НЕ потеряны — на сервере лежит
 * БОЛЕЕ НОВАЯ копия, и она приедет pull'ом. Но правка оператора при этом ТИХО
 * пропадает: её затрёт серверная версия, а оператор об этом не узнает. Особенно
 * опасно в браузере-писателе: там правка уходит в офлайн-реплику, и её
 * затирание необратимо для пользователя (совет веб-паритета, п. 6: «отказ
 * должен быть виден»).
 *
 * Слова про причину берём из ОБЩЕГО разборчика (`@matricarmz/shared`,
 * `describeSyncSkipReason`) — формулировка «серверная копия строки новее»
 * написана там один раз, для серверного журнала и клиентского лога. Свою
 * вторую копию этой фразы здесь не заводим.
 */
export function describeSupersededRow(row: { table: string; rowId: string; reason: string }): string {
  const id = String(row.rowId ?? '');
  const short = id.length > 8 ? `${id.slice(0, 8)}…` : id;
  const reason = describeSyncSkipReason(row.reason) || 'серверная копия строки новее';
  return `${syncTableLabel(row.table)} ${short} — ${reason}`;
}

