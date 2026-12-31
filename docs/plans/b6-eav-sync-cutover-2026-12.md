# B6 — вывод четырёх EAV-таблиц из синка: план и предусловия

**Статус:** ACTIVE — проектирование (план подготовлен 31.12.2026 после закрытия B5d).
**Мандат:** D-281; решения владельца 29.12.2026: принуждение парка — **426 + cold rebuild** только отставшим;
таблицы EAV в PG — **остаются архивом**, удаление отдельным решением позже.
**Опора:** [`track-b-b5-b6-design-2026-12.md`](track-b-b5-b6-design-2026-12.md) §2;
[`matrica-v4-kickoff-2026-08.md`](matrica-v4-kickoff-2026-08.md) этап 6;
[`council/2026-12-29-track-b-finish/99-verdict.md`](../council/2026-12-29-track-b-finish/99-verdict.md).
**Приложение:** [`b6-eav-readers-appendix-2026-12.md`](b6-eav-readers-appendix-2026-12.md) — полный скан файлов и прод-замер типов.

## 1. Цель и границы

Снять `entity_types`, `entities`, `attribute_defs`, `attribute_values` из `SyncTableName` и журнала/синка:
клиенты больше не получают EAV-таблицы, серверные EAV-таблицы остаются архивом в PG, приложение v3 и
Matrica4 читают строгие таблицы. Цель — предусловие Ф2 «Матрицы 4» (этап 6 трека B).

В этот проект **не входит**: удаление EAV-таблиц из PG, перенос v4-ядра в MatricaRMZ, эмуляция
старых клиентов после принудительного обновления.

## 2. Проверка предусловий на 31.12.2026

| Предусловие (§2 плана) | Статус | Факт |
|---|---|---|
| B5 закрыт | ✅ | B5a-2…B5d в `main`: #2644–#2658; EAV-коды мигрированных типов заморожены |
| все оставшиеся EAV-типы определены | ❌ | в EAV живы 41 тип, включая `employee` (447 сущностей / 9521 атрибут), `part`, `product`, `engine_brand`, `section` и десятки легаси-типов; см. §3 |
| парк на сборке со строгими репликами | ⚠️ | активные клиенты: 7 дней — 13 машин, все ≥ 3.170.0; 30 дней — 26 машин, все ≥ 3.135.0. В полном списке есть неактивные версии < 3.58.0 (до реплики), их закрывает только 426/cold rebuild |
| подтверждённый список читателей EAV-таблиц | ✅/⚠️ | список собран (49 файлов клиентского main + 131 серверный файл, приложение A/B); **читатели не переведены** — это работа B6.1–B6.3 |
| план 426-принуждения и cold rebuild | ❌ | механика 426 уже есть, но порог/последовательность для B6 и cold rebuild отставшим нужно оформить до B6.4 |

**Вывод:** B6 нельзя начинать с удаления EAV из синка. Ближайшие шаги — перевести оставшихся
клиентских читателей и определить судьбу оставшихся EAV-типов; EAV-архив в PG этому не мешает.

## 3. Что реально лежит в EAV (прод, read-only 31.12.2026)

Таблицы: `entity_types` — 247 строк (288 КБ), `entities` — 6229 (4496 КБ), `attribute_defs` — 329 (760 КБ),
`attribute_values` — 61 181 (26 МБ). Полная таблица по типам — приложение C.

- **Есть строгая цель, EAV заморожен, но клиентские читатели ещё не все переведены:** `engine` (2663 жив.),
  `service` (368), `contract` (87), `customer` (66), `department` (23), `unit` (29), `nomenclature_group` (22),
  `stock_write_off_reason` (6), `tool` (2), `tool_property` (4), `warehouse_ref` (6), `position_ref` (109),
  `category` (1), `ui_screen` (2). Сюда же относятся клиентские фолбэки строгих реплик (engineCardsReplica,
  contractPaymentsReplica, reports snapshot, section membership).
