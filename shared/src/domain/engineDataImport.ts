// Умный перенос данных двигателей из внешних файлов (голосовое владельца
// 09.12.2026 15:18).
//
// ЗАДАЧА. Программа сама обходит источники с данными по двигателям (книги
// Excel), сверяет их со всеми двигателями, заведёнными в «Матрице РМЗ», и
// находит расхождения: чего в карточке не хватает (пример из голосового —
// «в Экселе появилась дата отгрузки двигателя, а в программе её нет»).
//
// ГЛАВНОЕ ПРАВИЛО (владельца). Спорное — не угадываем. Порядок решений
// строго такой: однозначное → пишем сами; сомнительное → спрашиваем встроенную
// нейронку («Иваныч»); сомнение не снято → спрашиваем ОПЕРАТОРА, показав
// источник (файл, строка, столбец) и цель (поле карточки, текущее значение).
// Только после подтверждения оператора данные заносятся в ячейку.
//
// ЗДЕСЬ — ТОЛЬКО ЧИСТЫЕ ПРАВИЛА: как разобрать строку, как сопоставить столбец с
// полем карточки, что считать расхождением и кто решает. Файловую систему
// читает главный процесс (`main/services/engineDataImportService.ts`), совет
// нейросети спрашивает сервер (`backend-api/src/services/ai/
// engineDataImportAdviceService.ts`).
//
// ПЕРЕИСПОЛЬЗОВАНО (своих копий не заводим): список полей переноса и разбор
// значения — `fileSearch.ts`; правило «сначала по значению, потом по названию»
// — `fileSearchCompare.ts`; контракт паузы оператора — `enginePhotoCollect.ts`.

import {
  ENGINE_CARD_TRANSFER_TARGETS,
  classifyTransferValue,
  parseTransferDate,
  suggestTransferTargetCodes,
  type EngineCardTransferTarget,
  type FileSearchExcelSheet,
} from './fileSearch.js';
import type { ContractKind } from './contract.js';
import { normalizeLookupCompact } from './lookupNormalize.js';
import type { EnginePhotoCollectPauseEvent, EnginePhotoOperatorActivity } from './enginePhotoCollect.js';

/**
 * Поле карточки, в которое перенос осмыслен.
 *
 * `auto` — можно писать без вопроса оператору. Белый список по умолчанию:
 * «факт-поля» с однозначным заголовком, которые не затирают чужой ручной ввод
 * (пустое поле — обязательное условие). Владелец может список расширить —
 * это одна из развилок нитки.
 */
export type EngineDataImportTarget = EngineCardTransferTarget & {
  /** Писать автоматически, без вопроса оператору. */
  auto: boolean;
  /** Этап-флаг, который поднимается вместе с датой (дата отгрузки → «отгружен заказчику»). */
  stageFlag?: { code: string; label: string };
  /**
   * Ссылка на справочник: значение поля — это запись справочника, а не текст.
   *
   * Пишутся обе колонки: `idCode` — идентификатор записи (её и видят отчёты),
   * `nameCode` — подпись для экрана. Решение владельца 11.12.2026: вид двигателя
   * из файла — не «набранный текст», а ссылка на существующую марку в базе.
   */
  reference?: { idCode: string; nameCode: string; label: string };
};

/**
 * Поля, в которые умный перенос умеет писать.
 *
 * Отличие от `ENGINE_CARD_TRANSFER_TARGETS` (списка для ручного переноса):
 * здесь есть «Дата отгрузки» — это `status_customer_sent_date`, этап «отгружен
 * заказчику» строгой карточки. Отдельного поля `shipping_date` в строгой
 * карточке Electron НЕТ — оно есть только в web-admin и в импорте CSV.
 *
 * Ссылки (`customer_id`, `contract_id`, `engine_brand_id`) сюда НЕ входят: в
 * файле лежит название, а карточке нужен id справочника — молча подставить
 * нельзя.
 */
export const ENGINE_DATA_IMPORT_TARGETS: readonly EngineDataImportTarget[] = [
  {
    code: 'engine_internal_number',
    label: 'Внутренний номер',
    kind: 'text',
    auto: true,
  },
  {
    code: 'engine_internal_number_year',
    label: 'Год внутреннего номера',
    kind: 'number',
    auto: true,
  },
  {
    code: 'arrival_date',
    label: 'Дата прихода',
    kind: 'date',
    auto: true,
  },
  {
    code: 'arrival_invoice',
    label: 'Номер накладной (приход)',
    kind: 'text',
    auto: true,
  },
  {
    code: 'shipment_invoice',
    label: 'Номер накладной (отгрузка)',
    kind: 'text',
    auto: true,
  },
  {
    code: 'status_customer_sent_date',
    label: 'Дата отгрузки',
    kind: 'date',
    auto: true,
    stageFlag: { code: 'status_customer_sent', label: 'Отгружен заказчику' },
  },
  {
    code: 'contract_section_number',
    label: 'ДС контракта',
    kind: 'text',
    auto: true,
  },
  {
    code: 'reclamation_act_number',
    label: 'Номер акта исследования',
    kind: 'text',
    auto: true,
  },
  {
    code: 'docs_track_or_act',
    label: 'Трек-номер или акт',
    kind: 'text',
    auto: true,
  },
  // Номер двигателя: менять его автоматически нельзя (номер — ключ карточки,
  // а расхождение по нему — признак дубля, и решает человек).
  { code: 'engine_number', label: 'Номер двигателя', kind: 'text', auto: false },
  // Свободный текст: что именно в него писать — решение человека.
  { code: 'engine_note', label: 'Примечание', kind: 'text', auto: false },
  { code: 'scrap_reason', label: 'Причина утиля', kind: 'text', auto: false },
  { code: 'docs_note', label: 'Примечание по документам', kind: 'text', auto: false },
  // Вид двигателя (ГОЗ / гражданский). Нужен, чтобы ЗАВЕСТИ карточку: гейт
  // владельца (промты КАРМАНА #36 + #37) не даёт сохранить новый двигатель без
  // вида. Значение приводится к 'military'/'civil' правилом
  // `parseEngineKindFromText` — «ГОЗ» в файле это не то же самое, что «ГОЗ» в
  // базе, и молча записать слово в поле вида нельзя.
  //
  // Решение владельца 11.12.2026: «вид» из файла — это МАРКА двигателя, и в
  // карточке она должна лежать ССЫЛКОЙ на запись справочника марок
  // (`engine_brand_id` + подпись `engine_brand`), а не набранным текстом: по
  // ссылке работают отчёты. Если марки в справочнике нет — выдуманный текст
  // молча не пишем (спросим модель, потом оператора).
  {
    code: 'engine_kind',
    label: 'Вид двигателя',
    kind: 'text',
    auto: true,
    reference: { idCode: 'engine_brand_id', nameCode: 'engine_brand', label: 'Марка двигателя (справочник)' },
  },
];

/**
 * Заголовки столбца с видом двигателя.
 *
 * Своё правило, а не `suggestTransferTargetCodes`: вид в списке полей ручного
 * переноса (`ENGINE_CARD_TRANSFER_TARGETS`) НЕТ — там значение пришло бы
 * текстом («ГОЗ»), а поле ждёт 'military'/'civil'. Свое правило — значит, чужие
 * строки в ручном переносе не поедут.
 */
const ENGINE_KIND_HEADER_RULES: readonly RegExp[] = [
  /(^|\s)вид(\s+двигател\w*)?(\s|$)/i,
  /(^|\s)гоз(\s|$)/i,
  /го\s*оборон/i,
  /военн[а-яё]*\s+двигател/i,
  // Марка двигателя — тот же столбец: значение из файла ищем в справочнике
  // марок (решение владельца 11.12.2026), а не пишем текстом.
  /(^|\s)марк(а|и|у|е)\s+двигател/i,
  /(^|\s)марка(\s|$)/i,
  /(^|\s)бренд(\s|$)/i,
];

/** Похож ли заголовок столбца на вид двигателя. */
export function isEngineKindHeader(header: string): boolean {
  const h = String(header ?? '').trim();
  if (!h) return false;
  return ENGINE_KIND_HEADER_RULES.some((re) => re.test(h));
}

/**
 * Поля карточки, которым подходит заголовок столбца — для умного переноса.
 *
 * Отличие от `suggestTransferTargetCodes` (списка для ручного переноса): вид
 * двигателя добавлен — его столбец в файле нужен, чтобы завести карточку.
 */
