# Трек B: B5 (хвосты EAV) и B6 (вывод EAV из синка) — проектирование

**Статус:** ACTIVE (порядок шагов принят советом 29.12.2026). Мандат — D-281, письмо
`2026-12-24-mandate-resume-track-b-freezes`: B5/B6 — после заморозок, отдельным
проектированием. Заморозки C5 (#2616), E5 (#2617) и шаг 5 платежей (#2619) в `main`;
релиз v3.176.0 выкачен 29.12.2026 (фактическое наличие миграций `0161`–`0163` на проде
в этой сессии не проверялось).
**Контекст:** [matrica-v4-kickoff-2026-08.md](matrica-v4-kickoff-2026-08.md), этапы 5–6;
инвентаризация писателей — [track-b-eav-writers-inventory-2026-12.md](track-b-eav-writers-inventory-2026-12.md).
**Совет и вердикт:** [`docs/council/2026-12-29-track-b-finish/`](../council/2026-12-29-track-b-finish/)
(бриф, глобальная линза, ответы советников, отчёты разведки, вердикт).

## 0.1. Решения владельца (29.12.2026) — снимают вопросы §4

1. **B5d:** `category`, `ui_screen`, `position_ref`, `department` — **мигрируем все четыре** в строгие таблицы
   (вопрос §4 п.1 закрыт).
2. **B6, принуждение парка:** рычаг **426 + cold rebuild только отставшим** (вопрос §4 п.4 закрыт частично:
   механизм 426 уже есть, cold rebuild — только отставшим).
3. **B6, судьба таблиц EAV в PG:** **оставить архивом**; удаление — отдельным решением позже (вопрос §4 п.5 закрыт).
4. **B5c, инструмент:** движения остаются в `operations` (подтверждено разведкой: EAV-дублей движений нет),
   свойства экземпляра — в `properties_json`. **Уточнение к решению:** справочник `tool_property` сохраняется
   отдельной малой строгой таблицей — имена свойств резолвит PDF-экспорт карточки
   (`electron-app/src/main/services/toolsService.ts:1223-1227`); ждёт подтверждения владельца.

## 0.2. Порядок шагов (вердикт совета 29.12.2026)

1. **B5a-2 — услуги (M):** флип двери записи на `directory_services` + колонки под атрибуты карточки
   (`description`, `unit`, `price`, `engine_brand_ids`; вложения `attachments` остаются в EAV, как у двигателя)
   + приказы о ценах и ночной обход пишут дверью +
   снос триггеров зеркала по имени + заморозка EAV `service`. Не «заморозка `name`»: иначе атрибуты услуги
   остаются в EAV и B6 не разблокируется.
2. **B5b — складские справочники (M):** три строгие таблицы (группы, единицы, причины списания, id = `entities.id`),
   перевес FK `erp_nomenclature.group_id`/`unit_id`, перевод серверных писателей в обход `setEntityAttribute`,
   вывод `warehouse_ref` из трёх клиентских мест. Перед миграцией — read-only сверка дублей групп на проде.
3. **B5c — инструмент (L):** `erp_tool_instances` (id = `entities.id`), движения в `operations`,
   `properties_json` + строгий справочник свойств.
4. **B5d — четыре типа (M суммарно):** по одному шагу на тип, порядок по цене и риску:
   `category` → `position_ref` → `ui_screen` (сначала закрыть дыру: тип не замаплен в `ledgerAuthz`, fail-open) →
   `department` (самый большой; единственный строгий FK — `timesheets.department_id`).
5. **B6 — вывод EAV из синка (XL, несколько релизов):** снять четыре EAV-таблицы из `SyncTableName`,
   426 + cold rebuild отставшим, таблицы EAV остаются архивом, снять переходную EAV-ветку офлайн-гейта.

**Сквозное правило шага:** новая таблица заводится только под то, что реально читает потребитель; в том же PR —
синк-колонки, контракт, владение в `ledgerAuthz`, домены в `syncTableDomains`, реплика в parity-DDL клиента
(electron + android + client-core) и заморозка EAV-кодов. Drizzle-журнал клиента не пополняем: он заканчивается
на `0032`, реплики создаёт `ensureClientSchemaParity` (`electron-app/src/main/database/migrate.ts:382-394`).

## 0. Что уже сделано (опора для B5/B6)

- Строгие таблицы и синк: `directory_engine_brands`, `erp_counterparties`,
  `erp_contracts`, `erp_contract_payment_slots/payments`, `erp_engine_cards`,
  `erp_engine_numbers`, `erp_product_cards`, `erp_employee_cards`, `users`,
  `user_section_access`, `warehouse_locations`.
- Заморозки EAV: C5 (договоры/контрагенты, `0161`), E5 (карточки двигателей, `0162`),
  шаг 5 (платежи, `0163`). Гейт — `isFrozenEavAttr` в `shared/src/domain/eavFreeze.ts`
  (пара тип+код), сервер/клиент/push.
- В синке остаются четыре EAV-таблицы: `entity_types`, `entities`, `attribute_defs`,
  `attribute_values` (`shared/src/sync/registry.ts:910–939`).

## 1. B5 — что осталось в EAV и предлагаемые строгие цели

### 1.1 Услуги (`service`)

- Сейчас: EAV-тип `service` (имя и пр. — `attribute_values`), синкается через EAV.
  Строгая `directory_services` заведена миграцией `0039`, бэкфилл из EAV — `0045`
  (`legacy_service_entity_id`), но **в синк не входит** и синк-колонок не имеет.
  `erp_nomenclature` с `directory_kind='service'` ссылается на `directory_services.id`;
  `service_price_history.nomenclature_id` — на `erp_nomenclature`.
- Писатели/читатели: `adminMasterdataService.ts:1090` (`isServiceType`),
  `warehouseService.ts:1997–2182` (резолв `directory_services`),
  `listMasterdataLookup('service')`, клиентские справочники/`AdminPage`.
- Предложение: сделать `directory_services` источником правды (id = существующий
  entities.id, как в B1), добавить синк-колонки и таблицу в контракт синка
  (pull-only, по образцу `directory_engine_brands`, миграция `0102`), бэкфилл из EAV,
  заморозить EAV-код `name` типа `service` (C5-механизм). Читателей перевести на
  строгую таблицу/реплику.
- **B5a-1 сделано, в `main` (28.12.2026, PR #2622, squash `4efc7d8b`):** зеркало EAV `service` → `directory_services`
  (миграция `0164`: синк-колонки, бэкфилл, триггеры `mirror_directory_service_entity` /
  `mirror_directory_service_name_attr`), таблица в контракте синка (pull-only, реплика
  клиента + публикатор словарей). EAV пока источник правды; заморозка EAV `service`
  (B5a-2) — после флипа записи (дверь услуг / push), это отдельный шаг.
- **B5a-2 часть 1 (29.12.2026):** строгая `directory_services` получает поля карточки
  (`description`, `unit`, `price`, `engine_brand_ids_json`) — миграция `0166`: колонки, помощники
  `eav_attr_num` / `eav_attr_raw`, бэкфилл из EAV, замена зеркала имени на
  `mirror_directory_service_attr` (коды `name`, `description`, `unit`, `price`, `engine_brand_ids`);
  контракт синка, публикатор словарей, `applyPushBatch`, реплика в трёх оболочках.
  Поведение не меняется: EAV `service` остаётся источником правды, читатели не тронуты.
  Часть 2 (дверь, флип писателей и читателей, снос триггеров, заморозка EAV `service`) — следующий шаг.
- **B5a-2 часть 2 — порядок и находки разведки 29.12.2026.** Флип писателей нельзя делать раньше
  читателей: пока читатели смотрят в EAV, а писатели уйдут в строгую таблицу, EAV станет stale.
  Поэтому часть 2 режется на три подшага, каждый — отдельный PR:
  1. **2a — читатели.** Клиент и сервер читают услуги из строгой таблицы/реплики
     (`name`, `description`, `unit`, `price`, `engine_brand_ids`). Писатели и триггеры зеркала
     не тронуты, поведение не меняется. **В EAV остаются читаться `attachments` и `part_ids`** —
     колонок под них в строгой таблице нет (как у двигателя с вложениями).
  2. **2b — писатели**, разрезан на два PR (решение владельца 29.12.2026):
     - **2b-1 — сервер:** дверь услуг `serviceStrictService` + `routes/services.ts`
       (`POST /services`, `GET /services/:id`, `POST /services/:id/patch`) под правом `services.edit`.
       Ключ двери — id карточки услуги (`directory_services.id` = `entities.id`), а не id номенклатуры.
       Запись — напрямую в строгую таблицу со `sync_status='pending'` (образец — `contractStrictService`),
       `entities`-строка публикуется сразу.
     - **2b-2 — клиент**, разрезан ещё на два (30.12.2026):
       - **2b-2a — приказы о ценах на id карточки услуги (сделано):** строка приказа
         ключуется на `service_price_history.service_id` → `directory_services.id`
         (миграция `0167`, аддитивная: старый `nomenclature_id` остался у прежних строк);
         действующая цена пишется в цену строгой `directory_services` (`applyEffectiveServicePriceToCard`
         — мимо проверки дубля: приказ обязан применить цену, даже если после этого две карточки
         совпадут); ночной проход разделён на карточный и легаси-пути; клиент выбирает услугу
         из реплики (`admin.services.list()`), а не из номенклатуры. Легаси-путь через EAV сохранён
         целиком — старые клиенты парка не ломаются.
       - **2b-2b — клиентские писатели на дверь (сделано 30.12.2026):** карточка услуги,
         быстрое создание из наряда, массовая правка марок и создание из пресета переводятся
         на дверь `POST /services` / `POST /services/:id/patch` (IPC `admin:services:save`, write-through в реплику `directory_services` и `entities`). Решения владельца 30.12.2026:
         **(1) право в UI** — `services.edit` (как на сервере; `canEditServices` в `UiCaps`);
         **(2) офлайн** — только онлайн, как у договоров (без сети — честная ошибка).
         `part_ids` и `attachments` остаются EAV-записью.
  3. **2c — снос триггеров зеркала по имени + заморозка EAV `service` (сделано 30.12.2026):**
     миграция `0168_service_eav_freeze.sql` снимает `trg_mirror_directory_service_attr`,
     `trg_mirror_directory_service_name_attr`, `trg_mirror_directory_service_entity` и их функции
     поимённо (без CASCADE); в `eavFreeze.ts` добавлен тип `service` с кодами
     `name`, `description`, `unit`, `price`, `engine_brand_ids`; `attachments` и `part_ids`
     не замораживаются.
- **Право на дверь услуг — `services.edit`, а не `masterdata.edit`** (находка разведки, поправка
  к формулировке плана). Серверный push EAV-строк типа `service` требует
  `PermissionCode.ServicesEdit` (`shared/src/domain/ledgerAuthz.ts:247`), а клиентский UI рисует
  карточку под `canEditMasterData` (`SimpleMasterdataDetailsPage.tsx`, `caps.canEditMasterData`).
  Роль `master` имеет `services.edit`, но **не** имеет `masterdata.edit`
  (`shared/src/domain/permissions.ts:634-646`) ⇒ дверь на `masterdata.edit` отобрала бы у мастера
  редактирование услуг. Решением владельца 30.12.2026 клиентский гейт приведён к `services.edit`
  (`canEditServices` в `UiCaps`).
- **Масштаб читателей (клиент):** карточка услуги, список услуг (атрибуты строки),
  выпадающий список услуг в наряде с фильтром по марке, шаблоны нарядов и цехов, заявки в снабжение,
  карточка детали, «услуги по маркам», глобальный поиск L2, отчёт «Прайс-лист услуг», поиск по
  содержимому карточек. Реплику `directory_services` клиент сегодня **не читает вовсе** — только
  принимает pull'ом (`syncService.ts:5108-5120`); read-двери в preload нет, её предстоит завести
  (образец — `localEngineBrandOptions` в `erpService.ts:747-753`).

### 1.1.1 Проба на проде 29.12.2026 (read-only) и решения по 2b

Факты пробы (прод, по разрешению владельца, только `SELECT`):

- карточек услуг 368 (`entities` типа `service` и `directory_services`, id совпадают у всех);
- строк `erp_nomenclature` с `directory_kind='service'` — 363, **все с `directory_ref_id = NULL`**, созданы 2026-05-18;
- совпадений id номенклатуры с id карточки — 0; строк `service_price_history` — 0; EAV-атрибутов `price` — 375;
- имя в EAV совпадает с `directory_services.name` у всех карточек (зеркало работает);
- по остальным видам ссылка заполнена: `part` 959, `good` 84, `tool` 3, `product` 2, `engine_brand` 1.

Вывод: связь «номенклатура услуги ↔ карточка» на проде отсутствует, приказы о ценах не заведены, карточка из
списка «Услуги» не резолвится. Связать по имени автоматически нельзя (353 имени на 363 строки, 355 на 368
карточек, соединение даёт 506 пар). Подробности и что делать —
[`pending/services-nomenklatura-bez-svyazi-s-kartochkoy-2026-12-29.md`](../pending/services-nomenklatura-bez-svyazi-s-kartochkoy-2026-12-29.md).

Решения владельца 29.12.2026:

1. Право двери услуг — `services.edit`.
2. 2b режется на **2b-1 (сервер)** и **2b-2 (клиент)**; 2c ждёт оба.
3. Приказы о ценах переводятся на **id карточки услуги** (не номенклатуры).
4. Находка про список «Услуги» — зафиксирована в PENDING, чинится отдельным PR.

```
Глобальная линза: дверь услуг · дубль: нет (EAV-пути и legacy HTTP `adminMasterdata` без `services.edit`) · действие: новый модуль нужен — строгая запись карточки услуги мимо EAV
Заводская линза: участок — расценки услуг в нарядах · кормит ли затор: нет (приказов на проде нет) · не ломает ли инвариант потока: нет — дверь пишет только карточку услуги
```

### 1.2 Складские справочники (`nomenclature_group`, `unit`, `stock_write_off_reason`)

- Сейчас: EAV-типы, читаются `listMasterdataLookup` (`warehouseService.ts:609`);
  `erp_nomenclature.group_id`/`unit_id` — FK на `entities.id` (EAV).
  `warehouse_locations` уже строгая и в синке.
- `warehouse_ref` — легаси EAV-справочник: источник правды уже `warehouse_locations`
  (`warehouseService.ts:1331`), но клиентские quick-create и пресеты `AdminPage`
  (`AdminPage.tsx:112–145`, `masterdataClassicPreset.ts:143`,
  `NomenclatureDetailsPage.tsx:942,1436`) ещё создают `warehouse_ref`.
- Предложение: строгие таблицы для групп/единиц/причин списания (id = entities.id),
  синк-колонки + в контракт синка (pull-only), перевесить FK `erp_nomenclature` на них
  (B1-прецедент `0083`), заморозить EAV-коды этих типов; `warehouse_ref` — вывести
  из клиентских путей (Phase 2.4), призрачные строки погасить.
- **B5b-1 — зеркало и читатели (сделано 30.12.2026):** три строгие таблицы
  (`directory_nomenclature_groups`, `directory_units`, `directory_stock_write_off_reasons`,
  id = `entities.id`, поля `name/kind`, `name/short_code`, `name/code/reason_class`),
  синк-контракт pull-only, бэкфилл из EAV, триггеры зеркала (миграция `0169`), публикатор
  словарей, реплики в трёх оболочках. Сервер (`warehouseService.listWarehouseReferenceData`)
  и клиент (`erpService.localWarehouseLookups`/`localNomenclatureRefs`) читают строгие таблицы;
  EAV пока остаётся источником правды и держит зеркало синхронным.
- **B5b-2 — флип (сделано 30.12.2026):** серверные писатели (`ensureNomenclatureGroupByName`,
  `ensureContractWriteoffReasonSeeded`/`resolveContractWriteoffReasonId`, скрипты
  `seedNomenclatureGroups`, `seedNomenclatureVerifyFixture`, `seedPortfolioDemo`,
  `importZamenaKrBomNorms`, `migrateDirectoriesToNomenclature`) переведены на строгие таблицы;
  для клиента добавлены двери `POST /warehouse/nomenclature-groups`, `POST /warehouse/units`,
  `POST /warehouse/stock-write-off-reasons` под `erp.dictionary.edit` + IPC
  `warehouse:nomenclatureGroup:create` / `warehouse:unit:create` / `warehouse:writeoffReason:create`;
  клиентские quick-create `NomenclatureDetailsPage`, пресет `masterdataClassicPreset` и
  `AdminPage.createLookupEntity` пишут дверью; `warehouse_ref` выведен из трёх клиентских
  мест и заморожен. Миграция `0170_warehouse_dictionaries_flip.sql` перевешивает FK
  `erp_nomenclature.group_id`/`unit_id` с `entities.id` на строгие таблицы (защитные
  placeholder-строки для битых ссылок) и сносит триггеры/функции зеркала поимённо; в
  `eavFreeze.ts` заморожены `nomenclature_group` (`name/kind`), `unit` (`name/short_code`),
  `stock_write_off_reason` (`name/code/reason_class`) и `warehouse_ref` (`name/code/address`).
  **Read-only сверка на проде 30.12.2026:** 22 живых группы (23 всего), 29 живых единиц (56),
  6 причин; дублей имён/кодов нет; все 1661 ссылок `group_id` — типа `nomenclature_group`,
  все 1398 `unit_id` — типа `unit`; 464/713 позиций без группы/единицы — null допустим.
  Остаток: 6 «призрачных» строк `warehouse_ref` в EAV на проде не удалялись (решение владельца).

### 1.3 Инструмент (`tool`, `tool_catalog`, `tool_property`)

- Сейчас: экземпляр инструмента — EAV-тип `tool` (атрибуты: `tool_catalog_id`,
  `serial_number`, `tool_number`, `department_id`, `received_at`, `retired_at`,
  `properties`, `photos` — см. `cleanupToolMirrors.ts:34`); движения —
  `operations.operation_type='tool_movement'` (таблица `operations` уже строгая и в синке).
  Каталог `tool_catalog` переведён в номенклатуру скриптом
  `migrateToolCatalogToNomenclature.ts` (`tool_catalog → directory_tools →
  erp_nomenclature`), `tool_property` — EAV-справочник свойств. `directory_tools` —
  зеркало/резолвер `directory_ref_id`, не источник правды.
- Писатели/читатели: `electron-app/src/main/services/toolsService.ts`,
  `warehouseService.ts:2095–2103`, отчёты/страницы инструмента.
- Предложение: новая строгая таблица экземпляров (`erp_tool_instances`, id =
  entities.id) с полями карточки и ссылкой на `erp_nomenclature`; движения остаются
  в `operations` (проверить, что нет EAV-дублей); `tool_property` — либо строгая
  таблица, либо вывод в `properties_json` (решить по объёму); заморозить EAV `tool`.
- **B5c-1 (30.12.2026, PR #2651):** строгие зеркала `erp_tool_instances` (id =
  `entities.id`, поля карточки, `nomenclature_id` → `erp_nomenclature`) и
  `directory_tool_properties`; миграция `0171` (бэкфилл EAV + триггеры
  `mirror_erp_tool_instance_*`/`mirror_directory_tool_property_*`), pull-only контракт
  синка, публикатор словарей, реплики electron/android/client-core. `photos`/`attachments`
  остаются EAV. Замер прода 30.12: tool 3 (2 живых), tool_property 4, tool_catalog 3,
  tool_movement 1. **B5c-2 (30.12.2026, PR #2652):** читатели/писатели
  `toolsService.ts` переведены на строгие реплики, клиенты пишут `erp_tool_instances` и
  `directory_tool_properties` push-ом (`masterdata.edit`), `tool_catalog` остаётся EAV
  и резолвится в `erp_nomenclature.directory_ref_id`; миграция `0172` сносит триггеры
  зеркала; EAV-коды `tool`/`tool_property` заморожены (`photos`/`attachments` остаются
  EAV). B5c закрыт.

### 1.4 Решение по `category`, `ui_screen`, `position_ref`, `department`

- Это EAV-типы без строгих целей. До B6 нужно решение владельца/мозга:
  **мигрировать** (небольшие строгие таблицы) или **признать v3-only** и не тащить в v4.
- Пока они в EAV, B6 (вывод четырёх EAV-таблиц из синка) невозможен: типы перестанут
  доезжать до клиентов. Это предусловие B6, а не хвост B5.

- **B5d — `category` (сделано 31.12.2026, PR #2655):** строгая `directory_categories` (id =
  `entities.id`, `name`, `parent_id`), миграция `0173` с бэкфиллом EAV (без триггеров);
  pull-only синк, дверь `POST /categories` + `/categories/:id/patch` + `/categories/:id/delete`
  (`masterdata.edit`), публикатор словарей; клиентский AdminPage читает реплику и пишет дверью;
  EAV-коды `category.name`/`parent_id` заморожены. Read-only замер прода 31.12.2026: живых
  категорий 1 (всего 3), атрибут `name` у живой, ссылок `employee.category_id` — 407.

- **B5d — `position_ref` (сделано 31.12.2026, PR #2656):** строгая `directory_positions` (id =
  `entities.id`, `name`, `category`), миграция `0174` с бэкфиллом EAV; pull-only синк;
  дверь `POST /positions` (создание — `masterdata.edit` ИЛИ `employees.create` /
  `employees.position.edit`, правка/удаление — `masterdata.edit`), дедуп по имени;
  `employees:positions:list/create` и AdminPage для `position_ref` читают реплику и пишут
  дверью; EAV `position_ref.name/category` заморожены. Read-only замер прода 31.12.2026:
  живых должностей 109 (всего 111), имён 102, `category` у 9, `role` у 426 сотрудников.

- **B5d — `ui_screen` (сделано 31.12.2026, PR #2657):** строгая `ui_screens` (id = `entities.id`,
  `name`, `section_id`, `spec_json`, `created_by`), миграция `0175` с бэкфиллом EAV; push клиента
  (офлайн-конструктор), владение `row` по `section_id` — editor раздела в `ledgerAuthzGuard`
  и повторно в `applyPushBatch`; `uiScreenService` читает/пишет строгую реплику; EAV-коды
  `ui_screen` заморожены. Read-only замер прода 31.12.2026: живых экранов 2 (разделы
  `production` и `work_orders`).

- **B5d — `department` (сделано 31.12.2026, PR #2658):** строгая `directory_departments` (id =
  `entities.id`, `name`, `code`), миграция `0176` с бэкфиллом EAV (без триггеров); pull-only
  синк, дверь `POST /departments` / `:id/patch` / `:id/delete` (суперадмин — как прежнее
  EAV-правило `department`), публикатор словарей; клиент — `directoryDepartmentsReplica`,
  `admin:entities:*` и `employees:departments:list`; EAV `department.name/code` заморожены,
  `attachments` остаются в EAV и дочитываются в реплику; читатели (отчёты, карточки, СИЗ, табели,
  AI, импорт ЗУП/CSV, слияние цехов) переведены на строгую таблицу. Read-only замер прода
  31.12.2026: живых подразделений 23 (всего 38), атрибуты `name` 23 / `code` 9 / `attachments` 2;
  ссылок `employee.department_id` 475, `tool.department_id` 2, `timesheets.department_id` 3,
  `ppe_employee_cards.department_id` 154.

## 2. B6 — вывод четырёх EAV-таблиц из синка

- Объём: снять `entity_types`, `entities`, `attribute_defs`, `attribute_values` из
  `SyncTableName`/леджера (`shared/src/sync/registry.ts`), PG-миграция sync-колонок,
  принуждение парка (426-рычаг), cold rebuild клиентских реплик, снятие переходных
  EAV-веток (например, `employeeService.replicaMembershipRows` — см.
  [pending/perekhodnaya-eav-vetka-oflayn-geyta-snyat-na-b6.md](../pending/perekhodnaya-eav-vetka-oflayn-geyta-snyat-na-b6.md),
  обход `ledgerAuthzGuard` для не-операторских ролей — `docs/WRITE_DOORS.md:73`).
- Предусловия: B5 закрыт и все оставшиеся EAV-типы определены; парк на сборке со
  строгими репликами; план cold rebuild и 426-принуждения; проверка, что ни один
  клиентский экран/отчёт/AI-инструмент не читает EAV-таблицы после снятия.
- Риски: старые клиенты, не знающие таблицу, выбрасывают строки и сдвигают курсор
  (M179, прецедент `sync:restamp`); объём `attribute_values`; обратная совместимость
  ledger-типов (wire-enums сознательно не тронуты — вернуться на B6).

## 3. Предлагаемый порядок

1. **B5a — услуги** (M): `directory_services` + синк + заморозка EAV `service`.
2. **B5b — складские справочники** (M): группы/единицы/причины списания + FK
   `erp_nomenclature` + вывод `warehouse_ref` из клиентских путей.
3. **B5c — инструмент** (L): `erp_tool_instances` + каталог/номенклатура + движения
   + заморозка EAV `tool`/`tool_property`.
4. **B5d — решение** по `category`/`ui_screen`/`position_ref`/`department`
   (владелец/мозг).
5. **B6** (XL, несколько релизов): вывод EAV из синка, 426, cold rebuild, снятие
   переходных веток.

## 4. Открытые вопросы (после решений владельца 29.12.2026 и вердикта совета)

Закрыты решениями владельца: судьба четырёх типов B5d (мигрируем все четыре), движения инструмента
(остаются в `operations`), принуждение парка на B6 (426 + cold rebuild отставшим), судьба таблиц EAV в PG
(архив). Осталось:

1. **Синк новых справочников — pull-only или push?** Совет принял **pull-only** (как `directory_engine_brands`
   и `directory_services`; push клиента отбит табличным backstop'ом — `applyPushBatch.ts:3486-3488`).
   Пересмотреть, только если планшет должен править справочники офлайн.
2. **Дверь услуг — на каком праве?** По коду клиент уже требует `canEditMasterData`
   (`electron-app/src/renderer/src/ui/App.tsx:6136`), а серверный legacy-путь EAV — только `requireAdmin`
   (`backend-api/src/routes/adminMasterdata.ts:202-224`). Дверь услуг должна требовать `masterdata.edit`;
   новое поимённое право — только если замер покажет, что справочник услуг правит более узкий круг, чем
   мастер-данные.
3. **`tool_property`:** ✅ подтверждено владельцем 30.12.2026 — справочник свойств остаётся
   отдельной малой строгой таблицей `directory_tool_properties` рядом с `properties_json`
   экземпляра (обоснование — PDF-экспорт карточки резолвит имена свойств).
4. **Дыра `ui_screen` в `ledgerAuthz`:** ✅ закрыта PR #2654 — построчный editor раздела по
   `section_id` для всех ролей, кроме суперадмина (как в IPC `uiScreens`).
5. **Объём живых данных** по типам B5b/B5c/B5d и дубли групп номенклатуры — read-only замер на проде
   перед каждым шагом (в этой сессии не делался).
