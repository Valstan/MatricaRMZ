import { SERVER_MANAGED_SYNC_TABLES, SyncTableRegistry } from '@matricarmz/shared';
import { describe, expect, it } from 'vitest';

import { PG_SYNC_TABLES } from './pgSyncTables.js';

/**
 * Сторож предусловия чистки строгих реплик перед холодным снапшотом (грабля M284).
 *
 * Клиент перед полным pull опустошает server-managed (pull-only) таблицы: снапшот
 * отдаёт только живые строки, и без чистки удалённая на сервере строка пережила бы
 * пересборку. Это безопасно ровно при одном условии — таблица обязана приходить
 * обратно из `/state/snapshot`, то есть быть ключом `PG_SYNC_TABLES`.
 *
 * Таблицу, которой нет в карте снапшота, чистить нельзя: реплика опустеет и больше
 * не наполнится. Проект уже терял так `erp_engine_instances` и карточки двигателей
 * (комментарий в `pgSyncTables.ts`): карты pull пополнялись не вместе с контрактом,
 * и свежая машина оставалась без модуля целиком. Этот сторож ловит обратный случай —
 * таблицу внесли в контракт и в server-managed, но забыли в карте снапшота.
 */
describe('server-managed таблицы контракта приходят из холодного снапшота', () => {
  const registryTables = new Set<string>(SyncTableRegistry.tableNames() as readonly string[]);

  it('каждая server-managed таблица есть в карте снапшота', () => {
    const missing = Array.from(SERVER_MANAGED_SYNC_TABLES).filter((table) => !PG_SYNC_TABLES[table]);
    expect(missing, 'таблицы server-managed без записи в PG_SYNC_TABLES: чистить их перед снапшотом нельзя').toEqual([]);
  });

  it('каждая server-managed таблица есть в реестре синка', () => {
    // Вне реестра клиент не чистит таблицу (снапшот её не перезальёт), но и pull её
    // не обслуживает — реплика неполноценна. Это тоже шов, который должен быть виден.
    const outsideRegistry = Array.from(SERVER_MANAGED_SYNC_TABLES).filter((table) => !registryTables.has(table));
    expect(outsideRegistry, 'server-managed таблицы вне SyncTableRegistry').toEqual([]);
  });
});
