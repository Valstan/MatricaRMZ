import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PermissionCode, operatorRolePermissions } from '@matricarmz/shared';

// Table-aware in-memory db mock: queue rows per table; select().from(t).where(...) drains it.
const state = vi.hoisted(() => ({ selectByTable: new Map<unknown, any[][]>() }));

vi.mock('../../database/db.js', () => {
  const db = {
    select: vi.fn(() => {
      let currentTable: unknown;
      const chain: any = {
        from: vi.fn((table: unknown) => {
          currentTable = table;
          return chain;
        }),
        innerJoin: vi.fn(() => chain),
        where: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        then: (resolve: (v: any[]) => any, reject?: (e: any) => any) => {
          const queue = state.selectByTable.get(currentTable);
          const result = queue && queue.length > 0 ? queue.shift()! : [];
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return chain;
    }),
  };
  return { db };
});

// Engineer effective perms (real preset). actorId === 'emp-self'.
vi.mock('../../auth/permissions.js', () => ({
  getEffectivePermissionsForUser: vi.fn(async () => operatorRolePermissions('engineer')!),
}));

// Advisory engine reservations: the guard's own db reads are covered by its own
// tests; here we drive the gate directly.
const reservationState = vi.hoisted(() => ({ live: new Map<string, unknown>() }));
vi.mock('../engineReservationGuard.js', () => ({
  getLiveEngineReservations: vi.fn(async (ids: string[]) => {
    const out = new Map<string, unknown>();
    for (const id of ids) {
      const r = reservationState.live.get(id);
      if (r) out.set(id, r);
    }
    return out;
  }),
  invalidateEngineReservationCache: vi.fn(),
  readEngineReservations: vi.fn(async () => new Map()),
}));

const { attributeDefs, attributeValues, entities, entityTypes, users } = await import('../../database/schema.js');
const { partitionLedgerInputsByAuthz } = await import('./ledgerAuthzGuard.js');
const { getEffectivePermissionsForUser } = await import('../../auth/permissions.js');

function seedTypes() {
  state.selectByTable.set(entityTypes, [
    [
      { id: 't-engine', code: 'engine' },
      { id: 't-contract', code: 'contract' },
      { id: 't-customer', code: 'customer' },
      { id: 't-employee', code: 'employee' },
      { id: 't-ui-screen', code: 'ui_screen' },
    ],
  ]);
}
function seedEntities(rows: Array<{ id: string; entityTypeId: string }>) {
  state.selectByTable.set(entities, [rows]);
}
function seedDefs(rows: Array<{ id: string; code: string }>) {
  state.selectByTable.set(attributeDefs, [rows]);
}

const ENGINEER = { id: 'emp-self', username: 'eng', role: 'engineer' };

beforeEach(() => {
  state.selectByTable.clear();
  reservationState.live.clear();
  delete process.env.MATRICA_ENGINE_RESERVATION_GATE;
});

describe('partitionLedgerInputsByAuthz', () => {
  it('C5: EAV-запись ядра договора/контрагента отклоняется, вложения и чужие типы проходят', async () => {
    seedTypes();
    seedEntities([
      { id: 'ct-1', entityTypeId: 't-contract' },
      { id: 'cu-1', entityTypeId: 't-customer' },
      { id: 'eng-1', entityTypeId: 't-engine' },
    ]);
    seedDefs([
      { id: 'd-contract-number', code: 'number' },
      { id: 'd-contract-has-files', code: 'has_files' },
      { id: 'd-contract-payments', code: 'contract_payments' },
      { id: 'd-customer-name', code: 'name' },
      { id: 'd-engine-number', code: 'attachments' },
    ]);
    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'ct-1', attribute_def_id: 'd-contract-number' }, row_id: 'a1' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a2', entity_id: 'ct-1', attribute_def_id: 'd-contract-has-files' }, row_id: 'a2' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a3', entity_id: 'cu-1', attribute_def_id: 'd-customer-name' }, row_id: 'a3' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a4', entity_id: 'eng-1', attribute_def_id: 'd-engine-number' }, row_id: 'a4' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a5', entity_id: 'ct-1', attribute_def_id: 'd-contract-payments' }, row_id: 'a5' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, {
      id: 'adm',
      username: 'adm',
      role: 'admin',
    });
    expect(denied.map((d) => d.row_id).sort()).toEqual(['a1', 'a3', 'a5']);
    expect(denied.find((d) => d.row_id === 'a1')?.reason).toBe('forbidden:frozen_eav_attr:contract.number');
    expect(denied.find((d) => d.row_id === 'a3')?.reason).toBe('forbidden:frozen_eav_attr:customer.name');
    expect(denied.find((d) => d.row_id === 'a5')?.reason).toBe(
      'forbidden:frozen_eav_attr:contract.contract_payments',
    );
    expect(allowed.map((i) => i.row_id).sort()).toEqual(['a2', 'a4']);
  });

  it('engineer: own area allowed, contract denied, own employee allowed, other employee denied', async () => {
    seedTypes();
    seedEntities([
      { id: 'emp-self', entityTypeId: 't-employee' },
      { id: 'emp-other', entityTypeId: 't-employee' },
    ]);

    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'e1', type_id: 't-engine' }, row_id: 'e1' },
      { type: 'upsert' as const, table: 'entities', row: { id: 'c1', type_id: 't-contract' }, row_id: 'c1' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-self' }, row_id: 'a1' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a2', entity_id: 'emp-other' }, row_id: 'a2' },
    ];

    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(allowed.map((i) => i.row_id).sort()).toEqual(['a1', 'e1']);
    expect(denied.map((d) => d.row_id).sort()).toEqual(['a2', 'c1']);
    expect(denied.find((d) => d.row_id === 'c1')?.reason).toBe('forbidden:contract');
    expect(denied.find((d) => d.row_id === 'a2')?.reason).toBe('forbidden:employee');
  });

  it('resolves a new entity created in the SAME batch (not yet in DB)', async () => {
    seedTypes();
    seedEntities([]); // emp-other not needed; the contract entity is created in-batch
    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'c2', type_id: 't-contract' }, row_id: 'c2' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a3', entity_id: 'c2' }, row_id: 'a3' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(0);
    expect(denied.map((d) => d.row_id).sort()).toEqual(['a3', 'c2']);
    expect(denied.every((d) => d.reason === 'forbidden:contract')).toBe(true);
  });

  it('non-operator roles are not operator-scoped (non-security writes allowed)', async () => {
    seedTypes();
    for (const role of ['user', 'admin', 'superadmin']) {
      const inputs = [
        { type: 'upsert' as const, table: 'entities', row: { id: 'c1', type_id: 't-contract' }, row_id: 'c1' },
      ];
      const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, { id: 'u', username: 'u', role });
      expect(allowed, role).toHaveLength(1);
      expect(denied, role).toHaveLength(0);
      state.selectByTable.clear();
      seedTypes();
    }
  });

  // Регистры склада считает сервер по проведённым документам. До 21.09 они стояли `open`:
  // клиент подписывал произвольное движение склада в неизменяемый журнал, а от записи в
  // PG спасало только отсутствие обработчика (brain #015, SYNC_TABLE_OWNERSHIP 'server').
  it('регистры склада режутся у ЛЮБОЙ роли, включая суперадмина (server-owned table)', async () => {
    seedTypes();
    for (const role of ['engineer', 'user', 'admin', 'superadmin']) {
      const inputs = [
        {
          type: 'upsert' as const,
          table: 'erp_reg_stock_movements',
          row: { id: 'm1', nomenclature_id: 'n1', movement_type: 'in', qty: 100, direction: 'in' },
          row_id: 'm1',
        },
        { type: 'upsert' as const, table: 'erp_reg_stock_balance', row: { id: 'b1', qty: 9999 }, row_id: 'b1' },
        { type: 'upsert' as const, table: 'entities', row: { id: 'e1', type_id: 't-engine' }, row_id: 'e1' },
      ];
      const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, { id: 'u', username: 'u', role });
      expect(allowed.map((a) => a.table), role).toEqual(['entities']);
      expect(denied.map((d) => d.reason).sort(), role).toEqual([
        'forbidden:server_managed_table:erp_reg_stock_balance',
        'forbidden:server_managed_table:erp_reg_stock_movements',
      ]);
      state.selectByTable.clear();
      seedTypes();
    }
  });

  // Строки этапов работ: поимённое право `work_sheets.edit` для ВСЕХ ролей, кроме
  // суперадмина. Без backstop'а мастер писал бы их по operations.edit, а admin / легаси
  // `user` — вообще мимо requirement'ов (владелец снял право у всех, 15.09.2026).
  describe('строки этапов работ — поимённое право для любой роли', () => {
    const sheetMeta = JSON.stringify({
      kind: 'repair_history',
      action: 'Ведомость: Обкатка',
      entryType: 'sheet',
      sheet: { typeId: 't1', typeCode: 'obkatka', typeName: 'Обкатка', fields: [] },
    });
    const manualMeta = JSON.stringify({ kind: 'repair_history', action: 'Снят с обкатки', entryType: 'manual' });
    const inputs = () => [
      { type: 'upsert' as const, table: 'operations', row: { id: 'op-sheet', operation_type: 'repair_history_entry', engine_entity_id: 'eng-1', meta_json: sheetMeta, updated_at: Date.now() }, row_id: 'op-sheet' },
      { type: 'upsert' as const, table: 'operations', row: { id: 'op-manual', operation_type: 'repair_history_entry', engine_entity_id: 'eng-1', meta_json: manualMeta, updated_at: Date.now() }, row_id: 'op-manual' },
    ];

    it('инженер с operations.edit без work_sheets.edit: этап работ режется, ручная запись проходит', async () => {
      seedTypes();
      const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs() as any, ENGINEER);
      expect(allowed.map((i) => i.row_id)).toEqual(['op-manual']);
      expect(denied.map((d) => d.row_id)).toEqual(['op-sheet']);
      expect(denied[0]?.reason).toBe('forbidden:work_sheet_row');
    });

    it('admin и легаси user без права — тоже режутся: обход requirement\'ов сюда не доходит', async () => {
      for (const role of ['admin', 'user']) {
        seedTypes();
        vi.mocked(getEffectivePermissionsForUser).mockResolvedValueOnce({ [PermissionCode.OperationsEdit]: true });
        const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs() as any, { id: 'u', username: 'u', role });
        expect(allowed.map((i) => i.row_id), role).toEqual(['op-manual']);
        expect(denied.map((d) => d.reason), role).toEqual(['forbidden:work_sheet_row']);
        state.selectByTable.clear();
      }
    });

    it('держатель права (любой роли) и суперадмин проходят', async () => {
      seedTypes();
      vi.mocked(getEffectivePermissionsForUser).mockResolvedValueOnce({
        ...operatorRolePermissions('engineer')!,
        [PermissionCode.WorkSheetsEdit]: true,
      });
      const engineer = await partitionLedgerInputsByAuthz(inputs() as any, ENGINEER);
      expect(engineer.denied).toHaveLength(0);
      expect(engineer.allowed.map((i) => i.row_id)).toEqual(['op-sheet', 'op-manual']);

      state.selectByTable.clear();
      seedTypes();
      const admin = await partitionLedgerInputsByAuthz(inputs() as any, { id: 'root', username: 'root', role: 'superadmin' });
      expect(admin.denied).toHaveLength(0);
      expect(admin.allowed).toHaveLength(2);
    });
  });

  // Строки единого списка этапов (шаг 8/4): дизъюнкция — ручные метки узкого
  // круга (`work_sheets.edit`, шлюз IPC) и авто-метки мастеров (`operations.edit`,
  // наряды/обкатка/акты идут как текущий пользователь). Конъюнкция роняла бы
  // чужую половину: у мастера без именного права вставали бы авто-метки, у
  // круга без мастерской роли — ручные.
  describe('строки этапов — work_sheets.edit ИЛИ operations.edit', () => {
    const stageMeta = JSON.stringify({
      kind: 'repair_history',
      action: 'Сборка',
      entryType: 'stage',
      stage: { code: 'sborka', name: 'Сборка' },
    });
    const stageInputs = () => [
      { type: 'upsert' as const, table: 'operations', row: { id: 'op-stage', operation_type: 'repair_history_entry', engine_entity_id: 'eng-1', meta_json: stageMeta, updated_at: Date.now() }, row_id: 'op-stage' },
    ];

    it('инженер с operations.edit без work_sheets.edit: авто-метка проходит', async () => {
      seedTypes();
      vi.mocked(getEffectivePermissionsForUser).mockResolvedValueOnce({ [PermissionCode.OperationsEdit]: true });
      const { allowed, denied } = await partitionLedgerInputsByAuthz(stageInputs() as any, ENGINEER);
      expect(allowed.map((i) => i.row_id)).toEqual(['op-stage']);
      expect(denied).toHaveLength(0);
    });

    it('инженер с work_sheets.edit без operations.edit: ручная метка проходит', async () => {
      seedTypes();
      vi.mocked(getEffectivePermissionsForUser).mockResolvedValueOnce({ [PermissionCode.WorkSheetsEdit]: true });
      const { allowed, denied } = await partitionLedgerInputsByAuthz(stageInputs() as any, ENGINEER);
      expect(allowed.map((i) => i.row_id)).toEqual(['op-stage']);
      expect(denied).toHaveLength(0);
    });

    it('инженер без обоих прав: отказ с именованной причиной', async () => {
      seedTypes();
      vi.mocked(getEffectivePermissionsForUser).mockResolvedValueOnce({});
      const { allowed, denied } = await partitionLedgerInputsByAuthz(stageInputs() as any, ENGINEER);
      expect(allowed).toHaveLength(0);
      expect(denied.map((d) => d.reason)).toEqual(['forbidden:repair_stage_row']);
    });

    it('admin без обоих прав — тоже отказ: backstop для всех ролей, кроме суперадмина', async () => {
      seedTypes();
      vi.mocked(getEffectivePermissionsForUser).mockResolvedValueOnce({});
      const { allowed, denied } = await partitionLedgerInputsByAuthz(stageInputs() as any, { id: 'u', username: 'u', role: 'admin' });
      expect(allowed).toHaveLength(0);
      expect(denied.map((d) => d.reason)).toEqual(['forbidden:repair_stage_row']);
    });

    it('суперадмин проходит без прав', async () => {
      seedTypes();
      const { allowed, denied } = await partitionLedgerInputsByAuthz(stageInputs() as any, { id: 'root', username: 'root', role: 'superadmin' });
      expect(denied).toHaveLength(0);
      expect(allowed.map((i) => i.row_id)).toEqual(['op-stage']);
    });
  });

  // C2 backstop: server-managed employee auth attrs are never writable via a
  // client ledger tx, regardless of role (closes the own_employee → set own
  // system_role=superadmin escalation, and the legacy-user bypass of it).
  it('operator: own employee system_role DENIED (backstop), own profile attr allowed', async () => {
    seedTypes();
    seedEntities([{ id: 'emp-self', entityTypeId: 't-employee' }]);
    seedDefs([
      { id: 'def-role', code: 'system_role' },
      { id: 'def-name', code: 'full_name' },
    ]);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-self', attribute_def_id: 'def-role' }, row_id: 'a1' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a2', entity_id: 'emp-self', attribute_def_id: 'def-name' }, row_id: 'a2' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(allowed.map((i) => i.row_id)).toEqual(['a2']);
    expect(denied.map((d) => d.row_id)).toEqual(['a1']);
    expect(denied[0]?.reason).toBe('forbidden:employee_auth_attr:system_role');
  });

  // Кадровое право открывает ЧУЖУЮ карточку, но не служебные поля: иначе «дайте
  // оператору доступ к сотрудникам» превращалось бы в право менять роли и логины.
  it('operator с кадровым правом: чужой профиль разрешён, system_role — нет', async () => {
    const { getEffectivePermissionsForUser } = await import('../../auth/permissions.js');
    vi.mocked(getEffectivePermissionsForUser).mockResolvedValueOnce({
      ...operatorRolePermissions('master')!,
      [PermissionCode.EmployeesCreate]: true,
    });
    seedTypes();
    seedEntities([{ id: 'emp-other', entityTypeId: 't-employee' }]);
    seedDefs([
      { id: 'def-name', code: 'full_name' },
      { id: 'def-role', code: 'system_role' },
    ]);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-other', attribute_def_id: 'def-name' }, row_id: 'a1' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a2', entity_id: 'emp-other', attribute_def_id: 'def-role' }, row_id: 'a2' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, { id: 'emp-hr', username: 'hruser', role: 'master' });

    expect(allowed.map((i) => i.row_id)).toEqual(['a1']);
    expect(denied.map((d) => d.reason)).toEqual(['forbidden:employee_auth_attr:system_role']);
  });

  it('operator без кадрового права: чужая карточка по-прежнему закрыта', async () => {
    seedTypes();
    seedEntities([{ id: 'emp-other', entityTypeId: 't-employee' }]);
    seedDefs([{ id: 'def-name', code: 'full_name' }]);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-other', attribute_def_id: 'def-name' }, row_id: 'a1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(allowed).toEqual([]);
    expect(denied.map((d) => d.reason)).toEqual(['forbidden:employee']);
  });

  it('operator: own employee section_access DENIED (superadmin-only, no self-escalation)', async () => {
    seedTypes();
    seedEntities([{ id: 'emp-self', entityTypeId: 't-employee' }]);
    seedDefs([{ id: 'def-sa', code: 'section_access' }]);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-self', attribute_def_id: 'def-sa' }, row_id: 'a1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(allowed).toEqual([]);
    expect(denied.map((d) => d.reason)).toEqual(['forbidden:superadmin_only_attr:section_access']);
  });

  it('admin: section_access on another employee DENIED (owner decision: superadmin-only), superadmin allowed', async () => {
    seedTypes();
    seedEntities([{ id: 'emp-other', entityTypeId: 't-employee' }]);
    seedDefs([{ id: 'def-sa', code: 'section_access' }]);
    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-other', attribute_def_id: 'def-sa' }, row_id: 'a1' },
    ];
    const adminRes = await partitionLedgerInputsByAuthz(inputs as any, { id: 'emp-adm', username: 'adm', role: 'admin' });
    expect(adminRes.denied.map((d) => d.reason)).toEqual(['forbidden:superadmin_only_attr:section_access']);

    seedTypes();
    seedEntities([{ id: 'emp-other', entityTypeId: 't-employee' }]);
    seedDefs([{ id: 'def-sa', code: 'section_access' }]);
    const saRes = await partitionLedgerInputsByAuthz(inputs as any, { id: 'emp-sa', username: 'valstan', role: 'superadmin' });
    expect(saRes.denied).toEqual([]);
    expect(saRes.allowed.map((i) => i.row_id)).toEqual(['a1']);
  });

  it('legacy non-operator role: backstop still DENIES system_role on ANOTHER employee, but allows a non-security attr', async () => {
    seedTypes();
    seedEntities([{ id: 'emp-other', entityTypeId: 't-employee' }]);
    seedDefs([
      { id: 'def-role', code: 'system_role' },
      { id: 'def-name', code: 'full_name' },
    ]);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-other', attribute_def_id: 'def-role' }, row_id: 'a1' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a2', entity_id: 'emp-other', attribute_def_id: 'def-name' }, row_id: 'a2' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, { id: 'attacker', username: 'u', role: 'user' });

    expect(denied.map((d) => d.row_id)).toEqual(['a1']);
    expect(denied[0]?.reason).toBe('forbidden:employee_auth_attr:system_role');
    expect(allowed.map((i) => i.row_id)).toEqual(['a2']);
  });
});

