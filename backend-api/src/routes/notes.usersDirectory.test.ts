import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Справочник получателей заметок — под модульным правом (промт КАРМАНА #491,
 * находка аудита F-C04).
 *
 * До правки: `notesRouter.use(requireAuth)` — и всё; ни одного `requirePermission`
 * во всём файле. `GET /notes/users` отдавал реестр парка (логины, системные роли,
 * признак активного доступа, время последней активности, «онлайн») ЛЮБОМУ
 * аутентифицированному аккаунту. Соседние справочники закрыты: `/chat/users` —
 * `chat.use` (`chat.ts:93`), `/employees/access` — `employees.view`
 * (`employees.ts:15`); заметки — единственные без модульного права.
 *
 * После правки справочник закрыт тем же кодом права, что и соседний справочник
 * чата (`chat.use`): список людей, с которыми можно поделиться заметкой, — это
 * тот же адресный стол общения (клиент берёт получателей из обоих списков —
 * `electron-app/src/renderer/src/ui/pages/NotesPage.tsx:161-176`), и отдаёт он
 * ровно те же поля. Право `chat.use` входит в базу оператора
 * (`OPERATOR_BASE_PERMISSIONS`), поэтому ни одна операторская роль выбор
 * получателя не теряет.
 *
 * Роль `pending` (саморегистрация, ждёт подтверждения админом) права `chat.use`
 * не имеет, но получателя выбрать должна — иначе заметку нечем поделить. Ей
 * остаётся рабочая замена: список сужается до «сам сотрудник и администраторы»
 * (приём, который в маршруте уже был), а реестр парка ей не отдаётся.
 *
 * Тест — на МАРШРУТ: роутер, `requireAuth` и гейт права настоящие, а база и
 * право подменены. Права берутся из НАСТОЯЩИХ пресетов ролей
 * (`defaultPermissionsForRole`), поэтому набор ролей проверяется целиком, а не на
 * одном аккаунте.
 */

/** Аккаунты парка. id — как в requireAuth (UUID), login — как в employeeAuth. */
type Actor = { key: string; id: string; login: string; role: string };

const BOSS: Actor = { key: 'boss', id: 'aaaaaaaa-0000-4000-8000-000000000001', login: 'valstan', role: 'superadmin' };
const ENGINEER: Actor = { key: 'engineer', id: 'aaaaaaaa-0000-4000-8000-000000000002', login: 'engineer1', role: 'engineer' };
const VIEWER: Actor = { key: 'viewer', id: 'aaaaaaaa-0000-4000-8000-000000000003', login: 'viewer1', role: 'viewer' };
const NEWBIE: Actor = { key: 'pending', id: 'aaaaaaaa-0000-4000-8000-000000000004', login: 'newbie1', role: 'pending' };
/** Сотрудник без доступа к программе: вход закрыт на `/auth/login`. */
const WORKER: Actor = { key: 'employee', id: 'aaaaaaaa-0000-4000-8000-000000000005', login: 'worker1', role: 'employee' };

/** Прочие роли — для проверки набора ролей (в реестре парка их нет). */
const EXTRA_ACTORS: Actor[] = [
  { key: 'admin', id: 'bbbbbbbb-0000-4000-8000-000000000001', login: 'admin1', role: 'admin' },
  { key: 'user', id: 'bbbbbbbb-0000-4000-8000-000000000002', login: 'legacy1', role: 'user' },
  { key: 'technolog', id: 'bbbbbbbb-0000-4000-8000-000000000003', login: 'tech1', role: 'technolog' },
  { key: 'master', id: 'bbbbbbbb-0000-4000-8000-000000000004', login: 'master1', role: 'master' },
  { key: 'supply', id: 'bbbbbbbb-0000-4000-8000-000000000005', login: 'supply1', role: 'supply' },
  { key: 'storekeeper', id: 'bbbbbbbb-0000-4000-8000-000000000006', login: 'store1', role: 'storekeeper' },
  { key: 'timekeeper', id: 'bbbbbbbb-0000-4000-8000-000000000007', login: 'time1', role: 'timekeeper' },
];

const ALL_ACTORS: Actor[] = [BOSS, ENGINEER, VIEWER, NEWBIE, WORKER, ...EXTRA_ACTORS];

