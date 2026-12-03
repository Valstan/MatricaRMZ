# Session Handoff

> Sticky-note для непрерывности: куда мы шли, что дальше. История — `git log`, открыто — [`docs/PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), сделано — [`docs/COMPLETED.md`](COMPLETED.md). Только активные нитки и открытые шаги. **Потолок файла — 64 КБ, рабочий размер стикера — ≤16 КБ** (мандат brain 30.11.2026, D-265): всё, что не влезает, живёт в своём доме, здесь остаётся ссылка.

**Status:** ACTIVE
**Updated:** 2026-12-03 (MiniMax Code M3.1 Flash, PC79) — **нитка: «Веб-админ как полноценный клиент»**. Совет проведён (4 советника), вердикт принят, план написан; **этап 0 слит** (PR #2306: гейт «интерфейс веб-админа общий»), **этап 1 в мерже** (PR #2310: спайк веб-оболочки — общий рендерер едет в браузер и доходит до экрана входа). Развилки — [`pending/web-admin-parity-resheniya-vladeltsa.md`](pending/web-admin-parity-resheniya-vladeltsa.md).
**Branch:** веб-паритет — `feat/web-admin-shell-spike`, worktree `.claude/worktrees/web-admin-parity` (база — свежий `origin/main` после #2308). Корень репо занят чужой ниткой (#876/#877) — **не трогать**.
**Last released version:** **v3.155.0 — выпущен 03.12.2026** (релизный PR **#2308**, `release/v3.155.0`; заставка приветствия: логотип завода летает, зима по-настоящему); прод отдаёт 3.155.0 на обоих инстансах.

## Текущая нитка
1. **Промт КАРМАНА #1015 — чат: колокольчик не гаснет, переход к последнему, архив переписки (полоса 1): закрыт по коду** (PR #2309). Причина: счётчик считал всякое чужое сообщение без отметки, а отметка ставилась только у 200 сообщений **открытой** беседы — хвост переписки и беседы, куда не заходили, оставались непрочитанными навсегда. Теперь правило «прочитано» одно и в общем домене, отметка идёт по беседе целиком и не теряется, архив — отсечка 90 дней. Разбор — [plans/chat-unread-archive-1015-2026-12.md](plans/chat-unread-archive-1015-2026-12.md), приёмка — [pending/chat-unread-archive-1015.md](pending/chat-unread-archive-1015.md).

1. **Промт КАРМАНА #949 — плановый останов сервера ушёл владельцу как «критичная ошибка сервера» (полоса 1): закрыт по коду и слит** (PR **#2301** + **#2302**), промт в архиве КАРМАН. Правило «это не инцидент» — **одно** на запись в журнал и на доставку (корзина промтов, каналы тревоги Telegram/МАКС). Разбор — [`plans/karman-949-planned-shutdown-false-critical-2026-12.md`](plans/karman-949-planned-shutdown-false-critical-2026-12.md); хвост (выкатка + приёмка) — [`pending/planned-shutdown-not-critical-949.md`](pending/planned-shutdown-not-critical-949.md).
2. **Закрытые нитки полосы — по домам:** #877 (карточка контракта, PR #2295 — [`pending/contract-position-receipt-877.md`](pending/contract-position-receipt-877.md)), #883 (провалы синхронизации, PR #2292 — [`pending/sync-failures-883-prod-followups.md`](pending/sync-failures-883-prod-followups.md)), #687 (очередь отправки, PR #2286 — [`pending/ochered-zastryla-pc76-pc34-635.md`](pending/ochered-zastryla-pc76-pc34-635.md)).
3. **Веб-админ как полноценный клиент (задание владельца 03.12): открыта, этапы 0–1 в работе.** Совет решил: веб — **третья оболочка над общим рендерером** (`electron-app/src/renderer`, прецедент — планшет), 0 новых строк UI; читаем сервер (`/ledger/state/query`), пишем **только ledger-дверью** (`POST /ledger/tx/submit`), офлайн в вебе не делаем; карта прав одна. План — [`plans/web-admin-parity-2026-12.md`](plans/web-admin-parity-2026-12.md), совет — [`council/2026-12-03-web-admin-parity/`](council/2026-12-03-web-admin-parity/). **Ждёт решений владельца** (кому веб, офлайн, объём, печать, read-модель списка двигателей).

## Следующий шаг
1. **Полевая приёмка чата (шаг владельца, после выкатки клиента, промт #1015):** прочитал беседы → колокольчик погас, музыка замолчала; переход — сразу последнее сообщение; якорь «↓» и подсказка работают; «Поиск» и «Архив» открываются. Чек-лист — [pending/chat-unread-archive-1015.md](pending/chat-unread-archive-1015.md).

1. **Выкатка бэкенда на прод (шаг владельца) — в неё входят #675 (#2280), #677 (#2284), #937 (#2298) и #949 (#2301).** Прод отвечает `3.153.0` — правок доставки в ней нет. Проверка после выкатки (read-only): в «Критических событиях» не должно появляться `server.general.error` ни от планового рестарта, ни от отказа звена ИИ; вместо отказа звена — одно сводное `server.ai.karman_failover` (`warn`) на окно.
2. **Провалы синхронизации (промт КАРМАНА #883) — три шага владельца:** выкатка `main` на прод (на проде v3.152.0 без имени причины отказа) → рештамповка 2739 строк `attribute_values` без номера журнала (`sync:restamp -- --tables=attribute_values --all`, запись в прод — гейт #025) → выборочная сверка на трёх машинах парка. Подробно — [`pending/sync-failures-883-prod-followups.md`](pending/sync-failures-883-prod-followups.md).
3. **Очередь выката слитых правок** (шаг владельца): #687 (#2286), #677 (#2284), #675 (#2280), #637 (#2282), #635 (#2275), #633 (#2269), #631 (#2267). Серверная половина — в ближайший выкат бэкенда, клиентская — в релиз клиента. Приёмки — в [`docs/pending/`](pending/).
4. **Следующий промт КАРМАНА:** `node scripts/karman/prompts-section.mjs list` (раздел «Матрица РМЗ», свежие сверху). На 03.12.2026 08:55 МСК живая очередь — 3 задания: **#915**, **#879** (критические события сервера), **#876** (производственная программа). **Проверять в последний момент** — уже дважды записывали «очередь пуста», а она успела наполниться: [`parts/PC79/karman.md`](machines/parts/PC79/karman.md).
5. **Полевая приёмка переустановки (шаг владельца):** дефолтные галочки после переустановки — п. 5 в [pending/valentinki-polevaya-priemka.md](pending/valentinki-polevaya-priemka.md).
6. **Выпуск релиза «Компик» 1.7.2 с новыми дефолтами и переключение на живой машине** (шаг владельца): публикация меняет внешний мир ⇒ по конституции «Компик» нужно подтверждение.
7. **Авто-релиз по порогу (#512) — три шага владельца:** PAT в секреты репозитория (`AUTO_RELEASE_TOKEN`) → однократная установка на боевом контуре ([`pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md`](pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md)) → первый авто-релиз с подтверждением человека (релизный PR — черновик, его мерж и есть подтверждение). Ручной выпуск (`/reliz`) сохранён.

## Контекст

- **Прод:** оба инстанса 3.153.0 (/health); в нитках #877/#883/#937/#949/#1015 прод только читался.
- **Пул Кармана** — сторона Кармана (письмо Мозгу 23.11): [`pending/minimax-worker-ekspluataciya-na-prode.md`](pending/minimax-worker-ekspluataciya-na-prode.md). Пока пуст — ИИваныч отвечает платным страхователем (DeepSeek), это штатный fail-open (D-243).
- **Чужой stash не тронут:** `stash@{0}` (чужая нитка #150) — не выбрасывать без хозяина.
- **Соседние полосы (не мои):** PR #2291 (handoff #881) и #2303 (черновики принадлежат машине).
- **Чужое в корне репо (не коммитить, не переключать ветку):** незакоммиченные правки ниток #876 и #877 — в git status корня.
- **`docs/CODEBASE_MAP.md`:** нитка #949 не правила; правит нитка веб-паритета (строка про веб-оболочку).
- **Письмо в brain:** шов «запись ↔ доставка» как переносимый паттерн ложных тревог — [`../mailbox/to-brain/2026-12-03-false-alert-filter-must-sit-on-write-and-delivery.md`](../mailbox/to-brain/2026-12-03-false-alert-filter-must-sit-on-write-and-delivery.md).
- **Гейты перед мержем:** `corepack pnpm -r typecheck` → `corepack pnpm -F @matricarmz/electron-app typecheck:test` → `corepack pnpm -r lint` → `corepack pnpm -r test` → CI зелёный. Правки `docs/` — **до** гейтов: сторож форм памяти читает рабочее дерево, а не коммит.
- **Свежий worktree на этой машине:** `corepack pnpm install --ignore-scripts` → сборка `shared` **и** `ledger` — рецепт в [`parts/PC79/toolchain.md`](machines/parts/PC79/toolchain.md).

## Что не сработало

- Политика хоста режет удаление на проде, запись вне рабочего дерева, Stop-Process -Force; заблокированная команда отменяет **всю цепочку** ; — [parts/PC79/gates.md](machines/parts/PC79/gates.md).
- Git: ветка от старого main откатывает работу соседних полос; ребейз после чужих PR даёт конфликт в handoff; прерванный cherry-pick оставляет sequencer ([M234](gotchas/M234.md)); GitHub сам удаляет remote-ветку ([M237](gotchas/M237.md)) — [parts/PC79/git.md](machines/parts/PC79/git.md).
- КАРМАН: «живая очередь пуста» — проверять в последний момент — [`parts/PC79/karman.md`](machines/parts/PC79/karman.md).
- Замеры, моки, индексы памяти: [M254](gotchas/M254.md), [M255](gotchas/M255.md), [M253](gotchas/M253.md), [M239](gotchas/M239.md), [M245](gotchas/M245.md) и ещё — индекс [`docs/GOTCHAS.md`](GOTCHAS.md).
- Правки `docs/` — только до гейтов (сторож читает рабочее дерево) — [`parts/PC79/toolchain.md`](machines/parts/PC79/toolchain.md).
- Уборка нитки: git worktree remove оставляет оболочки node_modules-junction’ов; git branch -d отказывает на squash-слитых ветках ([M232](gotchas/M232.md)) — -D после сверки с origin/main.
- Смоуки: холодный клиент краснеет; уходит раньше времени; селекторы берут первую панель — [`parts/PC79/smokes.md`](machines/parts/PC79/smokes.md), [`cdp-drivers.md`](machines/parts/PC79/cdp-drivers.md).

## Открытые вопросы для пользователя

- **Бюджет строк клиентского push (#429) — три решения** (счётчик · отказ 429 · известный `client_id`) — [`pending/naidki-security-audita-2026-11-29.md`](pending/naidki-security-audita-2026-11-29.md) §F-D07.
- **Починка находок аудита** — порядок и три нитки предложены в PENDING; отдельно — секреты в сборке (F-F03/F-E01).
- **F-B01:** фильтр pull-поверхностей режет код password_hash — гейт на attribute-defs и фильтр.
- **Дубли слоя интерфейса и общего домена** — [escapeHtml](pending/dubli-obshchih-modulev-lestnicy-i-escapehtml.md), [даты](pending/dubli-obshchego-doma-shared-pravila-dat.md).
- **Третий ключ на проде (es-vps): держать или снимать?** — [`pending/tretiy-klyuch-na-prode-es-vps.md`](pending/tretiy-klyuch-na-prode-es-vps.md).
- **Погашение старых остатков в утиле** — решение владельца до кода.
- **Корзина промтов (#306):** ключ PROMPTS_INGEST_SECRET + три развилки — [pending/korzina-promtov-kanal-i-pc76-otчет-306.md](pending/korzina-promtov-kanal-i-pc76-otчет-306.md); правок кода не делали.
- **Корзина промтов (#267):** секрет канала, ложные тревоги от бэкапа, clientId в 11 из 13 мест — [pending/korzina-promtov-dyry-i-gotovnost-267.md](pending/korzina-promtov-dyry-i-gotovnost-267.md).
- **Сканер:** развилки закрыты (28.11), правки внесены (30.11) — остались полевые приёмки глазами владельца — [`pending/skaner-otkrytye-resheniya.md`](pending/skaner-otkrytye-resheniya.md).
- **Печатные формы (#271) — три развилки** — [pending/pechat-tipografiya-roli-priemka.md](pending/pechat-tipografiya-roli-priemka.md).
- **Планшетный слой (PR #2186) — четыре решения** — [pending/planshetnyy-sloy-dubli-i-mertvyi-kod.md](pending/planshetnyy-sloy-dubli-i-mertvyi-kod.md).
- **Полевая приёмка #494** (позиция номенклатуры) — [pending/proekty-zabirayut-svoi-promty-iz-karmana-d-190.md](pending/proekty-zabirayut-svoi-promty-iz-karmana-d-190.md).
- **Парк:** наполнение видами (61 заказчик) — работа оператора после выкатки; уход парка на 3.151.0 — подтвердить на живой машине.

## Не забыть (low-priority)

- Чистка `~/upload` на боксе: старые инсталляторы и APK 139 (~323 МБ) в staging; гейт режет удаление. **На боксе свободно 1.8 ГБ (82 %)** — место взять при следующей выкатке.
- Мандат brain **D-096**: второй аудит сделан и закрыт; первый (июнь) — [`docs/plans/security-hardening-2026-06.md`](plans/security-hardening-2026-06.md), там же хвост **H1** (table-level read-authz pull-пути — решение владельца).
