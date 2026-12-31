# B6 — приложение: подтверждённый список читателей EAV и прод-замер

> Снимок 31.12.2026. Собрано статическим сканом исходников и read-only `SELECT` по прод-БД (без изменения данных).
> Список — опорная точка B6; по мере перевода читателей строки из него вычёркиваются, новые — не добавляются.

## A. Клиент (`electron-app/src/main`) — читатели локальной реплики EAV

Скан: файлы, где встречаются `entities`, `attribute_values`, `attribute_defs`, `entity_types`
(drizzle-импорты или SQL). Число — грубая мера связанности, не объём кода.

| Файл | Упоминаний |
|---|---:|
| `electron-app/src/main/services/entityService.ts` | 231 |
| `electron-app/src/main/services/syncService.ts` | 204 |
| `electron-app/src/main/services/engineService.ts` | 178 |
| `electron-app/src/main/services/toolsService.ts` | 76 |
| `electron-app/src/main/services/adminService.ts` | 69 |
| `electron-app/src/main/services/sync/diagnosticsReporter.ts` | 64 |
| `electron-app/src/main/services/scrapCriterionService.ts` | 51 |
| `electron-app/src/main/services/employeeService.ts` | 42 |
| `electron-app/src/main/services/directoryDepartmentsReplica.ts` | 39 |
| `electron-app/src/main/services/supplyRequestService.ts` | 37 |
| `electron-app/src/main/ipc/sectionGate.ts` | 24 |
| `electron-app/src/main/services/engineBulkIntakeService.ts` | 22 |
| `electron-app/src/main/ipc/register/admin.ts` | 21 |
| `electron-app/src/main/services/directoryCategoriesReplica.ts` | 21 |
| `electron-app/src/main/services/directoryPositionsReplica.ts` | 21 |
| `electron-app/src/main/services/repairStageService.ts` | 20 |
| `electron-app/src/main/database/seed.ts` | 18 |
| `electron-app/src/main/services/reportService.ts` | 17 |
| `electron-app/src/main/services/contractPaymentsReplica.ts` | 16 |
| `electron-app/src/main/services/engineCardsReplica.ts` | 16 |
| `electron-app/src/main/services/sync/errorRecovery.ts` | 16 |
| `electron-app/src/main/database/schema.ts` | 15 |
| `electron-app/src/main/services/engineDataImportLookupService.ts` | 15 |
| `electron-app/src/main/services/engineExactLookupService.ts` | 15 |
| `electron-app/src/main/services/engineNumberSuggestionService.ts` | 14 |
| `electron-app/src/main/services/engineScrapStageGateService.ts` | 13 |
| `electron-app/src/main/services/fileSearchReferenceService.ts` | 13 |
| `electron-app/src/main/services/reports/context.ts` | 12 |
| `electron-app/src/main/services/workOrderService.ts` | 12 |
| `electron-app/src/main/ipc/register/services.ts` | 8 |
| `electron-app/src/main/services/engineReservationClient.ts` | 8 |
| `electron-app/src/main/services/clientAdminService.ts` | 7 |
| `electron-app/src/main/services/erpService.ts` | 7 |
| `electron-app/src/main/services/cardContentSearchService.ts` | 6 |
| `electron-app/src/main/services/reports/presets/warehouse.ts` | 6 |
| `electron-app/src/main/database/migrate.ts` | 5 |
| `electron-app/src/main/services/checklistService.ts` | 4 |
| `electron-app/src/main/services/operationService.ts` | 4 |
| `electron-app/src/main/services/sync/pushBudget.ts` | 4 |
| `electron-app/src/main/services/sync/queueCoverage.ts` | 4 |
| `electron-app/src/main/services/warehouseLookupsReplica.ts` | 2 |
| `electron-app/src/main/ipc/register/contractPayments.ts` | 1 |
| `electron-app/src/main/ipc/register/employees.ts` | 1 |
| `electron-app/src/main/ipc/register/enginesOpsAudit.ts` | 1 |
| `electron-app/src/main/ipc/register/scrapCriterion.ts` | 1 |
| `electron-app/src/main/ipc/register/uiScreens.ts` | 1 |
| `electron-app/src/main/services/productItemsService.ts` | 1 |
| `electron-app/src/main/services/sync/localPending.ts` | 1 |
| `electron-app/src/main/services/sync/types.ts` | 1 |

## B. Сервер (`backend-api/src`) — читатели PG-EAV

