import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  AttributeDataType,
  ENGINE_INTERNAL_NUMBER_CODE,
  ENGINE_INTERNAL_NUMBER_YEAR_CODE,
  ENGINE_RESERVATION_CODE,
  EntityTypeCode,
  STATUS_CODES,
  STATUS_LABELS,
  statusDateCode,
} from '@matricarmz/shared';
import { attributeDefs, entityTypes } from './schema.js';

function nowMs() {
  return Date.now();
}

export async function seedIfNeeded(db: BetterSQLite3Database) {
  const ts = nowMs();

  async function ensureEntityType(code: string, name: string): Promise<string> {
    const existing = await db.select().from(entityTypes).where(eq(entityTypes.code, code)).limit(1);
    if (existing[0]) {
      // Не перетираем пользовательские названия. Обновляем только если:
      // - имя пустое, или
      // - это старое системное имя (из прошлых seed).
      const currentName = String(existing[0].name ?? '').trim();
      const nextName = String(name ?? '').trim();
      const shouldUpdate =
        !currentName ||
        (code === EntityTypeCode.Product && (currentName === 'Товары (номенклатура)' || currentName === 'Товары/услуги')) ||
        (code === EntityTypeCode.Customer && (currentName === 'Заказчик' || currentName === 'Заказчики'));

      if (shouldUpdate && currentName !== nextName) {
        await db
          .update(entityTypes)
          .set({ name: nextName, updatedAt: ts, syncStatus: 'pending' })
          .where(eq(entityTypes.id, existing[0].id));
      }
      return existing[0].id;
    }

    const id = randomUUID();
    await db.insert(entityTypes).values({
      id,
      code,
      name,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
    });
    return id;
  }

  const engineTypeId = await ensureEntityType(EntityTypeCode.Engine, 'Двигатель');
  const engineBrandTypeId = await ensureEntityType(EntityTypeCode.EngineBrand, 'Марка двигателя');
  const customerTypeId = await ensureEntityType(EntityTypeCode.Customer, 'Контрагенты');
  const contractTypeId = await ensureEntityType(EntityTypeCode.Contract, 'Контракт');
  const workOrderTypeId = await ensureEntityType(EntityTypeCode.WorkOrder, 'Наряд');
  const workshopTypeId = await ensureEntityType(EntityTypeCode.Workshop, 'Цех');
  const sectionTypeId = await ensureEntityType(EntityTypeCode.Section, 'Участок');
  const departmentTypeId = await ensureEntityType(EntityTypeCode.Department, 'Подразделение / служба');
  const productTypeId = await ensureEntityType(EntityTypeCode.Product, 'Продукты');
  const serviceTypeId = await ensureEntityType(EntityTypeCode.Service, 'Услуги');
  const nomenclatureTypeId = await ensureEntityType(EntityTypeCode.Nomenclature, 'Номенклатура');
  const categoryTypeId = await ensureEntityType(EntityTypeCode.Category, 'Категории');
  const employeeTypeId = await ensureEntityType(EntityTypeCode.Employee, 'Сотрудник');
  const unitTypeId = await ensureEntityType(EntityTypeCode.Unit, 'Единицы измерения');
  const storeTypeId = await ensureEntityType(EntityTypeCode.Store, 'Магазины');
  const engineNodeTypeId = await ensureEntityType(EntityTypeCode.EngineNode, 'Узлы двигателя');
  const linkFieldRuleTypeId = await ensureEntityType(EntityTypeCode.LinkFieldRule, 'Подсказки link-полей');
  const engineBrandGroupTypeId = await ensureEntityType(EntityTypeCode.EngineBrandGroup, 'Группы марок двигателей');
  const uiScreenTypeId = await ensureEntityType(EntityTypeCode.UiScreen, 'Экраны оператора');
  // Изделие (продукция) — заказ владельца 09.12.2026: отдельный тип карточки
  // рядом с двигателем. Свой код `product_item`, а не `product` — тот занят
  // номенклатурой/товарами.
  //
  // Тип регистрируется БЕЗ атрибутов: данные изделия лежат в строгой таблице
  // `erp_product_cards` (EAV под заморожкой, AGENTS.md §EAV). Нужен только сам
  // тип — по нему отчёты отделяют изделия от двигателей.
  await ensureEntityType(EntityTypeCode.ProductItem, 'Изделие');

  async function ensureAttrDef(
    entityTypeId: string,
    code: string,
    name: string,
    dataType: string,
    sortOrder: number,
    metaJson?: string | null,
  ) {
    const found = await db
      .select()
      .from(attributeDefs)
      .where(and(eq(attributeDefs.entityTypeId, entityTypeId), eq(attributeDefs.code, code)))
      .limit(1);
    if (found[0]) {
      const currentName = String(found[0].name ?? '').trim();
      const nextName = String(name ?? '').trim();

      // metaJson обновляем только если у текущего нет target'а, а у нас он есть.
      const currentMeta = found[0].metaJson ? String(found[0].metaJson) : null;
      const nextMeta = metaJson ?? null;

      const needsNameUpdate = !currentName && currentName !== nextName;
      const needsMetaUpdate = !!nextMeta && (!currentMeta || !currentMeta.includes('"linkTargetTypeCode"'));

      if (needsNameUpdate || needsMetaUpdate) {
        await db
          .update(attributeDefs)
          .set({
            ...(needsNameUpdate ? { name: nextName } : {}),
            ...(needsMetaUpdate ? { metaJson: nextMeta } : {}),
            updatedAt: ts,
            syncStatus: 'pending',
          })
          .where(eq(attributeDefs.id, found[0].id));
      }

      return found[0].id;
    }

    const id = randomUUID();
    await db.insert(attributeDefs).values({
      id,
      entityTypeId,
      code,
      name,
      dataType,
      isRequired: false,
      sortOrder,
      metaJson: metaJson ?? null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'pending',
    });
    return id;
  }

  // Минимальные поля для MVP (гибкая структура будет расширяться).
  await ensureAttrDef(engineTypeId, 'engine_number', 'Номер двигателя', AttributeDataType.Text, 10);
  // Внутренний номер регистрируем в seed, а не только в карточке (ensureAttributeDefs):
  // список двигателей читает def напрямую и до первого открытия карточки показывал бы пусто.
  await ensureAttrDef(engineTypeId, ENGINE_INTERNAL_NUMBER_CODE, 'Внутренний номер', AttributeDataType.Text, 15);
  await ensureAttrDef(engineTypeId, ENGINE_INTERNAL_NUMBER_YEAR_CODE, 'Год внутреннего номера', AttributeDataType.Number, 16);
  // Резерв пишет только сервер; здесь def нужен, чтобы список двигателей читал замок
  // у роли `engineer` — у неё нет masterdata.edit, и ensureAttributeDefs карточки не сработает.
  await ensureAttrDef(engineTypeId, ENGINE_RESERVATION_CODE, 'Резерв двигателя', AttributeDataType.Json, 95);
  await ensureAttrDef(engineTypeId, 'engine_brand', 'Марка двигателя', AttributeDataType.Text, 20);
  await ensureAttrDef(engineTypeId, 'arrival_date', 'Дата прихода', AttributeDataType.Date, 25);
  for (const code of STATUS_CODES) {
    await ensureAttrDef(
      engineTypeId,
      statusDateCode(code),
      `Дата ${STATUS_LABELS[code]}`,
      AttributeDataType.Date,
      41 + STATUS_CODES.indexOf(code) * 2,
    );
  }
  // Переоборудование статуса в «Утиль» (2026-07-15): у существующих БД defs (флаг из
  // карточки + дата из seed) уже заведены под старым именем, а ensureAttrDef /
  // ensureAttributeDefs непустые имена не трогают — правим точечно.
  const legacyReworkNames: Array<[string, string, string]> = [
    ['status_rework_sent', 'Отправлен заказчику на перекомплектацию', STATUS_LABELS.status_rework_sent],
    [
      statusDateCode('status_rework_sent'),
      'Дата Отправлен заказчику на перекомплектацию',
      `Дата ${STATUS_LABELS.status_rework_sent}`,
    ],
  ];
  for (const [code, oldName, newName] of legacyReworkNames) {
    await db
      .update(attributeDefs)
      .set({ name: newName, updatedAt: ts, syncStatus: 'pending' })
      .where(
        and(
          eq(attributeDefs.entityTypeId, engineTypeId),
          eq(attributeDefs.code, code),
          eq(attributeDefs.name, oldName),
        ),
      );
  }
  await ensureAttrDef(
    engineTypeId,
    'engine_brand_id',
    'Марка двигателя (справочник)',
    AttributeDataType.Link,
    25,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.EngineBrand }),
  );
  await ensureAttrDef(engineTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Engine master-data links (минимально, чтобы начать привязку).
  await ensureAttrDef(engineTypeId, 'customer_id', 'Заказчик', AttributeDataType.Link, 30, JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Customer }));
  await ensureAttrDef(engineTypeId, 'contract_id', 'Контракт', AttributeDataType.Link, 40, JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Contract }));
  await ensureAttrDef(engineTypeId, 'work_order_id', 'Наряд', AttributeDataType.Link, 50, JSON.stringify({ linkTargetTypeCode: EntityTypeCode.WorkOrder }));
  await ensureAttrDef(engineTypeId, 'workshop_id', 'Цех', AttributeDataType.Link, 60, JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Workshop }));
  await ensureAttrDef(engineTypeId, 'section_id', 'Участок', AttributeDataType.Link, 70, JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Section }));

  // Common attachments for all master-data entities (универсально, чтобы "везде" можно было прикреплять файлы).
  // Группы марок двигателей: название + описание характеристик + список марок (json-массив id,
  // как engine_brand_ids у услуг). Марка может входить в несколько групп (снимок при привязке детали).
  await ensureAttrDef(engineBrandGroupTypeId, 'name', 'Название', AttributeDataType.Text, 10);
  await ensureAttrDef(engineBrandGroupTypeId, 'description', 'Описание', AttributeDataType.Text, 20);
  await ensureAttrDef(
    engineBrandGroupTypeId,
    'engine_brand_ids',
    'Марки двигателей',
    AttributeDataType.Json,
    30,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.EngineBrand, multi: true }),
  );

  // Category (global tree)
  await ensureAttrDef(categoryTypeId, 'name', 'Название', AttributeDataType.Text, 10);
  await ensureAttrDef(
    categoryTypeId,
    'parent_id',
    'Родительская категория',
    AttributeDataType.Link,
    20,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );

  // EngineBrand (марки двигателя) — имя + описание + единые вложения (тема F).
  await ensureAttrDef(engineBrandTypeId, 'name', 'Название', AttributeDataType.Text, 10);
  await ensureAttrDef(engineBrandTypeId, 'description', 'Описание', AttributeDataType.Text, 20);
  await ensureAttrDef(
    engineBrandTypeId,
    'category_id',
    'Категория',
    AttributeDataType.Link,
    15,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );
  await ensureAttrDef(engineBrandTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Customer
  await ensureAttrDef(customerTypeId, 'name', 'Название', AttributeDataType.Text, 10);
  await ensureAttrDef(customerTypeId, 'inn', 'ИНН', AttributeDataType.Text, 20);
  await ensureAttrDef(customerTypeId, 'kpp', 'КПП', AttributeDataType.Text, 30);
  await ensureAttrDef(customerTypeId, 'address', 'Адрес', AttributeDataType.Text, 40);
  await ensureAttrDef(customerTypeId, 'phone', 'Телефон', AttributeDataType.Text, 50);
  await ensureAttrDef(customerTypeId, 'email', 'Email', AttributeDataType.Text, 60);
  await ensureAttrDef(
    customerTypeId,
    'category_id',
    'Категория',
    AttributeDataType.Link,
    35,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );
  await ensureAttrDef(customerTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Contract (link to customer)
  await ensureAttrDef(contractTypeId, 'number', 'Номер договора', AttributeDataType.Text, 10);
  await ensureAttrDef(contractTypeId, 'date', 'Дата договора', AttributeDataType.Date, 20);
  await ensureAttrDef(contractTypeId, 'internal_number', 'Внутренний номер', AttributeDataType.Text, 25);
  await ensureAttrDef(
    contractTypeId,
    'engine_brand_id',
    'Марка двигателя',
    AttributeDataType.Link,
    27,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.EngineBrand }),
  );
  await ensureAttrDef(contractTypeId, 'customer_id', 'Заказчик', AttributeDataType.Link, 30, JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Customer }));
  await ensureAttrDef(contractTypeId, 'engine_count_items', 'Количество двигателей (детализация)', AttributeDataType.Json, 40);
  await ensureAttrDef(contractTypeId, 'engine_count_total', 'Количество двигателей (итого)', AttributeDataType.Number, 45);
  await ensureAttrDef(contractTypeId, 'contract_amount_rub', 'Сумма контракта (₽)', AttributeDataType.Number, 50);
  await ensureAttrDef(contractTypeId, 'unit_price_rub', 'Цена за единицу (₽)', AttributeDataType.Number, 55);
  await ensureAttrDef(
    contractTypeId,
    'category_id',
    'Категория',
    AttributeDataType.Link,
    35,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );
  await ensureAttrDef(contractTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Units
  await ensureAttrDef(unitTypeId, 'name', 'Название', AttributeDataType.Text, 10);

  // Stores
  await ensureAttrDef(storeTypeId, 'name', 'Наименование', AttributeDataType.Text, 10);
  await ensureAttrDef(storeTypeId, 'address', 'Адрес', AttributeDataType.Text, 20);
  await ensureAttrDef(storeTypeId, 'inn', 'ИНН', AttributeDataType.Text, 30);
  await ensureAttrDef(storeTypeId, 'phone', 'Телефон', AttributeDataType.Text, 40);
  await ensureAttrDef(storeTypeId, 'email', 'Email', AttributeDataType.Text, 50);

  // Engine nodes
  await ensureAttrDef(engineNodeTypeId, 'name', 'Наименование', AttributeDataType.Text, 10);

  // Work order (link to contract)
  await ensureAttrDef(workOrderTypeId, 'number', 'Номер наряда', AttributeDataType.Text, 10);
  await ensureAttrDef(workOrderTypeId, 'date', 'Дата наряда', AttributeDataType.Date, 20);
  await ensureAttrDef(workOrderTypeId, 'contract_id', 'Контракт', AttributeDataType.Link, 30, JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Contract }));
  await ensureAttrDef(
    workOrderTypeId,
    'category_id',
    'Категория',
    AttributeDataType.Link,
    35,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );
  await ensureAttrDef(workOrderTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Workshop / Section
  await ensureAttrDef(workshopTypeId, 'name', 'Название', AttributeDataType.Text, 10);
  await ensureAttrDef(
    workshopTypeId,
    'category_id',
    'Категория',
    AttributeDataType.Link,
    15,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );
  await ensureAttrDef(workshopTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);
  await ensureAttrDef(sectionTypeId, 'name', 'Название', AttributeDataType.Text, 10);
  await ensureAttrDef(sectionTypeId, 'workshop_id', 'Цех', AttributeDataType.Link, 20, JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Workshop }));
  await ensureAttrDef(
    sectionTypeId,
    'category_id',
    'Категория',
    AttributeDataType.Link,
    25,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );
  await ensureAttrDef(sectionTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Department (подразделение / служба)
  await ensureAttrDef(departmentTypeId, 'name', 'Название', AttributeDataType.Text, 10);
  await ensureAttrDef(
    departmentTypeId,
    'category_id',
    'Категория',
    AttributeDataType.Link,
    15,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );
  await ensureAttrDef(departmentTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Products (номенклатура)
  await ensureAttrDef(productTypeId, 'name', 'Наименование', AttributeDataType.Text, 10);
  await ensureAttrDef(productTypeId, 'unit', 'Единица измерения', AttributeDataType.Text, 20);
  await ensureAttrDef(
    productTypeId,
    'category_id',
    'Категория',
    AttributeDataType.Link,
    30,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );
  await ensureAttrDef(productTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Warehouse nomenclature (единый каталог ТМЦ)
  await ensureAttrDef(nomenclatureTypeId, 'code', 'Код / артикул', AttributeDataType.Text, 10);
  await ensureAttrDef(nomenclatureTypeId, 'name', 'Наименование', AttributeDataType.Text, 20);
  await ensureAttrDef(nomenclatureTypeId, 'item_type', 'Тип номенклатуры', AttributeDataType.Text, 30);
  await ensureAttrDef(
    nomenclatureTypeId,
    'group_id',
    'Номенклатурная группа',
    AttributeDataType.Link,
    40,
    JSON.stringify({ linkTargetTypeCode: 'nomenclature_group' }),
  );
  await ensureAttrDef(
    nomenclatureTypeId,
    'unit_id',
    'Единица измерения',
    AttributeDataType.Link,
    50,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Unit }),
  );
  await ensureAttrDef(
    nomenclatureTypeId,
    'default_warehouse_id',
    'Склад по умолчанию',
    AttributeDataType.Link,
    60,
    JSON.stringify({ linkTargetTypeCode: 'warehouse_ref' }),
  );
  await ensureAttrDef(nomenclatureTypeId, 'barcode', 'Штрихкод', AttributeDataType.Text, 70);
  await ensureAttrDef(nomenclatureTypeId, 'min_stock', 'Мин. остаток', AttributeDataType.Number, 80);
  await ensureAttrDef(nomenclatureTypeId, 'max_stock', 'Макс. остаток', AttributeDataType.Number, 90);
  await ensureAttrDef(nomenclatureTypeId, 'spec_json', 'Характеристики', AttributeDataType.Json, 100);
  await ensureAttrDef(nomenclatureTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Services
  await ensureAttrDef(serviceTypeId, 'name', 'Наименование', AttributeDataType.Text, 10);
  await ensureAttrDef(serviceTypeId, 'unit', 'Единица измерения', AttributeDataType.Text, 20);
  await ensureAttrDef(serviceTypeId, 'price', 'Цена, ₽', AttributeDataType.Number, 25);
  await ensureAttrDef(
    serviceTypeId,
    'category_id',
    'Категория',
    AttributeDataType.Link,
    30,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );
  await ensureAttrDef(serviceTypeId, 'part_ids', 'Привязка к деталям', AttributeDataType.Json, 35);
  await ensureAttrDef(serviceTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Employee
  await ensureAttrDef(employeeTypeId, 'last_name', 'Фамилия', AttributeDataType.Text, 10);
  await ensureAttrDef(employeeTypeId, 'first_name', 'Имя', AttributeDataType.Text, 20);
  await ensureAttrDef(employeeTypeId, 'middle_name', 'Отчество', AttributeDataType.Text, 30);
  await ensureAttrDef(employeeTypeId, 'full_name', 'ФИО', AttributeDataType.Text, 40);
  await ensureAttrDef(employeeTypeId, 'personnel_number', 'Табельный номер', AttributeDataType.Text, 45);
  await ensureAttrDef(employeeTypeId, 'birth_date', 'Дата рождения', AttributeDataType.Date, 48);
  await ensureAttrDef(employeeTypeId, 'role', 'Должность', AttributeDataType.Text, 50);
  await ensureAttrDef(employeeTypeId, 'employment_status', 'Статус (работает/уволен)', AttributeDataType.Text, 55);
  await ensureAttrDef(employeeTypeId, 'hire_date', 'Дата приема на работу', AttributeDataType.Date, 56);
  await ensureAttrDef(employeeTypeId, 'termination_date', 'Дата увольнения', AttributeDataType.Date, 57);
  await ensureAttrDef(
    employeeTypeId,
    'category_id',
    'Категория',
    AttributeDataType.Link,
    58,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Category }),
  );
  await ensureAttrDef(
    employeeTypeId,
    'department_id',
    'Подразделение',
    AttributeDataType.Link,
    60,
    JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Department }),
  );
  await ensureAttrDef(employeeTypeId, 'section_id', 'Участок', AttributeDataType.Link, 70, JSON.stringify({ linkTargetTypeCode: EntityTypeCode.Section }));
  await ensureAttrDef(employeeTypeId, 'transfers', 'Переводы', AttributeDataType.Json, 80);
  await ensureAttrDef(employeeTypeId, 'attachments', 'Вложения', AttributeDataType.Json, 9990);

  // Link field rules (admin-managed suggestions)
  await ensureAttrDef(linkFieldRuleTypeId, 'field_name', 'Название поля', AttributeDataType.Text, 10);
  await ensureAttrDef(linkFieldRuleTypeId, 'target_type_code', 'Код справочника', AttributeDataType.Text, 20);
  await ensureAttrDef(linkFieldRuleTypeId, 'priority', 'Приоритет', AttributeDataType.Number, 30);
  await ensureAttrDef(linkFieldRuleTypeId, 'note', 'Комментарий', AttributeDataType.Text, 40);

  // UI builder (docs/plans/ui-builder-pilot-2026-07.md): operator-built screens.
  await ensureAttrDef(uiScreenTypeId, 'name', 'Название', AttributeDataType.Text, 10);
  await ensureAttrDef(uiScreenTypeId, 'spec_json', 'Спецификация экрана', AttributeDataType.Json, 20);
  await ensureAttrDef(uiScreenTypeId, 'section_id', 'Раздел доступа', AttributeDataType.Text, 30);
  await ensureAttrDef(uiScreenTypeId, 'created_by', 'Автор (логин)', AttributeDataType.Text, 40);
}


