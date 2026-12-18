import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

/**
 * ПОКРЫТИЕ ПУБЛИКАТОРА — поля карточки двигателя (заказ владельца 17.12.2026,
 * шаг Э2.4б).
 *
 * Строгая карточка `erp_engine_cards` публикуется в парк ДВАЖДЫ:
 *  · push'ем клиента — строка приходит из реестра синка целиком;
 *  · зеркалом EAV — триггер пересобирает строку карточки и ставит ей
 *    `sync_status='pending'`, а публикатор (`toEngineCardInput`) везёт её в
 *    журнал. Свою карту полей он строит РУКАМИ.
 *
 * Разрыв в этой ручной карте — молчаливый: клиент читает payload как ПОЛНУЮ
 * строку карточки (`applyPulledChanges`), и поле, которого в payload нет,
 * обнуляется в реплике. Вид экземпляра (или ручной вид двигателя) в карточке
 * при этом «держится» только до первого зеркала — а оно срабатывает на
 * каждой правке карточки на сервере.
 *
 * Именно так и вышло: `engine_kind` и product-поля в карте публикатора
 * отсутствовали ⇒ pull затирал их в реплике клиента.
 *
 * Сторож сверяет карту публикатора с контрактом строки карточки в реестре
 * синка (`shared/src/sync/registry.ts`): каждое поле контракта, кроме
 * служебного хвоста (`last_server_seq`, `sync_status` — их ставит журнал),
 * должно быть в карте публикатора.
 */
const PUBLISHER = readFileSync(new URL('./dictionarySyncPublisherService.ts', import.meta.url), 'utf8');
const REGISTRY = readFileSync(new URL('../../../../shared/src/sync/registry.ts', import.meta.url), 'utf8');

/** Служебный хвост строки: его ставит журнал, а не публикатор. */
const LEDGER_FIELDS = new Set(['last_server_seq', 'sync_status']);

/** Поля строки карточки в контракте синка (dto-имена). */
function contractFields(): string[] {
  const start = REGISTRY.indexOf('const ERP_ENGINE_CARD_FIELDS');
  expect(start, 'в registry.ts нет ERP_ENGINE_CARD_FIELDS').toBeGreaterThan(-1);
  const open = REGISTRY.indexOf('(', REGISTRY.indexOf('withBase(', start));
  let depth = 0;
  let end = open;
  for (let i = open; i < REGISTRY.length; i += 1) {
    if (REGISTRY[i] === '(') depth += 1;
    else if (REGISTRY[i] === ')') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const body = REGISTRY.slice(open, end);
  return [...body.matchAll(/dto:\s*'([^']+)'/g)].map((m) => m[1] as string);
}

/** Поля, которые публикатор везёт для карточки. */
function publishedFields(): Set<string> {
  return new Set([...bodyOf('export function toEngineCardInput').matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1] as string));
}

/** Тело функции публикатора. */
function bodyOf(fn: string): string {
  const start = PUBLISHER.indexOf(fn);
  expect(start, `в публикаторе нет ${fn}`).toBeGreaterThan(-1);
  return PUBLISHER.slice(start, PUBLISHER.indexOf('\n}', start));
}

describe('публикатор везёт все поля карточки', () => {
  it('в карте публикатора есть каждое поле контракта карточки', () => {
    const published = publishedFields();
    const missing = contractFields()
      .filter((f) => !LEDGER_FIELDS.has(f))
      .filter((f) => !published.has(f));
    expect(
      missing,
      `поля карточки не публикуются: ${missing.join(', ')} — pull затрёт их в реплике клиента`,
    ).toEqual([]);
  });

  it('пустая строка «снято» едет как пустая строка, а не как null', () => {
    // У карточки '' и null — РАЗНЫЕ значения (как у ручного вида двигателя):
    // '' — «снято оператором», null — «не было». Свернуть их в публикаторе
    // нельзя: признак снятия потерялся бы по дороге в парк.
    const card = bodyOf('export function toEngineCardInput');
    expect(card).toContain("engine_kind: row['engineKind'] == null ? null : String(row['engineKind'])");
    expect(card).toContain("product_name: row['productName'] == null ? null : String(row['productName'])");
    // Свёртка '' ⇒ null в этих двух полях — ровно тот дефект, который и чинится.
    expect(card).not.toContain("engine_kind: textOrNullIn(row, 'engineKind')");
    expect(card).not.toContain("product_name: textOrNullIn(row, 'productName')");
  });

  it('вид экземпляра и вид работ — закрытый список (пустая строка не едет)', () => {
    const card = bodyOf('export function toEngineCardInput');
    expect(card).toContain("product_type: textOrNullIn(row, 'productType')");
    expect(card).toContain("work_kind: textOrNullIn(row, 'workKind')");
    expect(card).toContain("nomenclature_id: uuidOrNullIn(row, 'nomenclatureId')");
  });
});