- **Строгая цель есть, но тип не заморожен / читатели не добиты:** `engine_brand` (76), `part_engine_brand` (707;
  по PROJECT_STATE — мёртвая EAV-связка), `part` (130), `product` (85), `engine_brand_group` (5),
  `nomenclature` (2), `product_item` (1), `tool_catalog` (3), `izdelie` (2). Требуется решение: добежать до
  строгой таблицы или объявить v3-only.
- **Строгой цели нет (блокер B6):** `employee` (447 / 9521 — HR-карточка), `section` (12), `payroll_item` (7),
  `workshop_ref` (7), `cost_center` (5), `machine_operation` (5), `storage_zone` (5), `supplier_ref` (3),
  `nomenclature_property` (30), `nomenclature_template` (11), `postavschik` (2), `store` (2), `engine_node` (1),
  `link_field_rule` (1), `nomenclature_item_type` (1), `system_container_work_orders` (1), `work_order` (1),
  `workshop` (1), `ui_supply_request` (0 жив.), `part_template` (0 жив., 158 удалённых).
- **Остатки атрибутов в EAV у уже мигрированных типов:** `attachments` / `has_files` / `photos` / `part_ids` и
  аналогичные вложения (`service`, `tool`, `department`, `customer`, `contract`, `engine`, …). Пока они в EAV,
  снятие EAV из синка их потеряет — их надо мигрировать в строгие таблицы/отдельный механизм или осознанно
  оставить только серверными (решение владельца).

## 4. Подтверждённый список читателей локальной реплики

Полный перечень файлов и счётчиков — приложение A (клиентский `src/main`, 49 файлов) и B (серверный `src`,
131 файл). Клиентские группы:

| Группа | Файлы (примеры) | Что читает | Что делать |
|---|---|---|---|
| Синхронизация/протокол | `syncService.ts`, `sync/errorRecovery.ts`, `localPending.ts`, `pushBudget.ts`, `queueCoverage.ts`, `sync/types.ts` | сами четыре EAV-таблицы | снять в B6.4 вместе с контрактом |
| Отчёты/снапшот | `reports/context.ts`, `reports/presets/warehouse.ts`, `reportService.ts`, `report presets` | все EAV-типы через `loadSnapshot` | B6.2: снапшот из строгих таблиц; `employee` — после B6.1 |
| Двигатели | `engineService.ts`, `engineCardsReplica.ts`, `engineDataImportLookupService.ts`, `engineExactLookupService.ts`, `engineNumberSuggestionService.ts`, `engineScrapStageGateService.ts`, `engineBulkIntakeService.ts`, `engineReservationClient.ts`, `scrapCriterionService.ts`, `repairStageService.ts`, `checklistService.ts`, `operationService.ts`, `workOrderService.ts`, `fileSearchReferenceService.ts`, `cardContentSearchService.ts` | EAV-подложка/фолбэк карточки двигателя | B6.2: строгий `erp_engine_cards`, снять EAV-фолбэки |
| Сотрудники/HR | `employeeService.ts`, `ipc/sectionGate.ts`, `ipc/register/employees.ts` | EAV `employee`, `section_access` (переходный фолбэк) | B6.1: строгая HR-таблица; `sectionGate` — после 426 |
| Склад/справочники | `erpService.ts`, `warehouseLookupsReplica.ts`, `toolsService.ts`, `supplyRequestService.ts`, `directory*Replica.ts` | EAV-остатки (`attachments`, `photos`, `part_ids`), синонимы/типы | B6.2/B6.3: строгие таблицы, вложения отдельно |
| Generic Admin/сущности | `entityService.ts`, `ipc/register/admin.ts`, `adminService.ts` | любые EAV-типы, включая оставшиеся | B6.3: закрыть оставшиеся типы в AdminPage/пресете |
| Прочее | `clientAdminService.ts`, `productItemsService.ts`, `ipc/register/*` | точечные EAV-чтения | разобрать в B6.2/B6.3 |

