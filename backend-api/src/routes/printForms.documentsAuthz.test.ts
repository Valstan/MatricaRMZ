import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * F-A11 (аудит 2026-11-29): документы печатных форм были защищены только токеном.
 *
 * `printFormsRouter.use(requireAuth)` (printForms.ts:35) — и всё: шаблоны гейтятся сами
 * (`can(req, PermissionCode.PrintFormsView)` в чтении, `PrintFormsEdit` в правке), а
 * документы — нет ни одного гейта. `POST /print-forms/documents` создавал документ с
 * ЧУЖИМ получателем, а `POST /print-forms/documents/:id/send` отправлял его, не проверяя
 * ни права актора, ни то, что он автор: `sendPrintDocument` смотрел только на статус строки
 * (`row.status !== 'draft'`), а маршрут актора в сервис НЕ передавал вовсе.
 *
 * Путь эксплуатации (из findings.md): аноним → `POST /auth/register` (роль `pending`,
 * права `{}`) → `POST /print-forms/documents` → `POST /print-forms/documents/:id/send`
 * → документ падает в чужую «входящие» с произвольными заголовком и полями.
 *
 * Тест — на МАРШРУТ (не только на сервисе): подменяются база и право, а правила
 * настоящие — маршрут, сервис и гейт `requirePermission` из `auth/middleware.js`.
 *
 * Что проверяем:
 *  - аккаунт без права `print_forms.edit` (в т.ч. роль `pending` с правами `{}`)
 *    НЕ создаёт документ и НЕ отправляет чужой (403, `ok: false`);
 *  - аккаунт с правом — создаёт и отправляет свой документ как раньше (200);
 *  - чужой аккаунт С правом не отправляет чужой документ (сервис получает актора и
 *    сверяет автора документа — иначе проверка «я автор» невозможна);
 *  - приём (decide) остаётся за получателем, удаление — за автором;
 *  - списки и счётчик входящих отдают только «своё», чужие документы не видны;
 *  - набор маршрутов раздела не изменился (функция не снимается).
 */

/** Аккаунты: id — как в requireAuth (UUID), login — как в employeeAuth. */
type Actor = { id: string; login: string; role: string; perms: string[] };

const h = vi.hoisted(() => ({
  actors: {} as Record<string, Actor>,
  rows: [] as Array<Record<string, unknown>>,
  inserted: [] as Array<Record<string, unknown>>,
  updated: [] as Array<{ patch: Record<string, unknown> }>,
}));

const AUTHOR: Actor = {
  id: '11111111-1111-4111-8111-111111111111',
  login: 'author1',
  role: 'operator',
  perms: ['print_forms.view', 'print_forms.edit'],
};
const RECIPIENT: Actor = {
  id: '22222222-2222-4222-8222-222222222222',
  login: 'recipient1',
  role: 'operator',
  perms: ['print_forms.view'],
};
/** Аккаунт С правом `print_forms.edit`, но не автор документа. */
const FOREIGN: Actor = {
  id: '33333333-3333-4333-8333-333333333333',
  login: 'foreign1',
  role: 'operator',
  perms: ['print_forms.view', 'print_forms.edit'],
};
/** Саморегистрация: роль `pending` → права `{}`. */
const PENDING: Actor = {
  id: '44444444-4444-4444-8444-444444444444',
  login: 'newbie1',
  role: 'pending',
  perms: [],
};

h.actors = { author: AUTHOR, recipient: RECIPIENT, foreign: FOREIGN, pending: PENDING };

/** Токен = имя аккаунта: `Authorization: Bearer author`. */
const byToken: Record<string, Actor> = {
  author: AUTHOR,
  recipient: RECIPIENT,
  foreign: FOREIGN,
  pending: PENDING,
};
const byId: Record<string, Actor> = Object.fromEntries(
  Object.values(byToken).map((a) => [a.id, a]),
);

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
    normalizeRole: vi.fn((login: string) => byId[String(login)]?.role ?? 'operator'),
  };
});

vi.mock('../auth/permissions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/permissions.js')>();
  return {
    ...actual,
    hasPermission: vi.fn(async (userId: string, code: string) => {
      const actor = byId[String(userId)];
      return !!actor && actor.perms.includes(code);
    }),
  };
});

