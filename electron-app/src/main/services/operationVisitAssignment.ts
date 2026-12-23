import { and, isNull, ne, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { operations } from '../database/schema.js';

/**
 * Заезд операции (этап A плана engine-visits-and-part-instances-2026-12): проставляет
 * visit_id операциям без него по локальной реплике заездов — тем же правилом, что
 * серверный триггер и бэкфилл миграции 0153: последний начавшийся заезд
 * (arrival_date <= момент операции), иначе первый заезд двигателя.
 *
 * Зовётся перед сборкой push: строка уезжает на сервер уже с visit_id, поэтому локальная
 * реплика не ждёт его возврата из pull (свои строки клиент не перечитывает). Уже
 * привязанные строки и синхронизированные (их visit_id придёт с сервера) не трогаем.
 */
export async function assignOperationVisitIds(db: BetterSQLite3Database): Promise<void> {
  const hasVisit = sql`EXISTS (SELECT 1 FROM erp_engine_visits ev WHERE ev.engine_id = operations.engine_entity_id AND ev.deleted_at IS NULL AND ev.arrival_date IS NOT NULL)`;
  const pending = (await db
    .select({ n: sql<number>`count(*)` })
    .from(operations)
    .where(and(isNull(operations.visitId), ne(operations.syncStatus, 'synced'), hasVisit))) as Array<{ n: number }>;
  if (Number(pending?.[0]?.n ?? 0) === 0) return;
  await db.run(sql`
    UPDATE operations
       SET visit_id = (
         SELECT ev.id
           FROM erp_engine_visits ev
          WHERE ev.engine_id = operations.engine_entity_id
            AND ev.deleted_at IS NULL
            AND ev.arrival_date IS NOT NULL
            AND ev.arrival_date <= COALESCE(operations.performed_at, operations.created_at)
          ORDER BY ev.arrival_date DESC, ev.seq DESC
          LIMIT 1
       )
     WHERE visit_id IS NULL
       AND EXISTS (SELECT 1 FROM erp_engine_visits ev WHERE ev.engine_id = operations.engine_entity_id AND ev.deleted_at IS NULL AND ev.arrival_date IS NOT NULL)
  `);
  await db.run(sql`
    UPDATE operations
       SET visit_id = (
         SELECT ev.id
           FROM erp_engine_visits ev
          WHERE ev.engine_id = operations.engine_entity_id
            AND ev.deleted_at IS NULL
            AND ev.arrival_date IS NOT NULL
          ORDER BY ev.arrival_date ASC, ev.seq ASC
          LIMIT 1
       )
     WHERE visit_id IS NULL
       AND EXISTS (SELECT 1 FROM erp_engine_visits ev WHERE ev.engine_id = operations.engine_entity_id AND ev.deleted_at IS NULL AND ev.arrival_date IS NOT NULL)
  `);
}