# Промт КАРМАНА #883 — провалы синхронизации: разбор по журналу боевого парка, прозрачность отказов, полнота потоков

**Дата:** 02–03.12.2026 · **Полоса:** 1 (корень репо `D:\valstan\REPO\MatricaRMZ`, worktree `.claude/worktrees/strip-883` — снят после мержа)
**Ветка:** `fix/sync-failure-visibility-883` (удалена после мержа) · **PR:** #2292, squash `ae4cc28c` (в `main`), промт КАРМАНА #883 в архиве

---

## 0. Главное: число «247 провалов» было неправдой

Промт просил разобрать 247 записей о провалах синхронизации из журнала на машине
разработчика. **Эти 247 записей — не боевые провалы, а шум тестов.**

Что вскрылось при разборе:

| Что думали | Что на самом деле |
|---|---|
| 59 записей `engine rmz numbers reconcile failed` — сверка номеров падает целиком | **Тестовый артефакт.** Тест `syncConflictBaseSeq.test.ts` мокает `db` без `leftJoin`; сверка падает на моке, `kickEngineNumberReconcile` ловит ошибку и пишет её в **боевой** журнал `logs/critical-events.ndjson`. На проде таких записей **ноль**. |
| 247 записей о провалах парка | Боевой журнал на сервере за 30.11–02.12 содержит **3336 событий**, из них про синхронизацию — **166**, и из них провалами парка являются **не все**. |
| Журнал на машине разработчика — источник истины | Журнал на машине разработчика — смесь боевых событий и **мусора от прогонов тестов**. Считать по нему провалы парка нельзя. |

**Что сделано в коде:** тесты больше не пишут в боевой журнал
(`criticalEventsService.ts`, `isTestRunWithoutExplicitLogsDir`), а мок в
`syncConflictBaseSeq.test.ts` научен поддерживать `leftJoin`/`innerJoin` — сверка
номеров в тестах теперь не падает и не портит картину провалов.

**Что сделано для видимости:** падение сверки номеров стало **отдельным событием**
`server.sync.engine_numbers_reconcile_failed` (было — «Критичная ошибка сервера»
в общей ленте, где оно тонуло среди 197 ошибок LLM-воркера).

---

## 1. Факты, собранные с боевого сервера (прод, read-only)

### 1.1. Боевой журнал `critical-events.ndjson` (прод, 30.11–02.12)

Снят с сервера: `~/MatricaRMZ/backend-api/logs/critical-events.ndjson` (4.7 МБ, 3336 событий).

| Код события | Событий | Что это |
|---|---:|---|
| `auth.multi_machine_login` | 2912 | вход парка, не провал |
| `server.general.error` | 322 | общая лента ошибок сервера (внутри — см. ниже) |
| **`client.sync.stuck_pending`** | **49** | **очередь отправки застряла — 9 машин** |
| `server.authz.denied` | 33 | отказ по правам |
| `server.ai_log_analysis.report` | 8 | отчёты AI-анализа |
| `client.watchdog.recovered` | 6 | восстановление после сбоя |
| `client.update.full_download` | 3 | полная загрузка обновления |
| **`server.sync.unpublished_rows`** | **2** | **строки синхронизации без номера журнала — потеря данных** |
| `server.sync.autoheal_deferred` | 1 | автолечение клиента отложено |
| `client.critical.flagged` | 1 | клиент прислал критичный флаг |

Внутри `server.general.error` (322):

| Сообщение | Событий | Комментарий |
|---|---:|---|
| `llm: воркер MiniMax не ответил — ухожу на платного страхователя` | 197 | не про синхронизацию вовсе |
| **`sync conflict rows skipped`** | **76** | **построчный отказ по конфликту (LWW) — реальные провалы** |
| `db tables with sync columns are not in SyncTableName: service_price_history, service_price_orders` | 16 | ложная тревога, закрыта нити #677 (PR #2284), на проде ещё не выкачена |
| **`sync stale rows rejected (LWW guard)`** | **16** | **строка отвергнута как устаревшая — реальные провалы** |
| `graceful shutdown: drain timed out, exiting` | 10 | ложная тревога, закрыта нити #677 |
| `корзина промтов: канал не настроен` | 7 | не про синхронизацию |

