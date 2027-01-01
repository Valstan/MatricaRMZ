# Разведчик — карточка двигателя: EAV-база, строгая реплика, писатели

> Факты на 01.01.2027, только чтение. Пути — от корня репозитория.

## 1. Принцип чтения

EAV — **база**, строгая реплика накладывается поверх только по «свежести» и только по кодам из `CODE_TO_COL`:
`mergeStrictCardAttrs` — `electron-app/src/main/services/engineCardsReplica.ts:232-246`
(`if (!entry || strictUpdatedAt >= entry.updatedAt) out[code] = value`).
Строгая реплика не заменяет EAV, а перекрывает часть кодов.

## 2. Места и условия EAV-ветки

| Место | Условие EAV | Файл:строка |
|---|---|---|
| `getEngineDetails` (карточка) | EAV читается всегда как база; strict перекрывает код, если строка `erp_engine_cards` есть, не удалена и `strict.updatedAt >= eav.updatedAt`; коды вне `CODE_TO_COL` не перекрываются никогда | `engineService.ts:1983-1995,1999-2000`; `engineCardsReplica.ts:232-246,248-260` |
| `getEngineDetails`, нет `entities`-шелла | EAV не читается — только строгая реплика | `engineService.ts:1959-1966` |
| `listEngines` | EAV-скан всегда; strict подменяет только 9 identity-кодов и только при `strictTs >= cur.updatedAt`; остальные поля списка (`shipping_date`, `defect_date`, `workshop_id`, `scrap_reason`, `engine_note`, `attachments`, `repeat_arrival_flag`, `number_collision_flag`, `engine_reservation`, статус-флаги и даты) — **всегда EAV** | `engineService.ts:1366-1388,1483-1508,1290-1300` |
| `listEngines`: `engineKind`, `productType/Name`, `nomenclatureId` | EAV-фолбэка нет — только реплика | `engineService.ts:1737-1738,1789-1803` |
| `setEngineAttribute` (запись) | Замороженные коды (`isFrozenEavAttr('engine', code)`, 57 кодов) закрыты исключением; остальные пишут `attribute_values` | `engineService.ts:2317-2319,2361-2399` |
| `findEngineDuplicateByNumber` (гейт дубля номера) | **Только EAV** | `engineService.ts:2018-2046` |
| `readEngineCardEavBase` / `saveEngineCardStrict` | EAV-подложка читается при сохранении, если строгой строки ещё нет | `engineCardsReplica.ts:268-305,354` |
| `engineCardWrite.readEngineCardValues` (гейты карточки) | EAV — база всегда; strict поверх по не-null полям, без сравнения свежести | `engineCardWrite.ts:68-82` |
| IPC `engines:card:get` | Нет/удалена строка реплики → `row: null`, «EAV-фолбэк решает renderer» | `ipc/register/engineCards.ts:24-45`; тест `engineCards.test.ts:67` |
| Renderer `EngineDetailsPage` | `committedAttributes` = EAV-снапшот + strictOverlay; нет строки реплики → чистый EAV | `renderer/src/ui/pages/EngineDetailsPage.tsx:883-920,1242-1259` |
| `engineDataImportLookupService.findEngineIdsByNumber` | Обе ветки безусловны (EAV и strict) | `engineDataImportLookupService.ts:65-94,99-116,155` |
| `engineExactLookupService` | По номеру — EAV через `findEngineDuplicateByNumber`; по внутреннему номеру — **только EAV** | `engineExactLookupService.ts:53-101,108,134` |
| `engineNumberSuggestionService` | Читает оба источника всегда; побеждает более свежий `updatedAt` | `engineNumberSuggestionService.ts:61-65,79-121,169-175` |
| `engineScrapStageGateService.readEngineAttrs` (гейт «утильный не начинает ремонт») | **Только EAV**, без strict-фолбэка: `status_scrap_confirmed/rework_sent/rejected(+_date)`, `defect_date`, `engine_number` | `engineScrapStageGateService.ts:47-52,79-114,207-226,264` |
| `engineBulkIntakeService.loadEngineNumberIndex` | Сначала strict; EAV доливается только для id, которых нет в реплике | `engineBulkIntakeService.ts:195-231,233-262,101-145` |
| `engineReservationClient.applyReservationRow` | Локальная запись EAV-строки `engine_reservation` со `sync_status='synced'` | `engineReservationClient.ts:59-91` |
| `scrapCriterionService` (метка утили на **детали**) | **Только EAV** тип `part` | `scrapCriterionService.ts:175-221,288-307,382-415,426-442,468-498` |
| `repairStageService.clearEngineScrapFlag` | **Только EAV-запись** флагов `is_scrap`, `status_rejected`, `status_scrap_confirmed`, `status_rework_sent` напрямую, мимо гейта `setEngineAttribute` | `repairStageService.ts:410-450` |
| `checklistService` | EAV для типа `repair_checklist_template`; типа нет → статические шаблоны | `checklistService.ts:185-217,282-285` |
| `operationService` / `workOrderService` | EAV-атрибуты не читают (только `entities`/`entityTypes` для ссылок и touch `updated_at`) | `operationService.ts:25-33`; `workOrderService.ts:921-943` |
| `cardContentSearchService` | **Только EAV** по всем типам; для `employee` сверху строгая реплика | `cardContentSearchService.ts:63-84` |
| `fileSearchReferenceService.resolveReferenceLabels` | Сначала строгие таблицы; EAV — для id без строгой строки | `fileSearchReferenceService.ts:53-85,87-125` |

