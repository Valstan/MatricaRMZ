import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { isKnownEngineCardCode, strictRowToSnake } from './engineCardsReplica.js';

/**
 * КАРТОЧКА ПРОДУКЦИИ — клиентский write-путь (заказ владельца 17.12.2026,
 * шаг Э2.4б: переключатель вида в карточке).
 *
 * Поля карточки продукции живут в строгих колонках `erp_engine_cards`, а НЕ в
 * EAV-следе (EAV заморожен, новых кодов атрибутов там нет). Поэтому клиент
 * пишет их НЕ через EAV, а прямо в строгую реплику — и для этого они должны
 * быть в белом списке записи карточки (`CODE_TO_COL`).
 *
 * Без этого переключатель вида был бы пустым: оператор выбрал «Изделие»,
 * карточка сохранилась, а в реплике (и в push'е) вида не было — значение
 * доезжало бы до сервера только потому, что серверная дверь его пишет.
 *
 * Сторож держит четыре вещи:
 *  1) все четыре кода в белом списке записи карточки;
 *  2) реплика отдаёт их в карточку тем же snake-именем (renderer их видит);
 *  3) серверная дверь эти поля принимает (клиент не пишет то, что сервер
 *     не примет — иначе правка уехала бы в никуда);
 *  4) значения кодов приводятся к виду, который сервер примет: вид экземпляра
 *     и вид работ — из закрытого списка домена, позиция номенклатуры — UUID.
 */
const DOOR = readFileSync(new URL('../../../../backend-api/src/services/engineStrictService.ts', import.meta.url), 'utf8');
const DOMAIN = readFileSync(new URL('../../../../shared/src/domain/productCard.ts', import.meta.url), 'utf8');

const PRODUCT_CODES = ['product_type', 'work_kind', 'nomenclature_id', 'product_name'] as const;

describe('write-путь карточки продукции', () => {
  it('коды карточки продукции в белом списке записи', () => {
    for (const code of PRODUCT_CODES) {
      expect(isKnownEngineCardCode(code), `код ${code} не в белом списке записи карточки`).toBe(true);
    }
  });

  it('реплика отдаёт их в карточку тем же именем', () => {
    const snake = strictRowToSnake({
      productType: 'product',
      workKind: 'repair',
      productName: 'Редуктор',
      nomenclatureId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    } as never);
    expect(snake.product_type).toBe('product');
    expect(snake.work_kind).toBe('repair');
    expect(snake.product_name).toBe('Редуктор');
    expect(snake.nomenclature_id).toBe('3f2504e0-4f89-41d3-9a0c-0305e82c3301');
  });

  it('серверная дверь эти поля принимает', () => {
    expect(DOOR).toContain('product_type: z.enum(PRODUCT_CARD_TYPES).nullable().optional()');
    expect(DOOR).toContain('work_kind: z.enum(PRODUCT_WORK_KINDS).nullable().optional()');
    expect(DOOR).toContain('nomenclature_id: uuidOrNull');
    expect(DOOR).toContain('product_name: textOrNull');
  });

  it('перечисления видa — из домена, а не литералы в клиенте', () => {
    // Вид экземпляра и вид работ — закрытые списки домена: клиент берёт их оттуда,
    // иначе перечисления разъедутся при первой правке.
    expect(DOMAIN).toContain("export const PRODUCT_CARD_TYPES = ['engine', 'product', 'part'] as const;");
    expect(DOMAIN).toContain("export const PRODUCT_WORK_KINDS = ['repair', 'manufacturing'] as const;");
  });
});
