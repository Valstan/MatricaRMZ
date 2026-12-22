import type { EngineListItem } from '../ipc/types.js';
import {
  STATUS_LABELS,
  canonicalContractSectionKey,
  isContractAddonToken,
  type StatusCode,
} from './contract.js';
import { engineKindFacetDescriptor } from './engineKindList.js';
import { PRODUCT_CARD_TYPE_LABELS, productCardTypeOf } from './productCard.js';
import {
  ENGINE_FACTORY_STAGE_LABELS,
  engineFactoryStage,
  engineStatusDate,
  isEngineAtPlant,
  returnsPass,
  type EngineFactoryStageTypeRef,
} from './engineFactoryStage.js';
import {
  DEFAULT_REPAIR_STAGE_TEMPLATES,
  equivalentStageCodes,
  isServiceStageCode,
  repairStageTemplate,
  stageAnsweringAliases,
  type RepairStageTemplate,
} from './repairStages.js';
import {
  repairStageList,
  repairStageValue,
  REPAIR_STAGE_NOW_VALUE_PREFIX,
  REPAIR_STAGE_VALUE_PREFIX,
} from './repairStageList.js';
import { currentVisitStartAt } from './engineCurrentPass.js';
import { COUNTDOWN_STALE_DAYS, countdownThresholds, isEngineDoneForCountdown } from './payments.js';
import { timestampMs } from './dateTime.js';
import {
  activeFacetCount,
  applyFacets,
  clearFacet,
  facetIsActive,
  facetOptions,
  facetRangeOf,
  sanitizeFacetSelection,
  setFacetDateBound,
  toggleFacetValue,
  type FacetDateRange,
  type FacetDescriptor,
  type FacetOption,
  type FacetSelection,
  type FacetValue,
} from './listFacets.js';
import type { ArrivalRole } from './repeatArrival.js';

/**
 * Ступени списка двигателей поверх общего движка (`listFacets.ts`) — там же описано,
 * почему варианты считаются по строкам, прошедшим ОСТАЛЬНЫЕ ступени, и зачем нужен
 * второй вид ступени (диапазон дат).
 */
export type EngineFacetId =
  | 'customer'
  | 'contract'
  | 'kind'
  | 'brand'
  /** Вид экземпляра карточки (двигатель / изделие / деталь) — Э4. */
  | 'productType'
  | 'arrivalYear'
  | 'arrival'
  | 'completenessAct'
  | 'defectAct'
  | 'presence'
  | 'status'
  | 'repairDeadline'
  | 'workshop'
  | 'scrap'
  | 'reclamation'
  | 'reclamationAccepted'
  | 'reclamationShipped'
  | 'arrivalDate'
  | 'defectDate'
  | 'shippingDate'
  | 'repairStartedDate'
  | 'repairedDate'
  | 'hasStage'
  | 'repairStage'
  | 'stageDate'
  | 'factoryStage'
  /** Объединённая ступень по этапам (промт КАРМАНА #277): «проходил» + «сейчас» + место. */
  | 'stage';

export type EngineFacetValue = FacetValue;
export type EngineFacetDateRange = FacetDateRange;
export type EngineFacetDescriptor = FacetDescriptor<EngineListItem> & { id: EngineFacetId };
export type EngineFacetOption = FacetOption;
/** Выбор по ступеням: список значений либо диапазон дат — по виду ступени. */
export type EngineFacetSelection = Partial<Record<EngineFacetId, string[] | EngineFacetDateRange>>;

const NO_VALUE = null;

function text(value: unknown): string {
  return String(value ?? '').trim();
}

/**
 * Стадии от поздней к ранней: «где двигатель сейчас» — это самый поздний выставленный
 * флаг, а не все сразу. Ремонт начат и двигатель отремонтирован — стадия «отремонтирован».
 */
const ENGINE_STATUS_STAGE_ORDER: readonly StatusCode[] = [
  'status_customer_accepted',
  'status_customer_sent',
  'status_rework_sent',
  'status_rejected',
  'status_repaired',
  'status_scrap_confirmed',
  'status_repair_started',
  'status_storage_received',
];

/**
 * Заезды в ступени идут от свежего к архивному: оператор ищет в отчёте текущий заезд, а не
 * перебирает историю. «Единственный» — хвост ряда: это обычный двигатель, а не заезд.
 */
const ARRIVAL_STAGE_ORDER: readonly ArrivalRole[] = ['current', 'archived', 'single'];

const ARRIVAL_LABELS: Record<ArrivalRole, string> = {
  current: 'свежий',
  archived: 'архивный',
  single: 'единственный',
};

const DAY_MS = 86_400_000;

/**
 * Срок ремонта по контракту (владелец 22.09.2026: «чтобы по горящим двигателям можно было
 * отфильтровать»). Значения идут от срочного к спокойному: горящие — то, ради чего ступень и
 * открывают. «Без движения» стоит после живых, но до «нет даты» и «закончен»: срок у такого
 * двигателя вышел, но разбирать надо не просрочку, а брошенный учёт. «Без даты поступления» —
 * тоже работа, а не тишина: отсчитывать такому двигателю срок не от чего, и он должен быть
 * виден отдельно.
 */
type RepairDeadlineKey = 'danger' | 'warning' | 'ok' | 'stale' | 'no_arrival' | 'done';

const REPAIR_DEADLINE_LABELS: Record<RepairDeadlineKey, string> = {
  danger: 'горит',
  warning: 'скоро',
  ok: 'в сроке',
  stale: 'без движения',
  no_arrival: 'без даты поступления',
  done: 'ремонт закончен',
};

const REPAIR_DEADLINE_ORDER: readonly RepairDeadlineKey[] = ['danger', 'warning', 'ok', 'stale', 'no_arrival', 'done'];

/**
 * Ряд значений ступени «Рекламация»: обычный/рекламационный — и варианты по датам
 * карточки (промт КАРМАНА #277). Даты приёмки и отправки по рекламации ушли под спойлер,
 * и варианты рекламации должны быть видны в самой ступени.
 */
const RECLAMATION_FACET_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'yes', label: 'рекламационный' },
  { value: 'no', label: 'обычный' },
  { value: 'accepted', label: 'принят по рекламации' },
  { value: 'shipped', label: 'отправлен по рекламации' },
];

/**
 * Пороги — те же, что красят отсчёт в карточке (`countdownThresholds`, `COUNTDOWN_STALE_DAYS`):
 * числа руками здесь не пишем, иначе фильтр и подсветка разъедутся. Срок контракта берём из самой
 * строки (крайний день минус поступление) — обе даты она уже несёт, третьего поля под срок ей не
 * нужно.
 *
 * «Сегодня» — умолчание параметра, как у соседнего `engineDaysOnSite`: строка несёт только даты, а
 * «сколько дней без работ» — величина на момент показа, и двигатель должен уходить в «без движения»
 * от смены суток, а не от пересчёта в `listEngines`. Параметром, а не голым `Date.now()` в теле,
 * чтобы дату можно было задать извне и не зависеть от часов машины.
 */
/**
 * Этап по коду строки: сперва серверный шаблон (порядок и названия меняет владелец),
 * при отсутствии — статичная линейка. Подпись ступени не должна зависеть от того, ответил
 * ли сервер: иначе один и тот же двигатель попадал бы в разные группы при офлайне.
 */
/** Ряд значений ступеней этапов — в порядке шаблона (приоритет линейки, боковая ветка в конце), плюс «этапов нет».
 *  Служебный этап («Создание карточки двигателя») в фильтр не попадает: это отметка о
 *  заведении карточки, а не этап ремонта (решение владельца 02.11.2026).
 *
 *  Ряд собирается ЕДИНЫМ сборщиком `repairStageList` (промт КАРМАНА #181): серверный шаблон,
 *  при его отсутствии — статичная линейка; каждый этап — ровно один раз. Два разных сборщика
 *  разошлись бы подписями, и при офлайне один и тот же двигатель попадал бы в разные группы. */
