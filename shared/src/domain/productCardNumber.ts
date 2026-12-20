/**
 * Сквозной номер карточки ИЗДЕЛИЯ — `ИЗД12`.
 *
 * По образцу номера карточки двигателя (`RMZ451`, домен `engineRmzNumber.ts`):
 * номер принадлежит СОЗДАНИЮ карточки, а не железу, и не переиспользуется никогда.
 * Выдаёт номер сервер (реестр `erp_product_card_numbers`), клиент только читает:
 * приложение работает офлайн, а номер обязан быть сквозным по заводу.
 *
 * **Формат — дефолт, который можно поменять без отдельного вопроса владельцу**
 * (решение владельца 17.12.2026: «нужен авто-выпуск», формат не задан). Взят тот же
 * принцип, что у номеров РМЗ: префикс + сквозной счётчик ⇒ номер не повторяется
 * никогда, в том числе внутри года (годовая уникальность из реестра — следствие).
 *
 * Номер лежит в РЕЕСТРЕ (`erp_product_card_numbers`), а не в строке карточки:
 * колонки `product_number` у `erp_engine_cards` нет и заводить её не надо — карточка
 * изделия показывает номер из реестра по `product_id` (= id карточки), и реплика
 * реестра уже едет к клиенту обычным pull.
 */

/** Префикс номера изделия. */
export const PRODUCT_CARD_NUMBER_PREFIX = 'ИЗД';

function asSequence(value: unknown): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Число номера → как его видит оператор: 12 → 'ИЗД12'. Пусто, если номера нет. */
export function formatProductCardNumber(seq: number | null | undefined): string {
  const n = asSequence(seq);
  return n == null ? '' : `${PRODUCT_CARD_NUMBER_PREFIX}${n}`;
}

/**
 * Разбор номера из текста: 'ИЗД12', 'изд12' → 12. Голое число не принимается —
 * это может быть документный номер, и угадывать за оператора здесь нечего.
 */
export function parseProductCardNumber(text: string | null | undefined): number | null {
  const match = /^изд(\d+)$/i.exec(String(text ?? '').trim());
  return match ? asSequence(Number(match[1])) : null;
}

/**
 * Ключ сортировки: `12` → '000000000012'. Дополнение нулями обязательно — иначе
 * строковое сравнение поставит `ИЗД100` раньше `ИЗД12`. Пустой номер даёт '' и
 * уезжает в конец списка (как у номера РМЗ).
 */
export function productCardNumberSortKey(seq: number | null | undefined): string {
  const n = asSequence(seq);
  return n == null ? '' : String(n).padStart(12, '0');
}
