import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Сторож сервера: съём черновика не отбивается гейтом устаревания.
 *
 * Инцидент 03.12.2026 (владелец: «черновики висят и не уходят», PC76): сервер
 * отбивал СЪЁМ черновика как «устаревшую строку» — гейт устаревания одинаков для
 * правки содержимого и для съёма, а для съёма это неверно: после сохранения
 * карточки черновик больше не нужен. Строка оставалась живой на сервере, клиент
 * ронял съём с очереди, pull привозил живую копию обратно — черновик висел в
 * панели «Черновики».
 *
 * Правило — общее (`shared/src/domain/cardDraftSyncRules.ts`), сервер обязан звать
 * ИХ: свои копии правила расходятся с клиентскими (ADR-0011).
 */

const APPLY_PUSH = fileURLToPath(new URL('./applyPushBatch.ts', import.meta.url));

describe('сервер: съём черновика не отбивается гейтом устаревания', () => {
  it('правило подключено из общего модуля', () => {
    const source = readFileSync(APPLY_PUSH, 'utf8');
    expect(source).toContain('cardDraftTombstoneWins');
    expect(source).toContain("from '@matricarmz/shared'");
  });

  it('правило применяется ДО сверки версий (иначе отказ случился бы раньше)', () => {
    const source = readFileSync(APPLY_PUSH, 'utf8');
    const ruleAt = source.indexOf('if (cardDraftTombstoneWins(tableName, r)) return true;');
    const seqAt = source.indexOf('const incomingSeq = conflictBaseSeq(r);');
    expect(ruleAt).toBeGreaterThan(-1);
    expect(seqAt).toBeGreaterThan(ruleAt);
  });
});
