# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — этап A закрыт; этап B закрыт (B2 — приход со склада/выпуска и UI экземпляров — слит, PR #2568); дальше — этап C: сборка (резерв → установка → снятие).
**Updated:** 2026-12-23 (DeepSeek Harness / deepseek-flash session, на машине PC79)
**Branch:** `main`
**Last released version:** v3.170.0 на проде (выкачен 22.12.2026, merge `8078eeed`, теги `v3.170.0` + `android-v3.170.0`; приёмка по фактам зелёная)

## Текущая нитка

План [`plans/engine-visits-and-part-instances-2026-12.md`](plans/engine-visits-and-part-instances-2026-12.md) — заказ владельца 22.12.2026 и его решения:
1) каждый заезд — отдельная карточка в списке (обычный / повторный / рекламация), акты и история — у каждого заезда свои;
2) серийный номер уникален в пределах номенклатуры, глобальный поиск по номеру без указания детали;
3) приход в ремфонд — и из акта дефектовки, и оприходованием на склад; изготовление тоже приходит на склад и должно попадать в ремфонд;
4) себестоимость отложена до методики (решение 14.07.2026 в силе);
5) резерв детали под заезд нужен: выбрал из ремфонда → зарезервировал → поставил.

Этапы: A — заезды (сущность/карточка, миграция актов/истории/рекламаций); B — реестр экземпляров деталей, серийный поиск, приход; C — сборка (резерв → установка → снятие, списание из ремфонда, защита от двойной установки); D — история/отчёты, позже затраты.

Сделано (этап A):
- шаг 1, PR #2563: реестр заездов `erp_engine_visits` — миграция `0152_engine_visits.sql` (таблица, триггеры из `erp_engine_cards` (main/repeat) и `erp_engine_reclamations` (reclamation, seq = 1 + queue_no), бэкфилл), синк-контракт/публикатор/pull-push, реплики desktop/android/web, чтение `engineVisitReplica` + IPC `engineVisits:list`, домен `shared/domain/engineVisitRecords.ts`;
- шаг 2, PR #2564: вкладка «Заезды» (`engine_visits`, группа «Производство») — `EngineVisitsPage.tsx`: список заездов-карточек (вид, номер, марка, даты, накладные; фильтры по виду и поиск) и карточка заезда (реквизиты, рекламация, история ремонта по заездам через `splitEngineHistoryByVisitRecords`, переходы к другим заездам двигателя и в карточку двигателя);
- UI: `App.tsx` (lazy-страница, меню, availableTabs), `uiSections.ts`, `sectionAccess.ts`, `Tabs.tsx`, `listKitRegistry.ts` (on-kit), `feature-map/modules.json`, `ipc/sectionGate.ts` (`engineVisits:` → production), `auditObject.ts`;
- CDP-смоук `cdp-engine-visits-page.mjs` — PASS (16 проверок: меню, список, рекламация доезжает до реестра отдельной карточкой, фильтр, карточка заезда, переходы, карточка двигателя, уборка).
- шаг 3, ветка `feat/engine-visit-operations`: `visit_id` у `operations` — миграция `0153_operation_visit_id.sql` (колонка + индекс, бэкфилл по границам заездов, `BEFORE INSERT` триггер `fill_operation_visit_id`); синк-контракт (`operationRowSchema`/`OPERATION_FIELDS`), `applyPushBatch` с COALESCE, реплики desktop/android/web, клиентский `operationVisitAssignment` перед push;
- Для смоука в этой сессии: dev-only env `MATRICA_CDP_USER_DATA_DIR` (переопределить userData CDP-стенда; AppData в сессии DSH не пишется); подробности — `docs/machines/parts/PC79/cdp-drivers.md`.

