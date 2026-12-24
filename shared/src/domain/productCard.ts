/**
 * КАРТОЧКА ПРОДУКЦИИ — вид экземпляра и его номенклатурная позиция.
 *
 * Заказ владельца 17.12.2026: «у нас есть сущность двигателя, по сути это и есть
 * наша продукция завода, просто там не только двигатели будут но и изделия… в
 * карточке двигателя выбирать не только марку двигателя но и другие типы
 * номенклатуры».
 *
 * ЧТО ЭТО ЗА МОДУЛЬ (и почему не отдельная подсистема):
 *
 *  · карточка одна — та же, что у двигателя (`erp_engine_cards`). Отдельная
 *    карточка изделия (`erp_product_cards`, заказ 09.12.2026) — промежуточная
 *    сущность: изделия переезжают в карточку продукции (миграция Э2.2), а
 *    `entities.type_code` остаётся `engine` — отчёты отбирают карточки ПО ТИПУ
 *    (`electron-app/src/main/services/reports/presets/engines.ts:231,314,404,440`),
 *    и переименование кода типа сломало бы их;
 *  · вид экземпляра — НЕ хранится флагом «изделие/двигатель», а ВЫВОДИТСЯ из
 *    поля `product_type`: у карточки двигателя он пуст ⇒ вид «двигатель», и
 *    карточка остаётся двигателем во всех отчётах без правок в них.
 *
 * НОМЕНКЛАТУРНАЯ ПОЗИЦИЯ (`nomenclature_id`) — одна ссылка на позицию
 * номенклатуры: марка двигателя, деталь или изделие. Отдельных ссылок «марка +
 * деталь» не заводим: это две двери к одному справочнику, и они разъедутся.
 * Позиции номенклатуры — зеркала справочников (`directory_kind` +
 * `directory_ref_id`), см. `backend-api/src/services/warehouseService.ts`.
 */

/** Вид экземпляра продукции — что лежит в карточке. */
export const PRODUCT_CARD_TYPES = ['engine', 'product', 'part'] as const;
export type ProductCardType = (typeof PRODUCT_CARD_TYPES)[number];

/**
 * Виды экземпляра, которые НЕ двигатели: изделие и деталь.
 *
 * Наборы живут здесь, а не в двух местах по одному: выдача номера изделия берёт
 * карточки этого набора, а выдача номера двигателя (RMZ) — набор
 * `ENGINE_CARD_PRODUCT_TYPES`. Разошлись бы — у карточки изделия оказалось бы два
 * номера (а в списке «Продукция» показывался бы RMZ вместо номера изделия).
 */
export const PRODUCT_CARD_PRODUCT_TYPES = ['product', 'part'] as const;

/**
 * Виды экземпляра, которые считаются ДВИГАТЕЛЕМ: пустое значение (вид не задан —
 * так у карточек, заведённых до 17.12.2026) и явное `engine`.
 */
export const ENGINE_CARD_PRODUCT_TYPES = ['', 'engine'] as const;

/** Подписи видов — для интерфейса и печати. */
export const PRODUCT_CARD_TYPE_LABELS: Record<ProductCardType, string> = {
  engine: 'Двигатель',
  product: 'Изделие',
  part: 'Деталь',
};

/**
 * Вид экземпляра по значению поля карточки.
 *
 * `null`/пусто ⇒ **двигатель**: карточки, заведённые до 17.12.2026, — это
 * двигатели, и трактовать их иначе значило бы переписать живую историю
 * завода. Новый вид карточка получает явно.
 */
export function parseProductCardType(value: unknown): ProductCardType | null {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'engine') return 'engine';
  if (raw === 'product') return 'product';
  if (raw === 'part') return 'part';
  return null;
}

/** Вид экземпляра карточки: пусто ⇒ «двигатель». */
export function productCardTypeOf(card: { productType?: string | null | undefined } | null | undefined): ProductCardType {
  return parseProductCardType(card?.productType) ?? 'engine';
}

/** Подпись вида по коду; неизвестный код — пустая подпись. */
export function productCardTypeLabel(value: unknown): string {
  const type = parseProductCardType(value);
  return type ? PRODUCT_CARD_TYPE_LABELS[type] : '';
}

/**
 * Отбор вида экземпляра состоит только из НЕ-двигательных видов?
 *
 * Э4.2: в списке «Продукция» двигателе-специфичные колонки (марка, вид двигателя)
 * у карточек изделий и деталей пустые — они только шумят. Прячем их, когда оператор
 * отобрал только изделия/детали.
 *
 * ПУСТОЙ отбор — НЕ «только не-двигательные виды»: список смешанный, и колонки
 * в нём нужны (у двигателей они заполнены).
 *
 * Значения отбора — коды видов (`PRODUCT_CARD_TYPES`), а не подписи: подпись может
 * прийти из другой версии программы, а код — нет.
 */
export function productTypeSelectionHasOnlyNonEngine(values: unknown): boolean {
  if (!Array.isArray(values)) return false;
  const types = values
    .map((v) => parseProductCardType(v))
    .filter((t): t is ProductCardType => t != null);
  if (types.length === 0) return false;
  return types.every((t) => t !== 'engine');
}

