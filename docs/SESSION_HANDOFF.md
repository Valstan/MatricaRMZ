# Session Handoff

> Sticky-note для непрерывности: куда мы шли, что дальше. История — в `git log`, открыто — в [`docs/PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), сделано — в [`docs/COMPLETED.md`](COMPLETED.md). Только активные нитки и открытые шаги. **Потолок файла — 64 КБ, рабочий размер стикера — ≤16 КБ** (мандат brain 30.11.2026, D-265): всё, что не влезает, живёт в своём доме, здесь остаётся ссылка.

**Status:** ACTIVE
**Updated:** 2026-12-02 — нитка «потолки служебных файлов памяти по мандату brain» (полоса 1): потолки ×2, handoff сведён к стикеру, brain отвечен одной строкой. Предыдущая нитка **#687** закрыта по коду (PR #2286), ждёт выкатки.
**Branch:** полоса 1 — корень репо `D:\valstan\REPO\MatricaRMZ`, база `main` = `origin/main` (`13eee43f`), flow PR-only (ADR-0002). Ветка нитки: `chore/memory-ceilings-2026-12`.
**Last released version:** **v3.152.0 — выпущен 01.12.2026** (релизный PR **#2244**, squash `76866fc9`); прод отдаёт 3.152.0 на обоих инстансах.

## Текущая нитка

1. **Потолки памяти по мандату brain от 30.11 (D-265) — сделана по коду.** Решение владельца: «у нас в принципе пока безлимит по токенам». Сторож `docsMemoryLayout.guard.test.ts`: индекс грабель 50→**100 КБ**, индекс открытых пунктов 50→**100 КБ**, done-индекс 150→**300 КБ**; handoff получил два числа — жёсткий потолок **64 КБ** и рабочий стикер **≤16 КБ** (потолка не было: файл дорос до 297 КБ и читался на старте каждой сессии). Всё, что переживает две сессии, — в своём доме (планы, грабли, PENDING, письмо, `git log`); в handoff осталась ссылка. Ответ brain — [`mailbox/to-brain/2026-12-02-memory-file-ceilings-raised-ack.md`](../mailbox/to-brain/2026-12-02-memory-file-ceilings-raised-ack.md). Прод не трогали.
2. **Нитка #687 («Очередь отправки на сервер застряла», PC79) — закрыта по коду, ждёт выкатки.** Очередь не застревала: машина **сама** ушла в пересборку реплики, строки копились, пока push не идёт, и через 16 минут счётчик поднял ложную тревогу. Правка: метка пересборки на любом её пути + сторож `sync/rebuildMark.guard.test.ts` + `rebuildStartedAt` в снимке клиента + правило «застряла = просрочена ДО начала пересборки»; PR **#2286** слит (squash `d970244e`, CI 11/11). Разбор — [`plans/ochered-zastryla-pc79-klient-remont-687-2026-12.md`](plans/ochered-zastryla-pc79-klient-remont-687-2026-12.md); выкатка и приёмка — [`pending/ochered-zastryla-pc76-pc34-635.md`](pending/ochered-zastryla-pc76-pc34-635.md).

## Следующий шаг

1. **Выкатка и полевая приёмка слитых правок очереди** (шаг владельца): #687 (PR #2286), #677 (PR #2284), #675 (PR #2280), #637 (PR #2282), #635 (PR #2275), #633 (PR #2269), #631 (PR #2267). Серверная половина едет в ближайший выкат бэкенда (прод на 3.152.0 — там уже #631 и #633), клиентская — в ближайший релиз клиента. Приёмки — списком в [`docs/pending/`](pending/).
2. **Следующий промт КАРМАНА:** `node scripts/karman/prompts-section.mjs list` (раздел «Матрица РМЗ», свежие сверху). На 02.12.2026 13:20 МСК очередь была пуста ⇒ **проверять в последний момент** — уже дважды записывали «очередь пуста», а она успела наполниться: [`parts/PC79/karman.md`](machines/parts/PC79/karman.md).
3. **Четыре письма brain от 30.11 не прочитаны** (кроме мандата по потолкам): sync-conflict после правки клиента, дополнение про радиус конфликта, «полоса 3 — четыре обрыва и решение владельца», дополнение «обрывы продолжаются на новой полосе». Тема про sync_conflict — уже снята кодом (см. «Контекст»), остальные — за решением владельца.
4. **Авто-релиз по порогу (#512) — три шага владельца:** PAT в секреты репозитория (`AUTO_RELEASE_TOKEN`), однократная установка на боевом контуре ([`pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md`](pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md)), первый авто-релиз с подтверждением человека (релизный PR — черновик, его мерж и есть подтверждение). Ручной выпуск (`/reliz`) сохранён.

## Контекст

- **F-D01 (серверный гейт конфликта) — закрыт кодом:** правка в `main` с v3.150.0 (PR **#2176**, squash `ef061f03`): базовый seq клиента снимается **до** штампования журналом (`backend-api/src/services/sync/syncWriteService.ts:640`), сверка идёт по нему (`applyPushBatch.ts:638`). Прод на 3.152.0 ⇒ серверная половина нитки #274 в main; осталось полевое подтверждение.
- **Закрытые нитки — по домам:** планы — [`docs/plans/`](plans/) (последние: `ochered-zastryla-pc79-klient-remont-687-2026-12`, `karman-677-false-critical-server-events-2026-12`, `karman-675-false-alarm-and-llm-pool-2026-12`), строки — [`docs/COMPLETED.md`](COMPLETED.md), грабли — [`docs/gotchas/`](gotchas/), хвосты — [`docs/pending/`](pending/). История — `git log`.
- **Прод:** оба инстанса 3.152.0 (`/health`), миграций в релизе нет, сервер обновлений отдаёт 3.152.0. В этой нитке прод только читался. Диск бокса — 82 %, свободно 1.8 ГБ; на боксе остался старый APK `~/upload/MatricaRMZ-3.151.0.apk` (48,7 МБ) — удаление блокировалось политикой хоста.
- **Открытых PR нет** (и своих тоже). Стенды погашены: порты 3001–3004 и 9222–9225 свободны (проверено 02.12.2026).
- **Чужой stash не тронут:** `stash@{0}` — «On feat/update-restart-ready-pulse: karman150-wip» (чужая нитка #150) — не выбрасывать без хозяина.
- **Гейты перед мержем:** `corepack pnpm -r typecheck` → `corepack pnpm -F @matricarmz/electron-app typecheck:test` → `corepack pnpm -r lint` → `corepack pnpm -r test` → CI зелёный. Правки `docs/` — **до** гейтов: сторож форм памяти читает рабочее дерево, а не коммит.

## Что не сработало

- Политика хоста режет удаление на проде (`HOST_CAPABILITY_UNAVAILABLE`), запись вне рабочего дерева, `git checkout HEAD -- .`, `Stop-Process -Force`; заблокированная команда отменяет **всю цепочку** `;` — [`parts/PC79/gates.md`](machines/parts/PC79/gates.md).
- Git: ветка от старого `main` откатывает работу соседних полос; ребейз после чужих PR даёт конфликт в handoff; прерванный `cherry-pick` оставляет sequencer; `git branch -d` после squash-мержа не удаляет ветку; PR без проверок — из-за конфликта с `main` ([M234](gotchas/M234.md)); GitHub сам удаляет remote-ветку ([M237](gotchas/M237.md)) — [`parts/PC79/git.md`](machines/parts/PC79/git.md).
- КАРМАН: «живая очередь пуста» — проверять в последний момент — [`parts/PC79/karman.md`](machines/parts/PC79/karman.md).
- Замеры и моки: объём push'а по `ledger_tx_index.created_at` ([M254](gotchas/M254.md)); лимит тела express 100 КБ ([M255](gotchas/M255.md)); путь мока `'../database/db.js'` ([M253](gotchas/M253.md)); модуль не перехватывает свои внутренние вызовы ([M248](gotchas/M248.md)); mkdtemp-флак в `enginePhotoCollectService` ([M252](gotchas/M252.md)).
- Индексы памяти впритык — сначала сжимай формулировки ([M239](gotchas/M239.md)); скрипт правки индекса вставляет строку дважды ([M256](gotchas/M256.md)).
- Правки `docs/` — только до гейтов (сторож читает рабочее дерево) — [`parts/PC79/toolchain.md`](machines/parts/PC79/toolchain.md).
- Смоуки: холодный клиент краснеет; уходит раньше времени; селекторы берут первую панель в документе — [`parts/PC79/smokes.md`](machines/parts/PC79/smokes.md), [`cdp-drivers.md`](machines/parts/PC79/cdp-drivers.md).
- PowerShell 5.1 читает `.ps1` как ANSI ([M245](gotchas/M245.md)); NSIS с кириллицей — работает; ABI better-sqlite3 — своп нужен ([M241](gotchas/M241.md)).

## Открытые вопросы для пользователя

- **Бюджет строк клиентского push (#429) — три решения:** общий счётчик между двумя процессами бэкенда (нужна миграция) · обработка отказа 429 на клиенте · требовать ли известный `client_id` — [`pending/naidki-security-audita-2026-11-29.md`](pending/naidki-security-audita-2026-11-29.md) §F-D07.
- **Починка находок аудита** — порядок и три нитки предложены в PENDING; отдельно — **секреты в сборке** (F-F03/F-E01: токен «Кармана» и ключ DeepSeek едут в каждый публично раздаваемый инсталлятор).
- **F-B01:** фильтр pull-поверхностей режет конкретный код `password_hash` ⇒ без устойчивости к переименованию кода def'а выгода ограничена этим атрибутом; починка — гейт на `attribute-defs` **и** фильтр.
- **Дубли слоя интерфейса и общего домена:** `escapeHtml` (11 копий), разбор даты по полдню (5 файлов), `text()` (12 копий) — [`pending/dubli-obshchih-modulev-lestnicy-i-escapehtml.md`](pending/dubli-obshchih-modulev-lestnicy-i-escapehtml.md), [`pending/dubli-obshchego-doma-shared-pravila-dat.md`](pending/dubli-obshchego-doma-shared-pravila-dat.md).
- **Третий ключ на проде (es-vps): держать или снимать?** — [`pending/tretiy-klyuch-na-prode-es-vps.md`](pending/tretiy-klyuch-na-prode-es-vps.md).
- **Погашение старых остатков в утиле** (детали числятся в фонде, остаток лежит в локации «утиль») — решение владельца до кода.
- **Корзина промтов (#306):** ключ `PROMPTS_INGEST_SECRET` в комнате КАРМАНА (рестарт не нужен) + три развилки: перечень событий, замена ложной строки «Последний успешный синк: не было», потолок клиента в час — [`pending/korzina-promtov-kanal-i-pc76-otchet-306.md`](pending/korzina-promtov-kanal-i-pc76-otchet-306.md); правок кода не делали — снятие функции решает владелец.
- **Корзина промтов (#267):** секрет канала, ложные тревоги от бэкапа, `clientId` в 11 из 13 мест — [`pending/korzina-promtov-dyry-i-gotovnost-267.md`](pending/korzina-promtov-dyry-i-gotovnost-267.md).
- **Сканер:** развилки закрыты (28.11), правки внесены (30.11) — остались полевые приёмки глазами владельца — [`pending/skaner-otkrytye-resheniya.md`](pending/skaner-otkrytye-resheniya.md).
- **Печатные формы (#271) — три развилки:** «в одну строку» — запрет переноса в строке (сделано так) или в шапке документа; единый редактор структуры форм; масштаб драйвера принтера («100 %») — [`pending/pechat-tipografiya-roli-priemka.md`](pending/pechat-tipografiya-roli-priemka.md).
- **Планшетный слой (PR #2186) — четыре решения:** «страховка» мёртвых экспортов шим; раздвоение «добавить колонку»; потеря сигнала отмены в `netFetch`; «байты → hex» в общем `shared/src/` — [`pending/planshetnyy-sloy-dubli-i-mertvyi-kod.md`](pending/planshetnyy-sloy-dubli-i-mertvyi-kod.md).
- **Полевая приёмка #494** (создание позиции номенклатуры): снять лог клиента на проблемной машине и подтвердить глазами оператора — без доступа к машине пункт не закрыть — [`pending/proekty-zabirayut-svoi-promty-iz-karmana-d-190.md`](pending/proekty-zabirayut-svoi-promty-iz-karmana-d-190.md).
- **Парк:** наполнение видами (61 заказчик) — работа оператора после выкатки; уход парка на 3.151.0 — подтвердить на живой машине.

## Не забыть (low-priority)

- **Handoff теперь стикер:** ≤16 КБ рабочий размер, 64 КБ — жёсткий потолок (сторож `docsMemoryLayout.guard.test.ts`). Детали — в планах, [`docs/COMPLETED.md`](COMPLETED.md), [`docs/gotchas/`](gotchas/), [`docs/PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md); **дедлайн-календарь живёт только в PENDING** — даты в handoff не переносим.
- Чистка `~/upload` на боксе: старые инсталляторы 3.138.0/3.139.0 и APK 139 (~323 МБ) лежат в staging; гейт режет удаление, для выката не мешает. **Но на боксе свободно всего 1.8 ГБ (82 %)** — место стоит взять при следующей выкатке.
- Мандат brain **D-096**: второй аудит сделан и закрыт (письмо — [`mailbox/to-brain/2026-11-29-*`](../mailbox/to-brain/)); первый аудит (июнь) — план [`docs/plans/security-hardening-2026-06.md`](plans/security-hardening-2026-06.md), там же открытый хвост **H1** (table-level read-authz pull-пути — требует решения владельца).
