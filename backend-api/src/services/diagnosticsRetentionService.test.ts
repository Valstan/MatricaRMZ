import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  countDiagnosticsSnapshotsOlderThan,
  deleteDiagnosticsSnapshotsOlderThan,
  DIAGNOSTICS_RETENTION_SCOPES,
  parseRetentionDays,
  retentionCutoffMs,
  summarizeDiagnosticsSnapshots,
  sweepDiagnosticsSnapshots,
} from './diagnosticsRetentionService.js';

// Мок БД живёт в hoisted-блоке: модуль базы импортируется раньше тела файла,
// и очередь выборок должна быть готова к моменту первого запроса.
const h = vi.hoisted(() => {
  const selectQueue: any[][] = [];
  const selectMock = vi.fn();
  const deleteMock = vi.fn();
  // DELETE возвращает ровно те строки, что только что выбрал последний запрос:
  // снос порции не может снести больше, чем было выбрано.
  const lastSelected = { rows: [] as any[] };
  const take = () => {
    const rows = selectQueue.shift() ?? [];
    lastSelected.rows = rows;
    return rows;
  };
  selectMock.mockImplementation(() => {
    const chain: any = {
      from: vi.fn(() => chain),
      where: vi.fn(() => chain),
      groupBy: vi.fn(() => chain),
      orderBy: vi.fn(() => chain),
      limit: vi.fn(async () => take()),
    };
    // Свободная цепочка (без limit) тоже должна разрешаться в строки.
    chain.then = (resolve: any, reject: any) => Promise.resolve(take()).then(resolve, reject);
    return chain;
  });
  deleteMock.mockImplementation(() => ({
    where: vi.fn(() => ({
      returning: vi.fn(async () => lastSelected.rows.map((row: any) => ({ id: row.id }))),
    })),
  }));
  return { selectQueue, selectMock, deleteMock };
});

vi.mock('../database/db.js', () => ({
  db: { select: h.selectMock, delete: h.deleteMock },
}));

vi.mock('../utils/logger.js', () => ({
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
  describeError: (e: unknown) => ({ error: String(e) }),
}));

describe('diagnostics_snapshots retention', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.selectQueue.length = 0;
  });

  it('90 дней по умолчанию, пустое значение — тоже умолчание', () => {
    expect(parseRetentionDays(undefined)).toBe(90);
    expect(parseRetentionDays(' ')).toBe(90);
    expect(parseRetentionDays('30')).toBe(30);
  });

  it('ноль и мусор — ошибка конфигурации, а не «выключить ретенцию молча»', () => {
    expect(() => parseRetentionDays('0')).toThrow(/≥ 1/);
    expect(() => parseRetentionDays('90d')).toThrow(/MATRICA_DIAGNOSTICS_RETENTION_DAYS/);
  });

  it('порог — ровно N суток назад в миллисекундах', () => {
    expect(retentionCutoffMs(1_000_000_000_000, 90)).toBe(1_000_000_000_000 - 90 * 86_400_000);
  });

  it('режутся только scope-ы с читателем «свежего»; корпус чата и RAG-факты — нет', () => {
    expect([...DIAGNOSTICS_RETENTION_SCOPES]).toEqual(['server', 'client', 'ai_agent_event']);
    expect(DIAGNOSTICS_RETENTION_SCOPES).not.toContain('ai_agent_chat_corpus');
    expect(DIAGNOSTICS_RETENTION_SCOPES).not.toContain('ai_agent_rag_fact');
  });

  it('сносит порциями: неполная порция — последняя', async () => {
    h.selectQueue.push([{ id: 'a' }, { id: 'b' }], [{ id: 'c' }]);
    const res = await deleteDiagnosticsSnapshotsOlderThan({ cutoff: 1000, batchSize: 2 });
    expect(res).toEqual({ removed: 3, batches: 2 });
  });

  it('пустая выборка — ничего не сносит', async () => {
    h.selectQueue.push([]);
    const res = await deleteDiagnosticsSnapshotsOlderThan({ cutoff: 1000, batchSize: 2 });
    expect(res).toEqual({ removed: 0, batches: 0 });
    expect(h.deleteMock).not.toHaveBeenCalled();
  });

  it('потолок проходов: остаток — на следующий запуск, а не бесконечный цикл', async () => {
    h.selectQueue.push([{ id: 'a' }], [{ id: 'b' }]);
    const res = await deleteDiagnosticsSnapshotsOlderThan({ cutoff: 0, batchSize: 1, maxBatches: 2 });
    expect(res.batches).toBe(2);
    expect(res.removed).toBe(2);
  });

  it('без scope-ов не сносится ничего (inArray по пустому списку — ошибка драйвера)', async () => {
    const res = await deleteDiagnosticsSnapshotsOlderThan({ cutoff: 0, scopes: [] });
    expect(res).toEqual({ removed: 0, batches: 0 });
    expect(h.selectMock).not.toHaveBeenCalled();
  });

  it('суточная уборка возвращает число снесённых строк', async () => {
    h.selectQueue.push([{ id: 'x' }]);
    expect(await sweepDiagnosticsSnapshots(Date.now())).toBe(1);
  });

  it('сводка по scope-ам: строки, байты, самая старая и самая новая', async () => {
    h.selectQueue.push([
      { scope: 'server', rows: 120, bytes: '4096', oldestAt: '1000', newestAt: '5000' },
      { scope: 'client', rows: 7, bytes: '256', oldestAt: '2000', newestAt: '6000' },
    ]);
    const summary = await summarizeDiagnosticsSnapshots();
    expect(summary).toEqual([
      { scope: 'server', rows: 120, bytes: 4096, oldestAt: 1000, newestAt: 5000 },
      { scope: 'client', rows: 7, bytes: 256, oldestAt: 2000, newestAt: 6000 },
    ]);
  });

  it('счёт строк под порог — без сноса', async () => {
    h.selectQueue.push([{ n: 42 }]);
    expect(await countDiagnosticsSnapshotsOlderThan({ cutoff: 1000 })).toBe(42);
    expect(h.deleteMock).not.toHaveBeenCalled();
  });
});