export function engineDataImportTargetCodes(header: string): string[] {
  if (isEngineKindHeader(header)) return ['engine_kind'];
  return suggestTransferTargetCodes(header);
}

/**
 * Вид двигателя из текста файла: «ГОЗ» / «гражданский» → 'military' / 'civil'.
 *
 * Правило чтения СВОЕ: `parseContractKind` разбирает уже сохранённое значение
 * ('military'/'civil'), а в файле лежит слово. Значение, которое не разобралось,
 * — не вид (вид не выдумывается).
 */
export function parseEngineKindFromText(raw: unknown): ContractKind | null {
  const text = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!text) return null;
  if (text === 'military' || text === 'civil') return text;
  // Кириллица в `\w` не входит — пишем классы букв явно.
  if (/(^|[^а-яё])(гоз|гоаз|военн[а-яё]*|оборон[а-яё]*)([^а-яё]|$)/.test(text)) return 'military';
  if (/гражд/.test(text)) return 'civil';
  return null;
}

/** Поле карточки по коду. */
export function engineDataImportTarget(code: string): EngineDataImportTarget | null {
  const key = String(code ?? '').trim();
  if (!key) return null;
  return ENGINE_DATA_IMPORT_TARGETS.find((target) => target.code === key) ?? null;
}

/** Поля, которые можно заполнить автоматически (белый список). */
export function engineDataImportAutoTargets(): readonly EngineDataImportTarget[] {
  return ENGINE_DATA_IMPORT_TARGETS.filter((target) => target.auto);
}

// ── Разбор строки файла ─────────────────────────────────────────────────────

/** Ячейка строки файла: заголовок столбца и значение. */
export type EngineDataImportCell = {
  /** Номер столбца (с нуля) — как в книге. */
  columnIndex: number;
  /** Заголовок столбца (может быть пустым — тогда столбец «безымянный»). */
  header: string;
  /** Значение ячейки — строкой, как его видит оператор. */
  value: string;
};

/** Разобранная строка файла: двигатель и его ячейки. */
export type EngineDataImportRow = {
  sourceId: string;
  sourceName: string;
  sheetName: string;
  /** Номер строки в книге (как его видит Excel) — не индекс в массиве. */
  rowNumber: number;
  /** Номер двигателя из строки. */
  engineNumber: string;
  /** Номер столбца, из которого взят номер двигателя (-1 — по совпадению значения). */
  engineColumnIndex: number;
  cells: EngineDataImportCell[];
};

/**
 * Заголовки столбцов, под которыми лежит номер двигателя.
 *
 * Порядок важен: сначала «номер двигателя» — самый прямой признак; потом
 * «заводской номер» и «№ двигателя».
 */
const ENGINE_NUMBER_HEADER_RULES: readonly RegExp[] = [
  /номер\s+двигател|№\s*двигател|двигател\w*\s+№/,
  /заводск\w*\s+номер|номер\s+заводск/,
  /номер\s+изделия|номер\s+заготовки/,
];

/**
 * Похоже ли значение на номер двигателя.
 *
 * Номер двигателя в «Матрице РМЗ» — слитно написанный хвост с буквами и
 * цифрами («Э06АТ0889»). Поэтому: начинается с буквы, внутри есть не меньше
 * трёх цифр подряд. Хвост номера («0889») и внутренний номер («41/26») — не
 * номер двигателя, и обычные слова («Самара») — тоже.
 */
export function looksLikeEngineNumber(raw: unknown): boolean {
  const value = String(raw ?? '').trim();
  if (!value || value.length > 40) return false;
  return /^[A-Za-zА-ЯЁ][A-Za-zА-ЯЁ\d-]*\d{3,}[A-Za-zА-ЯЁ\d-]*$/.test(value);
}

/**
 * Найти номер двигателя в строке.
 *
 * Сначала — по заголовку столбца («Номер двигателя», «Заводской номер»): это
 * канонический путь. Если столбца с таким заголовком нет — по значению,
 * похожему на номер (а не на его хвост).
 */
export function findEngineNumberInRow(
  cells: readonly EngineDataImportCell[],
): { engineNumber: string; columnIndex: number } | null {
  for (const rule of ENGINE_NUMBER_HEADER_RULES) {
    for (const cell of cells) {
      if (!rule.test(cell.header.toLowerCase())) continue;
      const value = cell.value.trim();
      if (!value) continue;
      return { engineNumber: value, columnIndex: cell.columnIndex };
    }
  }
  for (const cell of cells) {
    if (!looksLikeEngineNumber(cell.value)) continue;
    return { engineNumber: cell.value.trim(), columnIndex: cell.columnIndex };
  }
  return null;
}

/**
 * Разобрать лист книги в строки двигателей.
 *
 * Строка без номера двигателя — не строка двигателя: она пропускается (в
 * отчёт идёт счётчик «строк без номера»), а не превращается в вопрос.
 */
export function parseEngineDataImportRows(args: {
  sourceId: string;
  sourceName: string;
  sheet: FileSearchExcelSheet;
}): { rows: EngineDataImportRow[]; rowsWithoutEngine: number } {
  const rows: EngineDataImportRow[] = [];
  let rowsWithoutEngine = 0;
  for (const row of args.sheet?.rows ?? []) {
    const cells: EngineDataImportCell[] = [];
    for (let i = 0; i < row.values.length; i += 1) {
      const value = String(row.values[i] ?? '').trim();
      const header = String(args.sheet?.headers?.[i] ?? '').trim();
      cells.push({ columnIndex: i, header, value });
    }
    const found = findEngineNumberInRow(cells);
    if (!found) {
      rowsWithoutEngine += 1;
      continue;
    }
    rows.push({
      sourceId: args.sourceId,
      sourceName: args.sourceName,
      sheetName: args.sheet?.sheetName ?? '',
      rowNumber: row.rowNumber,
      engineNumber: found.engineNumber,
      engineColumnIndex: found.columnIndex,
      cells,
    });
  }
  return { rows, rowsWithoutEngine };
}

// ── Заезды: сверка дат строки файла с карточками ────────────────────────────

/**
 * Поля строки, которые относятся к ОТГРУЗКЕ — то есть к заезду, который
 * закончился отгрузкой заказчику.
 *
 * Если дата отгрузки в файле раньше прихода карточки, то отгрузка — из
 * ПРОШЛОГО заезда: и её дата, и её накладная в карточку ТЕКУЩЕГО заезда не
 * пишутся, а уходят в карточку прошлого заезда.
 */
const ENGINE_DATA_IMPORT_SHIPMENT_VISIT_FIELDS: readonly string[] = [
  'status_customer_sent_date',
  'shipment_invoice',
];

/**
 * Насколько могут разойтись даты прихода, чтобы это был ОДИН заезд.
 *
 * Месяц — с запасом на время суток в файле и на то, что приёмку и «переезд на
 * завод» иногда записывают разными днями. Разница больше месяца — другой
 * заезд: тот же двигатель вернулся.
 */
export const ENGINE_DATA_IMPORT_VISIT_TOLERANCE_MS = 31 * 24 * 60 * 60 * 1000;

/**
 * Отношение строки файла к заездам, которые есть в программе.
 *
 * - `same_visit` — строка про заезд карточки: пишем в неё;
 * - `earlier_visit` — строка про заезд, которого в программе нет, и он СТАРШЕ
 *   заездов программы: карточку прошлого заезда надо завести;
 * - `mixed_visit` — строка смешала два заезда: приход из текущего, отгрузка
 *   из прошлого (отгрузочные поля уходят в карточку прошлого заезда);
 * - `later_visit` — строка про заезд, которого в программе нет, и он НОВЕЕ
 *   заездов программы: такой заезд меняет «текущий», и его заводит человек;
 * - `no_card` — номера в программе нет вовсе: карточку заводят как прежде;
 * - `unknown` — разобрать нельзя: заездов несколько или даты строки
 *   противоречат друг другу.
 */
export type EngineDataImportVisitRelation =
  | 'same_visit'
  | 'earlier_visit'
  | 'mixed_visit'
  | 'later_visit'
  | 'no_card'
  | 'unknown';

