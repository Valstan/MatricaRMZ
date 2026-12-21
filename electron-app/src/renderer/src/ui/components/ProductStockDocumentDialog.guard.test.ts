import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Э6.1b (UI) — складские действия с изделием из карточки: приход и перемещение.
 *
 * Сторож держит инварианты, которые иначе разъедутся молча:
 *  · кнопки — только у ИЗДЕЛИЯ (`product_type === 'product'`, то же поле, по которому
 *    хук `applyPushBatch` заводит складскую позицию): у карточек вида «деталь»/«сборка»
 *    позиции нет, и сервер ответил бы ложным отказом «Позиция изделия не заведена»;
 *  · количество — ровно 1: позиция отражает ОДИН экземпляр, свободное поле количества
 *    позволило бы вписать в остаток чужой карточки;
 *  · склады выбирает оператор: молчаливый `default` — это «куда-то», а для изделия
 *    локация — часть смысла;
 *  · результат честный: «в очереди» — это не «создано», а остаток меняется только
 *    после проведения документа.
 */

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

const DIALOG = src('./ProductStockDocumentDialog.tsx');
const PAGE = src('../pages/EngineDetailsPage.tsx');

describe('Э6.1b: складские действия с изделием из карточки', () => {
  it('кнопки — только у изделия и только при сохранённой карточке', () => {
    expect(PAGE).toContain("productType === 'product'");
    // НЕ «не engine»: у видов «деталь»/«сборка» позиции изделия нет.
    expect(PAGE).not.toContain("productType !== 'engine' && props.canEditWarehouseDocs");
    // Карточка должна быть сохранена (есть id) — иначе зеркала ещё нет.
    expect(PAGE).toContain("String(props.engineId || '').trim() !== ''");
    // Право `erp.documents.edit` — без него сервер всё равно отобьёт документ.
    expect(PAGE).toContain('props.canEditWarehouseDocs === true');
  });

  it('вид карточки берётся из поля карточки product_type', () => {
    // Тот же признак, по которому сервер заводит зеркало позиции.
    expect(PAGE).toContain('parseProductCardType(props.engine.attributes?.product_type)');
  });

  it('позицию оператор не выбирает — только карточку, количество жёстко 1', () => {
    expect(DIALOG).toContain('productCardId: props.cardId');
    expect(DIALOG).toContain('{ qty: 1, productCardId: props.cardId, warehouseId: fromWarehouseId }');
    expect(DIALOG).toContain('qty: 1,');
    // Поля количества в окне нет: позиция — один экземпляр.
    expect(DIALOG).not.toMatch(/type="number"/);
  });

  it('склады выбираются явно, молчаливого default нет', () => {
    expect(DIALOG).toContain('data-product-stock-document-warehouse');
    expect(DIALOG).toContain('Выберите склад');
    // Склад не подставляется молча: в документ уходит выбранный оператором.
    expect(DIALOG).toMatch(/header:\s*\{\s*warehouseId: fromWarehouseId/);
    expect(DIALOG).not.toMatch(/warehouseId: 'default'/);
  });

  it('перемещение — два склада и документ перемещения', () => {
    expect(DIALOG).toContain("isTransfer ? 'stock_transfer' : 'stock_receipt'");
    expect(DIALOG).toContain('fromWarehouseId,');
    expect(DIALOG).toContain('toWarehouseId,');
    // Одинаковые склады — перемещение нечего делать: говорим, а не молчим.
    expect(DIALOG).toContain('Склады откуда и куда совпадают');
  });

  it('отгрузка — расход по договору карточки, склад только оттуда, где изделие лежит', () => {
    // Кнопка отгрузки — только у карточки с договором: списание по договору и есть
    // отгрузка заказчику по этому договору.
    expect(PAGE).toContain('data-product-stock-shipment-open');
    expect(PAGE).toContain("String(contractId || '').trim() !== ''");
    // Документ списания — по договору, который наследуется из карточки.
    expect(DIALOG).toContain("'stock_writeoff'");
    expect(DIALOG).toContain('contractId: props.contractId ?? null');
    // Откуда списывать — только локации, где изделие реально лежит (остаток > 0).
    expect(DIALOG).toContain('Number(row.qty ?? 0) > 0');
    expect(DIALOG).toContain('props.mode === \'writeoff\' ? writeoffSources : warehouses');
    // Причина «Списание по договору» — как у деталей: её проставляет СЕРВЕР, оператор её
    // не выбирает. Клиент не блокирует отгрузку из-за отсутствия причины в своей
    // (отстающей) копии справочника — это был бы ложный отказ оператору.
    expect(DIALOG).toContain('WAREHOUSE_WRITEOFF_REASON_CONTRACT_CODE');
    expect(DIALOG).not.toContain('иначе списание по договору не сохранится');
  });

  it('результат различает «в очереди» и «создан» и говорит про проведение', () => {
    expect(DIALOG).toContain('поставлен в очередь');
    expect(DIALOG).toContain('создан (черновик)');
    expect(DIALOG).toContain('Остаток изделия изменится только после проведения документа');
  });
});
