import { z } from 'zod';
import { and, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { db } from '../database/db.js';
import {
  directoryNomenclatureGroups,
  directoryStockWriteOffReasons,
  directoryUnits,
} from '../database/schema.js';

/**
 * Серверные двери складских справочников (трек B, B5b-2): группы номенклатуры,
 * единицы измерения и причины списания. Таблицы строгие и pull-only для синка:
 * клиент не пушит их, а пишет через эти двери. Строка получает sync_status='pending'
 * и уезжает парку публикатором словарей (≤60 с).
 *
 * Право — `erp.dictionary.edit`: им живут шаблоны/свойства номенклатуры и им же
 * закрыт раздел «Номенклатура» в UI. Идемпотентность: точное совпадение имени
 * (для причины — ещё и кода) возвращает существующую живую строку, а не плодит дубль.
 */

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

const textOrNull = z.string().nullable().optional();
const nameSchema = z.string().trim().min(1);

const groupSchema = z.object({
  name: nameSchema,
  kind: textOrNull,
});

const unitSchema = z.object({
  name: nameSchema,
  shortCode: textOrNull,
});

const reasonSchema = z.object({
  name: nameSchema,
  code: textOrNull,
  reasonClass: textOrNull,
});

function nowMs(): number {
  return Date.now();
}

function groupRow(r: typeof directoryNomenclatureGroups.$inferSelect) {
  return {
    id: String(r.id),
    name: String(r.name),
    kind: r.kind ?? null,
    isActive: Boolean(r.isActive),
    updatedAt: Number(r.updatedAt),
  };
}

function unitRow(r: typeof directoryUnits.$inferSelect) {
  return {
    id: String(r.id),
    name: String(r.name),
    shortCode: r.shortCode ?? null,
    isActive: Boolean(r.isActive),
    updatedAt: Number(r.updatedAt),
  };
}

function reasonRow(r: typeof directoryStockWriteOffReasons.$inferSelect) {
  return {
    id: String(r.id),
    name: String(r.name),
    code: r.code ?? null,
    reasonClass: r.reasonClass ?? null,
    isActive: Boolean(r.isActive),
    updatedAt: Number(r.updatedAt),
  };
}

export async function createNomenclatureGroupStrict(
  raw: unknown,
): Promise<Result<{ row: ReturnType<typeof groupRow>; existing: boolean }>> {
  const parsed = groupSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: 'неверные поля группы номенклатуры' };
  const name = parsed.data.name;
  const existing = await db
    .select()
    .from(directoryNomenclatureGroups)
    .where(and(isNull(directoryNomenclatureGroups.deletedAt), sql`lower(${directoryNomenclatureGroups.name}) = ${name.toLowerCase()}`))
    .limit(1);
  if (existing[0]) return { ok: true, row: groupRow(existing[0]), existing: true };

  const ts = nowMs();
  const inserted = await db
    .insert(directoryNomenclatureGroups)
    .values({
      id: randomUUID() as any,
      name,
      kind: parsed.data.kind ?? null,
      isActive: true,
      metadataJson: null,
      deprecatedAt: null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
      lastServerSeq: null,
    })
    .returning();
  const row = inserted[0];
  if (!row) return { ok: false, error: 'не удалось создать группу номенклатуры' };
  return { ok: true, row: groupRow(row), existing: false };
}

export async function createUnitStrict(
  raw: unknown,
): Promise<Result<{ row: ReturnType<typeof unitRow>; existing: boolean }>> {
  const parsed = unitSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: 'неверные поля единицы измерения' };
  const name = parsed.data.name;
  const existing = await db
    .select()
    .from(directoryUnits)
    .where(and(isNull(directoryUnits.deletedAt), sql`lower(${directoryUnits.name}) = ${name.toLowerCase()}`))
    .limit(1);
  if (existing[0]) return { ok: true, row: unitRow(existing[0]), existing: true };

  const ts = nowMs();
  const inserted = await db
    .insert(directoryUnits)
    .values({
      id: randomUUID() as any,
      name,
      shortCode: parsed.data.shortCode ?? null,
      isActive: true,
      metadataJson: null,
      deprecatedAt: null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
      lastServerSeq: null,
    })
    .returning();
  const row = inserted[0];
  if (!row) return { ok: false, error: 'не удалось создать единицу измерения' };
  return { ok: true, row: unitRow(row), existing: false };
}

export async function createWriteoffReasonStrict(
  raw: unknown,
): Promise<Result<{ row: ReturnType<typeof reasonRow>; existing: boolean }>> {
  const parsed = reasonSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: 'неверные поля причины списания' };
  const name = parsed.data.name;
  const code = parsed.data.code?.trim() || null;
  const existing = await db
    .select()
    .from(directoryStockWriteOffReasons)
    .where(
      and(
        isNull(directoryStockWriteOffReasons.deletedAt),
        code
          ? sql`(lower(${directoryStockWriteOffReasons.name}) = ${name.toLowerCase()} OR upper(coalesce(${directoryStockWriteOffReasons.code}, '')) = ${code.toUpperCase()})`
          : sql`lower(${directoryStockWriteOffReasons.name}) = ${name.toLowerCase()}`,
      ),
    )
    .limit(1);
  if (existing[0]) return { ok: true, row: reasonRow(existing[0]), existing: true };

  const ts = nowMs();
  const inserted = await db
    .insert(directoryStockWriteOffReasons)
    .values({
      id: randomUUID() as any,
      name,
      code,
      reasonClass: parsed.data.reasonClass ?? null,
      isActive: true,
      metadataJson: null,
      deprecatedAt: null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
      lastServerSeq: null,
    })
    .returning();
  const row = inserted[0];
  if (!row) return { ok: false, error: 'не удалось создать причину списания' };
  return { ok: true, row: reasonRow(row), existing: false };
}
