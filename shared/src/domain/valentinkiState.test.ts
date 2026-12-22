import { describe, expect, it } from 'vitest';

import { normalizeValentinkiState, unavailableValentinkiState, valentinkiRefusalReason, valentinkiStateText } from './valentinkiState.js';

/**
 * «Валентинки» в нативном оформлении (переход на натив, 21.12.2026), честность на планшете.
 *
 * Рендерер у десктопа и у планшета ОДИН, а канала `clientOps:valentinki:status` на
 * планшете нет: мост отвечает отказом. Без приведения ответа к состоянию renderer читал бы
 * у отказа `running === undefined` и обещал оператору оформление — а на планшете этого не
 * бывает никогда.
 */
describe('состояние оформления приводится к честному виду', () => {
  it('состояние с машины проходит насквозь', () => {
    const raw = {
      running: true,
      visible: true,
      reason: 'ok',
      settings: { calendarWidget: true },
      legacyInstalled: false,
      legacyRunning: false,
      legacyChoice: '',
    };
    const state = normalizeValentinkiState(raw);
    expect(state.running).toBe(true);
    expect(state.visible).toBe(true);
    expect(state.reason).toBe('ok');
    expect(state.legacyInstalled).toBe(false);
    expect(state.legacyChoice).toBe('');
    expect(state.unavailable).toBe(false);
    expect(state.unavailableReason).toBe('');
  });

  it('прежняя отдельная программа на машине — видна в состоянии', () => {
    const state = normalizeValentinkiState({
      running: false,
      visible: false,
      reason: 'выключено',
      legacyInstalled: true,
      legacyRunning: true,
      legacyChoice: '',
    });
    expect(state.legacyInstalled).toBe(true);
    expect(state.legacyRunning).toBe(true);
    // Решение не принято — значит, нативное оформление выключено.
    expect(state.legacyChoice).toBe('');
  });

  it('чужая строка в поле решения — не «что-то левое», а «решения нет»', () => {
    const state = normalizeValentinkiState({ running: false, visible: false, legacyChoice: 'как-нибудь' });
    expect(state.legacyChoice).toBe('');
  });

  it('отказ моста планшета становится «недоступно» — с причиной, а не «не работает»', () => {
    const state = normalizeValentinkiState({
      ok: false,
      error:
        'канал не заведён на планшете: clientOps:valentinki:status — праздничное оформление рабочего стола ставится на компьютер с Windows; на планшете украшать нечего',
    });
    expect(state.unavailable).toBe(true);
    expect(state.running).toBe(false);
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

  it('честное «недоступно» — пустое состояние без обещания оформления', () => {
    const state = unavailableValentinkiState('на планшете украшать нечего');
    expect(state.running).toBe(false);
    expect(state.visible).toBe(false);
    expect(state.legacyInstalled).toBe(false);
    expect(state.legacyChoice).toBe('');
    expect(state.unavailable).toBe(true);
  });
});

describe('текст состояния — один на оба окна', () => {
  const base = {
    running: false,
    visible: false,
    reason: 'выключено',
    settings: {} as never,
    legacyInstalled: false,
    legacyRunning: false,
    legacyChoice: '' as const,
    unavailable: false,
    unavailableReason: '',
  };

  it('решения по прежней программе нет — оператору сказано, что делать', () => {
    const text = valentinkiStateText({ ...base, legacyInstalled: true });
    expect(text).toContain('отдельная программа');
    expect(text).toContain('Заменить');
  });

  it('отдельную программу оставили — говорим прямо, что оформление ведёт она', () => {
    const text = valentinkiStateText({ ...base, legacyChoice: 'keep' as never, legacyInstalled: true });
    expect(text).toContain('отдельная программа');
    expect(text).toContain('выключено');
  });

  it('работает — «работает»; скрыто — «скрыто»; выключено — «выключено»', () => {
    expect(valentinkiStateText({ ...base, running: true, visible: true })).toBe('Оформление работает.');
    expect(valentinkiStateText({ ...base, running: true, visible: false })).toContain('скрыто');
    expect(valentinkiStateText(base)).toBe('Оформление выключено.');
  });

  it('на планшете — причина из ответа, а не обещание оформления', () => {
    const text = valentinkiStateText({
      ...base,
      unavailable: true,
      unavailableReason: 'на планшете украшать нечего',
    });
    expect(text).toBe('на планшете украшать нечего');
  });
});
