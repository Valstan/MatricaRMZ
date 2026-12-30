import { and, eq, isNull } from 'drizzle-orm';

import { AttributeDataType, EntityTypeCode } from '@matricarmz/shared';

import { db } from '../database/db.js';
import { attributeDefs, directoryCategories, entityTypes } from '../database/schema.js';
import { createDirectoryCategory } from '../services/directoryCategoryStrictService.js';
import { upsertAttributeDef, upsertEntityType } from '../services/adminMasterdataService.js';

const ACTOR = { id: '', username: 'system' };

async function ensureEntityType(code: string, name: string) {
  const existing = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, code), isNull(entityTypes.deletedAt)))
    .limit(1);
  if (existing[0]) return String(existing[0].id);
  const r = await upsertEntityType(ACTOR, { code, name });
  if (!r.ok || !r.id) throw new Error(`Не удалось создать тип сущности: ${code}`);
  return r.id;
}

async function ensureAttrDef(entityTypeId: string, code: string, name: string, dataType: string, sortOrder: number, metaJson?: string | null) {
  const existing = await db
    .select({ id: attributeDefs.id })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, entityTypeId as any), eq(attributeDefs.code, code), isNull(attributeDefs.deletedAt)))
    .limit(1);
  if (existing[0]) return String(existing[0].id);
  const r = await upsertAttributeDef(ACTOR, {
    entityTypeId,
    code,
    name,
    dataType,
    sortOrder,
    metaJson: metaJson ?? null,
  });
  if (!r.ok || !r.id) throw new Error(`Не удалось создать определение атрибута: ${entityTypeId} ${code}`);
  return r.id;
}

async function findCategoryByName(name: string) {
  const rows = await db
    .select({ id: directoryCategories.id })
    .from(directoryCategories)
    .where(and(eq(directoryCategories.name, name), isNull(directoryCategories.deletedAt)))
    .limit(1);
  return rows[0] ? String(rows[0].id) : null;
}

async function ensureCategory(name: string, parentId?: string | null) {
  const existing = await findCategoryByName(name);
  if (existing) return existing;
  const created = await createDirectoryCategory({ name, ...(parentId ? { parentId } : {}) }, ACTOR);
  if (!created.ok) throw new Error(`Не удалось создать категорию: ${name}`);
  return created.row.id;
}

async function main() {
  // B5d: категории живут в строгой directory_categories; EAV-тип и его дефы остаются
  // метаданными карточки (AdminPage), значения туда больше не пишутся.
  const categoryTypeId = await ensureEntityType(EntityTypeCode.Category, 'Категории');
  await ensureAttrDef(categoryTypeId, 'name', 'Название', AttributeDataType.Text, 10);
  await ensureAttrDef(
    categoryTypeId,
    'parent_id',
    'Родительская категория',
    AttributeDataType.Link,
    20,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );

  const base = ['Детали', 'Двигатели', 'Канцтовары'];
  const created: string[] = [];
  for (const name of base) {
    const id = await ensureCategory(name, null);
    created.push(id);
  }

  console.log(JSON.stringify({ ok: true, created }));
}

main().catch((e) => {
  console.error(JSON.stringify({ ok: false, error: String(e) }));
  process.exit(1);
});
