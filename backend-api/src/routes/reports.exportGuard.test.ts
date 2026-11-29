import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

/**
 * Право `reports.export` проверяется на сервере (аудит 2026-11-29, F-C01).
 *
 * Клиент кнопку выгрузки прячет честно (`canExportReports`), но маршрут
 * `/reports/builder/export` был под одним `reports.view` — и оператор, которому админ
 * точечно оставил просмотр и отозвал выгрузку, выгружал данные прямым POST'ом.
 * Тест держит оба исхода: без права — 403, с правом — гейт проходит.
 */

const { hasPermission } = vi.hoisted(() => ({ hasPermission: vi.fn() }));

function chainable(): unknown {
  const target = () => undefined;
  const proxy: unknown = new Proxy(target, {
    get(_t, prop) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
          Promise.resolve([]).then(resolve, reject);
      }
      return () => proxy;
    },
    apply() {
      return proxy;
    },
  });
  return proxy;
}

vi.mock('../database/db.js', () => ({
  db: {
    select: () => chainable(),
    update: () => chainable(),
    insert: () => chainable(),
    transaction: vi.fn(),
  },
  pool: {},
}));

vi.mock('../auth/jwt.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/jwt.js')>();
  return {
    ...actual,
    verifyAccessToken: vi.fn(async () => ({
      id: '11111111-1111-4111-8111-111111111111',
      username: 'operator1',
    })),
  };
});

vi.mock('../auth/permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/permissions.js')>();
  return {
    ...actual,
    hasPermission,
    getEffectivePermissionsForUser: vi.fn(async () => ({})),
  };
});

vi.mock('../services/employeeAuthService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/employeeAuthService.js')>();
  return {
    ...actual,
    getEmployeeAuthById: vi.fn(async () => ({
      accessEnabled: true,
      login: 'operator1',
      systemRole: 'operator',
    })),
    normalizeRole: vi.fn(() => 'operator'),
  };
});

vi.mock('../services/authzDenialLog.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/authzDenialLog.js')>();
  return {
    ...actual,
    recordRestAuthzDenial: vi.fn(),
    recordLedgerAuthzDenial: vi.fn(),
  };
});

const { reportsRouter } = await import('./reports.js');
const { requireAuth, requirePermission } = await import('../auth/middleware.js');
const { PermissionCode } = await import('@matricarmz/shared');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/reports', requireAuth, requirePermission(PermissionCode.ReportsView), reportsRouter);
  return app;
}

const EXPORT_BODY = { format: 'xlsx', tables: [{ name: 'attribute_values' }] };

describe('отчёты: право экспорта — серверный гейт (F-C01)', () => {
  beforeEach(() => {
    hasPermission.mockReset();
  });

  it('оператор без reports.export получает 403', async () => {
    hasPermission.mockImplementation(
      async (_id: string, code: string) => code === PermissionCode.ReportsView,
    );
    const res = await request(makeApp())
      .post('/reports/builder/export')
      .set('Authorization', 'Bearer test-token')
      .send(EXPORT_BODY);
    expect(res.status).toBe(403);
    expect(res.body?.ok).toBe(false);
  });

  it('с правом reports.export гейт проходит (до ответа по данным)', async () => {
    hasPermission.mockImplementation(async () => true);
    const res = await request(makeApp())
      .post('/reports/builder/export')
      .set('Authorization', 'Bearer test-token')
      .send(EXPORT_BODY);
    expect(res.status).not.toBe(403);
  });

  it('просмотр отчётов без выгрузки — работает: гейт стоит только на экспорте', async () => {
    hasPermission.mockImplementation(
      async (_id: string, code: string) => code === PermissionCode.ReportsView,
    );
    const res = await request(makeApp())
      .post('/reports/builder/preview')
      .set('Authorization', 'Bearer test-token')
      .send({ tables: [{ name: 'operations' }] });
    expect(res.status).not.toBe(403);
  });
});
