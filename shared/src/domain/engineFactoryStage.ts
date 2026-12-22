import type { EngineListItem } from '../ipc/types.js';
import type { StatusCode } from './contract.js';
import { timestampMs } from './dateTime.js';
import { currentPassStageEntries } from './engineCurrentPass.js';
import {
  DEFAULT_REPAIR_STAGE_TEMPLATES,
  compareStageRecency,
  isServiceStageCode,
  repairStageRank,
  type RepairStageTemplate,
} from './repairStages.js';

/**
 * «Где двигатель на заводе» — этап ремонта по данным карточки и строк этапов работ (владелец
 * 15.09.2026, вечер): отчёт по двигателям, которые числятся пришедшими и ещё не
 * отправленными, разбитый по группам движения.
 *
 * Правило одно: **побеждает самый поздний признак**, а не дата. Дата этапа — из строки списка
 * (`statusDates` для стадий карточки, `defectDate`, дата этапа работ, приход). Утиль — отдельная группа
 * выше всех; дальше от позднего к раннему: Отремонтирован → последний этап по виду
 * работ (обкатка / сборка / вал / укладка — порядок из справочника видов) → Дефектовка
 * сделана → Комплектовка сделана → Ремонт начат → Пришёл, ремонт не начат.
 *
 * Виды работ — динамический справочник: их ранги строятся по `sortOrder` вида, новый вид
 * появится в отчёте сам. Этап работ неизвестного (архивного) вида получает базовый ранг
 * этапов работ и подпись из самой строки.
 */
export type EngineFactoryStage = {
  /** Ключ группы: `scrap` / `repaired` / `sheet:<code>` / `defect_act` / `completeness_act` / `repair_started` / `arrived`. */
  key: string;
  label: string;
  /** Чем больше — тем позже этап; по нему и сортируются группы. */
  rank: number;
  /** Дата этапа, когда она есть у строки списка (приход, дефектовка, этап работ). */
  at: number | null;
  /**
   * Номер прохода этапа (B4): 1 — первый, ≥2 — повторный заход. Повтор НЕ уводит
   * двигатель из группы своего этапа (решение владельца 13.10.2026 — раньше
   * повторы уходили в отдельную строку «Возвраты» и этапный отбор их терял):
   * отбор «Обкатка» показывает все обкатки, а счётчик повторов — отдельная
   * ступень «Повторный заход». Отсутствие у старых строк = первый проход.
   */
  repeatPass: number;
};

export type EngineFactoryStageTypeRef = { code: string; name: string; sortOrder?: number };

export const ENGINE_FACTORY_STAGE_RANK = {
  arrived: 0,
  repairStarted: 1,
  completenessAct: 2,
  defectAct: 3,
  /** База для этапов работ: `10 + индекс вида по sortOrder`. */
  sheetBase: 10,
  /** База для строк единого списка: `50 + индекс этапа по шаблону`. Выше узлов — строка ведётся оператором сейчас. */
  stageBase: 50,
  repaired: 100,
  scrap: 1000,
} as const;

export const ENGINE_FACTORY_STAGE_LABELS = {
  arrived: 'Пришёл, ремонт не начат',
  repairStarted: 'Ремонт начат',
  completenessAct: 'Комплектовка сделана',
  defectAct: 'Дефектовка сделана',
  repaired: 'Отремонтирован',
  scrap: 'Утиль',
} as const;