/** Почему строка не пишется в карточку. */
export type EngineDataImportVisitReason =
  /** Заезда строки в программе нет. */
  | 'visit_not_in_program'
  /** Заездов несколько, а строка не узнала ни один — выбирает человек. */
  | 'many_visits'
  /** Строка противоречит сама себе: отгрузка раньше прихода. */
  | 'row_dates_incoherent';

/** План по строке файла: в какую карточку её писать. */
export type EngineDataImportVisitPlan = {
  /** Отношение строки к заездам программы. */
  relation: EngineDataImportVisitRelation;
  /** Карточка заезда строки (null — заезда в программе нет). */
  engineId: string | null;
  /**
   * Карточка ПРОШЛОГО заезда, если она уже есть в программе.
   *
   * null — прошлого заезда в программе нет: его карточку надо завести.
   */
  earlierEngineId: string | null;
  /** Поля строки, которые относятся к прошлому заезду. */
  earlierVisitFieldCodes: string[];
  /** Дата прошлого заезда (его отгрузка) — приход его карточки, если в файле прихода нет. */
  earlierVisitDate: number | null;
  /**
   * Карточка СОСЕДНЕГО заезда: её связываем с карточкой строки.
   *
   * Для прошлого заезда — та, что наступила после него: в ней появится
   * «повторный заезд» со ссылкой на новую карточку. Для будущего заезда —
   * непосредственно предыдущий: на него новая карточка ссылается как на
   * прежний заезд.
   */
  linkEngineId: string | null;
  /** Дата прихода карточки заезда строки (мс). */
  cardArrivalDate: number | null;
  /** Дата прихода из строки файла (мс). */
  rowArrivalDate: number | null;
  /** Дата отгрузки из строки файла (мс). */
  rowShipmentDate: number | null;
  /** Причина (null — несостыковки нет). */
  reason: EngineDataImportVisitReason | null;
};

/**
 * Даты строки файла: приход и отгрузка (если разобрались).
 *
 * Читаются по тем же заголовкам, что и перенос, — иначе правило сверки и
 * правило записи смотрели бы на разные столбцы.
 */
export function engineDataImportRowDates(row: EngineDataImportRow): {
  arrivalDate: number | null;
  shipmentDate: number | null;
} {
  let arrivalDate: number | null = null;
  let shipmentDate: number | null = null;
  for (const cell of row.cells) {
    if (!cell.value) continue;
    const codes = engineDataImportTargetCodes(cell.header);
    if (codes.length !== 1) continue;
    const target = engineDataImportTarget(codes[0]!);
    if (!target || target.kind !== 'date') continue;
    const parsed = engineDataImportPayload(target, cell.value);
    if (typeof parsed !== 'number') continue;
    if (target.code === 'arrival_date') arrivalDate = parsed;
    if (target.code === 'status_customer_sent_date') shipmentDate = parsed;
  }
  return { arrivalDate, shipmentDate };
}

/**
 * Сверка строки файла с заездами, которые есть в программе.
 *
 * ПРАВИЛО ВЛАДЕЛЬЦА (голосовое 17.12.2026): дата отгрузки не может быть
 * раньше даты приезда. Если в файле отгрузка 2024 года, а карточка заведена
 * с приездом 2026 года — то отгрузка из ПРОШЛОГО заезда, и в карточку
 * текущего заезда её писать нельзя.
 *
 * Что делаем:
 * - заезд строки в программе есть — пишем в его карточку (пустые поля);
 * - заезда строки в программе нет, а он СТАРШЕ заездов программы — заводим
 *   карточку прошлого заезда, а карточку следующего заезда помечаем
 *   «повторный заезд» со ссылкой на неё;
 * - строка смешала два заезда (приход из текущего, отгрузка из прошлого) —
 *   отгрузочные поля уходят в карточку прошлого заезда, остальные — в
 *   текущую;
 * - заезда строки в программе нет, а он НОВЕЕ — заводит человек: такой
 *   заезд меняет «текущий заезд» двигателя, а это решение не наше;
 * - строка противоречит сама себе (отгрузка раньше прихода) — верить ей
 *   нельзя: в отчёт с причиной, в карточку ничего.
 */
export function resolveEngineDataImportVisit(args: {
  row: EngineDataImportRow;
  candidates: readonly EngineDataImportEngineCandidate[];
}): EngineDataImportVisitPlan {
  const { arrivalDate: rowArrivalDate, shipmentDate: rowShipmentDate } =
    engineDataImportRowDates(args.row);
  const candidates = [...args.candidates].sort(
    (a, b) =>
      (a.arrivalDate ?? 0) - (b.arrivalDate ?? 0) ||
      String(a.engineId).localeCompare(String(b.engineId)),
  );
  const plan: EngineDataImportVisitPlan = {
    relation: 'unknown',
    engineId: null,
    earlierEngineId: null,
    earlierVisitFieldCodes: [],
    earlierVisitDate: null,
    linkEngineId: null,
    cardArrivalDate: null,
    rowArrivalDate,
    rowShipmentDate,
    reason: null,
  };
  // Номера в программе нет — карточку заводят как прежде.
  if (candidates.length === 0) {
    plan.relation = 'no_card';
    return plan;
  }

  const dated = candidates.filter((c) => c.arrivalDate != null);
  // Строка противоречит сама себе: отгрузка раньше прихода. Такую строку нельзя
  // разложить по заездам: неизвестно, к какому заезду относится приход.
  const contradiction =
    rowArrivalDate != null && rowShipmentDate != null && rowShipmentDate < rowArrivalDate;

  // ЗАЕЗД СТРОКИ ОПОЗНАН ПО ДАТЕ ПРИХОДА — так надёжнее всего.
  if (rowArrivalDate != null && dated.length > 0) {
    const same = dated.find(
      (c) => Math.abs(c.arrivalDate! - rowArrivalDate) <= ENGINE_DATA_IMPORT_VISIT_TOLERANCE_MS,
    );
    if (same) {
      plan.engineId = same.engineId;
      plan.cardArrivalDate = same.arrivalDate ?? null;
      // Отгрузка строки раньше прихода карточки — она из ПРОШЛОГО заезда:
      // строка смешала два заезда, и отгрузочные поля уходят в прошлый заезд.
      if (rowShipmentDate != null && rowShipmentDate < same.arrivalDate!) {
        plan.relation = 'mixed_visit';
        plan.earlierVisitFieldCodes = [...ENGINE_DATA_IMPORT_SHIPMENT_VISIT_FIELDS];
        plan.earlierVisitDate = rowShipmentDate;
        // Карточка прошлого заезда, если она уже есть: последняя из тех, чей
        // приход не позже отгрузки строки.
        const owner = dated.filter((c) => c.arrivalDate! <= rowShipmentDate).pop() ?? null;
        plan.earlierEngineId = owner?.engineId ?? null;
        plan.linkEngineId = same.engineId;
        return plan;
      }
      // Противоречие внутри строки, а отгрузка не старше прихода карточки:
      // разложить строку по заездам нельзя.
      if (contradiction) {
        plan.reason = 'row_dates_incoherent';
        return plan;
      }
      plan.relation = 'same_visit';
      return plan;
    }
    // Заезда строки в программе нет: он либо прошлый, либо будущий.
    const newer = dated.filter(
      (c) => c.arrivalDate! - rowArrivalDate > ENGINE_DATA_IMPORT_VISIT_TOLERANCE_MS,
    );
    if (newer.length > 0) {
      // Строка про ПРОШЛЫЙ заезд. Но если её отгрузка раньше её прихода —
      // строка противоречит сама себе, и разобрать её нельзя.
      if (contradiction) {
        plan.reason = 'row_dates_incoherent';
        return plan;
      }
      plan.relation = 'earlier_visit';
      // Соседний заезд — самый ранний из тех, что наступили после строки.
      plan.linkEngineId = newer[0]!.engineId;
      plan.earlierVisitDate = rowArrivalDate;
      plan.reason = 'visit_not_in_program';
      return plan;
    }
    const older = dated.filter(
      (c) => rowArrivalDate - c.arrivalDate! > ENGINE_DATA_IMPORT_VISIT_TOLERANCE_MS,
    );
    if (older.length > 0) {
      if (contradiction) {
        plan.reason = 'row_dates_incoherent';
        return plan;
      }
      plan.relation = 'later_visit';
      // Соседний заезд — непосредственно предыдущий.
      plan.linkEngineId = older[older.length - 1]!.engineId;
      plan.reason = 'visit_not_in_program';
      return plan;
    }
    plan.reason = 'many_visits';
    return plan;
  }

  // ПРИХОДА В СТРОКЕ НЕТ — заезд узнаём по дате отгрузки: она лежит в
  // «окне» того заезда, чей приход последний из тех, что раньше неё.
  if (rowShipmentDate != null && dated.length > 0) {
    const before = dated.filter((c) => c.arrivalDate! <= rowShipmentDate);
    if (before.length === 0) {
      // Отгрузка раньше всех приходов: заезда в программе нет.
      plan.relation = 'earlier_visit';
      plan.linkEngineId = dated[0]!.engineId;
      plan.earlierVisitDate = rowShipmentDate;
      plan.reason = 'visit_not_in_program';
      return plan;
    }
    const owner = before[before.length - 1]!;
    plan.relation = 'same_visit';
    plan.engineId = owner.engineId;
    plan.cardArrivalDate = owner.arrivalDate ?? null;
    return plan;
  }

  // Сравнивать не с чем: прихода нет ни в строке, ни в карточках.
  if (contradiction) {
    // Отгрузка в строке раньше её же прихода — строка противоречит сама себе,
    // и разложить её по заездам нельзя (прихода в карточках тоже нет).
    plan.reason = 'row_dates_incoherent';
    return plan;
  }
  if (candidates.length === 1) {
    plan.relation = 'same_visit';
    plan.engineId = candidates[0]!.engineId;
    return plan;
  }
  plan.reason = 'many_visits';
  return plan;
}

