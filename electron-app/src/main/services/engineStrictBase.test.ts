import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { overlayStrictEngineCardValues, type EngineCardValueMap } from './engineStrictBase.js';

/**
 * B6.2-1 — строгая реплика карточки двигателя становится БАЗОЙ значений.
 *
 * Замер по проде 01.01.2027 (read-only, `matricarmz_dev` не трогали):
 *  - двигателей без живой строки `erp_engine_cards` — 1, и он ПУСТОЙ (в EAV по нему тоже
 *    ничего нет) ⇒ потеря данных при снятии EAV-базы не грозит;
 *  - `engine_number` лежит только в EAV — 0 двигателей;
 *  - статусных флагов «истина только в EAV» — 0 ⇒ строгая строка главная и по флагам;
 *  - пробелы строгой строки есть: `arrival_date` — 638 двигателей, `contract_id` — 10 ⇒ их
 *    закрывает EAV-подложка, а снимает серверный бэкфилл (следующий шаг).
 */

const here = dirname(fileURLToPath(import.meta.url));

function values(entries: Record<string, unknown>): EngineCardValueMap {
  const map: EngineCardValueMap = new Map();
  for (const [id, value] of Object.entries(entries)) {
    map.set(id, { json: value === null ? null : JSON.stringify(value), updatedAt: 1 });
  }
  return map;
}

describe('B6.2-1: строгая реплика — база значений карточки', () => {
  it('значение из реплики главнее значения из EAV', () => {
    const map = values({ 'd-number': 'СТАРЫЙ-Д-777' });
    overlayStrictEngineCardValues({
      values: map,
      defs: { engine_number: 'd-number' },
      snake: { engine_number: 'Д-777' },
      updatedAt: 100,
    });
    expect(map.get('d-number')?.json).toBe('"Д-777"');
    expect(map.get('d-number')?.updatedAt).toBe(100);
  });

  it('пробел реплики закрывает EAV (легаси-карточка)', () => {
    const map = values({ 'd-arrival': 1700000000000 });
    overlayStrictEngineCardValues({
      values: map,
      defs: { arrival_date: 'd-arrival' },
      snake: { arrival_date: null },
      updatedAt: 100,
    });
    expect(map.get('d-arrival')?.json).toBe('1700000000000');
  });

  it('флаг из реплики главнее—even когда он снят', () => {
    const map = values({ 'd-scrap': true });
    overlayStrictEngineCardValues({
      values: map,
      defs: { status_scrap_confirmed: 'd-scrap' },
      snake: { status_scrap_confirmed: false },
      updatedAt: 100,
    });
    expect(map.get('d-scrap')?.json).toBe('false');
  });

  it('дата статуса из реплики главнее даты из EAV', () => {
    const map = values({ 'd-sent-date': 1 });
    overlayStrictEngineCardValues({
      values: map,
      defs: { status_customer_sent_date: 'd-sent-date' },
      snake: { status_customer_sent_date: 1700000000000 },
      updatedAt: 100,
    });
    expect(map.get('d-sent-date')?.json).toBe('1700000000000');
  });

  it('код без определения в EAV пропускается (строгие поля карточки не EAV)', () => {
    const map = values({});
    overlayStrictEngineCardValues({
      values: map,
      defs: {},
      snake: { engine_kind: 'civil', product_name: 'Генератор' },
      updatedAt: 100,
    });
    expect(map.size).toBe(0);
  });
});

describe('B6.2-1: список двигателей читает реплику, а не EAV', () => {
  const source = readFileSync(join(here, 'engineService.ts'), 'utf8');

  it('наложение реплики — общим помощником, а не девятью кодами вручную', () => {
    expect(source).toContain('overlayStrictEngineCardValues(');
    expect(source).toContain("from './engineStrictBase.js'");
  });

  it('старый оверлей «девять кодов по времени» снят', () => {
    expect(source).not.toContain('strictTs >= cur.updatedAt');
    expect(source).not.toContain("[numberDefId, 'engine_number'],");
  });

  it('помощник накрывает ВСЕ замороженные коды карточки, а не только девять', () => {
    const helper = readFileSync(join(here, 'engineStrictBase.ts'), 'utf8');
    expect(helper).toContain('ENGINE_CARD_EAV_CODES');
  });
});
