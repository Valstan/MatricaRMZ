import { retargetStageSelection, type EngineFacetSelection } from './engineListFacets.js';

/**
 * Шаблон фильтров списка двигателей (промт КАРМАНА #181; режим списка — промт КАРМАНА #493).
 *
 * Шаблон хранит: значения выбранных ступеней, перечень ВКЛЮЧЁННЫХ ступеней, перечень
 * ОТКЛЮЧЁННЫХ фильтров и РЕЖИМ списка. Всё это — параметры фильтра, а не выбранные
 * данные из базы.
 *
 * Режим добавлен 01.12.2026: список двигателей умеет срез «Сейчас на заводе» (`atPlantOnly`
 * в состоянии списка), и он меняет ИСТОЧНИК строк — список показывает только тех, кто сейчас
 * на заводе, и считает текущий заезд. Без режима в шаблоне шаблон «Сейчас на заводе» сохранить
 * было нельзя: сохранялся набор ступеней, а срез не восстанавливался.
 *
 * Отдельно и по воле владельца: выбор ЗАКАЗЧИКА и ДОГОВОРА в шаблон НЕ тащат. Это данные
 * из базы (конкретный контрагент, конкретный договор), а не параметры фильтра: по шаблону
 * список должен открываться по всем заказчикам и всем договорам.
 */

export const ENGINE_LIST_TEMPLATE_EXCLUDED_FACETS = ['customer', 'contract'] as const;

/**
 * Режим списка, который помнит шаблон.
 *
 * `all` — весь список (режим выключен); `atPlant` — срез «Сейчас на заводе».
 * Значение едет в шаблоне отдельным полем `mode`, а не внутри значений ступеней: режим —
 * это НЕ ступень отбора, и санитайзеры фильтров его бы отбросили.
 */
export type EngineListTemplateMode = 'all' | 'atPlant';

/** Режим шаблона по умолчанию: список без среза. */
export const ENGINE_LIST_TEMPLATE_MODE_ALL: EngineListTemplateMode = 'all';

/** Режим шаблона «Сейчас на заводе». */
export const ENGINE_LIST_TEMPLATE_MODE_AT_PLANT: EngineListTemplateMode = 'atPlant';

/**
 * Название главного шаблона — «чистый лист» (владелец 01.12.2026: «назовите его сами»).
 *
 * Коротко, читается на кнопке планшета и сразу говорит «без отбора». Это НЕ запись в базе:
 * такой шаблон есть всегда, удалить его нельзя, и он снимает все фильтры и сбрасывает режим.
 */
export const ENGINE_LIST_TEMPLATE_ALL_NAME = 'Все';

export type EngineListTemplatePayload = {
  /** Значения ступеней: id ступени → выбранные значения (или период). */
  filters: Record<string, unknown>;
  /** Какие ступени шаблон включает. */
  enabled: string[];
  /** Перечень отключённых фильтров (ступени, в шаблон не вошедшие). */
  disabled: string[];
  /**
   * Режим списка: `all` — весь список, `atPlant` — срез «Сейчас на заводе».
   * Не задан — считаем `all` (шаблон сохранён до 01.12.2026, режима в нём не было).
   */
  mode?: EngineListTemplateMode | undefined;
};

/**
 * Шаблон, пришедший из хранилища: режим приходит строкой (его никто не проверял), и
 * приводится к канону тут. Значения ступеней — как в собранном шаблоне.
 */
export type StoredEngineListTemplatePayload = Omit<EngineListTemplatePayload, 'mode'> & {
  mode?: string | undefined;
};

/** Отбор, который в шаблон не тащат (владелец: по шаблону — все заказчики и договоры). */
export function isTemplateExcludedFacet(facetId: string): boolean {
  return (ENGINE_LIST_TEMPLATE_EXCLUDED_FACETS as readonly string[]).includes(facetId);
}

/** Режим шаблона: неизвестное и отсутствующее значение — «весь список». */
export function engineListTemplateModeOf(
  payload: { mode?: string | undefined } | null | undefined,
): EngineListTemplateMode {
  return payload?.mode === ENGINE_LIST_TEMPLATE_MODE_AT_PLANT
    ? ENGINE_LIST_TEMPLATE_MODE_AT_PLANT
    : ENGINE_LIST_TEMPLATE_MODE_ALL;
}

/**
 * Собрать содержимое шаблона из текущего отбора списка.
 *
 * `knownFacetIds` — ступени списка (все, что знает список): из них считается перечень
 * отключённых фильтров — те ступени, что в шаблон не вошли.
 *
 * `opts.mode` — режим списка, который шаблон помнит (промт КАРМАНА #493). Без него
 * собирается шаблон «без среза» — как это было до 01.12.2026.
 */
export function buildEngineListTemplatePayload(
  selection: EngineFacetSelection,
  knownFacetIds: readonly string[],
  opts?: { mode?: EngineListTemplateMode },
): EngineListTemplatePayload {
  const filters: Record<string, unknown> = {};
  for (const [facetId, value] of Object.entries(selection ?? {})) {
    if (isTemplateExcludedFacet(facetId)) continue;
    if (value == null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    filters[facetId] = value;
  }
  const enabled = Object.keys(filters);
  const enabledSet = new Set(enabled);
  const disabled = knownFacetIds.filter((id) => !enabledSet.has(id));
  const mode = opts?.mode === ENGINE_LIST_TEMPLATE_MODE_AT_PLANT
    ? ENGINE_LIST_TEMPLATE_MODE_AT_PLANT
    : ENGINE_LIST_TEMPLATE_MODE_ALL;
  return { filters, enabled, disabled, mode };
}

/** Отбор и режим, восстановленные из шаблона. */
export type AppliedEngineListTemplate = {
  /** Значения ступеней (заказчик и договор — пусты, см. `applyEngineListTemplatePayload`). */
  selection: EngineFacetSelection;
  /** Режим списка: `all` или `atPlant`. */
  mode: EngineListTemplateMode;
};

/**
 * Отбор списка из шаблона: значения шаблона и НИЧЕГО сверх них — заказчик и договор
 * после применения пусты (владелец: «в шаблоне нет выбранного заказчика и договора»).
 *
 * Возвращаются ОБА состояния — ступени и режим (промт КАРМАНА #493): шаблон «Сейчас на
 * заводе» обязан вернуть срез целиком, а не только набор ступеней.
 */
export function applyEngineListTemplatePayload(payload: StoredEngineListTemplatePayload): AppliedEngineListTemplate {
  const selection: EngineFacetSelection = {};
  for (const [facetId, value] of Object.entries(payload?.filters ?? {})) {
    if (isTemplateExcludedFacet(facetId)) continue;
    if (value == null) continue;
    selection[facetId as keyof EngineFacetSelection] = value as Exclude<EngineFacetSelection[keyof EngineFacetSelection], undefined>;
  }
  const mode = engineListTemplateModeOf(payload);
  // Смысл строки этапа зависит от режима (владелец 05.12.2026): в режиме «Сейчас на
  // заводе» этап значит «стоит СЕЙЧАС» (`stageNow:`), иначе — «проходил когда-то»
  // (`stage:`). Шаблон, сохранённый в одном режиме, применённый в другом, должен
  // сохранять тот же ЭТАП — поэтому значения приводятся к режиму шаблона.
  return { selection: retargetStageSelection(selection, mode === ENGINE_LIST_TEMPLATE_MODE_AT_PLANT), mode };
}