/**
 * Текст причины — для отчёта и для оператора.
 */
export function engineDataImportVisitReasonText(reason: EngineDataImportVisitReason): string {
  switch (reason) {
    case 'visit_not_in_program':
      return 'заезда строки в программе нет';
    case 'many_visits':
      return 'у номера несколько заездов — строка не узнала ни один';
    case 'row_dates_incoherent':
      return 'в строке отгрузка раньше прихода — это смешанные данные двух заездов';
    default:
      return 'заезд не определён';
  }
}

// ── Расхождение «источник → поле карточки» ─────────────────────────────────

/**
 * В чём сомнение.
 *
 * `none` — сомнения нет: поле известно, пустое, тип совпал, двигатель один.
 * Остальные — поводы спросить нейронку, а если она не сняла сомнение —
 * оператора.
 */
export type EngineDataImportDoubt =
  | 'none'
  | 'engine_ambiguous'
  | 'engine_not_found'
  | 'field_taken'
  | 'type_mismatch'
  | 'target_ambiguous'
  | 'target_unknown'
  | 'field_not_auto'
  | 'kind_required'
  | 'kind_unparsed'
  | 'brand_unknown';

/** Допустимые сомнения — клиент и сервер читают один список. */
export const ENGINE_DATA_IMPORT_DOUBTS: readonly EngineDataImportDoubt[] = [
  'none',
  'engine_ambiguous',
  'engine_not_found',
  'field_taken',
  'type_mismatch',
  'target_ambiguous',
  'target_unknown',
  'field_not_auto',
  'kind_required',
  'kind_unparsed',
  'brand_unknown',
];

/** Человеческий текст сомнения — его видит оператор в вопросе. */
export function engineDataImportDoubtText(doubt: EngineDataImportDoubt): string {
  switch (doubt) {
    case 'none':
      return 'сомнения нет';
    case 'engine_ambiguous':
      return 'номер двигателя подходит нескольким карточкам';
    case 'engine_not_found':
      return 'двигателя нет в программе';
    case 'field_taken':
      return 'в карточке уже стоит другое значение';
    case 'type_mismatch':
      return 'тип значения не подходит полю карточки';
    case 'target_ambiguous':
      return 'заголовок столбца подходит нескольким полям карточки';
    case 'target_unknown':
      return 'не удалось понять, какое поле карточки заполнять';
    case 'field_not_auto':
      return 'поле не вносится автоматически — нужно решение человека';
    case 'kind_required':
      return 'для заведения карточки нужен вид двигателя (ГОЗ или гражданский)';
    case 'kind_unparsed':
      return 'значение вида двигателя не разобралось — что это, спросим нейросеть';
    case 'brand_unknown':
      return 'марки двигателя нет в справочнике — выдуманный текст не пишем, спросим нейросеть';
    default:
      return 'сомнение';
  }
}

/**
 * Двигатель-кандидат: id, номер и дата прихода заезда.
 *
 * Дата прихода — то, чем заезды одного номера различаются: у карточек
 * прихода разные, и строка файла относится к одному из них.
 */
export type EngineDataImportEngineCandidate = {
  engineId: string;
  engineNumber: string;
  /** Дата прихода заезда (мс). null — прихода в карточке нет. */
  arrivalDate?: number | null;
};

/**
 * Найденная запись справочника: id и подпись.
 *
 * Для вида двигателя это марка из справочника марок (`directory_engine_brands`):
 * в карточку пишется ССЫЛКА на неё, а не набранный текст (решение владельца
 * 11.12.2026).
 */
export type EngineDataImportReferenceMatch = {
  id: string;
  name: string;
};

/**
 * Сопоставление строки файла с двигателем в программе.
 *
 * `card` — значения строгой карточки (snake-ключи). Заполнен, когда
 * двигатель найден ровно один.
 */
export type EngineDataImportEngineMatch = {
  /** Номер двигателя из файла. */
  engineNumber: string;
  /** Найденные карточки (пусто — двигателя нет). */
  candidates: EngineDataImportEngineCandidate[];
  /** Значения карточки выбранного двигателя (null — карточка не выбрана). */
  card: Record<string, unknown> | null;
  /**
   * Значения ВСЕХ карточек номера — по engineId.
   *
   * Нужны, чтобы видеть заезды: у карточек одного номера разные даты
   * прихода, и строка файла относится к одному из них.
   */
  cards?: Record<string, Record<string, unknown>>;
};

/** Одно расхождение: что из файла и в какое поле карточки. */
export type EngineDataImportGap = {
  /** Устойчивый ключ расхождения — по нему вопрос и запись идут вместе. */
  id: string;
  engineNumber: string;
  /** Карточка, если она выбрана однозначно (иначе null). */
  engineId: string | null;
  /** Кандидаты двигателей (для спорного номера). */
  engineCandidates: EngineDataImportEngineCandidate[];
  /** Источник: файл, лист, строка, столбец. */
  sourceId: string;
  sourceName: string;
  sourcePath: string;
  sheetName: string;
  rowNumber: number;
  columnIndex: number;
  columnHeader: string;
  /** Поле карточки (null — поле не опознано). */
  fieldCode: string | null;
  fieldLabel: string | null;
  fieldKind: EngineDataImportTarget['kind'] | null;
  /** Текущее значение поля карточки (null — пусто). */
  currentValue: string | null;
  /** Значение из файла. */
  newValue: string;
  /** Значение, готовое к записи (дата → мс, число → число). */
  payload: string | number | null;
  /** В чём сомнение. */
  doubt: EngineDataImportDoubt;
  /**
   * Запись справочника, в которую переносится значение (марка двигателя).
   *
   * null — соответствия в справочнике нет: тогда значение молча не пишется,
   * а расхождение уходит на разбор (нейросеть → оператор).
   */
  reference: EngineDataImportReferenceMatch | null;
  /**
   * Карточки двигателя нет — её предлагается завести.
   *
   * Отдельный признак, а не «пустой кандидат»: отсутствие карточки — это
   * предложение завести её, а отсутствие выбора (номер спорный) — это разбор.
   */
  cardMissing: boolean;
  /** Вся строка файла — «вот строка из Экселя» (для вопроса нейросети). */
  rowCells: { header: string; value: string }[];
};

/** Значение поля карточки — строкой (как оператор видит на экране). */
export function engineDataImportCardValueText(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'boolean') return value ? 'да' : 'нет';
  if (typeof value === 'number' && Number.isFinite(value) && value > 1_000_000_000_000) {
    // Дата в карточке лежит миллисекундами — показываем так же, как на экране.
    const d = new Date(value);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    return `${day}.${month}.${d.getFullYear()}`;
  }
  const text = String(value).trim();
  return text ? text : null;
}

