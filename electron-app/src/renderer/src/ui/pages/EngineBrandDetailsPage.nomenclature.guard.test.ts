import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * ПОЗИЦИЯ НОМЕНКЛАТУРЫ МАРКИ — хук карточки марки (нитка «карточка продукции»,
 * шаг Э3.2).
 *
 * Заказ владельца 17.12.2026: «в карточке двигателя выбирать не только марку
 * двигателя но и другие типы номенклатуры» ⇒ марка должна быть позицией
 * номенклатуры. Уже существующих марок позицию заводит бэкофилл (Э3.1), а у
 * НОВЫХ марок её заводит карточка марки — иначе новая марка осталась бы без
 * позиции, и выбрать её в карточке экземпляра было бы нечего.
 *
 * Свойства сторожа:
 *  1) позиция — ЗЕРКАЛО существующей карточки марки: сначала ищем существующую
 *     (источник `engine_brand` + id марки), создаём только если её нет — вторая
 *     позиция той же марки завела бы дубль (владелец дубли в номенклатуре прямо
 *     запретил);
 *  2) создаём через `createNomenclatureRowForSource` с `sourceId` = id ЭТОЙ
 *     марки: общий сценарий создания позиции (`createNomenclatureLineFromPreset`)
 *     завёл бы НОВУЮ карточку марки — это вторая марка в справочнике;
 *  3) пресет марки НЕ входит в общий диалог создания позиции — по той же
 *     причине;
 *  4) сбой создания позиции не роняет сохранение марки: марка — главное,
 *     позиция — вспомогательное (и ошибка видна оператору).
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const BRAND_CARD = src('./EngineBrandDetailsPage.tsx');
const PRESETS = src('./nomenclatureDirectoryPresets.ts');
const CREATE_UTIL = src('../utils/createWarehouseNomenclatureFromDirectory.ts');

describe('карточка марки: позиция номенклатуры', () => {
  it('сначала ищет существующую позицию марки, создаёт только если её нет', () => {
    expect(BRAND_CARD).toContain("directoryKind: 'engine_brand'");
    expect(BRAND_CARD).toContain('directoryRefId: props.brandId');
    expect(BRAND_CARD).toContain('if (!existing?.ok) return existing?.error');
    expect(BRAND_CARD).toContain('if ((existing.rows ?? []).length > 0) return');
  });

  it('неудачная проверка не приводит к созданию (fail closed)', () => {
    // Если список позиций не прочитался (нет права `erp.dictionary.view`, нет
    // сети), создавать нельзя: каждый save марки пытался бы создать позицию, а
    // при `erp.dictionary.edit` без `.view` это был бы настоящий второй дубль.
    const body = BRAND_CARD.slice(
      BRAND_CARD.indexOf('async function ensureBrandNomenclaturePosition'),
      BRAND_CARD.indexOf('async function saveDescription'),
    );
    const checkAt = body.indexOf('if (!existing?.ok)');
    const createAt = body.indexOf('createNomenclatureRowForSource({');
    expect(checkAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(checkAt);
  });

  it('создаёт позицию с sourceId = id этой марки (не новой карточки марки)', () => {
    expect(BRAND_CARD).toContain('createNomenclatureRowForSource({');
    expect(BRAND_CARD).toContain('sourceId: props.brandId');
    // Общий сценарий создания позиции для марки использовать нельзя: он создаёт
    // НОВУЮ карточку-источник (вторая марка в справочнике).
    expect(BRAND_CARD).not.toContain('createNomenclatureLineFromPreset');
    expect(CREATE_UTIL).toContain("engine_brand: ['engine_brand']");
  });

  it('клиентская позиция марки помечена так же, как серверная (признак зеркала)', () => {
    // Одна и та же позиция должна выглядеть одинаково, кем бы ни была заведена:
    // серверный бэкофилл (Э3.1) пишет `source: 'engine_brand'` и `brandId`.
    expect(BRAND_CARD).toContain('source: WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_ENGINE_BRAND');
    expect(BRAND_CARD).toContain('brandId: props.brandId');
    expect(CREATE_UTIL).toContain('...(args.spec ?? {})');
  });

  it('пресет марки не в общем диалоге создания позиции', () => {
    expect(PRESETS).toContain('export const ENGINE_BRAND_PRESET');
    expect(PRESETS).toContain("itemType: 'engine_brand'");
    // Список пресетов диалога — отдельно: марки в нём быть не должно.
    const dialog = PRESETS.slice(
      PRESETS.indexOf('export const ALL_NOMENCLATURE_CREATE_PRESETS'),
      PRESETS.indexOf('/** Виды номенклатуры, доступные при создании позиции из заявки'),
    );
    expect(dialog).not.toContain('ENGINE_BRAND_PRESET');
  });

  it('сбой создания позиции не роняет сохранение марки, но виден оператору', () => {
    expect(BRAND_CARD).toContain('Марка сохранена, но позиция номенклатуры не создана');
  });
});