export function engineStageFacetOptions(types?: readonly EngineFactoryStageTypeRef[], stageTemplates?: readonly RepairStageTemplate[]) {
  void types;
  return [
    ...repairStageList(stageTemplates).map((s) => ({ value: s.historyValue, label: s.label })),
    { value: 'none', label: 'этапов нет' },
  ];
}

/**
 * Ряд значений ступени «Этап ремонта» — из того же сборщика `repairStageList`, что и «История»
 * и отчёт «Сейчас на заводе» (промт КАРМАНА #181, пункт 4: этапы везде из одного источника).
 *
 * Значение ступени — `repair:<код>`: своё пространство имён, чтобы ступень «Этап ремонта»
 * (двигатель СЕЙЧАС на этом этапе) не путалась со ступенью «История» (этап проходил когда-то)
 * и с «Текущим состоянием» (место двигателя вообще).
 */
export function repairStageFacetOptions(stageTemplates?: readonly RepairStageTemplate[]): Array<{ value: string; label: string }> {
  return repairStageList(stageTemplates).map((s) => ({ value: s.stepValue, label: s.label }));
}

/**
 * Полный ряд ступени «Текущее состояние»: состояния карточки по своим местам и виды работ —
 * в порядке справочника. Этапов ремонта здесь НЕТ: они живут в ступени «Этап ремонта»
 * (промт КАРМАНА #181 — в «Сейчас на заводе» один и тот же этап выводился дважды: в
 * «Текущем состоянии» и в «Истории»). Порядок показа групп в списках задаёт ранг
 * (`flattenGrouped`), а не этот ряд: здесь только значения фильтра.
 */
function factoryStageFilterOptions(
  types?: readonly EngineFactoryStageTypeRef[],
  stageTemplates?: readonly RepairStageTemplate[],
): Array<{ value: string; label: string }> {
  void stageTemplates;
  const sheets = [...(types ?? [])]
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name, 'ru'))
    .map((t) => ({ value: `sheet:${t.code}`, label: t.name }));
  return [
    { value: 'scrap', label: ENGINE_FACTORY_STAGE_LABELS.scrap },
    { value: 'repaired', label: ENGINE_FACTORY_STAGE_LABELS.repaired },
    ...sheets,
    { value: 'defect_act', label: ENGINE_FACTORY_STAGE_LABELS.defectAct },
    { value: 'completeness_act', label: ENGINE_FACTORY_STAGE_LABELS.completenessAct },
    { value: 'repair_started', label: ENGINE_FACTORY_STAGE_LABELS.repairStarted },
    { value: 'arrived', label: ENGINE_FACTORY_STAGE_LABELS.arrived },
  ];
}

/**
 * Ряд значений объединённой ступени «Этапы и место» (промт КАРМАНА #277): СНАЧАЛА этапы
 * ремонта (по линейке справочника), потом МЕСТА двигателя (утиль, отремонтирован, виды
 * работ, акты, ремонт начат, пришёл) — как в прежней ступени «Текущее состояние», — и
 * в конце «этапов нет».
 *
 * Ряд ОДИН: этап не выводится вторым списком с другими цифрами (жалоба владельца:
 * «цифры по этапам не сходятся»). «Сейчас на этом этапе» — не вторая строка, а ПОМЕТКА
 * рядом с этапом (см. `nowValueOf` ступени).
 *
 * **Режим ступени (владелец 05.12.2026).** В режиме «сейчас» значения этапов — `stageNow:<код>`
 * («стоит СЕЙЧАС»), а не `stage:<код>` («проходил когда-то»): переключатель в шапке ступени
 * меняет смысл строки этапа, и кнопка «сейчас N» у каждого этапа становится лишней.
 */
export function mergedStageFacetOptions(
  types?: readonly EngineFactoryStageTypeRef[],
  stageTemplates?: readonly RepairStageTemplate[],
  opts?: { nowMode?: boolean },
): Array<{ value: string; label: string }> {
  const nowMode = opts?.nowMode === true;
  return [
    ...repairStageList(stageTemplates).map((s) => ({
      value: nowMode ? `${REPAIR_STAGE_NOW_VALUE_PREFIX}${s.code}` : s.historyValue,
      label: s.label,
    })),
    ...factoryStageFilterOptions(types, stageTemplates),
    { value: 'none', label: 'этапов нет' },
  ];
}

/** Значение ступени — это код этапа (`stage:<код>`) или код места (`scrap`, `sheet:<код>`, …). */
function isStageValue(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(REPAIR_STAGE_VALUE_PREFIX);
}

/** Значение «СЕЙЧАС на этом этапе» (`stageNow:<код>`). */
function isStageNowValue(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(REPAIR_STAGE_NOW_VALUE_PREFIX);
}

/**
 * Повторы проходов у этапа — заметка рядом с этапом (промт КАРМАНА #277).
 *
 * Счётчик повторов уехал под спойлер вместе с прочими лишними ступенями, но повторы
 * должны остаться видны внутри ступеней СВОИХ этапов (владелец: «повторные проходы
 * по-прежнему отбираются вместе со своими этапами»). Считаем по строкам, прошедшим
 * остальные ступени, — как и сам счётчик этапа.
 *
 * Повтор — это **один и тот же этап, пройденный дважды в одном заезде** (владелец
 * 05.12.2026), а не «двигатель второй раз на заводе»: см. `engineHasRepeatStagePass`.
 */
function repeatPassNote(rows: readonly EngineListItem[], value: string): string | null {
  const code = stageCodeOfValue(value);
  if (!code) return null;
  let count = 0;
  for (const row of rows) {
    if (engineHasRepeatStagePass(row, code)) count += 1;
  }
  return count > 0 ? `повторов ${count}` : null;
}

/**
 * Повторный проход этапа в ТЕКУЩЕМ заезде (владелец 05.12.2026: «повтор» — это когда один
 * и тот же этап проходили дважды в одном заезде).
 *
 * **Счётчик — по `pass`, а не по `returnsPass`:** `returnsPass` смотрит только на ПОСЛЕДНИЙ
 * этап двигателя (`engineFactoryStage.ts`), и двигатель «Сборка (возврат) → Обкатка» считался
 * первым проходом. Повторный проход — это строка этапа с `pass ≥ 2`.
 *
 * **Граница заезда обязательна:** нумерация проходов на заезде НЕ сбрасывается, поэтому
 * `pass ≥ 2` из прошлого заезда (двигатель вернулся по рекламации) повтором текущего
 * заезда не считается — иначе один и тот же переключатель в двух режимах давал бы два
 * разных ответа.
 *
 * `code` — конкретный этап; без него «повтор есть хоть какой-то».
 */
export function engineHasRepeatStagePass(e: EngineListItem, code?: string): boolean {
  return engineRepeatStagePassCount(e, code) > 0;
}

/**
 * Сколько повторных проходов (pass ≥ 2) у двигателя в ТЕКУЩЕМ заезде.
 *
 * Повтор — это один и тот же этап, пройденный дважды в одном заезде
 * (`pass ≥ 2`); граница заезда — последняя приёмка (`currentVisitStartAt`).
 * Без истории проходов остаётся прежний признак последнего этапа `returnsPass ≥ 2`.
 * Это только счётчик для показа оператору — НЕ отбор списка (владелец 22.12.2026).
 */
export function engineRepeatStagePassCount(e: EngineListItem, code?: string): number {
  const entries = e.stageEntries ?? [];
  const wanted = code ? String(code).trim().toLowerCase() : '';
  if (entries.length > 0) {
    // Точный путь: строки этапов с `pass ≥ 2` в границах ТЕКУЩЕГО заезда.
    const visitStart = currentVisitStartAt(entries);
    let count = 0;
    for (const entry of entries) {
      const pass = Number(entry?.pass ?? 1);
      if (!Number.isFinite(pass) || pass < 2) continue;
      if (wanted && String(entry?.code ?? '').trim().toLowerCase() !== wanted) continue;
      const at = Number(entry?.at ?? 0);
      if (visitStart != null && at > 0 && at < visitStart) continue;
      count += 1;
    }
    return count;
  }
  // Истории этапов у строки нет (строка пришла без проходов) — судим по последнему
  // этапу, как раньше: для таких строк это единственный доступный признак.
  if (wanted) {
    const lastCode = String(e.lastStageCode ?? '').trim().toLowerCase();
    if (lastCode !== wanted) return 0;
  }
  return returnsPass(e) >= 2 ? 1 : 0;
}

