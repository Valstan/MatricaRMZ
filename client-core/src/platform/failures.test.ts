// Тесты карты отказов: правило «отказ называет причину» — одно, списки причин —
// платформенные (этап 2, п. 8 плана веб-паритета).
import { describe, expect, it } from 'vitest';

import { channelRefusalReason, exceptionDomains } from './failures.js';
import { WEB_FAILURE_MAP } from './web/failureMap.js';

describe('карта отказов: причина есть у каждого отказа', () => {
  it('точный канал отказывает со своей причиной', () => {
    const reason = channelRefusalReason('reports:presetPdf', WEB_FAILURE_MAP);
    expect(reason, 'канал без причины — молчаливый отказ').toBeTruthy();
    expect(reason).toContain('PDF без диалога');
  });

  it('домен-исключение отказывает по префиксу своего канала', () => {
    const reason = channelRefusalReason('scan:start', WEB_FAILURE_MAP);
    expect(reason).toBeTruthy();
    expect(reason).toContain('сканер');
  });

  it('неизвестный канал отказа не имеет — он должен работать', () => {
    expect(channelRefusalReason('ledger:push', WEB_FAILURE_MAP)).toBeNull();
  });

  it('печать ОТЧЁТОВ в браузере ЕСТЬ (решение владельца 03.12.2026) — отказа нет', () => {
    // Каналы печати отчётов в отказ не попадают: печать браузера интерактивна
    // (диалог печати, этап 5). На планшете они отказаны — там печать идёт через
    // скрытое окно Electron. Если правило поменяется — тест упадёт.
    expect(channelRefusalReason('reports:presetPrint', WEB_FAILURE_MAP)).toBeNull();
    expect(channelRefusalReason('reports:customPrint', WEB_FAILURE_MAP)).toBeNull();
    expect(channelRefusalReason('reportsBuilder:print', WEB_FAILURE_MAP)).toBeNull();
  });

  it('печать вложений В ФАЙЛ в браузере отказана: диска нет', () => {
    // `files:print` — это печать вложений в папку, а не печать через диалог.
    const reason = channelRefusalReason('files:print', WEB_FAILURE_MAP);
    expect(reason, 'печать в файл без диска — отказ с причиной').toBeTruthy();
    expect(reason).toContain('файловой системы');
  });

  it('имена доменов-исключений видны для гейта паритета', () => {
    const domains = exceptionDomains(WEB_FAILURE_MAP);
    expect(domains.has('Scanner')).toBe(true);
    expect(domains.has('Files')).toBe(true);
  });

  it('у каждой причины есть текст: «на планшете этого нет» — не причина', () => {
    const rules = [...WEB_FAILURE_MAP.channels, ...WEB_FAILURE_MAP.domains];
    for (const rule of rules) {
      expect(rule.reason.trim().length, 'пустая причина отказа').toBeGreaterThan(20);
    }
  });
});
