# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B5a-2 → B5d → B6)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-30 (MiniMax Code, PC79)
**Branch:** `feat/track-b-b5a2-service-door-client` (B5a-2 часть 2, подшаг 2b-2: приказы о ценах на id карточки услуги; основана на 2b-1 `feat/track-b-b5a2-service-door-server`)
**Last released version:** v3.176.0 (29.12.2026)

## Текущая нитка

Трек B: перевод EAV в строгие таблицы. По услугам (B5a-2) часть 2 режется на подшаги: **2a** читатели из реплики,
**2b-1** серверная дверь, **2b-2** клиент (приказы о ценах сделаны, писатели ждут решения владельца),
**2c** снос триггеров зеркала и заморозка EAV `service`. 2c ждёт 2a и 2b — флип писателей раньше читателей
сделал бы EAV stale.

## Что сделано в этой сессии

- **Подшаг 2b-1 — серверная дверь услуг: PR #2645 открыт без мержа, CI зелёный по всем шагам.**
  `backend-api/src/services/serviceStrictService.ts` (создание, полевой патч, чтение; ключ — id карточки
  услуги), `backend-api/src/routes/services.ts` (`POST /services`, `GET /services/:id`,
  `POST /services/:id/patch`, право `services.edit`), монтирование в `app.ts`, тест из 11 проверок.
  Коммит `f5a340fe`, ветка `feat/track-b-b5a2-service-door-server`.
- **Подшаг 2a — читатели из реплики: PR #2644 открыт без мержа, CI зелёный.**
  Ветка `feat/track-b-b5a2-service-door`, коммит `8e412ce5`.
- **Подшаг 2b-2a — приказы о ценах на id карточки услуги: PR #2646 открыт без мержа,
  ветка `feat/track-b-b5a2-service-door-client`:**
  миграция `0167_service_price_history_service_card.sql` (+ запись в журнале миграций): новая колонка
  `service_price_history.service_id` → `directory_services.id`, `nomenclature_id` ослаблен до nullable,
  частичный уникальный индекс `(service_id, order_id)`; старый ключ и прежние строки сохранены.
  Сервер (`servicePricingService.ts`): `setServicePriceByServiceCard`, `applyEffectiveServicePriceToCard`
  (пишет цену в строгую `directory_services` мимо проверки дубля — приказ обязан применить цену),
  ночной проход разделён на карточный и легаси-пути, `getCurrentServicePrice` ищет сначала по карточке.
  Маршруты: `POST /service-pricing/history` принимает ровно один ключ (`serviceId` или `nomenclatureId`),
  `GET /history` фильтрует по `serviceId`. Клиент (IPC, preload, типы, `ServicePriceOrdersPage.tsx`):
  услуга выбирается из реплики (`admin.services.list()`), ключ — id карточки, ссылка открывает карточку.
  Тест `backend-api/src/services/servicePricingCard.test.ts` — 7 проверок. Смоук
  `.claude/skills/verifier-electron/scripts/cdp-service-price-orders.mjs` обновлён под новый ключ.
  Ack сторожа связей: 9 модулей (`http-contract` → ai, android-app, backend, client-core, electron-main,
  engines, ipc-contract, part-lots, reports).

## Следующий шаг

**Подшаг 2b-2b — клиентские писатели услуг на дверь.** Ждёт двух решений владельца (см. «Открытые вопросы»).
После них — код в ветке `feat/track-b-b5a2-service-door-client`:

1. Новые IPC-каналы записи (образец — `electron-app/src/main/ipc/register/contracts.ts`): HTTP-дверь
   `/services` + write-through в локальную реплику `directory_services` (`syncStatus:'synced'`).
   Проброс в `electron-app/src/preload/index.ts`, типы — `shared/src/ipc/types.ts`.
2. Перевод писателей на дверь: `SimpleMasterdataDetailsPage.tsx` (`setOwnAttr`/`saveField`/`saveAll` —
   строгие поля `name`, `description`, `unit`, `price`, `engine_brand_ids`; `shop`, `article`,
   `attachments`, `photos`, `part_ids` остаются EAV), `WorkOrderDetailsPage.tsx:1618-1691`
   (быстрое создание услуги из наряда), `ServicesByBrandPage.tsx:155-170` (массовая правка марок),
   `createWarehouseNomenclatureFromDirectory.ts` (создание из пресета, только ветка `service`).
   Внимание: карточка услуги может быть открыта по id номенклатуры — id карточки берётся из
   `resolvedEntityIdRef.current`; новая карточка создаётся с client-side uuid (`POST /services`).
