# 10-sync — Синхронизатор: чем читает и чем пишет веб-клиент

**Советник:** Синхронизатор (`sync`) · **Дата:** 2026-12-03 · **Устав:** [`docs/advisors/sync/CHARTER.md`](../../advisors/sync/CHARTER.md)

## 1. Вердикт

**Веб-админ не должен быть третьим клиентом с репликой в браузере; он должен быть online-only, но писать через ТУ ЖЕ дверь журнала `POST /ledger/tx/submit` (не через доменные REST-ручки), а читать — через `/ledger/state/query`.** Уверенность: **средняя** (протокол и приватность дверей — факт; цена варианта 1 — моя оценка).

## 2. Варианты (цена, риск)

**Вариант 1 (рекомендую): «одна дверь, без реплики».** Читает `/ledger/state/query` + `/ledger/state/snapshot`, пишет `/ledger/tx/submit`. Ни локальной БД, ни второго движка. Цена ≈ 1–2 недели (клиент ledger-протокола в браузере: сборка sync-строки, `schema_fingerprint`, `client_id`, разбор `applied_rows`/`id_remaps`/`skipped`, `idempotency_key`). Риски: нет офлайна (правка при обрыве связи теряется — нужен явный UX «не сохранено»); нужен `sync.use` и origin web-админа в `MATRICA_CORS_ORIGINS`; клиентский `skipped` (`engine_number_dup`) надо показывать оператору, иначе он думает, что сохранил.

**Вариант 2: online-only через доменные REST-ручки (как web-admin сегодня).** Дёшево на старте (15 api-модулей уже есть). Риски: **вторая дверь записи** — мимо `partitionLedgerInputsByAuthz`; построчные правила приватности (сброс credential, «PII только своя карточка») живут только на `/ledger/state/*` и в REST-ручках не зовутся; недостижим паритет: `users`, `erp_engine_numbers`, СИЗ, ПП — server-managed, клиентский push в них запрещён.

**Вариант 3: своя реплика в браузере (SQLite WASM/OPFS).** Честный паритет и офлайн. Цена: проект уже оценил «браузерный клиент» как «переписать весь оффлайн-движок … Месяцы, высокий риск, второй движок навсегда»; в репо нет ни одного browser-SQLite артефакта; объём: 60 таблиц реплики, движок 6 483 + 2 248 строк, 21 шим у планшета — в браузере больше (нет `fs`, `safeStorage`, `child_process`).