// Ф3: section viewer write-gate. Membership rows are loaded via restrictedWorkOrders
// (attributeDefs + attributeValues selects, drained AFTER the codeByDefId select).
const { __clearRestrictedPolicyCache } = await import('./restrictedWorkOrders.js');

function pushQueue(table: unknown, rows: any[]) {
  const q = state.selectByTable.get(table) ?? [];
  q.push(rows);
  state.selectByTable.set(table, q);
}

// B3/R2: membership приезжает из строгих таблиц (users + user_section_access),
// одним JOIN вместо пары EAV-запросов с двойным JSON-декодированием.
function seedMembership(rows: Array<{ login: string; membership: object }>) {
  const out: any[] = [];
  let i = 0;
  for (const r of rows) {
    const userId = `emp-m${i++}`;
    for (const [sectionId, level] of Object.entries(r.membership)) {
      out.push({ userId, login: r.login, role: '', sectionId, level });
    }
  }
  pushQueue(users, out);
}


describe('section viewer write-gate (Ф3)', () => {
  beforeEach(() => {
    __clearRestrictedPolicyCache();
  });

  it('seeded viewer of production: engine write DENIED; unmapped type still allowed', async () => {
    seedTypes();
    seedMembership([{ login: 'eng', membership: { production: 'viewer' } }]);

    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'e1', type_id: 't-engine' }, row_id: 'e1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(0);
    expect(denied[0]?.reason).toBe('forbidden:section_viewer:production');
  });

  // Регресс: гард читал `entity_type_id`, а sync-контракт шлёт `type_id` →
  // entityTypeCode был null для всех entities-строк и гейты (Ф2/Ф3) молча
  // не применялись к upsert'ам сущностей (fail-open на реальном wire).
  it('reservation gate applies to the bare engine entity row (real wire field type_id)', async () => {
    seedTypes();
    seedMembership([{ login: 'eng', membership: { production: 'editor' } }]);
    reservationState.live.set('eng-1', {
      v: 1,
      holderUserId: 'other-user',
      holderLogin: 'other',
      holderFullName: 'Другой',
      startedAt: 0,
      expiresAt: Date.now() + 60_000,
      releasedAt: null,
      releasedBy: null,
    });

    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'eng-1', type_id: 't-engine', updated_at: Date.now() }, row_id: 'eng-1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(0);
    expect(denied[0]?.reason).toMatch(/^reserved:other:/);
  });

  it('seeded editor of production: engine write allowed', async () => {
    seedTypes();
    seedMembership([{ login: 'eng', membership: { production: 'editor' } }]);

    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'e1', type_id: 't-engine' }, row_id: 'e1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(1);
    expect(denied).toHaveLength(0);
  });

  it('legacy `user` role does NOT bypass the seeded gate (contracts viewer → contract write denied)', async () => {
    seedTypes();
    seedMembership([{ login: 'u', membership: { contracts: 'viewer' } }]);

    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'c1', type_id: 't-contract' }, row_id: 'c1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, { id: 'u', username: 'u', role: 'user' });
    expect(allowed).toHaveLength(0);
    expect(denied[0]?.reason).toBe('forbidden:section_viewer:contracts');
  });

  it('own employee record stays writable for a people-viewer (self-service parity)', async () => {
    seedTypes();
    seedEntities([{ id: 'emp-self', entityTypeId: 't-employee' }]);
    seedDefs([{ id: 'def-name', code: 'full_name' }]);
    seedMembership([{ login: 'eng', membership: { people: 'viewer', production: 'editor' } }]);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-self', attribute_def_id: 'def-name' }, row_id: 'a1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed.map((i) => i.row_id)).toEqual(['a1']);
    expect(denied).toHaveLength(0);
  });

  it('unseeded membership → fail-open (day-one safety)', async () => {
    seedTypes();
    // no membership rows queued → loads drain empty
    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'e1', type_id: 't-engine' }, row_id: 'e1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(1);
    expect(denied).toHaveLength(0);
  });
});

