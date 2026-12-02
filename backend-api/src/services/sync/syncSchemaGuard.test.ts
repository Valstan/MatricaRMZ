/**
 * Сторож схемы синка: серверные таблицы вне контракта — законное состояние,
 * а посторонняя таблица с sync-колонками — ошибка (промт КАРМАНА #677).
 *
 * До правки `service_price_orders` и `service_price_history` (серверные таблицы,
 * контракта не будет) попадали в `db tables with sync columns are not in
 * SyncTableName` на каждом старте бэкенда ⇒ «критичная ошибка сервера» в ленте
 * владельца и в корзине промтов. Сторож при этом не должен ослепнуть: любая
 * другая таблица с sync-колонками — по-прежнему ошибка.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SyncTableName } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

import { evaluateSyncSchema } from './syncSchemaGuard.js';
import { SERVER_ONLY_SYNC_TABLES } from './serverOnlySyncTables.js';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (rel: string) => readFileSync(join(repo, rel), 'utf8');

const contractTables = Object.values(SyncTableName) as string[];

describe('решение сторожа схемы синка', () => {
  it('серверные таблицы вне контракта — не ошибка', () => {
    const verdict = evaluateSyncSchema({
      syncTables: contractTables,
      ledgerTables: contractTables,
      dbTables: [...contractTables, 'service_price_orders', 'service_price_history'],
    });

    expect(verdict.missingInSyncList).toEqual([]);
    expect([...verdict.serverOnly].sort()).toEqual(['service_price_history', 'service_price_orders']);
  });

  it('посторонняя таблица с sync-колонками — ошибка: сторож не слепнет', () => {
    const verdict = evaluateSyncSchema({
      syncTables: contractTables,
      ledgerTables: contractTables,
      dbTables: [...contractTables, 'some_new_table'],
    });

    expect(verdict.missingInSyncList).toEqual(['some_new_table']);
  });

  it('серверная таблица, вошедшая в контракт, — протухший список', () => {
    const verdict = evaluateSyncSchema({
      syncTables: [...contractTables, 'service_price_orders'],
      ledgerTables: [...contractTables, 'service_price_orders'],
      dbTables: [...contractTables, 'service_price_orders'],
    });

    expect(verdict.staleServerOnly).toEqual(['service_price_orders']);
    expect(verdict.missingInSyncList).toEqual([]);
  });

  it('таблица контракта, которой нет в журнале, — расхождение', () => {
    const [first] = contractTables;
    const verdict = evaluateSyncSchema({
      syncTables: contractTables,
      ledgerTables: contractTables.filter((t) => t !== first),
      dbTables: contractTables,
    });

    expect(verdict.missingInLedger).toEqual([first]);
  });

  it('список серверных таблиц узкий, с причинами и вне контракта', () => {
    expect(SERVER_ONLY_SYNC_TABLES.length).toBeGreaterThan(0);
    for (const item of SERVER_ONLY_SYNC_TABLES) {
      expect(item.table).toMatch(/^[a-z0-9_]+$/);
      expect(item.why.trim().length).toBeGreaterThan(10);
      expect(item.why).toContain('вне контракта');
      expect(contractTables).not.toContain(item.table);
    }
  });

  it('у серверных таблиц нет реплики на клиенте', () => {
    // Реплика появилась бы — таблица перестала бы быть «серверной по замыслу»,
    // и её надо было бы перенести в контракт синка.
    const clientSchema = read('electron-app/src/main/database/schema.ts');
    const clientMigrate = read('electron-app/src/main/database/migrate.ts');
    for (const item of SERVER_ONLY_SYNC_TABLES) {
      expect(clientSchema, item.table).not.toContain(item.table);
      expect(clientMigrate, item.table).not.toContain(item.table);
    }
  });
});