/**
 * Итог по строкам списка для пассивной подписи «повторов N»: сколько ДВИГАТЕЛЕЙ
 * с повторными этапами и сколько всего повторных проходов. Ничего не отсеивает.
 */
export function engineRepeatStageSummary(rows: readonly EngineListItem[]): { engines: number; repeats: number } {
  let engines = 0;
  let repeats = 0;
  for (const row of rows) {
    const n = engineRepeatStagePassCount(row);
    if (n > 0) engines += 1;
    repeats += n;
  }
  return { engines, repeats };
}

/**
 * Объединённая ступень по этапам (промт КАРМАНА #277).
 *
 * Заменяет три ступени об одном вопросе — «История» («проходил ли этап когда-то»),
 * «Этап ремонта» («на каком этапе двигатель СЕЙЧАС») и «Текущее состояние» (место
 * двигателя) — одной ступенью с ОДНИМ рядом значений.
 *
 * Внутри этапа остаются три разных вопроса, и разница остаётся видимой и выбираемой:
 * - «проходил когда-то» — значение `stage:<код>` (основной ряд ступени);
 * - «стоит СЕЙЧАС на этом этапе» — значение `stageNow:<код>` (пометка «сейчас» рядом с
 *   этапом, отдельной строки в ряду НЕ создаёт — этап в списке один);
 * - «место двигателя» — значения мест (утиль, отремонтирован, виды работ, акты, ремонт
 *   начат, пришёл) — как в прежней ступени «Текущее состояние».
 *
 * Места и этапы в одной ступени — значит, значения внутри ступени складываются по
 * «ИЛИ» (как в любой ступени), а ступени складываются по «И». Отбор по этапу и по месту
 * поэтому стал шире, чем был при трёх отдельных ступенях: выбраны «Сборка» и «Утиль» —
 * это двигатели, которые прошли сборку ИЛИ утиль.
 */
export function mergedStageFacet(
  types?: readonly EngineFactoryStageTypeRef[],
  stageTemplates?: readonly RepairStageTemplate[],
  opts?: { nowMode?: boolean },
): EngineFacetDescriptor {
  const nowMode = opts?.nowMode === true;
  return {
    kind: 'values',
    id: 'stage',
    label: 'Этапы и место',
    // Признак режима — на кнопке ступени: панель фильтров сворачивается за кнопку
    // «Фильтры», а список при этом укорочен, и оператор должен видеть почему.
    ...(nowMode ? { modeBadge: 'сейчас' } : {}),
    valueOf: (e) => {
      // Этапы, которые двигатель ПРОХОДИЛ (служебный этап заведения карточки — не этап
      // ремонта, в ряд он не попадает).
      const passedCodes = (e.stageCodes ?? []).filter(
        (c: string) => stageByCode(c, stageTemplates) !== null && !isServiceStageCode(c),
      );
      // Место двигателя — как в прежней ступени «Текущее состояние» (без этапа ремонта:
      // этап живёт в значениях `stage:`/`stageNow:`).
      const place = engineFactoryStage(e, types, stageTemplates);
      const placeKey = place.key.startsWith(REPAIR_STAGE_VALUE_PREFIX) ? '' : place.key;
      // Этап, на котором двигатель стоит СЕЙЧАС. У строки-прохода (отчёт) — этап самой
      // строки, у обычной строки — последний этап двигателя.
      const currentCode = String(e.rowStageCode ?? e.lastStageCode ?? '').trim().toLowerCase();
      const hasCurrent = currentCode !== '' && !isServiceStageCode(currentCode);

      const values: string[] = [];
      const nowValues: string[] = [];
      // Этапов не было — «этапов нет» (как в прежней ступени «История»).
      if (passedCodes.length === 0) values.push('none');
      if (nowMode) {
        // РЕЖИМ «СЕЙЧАС» (владелец 05.12.2026): в ряд идёт ТОЛЬКО текущий этап — «кто
        // стоит на сборке», а не «кто дошёл до сборки». Прошлые этапы в этом режиме
        // отсекаются, и выбранный этап пишется значением `stageNow:`.
        if (hasCurrent) {
          values.push(`${REPAIR_STAGE_NOW_VALUE_PREFIX}${currentCode}`);
          for (const eq of stageAnsweringAliases(currentCode)) {
            values.push(`${REPAIR_STAGE_NOW_VALUE_PREFIX}${eq}`);
          }
        }
      } else {
        for (const code of passedCodes) {
          values.push(`${REPAIR_STAGE_VALUE_PREFIX}${code}`);
          // Равные этапы (приёмка по рекламации = приёмка): отбор «приёмка» ловит и приезд
          // по рекламации (владелец 11.11.2026).
          for (const eq of stageAnsweringAliases(code)) values.push(`${REPAIR_STAGE_VALUE_PREFIX}${eq}`);
        }
        if (hasCurrent) {
          nowValues.push(`${REPAIR_STAGE_NOW_VALUE_PREFIX}${currentCode}`);
          for (const eq of stageAnsweringAliases(currentCode)) nowValues.push(`${REPAIR_STAGE_NOW_VALUE_PREFIX}${eq}`);
        }
      }
      if (placeKey) values.push(placeKey);

      const main = values[0] ?? nowValues[0] ?? 'none';
      let label = main;
      const mainCode = stageCodeOfValue(main);
      if (main === 'none') label = 'этапов нет';
      else if (mainCode) {
        label = stageByCode(mainCode, stageTemplates)?.name ?? mainCode;
      } else if (placeKey === main) label = place.label;

      return {
        value: main,
        label,
        values,
        // Место, которое не главное значение строки, само подписи не несёт — а подпись
        // места может быть и не из справочника (вид работ архивным кодом). Без неё в
        // списке вариантов было бы «sheet:покраска» вместо «Покраска».
        ...(placeKey && placeKey !== main ? { extraLabels: { [placeKey]: place.label } } : {}),
        ...(nowValues.length > 0 ? { nowValues } : {}),
      };
    },
    options: mergedStageFacetOptions(types, stageTemplates, { nowMode }),
    // «Сейчас на этом этапе» — отдельное значение той же ступени, но НЕ вторая строка
    // ряда: этап остаётся один, у него просто есть пометка «сейчас» со своим счётчиком.
    nowValueOf: (value) =>
      isStageValue(value) ? `${REPAIR_STAGE_NOW_VALUE_PREFIX}${value.slice(REPAIR_STAGE_VALUE_PREFIX.length)}` : null,
    noteOf: (rows, value) => repeatPassNote(rows, value),
  };
}

/**
 * Код этапа из значения ступени — любого из двух префиксов (`stage:` и `stageNow:`).
 *
 * Нужен подписи строки: в режиме «сейчас» главное значение — `stageNow:<код>`, и по
 * одному префиксу код не вытащить.
 */
function stageCodeOfValue(value: string): string | null {
  if (isStageValue(value)) return value.slice(REPAIR_STAGE_VALUE_PREFIX.length).trim();
  if (isStageNowValue(value)) return value.slice(REPAIR_STAGE_NOW_VALUE_PREFIX.length).trim();
  return null;
}

/**
 * Перевести выбор ступени «Этапы и место» под смысл режима: `stage:` ⇄ `stageNow:`.
 *
 * Переключатель в шапке ступени меняет смысл строки этапа (владелец 05.12.2026), а
 * выбор оператора при этом должен остаться тем же этапом: «Сборка» и в режиме «проходил»,
 * и в режиме «стоит сейчас» — одна и та же ступень. Значения мест и «этапов нет» не
 * трогаются: место — другой вопрос.
 */
