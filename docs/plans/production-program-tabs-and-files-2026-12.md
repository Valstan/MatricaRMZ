# План нитки: производственная программа — вкладки и вложения (фото и документы)

**Заказ владельца:** 04.12.2026, голосом: «в каждой производственной программе были прикрепленные файлы, несколько файлов… туда будут прикрепляться подписанные производственные программы, отсканированные, подписанные и снова отсканированные». Плюс: карточка программы — с вкладками («сама программа» · «просмотр, как на печати» · «фото и документы»), а набор управления файлами — **тот же единый модуль**, что уже есть в программе.

**Статус:** код написан, гейты зелёные, **CDP-смоук на стенде пройден (16 проверок)** · **Совет:** [`../council/2026-12-04-production-program-files-tabs/99-verdict.md`](../council/2026-12-04-production-program-files-tabs/99-verdict.md) · **Ветка:** `feat/production-program-files-tabs` (worktree `.claude/worktrees/pp-files-tabs`)

**Глобальная линза:** модуль вложений `AttachmentsModule` + `AttachmentsPanel` (`electron-app/src/renderer/src/ui/components/AttachmentsModule.tsx:26`) · дубль: **нет** (модуль один на всю программу) · действие: **подключить существующий модуль** + завести место для перечня файлов программы.

**Заводская линза:** участок — ППО, производственная программа как документ (отчётность ППО) · затор: **не двигает** главный затор (начало сборки — ручной подбор из обезличенного фонда, `docs/zavod/FACTORY_MODEL.md` §3); фича чинит СКВОЗНУЮ ДОКУМЕНТАЦИЮ (скан подписанной программы лежит рядом с планом, а не в тетрадке) · поток: **не ломает** — обезличивание деталей, ремфонд, партия/`stamped_number`, подпись и ответственный не затрагиваются.

## Что делаем

1. **Вкладки на странице открытой программы** (общая полоса `CardTabs`, панели смонтированы и скрываются через `hidden`):
   - **«Программа»** — как сейчас: шапка, поля, набор позиций, список «Готовая продукция» + счётчик **«листов: N»** (остаётся здесь).
   - **«Как на печати»** — живой лист (тот же печатный HTML и масштаб, что сейчас стоят узкой колонкой) + кнопка «Печать программы» → существующее окно предпросмотра.
   - **«Фото и документы»** — `AttachmentsModule` со `scope` программы.
2. **Место для перечня файлов** — колонка `attachments text` в `erp_production_programs` (JSON `FileRef[]`, как `signature_slots`), с проводом **в зеркало** (карта полей синка → DTO → издатель → клиентская реплика → паритет Android).
3. **Запись без гонки** — PATCH: **добавление** (союз по `id` на сервере) и **явное снятие** по `id`.
4. **Доступ** — ветка в `computeFileAccess` (файл программы читает тот, у кого есть `production_program.view`) + клиентская капка `canDeleteFiles`.
5. **Печать** — опции печати вынести в один общий помощник (три копии → одна), вкладка и список берут его.

## Файлы

**Сервер:** `backend-api/drizzle/0145_production_program_attachments.sql` + `meta/_journal.json` · `backend-api/src/database/schema.ts` · `backend-api/src/services/productionProgramService.ts` · `backend-api/src/routes/productionProgram.ts` · `backend-api/src/services/fileAccessService.ts` · `backend-api/src/services/sync/productionProgramSyncPublisherService.ts`

**Контракт синка:** `shared/src/sync/registry.ts` · `shared/src/sync/dto.ts`

**Домен:** `shared/src/domain/productionProgramAttachments.ts` (разбор/сборка/слияние/дельта перечня файлов) + экспорт в `shared/src/index.ts` · `shared/src/domain/productionProgram.ts` (DTO программы)

**Клиент:** `electron-app/src/main/database/schema.ts` + `migrate.ts` · `electron-app/src/main/services/migrations/clientSchemaMigrations.ts` · `electron-app/src/main/ipc/register/productionProgram.ts` · `electron-app/src/preload/index.ts` · `electron-app/src/renderer/src/ui/auth/permissions.ts` · `electron-app/src/renderer/src/ui/App.tsx` · `electron-app/src/renderer/src/ui/pages/ProductionProgramPage.tsx` · `electron-app/src/renderer/src/ui/components/ProductionProgramPrintPreview.tsx` (база опций печати) · `electron-app/src/renderer/src/ui/utils/productionProgramPrintBase.ts` (новый общий помощник печати) · `electron-app/src/renderer/src/ui/global.css` (спрятать печать на планшете)

