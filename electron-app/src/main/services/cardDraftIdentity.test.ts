import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { cardDraftId, isLegacySharedDraftId, isOwnCardDraftId } from './cardDraftIdentity.js';

/**
 * Черновик принадлежит МАШИНЕ (инцидент 03.12.2026: один логин на двух
 * машинах — правки друг друга затирали, строки висели в `pending`).
 */
describe('идентичность черновика по машине', () => {
  const base = {
    ownerUserId: '11111111-1111-1111-1111-111111111111',
    deviceId: 'PC79-3c27dbde-9cec-44cf-8f54-64129e647d35',
    cardType: 'erp_engine_card',
    cardId: '22222222-2222-2222-2222-222222222222',
  };

  it('id одинаковый для одной и той же машины и карточки', () => {
    expect(cardDraftId(base)).toBe(cardDraftId({ ...base }));
  });

  it('две машины под одним логином получают РАЗНЫЕ id', () => {
    const other = { ...base, deviceId: 'Computer-8a0f1c22-1111-2222-3333-444455556666' };
    expect(cardDraftId(other)).not.toBe(cardDraftId(base));
  });

  it('разные карточки — разные id', () => {
    expect(cardDraftId({ ...base, cardId: '33333333-3333-3333-3333-333333333333' })).not.toBe(cardDraftId(base));
    expect(cardDraftId({ ...base, cardType: 'erp_contract' })).not.toBe(cardDraftId(base));
  });

  it('id — валидный uuid версии 5 (его примет сервер и zod-схема синка)', () => {
    const id = cardDraftId(base);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('старая схема (случайный uuid v4) опознаётся как общий черновик логина', () => {
    expect(isLegacySharedDraftId(randomUUID())).toBe(true);
    expect(isLegacySharedDraftId(cardDraftId(base))).toBe(false);
    expect(isLegacySharedDraftId('not-a-uuid')).toBe(false);
  });

  it('своя строка опознаётся, чужая — нет', () => {
    expect(isOwnCardDraftId(cardDraftId(base), base)).toBe(true);
    expect(isOwnCardDraftId(cardDraftId({ ...base, deviceId: 'other' }), base)).toBe(false);
  });
});
