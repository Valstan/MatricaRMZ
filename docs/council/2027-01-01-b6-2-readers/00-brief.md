# Бриф: B6.2 — читатели уже мигрированных доменов

**Дата:** 2027-01-01 · **Режим:** полный совет · **Ведёт:** MiniMax Code (координатор)
**Зона задачи:** отчёты · карточка двигателя · платежи договоров · вложения · серверные читатели (AI/аудит/deleted)
**Советники:** `sync` · `schema` · `cards` · `client` · `necessity` (скептик) + 5 разведчиков

**Первая линза — глобальные обработчики:** готовые модули найдены, новый писать не нужно — см.
[`05-global-lens.md`](05-global-lens.md).

**Решение, которое принимается:** что именно из B6.2 можно и нужно сделать **сейчас в `main`** — обратимо,
без релиза и без прода, — а что является флипом, привязанным к 426-порогу парка и релизу; и как поступать с
дырами (коды без строгих колонок, `part`/`product`/`part_engine_brand`, вложения).

## Что уже известно (факты, не мнения)

| Факт | Источник |
|---|---|
| Снапшот отчётов строится из четырёх EAV-таблиц; строгие оверлеи есть только для `department` и `employee` | `electron-app/src/main/services/reports/context.ts:204-313, 260-279, 280-306` |
| Через снапшот читаются 10 EAV-типов; у `engine`/`contract`/`counterparty`/`engine_brand` часть кодов строгими колонками не покрыта (`engine_phase`, `defect_date`, `acceptance_at`, `counterparty_id`, `status`, `engine_count_total`, `contract_amount_rub`, `short_name`, `code`, `display_name`, `contact_person`) | [`06-scout-reports-snapshot.md`](06-scout-reports-snapshot.md) §3–§5 |
| `part`, `part_engine_brand`, `product` строгих клиентских реплик не имеют вовсе | [`06-scout-reports-snapshot.md`](06-scout-reports-snapshot.md) §4 |
| Три отчётных читателя ходят в EAV напрямую, мимо снапшота (`parts_demand`, `defectSupply`, `periodStagesByLink`) | `reports/presets/warehouse.ts:94-97`; `services/reportService.ts:218-225, 551-568` |
| Карточка двигателя: EAV — база, строгая реплика перекрывает 62 кода только по свежести; только в EAV живут `defect_date`, `shipping_date`, `is_scrap`, три атрибута вложений, `engine_reservation`, `engine_phase` | [`07-scout-engine-cards.md`](07-scout-engine-cards.md) §1–§3 |
| Гейт «утильный не начинает ремонт» и гейт дубля номера читают **только EAV** | `engineScrapStageGateService.ts:47-52,79-114`; `engineService.ts:2018-2046` |
| `repairStageService.clearEngineScrapFlag` пишет EAV-флаги напрямую, мимо гейта `setEngineAttribute` | `repairStageService.ts:410-450` |
| Платежи: EAV-фолбэк по свежести (`eav.updatedAt > strict.maxUpdatedAt`); запись — только strict | `contractPaymentsReplica.ts:32-61,118-119,150-277` |
| Вложения — JSON `FileRef[]` в EAV или в строгих JSON-колонках; таблицы-связи «карточка ↔ файл» нет; права на файл выводятся сканированием JSON | [`09-scout-attachments.md`](09-scout-attachments.md) §1, §3 |
| Строгие колонки под вложения уже есть у `employees`, `erp_production_programs`, `erp_engine_inventory_lines`, `directory_parts`; у `erp_contracts`, `erp_counterparties`, `directory_services`, `erp_tool_instances`, `directory_departments`, `erp_engine_cards` — нет | [`09-scout-attachments.md`](09-scout-attachments.md) §4 |
| `fileAccessService` не упоминает `employees.attachments_json` и `erp_engine_inventory_lines.photos_json` — файлы, привязанные только к этим колонкам, по коду доступа не найдутся | `backend-api/src/services/fileAccessService.ts:188-323` (отсутствие упоминаний) |
| Сервер читает EAV замороженных доменов во многих местах (AI-инструменты, аналитика выпуска, `engineNumberGuard`, `engineDedupeService`, `servicePricingService`, `ledgerAuthzGuard` для `ui_screen.section_id`, deleted-readers) | [`10-scout-server-readers.md`](10-scout-server-readers.md) §5 |
| AI-инструменты `execute_safe_sql` и `proposeSql` разрешают прямые SELECT по четырём EAV-таблицам | `services/ai/llmTools.ts:713-799`; `services/ai/analyticsService.ts:62-87,177-219` |
| Заморозка EAV: `employee` в `FROZEN_EAV_ATTRS` не входит; `engine_phase`, `engine_reservation`, вложения и `part_ids` — не заморожены | `shared/src/domain/eavFreeze.ts:16-127` |

## Ограничения

- **Слово владельца 01.01.2027: без релиза и без затрагивания прода.** Прод — только read-only (уже сделан
  31.12.2026); миграции `0166`–`0177` на прод не накатывались.
- `0178` в репозиторий не класть до зелёного порога (совет 31.12.2026); любые **новые** миграции — отдельный
  вопрос к `schema` (грабля **M258**: мигратор выбирает по слоту/хэшу, а не по времени).
- PR-only flow, squash-мерж, гейты зелёные; правки `docs/` — до прогона гейтов.
- Функциональность не убывает; офлайн-работа оператора и гейт дублей не теряются молча.
- EAV остаётся в синке (B6.4 не начат) — снимать EAV из `SyncTableName` в этом шаге нельзя.
- Порог 426 (`SYNC_WRITE_MIN_CLIENT_VERSION`) на проде выключен; включать только после релиза и замера парка.
- Необратимое решает владелец; совет не делает прод-операций.

## Бюджет совета

5 советников (`sync`, `schema`, `cards`, `client`, `necessity`), ответ каждого ≤1 страницы по контракту
протокола §6, с обязательными `dimensions_done` / `dimensions_failed`. Разведка уже сдана пятью файлами
(`06`–`10`) и в бюджет не входит.

## Критерий успеха совета

Вердикт, по которому завтра можно писать код: (1) перечень подшагов B6.2 с пометкой «обратимо сейчас» /
«только после 426-порога и релиза»; (2) решение по дырам — какие коды обязаны получить строгие колонки, а какие
остаются в EAV осознанно и до какого шага; (3) решение по вложениям — колонки или отдельный механизм; (4) что
делать с серверными stale-чтениями и AI-инструментами. Проверка, отличающая правду от догадки: каждый пункт
опирается на `файл:строка` из разведки, а «обратимо» означает, что шаг можно откатить одним revert'ом без
обратного бэкфилла данных.