// B5d prerequisite: ui_screen не имеет статичной записи в LEDGER_SECTION_BY_ENTITY_TYPE —
// раздел лежит в самом экране (атрибут section_id). Гард обязан проверить editor
// построчно и для всех ролей, кроме суперадмина, а не полагаться на веришь-клиенту.
describe('ui_screen: editor раздела по section_id (B5d)', () => {
  beforeEach(() => {
    __clearRestrictedPolicyCache();
  });

  function seedScreen(screenId: string, section: string | null) {
    seedEntities([{ id: screenId, entityTypeId: 't-ui-screen' }]);
    seedDefs([
      { id: 'd-ui-name', code: 'name' },
      { id: 'd-ui-section', code: 'section_id' },
      { id: 'd-ui-spec', code: 'spec_json' },
    ]);
    pushQueue(attributeValues, section == null ? [] : [{ entityId: screenId, valueJson: JSON.stringify(section) }]);
  }

  it('editor раздела может писать имя существующего экрана', async () => {
    seedTypes();
    seedScreen('scr-1', 'production');
    seedMembership([{ login: 'eng', membership: { production: 'editor' } }]);

    const inputs = [
      {
        type: 'upsert' as const,
        table: 'attribute_values',
        row: { id: 'a1', entity_id: 'scr-1', attribute_def_id: 'd-ui-name', value_json: '"Список"' },
        row_id: 'a1',
      },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed.map((i) => i.row_id)).toEqual(['a1']);
    expect(denied).toHaveLength(0);
  });

  it('viewer раздела экрана получает отказ и на имя, и на строку сущности', async () => {
    seedTypes();
    seedScreen('scr-1', 'production');
    seedMembership([{ login: 'eng', membership: { production: 'viewer' } }]);

    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'scr-1', type_id: 't-ui-screen' }, row_id: 'scr-1' },
      {
        type: 'upsert' as const,
        table: 'attribute_values',
        row: { id: 'a1', entity_id: 'scr-1', attribute_def_id: 'd-ui-name', value_json: '"Список"' },
        row_id: 'a1',
      },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(0);
    expect(denied.map((d) => d.reason)).toEqual([
      'forbidden:ui_screen_section:production',
      'forbidden:ui_screen_section:production',
    ]);
  });

  it('экран из чужого раздела не правится, даже если актор editor в своём', async () => {
    seedTypes();
    seedScreen('scr-1', 'contracts');
    seedMembership([{ login: 'eng', membership: { production: 'editor' } }]);

    const inputs = [
      {
        type: 'upsert' as const,
        table: 'attribute_values',
        row: { id: 'a1', entity_id: 'scr-1', attribute_def_id: 'd-ui-spec', value_json: '"{}"' },
        row_id: 'a1',
      },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(0);
    expect(denied[0]?.reason).toBe('forbidden:ui_screen_section:contracts');
  });

  it('перенос section_id требует editor в старом И новом разделе', async () => {
    seedTypes();
    seedScreen('scr-1', 'production');
    seedMembership([{ login: 'eng', membership: { production: 'editor', supply: 'viewer' } }]);

    const inputs = [
      {
        type: 'upsert' as const,
        table: 'attribute_values',
        row: { id: 'a-sec', entity_id: 'scr-1', attribute_def_id: 'd-ui-section', value_json: '"supply"' },
        row_id: 'a-sec',
      },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(0);
    expect(denied[0]?.reason).toBe('forbidden:ui_screen_section:supply');
  });

  it('новый экран создаётся только с известным разделом, где актор editor', async () => {
    seedTypes();
    seedDefs([
      { id: 'd-ui-name', code: 'name' },
      { id: 'd-ui-section', code: 'section_id' },
    ]);
    seedMembership([{ login: 'eng', membership: { production: 'editor' } }]);

    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'scr-new', type_id: 't-ui-screen' }, row_id: 'scr-new' },
      {
        type: 'upsert' as const,
        table: 'attribute_values',
        row: { id: 'a-sec', entity_id: 'scr-new', attribute_def_id: 'd-ui-section', value_json: '"production"' },
        row_id: 'a-sec',
      },
      {
        type: 'upsert' as const,
        table: 'attribute_values',
        row: { id: 'a-name', entity_id: 'scr-new', attribute_def_id: 'd-ui-name', value_json: '"Новый"' },
        row_id: 'a-name',
      },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(denied).toHaveLength(0);
    expect(allowed.map((i) => i.row_id)).toEqual(['scr-new', 'a-sec', 'a-name']);
  });

  it('новый экран без section_id отклоняется (не остаётся fail-open)', async () => {
    seedTypes();
    seedDefs([{ id: 'd-ui-name', code: 'name' }]);
    seedMembership([{ login: 'eng', membership: { production: 'editor' } }]);

    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'scr-new', type_id: 't-ui-screen' }, row_id: 'scr-new' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(0);
    expect(denied[0]?.reason).toBe('forbidden:ui_screen_section:missing');
  });

  it('неизвестный раздел отклоняется', async () => {
    seedTypes();
    seedScreen('scr-1', 'no_such_section');
    seedMembership([{ login: 'eng', membership: { production: 'editor' } }]);

    const inputs = [
      {
        type: 'upsert' as const,
        table: 'attribute_values',
        row: { id: 'a1', entity_id: 'scr-1', attribute_def_id: 'd-ui-name', value_json: '"X"' },
        row_id: 'a1',
      },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(0);
    expect(denied[0]?.reason).toBe('forbidden:ui_screen_section:no_such_section');
  });

  it('admin и легаси user без editor-членства тоже отклоняются', async () => {
    for (const role of ['admin', 'user']) {
      state.selectByTable.clear();
      __clearRestrictedPolicyCache();
      seedTypes();
      seedScreen('scr-1', 'production');
      seedMembership([{ login: 'actor', membership: { production: 'viewer' } }]);
      const inputs = [
        {
          type: 'upsert' as const,
          table: 'attribute_values',
          row: { id: 'a1', entity_id: 'scr-1', attribute_def_id: 'd-ui-name', value_json: '"X"' },
          row_id: 'a1',
        },
      ];
      const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, { id: 'u1', username: 'actor', role });
      expect(allowed, role).toHaveLength(0);
      expect(denied[0]?.reason, role).toBe('forbidden:ui_screen_section:production');
    }
  });

  it('суперадмин проходит без членства', async () => {
    seedTypes();
    seedEntities([{ id: 'scr-1', entityTypeId: 't-ui-screen' }]);
    seedDefs([{ id: 'd-ui-name', code: 'name' }]);
    const inputs = [
      {
        type: 'upsert' as const,
        table: 'attribute_values',
        row: { id: 'a1', entity_id: 'scr-1', attribute_def_id: 'd-ui-name', value_json: '"X"' },
        row_id: 'a1',
      },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, { id: 's1', username: 'root', role: 'superadmin' });
    expect(denied).toHaveLength(0);
    expect(allowed.map((i) => i.row_id)).toEqual(['a1']);
  });

  it('подмена type_id в строке сущности не отключает проверку: тип из БД — ui_screen', async () => {
    seedTypes();
    seedScreen('scr-1', 'production');
    seedMembership([{ login: 'eng', membership: { production: 'viewer' } }]);
    const inputs = [
      { type: 'upsert' as const, table: 'entities', row: { id: 'scr-1', type_id: 't-engine' }, row_id: 'scr-1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed).toHaveLength(0);
    expect(denied[0]?.reason).toBe('forbidden:ui_screen_section:production');
  });

  it('незасеянное членство — fail-open, как в IPC uiScreens и Ф3 (day-one safety)', async () => {
    seedTypes();
    seedScreen('scr-1', 'production');
    // no membership rows queued
    const inputs = [
      {
        type: 'upsert' as const,
        table: 'attribute_values',
        row: { id: 'a1', entity_id: 'scr-1', attribute_def_id: 'd-ui-name', value_json: '"X"' },
        row_id: 'a1',
      },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(denied).toHaveLength(0);
    expect(allowed.map((i) => i.row_id)).toEqual(['a1']);
  });
});

describe('advisory engine reservation gate (Ф2)', () => {
  const NOW = Date.now();
  const OTHER_HOLDER = {
    v: 1,
    holderUserId: 'emp-other',
    holderLogin: 'ivanov',
    holderFullName: 'Иванов Иван',
    startedAt: NOW - 60 * 60 * 1000,
    expiresAt: NOW + 6 * 60 * 60 * 1000,
    releasedAt: null,
    releasedBy: null,
  };

  it('чужой замок режет свежие правки двигателя, но не чужую сущность в том же батче', async () => {
    seedTypes();
    seedEntities([{ id: 'eng-1', entityTypeId: 't-engine' }]);
    seedDefs([{ id: 'def-num', code: 'attachments' }]);
    reservationState.live.set('eng-1', OTHER_HOLDER);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'eng-1', attribute_def_id: 'def-num', updated_at: NOW }, row_id: 'a1' },
      { type: 'upsert' as const, table: 'entities', row: { id: 'eng-2', type_id: 't-engine', updated_at: NOW }, row_id: 'eng-2' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(allowed.map((i) => i.row_id)).toEqual(['eng-2']);
    expect(denied.map((d) => d.row_id)).toEqual(['a1']);
    expect(denied[0]?.reason).toBe(`reserved:ivanov:${OTHER_HOLDER.expiresAt}`);
  });

  it('оффлайн-правка, сделанная ДО взятия замка, проходит (pre-lock grace)', async () => {
    seedTypes();
    seedEntities([{ id: 'eng-1', entityTypeId: 't-engine' }]);
    seedDefs([{ id: 'def-num', code: 'attachments' }]);
    reservationState.live.set('eng-1', OTHER_HOLDER);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'eng-1', attribute_def_id: 'def-num', updated_at: OTHER_HOLDER.startedAt - 7 * 24 * 60 * 60 * 1000 }, row_id: 'a1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(allowed.map((i) => i.row_id)).toEqual(['a1']);
    expect(denied).toHaveLength(0);
  });

  it('держателя собственный замок не режет', async () => {
    seedTypes();
    seedEntities([{ id: 'eng-1', entityTypeId: 't-engine' }]);
    seedDefs([{ id: 'def-num', code: 'attachments' }]);
    reservationState.live.set('eng-1', { ...OTHER_HOLDER, holderUserId: 'emp-self' });

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'eng-1', attribute_def_id: 'def-num', updated_at: NOW }, row_id: 'a1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);
    expect(allowed.map((i) => i.row_id)).toEqual(['a1']);
    expect(denied).toHaveLength(0);
  });

  it('гейтятся только операции карточки двигателя: наряд мастера проходит, дефектовка режется', async () => {
    seedTypes();
    seedEntities([{ id: 'eng-1', entityTypeId: 't-engine' }]);
    reservationState.live.set('eng-1', OTHER_HOLDER);

    const inputs = [
      { type: 'upsert' as const, table: 'operations', row: { id: 'op-wo', operation_type: 'work_order', engine_entity_id: 'eng-1', updated_at: NOW }, row_id: 'op-wo' },
      { type: 'upsert' as const, table: 'operations', row: { id: 'op-def', operation_type: 'defect', engine_entity_id: 'eng-1', updated_at: NOW }, row_id: 'op-def' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(allowed.map((i) => i.row_id)).toEqual(['op-wo']);
    expect(denied.map((d) => d.row_id)).toEqual(['op-def']);
  });

  it('админ проходит замок, а kill-switch выключает гейт целиком', async () => {
    seedTypes();
    seedEntities([{ id: 'eng-1', entityTypeId: 't-engine' }]);
    seedDefs([{ id: 'def-num', code: 'attachments' }]);
    reservationState.live.set('eng-1', OTHER_HOLDER);
    const row = { id: 'a1', entity_id: 'eng-1', attribute_def_id: 'def-num', updated_at: NOW };

    const asAdmin = await partitionLedgerInputsByAuthz(
      [{ type: 'upsert' as const, table: 'attribute_values', row, row_id: 'a1' }] as any,
      { id: 'adm', username: 'adm', role: 'admin' },
    );
    expect(asAdmin.allowed.map((i) => i.row_id)).toEqual(['a1']);

    state.selectByTable.clear();
    seedTypes();
    seedEntities([{ id: 'eng-1', entityTypeId: 't-engine' }]);
    seedDefs([{ id: 'def-num', code: 'attachments' }]);
    process.env.MATRICA_ENGINE_RESERVATION_GATE = 'off';
    const off = await partitionLedgerInputsByAuthz(
      [{ type: 'upsert' as const, table: 'attribute_values', row, row_id: 'a1' }] as any,
      ENGINEER,
    );
    expect(off.allowed.map((i) => i.row_id)).toEqual(['a1']);
    expect(off.denied).toHaveLength(0);
  });

  it('backstop не обходится подложным attribute_def из ТОГО ЖЕ батча', async () => {
    seedTypes();
    seedEntities([{ id: 'eng-1', entityTypeId: 't-engine' }]);
    seedDefs([]); // подложного def'а в БД ещё нет — он приехал этим же батчем

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_defs', row: { id: 'def-fake', code: 'engine_reservation', type_id: 't-engine' }, row_id: 'def-fake' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'eng-1', attribute_def_id: 'def-fake', updated_at: NOW }, row_id: 'a1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(denied.map((d) => d.row_id)).toContain('a1');
    expect(denied.find((d) => d.row_id === 'a1')?.reason).toBe('forbidden:server_managed_attr:engine_reservation');
    expect(allowed.map((i) => i.row_id)).not.toContain('a1');
  });

  it('сам атрибут резерва не пишется клиентом ни при какой роли (server-managed backstop)', async () => {
    seedTypes();
    seedEntities([{ id: 'eng-1', entityTypeId: 't-engine' }]);
    seedDefs([{ id: 'def-res', code: 'engine_reservation' }]);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'eng-1', attribute_def_id: 'def-res', updated_at: NOW }, row_id: 'a1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, { id: 'adm', username: 'adm', role: 'superadmin' });

    expect(allowed).toHaveLength(0);
    expect(denied[0]?.reason).toBe('forbidden:server_managed_attr:engine_reservation');
  });
});

