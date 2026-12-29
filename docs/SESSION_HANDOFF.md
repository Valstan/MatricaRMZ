# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B5a-2 → B5d → B6)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-29 (MiniMax Code, PC79)
**Branch:** `feat/track-b-b5a2-service-door-server` (B5a-2 часть 2, подшаг 2b-1 — серверная дверь услуг; основана на ветке 2a `feat/track-b-b5a2-service-door`)
**Last released version:** v3.176.0 (29.12.2026)

## Что сделано в этой сессии

- Совет 29.12.2026: [`council/2026-12-29-track-b-finish/`](council/2026-12-29-track-b-finish/) — бриф, глобальная линза,
  ответы 6 советников + скептика, отчёты двух разведчиков, вердикт. План
  [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md): DRAFT → ACTIVE, вписаны решения владельца.
- **B5a-2 часть 1 — сделано и смержено (PR #2643, squash `b3a97338`):** строгая `directory_services` получила поля карточки
  (`description`, `unit`, `price`, `engine_brand_ids_json`) — миграция `0166` (бэкфилл из EAV + замена зеркала
  имени на зеркало атрибутов), контракт синка, публикатор, `applyPushBatch`, реплика в трёх оболочках.
  EAV `service` остаётся источником правды.
- **B5a-2 подшаг 2a — читатели из реплики: PR #2644 открыт без мержа, CI зелёный по всем 11 шагам.**
  Мерж — по слову владельца. Ветка `feat/track-b-b5a2-service-door`, коммит `8e412ce5`.
- **B5a-2 подшаг 2b-1 — серверная дверь услуг (эта ветка):** `backend-api/src/services/serviceStrictService.ts`
  (создание, полевой патч, чтение; ключ — id карточки услуги), `backend-api/src/routes/services.ts`
  (`POST /services`, `GET /services/:id`, `POST /services/:id/patch`, право `services.edit`), монтирование в `app.ts`,
  тест `serviceStrictService.test.ts` (11 тестов). Клиент на дверь ещё не переведён — это 2b-2.

## Решения владельца (29.12.2026)

1. B5d: `category`, `ui_screen`, `position_ref`, `department` — мигрируем все четыре в строгие таблицы.
2. B6: принуждение парка — 426 + cold rebuild только отставшим.
3. B6: таблицы EAV в PG остаются архивом, удаление — отдельным решением позже.
4. B5c: движения инструмента остаются в `operations`, свойства — в `properties_json`.
5. Право двери услуг — `services.edit` (как сегодня в push).
6. 2b режется на два PR: 2b-1 сервер, 2b-2 клиент; 2c ждёт оба.
7. Приказы о ценах переводятся на id карточки услуги (не номенклатуры).
8. Находка «номенклатура услуг не связана с карточками» — зафиксирована в PENDING, чинится отдельным PR.

## Следующий шаг

**B5a-2 подшаг 2b-2 — клиент.** Перевести на дверь писателей: карточка услуги (`SimpleMasterdataDetailsPage.tsx`),
быстрое создание из наряда (`WorkOrderDetailsPage.tsx:1618-1691`), массовая правка марок (`ServicesByBrandPage.tsx:155-170`),
создание из пресета (`createWarehouseNomenclatureFromDirectory.ts`). `part_ids` и `attachments` остаются EAV-записью.
Приказы о ценах перевести на id карточки услуги (сервер + клиент вместе — иначе промежуточный PR ломает UI).

## Что не проверено (названо в вердикте)

- Объём живых данных по типам B5b/B5c/B5d на проде; дубли групп номенклатуры; «призрачные» строки `warehouse_ref`.
- Поведение клиента на холодном старте при появлении новой таблицы в реплике.
- Живая проверка двери услуг на стенде (локальная dev-база пустая: 0 услуг) — только тесты на моках.

## Находки, которые нельзя потерять

- **Прод, 29.12.2026 (read-only проба):** 368 карточек услуг; 363 строки номенклатуры услуг, **все с `directory_ref_id = NULL`**
  (созданы 2026-05-18); `service_price_history` — 0 строк; EAV-цен — 375; имя EAV = имя `directory_services` у всех.
  Приказы о ценах на проде не заведены, карточка из списка «Услуги» не резолвится. Подробности —
  [`pending/services-nomenklatura-bez-svyazi-s-kartochkoy-2026-12-29.md`](pending/services-nomenklatura-bez-svyazi-s-kartochkoy-2026-12-29.md).
- **Право на дверь услуг — `services.edit`, а не `masterdata.edit`** (подтверждено владельцем 29.12.2026): push EAV-строк
  типа `service` требует `PermissionCode.ServicesEdit` (`shared/src/domain/ledgerAuthz.ts:247`), а роль `master` имеет
  `services.edit` и **не** имеет `masterdata.edit` (`shared/src/domain/permissions.ts:634-646`). Клиентский гейт карточки
  (`caps.canEditMasterData`) — отдельное решение владельца, в шаг не входит.
- **`part_ids` и `attachments` остаются в EAV и не замораживаются** — колонок под них в строгой таблице нет.
- **Триггеры зеркала `0166` живы до 2c:** ветки `price`/`engine_brand_ids`/`description`/`unit` только UPDATE — если строки
  `directory_services` нет, значение теряется до её появления. Дверь пишет `engine_brand_ids_json` каноническим
  `::jsonb #>> '{}'`, чтобы триггер не видел «изменение» на каждой правке.
- **`warehouseService.ts:2155-2167, 2187-2199` вставляет `directory_services` без `syncStatus`** (default `'synced'`),
  а публикатор берёт только `!= 'synced'` — попадёт ли такая строка в pull, не проверено.
- **`ui_screen` не замаплен в `ledgerAuthz`** ⇒ fail-open по владению; закрыть отдельным маленьким PR до B5d.
- **Клиентский drizzle-журнал заканчивается на `0032`**; реплики новых таблиц создаёт `ensureClientSchemaParity`
  (`electron-app/src/main/database/migrate.ts:382-398`), значит пополнять журнал не нужно — правим parity-DDL
  в трёх оболочках (electron, android, client-core). Записано в [`gotchas/M282.md`](gotchas/M282.md).
- `tool_property` нельзя растворить бесследно: имена свойств резолвит PDF-экспорт карточки
  (`electron-app/src/main/services/toolsService.ts:1223-1227`) — нужна малая строгая таблица справочника
  (ждёт подтверждения владельца).

## Прошлое (закрыто)

Нитка «договоры, контрагенты и привязка двигателей» закрыта по коду: PR #2639, релиз v3.176.0, боевые данные
почищены 29.12.2026. Остаток — полевая приёмка на клиентской машине и техдолг по `listEngines` /
`applyPushBatch` / читателям договоров на EAV ([`pending/contracts-audit-2026-12-29.md`](pending/contracts-audit-2026-12-29.md)).
CDP-смоук на PC79 не прогнан (Electron 43 без `--no-sandbox`, профиль CDP не пишется) — разбор в
[`machines/parts/PC79/electron.md`](machines/parts/PC79/electron.md).
