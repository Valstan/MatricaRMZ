# Схематор: место для перечня вложений производственной программы

## 1. Вердикт

**Колонка `attachments text` (nullable) в `erp_production_programs` — по образцу `signature_slots`; отдельная таблица не нужна.** Уверенность: **высокая** (все факты — по коду репозитория); средняя только в одном месте — привязка «к программе» против «к строке плана» (вопрос к владельцу, сценарий в §4).

**Мой прошлый урок (пересекается):** [`docs/advisors/schema/memory/2026-12-03-web-admin-stage2-replica.md`](../../advisors/schema/memory/2026-12-03-web-admin-stage2-replica.md) — «откат миграции в клиенте — это rebuild, а не resume», и «фаза contract в клиенте отсутствует, клиентская схема живёт в expand». Здесь это значит: откат клиента = пересборка реплики, и это надо сказать владельцу заранее (§6.4).

## 2. Варианты (цена и риск)

**A. Колонка в строгой таблице (рекомендую).** `erp_production_programs.attachments text` — JSON `FileRef[]`, nullable. Прецедент в этой же таблице: `signature_slots` (текст, три значения: null / [] / список) — `backend-api/src/database/schema.ts:2698`; серверная миграция `0142` — `backend-api/drizzle/0142_production_program_signature_templates.sql:44-48`. EAV под заморозкой (`AGENTS.md:267`), а `file_assets` не знает владельца (`backend-api/src/database/schema.ts:356-395` — колонок owner нет; `scope` влияет только на путь на диске, `backend-api/src/routes/files.ts:114-117`) ⇒ перечень обязан жить у объекта.
Цена: 1 `.sql` + 1 запись журнала + серверная сторона (схема, DTO/сервис, PATCH-схема, издатель зеркала, реестр полей синка, DTO-схема синка) + клиентская сторона (схема реплики, DDL, версионный шаг, зеркало в android, маппинг pull) — **≈14 файлов, все правки аддитивные**.
Риск: весь список в одной строке ⇒ при одновременном прикреплении у двух операторов последняя запись перезаписывает первую (lost update). Лечится на сервере дверью «дописать файл» вместо «записать список» (зона прав), не схемой.

**B. Отдельная таблица `erp_production_program_attachments`** (по образцу `erp_contract_payment_slots`, `erp_production_program_rows`). Плюс: файл — строка, lost update нет, место для полей «категория/описание», FK на `file_assets`. Минус: **новая таблица в контракте синка** ⇒ запись в `SyncTableName` (`shared/src/sync/tables.ts:102`), реестр + DTO-схема (`shared/src/sync/registry.ts:1241-1248`, `shared/src/sync/dto.ts:736`), **владение** в двух местах (`shared/src/domain/ledgerAuthz.ts:143`, `:336`) — иначе краснеет сторож «ровно те же таблицы, что в SyncTableName» (`shared/src/domain/syncTableOwnership.guard.test.ts:21-25`), плюс своя строка в издателе зеркала, своя таблица в реплике клиента и её версионный шаг. Цена **≈2× варианта A**; оправдана, только если файлов на программу много (десятки+) или нужна история прикреплений.

**C. Не делать.** Перечень не появляется, критерий успеха №3 брифа не закрыт, вкладка «Фото и документы» пустая. Цена ноль, но фича не выходит; беру как базу сравнения, а не как рекомендацию.

## 3. Чем проверяется за день

1. `node scripts/ci/check-migration-order.mjs --base origin/main --require-base` → 0 нарушений (Р1 журнал↔файлы, Р2 отметки растут, Р3 порядок слияния, Р4 отметка новее максимума базовой ветки) — `scripts/ci/check-migration-order.mjs:180-255`; шаг CI — `.github/workflows/migrations-check.yml:58-59`.
2. `pnpm -F @matricarmz/backend-api test` → зелёные `drizzleJournal.guard.test.ts` (последняя запись журнала — самая новая, `:60-69`) и `migrationSchema.guard.test.ts` (каждую колонку схемы создаёт какая-то миграция, `:76-85`).
3. Чистая PG из CI: `pnpm -C backend-api db:migrate` на пустой базе применяет все миграции (`.github/workflows/migrations-check.yml:79-80`) ⇒ новый `.sql` валиден; повторный прогон — не падает (`ADD COLUMN IF NOT EXISTS`).
4. Клиент: на копии долгоживущей БД — `PRAGMA table_info('erp_production_programs')` показывает новую колонку после старта (безусловный ALTER под PRAGMA-проверкой), и на свежей установке — из `CREATE TABLE`; обе точки — `electron-app/src/main/database/migrate.ts:645-660` и `:1279-1281`.
5. Сквозняк на dev-стенде: прикрепить файл к программе на клиенте А ⇒ в PG колонка заполнена, в журнале синка строка несёт ключ, клиент Б (той же версии) видит файл; клиент СТАРОЙ версии тянет pull без ошибки и просто не показывает вкладку (см. §6.2).
6. `checkReplicaStrictness` — 0 нарушений: серверная колонка, которой нет в реплике, нарушением не является (сверяются клиентские колонки), а клиентская NOT NULL без default — нарушение (`backend-api/src/scripts/checkReplicaStrictness.ts:129-147`).