/**
 * Значение, готовое к записи в поле карточки.
 *
 * Дата → миллисекунды (как лежит дата в строгой карточке), число → число,
 * текст → текст. Значение, которое не приводится к виду поля, — не значение
 * (`null`): записать его нельзя.
 */
export function engineDataImportPayload(
  target: EngineDataImportTarget | null,
  value: string,
): string | number | null {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (!target) return text;
  if (target.kind === 'date') return parseTransferDate(text);
  if (target.kind === 'number') {
    const num = Number(text.replace(',', '.'));
    return Number.isFinite(num) ? num : null;
  }
  return text;
}

/** Ключ расхождения: источник + двигатель + поле + столбец. */
export function engineDataImportGapId(args: {
  sourceId: string;
  sheetName: string;
  rowNumber: number;
  columnIndex: number;
  engineNumber: string;
  fieldCode: string | null;
}): string {
  return [
    args.sourceId,
    args.sheetName,
    args.rowNumber,
    args.columnIndex,
    normalizeLookupCompact(args.engineNumber),
    args.fieldCode ?? 'no-field',
  ].join('|');
}

/**
 * Поля карточки для записи — с учётом вида двигателя и ссылки на справочник.
 *
 * Единственное место, где собираются поля для записи: и правило, и совет
 * нейросети, и ответ оператора идут через него. Иначе вид двигателя в одном
 * пути стал бы 'military', а в другом — набранным текстом («ГОЗ»).
 *
 * null — записать нечего: значение не приводится к виду поля и ссылки на
 * справочник нет.
 */
export function engineDataImportFieldsFor(args: {
  target: EngineDataImportTarget;
  value: string;
  reference?: EngineDataImportReferenceMatch | null;
}): Record<string, unknown> | null {
  const reference = args.reference ?? null;
  const hasReference = !!(reference && args.target.reference);
  const payload =
    args.target.code === 'engine_kind'
      ? parseEngineKindFromText(args.value)
      : engineDataImportPayload(args.target, args.value);
  if (payload == null && !hasReference) return null;
  const fields: Record<string, unknown> = {};
  if (payload != null) {
    fields[args.target.code] = payload;
    if (args.target.stageFlag) fields[args.target.stageFlag.code] = true;
  }
  if (hasReference && reference) {
    fields[args.target.reference!.idCode] = reference.id;
    fields[args.target.reference!.nameCode] = reference.name;
  }
  return fields;
}

/**
 * Расхождения строки файла с карточкой двигателя.
 *
 * По каждому столбцу строки решается одно: какое поле карточки оно заполняет
 * и в какое значение. Столбец с номером двигателя — не расхождение: это
 * ключ сопоставления, а не данные.
 */
export function buildEngineDataImportGaps(args: {
  row: EngineDataImportRow;
  match: EngineDataImportEngineMatch;
  sourcePath: string;
  /**
   * Карточка ЗАЕЗДА строки (когда заезд опознан по датам).
   *
   * Без неё карточка угадывается по числу кандидатов, а у номера с
   * повторными заездами кандидатов несколько — и строка ушла бы оператору,
   * хотя её заезд известен точно.
   */
  engineId?: string | null;
  /**
   * Поиск записи справочника по значению из файла (марка двигателя).
   *
   * null — соответствия нет: тогда значение молча не пишется, а расхождение
   * уходит на разбор (сначала нейросеть, потом оператор).
   */
  resolveReference?: (target: EngineDataImportTarget, text: string) => EngineDataImportReferenceMatch | null;
}): EngineDataImportGap[] {
  const out: EngineDataImportGap[] = [];
  const card = args.match?.card ?? null;
  // Явный `null` — «карточки заезда нет» (заезд не опознан); отсутствие —
//  карточка угадывается по числу кандидатов.
  const engineId =
    args.engineId !== undefined
      ? args.engineId
      : args.match?.candidates?.length === 1
        ? args.match.candidates[0]!.engineId
        : null;
  // Карточки нет — её предлагается завести (не «двигателя нет, писать некуда»).
  const cardMissing = (args.match?.candidates?.length ?? 0) === 0;
  const rowCells = args.row.cells
    .filter((cell) => cell.value)
    .map((cell) => ({ header: cell.header, value: cell.value }));

  for (const cell of args.row.cells) {
    if (cell.columnIndex === args.row.engineColumnIndex) continue;
    if (!cell.value) continue;

    // Поле карточки — по заголовку столбца.
    const codes = engineDataImportTargetCodes(cell.header);
    const known = codes.map((code) => engineDataImportTarget(code)).filter((t): t is EngineDataImportTarget => !!t);
    const target = known.length === 1 ? known[0]! : null;

    const currentValue = target && card ? engineDataImportCardValueText(card[target.code]) : null;

    // Вид двигателя: значение из файла приводится к 'military'/'civil' правилом
    // `parseEngineKindFromText`. Не разобралось — это сомнение, а не вид.
    const kindParsed = target?.code === 'engine_kind' ? parseEngineKindFromText(cell.value) : null;

    // Ссылка на справочник: вид двигателя из файла — это марка, и в карточке
    // она должна лежать ссылкой на запись справочника марок (решение владельца
    // 11.12.2026). Нет соответствия — выдуманный текст молча не пишем.
    const reference =
      target && target.reference ? (args.resolveReference?.(target, cell.value) ?? null) : null;

    let doubt: EngineDataImportDoubt = 'none';
    let payload: string | number | null = null;

    if (target?.code === 'engine_kind') {
      payload = kindParsed;
      // Значение даже не похоже на вид — это сомнение нейросети.
      if (!kindParsed) doubt = 'kind_unparsed';
      // Вид разобрался, а марки в справочнике нет: выдуманный текст молча не
      // пишем (решение владельца 11.12.2026) — уходит на разбор.
      else if (!reference) doubt = 'brand_unknown';
      // Вид в карточке уже стоит и другой — это сомнение, а не запись.
      else if (currentValue != null && currentValue !== kindParsed) doubt = 'field_taken';
    } else {
      const valueKind = classifyTransferValue(cell.value);
      const typeMismatch = !!target && valueKind !== target.kind;
      if (known.length === 0) doubt = 'target_unknown';
      else if (known.length > 1) doubt = 'target_ambiguous';
      else if (target && !target.auto) doubt = 'field_not_auto';
      else if (typeMismatch) doubt = 'type_mismatch';
      else if (currentValue != null) doubt = 'field_taken';
      else if (!engineId && !cardMissing) doubt = 'engine_ambiguous';
      // Значение, готовое к записи: дата → мс, число → число, текст → текст.
      // Если тип значения не подходит полю — записать нечего (payload = null),
      // и это сомнение, а не запись.
      payload = typeMismatch ? null : engineDataImportPayload(target, cell.value);
    }

    out.push({
      id: engineDataImportGapId({
        sourceId: args.row.sourceId,
        sheetName: args.row.sheetName,
        rowNumber: args.row.rowNumber,
        columnIndex: cell.columnIndex,
        engineNumber: args.row.engineNumber,
        fieldCode: target?.code ?? null,
      }),
      engineNumber: args.row.engineNumber,
      engineId,
      engineCandidates: args.match?.candidates ?? [],
      sourceId: args.row.sourceId,
      sourceName: args.row.sourceName,
      sourcePath: args.sourcePath,
      sheetName: args.row.sheetName,
      rowNumber: args.row.rowNumber,
      columnIndex: cell.columnIndex,
      columnHeader: cell.header,
      fieldCode: target?.code ?? null,
      fieldLabel: target?.label ?? null,
      fieldKind: target?.kind ?? null,
      currentValue,
      newValue: cell.value,
      payload,
      doubt,
      reference,
      cardMissing,
      rowCells,
    });
  }
  return out;
}

/**
 * Кто решает расхождение.
 *
 * `auto` — сомнения нет: пишем сами.
 * `ai` — сомнение есть: сначала спрашиваем нейросеть.
 * `operator` — решает человек (вид двигателя для заведения карточки; движок не
 * найден — писать некуда).
 */
export function decideEngineDataImportGap(gap: EngineDataImportGap): 'auto' | 'ai' | 'operator' {
  if (gap.doubt === 'engine_not_found') return 'operator';
  if (gap.doubt === 'kind_required') return 'operator';
  if (gap.doubt === 'none') return 'auto';
  return 'ai';
}

