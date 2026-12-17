/**
 * Домен изделия (продукции) — новая сущность рядом с двигателем.
 *
 * Заказ владельца 09.12.2026: «У нас есть двигатели, по ним ведётся этапы ремонта, но
 * также у нас ремонтируются отдельные изделия, детали. То есть заказ бывает, контракт
 * бывает на ремонт, например, редуктора или на изготовление какого-то каркаса… Сейчас
 * мы этот же редуктор, например, заводим как двигатель. Это нехорошо нам, потому что
 * это не двигатель».
 *
 * ЧТО ЭТО ЗА МОДУЛЬ (и почему не отдельная подсистема):
 *
 * В системе уже есть общая карточка `entities` + справочник типов `entity_types`
 * (`backend-api/src/database/schema.ts:20`, `:38`) и общий журнал `operations`
 * (`schema.ts:100`), в котором `engineEntityId` — это FK на `entities.id`, то есть
 * на ЛЮБУЮ карточку, а не только на двигатель. Изделие — это **другой код типа
 * карточки**, а не новая подсистема:
 *
 *  · владение строками синка определяется по типу (`shared/src/domain/ledgerAuthz.ts:74-76`),
 *    поэтому новый тип не меняет протокол синка;
 *  · отчёты по двигателям уже отбирают карточки ПО ТИПУ
 *    (`electron-app/src/main/services/reports/presets/engines.ts:313-314`, `:440`),
 *    поэтому изделие в них не попадает — по построению, без правок в отчётах;
 *  · этапы — общая механика (`shared/src/domain/repairStages.ts`), набор этапов изделия —
 *    свои коды в том же справочнике этапов (этапы — данные, а не код).
 *
 * Модуль содержит только ЧИСТЫЕ ПРАВИЛА (без БД и без UI) — как принято в домене
 * программы (ср. `repairStages.ts`, `productionProgram.ts`).
 */

/**
 * Код типа карточки изделия в `entity_types.code`.
 *
 * ⚠️ НЕ `product`: код `product` уже занят номенклатурой/товарами
 * (`shared/src/domain/enums.ts:12`, `ledgerAuthz.ts:218`, `linkFieldRules.ts:23` —
 * «номенклатур|товар|издели|продукт» → `product`). Переиспользование сломало бы
 * правило link-полей и запись номенклатуры. Отдельный код — отдельная сущность.
 */
export const PRODUCT_ITEM_ENTITY_TYPE = 'product_item' as const;

/** Тип карточки изделия — тот же словарь, что у видов изготовления/ремонта. */
export const ProductItemKind = {
  /** Ремонт изделия по заказу (редуктор, каркас — чужой, чиним). */
  Repair: 'repair',
  /** Изготовление изделия с нуля по заказу. */
  Manufacturing: 'manufacturing',
} as const;
export type ProductItemKind = (typeof ProductItemKind)[keyof typeof ProductItemKind];

export const PRODUCT_ITEM_KINDS: readonly ProductItemKind[] = [
  ProductItemKind.Repair,
  ProductItemKind.Manufacturing,
];

export const PRODUCT_ITEM_KIND_LABELS: Record<ProductItemKind, string> = {
  repair: 'Ремонт',
  manufacturing: 'Изготовление',
};

/** Разбор неизвестного значения в вид изделия; `null` — значение не распознано. */
export function parseProductItemKind(value: unknown): ProductItemKind | null {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === ProductItemKind.Repair) return ProductItemKind.Repair;
  if (raw === ProductItemKind.Manufacturing) return ProductItemKind.Manufacturing;
  return null;
}

/**
 * Принадлежность изделия: на ремфонде (складской фонд) или по заказу.
 *
 * **Правило выводится из данных, а не хранится** — по образцу вида позиции
 * производственной программы (`productionProgram.ts:1522-1524`: «вид выводится, а не
 * хранится, и старые строки читаются как прежде»). Хранимый флаг принадлежности
 * разошёлся бы с договором при первом же переносе изделия из ремфонда в заказ.
 *
 * Семантика:
 *  · `contractId` задан → изделие числится **по заказу** (у него есть договор);
 *  · `contractId` пуст → изделие числится **на ремфонде** (складской фонд, свободный остаток).
 */
export const ProductItemHolding = {
  /** На ремфонде: складской фонд, договора нет. */
  RepairFund: 'repair_fund',
  /** По заказу: договор есть. */
  Contract: 'contract',
} as const;
export type ProductItemHolding = (typeof ProductItemHolding)[keyof typeof ProductItemHolding];

