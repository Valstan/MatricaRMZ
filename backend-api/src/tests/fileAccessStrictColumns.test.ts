import { describe, expect, it, vi } from 'vitest';

/**
 * B6.2-0 — доступ к файлу по строгим колонкам, которых нет в EAV.
 *
 * Ветки 8/9 `computeFileAccess`: вложения сотрудника (`employees.attachments_json`,
 * B6.1a) и фото строк акта инвентаризации (`erp_engine_inventory_lines.photos_json`).
 * Пока EAV-строка жива, доступ даёт ветка 4; когда её нет, файл, привязанный только к
 * строгой колонке, читал лишь автор/админ. Таблицы может не быть (сервер отстаёт от
 * миграций) — тогда проверка доступа не должна падать целиком.
 */

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  rows: new Map<unknown, Row[] | Error>(),
  perms: {} as Record<string, boolean>,
}));

function chainFor(value: Row[] | Error) {
  const run = () => (value instanceof Error ? Promise.reject(value) : Promise.resolve(value));
  const chain: Record<string, unknown> = {};
  chain.where = () => chain;
  chain.limit = () => chain;
  chain.orderBy = () => chain;
  chain.innerJoin = () => chain;
  chain.then = (resolve: (v: Row[]) => unknown, reject: (e: unknown) => unknown) => run().then(resolve, reject);
  chain.catch = (fn: (e: unknown) => unknown) => run().catch(fn);
  return chain;
}

vi.mock('../database/db.js', () => ({
  db: {
    select: () => ({
      from: (table: unknown) => chainFor(state.rows.get(table) ?? []),
    }),
  },
}));

vi.mock('../auth/permissions.js', async () => {
  const shared = await vi.importActual<typeof import('@matricarmz/shared')>('@matricarmz/shared');
  return {
    PermissionCode: shared.PermissionCode,
    getEffectivePermissionsForUser: async () => state.perms,
  };
});

import { PermissionCode } from '@matricarmz/shared';

import { employees, erpEngineInventoryLines } from '../database/schema.js';
import { canAccessFile } from '../services/fileAccessService.js';

const ID = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-8888-7777-6666-555555555555';
const ACTOR = { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', role: 'user' };
const FILE = { id: ID, createdByUserId: 'someone-else' };

function reset(perms: Record<string, boolean>): void {
  state.rows = new Map();
  state.perms = perms;
}

describe('fileAccessService — строгие колонки вложений (B6.2-0)', () => {
  it('даёт доступ по employees.attachments_json при праве EmployeesView', async () => {
    reset({ [PermissionCode.EmployeesView]: true });
    state.rows.set(employees, [{ attachments: JSON.stringify([{ id: ID, name: 'passport.pdf' }]) }]);

    expect(await canAccessFile(ACTOR, FILE)).toBe(true);
  });

  it('не даёт доступ без права EmployeesView', async () => {
    reset({ [PermissionCode.EnginesView]: true });
    state.rows.set(employees, [{ attachments: JSON.stringify([{ id: ID, name: 'passport.pdf' }]) }]);

    expect(await canAccessFile({ ...ACTOR, id: 'actor-2' }, FILE)).toBe(false);
  });

  it('не срабатывает на подстроку id (без ложной выдачи)', async () => {
    reset({ [PermissionCode.EmployeesView]: true });
    state.rows.set(employees, [{ attachments: JSON.stringify([{ id: `${ID}-thumb` }]) }]);

    expect(await canAccessFile({ ...ACTOR, id: 'actor-3' }, FILE)).toBe(false);
  });

  it('даёт доступ по erp_engine_inventory_lines.photos_json при праве EnginesView', async () => {
    reset({ [PermissionCode.EnginesView]: true });
    state.rows.set(erpEngineInventoryLines, [{ photos: JSON.stringify([{ id: OTHER, name: 'a.png' }, { id: ID }]) }]);

    expect(await canAccessFile({ ...ACTOR, id: 'actor-4' }, { id: OTHER, createdByUserId: 'someone-else' })).toBe(true);
  });

  it('отсутствующие строгие таблицы не роняют проверку доступа', async () => {
    reset({ [PermissionCode.EmployeesView]: true, [PermissionCode.EnginesView]: true });
    state.rows.set(employees, new Error('relation "employees" does not exist'));
    state.rows.set(erpEngineInventoryLines, new Error('relation "erp_engine_inventory_lines" does not exist'));

    await expect(canAccessFile({ ...ACTOR, id: 'actor-5' }, FILE)).resolves.toBe(false);
  });
});
