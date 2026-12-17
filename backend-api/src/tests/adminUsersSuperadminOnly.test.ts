import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

/**
 * Разграничение по ролям после решения владельца 15.12.2026 (~14:38).
 *
 * Правило одно: ИНТЕРФЕЙС одинаков для всех (разделы открыты всем, кому открыт
 * доступ к программе), а РОЛЬ применяется к выдаче ДАННЫХ — на сервере.
 *
 * Здесь проверяется серверная половина:
 *   * данные отдаются по правам роли (журнал — по `audit.view`, у админа его нет);
 *   * АДМИНИСТРАТИВНЫЕ ДЕЙСТВИЯ (добавление и одобрение пользователей) остаются
 *     за суперадмином — это единственное исключение из правила «интерфейс общий»,
 *     отдельное решение владельца от 15.12;
 *   * граница — по роли и на сервере: некомпанионный клиент получает 403.
 */

const { effectiveRole } = vi.hoisted(() => ({ effectiveRole: { current: 'admin' as string } }));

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
}));

vi.mock('../auth/jwt.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/jwt.js')>();
  return {
    ...actual,
    verifyAccessToken: vi.fn(async () => ({ id: '22222222-2222-4222-8222-222222222222', username: 'admin1' })),
  };
});

vi.mock('../services/employeeAuthService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/employeeAuthService.js')>();
  return {
    ...actual,
    getEmployeeAuthById: vi.fn(async () => ({ accessEnabled: true, login: 'admin1', systemRole: 'admin' })),
    normalizeRole: vi.fn(() => effectiveRole.current),
  };
});

vi.mock('../auth/permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/permissions.js')>();
  return {
    ...actual,
    // Решения — из настоящей функции: право считается по РОЛИ, как на сервере.
    getEffectivePermissionsForUser: vi.fn(async () => actual.defaultPermissionsForRole(effectiveRole.current)),
    hasPermission: vi.fn(
      async (_id: string, perm: string) => actual.defaultPermissionsForRole(effectiveRole.current)[perm] === true,
    ),
  };
});

vi.mock('../services/authzDenialLog.js', () => ({
  recordRestAuthzDenial: vi.fn(),
  recordLedgerAuthzDenial: vi.fn(),
  recordLedgerReferenceDenial: vi.fn(),
}));

vi.mock('../services/employeeDedupeService.js', () => ({
  analyzeEmployeeDuplicates: vi.fn(async () => ({ ok: true, totalEmployees: 0, groups: [] })),
  findEmployeeDuplicatesByKey: vi.fn(async () => ({ ok: true, matches: [] })),
  findEmployeeDuplicates: vi.fn(async () => ({ ok: true, totalEmployees: 0, groups: [] })),
  mergeEmployeeGroup: vi.fn(async () => ({ ok: true, report: {} })),
  recordEmployeeDuplicateOverride: vi.fn(async () => ({ ok: true })),
  removeDuplicateEmployee: vi.fn(async () => ({ ok: true, survivorId: 'u-1', conflicts: [] })),
}));

import { createApp } from '../app.js';
import { defaultPermissionsForRole } from '../auth/permissions.js';
import { PermissionCode } from '@matricarmz/shared';

const AUTH = { Authorization: 'Bearer test-token' };
const PENDING_ID = '33333333-3333-4333-8333-333333333333';

describe('роль применяется к данным, не к интерфейсу', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    effectiveRole.current = 'admin';
  });

  it('роль admin снова видит данные админ-контура (интерфейс общий — данные по роли)', () => {
    const admin = defaultPermissionsForRole('admin');
    expect(admin[PermissionCode.AdminUsersManage]).toBe(true);
    expect(admin[PermissionCode.ClientsManage]).toBe(true);
  });

  it('супер-админ видит те же права и права журнала', () => {
    const superadmin = defaultPermissionsForRole('superadmin');
    expect(superadmin[PermissionCode.AdminUsersManage]).toBe(true);
    expect(superadmin[PermissionCode.ClientsManage]).toBe(true);
    expect(superadmin[PermissionCode.AuditView]).toBe(true);
  });

  it('у обычного админа журнала данных нет — права audit.view у него нет', async () => {
    const app = createApp();
    const res = await request(app).get('/admin/audit/list').set(AUTH);
    expect(res.status).toBe(403);
  });

  it('супер-админ журналом данных получает', async () => {
    effectiveRole.current = 'superadmin';
    const app = createApp();
    const res = await request(app).get('/admin/audit/list').set(AUTH);
    expect(res.status).not.toBe(403);
  });

  it('АДМИНИСТРАТИВНОЕ ДЕЙСТВИЕ: обычный админ не может добавить пользователя', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/admin/users')
      .set(AUTH)
      .send({ login: 'novichok', password: 'parol123', role: 'viewer' });
    expect(res.status).toBe(403);
    expect(String(res.body?.error ?? '')).toMatch(/только супер-админ/i);
  });

  it('АДМИНИСТРАТИВНОЕ ДЕЙСТВИЕ: обычный админ не может одобрить пользователя', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/admin/users/pending/approve')
      .set(AUTH)
      .send({ pendingUserId: PENDING_ID, action: 'approve', role: 'viewer' });
    expect(res.status).toBe(403);
    expect(String(res.body?.error ?? '')).toMatch(/только супер-админ/i);
  });

  it('супер-админ проходит административные действия дальше (гейт роли не отказывает)', async () => {
    effectiveRole.current = 'superadmin';
    const app = createApp();
    const res = await request(app)
      .post('/admin/users/pending/approve')
      .set(AUTH)
      .send({ pendingUserId: PENDING_ID, action: 'approve', role: 'viewer' });
    // Дальше гейта идёт работа с pending-пользователем; нам важно, что отказа
    // «только супер-админ» НЕТ — то есть граница по роли пропустила суперадмина.
    expect(String(res.body?.error ?? '')).not.toMatch(/только супер-админ/i);
  });
});