export function retargetStageSelection(
  selection: EngineFacetSelection,
  nowMode: boolean,
): EngineFacetSelection {
  const raw = selection?.stage;
  if (!Array.isArray(raw) || raw.length === 0) return selection;
  const next = raw.map((value) => {
    const text = String(value ?? '').trim();
    if (nowMode) {
      if (isStageValue(text)) return `${REPAIR_STAGE_NOW_VALUE_PREFIX}${text.slice(REPAIR_STAGE_VALUE_PREFIX.length)}`;
      return text;
    }
    if (isStageNowValue(text)) return `${REPAIR_STAGE_VALUE_PREFIX}${text.slice(REPAIR_STAGE_NOW_VALUE_PREFIX.length)}`;
    return text;
  });
  return { ...selection, stage: next };
}

/** Выбран ли фильтр «Текущее состояние»: тогда «Дата этапа» недоступна — смотрим текущее место, а не период. */
export function isFactoryStageActive(selection: EngineFacetSelection): boolean {
  const picked = selection?.factoryStage;
  if (Array.isArray(picked) && picked.length > 0) return true;
  // Объединённая ступень «Этапы и место»: вопрос «где двигатель СЕЙЧАС» задают МЕСТА
  // (утиль, отремонтирован, виды работ, акты…). Этапы — другой вопрос, и при них период
  // осмыслен («прошёл сборку в этот день»).
  const merged = Array.isArray(selection?.stage) ? selection.stage : [];
  if (merged.length === 0) return false;
  return merged.every((v) => typeof v === 'string' && !isStageValue(v) && !isStageNowValue(v) && v !== 'none');
}

/**
 * Гасит «Дату этапа», когда активен «Текущее состояние» (владелец 14.10.2026): период при
 * вопросе «где двигатель сейчас» не отвечает ни на что — ступень чистится, а не прячется
 * с включённым отбором.
 */
export function stripStageDateWhenWhereNow(selection: EngineFacetSelection): EngineFacetSelection {
  if (!isFactoryStageActive(selection)) return selection;
  if (selection.stageDate == null) return selection;
  const next = { ...selection };
  delete next.stageDate;
  return next;
}

/**
 * Раскрывать ли двигатели в строки-проходы (владелец 14.10.2026): только вопрос про
 * движение — выбранные «История» или период «Даты этапа». Иначе (и при активном
 * «Текущем состоянии») — одна строка на двигатель с текущим местом: обстановка, а не лента.
 *
 * Отбор по этапу ремонта («Этап ремонта») — тоже вопрос про движение: в отчёте «Сейчас на
 * заводе» выбранный этап раскрывает список в строки-проходы, и ступень отбирает их по
 * этапу САМОЙ строки (промт КАРМАНА #181). Раньше этот вопрос задавала ступень «История»,
 * и отбор по этапу в отчёте давал ровно строки-проходы выбранного этапа — столько же должен
 * давать и «Этап ремонта». В списке двигателей ступень работает по последнему этапу
 * двигателя (одна строка на двигатель), и раскрытия там нет.
 */
export function isStageEntriesActive(selection: EngineFacetSelection): boolean {
  if (isFactoryStageActive(selection)) return false;
  const picked = selection?.hasStage;
  if (Array.isArray(picked) && picked.length > 0) return true;
  const repairPicked = selection?.repairStage;
  if (Array.isArray(repairPicked) && repairPicked.length > 0) return true;
  // Объединённая ступень «Этапы и место» (промт КАРМАНА #277): вопрос про движение —
  // выбран этап («проходил» или «сейчас на нём»).
  const merged = Array.isArray(selection?.stage) ? selection.stage : [];
  if (merged.some((v) => isStageValue(v) || isStageNowValue(v))) return true;
  return facetRangeOf(SELECTION(selection), 'stageDate') != null;
}

/**
 * Переезд выбора этапа из «Текущего состояния» в «Этап ремонта» (промт КАРМАНА #181).
 *
 * Раньше этап ремонта выбирался в ступени «Текущее состоянии» (вместе с видами работ и
 * состояниями карточки), и в «Сейчас на заводе» тот же этап попадал в выпадающий список
 * дважды. Теперь этап ремонта — отдельная ступень «Этап ремонта» (значение `repair:<код>`),
 * а сохранённый выбор оператора переезжает туда сам: список открывается с тем же отбором
 * и теми же строками, что и до переезда.
 *
 * `dropHistory` — для списков, где ступени «История» больше нет (отчёт «Сейчас на
 * заводе»): её выбор этапов переезжает в «Этап ремонта» тем же ходом.
 */
export function migrateEngineFacetSelection(
  selection: EngineFacetSelection,
  opts?: { dropHistory?: boolean },
): EngineFacetSelection {
  const isStageValue = (v: unknown): v is string => typeof v === 'string' && v.startsWith('stage:');
  const raw = Array.isArray(selection?.factoryStage) ? (selection?.factoryStage as string[]) : [];
  const historyRaw = opts?.dropHistory && Array.isArray(selection?.hasStage) ? (selection?.hasStage as string[]) : [];
  const stageValues = raw.filter(isStageValue);
  const historyValues = historyRaw.filter(isStageValue);
  if (stageValues.length === 0 && historyValues.length === 0) {
    if (!opts?.dropHistory || selection?.hasStage == null) return selection;
    const cleared = { ...selection };
    delete cleared.hasStage;
    return cleared;
  }
  const next: EngineFacetSelection = { ...selection };
  if (stageValues.length > 0) {
    const rest = raw.filter((v) => !isStageValue(v));
    if (rest.length > 0) next.factoryStage = rest;
    else delete next.factoryStage;
  }
  if (opts?.dropHistory) delete next.hasStage;
  const current = Array.isArray(next.repairStage) ? next.repairStage : [];
  const moved = [...stageValues, ...historyValues].map((v) => `repair:${v.slice('stage:'.length).trim().toLowerCase()}`);
  next.repairStage = [...current, ...moved.filter((v) => !current.includes(v))];
  return next;
}

/**
 * Переезд сохранённого выбора при СЛИЯНИИ трёх ступеней в одну (промт КАРМАНА #277).
 *
 * У оператора в браузере лежат старые выборы: без переезда фильтр включится «в никуда»
 * или пропадёт. Перенос идёт по образцу `migrateEngineFacetSelection` (переезд этапа
 * из «Текущего состояния» в «Этап ремонта», промт КАРМАНА #181) — выбор не пропадает
 * молча, а сохраняет СМЫСЛ:
 *
 * - «История» (`stage:<код>`, «проходил когда-то») → в «Этапы и место» тем же значением;
 * - «Этап ремонта» (`repair:<код>`, «СЕЙЧАС на этом этапе») → «Этапы и место» значением
 *   «сейчас» (`stageNow:<код>`) — иначе отбор стал бы шире прежнего;
 * - «Текущее состояние» (места: `scrap`, `sheet:<код>`, …) → в «Этапы и место» теми же
 *   значениями; этапы внутри («stage:<код>», бывшее «Текущее состояние» до промта #181) —
 *   тоже в «Этапы и место», но как «СЕЙЧАС на этом этапе»: так оно и читалось тогда.
 *
 * Функция работает по СЫРОМУ сохранённому выбору и вызывается ДО санитайзера: тот
 * отбрасывает значения ступеней, которых в списке больше нет, — и миграция не увидела
 * бы старый выбор.
 */
