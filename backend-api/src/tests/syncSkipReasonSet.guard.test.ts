import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LWW_REJECTED_REASON, engineReservationSkipReason, isKnownSyncSkipReason } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

import { ENGINE_CARD_GATE_REASONS } from '../services/sync/engineCardPushGuard.js';
import { ENGINE_DELETE_REASON_REQUIRED } from '../services/sync/engineDeleteReasonGuard.js';

/**
 * Сторож: сервер называет отказ строке ТОЛЬКО причиной из закрытого набора.
 *
 * Почему сторож (промт КАРМАНА #637, инцидент 02.12.2026 — машины PC76 и PC78):
 * набор причин отказа был ОТКРЫТ, а клиент читал любую незнакомую причину как
 * «ждёт зависимости» — вечное ожидание. Сервер 3.152.0 отвергал строки безымянно
 * (`conflict`), клиент держал их в `pending` сутки: счётчик застрявших строк не
 * падал, тревога «очередь застряла» срабатывала каждые полчаса, а работа
 * оператора лежала в очереди, хотя сервер её уже принял.
 *
 * Теперь набор закрыт и лежит в `shared/src/domain/syncSkipReasons.ts`
 * (`isKnownSyncSkipReason`). Этот сторож — вторая линия: новая причина, которую
 * сервер начнёт называть, обязана появиться в наборе вместе с правилом клиента,
 * иначе гейт red.
 */

const here = dirname(fileURLToPath(import.meta.url));
const readSource = (rel: string) => readFileSync(resolve(here, '..', rel), 'utf8');

/** Файлы, где сервер называет причину отказа строке батча. */
const EMITTERS = [
  'services/sync/applyPushBatch.ts',
  'services/sync/ledgerAuthzGuard.ts',
  'services/sync/engineCardPushGuard.ts',
  'services/sync/engineDeleteReasonGuard.ts',
  'services/sync/entityReferenceGuard.ts',
];

/** Места, где отказ попадает в ответ клиенту (`skipped`). */
const MARKERS = ['addSkippedRow(', 'denied.push(', 'skipped.push('];

/**
 * Выражения, которые не читаются как строковый литерал, — их значение известно
 * точно: константы живых модулей или локальные функции с понятным результатом.
 */
const KNOWN_TOKENS: Array<[string, string]> = [
  ['LWW_REJECTED_REASON', LWW_REJECTED_REASON],
  ['ENGINE_CARD_GATE_REASONS.numberDup', ENGINE_CARD_GATE_REASONS.numberDup],
  ['ENGINE_CARD_GATE_REASONS.pairDup', ENGINE_CARD_GATE_REASONS.pairDup],
  // Карточка изделия без наименования (Э5.2a): причина из общего набора
  // (`shared/src/domain/syncSkipReasons.ts`), клиент её понимает.
  ['ENGINE_CARD_GATE_REASONS.productNameMissing', ENGINE_CARD_GATE_REASONS.productNameMissing],
  ['ENGINE_DELETE_REASON_REQUIRED', ENGINE_DELETE_REASON_REQUIRED],
  // Замок двигателя: `reserved:<кто>:<когда>` — клиент ждёт, когда снимут.
  ['engineReservationSkipReason', engineReservationSkipReason({ holderLogin: 'tester', expiresAt: 1_700_000_000_000 } as never)],
  // Ссылочная целостность: `invalid_reference: [...]` (entityReferenceGuard).
  ['issueReason', 'invalid_reference: []'],
];

type Extracted = { file: string; expression: string; reason: string | null };

function extractReasons(): Extracted[] {
  const out: Extracted[] = [];
  for (const file of EMITTERS) {
    const source = readSource(file);
    const lines = source.split(/\r?\n/);
    lines.forEach((line, index) => {
      const hasMarker = MARKERS.some((marker) => line.includes(marker));
      if (!hasMarker) return;
      // Причина может стоять на следующей строке (формат объекта в столбик).
      const lineWithReason = line.includes('reason:') ? line : lines[index + 1] ?? '';
      const at = lineWithReason.indexOf('reason:');
      if (at < 0) return;
      const expression = lineWithReason.slice(at + 'reason:'.length).trim().replace(/,$/, '');
      out.push({ file, expression, reason: resolveReason(expression) });
    });
  }
  return out;
}

function resolveReason(expression: string): string | null {
  const literal = /^'([^']*)'/.exec(expression);
  if (literal) return literal[1]!;
  const template = /^`([^`]*)`/.exec(expression);
  if (template) {
    // Статичный префикс шаблонной строки: `forbidden:${...}` → `forbidden:`.
    return template[1]!.split('${')[0]!.trim();
  }
  for (const [token, reason] of KNOWN_TOKENS) {
    if (expression.includes(token)) return reason;
  }
  // `opts?.staleReason ?? LWW_REJECTED_REASON` — важна подстановка справа.
  if (expression.includes('??')) {
    const fallback = expression.split('??').pop()!.trim();
    if (fallback && fallback !== expression) return resolveReason(fallback);
  }
  return null;
}

describe('причины отказа сервера — из закрытого набора', () => {
  const found = extractReasons();

  it('сторож вообще нашёл места, где сервер называет отказ', () => {
    // Пустой список — сторож ничего не проверяет: это хуже, чем падение.
    expect(found.length).toBeGreaterThan(5);
  });

  it('каждая названная причина — из набора, который знает клиент', () => {
    const unknown = found.filter((item) => item.reason == null || !isKnownSyncSkipReason(item.reason));
    expect(
      unknown.map((item) => `${item.file}: ${item.expression}`),
    ).toEqual([]);
  });

  it('безымянный отказ в коде сервера не остался', () => {
    // `conflict` без расшифровки — это тот самый отказ, из-за которого машины PC76 и
    // PC78 висели в очереди сутки (сервер 3.152.0 и раньше). В коде он больше не
    // встречается: сервер называет причину, клиент её понимает.
    const bare = found.filter((item) => item.reason === 'conflict');
    expect(bare.map((item) => `${item.file}: ${item.expression}`)).toEqual([]);
  });
});
