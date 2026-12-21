import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Э6.1 — складская позиция ИЗДЕЛИЯ (нитка «карточка продукции»).
 *
 * Позиция изделия — **зеркало карточки экземпляра**: `id` = id карточки,
 * `directory_kind='product'`, `directory_ref_id` = id карточки, `item_type='product'`,
 * `spec_json.source='product'`. Отдельной таблицы «изделия» нет, а складская единица
 * (остаток, движения) должна жить на позиции номенклатуры.
 *
 * Сторож держит контракт, который иначе разъедется молча:
 *  · дверь номенклатуры берёт имя изделия из САМОЙ карточки (а не из справочника
 *    товаров — изделие не товар, и фиктивная строка в `directory_goods` создала бы
 *    «товар» из изделия);
 *  · идемпотентность — по ссылке на карточку (`directory_ref_id`), а не по имени:
 *    переименование изделия не плодит вторую позицию;
 *  · зеркала изделий НЕ попадают в общий список номенклатуры и в пикеры (оператор выбрал бы
 *    зеркало чужой карточки, а остатки смешались бы);
 *  · хук в `applyPushBatch` срабатывает ПОСЛЕ коммита транзакции (позиция не должна
 *    потеряться при откате батча);
 *  · скрипт `reclassifyProductToPartItemType.ts` позиции изделий не переводит в «Деталь».
 *
 * Проверка по тексту, а не импортом `warehouseService`: он тянет половину приложения
 * (тот же приём, что у `mirrorTables.guard.test.ts`).
 */
function read(rel: string): string {
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), rel), 'utf8').replace(/\r\n/g, '\n');
}

const SERVICE = read('warehouseService.ts');
const PUSH = read('./sync/applyPushBatch.ts');
const RECLASSIFY = read('../scripts/reclassifyProductToPartItemType.ts');
const PAGE = read('../../../electron-app/src/renderer/src/ui/pages/NomenclatureDirectoryPage.tsx');

describe('Э6.1: складская позиция изделия — зеркало карточки', () => {
  it('сервис зеркала есть и держит контракт позиции', () => {
    expect(SERVICE).toContain('export async function ensureProductNomenclatureMirror');
    // id позиции = id карточки, ссылка — тоже на карточку.
    expect(SERVICE).toContain('directoryKind: \'product\'');
    expect(SERVICE).toContain('directoryRefId: cardId');
    expect(SERVICE).toContain('itemType: \'product\'');
    expect(SERVICE).toContain('source: WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_PRODUCT');
    expect(SERVICE).toContain('productId: cardId');
  });

  it('идемпотентность — по ссылке на карточку, а не по имени', () => {
    // Поиск зеркала идёт по `directory_ref_id` (и `id`), а не по совпадению имени.
    expect(SERVICE).toContain('eq(erpNomenclature.directoryRefId, cardId as any)');
    expect(SERVICE).toContain("String(row.directoryKind ?? '') === 'product'");
    // Переименование не плодит вторую строку: найденное зеркало обновляется, причём
    // прежние поля позиции (группа, единица, артикул) передаются обратно — дверь пишет
    // строку целиком, иначе они молча обнулились бы.
    expect(SERVICE).toContain('groupId: mirror.groupId ?? null');
    expect(SERVICE).toContain('unitId: mirror.unitId ?? null');
  });

  it('имя позиции берётся из карточки изделия, а не из справочника товаров', () => {
    expect(SERVICE).toContain('erpEngineCards.productName');
    // Ветка `product` — отдельная от `good`: фиктивную строку в `directory_goods`
    // из изделия не заводим.
    expect(SERVICE).toContain("else if (sourceKind === 'product') {");
    expect(SERVICE).toContain("else if (sourceKind === 'good') {");
  });

  it('зеркала изделий не попадают в общий список номенклатуры (и в счётчики групп)', () => {
    // ⚠️ `ne` по NULL-колонке даёт NULL ⇒ обычные позиции отсеялись бы вместе с
    // зеркалами. Сторож требует NULL-безопасную форму.
    expect(SERVICE).toContain('isNull(erpNomenclature.directoryKind)');
    expect(SERVICE).toContain("ne(erpNomenclature.directoryKind, 'product')");
    // И в клиентском каталоге позиции изделий — не товары.
    expect(PAGE).toContain("'engine_brand', 'product'");
  });

  it('хук заводит позицию после коммита push-транзакции', () => {
    expect(PUSH).toContain('ensureProductNomenclatureMirror');
    // Позиция — после транзакции: до коммита её не видно, а откат батча её бы унёс.
    expect(PUSH.indexOf('ensureProductNomenclatureMirror')).toBeGreaterThan(PUSH.indexOf('db.transaction'));
    // Только карточки ИЗДЕЛИЙ (вид экземпляра — по домену).
    expect(PUSH).toContain("!== 'product') continue");
    // Карточки изделия собираются из батча отдельным списком.
    expect(PUSH).toContain('productCardsForMirror');
  });

  it('скрипт перевода «Изделие (legacy)» в «Деталь» позиции изделий не трогает', () => {
    // Исключаем ТОЛЬКО зеркала изделий (признак — `spec_json.source='product'`), а НЕ все
    // строки `directory_kind='product'`: легаси-«Изделия» (goods-зеркала) скрипт как раз
    // и должен переводить в «Деталь» — резать их по `directory_kind` нельзя.
    expect(RECLASSIFY).toMatch(/specJson[^\n]*!~ '"source"/);
    // Скрипт не режет строки по `directory_kind` вовсе (ни «только product», ни «кроме»).
    expect(RECLASSIFY).not.toContain('erpNomenclature.directoryKind');
  });
});