**«Не делать»:** не делать «реплика в браузере + запись по REST»; не давать web-admin обход `ledgerAuthzGuard` (внутри есть ветка «не-operator роли мимо requirement'ов» — web-admin обычно заходит админом, и он получит ровно те права, что десктоп того же аккаунта, а не больше).

## 3. Чем проверяется за день

1. Из браузера/curl: `POST /ledger/tx/submit` с `client_id=web-probe`, `schema_fingerprint` из `/ledger/schema/snapshot`, upsert в `erp_engine_cards` → в ответе `applied_rows` + `last_seq`; затем `GET /ledger/state/changes?since=<до>` — строка видна со своим seq. Доказывает: браузер пишет через каноническую дверь, E2E не нужен.
2. Тот же путь дважды с одинаковым `engine_number` → второй приходит `skipped` с причиной `engine_number_dup` («одна карточка» держится на push-двери, независимо от клиента).
3. Прочитать строку через `/ledger/state/query` (взять `last_server_seq`), запихнуть в push **устаревший** `last_server_seq` → ожидаем skip по конфликту, а не тихую перезапись. Доказывает: браузер участвует в оптимистической блокировке без реплики.
4. Для варианта 3: инвентаризация браузерных шимов против `android-app/src/shims/` (21 файл) + поиск готового SQLite-WASM в репо (сейчас — 0 совпадений) → это и есть цена варианта 3, а не мнение.

## 4. Что заставит передумать

- Включение `MATRICA_LEDGER_E2E`: браузер не умеет держать кольцо ключей, зашифрованное ключом ОС (`safeStorage`/DPAPI) → push из браузера станет невозможен, вариант 1 умирает.
- Решение владельца, что web-admin — «инструмент админа», а не рабочее место оператора: тогда вариант 2, и «одна карточка» обеспечивается серверной дверью (дубль номера и клейма там уже проверяется).
- Если web-admin реально нужен в цеху с обрывами Wi-Fi: тогда офлайн обязателен ⇒ вариант 3 по цене «месяцы».
- Если у одного оператора будет >1 вкладки браузера: stateless-push без локальной очереди ⇒ нужен `idempotency_key` на каждый батч.

## 5. Источники

`backend-api/src/routes/ledger.ts:88,115-126,133,161,291-320,459-476` · `backend-api/src/services/sync/ledgerTxService.ts:85,95` · `backend-api/src/services/sync/ledgerAuthzGuard.ts:69,275-282` · `shared/src/domain/ledgerAuthz.ts:71-154,168-170` · `backend-api/src/services/sync/engineCardPushGuard.ts:13-14,26-30,41-92` · `backend-api/src/services/engineStrictService.ts:399-435,514-521` · `backend-api/src/services/sync/applyPushBatch.ts:604-680` · `backend-api/src/services/sync/syncUnpublishedRowsGuard.ts:17-30,88-91` · `backend-api/src/services/sync/dictionarySyncPublisherService.ts:37,227-254,269-275` · `backend-api/src/services/sync/pullReadFilter.ts:1-39` · `backend-api/src/app.ts:76-89,165` · `electron-app/src/main/services/sync/e2eCrypto.ts:11-13,49-51` · `electron-app/src/main/services/sync/e2eKeySource.ts:1-9` · `android-app/src/shims/e2eCrypto.ts:1-4` · `android-app/src/core/syncWiring.ts:23-45,54-87` · `android-app/src/db/asyncSqlite.ts:16-27` · `android-app/src/core/runSync.smoke.test.ts:125-172` · `docs/plans/tablet-shop-floor.md:24-30` · замеры: `electron-app/src/main/database/schema.ts` = 60 `sqliteTable`, 1 363 строки; `electron-app/src/main/services/syncService.ts` = 6 483 строки + `sync/` = 2 248; `node:`-импорты в `electron-app/src/main/{services,database}` = 173 файла / 16 модулей; `android-app/src/shims/` = 21 файл.

## 6. Доменная добавка (устав Синхронизатора)

**Через какую дверь идёт запись и что видит другой компьютер.**

- **Каноническая дверь (вариант 1, и она же у десктопа/планшета):** `POST /ledger/tx/submit` → `applyLedgerTxs` → `partitionLedgerInputsByAuthz` → гейт уникальности карточек → `writeSyncChanges` → журнал + `last_server_seq` **в одной транзакции** (публикация каноническая). Другой компьютер видит правку на своём следующем инкрементальном pull (`last_server_seq > since`) — без задержки публикатора.
- **Серверная дверь REST:** две подплиты. Пишущая через `recordSyncChanges` → в журнал сразу. Пишущая прямо в PG с `sync_status='pending'` (как `POST /engines/cards/:id/patch`) → в журнал попадает **позеркальным публикатором, тик 60 с**: другой компьютер видит правку с задержкой до минуты + свой pull, а при упавшем публикаторе — не видит никогда (поднимает сторож «строка без номера в журнале»).
- **Что это сломает:** если браузер пишет мимо журнала (прямой `db.insert` в REST-ручке) — строка получает `sync_status='synced'` без номера журнала ⇒ **не доедет до парка никогда**, ошибок нет, интерфейс молчит (ровно тот класс, что стоил месяцы тихих потерь). Это и есть риск «второй двери».
- **Инвариант «одна карточка двигателя при офлайне двух операторов»** держится **на push-двери**: второй оператор получает `skipped: engine_number_dup` до подписи (не ошибка батча) ⇒ его правка не доезжает, и клиент обязан показать это оператору. В варианте 2 этот инвариант держится на серверной двери (проверка дубля номера/клеймы) — но без офлайна он и не нужен.

## 7. Покрытие

- **`dimensions_done`:** серверный журнал и цепочка дверей (`ledger.ts` → `ledgerTxService` → `ledgerAuthzGuard` → `syncWriteService` → `applyPushBatch`); карта владения 55 таблицами и backstop server-managed; поведение E2E на проде и его отсутствие в браузере; инвариант «одна карточка» на обеих дверях; механизм LWW/конфликта и опора на `last_server_seq`; приватность pull vs REST (асимметрия подтверждена); стоимость варианта 3 измерена по репо (60 таблиц, 6 483+2 248 строк, 173 node-файла, 21 шим, 0 browser-SQLite); прецедент планшета (`syncWiring`, `asyncSqlite`, smoke-тест); текущая поверхность web-admin (`api/client.ts`, `api/ledger.ts`).
- **`dimensions_failed`:** прод не читался ⇒ фактические `MATRICA_LEDGER_E2E`, `MATRICA_CORS_ORIGINS`, `SYNC_V2_ENFORCE` на VPS не подтверждены (взяты из плана/конвенций, не из среды); `SYNC_V2_ENFORCE=1` на стенде (`verifier-electron/setup-env.ps1:60`) означает, что браузерный клиент обязан слать `sync_protocol_version=2` — проверял по коду, не пробой; тариф/лимит пуша и объём холодного снапшота в браузере не мерились; поведение `idempotencyCache` при нескольких инстансах бэкенда не смотрел; приватность REST-ручек проверена по отсутствию вызовов фильтра в `routes/` (кроме `ledger.ts`), а не построчным тестом каждой ручки; зона прав (Хранитель прав) и печать (Печатник) не входили в мою проверку.
