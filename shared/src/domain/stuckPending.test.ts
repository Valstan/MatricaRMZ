import { describe, expect, it } from 'vitest';

import {
  STUCK_PENDING_MINUTES,
  emptyStuckPendingSummary,
  formatStuckPendingReport,
  isStuckPending,
  stuckAgeMinutes,
  stuckPendingCutoff,
} from './stuckPending.js';

describe('порог «застряло»', () => {
  it('по умолчанию 15 минут — синк ходит раз в минуту, строка старше — уже не в пути', () => {
    expect(STUCK_PENDING_MINUTES).toBe(15);
  });

  it('отсечка отступает на порог назад', () => {
    const now = 1_700_000_000_000;
    expect(stuckPendingCutoff(now)).toBe(now - 15 * 60_000);
    expect(stuckPendingCutoff(now, 30)).toBe(now - 30 * 60_000);
  });

  it('строка старше отсечки — застряла, свежая — нет', () => {
    const now = 1_700_000_000_000;
    expect(isStuckPending(now - 20 * 60_000, now)).toBe(true);
    expect(isStuckPending(now - 14 * 60_000, now)).toBe(false);
    expect(isStuckPending(now, now)).toBe(false);
  });

  it('без времени правки строка застрявшей не считается — неизвестное не страшнее нуля', () => {
    const now = 1_700_000_000_000;
    expect(isStuckPending(null, now)).toBe(false);
    expect(isStuckPending(undefined, now)).toBe(false);
    expect(isStuckPending(0, now)).toBe(false);
    expect(isStuckPending(Number.NaN, now)).toBe(false);
  });

  it('пустая сводка честная: ноль и нет времени', () => {
    expect(emptyStuckPendingSummary()).toEqual({ count: 0, oldestPendingAt: null, thresholdMinutes: 15 });
  });

  it('возраст в минутах округляется вверх — меньше минуты тоже говорим', () => {
    const now = 1_700_000_000_000;
    expect(stuckAgeMinutes(now - 30_000, now)).toBe(1);
    expect(stuckAgeMinutes(now - 5 * 60_000, now)).toBe(5);
    expect(stuckAgeMinutes(null, now)).toBe(0);
  });
});