Сделано (этап B, шаг 1, PR #2566):
- миграция `0154_part_instances.sql` — `erp_part_instances` (уникальность `(nomenclature_id, serial_number)` среди живых) + `erp_part_instance_events`; бэкфилл из `repair_fund_instance` (дедуп по номеру без регистра, статус/классификация/заезд), события миграции; `pending` → публикатор;
- синк: `SyncTableName.ErpPartInstances`/`ErpPartInstanceEvents`, DTO/registry/authz/domains/ledger, `partInstanceSyncPublisherService` (+ старт в `index.ts`), pgSyncTables/pullChangesSince, реплики desktop/android/client-core, `syncService` pull/upsert; `syncUnpublishedRowsGuard`;
- сервис `partInstanceService` (приход/список/события/поиск) + REST `/warehouse/repair-fund/part-instances`, `/…/:id/events`, `/…/receive`; захват дефектовки пишет реестр идемпотентно; домен `shared/src/domain/partInstances.ts` + тесты (уникальность, идемпотентность, конфликты).

Сделано (этап B, шаг 2 / B2, PR #2568):
- автоматический приход номерных экземпляров при проводке складского документа (`postWarehouseDocument`): `stock_receipt`, `engine_dismantling`, `assembly_return`, `production_release`, `stock_transfer`; серийные номера строки — `payload.serialNumbers` (через запятую/перенос/массив), число номеров = количеству;
- гейт до проводки `previewDocumentPartInstanceReceipts` (дубли в документе и конфликты с живыми экземплярами останавливают документ); существующий экземпляр на другом складе переезжает (`update` + событие `transfer`), статус по месту (`in_fund` для ремфонда, `in_stock` для остальных);
- UI: вкладка «Экземпляры деталей» (`part_instances`, группа «Склад») — `PartInstancesPage.tsx`: список с фильтром статуса и глобальным поиском по серийному номеру, карточка с журналом событий и переходом в карточку двигателя; реплика `partInstanceReplica.ts`, IPC `partInstances:list`/`partInstances:events`; поле «Серийные номера» в строках складских документов (`StockDocumentDetailsPage.tsx` — для приходных типов, включая `stock_receipt`, перемещения и `assembly_return`);
- тесты: `shared/src/domain/partInstances.test.ts` (статус/место, разбор номеров, переезд), `backend-api/src/tests/partInstanceDocumentReceipt.test.ts` (гейт документа); CDP-смоук `cdp-part-instances-page.mjs` — PASS (21 проверка: меню, список, поиск по серийному номеру, карточка и журнал, колонка «Серийные номера»; фикстура `SMOKE-B2-0001` в ремфонде dev-стенда main).

## Следующий шаг

- Этап C (отдельный PR): сборка — резерв детали под заезд (`in_fund → reserved`), установка (`reserved → installed`, складское списание из ремфонда, событие в журнал), снятие/замена (`installed → in_fund`/`scrapped`), защита от двойной установки на сервере; строки сборки у заезда/двигателя, UI раздела «Сборка». Открытые вопросы — в плане; по умолчанию: количественные детали — остатком (экземпляр только для серийных).

**При выкатке уже слитого (обязательно):**
1. `db:migrate` применит `0151_repair_stage_clean_names.sql`, `0152_engine_visits.sql` (реестр заездов; бэкфилл-mark pending опубликует публикатор), `0153_operation_visit_id.sql` (visit_id у операций + триггер) и `0154_part_instances.sql` (реестр экземпляров деталей; бэкфилл-mark pending опубликует публикатор).
2. На проде `stages:refresh-names -- --apply` — переписать старые снимки имён в `operations.meta_json`.
3. На проде `ui:tighten-global-density` (dry-run), затем `--apply` — плотность строк списков (`lists.rowPaddingY 3 → 2`) + поднять версию настроек.
4. Проверить: высота строк/шапок, перетаскивание колонок за шапку, чистые названия этапов, счётчик повторов, отбор «На заводе».

## Контекст

- В `main` сверх `3.170.0`: семь доработок (#2551, #2552, #2553, #2555, #2557, #2559, #2560) + этап A (#2563, #2564, #2565) + этап B шаг 1 (#2566) + этап B шаг 2 (#2568).
- Текущий план: [`plans/engine-visits-and-part-instances-2026-12.md`](plans/engine-visits-and-part-instances-2026-12.md).
- Прод не трогали: `v3.170.0`, `/health` ok, миграции `0148–0150`; `0151–0154` в `main`.
- Локальная dev-БД `main` догнана миграциями `0153–0154` (`migrate-and-seed.ps1`, 23.12.2026) — без них приход экземпляров падал на `erp_part_instances.last_server_seq`.
- В рабочем дереве чужие незакоммиченные `AGENTS.md`, `PRODUCT.md`, `docs/agents/` — **не трогать и не коммитить**.
- В stash — 11 записей, не трогать; верхняя (`stageB truncated migrate/schema`) — временный слепок обрезанных файлов из этой сессии, её можно удалить.

## Что не сработало

_-_
- Локальный `pg`-скрипт создания скретч-базы подвесился на connect; psql с тем же пользователем работает — для проверки миграции брать psql (и `db:migrate` с env PGHOST/PGDATABASE на скретч-БД).
- CDP-стенд в сессии DSH: `ELECTRON_RUN_AS_NODE=1` в окружении ломает запуск Electron (падает на `import { net } from 'electron'`), без sandbox Electron падает с 0xC0000005 → перед запуском `Remove-Item Env:ELECTRON_RUN_AS_NODE` и `$env:ELECTRON_DISABLE_SANDBOX='1'`; AppData-Roaming в сессии не пишется (0x5) → `MATRICA_CDP_USER_DATA_DIR=<workspace>\...`; Electron стартовать долгоживущим background-job, иначе умирает вместе с вызовом; первый заход на новую вкладку может дёрнуть Vite-optimize и перезагрузить страницу.
- Electron-vite dev (Vite FS-ватчер) в сессии упал с `EBUSY` на временном каталоге `*.tmpdir` после атомарной правки `StockDocumentDetailsPage.tsx` при запущенном стенде — не править файлы под работающим CDP-стендом (или перезапустить его после правки); после падения watcher удалить оставшийся `.*tmpdir` и перезапустить `start-electron.ps1 -Cdp`.
- `start-backend.ps1`/`start-electron.ps1` должны оставаться в UTF-8 **с BOM**: PowerShell 5.1 читает файл без BOM как ANSI, кириллица в комментариях ломает парсер. При правке этих скриптов BOM сохранять; `setup-db.ps1 -Stand` без `PGPASSWORD`/pgpass висит на вводе пароля — для env использовать `Import-DotEnv`, как в `start-backend.ps1`.

## Открытые вопросы для пользователя

На этапы C–D (см. план): количественные детали — только остатком или экземплярами; все ли `production_release` идут в ремфонд; когда снимать резерв; формат отчёта для бухгалтерии.

## Не забыть (low-priority)

- Довезти до парка ближайшим релизом (`/reliz`) семь доработок и выполнить шаги выкатки.
- `meow-memory`: в профиле DSH выставлен `promptLang: 'ru'`, плагин нужно перезагрузить; память рабочей области на паузе из-за untracked `.dsh-meow/`.