Эти таблицы остаются в PG архивом по решению владельца 29.12.2026: серверные читатели —
не блокер вывода EAV из **синка**, но для замороженных доменов они обязаны не читать
устаревший EAV-след (проверять по домену). Файлы с `scripts/` тоже включены.

| Файл | Упоминаний |
|---|---:|
| `backend-api/src/services/adminMasterdataService.ts` | 242 |
| `backend-api/src/services/sync/applyPushBatch.ts` | 119 |
| `backend-api/src/services/employeeAuthService.ts` | 117 |
| `backend-api/src/services/warehouseService.ts` | 89 |
| `backend-api/src/services/engineDedupeService.ts` | 83 |
| `backend-api/src/services/engineNumberGuard.ts` | 77 |
| `backend-api/src/scripts/importEnginesFromCompletenessCsv.ts` | 71 |
| `backend-api/src/services/deletedObjectsService.ts` | 63 |
| `backend-api/src/routes/reports.ts` | 61 |
| `backend-api/src/database/schema.ts` | 60 |
| `backend-api/src/services/masterdataSyncService.ts` | 47 |
| `backend-api/src/services/sync/ledgerAuthzGuard.ts` | 45 |
| `backend-api/src/services/employeeDedupeService.ts` | 44 |
| `backend-api/src/services/enginePhaseService.ts` | 43 |
| `backend-api/src/scripts/seedPortfolioDemo.ts` | 41 |
| `backend-api/src/services/ai/llmTools.ts` | 40 |
| `backend-api/src/services/engineReservationService.ts` | 34 |
| `backend-api/src/routes/changes.ts` | 33 |
| `backend-api/src/scripts/backfillNomenclatureGovernance.ts` | 33 |
| `backend-api/src/services/baseMasterdataService.ts` | 31 |
| `backend-api/src/scripts/dedupeMasterdata.ts` | 30 |
| `backend-api/src/scripts/seedDevFixtures.ts` | 30 |
| `backend-api/src/scripts/nightlyBackup.ts` | 29 |
| `backend-api/src/scripts/seedVariantBomVerifyFixture.ts` | 28 |
| `backend-api/src/services/sync/entityReferenceGuard.ts` | 28 |
| `backend-api/src/services/emptyCardsService.ts` | 27 |
| `backend-api/src/scripts/cleanupToolMirrors.ts` | 26 |
| `backend-api/src/scripts/migrateDirectoriesToNomenclature.ts` | 26 |
| `backend-api/src/services/auditObjectService.ts` | 25 |
| `backend-api/src/scripts/importBasePartsList.ts` | 23 |
| `backend-api/src/scripts/importEngineUnitsVMatrix.ts` | 23 |
| `backend-api/src/scripts/migrateAssemblyTemplatesToBom.ts` | 23 |
| `backend-api/src/scripts/migrateToolCatalogToNomenclature.ts` | 23 |
| `backend-api/src/services/assemblyPlanningService.ts` | 23 |
| `backend-api/src/scripts/setCompletenessActFlags.ts` | 22 |
| `backend-api/src/services/engineNumbersService.ts` | 22 |
| `backend-api/src/services/fileAccessService.ts` | 22 |
| `backend-api/src/services/partScrapCriterion.ts` | 22 |
| `backend-api/src/services/employeeMergeService.ts` | 21 |
| `backend-api/src/routes/ledger.ts` | 20 |
| `backend-api/src/scripts/importContractsGoz.ts` | 20 |
| `backend-api/src/services/engineReservationGuard.ts` | 20 |
| `backend-api/src/services/analyticsService.ts` | 19 |
| `backend-api/src/services/warehouseForecastService.ts` | 19 |
| `backend-api/src/scripts/checkUsersStrictFixture.ts` | 18 |
| `backend-api/src/scripts/importEngineLedger.ts` | 18 |
| `backend-api/src/services/employeeReferenceRepoint.ts` | 18 |
| `backend-api/src/scripts/checkUsersBackfill.ts` | 17 |
| `backend-api/src/services/contractStrictService.ts` | 17 |
| `backend-api/src/services/diagnosticsConsistencyService.ts` | 16 |
| `backend-api/src/services/diagnosticsSyncPipelineService.ts` | 16 |
| `backend-api/src/services/productCardNumbersService.ts` | 16 |
| `backend-api/src/scripts/fixPartsMirror.ts` | 15 |
| `backend-api/src/scripts/bootstrapDevEntityTypes.ts` | 14 |
| `backend-api/src/scripts/checkUsersPublisher.ts` | 14 |
| `backend-api/src/services/ai/analyticsService.ts` | 14 |
| `backend-api/src/scripts/auditPartsMirror.ts` | 13 |
| `backend-api/src/scripts/backfillDirectoryParts.ts` | 13 |
| `backend-api/src/scripts/repairEngineVisitCards.ts` | 13 |
| `backend-api/src/services/sync/pullReadFilter.ts` | 13 |
| `backend-api/src/scripts/fixDefectStageDates.ts` | 12 |
| `backend-api/src/scripts/importEngineBrandPartMatrix.ts` | 12 |
| `backend-api/src/services/serviceStrictService.ts` | 12 |
| `backend-api/src/services/sync/syncWriteService.ts` | 12 |
| `backend-api/src/scripts/addWorkshopEmployees.ts` | 11 |
| `backend-api/src/scripts/backfillSectionAccess.ts` | 11 |
| `backend-api/src/scripts/seedBaseCategories.ts` | 11 |
| `backend-api/src/services/timesheetService.ts` | 11 |
| `backend-api/src/scripts/backfillDirectoryPartsMetadata.ts` | 10 |
| `backend-api/src/scripts/importUtd20V84Norms.ts` | 10 |
| `backend-api/src/scripts/importZamenaKrBomNorms.ts` | 10 |
| `backend-api/src/services/servicePricingService.ts` | 10 |
| `backend-api/src/services/sync/pullChangesSince.ts` | 10 |
| `backend-api/src/scripts/checkEmployeeMergeRepoint.ts` | 9 |
| `backend-api/src/scripts/checkEmployeeSelfRegisterMerge.ts` | 9 |
| `backend-api/src/scripts/checkEngineFirstSave.ts` | 9 |
| `backend-api/src/scripts/fixEngineActHeaderNumber20260914.ts` | 9 |
| `backend-api/src/services/ppeImportService.ts` | 9 |
| `backend-api/src/scripts/backfillEmployeePositions.ts` | 8 |
| `backend-api/src/scripts/emitSyncSnapshot.ts` | 8 |
| `backend-api/src/scripts/fixContractCustomerDrift20261004.ts` | 8 |
| `backend-api/src/scripts/importEmployeesCsv.ts` | 8 |
| `backend-api/src/scripts/migrateWorkshopDepartmentsToCanonical.ts` | 8 |
| `backend-api/src/scripts/reviewRepairStageOrder.ts` | 8 |
| `backend-api/src/services/directoryCategoryStrictService.ts` | 8 |
| `backend-api/src/services/sync/pgSyncTables.ts` | 8 |
| `backend-api/src/services/syncPipelineSupervisorService.ts` | 8 |
| `backend-api/src/routes/adminMasterdata.ts` | 7 |
| `backend-api/src/scripts/backfillDirectoryBrandLinksFromEav.ts` | 7 |
| `backend-api/src/scripts/backfillRepairStages.ts` | 7 |
| `backend-api/src/scripts/backfillStageDates.ts` | 7 |
| `backend-api/src/scripts/restoreEmployeesFromDrafts.ts` | 7 |
| `backend-api/src/services/directoryDepartmentStrictService.ts` | 7 |
| `backend-api/src/services/directoryPositionStrictService.ts` | 7 |
| `backend-api/src/services/productService.ts` | 7 |
| `backend-api/src/scripts/backfillEngineRmzNumbers.ts` | 6 |
| `backend-api/src/scripts/cleanupBulkEntityTypes.ts` | 6 |
| `backend-api/src/scripts/fixZeroWorkOrderNumbers20260722.ts` | 6 |
| `backend-api/src/scripts/typeBomNormPercent.ts` | 6 |
| `backend-api/src/services/engineStrictService.ts` | 6 |
| `backend-api/src/services/ppeEmployeeMirror.ts` | 6 |
| `backend-api/src/scripts/backfillEngineCardUpdatedAt.ts` | 5 |
| `backend-api/src/scripts/canonicalizeContractSectionKeys.ts` | 5 |
| `backend-api/src/services/signatureDefaultsService.ts` | 5 |
| `backend-api/src/services/statisticsAuditService.ts` | 5 |
| `backend-api/src/services/sync/engineDeleteReasonGuard.ts` | 5 |
| `backend-api/src/routes/employees.ts` | 4 |
| `backend-api/src/scripts/backfillEngineReclamations.ts` | 4 |
| `backend-api/src/scripts/backfillNomenclatureUnits.ts` | 4 |
| `backend-api/src/scripts/checkContractsParity.ts` | 4 |
| `backend-api/src/scripts/checkEnginesParity.ts` | 4 |
| `backend-api/src/scripts/checkPaymentsParity.ts` | 4 |
| `backend-api/src/scripts/checkUsersParity.ts` | 4 |
| `backend-api/src/scripts/resyncContractSlots.ts` | 4 |
| `backend-api/src/services/ai/reportSuggestService.ts` | 4 |
| `backend-api/src/services/sync/syncUnpublishedRowsGuard.ts` | 4 |
| `backend-api/src/services/workshopStatsService.ts` | 4 |
| `backend-api/src/routes/diagnostics.ts` | 3 |
| `backend-api/src/services/partFieldMirror.ts` | 3 |
| `backend-api/src/scripts/cleanupStageDuplicates.ts` | 2 |
| `backend-api/src/services/ppeCardsOverview.ts` | 2 |
| `backend-api/src/services/ppeOrderNormsService.ts` | 2 |
| `backend-api/src/scripts/backfillReclamationStages.ts` | 1 |
| `backend-api/src/scripts/backfillStageWorkshops.ts` | 1 |
| `backend-api/src/scripts/mergeCounterparties.ts` | 1 |
| `backend-api/src/scripts/recountStagePasses.ts` | 1 |
| `backend-api/src/scripts/restoreEngineFirstSave.ts` | 1 |
| `backend-api/src/services/bomBrandPartSync.ts` | 1 |
| `backend-api/src/services/contractNumberGuard.ts` | 1 |
| `backend-api/src/services/sync/restrictedWorkOrders.ts` | 1 |
| `backend-api/src/services/workshopRepairTemplateService.ts` | 1 |