const h = vi.hoisted(() => ({
  presence: [] as Array<Record<string, unknown>>,
  notes: [] as Array<Record<string, unknown>>,
  noteShares: [] as Array<Record<string, unknown>>,
  now: 0,
}));

/** Ростер парка — то, что `listEmployeesAuth()` отдаёт серверу. */
function rosterRows() {
  return [
    {
      id: BOSS.id,
      login: BOSS.login,
      hasPassword: true,
      systemRole: BOSS.role,
      systemRoleRaw: BOSS.role,
      accessEnabled: true,
      fullName: '',
      position: '',
      chatDisplayName: 'Хозяин',
    },
    {
      id: ENGINEER.id,
      login: ENGINEER.login,
      hasPassword: true,
      systemRole: ENGINEER.role,
      systemRoleRaw: ENGINEER.role,
      accessEnabled: true,
      fullName: '',
      position: '',
      chatDisplayName: 'Двигателист',
    },
    {
      id: VIEWER.id,
      login: VIEWER.login,
      hasPassword: true,
      systemRole: VIEWER.role,
      systemRoleRaw: VIEWER.role,
      accessEnabled: true,
      fullName: '',
      position: '',
      chatDisplayName: 'Наблюдатель',
    },
    {
      id: NEWBIE.id,
      login: NEWBIE.login,
      hasPassword: true,
      systemRole: NEWBIE.role,
      systemRoleRaw: NEWBIE.role,
      accessEnabled: true,
      fullName: '',
      position: '',
      chatDisplayName: '',
    },
    {
      // Доступ выключен — в справочник получателей такая карточка не попадает.
      id: WORKER.id,
      login: WORKER.login,
      hasPassword: true,
      systemRole: WORKER.role,
      systemRoleRaw: WORKER.role,
      accessEnabled: false,
      fullName: '',
      position: '',
      chatDisplayName: '',
    },
  ];
}

/** Токен = ключ аккаунта: `Authorization: Bearer engineer`. */
const byToken: Record<string, Actor> = Object.fromEntries(ALL_ACTORS.map((a) => [a.key, a]));
const byId: Record<string, Actor> = Object.fromEntries(ALL_ACTORS.map((a) => [a.id, a]));

vi.mock('../auth/jwt.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/jwt.js')>();
  return {
    ...actual,
    verifyAccessToken: vi.fn(async (token: string) => {
      const actor = byToken[String(token)];
      if (!actor) throw new Error('unknown token');
      return { id: actor.id, username: actor.login };
    }),
  };
});

vi.mock('../services/employeeAuthService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/employeeAuthService.js')>();
  return {
    ...actual,
    getEmployeeAuthById: vi.fn(async (id: string) => {
      const actor = byId[String(id)];
      if (!actor) return null;
      return { accessEnabled: true, login: actor.login, systemRole: actor.role };
    }),
    listEmployeesAuth: vi.fn(async () => ({ ok: true as const, rows: rosterRows() })),
    normalizeRole: vi.fn((login: string, systemRole: string | null | undefined) => {
      const l = String(login ?? '').trim().toLowerCase();
      if (l === BOSS.login) return BOSS.role;
      return String(systemRole ?? '').trim().toLowerCase();
    }),
  };
});

// Право берём из НАСТОЯЩИХ пресетов ролей — иначе проверка набора ролей была бы
// проверкой подставных значений, а не политики проекта.
vi.mock('../auth/permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/permissions.js')>();
  return {
    ...actual,
    hasPermission: vi.fn(async (userId: string, code: string) => {
      const actor = byId[String(userId)];
      if (!actor) return false;
      return actual.defaultPermissionsForRole(actor.role)[code] === true;
    }),
  };
});

// Журнал отказов доступа — в тест не пишем (иначе пошёл бы в БД критических событий).
vi.mock('../services/authzDenialLog.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/authzDenialLog.js')>();
  return { ...actual, recordRestAuthzDenial: vi.fn(), recordLedgerAuthzDenial: vi.fn() };
});

vi.mock('../services/sync/syncChangeService.js', () => ({
  recordSyncChanges: vi.fn(async () => {}),
}));

/**
 * База — подмена: маленький интерпретатор where-условий drizzle над in-memory
 * таблицам. Условия маршрута используют `eq`, `isNull`, `inArray` и `and` — их
 * форма разобрана один раз (queryChunks: колонка → « = » → параметр / « is null» /
 * « in » → массив).
 */
