import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

/**
 * Конструктор отчётов: честные фильтры и безопасные LIKE-маски.
 *
 * Два дефекта, которые здесь закрыты:
 *
 * 1. **LIKE-маски из ввода оператора.** Метасимволы `%`, `_` и `\` в значении
 *    условия трактовались как маски: «50%» находил всё, что содержит «50», а
 *    «AB_C» — «ABC». Теперь значение экранируется, а в шаблоне стоит `ESCAPE`.
 *
 * 2. **Невыполнимое условие ронялось по-тихому.** Отчёт строился БЕЗ такого
 *    условия и выглядел отфильтрованным, хотя фильтр не действовал: в отчёт
 *    попадали все строки вместо отобранных. Теперь условие называется, а отчёт
 *    не строится (400 с причиной).
 *
 * Плюс: предпросмотр и выгрузка собирают таблицы ОДНИМ кодом — раньше это были
 * две копии одного и того же цикла.
 */

import {
  escapeLikePattern,
  likeContainsPattern,
  likeEndsWithPattern,
  likeStartsWithPattern,
} from '../database/likePattern.js';

const { hasPermission, allPerms } = vi.hoisted(() => ({
  hasPermission: vi.fn(),
  allPerms: new Proxy({} as Record<string, boolean>, {
    get: (_target, prop) => (typeof prop === 'string' && prop !== 'then' ? true : undefined),
  }),
}));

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
    getEffectivePermissionsForUser: vi.fn(async () => allPerms),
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

const { reportsRouter, findTable, buildReportFilter } = await import('./reports.js');
const { requireAuth, requirePermission } = await import('../auth/middleware.js');
const { PermissionCode } = await import('@matricarmz/shared');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/reports', requireAuth, requirePermission(PermissionCode.ReportsView), reportsRouter);
  return app;
}

/** Текст SQL-условия — чтобы проверить, что в нём экранированный шаблон и `ESCAPE`. */
function sqlText(sqlObj: unknown): string {
  const chunks = (sqlObj as { queryChunks?: unknown[] } | null)?.queryChunks;
  if (!Array.isArray(chunks)) return '';
  return chunks
    .map((chunk) => {
      // Параметр шаблона кладётся в чанки как есть (строкой), текст — в StringChunk.
      if (typeof chunk === 'string') return chunk;
      const value = (chunk as { value?: unknown }).value;
      if (Array.isArray(value)) return value.join('');
      if (typeof value === 'string') return value;
      return '';
    })
    .join('');
}

const operationsTable = findTable('operations');
if (!operationsTable) throw new Error('в каталоге конструктора отчётов нет таблицы operations');

describe('отчёты: LIKE-шаблоны из ввода оператора экранируются', () => {
  it('метасимволы `%` и `_` не остаются масками', () => {
    expect(escapeLikePattern('50%')).toBe('50\\%');
    expect(escapeLikePattern('AB_C')).toBe('AB\\_C');
  });

  it('escape-символ экранируется первым — иначе он снова стал бы escape-символом', () => {
    expect(escapeLikePattern('\\%')).toBe('\\\\\\%');
    expect(escapeLikePattern('a\\b')).toBe('a\\\\b');
  });

  it('шаблоны «содержит / начинается / заканчивается» строятся вокруг экранированного значения', () => {
    expect(likeContainsPattern('50%')).toBe('%50\\%%');
    expect(likeStartsWithPattern('a_b')).toBe('a\\_b%');
    expect(likeEndsWithPattern('a_b')).toBe('%a\\_b');
  });

  it('в SQL-условии стоит ESCAPE и экранированный шаблон', () => {
    const { where, problems } = buildReportFilter(operationsTable, {
      kind: 'group',
      op: 'and',
      items: [{ kind: 'condition', column: 'note', operator: 'contains', value: '50%' }],
    });
    expect(problems).toHaveLength(0);
    const text = sqlText(where);
    // Ровно такой SQL уходит в Postgres: значение экранировано, escape-символ назван.
    expect(text).toBe("::text ILIKE %50\\%% ESCAPE '\\'");
  });
});