export function migrateEngineListFacetSelection(selection: EngineFacetSelection | undefined): EngineFacetSelection {
  const out: EngineFacetSelection = { ...(selection ?? {}) };
  const history = Array.isArray(out.hasStage) ? out.hasStage : [];
  const repair = Array.isArray(out.repairStage) ? out.repairStage : [];
  const factory = Array.isArray(out.factoryStage) ? out.factoryStage : [];
  const moved: string[] = [];
  for (const value of history) {
    if (typeof value === 'string' && value) moved.push(value);
  }
  for (const value of repair) {
    if (typeof value !== 'string' || !value) continue;
    // «СЕЙЧАС на этапе» — значение «сейчас», а не «проходил»: смысл отбора сохраняется.
    if (value.startsWith('repair:')) moved.push(`${REPAIR_STAGE_NOW_VALUE_PREFIX}${value.slice('repair:'.length).trim().toLowerCase()}`);
    else moved.push(value);
  }
  for (const value of factory) {
    if (typeof value !== 'string' || !value) continue;
    // Этап внутри «Текущего состояния» (до промта #181) — это «СЕЙЧАС на этапе».
    if (value.startsWith(REPAIR_STAGE_VALUE_PREFIX)) {
      moved.push(`${REPAIR_STAGE_NOW_VALUE_PREFIX}${value.slice(REPAIR_STAGE_VALUE_PREFIX.length).trim().toLowerCase()}`);
    } else {
      moved.push(value);
    }
  }
  delete out.hasStage;
  delete out.repairStage;
  delete out.factoryStage;
  if (moved.length > 0) {
    const current = Array.isArray(out.stage) ? out.stage : [];
    out.stage = [...current, ...moved.filter((v) => !current.includes(v))];
  }
  // Ступень «Где двигатель» стала ступенью «На заводе» с ОДНИМ вариантом
  // (владелец 09.12.2026). Старое значение «отгружен» в новой ступени не значит
  // ничего: санитайзер его не выбросит (значения он не проверяет), и отбор стал бы
  // пустым молча. Поэтому переезд явный: «на заводе» — остаётся, «отгружен» —
  // снимается (отгрузку видно по ступени «Дата отгрузки» и по этапу отгрузки).
  const presence = Array.isArray(out.presence) ? out.presence : [];
  const presenceNext = presence.filter((value) => value === 'on_site');
  if (presenceNext.length > 0) out.presence = presenceNext;
  else delete out.presence;
  // Ступень «Повторный заход» убрана из отбора (владелец 22.12.2026: повторы только
  // считаем, список не режем). Старое сохранённое значение `hasRepeatPass: ['first']`
  // иначе молча сужало бы список и после удаления ступени — снимаем его при переезде.
  delete (out as Record<string, unknown>).hasRepeatPass;
  return out;
}

/**
 * Этап по коду строки: сперва серверный шаблон (порядок и названия меняет владелец),
 * при отсутствии — статичная линейка. Подпись ступени не должна зависеть от того, ответил
 * ли сервер: иначе один и тот же двигатель попадал бы в разные группы при офлайне.
 */
export function stageByCode(code: string, stageTemplates?: readonly RepairStageTemplate[]) {
  const c = String(code ?? '').trim().toLowerCase();
  if (!c) return null;
  const hit = (stageTemplates ?? DEFAULT_REPAIR_STAGE_TEMPLATES).find((t) => t.code === c);
  if (hit) return hit;
  try {
    return repairStageTemplate(c as RepairStageTemplate['code']);
  } catch {
    return null;
  }
}
function repairDeadlineKey(e: EngineListItem, now = Date.now()): RepairDeadlineKey {
  // Ремонт закончен (или двигатель уехал) — отсчёт погашен тем же правилом, что в карточке.
  if (isEngineDoneForCountdown(e)) return 'done';
  const arrival = timestampMs(e.arrivalDate);
  const due = timestampMs(e.repairDueDate);
  if (arrival == null || due == null) return 'no_arrival';
  const daysLeft = typeof e.daysLeftForRepair === 'number' && Number.isFinite(e.daysLeftForRepair) ? e.daysLeftForRepair : null;
  // Даты есть, а отсчёта нет — поступление датировано будущим: гореть ещё нечему.
  if (daysLeft == null) return 'ok';
  const total = Math.round((due - arrival) / DAY_MS);
  const { warningElapsed, dangerLeft } = countdownThresholds(total);
  const key: RepairDeadlineKey =
    daysLeft <= dangerLeft ? 'danger'
    : total - daysLeft > warningElapsed ? 'warning'
    : 'ok';
  // Забытая карточка — про незакрытый учёт, а не про срыв срока (замер владельца 22.09.2026:
  // из 335 «горящих» у 198 не было ни одной работы два месяца). Гасим ровно так же, как
  // `countdownStatus`: только тревожные ключи. «В сроке» внимания и так не просит, а назвать
  // его «без движения» значило бы соврать, будто по двигателю идёт работа.
  const lastActivity = timestampMs(e.lastActivityAt);
  const daysIdle = lastActivity == null ? null : Math.floor((now - lastActivity) / DAY_MS);
  if (daysIdle != null && daysIdle > COUNTDOWN_STALE_DAYS && (key === 'danger' || key === 'warning')) return 'stale';
  return key;
}

/**
 * Коды этапов, выбранные в ступенях этапов («История» — значения `stage:<код>`,
 * «Этап ремонта» — `repair:<код>`, объединённая «Этапы и место» — `stage:<код>` и
 * `stageNow:<код>`), — в нижнем регистре, как они лежат в строках проходов.
 * «этапов нет» кодом не является.
 *
 * Выбранный этап сужает ступень «Дата этапа»: «Сборка» + день — это «прошёл сборку в этот
 * день», а не «когда-то прошёл сборку и в этот день был где-то ещё». Раньше это правило
 * читало только «Историю», а «Этап ремонта» в том же отчёте отвечает на тот же вопрос про
 * этап — значит, он сужает дату так же (промт КАРМАНА #181).
 */
function pickedStageCodes(selection?: EngineFacetSelection): string[] {
  const raw = [
    ...(Array.isArray(selection?.hasStage) ? selection.hasStage : []),
    ...(Array.isArray(selection?.repairStage) ? selection.repairStage : []),
    ...(Array.isArray(selection?.stage) ? selection.stage : []),
  ];
  const out: string[] = [];
  for (const value of raw) {
    const s = text(value);
    const code = s.startsWith('stage:')
      ? s.slice('stage:'.length)
      : s.startsWith('stageNow:')
        ? s.slice('stageNow:'.length)
        : s.startsWith('repair:')
          ? s.slice('repair:'.length)
          : '';
    const c = code.trim().toLowerCase();
    if (!c) continue;
    // Равные этапы (приёмка по рекламации = приёмка): выбрана «приёмка» — отбор
    // ловит и приезд по рекламации (владелец 11.11.2026).
    for (const eq of equivalentStageCodes(c)) if (!out.includes(eq)) out.push(eq);
  }
  return out;
}

/**
 * Даты проходов этапов строки — все, а не только последняя (владелец 19.10.2026).
 * Основа — строки проходов единого списка; у двигателя со старой историей и актовыми этапами
 * их нет, и тогда работают даты по кодам, а в крайнем случае — последний этап.
 */
function stagePassageDates(e: EngineListItem, picked: readonly string[]): number[] {
  const out: number[] = [];
  const push = (ms: number | null) => {
    if (ms != null && !out.includes(ms)) out.push(ms);
  };
  for (const entry of e.stageEntries ?? []) {
    const code = text(entry.code).toLowerCase();
    if (picked.length > 0 && !picked.includes(code)) continue;
    push(timestampMs(entry.at));
  }
  if (out.length === 0) {
    const entries = Object.entries(e.stageDates ?? {});
    for (const [code, at] of entries) {
      if (picked.length > 0 && !picked.includes(code.toLowerCase())) continue;
      push(timestampMs(at));
    }
  }
  // Выбранные этапы без дат день не подтверждают: пусть лучше строка промолчит, чем попадёт
  // в чужой день по последнему этапу.
  if (out.length === 0 && picked.length === 0) push(timestampMs(e.lastStageAt));
  return out;
}

/**
 * Ступени списка двигателей. Справочник видов работ (`types`) даёт ступени «Текущее состояние»,
 * полный ряд значений в порядке справочника — новый вид работ появляется в фильтре
 * сам, даже пока в нём нет ни одного двигателя (владелец 16.09). Без справочника ступени живут
 * на том, что несут строки. `selection` нужен только ступени «Дата этапа»: она считает даты
 * в границах выбранных этапов.
 */
