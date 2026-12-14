# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** **«Карта функций» — экран в программе готов, CI зелёный по всем workflow, живая приёмка PASS; ждёт мержа.** Раздел «Карта функций» в меню: виды узлов (экраны · модули · списки · действия · сущности), название в коде, путь, назначение, связи в обе стороны, поиск по названиям И прежним названиям, правка показываемого названия владельцем (хранится отдельно от канона, переживает перезапуск). **Живая приёмка на PC79 — PASS (фаза 1: 13/13, фаза 2: 8/8) на настоящей карте (202 узла) — повторно, уже после правки слоя чтения файла.** Сводка нитки — [`reports/feature-map-ui-thread-summary-2026-12-14.md`](reports/feature-map-ui-thread-summary-2026-12-14.md), живая приёмка — [`reports/feature-map-ui-live-check-2026-12-14.md`](reports/feature-map-ui-live-check-2026-12-14.md), кадры — [`evidence/feature-map-ui-2026-12/`](evidence/feature-map-ui-2026-12/). Данные карты уже в `main` (PR #2430).
**Updated:** 2026-12-14 (MiniMax Code / MiniMax-M3.1-Flash, PC79 — «Карта функций»: чтение файла через платформенный слой вместо прямого `node:fs`, CI 8/8 зелёный, гейты зелёные, живая приёмка PASS; PR #2450 — починка гейтов M246)
**Branch:** нитка «Карта функций» — `feat/feature-map-ui-2026-12-10` (воркаут `.worktrees/feat-feature-map-ui`); починка гейтов — `fix/test-isolation-guards-2026-12-14` (PR #2450, слита). Починка авто-выкатки — слита (PR #2443); релиз — `release/v3.165.0`; нитка «мастер печати» — `feature/print-master-layout`; «ИИваныч» — `docs/ivanych-memory`. **Локальную `main` не трогать:** её держит старый worktree `.claude/worktrees/fix-sync-conflicts`.
**Last released version:** **v3.165.0 — на проде и на боевой машине** (10.12.2026; PR #2427, merge `481f27a02`, теги `v3.165.0` + `android-v3.165.0`). Прежний — v3.164.0 (09.12.2026 23:51 MSK).

## Текущая нитка

0. **Кнопка «Нейросеть» → «ИИваныч» (10.12.2026) — СЛИТО (PR #2438).** Имя и подсказка — в общей кнопке ⇒ разом на 83 из 84 страниц; оформление — общий вариант «ai». **Выкатка на боевую машину — за владельцем.**
1. **Релиз v3.165.0 — выпущен, выкатан, подтверждён живым смоуком.** Факты — в отчёте выкатки и плане релиза.
2. **⚠️ Локальный рантайм MiniMax Code не попал в инсталлятор** — [`pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md`](pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md): без разложенного вручную модуля **кнопки «ИИваныч» не будет**.
3. **Авто-выкатка: выбор APK и докат артефактов — починено и слито (PR #2443), ждёт установки на боксе** ([M278](gotchas/M278.md)). Отчёт — [`reports/auto-rollout-apk-pick-fix-2026-12-14.md`](reports/auto-rollout-apk-pick-fix-2026-12-14.md).
4. **Промт КАРМАНА #1441 — починен кодом, ждёт выкатки.** План — [`plans/diagnostics-snapshot-retention-1441.md`](plans/diagnostics-snapshot-retention-1441.md), грабля — [M274](gotchas/M274.md).
5. **«Валентинки» в теле «Матрицы РМЗ» — код слит (#2389), ждёт полевой приёмки.** План — [`plans/valentinki-in-matricarmz-body-2026-12.md`](plans/valentinki-in-matricarmz-body-2026-12.md).
6. **Обучающий сериал по интерфейсу — В РАБОТЕ** (соседняя полоса): план [`plans/training-video-series-2026-12.md`](plans/training-video-series-2026-12.md).
7. **Авто-релиз по порогу — контур CI починен (PR #2377–#2380), ждёт живого срабатывания.** Секрет `AUTO_RELEASE_TOKEN` мёртв ⇒ релизный PR мёржится руками.
8. **Единый редактор печатных форм + починка «предпросмотр ≠ печать» — слито (PR #2404, #2409).** План — [`plans/universal-print-form-editor-2026-12.md`](plans/universal-print-form-editor-2026-12.md).
9. **Умный перенос данных двигателей — реализован; проведён аудит.** Отчёт — [`pending/engine-data-import-audit-2026-12-10.md`](pending/engine-data-import-audit-2026-12-10.md).
10. **Карта функций — данные слиты (#2430), интерфейс готов (PR #2451, CI 8/8 зелёный, ждёт мержа).** Экран карты в меню: 202 узла, все пять видов, название в коде и путь, назначение, связи в обе стороны, поиск по прежним названиям («Моя лента» ⇒ 1 из 202), правка названия отдельно от канона (`featureMap.titleOverrides`, форма как в `docs/feature-map/overrides.example.json`), переживает перезапуск клиента. **Три правила:** карта читается из данных (не из кода); показываемое = правка ?? канон; нет данных ⇒ пустое состояние, а не падение. **Файл читается через платформенный слой** (`node:fs/promises`), а не прямым `node:fs` — тот ломал сборку android/web (CI-прогон 49340349879); сторож `portableShims.guard.test.ts` теперь обходит замкнутый набор портированных модулей main, а не только верхний уровень ipcWiring. План — [`plans/feature-map-ui-2026-12.md`](plans/feature-map-ui-2026-12.md). Глобальная линза: новый модуль, дубля нет; в `GLOBAL_MODULES.md` строка **не заведена** (реестр — «только то, что на ВСЮ систему», потолок 36 КБ упёрся бы).
11. **Шапки колонок — управление колонками в шапках (PR #2431).** Отчёт — [`reports/list-column-headers-2026-12-10.md`](reports/list-column-headers-2026-12-10.md).
12. **CDP-смоук подписей печати ПП и модуля сканирования — пройден живьём (PR #2440): 106 зелёных шагов, 0 красных.** Отчёт — [`reports/smoke-signatures-scanner-2026-12.md`](reports/smoke-signatures-scanner-2026-12.md).
13. **Мастер печати помнит раскладку списка (PR #2435).** План — [`plans/print-master-list-layout-2026-12.md`](plans/print-master-list-layout-2026-12.md).

## Следующий шаг

1. **Мерж нитки «Карта функций»** (PR #2451, CI зелёный) — раздел «Карта функций» станет доступен из меню программы; потом релиз и выкатка на боевую машину.
2. **Полевая приёмка карты глазами владельца** на боевой машине: карта с настоящими данными (202 узла), правка названия, возврат канона. Кадры живого прогона — [`evidence/feature-map-ui-2026-12/`](evidence/feature-map-ui-2026-12/). Пункт — [`pending/karta-funkcij-vykatka-i-priemka-2026-12-14.md`](pending/karta-funkcij-vykatka-i-priemka-2026-12-14.md).
3. **Наполнение карты по мере доработок** — карта обновляется вместе с кодом; нитка данных и её сверка с кодом (гейт в CI: `scripts/feature-map/check-feature-map.mjs`).
4. **Полевая приёмка глазами оператора** (клиент на 3.165.0): бледная палитра и «На заводе» — [`pending/pp-palette-polevaya-priemka-2026-12-09.md`](pending/pp-palette-polevaya-priemka-2026-12-09.md); сценарий сканирования — [`pending/scan-real-device-priemka-2026-12.md`](pending/scan-real-device-priemka-2026-12.md).
5. **Полевая приёмка «Иваныча» в модулях** — за владельцем; ответ модели в живом прогоне не доведён (пул «Кармана» без баланса). **И сначала — рантайм** (пункт 2).
6. **#1441 — выкатка:** бэкенд (релиз) + конфигурация шлюза (`deploy/nginx/install.sh`, нужен sudo).
7. **Авто-выкатка — починка (M276):** проверка должна смотреть и наличие артефактов текущего релиза, а не только `/health`. Пункт — [`pending/avto-vykatka-propuskaet-artifakty-klienta.md`](pending/avto-vykatka-propuskaet-artifakty-klienta.md).
8. **Рантайм MiniMax Code — в инсталлятор (за владельцем).** Пункт — [`pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md`](pending/lokalnyy-runtaym-minimax-ne-popal-v-installer.md).
9. **Авто-релиз — заменить секрет `AUTO_RELEASE_TOKEN`** (за владельцем): он заведён, но не отвечает — «Bad credentials».
10. **Вопросы владельца, ждущие ответа**, — в секции «Открытые вопросы» ниже; остальные — в [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md).

## Контекст

- **Прод:** 3.165.0 на обоих инстансах, `/health` → `ok`, `lastError: null`; артефакты клиента и APK 3.165.0 на месте.
- **Гейты нитки «Карта функций» (14.12.2026) — все зелёные:** build:shared · `pnpm -r typecheck` · `typecheck:test` · `pnpm -r lint` + `lint:release` · `pnpm -r test` (shared 195/2986 · client-core 9/69 · electron-app 459+2/4418 · backend-api 259/2153 · android-app 21/112) · `pnpm -C android-app build` · `pnpm -C web-admin build` · гейт актуальности карты · живой CDP-смоук PASS (13/13 + 8/8). **CI PR #2451 — 8/8 зелёные** (Test 49344495776 · Typecheck 49344495881 · Lint 49344495990 · Build Android APK 49344495845 · Migrations 49344495746 · Check Sync Contract 49344495742 · SAST 49344496188 · Secret scan 49344495758).
- **Гейты перед мержем:** правки `docs/` — **до** гейтов: `node scripts/docs/close-session-check.mjs --forms`; далее build → typecheck → `typecheck:test` → lint → **`lint:release`** → `pnpm -r test` (последовательно) → CI зелёный; CDP-смоук — руками, в теле PR строкой «смоук прогнан / не гнался, почему».
- **Sync-гейт в конце закрытия:** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/git_sync_check.ps1 -Gate` (один прогон; `exit 1` → починить → ещё раз).
- **Грабли этого хода:** [M246](gotchas/M246.md) — красный по таймауту в монорепо-прогоне это общий ресурс машины, а не «медленный тест» (три сторожа меряли чужую работу в теле теста — вынесено на этап импорта файла, PR #2450); **ABI `better-sqlite3`**: клиенту нужен Electron-ABI, тестам Node-ABI ⇒ свап туда-обратно (M209: файл в `node_modules` — hard link на store, перезаписывать на месте нельзя); **бэкенд грузит `dotenv/config`, а не `.env.dev`** ⇒ без `MATRICA_JWT_SECRET` вход даёт 500.

## Открытые вопросы

- **Версия:** 3.165.0 на проде и на боевой машине. Смена поколения (`--major`, 3.x → 4.1.0) — решение владельца, сам не берём.
- **Исключение Касперского на парке** — заводит помощник, применяет администратор; сам антивирус не трогаем.
- **Подписи печати ПП — два решения владельца** (заказ 07.12.2026): (1) эвристика двойной фамилии — надёжный путь раздельные поля карточки; (2) возврат «Утверждён» → «Черновик» снова делает программу живой — запрещать или нет. Подробности — [`pending/print-signatures-employee-base-owner-decisions.md`](pending/print-signatures-employee-base-owner-decisions.md).
- **Развилки умного переноса** — в отчёте нитки и в плане: расписание, белый список автоматических полей, конфликт значений, потолок вопросов, обход папок, вид двигателя в книгах, свободный текст в новой карточке.

## Не забыть (low-priority)

- **Handoff — стикер:** ≤16 КБ рабочий размер, 64 КБ — жёсткий потолок (сторож `docsMemoryLayout.guard.test.ts`). **Дедлайн-календарь живёт только в PENDING.**
- **Реестр глобальных модулей** — потолок **36 КБ** (реестр встал на 36.0 КБ, строк 130 из 200); потолок живёт в двух местах: `globalModules.guard.test.ts` и `scripts/docs/close-session-check.mjs` — **менять оба**.