## 3. Атрибуты карточки двигателя, живущие только в EAV

`CODE_TO_COL` покрывает 62 кода (`engineCardsReplica.ts:22-88`); 57 из них — замороженный список
`ENGINE_CARD_EAV_CODES` (`shared/src/domain/eavFreeze.ts:18-73`); 5 кодов (`engine_kind`, `product_type`,
`work_kind`, `nomenclature_id`, `product_name`) в EAV никогда не жили.
`CODE_TO_COL \ FROZEN = {engine_kind, product_type, work_kind, nomenclature_id, product_name}`,
`FROZEN \ CODE_TO_COL = ∅`.

Только в EAV:

- `defect_date` — список и гейт (`engineService.ts:1291,1575-1580`; `engineScrapStageGateService.ts:49,226`).
- `shipping_date` — legacy-импорт, исторический фолбэк списка (`engineService.ts:1290,1569-1573`).
- `is_scrap` — legacy-флаг; список намеренно не читает (`engineService.ts:1816-1819`), `repairStageService` пишет в EAV.
- Вложения: `attachments`, `passport_attachments`, `reclamation_attachments` — осознанное исключение из
  EAV-freeze (`eavFreeze.ts:6-9`, `eavFreeze.test.ts:34-37`; `EngineDetailsPage.tsx:1924-1945,1967-1976,2138-2146`;
  `engineService.ts:1296,1610-1614`).
- `engine_reservation` — server-managed JSON резерва (`shared/src/domain/engineReservation.ts:19`;
  `engineService.ts:1299,1763`).
- `engine_phase` — серверный EAV-атрибут фазы (`backend-api/src/services/enginePhaseService.ts:20-21,77`).

## 4. Писатели EAV по двигателю

Клиент:

- `engineService.setEngineAttribute` — `engineService.ts:2308-2399`; дверь IPC `engine:setAttr`
  (`ipc/register/enginesOpsAudit.ts:120-123`).
- `EngineDetailsPage.saveAttr` — `attachments` (`:1926`), `passport_attachments` (`:1940`),
  `reclamation_attachments` (`:1971`); `ipc/fileSearch.ts:968` — `attachments`.
