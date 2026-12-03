import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Сторож: общие старые черновики (uuid v4) не должны вернуться в push.
 *
 * Правка `legacySharedDraftPolicy.ts` (инцидент 03.12.2026: «черновики не уходят у
 * клиентов… висят черновиками») держит правило в одном месте, а `syncService.ts`
 * обязан его применять в ДВУХ местах:
 *  1) сборка очереди push — общие строки не уходят и снимаются с очереди;
 *  2) применение pull'а — общая строка с сервера не воскресает.
 *
 * Сторож читает исходник (как остальные сторожа этого репозитория): тест ловит
 * «правило есть, а код его не зовёт» — ровно тот случай, из-за которого правка
 * тихо перестала работать.
 */

const SYNC_SERVICE = fileURLToPath(new URL('../syncService.ts', import.meta.url));
const source = readFileSync(SYNC_SERVICE, 'utf8');

describe('syncService: общие старые черновики не шлём и не воскрешаем', () => {
  it('правило подключено', () => {
    expect(source).toContain('partitionDraftsForPush');
    expect(source).toContain('shouldApplyIncomingDraft');
  });

  it('сборка очереди push отделяет общие строки и снимает их с очереди', () => {
    expect(source).toContain('partitionDraftsForPush(pendingDrafts)');
    expect(source).toContain('push skip legacy shared card_drafts');
    // Общая строка не должна попасть в отправляемый набор.
    expect(source).toMatch(/for \(const row of ownDrafts\)/);
  });

  it('pull не применяет общую строку с сервера', () => {
    expect(source).toContain('shouldApplyIncomingDraft(String(payload.id ?? \'\'))');
  });
});
