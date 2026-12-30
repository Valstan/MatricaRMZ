import 'dotenv/config';

import { isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { db, pool } from '../database/db.js';
import { directoryNomenclatureGroups } from '../database/schema.js';

const GROUPS: Array<{ name: string; kind: string }> = [
  { name: 'Производство · Готовая продукция (двигатели)', kind: 'Продукция' },
  { name: 'Производство · Сборочные единицы (узлы)', kind: 'Продукция' },
  { name: 'Производство · Детали собственного изготовления', kind: 'Продукция' },
  { name: 'Закупка · Покупные детали и комплектующие', kind: 'Закупка' },
  { name: 'Закупка · Инструмент и оснастка', kind: 'Закупка' },
  { name: 'Закупка · Материалы и сырьё', kind: 'Закупка' },
  { name: 'Закупка · Расходные материалы', kind: 'Закупка' },
  { name: 'Закупка · Товары', kind: 'Закупка' },
  { name: 'Услуги · Собственные', kind: 'Услуги' },
  { name: 'Услуги · Подрядчиков', kind: 'Услуги' },
];

async function main() {
  const ts = Date.now();
  // B5b-2: группы номенклатуры — строгая таблица (EAV-коды name/kind заморожены).
  const existingRows = await db
    .select({ name: directoryNomenclatureGroups.name })
    .from(directoryNomenclatureGroups)
    .where(isNull(directoryNomenclatureGroups.deletedAt));
  const existingNames = new Set(existingRows.map((row) => String(row.name ?? '').trim()).filter(Boolean));

  let created = 0;
  for (const group of GROUPS) {
    if (existingNames.has(group.name)) continue;
    await db.insert(directoryNomenclatureGroups).values({
      id: randomUUID() as any,
      name: group.name,
      kind: group.kind,
      isActive: true,
      metadataJson: null,
      deprecatedAt: null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
      lastServerSeq: null,
    });
    existingNames.add(group.name);
    created += 1;
  }

  console.log(`[группы номенклатуры] обработано=${GROUPS.length}, создано=${created}, уже существовало=${GROUPS.length - created}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
