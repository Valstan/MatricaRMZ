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
const ROUTE = read('../routes/warehouse.ts');
const SHARED = read('../../../shared/src/domain/warehouse.ts');
const CLIENT_SERVICE = read('../../../electron-app/src/main/services/erpService.ts');
const BALANCES_PAGE = read('../../../electron-app/src/renderer/src/ui/pages/StockBalancesPage.tsx');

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
    // Признак берём ДОМЕННЫМ разбором: он понимает и плоскую спеку, и вложенную
    // (`{"raw":"{\"source\":\"product\",…}"}`) — регулярка по тексту вложенную не видела
    // ⇒ повреждённое зеркало изделия скрипт перевёл бы в «Деталь».
    expect(RECLASSIFY).toContain('readWarehouseNomenclatureSpec');
    expect(RECLASSIFY).toContain('WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_PRODUCT');
    // Скрипт не режет строки по `directory_kind` вовсе (ни «только product», ни «кроме»).
    expect(RECLASSIFY).not.toContain('erpNomenclature.directoryKind');
  });
});

/**
 * Э6.1b — складской документ изделия заводится ПО КАРТОЧКЕ.
 *
 * Позиция изделия — не общая позиция номенклатуры: в пикерах её нет (иначе оператор выбрал бы
 * зеркало чужой карточки). Поэтому документ изделия клиент НЕ выбирает позицию из списка —
 * он присылает id карточки, а сервер сам находит зеркало (`directory_ref_id` = id карточки).
 */
describe('Э6.1b: складской документ изделия — позиция по карточке', () => {
  it('сервер находит позицию изделия по ссылке на карточку', () => {
    expect(SERVICE).toContain('async function resolveProductNomenclatureId');
    expect(SERVICE).toContain("eq(erpNomenclature.directoryKind, 'product')");
    expect(SERVICE).toContain('eq(erpNomenclature.directoryRefId, cardId)');
    // Позиция подставляется в строку документа целиком (колонка + payload).
    expect(SERVICE).toContain(
      'resolvedLines.push({ ...line, partCardId: positionId, nomenclatureId: positionId })',
    );
  });

  it('нет позиции — документ не создаётся, текст понятный', () => {
    // Молча принять приход изделия без складской единицы — значит потом не сойдётся остаток.
    expect(SERVICE).toContain('Позиция изделия не заведена');
  });

  it('карточка доезжает: маршрут, домен и разбор payload строки', () => {
    expect(ROUTE).toContain('productCardId: z.string().uuid().nullable().optional()');
    expect(ROUTE).toContain(
      '...(line.productCardId !== undefined ? { productCardId: line.productCardId } : {})',
    );
    // Домен: вход строки и DTO строки документа несут карточку.
    expect(SHARED).toContain('productCardId?: string | null');
    // Разбор payload строки её вытаскивает — иначе клиент карточку не увидит.
    expect(SERVICE).toContain("productCardId: strField(payload, 'productCardId') ?? null");
  });
});

/**
 * Э6.1c — «Продукция на заводе»: срез остатков по ПОЗИЦИЯМ изделий.
 *
 * Отдельного счётчика в карточке нет: остаток изделия живёт на его складской позиции
 * (зеркало карточки, Э6.1a). Значит «продукция на заводе» — это срез остатков склада,
 * отобранный по позициям-зеркалам карточек изделий.
 *
 * Сторож держит главное: сервер и локальная реплика режут ОДИНАКО, а флаг реально
 * уходит в запрос — иначе офлайн-срез тихо разошёлся бы с онлайном.
 */
describe('Э6.1c: срез «Продукция на заводе» — остаток по позициям изделий', () => {
  it('сервер режет срез по позициям-зеркалам карточек изделий', () => {
    expect(SERVICE).toContain('productOnly');
    // Признак зеркала — ссылка на карточку; потерянная ссылка узнаётся по спеке.
    // Предикат — ДОМЕННЫЙ (сервер и клиент режут одинаково).
    expect(SERVICE).toContain('isWarehouseProductNomenclatureMirrorRow');
    expect(SERVICE).not.toContain("String(n?.directoryKind ?? '') !== 'product'");
  });

  it('локальная реплика режет так же — офлайн-срез не расходится с онлайном', () => {
    expect(CLIENT_SERVICE).toContain('productOnly');
    expect(CLIENT_SERVICE).toContain('isWarehouseProductNomenclatureMirrorRow');
    expect(CLIENT_SERVICE).not.toContain("String(row.directoryKind ?? '') === 'product'");
  });

  it('флаг реально уходит в запрос сервера', () => {
    expect(CLIENT_SERVICE).toContain("qp.set('productOnly'");
  });

  it('флаг разбирается явно: «false» фильтр НЕ включает', () => {
    // `z.coerce.boolean()` превратил бы строку "false" в true (Boolean("false") === true):
    // сервер срезал бы остатки там, где оператор фильтр выключил, и офлайн-срез разошёлся бы
    // с онлайном. Разбор — как у `similar`: включают только 'true'/'1'.
    expect(ROUTE).toContain("z.literal('false')");
    expect(ROUTE).not.toContain('productOnly: z.coerce.boolean()');
    expect(CLIENT_SERVICE).toContain("args?.productOnly === true) qp.set('productOnly', 'true')");
  });

  it('на странице остатков склада есть переключатель среза', () => {
    expect(BALANCES_PAGE).toContain('data-product-only');
    expect(BALANCES_PAGE).toContain('productOnly: true');
  });
});