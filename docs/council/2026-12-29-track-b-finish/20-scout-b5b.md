# Разведчик (`scout`) — B5b: складские справочники

> Факты по коду и миграциям, только чтение. Прод-данные не измерялись.

## 1. Чтение на сервере

- Универсальный читатель EAV-справочников: `backend-api/src/services/warehouseService.ts:609-681`
  (`listMasterdataLookup`: `entity_types` 610-614, `attribute_defs` 618-623, `entities` 626-630,
  `attribute_values` 635-647; подпись — первый из `name|title|label|full_name` или `code` — 660).
- Вызовы: `nomenclature_group` — `warehouseService.ts:1341`; `unit` — `:1037`, `:1183`, `:1342`;
  `stock_write_off_reason` — `:1343`.
- Резолверы id→имя: `buildLookupMap` (`:309-311`), `readLookupLabel` (`:313-…`); карты
  `groupById`/`unitById`/`writeoffReasonById` — `:1375-1377`, отдача `listWarehouseLookups` — `:1554-1595`;
  использования — `:1827,1829,1886,1888,1938,3060,3062,3173,3322,3362,5336`.
- Прямые SQL-читатели: `ensureNomenclatureGroupByName` (`:814-872`), `listMasterdataEntitiesWithAttrs`
  (`:683-716`), `upsertMasterdataEntityByTypeCode` (`:718-779`), сид и резолв причины списания
  `ensureContractWriteoffReasonSeeded` / `resolveContractWriteoffReasonId` (`:3799-3845`),
  `ensurePartNomenclatureGroup` (`:802-804`).
- Строгие образцы рядом: `listCounterpartyLookup` (`:1301-1309`), `listEngineBrandLookup` (`:1316-1324`),
  склады из `warehouse_locations` (`:1330-1352`).

## 2. Запись

- **Сервер, роуты:** `backend-api/src/routes/adminMasterdata.ts:202-211` (`POST /entities`),
  `:222-233` (`set-attr`), `:244-252` (soft-delete); всё под `blockLegacyEavWrites` (`:41-45`,
  env `MATRICA_ERP_STRICT_MODE`).
- **Сервер, сервис:** `adminMasterdataService.ts:1238-…` (`createEntity`), `:1477-…`
  (`setEntityAttribute`, гейт заморозки `:1502` через `isFrozenEavAttr`). В `shared/src/domain/eavFreeze.ts:76-95`
  заморожены только `contract`/`customer`/`engine` — для трёх складских типов и `warehouse_ref` заморозки **нет**.
- **Сервер в обход `setEntityAttribute`:** `warehouseService.ts:841-870` (группы — напрямую в
  `entities` + `attribute_values`), `:729-773` (причина списания — то же).
- **Push:** `backend-api/src/services/sync/applyPushBatch.ts:966-1043` (`entities`),
  `:1045-1255` (`attribute_defs`), `:1257-1420` (`attribute_values`); владение EAV — по типу сущности
  (`shared/src/domain/ledgerAuthz.ts:74-75`).
- **Скрипты:** `seedNomenclatureGroups.ts:91-120`, `seedNomenclatureVerifyFixture.ts:99-149`,
  `seedPortfolioDemo.ts:434-435,834-836`, `importZamenaKrBomNorms.ts:237-252` (создаёт группу через
  `createEntity` + `setEntityAttribute`).
- **Клиент:** quick-create `NomenclatureDetailsPage.tsx:156-169` (вызовы `:830` группа, `:860` единица,
  `:901` марка, `:942` и `:1436` — `warehouse_ref`); пресет `masterdataClassicPreset.ts:32-55` (`unit`),
  `:143-155` (`warehouse_ref`), `:158-172` (`nomenclature_group`), `:192-208` (`stock_write_off_reason`),
  запись `:309-341`, запуск `AdminPage.tsx:1033-1043`; `AdminPage.tsx:505-515` (`createLookupEntity`),
  `:134-146` (типы `warehouse_ref`/`workshop_ref` скрыты из списка), `:1289` (generic `lookupCreate`);
  локальные EAV-читатели подписей `electron-app/src/main/services/erpService.ts:140-141,270,776-778`.

## 3. Внешние ключи на `entities.id`

- `erp_nomenclature.group_id` — `backend-api/drizzle/0035_flawless_the_leader.sql:6` (колонка), `:20` (FK),
  `:35` (индекс); схема `backend-api/src/database/schema.ts:1553`, индекс `:1598`.
- `erp_nomenclature.unit_id` — `0035…sql:7`, `:26` (FK); схема `schema.ts:1554`.
- Других строгих таблиц с FK на `entities.id` для этих типов **нет**; причина списания в документах —
  строка в JSON (`warehouseService.ts:1385-1404`, `:1422`), не FK; ссылок на `warehouse_ref` в строгих
  таблицах нет.

## 4. Строгих таблиц-кандидатов нет

Искали `pgTable(` в `schema.ts` и `CREATE TABLE` по всем `backend-api/drizzle/*.sql`; в контракте синка
(`shared/src/sync/tables.ts`), реестре (`shared/src/sync/registry.ts`), владении (`shared/src/domain/ledgerAuthz.ts`)
и доменах (`shared/src/domain/syncTableDomains.ts`) для групп/единиц/причин списания **нет записей** —
есть только `warehouse_locations`, `directory_engine_brands`, `directory_services`.

## 5. `warehouse_ref` создаётся клиентом в трёх местах

1. `NomenclatureDetailsPage.tsx:942` — поле «Склад по умолчанию».
2. `NomenclatureDetailsPage.tsx:1436` — блок экземпляра, поле «Склад».
3. `masterdataClassicPreset.ts:143-155` — пресет «Склады» (4 записи), запуск `AdminPage.tsx:1033-1043`.

Серверных писателей `warehouse_ref` нет; источник правды по складам — `warehouse_locations`
(`warehouseService.ts:1330-1352`).

## 6. Образцы перевода

- Миграции: `0083_engine_brands_mirror_flip.sql` (бэкфилл 18-37, триггеры 60-129, перевес FK 132-166),
  `0102_dictionary_mirrors_sync_columns.sql` (sync-колонки 27-31, pending 37, гард 185-244),
  `0164_directory_services_mirror.sql`.
- Публикатор: `dictionarySyncPublisherService.ts:107-131` (маппинг), `:259-286` (pending → `writeSyncChanges`),
  `:301-307` (таймер).
- Владение и домены: `ledgerAuthz.ts:97-104`, `syncTableDomains.ts:87,94,95`,
  `backend-api/src/services/sync/syncUnpublishedRowsGuard.ts:153-154`.
- Клиентская реплика: `electron-app/drizzle/0024|0029|0046`, DDL-паритет
  `electron-app/src/main/database/migrate.ts:368-394`, `android-app/src/db/migrate.ts:259-285`,
  `client-core/src/db/migrate.ts:259-285`.

## Не проверено

Живые данные прод-БД (дубли групп, «призрачные» строки `warehouse_ref`), атрибуты единиц измерения
кроме `name`/`code`.