export function engineFacets(
  types?: readonly EngineFactoryStageTypeRef[],
  stageTemplates?: readonly RepairStageTemplate[],
  selection?: EngineFacetSelection,
): readonly EngineFacetDescriptor[] {
  // Выбранные в «Истории» этапы сужают набор дат ступени «Дата этапа»: «Сборка» + день —
  // это «прошёл сборку в этот день», а не «когда-то прошёл сборку и в этот день был где-то ещё».
  const pickedCodes = pickedStageCodes(selection);
  // Виды работ в порядке справочника (ранний → поздний); в ряду этапов они идут наоборот.
  return [
    {
      kind: 'values',
      id: 'customer',
      // Владелец 02.10.2026: в фильтрах одно слово — «Заказчик» (сущность
      // и колонки при этом называются как раньше).
      label: 'Заказчик',
      valueOf: (e) => {
        const id = text(e.customerId);
        const label = text(e.customerName);
        if (!id && !label) return NO_VALUE;
        return { value: id || `name:${label.toLowerCase()}`, label: label || 'без названия' };
      },
    },
    {
      kind: 'values',
      id: 'contract',
      label: 'Контракт',
      // Владелец 02.11.2026: договор состоит из основного договора и ДС, двигатель сидит
      // на конкретной секции — и в ступени нужно уметь выбрать «договор» и «договор — ДС 2».
      // У двигателя на ДС два значения: весь договор (главное) и само ДС (`values` — строка
      // подходит по любому из них). Выбор договора оставляет все его двигатели, выбор ДС —
      // только двигатели этого соглашения.
      valueOf: (e) => {
        const id = text(e.contractId);
        const label = text(e.contractName);
        if (!id && !label) return NO_VALUE;
        const contractValue = id || `name:${label.toLowerCase()}`;
        const contractLabel = label || 'без номера';
        const section = canonicalContractSectionKey(e.contractSectionNumber);
        if (!isContractAddonToken(section)) return { value: contractValue, label: contractLabel };
        const sectionValue = `${contractValue}::${section}`;
        return {
          value: contractValue,
          label: contractLabel,
          values: [sectionValue],
          extraLabels: { [sectionValue]: `${contractLabel} — ${section}` },
        };
      },
    },
    {
      // Вид двигателя — ГОЗ или гражданский (владелец 18.11.2026). Раньше вид жил только
      // в договоре, и в списке двигателей его не было: отобрать «военку/гражданку» по
      // двигателям было нечем. Считает вид `listEngines` по общему правилу
      // `resolveEngineKind` (договор → карточка → контрагент), а ступень только показывает
      // и отбирает — второго источника правды тут быть не должно.
      //
      // Ступень — из общего конструктора `engineKindFacetDescriptor`: подпись, ряд значений
      // и «вид не задан» должны быть одинаковыми во всех списках (промт КАРМАНА #163).
      ...engineKindFacetDescriptor<EngineListItem>({ kindOf: (e) => e.kind }),
    } as EngineFacetDescriptor,
    {
      kind: 'values',
      id: 'brand',
      label: 'Марка',
      valueOf: (e) => {
        const id = text(e.engineBrandId);
        const label = text(e.engineBrand);
        if (!id && !label) return NO_VALUE;
        return { value: id || `name:${label.toLowerCase()}`, label: label || 'без марки' };
      },
    },
    {
      kind: 'values',
      id: 'arrivalYear',
      label: 'Год прихода',
      valueOf: (e) => {
        const ms = timestampMs(e.arrivalDate);
        if (ms == null) return NO_VALUE;
        const year = String(new Date(ms).getFullYear());
        return { value: year, label: year };
      },
    },
    {
      kind: 'values',
      id: 'arrival',
      // Повторный заезд (владелец 22.09.2026): в отчёте один и тот же номер приходит строкой
      // свежего заезда и строками архивных, и без этой ступени сводка двоится. Роль берём из
      // строки — считает её список целиком, по соседям с тем же номером.
      label: 'Заезд',
      // Место заезда строка несёт целиком, ступени нужна только роль; заезда нет — двигатель
      // с этим номером один, и это «единственный», а не пропуск ступени.
      valueOf: (e) => {
        const role: ArrivalRole = e.arrival?.role ?? 'single';
        return { value: role, label: ARRIVAL_LABELS[role] };
      },
      options: ARRIVAL_STAGE_ORDER.map((role) => ({ value: role, label: ARRIVAL_LABELS[role] })),
    },
    {
      kind: 'values',
      id: 'completenessAct',
      label: 'Акт комплектности',
      valueOf: (e) => (e.hasCompletenessAct === true ? { value: 'yes', label: 'заполнен' } : { value: 'no', label: 'не заполнен' }),
    },
    {
      kind: 'values',
      id: 'presence',
      label: 'На заводе',
      // Владелец 09.12.2026 (голосовой): ступень «Где двигатель» переименована в
      // «На заводе» и оставила ОДИН вариант — «на заводе» со счётчиком.
      //
      // Счётчик считает ДОМЕН (`isEngineAtPlant`) — по ИСТОРИИ этапов: заезд есть,
      // отгрузки после заезда нет. Раньше ступень делила ВСЕ двигатели надвое
      // («отгружен»/«на заводе») по одному признаку «есть ли дата отгрузки», и в
      // «на заводе» попадали и те, кто на завод не приезжал, и те, кого уже
      // отгрузили. Отдельного варианта «отгружен» больше нет: отгрузку видно по
      // ступени «Дата отгрузки» и по этапу «Отгрузка двигателя заказчику» в
      // ступени «Этапы и место» — это тот же вопрос, но названный прямо.
      valueOf: (e) => (isEngineAtPlant(e) ? { value: 'on_site', label: 'на заводе' } : NO_VALUE),
      // Ряд значений задан явно: плашка «на заводе» видна всегда, даже когда таких
      // двигателей нет (счётчик 0), — иначе вариант исчезал бы из панели.
      options: [{ value: 'on_site', label: 'на заводе' }],
    },
    {
      kind: 'values',
      id: 'scrap',
      label: 'Утиль',
      valueOf: (e) => (e.isScrap === true ? { value: 'yes', label: 'утиль' } : { value: 'no', label: 'не утиль' }),
    },
    {
      kind: 'values',
      id: 'reclamation',
      label: 'Рекламация',
      // Все варианты рекламации — в одной ступени (промт КАРМАНА #277): отдельные ступени
      // «Дата приёмки рекламации» и «Дата отправки по рекламации» уходят под спойлер, и
      // варианты рекламации должны быть видны здесь: «рекламационный / обычный», плюс
      // «принят по рекламации» и «отправлен по рекламации» — по датам карточки.
      valueOf: (e) => {
        const isReclamation = e.isReclamation === true;
        const values: string[] = [];
        if (timestampMs(e.reclamationAcceptedDate) != null) values.push('accepted');
        if (timestampMs(e.reclamationShippedDate) != null) values.push('shipped');
        return {
          value: isReclamation ? 'yes' : 'no',
          label: isReclamation ? 'рекламационный' : 'обычный',
          ...(values.length > 0 ? { values } : {}),
        };
      },
      options: RECLAMATION_FACET_OPTIONS,
    },
    {
      kind: 'values',
      id: 'defectAct',
      label: 'Акт дефектовки',
      valueOf: (e) => (e.hasDefectAct === true ? { value: 'yes', label: 'заполнен' } : { value: 'no', label: 'не заполнен' }),
    },
    {
      kind: 'values',
      id: 'productType',
      // Вид экземпляра карточки (нитка «карточка продукции», Э4): раздел
      // «Двигатели» стал разделом «Продукция», и «Изделия» — это фильтр вида
      // внутри него, а не отдельный раздел.
      //
      // ПУСТОЕ значение — это ДВИГАТЕЛЬ (правило домена `productCard.ts`:
      // карточки, заведённые до 17.12.2026, — это двигатели, и трактовать их
      // иначе значило бы переписать живую историю завода). Поэтому отдельного
      // значения «вид не задан» тут нет — в отборе «двигатель» это и есть
      // пустое значение вида.
      label: 'Вид продукции',
      valueOf: (e) => {
        const type = productCardTypeOf({ productType: e.productType });
        return { value: type, label: PRODUCT_CARD_TYPE_LABELS[type] };
      },
    },
    {
      kind: 'values',
      id: 'status',
      // Стадия ремонта — последний выставленный флаг по порядку жизненного цикла, а не набор
      // галочек: оператор спрашивает «где двигатель сейчас», и двух ответов тут быть не должно.
      label: 'Стадия ремонта',
      valueOf: (e) => {
        const flags = e.statusFlags ?? {};
        for (const code of ENGINE_STATUS_STAGE_ORDER) {
          if (flags[code] === true) return { value: code, label: STATUS_LABELS[code] ?? code };
        }
        return { value: 'none', label: 'без стадии' };
      },
    },
    {
      kind: 'values',
      id: 'repairDeadline',
      label: 'Срок ремонта',
      valueOf: (e) => {
        const key = repairDeadlineKey(e);
        return { value: key, label: REPAIR_DEADLINE_LABELS[key] };
      },
      // Ряд полный: «горящих» может не быть ни одного, и ступень, собранная по строкам, в такой
      // день исчезала бы из фильтра — оператор решил бы, что фильтра нет вовсе.
      options: REPAIR_DEADLINE_ORDER.map((key) => ({ value: key, label: REPAIR_DEADLINE_LABELS[key] })),
    },
    {
      kind: 'values',
      id: 'workshop',
      label: 'Цех',
      valueOf: (e) => {
        const id = text(e.workshopId);
        const label = text(e.workshopName);
        if (!id && !label) return { value: 'none', label: 'без цеха' };
        return { value: id || `name:${label.toLowerCase()}`, label: label || 'без названия' };
      },
    },
    {
      kind: 'dateRange',
      id: 'arrivalDate',
      label: 'Дата прихода',
      dateOf: (e) => timestampMs(e.arrivalDate),
    },
    {
      kind: 'dateRange',
      id: 'defectDate',
      label: 'Дата дефектовки',
      dateOf: (e) => timestampMs(e.defectDate),
    },
    {
      kind: 'dateRange',
      id: 'shippingDate',
      label: 'Дата отгрузки',
      dateOf: (e) => timestampMs(e.shippingDate),
    },
    // Приёмка по рекламации — отдельная дата карточки (не стадия ремонта): по ней считают,
    // сколько рекламаций приняли за месяц и какие именно.
    {
      kind: 'dateRange',
      id: 'reclamationAccepted',
      label: 'Дата приёмки рекламации',
      dateOf: (e) => timestampMs(e.reclamationAcceptedDate),
    },
    // Отправка по рекламации — симметричная приёмке дата (владелец 13.11.2026): сколько
    // двигателей уехало заказчику после ремонта по рекламации за месяц и какие именно.
    {
      kind: 'dateRange',
      id: 'reclamationShipped',
      label: 'Дата отправки по рекламации',
      dateOf: (e) => timestampMs(e.reclamationShippedDate),
    },
    // Даты стадий карточки (B2 программы осень-2026): отчёт «Двигатели» отбирает по ним
    // «ремонт начат в периоде» и «отремонтированы в периоде» — исторически, включая отгруженные.
    {
      kind: 'dateRange',
      id: 'repairStartedDate',
      label: 'Начало ремонта',
      dateOf: (e) => engineStatusDate(e, 'status_repair_started'),
    },
    {
      kind: 'dateRange',
      id: 'repairedDate',
      label: 'Окончание ремонта',
      dateOf: (e) => engineStatusDate(e, 'status_repaired'),
    },
    {
      kind: 'values',
      // «История» — БЕЗ привязки к дате (владелец 01.10.2026, подписи «Все этапы» с 12.10.2026
      // и «История» с 19.10.2026): двигатель, у которого такой этап проходил в любой момент.
      // Прежние четыре ступени («Последнее событие», «Дата события», «Последний этап работ»,
      // «Дата этапа работ») отвечали на разные вопросы об одном и том же и взаимоисключали друг
      // друга: движок считает их независимыми, а оператор выбирал одну и получал пустой список.
      id: 'hasStage',
      label: 'История',
      valueOf: (e) => {
        // Служебный этап (заведение карточки) — не этап ремонта: в ступени «История»
        // его нет, и двигатель, у которого он один, попадает в «этапов нет», а не
        // пропадает из выборки совсем (решение владельца 02.11.2026).
        const codes = (e.stageCodes ?? []).filter(
          (c: string) => stageByCode(c, stageTemplates) !== null && !isServiceStageCode(c),
        );
        const first = codes[0];
        if (first === undefined) return { value: 'none', label: 'этапов нет' };
        // Главное значение — первый по порядку линейки (подпись ступени), а `values`
        // отдаёт ВСЕ этапы двигателя: ступени «есть этап» нужна любая комбинация, иначе
        // выбор «Сборка» отбирал бы только тех, у кого сборка — последний этап.
        //
        // Плюс равные этапы (приёмка по рекламации = приёмка): движок, прошедший приёмку
        // по рекламации, попадает под отбор «приёмка двигателя на завод» (владелец
        // 11.11.2026). Ответ — односторонний: обычная приёмка под «приёмку по
        // рекламации» не попадает.
        return {
          value: 'stage:' + first,
          label: stageByCode(first, stageTemplates)!.name,
          values: codes.flatMap((c: string) => [
            'stage:' + c,
            ...stageAnsweringAliases(c).map((eq) => 'stage:' + eq),
          ]),
        };
      },
      options: engineStageFacetOptions(types, stageTemplates),
    },
    // Ступени «Последний этап» (по `lastStageCode`) здесь больше нет — снята 07.10.2026
    // решением владельца: она отвечала «где двигатель» одной последней строкой этапов и
    // рядом с «Этапом на заводе» (ниже) читалась как второй ответ на тот же вопрос, причём
    // молча другой (не видит ни утиль, ни возвраты, ни акты). Полное движение — «Этап на
    // заводе»; отбор по прохождению этапов когда-либо — «История».
    {
      kind: 'dateRange',
      // Дата КОНКРЕТНОГО прохода (владелец 19.10.2026): двигатель попадает в день D, если
      // любой его этап был в D, — а не только последний. Отбор по `lastStageAt` отвечал
      // «где он сейчас», и двигатель, прошедший укладку в понедельник и обкатку в среду,
      // на вопрос «кто укладывал в понедельник» не находился.
      id: 'stageDate',
      label: 'Дата этапа',
      dateOf: (e) => timestampMs(e.lastStageAt),
      datesOf: (e) => stagePassageDates(e, pickedCodes),
    },
    {
      kind: 'values',
      id: 'factoryStage',
      // «Текущее состояние» (бывш. «Этап на заводе» → «Где сейчас?» с 14.10.2026,
      // переименование 19.10.2026) — место двигателя, КРОМЕ этапа ремонта: утиль,
      // отремонтирован, виды работ, акты, ремонт начат, пришёл.
      // Справочник нужен и здесь: ключ этапа работ без кода (старые строки) сходится с
      // ключом отчёта только через него, а полный ряд видов работ — из него же.
      //
      // Этап ремонта отсюда убран (промт КАРМАНА #181): он жил ещё и в ступени «Этап
      // ремонта», и в «Сейчас на заводе» один и тот же этап выводился в выпадающем
      // списке дважды — второй раз нерабочим нулём. Теперь этап ремонта — отдельная
      // ступень «Этап ремонта» (см. ниже), а «Текущее состояние» отвечает за остальные
      // места. Старый выбор этапа в «Текущем состоянии» переезжает в «Этап ремонта»
      // сам — `migrateEngineFacetSelection`.
      label: 'Текущее состояние',
      valueOf: (e) => {
        const s = engineFactoryStage(e, types, stageTemplates);
        // Этап ремонта — ступени «Этап ремонта»: здесь его нет, иначе этап выводился бы
        // в двух выпадающих списках сразу.
        if (s.key.startsWith('stage:')) return NO_VALUE;
        return { value: s.key, label: s.label };
      },
      options: factoryStageFilterOptions(types, stageTemplates),
    },
    {
      kind: 'values',
      // «Этап ремонта» (промт КАРМАНА #181) — на каком этапе ремонта двигатель СЕЙЧАС.
      // Раньше отбора по этапу в списке двигателей не было вовсе: были «Стадия ремонта»
      // (стадии жизненного цикла по флагам карточки) и «Срок ремонта» (дедлайн) — а этап
      // ремонта жил только внутри «Текущего состояния» и «Истории», вперемешку с видами
      // работ и состояниями карточки. Теперь это отдельная ступень со своим рядом
      // значений из справочника шаблонов.
      //
      // Значение ступени — `repair:<код>` (своё пространство имён): «История» отвечает
      // на другой вопрос («проходил ли этап когда-то»), и смешивать их в одном отборе
      // нельзя. Отбор по равным этапам сохранён: выбранная «приёмка» ловит и приезд по
      // рекламации (владелец 11.11.2026).
      id: 'repairStage',
      label: 'Этап ремонта',
      valueOf: (e) => {
        // Этап строки: у прохода отчёта «Сейчас на заводе» — свой (`rowStageCode`), у
        // двигателя — последний этап единого списка. Служебный этап (заведение карточки)
        // этапом ремонта не является.
        const raw = String(e.rowStageCode ?? e.lastStageCode ?? '').trim().toLowerCase();
        if (!raw || isServiceStageCode(raw)) return NO_VALUE;
        const value = repairStageValue(raw);
        if (!value) return NO_VALUE;
        const aliases = stageAnsweringAliases(raw);
        return {
          value,
          label: stageByCode(raw, stageTemplates)?.name ?? raw,
          ...(aliases.length > 0 ? { values: aliases.map((eq) => repairStageValue(eq) ?? `repair:${eq}`) } : {}),
        };
      },
      options: repairStageFacetOptions(stageTemplates),
    },
  ];
}

