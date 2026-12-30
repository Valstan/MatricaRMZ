import { app, BrowserWindow } from 'electron';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { getSession } from '../services/authService.js';
import { deleteBackupCacheFile } from '../services/backupService.js';
import { onNetworkChange } from '../services/networkService.js';
import { createSyncControl } from '../services/syncControlFactory.js';
import { AUTO_SYNC_MS } from '../services/syncControl.js';
import { logMessageGetEnabled, startLogSender } from '../services/logService.js';
import { reportPendingUpdateTelemetry } from '../services/updateService.js';
import { startClientSettingsPolling } from '../services/clientAdminService.js';
import { startGpuDiagnostics } from '../services/gpuDiagnostics.js';
import { startEventLoopLagReporting, readEventLoopLag } from '../services/eventLoopLag.js';
import { appendMainLogLine } from '../utils/logger.js';

import type { IpcContext } from './ipcContext.js';
import { installSectionIpcGate } from './sectionGate.js';
import { registerAdminIpc } from './register/admin.js';
import { registerAuthAndSyncIpc } from './register/authAndSync.js';
import { registerBackupsIpc } from './register/backups.js';
import { registerChecklistsIpc } from './register/checklists.js';
import { registerChatIpc } from './register/chat.js';
import { registerAiAgentIpc } from './register/aiAgent.js';
import { registerAiChatIpc } from './register/aiChat.js';
import { registerAgentActionsIpc } from './register/agentActions.js';
import { registerChangesIpc } from './register/changes.js';
import { registerEnginesOpsAuditIpc } from './register/enginesOpsAudit.js';
import { registerClientOpsIpc } from './register/clientOps.js';
import { registerDesktopTransferIpc } from './register/desktopTransfer.js';
import { registerMaintenanceIpc } from './register/maintenance.js';
import { registerDraftsIpc } from './register/drafts.js';
import { registerSystemIpc } from './register/system.js';
import { registerEmployeesIpc } from './register/employees.js';
import { registerExportsIpc } from './register/exports.js';
import { registerMailIpc } from './register/mail.js';
import { registerFilesIpc } from './register/files.js';
import { registerFileSearchIpc } from './register/fileSearch.js';
import { registerSearchProgressIpc } from './register/searchProgress.js';
import { registerLoggingIpc } from './register/logging.js';
import { registerNotesIpc } from './register/notes.js';
import { registerPartsIpc } from './register/parts.js';
import { registerReportsIpc } from './register/reports.js';
import { registerSectionFavoritesIpc } from './register/sectionFavorites.js';
import { registerFeatureMapIpc } from './register/featureMap.js';
import { registerScrapCriterionIpc } from './register/scrapCriterion.js';
import { registerEngineScrapIpc } from './register/engineScrap.js';
import { registerScannerIpc } from './register/scanner.js';
import { registerSettingsIpc } from './register/settings.js';
import { registerUiScreensIpc } from './register/uiScreens.js';
import { registerSupplyRequestsIpc } from './register/supplyRequests.js';
import { registerWorkOrdersIpc } from './register/workOrders.js';
import { registerWorkOrderTemplatesIpc } from './register/workOrderTemplates.js';
import { registerEngineActTemplatesIpc } from './register/engineActTemplates.js';
import { registerWorkOrderSignatureCaptionsIpc } from './register/workOrderSignatureCaptions.js';
import { registerWorkshopsIpc } from './register/workshops.js';
import { registerTimesheetsIpc } from './register/timesheets.js';
import { registerWarehouseLocationsIpc } from './register/warehouseLocations.js';
import { registerServicePricingIpc } from './register/servicePricing.js';
import { registerServicesIpc } from './register/services.js';
import { registerWarehouseDictionariesIpc } from './register/warehouseDictionaries.js';
import { registerPpeIpc } from './register/ppe.js';
import { registerPpeOneCExportIpc } from './register/ppeOneCExport.js';
import { registerSignatureDefaultsIpc } from './register/signatureDefaults.js';
import { registerProductionProgramIpc } from './register/productionProgram.js';
import { registerEngineReclamationsIpc } from './register/engineReclamations.js';
import { registerEngineVisitsIpc } from './register/engineVisits.js';
import { registerPartInstancesIpc } from './register/partInstances.js';
import { registerAssemblyLinesIpc } from './register/assemblyLines.js';
import { registerPartLotsIpc } from './register/partLots.js';
import { registerChildrenIpc } from './register/children.js';
import { registerOrganizationIpc } from './register/organization.js';
import { registerPrintFormsIpc } from './register/printForms.js';
import { registerWorkSheetsIpc } from './register/workSheets.js';
import { registerContractPaymentsIpc } from './register/contractPayments.js';
import { registerContractsIpc } from './register/contracts.js';
import { registerEngineCardsIpc } from './register/engineCards.js';
import { registerProductItemsIpc } from './register/productItems.js';
import { registerEngineBulkIntakeIpc } from './register/engineBulkIntake.js';
import { registerUpdateIpc } from './register/update.js';
import { createEngineListSource } from '../services/engineListSource.js';
import { registerE2eKeysIpc } from './register/e2eKeys.js';
import { registerToolsIpc } from './register/tools.js';
import { registerErpIpc } from './register/erp.js';
import { openSqliteReadonly } from '../database/db.js';

