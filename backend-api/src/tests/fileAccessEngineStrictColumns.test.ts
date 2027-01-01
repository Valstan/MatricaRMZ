import { describe, expect, it, vi } from 'vitest';

/**
 * B6.2-1b — доступ к файлу по строгим колонкам вложений двигателя.
 *
 * Ветка 10 `computeFileAccess`: вложения карточки двигателя в строгой реплике
 * (`erp_engine_cards.attachments_json`, `passport_attachments_json`,
 * `reclamation_attachments_json` — миграция 0179). Пока вложения пишутся в EAV, доступ
 * даёт и ветка 4; строгая ветка нужна для файлов, чей EAV-след снят, и станет основной,
 * когда запись перейдёт на дверь карточки.
 *
 * Право — `engines.view` (как у инвентаризационных фото): видеть вложения двигателя
 * право есть у того, кто видит сам двигатель.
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

import { erpEngineCards } from '../database/schema.js';
import { canAccessFile } from '../services/fileAccessService.js';

const ID = '11111111-2222-3333-4444-555555555555';
const ACTOR = { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', role: 'user' };
const FILE = { id: ID, createdByUserId: 'someone-else' };

function reset(perms: Record<string, boolean>): void {
  state.rows = new Map();
  state.perms = perms;
}

describe('fileAccessService — вложения двигателя в строгой карточке (B6.2-1b)', () => {
  it('даёт доступ по attachments_json при праве EnginesView', async () => {
    reset({ [PermissionCode.EnginesView]: true });
    state.rows.set(erpEngineCards, [{ attachments: JSON.stringify([{ id: ID, name: 'scan.jpg' }]) }]);

    expect(await canAccessFile(ACTOR, FILE)).toBe(true);
  });

  it('даёт доступ по вложениям паспорта', async () => {
    reset({ [PermissionCode.EnginesView]: true });
    state.rows.set(erpEngineCards, [{ passport: JSON.stringify([{ id: ID, name: 'passport.jpg' }]) }]);

    expect(await canAccessFile({ ...ACTOR, id: 'actor-2' }, FILE)).toBe(true);
  });

  it('даёт доступ по вложениям рекламации', async () => {
    reset({ [PermissionCode.EnginesView]: true });
    state.rows.set(erpEngineCards, [{ reclamation: JSON.stringify([{ id: ID, name: 'act.jpg' }]) }]);

    expect(await canAccessFile({ ...ACTOR, id: 'actor-3' }, FILE)).toBe(true);
  });

  it('не даёт доступ без права EnginesView', async () => {
    reset({ [PermissionCode.EmployeesView]: true });
    state.rows.set(erpEngineCards, [{ attachments: JSON.stringify([{ id: ID, name: 'scan.jpg' }]) }]);

    expect(await canAccessFile({ ...ACTOR, id: 'actor-4' }, FILE)).toBe(false);
  });

  it('не срабатывает на подстроку id (без ложной выдачи)', async () => {
    reset({ [PermissionCode.EnginesView]: true });
    state.rows.set(erpEngineCards, [{ attachments: JSON.stringify([{ id: `${ID}-thumb` }]) }]);

    expect(await canAccessFile({ ...ACTOR, id: 'actor-5' }, FILE)).toBe(false);
  });

  it('отсутствующая строгая карточка не роняет проверку доступа', async () => {
    reset({ [PermissionCode.EnginesView]: true });
    state.rows.set(erpEngineCards, new Error('column "attachments_json" does not exist'));

    await expect(canAccessFile({ ...ACTOR, id: 'actor-6' }, FILE)).resolves.toBe(false);
  });
});
