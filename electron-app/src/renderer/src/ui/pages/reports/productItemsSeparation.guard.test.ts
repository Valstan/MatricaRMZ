import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  PRODUCT_ITEM_ENTITY_TYPE,
  PRODUCT_STAGE_CODES,
  productionProgramItemKind,
} from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

/**
 * РАЗДЕЛЕНИЕ ДВИГАТЕЛЕЙ И ИЗДЕЛИЙ (заказ владельца 09.12.2026).
 *
 * Заказ: «Сейчас мы этот же редуктор, например, заводим как двигатель. Это нехорошо
 * нам, потому что это не двигатель… Нужно вот как-то поверх этого». То есть изделие
 * обязано:
 *  1) иметь СВОЙ тип карточки — иначе оно неотличимо от двигателя;
 *  2) НЕ попадать в отчёты по двигателям;
 *  3) не смешиваться с двигателями в производственной программе.
 *
 * Разделение сделано СТРУКТУРНЫМ (по типу карточки и по коду операции), а не
 * дисциплинарным (фильтрами «не забудь исключить»): структурное правило держится
 * само. Этот сторож фиксирует именно структурность — иначе следующий отчёт,
 * написанный без оглядки на изделия, тихо впустит их в отчёт по двигателям.
 *
 * Известная особенность кода, на которой держится разделение: в таблице
 * `operations` НЕТ колонки `entity_type` — вид определяется `operation_type`.
 * Поэтому этапы изделия носят СВОЙ код операции (`product_stage`), а не общий
 * `repair_history_entry`: общий код означал бы, что изделие попадёт в отчёты,
 * читающие журнал по коду операции без проверки типа карточки.
 */

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const ENGINES_PRESET = src('../../../../../main/services/reports/presets/engines.ts');
const CONTEXT = src('../../../../../main/services/reports/context.ts');

describe('разделение двигателей и изделий — по типу карточки', () => {
  it('тип изделия не совпадает с типом двигателя и не с занятым кодом номенклатуры', () => {
    // `engine` — двигатели; `product` — номенклатура/товары (уже занято!).
    expect(PRODUCT_ITEM_ENTITY_TYPE).not.toBe('engine');
    expect(PRODUCT_ITEM_ENTITY_TYPE).not.toBe('product');
    expect(PRODUCT_ITEM_ENTITY_TYPE).toBe('product_item');
  });

  it('отчёт по двигателям отбирает карточки ПО ТИПУ — изделие отсеется по построению', () => {
    // Это и есть главная защита: карточка другого типа не попадает в отчёт
    // по двигателям без единой правки в самом отчёте.
    expect(ENGINES_PRESET).toContain('entity.typeId !== engineTypeId');
    expect(ENGINES_PRESET).toContain('e.typeId === engineTypeId');
    // Отбор по типу — общий механизм отчётов: функция берёт карточки по коду типа
    // (`entity_types.code`), а не по имени таблицы.
    expect(CONTEXT).toContain('export function getIdsByType');
    expect(CONTEXT).toContain('snapshot.entityTypeIdByCode.get(typeCode)');
    expect(CONTEXT).toContain('row.typeId === typeId');
  });

  it('в отчёте по двигателям нет выбора изделий — их там быть не должно вовсе', () => {
    // Если в отчёте по двигателям появится «изделие», это ровно та ошибка,
    // которую владелец описал в заказе.
    expect(ENGINES_PRESET).not.toContain('productItem');
    expect(ENGINES_PRESET).not.toContain("'product_item'");
  });
});

describe('разделение двигателей и изделий — по коду операции в журнале', () => {
  it('этапы изделия носят свой код операции, а не общий движковый', () => {
    // `repair_history_entry` — общий код этапов двигателя. Отчёты, читающие
    // журнал по коду операции без проверки типа карточки (таких отчётов
    // много), поймали бы изделие, если бы код был общим.
    expect(PRODUCT_STAGE_CODES.every((code) => code.startsWith('product_'))).toBe(true);
    expect(PRODUCT_STAGE_CODES).not.toContain('repair_history_entry');
  });

  it('коды этапов изделия не совпадают с кодами этапов двигателя', () => {
    const engineStageCodes = [
      'card_created',
      'arrival',
      'arrival_reclamation',
      'incoming_otk',
      'disassembly_defect',
      'parts_repair',
      'ukladka',
      'faza',
      'sborka',
      'obkatka',
      'otk',
      'shipped',
      'shipped_reclamation',
      'accepted',
      'scrap_branch',
    ];
    for (const code of PRODUCT_STAGE_CODES) {
      expect(engineStageCodes).not.toContain(code);
    }
  });
});

describe('производственная программа: изделие — третий вид позиции', () => {
  it('вид позиции выводится из данных строки, а не хранится', () => {
    expect(productionProgramItemKind({ engineId: 'e-1' })).toBe('engine');
    expect(productionProgramItemKind({ nomenclatureId: 'n-1' })).toBe('nomenclature');
    expect(productionProgramItemKind({ productId: 'p-1' })).toBe('product');
  });

  it('изделие с своей номенклатурой остаётся изделием, а не деталью', () => {
    // У изделия может быть складская позиция («Редуктор Р-100» в номенклатуре).
    // Без приоритета вид был бы неоднозначен, и изделие уехало бы в «Детали».
    expect(productionProgramItemKind({ productId: 'p-1', nomenclatureId: 'n-1' })).toBe('product');
  });

  it('старые строки плана (двигатели, детали) читаются как прежде', () => {
    expect(productionProgramItemKind({ engineId: 'e-1', productId: null, nomenclatureId: null })).toBe('engine');
    expect(productionProgramItemKind({ engineId: 'e-1', productId: '' })).toBe('engine');
    expect(productionProgramItemKind({ nomenclatureId: 'n-1', productId: '' })).toBe('nomenclature');
  });
});
