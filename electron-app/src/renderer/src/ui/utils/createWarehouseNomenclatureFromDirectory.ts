import type { NomenclatureItemType, WarehouseLookupOption } from '@matricarmz/shared';

import type { NomenclatureCreateConfig } from '../pages/nomenclatureDirectoryPresets.js';

export async function createSourceEntityForDirectoryKind(kind: string, label: string): Promise<string | null> {
  const normalizedKind = String(kind ?? '').trim().toLowerCase();
  if (!normalizedKind) return null;
  const trimmedLabel = String(label ?? '').trim() || 'Новая позиция';
  // Услуга — строгая таблица `directory_services` за дверью `services.edit`: EAV-карточку
  // после флипа писателей (B5a-2 2b-2b) не заводим.
  if (normalizedKind === 'service') {
    const saved = await window.matrica.admin.services.save({ fields: { name: trimmedLabel } });
    return saved?.ok && saved.row?.id ? String(saved.row.id) : null;
  }
  // Карточка-источник инструмента — НАИМЕНОВАНИЕ (`tool_catalog`), а не экземпляр (`tool`).
  // Раньше здесь стоял `tool`, и кнопка «Создать инструмент» заводила сущность-экземпляр:
  // при обрыве до создания строки номенклатуры оставалась сирота, невидимая во всех списках
  // (одну такую сняли с прода — план tools-catalog-unify-2026-08-13, Ф1).
  const typeCandidates: Record<string, string[]> = {
    part: ['part'],
    tool: ['tool_catalog'],
    good: ['good', 'product'],
    service: ['service'],
    engine_brand: ['engine_brand'],
  };
  const candidates = typeCandidates[normalizedKind] ?? [normalizedKind];
  const typeList = await window.matrica.admin.entityTypes.list();
  if (!Array.isArray(typeList)) return null;
  const found = candidates
    .map((code) => typeList.find((row) => String(row.code ?? '').trim().toLowerCase() === code))
    .find(Boolean) as { id?: string } | undefined;
  const typeId = String(found?.id ?? '').trim();
  if (!typeId) return null;
  const created = await window.matrica.admin.entities.create(typeId);
  if (!created?.ok || !created.id) return null;
  const entityId = String(created.id);
  for (const attrCode of ['name', 'title', 'label']) {
    const setRes = await window.matrica.admin.entities.setAttr(entityId, attrCode, trimmedLabel);
    if (setRes?.ok) break;
  }
  return entityId;
}

export type CreateNomenclatureLineFromPresetResult =
  /** `sourceId` — карточка-источник (`null` у видов, которые её не заводят: assembly/engine/…). */
  | { ok: true; nomenclatureId: string; sourceId: string | null }
  | { ok: false; error: string }
  | { ok: false; duplicateNomenclatureId: string; message: string };

function labelNorm(s: string | null | undefined) {
  return String(s ?? '').trim().toLowerCase();
}

function findNomenclatureGroupId(groups: WarehouseLookupOption[] | undefined, exactLabels: string[]): string | null {
  const rows = groups ?? [];
  for (const want of exactLabels) {
    const t = labelNorm(want);
    const hit = rows.find((g) => labelNorm(g.label) === t);
    if (hit?.id) return String(hit.id);
  }
  return null;
}

/** Группа склада по виду справочника / типу позиции. Учитывает новые имена групп сидинга. */
export function pickWarehouseNomenclatureGroupId(
  groups: WarehouseLookupOption[] | undefined,
  directoryKind: string,
): string | null {
  const dk = String(directoryKind ?? '').trim().toLowerCase();
  if (dk === 'tool') {
    return findNomenclatureGroupId(groups, [
      'Закупка · Инструмент и оснастка',
      'Инструменты',
      'Инструмент и оснастка',
    ]);
  }
  if (dk === 'good' || dk === 'product') {
    return findNomenclatureGroupId(groups, [
      'Закупка · Товары',
      'Товары',
      'Готовая продукция',
      'Покупные комплектующие',
    ]);
  }
  if (dk === 'service') {
    return findNomenclatureGroupId(groups, [
      'Услуги · Собственные',
      'Услуги · Подрядчиков',
      'Услуги',
    ]);
  }
  if (dk === 'part') {
    return findNomenclatureGroupId(groups, [
      'Производство · Детали собственного изготовления',
      'Детали',
    ]);
  }
  if (dk === 'assembly') {
    return findNomenclatureGroupId(groups, [
      'Производство · Сборочные единицы (узлы)',
      'Сборочные единицы',
      'Узлы',
    ]);
  }
  if (dk === 'engine' || dk === 'engine_brand') {
    // Марка двигателя — та же позиция номенклатуры, что и двигатель: она лежит в
    // группе готовой продукции (шаблон `default_engine_brand` на сервере — с
    // источником `engine_brand`).
    return findNomenclatureGroupId(groups, [
      'Производство · Готовая продукция (двигатели)',
      'Готовая продукция',
      'Двигатели',
    ]);
  }
  if (dk === 'component') {
    return findNomenclatureGroupId(groups, [
      'Закупка · Покупные детали и комплектующие',
      'Комплектующие',
    ]);
  }
  if (dk === 'material') {
    return findNomenclatureGroupId(groups, [
      'Закупка · Материалы и сырьё',
      'Материалы',
    ]);
  }
  if (dk === 'consumable') {
    return findNomenclatureGroupId(groups, [
      'Закупка · Расходные материалы',
      'Расходники',
    ]);
  }
  return null;
}