**Тесты:** `shared/src/domain/productionProgramAttachments.test.ts` · `backend-api/src/tests/productionProgramAttachments.test.ts` · `backend-api/src/services/productionProgramFiles.guard.test.ts` · правки `backend-api/src/tests/productionProgramPublisher.test.ts` и `electron-app/src/renderer/src/ui/pages/ProductionProgramPage.guard.test.ts`

**Планшет:** `android-app/src/db/migrate.ts` · `android-app/src/db/migrations/clientSchemaCompatible.ts`

**Доки:** `docs/GLOBAL_MODULES.md` · `docs/CODEBASE_MAP.md` · `docs/SESSION_HANDOFF.md` · `docs/PENDING_FOLLOWUPS.md` + `docs/pending/production-program-files-pending-2026-12.md` · `docs/council/INDEX.md` · `docs/gotchas/M265.md` + `docs/GOTCHAS.md` · `docs/zavod/PROGRAM_EFFECTS.md` (после отгрузки)

## Порядок и гейты

1. Схема + контракт синка + зеркало (сервер, shared, electron, android).
2. Серверные двери: приёмка PATCH, слияние списка, доступ к файлу.
3. Клиент: вкладки, вкладка файлов, права.
4. **Гейты (порядок обязателен):** `node scripts/docs/close-session-check.mjs --forms` → `corepack pnpm -F @matricarmz/shared -F @matricarmz/backend-api -F @matricarmz/web-admin build` → `corepack pnpm -r typecheck` → `corepack pnpm -F @matricarmz/electron-app typecheck:test` → `corepack pnpm -r lint` → `corepack pnpm -r test` → CI зелёный → PR → merge (squash).
5. **Смоук** — по правилу AGENTS.md (UI-правка ⇒ CDP e2e-смоук на стенде `verifier-electron`); если стенд не поднимается — в теле PR явной строкой «смоук не гнался, почему».

## Что делаем НЕ делаем

- **Не заводим** свою панель файлов, свой сканер, свою печать файлов — это всё уже в общем модуле.
- **Не заводим** новый код права и не расширяем права: «прикрепить» = `files.upload` + `production_program.edit`.
- **Не привязываем** файлы к строке плана: владелец said «в каждой производственной программе», а у строк-двигателей и деталей свои карточки с файлами.
- **Не трогаем** прод-данные: миграция аддитивная, откат — обратное удаление колонки; выкатка — отдельным релизным шагом.
- **Не меняем** печатную форму программы и разбивку на листы: расчёт остаётся в `shared/src/domain/productionProgramPagination.ts`.

## Приёмка

Проверено на стенде (`verifier-electron`, CDP-смоук 04.12.2026) — стендовая часть; полевая приёмка на парке за владельцем:

- [x] Три вкладки переключаются; «листов: N» виден на «Программе», лист — на «Как на печати», числа совпадают.
- [x] Панели вкладок **смонтированы**: переключение скрывает панель, а не размонтирует её.
- [x] Во вкладке «Фото и документы» — общий модуль вложений: «Добавить файл», «Вставить из буфера», фильтр, действия над файлами (тот же набор, что в карточке двигателя).
- [x] Файл прошёл весь путь: PATCH → сервер → зеркало → реплика клиента; снятие по id принято сервером.
- [ ] Живой приём: «Добавить файл», «Со сканера», перетаскивание, фото с планшета, «Сохранить все», «На флешку / в папку…», «Собрать в PDF», «Удалить выбранные» — **тот же** набор, что в карточке двигателя (окно выбора файла на стенде не открывается).
- [ ] Файл программы читает другой оператор с правом `production_program.view` (не 403) — на стенде один оператор; без `files.upload` кнопки загрузки нет (капка в коде, живая проверка — за владельцем).
- [ ] Гонка: две машины, одна программа — файлы обоих на месте (дельта на сервере покрыта тестами слияния, гонка на двух машинах — за владельцем).
- [x] Зеркало: на другой машине список файлов тот же (проверено на стенде: файл доехал в реплику через зеркало).
- [x] Миграция аддитивная; `db:migrate` на проде — отдельным релизным шагом (гейт #025 не срабатывает).

## Открытые пункты (в PENDING)

- Печать скана-PDF по содержимому в программе не работает (печатаются только картинки) — «распечатать подписанный оригинал» не выйдет.
- «Почта» как **источник** вложений не существует ни в одном модуле (почта есть только как действие «отправить»).
- `files.delete` и кнопка удаления в других карточках: клиент это право не считает, сервер отвечает 403 — расхождение общее, не только программы.
