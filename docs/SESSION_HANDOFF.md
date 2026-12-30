# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B5a-2 → B5d → B6)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-30 (DeepSeek Harness, PC79)
**Branch:** `feat/track-b-b5a2-service-door-writers` (B5a-2 часть 2, подшаг 2b-2b; основана на 2b-2a `feat/track-b-b5a2-service-door-client`)
**Last released version:** v3.176.0 (29.12.2026)

## Текущая нитка

Трек B: перевод EAV в строгие таблицы. По услугам (B5a-2) часть 2 разрезана на подшаги:
**2a** читатели из реплики (PR #2644), **2b-1** серверная дверь услуг (PR #2645),
**2b-2a** приказы о ценах на id карточки услуги (PR #2646), **2b-2b** клиентские писатели
на дверь (PR #2647), **2c** снос триггеров зеркала и заморозка EAV `service` — следующий шаг.
2c ждёт 2a и 2b: флип писателей раньше читателей сделал бы EAV stale.

## Что сделано в этой сессии

- **Подшаг 2b-2b — клиентские писатели услуг на дверь.**
  - Новый IPC `admin:services:save` (`electron-app/src/main/ipc/register/services.ts`): право
    `services.edit`, онлайн-дверь `GET/POST /services` + write-through в локальную реплику
    `directory_services` и строку `entities` (обе `sync_status='synced'`). Зарегистрирован в
    десктопе, планшете (`android-app/src/core/ipcWiring.ts`) и вебе
    (`client-core/src/platform/web/ipcWiring.ts`); проброс в preload и типы в
    `shared/src/ipc/types.ts` (`DirectoryServiceSaveArgs/Result`).
  - Писатели переведены на дверь: карточка услуги (`SimpleMasterdataDetailsPage.tsx` —
    `saveAll`, слияние дублей, копия), быстрое создание из наряда
    (`WorkOrderDetailsPage.tsx` — `createServiceFromWorkOrder`, `quickCreateServiceFromWorkOrder`),
    массовая правка марок (`ServicesByBrandPage.tsx`), создание из пресета
    (`createWarehouseNomenclatureFromDirectory.ts`, ветка `service`), классический пресет
    (`masterdataClassicPreset.ts`) и общий `quickCreateEntity.ts`.
  - Право в UI приведено к серверу: `canEditServices` в `UiCaps`; им закрыты карточка услуги,
    создание в разделе «Услуги», «Услуги по маркам» и быстрое создание услуги в наряде.
    EAV-остатки услуги (`attachments`/`part_ids`) и удаление карточки в `admin:entities:setAttr`
    и `admin:entities:softDelete` тоже переведены на `services.edit` — иначе мастер с `services.edit`
    не смог бы приложить файл к услуге.
  - Решения владельца 30.12.2026: **(1)** право в UI — `services.edit`; **(2)** офлайн —
    только онлайн, как у договоров (без сети — честная ошибка).
  - Тесты: `electron-app/src/main/ipc/register/services.test.ts` (5 проверок), сервисный кейс
    в `createWarehouseNomenclatureFromDirectory.test.ts`. Сторож связей: ack 6 модулей
    (`ai`, `android-app`, `client-core`, `electron-main`, `engines`, `part-lots`).
- **PR #2644/#2645/#2646** (2a/2b-1/2b-2a) остаются открытыми; мерж по слову владельца, порядок
  снизу вверх. Новый PR 2b-2b — #2647, поверх #2646.

## Следующий шаг

**Подшаг 2c — снос триггеров зеркала и заморозка EAV `service`:**
- снести поимённо (без CASCADE) триггер `trg_mirror_directory_service_attr` и функцию
  `mirror_directory_service_attr` (миграция `0166`);
- заморозить в `shared/src/domain/eavFreeze.ts` коды `service`: `name`, `description`, `unit`,
  `price`, `engine_brand_ids`; `attachments` и `part_ids` не замораживать;
- проверить/закрыть оставшиеся EAV-писатели услуг: generic-редактор `AdminPage.tsx` всё ещё
  пишет `name/description/unit/price/engine_brand_ids` через `entities.setAttr` и читает EAV —
  после заморозки он сломается; либо перевести его на дверь, либо убрать услуги из его редактора;
- после 2c — B5b (складские справочники), B5c (инструмент), B5d, B6.

## Контекст

- План: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md) — §1.1
  «B5a-2 часть 2» (разрез на 2a/2b-1/2b-2a/2b-2b/2c).
- Связанные коммиты: `b3a97338` (B5a-2 часть 1, PR #2643, в `main`), `8e412ce5` (2a),
  `f5a340fe` (2b-1), коммит 2b-2a — в PR #2646.
- Прод: v3.176.0; миграции `0166`/`0167` на прод не накатывались.
- Живая проверка двери услуг на стенде не делалась: локальная dev-база пустая (0 услуг) —
  только тесты и прод-проба read-only.

## Не забыть

- **Снос зеркала — поимённо, без CASCADE:** триггер `trg_mirror_directory_service_attr` и функция
  `mirror_directory_service_attr` (миграция `0166`). Пока триггер жив, старый клиент, пишущий EAV
  `price`, перезапишет цену из приказа — это ожидаемо до 2c.
- **Мягкий диалог дублей** в `SimpleMasterdataDetailsPage.tsx` всё ещё читает EAV
  (`entities.findDuplicates`): новые услуги после флипа в нём не видны. Жёсткий дубль отбивает
  дверь; кандидат на отдельную нитку/2c.
- **`warehouseService.ts:2155-2199`** вставляет `directory_services` без `syncStatus`
  (default `'synced'`), а публикатор берёт только `!= 'synced'` — попадёт ли такая строка в pull,
  не проверено.
- **Дыра `ui_screen` в `ledgerAuthz`** (fail-open по владению) — закрыть маленьким PR до B5d.
- **Generic `AdminPage`** для услуги после 2c: см. «Следующий шаг».
