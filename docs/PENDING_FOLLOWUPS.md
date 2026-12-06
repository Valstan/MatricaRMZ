# Pending Followups — только открытое

Открытые задачи, техдолги, отложенные решения. Точка возврата для продолжения из любой сессии / с любого компа.

> **Раскладка (D-097, [ADR-0013](../../brain_matrica/adr/0013-memory-layout-index-plus-chunk-files.md)):** это **индекс**: календарь дат и строка на каждый открытый пункт; текст пункта — файлом `pending/<slug>.md`.
>
> **Календарь дат живёт только здесь** («одна дверь для дат», #152): сроки не переносим ни в файлы пунктов, ни в `SESSION_HANDOFF.md`.
>
> **Новый пункт:** файл `pending/<slug>.md` + строка в индексе. **Закрытый — не вычёркиваем, а удаляем**: одна строка в [`COMPLETED.md`](COMPLETED.md) (`/close_session` §7).
>
> Потолок индекса — **100 КБ**, его держит сторож `docsMemoryLayout.guard.test.ts` (поднят 30.11.2026 по мандату brain, D-265: ×2 к прежним 50 КБ). Упёрлись — сокращай формулировки и отправляй закрытое в `COMPLETED.md`; сам потолок поднимает владелец.
>
> _Разрезан по D-097 2026-10-26 ([план](plans/_archive/memory-index-plus-chunks-2026-09.md)); до этого — один файл на 400 КБ._

---

## Правила ведения

- Добавлять сюда, когда что-то **отложено / техдолг / вернуться позже**. Приоритет: 🔴 блокер → ⏳ ждёт внешнего окна → 🟡 техдолг → 🟢 план/идея.
- **При закрытии — НЕ оставлять ✅-запись здесь:** удалить пункт и перенести 1 строкой в [`COMPLETED.md`](COMPLETED.md) (делает `/close_session` §7).
- **Метки старения** ([ADR-0004](../mailbox/to-brain/2026-06-09-deferred-backlog-aging-applied.md)): к открытому пункту — `🗓 since:YYYY-MM-DD`. `/start` всплывает пункты старше ~30 дней. Externally-blocked метку не несут (ждут события, не «забыты»).

> _Сверено и вычищено 2026-07-12 (backlog-reconciliation): удалены ✅-стены уже отгруженного — они в COMPLETED/git; осталось только реально открытое._

---

## 📅 Календарь ротаций и дедлайнов
| **2026-12-05** | **Осиротевшая ветка `fix/draft-seq-stamp-1080` разобрана и закрыта (промт КАРМАНА #1289)** | Цель ветки («seq отвергнутой строки не должен двигаться вперёд») в `main` выполнена (PR #2334, релиз v3.157.0). Остаток, которого в `main` не было, перенесён: клиент узнаёт номер своей строки после push'а (`serverSeq` в `applied_rows`) ⇒ база правки не протухает между push'ом и pull'ом, и вторая правка строки больше не уходит в ложный отказ «серверная копия новее» (правка оператора терялась). Не перенесено: глобальное правило «воскрешение поверх тумстоуна» (небезопасно — правило в `main` ограничено черновиками) и дедуп по `id` в батче (недостижимо). Ветка снесена локально и на origin. **За владельцем:** пересчёт `skippedRows24h` после выкатки (PR #2374 слит 05.12, релиз v3.159.0 выкачен) | [за владельцем](pending/orphan-branch-seq-stamp-1289.md) |
| **2026-12-03** | **Черновики: съём не доезжал до сервера, черновик висел после сохранения карточки (промт КАРМАНА #1080 → #1087)** | Замер с прода (read-only): `card_drafts` — 2428 строк (2417 общих старых uuid v4), живых 36; в журнале сервера `server.sync.conflict_resolved` по `card_drafts` каждые 2–5 минут (PC76, sapegin) — один и тот же отпечаток часами: сервер отбивал СЪЁМ черновика гейтом устаревания, клиент ронял съём с очереди, pull привозил живую копию обратно. Код слит (PR #2326, общие правила примитива П1–П3) **и разбор незалитой ветки `fix/draft-seq-stamp-1080` (PR #2334): П1–П3 её НЕ поглощали — правка уходила в бесконечный отказ, потому что сервер двигал номер отвергнутой строки вперёд**. Релиз **v3.157.0** (выкатка бэкенда и клиента). **За владельцем:** полевая приёмка на PC76/PC79 после выкатки клиента + отдельным словом — убирать ли кучу общих старых черновиков на сервере (2417 строк, 25 живых) | [за владельцем](pending/drafts-tombstone-field-acceptance-1080.md) |
| **2026-12-03** | **Очередь «застряла» между двумя машинами — LWW-развилка (промт КАРМАНА #1033)** | PC76, 03.12 11:18:59: очередь из 2 строк (`entities` + `operations`), «Ошибка синка: offline» — но через СЕКУНДУ сервер записал push этой машины ⇒ дело не в связи, а в LWW-отказе (серверная копия новее); курсор pull'а отставал на 5,9 млн записей, автолечение отложено (`daily_budget_exceeded`). Круг «pending → отвергнута → pending» закрыт кодом (PR #2323); отчёт теперь называет «машина на связи» и отказ сервера. **За владельцем:** выбор варианта LWW (как есть / слияние по полям / мягкая блокировка / баннер «правку перекрыли») и дневной бюджет автолечения | [за владельцем](pending/stuck-pending-lww-two-machines-1033.md) |
| **2026-12-03** | **Провалы синхронизации: сверка на трёх машинах парка (промт КАРМАНА #883)** | Разбор сделан (PR #2292): «247 провалов» на машине разработчика — шум тестов, настоящих по боевому журналу 92 + 49 «очередь застряла» на 9 машинах. **Сделано 03.12:** (1) выкатка main — прод на 3.155.0/3.156.0, сервер отдаёт имя причины отказа; (2) перештамповка — 2743 строки `attribute_values` + 1 строка `entities` пронумерованы (журнал и проекция сходятся, `diffAbs = 0`); (4) пересчёт провалов — `skippedRows24h`: отказов по зависимостям **0**, конфликтов 6805 (две машины пишут одни строки — отдельный пункт). **Осталось за владельцем:** (3) выборочная сверка на трёх машинах парка — правка на одной доехала на другие | [за владельцем](pending/sync-failures-883-prod-followups.md) |
| **2026-12-03** | **Ложные «критичные ошибки сервера» от отказа пула ИИ — выкатка бэкенда (промт КАРМАНА #937)** | Событие `server.general.error` от 03.12 06:00 — отказ воркера MiniMax пришёл в ленту владельца и в корзину промтов, хотя правка #675 (PR #2280) в `main` с 02.12 13:12: **на прод не выкачена**, и сервер отвечает старой сборкой (в метаданных события нет поля `reason`). По коду: уведомление помечено (`llmFailover`), лента тревог узнаёт его по метке и не поднимает инцидент даже на уровне `error`. **Выкатка бэкенда сделана 04.12** (релиз v3.158.0: #675, #677 и эта правка на проде). Осталось: проверка «Критических событий» после выкатки | [за владельцем](pending/llm-failover-false-critical-937.md) |
| **2026-12-03** | **Плановый останов сервера — выкатка бэкенда (промт КАРМАНА #949)** | Событие `server.general.error` от 03.12 06:50:52 — «graceful shutdown: drain timed out, exiting» пришло в корзину промтов как «критичная ошибка сервера». Разбор по журналу systemd: строку написал **уходящий** инстанс старой сборки (в метаданных нет поля `drainTimeoutMs`, которое пишет правка #677), а **доставил** её новый инстанс `3.153.0` — журнал критических событий общий для обоих инстансов и переживает перезапуск. Правка #677 закрыла **запись** таких строк, но не **доставку**: запись, уже лежащая в журнале, доезжала до владельца как задача (тот же шов объясняет и промт #937 от 06:00). По коду правило «это не инцидент» теперь одно на оба слоя — запись и доставка. **Выкатка бэкенда сделана 04.12** (та же, релиз v3.158.0). Осталось: проверка «Критических событий» после выкатки | [за владельцем](pending/planned-shutdown-not-critical-949.md) |


| **2026-12-03** | **Критика в логах сервера (AI-анализ): 134 падения SELECT'а складской выборки (промт КАРМАНА #1095)** | Отчёт `server.ai_log_analysis.report` (окно 03:00–15:00 UTC) назвал доминирующей группой падения `select … nomenclature_id, warehouse_location_id, document_header_id, movement_type, qty, direction, engine_id … prev_hash …` — это **не та таблица**, что названа в отчёте (`erp_engine_inventory_lines` ⇒ на самом деле `erp_reg_stock_movements`: таблица не имеет ни `movement_type`, ни `prev_hash`; отчёт угадывал её по тексту запроса). Корень тот же, что в нитке #1087: миграция `0143` не применена на сервере (её отметка времени в журнале drizzle старее уже применённой `0144` ⇒ штатный мигратор её пропускает навсегда), `db:migrate` отработал с кодом 0; на проде применена вручную 03.12 в 17:31, после 17:31:40 ошибок сервера нет. **Сделано кодом (промт #1095):** мигратор проекта выбирает миграции по слоту/хэшу, а не по отметке времени; после накатки — сверка схемы с `information_schema`; сторожа журнала и покрытия схемы. ****Сделано 04.12:** сверка прод-журнала миграций — 148 записей, 148 применены, 0 к применению, 0 долга; выкатка v3.158.0 — в выводе `db:migrate` есть строка «схема сверена — расхождений нет»; **остальные находки отчёта закрыты чужими нитками:** два «drain timed out» (1796269828659, 1796269852292) — это события **нитки #949** (те же миллисекунды), написанные сборкой **до #677**; #677 отпускает ожидания синка при остановке и выкачен с 3.156.0/3.157.0 — после 17:31:40 на сервере ошибок нет, то есть на последней выкатке дренаж не сорвался ⇒ увеличивать окно остановки оснований нет (рекомендация отчёта не проверена); LWW-отказы (8751/24ч, 81% — `erp_engine_inventory_lines`) и пустой пул Кармана — решения владельца в [`konflikty-dvukh-mashin-lww`](pending/konflikty-dvukh-mashin-lww-reshenie-vladeltsa.md) и [`minimax-worker`](pending/minimax-worker-ekspluataciya-na-prode.md); застрявшая очередь — [`stuck-pending-lww`](pending/stuck-pending-lww-two-machines-1033.md) | [миграция-пропуск](pending/migration-older-than-last-applied-never-runs-1087.md) |
| **2026-12-03** | **Прод-бокс: I/O-сталл и OOM при нехватке памяти — PostgreSQL на секунды недоступна (промт КАРМАНА #915)** | Разбор двух «критичных ошибок сервера» от 03.12 01:46:56 показал: это **один** обрыв связи с PostgreSQL, пойманный двумя фоновыми воркерами. База не перезапускалась; чекпойнт шёл 303 секунды (норма 2–7 с) — дисковое I/O провисло; **swap на боксе не настроен**, в `dmesg` — OOM-kill процессов node. Кодом это не лечится и прод не трогаем: решение по swap/памяти/диску и по окну выкатки — за владельцем. По коду обрыв уже не даёт двух тревог: событие одно на окно (`server.db.connection_lost`), база отвечает ⇒ `warn`, не отвечает ⇒ `error` | [за владельцем](pending/prod-box-io-stall-swap-915.md) |
| **2026-12-03** | **Конфликты двух машин: правило LWW — решение за владельцем (промт КАРМАНА #879)** | 6805 отказов LWW за сутки (`erp_engine_inventory_lines` 5436, `erp_contract_payment_slots` 626, `card_drafts` 239, `entities` 222, `entity_types` 129, `operations` 78, `attribute_values` 74). Теряется не строка, а ПРАВКА оператора (серверная копия новее — правка отброшена, клиент берёт серверную). Правило **не менялось молча**: четыре варианта (LWW как есть / слияние по полям / мягкая блокировка строки / баннер «правку перекрыли») и рекомендация — ждут выбора владельца. **Уточнение (промт #1080, #1289):** часть отказов была не честным конфликтом, а разгоном одного механизма (отвергнутая строка двигала номер серверной копии ⇒ база клиента протухала) — механизм починен (PR #2334 + PR #2374); честный конфликт остался и ждёт выбора. По коду: разбивка конфликтов по таблицам теперь видна в отчёте AI-анализа | [за владельцем](pending/konflikty-dvukh-mashin-lww-reshenie-vladeltsa.md) |
| **2026-12-03** | **Один логин на двух машинах: развести доступ по персональным УЗ (промт КАРМАНА #879)** | Состояние разрешено владельцем (03.12.2026), черновики принадлежат машинам — правки не затирают друг друга. Кодовая часть сделана: событие `info`, антифлуд 6 ч (было 386 записей за 12 ч — самая массовая категория в отчёте анализа), отчёт больше не называет это «подозрительной работой». Осталось операционное: персональные УЗ и пересадка машин по одной — **без остановки работы оператора** | [за владельцем](pending/valstan-personal-accounts-879.md) |
| **2026-12-03** | **Хвосты нитки #915: два файла в работе другой полосы и соседняя находка по `contract_id` (промт КАРМАНА #915)** | (1) ✅ закрыто (промт #1090, #2343): `backend-api/src/services/sync/productionProgramSyncPublisherService.ts` переведён на `describeError` — причина и код SQLSTATE доходят до ленты, обрыв связи опознаётся классификатором (дубликат тревоги убран); (2) `docs/CODEBASE_MAP.md` — карта кода в работе другой полосы, сторож недоступности PostgreSQL в ней не назван; (3) соседняя находка разведки: 164 события «backend unhandled rejection» — на проде нет колонки `contract_id` (миграция `0144`), это отдельная нитка; **порядок обязателен: сначала колонка в реплике клиента, потом миграция на сервере** | [хвосты](pending/db-connectivity-followups-915.md) |


Даты живут только здесь: `SESSION_HANDOFF.md` перезаписывается каждой сессией, а сроки должны пережить её.

| Срок | Что | Где подробности |
|---|---|---|
| **~2026-07-29** | ✅ 28.07 проверено: не забрали 15 призраков (вреда нет). Осталось: 5 старых машин — переустановка владельцем | [де-дупликация](pending/de-duplikatsiya-directory-parts-erp-nomenclature.md) |
| **~2026-07-30** | ✅ призраки вычищены. **21.11: застрял весь парк — 74 машины на Windows, ни одна не на 3.140.0.** Правило принудительного обновления (12:30 МСК, отставание ≥2 релизов) **выкачено (v3.141.0, 22.11)**. Открыт первый проход | [парк](pending/zastryavshee-avtoobnovlenie-ostalas-odna-mashina-pc20.md) |
| **~2027-01-04** | Прогон deadcode-дельты (knip) — последний прогон 04.12.2026: мёртвого кода не прибавилось, но сканер выдал 50 ложных «неиспользуемых файлов» (конфигурация не знает новые оболочки — см. [пункт](pending/deadcode-skaner-novye-obolochki-v-konfig-1178.md)) | [deadcode-сканер](pending/deadcode-skaner-mesyachnaya-delta-standing.md) |
| **~2026-08-10** | Проверить, что парк обновился до ≥ v2026.808.1830 → затем ретро-скрипты контрактов | [слоты контракта](pending/khvosty-nitki-sloty-kontrakta-pechat-naryadov.md) |
| **✅ 2026-11-27** | **Ротация ключа PC79 сделана**: новый положен на прод рядом со старым, старый снят по телу ключа, бэкап рядом, вход проверен. Ключ `RMZ4VAL` от 2026-06-02 просрочен — за своей машиной. Открыт вопрос: третий ключ (бокс es-vps) | [третий ключ](pending/tretiy-klyuch-na-prode-es-vps.md) |
| **2026-11-23, 03:00 МСК** | **Приёмка MiniMax-воркера** — первый живой ответ: пул пуст (`no_free_accounts` в 03:00 и 06:00 МСК) — это сторона Кармана (письмо Мозгу 23.11). До наполнения пула нечем мерить пик RAM `mcode exec` | [нитка воркера](pending/minimax-worker-ekspluataciya-na-prode.md) |
| **Q3 2026 (авг–сен)** | Квартальный стратегический self-review → письмо в `to-brain` | [deadcode-сканер](pending/deadcode-skaner-mesyachnaya-delta-standing.md) |
| **2026-10-01** | Мозгу строкой: три места `grep -q` под `pipefail` переписаны? (G355/G322). **Ответ готов заранее:** три в `scripts/prod-ops/` переписаны 16.09 (PR #942), 4-е — 18.09 в `deploy/systemd/install.sh:60` | закрыт 18.09 — [COMPLETED.md](COMPLETED.md) §Инфра |
| **2026-10-02** | Мандат brain **D-096**, пять строк: прод-бэкенд (#324) · `default_server`+чужой Host (#251) · заголовки ассетов прода (#250) · логи CI (#223) · три правила в каноне (#166/#125/#152). Отправлено досрочно 18.09 в `mailbox/to-brain/` | письмо-мандат `2026-09-18-d096-ten-pool-ideas-go-to-work-your-slice-and-three-dates` |
| **2026-10-02** | Мандат brain **D-097** (ADR-0013, одна память на экосистему), ack `report` тремя строками; отправлен досрочно 21.09 письмом `2026-09-21-d097-three-lines-early-three-registries-over-the-cap-and-a-layout-plan` | план — как в строке ниже |
| **≤2026-11-08** | **Раскладка реестров > 50 КБ** (D-097) — ✅ сделано: реестры разложены «индекс + файл записи», `COMPLETED.md` переработан; потолок и ссылки держит сторож `docsMemoryLayout.guard.test.ts` | план [`plans/_archive/memory-index-plus-chunks-2026-09.md`](plans/_archive/memory-index-plus-chunks-2026-09.md) |
| **2026-10-16** | ✅ Ack `line` отдан 21.09 письмом `2026-09-21-three-lines-early-open-redirect-closed-rollback-rehearsed-failed-ci-log-read`; остаток по D-096 (`tsc` с бокса, `immutable` с хэшем, пути записи) | [долги D-096](pending/dolgi-vskrytye-razborom-mandata-d-096-18-09.md) |
| **2026-10-16** | ✅ Строка «комната КАРМАНа `matricarmz`» в канон закрыта 30.09 (мандат D-102); строка в `AGENTS.md` §Prod server, ключи — в `OPERATIONS.md` §8а | §«Комната КАРМАНа» в `OPERATIONS.md` §8а, `AGENTS.md` §Prod server |
| **2026-10-03** | Перемер роста диска прод-бокса. **Точка отсчёта обновлена 30.09**: база **1532 МБ**, диск 64%, свободно 3.4 ГБ (после чистки `operations.meta_json` (−119 МБ) и сноса 271 дубля) | §Техдолг, `SESSION_HANDOFF` §Не забыть |
| **✅ 2026-11-29** | Мандат **D-096**, security-аудит (#057): долг по **покрытию** закрыт (второй аудит 29.11 с отчётом о покрытии; первый в июне — 51 → 46), план [`security-hardening-2026-06`](plans/security-hardening-2026-06.md) | [прогон](audits/2026-11-29-security-audit-2/00-brief.md) |
| **после релиза с #1454** | Пересчёт ложных «Возвратов» в этапах на проде: `stages:recount-passes` (сначала dry-run, `--apply` — только после ОК владельца на список) | [ложные «Возвраты»](pending/lozhnye-vozvraty-v-etapakh-remonta-na-prode-pereschet.md) |
| **✅ 2026-11-27** | **Релиз v3.149.0 выкачен**: бэкенд, инсталлятор и APK на проде. **Ждёт полевой приёмки** (4 пункта) | [план](plans/v3-149-0-release-and-field-acceptance-2026-11.md) |
| **2026-12-01** | **Релиз v3.152.0**: 46 коммитов, миграций нет; ждёт полевой приёмки (4 пункта) | [план](plans/v3-152-0-release-2026-12.md) |
| **2026-12-05** | **Авто-релиз по порогу: механика починена** (D-273) — осталось фактическое срабатывание (первый авто-релиз ждёт подтверждения владельца по политике) **и замена секрета `AUTO_RELEASE_TOKEN`**: он заведён, но не аутентифицируется («Bad credentials»); до замены воркфлоу работает на токене прогона, релизный PR мёржится руками | [починка](plans/auto-release-fix-2026-12.md) · [заметка](pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md) |
| **2026-12-05** | **Линт-гейт расширить на весь корневой `scripts/`**: сейчас покрыт только релизный контур (`scripts/release/` — там `no-undef` глушил авто-релиз). Вне него 4 ошибки и 19 предупреждений ESLint, и их не видит ни один гейт | `package.json` (`lint:release`), `.github/workflows/lint.yml` |
| **✅ 2026-11-29** | Мандат **D-096**, второй security-аудит: веер 8 измерений → дедуп → опровержение скептиками → отчёт с покрытием (#293); скелет веера — в репо (`scripts/audit/`) | [прогон](audits/2026-11-29-security-audit-2/00-brief.md) |
| **раз в ~2 недели (с 2026-09-01)** | Сессия «проверка перекосов»: после структурных изменений (схема, миграции EAV→erp_*) сверять отчёты/модули на рассинхрон источников данных (пункт 14 пакета владельца 19.08). Первый прогон 03.09 | план `owner-batch-2026-08-19b` |
| **1-е число месяца (с 2026-11-01)** | **Завод-контур без владельца.** Разобрать `docs/zavod/inbox/` (надиктовки → идеи), сверить `INDEX` с журналом эффектов. Триггер — дата. Решение владельца 27.11: **провести 01.12** | `.claude/commands/zavod.md` §2а, AGENTS.md §Два режима |

---

## 🟡 Техдолг и отложенное
- [🟡 deadcode-сканер: конфигурация не знает новые оболочки — 50 ложных «неиспользуемых файлов» (промт КАРМАНА #1178) 🗓 since:2026-12-04](pending/deadcode-skaner-novye-obolochki-v-konfig-1178.md)
- [🟡 Производственная программа: фото и документы — печать скана-PDF по содержимому, «почта» как источник вложений и расхождение `files.delete` в других карточках (заказ владельца 04.12.2026) 🗓 since:2026-12-04](pending/production-program-files-pending-2026-12.md)
- [🟡 Переменная `--panel` в конструкторе экранов и `--panel-bg` в двух диалогах: чинить или нет — решение за владельцем (промт КАРМАНА #1086) 🗓 since:2026-12-03](pending/popup-panel-variable-panel-1086.md)
- [🟡 Производственная программа: деталь не добавляется в программу без договоров двигателей (промт КАРМАНА #1059)](pending/production-program-detail-needs-contract-1059.md)
- [🟡 Куча общих старых черновиков на сервере: 2417 строк, 25 живых 🗓 since:2026-12-03](pending/card-drafts-legacy-pile-cleanup-1080.md)
- [🟡 Аудит порядка миграций (правило Р5) сравнивает только хэш: правка файла после применения даёт ложное «не применена» (промт КАРМАНА #1095) 🗓 since:2026-12-04](pending/migration-order-audit-hash-only-1087.md)
- [🟡 client_settings.bom_relation_schema_json: колонку создаёт код при старте, а не миграция — перевести в миграцию (промт КАРМАНА #1095) 🗓 since:2026-12-03](pending/bom-relation-schema-json-to-migration-1087.md)
- [🔴 Конфликты двух машин: правило LWW — решение за владельцем (промт КАРМАНА #879) 🗓 since:2026-12-03](pending/konflikty-dvukh-mashin-lww-reshenie-vladeltsa.md)
- [🟡 Один логин на двух машинах: развести доступ по персональным УЗ (промт КАРМАНА #879) 🗓 since:2026-12-03](pending/valstan-personal-accounts-879.md)
- [🟡 Чат: колокольчик не гаснет, переход к последнему, архив переписки (промт КАРМАНА #1015) 🗓 since:2026-12-03](pending/chat-unread-archive-1015.md)
- [🟡 REST-двери записи слабее ledger-гейта 🗓 since:2026-12-03](pending/dveri-zapisi-rest-obezd-ledger-gate.md)
- [🟡 Промт КАРМАНА #877 — карточка контракта: одна кнопка позиции и приход по договору 🗓 since:2026-12-03](pending/contract-position-receipt-877.md)
- [🟡 Снятие клиента: материалы и приёмка (промт #287) 🗓 since:2026-11-30](pending/snyatie-klienta-287.md)
- [🟡 Планшетный слой: дубли и мёртвый код — что не сделано, промт 265 🗓 since:2026-11-30](pending/planshetnyy-sloy-dubli-i-mertvyi-kod.md)
- [🟡 Security-аудит 29.11: 10 high-находок — решения владельцем 🗓 since:2026-11-29](pending/naidki-security-audita-2026-11-29.md)
- [🟡 Корзина промтов: развилки (промт #183) 🗓 since:2026-11-28](pending/korzina-promtov.md)
- [🟡 Корзина промтов: дыры пути события и готовность выкатки (промт #267) 🗓 since:2026-11-30](pending/korzina-promtov-dyry-i-gotovnost-267.md)
- [🟡 Корзина промтов: секрет канала и разбор PC76 (промт #306) 🗓 since:2026-11-30](pending/korzina-promtov-kanal-i-pc76-otchet-306.md)
- [🟡 Список двигателей: шаблоны и шапка — приёмка и развилки (промты #181, #493) 🗓 since:2026-11-27](pending/spisok-dvigatelej-shablony-i-shapka.md)
- [🟡 ПП: плашки и полный экран — полевая приёмка глазами оператора (промт #179) 🗓 since:2026-11-28](pending/proizvodstvennye-programmy-plashki.md)
- [🟡 Сторож моста preload сверяет разделы, но не аргументы — поле теряется молча 🗓 since:2026-11-27](pending/storozh-mosta-preload-sveryaet-tolko-razdely.md)
- [🟡 Поиск по папкам: шесть развилок владельца (промт #180) 🗓 since:2026-11-27](pending/resheniya-vladeltsa-indeks-papki-poisk-po-fajlam.md)
- [🟡 Утиль и этапы ремонта: деталь ушла в утиль, учёт говорит «в ремонтном фонде» 🗓 since:2026-11-27](pending/vozvrat-detali-iz-util-raskhozhdenie.md)
- [🟡 Вид «ГОЗ / гражданка»: проставить пачкой — действие сделано, наполнить парк — за оператором 🗓 since:2026-11-26](pending/prostat-vid-pachkoy-zakazchikam-i-dogovoram.md)
- [🟡 Печать картинок: проверить диалог печати Chromium на живой машине парка 🗓 since:2026-11-26](pending/pechat-kartinok-dialog-pechati-na-parke.md)
- [🟡 «Валентинки»: полевая приёмка кнопки на машине парка (промт #268) 🗓 since:2026-11-30](pending/valentinki-polevaya-priemka.md)
- [🟡 Автодобор фото двигателей: полевая обкатка на машине с сетевыми папками (промт #279) 🗓 since:2026-11-30](pending/obkatka-avtodobora-na-mashine-s-setevymi-papkami.md)
- [🟡 Авто-релиз: первый авто-релиз ждёт подтверждения владельца 🗓 since:2026-12-01](pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md)

- [🟡 Класс «застрявшая очередь»: правки выходят в 3.149.0, ждём полевой приёмки 🗓 since:2026-11-26](pending/trevoga-ochered-zastryla-otchet-po-ustarevshey-probe.md)
- [🟡 PC54: очередь застряла — ждёт выката и владельца 🗓 since:2026-12-02](pending/ochered-zastryla-pc54-633.md)
- [🟡 PC76/PC34/PC78/PC79: очередь застряла = пересборка реплики 🗓 since:2026-12-02](pending/ochered-zastryla-pc76-pc34-635.md)
- [⏳ Очередь «застряла» между двумя машинами: LWW-развилка (промт КАРМАНА #1033) 🗓 since:2026-12-03](pending/stuck-pending-lww-two-machines-1033.md)
- [🟡 Шум журнала: телеметрия интерфейса и повторные пуши — решения владельца 🗓 since:2026-11-26](pending/shum-zhurnala-telemetriya-i-povtory.md)
- [🟡 Сканер: решения владельца закрыты 28.11 — остались полевые приёмки 🗓 since:2026-11-26](pending/skaner-otkrytye-resheniya.md)
- [🟡 «В МАКС на телефон» из вложений: канал не подключён 🗓 since:2026-11-26](pending/vygruzka-v-maks-na-telefon.md)
- [🟡 Управляющие кнопки вправо: остаток обхода — подвалы модалок (промт #141) 🗓 since:2026-11-25](pending/knopki-vpravo-obhod-renderer.md)
- [🟡 Совет специалистов: три решения владельца (состав, обязательность, место протоколов) 🗓 since:2026-11-25](pending/sovet-specialistov-tri-resheniya-vladeltsa.md)
- [🟢 Кнопка «где искать»: остальные списки 🗓 since:2026-11-26](pending/gde-iskat-spiski.md)

- [✅ Кит перетаскивания: живой прогон второго пути (карточки) доведён 🗓 since:2026-11-24](pending/kit-peretaskivaniya-zhivoy-progon-vtorogo-pute.md)
- [🟡 Списки вне кита: 40 таблиц-страниц ещё не переведены 🗓 since:2026-11-25](pending/list-kit-remaining-pages.md)

- [🟡 Дубли общих модулей: объединить лестницы «где двигатель сейчас» и escapeHtml 🗓 since:2026-11-25](pending/dubl-obshchih-modulev-lestnicy-i-escapehtml.md)
- [Дубли доменного слоя `shared/src/domain/` — реестр находок промта КАРМАНА #264 🗓 since:2026-11-30](pending/dubli-obshchego-doma-shared-pravila-dat.md)

- [🟡 Отчётные таблицы вне кита: пресеты и конструктор отчётов — нужен устойчивый ключ строки 🗓 since:2026-11-23](pending/otchetnye-tablitsy-presetov-i-konstruktor-otchetov-vne-kita.md)

- [🟡 Индекс грабель: потолок поднят до 100 КБ (мандат brain 30.11), системная ротация — решение владельца 🗓 since:2026-11-20](pending/indeks-grabeley-u-potolka.md)


- [🟡 Печатные формы: офлайн-шаблоны (таблицы вне sync-контракта — печать по шаблону требует связи с сервером) 🗓 since:2026-11-20](pending/pechatnye-formy-oflayn-shablony.md)

- [🟡 11 списков вне общей панели кнопок: свой ряд, без переполнения и меню «⋯» 🗓 since:2026-11-13](pending/spiski-vne-obshchey-paneli-bez-perepolneniya.md)
- [🟡 Контракты: догоняем модуль до остальной программы 🗓 since:2026-11-13](pending/kontrakty-dogonyaem-module-do-ostalnoy-programmy.md)

- [🟡 Подписать заглушку-обновлятель: osslsigncode или windows-джоб 🗓 since:2026-11-05](pending/podpisat-zaglushku-obnovlyatel.md)
- [🟡 Журнал синхронизации раздувался EAV-значениями: остановлено (PR #1561) 🗓 since:2026-11-03](pending/journal-rozet-iz-za-eav-attribute-values.md)
- [🟡 Размерный ряд СИЗ для РМЗ: базовый может не подойти 🗓 since:2026-11-03](pending/razmernyy-ryad-siz-dlya-rmz-utochnit.md)
- [🟡 Утиль по детали: выключить страховку по подстроке «картер» 🗓 since:2026-11-02](pending/util-po-detali-strakhovka-po-podstroke-karter.md)
- [🟡 Массовое изменение в приёме: произвольные свойства карточки 🗓 since:2026-11-02](pending/massovoe-izmenenie-proizvolnye-svojstva-kartochki.md)
- [🟡 Выкат прошёл, а скрипт говорит «nginx не ответил» и выходит с кодом 1 🗓 since:2026-10-29](pending/vykat-proshel-a-skript-govorit-nginx-ne-otvetil.md)
- [🟡 Pull может затереть локальную правку карточки: сервер не говорит, какую строку отклонил по LWW 🗓 since:2026-10-20](pending/pull-mozhet-zateret-lokalnuyu-pravku-kartochki-server.md)
- [Диск прод-бокса заполняют фото с камеры; шифрованный бэкап молча падал 20 ночей 🗓 since:2026-09-03](pending/disk-prod-boksa-zapolnyayut-foto-s-kamery-shifrovannyy.md)
- [🟢 Опрос Telegram-бота конфликтует сам с собой: 409 закрыты, проход загнан внутрь тика 🗓 since:2026-09-06](pending/opros-telegram-bota-konfliktuet-sam-s-soboy-409-zakryty.md)
- [🟡 Долги, вскрытые аудитом Telegram-каналов 06.09 🗓 since:2026-09-06](pending/dolgi-vskrytye-auditom-telegram-kanalov-06-09.md)
- [🟡 Сеть VPS рвётся круглосуточно: Telegram, клиенты и ssh — один и тот же путь 🗓 since:2026-09-09](pending/set-vps-rvetsya-kruglosutochno-telegram-klienty-i-ssh.md)
- [🟡 Yandex Disk API лихорадит: зеркало 3.75.0 без blockmap 🗓 since:2026-10-13](pending/yandex-disk-api-likhoradit-zerkalo-3-75-0-bez-blockmap.md)
- [🟡 Торрент-раздача не имеет потребителя: аппарат работает сам на себя — решение владельца 🗓 since:2026-09-06](pending/torrent-razdacha-ne-imeet-potrebitelya-apparat-rabotaet.md)
- [🟡 Два разошедшихся прод-env: сервисы и ops-скрипты читают разные файлы 🗓 since:2026-09-03](pending/dva-razoshedshikhsya-prod-env-servisy-i-ops-skripty.md)
- [🔴 Закрытые наряды показывались мимо вкладки «Наряды» 🗓 since:2026-09-03](pending/zakrytye-naryady-pokazyvalis-mimo-vkladki-naryady.md)
- [🟡 Перекосы источников — первый прогон пункта 14 (2026-09-03) 🗓 since:2026-09-03](pending/perekosy-istochnikov-pervyy-progon-punkta-14-2026-09-03.md)
- [🟡 Приватный ключ бэкапов существует в одном экземпляре 🗓 since:2026-09-22](pending/privatnyy-klyuch-bekapov-sushchestvuet-v-odnom.md)
- [🟡 На проде третий ключ — с бокса es-vps: держать или снимать 🗓 since:2026-11-27](pending/tretiy-klyuch-na-prode-es-vps.md)
- [🟡 Файл ужесточения sshd на проде не подключён — лежит мёртвым грузом 🗓 since:2026-09-22](pending/fayl-uzhestocheniya-sshd-na-prode-ne-podklyuchen-lezhit.md)
- [🟡 Парк скачает 209 МБ строк, которыми пока не умеет пользоваться — решение владельца 🗓 since:2026-09-06](pending/park-skachaet-209-mb-strok-kotorymi-poka-ne-umeet.md)
- [🟢 Журнал в PostgreSQL — хвосты J3 после сноса цепочки 🗓 since:2026-09-12](pending/zhurnal-v-postgresql-khvosty-j3-posle-snosa-tsepochki.md)
- [🟡 Список деталей двигателя → строгая таблица `erp_engine_inventory_lines` (E1–E2.3 в коде; дальше релиз и E3) 🗓 since:2026-09-05](pending/spisok-detaley-dvigatelya-strogaya-tablitsa-erp-engine.md)
- [🟡 Заказчик двигателя считается из договора: сделан расчёт, остался интерфейс 🗓 since:2026-09-07](pending/zakazchik-dvigatelya-schitaetsya-iz-dogovora-sdelan.md)
- [Anthropic API блокирует РФ-IP → на проде AI работает через DeepSeek, заблокировано только PR-авторевью 🗓 since:2026-06-04](pending/anthropic-api-blokiruet-rf-ip-na-prode-ai-rabotaet.md)
- [🟡 Уникальные ограничения в снимке схемы: сервер починен и выкачен, клиент отчитывается 🗓 since:2026-08-30](pending/unikalnye-ogranicheniya-v-snimke-skhemy-server-pochinen.md)
- [🟡 Переходная EAV-ветка офлайн-гейта — снять на B6 🗓 since:2026-08-30](pending/perekhodnaya-eav-vetka-oflayn-geyta-snyat-na-b6.md)
- [🟡 Хвосты R4a, которые обязаны закрыться ровно на R4b 🗓 since:2026-08-31](pending/khvosty-r4a-kotorye-obyazany-zakrytsya-rovno-na-r4b.md)

---

## ⏳ Ждёт внешнего окна / события

- [⏳ Ветка `fix/draft-seq-stamp-1080` закрыта: клиент знает номер своей строки — PR #2374 слит, релиз v3.159.0 (промт КАРМАНА #1289) 🗓 since:2026-12-05](pending/orphan-branch-seq-stamp-1289.md)
- [⏳ Тревога «очередь застряла»: сервер видит всю очередь машины — ждёт выката клиента и полевую приёмку (промт КАРМАНА #1164) 🗓 since:2026-12-04](pending/stuck-queue-full-coverage-1164.md)
- [⏳ Черновики: полевая приёмка после выкатки (промт КАРМАНА #1080)](pending/drafts-tombstone-field-acceptance-1080.md)
- [⏳ Производственная программа: печать и выгрузка — полевая приёмка (промт КАРМАНА #876)](pending/production-program-print-export-field-acceptance-876.md)
- [⏳ Набор причин пропуска строк закрыт — ждём выката клиента 🗓 since:2026-12-02](pending/ochered-zastryla-prichiny-propuska-637.md)
- [⏳ Прод-бэкфилл цехов программ: ждёт решения владельца (рантайм не пускает к прод-БД) 🗓 since:2026-11-24](pending/pp-backfill-workshop-na-prode-reshenie-vladeltsa.md)
- [⏳ Данные оператора: дверь починена, клиент 3.135.0 роняет pull — остались снимок, обновление ≥3.136.0 и приёмка 🗓 since:2026-11-23](pending/dannie-operatora-ne-uhodyat-na-server.md)
- [⏳ Строки списка деталей застряли в отправке: правка в v3.147.0, ждём полевую приёмку 🗓 since:2026-11-24](pending/stroki-spiska-detaley-zastryali-v-otpravke.md)
- [⏳ Свой ключ DeepSeek под проект (D-188): выпускает владелец, переезд делаем мы 🗓 since:2026-11-08](pending/svoy-key-deepseek-dlya-proekta-d-188.md)
- [⏳ Промты проекта из КАРМАНА (D-190): #137–#168 сделаны кодом; ждут полевой приёмки 🗓 since:2026-11-08](pending/proekty-zabirayut-svoi-promty-iz-karmana-d-190.md)
- [⏳ Окно приветствия: приёмка оформления глазами (логотип закрыт релизом 3.155.0) 🗓 since:2026-11-26](pending/okno-privedetviya-logo-i-tri-oformleniya.md)
- [⏳ MiniMax-воркер на проде: воркер живой; ждём первый ответ от MiniMax — пул Кармана пуст 🗓 since:2026-11-22](pending/minimax-worker-ekspluataciya-na-prode.md)
- [⏳ Ложные «критичные ошибки сервера» от отказа пула ИИ: выкатка сделана, ждём проверки (промт КАРМАНА #937) 🗓 since:2026-12-03](pending/llm-failover-false-critical-937.md)
- [⏳ Плановый останов сервера не доезжает до владельца как «критичная ошибка»: выкатка сделана, ждём проверки (промт КАРМАНА #949) 🗓 since:2026-12-03](pending/planned-shutdown-not-critical-949.md)
- [⏳ Локальный MiniMax на клиенте: поставка и токен — код сделан, остался шаг владельца 🗓 since:2026-11-23](pending/lokalnyy-minimax-na-kliente-privyka-i-runtaym.md)
- [⏳ Планшетная версия «Матрицы РМЗ»: код готов (промт #142, PR #2046) — ждёт приёмки глазами владельца 🗓 since:2026-11-23](pending/planshetnaya-versiya-matritsy-rmz-na-planshete.md)
- [⏳ Планшет — доступ как на компьютере (#111/#113/#115): разделы починены, ждёт приёмки владельца 🗓 since:2026-11-24](pending/planshet-celhovye-razdely-obem-porta.md)
- [⏳ Дубли сотрудников: остаток — штатка с ПДО и приёмка на парке 🗓 since:2026-11-09](pending/dubli-sotrudnikov-ostatok-zapret-po-polnomu-klyuchu-shtatka-s-pdo.md)
- [⏳ Рекламация в истории ремонта: код сделан (3.117.0, 3.118.0 и 3.123.0) — осталась приёмка на парке 🗓 since:2026-11-09](pending/reklamaatsiya-v-istorii-remonta.md)
- [⏳ Клиент не отправлял атрибуты нового сотрудника — причина найдена, класс лечится 🗓 since:2026-11-16](pending/klient-ne-otpravlyaet-atributy-novogo-sotrudnika.md)
- [⏳ «Поиск по файлам»: вёрстка, названия вместо id, сверка с карточкой, .xls — выкат v3.131.0 сделан, ждёт приёмки 🗓 since:2026-11-16](pending/poisk-po-failam-dorabotka-priemka.md)
- [⏳ СИЗ: карточка смывающих средств — остаток по образцу №43 (свидетельство, способ выдачи, расписка) 🗓 since:2026-11-14](pending/siz-kartochka-smyvayushchih-sredstv.md)
- [⏳ Панель фильтров: кнопка «Фильтры», свёрнутая панель исчезает — приёмка на парке (PR #2036) 🗓 since:2026-11-12](pending/panel-filtrov-spoilera-net-plashki-plavayushchie-priemka.md)
- [⏳ Приёмка парка на 3.102.0: приказ о СИЗ и должности должны быть видны оператору 🗓 since:2026-11-03](pending/priemka-parka-na-3-101-0-prikaz-o-siz.md)
- [⏳ Проставить сроки носки по 113 позициям приказа о СИЗ: без срока не попадают в «пора выдавать» 🗓 since:2026-11-05](pending/prostat-sroki-noski-po-godovym-poziciyam-prikaza-siz.md)
- [⏳ Выгрузка СИЗ в 1С: структура файла ждёт бухгалтера 🗓 since:2026-11-03](pending/vygruzka-siz-v-1s-struktura-zhdet-buhgaltera.md)
- [⏳ Импорт ЗУП: выгрузка (23.11) упала на «Шапка не распознана» — разбор исправлен (PR #1968), ждём приёмку 🗓 since:2026-10-18](pending/import-zup-zhivogo-obraztsa-vygruzki-tak-i-ne-bylo.md)
- [⏳ ПП: приёмка глазами — поля шапки, перетаскивание и сквозной «№ п/п» 🗓 since:2026-11-23](pending/pp-header-grid-acceptance.md)
- [🟡 «Кладовщик»: показать раздел кладовщику завода (фаза 2) 🗓 since:2026-10-20](pending/kladovshchik-pokazat-razdel-kladovshchiku-zavoda-faza-2.md)
- [🟡 Почта из программы: транспорт `mailto:`, SMTP — решением владельца 🗓 since:2026-10-21](pending/pochta-iz-programmy-transport-mailto-smtp-resheniem.md)
- [Ложные «Возвраты» в этапах ремонта на проде — пересчёт скриптом, нужно ОК владельца 🗓 since:2026-10-22](pending/lozhnye-vozvraty-v-etapakh-remonta-na-prode-pereschet.md)
- [Висящая rejected-строка этапов: диагноз есть, закрытие — после релиза 3.74.0 с PR-4 🗓 since:2026-10-09](pending/visyashchaya-rejected-stroka-etapov-diagnoz-est.md)
- [Пересадить 3 живых legacy-`user` на роль «Кладовщик» — после релиза с ней и обновления парка 🗓 since:2026-08-28](pending/peresadit-3-zhivykh-legacy-user-na-rol-kladovshchik.md)
- [Переход на нумерацию «Матрица3-РМЗ (N)» — раскат через Заглушку и Диспетчер 🗓 since:2026-08-15](pending/perekhod-na-numeratsiyu-matritsa3-rmz-n-raskat-cherez.md)
- [🔴 Живая приёмка нового установщика (v2026.804.1200) — ДО раскатки на парк 🗓 since:2026-08-04](pending/zhivaya-priemka-novogo-ustanovshchika-v2026-804-1200-do.md)
- [🟢 Android-планшет: ключ подписи заведён, планшет на релизе 🗓 since:2026-08-04](pending/android-planshet-klyuch-podpisi-zaveden-planshet-na.md)
- [🟢 Реестр выпусков (`release_registry`) не ведётся — решение владельца 05.11: оставить как есть 🗓 since:2026-11-05](pending/reestr-vypuskov-ne-vedetsya-reshenie-vladeltsa-05-11.md)
- [🟡 Форс-килл клиента в установщике — сделать безусловным 🗓 since:2026-08-04](pending/fors-kill-klienta-v-ustanovshchike-sdelat-bezuslovnym.md)
- [🟡 Настроить доверенную зону антивируса на парке 🗓 since:2026-08-04](pending/nastroit-doverennuyu-zonu-antivirusa-na-parke.md)
- [Финальная визуальная проверка иконки клиента 🗓 since:2026-05-30](pending/finalnaya-vizualnaya-proverka-ikonki-klienta.md)
- [ADR-0006 mirror-secrets — комната KARMAN подключена, зеркалирование не сделано 🗓 since:2026-06-30 🟡](pending/adr-0006-mirror-secrets-komnata-karman-podklyuchena.md)
- [Хвосты перевода ИИваныча на прямой движок (D-024) 🗓 since:2026-08-10 🟡](pending/khvosty-perevoda-iivanycha-na-pryamoy-dvizhok-d-024.md)
- [Пул соединений PG — понаблюдать после подъёма 🗓 since:2026-08-12 🟡](pending/pul-soedineniy-pg-ponablyudat-posle-podema.md)

---

## [🟢 Прод больше не собирает бэкенд у себя — закрыто 14.09, остался один хвост 🗓 since:2026-09-14](pending/prod-bolshe-ne-sobiraet-bekend-u-sebya-zakryto-14-09.md)

---

## [🟢 Утиль → ремонтный фонд: клиентская дверь — закрыто 01.12.2026 🗓 since:2026-11-30](pending/util-to-repair-fund-klientskaya-dver.md)

---

## [🟡 Долги, вскрытые разбором мандата D-096 (18.09) 🗓 since:2026-09-18](pending/dolgi-vskrytye-razborom-mandata-d-096-18-09.md)

- [⏳ Живые приёмки сессии 11.10.2026 — после ближайшего выката и обновления парка 🗓 since:2026-10-11](pending/zhivye-priemki-sessii-11-10-2026-posle-blizhayshego.md)
- [⏳ Живые приёмки релиза 3.74.0 — после выката и обновления парка 🗓 since:2026-10-12](pending/zhivye-priemki-reliza-3-74-0-posle-vykata-i-obnovleniya.md)
- [🟡 journald прод-бокса молчит после halt 10.10 — сервер слеп 🗓 since:2026-10-12](pending/journald-prod-boksa-molchit-posle-halt-10-10-server-slep.md)

---

## [🔴 Выкат может положить на проде старый dist, а `/health` это замаскирует 🗓 since:2026-09-30](pending/vykat-mozhet-polozhit-na-prode-staryy-dist-a-health-eto.md)

---

## [🔴 Инцидент 18.09: синхронизация встала у всего парка из-за двух мусорных строк BOM 🗓 since:2026-09-18](pending/intsident-18-09-sinkhronizatsiya-vstala-u-vsego-parka.md)

---

## [🟡 Серверный write-authz (идея #015): механизм есть с 21.09, остались обход ролей и таблица дверей 🗓 since:2026-09-18](pending/servernyy-write-authz-ideya-015-mekhanizm-est-s-21-09.md)

---

## [🟡 Провалы синхронизации: сверка на трёх машинах парка (промт КАРМАНА #883) 🗓 since:2026-12-03](pending/sync-failures-883-prod-followups.md)

## [⏳ Конфликты LWW между двумя машинами: правка оператора теряется (нужен выбор владельца) 🗓 since:2026-12-03](pending/lww-conflicts-two-writers-2026-12.md)

## [🟡 Серверные таблицы вне контракта синка: шум снят (#677) 🗓 since:2026-09-22](pending/dve-servernye-tablitsy-s-sync-kolonkami-vne-kontrakta.md)

---

## [🟡 Тормоза клиента на слабых машинах: включены замеры, дешёвое починено, остальное ждёт цифр 🗓 since:2026-10-02](pending/tormoza-klienta-na-slabykh-mashinakh-vklyucheny-zamery.md)

---

## [📌 Вложения: кэша на боксе больше нет (решение владельца 14.09)](pending/vlozheniya-kesha-na-bokse-bolshe-net-reshenie-vladeltsa.md)

---

## [🟡 Пересжать уже загруженные снимки 🗓 since:2026-09-14](pending/pereszhat-uzhe-zagruzhennye-snimki.md)

---

## 🟢 Крупные фичи / решения владельца

- [🟡 «Удалённое за 3 дня»: решения владельца (промт #169) 🗓 since:2026-11-26](pending/udalennoe-za-tri-dnya-resheniya-vladeltsa.md)
- [🟡 Верстак: действия с принятыми файлами — решения владельца (промт #144) 🗓 since:2026-11-26](pending/verstatak-deystviya-s-faylam-resheniya-vladeltsa.md)
- [🟢 Наряды РМЗ: печать и даты — решения владельца](pending/naryady-rmz-pechat-i-daty.md)
- [🟡 «Поиск по файлам»: подсказки номера — решения владельца приняты, ждём полевой приёмки (промт #155) 🗓 since:2026-11-26](pending/poisk-po-fajlam-podskazki-nomera-resheniya-vladeltsa.md)
- [🟡 Отбор заказчиков по виду договора (промт #147): фильтр сделан, ждут приёмки и решения «равен/совместим» 🗓 since:2026-11-26](pending/otbor-zakazchikov-po-vidu-dogovora.md)
- [Списки по одним правилам (промт #67): кит сделан, реестр заведён; ждут остальные 40 страниц 🗓 since:2026-11-23](pending/unified-list-rules-cards-and-reports.md)
- [🟡 Подписи печатных форм: приёмка на живой печати ПП и перенос на наряд (нужен ли) 🗓 since:2026-11-23](pending/print-signature-slots-acceptance.md)
- [Печатная форма ПП: колонки в одну строку и разрывы страниц — приёмка и решение по обрезанным значениям 🗓 since:2026-11-23](pending/pp-print-form-acceptance.md)
- [🟡 Печать: типографика по ролям — приёмка и решения владельца (промт #271) 🗓 since:2026-11-30](pending/pechat-tipografiya-roli-priemka.md)
- [🟡 Печатная форма списка: блоки, легенда под таблицей — приёмка и решения владельца 🗓 since:2026-12-05](pending/pechatnaya-forma-spiska-bloki-resheniya.md)
- [🟡 ПП на ките: хвост шва — приёмка владельцем (код закрыт) 🗓 since:2026-11-23](pending/pp-seam-with-list-kit.md)
- [Пакет владельца 12.09: отчёты, спецификации, два учёта 🗓 since:2026-09-12 🟢](pending/paket-vladeltsa-12-09-otchety-spetsifikatsii-dva-ucheta.md)
- [Большой рефакторинг трёх клиентов — остаток программы 🗓 since:2026-08-08 🟡](pending/bolshoy-refaktoring-trekh-klientov-ostatok-programmy.md)
- [Хвосты v3 «Вкладки» после сноса старых оболочек 🗓 since:2026-07-28](pending/khvosty-v3-vkladki-posle-snosa-starykh-obolochek.md)
- [Импорт остатков из 1С — приёмка третьей итерации + автозабор (этап 5) 🗓 since:2026-07-27](pending/import-ostatkov-iz-1s-priemka-tretey-iteratsii.md)
- [«Принят на хранение» — зарезервировать под сценарий долгого хранения + дедлайн 🗓 since:2026-07-29 🟢](pending/prinyat-na-khranenie-zarezervirovat-pod-stsenariy.md)
- [Проверить, что двигатель с PC51 доехал сам 🗓 since:2026-07-29 🟡](pending/proverit-chto-dvigatel-s-pc51-doehal-sam.md)
- [Идея: производная «стадия» двигателя в карточке (разборка/дефектовка/сборка) 🗓 since:2026-07-29 🟢](pending/ideya-proizvodnaya-stadiya-dvigatelya-v-kartochke.md)
- [Платежи по двигателям — обкатка бухгалтером 🗓 since:2026-07-29 🟢](pending/platezhi-po-dvigatelyam-obkatka-bukhgalterom.md)
- [Хвосты нитки «слоты контракта / печать нарядов» 🗓 since:2026-07-31 🟡](pending/khvosty-nitki-sloty-kontrakta-pechat-naryadov.md)
- [Оформление «Строго/Красиво» — обкатка операторами 🗓 since:2026-07-27](pending/oformlenie-strogo-krasivo-obkatka-operatorami.md)
- [Конструктор → живой дашборд: ждём отзыв операторов 🗓 since:2026-07-19](pending/konstruktor-zhivoy-dashbord-zhdem-otzyv-operatorov.md)
- [Тёплый standby-узел в LAN (Windows-служба, НЕ Docker) 🗓 since:2026-07-19](pending/teplyy-standby-uzel-v-lan-windows-sluzhba-ne-docker.md)
- [Бэклог фич brain (`from-brain/2026-06-04-…`) — остаток 🗓 since:2026-06-04](pending/beklog-fich-brain-from-brain-2026-06-04-ostatok.md)

---

## [🟡 Security hardening — остаток аудита 2026-06-25 🗓 since:2026-06-25](pending/security-hardening-ostatok-audita-2026-06-25.md)

- [🟢 Остаток аудита ролей 2026-08-29 — осознанно НЕ закрытое](pending/ostatok-audita-roley-2026-08-29-osoznanno-ne-zakrytoe.md)

---

## [🟡 Watchdog-агент — остаток приёмки 🗓 since:2026-06-22](pending/watchdog-agent-ostatok-priemki.md)

---

## [🟡 Застрявшее автообновление парка (было: осталась ОДНА машина PC20) 🗓 since:2026-07-17](pending/zastryavshee-avtoobnovlenie-ostalas-odna-mashina-pc20.md)

---

## [🟡 Операционные раскаты (не код — действия владельца/мастеров)](pending/operatsionnye-raskaty-ne-kod-deystviya-vladeltsa.md)

---

## 🟡 Техдолг

- [🟡 План «Сквозной номер РМЗ» лежит активным, хотя код выкачен — проверить и закрыть 🗓 since:2026-10-29](pending/plan-nomerov-rmz-ne-zakryt-v-dokakh-proverit-i-dodelat.md)
- [🟡 web-admin не показывает номер РМЗ: нужен REST-ответ с номером 🗓 since:2026-10-28](pending/web-admin-ne-pokazyvaet-nomer-rmz-nuzhen-rest.md)
- [🟢 Экран «Номера РМЗ» не знает автора старых карточек 🗓 since:2026-10-28](pending/ekran-nomera-rmz-ne-znaet-avtora-starykh-kartochek.md)
- [CDP-смоук пакета 3.85–3.87 прогнан 21.10 — 52/52; осталось четыре куска 🗓 since:2026-10-21](pending/cdp-smouk-paketa-3-85-3-87-prognan-21-10-52-52-ostalos.md)
- [Аварийный режим времени «по интернету + часовой пояс» 🗓 since:2026-10-21](pending/avariynyy-rezhim-vremeni-po-internetu-chasovoy-poyas.md)
- [🟡 Заглушки `U+FFFD` в документах некому заметить: нужен шаг CI 🗓 since:2026-10-19](pending/zaglushki-u-fffd-v-dokumentakh-nekomu-zametit-nuzhen.md)
- [🟢 Масштаб листа в окне предпросмотра печати 🗓 since:2026-10-19](pending/masshtab-lista-v-okne-predprosmotra-pechati.md)
- [🟡 `parent_nomenclature_id` вне контракта синка: реплика не несёт родство деталей 🗓 since:2026-10-18](pending/parent-nomenclature-id-vne-kontrakta-sinka-replika-ne.md)
- [🟡 Смоук `cdp-work-sheets.mjs` устарел на два релиза — единственный e2e по экрану этапов работ 🗓 since:2026-09-16](pending/smouk-cdp-work-sheets-mjs-ustarel-na-dva-reliza.md)
- [🟡 Хвост раздвижной строки этапа работ (C2): «дыхание» полосы прокрутки 🗓 since:2026-09-16](pending/khvost-razdvizhnoy-stroki-etapa-rabot-c2-dykhanie.md)
- [🟡 Обобщённые позиции: три PR-кандидата после E2-доклада 🗓 since:2026-09-17](pending/obobshchennye-pozitsii-tri-pr-kandidata-posle-e2-doklada.md)
- [🟢 Приказы о ценах на услуги: экран есть, карточка услуги пока не заперта 🗓 since:2026-09-12](pending/prikazy-o-tsenakh-na-uslugi-ekran-est-kartochka-uslugi.md)
- [🟡 Слияние дублей сотрудников: хвосты после перевода ссылок 🗓 since:2026-09-11](pending/sliyanie-dubley-sotrudnikov-khvosty-posle-perevoda.md)
- [🟡 Пороги гейта конвейера остались на шкале попыток 🗓 since:2026-09-08](pending/porogi-geyta-konveyera-ostalis-na-shkale-popytok.md)
- [🟡 Журнал пишется до применения: отвергнутая строка всё равно оседает записью 🗓 since:2026-09-08](pending/zhurnal-pishetsya-do-primeneniya-otvergnutaya-stroka.md)
- [🟡 Автомерж: досланный коммит может не уехать — гонка, пойманная на первом применении 🗓 since:2026-09-04](pending/avtomerzh-doslannyy-kommit-mozhet-ne-uekhat-gonka.md)
- [🟢 Ветки-остатки на origin: 15 слитых вычищено, причина найдена 🗓 since:2026-09-04](pending/vetki-ostatki-na-origin-15-slitykh-vychishcheno.md)
- [🟡 `sync_state.client_id` при push — id аккаунта, а не машины (GOTCHAS M102) 🗓 since:2026-09-04](pending/sync-state-client-id-pri-push-id-akkaunta-a-ne-mashiny.md)
- [🟡 Рекламация двигателя осталась в EAV — осознанное отступление от freeze 🗓 since:2026-08-25](pending/reklamatsiya-dvigatelya-ostalas-v-eav-osoznannoe.md)
- [Форматирование ячеек отчётов расползлось копиями 🗓 since:2026-08-22](pending/formatirovanie-yacheek-otchetov-raspolzlos-kopiyami.md)
- [Профиль пользователя пишется чаще, чем нужно: главный источник — `recentVisits` 🗓 since:2026-08-25 🟡](pending/profil-polzovatelya-pishetsya-chashche-chem-nuzhno.md)
- [«Успешно» в панели вложений не всегда значит «сохранено» 🗓 since:2026-08-25 🟢](pending/uspeshno-v-paneli-vlozheniy-ne-vsegda-znachit-sokhraneno.md)
- [Шаг 8a релиза (APK на прод) нечем проверить, и его уже пропускали 🗓 since:2026-08-25 🟡](pending/shag-8a-reliza-apk-na-prod-nechem-proverit-i-ego-uzhe.md)
- [Каталог `uploads` не входит в ночную резервную копию 🗓 since:2026-08-25 🟡](pending/katalog-uploads-ne-vkhodit-v-nochnuyu-rezervnuyu-kopiyu.md)
- [Файлы-сироты: удалять нечем, считать нечем 🗓 since:2026-08-25 🟡](pending/fayly-siroty-udalyat-nechem-schitat-nechem.md)
- [Рейтинг ярлыков начинает с нуля: посев из «Быстрого запуска» отклонён 🗓 since:2026-08-25 🟢](pending/reyting-yarlykov-nachinaet-s-nulya-posev-iz-bystrogo.md)
- [Папки Рабочего стола нельзя двигать: у них нет координат 🗓 since:2026-08-25 🟢](pending/papki-rabochego-stola-nelzya-dvigat-u-nikh-net-koordinat.md)
- [Тест-сторож этапа A оставил три класса непочиненного 🗓 since:2026-08-22](pending/test-storozh-etapa-a-ostavil-tri-klassa-nepochinennogo.md)
- [Каталог `uploads` не входит в ночную резервную копию 🗓 since:2026-08-20](pending/katalog-uploads-ne-vkhodit-v-nochnuyu-rezervnuyu-kopiyu-2.md)
- [Серверный конструктор отчётов не имеет ни одного экрана 🗓 since:2026-08-20](pending/servernyy-konstruktor-otchetov-ne-imeet-ni-odnogo-ekrana.md)
- [Трёхзначный код договора неоднозначен — 69 договоров на 36 кодов 🗓 since:2026-08-17](pending/trekhznachnyy-kod-dogovora-neodnoznachen-69-dogovorov.md)
- [Осиротевший ключ в `authorized_keys` прода — чей? 🗓 since:2026-08-17](pending/osirotevshiy-klyuch-v-authorized-keys-proda-chey.md)
- [Ещё 12 конфигов на проде забиты нулями — восстановить из пакетов 🗓 since:2026-08-17](pending/eshche-12-konfigov-na-prode-zabity-nulyami-vosstanovit.md)
- [У договоров не заполнен заказчик — привязка по короткому номеру неоднозначна 🗓 since:2026-08-13](pending/u-dogovorov-ne-zapolnen-zakazchik-privyazka-po.md)
- [Пустой дубль «BOM В-84» на проде 🗓 since:2026-07-30](pending/pustoy-dubl-bom-v-84-na-prode.md)
- [Референс-целостность при удалении — остаток данных 🗓 since:2026-07-24](pending/referens-tselostnost-pri-udalenii-ostatok-dannykh.md)
- [Де-дупликация `directory_parts ↔ erp_nomenclature` — хвосты после Ф2 🗓 since:2026-06-29](pending/de-duplikatsiya-directory-parts-erp-nomenclature.md)
- [Унификация оргмоделей (owner batch 2026-06-19, F) 🗓 since:2026-06-19](pending/unifikatsiya-orgmodeley-owner-batch-2026-06-19-f.md)
- [deadcode-сканер — месячная дельта (standing) 🗓 since:2026-06-16](pending/deadcode-skaner-mesyachnaya-delta-standing.md)
- [Ретенция журнала `ledger_tx_index` (831 МБ на 06.09) 🗓 since:2026-06-12](pending/retentsiya-zhurnala-ledger-tx-index-831-mb-na-06-09.md)
- [Серверный pg_trgm typeahead (поиск #035 Ф3) 🗓 since:2026-06-13](pending/servernyy-pg-trgm-typeahead-poisk-035-f3.md)
- [UUID-only склад — задепрайоритизирован (low ROI) 🗓 since:2026-05-27](pending/uuid-only-sklad-zadeprayoritizirovan-low-roi.md)
- [Движение запчастей — рефакторинг: план Ф1–Ф6 закрыт, хвосты по отзыву 🗓 since:2026-07-17 🟢](pending/dvizhenie-zapchastey-refaktoring-plan-f1-f6-zakryt.md)
- [Обкатка «Комплектования двигателя» операторами 🗓 since:2026-07-17 🟢](pending/obkatka-komplektovaniya-dvigatelya-operatorami.md)
- [Обкатка причин утиля 🗓 since:2026-07-17 🟢](pending/obkatka-prichin-utilya.md)
- [Обкатка отчёта «Двигатели и контракты» 🗓 since:2026-07-21 🟢](pending/obkatka-otcheta-dvigateli-i-kontrakty.md)
- [Планшетный режим клиента — Ф1+Ф2 НА ПРОДЕ (v2026.722.917); платформа сменилась на Android 🗓 since:2026-07-21 🔴](pending/planshetnyy-rezhim-klienta-f1-f2-na-prode-v2026-722-917.md)
- [Мелочи (small, по случаю)](pending/melochi-small-po-sluchayu.md)

---

## [🟡 Найдено аудитом бэклога 2026-07-22](pending/naydeno-auditom-bekloga-2026-07-22.md)

- [Дефекты в уже отгруженном](pending/defekty-v-uzhe-otgruzhennom.md)
- [Построено и ни разу не включено](pending/postroeno-i-ni-razu-ne-vklyucheno.md)
- [Хвосты, вынутые из `COMPLETED.md`](pending/khvosty-vynutye-iz-completed-md.md)
- [Гигиена инструментов](pending/gigiena-instrumentov.md)

---

## 🟢 Отложенные фазы / route /zavod

- [Наряды/двигатели — хвосты (Phases на проде) 🗓 since:2026-06-30](pending/naryady-dvigateli-khvosty-phases-na-prode.md)
- [Жизненный цикл двигателя — route /zavod 🗓 since:2026-06-30](pending/zhiznennyy-tsikl-dvigatelya-route-zavod.md)
- [Backfill легаси `variantGroup`-строк 🗓 since:2026-07-06](pending/backfill-legasi-variantgroup-strok.md)
- [Phase 3.8 — вариант B (offline-specs) — отложено 🗓 since:2026-06-18](pending/phase-3-8-variant-b-offline-specs-otlozheno.md)
- [Интерфейс «Резиновый» — опц. полировка 🗓 since:2026-07-09](pending/interfeys-rezinovyy-opts-polirovka.md)
- [Дефектовка → заявка: MVP-3 offline-очередь фото 🗓 since:2026-06-08](pending/defektovka-zayavka-mvp-3-offline-ochered-foto.md)
- [Прогноз — опц. хвост точности 🗓 since:2026-06-22](pending/prognoz-opts-khvost-tochnosti.md)
- [ЗАВОД-контур (route /zavod, не dev) 🗓 since:2026-06-17](pending/zavod-kontur-route-zavod-ne-dev.md)
- [Эскалация ИИваныча меняет состав tools — это стоит всего префикс-кэша 🗓 since:2026-08-30 🟡](pending/eskalatsiya-iivanycha-menyaet-sostav-tools-eto-stoit.md)
- [Джоб chat-learning пишет корпус, которого никто не читает 🗓 since:2026-08-30 🟢](pending/dzhob-chat-learning-pishet-korpus-kotorogo-nikto-ne.md)
- [Остатки на прод-боксе, осознанно не тронутые при обслуживании 30.08 🗓 since:2026-08-30 🟢](pending/ostatki-na-prod-bokse-osoznanno-ne-tronutye-pri.md)
- [⏳ Аларм «очередь застряла» шумит: окно анти-флуда живёт в памяти инстанса 🗓 since:2026-11-25](pending/alyarm-zastryavshej-ocheredi-flood-mezhdu-instansami.md)
- [⏳ Значения атрибутов: сторож поставлен — ждут бэкфилла и выкатки 🗓 since:2026-11-25](pending/znacheniya-atributov-ne-popadayut-v-zhurnal-sync.md)
- [⏳ Прод-бокс: I/O-сталл и OOM при нехватке памяти — PostgreSQL на секунды недоступна (промт КАРМАНА #915) 🗓 since:2026-12-03](pending/prod-box-io-stall-swap-915.md)
- [⏳ Хвосты нитки #915: два файла в работе другой полосы и соседняя находка по contract_id (промт КАРМАНА #915) 🗓 since:2026-12-03](pending/db-connectivity-followups-915.md)
