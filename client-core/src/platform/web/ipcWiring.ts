// Подключение доменов IPC для ВЕБ-ОБОЛОЧКИ.
//
// ЧТО ЭТО. Веб поднимает ТЕ ЖЕ main-сервисы Electron-клиента, что и десктоп с
// планшетом: `electron-app/src/main/ipc/register/*`. Значит, доменов у веба
// столько же, сколько у клиента, — и перечислять их здесь НЕ НАДО: список
// доменов один (в electron-app/src/main/ipc/registerIpc.ts), копий нет.
//
// ОБРАЗЕЦ: `android-app/src/core/ipcWiring.ts` (планшет) — там та же задача:
// поднять настоящие домены поверх своей реплики. Разница — в карте отказов и в
// нескольких доменах, у которых в браузере нет своего аналога.
//
// ЧЕСТНОСТЬ ОТКАЗОВ. Каналы и домены, которых в браузере физически нет (диск,
// WIA-сканер, установщик .exe, почта ОС, PDF без диалога, локальный ИИ-модуль),
// отвечают ОТКАЗОМ С ПРИЧИНОЙ (карта отказов: `platform/web/failureMap.ts`).
// Молчащий отказ выглядит для оператора как «нет прав» — ровно тот неверный
// диагноз, который владелец ставил неверно (промт КАРМАНА #142).
//
// ГЕЙТ РАЗДЕЛОВ. `installSectionIpcGate` (electron-app/src/main/ipc/sectionGate.ts)
// подменяет `ipcMain.handle` на время установки гейта: новые домены не должны
// пройти мимо «доступа по разделам» (заказ владельца 24.11: «уровни доступа по
// пользователям на вебе такие же, как на компьютере»). Поэтому порядок
// «зарегистрировать домены → снять гейт» обязателен.