export const PRODUCT_ITEM_HOLDING_LABELS: Record<ProductItemHolding, string> = {
  repair_fund: 'На ремфонде',
  contract: 'По заказу',
};

export type ProductItemHoldingInput = {
  /** Договор изделия; null/пусто — договора нет. */
  contractId?: string | null | undefined;
};

/**
 * Принадлежность изделия — по наличию договора.
 *
 * Возвращает `null`, если вход мусорный (не строка) — вызывающий код тогда
 * решает сам, что делать с плохими данными.
 */
export function productItemHolding(input: ProductItemHoldingInput | null | undefined): ProductItemHolding | null {
  if (!input || typeof input !== 'object') return null;
  const contractId = String(input.contractId ?? '').trim();
  return contractId ? ProductItemHolding.Contract : ProductItemHolding.RepairFund;
}

/** Подпись принадлежности для интерфейса и печати. */
export function productItemHoldingLabel(holding: ProductItemHolding | null | undefined): string {
  if (holding === ProductItemHolding.Contract) return PRODUCT_ITEM_HOLDING_LABELS.contract;
  if (holding === ProductItemHolding.RepairFund) return PRODUCT_ITEM_HOLDING_LABELS.repair_fund;
  return '';
}

/**
 * Можно ли считать изделие «по заказу»: договор задан.
 *
 * Отдельная функция (а не сравнение с `ProductItemHolding.Contract`), потому что
 * проверка «есть ли заказ» нужна чаще, чем различение двух состояний.
 */
export function productItemHasContract(input: ProductItemHoldingInput | null | undefined): boolean {
  if (!input || typeof input !== 'object') return false;
  return Boolean(String(input.contractId ?? '').trim());
}

/**
 * Этапы изделия — свои коды в общей линейке.
 *
 * Механика этапов (ранг, субординация дат, «где сейчас») — общая, из
 * `repairStages.ts`; здесь только НАБОР кодов изделия и их ранги.
 *
 * Линейка изделия (заказ владельца 09.12.2026, вопрос владельцу — состав этапов
 * утверждается отдельно):
 *   приёмка → осмотр → ТЗ → изготовление → сборка → испытание → ОТК → отгрузка
 *   → приёмка заказчиком; боковая ветка — утиль/брак.
 *
 * ⚠️ Коды этапов изделя пишутся с префиксом `product_`, чтобы **никогда** не
 * совпасть с кодом этапа двигателя: отчёт по двигателям читает журнал по коду
 * операции, и общий код означал бы, что изделие попадёт в отчёт по двигателям.
 */
export const PRODUCT_STAGE_CODES = [
  'product_arrival',
  'product_inspection',
  'product_spec',
  'product_manufacturing',
  'product_assembly',
  'product_testing',
  'product_otk',
  'product_shipped',
  'product_accepted',
  'product_scrap',
] as const;

export type ProductStageCode = (typeof PRODUCT_STAGE_CODES)[number];

export type ProductStageTemplate = {
  code: ProductStageCode;
  /** Подпись в списке. */
  name: string;
  /** Приоритет: чем больше, тем выше этап. */
  sortOrder: number;
  /** Боковая ветка (утиль/брак): в порядок по датам не входит. */
  sideBranch?: boolean;
};

/**
 * Код этапа «Приёмка изделия на завод».
 *
 * Экспортируется, потому что на нём стоит общее правило дат приёмки и отгрузки
 * (`shared/src/domain/stageDates.ts`) — там коды берутся ОТСЮДА, а не
 * дублируются строкой: переименование этапа не должно молча ломать даты.
 */
export const PRODUCT_ARRIVAL_STAGE_CODE = 'product_arrival' as const;

/**
 * Код этапа «Отгрузка изделия заказчику» — см. `PRODUCT_ARRIVAL_STAGE_CODE`.
 */
export const PRODUCT_SHIPPED_STAGE_CODE = 'product_shipped' as const;

/**
 * Линейка этапов изделия по умолчанию.
 *
 * Ранги — свои, не как у двигателя: линейка двигателя привязана к его
 * устройству (разборка → укладка вала → сборка → обкатка), а изделие идёт
 * другой дорогой (осмотр → ТЗ → изготовление → сборка → испытание).
 */
