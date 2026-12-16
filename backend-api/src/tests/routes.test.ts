import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

const {
  listEmployeesAuth,
  getEmployeeAuthByLogin,
  getEmployeeAuthById,
  normalizeRole,
  dbInsert,
  actorRole,
} = vi.hoisted(() => ({
  listEmployeesAuth: vi.fn(),
  getEmployeeAuthByLogin: vi.fn(),
  getEmployeeAuthById: vi.fn(),
  normalizeRole: vi.fn((login: string, role: string | null | undefined) => String(role ?? 'user').toLowerCase()),
  dbInsert: vi.fn(() => ({
    values: vi.fn().mockResolvedValue({}),
    onConflictDoNothing: vi.fn().mockResolvedValue({}),
    onConflictDoUpdate: vi.fn().mockResolvedValue({}),
  })),
  // Роль актора в стенде: одобрение пользователя — только суперадмин (решение владельца
  // 15.12.2026), поэтому для этого сценария актора поднимают до суперадмина.
  actorRole: { value: 'admin' },
}));

vi.mock('../auth/middleware.js', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = { id: 'u-admin', username: 'admin', role: actorRole.value };
    next();
  },
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requirePermissionForPaths: () => (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../services/employeeAuthService.js', () => ({
  listEmployeesAuth,
  getEmployeeAuthByLogin,
  getEmployeeAuthById,
  normalizeRole,
  ensureEmployeeAuthDefs: vi.fn().mockResolvedValue({ ok: true, employeeTypeId: 'type', defs: {} }),
  getEmployeeTypeId: vi.fn().mockResolvedValue('type'),
  getEmployeeProfileById: vi.fn().mockResolvedValue(null),
  isLoginTaken: vi.fn().mockResolvedValue(false),
  isSuperadminLogin: vi.fn().mockReturnValue(false),
  setEmployeeAuth: vi.fn().mockResolvedValue({ ok: true }),
  setEmployeeSectionAccess: vi.fn().mockResolvedValue({ ok: true, membership: {} }),
  setEmployeeFullName: vi.fn().mockResolvedValue({ ok: true }),
  setEmployeeProfile: vi.fn().mockResolvedValue({ ok: true }),
  getSuperadminUserId: vi.fn().mockResolvedValue(null),
  emitEmployeeSyncSnapshot: vi.fn().mockResolvedValue(undefined),
  emitEmployeesSyncSnapshotAll: vi.fn().mockResolvedValue({ ok: true }),
  createEmployeeEntity: vi.fn().mockResolvedValue({ ok: true }),
  setEmployeeDeleteRequest: vi.fn().mockResolvedValue({ ok: true }),
  seedSectionAccessIfMissing: vi.fn().mockResolvedValue({ ok: true, seeded: true }),
}));

vi.mock('../auth/password.js', () => ({
  hashPassword: vi.fn().mockResolvedValue('hash'),
  verifyPassword: vi.fn().mockResolvedValue(true),
}));

vi.mock('../auth/jwt.js', () => ({
  signAccessToken: vi.fn().mockResolvedValue('access-token'),
}));

vi.mock('../auth/refresh.js', () => ({
  generateRefreshToken: vi.fn().mockReturnValue('refresh-token'),
  hashRefreshToken: vi.fn().mockReturnValue('refresh-token-hash'),
  getRefreshTtlDays: vi.fn().mockReturnValue(7),
}));

vi.mock('../auth/permissions.js', async () => {
  const actual = await vi.importActual<typeof import('../auth/permissions.js')>('../auth/permissions.js');
  return {
    ...actual,
    getEffectivePermissionsForUser: vi.fn().mockResolvedValue({}),
  };
});

vi.mock('../database/db.js', () => ({
  db: {
    insert: dbInsert,
    select: vi.fn(),
    update: vi.fn(),
  },
}));

// Двери договоров мокаются на уровне сервиса: сторож держит ПУТЬ (см. describe
// в конце файла), а не поведение strict-записи — её держат свои тесты.
vi.mock('../services/contractStrictService.js', () => ({
  createContractStrict: vi.fn(async () => ({ ok: false, error: 'тест-дверь договора' })),
  patchContractStrict: vi.fn(async () => ({ ok: false, error: 'тест-дверь договора' })),
  getContractStrict: vi.fn(async () => ({ ok: false, error: 'тест-дверь договора' })),
  createCounterpartyStrict: vi.fn(async () => ({ ok: false, error: 'тест-дверь контрагента' })),
  patchCounterpartyStrict: vi.fn(async () => ({ ok: false, error: 'тест-дверь контрагента' })),
  getCounterpartyStrict: vi.fn(async () => ({ ok: false, error: 'тест-дверь контрагента' })),
}));

import { createApp } from '../app.js';

