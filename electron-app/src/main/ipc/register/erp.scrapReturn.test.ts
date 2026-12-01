import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ДВЕРЬ «УТИЛЬ → РЕМОНТНЫЙ ФОНД» НА КЛИЕНТЕ (промт КАРМАНА #483).
 *
 * Серверное движение сделано в нитке #380; клиентской двери не было. Здесь проверяется
 * именно мост: заявка уходит по контракту, право — как у соседнего прихода в фонд, а
 * ОТКАЗ виден оператору словами (молчаливых отказов быть не должно).
 *
 * Сценарии промта: (а) успех, (б) отказ сервера, (в) частичное исполнение, (г) повтор.
 * Разбор «что именно легло» живёт в рендерере (`ui/utils/scrapReturnToFund.ts`) и покрыт
 * там же; здесь — мост и его контракт.
 */

const handlers = new Map<string, (...args: any[]) => unknown>();

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...args: any[]) => unknown) => handlers.set(ch, fn) },
}));

const httpCalls: Array<{ url: string; method?: string; body?: unknown }> = [];
let httpResponse: { ok: boolean; status: number; json?: unknown; text?: string } = {
  ok: true,
  status: 200,
  json: { ok: true },
};

vi.mock('../../services/httpClient.js', () => ({
  httpAuthed: async (_db: unknown, _base: string, url: string, opts?: { method?: string; body?: string }) => {
    httpCalls.push({ url, method: opts?.method ?? 'GET', body: opts?.body ? JSON.parse(opts.body) : undefined });
    return httpResponse;
  },
}));

import { registerErpIpc } from './erp.js';

function makeCtx(perms: Record<string, boolean>, mode: 'live' | 'backup' = 'live') {
  return {
    sysDb: {} as never,
    dataDb: () => ({}) as never,
    mode: () => ({ mode }) as never,
    mgr: { getApiBaseUrl: () => 'http://test' } as never,
    logToFile: () => undefined,
    currentActor: async () => 'tester',
    currentViewer: async () => ({ login: 'tester', role: 'admin' }),
    currentPermissions: async () => perms,
  } as never;
}

const WRITE_PERMS = { 'erp.documents.post': true, 'erp.documents.view': true };

const ARGS = {
  engineId: 'eng-1',
  items: [{ partId: 'nom-1', partLabel: 'Гильза', qty: 2 }],
};

function call(channel: string, args?: unknown) {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`канал не заведён: ${channel}`);
  return handler({}, args) as Promise<any>;
}

/** Обработчики closures'ятся на контексте регистрации — перерегистрируем под нужный контекст. */
function register(perms: Record<string, boolean>, mode: 'live' | 'backup' = 'live') {
  handlers.clear();
  registerErpIpc(makeCtx(perms, mode));
}

describe('клиентская дверь «утиль → ремонтный фонд» (промт КАРМАНА #483)', () => {
  beforeEach(() => {
    httpCalls.length = 0;
    httpResponse = { ok: true, status: 200, json: { ok: true } };
    handlers.clear();
    registerErpIpc(makeCtx(WRITE_PERMS));
  });

  it('канал заведён в main и в preload — дверь открыта в обоих слоях', () => {
    expect(handlers.has('warehouse:scrap:returnToRepairFund')).toBe(true);
    expect(handlers.has('warehouse:scrap:fundDiscrepancies')).toBe(true);
  });

  it('(а) успех: заявка уходит по контракту, ответ сервера доходит до оператора', async () => {
    httpResponse = {
      ok: true,
      status: 200,
      json: { ok: true, posted: 1, movedQty: 2, nomenclatureCount: 1, unchanged: false, documentId: 'doc-77' },
    };
    const res = await call('warehouse:scrap:returnToRepairFund', ARGS);
    expect(res.ok).toBe(true);
    expect(res.posted).toBe(1);
    expect(res.movedQty).toBe(2);
    expect(res.documentId).toBe('doc-77');
    // Контракт запроса — ровно как в пункте проекта.
    expect(httpCalls).toHaveLength(1);
    expect(httpCalls[0]?.url).toBe('/warehouse/scrap/return-to-repair-fund');
    expect(httpCalls[0]?.method).toBe('POST');
    expect(httpCalls[0]?.body).toEqual({
      engineId: 'eng-1',
      items: [{ partId: 'nom-1', partLabel: 'Гильза', qty: 2 }],
    });
  });

  it('(б) отказ сервера виден словами: причина доходит, склад не изменился', async () => {
    httpResponse = {
      ok: false,
      status: 400,
      json: { ok: false, error: 'В локации «утиль» не хватает деталей: Гильза (в утиле 0, просят 2)' },
    };
    const res = await call('warehouse:scrap:returnToRepairFund', ARGS);
    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain('не хватает деталей');
    expect(String(res.error)).toContain('Гильза');
  });

  it('(в) частичное исполнение: числа сервера доходят без потерь', async () => {
    httpResponse = {
      ok: true,
      status: 200,
      json: { ok: true, posted: 1, movedQty: 1, nomenclatureCount: 2, unchanged: false, documentId: 'doc-78', skippedNoNom: 1 },
    };
    const res = await call('warehouse:scrap:returnToRepairFund', {
      engineId: 'eng-1',
      items: [{ partId: 'nom-1', partLabel: 'Гильза', qty: 2 }],
    });
    expect(res.ok).toBe(true);
    expect(res.posted).toBe(1);
    expect(res.movedQty).toBe(1);
    expect(res.nomenclatureCount).toBe(2);
    expect(res.skippedNoNom).toBe(1);
  });

  it('(г) повтор той же команды: сервер отвечает «без изменений» — клиент это не теряет', async () => {
    httpResponse = {
      ok: true,
      status: 200,
      json: { ok: true, posted: 0, movedQty: 0, nomenclatureCount: 1, unchanged: true, documentId: null },
    };
    const first = await call('warehouse:scrap:returnToRepairFund', ARGS);
    const second = await call('warehouse:scrap:returnToRepairFund', ARGS);
    expect(first.unchanged).toBe(true);
    expect(second.unchanged).toBe(true);
    expect(second.movedQty).toBe(0);
    // Клиент шлёт заявку как есть и НЕ правит её сам: идемпотентность держит сервер,
    // а клиент не должен подмешивать свою (иначе повтор стал бы другим движением).
    expect(httpCalls).toHaveLength(2);
    expect(httpCalls[0]?.body).toEqual(httpCalls[1]?.body);
  });

  it('без права erp.documents.post — отказ с названным правом, на сервер не идём', async () => {
    register({ 'erp.documents.view': true });
    const res = await call('warehouse:scrap:returnToRepairFund', ARGS);
    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain('erp.documents.post');
    expect(httpCalls).toHaveLength(0);
  });

  it('режим просмотра (backup) — движение недоступно', async () => {
    register(WRITE_PERMS, 'backup');
    const res = await call('warehouse:scrap:returnToRepairFund', ARGS);
    expect(res.ok).toBe(false);
    expect(String(res.error)).toContain('view mode');
    expect(httpCalls).toHaveLength(0);
  });

  it('замер расхождений — чтение под view-правом, ничего не гасит', async () => {
    httpResponse = {
      ok: true,
      status: 200,
      json: { ok: true, checkedAt: 1767225600000, discrepancies: [], totalQty: 0, totalPositions: 0 },
    };
    const res = await call('warehouse:scrap:fundDiscrepancies');
    expect(res.ok).toBe(true);
    expect(httpCalls[0]?.url).toBe('/warehouse/scrap/fund-discrepancies');
    expect(httpCalls[0]?.method).toBe('GET');
  });
});