**Итог: настоящих провалов синхронизации в боевом журнале — 92 (76 + 16), плюс
49 «очередь застряла» и 2 «строки без номера журнала».** Не 247.

### 1.2. Каждый класс отказа: число, таблица, машина, причина

Классы «конфликт» и «устаревшая строка» — по первым и последним событиям каждого класса:

**`sync conflict rows skipped`** — 76 событий. Построчный отказ: серверная копия
строки новее присланной.

| Таблица | Событий | Машины (login) |
|---|---:|---|
| `card_drafts` | 33 | PC76, DESKTOP-MIPD4TH, PC79 |
| `entity_types` | 27 | те же |
| `erp_contract_payment_slots` | 13 | PC76, PC79 |
| `erp_engine_inventory_lines` | 2 | PC54 |
| `attribute_values` | 1 | PC76 |

Пример (первое событие): `table=erp_engine_inventory_lines, conflicts=585, client_id=PC54-8dbf7022…, user=<логин>`.
Последнее: `table=entity_types, conflicts=1, client_id=PC76-707884c0…, user=<логин>`.

**`sync stale rows rejected (LWW guard)`** — 16 событий, таблица `entities`, по одной
строке в событии. Машины: `494032a3-…` (11), `b1aac85c-…` (4), `b36f200d-…` (1) —
идентификаторы клиентов без имени машины (клиент не передал hostname).

**`client.sync.stuck_pending`** — 49 событий на **9 машинах** парка:

| Машина | Событий | Макс. строк в очереди | Таблицы (строк) |
|---|---:|---:|---|
| PC76 | 15 | 563 | attribute_defs 341, erp_engine_inventory_lines 830, entity_types 246, attribute_values 25, audit_log 27, operations 51, entities 42 |
| PC78 | 11 | 78 | attribute_values 66, entities 59, erp_engine_inventory_lines 28, operations 3 |
| PC51 | 7 | 133 | erp_engine_inventory_lines 387, audit_log 14, operations 4, entities 4, attribute_values 3 |
| PC34 | 5 | 3 | audit_log 13 |
| PC79 | 3 | 130 | erp_engine_inventory_lines 129, entities 2, attribute_values 2, operations 1 |
| PC54 | 3 | 1677 | erp_engine_inventory_lines 2754, entities 7, operations 6 |
| COMPUTER | 2 | 141 | erp_engine_inventory_lines 255, entities 2, operations 2 |
| DESKTOP-MIPD4TH | 2 | 3 | audit_log 5 |
| PC63 | 1 | 22 | attribute_values 21, entities 1 |

Всего по таблицам: `erp_engine_inventory_lines` 4383, `attribute_defs` 341,
`entity_types` 246, `entities` 117, `attribute_values` 117, `operations` 67,
`audit_log` 59.

Последнее событие — 02.12 07:42 UTC (PC79).

### 1.3. Клиентские логи за 01.12–02.12 (с сервера)

Файлы `client-2026-12-01.log.1` (137 949 Б, 433 строки) и `client-2026-12-02.log`
(137 505 Б, 378 строки) — приложены к отчёту.

| День | Строк | Компоненты | Строки про синхронизацию |
|---|---:|---|---:|
| 01.12 | 433 | perf 321, sync 62, updater 3, files 1 | 62 |
| 02.12 | 378 | perf 313, files 7, sync 1, updater 1 | 1 |

**Отказов в клиентских логах нет** — и это сам по себе результат: до правки
клиент писал про синхронизацию только `sync deferred: offline` (61 строка на PC51,
01.12) и `sync permanent rejections` (1 строка, PC51). Ни одной строки вида
«отказана строка X таблицы T по причине R» не было.

Прочие строки: `slow main thread` (перф), `update-applied method=delta from=3.151.0
to=3.152.0`, `file upload failed: HTTP 502`.

