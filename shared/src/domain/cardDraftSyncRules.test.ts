import { describe, expect, it } from 'vitest';

import {
  CARD_DRAFTS_TABLE,
  cardDraftTombstoneKeepsPending,
  cardDraftTombstoneWins,
  isCardDraftTombstone,
  isUnconfirmedCardDraftTombstone,
  shouldApplyIncomingCardDraft,
} from './cardDraftSyncRules.js';

/**
 * Правила примитива черновиков (инцидент 03.12.2026, PC76: «черновики висят и не
 * уходят», `server.sync.conflict_resolved` по `card_drafts`).
 *
 * Съём черновика — это не правка содержимого: после сохранения карточки черновик
 * больше не нужен. Значит, гейт устаревания его не отбивает (П1), живая копия с
 * сервера его не воскрешает (П2), а отказ по съёму не снимает его с очереди (П3).
 */

const OTHER_TABLE = 'entities';

describe('правила примитива черновиков', () => {
  it('таблица черновиков — та же, что в контракте синхронизации', () => {
    expect(CARD_DRAFTS_TABLE).toBe('card_drafts');
  });

  it('съём (tombstone) опознаётся и в DTO, и в реплике', () => {
    expect(isCardDraftTombstone({ deleted_at: 123 })).toBe(true);
    expect(isCardDraftTombstone({ deletedAt: 123 })).toBe(true);
    expect(isCardDraftTombstone({ deleted_at: null })).toBe(false);
    expect(isCardDraftTombstone(null)).toBe(false);
  });

  it('П1: съём черновика не отбивается гейтом устаревания', () => {
    expect(cardDraftTombstoneWins(CARD_DRAFTS_TABLE, { deleted_at: 123 })).toBe(true);
    // Для прочих таблиц правило прежнее: там у строки бывает второй писатель.
    expect(cardDraftTombstoneWins(OTHER_TABLE, { deleted_at: 123 })).toBe(false);
    // Живая копия — не съём.
    expect(cardDraftTombstoneWins(CARD_DRAFTS_TABLE, { deleted_at: null })).toBe(false);
  });

  it('П2: живая копия не воскрешает неподтверждённый локальный съём', () => {
    const localTombstone = { deleted_at: 500, sync_status: 'pending' };
    const incomingAlive = { deleted_at: null, sync_status: 'synced' };
    expect(shouldApplyIncomingCardDraft(incomingAlive, localTombstone)).toBe(false);
  });

  it('П2: подтверждённый съём живой копией не отменяется (серверная копия новее)', () => {
    const localTombstone = { deleted_at: 500, sync_status: 'synced' };
    expect(shouldApplyIncomingCardDraft({ deleted_at: null }, localTombstone)).toBe(true);
  });

  it('П2: съём с сервера применяется всегда', () => {
    expect(shouldApplyIncomingCardDraft({ deleted_at: 900 }, { deleted_at: null, sync_status: 'pending' })).toBe(true);
  });

  it('П2: без локального съёма живая копия применяется', () => {
    expect(shouldApplyIncomingCardDraft({ deleted_at: null }, null)).toBe(true);
    expect(shouldApplyIncomingCardDraft({ deleted_at: null }, { deleted_at: null, sync_status: 'pending' })).toBe(true);
  });

  it('П3: отказ по съёму оставляет черновик в очереди', () => {
    expect(cardDraftTombstoneKeepsPending(CARD_DRAFTS_TABLE, { deleted_at: 500 })).toBe(true);
    expect(cardDraftTombstoneKeepsPending(OTHER_TABLE, { deleted_at: 500 })).toBe(false);
    // Живая строка — обычное правило: сняли с очереди (серверная копия новее).
    expect(cardDraftTombstoneKeepsPending(CARD_DRAFTS_TABLE, { deleted_at: null })).toBe(false);
  });

  it('неподтверждённый съём отличается от подтверждённого', () => {
    expect(isUnconfirmedCardDraftTombstone({ deleted_at: 500, sync_status: 'pending' })).toBe(true);
    expect(isUnconfirmedCardDraftTombstone({ deleted_at: 500, sync_status: 'synced' })).toBe(false);
    expect(isUnconfirmedCardDraftTombstone({ deleted_at: null, sync_status: 'pending' })).toBe(false);
  });
});
