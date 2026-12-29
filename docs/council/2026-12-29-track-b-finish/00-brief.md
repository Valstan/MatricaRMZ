# Бриф: финиш трека B (B5a-2 → B5d → B6) — порядок и объём шагов

**Дата:** 2026-12-29 · **Режим:** полный совет · **Ведёт:** MiniMax Code (PC79), роль координатора
**Зона задачи:** синхронизация, схема БД, права, карточки (EAV→erp), склад, клиент · **Советники:** `sync`, `schema`, `access`, `cards`, `warehouse`, `client` + скептик `necessity`
**Разведка:** два разведчика (`scout`) по B5b и B5c/B5d, отчёты — в [`20-scout-b5b.md`](20-scout-b5b.md), [`21-scout-b5cd.md`](21-scout-b5cd.md)

**Первая линза — глобальные обработчики:** готовый механизм найден — «строгий справочник в контракте синка»
(`directory_engine_brands` 0083+0102, `directory_services` 0164, `warehouse_locations`), строгие двери записи
(`contractStrictService`, `engineStrictService`), гейт заморозки EAV (`shared/src/domain/eavFreeze.ts`),
публикатор словарей (`dictionarySyncPublisherService`). Подробно — [`05-global-lens.md`](05-global-lens.md).

**Решение, которое принимается:** каков порядок и объём шагов от B5a-2 до B6 с учётом четырёх решений владельца
(29.12.2026), и в частности — что именно входит в B5a-2, если карточка услуги на клиенте держит в EAV больше
атрибутов, чем есть колонок в `directory_services`.

## Что уже известно (факты, не мнения)

| Факт | Источник |
|---|---|
| B5a-1 в `main`: `directory_services` — pull-only зеркало в контракте синка, триггеры `mirror_directory_service_entity` / `mirror_directory_service_name_attr`, синк-колонки, бэкфилл из EAV (id = `entities.id`). **EAV остаётся источником правды** | `backend-api/drizzle/0164_directory_services_mirror.sql:1-133`; PR #2622 (`4efc7d8b`) |
| Гейт заморозки EAV — по паре (тип, код); заморожены `contract`, `customer`, `engine`. Типа `service` в гейте **нет** | `shared/src/domain/eavFreeze.ts:76-95` |
| Клиентская карточка услуги — generic EAV: создание `admin.entities.create` + `setAttr('name')`; набор дефов услуги — `name`, `description`, `unit`, `price`, `engine_brand_ids` (json, multi-link на `engine_brand`), `attachments`. Поля `shop`/`article` — у **товара**, не у услуги | `electron-app/src/renderer/src/ui/pages/SimpleMasterdataDetailsPage.tsx:354-356`, `:368-393`, `:570-576` |
| Сервер читает цену услуги из EAV-атрибута `price` | `backend-api/src/services/adminMasterdataService.ts:1187-1234` |
| В `directory_services` есть только `name`, `is_active`, `metadata_json`, `legacy_service_entity_id`, `deprecated_at` — атрибутов карточки (`description`, `unit`, `price`, `engine_brand_ids`) в строгой таблице **нет** | `backend-api/src/database/schema.ts:1208-1230` |
| Строгой двери записи для услуг на сервере **нет**: `directoryServices` встречается только в схеме, скриптах, pull-apply (`applyPushBatch`), публикаторе словарей, резолве имени в `warehouseService` и картах синка | поиск `directoryServices` по `backend-api/src/**` |
| Образцы строгих дверей записи есть: договоры и карточки двигателей | `backend-api/src/services/contractStrictService.ts`, `engineStrictService.ts` |
| Заморозки C5 / E5 / шаг 5 платежей в `main` (миграции `0161`, `0162`, `0163`); релиз v3.176.0 выкачен 29.12.2026 | PR #2616/#2617/#2619; `docs/SESSION_HANDOFF.md` |
| Активный парк: 14 машин за 7 дней, все ≥ `3.170.0`; за 30 дней — 31 машина, все ≥ `3.101.0` (двери записи появились в `v3.64.0`) | `docs/plans/track-b-eav-writers-inventory-2026-12.md` §0 |
| Остаток трека B: B5a-2 (услуги), B5b (складские справочники + `warehouse_ref`), B5c (инструмент), B5d (четыре типа), B6 (вывод EAV из синка) | `docs/plans/track-b-b5-b6-design-2026-12.md` §3 |

## Решения владельца (29.12.2026, до совета)

1. **B5d:** `category`, `ui_screen`, `position_ref`, `department` — **мигрировать все четыре** в строгие таблицы.
2. **B6, принуждение парка:** рычаг **426 + cold rebuild только отставшим**.
3. **B6, судьба таблиц EAV в PG:** **оставить архивом**; удаление — отдельным решением позже.
4. **B5c, инструмент:** движения остаются в `operations`; `tool_property` — в `properties_json` экземпляра.

## Ограничения

- Прод не трогаем: ни миграций на проде, ни деплоя, ни правок живых данных (AGENTS.md §Autonomy, черта #025).
- Мерж и выкатка — по слову владельца; работа ведётся в ветке с PR.
- Миграции только аддитивные; данные священны (конституция ст. 1).
- Один PR — одна задача; фича на 3+ PR получает сквозной проход по всей ветке (AGENTS.md §Autonomy).
- Репозиторий публичный: без ПДн сотрудников и без прод-деталей (D-038, D-041).

## Бюджет совета

6 доменных советников + скептик, ответ каждого ≤1 страницы по контракту протокола §6, один раунд;
при двух и более конфликтах — адресный раунд 2 по 5 строк.

## Критерий успеха совета

Вердикт называет **порядок шагов и объём каждого** так, что B5a-2 можно начать следующим ходом без новых
решений владельца, и проверку, отличающую правду от догадки: «дверь услуг покрывает все атрибуты карточки,
которые читает клиент, либо явно названо, что остаётся в EAV и почему это не мешает B6».
