# Session Handoff

> Sticky-note для непрерывности: куда мы шли, что дальше. История — `git log`, открыто — [`docs/PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), сделано — [`docs/COMPLETED.md`](COMPLETED.md). Только активные нитки и открытые шаги. **Потолок файла — 64 КБ, рабочий размер стикера — ≤16 КБ** (мандат brain 30.11.2026, D-265): всё, что не влезает, живёт в своём доме, здесь остаётся ссылка.

**Status:** ACTIVE
**Updated:** 2026-12-03 (MiniMax Code M3.1 Flash, PC79) — **нитка: «Веб-админ как полноценный клиент»**. **Решения владельца приняты** (полный паритет 84 страниц, офлайн обязателен, печать — диалог печати браузера, серверная read-модель списка двигателей не строится); план переписан под них, этапы 0–1 слиты (#2306 гейт, #2310 спайк). Развилка закрыта.
**Вторая нитка (моя полоса):** промт КАРМАНА **#1033** — «очередь отправки застряла» (PC76, 03.12): машина была **на связи**, «offline» — устаревшая причина, круг «pending → отвергнута → pending» закрыт кодом. **Закрыт и слит** (PR #2323), промт **в архиве КАРМАН**, план — [`plans/karman-1033-stuck-pending-pc76-2026-12.md`](plans/karman-1033-stuck-pending-pc76-2026-12.md). Нитка #915 закрыта (PR #2318); worktree `.claude/worktrees/915-dbconn` остался — удаление требует подтверждения хоста.
**Branch:** веб-паритет — `feat/web-admin-stage2-adapter` (замер драйвера слит: PR #2320), worktree `.claude/worktrees/web-admin-parity` (база — свежий `origin/main`). Корень репо занят чужой ниткой (#876/#877) — **не трогать**.
**Last released version:** **v3.156.0 — выпущен 03.12.2026** (релизный PR `release/v3.156.0`; черновики не висят, приход по договору сохраняется); прод отдаёт 3.156.0.

## Текущая нитка

1. **#915 (обрыв связи с PostgreSQL): одна авария — одно событие.** Закрыт и слит (PR #2318); план — [`plans/karman-915-db-connectivity-events-2026-12.md`](plans/karman-915-db-connectivity-events-2026-12.md). Одно событие `server.db.connection_lost` на окно ([M257](gotchas/M257.md)).
2. **Хвосты #915:** прод-бокс (swap/память/диск) — [`pending/prod-box-io-stall-swap-915.md`](pending/prod-box-io-stall-swap-915.md); чужие файлы и колонка `contract_id` — [`pending/db-connectivity-followups-915.md`](pending/db-connectivity-followups-915.md).
3. **Веб-админ как полноценный клиент (задание владельца 03.12): открыта, этапы 0–1 слиты, решения владельца приняты.** Веб — **третья оболочка над общим рендерером**, запись — **только ledger-дверью**. Офлайн обязателен ⇒ транспорт = своя реплика + свой синк, **движок десктопа переиспользуется**. План — [`plans/web-admin-parity-2026-12.md`](plans/web-admin-parity-2026-12.md), совет — [`council/2026-12-03-web-admin-parity/`](council/2026-12-03-web-admin-parity/).
4. **Закрытые нитки полосы — по домам:** #877 (PR #2295), #883 (PR #2292), #687 (PR #2286), #1015 (PR #2309, архив КАРМАН), #949 (PR #2301), #915 (PR #2318, архив КАРМАН), #1033 (PR #2323, архив КАРМАН) — файлы пунктов в [`docs/pending/`](pending/).
5. **#1033 (очередь отправки застряла):** правки — клиент помнит разобранные строки **в базе** и самолечение их не воскрешает; одна плохая строка **не роняет весь батч** (отказ поимённо, `invalid_row`); отчёт называет настоящую причину. План — [`plans/karman-1033-stuck-pending-pc76-2026-12.md`](plans/karman-1033-stuck-pending-pc76-2026-12.md), развилка LWW — [`pending/stuck-pending-lww-two-machines-1033.md`](pending/stuck-pending-lww-two-machines-1033.md).

## Следующий шаг

1. **Веб-паритет: этап 2 — браузерная реплика и шимы.** Совет спроектировал этап: веб подключает **те же настоящие `ipc/register/*`** через in-process шину, граница пакетов — новый `@matricarmz/client-core`, движок синка дублируется на 0 строк — [`совет`](council/2026-12-03-web-admin-stage2-replica/). **E2E-факт прочитан: 0 E2E-строк из 1 918 311 ⇒ веб полноценный писатель.** **Замер драйвера сделан** (стенд `bench/web-driver/`; #2320): выбор — **sqlite-wasm + OPFS с `journal_mode=MEMORY`** (`sql.js`/`jeep` пишут весь файл реплики — 205 МБ — на каждое сохранение). Дальше: код этапа 2.

2. **Выкатка бэкенда на прод (шаг владельца) — в неё входят #675 (#2280), #677 (#2284), #937 (#2298), #949 (#2301) и #915 (PR #2318).** Прод отвечает `3.156.0` — правок доставки в ней нет. Проверка после выкатки (read-only): в «Критических событиях» не должно быть `server.general.error` ни от планового рестарта, ни от отказа звена ИИ, ни от обрыва БД — вместо них сводные события.
3. **Прод-бокс: решение владельца по swap/памяти/диску** — без swap ядро убивает процессы node, а с ними фоновые воркеры и PostgreSQL ([`pending/prod-box-io-stall-swap-915.md`](pending/prod-box-io-stall-swap-915.md)).
4. **#883 (провалы синхронизации): выкатка ✓ и рештамповка 2743 строк без номера журнала ✓ (03.12).** Осталась сверка на трёх машинах парка; конфликты двух машин (LWW) — [`pending/lww-conflicts-two-writers-2026-12.md`](pending/lww-conflicts-two-writers-2026-12.md).
5. **Очередь выката слитых правок (шаг владельца):** #687 (#2286), #677 (#2284), #675 (#2280), #637 (#2282), #635 (#2275), #633 (#2269), #631 (#2267), **#1015 (#2309) — полевая приёмка чата**. Серверная половина — в ближайший выкат бэкенда, клиентская — в релиз клиента. Приёмки — в [`docs/pending/`](pending/).
6. **Следующий промт КАРМАНА:** `node scripts/karman/prompts-section.mjs list` (раздел «Матрица РМЗ», свежие сверху). #915 и **#1033** взяты и закрыты этой ниткой (архив КАРМАН); в очереди — **#879** (критические события сервера), **#876** (производственная программа). **Проверять в последний момент:** [`parts/PC79/karman.md`](machines/parts/PC79/karman.md).
7. **Полевая приёмка переустановки (шаг владельца, после выкатки клиента)** — [`pending/valentinki-polevaya-priemka.md`](pending/valentinki-polevaya-priemka.md).
8. **Выпуск релиза «Компик» 1.7.2 с новыми дефолтами и переключение на живой машине** (шаг владельца): публикация меняет внешний мир ⇒ по конституции «Компик» нужно подтверждение.
9. **Авто-релиз по порогу (#512) — три шага владельца:** PAT в секреты репозитория (`AUTO_RELEASE_TOKEN`) → однократная установка на боевом контуре ([`pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md`](pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md)) → первый авто-релиз с подтверждением человека. Ручной выпуск (`/reliz`) сохранён.

## Контекст

- **Прод:** оба инстанса `3.156.0` (`/health`), миграций в релизе нет; в нитках #877/#883/#915/#937/#949 прод только читался.
- **Пул Кармана** — сторона Кармана (письмо Мозгу 23.11): [`pending/minimax-worker-ekspluataciya-na-prode.md`](pending/minimax-worker-ekspluataciya-na-prode.md). Пока пуст — ИИваныч отвечает платным страхователем (DeepSeek), это штатный fail-open (D-243).
- **Чужой stash не тронут:** `stash@{0}` (чужая нитка #150) — не выбрасывать без хозяина.
- **Соседние полосы (не мои):** PR **#2291** (handoff #881, старая база — конфликт по общему `SESSION_HANDOFF.md`); PR #2313 (`fix/legacy-draft-push-loop`).
- **Чужое в корне репо (не коммитить, не переключать ветку):** незакоммиченные правки #876 и #877, ветка `work/contract-877`.
- **Стенд после нитки #915:** ссылки `@matricarmz/shared` в пакетах возвращены на корень репо.
- **Письмо в brain:** шов «запись ↔ доставка» как переносимый паттерн — [`../mailbox/to-brain/2026-12-03-false-alert-filter-must-sit-on-write-and-delivery.md`](../mailbox/to-brain/2026-12-03-false-alert-filter-must-sit-on-write-and-delivery.md).
- **Гейты перед мержем:** `corepack pnpm -r typecheck` → `typecheck:test` → `lint` → `test` → CI зелёный. Правки `docs/` — **до** гейтов: сторож форм памяти читает рабочее дерево.

## Что не сработало

- Политика хоста режет удаление (нужен `rm --`, доверенный launcher), запись вне рабочего дерева, `git checkout HEAD -- .`, `Stop-Process -Force`; заблокированная команда отменяет **всю цепочку** `;` — [`parts/PC79/gates.md`](machines/parts/PC79/gates.md).
- Git: ветка от старого `main` откатывает работу соседних полос; ребейз после чужих PR даёт конфликт в handoff; PR без проверок — из-за конфликта с `main` ([M234](gotchas/M234.md)); GitHub сам удаляет remote-ветку ([M237](gotchas/M237.md)) — [`parts/PC79/git.md`](machines/parts/PC79/git.md).
- КАРМАН: «живая очередь пуста» — проверять в последний момент — [`parts/PC79/karman.md`](machines/parts/PC79/karman.md).
- Замеры, моки, индексы памяти — индекс [GOTCHAS.md](GOTCHAS.md).
- Уборка нитки: `git worktree remove` оставляет оболочки `node_modules`-junction'ов; `git branch -d` отказывает на squash-слитых ветках ([M232](gotchas/M232.md)) — `-D` после сверки с `origin/main`.
- В worktree `node_modules` — junction на общее дерево, но `@matricarmz/shared` должен указывать на **свой** worktree (иначе typecheck берёт чужой `dist`); сборка — `corepack pnpm --filter @matricarmz/shared build`.
- Смоуки: холодный клиент краснеет; уходит раньше времени; селекторы берут первую панель — [`parts/PC79/smokes.md`](machines/parts/PC79/smokes.md), [`cdp-drivers.md`](machines/parts/PC79/cdp-drivers.md).

## Открытые вопросы для пользователя

- **Бюджет строк клиентского push (#429) — три решения** (счётчик · отказ 429 · известный `client_id`) — [`pending/naidki-security-audita-2026-11-29.md`](pending/naidki-security-audita-2026-11-29.md) §F-D07.
- **Починка находок аудита** — порядок и три нитки предложены в PENDING; отдельно — секреты в сборке (F-F03/F-E01).
- **F-B01:** фильтр pull-поверхностей режет код password_hash — гейт на attribute-defs и фильтр.
- **Дубли слоя интерфейса и общего домена:** `escapeHtml` (11 копий), разбор даты по полдню (5 файлов), `text()` (12 копии) — [`escapeHtml`](pending/dubli-obshchih-modulev-lestnicy-i-escapehtml.md), [`даты`](pending/dubli-obshchego-doma-shared-pravila-dat.md).
- **Третий ключ на проде (es-vps): держать или снимать?** — [`pending/tretiy-klyuch-na-prode-es-vps.md`](pending/tretiy-klyuch-na-prode-es-vps.md).
- **Погашение старых остатков в утиле** — решение владельца до кода.
- **Корзина промтов (#306):** ключ `PROMPTS_INGEST_SECRET` + три развилки — [`pending/korzina-promtov-kanal-i-pc76-otchet-306.md`](pending/korzina-promtov-kanal-i-pc76-otchet-306.md); правок кода не делали.
- **Сканер:** развилки закрыты, правки внесены — остались полевые приёмки глазами владельца — [`pending/skaner-otkrytye-resheniya.md`](pending/skaner-otkrytye-resheniya.md).
- **Печатные формы (#271) — три развилки** (перенос · единый редактор структуры форм · масштаб драйвера) — [`pending/pechat-tipografiya-roli-priemka.md`](pending/pechat-tipografiya-roli-priemka.md).
- **Планшетный слой (PR #2186) — четыре решения** (страховка мёртвых экспортов шим · раздвоение «добавить столбец» · «следить за свободным местом» · «байты → hex») — [`pending/planshetnyy-sloy-dubli-i-mertvyi-kod.md`](pending/planshetnyy-sloy-dubli-i-mertvyi-kod.md).
- **Полевая приёмка #494** (позиция номенклатуры) — [`pending/proekty-zabirayut-svoi-promty-iz-karmana-d-190.md`](pending/proekty-zabirayut-svoi-promty-iz-karmana-d-190.md).
- **Парк:** наполнение видами (61 заказчик) — работа оператора.

## Не забыть (low-priority)

- Handoff — стикер: ≤16 КБ рабочий размер, 64 КБ — жёсткий потолок (сторож `docsMemoryLayout.guard.test.ts`). **Дедлайн-календарь живёт только в PENDING.**
- Чистка `~/upload` на боксе: старые инсталляторы и APK 139 (~323 МБ) в staging; гейт режет удаление. **Свободно 1.8 ГБ (82 %)** — место взять при следующей выкатке.
- Мандат brain **D-096**: второй аудит сделан и закрыт; первый (июнь) — [`docs/plans/security-hardening-2026-06.md`](plans/security-hardening-2026-06.md), там же хвост **H1** (table-level read-authz pull-пути — решение владельца).