## 4. Что заставит передумать

- **Владелец захочет привязку к строке плана, а не к шапке** ⇒ модель меняется: `scope.ownerId` = id строки, перечень живёт в `erp_production_program_rows` (риск уже назван в `05-global-lens.md:31`). Тогда вариант A остаётся, но колонка уезжает в таблицу строк.
- **Файлов на программу станет много** (десятки и больше, каждый со своим описанием) ⇒ вариант B; критерий: колонка начала расти, а правка шапки переписывает список целиком.
- **Парк клиентов не обновляем** ⇒ вкладку никто не увидит: серверная часть может ехать, фича не взойдёт (серверная колонка без клиентской реплики — мёртвый груз).
- **Владелец потребует историю прикреплений** (кто, когда) ⇒ вариант B; вариант A историю не хранит.

## 5. Источники

- `backend-api/src/database/schema.ts:2672` (таблица), `:2698` (`signature_slots`), `:2707` (`signature_template_id`).
- `backend-api/drizzle/0143_production_program_nomenclature.sql:23-27` (образец `ADD COLUMN IF NOT EXISTS`), `0142_production_program_signature_templates.sql:44-48` (колонка + индекс + FK; `:25-26` — «аддитивная ⇒ откат = обратное удаление»).
- `backend-api/drizzle/meta/_journal.json` — последняя запись: idx=147, tag `0143_production_program_nomenclature`, `when=1796302710000` (максимум по журналу); новая миграция ⇒ **idx 148, `when` = 1796302711000** (журнал строго растёт, `scripts/ci/check-migration-order.mjs:308-315`).
- `backend-api/src/database/migrationRunner.ts:37-47` (миграция применена по слоту/хэшу, не по времени), `:138-163`, `:210-243` (каждая миграция — в своей транзакции); `backend-api/src/database/migrate.ts:81-107` (после накатки сверка с `information_schema`; строка «схема сверена — расхождений нет» — часть приёмки, `AGENTS.md:296`).
- `backend-api/src/services/productionProgramService.ts:201-211` (правка шапки: поля нет — не трогаем, `null` — очистка), `:93-108` (`mapProgram`), `:433-446` (insert, `sync_status='pending'`).
- `backend-api/src/routes/productionProgram.ts:27-50` (zod-схема тела; поле должно быть в схеме — `:46-49`).
- `backend-api/src/services/sync/productionProgramSyncPublisherService.ts:48-64` (издатель зеркала: явная сборка строки DTO).
- `shared/src/sync/registry.ts:717-730` (карта полей `ERP_PRODUCTION_PROGRAM_FIELDS`), `:1320-1331` (**`toSyncRow`/`toDbRow` молча выбрасывают поля вне карты**); `shared/src/sync/dto.ts:576-589` (DTO-схема строки — обычный `z.object`, лишние ключи не отвергаются, а отбрасываются).
- `electron-app/src/main/database/schema.ts:827-851` (реплика клиента; `:837`, `:842`).
- `electron-app/src/main/database/migrate.ts:645-660` (безусловный DDL), `:1267-1281` (ALTER под PRAGMA-проверкой — SQLite не умеет `ADD COLUMN IF NOT EXISTS`).
- `electron-app/src/main/services/migrations/clientSchemaMigrations.ts:50` (`CURRENT_CLIENT_SCHEMA_VERSION = 18`), `:552-605` (шаги 16→17, 17→18, 18→19); `android-app/src/db/migrations/clientSchemaCompatible.ts:32` (зеркало константы), `:141-160`.
- `electron-app/src/main/services/syncService.ts:3310-3333` (маппинг pull — явный, лишние ключи игнорируются), `:4785-4798` (conflict-set).
- `backend-api/src/scripts/checkReplicaStrictness.ts:129-147`; `backend-api/src/tests/drizzleJournal.guard.test.ts:37-73`; `backend-api/src/tests/migrationSchema.guard.test.ts:76-85`; `backend-api/src/tests/migrationOrder.guard.test.ts:18-22`.
- `scripts/ci/check-migration-order.mjs:180-292` (Р1–Р5; Р5 — аудит сервера, включается только с `--applied <tsv>`), `.github/workflows/migrations-check.yml:58-59`, `:79-80`.
- `shared/src/domain/ledgerAuthz.ts:143`, `:336` (владение `server` — новая таблица потребовала бы строки здесь), `shared/src/domain/syncTableOwnership.guard.test.ts:21-25`.
- `AGENTS.md:267` (EAV-freeze), `AGENTS.md:296` (`db:migrate` + приёмка), `AGENTS.md:178` (G29: `DROP`/`db:migrate` на проде — подтверждение владельца), `docs/CONSTITUTION.md:13` (expand-contract), `docs/gotchas/M258.md` (класс «мигратор отработал, а колонки нет»), `docs/SESSION_HANDOFF.md:21` (порядок «сначала колонка в реплике клиента, потом миграция на сервере»).

