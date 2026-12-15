import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PRODUCT_STAGE_TEMPLATES,
  PRODUCT_ITEM_ENTITY_TYPE,
  PRODUCT_ITEM_HOLDING_LABELS,
  PRODUCT_ITEM_KIND_LABELS,
  PRODUCT_ITEM_KINDS,
  PRODUCT_STAGE_CODES,
  PRODUCT_STAGE_OPERATION_TYPE,
  buildProductStagePayload,
  currentProductStage,
  findProductStageDateConflict,
  parseProductItemKind,
  parseProductStageCode,
  parseProductStagePayload,
  productItemHasContract,
  productItemHolding,
  productItemHoldingAfterMovement,
  productItemHoldingLabel,
  productItemLabel,
  productItemMovementContractId,
  productStageLabel,
  productStageRank,
} from './productItems.js';

/**
 * Новая доменная сущность «Изделие» (заказ владельца 09.12.2026).
 *
 * Проверяем здесь три вещи, на которых держится разведение двигателей и изделий:
 *  1) код типа карточки изделия НЕ совпадает с занятым кодом `product` (номенклатура);
 *  2) принадлежность «ремфонд / заказ» ВЫВОДИТСЯ из данных (договора), а не хранится;
 *  3) этапы изделия — свои коды и своя линейка, и их механика (текущий этап,
 *     субординация дат) работает так же, как у двигателя.
 */

describe('тип карточки изделия', () => {
  it('код типа не совпадает с занятым кодом номенклатуры', () => {
    // `product` — это номенклатура/товары (EntityTypeCode.Product, ledgerAuthz).
    // Переиспользование сломало бы правило link-полей и запись номенклатуры.
    expect(PRODUCT_ITEM_ENTITY_TYPE).not.toBe('product');
    expect(PRODUCT_ITEM_ENTITY_TYPE).toBe('product_item');
  });

  it('вид изделия разбирается, мусор — не вид', () => {
    expect(parseProductItemKind('repair')).toBe('repair');
    expect(parseProductItemKind('manufacturing')).toBe('manufacturing');
    expect(parseProductItemKind('REPAIR')).toBe('repair');
    expect(parseProductItemKind('  repair  ')).toBe('repair');
    expect(parseProductItemKind('engine')).toBeNull();
    expect(parseProductItemKind('')).toBeNull();
    expect(parseProductItemKind(null)).toBeNull();
    expect(parseProductItemKind(undefined)).toBeNull();
  });

  it('оба вида изделия подписаны и перечислены', () => {
    expect(PRODUCT_ITEM_KINDS).toEqual(['repair', 'manufacturing']);
    expect(PRODUCT_ITEM_KIND_LABELS.repair).toBe('Ремонт');
    expect(PRODUCT_ITEM_KIND_LABELS.manufacturing).toBe('Изготовление');
  });
});

describe('принадлежность: ремфонд или заказ', () => {
  it('без договора — ремфонд', () => {
    expect(productItemHolding({ contractId: null })).toBe('repair_fund');
    expect(productItemHolding({ contractId: '' })).toBe('repair_fund');
    expect(productItemHolding({ contractId: '   ' })).toBe('repair_fund');
    expect(productItemHolding({})).toBe('repair_fund');
  });

  it('с договором — по заказу', () => {
    expect(productItemHolding({ contractId: 'c-1' })).toBe('contract');
  });

  it('принадлежность выводится из данных — отдельного флага в модели нет', () => {
    // Флаг «в ремфонде» хранить нельзя: он разошёлся бы с договором при первом
    // же переносе изделия из фонда в заказ. Проверяем, что вход — только договор.
    const withContract = { contractId: 'c-1' };
    expect(productItemHolding(withContract)).toBe('contract');
    expect(productItemHasContract(withContract)).toBe(true);
    expect(productItemHasContract({ contractId: null })).toBe(false);
  });

  it('мусорный вход не превращается в «по заказу»', () => {
    expect(productItemHolding(null)).toBeNull();
    expect(productItemHolding(undefined)).toBeNull();
    expect(productItemHasContract(null)).toBe(false);
  });

  it('подпись принадлежности — человеческая', () => {
    expect(productItemHoldingLabel('repair_fund')).toBe('На ремфонде');
    expect(productItemHoldingLabel('contract')).toBe('По заказу');
    expect(productItemHoldingLabel(null)).toBe('');
    expect(Object.values(PRODUCT_ITEM_HOLDING_LABELS)).toContain('На ремфонде');
  });
});

