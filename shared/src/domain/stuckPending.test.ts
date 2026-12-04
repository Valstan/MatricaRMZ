import { describe, expect, it } from 'vitest';

import {
  STUCK_PENDING_MINUTES,
  emptyStuckPendingSummary,
  formatStuckPendingReport,
  isStuckPending,
  queueWaitsForRebuild,
  stuckAgeMinutes,
  stuckPendingCutoff,
  stuckPendingCutoffSince,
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

// Инцидент 02.12.2026, PC78 (промт КАРМАНА #675): машина пересобирала реплику по
// команде сервера, push не шёл, строки оператора копились — и через 15 минут
// счётчик поднял тревогу «очередь застряла». Очередь ждала не застоя, а конца
// пересборки: обнулилась сама (10:34:59), данные целы.
describe('отсрочка «застряло» на время пересборки', () => {
  const NOW = Date.parse('2026-12-02T10:24:58Z');
  const REBUILD_START = Date.parse('2026-12-02T09:42:58Z');

  it('без пересборки отсрочки нет — отсечка обычная', () => {
    expect(stuckPendingCutoffSince(NOW)).toBe(stuckPendingCutoff(NOW));
    expect(stuckPendingCutoffSince(NOW, 15, null)).toBe(stuckPendingCutoff(NOW));
    expect(stuckPendingCutoffSince(NOW, 15, 0)).toBe(stuckPendingCutoff(NOW));
  });

  it('пересборка опускает отсечку к «началу минус порог»: строки, пришедшие во время неё, застрявшими не считаются', () => {
    // PC78: пересборка шла 42 минуты, тревога поднялась на 15-й минуте очереди.
    // Застрявшей считается строка, которая к началу пересборки УЖЕ была старше порога.
    expect(stuckPendingCutoffSince(NOW, 15, REBUILD_START)).toBe(REBUILD_START - 15 * 60_000);
  });

  it('пересборка опускает отсечку и когда началась недавно: её строки и так моложе порога', () => {
    const recent = NOW - 5 * 60_000;
    expect(stuckPendingCutoffSince(NOW, 15, recent)).toBe(recent - 15 * 60_000);
  });

  // Инцидент 02.12.2026, PC79 (промт КАРМАНА #687): строка, провисевшая до пересборки
  // МИНУТУ, была «в пути», а не в застое: машина сама ушла в пересборку и увезла её
  // после. Старое правило («висела до пересборки — значит застряла») поднимало по
  // такой строке ложную тревогу.
  it('строка, бывшая в пути к началу пересборки, застрявшей не считается (PC79)', () => {
    const rebuildStart = Date.parse('2026-12-02T10:33:00Z');
    const rowAt = Date.parse('2026-12-02T10:26:56Z');
    const cutoff = stuckPendingCutoffSince(rebuildStart + 16 * 60_000, 15, rebuildStart);
    expect(rowAt < cutoff).toBe(false);
  });

  it('строка, просроченная к началу пересборки, остаётся застрявшей (PC79)', () => {
    const rebuildStart = Date.parse('2026-12-02T10:33:00Z');
    const rowAt = rebuildStart - 30 * 60_000;
    const cutoff = stuckPendingCutoffSince(rebuildStart + 16 * 60_000, 15, rebuildStart);
    expect(rowAt < cutoff).toBe(true);
  });

  it('строка, появившаяся после начала пересборки, ждёт её конца', () => {
    expect(queueWaitsForRebuild({ oldestPendingAt: NOW - 15 * 60_000, rebuildStartedAt: REBUILD_START })).toBe(true);
    expect(queueWaitsForRebuild({ oldestPendingAt: REBUILD_START, rebuildStartedAt: REBUILD_START })).toBe(true);
  });

  it('строка, просроченная к началу пересборки, застряла по-настоящему', () => {
    expect(queueWaitsForRebuild({ oldestPendingAt: REBUILD_START - 30 * 60_000, rebuildStartedAt: REBUILD_START })).toBe(false);
  });

  it('PC79: строки, бывшие в пути к началу пересборки, ждут её конца (промт КАРМАНА #687)', () => {
    const rebuildStart = Date.parse('2026-12-02T10:33:00Z');
    expect(
      queueWaitsForRebuild({
        oldestPendingAt: Date.parse('2026-12-02T10:26:56Z'),
        rebuildStartedAt: rebuildStart,
      }),
    ).toBe(true);
  });

  it('PC79: строка, просроченная ДО начала пересборки, тревогу сохраняет', () => {
    const rebuildStart = Date.parse('2026-12-02T10:33:00Z');
    expect(
      queueWaitsForRebuild({
        oldestPendingAt: Date.parse('2026-12-02T09:30:00Z'),
        rebuildStartedAt: rebuildStart,
      }),
    ).toBe(false);
  });

  it('без данных о пересборке ждать нечего — очередь считается застрявшей', () => {
    expect(queueWaitsForRebuild({ oldestPendingAt: NOW - 60 * 60_000, rebuildStartedAt: null })).toBe(false);
    expect(queueWaitsForRebuild({ oldestPendingAt: NOW - 60 * 60_000 })).toBe(false);
    expect(queueWaitsForRebuild({ oldestPendingAt: null, rebuildStartedAt: REBUILD_START })).toBe(false);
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

  // Инцидент 04.12.2026, машина `DESKTOP-MIPD4TH` (промт КАРМАНА #1164): клиент
  // 3.157.0 прислал `lastError: null` — отказа он не записал, — и строка про ошибку
  // не печаталась ВОВСЕ. Отчёт без строки об ошибке — отчёт без причины, а playbook
  // по этому коду события требует «найти причину по последней ошибке синка».
  it('причина отказа: названа — печатаем; нет отказа — говорим, что отказа не было; неизвестна — «неизвестно»', () => {
    const withError = formatStuckPendingReport({ clientId: 'c-1', stuck, detectedAt: NOW });
    expect(withError).toContain('Ошибка синка: sync failed: server rejected row');

    const noError = formatStuckPendingReport({ clientId: 'c-1', stuck: { ...stuck, lastError: null }, detectedAt: NOW });
    expect(noError).toContain('Ошибка синка: отказа не было');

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

  // Промт КАРМАНА #675 (PC78, 02.12.2026): тревога «очередь застряла» была ложной —
  // машина пересобирала реплику, и очередь ждала её конца. Отчёт обязан называть
  // это ожиданием, а не застоем, и не пугать «🚨».
  it('очередь, ждущая конца пересборки, названа ожиданием — не застоем', () => {
    const text = formatStuckPendingReport({
      clientId: 'PC78-uuid',
      stuck: {
        ...stuck,
        waitsForRebuild: true,
        rebuilding: {
          fromSeq: 6_490_757,
          toSeq: 6_046_361,
          requestedAt: Date.parse('2026-12-02T09:42:58Z'),
          startedAt: Date.parse('2026-12-02T09:42:58Z'),
        },
      },
      detectedAt: NOW,
    });
    expect(text).toContain('ждёт конца пересборки');
    expect(text).not.toContain('🚨');
    expect(text).not.toContain('строки не уходят на сервер');
    expect(text).toContain('Данные не теряются');
    expect(text).toContain('6490757');
    expect(text).toContain('команду отдал сервер');
  });

  it('очередь, застрявшая по-настоящему, остаётся тревогой', () => {
    const text = formatStuckPendingReport({
      clientId: 'PC78-uuid',
      stuck: {
        ...stuck,
        rebuilding: {
          fromSeq: 6_490_757,
          toSeq: 6_046_361,
          requestedAt: Date.parse('2026-12-02T09:42:58Z'),
          startedAt: Date.parse('2026-12-02T09:42:58Z'),
        },
      },
      detectedAt: NOW,
    });
    expect(text).toContain('🚨');
    expect(text).toContain('строки не уходят на сервер');
  });
});

// Инцидент 03.12.2026, машина PC76 (промт КАРМАНА #1033): отчёт писал «Ошибка
// синка: offline» — а через секунду после тревоги сервер записал push этой машины.
// Машина была на связи; «offline» было прошлым неудачным прогоном. Отчёт без
// фактов самого сервера уводил владельца чинить связь и переустанавливать клиент.
describe('отчёт опирается на факты самого сервера (промт КАРМАНА #1033)', () => {
  const NOW = Date.parse('2026-12-03T11:18:59Z');

  it('push после последнего успешного синка ⇒ «offline» назван устаревшей причиной', () => {
    const text = formatStuckPendingReport({
      clientId: 'PC76-707884c0-9839-4880-a3de-cd683ef3aacc',
      clientName: 'PC76',
      stuck: {
        count: 2,
        oldestPendingAt: NOW - 16 * 60_000,
        thresholdMinutes: 15,
        byTable: [
          { table: 'entities', n: 1, oldestPendingAt: NOW - 16 * 60_000 },
          { table: 'operations', n: 1, oldestPendingAt: NOW - 16 * 60_000 },
        ],
        lastError: 'offline',
        lastSyncAt: Date.parse('2026-12-03T10:13:43Z'),
        serverFacts: { lastPushAt: NOW + 1_000, refusal: null },
      },
      detectedAt: NOW,
      trigger: 'auto',
      appVersion: '3.154.0',
    });

    expect(text).toContain('Машина на связи');
    expect(text).toContain('«offline» — устаревшая причина');
  });

  it('отказ сервера назван поимённо: что отверг, где и сколько', () => {
    const text = formatStuckPendingReport({
      clientId: 'PC76-707884c0-9839-4880-a3de-cd683ef3aacc',
      stuck: {
        count: 2,
        oldestPendingAt: NOW - 16 * 60_000,
        thresholdMinutes: 15,
        byTable: [{ table: 'entities', n: 1, oldestPendingAt: NOW - 16 * 60_000 }],
        lastError: 'offline',
        lastSyncAt: Date.parse('2026-12-03T10:13:43Z'),
        serverFacts: {
          lastPushAt: NOW + 1_000,
          refusal: { reason: 'серверная копия строки новее', table: 'entities', count: 1, at: NOW + 1_000 },
        },
      },
      detectedAt: NOW,
    });

    expect(text).toContain('Последний отказ сервера: серверная копия строки новее (entities, 1 шт.');
    // Отказ по той же таблице, что застряла, — «по другой таблице» не печатаем.
    expect(text).not.toContain('по другой таблице');
  });

  it('без фактов сервера отчёт читается как раньше — лишних строк не появляется', () => {
    const text = formatStuckPendingReport({
      clientId: 'PC76-uuid',
      stuck: {
        count: 1,
        oldestPendingAt: NOW - 20 * 60_000,
        thresholdMinutes: 15,
        byTable: [{ table: 'entities', n: 1, oldestPendingAt: NOW - 20 * 60_000 }],
        lastError: 'offline',
        lastSyncAt: NOW - 60 * 60_000,
      },
      detectedAt: NOW,
    });

    expect(text).not.toContain('Машина на связи');
    expect(text).not.toContain('Сервер отверг строки');
    expect(text).toContain('Ошибка синка: offline');
  });
});

// Промт КАРМАНА #1164 (04.12.2026): две автоматические записи
// `client.sync.stuck_pending`, и обе говорили неправду.
//
//  - машина `COMPUTER` (клиент 3.152.0): время последнего успешного синка клиент не
//    присылает ⇒ отчёт объявил машину «на связи», хотя она молчала 25 часов;
//  - машина `DESKTOP-MIPD4TH` (клиент 3.157.0): время синка известно (03.12 20:09),
//    последний push старше (03.12 17:42) ⇒ машина не разговаривает с сервером 11
//    часов, а отчёт об этом молчал;
//  - обе: отказ сервера называл таблицу, которой в разборе очереди нет.
describe('отчёт врёт про связь и про отказ (промт КАРМАНА #1164)', () => {
  // Живые числа из записей события (unix-мс).
  const COMPUTER = {
    alarmAt: 1_796_357_933_280,
    lastPushAt: 1_796_267_957_836,
    oldestPendingAt: 1_796_294_401_289,
    refusalAt: 1_796_267_902_557,
  };
  const MIPD4TH = {
    alarmAt: 1_796_358_693_187,
    lastPushAt: 1_796_308_976_321,
    lastSyncAt: 1_796_317_762_544,
    oldestPendingAt: 1_796_355_281_700,
  };

  it('время синка неизвестно ⇒ «машина на связи» не говорим, а говорим, сколько молчит', () => {
    const text = formatStuckPendingReport({
      clientId: 'COMPUTER-6c8a2792-7dcc-4ef5-91c9-dff322f2a708',
      clientName: 'COMPUTER',
      stuck: {
        count: 1,
        oldestPendingAt: COMPUTER.oldestPendingAt,
        thresholdMinutes: 15,
        byTable: [{ table: 'audit_log', n: 1, oldestPendingAt: COMPUTER.oldestPendingAt }],
        // Клиент 3.152.0 поля `lastSyncAt` не присылает — время НЕИЗВЕСТНО.
        serverFacts: {
          lastPushAt: COMPUTER.lastPushAt,
          refusal: {
            reason: 'серверная копия строки новее',
            table: 'erp_contract_payment_slots',
            count: 2,
            at: COMPUTER.refusalAt,
          },
        },
      },
      detectedAt: COMPUTER.alarmAt,
      trigger: 'auto',
    });

    // Машина молчала 25 часов — «на связи» было ложью.
    expect(text).not.toContain('Машина на связи');
    expect(text).toContain('Последний push на сервер:');
    expect(text).toContain('машина молчит уже 1500 мин');
    expect(text).toContain('связь не подтверждена');
    expect(text).toContain('Последний успешный синк: неизвестно');
  });

  it('время синка известно и старше последнего push ⇒ машина не на связи, молчит с последнего контакта', () => {
    const text = formatStuckPendingReport({
      clientId: 'DESKTOP-MIPD4TH-8057aca3-e811-4e6d-a8f4-94b4f0cf6388',
      clientName: 'DESKTOP-MIPD4TH',
      stuck: {
        count: 1,
        oldestPendingAt: MIPD4TH.oldestPendingAt,
        thresholdMinutes: 15,
        byTable: [{ table: 'audit_log', n: 1, oldestPendingAt: MIPD4TH.oldestPendingAt }],
        lastError: null,
        lastSyncAt: MIPD4TH.lastSyncAt,
        serverFacts: { lastPushAt: MIPD4TH.lastPushAt, refusal: null },
      },
      detectedAt: MIPD4TH.alarmAt,
      trigger: 'auto',
      appVersion: '3.157.0',
    });

    expect(text).not.toContain('Машина на связи');
    expect(text).toContain('машина молчит уже 682 мин');
    // Отказа клиент не записал — но молчать об этом нельзя: разбор по отчёту не начать.
    expect(text).toContain('Ошибка синка: отказа не было');
  });

  it('отказ по другой таблице назван «по другой таблице» — и видна таблица, где застряло', () => {
    const text = formatStuckPendingReport({
      clientId: 'COMPUTER-6c8a2792-7dcc-4ef5-91c9-dff322f2a708',
      stuck: {
        count: 1,
        oldestPendingAt: COMPUTER.oldestPendingAt,
        thresholdMinutes: 15,
        byTable: [{ table: 'audit_log', n: 1, oldestPendingAt: COMPUTER.oldestPendingAt }],
        serverFacts: {
          lastPushAt: COMPUTER.lastPushAt,
          refusal: {
            reason: 'серверная копия строки новее',
            table: 'erp_contract_payment_slots',
            count: 2,
            at: COMPUTER.refusalAt,
          },
        },
      },
      detectedAt: COMPUTER.alarmAt,
    });

    expect(text).toContain('Последний отказ сервера: серверная копия строки новее (erp_contract_payment_slots, 2 шт.');
    expect(text).toContain('по другой таблице');
    expect(text).toContain('застряла: audit_log');
    // Отказ был ДО последнего push машины — он мог уже не повторяться.
    expect(text).toContain('отказ был до последнего push машины');
  });
});
