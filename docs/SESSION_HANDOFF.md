# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** IDLE — план `engine-visits-and-part-instances-2026-12` (этапы A–D) завершён и выпущен в v3.171.0 (23.12.2026); открытых ниток по нему нет. Следующая работа — из `PENDING_FOLLOWUPS.md` / новых промтов.
**Updated:** 2026-12-23 (DeepSeek Harness / deepseek-flash session, на машине PC79)
**Branch:** `main`
**Last released version:** v3.171.0 на проде (выкачен 23.12.2026, теги `v3.171.0` + `android-v3.171.0`; health/updates/APK приняты)

## Что закрыто в v3.171.0

- **Этап A (PR #2563–#2565)** — заезды двигателя отдельными карточками: реестр `erp_engine_visits` (миграция 0152), вкладка «Заезды» и карточка заезда, `operations.visit_id` (0153).
- **Этап B (PR #2566, #2568)** — реестр номерных экземпляров `erp_part_instances` + журнал (0154), синк/реплики, поиск по серийному номеру, приход с дефектовки/склада/выпуска/вручную, вкладка «Экземпляры деталей».
- **Этап C (PR #2570)** — сборка заезда: `erp_assembly_lines` (0155), резерв → установка → снятие, списание из ремфонда в «в сборке», защита от двойной установки, раздел «Сборка» в карточке заезда.
- **Этап D (PR #2572)** — отметки переходов `installed_at`/`removed_at`/`removed_reason` (0156) и 4 отчёта: «Из чего собран двигатель», «Детали, ушедшие на двигатели за период», «Движение и история детали», «Резервы ремфонда»; колонка «Документ» в журнале экземпляра.
- В релиз также вошли семь доработок 22.12.2026 (плотные строки, перетаскивание колонок, чистые названия этапов, «На заводе», номер накладной в пакетном приёме, нумерация строк, виджет «Валентинок»).
- План: [`plans/engine-visits-and-part-instances-2026-12.md`](plans/engine-visits-and-part-instances-2026-12.md) — этапы A–D закрыты; себестоимость/суммы — отложены до методики (решение 14.07.2026).

## Контекст

- Прод на `v3.171.0`; миграции `0151–0156` применены; при выкатке выполнены `stages:refresh-names` и `ui:tighten-global-density`.
- Новые sync-таблицы релиза (`erp_engine_visits`, `erp_part_instances`, `erp_part_instance_events`) после выкатки проштампованы `sync:restamp`, чтобы старые клиенты после обновления получили строки.
- CDP-смоуки: `cdp-engine-visits-page.mjs`, `cdp-part-instances-page.mjs`, `cdp-assembly-lines.mjs`, `cdp-assembly-reports.mjs` — PASS.
- Локальная dev-БД `main`: миграции `0153–0156` применены; фикстура `SMOKE-B2-0001` (TEST-PART) в ремфонде.
- В рабочем дереве чужие незакоммиченные `AGENTS.md`, `PRODUCT.md`, `docs/agents/` — **не трогать и не коммитить**.
- В stash — 11 записей, не трогать; верхняя (`stageB truncated migrate/schema`) — временный слепок обрезанных файлов этой сессии, её можно удалить.
- `meow-memory`: в профиле DSH выставлен `promptLang: 'ru'`, плагин нужно перезагрузить; память рабочей области на паузе из-за untracked `.dsh-meow/`.

## Что не сработало

- Локальный `pg`-скрипт создания скретч-базы подвесился на connect; psql с тем же пользователем работает — для проверки миграции брать psql (и `db:migrate` с env PGHOST/PGDATABASE на скретч-БД).
- CDP-стенд в сессии DSH: `ELECTRON_RUN_AS_NODE=1` в окружении ломает запуск Electron (падает на `import { net } from 'electron'`), без sandbox Electron падает с 0xC0000005 → перед запуском `Remove-Item Env:ELECTRON_RUN_AS_NODE` и `$env:ELECTRON_DISABLE_SANDBOX='1'`; AppData-Roaming в сессии не пишется (0x5) → `MATRICA_CDP_USER_DATA_DIR=<workspace>\...`; Electron стартовать долгоживущим background-job, иначе умирает вместе с вызовом; первый заход на новую вкладку может дёрнуть Vite-optimize и перезагрузить страницу.
- Electron-vite dev (Vite FS-ватчер) в сессии упал с `EBUSY` на временном каталоге `*.tmpdir` после атомарной правки `StockDocumentDetailsPage.tsx` при запущенном стенде — не править файлы под работающим CDP-стендом (или перезапустить его после правки); после падения watcher удалить оставшийся `.*tmpdir` и перезапустить `start-electron.ps1 -Cdp`.
- `start-backend.ps1`/`start-electron.ps1` должны оставаться в UTF-8 **с BOM**: PowerShell 5.1 читает файл без BOM как ANSI, кириллица в комментариях ломает парсер. При правке этих скриптов BOM сохранять; `setup-db.ps1 -Stand` без `PGPASSWORD`/pgpass висит на вводе пароля — для env использовать `Import-DotEnv`, как в `start-backend.ps1`.
- Правка `electron-app/src/main/**` при запущенном `electron-vite dev` в этой сессии не пересобрала `dist/main` — после изменения main-кода перезапускать `start-electron.ps1 -Cdp`.
- `httpAuthed` не выставляет `Content-Type`: для новых POST-дверей (`assemblyLineService` в main) заголовок `Content-Type: application/json` задаётся явно, иначе express отдаёт пустой `req.body` и zod отвечает `visitId: Required`.

## Открытые вопросы для пользователя

- Себестоимость и суммы в отчётах — после методики (решение 14.07.2026); количественные детали — по остатку; все ли `production_release` идут в ремфонд; когда снимать резерв; формат отчёта для бухгалтерии.
- Полевая приёмка новых разделов (заезды, экземпляры деталей, сборка, отчёты) на боевом клиенте — за владельцем/операторами.

## Не забыть (low-priority)

- Полевая приёмка v3.171.0 на машинах парка (заезды, экземпляры деталей, сборка, отчёты).
- `meow-memory`: перезагрузить плагин / проверить память рабочей области.
