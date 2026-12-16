# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** Релиз **v3.168.0 выкачен на прод и боевой клиент** (15.12.2026). Нитка «одиночное добавление в ПП» слита в `main` (PR #2454) и **проверена на слитом `main` живьём — смоук 12/12 PASS**; заодно починен счёт авто-релиза (PR #2468: PR, слитые merge-коммитом, не считались). **Дальше:** выкатка клиента с этой фичей и полевая приёмка глазами оператора — за владельцем. Факты — [pp-single-add-thread-summary-2026-12-14.md](reports/pp-single-add-thread-summary-2026-12-14.md).
**Updated:** 2026-12-16 (MiniMax Code / MiniMax-M3.1-Flash, PC79 — проверка нитки «одиночное добавление» на слитом `main` + починка счёта релизных обновлений)
**Branch:** `docs/pp-single-add-main-verified` (PR #2469) — доки нитки и доказательства; починка счёта — `fix/release-count-merge-commits` (PR #2468). **Локальную `main` не трогать:** её держит старый worktree `.claude/worktrees/fix-sync-conflicts`.

## Текущая нитка

0. **Иконка «ЧАТ» — СЛИТО (PR #2452, #2465).** Ждёт выкатки и приёмки глазами оператора.
0. **Нитка «контракт выдачи КАРМАНА» — код в этой ветке, ждёт PR.** План-отчёт — [plans/karman-roundrobin-issuance-contract-2026-12.md](plans/karman-roundrobin-issuance-contract-2026-12.md).
0. **Кнопка «Нейросеть» → «ИИваныч» — СЛИТО (PR #2438).** Выкатка на боевую машину — за владельцем.
1. **⚠️ Локальный рантайм MiniMax Code не попал в инсталлятор** (находка выкатки v3.165.0) — пункт [`pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md`](pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md): electron-builder бандл не подхватывает ⇒ без разложенного вручную модуля **кнопки «ИИваныч» не будет**.
2. **Авто-выкатка: выбор APK и докат артефактов — починено и слито (PR #2443, merge `691b192d`), ждёт установки на боксе.** Старый APK выигрывал по имени ⇒ файл от 21.11 мог уехать как 3.160.0 ([M278](gotchas/M278.md)); теперь выбор — по манифесту ассета, sha256 сверяется **до** переноса. Отчёт — [`reports/auto-rollout-apk-pick-fix-2026-12-14.md`](reports/auto-rollout-apk-pick-fix-2026-12-14.md).
3. **Промт КАРМАНА #1441 — починен кодом, ждёт выкатки.** Снимок не терялся — не дошёл только ответ (таймаут шлюза). Грабля — [M274](gotchas/M274.md).
4. **«Валентинки» в теле «Матрицы РМЗ» — починка слита (PR #2458, #2462), ждёт исключений Defender.** Defender снимает установщик как `Trojan:Win32/Yomal!rfn` ⇒ оформление не ставится; PR #2462 — кнопка сама ставит отсутствующее оформление. Отчёт — [`reports/valentinki-check-fixes-2026-12-15.md`](reports/valentinki-check-fixes-2026-12-15.md).
5. **Обучающий сериал по интерфейсу — В РАБОТЕ** (соседняя полоса), серия 1 слита (PR #2369): план 37 серий — [`plans/training-video-series-2026-12.md`](plans/training-video-series-2026-12.md).
6. **Авто-релиз по порогу — контур CI починен (PR #2377–#2380), ждёт живого срабатывания.** Секрет `AUTO_RELEASE_TOKEN` мёртв («Bad credentials») ⇒ релизный PR мёржится руками.
7. **Умный перенос данных двигателей — правки по аудиту слиты (PR #2447), релиз v3.167.0 выкачен и принят живьём.** Осталось за владельцем — [`pending/engine-data-import-live-checks-2026-12-14.md`](pending/engine-data-import-live-checks-2026-12-14.md) (воркер модели на проде жив, но `/v1/messages` → 503 `token_missing` — нужен токен пула «Кармана»). Отчёт — [`reports/engine-data-import-fixes-2026-12-11.md`](reports/engine-data-import-fixes-2026-12-11.md).
8. **Шапки колонок (PR #2431).** Отчёт — [`reports/list-column-headers-2026-12-10.md`](reports/list-column-headers-2026-12-10.md).
9. **Индикация умного переноса — две строки оператору (PR #2436).** Панель «Умный перенос» показывает сводку по проходу и последний двигатель с перечнем добавленного; смоук 19/19. Отчёт — [`reports/engine-import-progress-2026-12-10.md`](reports/engine-import-progress-2026-12-10.md).
10. **Одиночное добавление двигателя в ПП (10.12.2026) — PR #2454, слит `f78419b3`; проверено на слитом `main` живьём (CDP-смоук 12/12 PASS, стенд lane2).** Колонки меню (№ двигателя, марка, код договора, поставщик); выбор двигателя = добавление; кнопки слева; по договору/поставщику — окно «Двигатели на заводе». Счёт авто-релиза такие PR не видел — починен (PR #2468). [Сводка](reports/pp-single-add-thread-summary-2026-12-14.md) · [приёмка](pending/pp-single-add-polevaya-priemka-2026-12-14.md).
11. **«Карта функций» — экран-карта в программе (PR #2451).** 202 узла, связи, поиск, правка названия владельцем; план — [`plans/feature-map-ui-2026-12.md`](plans/feature-map-ui-2026-12.md).

## Следующий шаг

0. **Иконка «ЧАТ» — выкатка и приёмка глазами оператора** (PR #2452/#2465) — пункт: [`pending/chat-planes-icon-polevaya-priemka-2026-12-14.md`](pending/chat-planes-icon-polevaya-priemka-2026-12-14.md).
0. **Кнопка «ИИваныч» — выкатка и полевая приёмка** (PR #2438): в `main`, но **на боевую машину не выкатывалось** ⇒ глазами оператора не смотрели. Пункт — [`pending/knopka-ivanych-vykatka-i-polevaya-priemka-2026-12-14.md`](pending/knopka-ivanych-vykatka-i-polevaya-priemka-2026-12-14.md).
1. **Полевая приёмка глазами оператора:** бледная палитра и «На заводе» — [`pending/pp-palette-polevaya-priemka-2026-12-09.md`](pending/pp-palette-polevaya-priemka-2026-12-09.md); планшет; «Сканировать» — [`pending/pp-colors-scan-polevaya-priemka-2026-12-09.md`](pending/pp-colors-scan-polevaya-priemka-2026-12-09.md).
2. **Полевая приёмка «Иваныча» в модулях** на машине парка — за владельцем; ответ модели в живом прогоне не доведён (воркер на проде жив, но 15.12 15:25 МСК `/v1/messages` → 503 `token_missing`: токена пула «Кармана» в комнате нет). **И сначала — рантайм:** кнопки на парке не будет, пока модуль не поедет в инсталлятор (пункт 8).
3. **Полевая приёмка на парке:** семь правок интерфейса — [`pending/sem-pravok-interfeysa-2026-12-08.md`](pending/sem-pravok-interfeysa-2026-12-08.md); модуль чата — [`pending/chat-modern-2026-12-08.md`](pending/chat-modern-2026-12-08.md).
4. **#1441 — выкатка:** бэкенд (релиз) + конфигурация шлюза (`deploy/nginx/install.sh`, нужен sudo). Проверка после выкатки: снимок от машины доходит без 504, в корзине промпов больше нет записей «diagnostics snapshot not sent».
5. **Полевая приёмка «Валентинок»** — [`pending/valentinki-polevaya-priemka.md`](pending/valentinki-polevaya-priemka.md) и новая находка 15.12 (Defender снимает установщик — пункт 12).
6. **Пересчёт `skippedRows24h`** на проде после выкатки — за владельцем ([`pending/orphan-branch-seq-stamp-1289.md`](pending/orphan-branch-seq-stamp-1289.md)).
7. **Авто-выкатка — починена и слита (PR #2443), ждёт установки на боксе.** **За владельцем: переустановить скрипт на боксе** (`bash deploy/systemd/install-auto-release.sh`) — копия от 08.12. Остаётся: повтор/ожидание перескана манифеста (гонка M40). Отчёт — [`reports/auto-rollout-apk-pick-fix-2026-12-14.md`](reports/auto-rollout-apk-pick-fix-2026-12-14.md).
8. **⚠️ Рантайм MiniMax Code — в инсталлятор (за владельцем)** — пункт [pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md](pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md).
9. **Авто-релиз — заменить секрет `AUTO_RELEASE_TOKEN`** (за владельцем): он заведён, но не отвечает — «Bad credentials». Проверка: `gh api repos/Valstan/MatricaRMZ --jq .full_name`.
10. **Вопросы владельца, ждущие ответа**, — в секции «Открытые вопросы» ниже; остальные — в [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md).
11. **Релизы:** v3.166.0 выкачен (15.12.2026) и сломал интерфейс (потерянная скобка в CSS); **v3.167.0 и v3.168.0 выкачены и приняты живьём** — интерфейс на месте, модуль отработал.
12. **«Валентинки»: оформление не ставится — ждёт исключений Defender** (решение владельца принято; **пути исправлены 15.12**: `%APPDATA%\@matricarmz` — папка данных клиента, `%LOCALAPPDATA%\Programs\MatricaRMZ`, `%LOCALAPPDATA%\Temp\ValentinkiUpdate`; команда и тихий помощник — в отчёте §6) и выкатки PR #2462 (кнопка сама ставит оформление, которого на машине нет).
13. **Скан настоящим устройством и оттиск на бумаге — за владельцем.** Сканера на стенде нет ⇒ съёмка листа и сохранение файла не проверены; `Page.printToPDF` в CDP нет (M156) ⇒ оттиск — только глазами. Пункт — [`pending/scan-real-device-priemka-2026-12.md`](pending/scan-real-device-priemka-2026-12.md).
14. **Полевая приёмка мастера печати глазами оператора** (код на парке с v3.166.0): убрать и переставить колонки, задать сортировку и группировку. Сценарий — [`pending/print-master-list-layout-polevaya-priemka.md`](pending/print-master-list-layout-polevaya-priemka.md).
15. **Индикация умного переноса — полевая приёмка глазами оператора (PR #2436).** Код в `main`, ждёт релиза; на парке не смотрели.
16. **Одиночное добавление в ПП — выкатка клиента и полевая приёмка (PR #2454, слит `f78419b3`).** Живая проверка на слитом `main` — 12/12 PASS. За владельцем: релиз и приёмка глазами оператора по сценарию из 7 шагов; вопрос про автоскрытие выпадашки (3 с) разобран — рекомендация «не менять». Пункт — [`pending/pp-single-add-polevaya-priemka-2026-12-14.md`](pending/pp-single-add-polevaya-priemka-2026-12-14.md).

## Контекст

- **Прод:** 3.168.0 на обоих инстансах, `/health` → `ok`, `lastError: null`; артефакты клиента и APK 3.168.0 на месте, приёмка по портам зелёная.
- **Грабли этого хода:** [M276](gotchas/M276.md) — сверка версии только по `/health`; [M278](gotchas/M278.md) — выбор APK «первым в папке»; гонка M40; **рантайм MiniMax Code не попал в инсталлятор**; **профиль стенда после прогона не переиспользовать** — pull падает на `erp_engine_numbers.seq` ⇒ свежий CDP-порт ⇒ свежий `userData` ([подробно](machines/parts/PC79/stand.md)).

- **Гейты перед мержем:** правки `docs/` — **до** гейтов: `node scripts/docs/close-session-check.mjs --forms`; далее build → typecheck → typecheck:test → lint → lint:release → `pnpm -r test` → CI зелёный.
- **Sync-гейт в конце закрытия:** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/git_sync_check.ps1 -Gate` (один прогон; `exit 1` → починить → ещё раз).
## Открытые вопросы

- **Версия:** 3.168.0 на проде и на боевой машине. Смена поколения (`--major`, 3.x → 4.1.0) — решение владельца, сам не берём.
- **Исключение Касперского на парке** — заводит помощник, применяет администратор; антивирус сам не трогаем. **15.12.2026: то же нужно для Defender** — он снимает неподписанный установщик «Валентинок» (`Trojan:Win32/Yomal!rfn`); без исключения оформление не ставится. Команда — в отчёте по «Валентинкам» §6.
- **Подписи печати ПП — два решения владельца** (заказ 07.12.2026): (1) эвристика двойной фамилии; (2) возврат «Утверждён» → «Черновик» снова делает программу живой — запрещать или нет. Подробности — [`pending/print-signatures-employee-base-owner-decisions.md`](pending/print-signatures-employee-base-owner-decisions.md).
- **Развилки умного переноса — владелец РЕШИЛ 11.12.2026** (решения — в отчёте нитки и в плане).

## Не забыть (low-priority)

- **Handoff — стикер:** ≤16 КБ рабочий размер, 64 КБ — жёсткий потолок (сторож `docsMemoryLayout.guard.test.ts`). **Дедлайн-календарь живёт только в PENDING.**
- **Реестр глобальных модулей** — потолок **36 КБ** (встал на 33.2 КБ, строк 126 из 200); потолок живёт в двух местах: `globalModules.guard.test.ts` и `scripts/docs/close-session-check.mjs` — **менять оба**.