// Аудит 2026-08-29: backstop server-only атрибутов опирался на два значения,
// которые контролирует КЛИЕНТ — код типа сущности и код attribute_def. Каждый из
// трёх тестов ниже — сценарий, который до починки проходил и заводил суперадмина
// через оффлайн-очередь низшей операторской ролью.
describe('partitionLedgerInputsByAuthz — обходы backstop (регресс)', () => {
  it('чужой тип сущности не отключает backstop: system_role на двигателе DENIED', async () => {
    seedTypes();
    seedEntities([{ id: 'eng-1', entityTypeId: 't-engine' }]);
    seedDefs([{ id: 'def-role', code: 'system_role' }]);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'eng-1', attribute_def_id: 'def-role' }, row_id: 'a1' },
    ];
    const { allowed, denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(allowed).toHaveLength(0);
    expect(denied[0]?.reason).toBe('forbidden:employee_auth_attr:system_role');
  });

  it('спуф type_id существующего сотрудника не отключает backstop', async () => {
    seedTypes();
    seedEntities([{ id: 'emp-self', entityTypeId: 't-employee' }]);
    seedDefs([{ id: 'def-role', code: 'system_role' }]);

    const inputs = [
      // Клиент заявляет, что его карточка — двигатель, и следом пишет себе роль.
      { type: 'upsert' as const, table: 'entities', row: { id: 'emp-self', type_id: 't-engine' }, row_id: 'emp-self' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-self', attribute_def_id: 'def-role' }, row_id: 'a1' },
    ];
    const { denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(denied.some((d) => d.reason === 'forbidden:employee_auth_attr:system_role')).toBe(true);
  });

  it('батчевый attribute_def НЕ перекрывает код из БД', async () => {
    seedTypes();
    seedEntities([{ id: 'emp-self', entityTypeId: 't-employee' }]);
    seedDefs([{ id: 'def-role', code: 'system_role' }]);

    const inputs = [
      // Тот же def-id, но клиент называет его безобидным кодом.
      { type: 'upsert' as const, table: 'attribute_defs', row: { id: 'def-role', code: 'full_name' }, row_id: 'def-role' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-self', attribute_def_id: 'def-role' }, row_id: 'a1' },
    ];
    const { denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(denied.some((d) => d.reason === 'forbidden:employee_auth_attr:system_role')).toBe(true);
  });

  // Прежняя защита (батчевый def с защищённым кодом) обязана уцелеть: батчевый
  // код по-прежнему применяется к определениям, которых в БД ЕЩЁ нет.
  it('новый def с защищённым кодом из того же батча по-прежнему DENIED', async () => {
    seedTypes();
    seedEntities([{ id: 'emp-self', entityTypeId: 't-employee' }]);
    seedDefs([]);

    const inputs = [
      { type: 'upsert' as const, table: 'attribute_defs', row: { id: 'def-new', code: 'system_role' }, row_id: 'def-new' },
      { type: 'upsert' as const, table: 'attribute_values', row: { id: 'a1', entity_id: 'emp-self', attribute_def_id: 'def-new' }, row_id: 'a1' },
    ];
    const { denied } = await partitionLedgerInputsByAuthz(inputs as any, ENGINEER);

    expect(denied.some((d) => d.reason === 'forbidden:employee_auth_attr:system_role')).toBe(true);
  });
});
