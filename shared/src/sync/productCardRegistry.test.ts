import { describe, expect, it } from 'vitest';

import {
  PRODUCT_CARD_TYPES,
  PRODUCT_WORK_KINDS,
} from '../domain/productCard.js';
import { erpEngineCardRowSchema } from './dto.js';

/**
 * КОНТРАКТ СИНКА СОБРАН ИЗ ДОМЕНА (заказ владельца 17.12.2026).
 *
 * Иначе список разъедется: домен скажет «двигатель/изделие/деталь», а контракт
 * синка и серверная дверь — свой список строкой, и карточка начнёт принимать вид,
 * которого нет в интерфейсе (или наоборот). Тест живёт здесь, в слое контракта:
 * домен не должен знать про sync (обратная зависимость ломает слои).
 */
describe('контракт карточки и домен — один источник перечислений', () => {
  it('каждый код домена проходит контракт', () => {
    const shape = erpEngineCardRowSchema.shape;
    for (const code of PRODUCT_CARD_TYPES) {
      expect(shape.product_type?.safeParse(code).success, `контракт не знает вид ${code}`).toBe(true);
    }
    for (const kind of PRODUCT_WORK_KINDS) {
      expect(shape.work_kind?.safeParse(kind).success, `контракт не знает вид работ ${kind}`).toBe(true);
    }
  });

  it('контракт отвергает вид, которого нет в домене', () => {
    const shape = erpEngineCardRowSchema.shape;
    expect(shape.product_type?.safeParse('product_item').success).toBe(false);
    expect(shape.product_type?.safeParse('product').success).toBe(true);
    expect(shape.work_kind?.safeParse('сборка').success).toBe(false);
  });

  it('поля карточки продукции в контракте nullable — старый клиент их не знает', () => {
    // Мягкие поля: клиент 3.169.0 шлёт null, и merge через COALESCE не затирает
    // серверное значение. Строгие (notNull) уронили бы push старого клиента.
    const shape = erpEngineCardRowSchema.shape;
    expect(shape.nomenclature_id?.safeParse(null).success).toBe(true);
    expect(shape.product_type?.safeParse(null).success).toBe(true);
    expect(shape.work_kind?.safeParse(null).success).toBe(true);
  });
});