// ── Совет нейросети ─────────────────────────────────────────────────────────

/** Что нейросеть может ответить. */
export type EngineDataImportAdviceDisposition = 'write' | 'skip' | 'review';

/**
 * Совет нейросети по сомнительному расхождению.
 *
 * Нейросеть — СОВЕТЧИК, а не судья: ответ проверяется. `fieldCode` обязан
 * быть одним из известных полей карточки, `targetEngineId` — одним из
 * кандидатов. Всё, чего модель выдумала, — не решение (тот же класс, что у
 * совета по автосбору фотографий).
 *
 * Ответ на три вопроса владельца (09.12.2026): ЧТО это может быть
 * (`whatItIs`), в КАКОЕ поле карточки положить (`fieldCode`) и ВНОСИТЬ ли его
 * вовсе (`shouldEnter`).
 */
export type EngineDataImportAdvice = {
  disposition: EngineDataImportAdviceDisposition;
  /** Что это, по мнению нейросети (видно оператору). */
  whatItIs: string | null;
  /** Подтверждённое поле карточки (только из известных). */
  fieldCode: string | null;
  /** Вносить ли это значение в программу (null — вопрос к человеку). */
  shouldEnter: boolean | null;
  /** Выбранный двигатель (только из кандидатов). */
  targetEngineId: string | null;
  /** Почему так — видно оператору. */
  reason: string;
  /** Уверенность совета: 0..1. */
  confidence: number;
  /** Кто дал совет. */
  source: 'ai' | 'human' | 'rule';
  /** Когда спросили (мс). */
  askedAt: number;
};

/** Вопрос нейросети: строка из файла + карточка двигателя. */
export type EngineDataImportAiRequest = {
  engineNumber: string;
  /** Кандидаты двигателей (если номер спорный). */
  engineCandidates: EngineDataImportEngineCandidate[];
  /** Заголовок столбца и значение из файла. */
  columnHeader: string;
  newValue: string;
  /**
   * ВСЯ строка файла — «вот строка из Экселя» (вопрос владельца 09.12.2026:
   * «вот строка из Экселя и вот карточка двигателя — какое поле заполнить?»).
   * Без всей строки нейросеть видит только одно значение и гадает.
   */
  rowCells: { header: string; value: string }[];
  /** Текущее значение поля карточки (если поле опознано). */
  currentValue: string | null;
  /** В чём сомнение. */
  doubt: EngineDataImportDoubt;
  /** Откуда данные: файл, лист, строка. */
  sourceName: string;
  sheetName: string;
  rowNumber: number;
  /** Поля карточки, которые можно заполнить (код, подпись, вид). */
  knownFields: { code: string; label: string; kind: string }[];
  /** Карточки двигателя нет — её предлагается завести. */
  cardMissing: boolean;
};

/** Поля карточки для вопроса нейросети — кратко. */
export function engineDataImportKnownFields(): { code: string; label: string; kind: string }[] {
  return ENGINE_DATA_IMPORT_TARGETS.map((target) => ({
    code: target.code,
    label: target.label,
    kind: target.kind,
  }));
}

// ── Журнал и отчёт ──────────────────────────────────────────────────────────

/** Причина, по которой расхождение НЕ записано. */
export type EngineDataImportSkipReason =
  | 'engine_not_found'
  | 'kind_required'
  | 'ai_skipped'
  | 'write_failed'
  | 'over_limit'
  /**
   * Данные строки относятся к ДРУГОМУ заезду (дата раньше прихода карточки).
   *
   * Отдельная причина, а не «запись не удалась»: строка разобрана и понята —
   * просто в эту карточку её писать нельзя.
   */
  | 'visit_mismatch';

/** Пропущенное расхождение — видно в журнале и в отчёте. */
export type EngineDataImportSkip = {
  engineNumber: string;
  sourceName: string;
  sheetName: string;
  rowNumber: number;
  columnHeader: string;
  newValue: string;
  reason: EngineDataImportSkipReason;
  detail: string;
};

/** Что и как записали. */
export type EngineDataImportApplied = {
  engineId: string;
  engineNumber: string;
  fieldCode: string;
  fieldLabel: string;
  value: string;
  sourceName: string;
  sheetName: string;
  rowNumber: number;
  /** Чем решено: правилом, нейросетью или оператором. */
  decidedBy: 'rule' | 'ai' | 'operator';
};

/** Вопрос оператору: показать источник и цель. */
export type EngineDataImportQuestion = {
  id: string;
  gapId: string;
  engineId: string | null;
  engineNumber: string;
  /** Источник: файл, путь, лист, строка, столбец. */
  sourceName: string;
  sourcePath: string;
  sheetName: string;
  rowNumber: number;
  columnHeader: string;
  /** Значение из файла. */
  newValue: string;
  /** Цель: поле карточки и его текущее значение. */
  fieldCode: string | null;
  fieldLabel: string | null;
  currentValue: string | null;
  /** В чём сомнение. */
  doubt: EngineDataImportDoubt;
  doubtText: string;
  /** Что ответила нейросеть (null — не спрашивали или не ответила). */
  aiAdvice: EngineDataImportAdvice | null;
  /** Варианты действия для оператора. */
  options: EngineDataImportQuestionOption[];
  createdAt: number;
  /**
   * Карточки двигателя нет — вопрос о её заведении.
   *
   * Отдельный вид вопроса, а не обычное «записать поле»: оператору показывают
   * строку из файла, номер двигателя и перечень полей, которые поедут в новую
   * карточку, и предлагают выбрать вид двигателя (без вида карточку завести
   * нельзя — гейт владельца).
   */
  createCard: boolean;
  /** Вид двигателя для заведения (из файла или выбранный оператором). */
  kind: ContractKind | null;
  /** Поля, которые запишутся вместе с заведением карточки. */
  plannedFields: { code: string; label: string; value: string }[];
  /**
   * Связь заездов: карточка соседнего заезда того же номера.
   *
   * Заводится карточка ЗАЕЗДА (двигатель вернулся на завод, а заезда этого
   * цикла в программе нет). Соседняя карточка — уже заведённый заезд того же
   * номера: с ней новая карточка связывается ссылкой «прежний заезд», а
   * «повторным заездом» помечается та из двух, что наступила позже.
   */
  visitLink?: EngineDataImportVisitLink | null;
};

/**
 * Связь заездов при заведении карточки.
 *
 * `newCardIsEarlier` — новая карточка ПРОШЛЫЙ заезд: тогда «повторным»
 * помечается соседняя карточка (она наступила позже). Иначе новая карточка —
 * будущий заезд, и «повторным» помечается она сама, а соседняя остаётся
 * прежним заездом.
 */
export type EngineDataImportVisitLink = {
  /** Карточка соседнего заезда того же номера. */
  otherEngineId: string;
  /** Новая карточка — прошлый заезд. */
  newCardIsEarlier: boolean;
};

/** Вариант действия оператора. */
export type EngineDataImportQuestionOption = {
  id: 'write' | 'skip';
  label: string;
};

/** Варианты, которые оператору предлагают по вопросу. */
export function engineDataImportQuestionOptions(): EngineDataImportQuestionOption[] {
  return [
    { id: 'write', label: 'Записать в карточку' },
    { id: 'skip', label: 'Не записывать' },
  ];
}

/**
 * Варианты вида двигателя для вопроса о заведении карточки.
 *
 * Ровно два — как в карточке двигателя («ГОЗ» / «Гражданский»). Вид выбирает
 * человек: это юридический признак, и выдумывать его нельзя.
 */
export function engineDataImportKindChoices(): { id: ContractKind; label: string }[] {
  return [
    { id: 'military', label: 'ГОЗ' },
    { id: 'civil', label: 'Гражданский' },
  ];
}