### 1.4. Снимок конвейера на живой базе

`GET /diagnostics/sync-pipeline-health` на поднятом локальном стенде
(`matricarmz_dev_lane1`, backend 3002), снимок приложен:

```json
{ "status": "ok",
  "seq": { "ledgerLastSeq": 498, "indexMaxSeq": 498, "projectionMaxSeq": 498,
           "ledgerToIndexLag": 0, "indexToProjectionLag": 0 },
  "tables": { "entity_types": {"diffAbs": 0}, "entities": {"diffAbs": 0},
              "attribute_defs": {"diffAbs": 0}, "attribute_values": {"diffAbs": 0},
              "operations": {"diffAbs": 0} },
  "botPoll": { "totalFailures": 0, "currentFailureStreak": 0 },
  "skippedRows24h": { "dependency": 0, "dependencyAttempts": 0, "conflict": 0, "byTable": {} },
  "reasons": [] }
```

Статус «ok», лаги нулевые, пропусков за 24 часа нет, расхождение по таблицам
нулевое.

### 1.5. Данные на проде (read-only SQL)

| Таблица | Строк | Без номера журнала (`last_server_seq IS NULL`) |
|---|---:|---:|
| `erp_engine_numbers` | 2626 | 0 |
| `entities` | 6110 | 0 |
| `attribute_values` | 56 575 | **2739** |

`attribute_values` — единственная таблица со строками вне журнала: **это и есть
класс `server.sync.unpublished_rows`** (2 события на проде, 02.12 07:28 и 20:28,
«не менее 1000 строки без номера в журнале синхронизации … правки в них молча
теряются»). Проверено прямым счётом: 2739.

---

## 2. Разбор каждого класса отказа: причина → где в коде → что делаем

### 2.1. `sync conflict rows skipped` (76) — `applyPushBatch.ts:734`

**Где:** `backend-api/src/services/sync/applyPushBatch.ts:734` (в `main`; в `v3.152.0`
— `:664`).

**Что значит:** сервер отверг строку как **устаревшую**: серверная копия строки
новее присланной. Это НЕ потеря данных — серверная версия приедет pull'ом.