export const DEFAULT_PRODUCT_STAGE_TEMPLATES: readonly ProductStageTemplate[] = [
  { code: PRODUCT_ARRIVAL_STAGE_CODE, name: 'Приёмка изделия на завод', sortOrder: 10 },
  { code: 'product_inspection', name: 'Осмотр изделия', sortOrder: 20 },
  { code: 'product_spec', name: 'Техническое задание согласовано', sortOrder: 30 },
  { code: 'product_manufacturing', name: 'Изготовление / ремонт изделия', sortOrder: 40 },
  { code: 'product_assembly', name: 'Сборка изделия', sortOrder: 50 },
  { code: 'product_testing', name: 'Испытания изделия', sortOrder: 60 },
  { code: 'product_otk', name: 'Выходной контроль ОТК', sortOrder: 70 },
  { code: PRODUCT_SHIPPED_STAGE_CODE, name: 'Отгрузка изделия заказчику', sortOrder: 80 },
  { code: 'product_accepted', name: 'Приёмка изделия заказчиком', sortOrder: 90 },
  { code: 'product_scrap', name: 'Утиль и брак', sortOrder: 0, sideBranch: true },
];

/** Ранг этапа изделия; 0 — боковая ветка или неизвестный код. */
export function productStageRank(code: string | null | undefined): number {
  const raw = String(code ?? '').trim().toLowerCase();
  const found = DEFAULT_PRODUCT_STAGE_TEMPLATES.find((t) => t.code === raw);
  return found ? found.sortOrder : 0;
}

/** Подпись этапа изделия по коду; неизвестный код — пустая подпись. */
export function productStageLabel(code: string | null | undefined): string {
  const raw = String(code ?? '').trim().toLowerCase();
  const found = DEFAULT_PRODUCT_STAGE_TEMPLATES.find((t) => t.code === raw);
  return found ? found.name : '';
}

/**
 * Код этапа изделия из произвольного значения; `null` — не код изделия.
 *
 * Отдельный разбор (а не `resolveStageCode` движкового модуля): у изделия своя
 * линейка, и чужой код не должен молча превращаться в «движковый» этап.
 */
export function parseProductStageCode(value: unknown): ProductStageCode | null {
  const raw = String(value ?? '').trim().toLowerCase();
  const found = DEFAULT_PRODUCT_STAGE_TEMPLATES.find((t) => t.code === raw);
  return found ? found.code : null;
}

/**
 * Отметка этапа изделия в журнале.
 *
 * Журнал общий (`operations`), поэтому вид изделия определяется **кодом операции**
 * (`product_stage`), а не типом карточки: это работает одинаково на сервере и на
 * клиенте и не требует правки sync-контракта (operation_type — свободный текст,
 * meta_json — opaque JSON; тот же приём, что у `repair_fund_instance`).
 */
export const PRODUCT_STAGE_OPERATION_TYPE = 'product_stage' as const;

/** Полезная нагрузка отметки этапа изделия в `operations.meta_json`. */
export type ProductStagePayload = {
  kind: typeof PRODUCT_STAGE_OPERATION_TYPE;
  /** Код этапа изделия. */
  code: ProductStageCode;
  /** Снимок названия этапа на момент отметки. */
  name: string;
  /** Дата этапа (ms). */
  at: number;
  /** Кто отметил. */
  by?: string | null;
  /**
   * След прежнего этапа двигателя — если изделие переведено из карточки
   * двигателя (миграция данных): по нему видно, откуда этап пришёл.
   */
  legacyStageCode?: string | null;
};

export function buildProductStagePayload(input: {
  code: string;
  name?: string | undefined;
  at: number;
  by?: string | null | undefined;
  legacyStageCode?: string | null | undefined;
}): ProductStagePayload {
  const code = parseProductStageCode(input.code);
  const at = Math.max(0, Math.floor(Number(input.at ?? 0)) || 0);
  const name = String(input.name ?? '').trim() || productStageLabel(code);
  return {
    kind: PRODUCT_STAGE_OPERATION_TYPE,
    code: code ?? ('product_arrival' as ProductStageCode),
    name,
    at,
    ...(input.by ? { by: String(input.by) } : {}),
    ...(input.legacyStageCode ? { legacyStageCode: String(input.legacyStageCode) } : {}),
  };
}

/** Разбирает `meta_json` отметки этапа изделия; `null` — чужая/битая полезная нагрузка. */
export function parseProductStagePayload(metaJson: string | null | undefined): ProductStagePayload | null {
  if (!metaJson) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(String(metaJson));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind !== PRODUCT_STAGE_OPERATION_TYPE) return null;
  const code = parseProductStageCode(obj.code);
  if (!code) return null;
  return {
    kind: PRODUCT_STAGE_OPERATION_TYPE,
    code,
    name: typeof obj.name === 'string' ? obj.name : productStageLabel(code),
    at: Math.max(0, Math.floor(Number(obj.at ?? 0)) || 0),
    ...(typeof obj.by === 'string' && obj.by ? { by: obj.by } : {}),
    ...(typeof obj.legacyStageCode === 'string' && obj.legacyStageCode ? { legacyStageCode: obj.legacyStageCode } : {}),
  };
}

