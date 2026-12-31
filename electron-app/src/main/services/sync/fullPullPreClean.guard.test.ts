import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SERVER_MANAGED_SYNC_TABLES, SyncTableRegistry } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

import { planFullPullPreClean } from './fullPullPreClean.js';

/**
 * Сторож грабли M284: холодный снапшот не оставляет в реплике удалённые строки.
 *
 * Что было: `clearLocalSyncTablesForFullPull` чистил ручным списком только EAV-ядро
 * и аккаунты. Строгие реплики не чистились нигде, а снапшот отдаёт только живые
 * строки — удалённый сотрудник или отозванный цех переживали полный pull.
 *
 * Сторож держит три свойства правила: (1) каждая server-managed таблица из реестра
 * попадает в чистку, если она есть локально; (2) таблицы с клиентским push не
 * чистятся никогда — там могут лежать неотправленные строки оператора; (3) правило
 * зовётся из `clearLocalSyncTablesForFullPull`, а не висит мёртвым кодом.
 */

const here = dirname(fileURLToPath(import.meta.url));
const readSource = (rel: string) => readFileSync(resolve(here, '..', rel), 'utf8');

/** Таблицы, которые клиент пишет push-ом: их чистить нельзя ни при каких условиях. */
const CLIENT_PUSH_TABLES = [
  'chat_reads',
  'card_drafts',
  'ui_screens',
  'erp_nomenclature',
  'erp_tool_instances',
  'directory_tool_properties',
  'erp_engine_cards',
  'erp_product_cards',
  'erp_contract_payment_slots',
  'erp_contract_payments',
  'erp_engine_inventory_lines',
];

describe('предварительная чистка строгих реплик перед полным pull (M284)', () => {
  const registryTables = SyncTableRegistry.tableNames() as readonly string[];

  it('каждая server-managed таблица реестра попадает в чистку, если она есть локально', () => {
    const plan = planFullPullPreClean(registryTables);
    for (const table of SERVER_MANAGED_SYNC_TABLES) {
      if (!registryTables.includes(table)) continue;
      expect(plan.toClear, `${table} не чистится перед снапшотом`).toContain(table);
    }
    expect(plan.missing).toEqual([]);
    // Ядро грабли: строгие реплики, которых не было в ручном списке.
    for (const table of ['employees', 'directory_departments', 'ppe_norm_sets', 'warehouse_locations']) {
      expect(plan.toClear).toContain(table);
    }
  });

  it('таблицы с клиентским push не чистятся никогда', () => {
    const plan = planFullPullPreClean([...registryTables, ...CLIENT_PUSH_TABLES]);
    for (const table of CLIENT_PUSH_TABLES) {
      expect(plan.toClear, `${table} чистится — потеряются неотправленные строки оператора`).not.toContain(table);
    }
  });

  it('таблицы, которых нет в локальной базе, в чистку не попадают', () => {
    const plan = planFullPullPreClean(['employees']);
    expect(plan.toClear).toEqual(['employees']);
    expect(plan.missing).toContain('directory_departments');
    expect(plan.missing).not.toContain('employees');
  });

  it('таблица вне реестра не чистится — снапшот её не перезальёт', () => {
    const plan = planFullPullPreClean(['employees', 'not_a_sync_table']);
    expect(plan.toClear).not.toContain('not_a_sync_table');
  });

  it('правило зовётся из clearLocalSyncTablesForFullPull', () => {
    const source = readSource('syncService.ts');
    const start = source.indexOf('async function clearLocalSyncTablesForFullPull');
    expect(start, 'функция чистки не найдена — тест устарел вместе с файлом').toBeGreaterThan(-1);
    const body = source.slice(start, start + 4000);
    expect(body).toContain('planFullPullPreClean(');
    expect(body).toContain('DELETE FROM');
  });
});