Серверные читатели (приложение B) не блокируют вывод EAV из **синка**, пока таблицы остаются архивом в PG,
но для замороженных доменов они уже сейчас обязаны читать строгие таблицы (иначе читают stale EAV); это
проверять по домену в B6.1–B6.3, а не откладывать на B6.4.

## 5. Предлагаемые этапы

1. **B6.0 — план и инвентаризация (этот PR).** Ничего не меняет в поведении; фиксирует список и развилки.
2. **B6.1 — HR-карточка (`employee`).** Спроектировать строгую таблицу сотрудника (id = `entities.id`) и
   перевести на неё `employeeService`, `employeeAuthService` (профильные/auth-поля), отчёты, AdminPage,
   `employeeDedupe`/`employeeMerge`, `sectionGate`; `erp_employee_cards` остаётся зеркалом СИЗ (не источник
   HR-карточки). Закрывает главный блокер B6 и снимает EAV `employee`.
   **B6.1a (сделано 31.12.2026, PR #2660):** `employees` с полями HR-карточки (ФИО, роль, статус, даты,
   табельный, цех/подразделение/категория, переводы/вложения JSON, размеры СИЗ, мессенджеры),
   миграция `0177` с бэкфиллом и триггерами EAV→employees, pull-only синк, публикатор
   `toEmployeeInput`, клиентская реплика; auth/настройки остаются в строгих
   `users`/`user_credentials`/`user_section_access`/`user_settings`. EAV `employee` пока источник
   правды; читатели и писатели — B6.1b/c.
   **B6.1b-1 (сделано 31.12.2026, PR #2661):** клиентская карточка/список сотрудников читают `employees`:
   `employeeReplica` (реплика + локальное зеркало EAV→employees после записи), `listEmployeesSummary`,
   `employees:get`; при пустой/отсутствующей строгой реплике — переходный фолбэк на EAV.
   **B6.1b-2 (PR #2662):** reports snapshot (`loadSnapshot`) заменяет EAV-сотрудников строгой
   `employees`, login подмешивает из `users`, legacy-атрибуты сохраняет до B6.1c.
   **B6.1b-3a (серверные читатели HR-полей):** новый `employeeStrictReadService`
   (`getStrictEmployee` / `getStrictEmployeesByIds` / `listLiveStrictEmployees` /
   `listDeletedStrictEmployeeIds`, `null` при отсутствующей/пустой строгой таблице ⇒ читатель
   падает на EAV) и перевод на него: `employeeAuthService` (`listEmployeesAuth`,
   `getEmployeeAuthById`, `getEmployeeProfileById` — HR из strict, `system_role` raw и
   `chat_display_name` остаются в EAV), `employeeMergeService` (индекс ФИО),
   `importEmployeesCsv` (поля матчинга; `values` для apply остаются EAV),
   `ppeEmployeeMirror.loadDirectoryEmployees`, `ppeOrderNormsService.loadEmployeeRequisites`
   (`gender` остаётся в EAV — колонки нет), `ppeCardsOverview.loadSizes`,
   `timesheetService.resolveEmployeeNames`, `llmTools.getOrganizationStructure`,
   скрипты `addWorkshopEmployees` / `backfillEmployeePositions`. Побочный эффект:
   `lastPositionTransfer` в личной карточке СИЗ начал видеть переводы (EAV-путь отдавал
   строку разобранного массива и молча терял их).
   Осталось в B6.1b-3: `sectionGate` — после 426. Затем B6.1c — писатели и заморозка EAV.
   **B6.1b-3c (клиентские читатели):** `employeeReplica` получил `listEmployeeRowsReplica`,
   `getEmployeeRowReplica`, `getEmployeeRowsByIdsReplica`, `employeeDisplayNameFromRow`,
   `overlayEmployeeAttributes`; на строгую реплику переведены `entityService`
   (`listEntitiesByType`, `listEntitiesByTypeWithAttrs`, `getEntityDetails`,
   `getEntityDisplayName` — generic AdminPage и `erpService.localMasterdataOptions('employee')`),
   `cardContentSearchService` (поиск по содержимому карточек), `fileSearchReferenceService`
   (подписи ссылок), `toolsService` (`getUserDepartmentId`, `getEmployeeNamesById`,
   `listEmployeesForTools`), `supplyRequestService.getUserEmployeeProfile`.
   Переходный фолбэк на EAV сохранён везде (нет таблицы/строки ⇒ старый путь).
   **B6.1c — совет 31.12.2026** ([`council/2026-12-31-b6-1c-employee-writers/99-verdict.md`](../council/2026-12-31-b6-1c-employee-writers/99-verdict.md)):
   шаг делится на **B6.1c-0 (обратимая подготовка)** и **B6.1c-1 (необратимый флип, один релиз)**.
   - **B6.1c-0 (PR #2666):** колонковый редактор приватности pull для `employees` (`birth_date`/`hire_date`
     чужих сотрудников уезжали в реплику — `pullReadFilter.ts:134`, грабля M283): правило
     `redactHrSensitiveEmployeeColumns` в `shared/src/domain/employeeAttrVisibility.ts` + `makePullRowRedactor`
     на всех четырёх pull-поверхностях (`/state/query`, `/state/snapshot`, `/state/changes`, `/row-history`);
     один путь чтения карточки (EAV + overlay, реплика только фолбэк — `employees:get` терял
     `login`/`system_role`/custom, а форма писала custom обратно); `employees:card:save` в `sectionGate`
     (`PREFIX_RULES` + `WRITE_CHANNELS`); честная подпись отказа `forbidden:frozen_eav_attr:*` старому
     клиенту. **«Отбросить» для `attribute_values` не сделано** — осознанное сужение вердикта, пункт
     [pending/knopka-otbrosit-dlya-attribute-values-ne-sdelana-b6-1c.md](../pending/knopka-otbrosit-dlya-attribute-values-ne-sdelana-b6-1c.md).
     Сторож `employeeCardRead.guard.test.ts` держит правило, редактор на четырёх поверхностях, порядок
     чтения и канал в гейте.
   - **B6.1c-1:** серверная дверь `employeeStrictService` + роут (образец
     `directoryDepartmentStrictService`), права по каждому полю на сервере; перевод всех писателей
     HR-кодов (включая прямой `upsertAttrValue` в `employeeAuthService`, `mergeEmployees` с
     `merged_into`, `employeeMergeService`, `adminUsers`/`auth`, импорт CSV, сид-скрипты); ветка
     `employee` в `softDeleteEntity`; клиент — `saveEmployeeCardGated` делит поля по
     `isFrozenEavAttr('employee', code)` и пишет HR одним запросом; миграция `0178` (снятие
     `trg_mirror_employees_entity` / `trg_mirror_employees_attr` и трёх функций); `employee` в
     `FROZEN_EAV_ATTRS`. Всё — в одном релизе: полузамороженного состояния не оставлять.
   - **Остаётся в EAV осознанно:** `attachments` (исключить из строгого overlay), `gender`, auth-коды,
     `section_access`, custom-атрибуты. **Вне шага:** полный репойнт ссылок на сотрудника в строгих
     таблицах (`ppe_*`, `timesheets`), уникальный индекс `personnel_number` в `employees`.
   - **Решения владельца 31.12.2026** ([`council/2026-12-31-b6-1c-employee-writers/40-owner-decisions.md`](../council/2026-12-31-b6-1c-employee-writers/40-owner-decisions.md)):
     не-ключевые HR-поля (размеры СИЗ, `workshop_id`, `department_id`) после флипа пишутся **только
     через серверную дверь** — офлайн-запись теряется осознанно, push-by-right с колонковыми
     backstop'ами не делаем; **флип B6.1c-1 — после 426-порога парка**; read-only замер прода
     разрешён и сделан ([`evidence/2026-12-31-b6-1c-prod-probe/report.md`](../evidence/2026-12-31-b6-1c-prod-probe/report.md)):
     активный парк 7 дней — 13 машин (все ≥ 3.173.0), 30 дней — 26; HR-атрибуты сотрудников за
     30 дней менялись 147 строками за три дня; серверных таблиц отклонённых строк нет, все
     `attribute_values` в `synced`; строгой `employees` на проде ещё нет.
   - **Порог B6.1c-1 (совет 31.12.2026,** [`council/2026-12-31-b6-426-park-threshold/99-verdict.md`](../council/2026-12-31-b6-426-park-threshold/99-verdict.md)**):**
     порог — это **факт по версии сборки**, а не новый гейт: после релиза с B6.1a–B6.1c-0 делается
     read-only замер `client_settings` (все ли активные за 7 дней машины ≥ версии релиза); отставших
     нет ⇒ флип разрешён. Сегодняшний 426 протокольный (`sync_protocol_version < 2`) порогом служить
     не может — его проходит весь парк (на проде `SYNC_V2_ENFORCE=1`, 0 попаданий за 14 дней). Если
     отставшие остались — `minVersion` параметром существующего правила
     `shared/src/domain/forcedUpdate.ts` + `forcedUpdateService` (команда `reinstall` уже есть).
     **Порядок до флипа:** expand-деплой `0166`–`0177` → релиз с B6.1a–c0 → замер порога → флип одним
     окном (код-заморозка + `0178`). `0178` **не** кладём в репозиторий до зелёного порога (прод
     отстаёт на `0166`–`0177`, `db:migrate` накатит обе одной пачкой); снапшот БД до `0178`
     обязателен — отката «вниз» без обратного бэкфилла `employees → EAV` нет. Cold rebuild как общее
     предусловие не нужен (активный парк доберёт `employees` журналом дырок), но только новой сборкой;
     находка про чистку строгих реплик — грабля **M284**. Механика 426/cold rebuild для **B6.4** этим
     не отменяется.
   - **Решения владельца 31.12.2026 по итогам совета о пороге:**
     (1) **неактивные машины парка** (не видны месяцами; 46 строк `client_settings` не видны > 90 дней)
     — **потерю их офлайн-очередей принимаем**, заранее рассылать `reinstall` и вводить `minVersion`
     ради них не будем; пункт закрыт и из `PENDING_FOLLOWUPS` выписан;
     (2) **барьер 426 на двери записи `POST /tx/submit`** — строим **вместе с релизом B6.1a–c0**;
     порог включается переменной окружения и по умолчанию выключен (иначе текущий активный парк
     3.173–3.176 перестанет писать);
     (3) **плашка «требуется обновление»** (состояние `upgrade_required`) в клиенте — делаем в том же
     релизе B6.1a–c0;
     (4) **грабля M284** — починена отдельным PR: перед холодным снапшотом чистятся все server-managed
     (pull-only) таблицы контракта (`electron-app/src/main/services/sync/fullPullPreClean.ts`),
     таблицы с клиентским push не трогаются (остаток — в `docs/pending/`).
   - **Барьер и плашка построены (PR `feat/b6-write-door-version-gate`, 31.12.2026):**
     - Сервер: `backend-api/src/services/sync/clientVersionGate.ts` — порог
       `SYNC_WRITE_MIN_CLIENT_VERSION` (**по умолчанию выключен**; мусор в переменной порог не
       включает и пишет предупреждение). Отказ на `POST /tx/submit` — **426 до `applyLedgerTxs`**,
       тело `{ error: 'upgrade_required', required_client_version, client_version }`; версии
       сравниваются `compareAppVersion` (эпохи нумерации), клиент без версии при включённом пороге
       получает отказ. Pull-поверхности порог не трогает.
     - Клиент: push называет `client_version`; 426 на push и на pull ставит постоянное состояние
       `sync.upgradeRequired` (в базе, переживает перезапуск; снимается само, когда версия программы
       сменилась). Строки при отказе остаются `pending` — ни `markPendingError`, ни карантин.
       Плашка «Требуется обновление» в `App.tsx` с кнопкой «Обновить сейчас»
       (`update:installNow` → `update:check`) — сигнал, а не барьер: офлайн-работа не блокируется.
     - Сторожа: `clientVersionGate.test.ts` + `clientVersionGate.guard.test.ts` (сервер),
       `upgradeRequired.test.ts` + `upgradeRequired.guard.test.ts` (клиент).
     - **Включать порог можно только после релиза с B6.1a–c0 и замера парка** — до этого он выключен.
   **B6.1b-3b (`employeeDedupeService`):** HR-коды (`full_name`, `personnel_number`, `role`,
   `hire_date`, `birth_date`, `merged_into`, …) в картах атрибутов `loadAttrs` /
   `loadAllEmployeeAttrs` берутся из строгой `employees` через `overlayStrictHrAttrs`
   (auth-коды и custom-атрибуты остаются в EAV; `mergeEmployees` остаётся EAV-писателем —
   он переносит и custom-атрибуты, а `merged_into` защищён `PROTECTED_CODES`).
3. **B6.2 — читатели уже мигрированных доменов.** Reports snapshot → строгие таблицы; снять EAV-фолбэки
   карточек двигателя, платежей, отчётов; перенести остатки `attachments`/`photos`/`part_ids` в строгие
   колонки или отдельный механизм; проверить серверные AI/audit/deleted-readers.
4. **B6.3 — определить оставшиеся EAV-типы.** По каждому типу из §3: мигрировать в строгую таблицу или
   объявить v3-only и убрать из клиентских экранов/AdminPage/пресетов; вычистить `masterdataClassicPreset`.
5. **B6.4 — вывод четырёх EAV-таблиц из синка.** `SyncTableName`/registry/ledger/pull/snapshot, клиентский
   sync-движок, серверные карты (`pgSyncTables`, `pullChangesSince`, guards), PG-миграция sync-колонок/архив,
   `SYNC_V2_ENFORCE`/426 и cold rebuild отставшим; M179 (старый клиент выбрасывает строки и сдвигает курсор) —
   принудительное обновление обязательно до/вместе с выкатом.
6. **B6.5 — снос переходных веток и приёмка.** `replicaMembershipRows`, `legacy_eav`, EAV-фолбэки строгих
   реплик, `pullReadFilter`/EAV-push-ветки после 426; wire-enums ledger/shared (осознанно оставлены до B6);
   проверка «ни один клиентский экран/отчёт/AI не читает EAV» повтором скана из приложения A.

## 6. Развилки для владельца

1. **HR-карточка (`employee`):** делать новую строгую таблицу `employees` (рекомендуется; `erp_employee_cards` —
   зеркало СИЗ с `attrs_json`, не канон HR) или расширять существующую? Кто источник правды для
   `role`/`department_id`/`section_access` после миграции?
2. **Оставшиеся EAV-типы:** какие из §3 мигрировать, а какие объявить v3-only и убрать из клиентских экранов?
   Без этого B6.4 нельзя начинать.
3. **Остатки вложений в EAV** (`attachments`, `has_files`, `photos`, `part_ids`): переносить в строгие
   таблицы/отдельный механизм или разрешить им остаться только на сервере (тогда клиент теряет их).
4. **426/cold rebuild:** порог версии и судьба неактивных клиентов < 3.58.0 (в полном `client_settings` есть
   такие, но они не виделись ≥ 30 дней; активный парк — ≥ 3.135.0).
5. **Серверные читатели EAV-архива** (AI, отчёты, аудит, скрипты): разрешено ли им читать архив после
   B6.4 или обязать перейти на строгие таблицы в том же проекте?