vi.mock('../database/db.js', async () => {
  const { getTableColumns } = await import('drizzle-orm');
  const { notes, noteShares, userPresence } = await import('../database/schema.js');

  /** Имя колонки в БД (snake) → имя поля строки (camel), как их отдаёт drizzle. */
  const keyByColumn = new Map<string, string>();
  for (const table of [notes, noteShares, userPresence]) {
    for (const [key, column] of Object.entries(getTableColumns(table))) {
      keyByColumn.set(String((column as { name: string }).name), key);
    }
  }

  type Atom = { column: string; op: 'eq' | 'isnull' | 'in'; value?: unknown };

  function isColumn(chunk: unknown): chunk is { name: string } {
    return !!chunk && typeof chunk === 'object' && 'name' in chunk && !('value' in chunk);
  }
  function isText(chunk: unknown): chunk is { value: unknown[] } {
    return !!chunk && typeof chunk === 'object' && 'value' in chunk && Array.isArray(chunk.value);
  }
  function isScalarParam(chunk: unknown): chunk is { value: unknown } {
    return !!chunk && typeof chunk === 'object' && 'value' in chunk && !Array.isArray(chunk.value);
  }

  /** Раскладывает where-условие в список атомов (AND-семантика). */
  function atoms(sql: unknown): Atom[] {
    const out: Atom[] = [];
    let column: string | null = null;
    const walk = (node: unknown) => {
      const chunks = (node as { queryChunks?: unknown[] })?.queryChunks;
      if (!Array.isArray(chunks)) return;
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        if (isColumn(chunk)) {
          column = chunk.name;
          continue;
        }
        if (isText(chunk)) {
          const text = String(chunk.value?.[0] ?? '');
          if (text.includes('is null') && column) {
            out.push({ column, op: 'isnull' });
            column = null;
          } else if (text.includes('=') && column) {
            const next = chunks[i + 1];
            if (isScalarParam(next)) {
              out.push({ column, op: 'eq', value: next.value });
              column = null;
            }
          } else if (/\bin\b/.test(text) && column) {
            const next = chunks[i + 1];
            if (isText(next)) {
              out.push({ column, op: 'in', value: next.value });
              column = null;
            }
          }
          continue;
        }
        if (isScalarParam(chunk)) continue;
        if (chunk && typeof chunk === 'object' && 'queryChunks' in chunk) walk(chunk);
      }
    };
    walk(sql);
    return out;
  }

  function matches(row: Record<string, unknown>, sql: unknown): boolean {
    return atoms(sql).every((atom) => {
      const key = keyByColumn.get(atom.column);
      if (!key) return true;
      if (atom.op === 'isnull') return (row[key] ?? null) === null;
      if (atom.op === 'in') return Array.isArray(atom.value) && atom.value.includes(row[key] as never);
      return row[key] === atom.value;
    });
  }

  function rowsOf(table: unknown): Array<Record<string, unknown>> {
    if (table === userPresence) return h.presence;
    if (table === notes) return h.notes;
    if (table === noteShares) return h.noteShares;
    return [];
  }

  function selectRows(table: unknown, sql: unknown): Array<Record<string, unknown>> {
    const rows = rowsOf(table);
    if (!sql) return rows;
    return rows.filter((row) => matches(row, sql));
  }

  function makeChain(table: unknown) {
    let condition: unknown = null;
    const chain: Record<string, unknown> = {
      from: (t: unknown) => {
        table = t;
        return chain;
      },
      where: (sql: unknown) => {
        condition = sql;
        return chain;
      },
      orderBy: () => chain,
      limit: (n: number) => Promise.resolve(selectRows(table, condition).slice(0, n)),
      // Без `.limit()` цепочка тоже awaited-ится — тогда промис сам отдаёт строки.
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(selectRows(table, condition)).then(resolve, reject),
    };
    return chain;
  }

  /** upsert по цели конфликта: для notes — по id, для noteShares — по (noteId, recipientUserId). */
  function applyUpsert(table: unknown, values: Record<string, unknown>) {
    const rows = rowsOf(table);
    const keyOf = (row: Record<string, unknown>) =>
      table === noteShares ? `${row.noteId}|${row.recipientUserId}` : String(row.id ?? '');
    const wanted = keyOf(values as Record<string, unknown>);
    const existing = rows.find((row) => keyOf(row) === wanted);
    if (existing) Object.assign(existing, values);
    else rows.push({ ...values });
  }

  const db = {
    select: () => makeChain(null),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoUpdate: async () => {
          applyUpsert(table, values);
        },
        onConflictDoNothing: async () => {
          applyUpsert(table, values);
        },
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
          Promise.resolve(applyUpsert(table, values)).then(resolve, reject),
      }),
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => ({
        where: async (sql: unknown) => {
          for (const row of rowsOf(table)) {
            if (matches(row, sql)) Object.assign(row, patch);
          }
        },
      }),
    }),
  };

  return { db, pool: {} };
});