/**
 * Датированные этапы изделия — вход для расчёта «где сейчас».
 */
export type DatedProductStage = {
  code: string;
  /** ms epoch; 0/null — дата не проставлена, в порядке не участвует. */
  at: number | null;
};

/**
 * Текущий этап изделия: последний по дате, при равенстве дней — старший по рангу.
 *
 * Правило — то же, что у двигателя (`repairStages.ts:252`, `compareStageRecency`):
 * даты этапов дневной гранулярности, время внутри дня — артефакт ввода.
 *
 * Боковая ветка (утиль/брак) в порядок по датам не входит — она вне линейки.
 */
export function currentProductStage(stages: readonly DatedProductStage[]): {
  code: string;
  at: number;
} | null {
  let best: { code: string; at: number } | null = null;
  let bestRank = -1;
  for (const stage of stages) {
    if (typeof stage.at !== 'number' || !Number.isFinite(stage.at) || stage.at <= 0) continue;
    const rank = productStageRank(stage.code);
    if (rank <= 0) continue; // боковая ветка и неизвестные коды — не «текущий этап»
    if (!best) {
      best = { code: String(stage.code), at: stage.at };
      bestRank = rank;
      continue;
    }
    if (stage.at > best.at) {
      best = { code: String(stage.code), at: stage.at };
      bestRank = rank;
      continue;
    }
    // Тот же момент — старший ранг выигрывает (канонический порядок внутри суток).
    if (stage.at === best.at && rank > bestRank) {
      best = { code: String(stage.code), at: stage.at };
      bestRank = rank;
    }
  }
  return best;
}

/**
 * Субординация дат: дата этапа — не раньше дат всех нижележащих этапов.
 *
 * Правило — то же, что у двигателя (`repairStages.ts:313`): внутри суток время
 * не различаем (артефакт ввода), нарушением считается только более ранний
 * календарный день. Возвращает код конфликтного нижележащего этапа или `null`.
 */
export function findProductStageDateConflict(
  stages: readonly DatedProductStage[],
  code: string,
  at: number,
): string | null {
  const rank = productStageRank(code);
  if (rank <= 0) return null;
  if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return null;
  const day = productStageDayKey(at);
  if (!day) return null;
  for (const stage of stages) {
    const r = productStageRank(stage.code);
    if (r === 0 || r >= rank) continue;
    if (typeof stage.at !== 'number' || !Number.isFinite(stage.at) || stage.at <= 0) continue;
    const stageDay = productStageDayKey(stage.at);
    if (stageDay && stageDay > day) return String(stage.code);
  }
  return null;
}

/**
 * Ключ дня по Москве (ГГГГ-ММ-ДД) — сравнение дат этапов идёт ПО СУТКАМ.
 *
 * Локальная копия правила дат `dateTime.ts` не используется: здесь нужен ключ
 * сортировки, а не московский день отображения; правило «сравниваем по дням»
 * общее и покрыто тестами этого модуля.
 */
