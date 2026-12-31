import { describe, expect, it } from 'vitest';

import {
  WRITE_MIN_CLIENT_VERSION_ENV,
  evaluateWriteVersionGate,
  readWriteMinClientVersion,
} from './clientVersionGate.js';

/**
 * Версионный барьер двери записи (решение владельца 31.12.2026).
 *
 * Проверяем ровно то, что делает отказ безопасным: порог по умолчанию ВЫКЛЮЧЕН (иначе
 * текущий активный парк перестанет писать), а при включённом пороге отстаёт и тот, кто
 * версию не прислал, — старые сборки поля `client_version` не знают.
 */
describe('версионный барьер двери записи', () => {
  it('порог по умолчанию выключен — запись пускаем всех', () => {
    expect(readWriteMinClientVersion({}).min).toBeNull();
    expect(evaluateWriteVersionGate(null, null).allowed).toBe(true);
    expect(evaluateWriteVersionGate('3.1.0', null).allowed).toBe(true);
  });

  it('порог включается переменной окружения', () => {
    const cfg = readWriteMinClientVersion({ [WRITE_MIN_CLIENT_VERSION_ENV]: ' 3.177.0 ' });
    expect(cfg).toEqual({ min: '3.177.0', invalid: null });
  });

  it('мусор в переменной порог не включает — и не молчит об этом', () => {
    const cfg = readWriteMinClientVersion({ [WRITE_MIN_CLIENT_VERSION_ENV]: 'не версия' });
    expect(cfg.min).toBeNull();
    expect(cfg.invalid).toBe('не версия');
  });

  it('клиент на пороге или новее — пускаем', () => {
    expect(evaluateWriteVersionGate('3.177.0', '3.177.0').allowed).toBe(true);
    expect(evaluateWriteVersionGate('3.178.0', '3.177.0').allowed).toBe(true);
  });

  it('отставший клиент получает отказ с требуемой версией', () => {
    expect(evaluateWriteVersionGate('3.176.0', '3.177.0')).toEqual({
      allowed: false,
      requiredVersion: '3.177.0',
      clientVersion: '3.176.0',
    });
  });

  it('клиент без версии при включённом пороге — отказ (старые сборки поле не шлют)', () => {
    expect(evaluateWriteVersionGate(null, '3.177.0')).toEqual({
      allowed: false,
      requiredVersion: '3.177.0',
      clientVersion: null,
    });
    expect(evaluateWriteVersionGate('   ', '3.177.0').allowed).toBe(false);
    expect(evaluateWriteVersionGate('не версия', '3.177.0').allowed).toBe(false);
  });

  it('эпохи нумерации сравниваются по эпохе, а не числами (3.x новее CalVer и 1.x)', () => {
    expect(evaluateWriteVersionGate('2026.814.1503', '3.177.0').allowed).toBe(false);
    expect(evaluateWriteVersionGate('1.14.19', '3.177.0').allowed).toBe(false);
    expect(evaluateWriteVersionGate('3.177.0', '2026.814.1503').allowed).toBe(true);
  });
});
