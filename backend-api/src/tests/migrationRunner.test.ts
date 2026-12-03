// Мигратор проекта: миграция применяется по слоту, а не по отметке времени
// (промт КАРМАНА #1095, инцидент 03.12.2026).
//
// Инцидент: миграция `0143_production_program_nomenclature` не была применена на
// сервере, потому что её отметка времени в журнале drizzle оказалась СТАРШЕ уже
// применённой `0144`, а штатный мигратор выбирает миграции по отметке:
// «применить, если `when` новее `created_at` последней применённой». Мигратор
// отработал с кодом выхода 0, `db:migrate` напечатал «migrations applied» — а
// колонок на сервере не было, и новый бэкенд падал на `column "nomenclature_id"
// does not exist`.
import { describe, expect, it } from 'vitest';

import {
  applyMigrationPlan,
  isMigrationApplied,
  planMigrations,
  type AppliedMigration,
  type JournalMigration,
  type MigrationClient,
} from '../database/migrationRunner.js';

const migration = (tag: string, when: number, hash = `hash-${tag}`): JournalMigration => ({
  tag,
  when,
  hash,
  statements: [`-- ${tag}`, `select 1`],
});

const applied = (id: number, hash: string, createdAt: number): AppliedMigration => ({ id, hash, createdAt });

describe('план накатки: миграция не пропускается по отметке времени', () => {
  it('инцидент 0143: миграция со старой отметкой, но не применённая — к применению', () => {
    // Журнал: 0143 (отметка 90) добавлена в main позже 0144 (отметка 110),
    // но на сервере применены 0142 и 0144 — 0143 мигратор пропустил.
    const journal = [migration('0142_x', 80), migration('0143_y', 90), migration('0144_z', 110)];
    const server = [applied(1, 'hash-0142_x', 80), applied(2, 'hash-0144_z', 110)];

    const plan = planMigrations(journal, server);

    expect(plan.pending.map((m) => m.tag)).toEqual(['0143_y']);
    // И это не «обычная» миграция, а именно та, которую пропустил старый мигратор.
    expect(plan.skippedByOldMigrator.map((m) => m.tag)).toEqual(['0143_y']);
    expect(plan.applied.map((m) => m.tag)).toEqual(['0142_x', '0144_z']);
    expect(plan.maxAppliedAt).toBe(110);
  });

  it('миграция, применённая по слоту (отметке), повторно не применяется', () => {
    const entry = migration('0143_y', 90);
    expect(isMigrationApplied(entry, [applied(1, 'other-hash', 90)])).toBe(true);
  });

  it('миграция, применённая по хэшу (отметку переставили), повторно не применяется', () => {
    const entry = migration('0143_y', 999);
    expect(isMigrationApplied(entry, [applied(1, 'hash-0143_y', 90)])).toBe(true);
  });

  it('обычная новая миграция (отметка новее последней применённой) — не «долг»', () => {
    const journal = [migration('0142_x', 80), migration('0145_new', 120)];
    const server = [applied(1, 'hash-0142_x', 80)];
    const plan = planMigrations(journal, server);
    expect(plan.pending.map((m) => m.tag)).toEqual(['0145_new']);
    expect(plan.skippedByOldMigrator).toEqual([]);
  });

  it('пустая база — все миграции к применению, долга нет', () => {
    const plan = planMigrations([migration('0001_a', 10)], []);
    expect(plan.pending).toHaveLength(1);
    expect(plan.skippedByOldMigrator).toEqual([]);
    expect(plan.maxAppliedAt).toBe(0);
  });
});

/** Клиент-заглушка: запоминает запросы, умеет падать на заданном выражении. */
function fakeClient(failOn?: string) {
  const queries: string[] = [];
  const params: unknown[][] = [];
  const client: MigrationClient & { queries: string[]; params: unknown[][] } = {
    queries,
    params,
    async query(text: string, values?: unknown[]) {
      queries.push(text);
      params.push(values ?? []);
      if (failOn && text.includes(failOn)) throw new Error(`boom: ${failOn}`);
      return { rows: [] };
    },
  };
  return client;
}

describe('накатка: долг применяется и записывается в журнал', () => {
  it('пропущенная миграция применяется и её отметка пишется в журнал', async () => {
    const client = fakeClient();
    const entry = migration('0143_y', 90);
    const plan = planMigrations([entry], [applied(1, 'hash-0144_z', 110)]);

    const result = await applyMigrationPlan(client, plan);

    expect(result.applied).toEqual(['0143_y']);
    expect(result.skippedByOldMigrator).toEqual(['0143_y']);
    expect(result.failed).toEqual([]);
    // Сначала транзакция, потом сам SQL, потом запись в журнал миграций.
    expect(client.queries[0]).toBe('BEGIN');
    expect(client.queries.some((q) => q.includes('select 1'))).toBe(true);
    const insert = client.queries.findIndex((q) => q.includes('insert into'));
    expect(insert).toBeGreaterThan(0);
    expect(client.params[insert]).toEqual(['hash-0143_y', 90]);
    expect(client.queries[client.queries.length - 1]).toBe('COMMIT');
  });

  it('упавшая миграция откатывается, а её имя названо в ошибке', async () => {
    const client = fakeClient('select 1');
    const plan = planMigrations([migration('0145_new', 120)], []);

    await expect(applyMigrationPlan(client, plan)).rejects.toThrow(/0145_new/);
    expect(client.queries).toContain('ROLLBACK');
    expect(client.queries).not.toContain('COMMIT');
  });

  it('упавший «долг» не закрывает обычные миграции', async () => {
    const client = fakeClient('-- 0143_y');
    const journal = [migration('0143_y', 90), migration('0145_new', 120)];
    const server = [applied(1, 'hash-0144_z', 110)];
    const plan = planMigrations(journal, server);

    const result = await applyMigrationPlan(client, plan);

    expect(result.failed.map((f) => f.tag)).toEqual(['0143_y']);
    expect(result.applied).toEqual(['0145_new']);
  });
});