## C. Прод-замер EAV-типов (31.12.2026, read-only)

Всего в таблицах: `entity_types` — 247 строк (288 КБ), `entities` — 6229 (4496 КБ),
`attribute_defs` — 329 (760 КБ), `attribute_values` — 61 181 (26 МБ).

Живые типы (`entities.deleted_at IS NULL`) и живые атрибуты:

| Тип | Живых | Всего | Живых атрибутов |
|---|---:|---:|---:|
| engine | 2663 | 3108 | 41419 |
| part_engine_brand | 707 | 785 | 3133 |
| employee | 447 | 510 | 9521 |
| service | 368 | 382 | 2590 |
| part | 130 | 297 | 506 |
| position_ref | 109 | 111 | 113 |
| contract | 87 | 129 | 1501 |
| product | 85 | 89 | 419 |
| engine_brand | 76 | 103 | 236 |
| customer | 66 | 108 | 354 |
| nomenclature_property | 30 | 30 | 176 |
| unit | 29 | 56 | 89 |
| department | 23 | 38 | 61 |
| nomenclature_group | 22 | 23 | 42 |
| section | 12 | 12 | 24 |
| nomenclature_template | 11 | 11 | 61 |
| payroll_item | 7 | 7 | 14 |
| workshop_ref | 7 | 7 | 10 |
| stock_write_off_reason | 6 | 6 | 18 |
| warehouse_ref | 6 | 6 | 13 |
| cost_center | 5 | 5 | 10 |
| engine_brand_group | 5 | 5 | 15 |
| machine_operation | 5 | 5 | 10 |
| storage_zone | 5 | 5 | 20 |
| tool_property | 4 | 4 | 8 |
| supplier_ref | 3 | 3 | 3 |
| tool_catalog | 3 | 3 | 3 |
| izdelie | 2 | 2 | 1 |
| nomenclature | 2 | 2 | 11 |
| postavschik | 2 | 4 | 8 |
| store | 2 | 2 | 2 |
| tool | 2 | 3 | 23 |
| ui_screen | 2 | 2 | 8 |
| category | 1 | 3 | 3 |
| engine_node | 1 | 1 | 0 |
| link_field_rule | 1 | 1 | 0 |
| nomenclature_item_type | 1 | 1 | 0 |
| product_item | 1 | 1 | 0 |
| system_container_work_orders | 1 | 1 | 0 |
| work_order | 1 | 1 | 1 |
| workshop | 1 | 1 | 0 |
| part_template | 0 | 158 | 0 |
| ui_supply_request | 0 | 1 | 0 |
