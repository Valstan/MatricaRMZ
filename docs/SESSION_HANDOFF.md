# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — этап A: реестр заездов и UI (список «Заезды» + карточка заезда) готовы; осталось `visit_id` у актов/истории.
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
- шаг 2, ветка `feat/engine-visits-ui`: вкладка «Заезды» (`engine_visits`, группа «Производство») — `EngineVisitsPage.tsx`: список заездов-карточек (вид, номер, марка, даты, накладные; фильтры по виду и поиск) и карточка заезда (реквизиты, рекламация, история ремонта по заездам через `splitEngineHistoryByVisitRecords`, переходы к другим заездам двигателя и в карточку двигателя);
- UI: `App.tsx` (lazy-страница, меню, availableTabs), `uiSections.ts`, `sectionAccess.ts`, `Tabs.tsx`, `listKitRegistry.ts` (on-kit), `feature-map/modules.json`, `ipc/sectionGate.ts` (`engineVisits:` → production), `auditObject.ts`;
- CDP-смоук `cdp-engine-visits-page.mjs` — PASS (16 проверок: меню, список, рекламация доезжает до реестра отдельной карточкой, фильтр, карточка заезда, переходы, карточка двигателя, уборка).
- Для смоука в этой сессии: dev-only env `MATRICA_CDP_USER_DATA_DIR` (переопределить userData CDP-стенда; AppData в сессии DSH не пишется); подробности — `docs/machines/parts/PC79/stand.md`.

## Следующий шаг

- Этап A, шаг 3 (отдельный PR): `visit_id` у `operations` (акты `engine_inventory` и история ремонта) — аддитивная колонка в синк-контракте + бэкфилл по границам заездов (правило — `shared/domain/engineVisitRecords.ts` / `splitEngineHistoryByVisitRecords`; неоднозначные — в отчёт). После него этап A закрыт, дальше этап B.

**При выкатке уже слитого (обязательно):**
1. `db:migrate` применит `0151_repair_stage_clean_names.sql` и `0152_engine_visits.sql` (новый реестр заездов; бэкфилл-mark pending опубликует публикатор).
2. На проде `stages:refresh-names -- --apply` — переписать старые снимки имён в `operations.meta_json`.
3. На проде `ui:tighten-global-density` (dry-run), затем `--apply` — плотность строк списков (`lists.rowPaddingY 3 → 2`) + поднять версию настроек.
4. Проверить: высота строк/шапок, перетаскивание колонок за шапку, чистые названия этапов, счётчик повторов, отбор «На заводе».

## Контекст

- В `main` сверх `3.170.0`: семь доработок (#2551, #2552, #2553, #2555, #2557, #2559, #2560) + этап A шаг 1 (#2563); этап A шаг 2 — ветка `feat/engine-visits-ui` (этот PR).
- Текущий план: [`plans/engine-visits-and-part-instances-2026-12.md`](plans/engine-visits-and-part-instances-2026-12.md).
- Прод не трогали: `v3.170.0`, `/health` ok, миграции `0148–0150`; `0151` и `0152` в `main`.
- В рабочем дереве чужие незакоммиченные `AGENTS.md`, `PRODUCT.md`, `docs/agents/` — **не трогать и не коммитить**.
- В stash — 10 записей, не трогать.

## Что не сработало

_-_
- Локальный `pg`-скрипт создания скретч-базы подвесился на connect; psql с тем же пользователем работает — для проверки миграции брать psql (и `db:migrate` с env PGHOST/PGDATABASE на скретч-БД).
- CDP-стенд в сессии DSH: `ELECTRON_RUN_AS_NODE=1` в окружении ломает запуск Electron (падает на `import { net } from 'electron'`), без sandbox Electron падает с 0xC0000005 → перед запуском `Remove-Item Env:ELECTRON_RUN_AS_NODE` и `$env:ELECTRON_DISABLE_SANDBOX='1'`; AppData-Roaming в сессии не пишется (0x5) → `MATRICA_CDP_USER_DATA_DIR=<workspace>\...`; Electron стартовать долгоживущим background-job, иначе умирает вместе с вызовом; первый заход на новую вкладку может дёрнуть Vite-optimize и перезагрузить страницу.

## Открытые вопросы для пользователя

На этапы B–D (см. план): количественные детали — только остатком или экземплярами; все ли `production_release` идут в ремфонд; когда снимать резерв; формат отчёта для бухгалтерии.

## Не забыть (low-priority)

- Довезти до парка ближайшим релизом (`/reliz`) семь доработок и выполнить шаги выкатки.
- `meow-memory`: в профиле DSH выставлен `promptLang: 'ru'`, плагин нужно перезагрузить; память рабочей области на паузе из-за untracked `.dsh-meow/`.