/**
 * Ступени, уходящие под спойлер панели фильтров списка двигателей (промт КАРМАНА #277).
 *
 * Владелец: «в принципе, это всё можно убрать, или, по крайней мере, скрыть под спойлер,
 * чтобы не мешало». В основном ряду кнопок их нет — они открываются одной кнопкой внутри
 * уже раскрытой панели, а выбранные их значения видны сразу (иначе оператор не поймёт,
 * почему список короче).
 *
 * Ступени «Повторный заход» больше нет вовсе (владелец 22.12.2026): повторы только
 * показываются числами — пометка «повторов N» у своих этапов и общий итог списка, —
 * но список и остальные ступени они не сужают.
 */
export const ENGINE_LIST_SECONDARY_FACET_IDS: ReadonlySet<EngineFacetId> = new Set<EngineFacetId>([
  'arrival', // Заезд
  'reclamationAccepted', // Дата приёмки рекламации
  'reclamationShipped', // Дата отправки по рекламации
  'repairStartedDate', // Начало ремонта
  'repairedDate', // Окончание ремонта
]);

/**
 * Ступени СПИСКА двигателей (промт КАРМАНА #277).
 *
 * Отличие от `engineFacets()` (того набора, которым живёт отчёт «Сейчас на заводе»):
 * - вместо трёх ступеней об этапах («История», «Этап ремонта», «Текущее состояние») —
 *   ОДНА объединённая ступень «Этапы и место»;
 * - шесть лишних ступеней уходят под спойлер.
 *
 * Отчёт «Сейчас на заводе» на своём наборе остаётся: там ступень «Этап ремонта» отбирает
 * этап САМОЙ строки-прохода, а «Текущее состояние» — место двигателя, и сводить их в
 * одну ступень там не просили (промт КАРМАНА #277 — про список двигателей).
 */