**Причина «не доезжает»:** на проде работает `v3.152.0` (выкатка 01.12), а
построчный отказ с ИМЕНЕМ причины (`lww_rejected`) появился в нитке **#633
(PR #2269)** и в `v3.152.0` **ещё нет**. Старый сервер отдавал безымянный отказ
`conflict`, а клиент `v3.152.0` (`skipReasonPolicy.ts`) безымянный отказ читал как
«ждёт зависимости» → строка висела в `pending` вечно.

**Что делаем:** правка уже в `main` (`LEGACY_CONFLICT_REASON` в
`shared/src/domain/syncSkipReasons.ts`, `classifySyncSkipReason` → `superseded` →
клиент снимает `pending`). **Требуется выкатка `main` на прод** — без неё
построчный отказ остаётся безымянным.

### 2.2. `sync stale rows rejected (LWW guard)` (16) — `applyPushBatch.ts:686`

**Где:** там же, отдельная ветка LWW-guard'а: строка отвергнута, потому что
`cur.updatedAt > r.updated_at`.

**Что делаем:** то же — клиент снимает `pending` по причине `lww_rejected`,
строка уезжает pull'ом. В `main` причина названа; в `v3.152.0` — нет.

### 2.3. `client.sync.stuck_pending` (49, 9 машин) — `syncManager.ts`

**Где:** клиент, `electron-app/src/main/services/syncManager.ts` (детектор), данные
приходят на сервер как `client.sync.stuck_pending`.

**Почему строки висели:** сочетание двух причин:
1. безымянный отказ `conflict` от сервера 3.152.0 (см. 2.1) — клиент держал
   строку в `pending` вечно;
2. часть строк (`audit_log`, `entity_types`, `attribute_defs`) — клиент шёл
   «восстанавливать реплику» (пересборка), и счётчик застрявших строк считал
   их застрявшими, хотя они ехали сами. Это уже исправлено в нитке **#687
   (PR #2286)** — метка пересборки; на проде ещё не выкачена.

**Что делаем:** обе правки в `main`; нужна выкатка. **Плюс** в этой нитке сделано
то, чего не хватало: отказ теперь виден в клиентском логе на самой машине.

### 2.4. `server.sync.unpublished_rows` (2) — строки без номера журнала

**Где:** `backend-api/src/services/sync/syncUnpublishedRowsGuard.ts` (детектор),
данные — `attribute_values`.

**Что это:** строки лежат в таблице, но номер в журнале им не выдан ⇒
инкрементальный pull их парку не привезёт ⇒ **правки в них молча теряются**. Это
не «отказ», это **потеря**. 2739 строк на проде.

**Что делаем:** это класс «лечится данными, а не кодом». Детектор в `main`
есть (нить #677, PR #2284). Лечение — **перештамповка номеров**:
`corepack pnpm -F @matricarmz/backend-api sync:restamp -- --tables=attribute_values --all`
(dry-run) → `sync:restamp:apply`. Это запись в прод ⇒ по гейту #025 требует
слова владельца; в этой нитке **не выполнялось**.

### 2.5. `engine rmz numbers reconcile failed` (59 в журнале разработчика, 0 на проде)

**Где:** `backend-api/src/services/engineNumbersService.ts:293` (`kickEngineNumberReconcile`).

**Причина падения:** `TypeError: db.select(...).from(...).leftJoin is not a function` —
префикс `__vite_ssr_import_2__` выдаёт Vite ⇒ это **vitest-мок**, а не прод.
Тест `backend-api/src/tests/syncConflictBaseSeq.test.ts` мокает `db` без `leftJoin`,
а сверка номеров (пинок после push'а по `entities`) на этом моке падает.

**Что делаем:**
- мок научен `leftJoin`/`innerJoin` — сверка в тестах не падает;
- тесты не пишут в боевой журнал — **это и было главной причиной ложной картины**;
- падение сверки — отдельное событие `server.sync.engine_numbers_reconcile_failed`
  с категорией `sync` (было — «Критичная ошибка сервера» в общей ленте).

**На проде сверка не падает:** 2626 номеров РМЗ, 0 строк без номера журнала.

### 2.6. `sync reference rows skipped` (58 в журнале разработчика, 0 на проде)

**Где:** `backend-api/src/services/sync/entityReferenceGuard.ts:429`.

**Причина:** записи на этой машине — из тестового прогона (`PC54-test`, пользователь
`tester`); на проде класса нет.

**Что делаем:** причина отказа теперь **читается словами** — см. п.3.

---

## 3. Что изменено в коде

| Что | Файл | Зачем |
|---|---|---|
| Тесты не пишут в боевой журнал | `backend-api/src/services/criticalEventsService.ts` | 247 «провалов» на машине разработчика были шумом тестов |
| Сверка номеров — отдельное событие | `backend-api/src/services/criticalEventsService.ts`, `engineNumbersService.ts` | падение видно как своё событие, а не тонет в ленте ошибок |
| Мок учится JOIN-ам | `backend-api/src/tests/syncConflictBaseSeq.test.ts` | сверка номеров не падает в тестах |
| Причина битой ссылки — словами | `shared/src/domain/syncSkipReasons.ts`, `backend-api/src/services/sync/entityReferenceGuard.ts` | «удалено / не найдено / не того типа» читаются без разбора JSON |
| Описание причины — одно место | `shared/src/domain/syncSkipReasons.ts` (`describeSyncSkipReason`) | сервер, клиент и баннер говорят об отказе одинаково |
| Баннер оператора различает виды ссылки | `electron-app/src/renderer/src/ui/utils/syncRejected.ts` | раньше все три вида читались одним «битая ссылка» |
| Отказ виден в `client-*.log` | `electron-app/src/main/services/syncService.ts` | машина, таблица, строка, причина — в логе, который уезжает на сервер |
| Причина попадает в карантин | `electron-app/src/main/services/sync/blockedRows.ts` | баннер говорит оператору, что делать, а не «строка не принята» |

### 3.1. Причина битой ссылки словами (п.7 промта)

Было:
```
invalid_reference: [{"path":"attribute_values.X.value_json","expectedType":"workshop","reason":"deleted"}]
```
Стало:
```
invalid_reference: удалено [{"path":"attribute_values.X.value_json",...,"reason":"deleted"}]
```

Слова: `удалено` · `не найдено` · `не того типа` · `не разрешено` · `не указан` ·
`не разрешённый текст`.

Лечатся они по-разному, и это сохранено:

| Причина | Постоянный отказ? | Что делать |
|---|---|---|
| `удалено` | **да** (permanent) | ссылка не дозреет никогда — оператор правит данные или удаляет строку |
| `не найдено` | нет | цель ещё может приехать приходом — строка дождётся сама |
| `не того типа` | нет | цель живая, но это другая сущность — правит оператор |

Старый формат (JSON от старого сервера) понимается наравне с новым: парк
обновляется не одновременно, и новый клиент обязан понимать старый сервер.

### 3.2. Отказ виден в клиентском логе (п.10 промта)

В `client-*.log` (файл уезжает с машины на сервер — `backend-api/src/routes/logs.ts:59-71`)
появляется строка:

```
[02.12.2026, 08:14:33] [WARN] [<логин>] sync push refused 12 row(s): attribute_defs:6bfc8009-… — запрет по правам; operations:8f1c… — номер двигателя занят другим двигателем; …
{"component":"sync","action":"push_refused","clientId":"PC51-…","count":12,"rows":[…]}
```

То есть: **машина** (`clientId` + login в шапке строки), **таблица**, **строка**,
**причина словами**. Постоянные отказы идут отдельной строкой с тем же составом
(`action: 'blocked_rows'`) — и причина теперь едет в **карантин**, а не теряется.

---

## 4. Схемы клиента и сервера: сверка по всем таблицам (п.8 промта)

Сверены **все 55 таблиц контракта** (не одна):

1. **Серверный снимок схемы** (`GET /diagnostics/sync-schema`, 20 таблиц) против
   **клиентской реплики** (`electron-app/src/main/database/schema.ts`, 60 таблиц) —
   по колонкам.
2. **Контракт ↔ реестр** (`shared/src/sync/registry.ts`) — какие поля сервер
   публикует, есть ли они в реплике клиента.
3. **Холодная БД клиента, поднятая с нуля** настоящим мигратором drizzle +
   `ensureClientSchemaParity` — против контракта.

**Результат: расхождений нет.** Каждая таблица контракта создаётся на холодной
БД, каждая публикуемая колонка на месте.

Две колонки, что видны в серверном снимке, но не в реплике клиента
(`erp_engine_instances.contract_section_number`,
`erp_nomenclature.component_type_id`), — **не расхождение**: их нет в реестре
синхронизации, сервер их не публикует, клиенту они не нужны.

Проверено на живой холодной БД: безусловный путь паритета добавляет 24 объекта
(38 → 62 таблицы) — именно ради этого он и сделан безусловным, до синка и до
авторизации (комментарий в `electron-app/src/main/database/migrate.ts:37-50`).

---

## 5. Полный список таблиц: идёт / не идёт / только в одну сторону (п.9 промта)

Источник истины — карта владения `SYNC_TABLE_OWNERSHIP`
(`shared/src/domain/ledgerAuthz.ts:71`), она покрывает **ровно все 55 таблиц**
контракта (`Record<SyncTableName, …>` + сторож `syncTableOwnership.guard.test.ts`).

| Направление | Таблиц | Кто пишет |
|---|---:|---|
| **Клиент → сервер и сервер → клиент** | 18 | клиент шлёт push, сервер отдаёт pull |
| **Только сервер → клиент** | 37 | клиент только читает (серверные зеркала, справочники и таблицы под REST-дверь) |
| **Ни одна сторона** | **0** | — |
| Владелец не размечен | **0** | — |

Направление определено по факту, а не по карте владения: «клиент шлёт» — это
реальный `await add(SyncTableName.X, …)` в `collectPending` (`syncService.ts`),
«сервер принимает» — обработчик в `applyPushBatch`, «сервер отдаёт» — запись в
реестре `shared/src/sync/registry.ts`.

**Только в одну сторону (сервер → клиент), 37 таблиц:** `directory_engine_brands`,
`erp_contracts`, `erp_counterparties`, `erp_employee_cards`, `erp_employee_children`,
`erp_engine_assembly_bom`, `erp_engine_assembly_bom_brand_links`,
`erp_engine_assembly_bom_lines`, `erp_engine_instances`, `erp_engine_numbers`,
`erp_engine_reclamations`, `erp_gift_records`, `erp_nomenclature`, `erp_org_events`,
`erp_production_program_rows`, `erp_production_programs`, `erp_reg_stock_balance`,
`erp_reg_stock_movements`, `ppe_absences`, `ppe_card_norms`, `ppe_collective_lines`,
`ppe_collectives`, `ppe_employee_cards`, `ppe_group_members`, `ppe_group_norms`,
`ppe_groups`, `ppe_issue_cards`, `ppe_issue_entries`, `ppe_norm_line_specs`,
`ppe_norm_lines`, `ppe_norm_sets`, `ppe_occupation_ref`, `ppe_print_templates`,
`signature_defaults`, `user_section_access`, `users`, `warehouse_locations`.

**Обе стороны, 18 таблиц:** `ai_chat_requests`, `attribute_defs`, `attribute_values`,
`audit_log`, `card_drafts`, `chat_messages`, `chat_reads`, `chat_rooms`, `entities`,
`entity_types`, `erp_contract_payment_slots`, `erp_contract_payments`,
`erp_engine_cards`, `erp_engine_inventory_lines`, `note_shares`, `notes`, `operations`,
`user_presence`.

**Неучтённых таблиц нет**, и по каждой стоит причина:
- 7 таблиц, по которым **клиентского push не существует** вовсе
  (`erp_nomenclature`, `erp_engine_assembly_bom*`, `erp_engine_instances`,
  `erp_reg_stock_*`), перечислены с причиной в `NO_PUSH_APPLIER`
  (`syncTableAppliers.guard.test.ts`): их ведёт REST-дверь, клиент только читает.
  Владение у них `permission` — это про требование к записи, а не про push клиента.
- остальные 30 — серверные зеркала и справочники: причина в карте владения (`why`).

Полный список с колонками — [`table-flow.md`](table-flow.md).

---

## 6. Что осталось за владельцем (прод не трогали)

| Что | Почему не сделано | Что нужно |
|---|---|---|
| Выкатка `main` на прод | прод не трогаем без слова владельца | релиз: снос безымянных отказов `conflict` (#633/#2269), метка пересборки (#687/#2286), ложные тревоги (#677/#2284) |
| Перештамповка 2739 строк `attribute_values` | запись в прод-БД (гейт #025) | `sync:restamp -- --tables=attribute_values --all` → `sync:restamp:apply` (сначала dry-run) |
| Выборочная сверка на трёх машинах парка | парк не обновлён — сверять нечего | после выкатки: правка на одной машине доехала на другие |
| Число провалов боевого парка | журнал парка не отражает провалы (класс `conflict` безымянный) | после выкатки — снимок `sync-pipeline-health` с продовым `skippedRows24h` |

---

## 7. Приложения

- `docs/plans/sync-failures-883-2026-12/` — файлы:
  - `client-2026-12-01.log`, `client-2026-12-02.log` — боевые клиентские логи с сервера;
  - `prod-critical-events.ndjson` — боевой журнал критических событий (30.11–02.12);
  - `sync-pipeline-health.json` — снимок конвейера;
  - `sync-schema.json` — снимок схемы сервера;
  - `table-flow.md` — полный список таблиц с направлением потока;
  - `failure-classes.md` — сводка по классам отказов (число, таблица, машина, причина).
