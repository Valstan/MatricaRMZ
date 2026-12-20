# Глобальная линза: склад продукции (вариант А)

> Первая линза совета. Вопрос: **есть ли уже готовый глобальный обработчик, который делает это?**
> Не «можно ли сделать», а «уже сделано ли — и где».

**Где искал (источники поиска):**

| Источник | Что нашёл |
|---|---|
| Реестр глобальных модулей (`docs/GLOBAL_MODULES.md`) | **Склада в реестре НЕТ** — есть только `shared/src/domain/productCard.ts` (вид экземпляра, `GLOBAL_MODULES.md:29`) и сценарий создания позиции номенклатуры (`renderer/.../nomenclatureCreateScenario.ts`, строка 47). Отдельной строки «склад» нет ⇒ реестр отстаёт от кода |
| `docs/CODEBASE_MAP.md` | строки про склад/номенклатуру/зеркала — в строке «Карточка продукции» упомянут серверный `services/warehouseService.ts` (`ensureEngineBrandNomenclatureMirror` — зеркало марки) |
| Кит домена (`shared/src/domain/*`) | **`shared/src/domain/warehouse.ts`** — домен склада: `NomenclatureItemType` (`:3`), `StockMovementType` (`:79`), `StockDirection` (`:110`), `WarehouseDirectoryKind` (`:149`), `WarehouseDocumentType` (`:397`), `WarehouseDocumentWorkflowStatus` (`:445`), `WarehouseIncomingSourceType` (`:276`), зеркальные маркеры `WAREHOUSE_NOMENCLATURE_SPEC_SOURCE_PART` (`:160`) и `..._ENGINE_BRAND` (`:172`), `EngineInstanceStatus` (`:765`) |
| Сервисы с общей ролью (`backend-api/src/services/*`) | `warehouseService.ts` (номенклатура, зеркала, документы, остатки, `:960` — зеркало марки), `repairFundService.ts` (`stock_transfer`, `inventory_opening`, `stock_writeoff`), `ppeService.ts` (`stock_issue`), `defectConductService.ts` (`engine_dismantling`), `ppeStockImportService.ts` (`stock_inventory`) |
| Схема (`backend-api/src/database/schema.ts`) | `erp_nomenclature` (`:1534`), `warehouse_locations` (`:1455`), `erp_document_headers` (`:1485`), `erp_reg_stock_balance` (`:1835`), `erp_stock_reservations` (`:1855`), `erp_reg_stock_movements` (`:1975`) |
| Клиент склада (`electron-app/src/main/**`, `renderer/src/ui/pages/**`) | **Реплика тех же таблиц**: `erp_document_headers` (`main/database/schema.ts:1021`), `erp_document_lines` (`:1045`), `erp_nomenclature` (`:1067`), `erp_reg_stock_balance` (`:1220`), `erp_reg_stock_movements` (`:1238`), `warehouse_locations` (`:1306`) ⇒ отдельной клиентской логики склада нет. Плюс **локальная запись складских команд офлайн**: `warehouse_command_outbox` (`:1281`, сервис `main/services/warehouseCommandOutboxService.ts`) и журнал `erp_journal_documents` (`:1266`). Экраны: `StockDocumentsPage`, `StockDocumentDetailsPage`, `StockBalancesPage`, `StockInventoryPage`, `WarehouseAnalyticsPage`, `WarehouseLocationsPage` |

**Вывод:** **готовый модуль найден — внести в существующий склад.** Продукт должен стать складской
позицией в том же складе: та же таблица номенклатуры (согласованный `item_type` — в домене уже есть
`product`: взять существующий или завести новый и закрепить тестом; расхождение живых строк `part` и
зеркал `product` — предмет решения совета; `directory_kind`/`directory_ref_id` — на карточку изделия),
те же складские документы (`stock_receipt` / `stock_transfer` / `stock_issue`), тот же остаток
(`erp_reg_stock_balance` — у деталей остаток бывает по экземпляру, `part_card_id`; для изделия нужен
ключ остатка по карточке изделия — варианты: новая ссылка на карточку изделия либо обобщение
`part_card_id`; это решает зона `schema`), та же реплика на клиент и тот же путь офлайн-команд
(`warehouse_command_outbox`). **Второй склад продукции заводить нельзя** — это «второе колесо».

**Покрытие этого измерения:** `dimensions_done: [глобальные-обработчики, кит домена, сервисы, схема,
клиент склада (реплика + outbox + экраны)]` · `dimensions_failed: [конкретные тексты и сценарии
приёмки/отгрузки изделия — не выявлены: изделий на складе в программе ещё нет, смотреть не на что;
это и есть предмет совета]`

**Риск, если вывод неверен:** вывод держится на том, что склад — **один** механизм (серверные
таблицы + реплика + outbox). Наблюдение, которое опровергнет вывод: отдельный клиентский сервис
склада с собственной логикой движений (не реплика и не outbox), либо отдельная номенклатурная
картотека для продукции. Проверяется чтением `electron-app/src/main/services/warehouseCommandOutboxService.ts`
и `warehouseLookupsReplica.ts` — измерение отложено до совета.
