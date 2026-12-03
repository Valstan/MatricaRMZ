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
const SYNC_WRITE = fileURLToPath(new URL('./syncWriteService.ts', import.meta.url));
const LEDGER_SERVICE = fileURLToPath(new URL('../../ledger/ledgerService.ts', import.meta.url));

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

  it('П4: свежая живая правка переживает старый тумстоун — тоже до сверки версий', () => {
    const source = readFileSync(APPLY_PUSH, 'utf8');
    expect(source).toContain('cardDraftFreshLiveBeatsTombstone');
    const ruleAt = source.indexOf('if (cardDraftFreshLiveBeatsTombstone(tableName, r, cur)) return true;');
    const seqAt = source.indexOf('const incomingSeq = conflictBaseSeq(r);');
    expect(ruleAt).toBeGreaterThan(-1);
    expect(seqAt).toBeGreaterThan(ruleAt);
  });
});

describe('сервер: номер отвергнутой строки не уезжает вперёд', () => {
  it('канонический путь не штампует строку журналом (номер ставит applyPushBatch)', () => {
    const source = readFileSync(SYNC_WRITE, 'utf8');
    expect(source).toContain('signAndAppendDetailed(payloads, { stampRows: false })');
  });

  it('прямые писатели (они пишут строку САМИ) штамп сохраняют', () => {
    // Штамп по умолчанию — включён: `stampRows !== false`.
    const source = readFileSync(SYNC_WRITE, 'utf8');
    expect(source).not.toContain('stampRows: true');
  });

  it('журнал штампит строку только когда это явно не запрещено', () => {
    const source = readFileSync(LEDGER_SERVICE, 'utf8');
    expect(source).toContain('if (opts.stampRows !== false) await stampRowSeq(tx, out);');
    // Опция объявлена и документирована — иначе её нельзя будет найти по слову.
    expect(source).toContain('export type LedgerAppendOptions');
  });
});
