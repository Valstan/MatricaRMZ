import { beforeEach, describe, expect, it, vi } from 'vitest';

const chatSent: string[] = [];
const roomSent: string[] = [];
const roomSenders: string[] = [];
const events: Array<Record<string, unknown>> = [];

vi.mock('../services/chatMessageService.js', () => ({
  postChatMessageToSuperadmin: vi.fn(async (args: { text: string }) => {
    chatSent.push(String(args?.text ?? ''));
    return { ok: true as const };
  }),
  ensureMonitoringRoom: vi.fn(async () => 'room-1'),
  postChatMessageToRoom: vi.fn(async (args: { text: string; senderUserId?: string }) => {
    roomSent.push(String(args?.text ?? ''));
    roomSenders.push(String(args?.senderUserId ?? ''));
    return { ok: true as const };
  }),
}));

vi.mock('../services/criticalEventsService.js', () => ({
  ingestClientCriticalEvent: vi.fn((args: Record<string, unknown>) => {
    events.push(args);
  }),
}));

vi.mock('../services/employeeAuthService.js', () => ({
  resolveLoginsToFullNames: vi.fn(async (logins: string[]) => {
    const out: Record<string, string> = {};
    for (const login of logins) out[login.trim().toLowerCase()] = 'Иванов Иван Иванович';
    return out;
  }),
  getSuperadminUserId: vi.fn(async () => 'u-super'),
}));

import {
  clientNameFromClientId,
  raiseStuckPendingAlert,
  resetStuckPendingAlertCooldown,
  stuckPendingReportFromSnapshotTables,
} from '../services/stuckPendingAlertService.js';

const NOW = Date.parse('2026-11-19T10:00:00Z');

const stuck = {
  count: 617,
  oldestPendingAt: NOW - 83 * 60_000,
  thresholdMinutes: 15,
  byTable: [{ table: 'attribute_values', n: 617, oldestPendingAt: NOW - 83 * 60_000 }],
};

function actor() {
  return { id: 'u-1', username: 'operator', role: 'operator' };
}

