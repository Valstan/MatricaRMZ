export * from './sync/dto.js';
export * from './sync/tables.js';
export * from './sync/registry.js';
export * from './sync/erpDto.js';
export * from './domain/enums.js';
export * from './domain/entityReference.js';
export * from './domain/lookupNormalize.js';
export * from './domain/dateTime.js';
export * from './domain/tieredSearch.js';
export * from './domain/partsDedup.js';
export * from './domain/fileStorage.js';
export * from './domain/fileSearch.js';
export * from './domain/fileSearchCompare.js';
export * from './domain/fileSearchFolders.js';
export * from './domain/fileSearchFolderIndex.js';
export * from './domain/fileSearchEngineSuggest.js';
export * from './domain/enginePhotoCollect.js';
export * from './domain/engineDataImport.js';
export * from './domain/engineVisitRepair.js';
export * from './domain/clientMaterials.js';
export * from './domain/searchProgress.js';
export * from './domain/repairChecklist.js';
export * from './domain/engineInventoryLines.js';
export * from './domain/engineInventoryLineId.js';
export * from './domain/repairNorm.js';
export * from './domain/docxText.js';
export * from './domain/pastableFile.js';
export * from './domain/engineActSnapshot.js';
export * from './domain/contractInternalNumber.js';
export * from './domain/engineCustomer.js';
export * from './domain/engineKind.js';
export * from './domain/engineKindList.js';
export * from './domain/eavFreeze.js';
export * from './domain/listFacets.js';
export * from './domain/listColumnWidths.js';
export * from './domain/objectCapabilities.js';
export * from './domain/facetUsage.js';
export * from './domain/facetSummary.js';
export * from './domain/listExport.js';
export * from './domain/cardExport.js';
export * from './domain/engineRepairHistory.js';
export * from './domain/scrapCriterion.js';
export * from './domain/repairStages.js';
export * from './domain/repairStageList.js';
export * from './domain/repairStageCardSource.js';
export * from './domain/serviceActors.js';
export * from './domain/workSheets.js';
export * from './domain/workSheetDuplicates.js';
export * from './domain/chatRooms.js';
export * from './domain/chat.js';
export * from './domain/engineListFacets.js';
export * from './domain/engineListFilterTemplates.js';
export * from './domain/engineFactoryStage.js';
export * from './domain/engineAtPlantGroups.js';
export * from './domain/engineCurrentPass.js';
export * from './domain/engineScrapStageGate.js';
export * from './domain/engineScrap.js';
export * from './domain/engineReclamation.js';
export * from './domain/listGrouping.js';
export * from './domain/engineFactoryStage.js';
export * from './domain/engineListGrouping.js';
export * from './domain/contractListFacets.js';
export * from './domain/counterpartyListFacets.js';
export * from './domain/employeeListFacets.js';
export * from './domain/authFailure.js';
export * from './domain/reportFilterSummary.js';
export * from './domain/reportLinkMarker.js';
export * from './domain/reportTaskPeriod.js';
export * from './domain/reportTaskFilters.js';
export * from './domain/engineInternalNumber.js';
export * from './domain/engineRmzNumber.js';
export * from './domain/engineQr.js';
export * from './domain/engineReservation.js';
export * from './domain/engineFlatFields.js';
export * from './domain/engineBulkIntake.js';
export * from './domain/engineTimeline.js';
export * from './domain/engineHistoryFeed.js';
export * from './domain/actStages.js';
export * from './domain/humanLabels.js';
export * from './domain/auditObject.js';
export * from './domain/deletedObjects.js';
export * from './domain/nomenclatureCode.js';
export * from './domain/partStatusEvent.js';
export * from './domain/repairFundInstance.js';
export * from './domain/supplyRequest.js';
export * from './domain/signatureAccess.js';
export * from './domain/workOrderRoute.js';
export * from './domain/workOrder.js';
export * from './domain/workOrdersReport.js';
export * from './domain/sectionAccess.js';
export * from './domain/workOrderAccess.js';
export * from './domain/workOrderSignatures.js';
export * from './domain/workshopStats.js';
export * from './domain/part.js';
export * from './domain/liveGroupLinks.js';
export * from './domain/notes.js';
export * from './domain/aiAgent.js';
export * from './domain/aiChatSchedule.js';
export * from './domain/clockSkew.js';
export * from './domain/systemIds.js';
export * from './domain/permissions.js';
export * from './domain/ledgerAuthz.js';
export { CREDENTIAL_EMPLOYEE_ATTR_CODES, HR_SENSITIVE_EMPLOYEE_ATTR_CODES, HR_SENSITIVE_EMPLOYEE_COLUMNS, isCredentialAttrCode, isHrSensitiveAttrCode, isServerOnlyMeta, isServerOwnedAttrDef, normalizeAttrCode, redactHrSensitiveEmployeeColumns } from './domain/employeeAttrVisibility.js';
export * from './domain/timesheet.js';
export * from './domain/linkFieldRules.js';
export * from './domain/contract.js';
// Производственная программа (ПП): состояния строк, подписи, модель печати.
export * from './domain/productionProgram.js';
// Новая доменная сущность «Изделие» (редукторы, каркасы и прочая продукция) —
// заказ владельца 09.12.2026: тип карточки, принадлежность (ремфонд/заказ),
// этапы изделия.
export * from './domain/productItems.js';
// Карточка продукции: вид экземпляра (двигатель/изделие/деталь) и вид работ
// (ремонт/изготовление) — общий домен карточки и её номенклатурной позиции.
export * from './domain/productCard.js';
// Номер карточки изделия (`ИЗД12`) — по образцу номера карточки двигателя (`RMZ451`):
// выдаёт сервер, клиент только читает.
export * from './domain/productCardNumber.js';
// Даты приёмки и отгрузки по этапам — ОДНО правило для обеих линеек этапов
// (двигателя и изделия): при карточке продукции копии разошлись бы.
export * from './domain/stageDates.js';
// Каталог производственных программ: иерархия «год → месяц → половина → цех →
// программа» и счётчики «заложено / выполнено в периоде» без двойного счёта
// повторов (задание владельца 04.12.2026, совет того же дня).
export * from './domain/productionProgramHierarchy.js';
// Палитра каталога ПП: гаммы уровней (год/месяц/половина/цех), градации и контраст
// текста на заливке. Правило одно и в домене — клиент и веб-оболочка считают одно
// и то же (заказ владельца 09.12.2026).
export * from './domain/productionProgramPalette.js';
// «Добавить двигатели списком»: разбор номера → отчёт → строки и причины отказов
// (промт КАРМАНА #176, разрез 2: правило одно — и для модалки, и для агента).
export * from './domain/productionProgramAddByNumbers.js';
// Разбивка плана по листам: программа считает её сама (кегль, высота строки,
// поля) и вставляет в документ явные разрывы — предпросмотр и бумага совпадают.
export * from './domain/productionProgramPagination.js';
export * from './domain/productionProgramPrintFixtures.js';
// Раскладка печатной формы ПП: ширины колонок и метрики текста — общие для
// модели разбивки и рендера (иначе перенос «Примечаний» считается разными
// числами и предпросмотр расходится с бумагой).
export * from './domain/productionProgramPrintLayout.js';
// Клиентские инструменты агента: контракт подготовленного списка и тексты отказов.
export * from './domain/agentTools.js';
// Контекст раздела для нейросети: вопрос кнопки «ИИваныч» (промт КАРМАНА #176, разрез 4).
export * from './domain/aiSectionContext.js';
// Формы действий нейросети для окна: запрос подтверждения и шаг агента.
export * from './domain/agentConfirmation.js';
// Подписи печатных форм — общий слой (слоты, правки, порядок печати).
export * from './domain/printSignatures.js';
// Шаблон подписей производственной программы (промт КАРМАНА #120): выбор шаблона
// по умолчанию и разбор его состава.
export * from './domain/productionProgramSignatureTemplate.js';
// Фото и документы производственной программы: перечень файлов программы и
// правило его слияния (заказ владельца 04.12.2026).
export * from './domain/productionProgramAttachments.js';
// Рекламации двигателя: очередь заездов и гейт дат.
export * from './domain/engineReclamations.js';
// Заезды двигателя как сущность: текущий/прошлый, тон раздела, разбивка истории ремонта.
export * from './domain/engineVisits.js';
// Реестр заездов двигателя: один заезд — одна карточка списка (этап A).
export * from './domain/engineVisitRecords.js';
export * from './domain/partInstances.js';
export * from './domain/assemblyLines.js';
// Партии деталей по позиции договора: количество по этапам, а не карточка на деталь.
export * from './domain/partLots.js';
export * from './domain/adminUsers.js';
export * from './domain/employees.js';
// Детский модуль и организационный модуль: карточка ребёнка, мероприятия, журнал выдачи.
export * from './domain/children.js';
export * from './domain/childListFacets.js';
export * from './domain/orgGifts.js';
export * from './domain/employeeCardKey.js';
export * from './domain/fileTransferProgress.js';
export * from './domain/erp.js';
export * from './domain/warehouse.js';
export * from './domain/warehouseLocations.js';
export * from './domain/servicePriceOrders.js';
export * from './domain/workshopRepairTemplate.js';
export * from './domain/workOrderTemplate.js';
export * from './domain/engineActTemplate.js';
export * from './domain/uiControl.js';
export * from './domain/listBehavior.js';
export * from './domain/uiShellV2.js';
export * from './domain/panelLayout.js';
export * from './domain/tabsModel.js';
export * from './domain/uiSpec.js';
export * from './domain/customReport.js';
export * from './domain/deepLinkRoute.js';
export * from './domain/desktop.js';
export * from './domain/userUiProfile.js';
export * from './domain/reports.js';
export * from './domain/reportPrintLayout.js';
export * from './domain/engineFlowPrint.js';
export * from './domain/assemblyForecast.js';
export * from './domain/analytics.js';
export * from './domain/releaseWelcome.js';
export * from './domain/calver.js';
export * from './domain/appVersion.js';
export * from './domain/updateProgress.js';
// Что клиент делает с обновлением: отложенное не имеет права глушить более новое.
export * from './domain/updateFlow.js';
export * from './domain/clientLabel.js';
export * from './domain/watchdog.js';
// Принудительное обновление парка: отставание ≥2 релизов + окно 12:30 МСК.
export * from './domain/forcedUpdate.js';
export * from './domain/globalSearch.js';
// Реестр полей поиска и сопоставление совпадения с полем (промт КАРМАНА #137).
export * from './domain/searchFields.js';
export * from './domain/payments.js';
export * from './domain/engineFinance.js';
export * from './domain/reclamation.js';
export * from './domain/repeatArrival.js';
export * from './domain/ppe.js';
export * from './domain/ppeAcceptance.js';
export * from './domain/ppeEmployeeLink.js';
export * from './domain/ppeVacationSchedule.js';
export * from './domain/ppeStockReport.js';
export * from './domain/ppeIssueCard.js';
export * from './domain/ppeIssueCoverage.js';
export * from './domain/ppeCardsFacets.js';
export * from './domain/defectLifecycle.js';
export * from './domain/uiSections.js';
export * from './domain/featureMap.js';
export * from './ipc/types.js';
export * from './domain/valentinkiState.js';
export * from './domain/valentinkiCalendar.js';
// keep exports sorted manually


export * from './domain/import1cStock.js';
export * from './domain/supportContact.js';
export * from './domain/labelEmoji.js';
export * from './domain/stuckPending.js';
export * from './domain/exchangeBot.js';
export * from './domain/pendingExport.js';
export * from './domain/syncSkipReasons.js';
export * from './domain/cardDraftSyncRules.js';
export * from './domain/repairHistoryWriteGate.js';
export * from './domain/syncTableDomains.js';
export * from './domain/printTemplate.js';
export * from './domain/printSheet.js';
export * from './domain/printTypography.js';
export * from './domain/printForms.js';
export * from './domain/printDocuments.js';
export * from './domain/productSignatures.js';
export * from './domain/scanDocument.js';
export * from './labels/auditAction.js';