const { notesRouter } = await import('./notes.js');

function app() {
  const a = express();
  a.use(express.json());
  a.use('/notes', notesRouter);
  return a;
}

function getUsers(token: string) {
  return request(app()).get('/notes/users').set('Authorization', `Bearer ${token}`);
}

beforeEach(() => {
  h.now = Date.now();
  h.presence = [
    { userId: ENGINEER.id, lastActivityAt: h.now, deletedAt: null },
    { userId: VIEWER.id, lastActivityAt: h.now - 60 * 60_000, deletedAt: null },
  ];
  h.notes = [];
  h.noteShares = [];
});

describe('заметки: справочник получателей под модульным правом (F-C04)', () => {
  it('(а) аккаунт без права не получает реестр парка — отказ с кодом и причиной', async () => {
    const res = await getUsers(WORKER.key);

    expect(res.status).toBe(403);
    expect(res.body?.ok).toBe(false);
    // Честный код и причина — а не тихий пустой список.
    expect(String(res.body?.code ?? '')).toBe('notes_directory_forbidden');
    expect(String(res.body?.error ?? '').length).toBeGreaterThan(0);
    // Реестра в ответе нет вообще: ни списка, ни чужих логинов.
    expect(res.body?.users).toBeUndefined();
    const body = JSON.stringify(res.body ?? {});
    for (const login of [BOSS.login, ENGINEER.login, VIEWER.login, NEWBIE.login]) {
      expect(body, login).not.toContain(login);
    }
  });

  it('(а) роль pending без права не получает реестр — только рабочую замену', async () => {
    const res = await getUsers(NEWBIE.key);

    expect(res.status).toBe(200);
    const users = (res.body?.users ?? []) as Array<{ id: string; login: string }>;
    // Рабочая замена: сам сотрудник и администраторы — выбор получателя остался.
    expect(users.map((u) => u.id)).toEqual([BOSS.id, NEWBIE.id]);
    // Чужих логинов и системных ролей парка в ответе нет.
    const body = JSON.stringify(res.body ?? {});
    expect(body).not.toContain(ENGINEER.login);
    expect(body).not.toContain(VIEWER.login);
  });

  it('(б) аккаунт с правом получает прежний ответ: тот же состав полей и тот же порядок', async () => {
    const res = await getUsers(ENGINEER.key);

    expect(res.status).toBe(200);
    expect(res.body?.ok).toBe(true);
    expect(res.body?.users).toEqual([
      {
        id: BOSS.id,
        username: 'Хозяин',
        chatDisplayName: 'Хозяин',
        login: BOSS.login,
        role: 'superadmin',
        isActive: true,
        lastActivityAt: null,
        online: false,
      },
      {
        id: ENGINEER.id,
        username: 'Двигателист',
        chatDisplayName: 'Двигателист',
        login: ENGINEER.login,
        role: 'engineer',
        isActive: true,
        lastActivityAt: h.now,
        online: true,
      },
      {
        id: VIEWER.id,
        username: 'Наблюдатель',
        chatDisplayName: 'Наблюдатель',
        login: VIEWER.login,
        role: 'viewer',
        isActive: true,
        lastActivityAt: h.now - 60 * 60_000,
        online: false,
      },
      {
        id: NEWBIE.id,
        username: NEWBIE.login,
        chatDisplayName: null,
        login: NEWBIE.login,
        role: 'pending',
        isActive: true,
        lastActivityAt: null,
        online: false,
      },
    ]);
    // Карточка без доступа к программе в справочник получателей не попадает.
    expect((res.body?.users ?? []).map((u: { id: string }) => u.id)).not.toContain(WORKER.id);
  });

  it('(в) ни одна роль, которая раньше делилась заметками, не теряет рабочий выбор получателя', async () => {
    for (const actor of ALL_ACTORS) {
      const res = await getUsers(actor.key);

      if (actor.role === 'employee') {
        // Сотрудник без доступа к программе: вход закрыт на `/auth/login`,
        // рабочего выбора получателя у него и не было.
        expect(res.status, actor.role).toBe(403);
        expect(res.body?.users, actor.role).toBeUndefined();
        continue;
      }

      expect(res.status, actor.role).toBe(200);
      const users = (res.body?.users ?? []) as Array<{ id: string }>;
      // Список не пустой: получателя выбрать можно.
      expect(users.length, actor.role).toBeGreaterThan(0);

      if (actor.role === 'pending') {
        // Рабочая замена: сам сотрудник и администраторы.
        expect(users.map((u) => u.id), actor.role).toEqual([BOSS.id, NEWBIE.id]);
      } else {
        // Право `chat.use` есть — полный справочник, как было.
        expect(users.map((u) => u.id), actor.role).toEqual([BOSS.id, ENGINEER.id, VIEWER.id, NEWBIE.id]);
      }
    }
  });

  it('(г) маршруты заметок, не требующие справочника, работают как раньше', async () => {
    // Список своих заметок — без права на справочник, по владению.
    const list = await request(app()).get('/notes/list').set('Authorization', `Bearer ${NEWBIE.key}`);
    expect(list.status).toBe(200);
    expect(list.body?.ok).toBe(true);
    expect(list.body?.notes).toEqual([]);
    expect(list.body?.shares).toEqual([]);

    // Создание заметки — тоже без модульного права.
    const created = await request(app())
      .post('/notes/upsert')
      .set('Authorization', `Bearer ${NEWBIE.key}`)
      .send({ title: 'Заметка без справочника', body: [] });
    expect(created.status).toBe(200);
    expect(created.body?.ok).toBe(true);
    expect(String(created.body?.id ?? '').length).toBeGreaterThan(0);
    expect(h.notes).toHaveLength(1);

    // Шера заметки: получателя выбрать можно (рабочая замена), шар работает.
    const share = await request(app())
      .post('/notes/share')
      .set('Authorization', `Bearer ${NEWBIE.key}`)
      .send({ noteId: String(created.body?.id), recipientUserId: BOSS.id });
    expect(share.status).toBe(200);
    expect(share.body?.ok).toBe(true);
    expect(h.noteShares).toHaveLength(1);

    // И список теперь отдаёт общий список шеров.
    const listAfter = await request(app()).get('/notes/list').set('Authorization', `Bearer ${NEWBIE.key}`);
    expect(listAfter.status).toBe(200);
    expect((listAfter.body?.notes ?? []).length).toBe(1);
    expect((listAfter.body?.shares ?? []).length).toBe(1);
  });

  it('(г) снятие доступа к справочнику не ломает остальные маршруты заметок', async () => {
    // Аккаунт без права на справочник (роль `pending`) по-прежнему читает и
    // правит СВОИ заметки: сузился доступ, а не возможность.
    const created = await request(app())
      .post('/notes/upsert')
      .set('Authorization', `Bearer ${NEWBIE.key}`)
      .send({ title: 'Своя заметка' });
    expect(created.status).toBe(200);
    const noteId = String(created.body?.id);

    const renamed = await request(app())
      .post('/notes/upsert')
      .set('Authorization', `Bearer ${NEWBIE.key}`)
      .send({ id: noteId, title: 'Переименованная' });
    expect(renamed.status).toBe(200);

    const reordered = await request(app())
      .post('/notes/reorder')
      .set('Authorization', `Bearer ${NEWBIE.key}`)
      .send({ noteId, sortOrder: 5, scope: 'owner' });
    expect(reordered.status).toBe(200);
    expect(reordered.body?.ok).toBe(true);

    const removed = await request(app())
      .post('/notes/delete')
      .set('Authorization', `Bearer ${NEWBIE.key}`)
      .send({ noteId });
    expect(removed.status).toBe(200);
    expect(removed.body?.ok).toBe(true);
  });
});
