import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Сторож: версионный барьер стоит на двери записи ДО применения батча.
 *
 * Отказ 426 на `POST /tx/submit` безопасен только пока он происходит раньше
 * `applyLedgerTxs`: батч не применён, строки клиента остаются `pending`. Если барьер
 * окажется после применения, отказ будет ложью — данные уже записаны.
 */
const ledger = readFileSync(fileURLToPath(new URL('../../routes/ledger.ts', import.meta.url)), 'utf8');

describe('маршрут /tx/submit: версионный барьер', () => {
  it('барьер стоит до применения транзакций', () => {
    const gate = ledger.indexOf('evaluateWriteVersionGate(');
    const apply = ledger.indexOf('applyLedgerTxs(');
    expect(gate, 'барьер не подключён к маршруту').toBeGreaterThan(-1);
    expect(apply).toBeGreaterThan(-1);
    expect(gate, 'барьер обязан стоять до applyLedgerTxs').toBeLessThan(apply);
  });

  it('отказ — 426 с требуемой версией', () => {
    const gate = ledger.indexOf('evaluateWriteVersionGate(');
    const block = ledger.slice(gate, gate + 1200);
    expect(block).toContain('status(426)');
    expect(block).toContain('required_client_version');
    expect(block).toContain("error: 'upgrade_required'");
  });

  it('маршрут принимает версию клиента', () => {
    expect(ledger).toContain('client_version: z.string()');
  });
});