// Журнал отказов доступа — в тест не пишем (иначе пошёл бы в БД критических событий).
vi.mock('../services/authzDenialLog.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/authzDenialLog.js')>();
  return { ...actual, recordRestAuthzDenial: vi.fn(), recordLedgerAuthzDenial: vi.fn() };
});

/**
 * База — подмена: маленький интерпретатор where-условий drizzle над in-memory таблицей
 * `print_documents`. Условия сервиса используют `eq`, `isNull` и `and` — их форма
 * разобрана один раз (queryChunks: колонка → « = » → параметр / « is null»).
 */
vi.mock('../database/db.js', async () => {
  const { getTableColumns } = await import('drizzle-orm');
  const { printDocuments } = await import('../database/schema.js');

  /** Имя колонки в БД (snake) → имя поля строки (camel), как их отдаёт drizzle. */
  const keyByColumn = new Map<string, string>();
  for (const [key, column] of Object.entries(getTableColumns(printDocuments))) {
    keyByColumn.set(String((column as { name: string }).name), key);
  }

  type Atom = { column: string; op: 'eq' | 'isnull'; value?: unknown };

  function isColumn(chunk: unknown): chunk is { name: string } {
    return !!chunk && typeof chunk === 'object' && 'name' in chunk && !('value' in chunk);
  }
  function isText(chunk: unknown): chunk is { value: string[] } {
    return (
      !!chunk &&
      typeof chunk === 'object' &&
      'value' in chunk &&
      Array.isArray((chunk as { value: unknown }).value)
    );
  }
  function isParam(chunk: unknown): chunk is { value: unknown } {
    return (
      !!chunk &&
      typeof chunk === 'object' &&
      'value' in chunk &&
      !Array.isArray((chunk as { value: unknown }).value)
    );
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
            if (isParam(next)) {
              out.push({ column, op: 'eq', value: next.value });
              column = null;
            }
          }
          continue;
        }
        if (isParam(chunk)) continue;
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
      return row[key] === atom.value;
    });
  }

  function rowsOf(table: unknown): Array<Record<string, unknown>> {
    return table === printDocuments ? h.rows : [];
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

  const db = {
    select: () => makeChain(printDocuments),
    insert: (table: unknown) => ({
      values: async (values: Record<string, unknown>) => {
        if (table === printDocuments) {
          h.rows.push({ ...values });
          h.inserted.push(values);
        }
      },
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => ({
        where: async (sql: unknown) => {
          if (table !== printDocuments) return;
          h.updated.push({ patch });
          for (const row of h.rows) {
            if (matches(row, sql)) Object.assign(row, patch);
          }
        },
      }),
    }),
  };

  return { db, pool: {} };
});

const { printFormsRouter } = await import('./printForms.js');

function app() {
  const a = express();
  a.use(express.json());
  a.use('/print-forms', printFormsRouter);
  return a;
}

function doc(over: Record<string, unknown> = {}) {
  return {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    entityKey: 'document_service_note',
    formKey: 'document_service_note',
    templateId: null,
    title: 'Служебная записка',
    valuesJson: '{}',
    layoutJson: '{}',
    status: 'draft',
    authorId: AUTHOR.id,
    authorUsername: AUTHOR.login,
    recipientId: RECIPIENT.id,
    recipientUsername: RECIPIENT.login,
    note: '',
    decisionNote: '',
    decidedAt: null,
    decidedBy: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    deletedAt: null,
    ...over,
  };
}

beforeEach(() => {
  h.rows = [];
  h.inserted = [];
  h.updated = [];
});