/**
 * Deferred-create товаров/услуг: создание номенклатурной строки по пресету для УЖЕ
 * существующей source-сущности (группа/единица/шаблон резолвятся как в каталоге).
 * Вызывается из карточки на первом сохранении — «первый save дотягивает весь пресет».
 */
export async function createNomenclatureRowForSource(args: {
  directoryKind: string;
  createConfig: NomenclatureCreateConfig;
  displayName: string;
  sourceId: string | null;
  /** Артикул от оператора; пустая строка — осознанное «без артикула». Заглушки больше не штампуем. */
  article: string;
  /**
   * Дополнительные поля спеки позиции.
   *
   * Нужны, чтобы позиция-зеркало выглядела одинаково, кем бы она ни была
   * заведена: серверный бэкофилл марок пишет признак источника
   * (`source: 'engine_brand'`, `brandId`), и клиентская позиция марки должна
   * писать ТО ЖЕ — иначе одна и та же сущность получит два вида спеки, и
   * распознавание «это зеркало марки» (как у деталей) клиентские позиции не
   * увидит.
   */
  spec?: Record<string, unknown>;
}): Promise<{ ok: true; nomenclatureId: string } | { ok: false; error: string }> {
  const directoryKind = String(args.directoryKind ?? '').trim().toLowerCase();
  const displayName = String(args.displayName ?? '').trim();
  const createConfig = args.createConfig;
  const nameForRow = displayName || createConfig.name;

  const lookups = await window.matrica.warehouse.lookupsGet();
  if (!lookups?.ok) {
    return { ok: false, error: String(lookups?.error ?? 'не удалось загрузить справочники склада') };
  }
  const groups = lookups.lookups?.nomenclatureGroups as WarehouseLookupOption[] | undefined;
  const groupId =
    pickWarehouseNomenclatureGroupId(groups, directoryKind) ?? String(groups?.[0]?.id ?? '').trim();
  const unitId = String(lookups.lookups?.units?.[0]?.id ?? '').trim();
  if (!groupId || !unitId) {
    return { ok: false, error: 'Не найдены группа номенклатуры или единица измерения по умолчанию (Склад → Номенклатура).' };
  }

  const templatesRes = await window.matrica.warehouse.nomenclatureTemplatesList();
  if (!templatesRes?.ok) {
    return { ok: false, error: String(templatesRes?.error ?? 'не удалось загрузить шаблоны номенклатуры') };
  }
  const templates = (templatesRes.rows ?? []).map((row) => ({
    id: String((row as { id?: string }).id ?? ''),
    code: String((row as { code?: string }).code ?? '').trim().toLowerCase(),
    itemTypeCode: String((row as { itemTypeCode?: string }).itemTypeCode ?? '').trim().toLowerCase(),
    directoryKind: String((row as { directoryKind?: string }).directoryKind ?? '').trim().toLowerCase(),
  }));
  const itemTypeCode = String(createConfig.itemType ?? '').trim().toLowerCase() as NomenclatureItemType;
  const defaultCode = `default_${directoryKind}`;
  const bestTemplate =
    templates.find((t) => t.id && t.code === defaultCode) ??
    templates.find((t) => t.id && t.itemTypeCode === itemTypeCode && t.directoryKind === directoryKind) ??
    templates.find((t) => t.id && t.itemTypeCode === itemTypeCode && !t.directoryKind) ??
    templates.find((t) => t.id && !t.itemTypeCode && (t.directoryKind === directoryKind || !t.directoryKind)) ??
    null;
  if (!bestTemplate?.id) {
    return {
      ok: false,
      error: `Не найден шаблон номенклатуры для типа «${itemTypeCode}» и источника «${directoryKind}». Настройте шаблон в «Склад → Номенклатура».`,
    };
  }

  const created = await window.matrica.warehouse.nomenclatureUpsert({
    code: String(args.article ?? '').trim(),
    name: nameForRow,
    itemType: createConfig.itemType,
    category: createConfig.category,
    directoryKind: String(args.directoryKind ?? '').trim(),
    directoryRefId: args.sourceId,
    // Карточка-источник создана локально и на сервер приедет синхронизацией — имя шлём сразу,
    // иначе сервер отвергает создание «Источник … не найден», а локальная карточка остаётся
    // сиротой без позиции (так и появился «Новый инструмент» на проде).
    directoryRefName: nameForRow,
    groupId,
    unitId,
    specJson: JSON.stringify({ templateId: bestTemplate.id, propertyValues: {}, ...(args.spec ?? {}) }),
    isActive: true,
  });
  if (!created?.ok) {
    return { ok: false, error: String(created.error ?? 'не удалось создать позицию номенклатуры') };
  }
  if (!created.id) {
    return { ok: false, error: 'Не удалось создать позицию номенклатуры' };
  }
  return { ok: true, nomenclatureId: String(created.id) };
}

