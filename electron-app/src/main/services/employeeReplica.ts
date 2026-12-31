import { and, asc, eq, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import type { EntityDetails } from '@matricarmz/shared';

import { attributeDefs, attributeValues, employees, entities, entityTypes } from '../database/schema.js';

/**
 * Клиентская реплика HR-карточки (B6.1a/B6.1b). Пока писатели ещё идут в EAV,
 * после локальной записи зеркалим строку employees из локального EAV, чтобы
 * читатели не видели отставание до round-trip; сервер то же делает триггерами 0177.
 */

type EmployeeRow = typeof employees.$inferSelect;

function safeJsonParse(value: string | null): unknown {
  if (value == null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function textOrNull(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
}

function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function uuidOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

export async function employeeTypeId(db: BetterSQLite3Database): Promise<string | null> {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, 'employee'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

export async function isEmployeeTypeId(db: BetterSQLite3Database, typeId: string): Promise<boolean> {
  const rows = await db
    .select({ code: entityTypes.code })
    .from(entityTypes)
    .where(eq(entityTypes.id, String(typeId)))
    .limit(1);
  return String(rows[0]?.code ?? '') === 'employee';
}

export async function isEmployeeEntity(db: BetterSQLite3Database, entityId: string): Promise<boolean> {
  const rows = await db.select().from(entities).where(eq(entities.id, String(entityId))).limit(1);
  const row = rows[0];
  if (!row) return false;
  return isEmployeeTypeId(db, String(row.typeId));
}

export async function mirrorEmployeeReplicaFromEav(
  db: BetterSQLite3Database,
  entityId: string,
): Promise<void> {
  const id = String(entityId);
  const entityRows = await db.select().from(entities).where(eq(entities.id, id)).limit(1);
  const ent = entityRows[0];
  if (!ent || !(await isEmployeeTypeId(db, String(ent.typeId)))) return;

  const values = await db
    .select({ code: attributeDefs.code, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .innerJoin(attributeDefs, eq(attributeDefs.id, attributeValues.attributeDefId))
    .where(and(eq(attributeValues.entityId, id), isNull(attributeValues.deletedAt)))
    .orderBy(asc(attributeValues.updatedAt));
  const parsed = new Map<string, unknown>();
  const raw = new Map<string, string | null>();
  for (const v of values) {
    const code = String(v.code ?? '');
    if (!code) continue;
    const valueJson = v.valueJson == null ? null : String(v.valueJson);
    raw.set(code, valueJson);
    parsed.set(code, safeJsonParse(valueJson));
  }
  const text = (code: string) => textOrNull(parsed.get(code));
  const num = (code: string) => numOrNull(parsed.get(code));
  const uid = (code: string) => uuidOrNull(parsed.get(code));
  const json = (code: string) => raw.get(code) ?? null;
  const ts = Number(ent.updatedAt ?? Date.now());
  const row = {
    id,
    lastName: text('last_name'),
    firstName: text('first_name'),
    middleName: text('middle_name'),
    fullName: text('full_name'),
    role: text('role'),
    employmentStatus: text('employment_status'),
    birthDate: num('birth_date'),
    hireDate: num('hire_date'),
    terminationDate: num('termination_date'),
    personnelNumber: text('personnel_number'),
    workshopId: uid('workshop_id'),
    departmentId: uid('department_id'),
    categoryId: uid('category_id'),
    sectionId: uid('section_id'),
    ceh: num('ceh'),
    attachmentsJson: json('attachments'),
    transfersJson: json('transfers'),
    ppeSizeClothes: text('ppe_size_clothes'),
    ppeHeight: text('ppe_height'),
    ppeSizeShoes: text('ppe_size_shoes'),
    telegramLogin: text('telegram_login'),
    maxLogin: text('max_login'),
    mergedInto: uid('merged_into'),
    createdAt: Number(ent.createdAt ?? ts),
    updatedAt: ts,
    deletedAt: ent.deletedAt == null ? null : Number(ent.deletedAt),
    syncStatus: 'synced',
  };
  await db
    .insert(employees)
    .values({ ...row, lastServerSeq: null })
    .onConflictDoUpdate({
      target: employees.id,
      set: {
        lastName: row.lastName,
        firstName: row.firstName,
        middleName: row.middleName,
        fullName: row.fullName,
        role: row.role,
        employmentStatus: row.employmentStatus,
        birthDate: row.birthDate,
        hireDate: row.hireDate,
        terminationDate: row.terminationDate,
        personnelNumber: row.personnelNumber,
        workshopId: row.workshopId,
        departmentId: row.departmentId,
        categoryId: row.categoryId,
        sectionId: row.sectionId,
        ceh: row.ceh,
        attachmentsJson: row.attachmentsJson,
        transfersJson: row.transfersJson,
        ppeSizeClothes: row.ppeSizeClothes,
        ppeHeight: row.ppeHeight,
        ppeSizeShoes: row.ppeSizeShoes,
        telegramLogin: row.telegramLogin,
        maxLogin: row.maxLogin,
        mergedInto: row.mergedInto,
        updatedAt: row.updatedAt,
        deletedAt: row.deletedAt,
        syncStatus: 'synced',
      },
    });
}

export function employeeAttributesFromRow(row: EmployeeRow): Record<string, unknown> {
  return {
    last_name: row.lastName ?? null,
    first_name: row.firstName ?? null,
    middle_name: row.middleName ?? null,
    full_name: row.fullName ?? null,
    role: row.role ?? null,
    employment_status: row.employmentStatus ?? null,
    birth_date: row.birthDate ?? null,
    hire_date: row.hireDate ?? null,
    termination_date: row.terminationDate ?? null,
    personnel_number: row.personnelNumber ?? null,
    workshop_id: row.workshopId ?? null,
    department_id: row.departmentId ?? null,
    category_id: row.categoryId ?? null,
    section_id: row.sectionId ?? null,
    ceh: row.ceh ?? null,
    attachments: row.attachmentsJson == null ? null : safeJsonParse(row.attachmentsJson),
    transfers: row.transfersJson == null ? null : safeJsonParse(row.transfersJson),
    ppe_size_clothes: row.ppeSizeClothes ?? null,
    ppe_height: row.ppeHeight ?? null,
    ppe_size_shoes: row.ppeSizeShoes ?? null,
    telegram_login: row.telegramLogin ?? null,
    max_login: row.maxLogin ?? null,
    merged_into: row.mergedInto ?? null,
  };
}

export async function getEmployeeDetailsReplica(
  db: BetterSQLite3Database,
  entityId: string,
  fallbackTypeId?: string,
): Promise<EntityDetails | null> {
  const rows = await db.select().from(employees).where(eq(employees.id, String(entityId))).limit(1);
  const row = rows[0];
  if (!row) return null;
  const typeId = (await employeeTypeId(db)) ?? fallbackTypeId ?? '';
  return {
    id: String(row.id),
    typeId,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    deletedAt: row.deletedAt == null ? null : Number(row.deletedAt),
    syncStatus: String(row.syncStatus),
    attributes: employeeAttributesFromRow(row),
  };
}
