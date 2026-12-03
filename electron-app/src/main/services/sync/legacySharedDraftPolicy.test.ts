import { describe, expect, it } from 'vitest';

import { cardDraftId } from '../cardDraftIdentity.js';
import { partitionDraftsForPush, shouldApplyIncomingDraft } from './legacySharedDraftPolicy.js';

/**
 * Общие старые черновики (uuid v4) не уходят в push.
 *
 * Инцидент 03.12.2026 (владелец: «черновики не уходят у клиентов… синк не работает…
 * многое не сохраняется а так и висит черновиками»): после перехода черновика на
 * машинную личность (uuid v5, релиз 3.154.0) СТАРЫЕ общие строки (uuid v4) остались
 * в локальной базе обеих машин, и клиент продолжал шлёт их в каждом push.
 *
 * Общая строка — общая на логин: её переписывают обе машины, сервер отдаёт одну
 * копию по LWW, правка второй машины теряется, а отказ по устареванию приходит
 * на КАЖДЫЙ push. Замер на PC79 за 03.12: 42 отказа по четырём строкам, те же id
 * повторялись по кругу часами; вместе с ними горел бюджет push и очередь.
 *
 * Свою машинную строку (v5) правило не трогает — она уходит на сервер как раньше.
 */

const OWNER = '11111111-1111-1111-1111-111111111111';
const MACHINE = 'PC79-3c27dbde-9cec-44cf-8f54-64129e647d35';
const CARD_TYPE = 'erp_engine_card';
const CARD_ID = '22222222-2222-2222-2222-222222222222';

const MACHINE_DRAFT_ID = cardDraftId({
  ownerUserId: OWNER,
  deviceId: MACHINE,
  cardType: CARD_TYPE,
  cardId: CARD_ID,
});

// Общие старые id из боевого лога PC79 (03.12.2026) — uuid v4.
const LEGACY_IDS = [
  'c38b01d1-f680-42c7-bc06-02d847327e04',
  '8cabd8bd-b48d-48db-b10f-7cdac6369aa3',
  '1faebdbb-5a94-469b-a5e5-0b514dbe780c',
  '61348e66-66ed-431a-a222-334211fd1aa5',
];

describe('общие старые черновики не уходят в push', () => {
  it('машинный черновик (uuid v5) — свой, в push идёт', () => {
    const { own, legacy } = partitionDraftsForPush([{ id: MACHINE_DRAFT_ID }]);
    expect(own.map((r) => r.id)).toEqual([MACHINE_DRAFT_ID]);
    expect(legacy).toEqual([]);
  });

  it('каждый общий старый черновик (uuid v4) — не наш: в push не идёт', () => {
    for (const id of LEGACY_IDS) {
      const { own, legacy } = partitionDraftsForPush([{ id }]);
      expect(own, `черновик ${id} не должен уходить в push`).toEqual([]);
      expect(legacy).toEqual([id]);
    }
  });

  it('смесь: в push уходят только машинные, общие снимаются с очереди', () => {
    const legacyA = String(LEGACY_IDS[0]);
    const legacyB = String(LEGACY_IDS[1]);
    const rows = [{ id: MACHINE_DRAFT_ID }, { id: legacyA }, { id: legacyB }];
    const { own, legacy } = partitionDraftsForPush(rows);
    expect(own.map((r) => r.id)).toEqual([MACHINE_DRAFT_ID]);
    expect(legacy.sort()).toEqual([legacyA, legacyB].sort());
  });

  it('пустая пачка — пустой результат, без исключений', () => {
    expect(partitionDraftsForPush([])).toEqual({ own: [], legacy: [] });
  });

  it('строка без id не теряется молча: считается своей (и уйдёт в проверку схемы)', () => {
    const { own, legacy } = partitionDraftsForPush([{ id: '' }]);
    expect(own).toHaveLength(1);
    expect(legacy).toEqual([]);
  });

  it('id не-uuid (будущая схема) — свой: правило не должно решать за будущее', () => {
    const { own, legacy } = partitionDraftsForPush([{ id: 'not-a-uuid' }]);
    expect(own).toHaveLength(1);
    expect(legacy).toEqual([]);
  });
});

describe('общий старый черновик с сервера не применяется', () => {
  it('uuid v4 — не применяем (иначе сброшенный черновик воскреснет)', () => {
    for (const id of LEGACY_IDS) {
      expect(shouldApplyIncomingDraft(id)).toBe(false);
    }
  });

  it('машинный (uuid v5) — применяем', () => {
    expect(shouldApplyIncomingDraft(MACHINE_DRAFT_ID)).toBe(true);
  });
});
