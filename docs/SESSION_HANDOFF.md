# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B5a-2 → B5d → B6)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-30 (DeepSeek Harness, PC79)
**Branch:** `feat/track-b-b5a2-service-freeze` (B5a-2 подшаг 2c; основана на 2b-2b `feat/track-b-b5a2-service-door-writers`)
**Last released version:** v3.176.0 (29.12.2026)

## Текущая нитка

Трек B: перевод EAV в строгие таблицы. **B5a-2 (услуги) часть 2 закрыта по коду:**
2a читатели из реплики (PR #2644), 2b-1 серверная дверь услуг (PR #2645),
2b-2a приказы о ценах на id карточки услуги (PR #2646), 2b-2b клиентские писатели
на дверь (PR #2647), **2c снос триггеров зеркала и заморозка EAV `service`** (PR #2648).
Следующий шаг — **B5b (складские справочники)**.

## Что сделано в этой сессии

- **2b-2b (PR #2647):** новый IPC `admin:services:save` под `services.edit` — онлайн-дверь
  `GET/POST /services` + write-through в локальную реплику `directory_services` и строку
  `entities`; зарегистрирован в десктопе, планшете и вебе. Писатели переведены на дверь:
  карточка услуги, быстрый ввод из наряда, массовая правка марок, создание из пресета,
  классический пресет и `quickCreateEntity`. Право UI — `services.edit` (`canEditServices`);
  EAV-остатки услуги (`attachments`/`part_ids`) и удаление карточки тоже под `services.edit`.
  Решения владельца 30.12.2026: право в UI — `services.edit`; офлайн — только онлайн.
- **2c (PR #2648):** миграция `0168_service_eav_freeze.sql` снимает поимённо (без CASCADE) триггеры
  `trg_mirror_directory_service_attr`, `trg_mirror_directory_service_name_attr`,
  `trg_mirror_directory_service_entity` и их функции; в `shared/src/domain/eavFreeze.ts` добавлен
  тип `service` с кодами `name`, `description`, `unit`, `price`, `engine_brand_ids`.
  `attachments` и `part_ids` не заморожены. Тест `eavFreeze.test.ts` дополнен.
- **Тесты/гейты этого шага:** `build:shared`, `-r typecheck`, `typecheck:test`, `lint`,
  `-r test` (все пакеты), сторож связей — зелёные. Живой CDP-смоук не гнался: дверь онлайн,
  локальная dev-база пустая (0 услуг).

## Следующий шаг

**B5b — складские справочники** (план §1.2):
- три строгие таблицы — группы номенклатуры, единицы измерения, причины списания
  (id = `entities.id`), синк-колонки + pull-only контракт синка, реплики в трёх оболочках;
- перевесить FK `erp_nomenclature.group_id` / `unit_id` на строгие таблицы (прецедент B1 `0083`);
- перевести серверных писателей в обход `setEntityAttribute`, вывести `warehouse_ref` из трёх
  клиентских мест (`AdminPage`, `masterdataClassicPreset`, `NomenclatureDetailsPage`);
- **перед миграцией** — read-only сверка дублей групп номенклатуры на проде.
После B5b — B5c (инструмент), B5d (четыре типа; до него закрыть дыру `ui_screen` в `ledgerAuthz`),
B6 (вывод четырёх EAV-таблиц из синка).

## Контекст

- План: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md) — §1.1
  «B5a-2 часть 2», §1.2 «B5b».
- Связанные коммиты: `b3a97338` (B5a-2 часть 1, PR #2643, в `main`), `8e412ce5` (2a),
  `f5a340fe` (2b-1), коммит 2b-2a — в PR #2646.
- Открытые PR (все без мержа — мерж по слову владельца, порядок снизу вверх):
  #2644 (2a) → #2645 (2b-1) → #2646 (2b-2a) → #2647 (2b-2b) → #2648 (2c).
- Прод: v3.176.0; миграции `0166`–`0168` на прод не накатывались.

## Не забыть

- **Заморозка сервиса в бою:** после выката `0168` старые клиенты, пишущие EAV-поля услуги,
  получат `forbidden:frozen_eav_attr:service.*` — это ожидаемо; дверь и новые клиенты пишут strict.
- **Мягкий диалог дублей** в `SimpleMasterdataDetailsPage.tsx` всё ещё читает EAV
  (`entities.findDuplicates`): новые услуги после флипа в нём не видны. Жёсткий дубль отбивает
  дверь; кандидат на отдельную нитку.
- **`warehouseService.ts:2155-2199`** вставляет `directory_services` без `syncStatus`
  (default `'synced'`), а публикатор берёт только `!= 'synced'` — попадёт ли такая строка в pull,
  не проверено (B5b кандидат).
- **Дыра `ui_screen` в `ledgerAuthz`** (fail-open по владению) — закрыть маленьким PR до B5d.
- **Generic `AdminPage`** для услуги теперь получает `frozen_eav_attr` на сохранении (как
  contract/engine после C5/E5) — generic-редактор не переводился; путь для услуг — карточка
  раздела «Услуги». Кандидат на закрытие generic-редактора служб в отдельном PR.