import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { getSession } from '../../../../electron-app/src/main/services/authService.js';
import type { IpcContext } from '../../../../electron-app/src/main/ipc/ipcContext.js';
import { installSectionIpcGate } from '../../../../electron-app/src/main/ipc/sectionGate.js';
import { createInProcessEngineListSource } from '../../../../electron-app/src/main/services/engineListInProcess.js';
import { registerFilesBridgeIpc } from '../../ipc/filesBridge.js';
import { registerAdminIpc } from '../../../../electron-app/src/main/ipc/register/admin.js';
import { registerAiAgentIpc } from '../../../../electron-app/src/main/ipc/register/aiAgent.js';
import { registerAiChatIpc } from '../../../../electron-app/src/main/ipc/register/aiChat.js';
import { registerAuthAndSyncIpc } from '../../../../electron-app/src/main/ipc/register/authAndSync.js';
import { registerChangesIpc } from '../../../../electron-app/src/main/ipc/register/changes.js';
import { registerChatIpc } from '../../../../electron-app/src/main/ipc/register/chat.js';
import { registerDesktopTransferIpc } from '../../../../electron-app/src/main/ipc/register/desktopTransfer.js';
import { registerChecklistsIpc } from '../../../../electron-app/src/main/ipc/register/checklists.js';
import { registerChildrenIpc } from '../../../../electron-app/src/main/ipc/register/children.js';
import { registerContractPaymentsIpc } from '../../../../electron-app/src/main/ipc/register/contractPayments.js';
import { registerContractsIpc } from '../../../../electron-app/src/main/ipc/register/contracts.js';
import { registerDraftsIpc } from '../../../../electron-app/src/main/ipc/register/drafts.js';
import { registerEmployeesIpc } from '../../../../electron-app/src/main/ipc/register/employees.js';
import { registerEngineActTemplatesIpc } from '../../../../electron-app/src/main/ipc/register/engineActTemplates.js';
import { registerEngineReclamationsIpc } from '../../../../electron-app/src/main/ipc/register/engineReclamations.js';
import { registerEngineVisitsIpc } from '../../../../electron-app/src/main/ipc/register/engineVisits.js';
import { registerPartInstancesIpc } from '../../../../electron-app/src/main/ipc/register/partInstances.js';
import { registerAssemblyLinesIpc } from '../../../../electron-app/src/main/ipc/register/assemblyLines.js';
import { registerPartLotsIpc } from '../../../../electron-app/src/main/ipc/register/partLots.js';
import { registerEnginesOpsAuditIpc } from '../../../../electron-app/src/main/ipc/register/enginesOpsAudit.js';
import { registerEngineBulkIntakeIpc } from '../../../../electron-app/src/main/ipc/register/engineBulkIntake.js';
import { registerEngineCardsIpc } from '../../../../electron-app/src/main/ipc/register/engineCards.js';
import { registerErpIpc } from '../../../../electron-app/src/main/ipc/register/erp.js';
import { registerLoggingIpc } from '../../../../electron-app/src/main/ipc/register/logging.js';
import { registerMaintenanceIpc } from '../../../../electron-app/src/main/ipc/register/maintenance.js';
import { registerNotesIpc } from '../../../../electron-app/src/main/ipc/register/notes.js';
import { registerOrganizationIpc } from '../../../../electron-app/src/main/ipc/register/organization.js';
import { registerPartsIpc } from '../../../../electron-app/src/main/ipc/register/parts.js';
import { registerPpeIpc } from '../../../../electron-app/src/main/ipc/register/ppe.js';
import { registerPrintFormsIpc } from '../../../../electron-app/src/main/ipc/register/printForms.js';
import { registerProductItemsIpc } from '../../../../electron-app/src/main/ipc/register/productItems.js';
import { registerProductionProgramIpc } from '../../../../electron-app/src/main/ipc/register/productionProgram.js';
import { registerReportsIpc } from '../../../../electron-app/src/main/ipc/register/reports.js';
import { registerScrapCriterionIpc } from '../../../../electron-app/src/main/ipc/register/scrapCriterion.js';
import { registerEngineScrapIpc } from '../../../../electron-app/src/main/ipc/register/engineScrap.js';
import { registerSearchProgressIpc } from '../../../../electron-app/src/main/ipc/register/searchProgress.js';
import { registerSectionFavoritesIpc } from '../../../../electron-app/src/main/ipc/register/sectionFavorites.js';
import { registerFeatureMapIpc } from '../../../../electron-app/src/main/ipc/register/featureMap.js';
import { registerServicePricingIpc } from '../../../../electron-app/src/main/ipc/register/servicePricing.js';
import { registerServicesIpc } from '../../../../electron-app/src/main/ipc/register/services.js';
import { registerWarehouseDictionariesIpc } from '../../../../electron-app/src/main/ipc/register/warehouseDictionaries.js';
import { registerSettingsIpc } from '../../../../electron-app/src/main/ipc/register/settings.js';
import { registerSignatureDefaultsIpc } from '../../../../electron-app/src/main/ipc/register/signatureDefaults.js';
import { registerSupplyRequestsIpc } from '../../../../electron-app/src/main/ipc/register/supplyRequests.js';
import { registerSystemIpc } from '../../../../electron-app/src/main/ipc/register/system.js';
import { registerTimesheetsIpc } from '../../../../electron-app/src/main/ipc/register/timesheets.js';
import { registerToolsIpc } from '../../../../electron-app/src/main/ipc/register/tools.js';
import { registerUiScreensIpc } from '../../../../electron-app/src/main/ipc/register/uiScreens.js';
import { registerWarehouseLocationsIpc } from '../../../../electron-app/src/main/ipc/register/warehouseLocations.js';
import { registerWorkOrderSignatureCaptionsIpc } from '../../../../electron-app/src/main/ipc/register/workOrderSignatureCaptions.js';
import { registerWorkOrderTemplatesIpc } from '../../../../electron-app/src/main/ipc/register/workOrderTemplates.js';
import { registerWorkOrdersIpc } from '../../../../electron-app/src/main/ipc/register/workOrders.js';
import { registerWorkSheetsIpc } from '../../../../electron-app/src/main/ipc/register/workSheets.js';
import { registerWorkshopsIpc } from '../../../../electron-app/src/main/ipc/register/workshops.js';