/**
 * Отбор вида экземпляра состоит только из ДВИГАТЕЛЕЙ?
 *
 * Э5.2c — обратная сторона Э4.2: изделиевые колонки (наименование изделия, номер
 * карточки изделия) у карточек двигателей пустые — они только шумят. Прячем их, когда
 * оператор отобрал только двигателей.
 *
 * ПУСТОЙ отбор — НЕ «только двигатели»: список смешанный, и в нём обе группы нужны
 * (у изделий изделиевые колонки заполнены).
 */
export function productTypeSelectionHasOnlyEngine(values: unknown): boolean {
  if (!Array.isArray(values)) return false;
  const types = values
    .map((v) => parseProductCardType(v))
    .filter((t): t is ProductCardType => t != null);
  if (types.length === 0) return false;
  return types.every((t) => t === 'engine');
}

/**
 * У карточки изделия (или детали) должно быть наименование.
 *
 * Изделие называется своим именем (двигатель — маркой), и карточка изделия без
 * имени — не изделие: в списке «Продукция» она была бы пустой строкой, а оператор
 * не понял бы, что принял.
 *
 * Правило — в домене, а две двери (клиентская и серверная) зовут его: клиент
 * отказывает до записи (оператор видит текст у себя), сервер отбивает строку от
 * push'а (строка из чужого клиента не пройдёт). Формулировки две — по различию
 * «не прислано» и «снято»: см. `productCardNameExplicitlyCleared`.
 */
export function productCardNameMissing(card: {
  productType?: string | null | undefined;
  productName?: string | null | undefined;
} | null | undefined): boolean {
  const type = productCardTypeOf({ productType: card?.productType });
  if (type === 'engine') return false;
  return String(card?.productName ?? '').trim() === '';
}

/**
 * Имя карточки изделия снято ЯВНО (пустая строка).
 *
 * Отличие от `productCardNameMissing` — в merge-семантике синка: `null`/отсутствие
 * поля означает «оператор это не трогал, серверное значение не затирать», а пустая
 * строка — «оператор снял имя». Поэтому серверная дверь отбивает только явное
 * снятие: карточка, у которой на сервере имя есть, а клиент прислал строку без поля
 * имени, — проходит (иначе гейт резал бы легитимные правки).
 */
export function productCardNameExplicitlyCleared(card: {
  productType?: string | null | undefined;
  productName?: string | null | undefined;
} | null | undefined): boolean {
  const type = productCardTypeOf({ productType: card?.productType });
  if (type === 'engine') return false;
  // `undefined`/`null` — поле не прислано; снятие — это именно пустая строка.
  if (card?.productName == null) return false;
  return String(card.productName).trim() === '';
}

/** Текст отказа для оператора. */
export const PRODUCT_CARD_NAME_REQUIRED_MESSAGE =
  'У карточки изделия должно быть наименование: изделие называется своим именем, а не маркой двигателя.';

/**
 * Наименование продукции при выборе/смене марки двигателя (решение владельца 23.12.2026).
 *
 * Подставляем марку только в пустое поле или в поле, где ещё стоит автозначение
 * ПРЕЖНЕЙ марки. Своё (ручное) наименование и наименование, заполненное до выбора
 * марки, не трогаем. Стёртое в ноль поле снова считается пустым и заполняется при
 * следующем выборе марки. Очистка марки наименование не трогает: это отдельный
 * вопрос владельцу (в T9 не решён).
 *
 * Признак «правили вручную» не храним: автозначение узнаём по совпадению с прежней
 * маркой — это переживает переоткрытие карточки и не требует колонки/флага миграции.
 */
export function productNameAfterBrandChange(input: {
  productName?: string | null;
  previousBrand?: string | null;
  nextBrand?: string | null;
}): string {
  const current = String(input.productName ?? '');
  const name = current.trim();
  const previous = String(input.previousBrand ?? '').trim();
  const next = String(input.nextBrand ?? '').trim();
  if (!next) return current;
  if (!name) return next;
  if (previous && name === previous) return next;
  return current;
}

/**
 * Вид работ по изделию: ремонт или изготовление.
 *
 * Это НЕ то же, что вид экземпляра: изделие может быть и ремонтом, и
 * изготовлением («У нас есть сущность двигателя… редукторы, каркасы и прочая
 * продукция»). Переносится из `erp_product_cards.product_kind` при переезде
 * карточек изделий (Э2.2) — чтобы вид работ не потерялся.
 */
export const PRODUCT_WORK_KINDS = ['repair', 'manufacturing'] as const;
export type ProductWorkKind = (typeof PRODUCT_WORK_KINDS)[number];

export const PRODUCT_WORK_KIND_LABELS: Record<ProductWorkKind, string> = {
  repair: 'Ремонт',
  manufacturing: 'Изготовление',
};

/** Разбор вида работ; мусор — null. */
export function parseProductWorkKind(value: unknown): ProductWorkKind | null {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'repair') return 'repair';
  if (raw === 'manufacturing') return 'manufacturing';
  return null;
}

/** Подпись вида работ; неизвестный код — пустая подпись. */
export function productWorkKindLabel(value: unknown): string {
  const kind = parseProductWorkKind(value);
  return kind ? PRODUCT_WORK_KIND_LABELS[kind] : '';
}
