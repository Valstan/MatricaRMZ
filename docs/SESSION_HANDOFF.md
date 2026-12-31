# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B6.1a → B6.1c → B6.2–B6.5)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2026-12-31 (MiniMax Code, PC79)
**Branch:** `main`
**Last released version:** v3.176.0 (29.12.2026)

## Текущая нитка

Трек B: перевод EAV в строгие таблицы. **B5a-2 (услуги)** — PR #2644–#2648, **B5b (складские
справочники)** — #2649–#2650, **B5c-1 (зеркала инструмента и свойств)** — #2651, **B5c-2** — #2652,
**дыра `ui_screen` в `ledgerAuthz`** — #2654, **B5d `category`** — #2655, **`position_ref`** — #2656,
**`ui_screen`** — #2657: всё в `main`.
**B5d — `department` (PR #2658):** строгая `directory_departments` (id = `entities.id`, `name`, `code`),
миграция `0176` с бэкфиллом EAV (без триггеров); pull-only синк; дверь `/departments`
(суперадмин — как прежнее EAV-правило department), публикатор словарей; клиентская реплика
`directoryDepartmentsReplica` и маршруты `admin:entities:*`/`employees:departments:list`; EAV-коды
`department.name/code` заморожены, `attachments` остаются в EAV и дочитываются в реплику.
Читатели переведены: отчёты (`loadSnapshot`), карточки сотрудника/СИЗ, заявки в снабжение,
инструмент, табели, AI `get_organization_structure`, импорт ЗУП, скрипты импорта CSV и слияния цехов.
**B6 — план** (PR #2659): [`plans/b6-eav-sync-cutover-2026-12.md`](plans/b6-eav-sync-cutover-2026-12.md) +
[`plans/b6-eav-readers-appendix-2026-12.md`](plans/b6-eav-readers-appendix-2026-12.md); владелец
подтвердил дефолты (§6: новая `employees`, типы со строгой целью добить, легаси без читателей —
v3-only, вложения в строгие колонки, серверу архив разрешён).
**B6.1a — строгая `employees`:** таблица HR-карточки (id = `entities.id`), миграция `0177` с бэкфиллом
и триггерами EAV→employees, pull-only синк, публикатор, клиентская реплика. EAV `employee` пока
источник правды; читатели/писатели — B6.1b/c.

## Что сделано в этой сессии

- **B6.1b-3a/3b/3c (PR #2663–#2665) и B5d `department` (PR #2658) — слиты:** серверные читатели
  HR-полей (`employeeStrictReadService`), `employeeDedupeService` и клиентские читатели переведены на
  строгую `employees` с фолбэком на EAV; `department` — строгая `directory_departments` (миграция
  `0176`, дверь `/departments`, реплика `directoryDepartmentsReplica`, EAV-коды заморожены). Детали —
  в теле PR и [`plans/b6-eav-sync-cutover-2026-12.md`](plans/b6-eav-sync-cutover-2026-12.md).
- **Совет B6.1c (31.12.2026):** полный совет (`sync`, `schema`, `access`, `cards`, `client`, скептик
  `necessity` + 2 разведчика) — [`council/2026-12-31-b6-1c-employee-writers/`](council/2026-12-31-b6-1c-employee-writers/).
  Вердикт: шаг делится на обратимую подготовку (B6.1c-0) и необратимый флип (B6.1c-1); найдена утечка
  `birth_date`/`hire_date` через строгую `employees` на pull (грабля M283).
- **B6.1c-0 (PR #2666) — обратимая подготовка к флипу писателей:**
  - Приватность pull: `redactHrSensitiveEmployeeColumns` (`shared/src/domain/employeeAttrVisibility.ts`,
    выводится из `HR_SENSITIVE_EMPLOYEE_ATTR_CODES`) + `makePullRowRedactor` в
    `backend-api/src/services/sync/pullReadFilter.ts`, применён на `/state/query`, `/state/snapshot`,
    `/state/changes` (пересборка `payload_json`) и `/row-history` (редактирование до подсчёта
    `changed_keys`). Чужая строка оператора ⇒ `birth_date`/`hire_date` = `null`; своя строка и
    не-операторские роли не трогаются. Грабля M283 закрыта этим PR.
  - `employees:get` — один путь чтения: EAV + overlay (`getEntityDetails`), реплика только как фолбэк;
    пустая карточка для deferred-create (раньше реплика отдавала только HR-колонки и сохранение
    затирало custom).
  - `employees:card:save` добавлен в `sectionGate` (`PREFIX_RULES` → `people`, `WRITE_CHANNELS`).
  - `syncRejected.ts`: `forbidden:frozen_eav_attr:*` читается как «поле переехало в строгую таблицу —
    обновите программу, повтор не поможет». Кнопка «Отбросить» для `attribute_values` **не** делалась —
    [pending/knopka-otbrosit-dlya-attribute-values-ne-sdelana-b6-1c.md](pending/knopka-otbrosit-dlya-attribute-values-ne-sdelana-b6-1c.md).
  - Новый сторож `electron-app/src/main/services/employeeCardRead.guard.test.ts`.
- **Решения владельца по B6.1c (31.12.2026) и read-only замер прода** —
  [`council/2026-12-31-b6-1c-employee-writers/40-owner-decisions.md`](council/2026-12-31-b6-1c-employee-writers/40-owner-decisions.md),
  отчёт — [`evidence/2026-12-31-b6-1c-prod-probe/report.md`](evidence/2026-12-31-b6-1c-prod-probe/report.md):
  (1) не-ключевые HR-поля после флипа пишутся **только через серверную дверь**, офлайн-запись
  теряется осознанно; (2) флип B6.1c-1 — **после 426-порога парка**; (3) замер прода сделан:
  активный парк 7 дней — 13 машин (все ≥ 3.173.0), 30 дней — 26, всего строк `client_settings` 110;
  447 живых сотрудников / 8909 строк атрибутов; строгой `employees` на проде нет; HR-атрибуты за
  30 дней менялись 147 строками за три дня; серверных таблиц отклонённых строк нет, все
  `attribute_values` в `synced`.
- **Совет по порогу 426 и cold rebuild (31.12.2026, тройка + скептик)** —
  [`council/2026-12-31-b6-426-park-threshold/`](council/2026-12-31-b6-426-park-threshold/):
  порог B6.1c-1 — **факт по версии сборки**, а не новый гейт (замер `client_settings` после релиза с
  B6.1a–c0); сегодняшний 426 протокольный и порогом служить не может (на проде `SYNC_V2_ENFORCE=1`,
  0 попаданий за 14 дней). Порядок до флипа: expand `0166`–`0177` → релиз B6.1a–c0 → замер → флип
  одним окном; `0178` не в репозиторий до зелёного порога, снапшот БД до `0178` обязателен. Cold
  rebuild как общее предусловие не нужен, только новой сборкой. **Найдена грабля M284:** полный pull
  не чистит строгие реплики. Клиент: 426 → состояние `upgrade_required` + плашка (сигнал, не барьер).
  Вынесено владельцу: судьба неактивных машин; нужен ли барьер на двери записи (по коду 426 на push
  оставляет строки `pending` — `syncService.ts:6958-7148`) — **решено 31.12.2026, см. ниже**.
- **Решения владельца 31.12.2026 по порогу 426** (записаны в план B6, §«Порог B6.1c-1»): (1) потерю
  офлайн-очередей неактивных машин принимаем; (2) барьер 426 на `POST /tx/submit` и (3) плашку
  `upgrade_required` строим вместе с релизом B6.1a–c0; (4) M284 — отдельным PR. Все четыре сделаны.
- **M284 починена (PR #2669, `1e5efb89`):** полный pull чистит все server-managed (pull-only) таблицы
  контракта (список — из `SYNC_TABLE_OWNERSHIP` + `SyncTableRegistry`, модуль `fullPullPreClean.ts`);
  таблицы с клиентским push не трогаются. Сторожа — `fullPullPreClean.guard.test.ts` и
  `serverManagedSnapshotCoverage.guard.test.ts`.
- **Барьер 426 и плашка `upgrade_required` (PR #2670, `228c6559`):** сервер отказывает на
  `POST /tx/submit` **до** `applyLedgerTxs` по порогу `SYNC_WRITE_MIN_CLIENT_VERSION` (по умолчанию
  выключен); клиент на 426 ставит постоянное состояние `sync.upgradeRequired`, строки остаются
  `pending`, в `App.tsx` — плашка «Требуется обновление». Пункт `docs/pending/` закрыт.
- Read-only замер прода 31.12.2026 — [`evidence/2026-12-31-b6-1c-prod-probe/report.md`](evidence/2026-12-31-b6-1c-prod-probe/report.md).
- **Письмо brain `2026-12-31-tokenharbor-allowance-contract` обработано 01.01.2027:** не подходит —
  ключей TokenHarbor не берём (0 совпадений в репо), пул Кармана только по MiniMax-контракту; ответ —
  [`mailbox/to-brain/2027-01-01-tokenharbor-not-applicable.md`](../mailbox/to-brain/2027-01-01-tokenharbor-not-applicable.md).

## Следующий шаг

**B6.1c — писатели и заморозка EAV `employee`.** Совет 31.12.2026 разделил шаг на два PR
([`council/2026-12-31-b6-1c-employee-writers/99-verdict.md`](council/2026-12-31-b6-1c-employee-writers/99-verdict.md)):
**B6.1c-0 — сделан и слит (PR #2666, `b1f57f14`)**; **B6.1c-1** — необратимый флип одним релизом:
серверная дверь `employeeStrictService` с правами по полям, перевод всех писателей HR-кодов, ветка
`employee` в `softDeleteEntity`, миграция `0178` со снятием триггеров зеркала, `employee` в
`FROZEN_EAV_ATTRS`; `attachments`/`gender`/auth/custom остаются в EAV.
**Решения владельца 31.12.2026 приняты:** дверь серверная pull-only (офлайн-запись не-ключевых
HR-полей теряем), флип — **после 426-порога парка**, замер прода разрешён и сделан.
**Порог оформлен советом 31.12.2026** ([`council/2026-12-31-b6-426-park-threshold/99-verdict.md`](council/2026-12-31-b6-426-park-threshold/99-verdict.md)):
порог = факт по версии сборки (read-only замер `client_settings` после релиза с B6.1a–c0), новый гейт
не пишем; при отставших — `minVersion` в существующем `forcedUpdate`. **До флипа:** expand-деплой
`0166`–`0177` → релиз с B6.1a–c0 → замер → флип одним окном; `0178` в репозиторий не класть до
зелёного порога, снапшот БД до `0178` обязателен. **Решения владельца 31.12.2026 приняты:** неактивные
машины — потерю офлайн-очередей принимаем; барьер 426 на `POST /tx/submit` и плашка `upgrade_required`
**построены и слиты** (PR #2670, `228c6559`; порог — `SYNC_WRITE_MIN_CLIENT_VERSION`, по умолчанию
выключен; включать только после релиза с B6.1a–c0 и замера парка); M284 починена (PR #2669, `1e5efb89`).
Осталось в `docs/pending/`: выход для карантинных `attribute_values` и остаток M284 по таблицам
с клиентским push. **Стенд 31.12.2026:** дверь 426 по HTTP 5/5, клиентский смоук (426 →
`upgrade_required` → строка осталась `pending` → плашка) —
[`evidence/2026-12-31-b6-426-stand-check/report.md`](evidence/2026-12-31-b6-426-stand-check/report.md);
M284 на стенде — 8/8 (удалённая строка не переживает `force_full_pull`, черновик переживает) —
[`evidence/2026-12-31-m284-full-pull-preclean/report.md`](evidence/2026-12-31-m284-full-pull-preclean/report.md);
CDP на PC79 — `MATRICA_CDP_USER_DATA_DIR` + `--noSandbox`, адрес API проверять до прогона
([`machines/parts/PC79/electron.md`](machines/parts/PC79/electron.md)). Порог на проде — только после
релиза с B6.1a–c0 и замера парка.
`sectionGate`/membership — после 426. Далее B6.2–B6.5.
B5d закрыт (#2658) — новых читателей EAV `department` не заводить.

## Контекст

- План B5: [`plans/track-b-b5-b6-design-2026-12.md`](plans/track-b-b5-b6-design-2026-12.md) §1.4, §2.
- План B6: [`plans/b6-eav-sync-cutover-2026-12.md`](plans/b6-eav-sync-cutover-2026-12.md).
- PR нитки: #2666 (`b1f57f14`), #2667 (`8fed074a`), #2668 (`bafa8b2a`), #2669 (`1e5efb89`, M284),
  #2670 (`228c6559`, барьер 426 + плашка `upgrade_required`) и #2671 (docs: точность handoff +
  отчёт стендовой проверки двери 426) слиты в `main`.
- Прод: v3.176.0; миграции `0166`–`0177` на прод не накатывались.

## Не забыть

- **`tool_catalog`** остаётся EAV-карточкой-источником позиции номенклатуры; `directory_tools` —
  зеркало. Фото/вложения инструмента (`photos`, `attachments`) остаются в EAV.
- **6 «призрачных» строк `warehouse_ref`** в EAV на проде не удалялись — только выведены из
  клиентских путей и заморожены. Удаление/архивирование — отдельным решением владельца.
- **Generic `AdminPage`** для замороженных типов (service, nomenclature_group, unit,
  stock_write_off_reason, warehouse_ref, tool, tool_property) на сохранении получает
  `forbidden:frozen_eav_attr:*` — generic-редактор не переводился.
- **`warehouseService.ts:2155-2199`** вставляет directory-строки без `syncStatus`
  (default `'synced'`), а публикатор берёт только `!= 'synced'` — проверить отдельно.
- **`department`:** имя и код живут в `directory_departments`, вложения — в EAV (2 строки на проде);
  дверь `/departments` — только суперадмин, как и прежнее EAV-правило.
- **`employees` (B6.1a):** auth/настройки — в `users`/`user_credentials`/`user_section_access`/
  `user_settings`; `employees` — только HR-поля, пока pull-only; push и заморозка — B6.1c.
- **Мягкий диалог дублей** в `SimpleMasterdataDetailsPage` всё ещё читает EAV; жёсткий дубль
  отбивает дверь услуг. Кандидат на отдельную нитку.
