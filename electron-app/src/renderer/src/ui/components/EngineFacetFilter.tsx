import React, { useMemo } from 'react';

import {
  engineListFacets,
  type EngineFacetId,
  type EngineFacetSelection,
  type EngineFactoryStageTypeRef,
  type EngineListItem,
  type FacetDescriptor,
  type FacetSelection,
  type RepairStageTemplate,
} from '@matricarmz/shared';

import { FacetFilter } from './FacetFilter.js';

/**
 * Ступени со справочниками: ряд этапов полный, а не «что встретилось».
 *
 * Ступени — из `engineListFacets` (промт КАРМАНА #277): одна ступень по этапам вместо
 * трёх, лишние ступени помечены как спойлерные (`secondary`) и уходят из основного ряда
 * кнопок, но остаются в наборе — значит, их выбор виден плашками, а счётчик активных
 * ступеней на кнопке «Фильтры» считает и их.
 */
function useEngineFacetDescriptors(
  types: readonly EngineFactoryStageTypeRef[] | undefined,
  stageTemplates: readonly RepairStageTemplate[] | undefined,
  selection: EngineFacetSelection,
  nowMode: boolean,
) {
  return useMemo(
    () =>
      engineListFacets(types, stageTemplates, selection, { nowMode }) as readonly FacetDescriptor<EngineListItem>[],
    [types, stageTemplates, selection, nowMode],
  );
}

/**
 * Панель ступеней списка двигателей поверх общего `FacetFilter`. Стоит **под тулбаром** (владелец
 * 25.11.2026: «кнопка „Фильтры“ в верхней панели управляющих кнопок; свёрнутая панель исчезает
 * совсем»).
 *
 * Панель открывается и сворачивается кнопкой «Фильтры» в тулбаре (промт КАРМАНА #151).
 * Раскрытость живёт в общем сторе (`hooks/facetPanelStore.ts`) по `usageKey` — там же, откуда её
 * читает кнопка в тулбаре, поэтому экрану знать о ней не надо и своего состояния он не заводит.
 */
export function EngineFacetFilter(props: {
  engines: readonly EngineListItem[];
  selection: EngineFacetSelection;
  fields: EngineFacetId[];
  types?: readonly EngineFactoryStageTypeRef[];
  stageTemplates?: readonly RepairStageTemplate[];
  /** Ступени, спрятанные целиком (нет в ряду кнопок и в панелях): «Дата этапа» при активном «Текущем состоянии». */
  hiddenFields?: readonly EngineFacetId[];
  /** Ключ списка для рейтинга ступеней: ряд кнопок у каждого списка свой. */
  usageKey?: string;
  /**
   * Режим ступени «Этапы и место» (владелец 05.12.2026): включён ⇒ строка этапа значит
   * «стоит СЕЙЧАС» (`stageNow:`), выключен ⇒ «проходил когда-то» (`stage:`).
   */
  nowMode?: boolean;
  /**
   * Шапка ступени — переключатель режима (владелец 05.12.2026: «нужно просто сделать
   * вверху этого списка один большой переключатель, сейчас на заводе»).
   */
  stepHeader?: (facetId: string) => React.ReactNode;
  /**
   * Статистика списка — «Всего: N · Показано: M» (владелец 10.12.2026): живёт в ряду панели,
   * после плашек и кнопки «Ещё». `total` — строк всего (до отбора), `shown` — строк после.
   */
  count?: { total?: number | null; shown: number; extra?: React.ReactNode };
  onChangeSelection: (next: EngineFacetSelection) => void;
  onChangeFields: (next: EngineFacetId[]) => void;
  onReset: () => void;
}) {
  const facets = useEngineFacetDescriptors(
    props.types,
    props.stageTemplates,
    props.selection,
    props.nowMode === true,
  );
  const visible = React.useMemo(
    () => (props.hiddenFields && props.hiddenFields.length > 0 ? facets.filter((f) => !(props.hiddenFields as readonly string[]).includes(f.id)) : facets),
    [facets, props.hiddenFields],
  );
  return (
    <FacetFilter<EngineListItem>
      facets={visible}
      rows={props.engines}
      selection={props.selection as FacetSelection}
      fields={props.fields}
      {...(props.usageKey !== undefined ? { usageKey: props.usageKey } : {})}
      // Пометка «сейчас N» у этапа — ПОДПИСЬ, а не кнопка: выбор «сейчас» делает
      // переключатель ступени (владелец 05.12.2026).
      nowBadge="label"
      {...(props.stepHeader ? { stepHeader: props.stepHeader } : {})}
      {...(props.count ? { count: props.count } : {})}
      onChangeSelection={(next) => props.onChangeSelection(next as EngineFacetSelection)}
      onChangeFields={(next) => props.onChangeFields(next as EngineFacetId[])}
      onReset={props.onReset}
    />
  );
}