describe('отчёты: невыполнимое условие называется, а не роняется молча', () => {
  it('неизвестная колонка — условие названо, отчёт не строится', () => {
    const { where, problems } = buildReportFilter(operationsTable, {
      kind: 'group',
      op: 'and',
      items: [{ kind: 'condition', column: 'нетТакойКолонки', operator: 'eq', value: 'x' }],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]?.reason).toContain('нетТакойКолонки');
    expect(where).toBeNull();
  });

  it('«между» с одной границей — условие названо', () => {
    const { problems } = buildReportFilter(operationsTable, {
      kind: 'group',
      op: 'and',
      items: [{ kind: 'condition', column: 'note', operator: 'between', value: '10' }],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]?.reason).toContain('две границы');
  });

  it('«из списка» без значений — условие названо', () => {
    const { problems } = buildReportFilter(operationsTable, {
      kind: 'group',
      op: 'and',
      items: [{ kind: 'condition', column: 'note', operator: 'in', value: [] }],
    });
    expect(problems).toHaveLength(1);
  });

  it('выполнимое условие проблем не создаёт', () => {
    const { where, problems } = buildReportFilter(operationsTable, {
      kind: 'group',
      op: 'and',
      items: [{ kind: 'condition', column: 'note', operator: 'eq', value: 'x' }],
    });
    expect(problems).toHaveLength(0);
    expect(where).not.toBeNull();
  });
});

describe('отчёты: маршрут отвечает отказом и называет причину', () => {
  it('предпросмотр с невыполнимым условием — 400 с текстом причины', async () => {
    hasPermission.mockImplementation(async () => true);
    const res = await request(makeApp())
      .post('/reports/builder/preview')
      .set('Authorization', 'Bearer test-token')
      .send({
        tables: [
          {
            name: 'operations',
            filters: {
              kind: 'group',
              op: 'and',
              items: [{ kind: 'condition', column: 'нетТакойКолонки', operator: 'eq', value: 'x' }],
            },
          },
        ],
      });
    expect(res.status).toBe(400);
    expect(String(res.body?.error ?? '')).toContain('Отчёт не построен');
  });

  it('выгрузка с невыполнимым условием — 400 с тем же текстом', async () => {
    hasPermission.mockImplementation(async () => true);
    const res = await request(makeApp())
      .post('/reports/builder/export')
      .set('Authorization', 'Bearer test-token')
      .send({
        format: 'xlsx',
        tables: [
          {
            name: 'operations',
            filters: {
              kind: 'group',
              op: 'and',
              items: [{ kind: 'condition', column: 'нетТакойКолонки', operator: 'eq', value: 'x' }],
            },
          },
        ],
      });
    expect(res.status).toBe(400);
    expect(String(res.body?.error ?? '')).toContain('Отчёт не построен');
  });

  it('предпросмотр и выгрузка отдают ОДНИ И ТЕ ЖЕ таблицы — код выборки один', async () => {
    hasPermission.mockImplementation(async () => true);
    const app = makeApp();
    const body = { tables: [{ name: 'operations' }] };
    const preview = await request(app)
      .post('/reports/builder/preview')
      .set('Authorization', 'Bearer test-token')
      .send(body);
    const exported = await request(app)
      .post('/reports/builder/export')
      .set('Authorization', 'Bearer test-token')
      .send({ ...body, format: 'html' });
    expect(preview.status).toBe(200);
    expect(exported.status).toBe(200);
    const previewTables = (preview.body?.tables ?? []) as Array<{
      name: string;
      label: string;
      columns: Array<{ label: string }>;
    }>;
    expect(previewTables.map((t) => t.name)).toEqual(['operations']);
    // Выгрузка отдаёт файл — в нём те же таблицы, что показал предпросмотр.
    const html = Buffer.from(String(exported.body?.contentBase64 ?? ''), 'base64').toString('utf8');
    for (const t of previewTables) {
      expect(html).toContain(String(t.label));
      for (const c of t.columns) expect(html).toContain(String(c.label));
    }
  });
});