export function registerIpc(
  db: BetterSQLite3Database,
  opts: {
    clientId: string;
    apiBaseUrl: string;
    dbPath: string;
    dbKey: string | null;
    workerPath: string;
    /** Воркер чтений (`dist/main/dataWorker.js`): список двигателей собирается там. */
    dataWorkerPath: string;
    /** Воркер индексации папок (`dist/main/folderIndexWorker.js`): карта дерева папки. */
    folderIndexWorkerPath: string;
  },
) {
  function emitSyncProgress(payload: unknown) {
    try {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) win.webContents.send('sync:progress', payload);
      });
    } catch {
      // ignore
    }
  }

  function logToFile(message: string) {
    appendMainLogLine(app, message);
  }

  // Страховочный тик (см. `syncControl.ts`).
  // Один пульт на процесс (переиспользуем и для ручного sync, и для status). Где живёт
  // сам движок — в этом процессе или в отдельном — решает фабрика; наружу API один.
  const mgr = createSyncControl({
    db,
    clientId: opts.clientId,
    apiBaseUrl: opts.apiBaseUrl,
    dbPath: opts.dbPath,
    dbKey: opts.dbKey,
    autoSyncMs: AUTO_SYNC_MS,
    workerPath: opts.workerPath,
    onProgress: emitSyncProgress,
    readLag: readEventLoopLag,
    log: logToFile,
  });
  mgr.startAuto(AUTO_SYNC_MS);
  onNetworkChange((next) => {
    if (!next.online) return;
    void mgr.runOnce().catch(() => {});
  });

  // Инициализация системы логирования
  void logMessageGetEnabled(db).then((enabled) => {
    if (enabled) {
      startLogSender(db, mgr.getApiBaseUrl());
    }
  });

  // Отгрузить исход последнего обновления (delta/full + байты) один раз после рестарта.
  void reportPendingUpdateTelemetry(db, mgr.getApiBaseUrl()).catch(() => {});

  async function currentActor(): Promise<string> {
    const s = await getSession(db).catch(() => null);
    const u = s?.user?.username;
    return u && u.trim() ? u.trim() : 'local';
  }

  // Login + role of the signed-in user for display-time access filters (e.g. which
  // work orders to show). Empty when signed out.
  async function currentViewer(): Promise<{ login: string; role: string }> {
    const s = await getSession(db).catch(() => null);
    return { login: String(s?.user?.username ?? '').trim(), role: String(s?.user?.role ?? '').trim() };
  }

  async function currentPermissions(): Promise<Record<string, boolean>> {
    const s = await getSession(db).catch(() => null);
    const perms = { ...((s?.permissions ?? {}) as Record<string, boolean>) };
    const role = String(s?.user?.role ?? '').trim().toLowerCase();
    // Keep admin cards editable when backend sends only masterdata.view.
    if ((role === 'admin' || role === 'superadmin') && perms['masterdata.view'] === true) {
      perms['masterdata.edit'] = true;
    }
    return perms;
  }

  // Live DB also stores settings/auth, so use it as sysDb.
  const sysDb = db;
  let mode: IpcContext['mode'] = () => ({ mode: 'live' as const });
  let backupSqlite: any | null = null;
  let backupDb: BetterSQLite3Database | null = null;
  let currentBackupFilePath: string | null = null;

  function dataDb(): BetterSQLite3Database {
    return backupDb ?? sysDb;
  }

  function getMode() {
    return mode();
  }

  const ctx: IpcContext = {
    sysDb,
    dataDb,
    mode: getMode,
    mgr,
    engineList: createEngineListSource({
      db: dataDb,
      dbPath: opts.dbPath,
      dbKey: opts.dbKey,
      workerPath: opts.dataWorkerPath,
      userDataPath: () => app.getPath('userData'),
      log: logToFile,
    }),
    logToFile,
    currentActor,
    currentViewer,
    currentPermissions,
  };

  startClientSettingsPolling({
    db: sysDb,
    apiBaseUrl: mgr.getApiBaseUrl(),
    clientId: opts.clientId,
    version: app.getVersion(),
    log: logToFile,
    onSyncProgress: emitSyncProgress,
    // Admin-triggered syncs share SyncManager's single-flight guard: no second
    // runSync may run alongside the scheduled one (refresh races, double pulls).
    runSyncGate: (o) => mgr.runOnce(o),
  });

  // Аппаратное ускорение: сводка — в локальный `matricarmz.log`, программный
  // рендеринг (SwiftShader) — ещё и warn'ом на сервер, чтобы слабые машины парка
  // были видны в `client-*.log` без обхода по цеху.
  startGpuDiagnostics({ db: sysDb, apiBaseUrl: mgr.getApiBaseUrl(), log: logToFile });

  // Задержки главного потока: «программа замирает» — это стоящий поток, а не медленный
  // запрос. Сводка за минуту уезжает warn'ом, только если p99 перевалил за порог.
  startEventLoopLagReporting({ db: sysDb, apiBaseUrl: mgr.getApiBaseUrl(), log: logToFile });

  // Прогрев кэшей списка двигателей в фоне: тяжёлая сборка флагов актов и
  // истории ремонта (~3 с холодно) уходит со старта приложения, а не на первое
  // открытие списка. Best-effort: любая ошибка — молчим, кэш построит обычный вызов.
  // Кэши живут в процессе чтения (`engineList.warm`), поэтому греется он, а не main.
  setTimeout(() => {
    ctx.engineList.warm();
  }, 5_000);

  // Register IPC domains. Section-гейт (Ф2 «доступа по разделам») оборачивает все
  // регистрируемые ниже хэндлеры: чтение данных раздела, где пользователя нет в
  // списках, отклоняется в main-процессе (см. sectionGate.ts; fail-open для
  // superadmin/незасеянных/незамапленных каналов).
  const restoreIpcHandle = installSectionIpcGate(ctx);
  registerLoggingIpc(ctx);
  registerAuthAndSyncIpc(ctx);
  registerChangesIpc(ctx);
  registerEnginesOpsAuditIpc(ctx);
  registerClientOpsIpc(ctx);
  registerDesktopTransferIpc(ctx);
  registerMaintenanceIpc(ctx);
  registerDraftsIpc(ctx);
  registerSystemIpc(ctx);
  registerEmployeesIpc(ctx);
  registerAdminIpc(ctx);
  registerReportsIpc(ctx);
  registerSectionFavoritesIpc(ctx);
  registerFeatureMapIpc(ctx);
  registerScrapCriterionIpc(ctx);
  registerEngineScrapIpc(ctx);
  registerUpdateIpc(ctx);
  registerFilesIpc(ctx);
  registerScannerIpc(ctx);
  registerFileSearchIpc(ctx, { folderIndexWorkerPath: opts.folderIndexWorkerPath });
  registerSearchProgressIpc(ctx);
  registerExportsIpc(ctx);
  registerMailIpc(ctx);
  registerChatIpc(ctx);
  registerNotesIpc(ctx);
  registerAiAgentIpc(ctx);
  registerAiChatIpc(ctx);
  registerAgentActionsIpc(ctx);
  registerChecklistsIpc(ctx);
  registerSupplyRequestsIpc(ctx);
  registerWorkOrdersIpc(ctx);
  registerWorkOrderTemplatesIpc(ctx);
  registerEngineActTemplatesIpc(ctx);
  registerWorkOrderSignatureCaptionsIpc(ctx);
  registerWorkshopsIpc(ctx);
  registerTimesheetsIpc(ctx);
  registerWarehouseLocationsIpc(ctx);
  registerServicePricingIpc(ctx);
  registerServicesIpc(ctx);
  registerWarehouseDictionariesIpc(ctx);
  registerPpeIpc(ctx);
  registerPpeOneCExportIpc(ctx);
  registerSignatureDefaultsIpc(ctx);
  registerProductionProgramIpc(ctx);
  registerEngineReclamationsIpc(ctx);
  registerEngineVisitsIpc(ctx);
  registerPartInstancesIpc(ctx);
  registerAssemblyLinesIpc(ctx);
  registerPartLotsIpc(ctx);
  registerChildrenIpc(ctx);
  registerOrganizationIpc(ctx);
  registerPrintFormsIpc(ctx);
  registerWorkSheetsIpc(ctx);
  registerContractPaymentsIpc(ctx);
  registerContractsIpc(ctx);
  registerEngineCardsIpc(ctx);
  // Изделия (продукция) — свой контур рядом с двигателями (заказ владельца
  // 09.12.2026): чтение из локальной реплики, отметка этапа — в журнал.
  registerProductItemsIpc(ctx);
  registerEngineBulkIntakeIpc(ctx);
  registerPartsIpc(ctx);
  registerErpIpc(ctx);
  registerToolsIpc(ctx);
  registerE2eKeysIpc(ctx);
  registerSettingsIpc(ctx);
  registerUiScreensIpc(ctx);

  registerBackupsIpc(ctx, {
    enterBackup: async (args) => {
      try {
        const backupDate = String(args.backupDate || '').trim();
        const backupPath = String(args.backupPath || '').trim();
        if (!backupDate || !backupPath) return { ok: false as const, error: 'backupDate/backupPath required' };

        // Close previous backup DB if any.
        if (backupSqlite) {
          try {
            backupSqlite.close();
          } catch {
            // ignore
          }
        }
        backupSqlite = null;
        backupDb = null;
        // The previous plaintext snapshot's handle is now closed — delete it.
        if (currentBackupFilePath && currentBackupFilePath !== backupPath) {
          void deleteBackupCacheFile(currentBackupFilePath);
        }

        // Open new snapshot DB in readonly mode.
        const opened = openSqliteReadonly(backupPath);
        backupSqlite = opened.sqlite as any;
        backupDb = opened.db as any;
        currentBackupFilePath = backupPath;

        mode = () => ({ mode: 'backup' as const, backupDate, backupPath });

        // Stop sync while in view mode.
        mgr.stopAuto();

        return { ok: true as const };
      } catch (e) {
        // Open failed mid-switch (the previous snapshot was already closed/deleted).
        // Roll back to live mode so we never report 'backup' while dataDb() serves the
        // live DB, drop the stale path, and resume auto-sync.
        backupSqlite = null;
        backupDb = null;
        currentBackupFilePath = null;
        mode = () => ({ mode: 'live' as const });
        mgr.startAuto(AUTO_SYNC_MS);
        return { ok: false as const, error: String(e) };
      }
    },
    exitBackup: async () => {
      try {
        if (backupSqlite) {
          try {
            backupSqlite.close();
          } catch {
            // ignore
          }
        }
        backupSqlite = null;
        backupDb = null;
        // Snapshot handle closed — delete the plaintext copy from userData.
        if (currentBackupFilePath) {
          void deleteBackupCacheFile(currentBackupFilePath);
          currentBackupFilePath = null;
        }
        mode = () => ({ mode: 'live' as const });
        mgr.startAuto(AUTO_SYNC_MS);
        return { ok: true as const };
      } catch (e) {
        return { ok: false as const, error: String(e) };
      }
    },
  });
  restoreIpcHandle();

  // Quit-flush: пуш несинхронизированного (черновики, надгробия черновиков после
  // «Сохранить») перед выходом — иначе вторая машина оператора не узнаёт о
  // закрытии черновика до следующего запуска этой.
  return {
    flushSyncBeforeQuit: () => mgr.runOnce(),
    disposeSync: () => mgr.dispose(),
    // Процесс чтений держит своё соединение с базой: не погасить его перед выходом —
    // оставить за собой живой utility-процесс с открытым файлом.
    disposeData: () => ctx.engineList.dispose(),
  };
}