3. Гейт прав в UI (`electron-app/src/renderer/src/ui/auth/permissions.ts`) — по решению владельца.
4. Доки, ack сторожа связей, гейты, коммит, PR без мержа. После 2b — **2c** (снос триггеров зеркала
   `trg_mirror_directory_service_attr` поимённо + заморозка EAV `service` в `eavFreeze.ts`).

## Контекст

- План: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md) — §1.1.1 (проба на проде),
  §1.1 «B5a-2 часть 2» (разрез на 2a/2b-1/2b-2a/2b-2b/2c).
- Связанные коммиты: `f5a340fe` (2b-1), `8e412ce5` (2a), `b3a97338` (B5a-2 часть 1, PR #2643, в `main`);
  коммит 2b-2a — в PR #2646 (хеш менялся при amend — смотреть в PR).
- Открытые PR (все без мержа — мерж по слову владельца, порядок снизу вверх):
  [#2644](https://github.com/Valstan/MatricaRMZ/pull/2644) (2a, base `main`),
  [#2645](https://github.com/Valstan/MatricaRMZ/pull/2645) (2b-1, base — ветка 2a),
  [#2646](https://github.com/Valstan/MatricaRMZ/pull/2646) (2b-2a, base — ветка 2b-1).
- Прод: v3.176.0; миграции `0166`/`0167` на прод не накатывались.
- Локальные ветки с un-pushed коммитами: нет (ветка 2b-2 будет запушена в этом PR).

## Что не сработало

- **Смена ключа строки приказа переименованием колонки** — `service_price_history.nomenclature_id`
  объявлена `NOT NULL` с FK на `erp_nomenclature`, поэтому «просто переименовать в `service_id`» —
  не аддитивно и ломает FK. Сделано аддитивно: новая колонка `service_id` + ослабление `NOT NULL`
  у старой; прежние строки читаются как раньше, легаси-путь применения цены (EAV) сохранён.
- **Проверка дублей в двери услуг не годится для цены из приказа:** дверь отказывает, если две
  карточки совпали по всем полям, — а приказ обязан применить цену. Поэтому цена из приказа пишется
  прямо в `directory_services` мимо двери (с `sync_status='pending'`).
- **Заголовок pending-файла должен дословно совпадать с текстом ссылки в индексе** — иначе красный
  гейт `docsMemoryLayout.guard.test.ts` (и `closeSessionCheck.guard.test.ts`): правило H1 = `# ` + текст ссылки.

## Открытые вопросы для пользователя

1. **Право в UI для услуг.** Карточка рисуется под `masterdata.edit`, сервер требует `services.edit`.
   Варианты: (а) `services.edit` — как на сервере (мастер получает правку, техолог теряет путь,
   который сервер и так отбивает); (б) `services.edit || masterdata.edit` — UI шире сервера;
   (в) оставить `masterdata.edit`. Рекомендация — (а).
2. **Офлайн-редактирование услуг.** Дверь требует сети: (а) онлайн-только, как у договоров (рекомендация);
   (б) копить правки локально и слать при сети (объём больше); (в) не переводить писателей сейчас,
   оставив в 2b-2a только приказы о ценах.
   Оба пункта — [`pending/services-writers-to-door-2026-12-30.md`](pending/services-writers-to-door-2026-12-30.md).

## Не забыть

- **Снос зеркала — поимённо, без CASCADE:** триггер `trg_mirror_directory_service_attr` и функция
  `mirror_directory_service_attr` (миграция `0166`). Пока триггер жив, старый клиент, пишущий EAV `price`,
  перезапишет цену из приказа — это ожидаемо до 2c.
- **`warehouseService.ts:2155-2199`** вставляет `directory_services` без `syncStatus` (default `'synced'`),
  а публикатор берёт только `!= 'synced'` — попадёт ли такая строка в pull, не проверено.
- **Дыра `ui_screen` в `ledgerAuthz`** (fail-open по владению) — закрыть маленьким PR до B5d.
- **Живая проверка двери услуг на стенде не делалась**: локальная dev-база пустая (0 услуг) — только
  тесты на моках и прод-проба read-only.