function productStageDayKey(ts: number): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  // Сдвиг на московское время (+3) считаем фиксированным: зона программы одна.
  const msk = new Date(d.getTime() + 3 * 60 * 60 * 1000);
  const y = msk.getUTCFullYear();
  const m = String(msk.getUTCMonth() + 1).padStart(2, '0');
  const day = String(msk.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Подпись изделия для списков и печати: «наименование (номер)».
 *
 * Как у двигателя в производственной программе — сначала название, номер в
 * скобках: оператор ищет по названию, номер нужен для опознания.
 */
export function productItemLabel(input: {
  productName?: string | null | undefined;
  productNumber?: string | null | undefined;
}): string {
  const name = String(input.productName ?? '').trim();
  const number = String(input.productNumber ?? '').trim();
  if (name && number) return `${name} (${number})`;
  return name || number;
}

/**
 * Направление складского движения по изделию.
 *
 * `in` — приход, `out` — расход (списание, выдача, отгрузка).
 */
export type ProductItemMovementDirection = 'in' | 'out';

/**
 * Договор складского движения по изделию.
 *
 * Правило — то же, что у позиций номенклатуры
 * (`backend-api/src/services/warehouseService.ts`: приход пишет договор шапки,
 * списание наследует договор последнего прихода позиции), но вынесено в домен:
 * изделию нужен свой счёт по движениям, и правило обязано быть одно — иначе
 * «по заказу» и «на ремфонде» разъедутся.
 *
 * · **приход** (`in`) — договор движения (шапки документа). Нет договора ⇒
 *   движение ВНЕ договора: позиция пришла на склад сама по себе и числится
 *   на ремфонде;
 * · **расход** (`out`) — договор карточки изделия (оно привязано к заказу), а
 *   если карточка без договора — договор последнего прихода позиции (списание
 *   наследует договор поступившего). Нет и там — движение вне договора.
 *
 * Возвращает `null` = «вне договора» (ремфонд).
 */
export function productItemMovementContractId(args: {
  /** Договор карточки изделия. */
  cardContractId?: string | null | undefined;
  /** Договор последнего прихода позиции (склад наследует его при списании). */
  lastIncomingContractId?: string | null | undefined;
  /** Договор шапки складского документа (при приходе). */
  documentContractId?: string | null | undefined;
  /** Направление движения. */
  direction: ProductItemMovementDirection;
}): string | null {
  const card = String(args.cardContractId ?? '').trim();
  const lastIncoming = String(args.lastIncomingContractId ?? '').trim();
  const document = String(args.documentContractId ?? '').trim();
  if (args.direction === 'in') return document || null;
  return card || lastIncoming || null;
}

/**
 * Принадлежность изделия ПОСЛЕ движения.
 *
 * Тот же источник правды, что и у карточки: **договор**. Приход по договору
 * делает изделие «по заказу», движение вне договора оставляет его «на ремфонде».
 * Хранимого флага нет — иначе он разошёлся бы с договором при первом же
 * переносе изделия из фонда в заказ.
 */
export function productItemHoldingAfterMovement(args: {
  /** Договор движения по изделию (см. `productItemMovementContractId`). */
  movementContractId?: string | null | undefined;
}): ProductItemHolding {
  return String(args.movementContractId ?? '').trim() ? ProductItemHolding.Contract : ProductItemHolding.RepairFund;
}

/**
 * Строка списка изделий — то, что оператор видит в таблице «Изделия».
 *
 * Форма — общая для клиента и сервера: сервер отдаёт те же поля в
 * `listProductCards`, клиент собирает их из локальной реплики. Правда одна —
 * принадлежность и текущий этап ВЫВОДЯТСЯ (из договора и из журнала), а не
 * хранятся в строке.
 */
export type ProductItemListRow = {
  id: string;
  /** Номер изделия (человеческий ключ). */
  productNumber: string;
  /** Наименование изделия. */
  productName: string;
  /** Вид изделия; null — вид не задан. */
  productKind: ProductItemKind | null;
  /** Подпись вида («Ремонт» / «Изготовление»); пусто, если вид не задан. */
  productKindLabel: string;
  /** Договор заказа; null — изделие числится на ремфонде. */
  contractId: string | null;
  /** Номер раздела договора (позиция заказа). */
  contractSectionNumber: string | null;
  /** Заказчик. */
  customerId: string | null;
  /** Цех. */
  workshopId: string | null;
  /** Дата приёмки на завод (ms). */
  arrivalDate: number | null;
  /** Дата отгрузки заказчику (ms). */
  shippingDate: number | null;
  /** Текущий этап изделия (код). */
  currentStageCode: string | null;
  /** Подпись текущего этапа; пусто, если этапа нет. */
  currentStageName: string;
  /** Дата текущего этапа (ms). */
  currentStageAt: number | null;
  /** Принадлежность: выводится из договора. */
  holding: ProductItemHolding;
  /** Подпись принадлежности («На ремфонде» / «По заказу»). */
  holdingLabel: string;
  /** «наименование (номер)» — подпись строки в списках и печати. */
  label: string;
};

/** Отметка этапа изделия в журнале (`operations`, код операции `product_stage`). */
export type ProductItemStageMark = {
  /** Код этапа изделия. */
  code: string;
  /** Название этапа (снимок на момент отметки). */
  name: string;
  /** Дата этапа (ms). */
  at: number;
  /** Кто отметил. */
  by: string | null;
};

/** Карточка изделия: поля карточки + список этапов. */
export type ProductItemCard = ProductItemListRow & {
  /** Примечание к изделию. */
  productNote: string | null;
  /** Отметки этапов — по датам (новые сверху). */
  stages: ProductItemStageMark[];
};