describe('этапы изделия', () => {
  it('коды этапов изделия не совпадают с кодами этапов двигателя', () => {
    // Коды двигателя: card_created, arrival, disassembly_defect, ukladka, sborka…
    // Совпадение означало бы, что изделие попадёт в отчёт по двигателям.
    const engineCodes = ['card_created', 'arrival', 'arrival_reclamation', 'incoming_otk', 'disassembly_defect'];
    for (const code of PRODUCT_STAGE_CODES) {
      expect(engineCodes).not.toContain(code);
      expect(code.startsWith('product_')).toBe(true);
    }
  });

  it('каждый код линейки имеет подпись и ранг', () => {
    const sideBranchCodes = DEFAULT_PRODUCT_STAGE_TEMPLATES.filter((t) => t.sideBranch).map((t) => t.code);
    for (const code of PRODUCT_STAGE_CODES) {
      expect(productStageLabel(code)).not.toBe('');
      // Боковая ветка — вне линейки (ранг 0), ровно как `scrap_branch` у двигателя.
      if (sideBranchCodes.includes(code)) {
        expect(productStageRank(code)).toBe(0);
      } else {
        expect(productStageRank(code)).toBeGreaterThan(0);
      }
    }
    expect(productStageRank('product_scrap')).toBe(0);
  });

  it('линейка выстроена по возрастанию ранга', () => {
    const line = DEFAULT_PRODUCT_STAGE_TEMPLATES.filter((t) => !t.sideBranch);
    for (let i = 1; i < line.length; i += 1) {
      expect(line[i]!.sortOrder).toBeGreaterThan(line[i - 1]!.sortOrder);
    }
  });

  it('чужой код не разбирается в этап изделия', () => {
    expect(parseProductStageCode('arrival')).toBeNull();
    expect(parseProductStageCode('ukladka')).toBeNull();
    expect(parseProductStageCode('product_shipped')).toBe('product_shipped');
    expect(parseProductStageCode('PRODUCT_SHIPPED')).toBe('product_shipped');
    expect(parseProductStageCode(null)).toBeNull();
    expect(productStageLabel('arrival')).toBe('');
    expect(productStageRank('arrival')).toBe(0);
  });

  it('текущий этап — последний по дате', () => {
    const stages = [
      { code: 'product_arrival', at: 1_000 },
      { code: 'product_manufacturing', at: 5_000 },
      { code: 'product_spec', at: 3_000 },
    ];
    expect(currentProductStage(stages)).toEqual({ code: 'product_manufacturing', at: 5_000 });
  });

  it('этапы без даты не делают изделию «текущий этап»', () => {
    expect(currentProductStage([{ code: 'product_arrival', at: null }])).toBeNull();
    expect(currentProductStage([])).toBeNull();
  });

  it('боковая ветка утиля не становится текущим этапом', () => {
    const stages = [
      { code: 'product_arrival', at: 1_000 },
      { code: 'product_scrap', at: 9_000 },
    ];
    expect(currentProductStage(stages)).toEqual({ code: 'product_arrival', at: 1_000 });
  });

  it('в один день побеждает старший ранг — порядок внутри суток канонический', () => {
    const day = Date.UTC(2026, 0, 15, 9, 0, 0) + 3 * 60 * 60 * 1000;
    const stages = [
      { code: 'product_inspection', at: day },
      { code: 'product_manufacturing', at: day },
    ];
    expect(currentProductStage(stages)?.code).toBe('product_manufacturing');
  });

  it('субординация дат ловит этап раньше нижележащего', () => {
    const stages = [{ code: 'product_arrival', at: Date.UTC(2026, 0, 20, 12, 0, 0) }];
    const earlier = Date.UTC(2026, 0, 15, 12, 0, 0);
    expect(findProductStageDateConflict(stages, 'product_manufacturing', earlier)).toBe('product_arrival');
  });

  it('субординация дат не ругается на нормальный порядок', () => {
    const stages = [{ code: 'product_arrival', at: Date.UTC(2026, 0, 10, 12, 0, 0) }];
    const later = Date.UTC(2026, 0, 15, 12, 0, 0);
    expect(findProductStageDateConflict(stages, 'product_manufacturing', later)).toBeNull();
  });

  it('внутри одних суток порядок не считается нарушением', () => {
    // Время внутри дня — артефакт ввода; сравниваем по календарным дням.
    const stages = [{ code: 'product_arrival', at: Date.UTC(2026, 0, 15, 20, 0, 0) }];
    const earlierSameDay = Date.UTC(2026, 0, 15, 8, 0, 0);
    expect(findProductStageDateConflict(stages, 'product_manufacturing', earlierSameDay)).toBeNull();
  });

  it('боковая ветка и неизвестный код конфликтом не считаются', () => {
    expect(findProductStageDateConflict([], 'product_scrap', Date.UTC(2026, 0, 1))).toBeNull();
    expect(findProductStageDateConflict([], 'unknown_stage', Date.UTC(2026, 0, 1))).toBeNull();
  });
});