/** Отчёт о проходе умного переноса. */
export type EngineDataImportReport = {
  startedAt: number;
  finishedAt: number;
  /** Сколько источников прочитано. */
  sourcesScanned: number;
  /** Сколько строк разобрано. */
  rowsParsed: number;
  /** Сколько строк без номера двигателя (в отчёт, не в вопросы). */
  rowsWithoutEngine: number;
  /** Сколько двигателей сопоставлено с карточками. */
  enginesMatched: number;
  /** Сколько расхождений найдено. */
  gapsFound: number;
  /** Сколько полей записано. */
  applied: number;
  /** Сколько карточек двигателей заведено (двигателя не было в программе). */
  cardsCreated: number;
  /** Сколько раз спрашивали нейросеть. */
  aiConsulted: number;
  /**
   * Сколько расхождений уже было перенесено в прошлом проходе.
   *
   * Их модуль не переносит заново и не спрашивает про них ни модель, ни
   * оператора (память переноса).
   */
  alreadyDone: number;
  /** Что записали. */
  appliedList: EngineDataImportApplied[];
  /** Какие карточки завели. */
  createdList: EngineDataImportCreated[];
  /** Вопросы, которые ждут оператора. */
  questions: EngineDataImportQuestion[];
  /** Пропущено — с какой причиной. */
  skipped: EngineDataImportSkip[];
  /** Паузы и возобновления из-за работы оператора. */
  pauses: EnginePhotoCollectPauseEvent[];
  /** Замечания к проходу. */
  notes: string[];
};

/**
 * Заведённая карточка двигателя.
 *
 * Вид двигателя — обязательное условие заведения (гейт владельца, промты
 * КАРМАНА #36 + #37), поэтому в записи всегда есть.
 */
export type EngineDataImportCreated = {
  engineId: string;
  engineNumber: string;
  /** Вид двигателя: из файла или выбранный оператором. */
  kind: ContractKind;
  /** Какие поля записаны в новую карточку. */
  fields: { code: string; label: string; value: string }[];
  /** Чем решено: правилом (вид из файла) или оператором (вид выбрал человек). */
  decidedBy: 'rule' | 'operator';
  sourceName: string;
  sheetName: string;
  rowNumber: number;
};

// ── Индикация оператору: снимок по ходу прохода ─────────────────────────────

/**
 * Снимок того, что модуль УЖЕ СДЕЛАЛ, — для индикации оператору.
 *
 * ВСЕ числа здесь — факты прохода, а не оценки: они снимаются с того же отчёта
 * (`EngineDataImportReport`), который пишется в журнал и на диск. Снимок
 * существует, чтобы оператор ВИДЕЛ ход работы, а не только её итог.
 *
 * Последний обработанный двигатель — тот, в который что-то записали: именно
 * его оператор может «сходить и посмотреть глазами». Подписи добавленных полей
 * берутся из `appliedList` — того же списка, что и в отчёте.
 */
export type EngineDataImportProgress = {
  /** Идёт ли проход сейчас. */
  running: boolean;
  /** Сколько источников (книг) прочитано. */
  sourcesScanned: number;
  /** Сколько строк разобрано. */
  rowsParsed: number;
  /** Сколько двигателей найдено (сопоставлено с карточками). */
  enginesFound: number;
  /** Сколько карточек заведено (двигателя не было в программе). */
  cardsCreated: number;
  /** Сколько записей (полей) добавлено. */
  recordsAdded: number;
  /** Сколько расхождений найдено (включая те, что ждут оператора). */
  gapsFound: number;
  /** Сколько раз спрашивали нейросеть. */
  aiConsulted: number;
  /**
   * Последний двигатель, в который записали, и что именно в него добавили.
   *
   * `null` — пока никто ничего не записал (заведение карточки без полей
   * сюда не попадает: смотреть нечего).
   */
  lastEngine: EngineDataImportProgressLastEngine | null;
};

/** Последний двигатель с записью и перечень добавленных полей. */
export type EngineDataImportProgressLastEngine = {
  /** Номер двигателя. */
  engineNumber: string;
  /** Подписи добавленных полей — как их видит оператор. */
  fields: string[];
};

/** Пустой снимок — прохода ещё не было. */
export function emptyEngineDataImportProgress(): EngineDataImportProgress {
  return {
    running: false,
    sourcesScanned: 0,
    rowsParsed: 0,
    enginesFound: 0,
    cardsCreated: 0,
    recordsAdded: 0,
    gapsFound: 0,
    aiConsulted: 0,
    lastEngine: null,
  };
}

/**
 * Снимок прогресса по счётчикам отчёта.
 *
 * Единственный источник чисел — сам отчёт: индикация не заводит своих
 * счётчиков, которые могли бы разойтись с журналом.
 */
export function engineDataImportProgressFromReport(
  report: EngineDataImportReport,
  running = false,
): EngineDataImportProgress {
  return {
    running,
    sourcesScanned: report.sourcesScanned,
    rowsParsed: report.rowsParsed,
    // Двигателей модуль взял в работу: нашлась карточка (enginesMatched) или
    // карточка заведена (cardsCreated). Иначе в строке было бы «найдено 0»
    // при двух заведённых двигателях — оператор бы прочитал это как «ничего не
    // нашлось», хотя модуль вполне нашёл.
    enginesFound: report.enginesMatched + report.cardsCreated,
    cardsCreated: report.cardsCreated,
    recordsAdded: report.applied,
    gapsFound: report.gapsFound,
    aiConsulted: report.aiConsulted,
    lastEngine: engineDataImportLastEngine(report),
  };
}

/**
 * Последний двигатель, в который записали, и что в него добавили.
 *
 * Берётся из `appliedList` — списка применённых записей. Если в один двигатель
 * записали несколько полей, показываются все: оператор видит карточку целиком.
 * Двигатель без записи сюда не попадает: «сходить посмотреть» без записи
 * бессмысленно.
 */
export function engineDataImportLastEngine(
  report: EngineDataImportReport,
): EngineDataImportProgressLastEngine | null {
  const last = report.appliedList[report.appliedList.length - 1];
  if (!last) return null;
  const fields: string[] = [];
  for (const item of report.appliedList) {
    if (item.engineNumber !== last.engineNumber) continue;
    const label = item.fieldLabel || item.fieldCode;
    if (label && !fields.includes(label)) fields.push(label);
  }
  return { engineNumber: last.engineNumber, fields };
}

/**
 * Первая строка индикации: количественная сводка по фактам прохода.
 *
 * Компактно и числами: оператор должен за секунду понять, что модуль жив и
 * сколько он сделал. Подача — в родительном падеже (подпись строки ставит
 * вызывающий код).
 */
export function formatEngineDataImportStats(progress: EngineDataImportProgress): string {
  const read = `Прочитано ${progress.sourcesScanned} ${plural(progress.sourcesScanned, 'файл', 'файла', 'файлов')}, ${progress.rowsParsed} ${plural(progress.rowsParsed, 'строка', 'строки', 'строк')}`;
  const parts = [
    read,
    `найдено ${progress.enginesFound} ${plural(progress.enginesFound, 'двигатель', 'двигателя', 'двигателей')}`,
    `создано ${progress.cardsCreated} ${plural(progress.cardsCreated, 'карточка', 'карточки', 'карточек')}`,
    `добавлено ${progress.recordsAdded} ${plural(progress.recordsAdded, 'запись', 'записи', 'записей')}`,
  ];
  // Расхождения и советы нейросети — только когда они есть: строка должна
  // оставаться компактной, а не превращаться в пересказ отчёта.
  if (progress.gapsFound > 0) {
    parts.push(`расхождений ${progress.gapsFound} ${plural(progress.gapsFound, 'найдено', 'найдено', 'найдено')}`);
  }
  if (progress.aiConsulted > 0) {
    parts.push(`нейросеть спрошена ${progress.aiConsulted} ${plural(progress.aiConsulted, 'раз', 'раза', 'раз')}`);
  }
  return parts.join(' · ');
}

/**
 * Вторая строка индикации: последний обработанный двигатель и что в него
 * добавили.
 *
 * Пустая строка — записей ещё не было: показывать «последнего двигателя» без
 * записи незачем (смотреть нечего).
 */
export function formatEngineDataImportLastEngine(progress: EngineDataImportProgress): string {
  const last = progress.lastEngine;
  if (!last) return '';
  const added = last.fields.map((label) => `«${label}»`).join(', ');
  return added
    ? `Последний: ${last.engineNumber} — добавил ${added}`
    : `Последний: ${last.engineNumber}`;
}

/** Русское склонение по числу: 1 файл / 2 файла / 5 файлов. */
function plural(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(count) % 100;
  const tail = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (tail > 1 && tail < 5) return few;
  if (tail === 1) return one;
  return many;
}

