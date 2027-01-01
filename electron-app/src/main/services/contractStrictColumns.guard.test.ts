import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/sqlite-core';

import { erpContracts } from '../../main/database/schema.js';

/**
 * B6.2-1b-iii: строгие колонки договора (`status`, `engine_count_total`,
 * `contract_amount_rub`) — миграция сервера 0180, дверь договора, синх-контракт
 * и клиентские реплики. Сторож держит весь путь поля: DTO/реестр → push-merge →
 * публикатор → pull → клиентские DDL и колонки.
 */
const COLUMNS = ['status', 'engine_count_total', 'contract_amount_rub'] as const;

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const DTO = src('../../../../shared/src/sync/dto.ts');
const REGISTRY = src('../../../../shared/src/sync/registry.ts');
const APPLY = src('../../../../backend-api/src/services/sync/applyPushBatch.ts');
const PUBLISHER = src('../../../../backend-api/src/services/sync/dictionarySyncPublisherService.ts');
const DOOR = src('../../../../backend-api/src/services/contractStrictService.ts');
const SERVER_SCHEMA = src('../../../../backend-api/src/database/schema.ts');
const MIGRATION = src('../../../../backend-api/drizzle/0180_contracts_strict_columns.sql');
const SYNC_SERVICE = src('syncService.ts');
const SCHEMA = src('../database/schema.ts');
const ELECTRON_MIGRATE = src('../database/migrate.ts');
const ELECTRON_CHAIN = src('migrations/clientSchemaMigrations.ts');
const WEB_MIGRATE = src('../../../../client-core/src/db/migrate.ts');
const WEB_COMPAT = src('../../../../client-core/src/db/migrations/clientSchemaCompatible.ts');
const ANDROID_MIGRATE = src('../../../../android-app/src/db/migrate.ts');
const ANDROID_COMPAT = src('../../../../android-app/src/db/migrations/clientSchemaCompatible.ts');
const IPC = src('../ipc/register/contracts.ts');

describe('контрактные колонки договора: реплика и миграции', () => {
  it('в клиентской схеме есть все три nullable-колонки', () => {
    const columns = getTableConfig(erpContracts).columns;
    for (const name of COLUMNS) {
      const column = columns.find((c) => c.name === name);
      expect(column, `в клиентской схеме нет ${name}`).toBeTruthy();
      expect(column?.notNull, `${name} должен быть nullable`).toBe(false);
    }
  });

  it('серверная миграция 0180 и схема несут колонки и бэкфилл из EAV', () => {
    expect(MIGRATION).toContain('ADD COLUMN IF NOT EXISTS status text');
    expect(MIGRATION).toContain('ADD COLUMN IF NOT EXISTS engine_count_total integer');
    expect(MIGRATION).toContain('ADD COLUMN IF NOT EXISTS contract_amount_rub bigint');
    expect(MIGRATION).toContain("eav_attr_text(c.id, 'status')");
    expect(MIGRATION).toContain("eav_attr_num(c.id, 'engine_count_total')");
    expect(MIGRATION).toContain("eav_attr_num(c.id, 'contract_amount_rub')");
    expect(MIGRATION).toContain("sync_status = 'pending'");
    expect(SERVER_SCHEMA).toContain("status: text('status')");
    expect(SERVER_SCHEMA).toContain("engineCountTotal: integer('engine_count_total')");
    expect(SERVER_SCHEMA).toContain("contractAmountRub: bigint('contract_amount_rub'");
  });

  it('DDL всех клиентов содержит колонки и шаг схемы 24→25', () => {
    for (const text of [ELECTRON_MIGRATE, WEB_MIGRATE, ANDROID_MIGRATE, ELECTRON_CHAIN, WEB_COMPAT, ANDROID_COMPAT]) {
      for (const name of COLUMNS) expect(text, `в DDL клиента нет ${name}`).toContain(name);
    }
    for (const text of [ELECTRON_CHAIN, WEB_COMPAT, ANDROID_COMPAT]) {
      expect(text).toContain('from: 24');
      expect(text).toContain('to: 25');
      expect(text).toContain('CURRENT_CLIENT_SCHEMA_VERSION = 25');
    }
    expect(SCHEMA).toContain("text('status')");
    expect(SCHEMA).toContain("integer('engine_count_total')");
    expect(SCHEMA).toContain("integer('contract_amount_rub')");
  });
});

describe('контрактные колонки договора: контракт и пути записи', () => {
  it('DTO и реестр несут три поля', () => {
    expect(DTO).toContain('status: z.string().nullable().optional()');
    expect(DTO).toContain('engine_count_total: z.number().int().nullable().optional()');
    expect(DTO).toContain('contract_amount_rub: z.number().int().nullable().optional()');
    for (const name of COLUMNS) expect(REGISTRY).toContain(`dto: '${name}'`);
  });

  it('серверный push применяет поля с COALESCE, публикатор их везёт', () => {
    expect(APPLY).toContain('status: r.status ?? null');
    expect(APPLY).toContain('engineCountTotal: (r.engine_count_total ?? null) as any');
    expect(APPLY).toContain('contractAmountRub: (r.contract_amount_rub ?? null) as any');
    expect(APPLY).toContain('status: sql`COALESCE(excluded.status, ${erpContracts.status})`');
    expect(APPLY).toContain('engineCountTotal: sql`COALESCE(excluded.engine_count_total, ${erpContracts.engineCountTotal})`');
    expect(APPLY).toContain('contractAmountRub: sql`COALESCE(excluded.contract_amount_rub, ${erpContracts.contractAmountRub})`');
    expect(PUBLISHER).toContain("status: row['status'] == null ? null : String(row['status'])");
    expect(PUBLISHER).toContain("engine_count_total: row['engineCountTotal'] == null ? null : Number(row['engineCountTotal'])");
    expect(PUBLISHER).toContain("contract_amount_rub: row['contractAmountRub'] == null ? null : Number(row['contractAmountRub'])");
  });

  it('дверь договора принимает и пишет поля', () => {
    expect(DOOR).toContain('status: textOrNull');
    expect(DOOR).toContain('engine_count_total: intOrNull');
    expect(DOOR).toContain('contract_amount_rub: intOrNull');
    expect(DOOR).toContain('status: r.status ?? null');
    expect(DOOR).toContain('...(patch.status !== undefined ? { status: patch.status ?? null } : {})');
  });

  it('pull-разбор, conflict-set и локальный upsert не теряют колонки', () => {
    expect(SYNC_SERVICE).toContain('status: payload.status ?? null');
    expect(SYNC_SERVICE).toContain('engineCountTotal: payload.engine_count_total ?? null');
    expect(SYNC_SERVICE).toContain('contractAmountRub: payload.contract_amount_rub ?? null');
    expect(SYNC_SERVICE).toContain('status: sql`excluded.status`');
    expect(SYNC_SERVICE).toContain('engineCountTotal: sql`excluded.engine_count_total`');
    expect(SYNC_SERVICE).toContain('contractAmountRub: sql`excluded.contract_amount_rub`');
    expect(IPC).toContain('status: row.status ?? null');
    expect(IPC).toContain('engineCountTotal: row.engine_count_total ?? null');
    expect(IPC).toContain('contractAmountRub: row.contract_amount_rub ?? null');
  });
});
