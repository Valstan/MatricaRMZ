import { describe, expect, it } from 'vitest';

import { normalizeValentinkiState, unavailableValentinkiState, valentinkiRefusalReason } from './valentinkiState.js';

/**
 * «Валентинки» в поставке клиента (промт КАРМАНА #285), честность на планшете.
 *
 * Рендерер у десктопа и у планшета ОДИН, а канала `clientOps:valentinki:status` на
 * планшете нет: мост отвечает отказом. Без приведения ответа к состоянию renderer читал бы
 * у отказа `installed === undefined` и обещал оператору «поставится из поставки клиента» —
 * а на планшете этого не бывает никогда.
 */
describe('состояние «Валентинок» приводится к честному виду', () => {
  it('состояние с машины проходит насквозь', () => {
    const raw = {
      installed: true,
      running: true,
      exePath: 'C:/Program Files/Валентинки/Валентинки.exe',
      installDir: 'C:/Program Files/Валентинки',
      supplyAvailable: true,
      supplyVersion: '1.7.1',
      installedVersion: '1.7.1',
      autoNeonSupported: true,
    };
    const state = normalizeValentinkiState(raw);
    expect(state.installed).toBe(true);
    expect(state.running).toBe(true);
    expect(state.supplyVersion).toBe('1.7.1');
    expect(state.autoNeonSupported).toBe(true);
    expect(state.unavailable).toBe(false);
    expect(state.unavailableReason).toBe('');
  });

  it('старая сборка без режима «Автоматически» — честный «не знает», а не молчок', () => {
    // Ответ старого клиента поля не содержит: «не знает» — это и есть честный ответ.
    const state = normalizeValentinkiState({
      installed: true,
      running: true,
      exePath: '',
      installDir: '',
      supplyAvailable: true,
      supplyVersion: '1.8.0',
      installedVersion: '1.8.0',
    });
    expect(state.autoNeonSupported).toBe(false);
  });

  it('отказ моста планшета становится «недоступно» — с причиной, а не «не установлено»', () => {
    const state = normalizeValentinkiState({
      ok: false,
      error:
        'канал не заведён на планшете: clientOps:valentinki:status — праздничное оформление рабочего стола ставится на компьютер с Windows; на планшете украшать нечего',
    });
    expect(state.unavailable).toBe(true);
    expect(state.installed).toBe(false);
    expect(state.unavailableReason).toContain('на планшете украшать нечего');
    // Причина не должна начинаться с технического хвоста — оператору нужен смысл.
    expect(state.unavailableReason.startsWith('канал не заведён')).toBe(false);
  });

  it('причина достаётся из хвоста отказа', () => {
    expect(valentinkiRefusalReason('канал не заведён на планшете: clientOps:x — причина')).toBe('причина');
    expect(valentinkiRefusalReason('просто ошибка без тире')).toBe('просто ошибка без тире');
    expect(valentinkiRefusalReason('ошибка - с дефисом')).toBe('с дефисом');
  });

  it('мусор вместо ответа — тоже «недоступно», а не «состояние неизвестно»', () => {
    for (const raw of [null, undefined, 42, 'строка', {}]) {
      const state = normalizeValentinkiState(raw);
      expect(state.unavailable, `для ${JSON.stringify(raw)}`).toBe(true);
      expect(state.unavailableReason.length).toBeGreaterThan(10);
    }
  });

  it('честное «недоступно» — пустое состояние без обещания установки', () => {
    const state = unavailableValentinkiState('на планшете украшать нечего');
    expect(state.installed).toBe(false);
    expect(state.running).toBe(false);
    expect(state.supplyAvailable).toBe(false);
    expect(state.supplyVersion).toBe('');
    expect(state.autoNeonSupported).toBe(false);
    expect(state.unavailable).toBe(true);
  });
});