describe('backend routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('GET /health returns ok', async () => {
    const app = createApp();
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('GET /updates/status returns ok', async () => {
    const app = createApp();
    const res = await request(app).get('/updates/status');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  // B3/R4b: дверь полного набора закрыта ГРОМКО для всех ролей (410): клиент
  // строит набор из своей (замороженной) EAV-реплики, и один такой набор молча
  // откатил бы всё выданное после cutover. Живая форма — дельта-дверь `/one`.
  it('POST /admin/users/:id/section-access: всем — 410 «обновите программу»', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/admin/users/emp-1/section-access')
      .send({ membership: { warehouse: 'editor' } });
    expect(res.status).toBe(410);
    expect(String(res.body?.error ?? '')).toContain('обновите программу');
  });

  it('GET /admin/users returns users list', async () => {
    listEmployeesAuth.mockResolvedValueOnce({
      ok: true,
      rows: [
        { id: 'u1', login: 'admin', passwordHash: 'hash', systemRole: 'admin', accessEnabled: true, fullName: 'Admin', chatDisplayName: '' },
      ],
    });
    const app = createApp();
    const res = await request(app).get('/admin/users');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.users?.length).toBe(1);
  });

  it('POST /client/watchdog/report accepts a failure report', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/client/watchdog/report')
      .send({ clientId: 'PC-test-123', kind: 'failed', version: '2026.1.1', detail: 'app still missing after install' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('POST /client/watchdog/report accepts an app_missing report', async () => {
    const app = createApp();
    const res = await request(app)
      .post('/client/watchdog/report')
      .send({ clientId: 'PC-test-123', kind: 'app_missing', version: '2026.1.1', detail: 'app missing (repair=false forced=false)' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('POST /client/watchdog/report rejects invalid kind', async () => {
    const app = createApp();
    const res = await request(app).post('/client/watchdog/report').send({ clientId: 'PC-test-123', kind: 'bogus' });
    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
  });

  it('POST /auth/login returns token payload', async () => {
    getEmployeeAuthByLogin.mockResolvedValueOnce({
      id: 'u1',
      login: 'user',
      passwordHash: 'hash',
      systemRole: 'admin',
      accessEnabled: true,
      fullName: 'User',
      chatDisplayName: '',
    });
    getEmployeeAuthById.mockResolvedValueOnce({
      id: 'u1',
      login: 'user',
      passwordHash: 'hash',
      systemRole: 'admin',
      accessEnabled: true,
      fullName: 'User',
    });
    const app = createApp();
    const res = await request(app).post('/auth/login').send({ username: 'user', password: 'pass' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.accessToken).toBe('access-token');
  });

  it('GET /ledger/state/query rejects catastrophic-backtracking regex (ReDoS guard)', async () => {
    const app = createApp();
    const res = await request(app)
      .get('/ledger/state/query')
      .query({ table: 'entities', regex_field: 'name', regex: '(a+)+' });
    expect(res.status).toBe(400);
  });

  it('GET /ledger/state/query rejects over-long regex (ReDoS guard)', async () => {
    const app = createApp();
    const res = await request(app)
      .get('/ledger/state/query')
      .query({ table: 'entities', regex_field: 'name', regex: 'a'.repeat(201) });
    expect(res.status).toBe(400);
  });

  it('GET /auth/login-suggest returns [] for a query shorter than 2 chars', async () => {
    const app = createApp();
    const res = await request(app).get('/auth/login-suggest').query({ q: 'a' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, rows: [] });
  });

  it('GET /auth/login-suggest prefix-matches login/name, excludes pending/disabled, returns only login+fullName', async () => {
    listEmployeesAuth.mockResolvedValueOnce({
      ok: true,
      rows: [
        { login: 'ivanov', fullName: 'Иванов Иван', systemRole: 'master', accessEnabled: true },
        { login: 'petrov', fullName: 'Петров Пётр', systemRole: 'admin', accessEnabled: true },
        { login: 'sidorov', fullName: 'Иволгин Сидор', systemRole: 'pending', accessEnabled: true },
        { login: 'disabled1', fullName: 'Ивлев Олег', systemRole: 'master', accessEnabled: false },
      ],
    });
    const app = createApp();
    const res = await request(app).get('/auth/login-suggest').query({ q: 'ив' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    const logins = res.body.rows.map((r: { login: string }) => r.login);
    expect(logins).toContain('ivanov'); // fullName token «Иванов» starts with «ив»
    expect(logins).not.toContain('petrov'); // no «ив» prefix
    expect(logins).not.toContain('sidorov'); // pending
    expect(logins).not.toContain('disabled1'); // accessEnabled=false
    expect(Object.keys(res.body.rows[0]).sort()).toEqual(['fullName', 'login']); // no role/position leaked
  });
});

// Actor in the harness is a plain admin (level 1) — exactly the tier whose
// one-click approve used to mint legacy full-access 'user' accounts.
describe('POST /admin/users/pending/approve — safe role defaults', () => {
  const PENDING_ID = '11111111-1111-4111-8111-111111111111';

  beforeEach(() => {
    vi.clearAllMocks();
    // mockReset drops queued mockResolvedValueOnce leftovers from earlier
    // describes (clearAllMocks keeps them, and the first call here would
    // consume a stale value).
    getEmployeeAuthById.mockReset().mockResolvedValue({
      id: PENDING_ID,
      login: 'newbie',
      systemRole: 'pending',
      accessEnabled: true,
      fullName: '',
    });
  });

  async function approve(role?: string) {
    const app = createApp();
    const body: Record<string, unknown> = { pendingUserId: PENDING_ID, action: 'approve' };
    if (role !== undefined) body.role = role;
    return request(app).post('/admin/users/pending/approve').send(body);
  }

  it('defaults to read-only viewer, not legacy user', async () => {
    // Одобрение — административное действие: только суперадмин (решение владельца 15.12.2026).
    actorRole.value = 'superadmin';
    const res = await approve();
    expect(res.status).toBe(200);
    const { setEmployeeAuth, seedSectionAccessIfMissing } = await import('../services/employeeAuthService.js');
    expect(vi.mocked(setEmployeeAuth)).toHaveBeenCalledWith(PENDING_ID, { systemRole: 'viewer', accessEnabled: true });
    expect(vi.mocked(seedSectionAccessIfMissing)).toHaveBeenCalledWith(PENDING_ID, 'viewer');
  });

  it('accepts an operator role (storekeeper) from an admin', async () => {
    // Одобрение — административное действие: только суперадмин (решение владельца 15.12.2026).
    actorRole.value = 'superadmin';
    const res = await approve('storekeeper');
    expect(res.status).toBe(200);
    const { setEmployeeAuth, seedSectionAccessIfMissing } = await import('../services/employeeAuthService.js');
    expect(vi.mocked(setEmployeeAuth)).toHaveBeenCalledWith(PENDING_ID, { systemRole: 'storekeeper', accessEnabled: true });
    expect(vi.mocked(seedSectionAccessIfMissing)).toHaveBeenCalledWith(PENDING_ID, 'storekeeper');
  });

  it('обычный админ не одобряет пользователя — это действие суперадмина', async () => {
    const res = await approve();
    expect(res.status).toBe(403);
    const { setEmployeeAuth } = await import('../services/employeeAuthService.js');
    expect(vi.mocked(setEmployeeAuth)).not.toHaveBeenCalled();
  });

  it("rejects the legacy 'user' role outright", async () => {
    const res = await approve('user');
    expect(res.status).toBe(403);
    const { setEmployeeAuth } = await import('../services/employeeAuthService.js');
    expect(vi.mocked(setEmployeeAuth)).not.toHaveBeenCalled();
  });

  it("rejects 'admin' when the actor is a plain admin (no self-escalation via direct API)", async () => {
    const res = await approve('admin');
    expect(res.status).toBe(403);
    const { setEmployeeAuth } = await import('../services/employeeAuthService.js');
    expect(vi.mocked(setEmployeeAuth)).not.toHaveBeenCalled();
  });

  afterEach(() => {
    actorRole.value = 'admin';
  });
});

// Двери договоров/контрагентов: путь — часть контракта. 04–08.10.2026 оператор не мог
// сохранить договор: клиент звал POST /contracts, сервер отвечал 404 — роутер был смонтирован
// дважды (/contracts снаружи и /contracts внутри), и дверь жила по /contracts/contracts.
// Урок: «сервис написан и покрыт тестами» не значит «маршрут существует»; тест на путь дешевле.
describe('двери договоров и контрагентов смонтированы по путям клиента', () => {
  it('POST /contracts и POST /counterparties доходят до сервиса, а не в 404', async () => {
    const app = createApp();
    const contract = await request(app).post('/contracts').send({ number: 'x' });
    expect(contract.status).toBe(400);
    expect(String(contract.body?.error ?? '')).toContain('тест-дверь договора');
    const counterparty = await request(app).post('/counterparties').send({ name: 'x' });
    expect(counterparty.status).toBe(400);
    expect(String(counterparty.body?.error ?? '')).toContain('тест-дверь контрагента');
  });

  it('GET /contracts/:id и POST /contracts/:id/patch — те же двери', async () => {
    const app = createApp();
    const id = '11111111-1111-4111-8111-111111111111';
    // Отвечает дверь (её текст), а не фреймворк: голый 404 Express не несёт error-поля.
    const get = await request(app).get(`/contracts/${id}`);
    expect(String(get.body?.error ?? '')).toContain('тест-дверь договора');
    const patch = await request(app).post(`/contracts/${id}/patch`).send({ comment: 'x' });
    expect(String(patch.body?.error ?? '')).toContain('тест-дверь договора');
    const cp = await request(app).post(`/counterparties/${id}/patch`).send({ name: 'x' });
    expect(String(cp.body?.error ?? '')).toContain('тест-дверь контрагента');
  });

  it('фантомный двойной префикс /contracts/contracts больше не отвечает — иначе вернулся бы раздвоенный путь', async () => {
    const app = createApp();
    const res = await request(app).post('/contracts/contracts').send({ number: 'x' });
    expect(res.status).toBe(404);
  });
});