- `engineReservationClient.applyReservationRow` — `engineReservationClient.ts:59-91`.
- `repairStageService.clearEngineScrapFlag` — `repairStageService.ts:412-450` (мимо гейта).
- `scrapCriterionService` — EAV на типе `part` (`scrapCriterionService.ts:437,468-498`).
- `engineCardsReplica` / `engineCardWrite` EAV не пишут — только читают подложку.

Сервер:

- `engineReservationService` — `attribute_values` (`backend-api/src/services/engineReservationService.ts:148,158,188`).
- `enginePhaseService` — `attribute_values` (`engine_phase`; `enginePhaseService.ts:180,186,204`).
- `engineDedupeService.writeEngineAttr` — замороженные коды → `patchEngineCardStrict`, остальные → EAV
  (`engineDedupeService.ts:90-104`).
- `adminMasterdataService.setEntityAttribute` — гейт по паре (тип, код) (`adminMasterdataService.ts:1502`);
  незамороженные engine-коды (`attachments`, `defect_date`) проходят.
- Push-канал: `attribute_values` принимается (`applyPushBatch.ts:1279-1445`), замороженные коды отбивает
  `ledgerAuthzGuard.ts:513`.
- Дверь карточки `engineStrictService`: EAV-след убран (`engineStrictService.ts:489-496`); `trailOf`/
  `diffEngineCardPushTrail` (`:286-321`) — только для аудита (`applyPushBatch.ts:2124-2129`).
- Скрипты: `importEnginesFromCompletenessCsv` (ядро через `patchEngineCardStrict` `:959-981`, прочие коды через
  `setEntityAttribute` `:983-1021`), `seedDevFixtures.ts:213-216`, `seedPortfolioDemo.ts:202,609-689`,
  `importEngineLedger.ts:515-522`, `importEngineUnitsVMatrix.ts:235`, `importEngineBrandPartMatrix.ts:247`.

## 5. Сторожа и тесты

Фиксируют наличие/семантику EAV-фолбэка:

- `engineStrictView.test.ts:32-44,79,96-100,109-116` — merge реплики поверх EAV, «посвежее побеждает в обе стороны»,
  «снятая реплика игнорируется».
- `engineCardsReplica.test.ts:62-85` — «без реплики подложка берётся из EAV».
- `ipc/register/engineCards.test.ts:67-76` — «без строки — row null».
- `engineBulkIntakeService.test.ts:141-153` — «видит двигатель, который есть только в EAV».
- `engineNumberSuggestionService.test.ts:48,118` — фикстуры «двигатель в легаси-EAV» и «двигатель из реплики».
- `engineService.statusStage.test.ts:44-49` — обратный сторож: EAV-запись замороженного кода закрыта.
- `shared/src/domain/eavFreeze.test.ts:30-37` — вложения двигателя **не** заморожены.
- `EngineDetailsPage.guard.test.ts:285-293` — `passport_attachments` — собственный атрибут вкладки.
- `enginePhotoCollect.guard.test.ts:108` — фото пишутся EAV-атрибутом `attachments`.
- `EngineDetailsPage.syncGuard.guard.test.ts:73` — флаги гасятся через `card.save`, минуя EAV.
- `EngineReclamationTab.guard.test.ts:73`, `engineReclamationReplica.guard.test.ts:85` — EAV-зеркало рекламации убрано.
- `reports/humanLabels.guard.test.ts:473` — «отчёты читают strict, EAV остаётся только переходным фолбэком по свежести».

Отдельного guard-теста, прямо запрещающего EAV-фолбэк в `getEngineDetails`/`listEngines`, в репозитории нет —
существующие тесты, наоборот, фиксируют EAV как базу/подложку.

## 6. Не проверено

Фактический состав кодов атрибутов `engine` в прод-БД (доступ только к сводному счёту приложения C:
`engine` — 41 419 живых атрибутов, `docs/plans/b6-eav-readers-appendix-2026-12.md`).
