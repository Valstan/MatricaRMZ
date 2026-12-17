// Шим E2E для веба (`platform/web/e2eCrypto.ts`) — модуль, который подставляется
// вместо `electron-app/src/main/services/sync/e2eCrypto.ts` при сборке веб-оболочки.
//
// ЧТО ТУТ РЕШЕНО. Движок синка зовёт `encryptRowSensitive` БЕЗ условия
// (`syncService.ts:1906`, `toLedgerTx`) — ровно как на десктопе, где ключа просто
// нет. Пока шим отказывал на ПУСТОМ ключе, КАЖДЫЙ push веба падал ⇒ ни документ,
// ни карточка не создавались (живой прогон 15.12.2026: `sync ok pushed=0 …
// pushError=E2E-шифрование в браузере не поддерживается`).
//
// ПРАВИЛО. Контракт десктопа (`e2eCrypto.ts:49` и `:61`): ключа нет ⇒ строка идёт
// как есть; ключ ЕСТЬ ⇒ работа с шифрованием. В браузере ключа быть не может —
// значит, ветка «строка как есть» обязана совпадать с десктопом, а отказ остаётся
// только на невозможной ветке (страховка на будущее, если E2E когда-нибудь включат).
import { describe, expect, it } from 'vitest';

import { decryptRowSensitive, encryptRowSensitive, getE2eKeys, isE2eEnabled } from './e2eCrypto.js';

describe('шим E2E веба: контракт десктопа', () => {
  it('E2E в браузере выключен, ключей нет', () => {
    expect(isE2eEnabled()).toBe(false);
    expect(getE2eKeys().primary).toBeNull();
    expect(getE2eKeys().all).toHaveLength(0);
  });

  it('без ключа шифрование — no-op, как на десктопе (иначе падает весь push)', () => {
    const row = { id: 'r1', meta_json: '{"a":1}' };
    expect(encryptRowSensitive(row, null)).toBe(row);
    expect(encryptRowSensitive(row, undefined)).toBe(row);
  });

  it('без ключей расшифровка — no-op, как на десктопе', () => {
    const row = { id: 'r1', payload_json: '{"b":2}' };
    expect(decryptRowSensitive(row, [])).toBe(row);
  });

  it('если ключ ВСЁ-ТАКИ есть — отказ, а не молчаливая запись открытым текстом', () => {
    expect(() => encryptRowSensitive({ payload: 'секрет' }, Buffer.from('key'))).toThrow(/E2E-шифрование/i);
    expect(() => decryptRowSensitive({ payload: 'секрет' }, [Buffer.from('key')])).toThrow(/E2E-шифрование/i);
  });
});