describe('печатные формы: документы — серверный гейт (F-A11)', () => {
  it('аккаунт без print_forms.edit (роль pending, права {}) не создаёт документ', async () => {
    const res = await request(app())
      .post('/print-forms/documents')
      .set('Authorization', 'Bearer pending')
      .send({ entityKey: 'document_service_note', title: 'Взлом', recipientUsername: RECIPIENT.login });

    expect(res.status).toBe(403);
    expect(res.body?.ok).toBe(false);
    expect(h.inserted).toHaveLength(0);
  });

  it('аккаунт с print_forms.edit создаёт документ — как раньше', async () => {
    const res = await request(app())
      .post('/print-forms/documents')
      .set('Authorization', 'Bearer author')
      .send({
        entityKey: 'document_service_note',
        title: 'Служебная записка',
        valuesJson: '{}',
        recipientUsername: RECIPIENT.login,
      });

    expect(res.status).toBe(200);
    expect(res.body?.ok).toBe(true);
    expect(typeof res.body?.id).toBe('string');
    expect(h.inserted).toHaveLength(1);
    expect(h.inserted[0]?.authorId).toBe(AUTHOR.id);
  });

  it('аккаунт без права не отправляет документ', async () => {
    h.rows = [doc()];

    const res = await request(app())
      .post(`/print-forms/documents/${doc().id}/send`)
      .set('Authorization', 'Bearer pending')
      .send({ recipientUsername: RECIPIENT.login });

    expect(res.status).toBe(403);
    expect(res.body?.ok).toBe(false);
    expect(h.rows[0]?.status).toBe('draft');
  });

  it('чужой аккаунт С правом не отправляет чужой документ (актор доходит до сервиса)', async () => {
    h.rows = [doc()];

    const res = await request(app())
      .post(`/print-forms/documents/${doc().id}/send`)
      .set('Authorization', 'Bearer foreign')
      .send({ recipientUsername: RECIPIENT.login });

    expect(res.status).not.toBe(200);
    expect(res.body?.ok).toBe(false);
    // Отказ от автора, а не «документ не найден»: сервис видел строку и сверил автора.
    expect(String(res.body?.error ?? '')).toContain('автор');
    expect(h.rows[0]?.status).toBe('draft');
  });

  it('автор с правом отправляет свой документ — как раньше', async () => {
    h.rows = [doc()];

    const res = await request(app())
      .post(`/print-forms/documents/${doc().id}/send`)
      .set('Authorization', 'Bearer author')
      .send({ recipientUsername: RECIPIENT.login });

    expect(res.status).toBe(200);
    expect(res.body?.ok).toBe(true);
    expect(h.rows[0]?.status).toBe('sent');
    expect(h.rows[0]?.recipientUsername).toBe(RECIPIENT.login);
  });

  it('получатель по-прежнему принимает и отклоняет документ', async () => {
    h.rows = [doc({ status: 'sent' })];

    const accepted = await request(app())
      .post(`/print-forms/documents/${doc().id}/decide`)
      .set('Authorization', 'Bearer recipient')
      .send({ decision: 'accepted' });
    expect(accepted.status).toBe(200);
    expect(accepted.body?.ok).toBe(true);
    expect(h.rows[0]?.status).toBe('accepted');

    h.rows = [doc({ status: 'sent' })];
    const rejected = await request(app())
      .post(`/print-forms/documents/${doc().id}/decide`)
      .set('Authorization', 'Bearer recipient')
      .send({ decision: 'rejected' });
    expect(rejected.status).toBe(200);
    expect(h.rows[0]?.status).toBe('rejected');
  });

  it('принимает документ только получатель — чужой получает отказ', async () => {
    h.rows = [doc({ status: 'sent' })];

    const res = await request(app())
      .post(`/print-forms/documents/${doc().id}/decide`)
      .set('Authorization', 'Bearer foreign')
      .send({ decision: 'accepted' });

    expect(res.status).not.toBe(200);
    expect(res.body?.ok).toBe(false);
    expect(h.rows[0]?.status).toBe('sent');
  });

  it('автор по-прежнему удаляет свой документ, чужой — нет', async () => {
    h.rows = [doc()];

    const own = await request(app())
      .delete(`/print-forms/documents/${doc().id}`)
      .set('Authorization', 'Bearer author');
    expect(own.status).toBe(200);
    expect(own.body?.ok).toBe(true);

    h.rows = [doc()];
    const foreign = await request(app())
      .delete(`/print-forms/documents/${doc().id}`)
      .set('Authorization', 'Bearer foreign');
    expect(foreign.status).not.toBe(200);
    expect(foreign.body?.ok).toBe(false);
  });

  it('приём и удаление остаются по владению: без права роли — тоже можно (дверь не сужена)', async () => {
    // Приём и удаление решает ВЛАДЕЛЕЦ документа (получатель / автор), а не право роли:
    // получателем может быть сотрудник, которому право на печатные формы ещё не выдали.
    // Промт КАРМАНА #414, п.4: «приём и удаление не должны сломаться».
    h.rows = [doc({ status: 'sent', recipientUsername: PENDING.login, recipientId: PENDING.id })];

    const accepted = await request(app())
      .post(`/print-forms/documents/${doc().id}/decide`)
      .set('Authorization', 'Bearer pending')
      .send({ decision: 'accepted' });
    expect(accepted.status).toBe(200);
    expect(h.rows[0]?.status).toBe('accepted');

    h.rows = [doc({ authorId: PENDING.id, authorUsername: PENDING.login })];
    const removed = await request(app())
      .delete(`/print-forms/documents/${doc().id}`)
      .set('Authorization', 'Bearer pending');
    expect(removed.status).toBe(200);
  });

  it('списки отдают только своё: чужие документы не видны', async () => {
    h.rows = [
      doc({ id: 'a1', status: 'sent', recipientUsername: RECIPIENT.login, authorId: AUTHOR.id }),
      doc({ id: 'a2', status: 'draft', authorId: AUTHOR.id, recipientUsername: null }),
      doc({
        id: 'a3',
        status: 'sent',
        recipientUsername: FOREIGN.login,
        authorId: FOREIGN.id,
        authorUsername: FOREIGN.login,
      }),
    ];

    const inbox = await request(app())
      .get('/print-forms/documents?scope=inbox')
      .set('Authorization', 'Bearer recipient');
    expect(inbox.status).toBe(200);
    expect((inbox.body?.rows ?? []).map((r: { id: string }) => r.id)).toEqual(['a1']);

    const drafts = await request(app())
      .get('/print-forms/documents?scope=drafts')
      .set('Authorization', 'Bearer author');
    expect(drafts.status).toBe(200);
    expect((drafts.body?.rows ?? []).map((r: { id: string }) => r.id)).toEqual(['a2']);

    const sent = await request(app())
      .get('/print-forms/documents?scope=sent')
      .set('Authorization', 'Bearer author');
    expect(sent.status).toBe(200);
    expect((sent.body?.rows ?? []).map((r: { id: string }) => r.id)).toEqual(['a1']);
  });

  it('счётчик входящих считает только свои документы', async () => {
    h.rows = [
      doc({ id: 'a1', status: 'sent', recipientUsername: RECIPIENT.login }),
      doc({
        id: 'a3',
        status: 'sent',
        recipientUsername: FOREIGN.login,
        authorId: FOREIGN.id,
        authorUsername: FOREIGN.login,
      }),
    ];

    const mine = await request(app())
      .get('/print-forms/documents/incoming-count')
      .set('Authorization', 'Bearer recipient');
    expect(mine.status).toBe(200);
    expect(mine.body?.count).toBe(1);

    const foreign = await request(app())
      .get('/print-forms/documents/incoming-count')
      .set('Authorization', 'Bearer foreign');
    expect(foreign.status).toBe(200);
    expect(foreign.body?.count).toBe(1);
  });

  it('чтение раздела закрыто без print_forms.view (как в клиенте: раздел не показан)', async () => {
    const list = await request(app())
      .get('/print-forms/documents?scope=inbox')
      .set('Authorization', 'Bearer pending');
    expect(list.status).toBe(403);
    expect(list.body?.ok).toBe(false);

    const count = await request(app())
      .get('/print-forms/documents/incoming-count')
      .set('Authorization', 'Bearer pending');
    expect(count.status).toBe(403);
    expect(count.body?.ok).toBe(false);

    // С правом — те же строки, что и раньше.
    const allowed = await request(app())
      .get('/print-forms/documents?scope=inbox')
      .set('Authorization', 'Bearer recipient');
    expect(allowed.status).toBe(200);
  });

  it('набор маршрутов раздела не изменился — функция не снимается', async () => {
    const routes: string[] = [];
    for (const layer of printFormsRouter.stack) {
      const route = (layer as { route?: { path?: string; methods?: Record<string, boolean> } }).route;
      if (!route?.path) continue;
      for (const method of Object.keys(route.methods ?? {})) {
        routes.push(`${method.toUpperCase()} ${route.path}`);
      }
    }
    expect(routes.sort()).toEqual(
      [
        'DELETE /documents/:id',
        'DELETE /templates/:id',
        'GET /documents',
        'GET /documents/incoming-count',
        'GET /templates',
        'POST /documents',
        'POST /documents/:id/decide',
        'POST /documents/:id/send',
        'PUT /templates',
      ].sort(),
    );
  });
});
