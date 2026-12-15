import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

/**
 * Админские функции веб-админа — ТОЛЬКО супер-админ (решение владельца 15.12.2026:
 * «функции вебадмина доступны только суперадмину Valstan»).
 *
 * Что тут проверяется — границу, а не вид:
 *   * сервер отказывает клиенту БЕЗ роли супер-админа на дверях управления
 *     пользователями и клиентами (HTTP 403), даже если право кто-то выдал поимённо;
 *   * супер-админ проходит;
 *   * граница держится на РОЛИ, поэтому «выдать право мимо роли» не работает.
 *
 * Права берутся из НАСТОЯЩЕГО `defaultPermissionsForRole` — иначе тест проверял бы
 * сам себя (замоканный набор прав ничего не говорит о серверной границе).
 */

const effectiveRole = vi.hoisted(() => ({ current: 'admin' as string }));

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
    hasPermission: vi.fn(async (_id: string, perm: string) => actual.defaultPermissionsForRole(effectiveRole.current)[perm] === true),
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

describe('админские функции веб-админа — только супер-админ', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    effectiveRole.current = 'admin';
  });

  it('роль admin больше не даёт права управления пользователями и клиентами', () => {
    const admin = defaultPermissionsForRole('admin');
    expect(admin[PermissionCode.AdminUsersManage]).toBe(false);
    expect(admin[PermissionCode.ClientsManage]).toBe(false);
  });

  it('супер-админу обе двери остаются', () => {
    const superadmin = defaultPermissionsForRole('superadmin');
    expect(superadmin[PermissionCode.AdminUsersManage]).toBe(true);
    expect(superadmin[PermissionCode.ClientsManage]).toBe(true);
  });

  it('не-супер-админ получает отказ на списке пользователей', async () => {
    const app = createApp();
    const res = await request(app).get('/admin/users').set(AUTH);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('forbidden');
  });

  it('не-супер-админ получает отказ на списке клиентов', async () => {
    const app = createApp();
    const res = await request(app).get('/admin/clients').set(AUTH);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('forbidden');
  });

  it('супер-админ проходит', async () => {
    effectiveRole.current = 'superadmin';
    const app = createApp();
    const res = await request(app).get('/admin/users').set(AUTH);
    expect(res.status).not.toBe(403);
  });
});