function norm(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

/**
 * Этапы заезда: приёмка двигателя на завод — обычная и по рекламации.
 *
 * Это граница «текущего заезда» (то же правило, что в `engineCurrentPass.ts`).
 */
const ARRIVAL_STAGE_CODES = new Set(['arrival', 'arrival_reclamation']);
/** Этапы уезда: отгрузка заказчику и приёмка заказчиком. */
const SHIPPING_STAGE_CODES = new Set(['shipped', 'shipped_reclamation', 'accepted']);

/**
 * На заводе — **по истории этапов**, а не по текущему статусу карточки
 * (заказ владельца 09.12.2026, голосовой).
 *
 * Правило владельца: «двигатель считается находящимся на заводе, если у него есть
 * дата заезда на завод, НЕТ дата отгрузки, и он находится на промежуточном этапе
 * истории (например, „на ремонте“). Приезжает — тоже на заводе (этап заезда считается
 * нахождением на заводе). Отгрузка — значит, его уже нет на заводе».
 *
 * **Что было не так.** Старое правило смотрело только на даты карточки: «дата прихода
 * есть И даты отгрузки нет». Из этого следовали две ошибки счётчика «На заводе»:
 *
 *   • двигатель, который **никогда не приезжал** (завели карточку, записали
 *     ремонт, но прихода не было), считался «на заводе» — прихода-то не было;
 *   • двигатель, который **уже отгрузили** (в истории есть этап отгрузки, а дата
 *     отгрузки в карточке не проставлена), тоже считался «на заводе».
 *
 * **Как считаем теперь.** Два факта: ЗАЕЗД и УЕЗД.
 *
 *   • заезд — дата прихода карточки **или** этап приёмки (`arrival`,
 *     `arrival_reclamation`) в текущем заезде;
 *   • уезд — дата отгрузки карточки (включая дату отгрузки по рекламации) **или**
 *     этап отгрузки (`shipped`, `shipped_reclamation`, `accepted`) в текущем заезде.
 *
 * На заводе ⇔ заезд был, и после него уезда не было. Сравнение дат важно: двигатель,
 * который уехал и **вернулся по рекламации**, на заводе (уезд был ДО нового заезда) —
 * ровно так, как его и видит оператор.
 *
 * Сравнение — по КАЛЕНДАРНОМУ ДНЮ (Москва) и рангу этапа, как везде в проекте
 * (`compareStageRecency`), а не по миллисекундам: даты прихода и отгрузки обычно
 * дневной гранулярности, и в один день они обе указывают на полночь. Тогда «уезд»
 * и «заезд» равны по времени, но отгрузка — старший этап, и двигатель уже НЕ на
 * заводе (заказ владельца 22.12.2026: двигатель с одинаковой датой прихода и
 * отгрузки не должен оставаться в отборе «На заводе»).
 *
 * Этапы берутся **текущего заезда** (`currentPassStageEntries`): прошлый заезд и
 * сброшенные шагом назад этапы не действуют — это то же «сейчас», что и в режиме
 * «Сейчас на заводе».
 *
 * Данных об истории может не быть (строка без этапов) — тогда работают даты карточки,
 * как и раньше.
 */
export function isEngineAtPlant(
  e: Pick<EngineListItem, 'arrivalDate' | 'shippingDate'> &
    Partial<Pick<EngineListItem, 'stageEntries' | 'reclamationShippedDate'>>,
): boolean {
  // Маркеры заезда и уезда. Дата карточки получает код своего этапа — иначе в один
  // день она не могла бы сравниться с этапом истории по рангу.
  type VisitMarker = { code: string; at: number };
  const arrivals: VisitMarker[] = [];
  const departures: VisitMarker[] = [];
  const arrivalAt = timestampMs(e.arrivalDate);
  if (arrivalAt != null) arrivals.push({ code: 'arrival', at: arrivalAt });
  const shippedAt = timestampMs(e.shippingDate);
  if (shippedAt != null) departures.push({ code: 'shipped', at: shippedAt });
  // Отгрузка по рекламации — тоже уезд (в основном цикле такой даты на карточке нет).
  const reclamationShipped = timestampMs(e.reclamationShippedDate);
  if (reclamationShipped != null) {
    departures.push({ code: 'shipped_reclamation', at: reclamationShipped });
  }
  for (const entry of currentPassStageEntries(e.stageEntries ?? [])) {
    const code = norm(entry?.code);
    const at = Number(entry?.at ?? 0);
    if (!code || !Number.isFinite(at) || at <= 0) continue;
    if (ARRIVAL_STAGE_CODES.has(code)) {
      arrivals.push({ code, at });
    } else if (SHIPPING_STAGE_CODES.has(code)) {
      departures.push({ code, at });
    }
  }
  // Заезда не было — на заводе его нет.
  if (arrivals.length === 0) return false;
  if (departures.length === 0) return true;
  const latest = (markers: readonly VisitMarker[]): VisitMarker =>
    markers.reduce((a, b) => (compareStageRecency(b, a) > 0 ? b : a));
  // Побеждает самый поздний признак: уезд после заезда (в т.ч. в тот же день —
  // отгрузка старше приёмки по рангу) значит, что двигателя на заводе уже нет.
  return compareStageRecency(latest(departures), latest(arrivals)) <= 0;
}

/** Виды работ по порядку справочника — ранг этапа работ растёт с индексом. */
function orderedTypes(types: readonly EngineFactoryStageTypeRef[] | undefined): EngineFactoryStageTypeRef[] {
  return [...(types ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name, 'ru'));
}

/** Шаблон этапов по порядку: линейка по приоритету, боковая ветка — в конец. */
export function orderedStageTemplates(
  templates: readonly RepairStageTemplate[] | undefined,
): RepairStageTemplate[] {
  const list = [...(templates ?? DEFAULT_REPAIR_STAGE_TEMPLATES)];
  const line = list.filter((t) => t.sideBranch !== true).sort((a, b) => a.sortOrder - b.sortOrder);
  const side = list.filter((t) => t.sideBranch === true);
  return [...line, ...side];
}

/**
 * Последний датированный этап единого списка из строки списка. Этапы без даты
 * место не определяют — по ним нельзя сказать, где двигатель.
 */
function stageRow(
  e: Pick<EngineListItem, 'lastStageCode' | 'lastStageName' | 'lastStageAt'>,
  templates: readonly RepairStageTemplate[] | undefined,
): EngineFactoryStage | null {
  const code = String(e.lastStageCode ?? '').trim().toLowerCase();
  const at = timestampMs(e.lastStageAt);
  if (!code || at == null) return null;
  // Служебный этап (заведение карточки) местом двигателя не является: он не этап
  // ремонта, и в отчётах ему не полагается своя группа (решение владельца 02.11.2026).
  if (isServiceStageCode(code)) return null;
  const ordered = orderedStageTemplates(templates);
  const idx = ordered.findIndex((t) => t.code === code);
  const template = idx >= 0 ? ordered[idx]! : null;
  if (template?.sideBranch === true) {
    return { key: `stage:${code}`, label: String(e.lastStageName ?? '').trim() || template.name, rank: ENGINE_FACTORY_STAGE_RANK.repairStarted, at, repeatPass: 1 };
  }
  return {
    key: `stage:${code}`,
    label: String(e.lastStageName ?? '').trim() || template?.name || code,
    rank: ENGINE_FACTORY_STAGE_RANK.stageBase + Math.max(0, idx),
    at,
    repeatPass: 1,
  };
}

function sheetStage(
  e: Pick<EngineListItem, 'lastSheetNode' | 'lastSheetAt' | 'lastSheetTypeCode'>,
  types: readonly EngineFactoryStageTypeRef[] | undefined,
): EngineFactoryStage | null {
  const node = String(e.lastSheetNode ?? '').trim();
  const code = String(e.lastSheetTypeCode ?? '').trim();
  if (!node && !code) return null;
  const ordered = orderedTypes(types);
  // Сначала по коду (он заморожен), потом по имени без регистра — старые строки кода не несут.
  let idx = code ? ordered.findIndex((t) => t.code === code) : -1;
  if (idx < 0 && node) idx = ordered.findIndex((t) => norm(t.name) === norm(node));
  const type = idx >= 0 ? ordered[idx]! : null;
  return {
    key: `sheet:${type?.code || code || norm(node)}`,
    label: type?.name || node || code,
    rank: ENGINE_FACTORY_STAGE_RANK.sheetBase + Math.max(0, idx),
    at: timestampMs(e.lastSheetAt),
    repeatPass: 1,
  };
}

/**
 * Проход последнего этапа из строки списка: 1 — первый, ≥2 — возврат назад.
 * Поле необязательное (старые реплики его не знают), поэтому отсутствие = первый проход.
 */
export function returnsPass(e: Pick<EngineListItem, 'lastStagePass'>): number {
  const n = Number(e.lastStagePass);
  return Number.isFinite(n) && n > 1 ? Math.floor(n) : 1;
}

/** Дата стадии карточки из строки списка (`status_<code>_date`); нет — `null`. */
export function engineStatusDate(e: Pick<EngineListItem, 'statusDates'>, code: StatusCode): number | null {
  return timestampMs(e.statusDates?.[code]);
}

/** Дата утиля — по той же паре меток, что и `isScrapEngine`; забракованный без них — дата брака. */
export function engineScrapDate(e: Pick<EngineListItem, 'statusDates'>): number | null {
  return engineStatusDate(e, 'status_scrap_confirmed') ?? engineStatusDate(e, 'status_rework_sent') ?? engineStatusDate(e, 'status_rejected');
}

/**
 * Состояние двигателя одной подписью для отчёта «Двигатели» (все двигатели, не только на
 * заводе): побеждает поздний признак — утиль, отгружен, готов и не отгружен, в ремонте,
 * принят, на заводе; без даты прихода — «Заведён». Подписи те же, что были у пресетного
 * отчёта до B3 программы осень-2026, чтобы оператор не переучивался.
 *
 * Шаг 8 плана: последнее датированное место в едином списке бьёт замороженные флаги
 * (их с 8/1 никто не пишет). Пороги те же, что у countdown: готов — «Обкатка» и дальше,
 * в ремонте — любой датированный этап ниже; «Принят» — этап прибытия (наследник
 * «Принят на хранение» для новых двигателей).
 */
export function engineStateLabel(
  e: Pick<
    EngineListItem,
    'isScrap' | 'arrivalDate' | 'shippingDate' | 'statusFlags' | 'lastStageCode' | 'lastStageAt' | 'isReclamation' | 'reclamationShippedDate'
  >,
): string {
  const flags = e.statusFlags ?? {};
  if (e.isScrap) return 'Утиль';
  // Служебный этап (заведение карточки) местом двигателя не является — как и в
  // `engineFactoryStage`: он не этап ремонта, и подпись состояния не должна его считать.
  const rawStageCode = String(e.lastStageCode ?? '').trim().toLowerCase();
  const stageCode = isServiceStageCode(rawStageCode) ? '' : rawStageCode;
  const stageAt =
    typeof e.lastStageAt === 'number' && Number.isFinite(e.lastStageAt) && e.lastStageAt > 0 ? e.lastStageAt : null;
  const stageRank = stageAt !== null ? repairStageRank(stageCode) : 0;
  // РЕКЛАМАЦИЯ ВЫШЕ ОСНОВНОГО ЦИКЛА (владелец 09.11.2026). Двигатель уехал заказчику по
  // основному ремонту и вернулся по рекламации: его основной цикл — в прошлом, и флаги
  // «отправлен/принят» с его этапами больше не решают, что с двигателем. Состояние
  // определяет ветка рекламации: уехал с рекламации — «Отгружен», иначе он на заводе.
  if (e.isReclamation === true) {
    if (timestampMs(e.reclamationShippedDate) != null || timestampMs(e.shippingDate) != null) return 'Отгружен';
    return timestampMs(e.arrivalDate) != null ? 'На заводе' : 'Заведён';
  }
  if (
    timestampMs(e.shippingDate) != null ||
    flags.status_customer_sent ||
    flags.status_customer_accepted ||
    (stageAt !== null && (stageCode === 'shipped' || stageCode === 'accepted'))
  ) {
    return 'Отгружен';
  }
  if (flags.status_repaired || (stageAt !== null && stageRank >= repairStageRank('obkatka'))) return 'Готов, не отгружен';
  if (flags.status_repair_started || (stageAt !== null && stageRank > repairStageRank('arrival'))) return 'В ремонте';
  if (flags.status_storage_received || (stageAt !== null && stageCode === 'arrival')) return 'Принят';
  return timestampMs(e.arrivalDate) != null ? 'На заводе' : 'Заведён';
}

/** Дней на заводе: до отгрузки — по дате отгрузки, иначе по сегодняшнему дню; без даты прихода — `null`. */
export function engineDaysOnSite(e: Pick<EngineListItem, 'arrivalDate' | 'shippingDate'>, now = Date.now()): number | null {
  const arrival = timestampMs(e.arrivalDate);
  if (arrival == null) return null;
  const end = timestampMs(e.shippingDate) ?? now;
  return Math.max(0, Math.round((end - arrival) / 86_400_000));
}

export function engineFactoryStage(
  e: EngineListItem,
  types?: readonly EngineFactoryStageTypeRef[],
  stageTemplates?: readonly RepairStageTemplate[],
): EngineFactoryStage {
  const flags = e.statusFlags ?? {};
  if (e.isScrap === true) {
    return { key: 'scrap', label: ENGINE_FACTORY_STAGE_LABELS.scrap, rank: ENGINE_FACTORY_STAGE_RANK.scrap, at: engineScrapDate(e), repeatPass: 1 };
  }
  // Датированная строка единого списка — текущее место: бьёт и готовый флаг, и узлы,
  // и акты. Возврат (сборка после обкатки при взведённом «Отремонтирован») — это она:
  // место — сборка, а не готовый. Утиль выше — его решает флаг, а не строка.
  const stage = stageRow(e, stageTemplates);
  if (stage) {
    // B4 (решение владельца 13.10.2026): повторный заход остаётся в группе своего
    // этапа — отбор «Обкатка» показывает все обкатки. Раньше (05.10.2026) повторы
    // уходили в отдельную строку «Возвраты» и этапный отбор их терял. Счётчик
    // повторов — отдельная ступень «Повторный заход», а не группа.
    const pass = returnsPass(e);
    return pass >= 2 ? { ...stage, repeatPass: pass } : stage;
  }
  if (flags.status_repaired === true) {
    return { key: 'repaired', label: ENGINE_FACTORY_STAGE_LABELS.repaired, rank: ENGINE_FACTORY_STAGE_RANK.repaired, at: engineStatusDate(e, 'status_repaired'), repeatPass: 1 };
  }
  const sheet = sheetStage(e, types);
  if (sheet) return sheet;
  if (e.hasDefectAct === true) {
    return { key: 'defect_act', label: ENGINE_FACTORY_STAGE_LABELS.defectAct, rank: ENGINE_FACTORY_STAGE_RANK.defectAct, at: timestampMs(e.defectDate), repeatPass: 1 };
  }
  // Дата берётся из акта («Провести комплектность» её и ставит): до этого группа была
  // единственной без «Даты этапа». Признак «акт начали заполнять» пока оставлен вторым
  // основанием — снять его значит разом вывести из группы двигатели, у которых дата не
  // проставлена, а это решение владельца (вопрос записан в handoff).
  if (e.completenessActDate != null || e.hasCompletenessAct === true) {
    return {
      key: 'completeness_act',
      label: ENGINE_FACTORY_STAGE_LABELS.completenessAct,
      rank: ENGINE_FACTORY_STAGE_RANK.completenessAct,
      at: timestampMs(e.completenessActDate),
      repeatPass: 1,
    };
  }
  if (flags.status_repair_started === true) {
    return { key: 'repair_started', label: ENGINE_FACTORY_STAGE_LABELS.repairStarted, rank: ENGINE_FACTORY_STAGE_RANK.repairStarted, at: engineStatusDate(e, 'status_repair_started'), repeatPass: 1 };
  }
  return { key: 'arrived', label: ENGINE_FACTORY_STAGE_LABELS.arrived, rank: ENGINE_FACTORY_STAGE_RANK.arrived, at: timestampMs(e.arrivalDate), repeatPass: 1 };
}

/**
 * Подпись колонки «Текущее состояние» (B4): этап строкой, у повторного
 * прохода — с суффиксом «· возврат», как в списке двигателей. Группировка
 * и сортировка идут по `key`/`rank` — сюда только текст (печать берёт его же).
 */
export function formatEngineFactoryStageLabel(stage: Pick<EngineFactoryStage, 'key' | 'label' | 'repeatPass'>): string {
  return stage.repeatPass >= 2 ? `${stage.label} · возврат` : stage.label;
}

/**
 * Полный ряд групп отчёта от позднего к раннему (для порядка групп и пустых групп в шапке):
 * утиль, отремонтирован, единый список по шаблону (поздние выше), этапы работ
 * по видам, дефектовка, комплектовка, ремонт начат, пришёл. Повторы — внутри групп
 * своих этапов (B4), отдельной строки «Возвраты» больше нет.
 */
export function engineFactoryStageOrder(
  types?: readonly EngineFactoryStageTypeRef[],
  stageTemplates?: readonly RepairStageTemplate[],
): Array<Pick<EngineFactoryStage, 'key' | 'label' | 'rank'>> {
  const sheets = orderedTypes(types).map((t, idx) => ({ key: `sheet:${t.code}`, label: t.name, rank: ENGINE_FACTORY_STAGE_RANK.sheetBase + idx }));
  const ordered = orderedStageTemplates(stageTemplates);
  const lineStages = ordered
    .filter((t) => t.sideBranch !== true && !isServiceStageCode(t.code))
    .map((t, idx) => ({ key: `stage:${t.code}`, label: t.name, rank: ENGINE_FACTORY_STAGE_RANK.stageBase + idx }))
    .reverse();
  // Боковая ветка — сразу после «Ремонт начат», с тем же рангом: вне линейки,
  // но не вперемешку с ней. Равные соседние ранги stable-сортировка не двигает.
  const sideStages = ordered
    .filter((t) => t.sideBranch === true && !isServiceStageCode(t.code))
    .map((t) => ({ key: `stage:${t.code}`, label: t.name, rank: ENGINE_FACTORY_STAGE_RANK.repairStarted }));
  return [
    { key: 'scrap', label: ENGINE_FACTORY_STAGE_LABELS.scrap, rank: ENGINE_FACTORY_STAGE_RANK.scrap },
    { key: 'repaired', label: ENGINE_FACTORY_STAGE_LABELS.repaired, rank: ENGINE_FACTORY_STAGE_RANK.repaired },
    ...lineStages,
    ...sheets.reverse(),
    { key: 'defect_act', label: ENGINE_FACTORY_STAGE_LABELS.defectAct, rank: ENGINE_FACTORY_STAGE_RANK.defectAct },
    { key: 'completeness_act', label: ENGINE_FACTORY_STAGE_LABELS.completenessAct, rank: ENGINE_FACTORY_STAGE_RANK.completenessAct },
    { key: 'repair_started', label: ENGINE_FACTORY_STAGE_LABELS.repairStarted, rank: ENGINE_FACTORY_STAGE_RANK.repairStarted },
    ...sideStages,
    { key: 'arrived', label: ENGINE_FACTORY_STAGE_LABELS.arrived, rank: ENGINE_FACTORY_STAGE_RANK.arrived },
  ];
}
