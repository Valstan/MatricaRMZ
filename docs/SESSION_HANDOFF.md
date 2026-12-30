# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B5a-2 → B5d → B6)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-30 (DeepSeek Harness, PC79)
**Branch:** `feat/track-b-b5b-warehouse-mirror` (B5b-1; основана на 2c `feat/track-b-b5a2-service-freeze`)
**Last released version:** v3.176.0 (29.12.2026)

## Текущая нитка

Трек B: перевод EAV в строгие таблицы. **B5a-2 (услуги) закрыта по коду:** PR #2644 (2a),
#2645 (2b-1), #2646 (2b-2a), #2647 (2b-2b), #2648 (2c) — все открыты, мерж по слову владельца
снизу вверх. **B5b (складские справочники) разрезан на два подшага:** B5b-1 — зеркало и
читатели (этот PR), B5b-2 — флип писателей, FK, заморозка и вывод `warehouse_ref` (следующий).

## Что сделано в этой сессии

- **B5b-1 — строгие зеркала складских справочников.** Миграция
  `0169_warehouse_dictionaries_mirror.sql` создаёт `directory_nomenclature_groups`,
  `directory_units`, `directory_stock_write_off_reasons` (id = `entities.id`, поля
  `name/kind`, `name/short_code`, `name/code/reason_class`), бэкфилл из EAV и триггеры
  `mirror_directory_nomenclature_group_*`, `mirror_directory_unit_*`,
  `mirror_directory_stock_write_off_reason_*`.
- **Синк pull-only:** таблицы в `shared/src/sync/tables.ts`, DTO/реестре, `ledgerAuthz`
  (owner server, requirement superadmin), `syncTableDomains`, `ledger`, картах pull/снапшота
  и публикаторе словарей; клиентские реплики — `electron-app/src/main/database/schema.ts`
  + parity-DDL в electron/android/client-core, `syncService` (pull/apply) и `errorRecovery`.
- **Читатели переведены на строгие таблицы:** сервер — `warehouseService.listWarehouseReferenceData`
  (+ unit-lookup в зеркалах марок/изделий), клиент — `erpService.localWarehouseLookups` и
  `localNomenclatureRefs`. EAV пока источник правды: писатели (серверные `ensureNomenclatureGroupByName`,
  `ensureContractWriteoffReasonSeeded`, скрипты; клиентские quick-create и пресеты) не тронуты,
  зеркало держит строгие строки синхронными.
- Тесты: `dictionaryPublisher.test.ts` расширен тремя таблицами; `auditObject` маппит новые
  таблицы на типы сущностей.

## Следующий шаг

**B5b-2 — флип складских справочников:**
1. Перевести серверных писателей на строгие таблицы: `warehouseService.ensureNomenclatureGroupByName`,
   `ensureContractWriteoffReasonSeeded`/`resolveContractWriteoffReasonId`, скрипты
   (`seedNomenclatureGroups`, `seedNomenclatureVerifyFixture`, `seedPortfolioDemo`,
   `importZamenaKrBomNorms`, `migrateDirectoriesToNomenclature`).
2. Клиентские писатели: quick-create в `NomenclatureDetailsPage` (группа/единица; `warehouse_ref`
   вывести), `masterdataClassicPreset` (unit/nomenclature_group/stock_write_off_reason/warehouse_ref).
3. Перевесить FK `erp_nomenclature.group_id` / `unit_id` с `entities.id` на строгие таблицы
   (B1-прецедент `0083`: искать констрейнты по pg_constraint, не по имени).
4. Заморозить в `eavFreeze.ts` коды трёх типов; снести триггеры зеркала поимённо.
5. Вывести `warehouse_ref` из трёх клиентских мест (NomenclatureDetailsPage:942,1436;
   masterdataClassicPreset:143) и погасить призрачные строки.
**Перед миграцией** — read-only сверка дублей групп номенклатуры на проде (прод-БД из агентской
сессии недоступна — нужна помощь владельца/машины с доступом).

## Контекст

- План: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md) §1.2.
- Открытые PR: #2644 → #2645 → #2646 → #2647 → #2648 → этот PR (B5b-1).
- Прод: v3.176.0; миграции `0166`–`0169` на прод не накатывались.

## Не забыть

- **B5b-1 читатели уже строгие, писатели ещё EAV** — это временное состояние: любая новая
  запись EAV должна проходить через триггеры зеркала (они живы до B5b-2).
- **`warehouseService.ts:2155-2199`** вставляет `directory_services`/`directory_*` без
  `syncStatus` (default `'synced'`), а публикатор берёт только `!= 'synced'` — при B5b-2
  проверить и, если нужно, ставить `pending`.
- **Дыра `ui_screen` в `ledgerAuthz`** (fail-open по владению) — закрыть маленьким PR до B5d.
- **Generic `AdminPage`** для услуги после 2c получает `frozen_eav_attr` (как contract/engine);
  для складских типов после B5b-2 будет то же — generic-редактор не переводился.
- **Мягкий диалог дублей** в `SimpleMasterdataDetailsPage` всё ещё читает EAV; жёсткий дубль
  отбивает дверь услуг. Кандидат на отдельную нитку.