export function engineListFacets(
  types?: readonly EngineFactoryStageTypeRef[],
  stageTemplates?: readonly RepairStageTemplate[],
  selection?: EngineFacetSelection,
  opts?: { nowMode?: boolean },
): readonly EngineFacetDescriptor[] {
  const base = engineFacets(types, stageTemplates, selection);
  const out: EngineFacetDescriptor[] = [];
  for (const facet of base) {
    if (facet.id === 'hasStage') {
      // На месте «Истории» встаёт объединённая ступень — рядом с «Датой этапа», как
      // прежде стояли ступени этапов.
      out.push(mergedStageFacet(types, stageTemplates, opts));
      continue;
    }
    // «Этап ремонта» и «Текущее состояние» поглощены объединённой ступенью.
    if (facet.id === 'repairStage' || facet.id === 'factoryStage') continue;
    out.push(ENGINE_LIST_SECONDARY_FACET_IDS.has(facet.id) ? { ...facet, secondary: true } : facet);
  }
  return out;
}

/** Ступени списка двигателей — для санитайзера, счётчика и мест, где виды работ не нужны. */
export const ENGINE_FACETS: readonly EngineFacetDescriptor[] = engineListFacets();

const SELECTION = (selection: EngineFacetSelection): FacetSelection => selection as FacetSelection;

export function engineFacetById(id: string): EngineFacetDescriptor | undefined {
  return ENGINE_FACETS.find((f) => f.id === id);
}

export function engineFacetRangeOf(selection: EngineFacetSelection, id: EngineFacetId): EngineFacetDateRange | null {
  return facetRangeOf(SELECTION(selection), id);
}

export function engineFacetIsActive(selection: EngineFacetSelection, id: EngineFacetId): boolean {
  return facetIsActive(ENGINE_FACETS, SELECTION(selection), id);
}

export function applyEngineFacets(
  engines: readonly EngineListItem[],
  selection: EngineFacetSelection,
  types?: readonly EngineFactoryStageTypeRef[],
  stageTemplates?: readonly RepairStageTemplate[],
  opts?: { nowMode?: boolean },
): EngineListItem[] {
  return applyFacets(engineListFacets(types, stageTemplates, selection, opts), engines, SELECTION(selection));
}

export function engineFacetOptions(
  engines: readonly EngineListItem[],
  selection: EngineFacetSelection,
  facetId: EngineFacetId,
  types?: readonly EngineFactoryStageTypeRef[],
  stageTemplates?: readonly RepairStageTemplate[],
  opts?: { nowMode?: boolean },
): EngineFacetOption[] {
  return facetOptions(
    engineListFacets(types, stageTemplates, selection, opts),
    engines,
    SELECTION(selection),
    facetId,
  );
}

export function toggleEngineFacetValue(
  selection: EngineFacetSelection,
  facetId: EngineFacetId,
  value: string,
): EngineFacetSelection {
  return toggleFacetValue(SELECTION(selection), facetId, value) as EngineFacetSelection;
}

export function clearEngineFacet(selection: EngineFacetSelection, facetId: EngineFacetId): EngineFacetSelection {
  return clearFacet(SELECTION(selection), facetId) as EngineFacetSelection;
}

export function setEngineFacetDateBound(
  selection: EngineFacetSelection,
  facetId: EngineFacetId,
  edge: 'from' | 'to',
  value: string,
): EngineFacetSelection {
  return setFacetDateBound(SELECTION(selection), facetId, edge, value) as EngineFacetSelection;
}

export function activeEngineFacetCount(selection: EngineFacetSelection): number {
  return activeFacetCount(ENGINE_FACETS, SELECTION(selection));
}

export function sanitizeEngineFacetSelection(raw: unknown): EngineFacetSelection {
  return sanitizeFacetSelection(ENGINE_FACETS, raw) as EngineFacetSelection;
}