## 6. Доменная добавка (по уставу)

**6.1 Фазы.**
- **expand (сервер):** `ALTER TABLE erp_production_programs ADD COLUMN IF NOT EXISTS attachments text;` — nullable, без данных; новая запись журнала **idx 148, `when` 1796302711000** (после последней, `when` строго растёт). Плюс: карта полей синка (`ERP_PRODUCTION_PROGRAM_FIELDS`) и DTO-схема — иначе `toDbRow` **молча** выбросит поле и клиент ничего не увидит, хотя колонка есть. Плюс издатель зеркала и PATCH-схема.
- **migrate/dual-write: пустая.** Старого списка вложений не существовало — переносить нечего; «dual-write» не нужен, потому что источник один (сервер).
- **expand (клиент):** колонка в реплике + безусловный DDL/ALTER + **версионный шаг 19→20**. ⚠️ Находка попутно: константа `CURRENT_CLIENT_SCHEMA_VERSION = 18` в обоих клиентах, а шаг **18→19 уже лежит в цепочке** (`clientSchemaMigrations.ts:586-605`, `clientSchemaCompatible.ts:141-160`) ⇒ он **никогда не выполняется** (цепочка строится до версии 18), и колонки `nomenclature_id`/`nomenclature_name` приезжают только безусловным путём (`migrate.ts:1248-1250`). Поднимаем константу до **20** (шаг 18→19 оживёт, новый 19→20 добавит колонку) — в обоих клиентах: `clientSchemaMigrations.ts:50` и `clientSchemaCompatible.ts:32`, их равенство держит гейт `android-app/src/db/migrations/clientSchemaCompatible.test.ts:41-43`.
- **contract: не в этом заходе.** Сносить нечего. Если позже выберем вариант B, вот тогда контракт — «из таблицы в колонку», отдельным шагом с expand/migrate/contract.
- **Порядок выкатки:** сначала колонка в реплике клиента (Electron + Android), потом миграция на сервере — как требует `docs/SESSION_HANDOFF.md:21`.

**6.2 Поведение старого клиента (не обновившегося).**
- Правка шапки: клиент без нового поля просто не присылает его ⇒ сервер «не трогает» колонку (`productionProgramService.ts:201-211`) ⇒ вложения, прикреплённые другим компьютером, не стираются.
- Синк: сервер начнёт отдавать лишний ключ в payload; старый клиент его **игнорирует** — маппинг pull явный (`syncService.ts:3313-3332`), DTO-схема не `.strict()` (`dto.ts:576-589`) ⇒ pull не падает, вкладки просто нет.
- Смена схемы сервера меняет хеш ⇒ вердикт клиента `server_schema_changed` — **поглощается, БД не пересоздаётся** (`clientSchemaMigrations.ts:685-700`, тест `clientSchemaMigrations.test.ts:45-54`).
- Старый клиент не пишет в таблицу программы (владение `server`, `ledgerAuthz.ts:143`) ⇒ конфликта «старый пишет — новый читает» нет.

**6.3 Синк-контракт.** Таблица `erp_production_programs` уже в контракте и уже серверная ⇒ **новая таблица не нужна и новой записи о владении не требуется**. Если бы пошёл вариант B — нужны `SyncTableName`, реестр, DTO, две строки владения (`ledgerAuthz.ts:143`, `:336`) иначе краснеет сторож владения.

**6.4 Откат.**
- **Сервер:** откат = возврат прошлого `dist` (`deploy-backend.sh rollback`); колонка остаётся (DDL не откатывается), старый бэкенд её не читает ⇒ **данные целы, но не видны**. `DROP COLUMN` — разрушительная операция на проде (G29) ⇒ не делаем: вернуть код достаточно.
- **Клиент:** откат версии = **rebuild реплики, а не resume** (мой прошлый урок): у откатанного клиента `CURRENT_CLIENT_SCHEMA_VERSION` меньше записанного ⇒ вердикт `rebuild` (`clientSchemaMigrations.ts:685-687`) ⇒ локальная БД пересоздаётся и тянется заново. Единственная защита от потери — **экспорт неотправленных строк ДО отката**. Данные сервера (список вложений) при этом целы.
- **Что останется в данных:** колонка `attachments` со списком; файлы — на сервере (`file_assets`), удаление программы их не трогает.

## 7. Покрытие

`dimensions_done: [выбор места хранения (колонка vs таблица vs EAV-стоп), миграции сервера (журнал, слот, сверка схемы, сторожи Р1–Р5, гейты CI), клиентская реплика (схема, DDL, версионная цепочка, зеркало android, маппинг pull, checkReplicaStrictness), обратная совместимость старого клиента, откат сервера и клиента, синк-контракт и владение]`

`dimensions_failed: [веб-реплика (браузерный клиент, этап 2 веб-админа) — не проверял: её мигратор/схема в этом совете не участвуют, а зона не входила в бриф; прод-БД не читал (read-only разведка вне задачи) — состояние сервера по колонкам программы не подтверждено firsthand]`
