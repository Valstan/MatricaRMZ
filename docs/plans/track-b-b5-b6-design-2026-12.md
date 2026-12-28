# Трек B: B5 (хвосты EAV) и B6 (вывод EAV из синка) — проектирование

**Статус:** DRAFT (проектирование, 28.12.2026). Мандат — D-281, письмо
`2026-12-24-mandate-resume-track-b-freezes`: B5/B6 — после заморозок, отдельным
проектированием. Заморозки C5 (#2616), E5 (#2617) и шаг 5 платежей (#2619) в `main`;
на прод не выкачены.
**Контекст:** [matrica-v4-kickoff-2026-08.md](matrica-v4-kickoff-2026-08.md), этапы 5–6;
инвентаризация писателей — [track-b-eav-writers-inventory-2026-12.md](track-b-eav-writers-inventory-2026-12.md).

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

### 1.4 Решение по `category`, `ui_screen`, `position_ref`, `department`

- Это EAV-типы без строгих целей. До B6 нужно решение владельца/мозга:
  **мигрировать** (небольшие строгие таблицы) или **признать v3-only** и не тащить в v4.
- Пока они в EAV, B6 (вывод четырёх EAV-таблиц из синка) невозможен: типы перестанут
  доезжать до клиентов. Это предусловие B6, а не хвост B5.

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

## 4. Открытые вопросы (владелец / brain)

1. Судьба `category`, `ui_screen`, `position_ref`, `department`: мигрировать или
   v3-only? Без ответа B6 не стартует.
2. Инструмент: движения оставить в `operations` (уже строгая, в синке) или выносить
   отдельной таблицей? `tool_property` — таблица или `properties_json`?
3. Синк новых справочников — pull-only (как `directory_engine_brands`) или push
   (правит ли справочники планшет офлайн)?
4. B6: как принуждать парк (426) и нужен ли cold rebuild всем или только отставшим?
5. После вывода EAV из синка — таблицы EAV в PG оставляем архивом или удаляем?
