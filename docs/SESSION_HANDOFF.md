# Session Handoff

> Sticky-note для непрерывности: куда мы шли, что дальше. История — `git log`, открыто — [`docs/PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), сделано — [`docs/COMPLETED.md`](COMPLETED.md). Только активные нитки и открытые шаги. **Потолок файла — 64 КБ, рабочий размер стикера — ≤16 КБ** (мандат brain 30.11.2026, D-265): всё, что не влезает, живёт в своём доме, здесь остаётся ссылка.

**Status:** ACTIVE
**Updated:** 2026-12-03 — нитка «Отказ ИИ-звена ≠ “критичная ошибка сервера”» (промт КАРМАНА #937, полоса 1) **закрыта по коду**, PR открыт; промт ждёт архива КАРМАН после мержа.
**Branch:** нитки #937: ветка `fix/llm-failover-notice-critical-937`, worktree `.claude/worktrees/937-937` (база — свежий `origin/main` `3950ba70`). Корень репо `D:\valstan\REPO\MatricaRMZ` занят чужой ниткой (#876, незакоммиченные правки) — **не трогать**; в корне не коммитить и не переключать ветку (правило профиля машины: свою ветку вести в своём worktree).
**Last released version:** **v3.152.0 — выпущен 01.12.2026** (релизный PR **#2244**, squash `76866fc9`); прод отдаёт 3.152.0 на обоих инстансах.

## Текущая нитка

1. **Промт КАРМАНА #937 — отказ ИИ-звена ушёл на платного страхователя (полоса 1): закрыт по коду.** Событие `server.general.error` от 03.12.2026 06:00 — ложная тревога: пул бесплатных аккаунтов Кармана пуст, запрос обслужил платный страхователь (fail-open, D-243). Причина: правка #675 (PR **#2280**, squash `b2e3cf5f`, 02.12 13:12) на прод **не выкачена** — сервер отвечает старой сборкой (в метаданных события нет поля `reason`). По коду: уведомление об отказе звена **помечено** (`llmFailover: minimax-worker`), лента тревог узнаёт его по метке и не поднимает инцидент даже на уровне `error` (проверка перенесена **перед** флагом `critical`); отказ страхователя остаётся настоящей бедой. План — [`plans/karman-937-llm-failover-false-critical-2026-12.md`](plans/karman-937-llm-failover-false-critical-2026-12.md); хвост — [`pending/llm-failover-false-critical-937.md`](pending/llm-failover-false-critical-937.md).
2. **Промт КАРМАНА #877 — карточка контракта: одна кнопка добавления позиции и приход по договору (полоса 1): слит** (PR **#2295**, документы — #2296, #2297), промт ждёт архива КАРМАН. Хвосты — [`pending/contract-position-receipt-877.md`](pending/contract-position-receipt-877.md); план — [`plans/contract-position-receipt-877-2026-12.md`](plans/contract-position-receipt-877-2026-12.md).
3. **Промт КАРМАНА #883 — провалы синхронизации (полоса 1): закрыт по коду и слит** (PR **#2292**), промт в архиве КАРМАН. Разбор — [`plans/sync-failures-883-2026-12/README.md`](plans/sync-failures-883-2026-12/README.md); за владельцем — [`pending/sync-failures-883-prod-followups.md`](pending/sync-failures-883-prod-followups.md).
4. **Нитка #687 («Очередь отправки на сервер застряла», PC79) — закрыта по коду, ждёт выкатки.** Правка: метка пересборки + сторож `sync/rebuildMark.guard.test.ts`; PR **#2286** слит. Разбор — [`plans/ochered-zastryla-pc79-klient-remont-687-2026-12.md`](plans/ochered-zastryla-pc79-klient-remont-687-2026-12.md); приёмка — [`pending/ochered-zastryla-pc76-pc34-635.md`](pending/ochered-zastryla-pc76-pc34-635.md).

## Следующий шаг

1. **Выкатка бэкенда на прод (шаг владельца) — в неё входят #675 (#2280), #677 (#2284) и #937.** Пока прод отвечает старой сборкой, отказ пула ИИ приходит в ленту владельца как «критичная ошибка сервера» и уходит в корзину промтов КАРМАНА. Проверка после выкатки (2 минуты, read-only): вместо `server.general.error` со строкой «воркер MiniMax не ответил» — одно сводное `server.ai.karman_failover` (`warn`) на окно.
2. **Провалы синхронизации (промт КАРМАНА #883) — три шага владельца:** (1) выкатка `main` на прод (на проде v3.152.0 без имени причины отказа — из-за этого строки висят в `pending`); (2) перештамповка 2739 строк `attribute_values` без номера журнала (`sync:restamp -- --tables=attribute_values --all`, запись в прод — гейт #025); (3) выборочная сверка на трёх машинах парка после выкатки. Подробно — [`pending/sync-failures-883-prod-followups.md`](pending/sync-failures-883-prod-followups.md).
3. **Очередь выката слитых правок** (шаг владельца): #687 (#2286), #677 (#2284), #675 (#2280), #637 (#2282), #635 (#2275), #633 (#2269), #631 (#2267). Серверная половина — в ближайший выкат бэкенда, клиентская — в релиз клиента. Приёмки — в [`docs/pending/`](pending/).
4. **Следующий промт КАРМАНА:** `node scripts/karman/prompts-section.mjs list` (раздел «Матрица РМЗ», свежие сверху). **Проверять в последний момент** — уже дважды записывали «очередь пуста», а она успела наполниться: [`parts/PC79/karman.md`](machines/parts/PC79/karman.md).
5. **Полевая приёмка переустановки (шаг владельца, после выкатки клиента):** сброшены старые галочки оператора, программа перезапущена, окно менеджера открылось с дефолтными галочками — п. 5 в [`docs/pending/valentinki-polevaya-priemka.md`](pending/valentinki-polevaya-priemka.md).
6. **Выпуск релиза «Компик» 1.7.2 с новыми дефолтами и переключение на живой машине** (шаг владельца): публикация меняет внешний мир ⇒ по конституции «Компик» нужно подтверждение.
7. **Авто-релиз по порогу (#512) — три шага владельца:** PAT в секреты репозитория (`AUTO_RELEASE_TOKEN`), однократная установка на боевом контуре ([`pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md`](pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md)), первый авто-релиз с подтверждением человека (релизный PR — черновик, его мерж и есть подтверждение). Ручной выпуск (`/reliz`) сохранён.

## Контекст

- **Прод:** оба инстанса 3.152.0 (`/health`), миграций в релизе нет, сервер обновлений отдаёт 3.152.0. В нитках #877/#883/#937 прод только читался. Диск бокса — 82 %, свободно 1.8 ГБ; на боксе остался старый APK `~/upload/MatricaRMZ-3.151.0.apk` (48,7 МБ) — удаление блокировалось политикой хоста.
- **Наполнение пула Кармана** — сторона Кармана, не наш контур (письмо Мозгу 23.11): пункт открыт — [`pending/minimax-worker-ekspluataciya-na-prode.md`](pending/minimax-worker-ekspluataciya-na-prode.md). Пока пул пуст, ИИваныч отвечает платным страхователем (DeepSeek) — это штатный fail-open (D-243), а не поломка.
- **Чужой stash не тронут:** `stash@{0}` — «On feat/update-restart-ready-pulse: karman150-wip» (чужая нитка #150) — не выбрасывать без хозяина.
- **Соседняя полоса:** PR **#2291** (handoff нитки #881) открыт и стоит на старой базе — границы пересеклись по общему `SESSION_HANDOFF.md`. Правило репо: чей PR с handoff слит первым, второй ждёт мержа и переносит факты на свежий `main` (здесь — после мержа #2298).
- **Гейты перед мержем:** `corepack pnpm -r typecheck` → `corepack pnpm -F @matricarmz/electron-app typecheck:test` → `corepack pnpm -r lint` → `corepack pnpm -r test` → CI зелёный. Правки `docs/` — **до** гейтов: сторож форм памяти читает рабочее дерево, а не коммит.
- **Свежий worktree на этой машине:** `corepack pnpm install --ignore-scripts` (~35 с) → `corepack pnpm -F @matricarmz/shared build` **и** `-F @matricarmz/ledger build` (без них typecheck красный на «Cannot find module»); нативные бинари и `electron/dist` копируются из основного репо — рецепт в [`parts/PC79/toolchain.md`](machines/parts/PC79/toolchain.md).

## Что не сработало

- Политика хоста режет удаление на проде, запись вне рабочего дерева, `git checkout HEAD -- .`, `Stop-Process -Force`; заблокированная команда отменяет **всю цепочку** `;` — [`parts/PC79/gates.md`](machines/parts/PC79/gates.md).
- Git: ветка от старого `main` откатывает работу соседних полос; ребейз после чужих PR даёт конфликт в handoff; прерванный `cherry-pick` оставляет sequencer; PR без проверок — из-за конфликта с `main` ([M234](gotchas/M234.md)); GitHub сам удаляет remote-ветку ([M237](gotchas/M237.md)) — [`parts/PC79/git.md`](machines/parts/PC79/git.md).
- КАРМАН: «живая очередь пуста» — проверять в последний момент — [`parts/PC79/karman.md`](machines/parts/PC79/karman.md).
- Замеры, моки, индексы памяти: [M254](gotchas/M254.md), [M255](gotchas/M255.md), [M253](gotchas/M253.md), [M248](gotchas/M248.md), [M252](gotchas/M252.md), [M239](gotchas/M239.md), [M256](gotchas/M256.md), [M245](gotchas/M245.md), [M241](gotchas/M241.md).
- Правки `docs/` — только до гейтов (сторож читает рабочее дерево) — [`parts/PC79/toolchain.md`](machines/parts/PC79/toolchain.md).
- Смоуки: холодный клиент краснеет; уходит раньше времени; селекторы берут первую панель — [`parts/PC79/smokes.md`](machines/parts/PC79/smokes.md), [`cdp-drivers.md`](machines/parts/PC79/cdp-drivers.md).

## Открытые вопросы для пользователя

- **Бюджет строк клиентского push (#429) — три решения** (счётчик · отказ 429 · известный `client_id`) — [`pending/naidki-security-audita-2026-11-29.md`](pending/naidki-security-audita-2026-11-29.md) §F-D07.
- **Починка находок аудита** — порядок и три нитки предложены в PENDING; отдельно — секреты в сборке (F-F03/F-E01).
- **F-B01:** фильтр pull-поверхностей режет код password_hash — гейт на attribute-defs и фильтр.
- **Дубли слоя интерфейса и общего домена:** `escapeHtml` (11 копий), разбор даты по полдню (5 файлов), `text()` (12 копий) — [`escapeHtml`](pending/dubli-obshchih-modulev-lestnicy-i-escapehtml.md), [`даты`](pending/dubli-obshchego-doma-shared-pravila-dat.md).
- **Третий ключ на проде (es-vps): держать или снимать?** — [`pending/tretiy-klyuch-na-prode-es-vps.md`](pending/tretiy-klyuch-na-prode-es-vps.md).
- **Погашение старых остатков в утиле** — решение владельца до кода.
- **Корзина промтов (#306):** ключ `PROMPTS_INGEST_SECRET` + три развилки — [`pending/korzina-promtov-kanal-i-pc76-otchet-306.md`](pending/korzina-promtov-kanal-i-pc76-otchet-306.md); правок кода не делали.
- **Корзина промтов (#267):** секрет канала, ложные тревоги от бэкапа, `clientId` в 11 из 13 мест — [`pending/korzina-promtov-dyry-i-gotovnost-267.md`](pending/korzina-promtov-dyry-i-gotovnost-267.md).
- **Сканер:** развилки закрыты (28.11), правки внесены (30.11) — остались полевые приёмки глазами владельца — [`pending/skaner-otkrytye-resheniya.md`](pending/skaner-otkrytye-resheniya.md).
- **Печатные формы (#271) — три развилки** (перенос в строке или шапке · единый редактор структуры форм · масштаб драйвера) — [`pending/pechat-tipografiya-roli-priemka.md`](pending/pechat-tipografiya-roli-priemka.md).
- **Планшетный слой (PR #2186) — четыре решения** (страховка мёртвых экспортов шим · раздвоение «добавить столбец» · «следить за свободным местом» · «байты → hex») — [`pending/planshetnyy-sloy-dubli-i-mertvyi-kod.md`](pending/planshetnyy-sloy-dubli-i-mertvyi-kod.md).
- **Полевая приёмка #494** (позиция номенклатуры): снять лог клиента на проблемной машине и подтвердить глазами оператора — [`pending/proekty-zabirayut-svoi-promty-iz-karmana-d-190.md`](pending/proekty-zabirayut-svoi-promty-iz-karmana-d-190.md).
- **Парк:** наполнение видами (61 заказчик) — работа оператора после выкатки; уход парка на 3.151.0 — подтвердить на живой машине.

## Не забыть (low-priority)

- Handoff теперь стикер: ≤16 КБ рабочий размер, 64 КБ — жёсткий потолок (сторож `docsMemoryLayout.guard.test.ts`). **Дедлайн-календарь живёт только в PENDING.**
- Чистка `~/upload` на боксе: старые инсталляторы и APK 139 (~323 МБ) в staging; гейт режет удаление. **На боксе свободно 1.8 ГБ (82 %)** — место взять при следующей выкатке.
- Мандат brain **D-096**: второй аудит сделан и закрыт; первый (июнь) — [`docs/plans/security-hardening-2026-06.md`](plans/security-hardening-2026-06.md), там же хвост **H1** (table-level read-authz pull-пути — решение владельца).