/** Пустой отчёт — форма отчёта одна и не меняется от прохода к проходу. */
export function emptyEngineDataImportReport(nowMs = Date.now()): EngineDataImportReport {
  return {
    startedAt: nowMs,
    finishedAt: nowMs,
    sourcesScanned: 0,
    rowsParsed: 0,
    rowsWithoutEngine: 0,
    enginesMatched: 0,
    gapsFound: 0,
    applied: 0,
    cardsCreated: 0,
    aiConsulted: 0,
    alreadyDone: 0,
    appliedList: [],
    createdList: [],
    questions: [],
    skipped: [],
    pauses: [],
    notes: [],
  };
}

// ── Память переноса ─────────────────────────────────────────────────────────

/**
 * Что модуль уже сделал по конкретному расхождению.
 *
 * Память переживает проход: лежит на диске рядом с отчётами (машинно-локальная
 * папка программы) и перечитывается при следующем проходе. Без неё каждый
 * проход заново спрашивал модель и оператора про одни и те же строки — а
 * оператор не отличал «новое» от «уже перенесённого» (аудит 10.12.2026).
 */
export type EngineDataImportMemoryEntry = {
  /** Значение из файла, которое уже разбирали: файл изменился — разбираем заново. */
  newValue: string;
  /** Что сделали: записали, спросили или отказались. */
  status: 'applied' | 'asked' | 'skipped';
  /** Что записали в карточку (текстом, как его видит оператор). */
  writtenValue: string | null;
  /** Карточка, в которую записали. */
  engineId: string | null;
  /** Чем решено: правилом, нейросетью или оператором. */
  decidedBy: 'rule' | 'ai' | 'operator' | null;
  /** Когда (мс). */
  at: number;
};

/** Память переноса: ключ расхождения → что с ним сделали. */
export type EngineDataImportMemory = {
  version: 1;
  entries: Record<string, EngineDataImportMemoryEntry>;
};

/** Пустая память переноса. */
export function emptyEngineDataImportMemory(): EngineDataImportMemory {
  return { version: 1, entries: {} };
}

/**
 * Запись памяти по расхождению — если значение в файле с тех пор не менялось.
 *
 * null — этого расхождения в памяти нет (или книгу поправили) ⇒ разбираем
 * заново: перенос новых данных из того же файла память блокировать не должна.
 */
export function engineDataImportMemoryEntry(
  memory: EngineDataImportMemory | null | undefined,
  gap: EngineDataImportGap,
): EngineDataImportMemoryEntry | null {
  const entry = memory?.entries?.[gap.id];
  if (!entry) return null;
  if (entry.newValue !== gap.newValue) return null;
  return entry;
}

/**
 * Уже сделано — повторно не спрашиваем и не переписываем.
 *
 * `applied` — записали: повторять нечего, пока в карточке лежит то же
 * значение (карточку правили руками — тогда разберём заново).
 * `asked` / `skipped` — вопрос уже задан или снят: второй раз не спрашиваем.
 */
export function engineDataImportMemoryDone(args: {
  entry: EngineDataImportMemoryEntry | null;
  currentValue: string | null;
}): boolean {
  const entry = args.entry;
  if (!entry) return false;
  if (entry.status === 'asked' || entry.status === 'skipped') return true;
  if (entry.status !== 'applied') return false;
  return entry.writtenValue == null || entry.writtenValue === args.currentValue;
}

/** Запомнить, что сделали с расхождением. */
export function engineDataImportMemoryRemember(args: {
  memory: EngineDataImportMemory;
  gapId: string;
  newValue: string;
  status: EngineDataImportMemoryEntry['status'];
  writtenValue?: string | null;
  engineId?: string | null;
  decidedBy?: EngineDataImportMemoryEntry['decidedBy'];
  now: number;
}): EngineDataImportMemory {
  const entries = { ...args.memory.entries };
  entries[args.gapId] = {
    newValue: args.newValue,
    status: args.status,
    writtenValue: args.writtenValue ?? null,
    engineId: args.engineId ?? null,
    decidedBy: args.decidedBy ?? null,
    at: args.now,
  };
  return { version: 1, entries };
}

/** Сколько записей в памяти держим (лишнее — вычищаем). */
export const ENGINE_DATA_IMPORT_MEMORY_LIMIT = 5000;

/** Обрезать память: самые старые записи уходят. */
export function engineDataImportMemoryTrim(memory: EngineDataImportMemory): EngineDataImportMemory {
  const ids = Object.keys(memory.entries);
  if (ids.length <= ENGINE_DATA_IMPORT_MEMORY_LIMIT) return memory;
  const sorted = ids.sort((a, b) => (memory.entries[a]?.at ?? 0) - (memory.entries[b]?.at ?? 0));
  const keep = new Set(sorted.slice(sorted.length - ENGINE_DATA_IMPORT_MEMORY_LIMIT));
  const entries: Record<string, EngineDataImportMemoryEntry> = {};
  for (const id of ids) if (keep.has(id)) entries[id] = memory.entries[id]!;
  return { version: 1, entries };
}

// ── Расписание и пауза ─────────────────────────────────────────────────────

/** Порог простоя оператора по умолчанию — как у автосбора фото (5 минут). */
export const ENGINE_DATA_IMPORT_IDLE_MINUTES_DEFAULT = 5;

/**
 * Интервал обхода источников по умолчанию — как у автосбора фото (6 часов).
 *
 * Настраивается без кода: env `MATRICA_ENGINE_DATA_IMPORT_INTERVAL_MINUTES` →
 * машинная настройка `engineDataImport.intervalMinutes` → умолчание.
 */
export const ENGINE_DATA_IMPORT_INTERVAL_MINUTES_DEFAULT = 6 * 60;

/** Ниже минуты обход бессмыслен: файл не успевает обновиться. */
export const ENGINE_DATA_IMPORT_INTERVAL_MINUTES_MIN = 1;

/** Выше суток — перенос перестаёт быть «периодическим». */
export const ENGINE_DATA_IMPORT_INTERVAL_MINUTES_MAX = 24 * 60;

/**
 * Интервал обхода: переменная окружения → настройка машины → умолчание.
 *
 * Задаётся в МИНУТАХ (так владельцу понятнее).
 */
export function resolveEngineDataImportIntervalMs(args: {
  envValue?: string | null;
  settingsValue?: number | null | undefined;
  defaultMs?: number;
}): { intervalMs: number; source: 'env' | 'settings' | 'default' } {
  const env = String(args.envValue ?? '').trim();
  if (env) {
    const minutes = Number(env);
    if (Number.isFinite(minutes) && minutes > 0) {
      return {
        intervalMs: clampEngineDataImportIntervalMs(minutes * 60_000),
        source: 'env',
      };
    }
  }
  const settings = Number(args.settingsValue);
  if (Number.isFinite(settings) && settings > 0) {
    return {
      intervalMs: clampEngineDataImportIntervalMs(settings * 60_000),
      source: 'settings',
    };
  }
  return {
    intervalMs: clampEngineDataImportIntervalMs(
      args.defaultMs ?? ENGINE_DATA_IMPORT_INTERVAL_MINUTES_DEFAULT * 60_000,
    ),
    source: 'default',
  };
}

/** Привести интервал к разумным границам. */
export function clampEngineDataImportIntervalMs(ms: number): number {
  if (!Number.isFinite(ms)) return ENGINE_DATA_IMPORT_INTERVAL_MINUTES_DEFAULT * 60_000;
  return Math.min(
    ENGINE_DATA_IMPORT_INTERVAL_MINUTES_MAX * 60_000,
    Math.max(ENGINE_DATA_IMPORT_INTERVAL_MINUTES_MIN * 60_000, Math.round(ms)),
  );
}

/** Потолок вопросов оператору за один проход (развилка — за владельцем). */
export const ENGINE_DATA_IMPORT_MAX_QUESTIONS = 50;

/** Потолок строк, разобранных за один проход (страховка от тяжёлой книги). */
export const ENGINE_DATA_IMPORT_MAX_ROWS = 5000;

/**
 * Активность оператора — тот же порт, что у автосбора фото.
 *
 * Пока оператор в программе работает, перенос встаёт: в фон он не лезет.
 */
export type EngineDataImportActivity = EnginePhotoOperatorActivity;

/** Поля переноса из ручного модуля — ради единого списка в UI. */
export function engineDataImportManualTargets(): readonly EngineCardTransferTarget[] {
  return ENGINE_CARD_TRANSFER_TARGETS;
}
