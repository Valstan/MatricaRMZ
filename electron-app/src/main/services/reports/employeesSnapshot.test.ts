import { describe, expect, it } from 'vitest';

import { attributeDefs, attributeValues, directoryDepartments, employees, entities, entityTypes, erpEngineNumbers, users } from '../../database/schema.js';
import { loadSnapshot } from './context.js';

type Row = Record<string, unknown>;

function stubDb() {
  const byTable = new Map<unknown, Row[]>([
    [entityTypes, [{ id: 't-emp', code: 'employee' }, { id: 't-eng', code: 'engine' }]],
    [entities, [{ id: 'e1', typeId: 't-emp' }, { id: 'g1', typeId: 't-eng' }]],
    [attributeDefs, [{ id: 'd-full', code: 'full_name' }]],
    [attributeValues, [{ entityId: 'e1', attributeDefId: 'd-full', valueJson: JSON.stringify('Старое ФИО') }]],
    [erpEngineNumbers, []],
    [directoryDepartments, []],
    [employees, [{ id: 'e1', fullName: 'Новое ФИО', role: 'Слесарь', deletedAt: null, createdAt: 1, updatedAt: 2 }]],
    [users, [{ id: 'e1', login: 'ivanov' }]],
  ]);
  return {
    select() {
      return {
        from(table: unknown) {
          const rows = byTable.get(table) ?? [];
          const chain: any = new Proxy({}, {
            get(_target, prop) {
              if (prop === 'then') return (resolve: (v: Row[]) => unknown) => resolve(rows);
              return () => chain;
            },
          });
          return chain;
        },
      };
    },
  } as any;
}

describe('loadSnapshot — строгие сотрудники', () => {
  it('заменяет EAV-сотрудников строгой employees и подмешивает login из users', async () => {
    const snapshot = await loadSnapshot(stubDb());
    const attrs = snapshot.attrsByEntity.get('e1') ?? {};
    expect(attrs.full_name).toBe('Новое ФИО');
    expect(attrs.role).toBe('Слесарь');
    expect(attrs.login).toBe('ivanov');
    expect(snapshot.entitiesById.get('e1')?.typeId).toBe('t-emp');
    expect(snapshot.entitiesById.get('g1')?.typeId).toBe('t-eng');
  });
});
