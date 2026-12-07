import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SyncTableName } from '@matricarmz/shared';
import { makeQueuedSelectMock } from './utils/dbMockHelpers.js';

const loadLedgerTableRowsMock = vi.fn();
const getLedgerLastSeqMock = vi.fn();
const selectQueue: any[][] = [];

vi.mock('../ledger/ledgerService.js', () => ({
  loadLedgerTableRows: (...args: any[]) => loadLedgerTableRowsMock(...args),
  getLedgerLastSeq: (...args: any[]) => getLedgerLastSeqMock(...args),
}));

vi.mock('../database/db.js', () => ({
  db: {
    select: makeQueuedSelectMock(selectQueue),
    insert: vi.fn(),
  },
}));

// ФИО оператора резолвится отдельным модулем (свой запрос к БД) — здесь он не нужен.
vi.mock('../services/employeeAuthService.js', () => ({
  resolveLoginsToFullNames: vi.fn(async () => ({})),
}));

vi.mock('../utils/logger.js', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  describeError: (e: unknown) => ({ error: String(e) }),
}));

describe('diagnostics consistency snapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectQueue.length = 0;
  });

  it('computes server snapshot with pending/error items, one read per table', async () => {
    getLedgerLastSeqMock.mockReturnValue(12345);
    const manyEntities = Array.from({ length: 510 }, (_, i) => ({
      id: `e-${String(i + 10).padStart(4, '0')}`,
      type_id: 'et-1',
      updated_at: 4000 + i,
      sync_status: 'synced',
    }));

    const byTable = new Map<string, Array<Record<string, unknown>>>([
      [
        SyncTableName.EntityTypes,
        [{ id: 'et-1', code: 'engine', updated_at: 100, sync_status: 'synced' }],
      ],
      [
        SyncTableName.AttributeDefs,
        [{ id: 'ad-1', entity_type_id: 'et-1', code: 'name', updated_at: 110, sync_status: 'synced' }],
      ],
      [
        SyncTableName.Entities,
        [
          { id: 'e-0001', type_id: 'et-1', updated_at: 1000, sync_status: 'pending' },
          { id: 'e-0002', type_id: 'et-1', updated_at: 3000, sync_status: 'error' },
          { id: 'e-0003', type_id: 'et-1', updated_at: 2000, sync_status: 'synced' },
          ...manyEntities,
        ],
      ],
      [
        SyncTableName.AttributeValues,
        [
          {
            id: 'av-1',
            entity_id: 'e-0001',
            attribute_def_id: 'ad-1',
            value_json: JSON.stringify('Engine A'),
            updated_at: 1000,
            sync_status: 'synced',
          },
          {
            id: 'av-2',
            entity_id: 'e-0002',
            attribute_def_id: 'ad-1',
            value_json: JSON.stringify('Engine B'),
            updated_at: 3000,
            sync_status: 'synced',
          },
        ],
      ],
    ]);

    loadLedgerTableRowsMock.mockImplementation((table: string) => byTable.get(String(table)) ?? []);

    const { computeServerSnapshot } = await import('../services/diagnosticsConsistencyService.js');
    const snapshot = await computeServerSnapshot();

    expect(snapshot.source).toBe('ledger');
    expect(snapshot.serverSeq).toBe(12345);
    expect(snapshot.tables.entities?.count).toBe(513);
    expect(snapshot.entityTypes.engine?.count).toBe(513);
    expect(snapshot.entityTypes.engine?.pendingCount).toBe(1);
    expect(snapshot.entityTypes.engine?.errorCount).toBe(1);
    const engineSnapshot = snapshot.entityTypes.engine as any;
    expect(engineSnapshot?.pendingItems?.[0]?.id).toBe('e-0002');
    expect(engineSnapshot?.pendingItems?.[0]?.label).toBe('Engine B');
    expect(engineSnapshot?.pendingItems?.[1]?.id).toBe('e-0001');
    expect(engineSnapshot?.pendingItems?.[1]?.label).toBe('Engine A');

    // Свойство, а не реализация: снимок читает каждую таблицу РОВНО ОДИН раз. До 2026-09 он
    // обходил её страницами, и с переездом журнала в PostgreSQL каждая страница стала заново
    // тянуть таблицу целиком — 510 строк entities давали бы 256 полных выборок, а у operations
    // страница весит десятки мегабайт meta_json.
    // Число чтений задаётся числом логических проходов (таблица целиком + разрез по типам),
    // а НЕ числом строк. 510 сущностей при прежнем постраничном обходе с курсором давали
    // сотни полных выборок таблицы.
    const entitiesReads = loadLedgerTableRowsMock.mock.calls.filter((call) => String(call[0]) === SyncTableName.Entities);
    expect(entitiesReads.length).toBeLessThanOrEqual(2);
    expect(loadLedgerTableRowsMock.mock.calls.every((call) => call[1]?.cursorValue === undefined)).toBe(true);
  });

  it('returns degraded snapshot when ledger read throws', async () => {
    getLedgerLastSeqMock.mockReturnValue(1);
    loadLedgerTableRowsMock.mockImplementation(() => {
      throw new Error('ledger unavailable');
    });

    const { computeServerSnapshot } = await import('../services/diagnosticsConsistencyService.js');
    const snapshot = await computeServerSnapshot();

    expect(snapshot.source).toBe('unknown');
    expect(snapshot.serverSeq).toBeNull();
    expect(snapshot.degradedReason).toContain('ledger unavailable');
    expect(snapshot.tables).toEqual({});
    expect(snapshot.entityTypes).toEqual({});
  });

  // Промт КАРМАНА #1441: маршрут снимков звал флотный отчёт на КАЖДЫЙ снимок машины,
  // и на проде это не укладывалось в 30 секунд шлюза (504 — «снимок не отправлен»,
  // хотя снимок в базе уже лежал). Машине нужен только её снимок.
  it('отчёт по одной машине читает её снимок и НЕ пересчитывает серверный', async () => {
    const now = Date.now();
    const serverPayload = JSON.stringify({
      scope: 'server',
      generatedAt: now,
      tables: { entities: { count: 10, maxUpdatedAt: 5, checksum: 'x' } },
      entityTypes: { engine: { count: 10, maxUpdatedAt: 5, checksum: 'x' } },
    });
    const clientPayload = JSON.stringify({
      scope: 'client',
      clientId: 'c1',
      generatedAt: now,
      tables: { entities: { count: 10, maxUpdatedAt: 5, checksum: 'x' } },
      entityTypes: { engine: { count: 10, maxUpdatedAt: 5, checksum: 'x' } },
    });
    selectQueue.push(
      // 1) последний серверный снимок
      [{ clientId: null, payloadJson: serverPayload, createdAt: now }],
      // 2) последний снимок этой машины
      [{ clientId: 'c1', payloadJson: clientPayload, createdAt: now }],
      // 3) настройки машины
      [{ clientId: 'c1', lastUsername: 'oper', lastSeenAt: now }],
      // 4) состояние синка машины
      [{ clientId: 'c1', lastPulledServerSeq: 7 }],
    );

    const { getConsistencyReportForClient } = await import('../services/diagnosticsConsistencyService.js');
    const result = await getConsistencyReportForClient('c1');

    expect(result.server?.scope).toBe('server');
    expect(result.client?.clientId).toBe('c1');
    expect(result.client?.lastPulledServerSeq).toBe(7);
    expect(result.client?.snapshotAt).toBe(now);
    // Журнал не читался: пересчёт серверного снимка на горячем пути — это ровно та
    // работа, которая роняла шлюз (промт КАРМАНА #1441).
    expect(loadLedgerTableRowsMock).not.toHaveBeenCalled();
  });
});