describe('отчёт администратору о застрявшей очереди', () => {
  const NOW = Date.parse('2026-11-19T10:00:00Z');
  const stuck = {
    count: 617,
    oldestPendingAt: NOW - 83 * 60_000,
    thresholdMinutes: 15,
    byTable: [
      { table: 'attribute_values', n: 617, oldestPendingAt: NOW - 83 * 60_000 },
      { table: 'entities', n: 3, oldestPendingAt: NOW - 20 * 60_000 },
    ],
    lastError: 'sync failed: server rejected row',
    lastSyncAt: NOW - 90 * 60_000,
  };

  it('в отчёте есть всё, без чего разбор не начать: машина, время, оператор, по таблицам, причина', () => {
    const text = formatStuckPendingReport({
      clientId: 'rmz4val-1a2b3c4d-1111-2222-3333-444455556666',
      clientName: 'rmz4val',
      operator: { username: 'operator', fullName: 'Иванов Иван Иванович', position: 'инженер' },
      stuck,
      detectedAt: NOW,
      trigger: 'manual',
      appVersion: '3.134.0',
    });
    expect(text).toContain('Машина: rmz4val');
    expect(text).toContain('83 мин');
    expect(text).toContain('Иванов Иван Иванович');
    expect(text).toContain('инженер');
    expect(text).toContain('attribute_values: 617');
    expect(text).toContain('entities: 3');
    expect(text).toContain('sync failed: server rejected row');
    expect(text).toContain('3.134.0');
    expect(text).toContain('оператор нажал');
  });

  it('без оператора и без машины отчёт всё равно читается — «неизвестно» вместо пустоты', () => {
    const text = formatStuckPendingReport({
      clientId: '',
      stuck: { ...stuck, byTable: [] },
      detectedAt: NOW,
      trigger: 'auto',
    });
    expect(text).toContain('оператор неизвестен');
    expect(text).toContain('клиент неизвестен');
    expect(text).toContain('сработало автоматически');
  });

  it('таблицы в отчёте идут от большего к меньшему — по самой большой видно и причину', () => {
    const text = formatStuckPendingReport({
      clientId: 'c-1',
      stuck,
      detectedAt: NOW,
    });
    expect(text.indexOf('attribute_values: 617')).toBeLessThan(text.indexOf('entities: 3'));
  });

  // Инцидент 02.12.2026, PC51 (промт КАРМАНА #631): авто-аларм напечатал «последний
  // успешный синк: не было» — а снимок диагностики этого времени просто не нёс.
  // Отчёт администратору читают как приговор машине, поэтому «не знаю» и «не было»
  // — разные строки.
  it('время последнего успешного синка: дата — если знаем, «не было» — если правда не было', () => {
    const withDate = formatStuckPendingReport({
      clientId: 'c-1',
      stuck: { ...stuck, lastSyncAt: NOW - 90 * 60_000 },
      detectedAt: NOW,
    });
    expect(withDate).toContain('Последний успешный синк:');
    expect(withDate).not.toContain('Последний успешный синк: неизвестно');

    const never = formatStuckPendingReport({
      clientId: 'c-1',
      stuck: { ...stuck, lastSyncAt: 0 },
      detectedAt: NOW,
    });
    expect(never).toContain('Последний успешный синк: не было');
  });

  it('время последнего успешного синка неизвестно — отчёт говорит «неизвестно», а не «не было»', () => {
    const { lastSyncAt: _omit, ...withoutTime } = stuck;
    const text = formatStuckPendingReport({
      clientId: 'c-1',
      stuck: withoutTime,
      detectedAt: NOW,
    });
    expect(text).toContain('Последний успешный синк: неизвестно');
    expect(text).not.toContain('Последний успешный синк: не было');
  });

  it('причина отказа: названа — печатаем; нет отказа — молчим; неизвестна — говорим «неизвестно»', () => {
    const withError = formatStuckPendingReport({ clientId: 'c-1', stuck, detectedAt: NOW });
    expect(withError).toContain('Ошибка синка: sync failed: server rejected row');

    const noError = formatStuckPendingReport({ clientId: 'c-1', stuck: { ...stuck, lastError: null }, detectedAt: NOW });
    expect(noError).not.toContain('Ошибка синка');

    const { lastError: _omit, ...withoutReason } = stuck;
    const unknown = formatStuckPendingReport({ clientId: 'c-1', stuck: withoutReason, detectedAt: NOW });
    expect(unknown).toContain('Ошибка синка: неизвестно');
  });

  // Инцидент 02.12.2026, PC76 и PC34 (промт КАРМАНА #635): очередь не застревала —
  // машина пересобирала реплику, а отчёт говорил «строки не уходят на сервер». Владелец
  // читал это как риск потери данных и уходил чинить очередь, хотя очередь обнулялась
  // сама. Причина обязана быть названа в отчёте.
  it('пересборка реплики названа причиной: курсор отката и команда сервера', () => {
    const text = formatStuckPendingReport({
      clientId: 'PC76-1',
      stuck: {
        ...stuck,
        rebuilding: {
          fromSeq: 6_476_315,
          toSeq: 1_223_643,
          requestedAt: Date.parse('2026-12-02T05:18:07Z'),
        },
      },
      detectedAt: NOW,
    });
    expect(text).toContain('пересобирает локальную реплику');
    expect(text).toContain('6476315');
    expect(text).toContain('1223643');
    expect(text).toContain('команду отдал сервер');
    expect(text).toContain('обнулится сама');
  });

  it('без пересборки отчёт про неё молчит — «причина» остаётся прежней', () => {
    const { rebuilding: _omit, ...withoutRebuild } = stuck;
    const text = formatStuckPendingReport({ clientId: 'c-1', stuck: withoutRebuild, detectedAt: NOW });
    expect(text).not.toContain('пересобирает');
    expect(text).toContain('строки не уходят на сервер');
  });
});