describe('отметка этапа в журнале', () => {
  it('полезная нагрузка строится с подписью этапа', () => {
    const payload = buildProductStagePayload({ code: 'product_manufacturing', at: 1234, by: 'operator' });
    expect(payload.kind).toBe(PRODUCT_STAGE_OPERATION_TYPE);
    expect(payload.code).toBe('product_manufacturing');
    expect(payload.name).toBe('Изготовление / ремонт изделия');
    expect(payload.at).toBe(1234);
    expect(payload.by).toBe('operator');
  });

  it('след прежнего этапа двигателя сохраняется', () => {
    // Перевод старого «не-двигателя» в изделие: этап пришёл из движковой линейки,
    // и по следу видно, откуда.
    const payload = buildProductStagePayload({ code: 'product_arrival', at: 10, legacyStageCode: 'arrival' });
    expect(payload.legacyStageCode).toBe('arrival');
  });

  it('полезная нагрузка переживает круговую запись', () => {
    const payload = buildProductStagePayload({ code: 'product_shipped', at: 777 });
    const parsed = parseProductStagePayload(JSON.stringify(payload));
    expect(parsed).toEqual(payload);
  });

  it('чужая или битая полезная нагрузка не разбирается', () => {
    expect(parseProductStagePayload(null)).toBeNull();
    expect(parseProductStagePayload('')).toBeNull();
    expect(parseProductStagePayload('{не json')).toBeNull();
    expect(parseProductStagePayload(JSON.stringify({ kind: 'repair_history_entry' }))).toBeNull();
    expect(parseProductStagePayload(JSON.stringify({ kind: PRODUCT_STAGE_OPERATION_TYPE, code: 'arrival' }))).toBeNull();
  });
});

describe('подпись изделия', () => {
  it('сначала название, номер в скобках', () => {
    expect(productItemLabel({ productName: 'Редуктор Р-100', productNumber: 'ИЗ-12' })).toBe('Редуктор Р-100 (ИЗ-12)');
  });

  it('без одной из частей подпись не вырождается в скобки', () => {
    expect(productItemLabel({ productName: 'Каркас', productNumber: '' })).toBe('Каркас');
    expect(productItemLabel({ productName: '', productNumber: 'ИЗ-12' })).toBe('ИЗ-12');
    expect(productItemLabel({})).toBe('');
  });
});

describe('приходы и расходы по изделию', () => {
  it('приход по договору — изделие становится «по заказу»', () => {
    const contractId = productItemMovementContractId({
      direction: 'in',
      documentContractId: 'c-239',
      cardContractId: null,
    });
    expect(contractId).toBe('c-239');
    expect(productItemHoldingAfterMovement({ movementContractId: contractId })).toBe('contract');
  });

  it('приход без договора — движение вне договора, изделие на ремфонде', () => {
    const contractId = productItemMovementContractId({
      direction: 'in',
      documentContractId: null,
      cardContractId: null,
    });
    expect(contractId).toBeNull();
    expect(productItemHoldingAfterMovement({ movementContractId: contractId })).toBe('repair_fund');
  });

  it('расход наследует договор карточки изделия', () => {
    // Изделие привязано к заказу — списание идёт по этому договору, даже если
    // в шапке документа договора не оказалось.
    const contractId = productItemMovementContractId({
      direction: 'out',
      cardContractId: 'c-239',
      documentContractId: null,
      lastIncomingContractId: 'c-100',
    });
    expect(contractId).toBe('c-239');
  });

  it('расход изделия без договора наследует договор последнего прихода позиции', () => {
    const contractId = productItemMovementContractId({
      direction: 'out',
      cardContractId: null,
      documentContractId: null,
      lastIncomingContractId: 'c-100',
    });
    expect(contractId).toBe('c-100');
    expect(productItemHoldingAfterMovement({ movementContractId: contractId })).toBe('contract');
  });

  it('расход без договора вовсе — движение вне договора (ремфонд)', () => {
    const contractId = productItemMovementContractId({
      direction: 'out',
      cardContractId: null,
      documentContractId: null,
      lastIncomingContractId: null,
    });
    expect(contractId).toBeNull();
    expect(productItemHoldingAfterMovement({ movementContractId: contractId })).toBe('repair_fund');
  });

  it('принадлежность после движения совпадает с принадлежностью по договору', () => {
    // Один источник правды: и карточка, и движение считают принадлежность
    // по договору. Расхождение было бы «изделие на ремфонде, а движение по
    // заказу» — состояние, которого быть не может.
    for (const contractId of ['c-1', null]) {
      expect(productItemHoldingAfterMovement({ movementContractId: contractId })).toBe(
        productItemHolding({ contractId }),
      );
    }
  });
});
