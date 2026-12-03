import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Сторож: правила черновиков читают ОБЕ стороны (клиент и сервер) из одного
 * места, а снятие черновика в карточке идёт в правильном порядке.
 *
 * Инцидент 03.12.2026 (владелец: «черновики висят и не уходят», PC76):
 * `server.sync.conflict_resolved` по таблице `card_drafts` каждые несколько минут.
 * Правила примитива — в `shared/src/domain/cardDraftSyncRules.ts`; клиент и
 * сервер обязаны звать ИХ, а не свои копии (иначе стороны снова разойдутся —
 * ровно то, из-за чего ADR-0011).
 */

const SYNC_SERVICE = fileURLToPath(new URL('../syncService.ts', import.meta.url));
const CLIENT_RULES = fileURLToPath(new URL('./cardDraftSyncRules.ts', import.meta.url));
const HOOK = fileURLToPath(new URL('../../../renderer/src/ui/hooks/useDraftWriteGuard.ts', import.meta.url));

const PAGES = [
  'ContractDetailsPage.tsx',
  'CounterpartyDetailsPage.tsx',
  'EmployeeDetailsPage.tsx',
  'EngineBrandDetailsPage.tsx',
  'EngineDetailsPage.tsx',
  'SimpleMasterdataDetailsPage.tsx',
  'SupplyRequestDetailsPage.tsx',
  'WorkOrderDetailsPage.tsx',
];

function pageSource(file: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../renderer/src/ui/pages/${file}`, import.meta.url)), 'utf8');
}

describe('клиент: правила черновиков подключены', () => {
  it('pull применяет набор колонок с защитой локального съёма', () => {
    const source = readFileSync(SYNC_SERVICE, 'utf8');
    expect(source).toContain('buildCardDraftPullConflictSet');
    expect(source).toContain('buildCardDraftPullConflictSet(cardDrafts)');
  });

  it('отказ по съёму не снимает черновик с очереди', () => {
    const source = readFileSync(SYNC_SERVICE, 'utf8');
    expect(source).toContain('draftTombstonesToKeepPending');
  });

  it('клиентские правила берут таблицу и признаки из общего модуля', () => {
    const source = readFileSync(CLIENT_RULES, 'utf8');
    expect(source).toContain("from '@matricarmz/shared'");
    expect(source).toContain('CARD_DRAFTS_TABLE');
    expect(source).toContain('cardDraftTombstoneKeepsPending');
  });
});

describe('карточка: черновик снимается в правильном порядке', () => {
  it('гард снимает черновик через общий помощник', () => {
    const hook = readFileSync(HOOK, 'utf8');
    expect(hook).toContain('clearDraftSafely');
    // ПОРЯДОК: сессия чистая → таймер снят → ждём записи в полёте → снимаем.
    const cleanAt = hook.indexOf('args.markSessionClean();');
    const waitAt = hook.indexOf('await awaitPendingDraftWrite();');
    const clearAt = hook.indexOf('await args.clear();');
    expect(cleanAt).toBeGreaterThan(-1);
    expect(waitAt).toBeGreaterThan(cleanAt);
    expect(clearAt).toBeGreaterThan(waitAt);
  });

  it('гард ждёт ВСЕ записи в полёте, а не только последнюю', () => {
    const hook = readFileSync(HOOK, 'utf8');
    expect(hook).toContain('writesRef.current.add(write)');
    expect(hook).toContain('Promise.allSettled(pending)');
  });

  it('каждая карточка с черновиком снимает его через общий помощник', () => {
    for (const page of PAGES) {
      const source = pageSource(page);
      expect(source, `${page}: clearDraft должен звать clearDraftSafely`).toContain('clearDraftSafely');
      // Старый порядок (снять черновик, потом погасить грязь) больше не используется.
      expect(source, `${page}: нельзя ждать запись в полёте и снимать черновик напрямую`).not.toMatch(
        /async function clearDraft\(\) \{\s*\n\s*await awaitPendingDraftWrite\(\);/,
      );
    }
  });
});
