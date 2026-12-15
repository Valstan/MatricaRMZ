# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** Релиз **v3.168.0 выкачен на прод и на боевой клиент** (15.12.2026) — интерфейс на месте, модуль отработал. **Нитка «Открыть настройки «Валентинок»»: код и живая приёмка сделаны (13/13 PASS) — ждёт PR владельца и отключения Defender.** Отчёт — [`reports/valentinki-settings-button-fix-2026-12-15.md`](reports/valentinki-settings-button-fix-2026-12-15.md).
**Updated:** 2026-12-15 (MiniMax Code / MiniMax-M3.1-Flash, PC79 — нитка «Открыть настройки «Валентинок»»: правка кнопки принята живьём, ждёт PR; v3.168.0 выкачен и принят живьём; «Проверить обновления оформления» — PR #2458; «Умный перенос данных двигателей» — PR #2447; авто-выкатка — PR #2443; «шапки колонок» PR #2431; «мастер печати» PR #2435)
**Branch:** факты релизов — `docs/engine-import-release-facts` (слит) и `docs/valentinki-release-facts` (в работе). Нитка «Открыть настройки «Валентинок»»: `feat/auto-20261215-313e7cff` (worktree `.worktrees/feat-auto-20261215-313e7cff`) — **не запушена, PR не созран**. **Локальную `main` не трогать:** её держит старый worktree `.claude/worktrees/fix-sync-conflicts`.

## Текущая нитка

0. **Кнопка «Нейросеть» → «ИИваныч» (10.12.2026) — СЛИТО (PR #2438, merge `8fc58fc3`).** Имя и подсказка «Спроси у Иваныча» — в общей кнопке ⇒ разом на 83 из 84 страниц; оформление — общий вариант «ai» и токены темы (розовый, контраст WCAG AA). Живой CDP-прогон пройден. **Выкатка на боевую машину — за владельцем.**
1. **Релиз v3.165.0 — выпущен, выкатан и подтверждён живым смоуком.** Факты — в отчёте выкатки и плане релиза.
2. **⚠️ Локальный рантайм MiniMax Code не попал в инсталлятор** (находка выкатки v3.165.0) — пункт [`pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md`](pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md): electron-builder бандл не подхватывает ⇒ без разложенного вручную модуля **кнопки «ИИваныч» не будет**.
3. **Авто-выкатка: выбор APK и докат артефактов — починено и слито (PR #2443), ждёт установки на боксе.** Старый APK выигрывал по имени ⇒ мог уехать как 3.160.0 ([M278](gotchas/M278.md)); отчёт — [`reports/auto-rollout-apk-pick-fix-2026-12-14.md`](reports/auto-rollout-apk-pick-fix-2026-12-14.md).
4. **Промт КАРМАНА #1441 — починен кодом, ждёт выкатки.** Снимок не терялся — не дошёл только ответ (таймаут шлюза). Грабля — [M274](gotchas/M274.md).
5. **«Валентинки» в теле «Матрицы РМЗ» — починка слита (PR #2458, `a00475b8`):** ответ по машине из поставки, сеть — подсказка. Отчёт — [`reports/valentinki-check-fixes-2026-12-15.md`](reports/valentinki-check-fixes-2026-12-15.md); текущее состояние — пункт 14.
6. **Обучающий сериал по интерфейсу — В РАБОТЕ** (соседняя полоса), серия 1 слита (PR #2369): план 37 серий — [`plans/training-video-series-2026-12.md`](plans/training-video-series-2026-12.md).
7. **Авто-релиз по порогу — контур CI починен (PR #2377–#2380), ждёт живого срабатывания.** Секрет `AUTO_RELEASE_TOKEN` мёртв («Bad credentials») ⇒ релизный PR мёржится руками.
8. **Единый редактор печатных форм + починка «предпросмотр ≠ печать» (заказ 09.12.2026) — слито (PR #2404, #2409).** План — [`plans/universal-print-form-editor-2026-12.md`](plans/universal-print-form-editor-2026-12.md).
9. **Умный перенос данных двигателей — правки по аудиту слиты (PR #2447), релиз v3.167.0 выкачен и принят живьём.** Флаг «отгружен заказчику» доезжает до сервера (миграция `0147`), память переноса, вид двигателя — ссылка на марку. Отчёт — [`reports/engine-data-import-fixes-2026-12-11.md`](reports/engine-data-import-fixes-2026-12-11.md); осталось за владельцем — [`pending/engine-data-import-live-checks-2026-12-14.md`](pending/engine-data-import-live-checks-2026-12-14.md) (воркер модели отвечает 503 `token_missing` — нужен токен пула «Кармана»).
10. **Карта функций: данные — слиты (#2430).** Карта и гейт — в `docs/feature-map/`; решения — в PENDING.
11. **Шапки колонок — управление колонками в шапках (PR #2431):** перетаскивание меняет порядок, крестик прячет колонку, ПК — меню с галочками. Отчёт — [`reports/list-column-headers-2026-12-10.md`](reports/list-column-headers-2026-12-10.md).
12. **CDP-смоук подписей печати ПП и модуля сканирования — пройден живьём (PR #2440), 106/106.** Отчёт — [`reports/smoke-signatures-scanner-2026-12.md`](reports/smoke-signatures-scanner-2026-12.md).
13. **Мастер печати помнит раскладку списка — слито (PR #2435, #2446), живая проверка 36/36, код на парке с v3.166.0.** Сводка — [`reports/print-master-thread-summary-2026-12-14.md`](reports/print-master-thread-summary-2026-12-14.md).
14. **«Открыть настройки «Валентинок»» — кнопка больше не уходит в установщик (15.12.2026): код и живая приёмка сделаны, ждёт PR.** Наличие программы — по факту (реестр + файл менеджера); кнопка настроек только открывает окно и установщик не запускает; установка — отдельная явная кнопка; проверка обновлений печатает «Установлена актуальная версия (1.22.0)». Гейты зелёные, **живая CDP-приёмка 13/13 PASS**. Отчёт — [`reports/valentinki-settings-button-fix-2026-12-15.md`](reports/valentinki-settings-button-fix-2026-12-15.md); пункт — [`pending/valentinki-settings-button-fix-2026-12-15.md`](pending/valentinki-settings-button-fix-2026-12-15.md).

## Следующий шаг

0. **Кнопка «ИИваныч» — выкатка и полевая приёмка** (PR #2438): в `main`, но **на боевую машину не выкатывалось** ⇒ глазами оператора не смотрели. Пункт — [`pending/knopka-ivanych-vykatka-i-polevaya-priemka-2026-12-14.md`](pending/knopka-ivanych-vykatka-i-polevaya-priemka-2026-12-14.md).
1. **Полевая приёмка глазами оператора:** бледная палитра и «На заводе» — [`pending/pp-palette-polevaya-priemka-2026-12-09.md`](pending/pp-palette-polevaya-priemka-2026-12-09.md); планшет; «Сканировать» — [`pending/pp-colors-scan-polevaya-priemka-2026-12-09.md`](pending/pp-colors-scan-polevaya-priemka-2026-12-09.md).
2. **Полевая приёмка «Иваныча» в модулях** на машине парка — за владельцем; ответ модели в живом прогоне не доведён (воркер жив, но 503 `token_missing`). **И сначала — рантайм:** кнопки на парке не будет, пока модуль не поедет в инсталлятор (пункт 8).
3. **Полевая приёмка на парке:** семь правок интерфейса — [`pending/sem-pravok-interfeysa-2026-12-08.md`](pending/sem-pravok-interfeysa-2026-12-08.md); модуль чата — [`pending/chat-modern-2026-12-08.md`](pending/chat-modern-2026-12-08.md).
4. **#1441 — выкатка:** бэкенд (релиз) + конфигурация шлюза (`deploy/nginx/install.sh`, нужен sudo). Проверка после выкатки: снимок от машины доходит без 504, в корзине промпов больше нет записей «diagnostics snapshot not sent».
5. **Полевая приёмка «Валентинок»** — [`pending/valentinki-polevaya-priemka.md`](pending/valentinki-polevaya-priemka.md) (и пункт 12).
6. **Пересчёт `skippedRows24h`** на проде после выкатки — за владельцем ([`pending/orphan-branch-seq-stamp-1289.md`](pending/orphan-branch-seq-stamp-1289.md)).
7. **Авто-выкатка — починена и слита (PR #2443), ждёт установки на боксе.** **За владельцем: переустановить скрипт на боксе** (`bash deploy/systemd/install-auto-release.sh`) — копия от 08.12. Остаётся: повтор/ожидание перескана манифеста (гонка M40). Отчёт — [`reports/auto-rollout-apk-pick-fix-2026-12-14.md`](reports/auto-rollout-apk-pick-fix-2026-12-14.md).
8. **⚠️ Рантайм MiniMax Code — в инсталлятор (за владельцем).** Пункт — [`pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md`](pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md): electron-builder не подхватывает `build/local-minimax` ⇒ на парке кнопки «ИИваныч» не будет.
9. **Авто-релиз — заменить секрет `AUTO_RELEASE_TOKEN`** (за владельцем): он заведён, но не отвечает — «Bad credentials». Проверка: `gh api repos/Valstan/MatricaRMZ --jq .full_name`.
10. **Вопросы владельца, ждущие ответа**, — в секции «Открытые вопросы» ниже; остальные — в [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md).
11. **Релизы:** v3.166.0 выкачен (15.12.2026) и сломал интерфейс (потерянная скобка в CSS); **v3.167.0 и v3.168.0 выкачены и приняты живьём** — интерфейс на месте, модуль отработал.
12. **«Валентинки» — за владельцем:** (1) **отключить Defender** (`C:\Users\valstan\bin\disable_defender.ps1`, с правами администратора — 15.12 он снял установщик и `TaskbarFocus.exe`, 13 срабатываний ThreatID `2147927549`, факты в отчёте §5); (2) **решить по коммиту/PR** нитки «Открыть настройки «Валентинок»» — ветка не запушена, бэкапы исходников рядом; (3) **полевая приёмка** — [`pending/valentinki-polevaya-priemka.md`](pending/valentinki-polevaya-priemka.md) и [`pending/valentinki-settings-button-fix-2026-12-15.md`](pending/valentinki-settings-button-fix-2026-12-15.md).
13. **Скан настоящим устройством и оттиск на бумаге — за владельцем.** Сканера на стенде нет ⇒ съёмка листа и сохранение файла не проверены; `Page.printToPDF` в CDP нет (M156) ⇒ оттиск — только глазами. Пункт — [`pending/scan-real-device-priemka-2026-12.md`](pending/scan-real-device-priemka-2026-12.md).
14. **Полевая приёмка мастера печати глазами оператора** (код на парке с v3.166.0): убрать колонку, переставить, задать сортировку и группировку — и убедиться, что во всех каналах компоновка та же. Сценарий — [`pending/print-master-list-layout-polevaya-priemka.md`](pending/print-master-list-layout-polevaya-priemka.md).

## Контекст

- **Прод:** 3.168.0 на обоих инстансах, `/health` → `ok`, `lastError: null`; артефакты клиента и APK 3.168.0 на месте, приёмка по портам зелёная.
- **Грабли этого хода:** [M276](gotchas/M276.md) — сверка версии только по `/health`; [M278](gotchas/M278.md) — выбор APK «первым в папке»; гонка M40 в приёмке; **рантайм MiniMax Code не попал в инсталлятор**.

- **Гейты перед мержем:** правки `docs/` — **до** гейтов: `node scripts/docs/close-session-check.mjs --forms`; далее build → typecheck → typecheck:test → lint → lint:release → `pnpm -r test` → CI зелёный.
- **Sync-гейт в конце закрытия:** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/git_sync_check.ps1 -Gate` (один прогон; `exit 1` → починить → ещё раз).
## Открытые вопросы

- **Версия:** 3.168.0 на проде и на боевой машине. Смена поколения (`--major`, 3.x → 4.1.0) — решение владельца, сам не берём.
- **Исключение Касперского на парке** — заводит помощник, применяет администратор; антивирус сам не трогаем. **15.12.2026: то же нужно для Defender** — он снимает неподписанный установщик «Валентинок»; команда — в отчёте §5 и пункте 12.
- **Подписи печати ПП — два решения владельца** (заказ 07.12.2026): (1) эвристика двойной фамилии; (2) возврат «Утверждён» → «Черновик» снова делает программу живой — запрещать или нет. Подробности — [`pending/print-signatures-employee-base-owner-decisions.md`](pending/print-signatures-employee-base-owner-decisions.md).
- **Развилки умного переноса — владелец РЕШИЛ 11.12.2026** (решения — в отчёте нитки и в плане).

## Не забыть (low-priority)

- **Handoff — стикер:** ≤16 КБ рабочий размер, 64 КБ — жёсткий потолок (сторож `docsMemoryLayout.guard.test.ts`). **Дедлайн-календарь живёт только в PENDING.**
- **Реестр глобальных модулей** — потолок **36 КБ** (встал на 33.2 КБ, строк 126 из 200); потолок живёт в двух местах: `globalModules.guard.test.ts` и `scripts/docs/close-session-check.mjs` — **менять оба**.
