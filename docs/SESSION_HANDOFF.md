# Session Handoff

> Стикер нитки: пишет закрывающая сессия, читает следующая. Всё, что не влезло, — в свой дом: [`PENDING_FOLLOWUPS.md`](PENDING_FOLLOWUPS.md), [`GOTCHAS.md`](GOTCHAS.md), [`plans/`](plans/), [`mailbox/`](../mailbox/), git log.

**Status:** ACTIVE — нитка «финиш трека B (B6.1a → B6.1c → B6.2–B6.5)», чтобы разблокировать Ф2 «Матрицы 4».
**Updated:** 2027-01-01 (MiniMax Code, PC79)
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

- **Совет B6.2 (01.01.2027, полный: `sync`, `schema`, `cards`, `client`, скептик `necessity` + 5 разведчиков)** —
  [`council/2027-01-01-b6-2-readers/`](council/2027-01-01-b6-2-readers/). Вердикт: B6.2 — четыре класса работ,
  в `main` без релиза и без прода делается только обратимая **B6.2-0**; план —
  [`plans/b6-2-readers-2027-01.md`](plans/b6-2-readers-2027-01.md), приём —
  [`intake/2027-01-01-b6-2-readers.md`](intake/2027-01-01-b6-2-readers.md).
- **B6.2-0 — читатели уже замороженных кодов (6 файлов кода + 3 файла тестов):** гейт дубля номера и точный
  поиск по внутреннему номеру видят строгую реплику `erp_engine_cards`; гейт утиля накладывает реплику поверх
  EAV; `clearEngineScrapFlag` пишет три замороженных флага через `saveEngineCardStrict` (EAV-ветка сохранена);
  `fileAccessService` получил ветки на `employees.attachments_json` и `erp_engine_inventory_lines.photos_json`;
  снапшот отчётов накладывает строгую карточку только по замороженным кодам `engine`. Миграций ноль, `0178`
  не тронута, откат — одним revert'ом. Новые тесты: 10 клиентских + 5 серверных; **8 из них падают без
  правки** (проверено `git stash`). Слито в `main` — PR #2676 (`1c2e9d00`), CI 11/11.

- **Стенд B6.2-0 (01.01.2027, не прод):** локальный PostgreSQL + `matricarmz_dev`, релиз не
  запускался. Сервер (доступ к файлам, ветки 8 и 9) — 14/14; клиент (карточка, отчёт, снятие утиля, гейт
  дубля) — 13/13 + UI 2/5. Стенд нашёл регрессию B6.2-0: удалённый двигатель оставляет живую строку
  `erp_engine_cards`, и строгие читатели видели его как живого (номер удалённой карточки нельзя было
  завести заново, точный поиск выдавал удалённый двигатель). Исправлено в том же PR: строгие ветки гейта
  дубля и точного поиска пропускают карточки удалённых сущностей (`isEntitySoftDeleted`), два новых
  теста падают без правки; правка перепроверена на том же стенде — 4/4. Отчёт —
  [`evidence/2027-01-01-b6-2-stand-check/report.md`](evidence/2027-01-01-b6-2-stand-check/report.md).
- **Стендовый паритет (не прод):** `engines:parity` на `matricarmz_dev` — 71 двигатель, все со строгими
  карточками, 2 расхождения: строгая карточка новее EAV по замороженному `shipment_invoice`.
- **Открытые пункты:** [`pending/b6-2-eav-fallback-payments.md`](pending/b6-2-eav-fallback-payments.md)
  (фолбэк платежей не снят), [`pending/b6-2-server-stale-readers.md`](pending/b6-2-server-stale-readers.md),
  [`pending/b6-2-orphan-strict-engine-cards.md`](pending/b6-2-orphan-strict-engine-cards.md) (строки-сироты
  `erp_engine_cards` после удаления двигателя — отдельный шаг).
- Прошлая сессия (B6.1c-0, M284, барьер 426, ответ brain про TokenHarbor) — в `git log` и теле PR #2666–#2675.

## Следующий шаг

**B6.2-0 — слит в `main`** (PR #2676, `1c2e9d00`); стендовая проверка 01.01.2027 пройдена, найденная
стендом регрессия исправлена (B6.2-0-1: строгие читатели уважают удаление двигателя).
Дальше — **B6.2-1** (снятие EAV-базы карточки/списка, EAV-подложки записи, renderer-фолбэка, новые колонки,
вложения и `part_ids`) — только после релиза и 426-порога; `part`/`part_engine_brand`/`product` — B6.3.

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
  #2670 (`228c6559`, барьер 426 + плашка `upgrade_required`), #2671–#2673 (docs: точность handoff,
  стенд по 426/плашке и по M284) и #2674 (ответ brain про TokenHarbor) слиты в `main`.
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
- **Очередь промтов КАРМАНА:** 01.01.2027 владелец велел архивировать пачку из 46 авто-событий;
  причины не устранены (баланс платного страхователя DeepSeek, пустота пула MiniMax) — события
  будут приходить снова.