/**
 * Создание позиции как в каталоге номенклатуры: деталь через warehouse.nomenclatureDirectoryPartCreate, остальное — источник + warehouse.nomenclatureUpsert.
 */
export async function createNomenclatureLineFromPreset(args: {
  directoryKind: string;
  createConfig: NomenclatureCreateConfig;
  displayName: string;
  /** Артикул от оператора; пустая строка — осознанное «без артикула». Заглушки больше не штампуем. */
  article: string;
}): Promise<CreateNomenclatureLineFromPresetResult> {
  const directoryKind = String(args.directoryKind ?? '').trim().toLowerCase();
  const displayName = String(args.displayName ?? '').trim();
  const createConfig = args.createConfig;
  const nameForRow = displayName || createConfig.name;

  // Типы номенклатуры с отдельной карточкой-источником в справочнике.
  // Для остальных (assembly/engine/component/material/consumable) source-карточка не нужна —
  // позиция создаётся прямо в номенклатуре с указанным item_type, без directoryRefId.
  const KINDS_WITH_DIRECTORY_SOURCE = new Set(['part', 'tool', 'good', 'product', 'service', 'engine_brand']);

  let sourceId: string | null = null;
  if (directoryKind === 'part') {
    // Попытка ровно одна: раньше вторая имела смысл, потому что каждый заход штамповал
    // НОВЫЙ синтетический код и тем самым новый ключ дедупа. Теперь ключ — имя+артикул
    // от оператора, повтор дал бы ровно тот же отказ.
    const createdPart = await window.matrica.warehouse.nomenclatureDirectoryPartCreate({
      name: nameForRow,
      code: String(args.article ?? '').trim() || null,
    });
    if (createdPart?.ok && createdPart.part?.id) {
      sourceId = String(createdPart.part.id);
    } else {
      const rawErr = createdPart && 'error' in createdPart ? String(createdPart.error ?? '') : 'не удалось создать деталь';
      const duplicateMatch = rawErr.match(/duplicate part exists:\s*([0-9a-f-]{36})/i);
      if (!duplicateMatch?.[1]) {
        return { ok: false, error: rawErr };
      }
      const dupPartId = String(duplicateMatch[1]);
      // Если для дубликата уже есть позиция номенклатуры — открываем её, не плодим повтор.
      const existing = await window.matrica.warehouse.nomenclatureList({ directoryKind: 'part', directoryRefId: dupPartId, limit: 1 }).catch(() => null);
      const existingRow = (existing && existing.ok) ? (existing.rows ?? [])[0] ?? null : null;
      if (existingRow?.id) {
        return { ok: false, duplicateNomenclatureId: String(existingRow.id), message: rawErr };
      }
      // Дубликат-карточка есть, а номенклатуры для неё ещё нет («зомби»-запись после ранее
      // неуспешной попытки). Используем uuid дубликата как sourceId и продолжаем — после
      // v1.20.3 backend сам зеркалит запись из entities в directory_parts если надо.
      sourceId = dupPartId;
    }
  } else if (KINDS_WITH_DIRECTORY_SOURCE.has(directoryKind)) {
    sourceId = await createSourceEntityForDirectoryKind(directoryKind, nameForRow);
    if (!sourceId) {
      return { ok: false, error: `Не удалось создать карточку источника для «${directoryKind}». Проверьте типы справочников (например, «good» / «service») и права.` };
    }
  }
  // else (assembly/engine/component/material/consumable) — sourceId остаётся null,
  // позиция номенклатуры создаётся без directoryRefId.

  const created = await createNomenclatureRowForSource({
    directoryKind: args.directoryKind,
    createConfig,
    displayName: nameForRow,
    sourceId,
    article: String(args.article ?? '').trim(),
  });
  return created.ok ? { ...created, sourceId } : created;
}