import { ipcMain } from './electron.js';
import { WEB_CHANNEL_RULES } from './failureMap.js';

/** Ядро, поднятое стартом клиента (порядок — `client-core/src/core/boot.ts`). */
export type WebCore = {
  db: unknown;
  /** Реплика приведённая к типу портированных сервисов. */
  serviceDb: BetterSQLite3Database;
  clientId: string;
  apiBaseUrl: string;
  syncManager: unknown;
};

/**
 * Поднять домены поверх веб-реплики.
 *
 * Порядок обязателен: сначала ВСЕ домены, потом снятие гейта разделов. Иначе
 * домен, зарегистрированный после снятия гейта, прошёл бы мимо «доступа по
 * разделам» — и на вебе стало бы видно то, что на десктопе скрыто.
 */
export function wireIpcForWeb(core: WebCore): IpcContext {
  const db = core.serviceDb;

  async function currentActor(): Promise<string> {
    const s = await getSession(db).catch(() => null);
    const u = s?.user?.username;
    return u && u.trim() ? u.trim() : 'local';
  }

  async function currentViewer(): Promise<{ login: string; role: string }> {
    const s = await getSession(db).catch(() => null);
    return { login: String(s?.user?.username ?? '').trim(), role: String(s?.user?.role ?? '').trim() };
  }

  async function currentPermissions(): Promise<Record<string, boolean>> {
    const s = await getSession(db).catch(() => null);
    const perms = { ...((s?.permissions ?? {}) as Record<string, boolean>) };
    const role = String(s?.user?.role ?? '').trim().toLowerCase();
    // Та же admin-поправка, что в десктопном registerIpc: backend шлёт только
    // masterdata.view — карточки админа должны остаться редактируемыми.
    if ((role === 'admin' || role === 'superadmin') && perms['masterdata.view'] === true) {
      perms['masterdata.edit'] = true;
    }
    return perms;
  }

  const ctx: IpcContext = {
    sysDb: db,
    dataDb: (): BetterSQLite3Database => db,
    mode: () => ({ mode: 'live' as const }),
    mgr: core.syncManager as IpcContext['mgr'],
    // Списка двигателей в браузере нет отдельным процессом (`utilityProcess` —
    // механизм Electron): список собирается здесь, как на планшете.
    engineList: createInProcessEngineListSource({ db: () => db }),
    logToFile: (message: string) => console.info(`[web-main] ${message}`),
    currentActor,
    currentViewer,
    currentPermissions,
  };

  const restoreIpcHandle = installSectionIpcGate(ctx);

  registerLoggingIpc(ctx);
  registerAuthAndSyncIpc(ctx);
  registerChangesIpc(ctx);
  registerEnginesOpsAuditIpc(ctx);
  registerEngineCardsIpc(ctx);
  registerEngineBulkIntakeIpc(ctx);
  registerDraftsIpc(ctx);
  registerEmployeesIpc(ctx);
  registerAdminIpc(ctx);
  registerChecklistsIpc(ctx);
  registerEngineActTemplatesIpc(ctx);
  registerWorkshopsIpc(ctx);
  registerSupplyRequestsIpc(ctx);
  registerWorkOrdersIpc(ctx);
  registerWorkOrderTemplatesIpc(ctx);
  registerWorkOrderSignatureCaptionsIpc(ctx);
  registerWarehouseLocationsIpc(ctx);
  registerWorkSheetsIpc(ctx);
  registerSettingsIpc(ctx);
  registerSectionFavoritesIpc(ctx);
  registerFeatureMapIpc(ctx);
  registerNotesIpc(ctx);
  registerPartsIpc(ctx);
  registerErpIpc(ctx);
  registerSearchProgressIpc(ctx);
  registerProductionProgramIpc(ctx);
  registerContractsIpc(ctx);
  registerReportsIpc(ctx);
  registerScrapCriterionIpc(ctx);
  registerEngineScrapIpc(ctx);
  registerChildrenIpc(ctx);
  registerOrganizationIpc(ctx);
  registerMaintenanceIpc(ctx);
  registerSystemIpc(ctx);

  // Домены, которые на вебе работают, но требуют платформенного нюанса.
  registerPpeIpc(ctx);
  registerPrintFormsIpc(ctx);
  // «Изделие» — домен без платформенной особенности (реплика + сервер), поэтому
  // в вебе он такой же, как на десктопе и планшете.
  registerProductItemsIpc(ctx);
  registerContractPaymentsIpc(ctx);
  registerServicePricingIpc(ctx);
  registerServicesIpc(ctx);
  registerWarehouseDictionariesIpc(ctx);
  registerSignatureDefaultsIpc(ctx);
  registerChatIpc(ctx);
  registerDesktopTransferIpc(ctx);
  registerAiAgentIpc(ctx);
  registerAiChatIpc(ctx);
  registerUiScreensIpc(ctx);
  registerTimesheetsIpc(ctx);
  registerToolsIpc(ctx);
  registerEngineReclamationsIpc(ctx);
  registerEngineVisitsIpc(ctx);
  registerPartInstancesIpc(ctx);
  registerAssemblyLinesIpc(ctx);
  registerPartLotsIpc(ctx);

  // Узкий мост вложений — общий для планшета и веба (client-core/src/ipc/
  // filesBridge.ts): десктопный домен вложений построен вокруг путей на диске,
  // которых нет ни у вкладки, ни у WebView. Каналы: preview/original/upload/
  // delete/rename — поверх того же REST API, что и на десктопе.
  registerFilesBridgeIpc(ctx);

  // Гейт разделов снимается ПОСЛЕ регистрации всех доменов (см. шапку).
  restoreIpcHandle();

  // Каналы главного процесса Electron-клиента (`electron-app/src/main/index.ts`),
  // которых нет среди register-модулей. Без них рендерер писал бы в консоль
  // «канал не заведён» на каждой загрузке — то есть МОЛЧАЛИВЫЙ отказ там, где
  // отказ должен называть причину.
  //
  // `app:version` в вебе РАБОТАЕТ: версия той же программы, только доставленная
  // сборщиком. Остальные (`backups:status`, `update:status`) физически невозможны:
  // бэкап — это файл БД на диске, обновление — установщик .exe. Их отказ —
  // с причиной, а не «канал не заведён».
  ipcMain.handle('app:ping', async () => ({ ok: true, ts: Date.now() }));
  ipcMain.handle('app:version', async () => ({
    ok: true,
    version:
      (globalThis as { __MATRICA_APP_VERSION__?: string }).__MATRICA_APP_VERSION__ ?? '0.0.0-web',
  }));
  ipcMain.handle('backups:status', async () => ({
    ok: false as const,
    error:
      'в браузере бэкап локальной базы недоступен: резервная копия — это файл на диске машины, а реплика веба лежит в хранилище браузера',
  }));
  ipcMain.handle('update:status', async () => ({
    ok: false as const,
    error:
      'в браузере обновление недоступно: установщик .exe ставится на машину оператора, а веб обновляется вместе с сервером',
  }));

  // Каналы зарегистрированных доменов, которые в браузере физически не
  // работают (PDF без диалога, часы Windows, диалог ОС). Их отказ обязан
  // называть причину, а не выглядеть как «нет доступа»: перекрываем ПОСЛЕ
  // снятия гейта разделов, иначе отказ по разделу замаскировал бы причину.
  for (const rule of WEB_CHANNEL_RULES) {
    ipcMain.handle(rule.channel, async () => ({
      ok: false as const,
      error: `в браузере не работает: ${rule.channel} — ${rule.reason}`,
    }));
  }

  return ctx;
}