describe('аларм застрявшей очереди', () => {
  beforeEach(() => {
    chatSent.length = 0;
    roomSent.length = 0;
    roomSenders.length = 0;
    events.length = 0;
    resetStuckPendingAlertCooldown();
  });

  it('имя машины берётся из clientId: формат <hostname>-<uuid>', () => {
    expect(clientNameFromClientId('rmz4val-1a2b3c4d-1111-2222-3333-444455556666')).toBe('rmz4val');
    expect(clientNameFromClientId('PC79-aaaa-bbbb-cccc-dddd-eeeeffff0000')).toBe('PC79');
    expect(clientNameFromClientId('')).toBe('');
  });

  it('из снимка клиента собирается отчёт с потабличным разбором', () => {
    const report = stuckPendingReportFromSnapshotTables(
      {
        attribute_values: { stuckCount: 617, oldestPendingAt: NOW - 83 * 60_000 },
        entities: { stuckCount: 3, oldestPendingAt: NOW - 20 * 60_000 },
        notes: { stuckCount: 0, oldestPendingAt: null },
      },
      15,
    );
    expect(report?.count).toBe(620);
    expect(report?.byTable?.map((row) => row.table)).toEqual(['attribute_values', 'entities']);
    expect(report?.oldestPendingAt).toBe(NOW - 83 * 60_000);
  });

  it('застрявших нет — отчёта нет (аларм не поднимаем)', () => {
    expect(stuckPendingReportFromSnapshotTables({ notes: { stuckCount: 0 } }, 15)).toBeNull();
    expect(stuckPendingReportFromSnapshotTables({}, 15)).toBeNull();
    expect(stuckPendingReportFromSnapshotTables(null, 15)).toBeNull();
  });

  // Промт КАРМАНА #631 (инцидент 02.12.2026, PC51): playbook по коду
  // `client.sync.stuck_pending` начинается со слов «найти причину по разбору по
  // таблицам и последней ошибке синка» — а в записи события ни ошибки, ни времени
  // последнего синка не было: снимок диагностики этих полей не нёс, и отчёт
  // печатал ложное «последний успешный синк: не было».
  it('факты снимка попадают в отчёт: причина отказа, время последнего синка и версия', async () => {
    const report = stuckPendingReportFromSnapshotTables(
      { erp_engine_inventory_lines: { stuckCount: 129, oldestPendingAt: NOW - 36 * 60_000 } },
      15,
      { lastSyncAt: NOW - 5 * 60_000, lastError: 'нужна сеть: сервер не отвечает' },
    );
    expect(report?.count).toBe(129);
    expect(report?.lastSyncAt).toBe(NOW - 5 * 60_000);
    expect(report?.lastError).toBe('нужна сеть: сервер не отвечает');

    const res = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'PC51-uuid',
      stuck: report!,
      trigger: 'auto',
      detectedAt: NOW,
      appVersion: '3.152.0',
    });
    expect(res.text).toContain('Ошибка синка: нужна сеть: сервер не отвечает');
    expect(res.text).not.toContain('неизвестно');
    expect(res.text).toContain('3.152.0');
    // Факты доезжают и в подробности события — их читает разбор по записи.
    const details = JSON.stringify(events[0]?.aiDetails ?? {});
    expect(details).toContain('нужна сеть');
    expect(details).toContain('3.152.0');
  });

  it('снимок без фактов — отчёт говорит «неизвестно», а не выдумывает «не было»', async () => {
    const report = stuckPendingReportFromSnapshotTables(
      { erp_engine_inventory_lines: { stuckCount: 129, oldestPendingAt: NOW - 36 * 60_000 } },
      15,
    );
    expect(report?.lastSyncAt).toBeUndefined();
    expect(report?.lastError).toBeUndefined();

    const res = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'PC52-uuid',
      stuck: report!,
      trigger: 'auto',
      detectedAt: NOW,
    });
    expect(res.text).toContain('Последний успешный синк: неизвестно');
    expect(res.text).not.toContain('Последний успешный синк: не было');
    expect(res.text).toContain('Ошибка синка: неизвестно');
  });

  it('аларм уходит в комнату мониторинга и в журнал событий — один и тот же текст', async () => {
    const res = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'rmz4val-1a2b3c4d-1111-2222-3333-444455556666',
      stuck,
      trigger: 'auto',
      detectedAt: NOW,
    });
    expect(res.alerted).toBe(true);
    expect(res.chatSent).toBe(true);
    expect(roomSent).toHaveLength(1);
    expect(roomSent[0]).toContain('Иванов Иван Иванович');
    expect(roomSent[0]).toContain('attribute_values: 617');
    expect(events).toHaveLength(1);
    expect(events[0]?.eventCode).toBe('client.sync.stuck_pending');
    // Текст в журнале событий и в комнате — один: числа в каналах разойтись не должны.
    expect(String(events[0]?.humanMessage)).toBe(roomSent[0]);
  });

  it('повторный авто-аларм по той же машине в окно анти-флуда не уходит', async () => {
    await raiseStuckPendingAlert({ actor: actor(), clientId: 'c-1', stuck, trigger: 'auto', cooldownMs: 30 * 60_000 });
    const second = await raiseStuckPendingAlert({ actor: actor(), clientId: 'c-1', stuck, trigger: 'auto', cooldownMs: 30 * 60_000 });
    expect(second.alerted).toBe(false);
    expect(second.reason).toContain('окно');
    expect(roomSent).toHaveLength(1);
  });

  it('кнопка оператора проходит окно автоматики (это и есть её смысл)', async () => {
    await raiseStuckPendingAlert({ actor: actor(), clientId: 'c-1', stuck, trigger: 'auto', cooldownMs: 30 * 60_000 });
    const manual = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'c-1',
      stuck,
      trigger: 'manual',
      force: true,
      manualCooldownMs: 0,
    });
    expect(manual.alerted).toBe(true);
    expect(roomSent).toHaveLength(2);
  });

  it('кнопку нельзя залить: повтор в пределах её пола запрета молча отсекается', async () => {
    const first = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'c-1',
      stuck,
      trigger: 'manual',
      force: true,
      manualCooldownMs: 2 * 60_000,
    });
    expect(first.alerted).toBe(true);
    const second = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'c-1',
      stuck,
      trigger: 'manual',
      force: true,
      manualCooldownMs: 2 * 60_000,
    });
    expect(second.alerted).toBe(false);
    expect(roomSent).toHaveLength(1);
  });

  // Тревога — событие системы, а не письмо оператора: отправляем её от владельца
  // комнаты. От имени оператора её отбивал гейт членства в комнате
  // (`sync_policy_denied: chat_room_member`) — отчёт не доходил ни до кого
  // (инцидент PC63, 25.11.2026: 14 тревог за день, все мимо комнаты).
  it('в комнату тревога идёт от владельца комнаты, а не от оператора', async () => {
    await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'c-1',
      stuck,
      trigger: 'auto',
      detectedAt: NOW,
    });
    expect(roomSenders[0]).toBe('u-super');
  });

  it('если тревогу поднял сам супер-админ — она идёт от него', async () => {
    await raiseStuckPendingAlert({
      actor: { id: 'u-super', username: 'valstan', role: 'superadmin' },
      clientId: 'c-2',
      stuck,
      trigger: 'auto',
      detectedAt: NOW,
    });
    expect(roomSenders[0]).toBe('u-super');
  });

  // Промт КАРМАНА #675 (PC78, 02.12.2026): тревога «очередь застряла» была ложной —
  // машина пересобирала реплику по команде сервера, push не шёл, строки копились,
  // а очередь обнулилась сама. Ждать тут нечего: событие должно быть «warn»,
  // в чат мониторинга не идти и в корзину промтов/во внешние каналы не попасть.
  it('очередь, ждущая конца пересборки, — это не критичная тревога: warn, без чата', async () => {
    const rebuildStart = NOW - 40 * 60_000;
    const res = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'PC78-uuid',
      stuck: {
        count: 30,
        oldestPendingAt: NOW - 16 * 60_000,
        thresholdMinutes: 15,
        byTable: [{ table: 'erp_engine_inventory_lines', n: 28, oldestPendingAt: NOW - 16 * 60_000 }],
        rebuilding: { fromSeq: 6_490_757, toSeq: 6_046_361, requestedAt: rebuildStart, startedAt: rebuildStart },
      },
      trigger: 'auto',
      detectedAt: NOW,
    });

    expect(res.waitsForRebuild).toBe(true);
    expect(res.text).toContain('ждёт конца пересборки');
    // В комнату мониторинга такая тревога не идёт: ждать нечего, а сообщение
    // каждые полчаса — шум, которому перестают читать.
    expect(res.chatSent).toBe(false);
    expect(roomSent).toHaveLength(0);
    expect(events).toHaveLength(1);
    expect(events[0]?.severity).toBe('warn');
    expect(events[0]?.title).toContain('ждёт конца пересборки');
    // Разбор по записи должен видеть причину: без неё событие бесполезно.
    const details = JSON.stringify(events[0]?.aiDetails ?? {});
    expect(details).toContain('waitsForRebuild');
    expect(details).toContain(String(rebuildStart));
  });

  it('строка, висевшая ДО пересборки, — тревога настоящая: error и сообщение в чат', async () => {
    const rebuildStart = NOW - 40 * 60_000;
    const res = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'PC79-uuid',
      stuck: {
        count: 30,
        // Висела ещё до начала пересборки — отсрочка ей не полагается.
        oldestPendingAt: rebuildStart - 30 * 60_000,
        thresholdMinutes: 15,
        byTable: [{ table: 'entities', n: 1, oldestPendingAt: rebuildStart - 30 * 60_000 }],
        rebuilding: { fromSeq: 6_490_757, toSeq: 6_046_361, requestedAt: rebuildStart, startedAt: rebuildStart },
      },
      trigger: 'auto',
      detectedAt: NOW,
    });

    expect(res.waitsForRebuild).toBeUndefined();
    expect(res.chatSent).toBe(true);
    expect(roomSent).toHaveLength(1);
    expect(events[0]?.severity).toBe('error');
    expect(String(events[0]?.humanMessage)).toContain('🚨');
  });

  // Промт КАРМАНА #687 (PC79, 02.12.2026): третья машина того же класса, но с
  // пересборкой, которую заказала САМА машина (свой авто-ремонт на `sync_conflict`).
  // Сервер узнаёт о ней по откату курсора — с опозданием; за начало пересборки берётся
  // нижняя граница окна отката (предыдущий снимок). Строки PC79 (10:26:56) к этому
  // моменту висели несколько минут — они были В ПУТИ, а не в застое: машина после
  // пересборки увезла их сама (очередь обнулилась в 10:52, потерь не было).
  //
  // Значит тревога обязана быть `warn` и без сообщения в комнату мониторинга.
  it('PC79: строки, бывшие в пути к началу пересборки, ждут её конца — тревога не ложная', async () => {
    // 10:32 — предыдущий снимок (курсор 6 496 065, машина ещё не пересобирала);
    // 10:26:56 — строки оператора; 10:42 — тревога.
    const rebuildStart = Date.parse('2026-12-02T10:32:00Z');
    const oldestPendingAt = Date.parse('2026-12-02T10:26:56Z');
    const detectedAt = Date.parse('2026-12-02T10:42:26Z');
    const res = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'PC79-3c27dbde-9cec-44cf-8f54-64129e647d35',
      stuck: {
        count: 130,
        oldestPendingAt,
        thresholdMinutes: 15,
        byTable: [
          { table: 'erp_engine_inventory_lines', n: 129, oldestPendingAt },
          { table: 'operations', n: 1, oldestPendingAt },
        ],
        rebuilding: { fromSeq: 6_496_065, toSeq: 1_951_679, startedAt: rebuildStart },
      },
      trigger: 'auto',
      detectedAt,
    });

    expect(res.waitsForRebuild).toBe(true);
    expect(res.text).toContain('ждёт конца пересборки');
    expect(res.chatSent).toBe(false);
    expect(roomSent).toHaveLength(0);
    expect(events[0]?.severity).toBe('warn');
  });

  it('без данных о пересборке тревога остаётся настоящей', async () => {
    const res = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'PC80-uuid',
      stuck,
      trigger: 'auto',
      detectedAt: NOW,
    });
    expect(res.waitsForRebuild).toBeUndefined();
    expect(res.chatSent).toBe(true);
    expect(events[0]?.severity).toBe('error');
  });

  it('ожидание пересборки не занимает окно анти-флуда: настоящая беда сразу после него пройдёт', async () => {
    const rebuildStart = NOW - 40 * 60_000;
    await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'PC81-uuid',
      stuck: {
        count: 30,
        oldestPendingAt: NOW - 16 * 60_000,
        thresholdMinutes: 15,
        byTable: [{ table: 'entities', n: 1, oldestPendingAt: NOW - 16 * 60_000 }],
        rebuilding: { fromSeq: 6_490_757, toSeq: 6_046_361, requestedAt: rebuildStart, startedAt: rebuildStart },
      },
      trigger: 'auto',
      detectedAt: NOW,
    });
    // Настоящая беда: строка висела до пересборки.
    const real = await raiseStuckPendingAlert({
      actor: actor(),
      clientId: 'PC81-uuid',
      stuck: {
        count: 30,
        oldestPendingAt: rebuildStart - 30 * 60_000,
        thresholdMinutes: 15,
        byTable: [{ table: 'entities', n: 1, oldestPendingAt: rebuildStart - 30 * 60_000 }],
        rebuilding: { fromSeq: 6_490_757, toSeq: 6_046_361, requestedAt: rebuildStart, startedAt: rebuildStart },
      },
      trigger: 'auto',
      detectedAt: NOW + 60_000,
    });
    expect(real.alerted).toBe(true);
    expect(real.waitsForRebuild).toBeUndefined();
    expect(real.chatSent).toBe(true);
    expect(roomSent).toHaveLength(1);
  });
});
