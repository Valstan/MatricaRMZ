import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';

import type {
  AuthStatus,
  ChatDeepLinkPayload,
  EngineDetails,
  EngineListItem,
  SyncProgressEvent,
  SyncStatus,
  AiAgentContext,
  AiAgentEvent,
  UiControlSettings,
  UiDisplayPrefs,
  UiShellPrefs,
  V2SessionCard,
  V2Prefs,
  V3Prefs,
  ReleaseWelcomeContent,
  ReleaseWelcomeVariant,
  SupportContact,
  ReportPresetFilters,
  ReportPresetId,
  ReportThemeId,
  WorkOrderPayload,
  SupplyRequestPayload,
  SectionMembershipSource,
} from '@matricarmz/shared';
import { CLOCK_SKEW_THRESHOLD_MS, formatClockSkew, parseReleaseWelcomeLine, pendingExportReasonText } from '@matricarmz/shared';
import {
  formatAppVersionLabel,
  formatUpdateReadyNotice,
  RELEASE_WELCOME_HISTORY,
  EMPTY_SUPPORT_CONTACT,
  hasSupportContact,
  sanitizeSupportContact,
  ENGINE_INTERNAL_NUMBER_CODE,
  ENGINE_INTERNAL_NUMBER_YEAR_CODE,
  ENGINE_RESERVATION_CODE,
  formatEngineInternalNumber,
  WorkOrderKind,
  DEFAULT_UI_CONTROL_SETTINGS,
  DEFAULT_UI_SHELL_PREFS,
  sanitizeUiShellPrefs,
  extractUserUiProfileShellPrefs,
  type UserUiProfileShellPrefs,
  DEFAULT_UI_DISPLAY_PREFS,
  DEFAULT_UI_PRESET_ID,
  sanitizeUiControlSettings,
  sanitizeUiPresetId,
  uiControlToDisplayPrefs,
  withUiControlPresetApplied,
  REPORT_PRESET_DEFINITIONS,
  MENU_TAB_ID,
  sectionLabelForTabKey,
  activeCardTab,
  canOpenCardTab,
  cardTabId,
  cardTabs,
  createTabsState,
  focusAfterClose,
  hasTab,
  listTabId,
  parseTabId,
  sessionSecondaryCard,
  sessionTabs,
  tabIdFromSessionKey,
  tabsReducer,
  type CardRef,
  type RestoredTab,
  type V3Session,
  type WorkTab,
  createEmptyDesktop,
  createEmptyDesktopUsage,
  desktopFileFromLink,
  isBuiltinDesktopLink,
  desktopMarkInboxHandled,
  desktopPendingInbox,
  desktopFileLink,
  desktopFileIcon,
  type DesktopInboxItem,
  withBuiltinDesktopShortcuts,
  stripBuiltinDesktopShortcuts,
  desktopLiveFileShortcuts,
  desktopMigrateQuickStart,
  desktopMoveToTrash,
  desktopPutShortcut,
  desktopPutFiles,
  desktopShortcutLinkKey,
  desktopToggleShortcut,
  desktopUsageAdd,
  desktopUsageBump,
  desktopUsageKeepOnly,
  desktopUsageSteps,
  sanitizeDesktopSection,
  sanitizeDesktopUsageSection,
  type DesktopPutOutcome,
  type DesktopToggleOutcome,
  type DesktopUsage,
  type UserUiProfileDesktop,
} from '@matricarmz/shared';

import { Page } from './layout/Page.js';
// Кнопка «ИИваныч» в разделах (промт КАРМАНА #176, разрез 4): открывает ту же
// вкладку «ИИваныч» с вопросом, в котором едет контекст раздела.
import { AiChatLauncherProvider } from './ai/AiChatLauncherContext.js';
import { type MenuTabId, type TabId, type TabsLayoutPrefs, MENU_TAB_LABELS, TABLET_OPERATOR_TABS, TAB_VISUALS } from './layout/Tabs.js';
import { useChromeVisibility } from './shell/ChromeVisibilityContext.js';
import { SHELL_NOTICE_MS, type ShellNotice, type ShellNoticeTone } from './shell/shellNotice.js';
import { deriveUiCaps } from './auth/permissions.js';

// «Доступ по разделам» (Ф1) больше НЕ прячет разделы в интерфейсе (решение
// владельца 15.12.2026: «интерфейс одинаковый для всех, роль — к выдаче данных»).
// Карта «таб → раздел» убрана вместе с фильтром меню: границу по разделам держат
// данные (сервер не отдаёт закрытые разделы), а не меню.
import { Button } from './components/Button.js';
import { ChatPanel } from './components/ChatPanel.js';
import { ClientOpsDialog } from './components/ClientOpsDialog.js';
import { DesktopInboxBar } from './components/DesktopInboxBar.js';
import { KasperskySetupDialog } from './components/KasperskySetupDialog.js';
import { SendFileToColleagueDialog } from './components/SendFileToColleagueDialog.js';
import { DesktopPane } from './components/DesktopPane.js';
import { openDesktopTrash } from './components/DesktopTrashBus.js';
import { useDesktopPutFilesRequest } from './components/DesktopAddFilesBus.js';
import { DesktopFilesProvider } from './components/DesktopFilesContext.js';
import { ProgramFeedbackDialog, type ProgramFeedbackKind } from './components/ProgramFeedbackDialog.js';
import { AccountSwitchDialog } from './components/AccountSwitchDialog.js';
import { ListContextMenu } from './components/ListContextMenu.js';
import { ReleaseWelcomeDecor } from './components/ReleaseWelcomeDecor.js';
import { useConfirm } from './components/ConfirmContext.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { GlobalInputAssist } from './components/GlobalInputAssist.js';
import { GlobalSearchOverlay } from './components/GlobalSearchOverlay.js';
import { SearchProgressBar } from './components/SearchProgressBar.js';
import { AiAgentChat, type AiAgentChatHandle } from './components/AiAgentChat.js';
import { AiConfirmationDialog } from './components/AiConfirmationDialog.js';
import { ScrapStageBlockHost } from './components/ScrapStageBlockHost.js';
import { useAiAgentTracker } from './ai/useAiAgentTracker.js';
import { useTabFocusSelectAll } from './hooks/useTabFocusSelectAll.js';
import { useAutoGrowInputs } from './hooks/useAutoGrowInputs.js';
import { useAdaptiveListTables } from './hooks/useAdaptiveListTables.js';
import { applyListBehaviorCssVars, setListBehaviorSettings } from './hooks/useListBehaviorSettings.js';
import {
  COLUMN_LAYOUT_CHANGE_EVENT,
  hydrateColumnLayouts,
  readAllColumnLayouts,
  setColumnLayoutUser,
} from './hooks/columnLayoutStore.js';
import {
  PANEL_LAYOUT_CHANGE_EVENT,
  hydratePanelLayouts,
  readAllPanelLayouts,
  setPanelLayoutUser,
} from './hooks/panelLayoutStore.js';
import { setFacetPanelUser } from './hooks/facetPanelStore.js';
import { useListColumnsMode } from './hooks/useListColumnsMode.js';
import { useUiMode, useTabletDevice } from './hooks/useUiMode.js';
import { useOperatorMenuPreset } from './hooks/useOperatorMenuPreset.js';
import { useLiveDataRefresh } from './hooks/useLiveDataRefresh.js';
import { useNoteReminderWatcher } from './hooks/useNoteReminderWatcher.js';
import { checkAssemblyDuplicate, formatEngineGateLabel } from './utils/assemblyDuplicateGate.js';
import { coalesceCalls } from './utils/coalesceCalls.js';
import { perfTrace } from './utils/perfTrace.js';
import { resolveDeepLinkRoute, searchHitToRoute, type DeepLinkRoute } from './utils/deepLinkRouting.js';
import { pollWhenVisible } from './utils/pollWhenVisible.js';
import { describeRejectedRow, describeSupersededRow } from './utils/syncRejected.js';
import { logUiUsage } from './utils/uiUsageLog.js';
import { resolveQuickStartTile } from './utils/favoriteShortcut.js';
import { sanitizeSectionFavoriteIds, toggleSectionFavoriteId } from './utils/sectionFavorites.js';
import { sectionGateReason, sectionGateReasonText } from './utils/sectionGateReason.js';
import type { CardCloseActions } from './cardCloseTypes.js';
// Только тип: страница грузится лениво, и обычный импорт утянул бы её в стартовый бандл.
import type { EngineCardTab } from './pages/EngineDetailsPage.js';
import { PRODUCTS_PRESET, SERVICES_PRESET } from './pages/nomenclatureDirectoryPresets.js';
import { buildV2Buttons } from './shellV2/v2ButtonCatalog.js';
import type { ActionButtonId } from './shellV2/menuActions.js';
import { V3TabShell, type OpenTab } from './shellV3/V3TabShell.js';

// Цветовые гаммы (план ui-themes-ergonomics-2026-07): оверрайды акцентных токенов
// в global.css по data-palette; 'classic' = текущая синяя (без оверрайда).
const UI_PALETTE_IDS = ['classic', 'emerald', 'terracotta', 'lilac', 'graphite'] as const;
type UiPaletteId = (typeof UI_PALETTE_IDS)[number];

type RecentVisitEntry = {
  id: string;
  at: number;
  title: string;
  link: ChatDeepLinkPayload;
};

const RECENT_VISITS_LIMIT = 10;
const NAVIGATION_HISTORY_LIMIT = 10;

/**
 * Базовые размеры интерфейса по режимам (владелец 24.11.2026, промт КАРМАНА #118).
 *
 *   comp    — обычный ПК: размеры приходят из пресета масштаба (ниже не подставляются),
 *   tablet  — «под палец»: крупно (бывшие планшетные минимумы),
 *   compact — «под стилус»: мелко, ниже десктопных.
 *
 * Итоговый размер = база режима × коэффициент масштаба пресета (`uiScale`).
 * ⚠ Инлайн-канал (`style.setProperty`) сильнее каскада: без этих баз режим не подействовал бы
 * на токены, которые ставит этот канал (прецедент PR #330).
 */
const UI_MODE_SIZE_BASE = {
  comp: { title: 18, section: 15, body: 13, muted: 12, table: 13, list: 14, card: 14, datepicker: 14, rowPadY: 2, rowPadX: 6, cardGap: 3, cardPadY: 3, cardPadX: 6 },
  // Планшет «под палец» остаётся крупнее по шрифту, но вертикальный отступ строки
  // прижат к кеглю (владелец 22.12.2026): 4px сверху/снизу, а не 10 — иначе на экран
  // входило 15 строк вместо 20+.
  tablet: { title: 22, section: 18, body: 16, muted: 14, table: 16, list: 17, card: 17, datepicker: 16, rowPadY: 4, rowPadX: 10, cardGap: 8, cardPadY: 10, cardPadX: 10 },
  compact: { title: 16, section: 13, body: 12, muted: 11, table: 12, list: 12, card: 12, datepicker: 12, rowPadY: 2, rowPadX: 4, cardGap: 3, cardPadY: 2, cardPadX: 4 },
} as const;
type UiSizeMode = keyof typeof UI_MODE_SIZE_BASE;
/** Ниже этого размера текст на экране не читается — «мелко» не значит «нечитаемо». */
const MIN_UI_SIZE = 9;
/** Границы коэффициента масштаба пресета: ниже — нечитаемо, выше — интерфейс разъезжается. */
const MIN_UI_SCALE = 0.6;
const MAX_UI_SCALE = 1.4;

/**
 * Коэффициент масштаба выбранного пресета (глобальный переключатель масштаба, владелец
 * 24.11.2026). Живёт в профиле пресета: переключение пресета в Настройках меняет размеры
 * разом — шрифты, кнопки, поля, отступы.
 */
function uiScaleOf(settings: UiControlSettings): number {
  const presetId = sanitizeUiPresetId(
    settings.presets?.defaultPresetId ?? DEFAULT_UI_PRESET_ID,
    DEFAULT_UI_PRESET_ID,
  );
  const raw = Number(settings.presets?.profiles?.[presetId]?.global?.uiScale);
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  return Math.min(MAX_UI_SCALE, Math.max(MIN_UI_SCALE, raw));
}

type StockDocumentParentTab = 'stock_documents' | 'stock_receipts' | 'stock_issues' | 'stock_transfers' | 'stock_inventory';

type AppNavigationStep = {
  id: string;
  at: number;
  link: ChatDeepLinkPayload;
};

type QuickStartScoreEntry = {
  daily: Record<string, number>;
  lastAt: number;
};

type CurrentUserProfile = {
  fullName: string;
  position: string;
  sectionId: string | null;
  sectionName: string | null;
};

const QUICK_START_DAY_MS = 24 * 60 * 60 * 1000;
const QUICK_START_RATING_WINDOW_DAYS = 10;
const QUICK_START_RATING_WINDOW_MS = QUICK_START_DAY_MS * QUICK_START_RATING_WINDOW_DAYS;

const pageModules = (import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }).glob('./pages/*.tsx');

function lazyPage(modulePath: keyof typeof pageModules, exportName: string) {
  return React.lazy(async () => {
    const loader = pageModules[modulePath];
    if (!loader) throw new Error(`Page module not found: ${String(modulePath)}`);
    const module = (await loader()) as Record<string, unknown>;
    const component = module[exportName];
    if (!component) throw new Error(`Page export "${exportName}" not found: ${String(modulePath)}`);
    return { default: component as React.ComponentType<any> };
  });
}

const EnginesPage = lazyPage('./pages/EnginesPage.tsx', 'EnginesPage');
const WorkSheetsPage = lazyPage('./pages/WorkSheetsPage.tsx', 'WorkSheetsPage');
const ProductionProgramPage = lazyPage('./pages/ProductionProgramPage.tsx', 'ProductionProgramPage');
const WorkSheetDetailsPage = lazyPage('./pages/WorkSheetDetailsPage.tsx', 'WorkSheetDetailsPage');
const EngineDetailsPage = lazyPage('./pages/EngineDetailsPage.tsx', 'EngineDetailsPage');
const EngineBrandsPage = lazyPage('./pages/EngineBrandsPage.tsx', 'EngineBrandsPage');
const EngineBrandDetailsPage = lazyPage('./pages/EngineBrandDetailsPage.tsx', 'EngineBrandDetailsPage');
const EngineBrandGroupsPage = lazyPage('./pages/EngineBrandGroupsPage.tsx', 'EngineBrandGroupsPage');
const EngineBrandGroupDetailsPage = lazyPage('./pages/EngineBrandGroupDetailsPage.tsx', 'EngineBrandGroupDetailsPage');
const ChangesPage = lazyPage('./pages/ChangesPage.tsx', 'ChangesPage');
const ReportsCatalogPage = lazyPage('./pages/ReportsCatalogPage.tsx', 'ReportsCatalogPage');
const ReportPresetPage = lazyPage('./pages/ReportPresetPage.tsx', 'ReportPresetPage');
const MasterdataPage = lazyPage('./pages/AdminPage.tsx', 'MasterdataPage');
const CounterpartiesPage = lazyPage('./pages/CounterpartiesPage.tsx', 'CounterpartiesPage');
const CounterpartyDetailsPage = lazyPage('./pages/CounterpartyDetailsPage.tsx', 'CounterpartyDetailsPage');
const ContractsPage = lazyPage('./pages/ContractsPage.tsx', 'ContractsPage');
const ContractDetailsPage = lazyPage('./pages/ContractDetailsPage.tsx', 'ContractDetailsPage');
const AuthPage = lazyPage('./pages/AuthPage.tsx', 'AuthPage');
const SupplyRequestsPage = lazyPage('./pages/SupplyRequestsPage.tsx', 'SupplyRequestsPage');
const SupplyRequestDetailsPage = lazyPage('./pages/SupplyRequestDetailsPage.tsx', 'SupplyRequestDetailsPage');
const WorkOrdersPage = lazyPage('./pages/WorkOrdersPage.tsx', 'WorkOrdersPage');
const WorkOrderDetailsPage = lazyPage('./pages/WorkOrderDetailsPage.tsx', 'WorkOrderDetailsPage');
const WorkOrderTemplatesPage = lazyPage('./pages/WorkOrderTemplatesPage.tsx', 'WorkOrderTemplatesPage');
const PartsPage = lazyPage('./pages/PartsPage.tsx', 'PartsPage');
const ToolsPage = lazyPage('./pages/ToolsPage.tsx', 'ToolsPage');
const ToolDetailsPage = lazyPage('./pages/ToolDetailsPage.tsx', 'ToolDetailsPage');
const ToolPropertiesPage = lazyPage('./pages/ToolPropertiesPage.tsx', 'ToolPropertiesPage');
const ToolPropertyDetailsPage = lazyPage('./pages/ToolPropertyDetailsPage.tsx', 'ToolPropertyDetailsPage');
const EmployeesPage = lazyPage('./pages/EmployeesPage.tsx', 'EmployeesPage');
const ChildrenPage = lazyPage('./pages/ChildrenPage.tsx', 'ChildrenPage');
const OrganizationPage = lazyPage('./pages/OrganizationPage.tsx', 'OrganizationPage');
const PrintFormsPage = lazyPage('./pages/PrintFormsPage.tsx', 'PrintFormsPage');
const PrintDocumentsPage = lazyPage('./pages/PrintDocumentsPage.tsx', 'PrintDocumentsPage');
const TimesheetsPage = lazyPage('./pages/TimesheetsPage.tsx', 'TimesheetsPage');
const TimesheetGridPage = lazyPage('./pages/TimesheetGridPage.tsx', 'TimesheetGridPage');
const EmployeeDetailsPage = lazyPage('./pages/EmployeeDetailsPage.tsx', 'EmployeeDetailsPage');
const MasterdataWorkshopsPage = lazyPage('./pages/MasterdataWorkshopsPage.tsx', 'MasterdataWorkshopsPage');
const WarehouseLocationsPage = lazyPage('./pages/WarehouseLocationsPage.tsx', 'WarehouseLocationsPage');
const WarehouseLocationsAdminPage = lazyPage('./pages/WarehouseLocationsAdminPage.tsx', 'WarehouseLocationsAdminPage');
const SupplyToolMovementsPage = lazyPage('./pages/SupplyToolMovementsPage.tsx', 'SupplyToolMovementsPage');
const ServicesPage = lazyPage('./pages/ServicesPage.tsx', 'ServicesPage');
const ServicePriceOrdersPage = lazyPage('./pages/ServicePriceOrdersPage.tsx', 'ServicePriceOrdersPage');
const PpeNormsPage = lazyPage('./pages/PpeNormsPage.tsx', 'PpeNormsPage');
const PpeGroupsPage = lazyPage('./pages/PpeGroupsPage.tsx', 'PpeGroupsPage');
const PpeCollectivePage = lazyPage('./pages/PpeCollectivePage.tsx', 'PpeCollectivePage');
const PpeImportPage = lazyPage('./pages/PpeImportPage.tsx', 'PpeImportPage');
const PpeCardsPage = lazyPage('./pages/PpeCardsPage.tsx', 'PpeCardsPage');
const PpeCardDetailsPage = lazyPage('./pages/PpeCardDetailsPage.tsx', 'PpeCardDetailsPage');
const PpeStockPage = lazyPage('./pages/PpeStockPage.tsx', 'PpeStockPage');
const PpeReportsPage = lazyPage('./pages/PpeReportsPage.tsx', 'PpeReportsPage');
const PpeVacationSchedulePage = lazyPage('./pages/PpeVacationSchedulePage.tsx', 'PpeVacationSchedulePage');
const UserScreensPage = lazyPage('./pages/UserScreensPage.tsx', 'UserScreensPage');
// Карта функций программы (заказ владельца 10.12.2026): разделы, модули, списки,
// действия и сущности — как названы в исходниках и как связаны.
const FeatureMapPage = lazyPage('./pages/FeatureMapPage.tsx', 'FeatureMapPage');
const UserScreenViewPage = lazyPage('./pages/UserScreenViewPage.tsx', 'UserScreenViewPage');
const ScreenEditorPage = lazyPage('./pages/ScreenEditorPage.tsx', 'ScreenEditorPage');
const ServicesByBrandPage = lazyPage('./pages/ServicesByBrandPage.tsx', 'ServicesByBrandPage');
const NomenclaturePage = lazyPage('./pages/NomenclaturePage.tsx', 'NomenclaturePage');
const PartsDedupePage = lazyPage('./pages/PartsDedupePage.tsx', 'PartsDedupePage');
const EmptyCardsCleanupPage = lazyPage('./pages/EmptyCardsCleanupPage.tsx', 'EmptyCardsCleanupPage');
const DraftsPage = lazyPage('./pages/DraftsPage.tsx', 'DraftsPage');
const NomenclatureDetailsPage = lazyPage('./pages/NomenclatureDetailsPage.tsx', 'NomenclatureDetailsPage');
const StockBalancesPage = lazyPage('./pages/StockBalancesPage.tsx', 'StockBalancesPage');
const StockDocumentsPage = lazyPage('./pages/StockDocumentsPage.tsx', 'StockDocumentsPage');
const StockDocumentDetailsPage = lazyPage('./pages/StockDocumentDetailsPage.tsx', 'StockDocumentDetailsPage');
const StockInventoryPage = lazyPage('./pages/StockInventoryPage.tsx', 'StockInventoryPage');
const RepairFundAuditPage = lazyPage('./pages/RepairFundAuditPage.tsx', 'RepairFundAuditPage');
const WarehouseAnalyticsPage = lazyPage('./pages/WarehouseAnalyticsPage.tsx', 'WarehouseAnalyticsPage');
const WorkshopStatsPage = lazyPage('./pages/WorkshopStatsPage.tsx', 'WorkshopStatsPage');
const EngineRmzNumbersPage = lazyPage('./pages/EngineRmzNumbersPage.tsx', 'EngineRmzNumbersPage');
// Заезды двигателя (этап A): один заезд — одна карточка списка.
const EngineVisitsPage = lazyPage('./pages/EngineVisitsPage.tsx', 'EngineVisitsPage');
const PartInstancesPage = lazyPage('./pages/PartInstancesPage.tsx', 'PartInstancesPage');
const PartLotsPage = lazyPage('./pages/PartLotsPage.tsx', 'PartLotsPage');
// Изделия (продукция) — свой раздел рядом с двигателями (заказ владельца
// 09.12.2026): свой список и своя карточка с этапами изделия.
const ProductItemsPage = lazyPage('./pages/ProductItemsPage.tsx', 'ProductItemsPage');
const ProductItemDetailsPage = lazyPage('./pages/ProductItemDetailsPage.tsx', 'ProductItemDetailsPage');
const FileSearchPage = lazyPage('./pages/FileSearchPage.tsx', 'FileSearchPage');
const CustomReportsPage = lazyPage('./pages/CustomReportsPage.tsx', 'CustomReportsPage');
const ReportTemplatesShowcasePage = lazyPage('./pages/ReportTemplatesShowcasePage.tsx', 'ReportTemplatesShowcasePage');
const AccessSectionsPage = lazyPage('./pages/AccessSectionsPage.tsx', 'AccessSectionsPage');
const EngineAssemblyBomPage = lazyPage('./pages/EngineAssemblyBomPage.tsx', 'EngineAssemblyBomPage');
const RepairNormsPage = lazyPage('./pages/RepairNormsPage.tsx', 'RepairNormsPage');
const EngineAssemblyBomDetailsPage = lazyPage('./pages/EngineAssemblyBomDetailsPage.tsx', 'EngineAssemblyBomDetailsPage');
const SimpleMasterdataDetailsPage = lazyPage('./pages/SimpleMasterdataDetailsPage.tsx', 'SimpleMasterdataDetailsPage');
const SettingsPage = lazyPage('./pages/SettingsPage.tsx', 'SettingsPage');
const NotesPage = lazyPage('./pages/NotesPage.tsx', 'NotesPage');
const HistoryPage = lazyPage('./pages/HistoryPage.tsx', 'HistoryPage');
const SuperadminAuditPage = lazyPage('./pages/SuperadminAuditPage.tsx', 'SuperadminAuditPage');
// Экран управления пользователями — перенесён из веб-админа (этап 6 нити
// веб-паритета): веб-админ теперь оболочка над общим рендерером, и его
// собственная копия экрана удалена.
const AdminUsersPage = lazyPage('./pages/AdminUsersPage.tsx', 'AdminUsersPage');
// Админ-консоль супер-админа (клиенты парка, диагностика, статистика) —
// экраны старого веб-админа, перенесённые в общий рендерер 15.12.2026.
const SuperadminConsolePage = lazyPage('./pages/SuperadminConsolePage.tsx', 'SuperadminConsolePage');
// «Удалённое за 3 дня» (промт КАРМАНА #169) — рядом с журналом действий.
const DeletedObjectsPage = lazyPage('./pages/DeletedObjectsPage.tsx', 'DeletedObjectsPage');

/**
 * Строка новинки в окне приветствия: `**зачин**` — жирным, символы `*` не видны,
 * эмодзи-маркер — в колонке точки (промт КАРМАНА #162).
 */
function renderReleaseWelcomeLine(text: string, withDot: boolean) {
  const { marker, lead, rest } = parseReleaseWelcomeLine(text);
  return (
    <>
      {withDot ? (
        <span className="release-welcome-list-dot" aria-hidden="true">
          {marker || '✦'}
        </span>
      ) : null}
      <span className="release-welcome-line">
        {!withDot && marker ? <span className="release-welcome-line-marker">{marker} </span> : null}
        {lead ? <strong className="release-welcome-line-lead">{lead}</strong> : null}
        {lead && rest ? ' ' : null}
        {rest}
      </span>
    </>
  );
}

function recentVisitsStorageKey(userId: string) {
  return `matrica:recent-visits:${userId}`;
}

// Same rule useLiveDataRefresh applies via skipWhenInteracting: a sync-driven card reload replaces
// every field from the server copy, so it must not fire while the operator is typing into one.
function isEditingAField() {
  if (!document.hasFocus()) return false;
  const active = document.activeElement;
  return (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement
  );
}

// Signature over the row's DISPLAYED fields, not just the engine entity's own
// updatedAt. Контрагент/контракт (customerName/contractName), dates, scrap flag
// and attachment previews are denormalized — derived from related attributes /
// the contract — and change WITHOUT bumping the engine's updatedAt (e.g. when an
// engine is attached to a contract from the contract card). A guard keyed only on
// updatedAt/syncStatus treats such rows as unchanged and discards a correctly
// refetched list, so the list keeps showing stale контрагент/contract.
//
// Лежит вне компонента: подпись читает только свой аргумент, а объявленная внутри
// она пересоздавалась на каждый рендер и тянула за собой refreshEngines — из-за чего
// подписка на импульсы живых данных переподписывалась на каждом кадре.
function engineRowSignature(e: EngineListItem): string {
  return [
    e.id,
    e.updatedAt ?? 0,
    e.syncStatus ?? '',
    e.engineNumber ?? '',
    // Сквозные номера карточек выдаёт сервер, и они приезжают СВОИМ pull'ом — правки
    // самой карточки в этот момент может не быть. Без номера в подписи перечитанный
    // список выглядит «тем же», отбрасывается — и оператор не увидит номер, пока не
    // изменится что-то другое. Список номера (РМЗ) и номер изделия (Э5.2c) — оба.
    e.rmzCode ?? '',
    e.productNumber ?? '',
    e.internalNumber ?? '',
    e.internalNumberYear ?? '',
    e.engineBrand ?? '',
    e.customerName ?? '',
    e.contractName ?? '',
    e.arrivalDate ?? '',
    e.shippingDate ?? '',
    e.isScrap ? 1 : 0,
    // Поля ступеней фильтра обязаны быть в подписи. Они меняются БЕЗ правки самой сущности:
    // акт — это операция, история ремонта и переезд в цех — тоже. При сравнении по неполной
    // подписи свежий список выглядел «таким же», отбрасывался, и фильтр показывал «событий
    // нет» у двигателя, у которого событие только что записали (поймано смоуком 08.09.2026).
    e.hasCompletenessAct ? 1 : 0,
    // Без даты в подписи перечитанный список выглядит прежним и отбрасывается —
    // этап «Комплектовка» после проводки не обновился бы до перезахода.
    e.completenessActDate ?? '',
    e.hasDefectAct ? 1 : 0,
    e.defectDate ?? '',
    e.workshopId ?? '',
    e.lastHistoryAction ?? '',
    e.lastHistoryAt ?? '',
    e.lastSheetNode ?? '',
    e.lastSheetAt ?? '',
    e.lastStageCode ?? '',
    e.lastStageAt ?? '',
    Object.entries(e.statusDates ?? {})
      .map(([code, ms]) => `${code}=${ms}`)
      .join(','),
    (e.attachmentPreviews ?? []).map((p) => p.id).join(','),
  ].join('|');
}

function sameEngineList(a: EngineListItem[], b: EngineListItem[]) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (!left || !right) return false;
    if (engineRowSignature(left) !== engineRowSignature(right)) return false;
  }
  return true;
}

/** Кто попросил перечитать список двигателей — видно в сводке perfTrace. */
type EnginesRefreshReason = 'sync_done' | 'live_pulse' | 'manual';

/** Окно схлопывания повторных перечитываний списка: 'done' синка и импульс живых данных. */
const ENGINES_REFRESH_WINDOW_MS = 3000;

/**
 * Таблицы, от которых зависит строка списка двигателей. Чат, аудит и прочий шум
 * синка список не меняют — полный EAV-скан на каждый такой тик и есть «тяжесть»
 * на слабых машинах. Без потаблички (старый прогон) или с пустой — обновляем,
 * как раньше: пропуск только при явном «двигательных таблиц нет».
 */
const ENGINE_SYNC_TABLES = new Set([
  'entities',
  'attribute_defs',
  'attribute_values',
  'operations',
  'erp_engine_inventory_lines',
]);

function syncPulledEngineTables(evt: { counts?: { tables?: Record<string, number> } | undefined }): boolean {
  const tables = evt.counts?.tables;
  if (!tables) return true;
  const names = Object.keys(tables);
  if (names.length === 0) return true;
  return names.some((t) => ENGINE_SYNC_TABLES.has(t));
}

function quickStartRatingsStorageKey(userId: string) {
  return `matrica:history:quick-start-ratings:${userId}`;
}

/** Несвёрнутые открытия ярлыков: копятся локально между редкими записями профиля. */
function desktopUsagePendingStorageKey(userId: string) {
  return `matrica:desktop:usage-pending:${userId}`;
}

/** Как редко свёртка уезжает наверх. Одна запись профиля = две строки ledger (M79). */
const DESKTOP_USAGE_FOLD_MS = 5 * 60_000;
/** Через сколько показывать вращение значка синка: короткие прогоны не мигают. */
const SYNC_SPIN_DELAY_MS = 400;

// Default «Табель» shortcut in «Мой круг»: seeded once per client (this flag), so the
// client can later remove the tile (right-click → «Убрать из избранного») and it stays
// removed instead of being re-added on every login.
const TIMESHEET_SHORTCUT_ID = 'tab:timesheets';
function timesheetShortcutSeededKey(userId: string) {
  return `matrica:shortcuts:seeded:timesheets:${userId}`;
}

function appLinkSignature(link: ChatDeepLinkPayload) {
  return JSON.stringify({
    tab: link.tab,
    engineId: link.engineId ?? null,
    engineBrandId: link.engineBrandId ?? null,
    requestId: link.requestId ?? null,
    partId: link.partId ?? null,
    toolId: link.toolId ?? null,
    toolPropertyId: link.toolPropertyId ?? null,
    contractId: link.contractId ?? null,
    employeeId: link.employeeId ?? null,
    productId: link.productId ?? null,
    serviceId: link.serviceId ?? null,
    counterpartyId: link.counterpartyId ?? null,
    nomenclatureId: link.nomenclatureId ?? null,
    stockDocumentId: link.stockDocumentId ?? null,
    reportPresetId: link.reportPresetId ?? null,
  });
}

function normalizeQuickStartTab(tab: string): TabId | null {
  const source = String(tab ?? '').trim();
  if (!source || source === 'auth' || source === 'history') return null;
  const direct = source as TabId;
  const parent = CARD_PARENT_TAB[direct];
  return parent ?? direct;
}

function toQuickStartDayBucket(ts: number) {
  return Math.floor(ts / QUICK_START_DAY_MS);
}

function normalizeQuickStartScores(raw: unknown, now = Date.now()): Record<string, QuickStartScoreEntry> {
  if (!raw || typeof raw !== 'object') return {};
  const minBucket = toQuickStartDayBucket(now - QUICK_START_RATING_WINDOW_MS);
  const out: Record<string, QuickStartScoreEntry> = {};
  for (const [tab, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!tab) continue;
    const entry = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    const legacyScore = Number(entry.score ?? 0);
    const lastAtRaw = Number(entry.lastAt ?? 0);
    const fallbackLastAt = Number.isFinite(lastAtRaw) && lastAtRaw > 0 ? Math.floor(lastAtRaw) : now;
    const rawDaily =
      entry.daily && typeof entry.daily === 'object'
        ? (entry.daily as Record<string, unknown>)
        : legacyScore > 0
          ? { [String(toQuickStartDayBucket(fallbackLastAt))]: legacyScore }
          : {};
    const daily: Record<string, number> = {};
    for (const [bucketKey, countRaw] of Object.entries(rawDaily)) {
      const bucket = Number(bucketKey);
      const count = Number(countRaw);
      if (!Number.isFinite(bucket) || !Number.isFinite(count)) continue;
      if (bucket < minBucket) continue;
      const safeCount = Math.max(0, Math.floor(count));
      if (safeCount <= 0) continue;
      const key = String(Math.floor(bucket));
      daily[key] = Number(daily[key] ?? 0) + safeCount;
    }
    if (Object.keys(daily).length === 0) continue;
    out[tab] = {
      daily,
      lastAt: fallbackLastAt,
    };
  }
  return out;
}

function addQuickStartVisit(
  prev: Record<string, QuickStartScoreEntry>,
  tab: string,
  at = Date.now(),
): Record<string, QuickStartScoreEntry> {
  const normalized = normalizeQuickStartScores(prev, at);
  const bucketKey = String(toQuickStartDayBucket(at));
  const current = normalized[tab] ?? { daily: {}, lastAt: at };
  const nextDaily = { ...current.daily, [bucketKey]: Number(current.daily[bucketKey] ?? 0) + 1 };
  const next = {
    ...normalized,
    [tab]: {
      daily: nextDaily,
      lastAt: at,
    },
  };
  return normalizeQuickStartScores(next, at);
}

function projectQuickStartRatings(scores: Record<string, QuickStartScoreEntry>, now = Date.now()) {
  const normalized = normalizeQuickStartScores(scores, now);
  return Object.entries(normalized)
    .map(([tab, info]) => ({
      tab,
      score: Object.values(info.daily).reduce((sum, value) => sum + Number(value ?? 0), 0),
      lastAt: Number(info.lastAt ?? 0),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.lastAt - a.lastAt);
}

const CHAT_NEW_MESSAGE_SOUND_FILE = './oh-oh-icq-sound.ogg';
const CHAT_PENDING_SOUND_FILE = './melodious-notification-sound.ogg';

function parseRecentVisits(raw: string | null): RecentVisitEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item: any) => ({
        id: String(item?.id ?? ''),
        at: Number(item?.at ?? 0),
        title: String(item?.title ?? '').trim(),
        link: item?.link as ChatDeepLinkPayload,
      }))
      .filter((item) => item.id && item.at > 0 && item.title && item.link?.kind === 'app_link' && typeof item.link?.tab === 'string')
      .slice(0, RECENT_VISITS_LIMIT);
  } catch {
    return [];
  }
}

function upsertRecentVisit(list: RecentVisitEntry[], entry: RecentVisitEntry): RecentVisitEntry[] {
  const signature = appLinkSignature(entry.link);
  const next = [entry, ...(Array.isArray(list) ? list : []).filter((row) => appLinkSignature(row.link) !== signature)];
  return next.slice(0, RECENT_VISITS_LIMIT);
}

function appTabTitle(tab: string): string {
  const labels: Record<string, string> = {
    history: 'История',
    engines: 'Продукция',
    engine_rmz_numbers: 'Номера РМЗ',
    engine_visits: 'Заезды',
    part_instances: 'Экземпляры деталей',
    part_lots: 'Партии деталей',
    work_sheets: 'Этапы ремонта',
    assembly_forecast: 'Прогноз сборки',
    engine: 'Карточка двигателя',
    engine_brands: 'Марки двигателей',
    engine_brand: 'Карточка марки двигателя',
    engine_brand_groups: 'Группы марок',
    engine_brand_group: 'Карточка группы марок',
    contracts: 'Контракты',
    contract: 'Карточка контракта',
    counterparties: 'Контрагенты',
    counterparty: 'Карточка контрагента',
    requests: 'Заявки',
    request: 'Карточка заявки',
    work_orders: 'Наряды',
    work_order: 'Карточка наряда',
    work_order_templates: 'Шаблоны нарядов',
    parts: 'Детали',
    tools: 'Инструменты',
    tool: 'Карточка инструмента',
    tool_properties: 'Свойства инструмента',
    tool_property: 'Карточка свойства инструмента',
    employees: 'Сотрудники',
    employee: 'Карточка сотрудника',
    timesheets: 'Табель',
    timesheet: 'Карточка табеля',
    products: 'Товары',
    product: 'Карточка товара',
    services: 'Услуги',
    services_by_brand: 'Услуги по маркам',
    service_price_orders: 'Приказы о ценах',
    service: 'Карточка услуги',
    ppe_cards: 'Карточки СИЗ',
    ppe_card: 'Карточка выдачи СИЗ',
    ppe_norms: 'Нормы выдачи',
    ppe_groups: 'Группы',
    ppe_collective: 'Коллективная выдача',
    ppe_import: 'Импорт СИЗ',
    ppe_stock: 'Склад СИЗ',
    ppe_reports: 'Отчёты СИЗ',
    ppe_vacations: 'График отпусков',
    nomenclature: 'Номенклатура',
    parts_dedupe: 'Дубли номенклатуры',
    empty_cards: 'Пустые карточки',
    drafts: 'Черновики',
    engine_assembly_bom: 'BOM двигателей',
    repair_norms: 'Нормы ремонта',
    engine_assembly_bom_item: 'Карточка BOM двигателя',
    nomenclature_item: 'Карточка номенклатуры',
    stock_balances: 'Остатки',
    stock_receipts: 'Приход',
    stock_issues: 'Расход',
    stock_transfers: 'Перемещения',
    stock_documents: 'Складские документы',
    stock_document: 'Карточка складского документа',
    stock_inventory: 'Инвентаризация',
    reports: 'Отчёты',
    report_preset: 'Шаблон отчёта',
    changes: 'Изменения',
    notes: 'Заметки',
    settings: 'Настройки',
    masterdata: 'Справочники',
    user_screens: 'Мои экраны',
    user_screen: 'Экран',
  };
  return labels[tab] ?? tab;
}

// Подписи разделов. Модульная константа, а не переменная компонента: её читает
// setTabState-адаптер, объявленный выше по телу рендера (иначе TDZ на первом же вызове).
const MENU_LABELS: Record<MenuTabId, string> = {
  children: 'Дети',
  organization: 'Организационное',
  print_forms: 'Печатные формы',
  print_documents: 'Документы и заявки',
  admin_users: 'Пользователи',
  // Админ-консоль: клиенты парка, диагностика, статистика — экраны старого
  // веб-админа, перенесённые в общий рендерер (15.12.2026).
  admin_console: 'Администрирование',
  history: 'История',
  user_screens: 'Мои экраны',
  masterdata: 'Справочники',
  contracts: 'Контракты',
  changes: 'Изменения',
  engines: 'Продукция',
  // Изделия (продукция) — свой раздел рядом с двигателями (заказ владельца
  // 09.12.2026): редукторы, каркасы и прочая продукция. В Э4 он остаётся
  // отдельным разделом: право `products.view` входит в базовый набор оператора,
  // а список «Продукция» — за `engines.view`; сведение прав — Э2.3.
  product_items: 'Изделия',
  file_search: 'Поиск по файлам',
  engine_rmz_numbers: 'Номера РМЗ',
  engine_visits: 'Заезды',
  part_instances: 'Экземпляры деталей',
  part_lots: 'Партии деталей',
  production_program: 'Производственная программа',
  work_sheets: 'Этапы ремонта',
  assembly_forecast: 'Прогноз сборки',
  engine_brands: 'Марки двигателей',
  engine_brand_groups: 'Группы марок',
  counterparties: 'Контрагенты',
  requests: 'Заявки',
  work_orders: 'Наряды',
  work_order_templates: 'Шаблоны нарядов',
  parts: 'Детали',
  tools: 'Инструменты',
  tool_accounting: 'Учёт инструментов',
  products: 'Товары',
  services: 'Услуги',
  services_by_brand: 'Услуги по маркам',
  service_price_orders: 'Приказы о ценах',
  ppe_cards: 'Карточки СИЗ',
  ppe_norms: 'Нормы выдачи',
  ppe_groups: 'Группы',
  ppe_collective: 'Коллективная выдача',
  ppe_import: 'Импорт СИЗ',
  ppe_stock: 'Склад СИЗ',
  ppe_reports: 'Отчёты СИЗ',
  ppe_vacations: 'График отпусков',
  nomenclature: 'Номенклатура',
  parts_dedupe: 'Дубли номенклатуры',
  empty_cards: 'Пустые карточки',
  drafts: 'Черновики',
  engine_assembly_bom: 'BOM двигателей',
  repair_norms: 'Нормы ремонта',
  stock_balances: 'Остатки',
  stock_documents: 'Документы',
  stock_receipts: 'Приход',
  stock_issues: 'Расход',
  stock_transfers: 'Перемещения',
  stock_inventory: 'Инвентаризация',
  repair_fund_audit: 'Ревизия ремфонда',
  warehouse_analytics: 'Аналитика выпуска',
  workshop_stats: 'Статистика цехов',
  employees: 'Сотрудники',
  timesheets: 'Табель',
  access_sections: 'Доступы по разделам',
  opencode_nodes: 'OpenCode-узлы',
  reports: 'Отчёты',
  custom_reports: 'Мои отчёты',
  report_templates: 'Готовые отчёты',
  audit: 'Журнал',
  deleted: 'Удалённое',
  admin: 'Админ',
  auth: 'Вход',
  notes: 'Заметки',
  settings: 'Настройки',
  workshops: 'Цеха',
  warehouses_admin: 'Склады и цеха',
  warehouse_locations: 'Локации',
  // Карта функций — подпись вкладки раздела (заказ владельца 10.12.2026).
  feature_map: 'Карта функций',
};

/** Подпись вкладки раздела: у карточных TabId подписи нет — там ярлык даёт v2CardTitle. */
function sectionTabLabel(tabId: TabId): string {
  // Детальная вкладка без своей подписи (`product_item`) берёт название своего
  // раздела из общего реестра — иначе на вкладке висел бы технический ключ.
  return MENU_LABELS[tabId as MenuTabId] ?? sectionLabelForTabKey(String(tabId));
}

/** Раздел, который может жить вкладкой списка (у карточных видов подписи нет). */
function isKnownSectionTab(tabId: TabId): boolean {
  return MENU_LABELS[tabId as MenuTabId] !== undefined;
}

const SINGLETON_TAB_LABELS: Record<'chat' | 'ai_chat' | 'settings', string> = {
  // Этап 5 (19.08б): вкладка чата стала экраном «Верстак» — чат слева,
  // ярлыки/папки/корзина справа. Id 'chat' сохранён: восстановление сессий,
  // deep-link'и и бейдж непрочитанных продолжают работать без миграции.
  chat: 'Чат',
  ai_chat: 'ИИваныч',
  settings: 'Настройки',
};

/** Фолбэк-заголовок «Вид · id6» — маркер, что человекопонятное имя ещё не резолвнуто. */
function isFallbackCardTitle(t: string): boolean {
  return / · [0-9a-f]{6}$/i.test(t);
}

/**
 * Виды карточек, которые умеет вторая панель сравнения (switch в renderSecondaryCard).
 * `user_screen` в него не входит — там default «нельзя открыть во второй панели»,
 * поэтому ⑃ для него не предлагаем.
 */
const SECONDARY_CARD_KINDS: ReadonlyArray<TabId> = [
  'engine',
  'engine_brand',
  'engine_brand_group',
  'request',
  'work_order',
  'contract',
  'counterparty',
  'employee',
  'product',
  'service',
  'nomenclature_item',
  'tool',
  'tool_property',
  'engine_assembly_bom_item',
  'stock_document',
  'report_preset',
  'work_sheet',
];

const CARD_PARENT_TAB: Partial<Record<TabId, TabId>> = {
  engine: 'engines',
  engine_brand: 'engine_brands',
  engine_brand_group: 'engine_brand_groups',
  request: 'requests',
  work_order: 'work_orders',
  tool: 'tools',
  tool_property: 'tool_properties',
  employee: 'employees',
  timesheet: 'timesheets',
  contract: 'contracts',
  counterparty: 'counterparties',
  product: 'nomenclature',
  service: 'nomenclature',
  nomenclature_item: 'nomenclature',
  engine_assembly_bom_item: 'engine_assembly_bom',
  stock_document: 'stock_documents',
  report_preset: 'reports',
  work_sheet: 'work_sheets',
  user_screen: 'user_screens',
  ppe_card: 'ppe_cards',
};

const CARD_DETAIL_TABS: ReadonlyArray<TabId> = [
  'engine',
  'work_sheet',
  'engine_brand',
  'engine_brand_group',
  'request',
  'work_order',
  'tool',
  'tool_property',
  'employee',
  'contract',
  'counterparty',
  'product',
  'service',
  'nomenclature_item',
  'engine_assembly_bom_item',
  'stock_document',
  'report_preset',
  'user_screen',
  'ppe_card',
];

/**
 * Этапы, на которых обновление ИДЁТ и полоса должна быть видна. «Скачано, ждёт перезапуска» —
 * не в списке: там полоса погасла, а оператору сказано сообщением.
 */
const UPDATE_ACTIVE_STAGES = ['checking', 'downloading', 'verifying', 'installing', 'restarting'];

/**
 * Как часто напоминать про готовое обновление, пока оператор его не поставил.
 * Плашка гаснет за секунды, а обновление может ждать сутки — молчаливое ожидание
 * выглядит как «обновлений нет» (владелец 21.11.2026: «у меня стоит 136 версия и не
 * обновляется на следующие»).
 */
const UPDATE_REMINDER_EVERY_MS = 30 * 60_000;

/**
 * Короткий текст ошибки для баннера оператора.
 *
 * Текст ошибки может прийти из любого места (главный процесс, сетевой сбой), а в
 * баннере читается только короткая строка. Страница антивируса на 170 КБ уехала
 * прямо в чат владельцу (инцидент 23.11.2026) — потому текст режем здесь, последним
 * рубежом перед глазами оператора.
 */
function clipOperatorError(text: string, max = 300): string {
  const flat = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max).trimEnd()}…`;
}

/**
 * Состояние обновления из главного процесса (канал `update:appState`).
 * Общий процент и этап пришли из main — полоса одна, и она не прыгает назад.
 */
type UpdateStateView = {
  state: string;
  version?: string | null;
  progress?: number | null;
  overallPct?: number | null;
  stage?: string | null;
  fromVersion?: string | null;
  toVersion?: string | null;
  etaSeconds?: number | null;
};

export function App() {
  const { pickChoice } = useConfirm();
  const [fatalError, setFatalError] = useState<{ message: string; stack?: string | null } | null>(null);
  const [fatalOpen, setFatalOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  // Постоянное состояние «требуется обновление» (сервер отказал по версии сборки):
  // плашка не гаснет и переживает перезапуск, офлайн-очередь не трогается.
  const [upgradeRequired, setUpgradeRequired] = useState<{
    requiredVersion: string | null;
    clientVersion: string | null;
    surface: 'push' | 'pull';
  } | null>(null);
  // Двухклик-подтверждение «Отбросить» у rejected-строки (09.10.2026): снос локальной
  // работы — осознанное действие, а не случайный клик по баннеру.
  const [dropConfirmId, setDropConfirmId] = useState<string | null>(null);
  // Неотправленные данные, лежащие файлом на машине: оператор должен отдать файл
  // администратору. Текст отчёта копируется в буфер — отправлять его на сервер нельзя,
  // данные живут на машине оператора, а не в чате.
  const [pendingExportNote, setPendingExportNote] = useState('');
  const [pendingExportText, setPendingExportText] = useState<string | null>(null);

  /** Показать файл-выгрузку в Проводнике — оператору остаётся приложить его к отчёту. */
  async function revealPendingExport() {
    const file = syncStatus?.pendingExport?.files?.[0];
    if (!file) return;
    try {
      const r = await window.matrica.sync.revealPendingExport({ name: file.name });
      if (r?.ok) {
        setPendingExportNote('Файл показан в Проводнике — приложите его к отчёту администратору.');
        return;
      }
      setPendingExportNote(`Не удалось показать файл: ${clipOperatorError(r?.error ?? 'нет файла')}`);
    } catch (e) {
      setPendingExportNote(`Не удалось показать файл: ${clipOperatorError(String(e))}`);
    }
  }

  /** Текст отчёта копируется в буфер: данные на машине, отправлять их на сервер нельзя. */
  async function copyPendingExportReport() {
    try {
      const r = await window.matrica.sync.pendingExportReport();
      if (!r?.ok) {
        setPendingExportNote(`Не удалось собрать отчёт: ${clipOperatorError(r?.error ?? 'неизвестно')}`);
        return;
      }
      await navigator.clipboard?.writeText(r.text);
      setPendingExportText(r.text);
      setPendingExportNote('Отчёт скопирован — отправьте его администратору и приложите файл.');
    } catch (e) {
      setPendingExportNote(`Не удалось собрать отчёт: ${clipOperatorError(String(e))}`);
    }
  }

  async function dropRejectedRow(table: string, rowId: string) {
    const key = `${table}:${rowId}`;
    if (dropConfirmId !== key) {
      setDropConfirmId(key);
      return;
    }
    setDropConfirmId(null);
    const r = await window.matrica.sync.dropRejectedRow({ table, rowId }).catch(() => null);
    if (!r?.ok) {
      notifyOperator(`Не вышло отбросить строку: ${(r as { error?: string } | null)?.error ?? 'unknown'}`, 'error');
      return;
    }
    // Надгробие уезжает ближайшим синком — пинаем его сразу, чтобы баннер погас.
    await window.matrica.sync.run().catch(() => null);
    try {
      setSyncStatus(await window.matrica.sync.status());
    } catch {
      // ignore
    }
  }
  const [fullSyncUi, setFullSyncUi] = useState<{
    open: boolean;
    progress: number | null;
    etaMs: number | null;
    estimateMs: number | null;
    pulled?: number;
    error?: string;
    activity?: string | null;
    history?: Array<{ at: number; text: string }>;
  } | null>(null);
  const fullSyncCloseTimer = useRef<number | null>(null);
  const [releaseWelcomeUi, setReleaseWelcomeUi] = useState<{
    open: boolean;
    content: ReleaseWelcomeContent | null;
    currentVersion: string;
    previousVersion: string | null;
    supportContact: SupportContact;
    /** Оформление окна выбирает главный процесс (clientId + версия) — здесь своей случайности нет. */
    variant: ReleaseWelcomeVariant;
    logoDataUrl: string | null;
    closing: boolean;
  }>({
    open: false,
    content: null,
    currentVersion: '',
    previousVersion: null,
    supportContact: EMPTY_SUPPORT_CONTACT,
    variant: 'aurora',
    logoDataUrl: null,
    closing: false,
  });
  const [authStatus, setAuthStatus] = useState<AuthStatus>({ loggedIn: false, user: null, permissions: null });
  // Меню аккаунта в шапке (Настройки / Смена аккаунта / Выйти) + модалка смены аккаунта.
  const [accountMenuPos, setAccountMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [accountSwitchOpen, setAccountSwitchOpen] = useState(false);
  const [currentUserProfile, setCurrentUserProfile] = useState<CurrentUserProfile | null>(null);
  const [tab, setTabRaw] = useState<TabId>('history');
  // Полоса вкладок — явное состояние (shared/src/domain/tabsModel.ts). Раньше она
  // выводилась из шести независимых стейтов и расходилась с активным ключом.
  const [tabsState, dispatchTabs] = useReducer(tabsReducer, undefined, () => createTabsState('МЕНЮ'));
  // Актуальный снимок для гейта лимита: открытие карточки может выполниться ОТЛОЖЕННО
  // (pendingCardOpenRef после dirty-диалога), и снимок того рендера к тому моменту протух.
  const tabsStateRef = useRef(tabsState);
  tabsStateRef.current = tabsState;
  // Вкладка, которую нужно сфокусировать ПОСЛЕ того, как отработает dirty-guard карточки.
  // Чат/ИИваныч/МЕНЮ не имеют TabId, поэтому сами дождаться перехода не могут.
  const pendingFocusRef = useRef<string | null>(null);
  // Карточка, чьё открытие отложено dirty-диалогом: по ней убираем вкладку, если открытие сорвалось.
  const pendingCardTabRef = useRef<{ kind: TabId; entityId: string } | null>(null);
  // v2CardTitle объявлена ниже по телу рендера и пересоздаётся каждый рендер: держим её
  // в ref, чтобы openCardTab остался стабильным useCallback без ложных зависимостей.
  const cardTitleFnRef = useRef<(kind: TabId, entityId: string) => string>(() => '');
  // Latest-value ref for the mount-only sync-progress subscription below.
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const [historyInitialNoteId, setHistoryInitialNoteId] = useState<string | null>(null);
  const [recentVisits, setRecentVisits] = useState<RecentVisitEntry[]>([]);
  const [quickStartScores, setQuickStartScores] = useState<Record<string, QuickStartScoreEntry>>({});
  const [navigationHistory, setNavigationHistory] = useState<AppNavigationStep[]>([]);
  const [navigationIndex, setNavigationIndex] = useState<number>(-1);
  const lastRecordedVisitSigRef = useRef<string>('');
  const isApplyingHistoryRef = useRef(false);
  const queuedHistoryReplayRef = useRef<{
    step: AppNavigationStep;
    targetIndex: number;
    rollbackIndex: number;
  } | null>(null);
  const prevUserId = useRef<string | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [backupMode, setBackupMode] = useState<{ mode: 'live' | 'backup'; backupDate: string | null } | null>(null);

  const [engines, setEngines] = useState<EngineListItem[]>([]);
  const [selectedWorkSheetId, setSelectedWorkSheetId] = useState<string | null>(null);
  const [workSheetIsNew, setWorkSheetIsNew] = useState(false);
  const [workSheetInitialType, setWorkSheetInitialType] = useState<string | null>(null);
  // Заголовок вкладки этапа работ: id в шапке читается как мусор, а имени у
  // приложения нет — его знает только список, который открыл этот этап. Он же имя и кладёт.
  const workSheetTitleRef = useRef(new Map<string, string>());
  const [workSheetWorkshops, setWorkSheetWorkshops] = useState<Array<{ id: string; label: string }>>([]);
  const [selectedEngineId, setSelectedEngineId] = useState<string | null>(null);
  // Тип вкладки — из самой карточки: три рукописные копии этого объединения уже разъезжались
  // с её вкладками молча (ключ `details` жил здесь и после переименования).
  const [engineInitialTab, setEngineInitialTab] = useState<EngineCardTab>('main');
  const [engineDetails, setEngineDetails] = useState<EngineDetails | null>(null);
  const [engineLoading, setEngineLoading] = useState<boolean>(false);
  const [engineOpenError, setEngineOpenError] = useState<string>('');
  const [selectedEngineBrandId, setSelectedEngineBrandId] = useState<string | null>(null);
  const [selectedEngineBrandGroupId, setSelectedEngineBrandGroupId] = useState<string | null>(null);
  // Карточка изделия (продукции) — отдельная вкладка рядом с двигателями
  // (заказ владельца 09.12.2026).
  const [selectedProductItemId, setSelectedProductItemId] = useState<string | null>(null);

  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  // Phase 2 (deferred-create): seed for a freshly-created, not-yet-saved supply request (no DB
  // row yet); SupplyRequestDetailsPage materializes it on first save. Cleared on any other open.
  const [newRequestSeed, setNewRequestSeed] = useState<{ id: string; payload: SupplyRequestPayload } | null>(null);
  const [selectedWorkOrderId, setSelectedWorkOrderId] = useState<string | null>(null);
  // Phase 2 (deferred-create): a freshly-created, not-yet-saved work order is opened with its
  // initial payload (chosen kind) instead of a DB row; WorkOrderDetailsPage materializes it on
  // first save. Cleared whenever any other order is opened.
  const [newWorkOrderSeed, setNewWorkOrderSeed] = useState<{ id: string; payload: WorkOrderPayload } | null>(null);
  const [selectedToolId, setSelectedToolId] = useState<string | null>(null);
  const [selectedToolPropertyId, setSelectedToolPropertyId] = useState<string | null>(null);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null);
  /** Карточка СИЗ в отдельной вкладке: id — строгий сотрудник СИЗ (`erp_employee_cards`). */
  const [selectedPpeCardEmployeeId, setSelectedPpeCardEmployeeId] = useState<string | null>(null);
  const [selectedTimesheetId, setSelectedTimesheetId] = useState<string | null>(null);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
  /** Откуда открыта карточка услуги: чтобы при закрытии вернуться на исходный список (services / nomenclature / прочее). */
  const [serviceOriginTab, setServiceOriginTab] = useState<TabId | null>(null);
  const [nomenclatureOriginTab, setNomenclatureOriginTab] = useState<TabId | null>(null);
  const [selectedNomenclatureId, setSelectedNomenclatureId] = useState<string | null>(null);
  const [selectedStockDocumentId, setSelectedStockDocumentId] = useState<string | null>(null);
  const [selectedEngineAssemblyBomId, setSelectedEngineAssemblyBomId] = useState<string | null>(null);
  const [stockDocumentParentTab, setStockDocumentParentTab] = useState<StockDocumentParentTab>('stock_documents');
  const [selectedContractId, setSelectedContractId] = useState<string | null>(null);
  const [selectedCounterpartyId, setSelectedCounterpartyId] = useState<string | null>(null);
  const [selectedReportPresetId, setSelectedReportPresetId] = useState<ReportPresetId | null>(null);
  // Набор настроек, с которым отчёт открыли (повтор из «Последних», витрина шаблонов,
  // ссылка ИИваныча). Хранится рядом с самим пресетом и гасится при обычном открытии:
  // иначе следующее открытие того же отчёта молча унаследовало бы чужие фильтры.
  const [reportPresetInitialFilters, setReportPresetInitialFilters] = useState<
    { presetId: ReportPresetId; filters: Record<string, unknown>; disabled?: string[]; label?: string } | null
  >(null);
  // Тема каталога отчётов живёт здесь, а не в странице: возврат из карточки пресета ремонтирует
  // ReportsCatalogPage, и локальное состояние уронило бы оператора обратно на корень тем.
  const [reportsThemeId, setReportsThemeId] = useState<ReportThemeId | null>(null);
  // «Мой отчёт», выбранный в витрине заготовок: конструктор открывается сразу на нём.
  // По той же причине, что и набор настроек пресета, живёт здесь — вкладка конструктора
  // перемонтируется, а выбор должен пережить переход на неё.
  const [customReportInitialTemplateId, setCustomReportInitialTemplateId] = useState<string | null>(null);
  // UI builder: 'new' = создание нового экрана в редакторе (карточный tab требует непустой id).
  const [selectedUserScreenId, setSelectedUserScreenId] = useState<string | null>(null);
  const [userScreenEditMode, setUserScreenEditMode] = useState<boolean>(false);
  // Чат — обычная вкладка полосы, а не отдельный булев стейт (раньше их было два и они расходились).
  const chatOpen = hasTab(tabsState, 'chat');
  const [globalSearchOpen, setGlobalSearchOpen] = useState<boolean>(false);
  const [chatContext, setChatContext] = useState<{ selectedUserId: string | null; adminMode: boolean }>({
    selectedUserId: null,
    adminMode: false,
  });
  // Stable identity: ChatPanel keeps this callback in an effect dep, an inline arrow would re-fire it every render.
  const handleChatContextChange = useCallback((ctx: { selectedUserId: string | null; adminMode: boolean }) => {
    setChatContext(ctx);
  }, []);
  const [chatUnreadTotal, setChatUnreadTotal] = useState<number>(0);
  /**
   * Состояние обновления в главном окне (владелец 08.09.2026). Фон больше не ставит обновление
   * молча: пока оно качается — заливка под вкладками, когда скачано — тихая плашка и кнопка
   * «Перезапуск» с точкой в шапке (обновление готово и ждёт).
   */
  const [updateState, setUpdateState] = useState<UpdateStateView | null>(null);
  // Полоса обновления видна, пока обновление ИДЁТ. Скачанное и ждущее перезапуска — не
  // «идёт»: там полоса не нужна, оператору скажет сообщение (тихий режим).
  const updateStage = updateState?.stage ?? null;
  const updateBusy = updateStage != null && UPDATE_ACTIVE_STAGES.includes(updateStage);
  const updateProgress =
    updateBusy && typeof updateState?.overallPct === 'number'
      ? {
          pct: Math.max(0, Math.min(100, Math.round(updateState.overallPct))),
          fromLabel: updateState?.fromVersion ? formatAppVersionLabel(updateState.fromVersion) : null,
          toLabel: updateState?.toVersion ? formatAppVersionLabel(updateState.toVersion) : null,
          etaSeconds: typeof updateState?.etaSeconds === 'number' ? updateState.etaSeconds : null,
          stage: updateStage,
        }
      : null;
  const chatNewMessageAudioRef = useRef<HTMLAudioElement | null>(null);
  const chatPendingAudioRef = useRef<HTMLAudioElement | null>(null);
  const chatUnreadTotalRef = useRef<number>(0);
  const chatPendingSoundTimerRef = useRef<number | null>(null);
  /** Открыта ли вкладка «Верстак» (= чат) — от неё зависит напоминание. */
  const chatTabOpenRef = useRef(false);
  const [employeesRefreshKey, setEmployeesRefreshKey] = useState<number>(0);
  const aiChatRef = useRef<AiAgentChatHandle | null>(null);
  const [aiLastEvent, setAiLastEvent] = useState<AiAgentEvent | null>(null);
  const [aiRecentEvents, setAiRecentEvents] = useState<AiAgentEvent[]>([]);
  // Текст, подложенный кнопкой раздела в панель ИИваныча (промт КАРМАНА #176,
  // разрез 3): контекст раздела едет в тексте вопроса.
  const [aiPrefill, setAiPrefill] = useState<string | null>(null);
  // Раздел, из которого оператор открыл панель ИИваныча: по нему модель получает
  // описание действий ИМЕННО ЭТОГО модуля (а не всех сразу).
  const [aiPrefillSection, setAiPrefillSection] = useState<string | null>(null);
  const [uiPrefs, setUiPrefs] = useState<{
    theme: 'auto' | 'light' | 'dark' | 'warm';
    decor: 'strict' | 'fancy';
    palette: UiPaletteId;
    chatSide: 'left' | 'right';
    enterAsTab: boolean;
    displayPrefs: UiDisplayPrefs;
  }>({
    theme: 'auto',
    decor: 'strict',
    palette: 'classic',
    chatSide: 'right',
    enterAsTab: false,
    displayPrefs: DEFAULT_UI_DISPLAY_PREFS,
  });
  const [effectiveUiControl, setEffectiveUiControl] = useState<UiControlSettings>(DEFAULT_UI_CONTROL_SETTINGS);
  // Коэффициент масштаба выбранного пресета: умножает базовые размеры режима.
  const uiScale = useMemo(() => uiScaleOf(effectiveUiControl), [effectiveUiControl]);
  useTabFocusSelectAll({ enableEnterAsTab: uiPrefs.enterAsTab });
  useAutoGrowInputs();
  useAdaptiveListTables();
  const { toggle: toggleListColumnsMode } = useListColumnsMode();
  // Планшетный режим (Ф1a): isTabletDevice — «эта машина цеховой планшет» (гейт видимости
  // кнопки, машинно-локально, сеётся эвристикой один раз); isTabletUi — живой touch-layout,
  // что переключает большая кнопка «Комп/Планшет» в шапке.
  const { isTabletDevice } = useTabletDevice();
  const { uiMode, isTabletUi, setUiMode, toggle: toggleUiMode } = useUiMode();
  const tabletActive = isTabletDevice && isTabletUi;
  // Операторский пресет меню — явная настройка, не урезание по платформе
  // (промт КАРМАНА #142). Выключена по умолчанию: меню полное и на планшете,
  // и на компьютере.
  const { operatorMenuPreset } = useOperatorMenuPreset();
  const [tabsLayout, setTabsLayout] = useState<TabsLayoutPrefs | null>(null);
  // V2 shell («Резиновый»): per-user выбор оболочки + личные настройки 3-колоночного макета.
  const [shellPrefs, setShellPrefs] = useState<UiShellPrefs | null>(null);
  // Чьи именно prefs сейчас в состоянии. Одного «shellPrefs !== null» мало: при смене
  // аккаунта A→B состояние ещё держит блоб A, и без этой метки полоса A восстановилась
  // бы под B, а следом затёрла бы сохранённую полосу B.
  const shellPrefsLoadedForRef = useRef('');
  // Метки сессии полосы вкладок. Живут рядом с shellPrefs, потому что сбрасываются вместе
  // с ними при каждой смене пользователя.
  const v2SessionRestoredRef = useRef('');
  const v3SessionSigRef = useRef('');
  const v3SessionCompSigRef = useRef('');
  // V2: отложенное открытие карточки после dirty-диалога (замена карточки того же вида).
  const pendingCardOpenRef = useRef<(() => void) | null>(null);
  // V2: replace той же сущности после discard не меняет selectedXId → key совпадает и
  // карточка не ремоунтится (остаётся грязный DOM). Эпоха подмешивается в key карточек
  // и бампается при dirty-замене; в v1 не меняется никогда.
  const [v2CardEpoch, setV2CardEpoch] = useState(0);
  // Фаза 3: вкладки открытых карточек в рабочей области (до 3, single-mount — активна одна,
  // остальные — «закладки» для быстрого возврата). Дедуп по kind+entityId. Не используется в v1.
  // Свёрнутость секций МЕНЮ — машинно-локальная и переживает перезапуск: раньше каждая
  // загрузка клиента (на планшете — каждый старт приложения) сворачивала всё заново.
  const collapsedSectionsStoredRef = useRef(false);
  const [collapsedSections, setCollapsedSectionsState] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('matrica:menuCollapsedSections');
      if (raw != null) {
        collapsedSectionsStoredRef.current = true;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.map(String);
      }
    } catch { /* ignore */ }
    return [];
  });
  const setCollapsedSections = useCallback((next: string[]) => {
    collapsedSectionsStoredRef.current = true;
    setCollapsedSectionsState(next);
    try { window.localStorage.setItem('matrica:menuCollapsedSections', JSON.stringify(next)); } catch { /* ignore */ }
  }, []);
  // При САМОМ первом логине (нет сохранённого состояния) сворачиваем все секции по умолчанию.
  useEffect(() => {
    if (!authStatus.loggedIn) return;
    if (collapsedSectionsStoredRef.current || collapsedSections.length > 0) return;
    const btns = buildV2Buttons(sectionGatedTabs, menuLabels, DEFAULT_UI_SHELL_PREFS.v2.buttonLayout, operatorPresetOn);
    const ids = btns.sections.map((s) => s.id);
    if (ids.length > 0) setCollapsedSections(ids);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authStatus.loggedIn]);
  // Sync indicator state
  const [syncIndicator, setSyncIndicator] = useState<{
    state: 'idle' | 'syncing' | 'done';
    progress: number | null;
    summary: string | null;
  }>({ state: 'idle', progress: null, summary: null });
  /** Отложенный показ вращения: короткий синк значком не мигает. */
  const syncSpinDelayRef = useRef<number | null>(null);
  const clearSyncSpinDelay = useCallback(() => {
    if (syncSpinDelayRef.current == null) return;
    window.clearTimeout(syncSpinDelayRef.current);
    syncSpinDelayRef.current = null;
  }, []);
  // Split «2 рядом»: вторая карточка, смонтированная одновременно с primary (справа).
  // Своё состояние загрузки двигателя (engine — единственная не-self-load карточка) и
  // свой close-actions ref (backstop сохранения работает по обеим панелям).
  const [v2SecondaryCard, setV2SecondaryCard] = useState<{ kind: TabId; entityId: string; title: string } | null>(null);
  // Снимок в ref: правило «карточка не бывает слева и справа разом» применяется из
  // мемоизированной двери открытия карточек, а её замыкание не должно тянуть за собой рендер.
  const v2SecondaryCardRef = useRef(v2SecondaryCard);
  v2SecondaryCardRef.current = v2SecondaryCard;

  /**
   * Не держать одну и ту же карточку и слева, и справа: карточка, которую открывают в
   * основной панели, перестаёт быть второй. Правило объявлено давно, но жило только в
   * `focusV2Card` — то есть срабатывало лишь на щелчок по вкладке. Ctrl+K, ссылка приложения
   * и переход из другой карточки шли мимо, и закреплённая справа строка оставалась в правой
   * панели, хотя оператор целился в неё (поймано смоуком C4). Домен вкладок это гасит сам
   * (инвариант нормализации), но у оболочки своя копия состояния второй панели.
   */
  const dropSecondaryIfSame = useCallback((kind: TabId, entityId: string) => {
    const secondary = v2SecondaryCardRef.current;
    if (!secondary || secondary.kind !== kind || secondary.entityId !== entityId) return;
    secondaryCloseRef.current = null;
    setV2SecondaryCard(null);
    dispatchTabs({ type: 'SET_SECONDARY', card: null });
    setSecondaryEngineDetails(null);
    setSecondaryEngineLoading(false);
  }, []);

  const [secondaryEngineDetails, setSecondaryEngineDetails] = useState<EngineDetails | null>(null);
  const [secondaryEngineLoading, setSecondaryEngineLoading] = useState(false);
  const [v2SecondaryEpoch, setV2SecondaryEpoch] = useState(0);
  const secondaryCloseRef = useRef<CardCloseActions | null>(null);
  // Membership «доступа по разделам» в интерфейсе больше не участвует (решение
  // владельца 15.12.2026): значение держим для диагностики, границу по данным
  // держат сервер и клиентский гейт разделов.
  const [_sectionMembership, setSectionMembership] = useState<Partial<Record<string, 'viewer' | 'editor'>> | null>(null);
  /**
   * Откуда взят membership «доступа по разделам»: `replica` — канон (локальная
   * реплика `users ⋈ user_section_access`), `legacy_eav` — замороженное EAV-зеркало
   * (ответ НЕ авторитетен: разделов, выданных после миграции 0103, в нём нет ни у
   * кого), `none` — не засеяно.
   *
   * Нужен меню, чтобы оно говорило ПРАВДУ, почему закрыт раздел: «не выдан вашей
   * учётной записи» или «данные о доступах на этом устройстве не обновлены (нужен
   * синх)». Раньше меню говорило первое всегда — и на планшете уводило людей искать
   * несуществующую проблему с выдачей прав (промт КАРМАНА #84).
   */
  const [sectionMembershipSource, setSectionMembershipSource] = useState<SectionMembershipSource>('none');
  useEffect(() => {
    let cancelled = false;
    if (!authStatus.loggedIn) {
      setSectionMembership(null);
      setSectionMembershipSource('none');
      return;
    }
    const readMembership = () =>
      Promise.all([
        window.matrica.access.sectionsSelf(),
        window.matrica.access.sectionsSelfSource().catch(() => 'none' as SectionMembershipSource),
      ]).then(([m, source]) => {
        if (cancelled) return;
        setSectionMembership(m && typeof m === 'object' ? m : null);
        setSectionMembershipSource(source === 'replica' || source === 'legacy_eav' ? source : 'none');
      });
    void readMembership().catch(() => {
      if (!cancelled) setSectionMembership(null);
    });
    // Периодический рефетч: правка membership действующего пользователя (в т.ч. под тем же
    // логином) подхватывается без релогина в пределах ~30с. Пауза при скрытом окне.
    const stop = pollWhenVisible(() => {
      void readMembership().catch(() => {});
    }, 30_000);
    return () => {
      cancelled = true;
      stop();
    };
  }, [authStatus.loggedIn, authStatus.user?.username]);
  const [pinnedShortcuts, setPinnedShortcuts] = useState<string[]>([]);
  /** Избранные разделы (золотые звёздочки, левая рельса). Локально, per-user scope. */
  const [sectionFavorites, setSectionFavorites] = useState<MenuTabId[]>([]);
  /** Профиль избранного прочитан: до этого звезда молчит, чтобы не затереть выбор оператора. */
  const [sectionFavoritesLoaded, setSectionFavoritesLoaded] = useState(false);
  /** Сбрасывает применение устаревшего ответа `shortcuts:get`, если за время запроса уже меняли закрепления локально. */
  const shortcutsMutationEpochRef = useRef(0);
  // Workspace-профиль: для какого userId серверный профиль применён (push разрешён) и
  // сигнатура последнего применённого/отправленного снапшота (защита от эхо-записей).
  const uiProfileReadyUserRef = useRef('');
  const uiProfileSigRef = useRef('');
  // Per-key подписи/штампы для merge-PATCH профиля (v3.5.0): пушим только
  // изменившиеся секции со своими LWW-штампами — чужие секции не задеваются.
  const uiProfileKeySigsRef = useRef<Record<string, string>>({});
  const uiProfileKeyStampsRef = useRef<Record<string, number>>({});
  const [uiProfileRetryNonce, setUiProfileRetryNonce] = useState(0);
  const [uiProfilePushNonce, setUiProfilePushNonce] = useState(0);
  // Roaming shell-настроек, пришедший с профилем: применяется отдельным эффектом,
  // когда локальный блоб загружен (порядок GET-профиля и ui:prefs:get не определён).
  const roamedShellPrefsRef = useRef<{ value: UserUiProfileShellPrefs; stamp: number } | null>(null);
  const [roamedShellPrefsNonce, setRoamedShellPrefsNonce] = useState(0);
  // Раскладки колонок списков живут в localStorage (синхронное чтение при
  // маунте страницы), в профиль едут отдельной секцией: событие об изменении
  // поднимает nonce → пуш перечитывает актуальный набор.
  const [columnLayoutsNonce, setColumnLayoutsNonce] = useState(0);
  // Раскладки переставляемых рядов (кнопки тулбара, плашки фильтров) — своя секция профиля.
  const [panelLayoutsNonce, setPanelLayoutsNonce] = useState(0);
  // «Верстак» (этап 5, 19.08б): ярлыки/папки/корзина + раскладка сплитов.
  // Секция `desktop` профиля — применяется с GET, уезжает push-эффектом ниже.
  const [desktopUi, setDesktopUi] = useState<UserUiProfileDesktop>(() => createEmptyDesktop());
  // Окно «Скрипты обслуживания»: открывается встроенной плиткой Верстака и пунктом МЕНЮ.
  const [clientOpsOpen, setClientOpsOpen] = useState(false);
  // Окно инструкции по настройке Касперского. Открывается ТОЛЬКО по кнопке — решение владельца
  // 19.11.2026: при старте программы (тем более после обновления) окно лезло само и закрывало
  // экран; инструкция ищется по кнопке, а не навязывается.
  const [kasperskySetupOpen, setKasperskySetupOpen] = useState(false);
  // Передача файлов между Верстаками: что отправляем и что нам прислали.
  const [sendFileTarget, setSendFileTarget] = useState<{ fileId: string; name: string } | null>(null);
  const [desktopInbox, setDesktopInbox] = useState<DesktopInboxItem[]>([]);
  // Единственный канал коротких сообщений оператору: плашка над телом вкладки. Второй,
  // мёртвый (`postLoginSyncMsg` → `_headerInlineStatusText`, никуда не вставленный), снят
  // 25.08 — его тексты переехали сюда.
  const [shellNotice, setShellNotice] = useState<ShellNotice | null>(null);
  const shellNoticeTimerRef = useRef<number | null>(null);
  // Зеркало Верстака для обработчиков. Панель МЕНЮ живёт и в скрытой keep-alive вкладке
  // (FrozenWhileHidden не перерисовывает её), и её колбэки держат Верстак на момент последней
  // отрисовки; исход, посчитанный от стейл-снимка, затёр бы setDesktopUi'ем более свежее.
  // Ref обновляет сам App на каждом рендере — он не замораживается.
  const desktopUiRef = useRef(desktopUi);
  desktopUiRef.current = desktopUi;
  // Рейтинг ярлыков. Свёрнутый счёт роумится секцией `desktopUsage`, а открытия с прошлой
  // свёртки лежат в ref и в localStorage: «плюс один на каждое открытие» превратил бы
  // редкую запись профиля в поток (грабля M79).
  const [desktopUsage, setDesktopUsage] = useState<DesktopUsage>(() => createEmptyDesktopUsage());
  const desktopUsagePendingRef = useRef<DesktopUsage>(createEmptyDesktopUsage());
  // Шаблоны фильтров отчётов (этап 6.3, 19.08б): локальный блоб main-процесса
  // зеркалируется в секцию `reportFilterTemplates` профиля — снимок для пуша.
  const [reportTemplatesSnap, setReportTemplatesSnap] = useState<Record<string, unknown> | null>(null);
  const [reportTemplatesNonce, setReportTemplatesNonce] = useState(0);
  // Журнал построенных отчётов вместе с настройками — своей секцией профиля, чтобы
  // «повторить прежний отчёт» работало и на второй машине владельца.
  const [reportHistorySnap, setReportHistorySnap] = useState<unknown[] | null>(null);
  // Личные шаблоны «Моих отчётов» — своей секцией профиля: до этого они жили только на
  // машине, и на втором компьютере владельца их не было вовсе.
  const [customReportsSnap, setCustomReportsSnap] = useState<unknown[] | null>(null);
  // «Правка программы» — окно доступно с любого экрана (шапка вкладок + МЕНЮ).
  const [programFeedbackOpen, setProgramFeedbackOpen] = useState(false);
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark' | 'warm'>('dark');
  const [cardCloseModalOpen, setCardCloseModalOpen] = useState(false);
  const [cardCloseCountdown, setCardCloseCountdown] = useState(10);
  const [cardCloseStatus, setCardCloseStatus] = useState('');
  // Phase 3b: does the closing card support recovery drafts? Drives the third
  // «Оставить черновик» option and the data-safe timeout (keep draft, not force-save).
  const [cardCloseSupportsDraft, setCardCloseSupportsDraft] = useState(false);
  const cardCloseActionsRef = useRef<CardCloseActions | null>(null);
  const cardCloseTargetTabRef = useRef<TabId | null>(null);
  const cardCloseFromAppRef = useRef(false);
  const cardCloseInProgressRef = useRef(false);
  // Split: набор панелей, чьё сохранение решает текущая close-модалка ('primary'/'secondary').
  const cardClosePanesRef = useRef<Array<'primary' | 'secondary'>>([]);
  const [cardClosePaneCount, setCardClosePaneCount] = useState(1);
  /** Подписи закрываемых карточек: оператор должен видеть, ЧТО именно не сохранено. */
  const [cardCloseLabels, setCardCloseLabels] = useState<string[]>([]);
  const cardCloseTimerRef = useRef<number | null>(null);
  const navigateDeepLinkRef = useRef<(link: ChatDeepLinkPayload) => Promise<void>>(async () => {});
  // Phase 3b: recovery drafts surfaced once after login (null = not shown / dismissed).
  const [recoveryDrafts, setRecoveryDrafts] = useState<
    Array<{ id: string; cardType: string; cardId: string; title: string | null; updatedAt: number }> | null
  >(null);
  const recoveryCheckedUserRef = useRef('');

  const isCardTab = useCallback((nextTab: TabId) => CARD_DETAIL_TABS.includes(nextTab), []);

  // Единственная точка, где смена раздела становится вкладкой. Имя и сигнатура прежние,
  // поэтому все 24 существующих вызова setTabState (в т.ч. возвраты из closeCardSession и
  // finalizeCardClose) правки не требуют — «страница без вкладки» становится невозможной.
  //
  // 'history' — раздел с двойной ролью: собственная вкладка «История» (открывается из МЕНЮ)
  // и нейтральный «дом» после закрытия карточки. Здесь работает вторая роль: FOCUS_SECTION
  // уводит на вкладку раздела, если она открыта, иначе на МЕНЮ — ровно как прежний каскад
  // activeTabKey. Саму вкладку заводит только явный клик в МЕНЮ (handleMenuTab).
  const setTabState = useCallback((nextTab: TabId) => {
    setTabRaw(nextTab);
    const pendingFocus = pendingFocusRef.current;
    pendingFocusRef.current = null;
    if (CARD_DETAIL_TABS.includes(nextTab)) return;
    if (nextTab === 'auth') {
      dispatchTabs({ type: 'FOCUS', id: MENU_TAB_ID });
      return;
    }
    if (nextTab === 'history') {
      if (pendingFocus !== null) dispatchTabs({ type: 'FOCUS', id: pendingFocus });
      else dispatchTabs({ type: 'FOCUS_SECTION', tabId: 'history' });
      return;
    }
    dispatchTabs({ type: 'OPEN_LIST', tabId: nextTab, label: sectionTabLabel(nextTab), focus: true });
  }, []);

  // v3 «Вкладки» — надстройка над механикой v2 (openCards/списки/session): все v2-гейты
  // работают и в v3, различается только рендер оболочки (V3TabShell vs V2Shell).
  // v3 «Вкладки» — единственная оболочка (этап 6, 2026-07-28): v1/v2 снесены,
  // до логина рендерится минимальный каркас (экран входа).
  const isV3 = authStatus.loggedIn;
  const isV2 = isV3;

  function clearCardCloseTimer() {
    if (cardCloseTimerRef.current == null) return;
    clearInterval(cardCloseTimerRef.current);
    cardCloseTimerRef.current = null;
  }

  function replayNavigationStep(step: AppNavigationStep) {
    isApplyingHistoryRef.current = true;
    void navigateDeepLinkRef.current(step.link).finally(() => {
      window.setTimeout(() => {
        isApplyingHistoryRef.current = false;
      }, 0);
    });
  }

  const replayQueuedHistoryStep = useCallback(() => {
    const queued = queuedHistoryReplayRef.current;
    if (!queued) return false;
    queuedHistoryReplayRef.current = null;
    replayNavigationStep(queued.step);
    return true;
  }, []);

  function clearQueuedHistoryReplay(restoreIndex: boolean) {
    const queued = queuedHistoryReplayRef.current;
    if (!queued) return;
    queuedHistoryReplayRef.current = null;
    if (!restoreIndex) return;
    setNavigationIndex((current) => (current === queued.targetIndex ? queued.rollbackIndex : current));
  }

  const registerCardCloseActions = useCallback((actions: CardCloseActions | null) => {
    cardCloseActionsRef.current = actions;
  }, []);

  const registerSecondaryCardCloseActions = useCallback((actions: CardCloseActions | null) => {
    secondaryCloseRef.current = actions;
  }, []);

  const clearSecondaryPaneState = useCallback(() => {
    secondaryCloseRef.current = null;
    setV2SecondaryCard(null);
    // Без этого закрытая правая панель остаётся в персисте сессии и воскресает
    // при следующем запуске — «2 рядом» возвращается сама.
    dispatchTabs({ type: 'SET_SECONDARY', card: null });
    setSecondaryEngineDetails(null);
    setSecondaryEngineLoading(false);
  }, []);

  const paneCloseActions = useCallback(
    (pane: 'primary' | 'secondary') => (pane === 'primary' ? cardCloseActionsRef.current : secondaryCloseRef.current),
    [],
  );

  // Финальный push перед закрытием окна: только что закоммиченные карточки и soft-delete
  // черновиков лежат в реплике как pending — если закрыть окно сразу, они не доедут до
  // сервера, и на другом ПК (или после переустановки) документы всплывут stale-черновиками.
  // Ждём один sync.run с потолком 20с (оффлайн/зависший сервер не должен запирать выход);
  // по таймауту закрываемся — pending дойдёт при следующем запуске, recovery остаётся страховкой.
  const appCloseFinalizingRef = useRef(false);
  const [appCloseSyncing, setAppCloseSyncing] = useState(false);
  const respondAppClose = useCallback(() => {
    if (appCloseFinalizingRef.current) return;
    appCloseFinalizingRef.current = true;
    void (async () => {
      try {
        const s = await window.matrica.auth.status().catch(() => null);
        if (s?.loggedIn) {
          setAppCloseSyncing(true);
          await Promise.race([
            window.matrica.sync.run().catch(() => null),
            new Promise((resolve) => window.setTimeout(resolve, 20000)),
          ]);
        }
      } catch {
        // финальный синк — best-effort, закрытие не блокируем
      }
      window.matrica.app.respondToCloseRequest?.({ allowClose: true });
    })();
  }, []);

  const closeCardSession = useCallback(
    async (opts: { targetTab: TabId | null; appClose: boolean; panes?: Array<'primary' | 'secondary'> }) => {
      if (cardCloseInProgressRef.current && opts.appClose) {
        return;
      }

      const targetTab = opts.targetTab;
      const fromApp = opts.appClose;
      // Какие панели закрываем: явно заданные, иначе — обе при закрытии приложения
      // (проверяем несохранённое в обеих), либо только primary при обычном переходе.
      const panes: Array<'primary' | 'secondary'> =
        opts.panes ??
        (fromApp
          ? (['primary', 'secondary'] as const).filter((p) => paneCloseActions(p) != null)
          : ['primary']);

      const paneDirty = (pane: 'primary' | 'secondary') => {
        const a = paneCloseActions(pane);
        if (!a) return false;
        try {
          return Boolean(a.isDirty());
        } catch {
          return true;
        }
      };
      const dirtyPanes = panes.filter(paneDirty);

      if (dirtyPanes.length === 0) {
        for (const p of panes) {
          const a = paneCloseActions(p);
          if (a) a.closeWithoutSave();
          if (p === 'secondary') clearSecondaryPaneState();
        }
        if (fromApp) {
          respondAppClose();
        } else {
          const pendingOpen = pendingCardOpenRef.current;
          if (pendingOpen) {
            pendingCardOpenRef.current = null;
            pendingCardTabRef.current = null;
            pendingOpen();
          } else if (targetTab) {
            setTabState(targetTab);
          }
        }
        return;
      }

      const first = dirtyPanes[0];
      const supportsDraft = dirtyPanes.length === 1 && !!first && Boolean(paneCloseActions(first)?.keepDraft);
      cardCloseInProgressRef.current = true;
      cardCloseTargetTabRef.current = targetTab;
      cardCloseFromAppRef.current = fromApp;
      cardClosePanesRef.current = dirtyPanes;
      clearCardCloseTimer();
      // При выходе из программы отсчёт длиннее (владелец 08.09.2026): оператор должен успеть
      // прочитать список и решить, а не гадать, что за карточку у него сейчас закроют.
      setCardCloseCountdown(fromApp ? 30 : 10);
      setCardCloseStatus('');
      setCardCloseSupportsDraft(supportsDraft);
      setCardClosePaneCount(dirtyPanes.length);
      // Имена карточек берём из полосы вкладок: «карточка закрывается» без имени заставляет
      // оператора гадать, где именно он набедокурил.
      setCardCloseLabels(
        dirtyPanes.map((pane) => {
          if (pane === 'secondary') return sessionSecondaryCard(tabsState)?.title ?? 'Вторая панель';
          return activeCardTab(tabsState)?.label ?? 'Открытая карточка';
        }),
      );
      setCardCloseModalOpen(true);
      // Автозавершение по таймеру: при обычном переходе — ТОЛЬКО для карточек с черновиком
      // (безопасный дефолт «оставить черновик» ничего не теряет и ничего молча не коммитит);
      // legacy-карточку без черновика молча в save не дожимаем — оператор выбирает сам.
      //
      // При ЗАКРЫТИИ ПРОГРАММЫ таймер идёт всегда (владелец 08.09.2026: «если решение не принято,
      // сохранять как черновики и завершать работу»). Для карточек без черновика `keepDraft`
      // падает на `saveAndClose` — это по-прежнему не потеря данных, а запись; молчаливым такой
      // исход не будет: список карточек оператор видел все 30 секунд.
      if (supportsDraft || fromApp) {
        cardCloseTimerRef.current = window.setInterval(() => {
          setCardCloseCountdown((seconds) => {
            if (seconds <= 1) {
              clearCardCloseTimer();
              void finalizeCardClose('keepDraft');
              return 0;
            }
            return seconds - 1;
          });
        }, 1000);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- finalizeCardClose is declared below this hook (mutual reference via the countdown timer); listing it here would read a TDZ binding and crash on render, and the timer closure resolves it lazily at call time
    [setTabState, paneCloseActions, clearSecondaryPaneState, respondAppClose],
  );

  /**
   * «Перейти в карточку» — отмена закрытия (владелец 08.09.2026). Модал гаснет, отсчёт
   * останавливается, карточка остаётся открытой и НЕ сохраняется; если закрывали программу,
   * окно остаётся жить: отвечаем `allowClose: false`.
   */
  const cancelCardCloseAndGoBack = useCallback(() => {
    clearCardCloseTimer();
    setCardCloseModalOpen(false);
    setCardCloseStatus('');
    const fromApp = cardCloseFromAppRef.current;
    cardCloseInProgressRef.current = false;
    cardClosePanesRef.current = [];
    cardCloseTargetTabRef.current = null;
    cardCloseFromAppRef.current = false;
    // Переход между вкладками тоже отменяем: карточка, ради которой всё затевалось, остаётся
    // активной — оператору некуда «переходить», он уже в ней.
    pendingCardOpenRef.current = null;
    pendingCardTabRef.current = null;
    if (fromApp) {
      try {
        window.matrica.app.respondToCloseRequest({ allowClose: false });
      } catch {
        /* окно уже закрывается — отменять нечего */
      }
    }
    // Зависимостей нет намеренно: колбэк читает только refs и стабильные сеттеры, а
    // `clearCardCloseTimer` — функция тела компонента, которая тоже работает через ref.
  }, []);

  const finalizeCardClose = useCallback(
    async (decision: 'save' | 'discard' | 'keepDraft') => {
      clearCardCloseTimer();
      setCardCloseModalOpen(false);
      cardCloseInProgressRef.current = false;

      const panes = cardClosePanesRef.current;
      cardClosePanesRef.current = [];
      const targetTab = cardCloseTargetTabRef.current;
      const fromApp = cardCloseFromAppRef.current;
      cardCloseTargetTabRef.current = null;
      cardCloseFromAppRef.current = false;

      if (panes.length === 0) {
        if (fromApp) respondAppClose();
        return;
      }

      try {
        // Решение применяется ко всем грязным панелям (при закрытии приложения их может быть две).
        for (const p of panes) {
          const actions = paneCloseActions(p);
          if (!actions) continue;
          if (decision === 'save') {
            await actions.saveAndClose();
          } else if (decision === 'keepDraft') {
            // Keep the unsaved snapshot as a recovery draft; fall back to commit only if
            // the card has no draft support (so we never silently discard on this path).
            if (actions.keepDraft) await actions.keepDraft();
            else await actions.saveAndClose();
          } else {
            actions.closeWithoutSave();
          }
          if (p === 'secondary') clearSecondaryPaneState();
        }
      } catch (e) {
        setCardCloseStatus(`Ошибка сохранения: ${String(e)}`);
        cardCloseInProgressRef.current = false;
        pendingCardOpenRef.current = null;
        pendingFocusRef.current = null;
        // Открытие сорвалось — вкладка, заведённая под него, не должна остаться в полосе
        // (и уехать в персист сессии) без карточки.
        const ghost = pendingCardTabRef.current;
        pendingCardTabRef.current = null;
        if (ghost) dispatchTabs({ type: 'CLOSE_CARD', cardKind: ghost.kind, entityId: ghost.entityId });
        clearQueuedHistoryReplay(true);
        return;
      }

      // V2: карточка закрыта ради открытия другой (замена того же вида) — выполняем
      // отложенное открытие вместо переключения таба.
      const pendingOpen = pendingCardOpenRef.current;
      if (pendingOpen) {
        pendingCardOpenRef.current = null;
        pendingCardTabRef.current = null;
        pendingOpen();
        if (fromApp) {
          respondAppClose();
        }
        return;
      }

      if (replayQueuedHistoryStep()) {
        if (fromApp) {
          respondAppClose();
        }
        return;
      }

      if (targetTab) {
        setTabState(targetTab);
      }

      if (fromApp) {
        respondAppClose();
      }
    },
    [setTabState, paneCloseActions, clearSecondaryPaneState, respondAppClose, replayQueuedHistoryStep],
  );

  const requestTabSwitch = useCallback(
    (nextTab: TabId) => {
      if (nextTab === tab) return;
      if (isCardTab(tab)) {
        void closeCardSession({ targetTab: nextTab, appClose: false });
        return;
      }
      setTabState(nextTab);
    },
    [isCardTab, tab, closeCardSession, setTabState],
  );


  // Лимит карточек теперь гейтится в openCardTab — ДО записи selected*Id, поэтому здесь
  // гейта нет: молчаливый `return` после смены сущности (дефект F) стал невозможен.
  const setTab = useCallback((nextTab: TabId) => {
    requestTabSwitch(nextTab);
  }, [requestTabSwitch]);

  const openSectionTab = useCallback((t: TabId) => {
    if (t !== 'auth' && !CARD_DETAIL_TABS.includes(t)) {
      dispatchTabs({
        type: 'OPEN_LIST',
        tabId: t,
        label: sectionTabLabel(t),
        focus: !CARD_DETAIL_TABS.includes(tabRef.current),
      });
    }
    setTab(t);
  }, [setTab]);

  /**
   * Откуда открыли карточку — вкладка, в которую вернёмся после закрытия (владелец
   * 08.11.2026: «после закрытия документа оператор возвращается туда, откуда его
   * открывал, а не в случайную вкладку»).
   *
   * Открыли из списка раздела (список виден рядом с карточкой) — вернёмся в этот список.
   * Открыли по ссылке из другой карточки — вернёмся в ту карточку (она и так активна).
   *
   * Объявлено ДО `openCardTab`: тот берёт источник отсюда, а порядок объявлений в теле
   * компонента значим (и для TS, и для времени жизни const в первом рендере).
   */
  const cardOriginTabId = useCallback((kind: TabId): string => {
    const state = tabsStateRef.current;
    const parent = CARD_PARENT_TAB[kind];
    const listId = parent ? listTabId(parent) : '';
    // Раздел, в котором оператор сейчас: у карточки — её список (CARD_PARENT_TAB),
    // у списка — он сам.
    const current = tabRef.current as string;
    const currentSection = CARD_PARENT_TAB[current as TabId] ?? current;
    if (listId && parent && currentSection === parent && state.tabs.some((t) => t.id === listId)) {
      return listId;
    }
    return state.activeId;
  }, []);

  // Заводит вкладку карточки и отвечает вызывающему, разрешено ли открытие. Фокус даёт не
  // здесь, а пост-коммитный эффект — то есть уже ПОСЛЕ dirty-guard: при single-mount смена
  // активной вкладки размонтировала бы грязную карточку раньше, чем оператор ответил диалогу.
  const openCardTab = useCallback(
    (kind: TabId, entityId: string): boolean => {
      const id = String(entityId ?? '').trim();
      if (!id) return true;
      const title = cardTitleFnRef.current(kind, id);
      // Снимок берём из ref, а не из замыкания рендера: при грязной карточке открытие
      // выполняется отложенно (pendingCardOpenRef) и состояние вкладок к тому моменту иное.
      const allowed = canOpenCardTab(tabsStateRef.current, kind, id);
      dispatchTabs({
        type: 'OPEN_CARD',
        cardKind: kind,
        entityId: id,
        title,
        titleIsFallback: isFallbackCardTitle(title),
        focus: false,
        originTabId: cardOriginTabId(kind),
      });
      return allowed;
    },
    [cardOriginTabId],
  );

  // Баннер отказа гаснет сам. Таймер живёт здесь, а не в редьюсере: домен без часов.
  useEffect(() => {
    if (!tabsState.notice) return;
    const t = window.setTimeout(() => dispatchTabs({ type: 'DISMISS_NOTICE' }), 5000);
    return () => window.clearTimeout(t);
  }, [tabsState.notice]);

  // V2: список виден рядом с открытой карточкой, поэтому клик по другой строке того же
  // списка меняет selectedXId БЕЗ смены таба — requestTabSwitch не сработает, и key-ремоунт
  // молча потерял бы несохранённые правки. Гейтим замену карточки тем же dirty-диалогом;
  // отложенное открытие выполняет finalizeCardClose.
  // Телеметрия навигации (задача E): визит вкладки в синкающийся audit_log —
  // еженедельная AI-рутина агрегирует это в дайджест суперадмину.
  useEffect(() => {
    if (!authStatus.loggedIn) return;
    logUiUsage('ui.visit', tab);
  }, [tab, authStatus.loggedIn]);

  const v2OpenCardGuarded = useCallback(
    (kind: TabId, entityId: string, run: () => void) => {
      logUiUsage('ui.card_open', kind, entityId);
      dropSecondaryIfSame(kind, entityId);
      // Лимит проверяем ДО всего остального: при отказе ни сущность, ни tab не меняются
      // (раньше сущность выбиралась, а вкладка молча нет), и оператор не проходит зря
      // dirty-диалог, отказавшись от правок в обмен на карточку, которую не получит.
      if (!openCardTab(kind, entityId)) return;
      if (!isV2 || tab !== kind) {
        run();
        return;
      }
      const actions = cardCloseActionsRef.current;
      let dirty = false;
      if (actions) {
        try {
          dirty = Boolean(actions.isDirty());
        } catch {
          dirty = true;
        }
      }
      if (!dirty) {
        run();
        return;
      }
      // Дескриптор нужен, чтобы убрать вкладку-призрак, если отложенное открытие так и не
      // состоится (сохранение упало — finalizeCardClose выходит по ошибке).
      pendingCardTabRef.current = { kind, entityId: String(entityId ?? '').trim() };
      pendingCardOpenRef.current = () => {
        setV2CardEpoch((e) => e + 1);
        run();
      };
      void closeCardSession({ targetTab: null, appClose: false });
    },
    [isV2, tab, closeCardSession, openCardTab, dropSecondaryIfSame],
  );

  // Ключ активной карточки: открытие карточки того же вида (список → другой двигатель)
  // не меняет tab ('engine' → 'engine'), поэтому одного tab в зависимостях мало —
  // хром планшета обязан отреагировать и на такой переход.
  const v3FocusedCardKey = (() => {
    const idn = v2CurrentCardIdentity();
    return idn ? `${idn.kind}:${idn.entityId}` : null;
  })();
  // Планшет: смена раздела/карточки возвращает вспомогательные панели на пару секунд —
  // иначе после перехода оператор смотрит на голые данные и не видит, куда попал.
  // Через ref, потому что api пересоздаётся на каждое изменение состояния хрома.
  const chromeApi = useChromeVisibility();
  const chromeRouteRef = useRef(chromeApi.route);
  useEffect(() => {
    chromeRouteRef.current = chromeApi.route;
  }, [chromeApi.route]);
  useEffect(() => {
    chromeRouteRef.current();
  }, [tab, v3FocusedCardKey]);

  // V2: «Закрыть карточку» закрывает и её вкладку (инвариант: любой путь, снимающий карточку
  // с рабочей области, закрывает её вкладку — иначе зависшая вкладка переоткрывает
  // устаревшее состояние карточки). closeV2Card содержит dirty-guard и выбор следующего фокуса.
  function requestCardClose() {
    if (isV2) {
      const active = activeCardTab(tabsState);
      if (active) {
        closeV2Card({ kind: active.cardKind as TabId, entityId: active.entityId });
        return;
      }
    }
    const parentTab = CARD_PARENT_TAB[tab];
    if (parentTab) {
      void closeCardSession({ targetTab: parentTab, appClose: false });
    }
  }

  const applyEffectiveUiSettings = useCallback((settings: UiControlSettings) => {
    setEffectiveUiControl(sanitizeUiControlSettings(settings));
  }, []);
  // Перечитать применённые настройки интерфейса: после смены глобального масштаба
  // (Настройки → «Масштаб интерфейса программы») размеры должны примениться сразу.
  const refreshEffectiveUiControl = useCallback(() => {
    void window.matrica.settings.uiControlGet().then((r: any) => {
      if (r?.ok && r?.effective) applyEffectiveUiSettings(r.effective as UiControlSettings);
    });
  }, [applyEffectiveUiSettings]);
  useEffect(() => {
    const safe = withUiControlPresetApplied(effectiveUiControl, sanitizeUiPresetId(effectiveUiControl.presets.defaultPresetId ?? DEFAULT_UI_PRESET_ID, DEFAULT_UI_PRESET_ID));
    const displayPrefs = uiControlToDisplayPrefs(safe);
    setUiPrefs((prev) => ({ ...prev, displayPrefs }));
    const root = document.documentElement;
    // Правила поведения списков (D-248): одна настройка на всю программу. Применяется
    // здесь — из глобальных дефолтов; личные настройки их не перекрывают (см. merge).
    setListBehaviorSettings(safe.listBehavior);
    applyListBehaviorCssVars(root, safe.listBehavior);
    // Инлайн-канал (style.setProperty) сильнее CSS-каскада → режим, заданный только в
    // :root[data-ui-mode=…], на токены этого канала не действует (прецедент PR #330:
    // «инлайн-канал молча перебивал 11 токенов»). Поэтому размер считаем ЗДЕСЬ.
    //
    // Размер = база режима × коэффициент масштаба пресета:
    //   comp    — размеры самого пресета (обычный ПК),
    //   tablet  — база «под палец»,
    //   compact — база «под стилус» (владелец 24.11.2026).
    // Планшетные минимумы больше не «потолок снизу» для выбранного пресета: в 'compact'
    // их нет вовсе, в 'tablet' база умножается на коэффициент масштаба (план #119, п.14).
    const sizeMode: UiSizeMode = !tabletActive ? 'comp' : uiMode === 'compact' ? 'compact' : 'tablet';
    const base = UI_MODE_SIZE_BASE[sizeMode];
    const scale = uiScale;
    // На обычном ПК размер берётся из пресета (он уже учитывает масштаб), на планшете —
    // из базы режима, умноженной на масштаб.
    const size = (presetValue: number, modeValue: number) =>
      Math.max(MIN_UI_SIZE, Math.round(sizeMode === 'comp' ? presetValue : modeValue * scale));
    // Коэффициент масштаба — в CSS: кнопки, поля и отступы, которых нет в этом канале.
    root.style.setProperty('--ui-scale', String(scale));
    root.style.setProperty('--ui-title-size', `${size(safe.global.titleFontSize, base.title)}px`);
    root.style.setProperty('--ui-section-size', `${size(safe.global.sectionFontSize, base.section)}px`);
    root.style.setProperty('--ui-body-size', `${size(safe.global.bodyFontSize, base.body)}px`);
    root.style.setProperty('--ui-muted-size', `${size(safe.global.mutedFontSize, base.muted)}px`);
    root.style.setProperty('--ui-space-1', `${safe.global.space1}px`);
    root.style.setProperty('--ui-space-2', `${safe.global.space2}px`);
    root.style.setProperty('--ui-space-3', `${safe.global.space3}px`);
    root.style.setProperty('--ui-space-4', `${safe.global.space4}px`);
    root.style.setProperty('--ui-space-5', `${safe.global.space5}px`);
    root.style.setProperty('--ui-list-font-size', `${safe.lists.fontSize}px`);
    root.style.setProperty('--ui-list-text-max-ch', String(safe.lists.textColumnMaxCh));
    root.style.setProperty('--ui-list-auto-columns-enabled', safe.lists.autoColumnsEnabled ? '1' : '0');
    root.style.setProperty('--ui-list-auto-columns-max', String(Math.max(1, Math.min(3, Math.round(safe.lists.autoColumnsMax)))));
    root.style.setProperty('--ui-list-auto-columns-gap-px', `${Math.max(0, Math.round(safe.lists.autoColumnsGapPx))}`);
    root.style.setProperty('--ui-card-font-size', `${safe.cards.fontSize}px`);
    root.style.setProperty('--list-row-padding-y', `${size(safe.lists.rowPaddingY, base.rowPadY)}px`);
    root.style.setProperty('--list-row-padding-x', `${size(safe.lists.rowPaddingX, base.rowPadX)}px`);
    root.style.setProperty('--card-row-gap', `${size(safe.cards.rowGap, base.cardGap)}px`);
    root.style.setProperty('--card-row-padding-y', `${size(safe.cards.rowPaddingY, base.cardPadY)}px`);
    root.style.setProperty('--card-row-padding-x', `${size(safe.cards.rowPaddingX, base.cardPadX)}px`);
    const sectionAltStrength = Math.max(0, Math.min(30, Math.round(Number(safe.cards.sectionAltStrength ?? 0))));
    const sectionAltOdd = safe.cards.sectionAltBackgrounds ? Math.max(0, Math.floor(sectionAltStrength / 2)) : 0;
    const sectionAltEven = safe.cards.sectionAltBackgrounds ? sectionAltStrength : 0;
    root.style.setProperty('--ui-section-card-alt-odd', `${sectionAltOdd}%`);
    root.style.setProperty('--ui-section-card-alt-even', `${sectionAltEven}%`);
    root.style.setProperty('--ui-table-size', `${size(safe.directories.tableFontSize, base.table)}px`);
    root.style.setProperty('--entity-card-min-width', `${safe.directories.entityCardMinWidth}px`);
    root.style.setProperty('--ui-content-max-width', `${safe.layout.contentMaxWidth}px`);
    root.style.setProperty('--ui-content-block-min-width', `${safe.layout.blockMinWidth}px`);
    root.style.setProperty('--ui-content-block-max-width', `${safe.layout.blockMaxWidth}px`);
    // Календарь: масштаб попапа (ячейки) и шрифт инпута — по базе режима × масштаб.
    const dateScale = sizeMode === 'comp'
      ? Number(safe.misc.datePickerScale) || 1
      : Math.max(1, Math.min(3, Math.round((sizeMode === 'compact' ? 1.4 : 2) * scale)));
    root.style.setProperty('--ui-datepicker-scale', String(Math.max(1, Math.min(3, dateScale))));
    root.style.setProperty('--ui-datepicker-font-size', `${size(safe.misc.datePickerFontSize, base.datepicker)}px`);
    root.style.setProperty('--ui-input-autogrow-min-ch', String(safe.inputs.autoGrowMinChars));
    root.style.setProperty('--ui-input-autogrow-max-ch', String(safe.inputs.autoGrowMaxChars));
    root.style.setProperty('--ui-input-autogrow-extra-ch', String(safe.inputs.autoGrowExtraChars));
    root.dataset.uiInputAutogrowAll = safe.inputs.autoGrowAllFields ? '1' : '0';
  }, [effectiveUiControl, tabletActive, uiMode, uiScale]);

  function sameEngineDetails(a: EngineDetails | null, b: EngineDetails | null) {
    if (a === b) return true;
    if (!a || !b) return false;
    return (
      a.id === b.id &&
      a.typeId === b.typeId &&
      Number(a.updatedAt ?? 0) === Number(b.updatedAt ?? 0) &&
      Number(a.createdAt ?? 0) === Number(b.createdAt ?? 0) &&
      Number(a.deletedAt ?? 0) === Number(b.deletedAt ?? 0) &&
      String(a.syncStatus ?? '') === String(b.syncStatus ?? '') &&
      // Ф2: резерв живёт в attribute_values и НЕ трогает entities.updated_at, поэтому
      // по одним только полям сущности смена замка выглядит как «ничего не изменилось»
      // и открытая карточка никогда не узнала бы, что двигатель заняли.
      JSON.stringify(a.attributes?.[ENGINE_RESERVATION_CODE] ?? null) ===
        JSON.stringify(b.attributes?.[ENGINE_RESERVATION_CODE] ?? null)
    );
  }

  useEffect(() => {
    void refreshEngines();
    void window.matrica.auth
      .status()
      .then((s) => {
        setAuthStatus(s);
        prevUserId.current = s.loggedIn ? s.user?.id ?? null : null;
        if (s.loggedIn) {
          void window.matrica.auth.sync().then((next) => setAuthStatus(next)).catch(() => {});
        }
      })
      .catch(() => {})
      .finally(() => setAuthReady(true));
    void window.matrica.settings.uiGet().then((r: any) => {
      if (r?.ok) {
        setUiPrefs((prev) => ({
          ...prev,
          theme: r.theme ?? 'auto',
          decor: r.decor === 'fancy' ? 'fancy' : 'strict',
          palette: UI_PALETTE_IDS.includes(r.palette) ? r.palette : 'classic',
          chatSide: r.chatSide ?? 'right',
          enterAsTab: r.enterAsTab === true,
        }));
      }
    });
    void window.matrica.settings.uiControlGet().then((r: any) => {
      if (r?.ok && r?.effective) applyEffectiveUiSettings(r.effective as UiControlSettings);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot startup bootstrap (engines list, auth status, UI prefs); it must not re-run when a listed helper's identity changes
  }, [applyEffectiveUiSettings]);

  useEffect(() => {
    let alive = true;
    void window.matrica.settings
      .releaseWelcomeGet()
      .then((r) => {
        if (!alive) return;
        if (!r?.ok || r.shouldShow !== true || !r.welcome) return;
        setReleaseWelcomeUi({
          open: true,
          content: r.welcome,
          currentVersion: String(r.currentVersion ?? ''),
          previousVersion: r.previouslySeenVersion ? String(r.previouslySeenVersion) : null,
          supportContact: sanitizeSupportContact(r.supportContact),
          variant: r.variant ?? 'aurora',
          logoDataUrl: r.logoDataUrl ?? null,
          closing: false,
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!authStatus.loggedIn) return;
    void window.matrica.settings.uiControlGet().then((r: any) => {
      if (r?.ok && r?.effective) applyEffectiveUiSettings(r.effective as UiControlSettings);
    });
  }, [applyEffectiveUiSettings, authStatus.loggedIn, authStatus.user?.id]);

  useEffect(() => {
    if (!window.matrica?.sync?.onProgress) return;
    const unsubscribe = window.matrica.sync.onProgress((evt: SyncProgressEvent) => {
      if (!evt) return;
      if (evt.mode === 'incremental') {
        if (evt.state === 'start') {
          // Синк теперь идёт на каждую правку (свою и чужую) и обычно занимает доли
          // секунды. Показывать вращение на каждый такой прогон значило бы мигать
          // значком в шапке весь день, поэтому включаем его, только если работа
          // затянулась дольше порога.
          clearSyncSpinDelay();
          syncSpinDelayRef.current = window.setTimeout(() => {
            syncSpinDelayRef.current = null;
            setSyncIndicator({ state: 'syncing', progress: null, summary: null });
          }, SYNC_SPIN_DELAY_MS);
        }
        if (evt.state === 'progress' && !evt.coreReady) return;
        if (evt.state === 'progress') {
          // Проценты дорисовываем только тому прогону, который уже видно.
          setSyncIndicator((prev) =>
            prev.state === 'syncing'
              ? { state: 'syncing', progress: evt.progress != null ? Math.round(evt.progress * 100) : null, summary: null }
              : prev,
          );
          // На тиках прогресса данные не перечитываем: список и карточка приедут один раз на 'done'.
        }
        if (evt.state === 'done') {
          clearSyncSpinDelay();
          const pulled = Number(evt.pulled ?? 0);
          if (pulled > 0) {
            // Число обновлённых документов больше не показывается (владелец 08.12.2026):
            // у кнопки синхронизации остаётся только вращающаяся стрелка.
            setSyncIndicator({ state: 'done', progress: null, summary: null });
            if (syncPulledEngineTables(evt)) {
              requestEnginesRefresh('sync_done');
              if (tabRef.current === 'engine' && !isEditingAField()) void reloadEngineRef.current();
            }
            setTimeout(() => setSyncIndicator({ state: 'idle', progress: null, summary: null }), 4000);
          } else {
            // Ничего не приехало — и сообщать не о чем: «Синхронизировано» на каждом
            // тихом прогоне висело бы в шапке постоянно и перестало бы что-то значить.
            setSyncIndicator({ state: 'idle', progress: null, summary: null });
          }
        }
        if (evt.state === 'error') {
          clearSyncSpinDelay();
          setSyncIndicator({ state: 'idle', progress: null, summary: 'Ошибка синхронизации' });
          setTimeout(() => setSyncIndicator({ state: 'idle', progress: null, summary: null }), 5000);
        }
        return;
      }
      if (evt.mode !== 'force_full_pull') return;
      const activity = formatSyncActivity(evt);
      if (fullSyncCloseTimer.current) {
        window.clearTimeout(fullSyncCloseTimer.current);
        fullSyncCloseTimer.current = null;
      }
      if (evt.state === 'start') {
        setFullSyncUi({
          open: true,
          progress: evt.progress ?? 0,
          etaMs: evt.etaMs ?? null,
          estimateMs: evt.estimateMs ?? null,
          activity,
          history: activity ? pushSyncHistory([], activity) : [],
        });
        return;
      }
      if (evt.state === 'progress') {
        setFullSyncUi((prev) => ({
          open: true,
          progress: evt.progress ?? prev?.progress ?? 0,
          etaMs: evt.etaMs ?? prev?.etaMs ?? null,
          estimateMs: evt.estimateMs ?? prev?.estimateMs ?? null,
          ...(evt.pulled != null ? { pulled: evt.pulled } : prev?.pulled != null ? { pulled: prev.pulled } : {}),
          activity: activity ?? prev?.activity ?? null,
          history: activity ? pushSyncHistory(prev?.history ?? [], activity) : prev?.history ?? [],
        }));
        return;
      }
      if (evt.state === 'done') {
        if (Number(evt.pulled ?? 0) > 0 && syncPulledEngineTables(evt)) {
          requestEnginesRefresh('sync_done');
          if (tabRef.current === 'engine' && !isEditingAField()) void reloadEngineRef.current();
        }
        setFullSyncUi((prev) => ({
          open: true,
          progress: 1,
          etaMs: 0,
          estimateMs: evt.estimateMs ?? prev?.estimateMs ?? null,
          ...(evt.pulled != null ? { pulled: evt.pulled } : prev?.pulled != null ? { pulled: prev.pulled } : {}),
          activity: activity ?? prev?.activity ?? null,
          history: activity ? pushSyncHistory(prev?.history ?? [], activity) : prev?.history ?? [],
        }));
        fullSyncCloseTimer.current = window.setTimeout(() => setFullSyncUi(null), 1500);
        return;
      }
      if (evt.state === 'error') {
        setFullSyncUi((prev) => ({
          open: true,
          progress: prev?.progress ?? null,
          etaMs: null,
          estimateMs: evt.estimateMs ?? prev?.estimateMs ?? null,
          ...(prev?.pulled != null ? { pulled: prev.pulled } : {}),
          error: evt.error ?? 'unknown',
          activity: activity ?? prev?.activity ?? null,
          history: activity ? pushSyncHistory(prev?.history ?? [], activity) : prev?.history ?? [],
        }));
      }
    });
    return () => {
      if (fullSyncCloseTimer.current) window.clearTimeout(fullSyncCloseTimer.current);
      fullSyncCloseTimer.current = null;
      clearSyncSpinDelay();
      if (unsubscribe) unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only sync-progress IPC subscription: re-subscribing on tab/helper identity changes would clear fullSyncCloseTimer mid-flight and strand the full-sync modal open. The handler reads the live tab and reloadEngine through tabRef/reloadEngineRef, and skips the card reload while a field is focused (isEditingAField) so a sync tick cannot overwrite what the operator is typing; requestEnginesRefresh is stable (useMemo over the stable refreshEngines)
  }, []);

  useEffect(() => {
    if (!window.matrica?.app?.onCloseRequest) return;
    const unsubscribe = window.matrica.app.onCloseRequest(() => {
      void closeCardSession({ targetTab: null, appClose: true });
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [closeCardSession]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      // Split: карточка может быть в primary-табе И/ИЛИ в secondary-панели.
      if (!isCardTab(tab) && !v2SecondaryCard) return;
      const paneDirty = (a: CardCloseActions | null) => {
        if (!a) return false;
        try {
          return Boolean(a.isDirty());
        } catch {
          return true;
        }
      };
      const dirty = paneDirty(cardCloseActionsRef.current) || paneDirty(secondaryCloseRef.current);
      if (!dirty) {
        respondAppClose();
        return;
      }

      event.preventDefault();
      event.returnValue = 'Карточка закрывается. Сохранить изменения в карточке?';
      void closeCardSession({ targetTab: null, appClose: true });
    };

    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [closeCardSession, isCardTab, tab, v2SecondaryCard, respondAppClose]);

  useEffect(() => {
    const userId = authStatus.loggedIn ? authStatus.user?.id ?? '' : '';
    // Смена пользователя (в т.ч. выход) обнуляет ВСЕ метки сессии. Без сброса
    // v2SessionRestoredRef одноразовое восстановление уже «израсходовано»: повторный
    // вход тем же логином без перезапуска не восстанавливал полосу, а дебаунс-персист
    // через 800мс записывал поверх сохранённой то, что успело открыться (сид-вкладки).
    if (shellPrefsLoadedForRef.current !== userId) {
      shellPrefsLoadedForRef.current = '';
      v2SessionRestoredRef.current = '';
      v3SessionSigRef.current = '';
      v3SessionCompSigRef.current = '';
      setShellPrefs(null);
    }
    if (!userId) {
      setTabsLayout(null);
        setPinnedShortcuts([]);
      shortcutsMutationEpochRef.current = 0;
      return;
    }
    let alive = true;
    const epochAtFetchStart = shortcutsMutationEpochRef.current;
    void window.matrica.settings
      .uiGet({ userId })
      .then((r: any) => {
        if (!alive) return;
        if (r?.ok) {
          setTabsLayout((r.tabsLayout as TabsLayoutPrefs | null) ?? null);
          // Нет сохранённой записи → дефолт («Резиновый», v2). Явный выбор оператора
          // (в т.ч. возврат на старый) хранится в записи и переживает обновления.
          setShellPrefs(sanitizeUiShellPrefs(r.shellPrefs ?? null));
        } else {
          // Иначе состояние осталось бы null навсегда: правки раскладки становились бы
          // молчаливым no-op, а восстановление сессии не запускалось бы вовсе.
          setShellPrefs(sanitizeUiShellPrefs(null));
        }
        shellPrefsLoadedForRef.current = userId;
      })
      .catch(() => {
        if (!alive) return;
        setShellPrefs(sanitizeUiShellPrefs(null));
        shellPrefsLoadedForRef.current = userId;
      });
    void window.matrica.shortcuts
      .get({ userId })
      .then((r) => {
        if (!alive) return;
        if (epochAtFetchStart !== shortcutsMutationEpochRef.current) return;
        if (r?.ok) {
          const raw = r.ids as unknown;
          const ids = Array.isArray(raw)
            ? raw.map((x) => String(x).trim()).filter((s) => s.length > 0)
            : typeof raw === 'string' && raw.trim()
              ? [raw.trim()]
              : [];
          setPinnedShortcuts(ids);
        }
      })
      .catch(() => {});
    // Избранные разделы — тем же путём (локальный sysDb, per-user scope).
    void window.matrica.sections
      .favoritesGet({ userId })
      .then((r) => {
        if (!alive) return;
        if (r?.ok) setSectionFavorites(sanitizeSectionFavoriteIds(r.ids));
      })
      .catch(() => {})
      .finally(() => {
        // Профиль прочитан — с этого момента звезда на вкладке/в меню работает.
        // Раньше клик прилетел в пустой список и затирал выбор оператора (владелец
        // 13.11.2026: звезда вернулась на вкладки — значит, кликнуть её можно сразу).
        if (alive) setSectionFavoritesLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [authStatus.loggedIn, authStatus.user?.id]);

  // Серверный workspace-профиль (вкладки/ярлыки/Мой Круг): применяем при логине поверх
  // локальных значений, затем debounced-push изменений (см. эффект ниже).
  useEffect(() => {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId) {
      uiProfileReadyUserRef.current = '';
      uiProfileSigRef.current = '';
      return;
    }
    let alive = true;
    // Posev default-кнопки «Табель» в «Мой круг» — один раз на клиента, ПОСЛЕ авторитетной
    // загрузки пинов с сервера (иначе серверный набор перетёр бы добавку). Дальше клиент
    // волен убрать плитку — флаг не даст подсеять повторно.
    const seedTimesheetShortcut = () => {
      try {
        if (window.localStorage.getItem(timesheetShortcutSeededKey(userId)) === '1') return;
        setPinnedShortcuts((prev) => (prev.includes(TIMESHEET_SHORTCUT_ID) ? prev : [...prev, TIMESHEET_SHORTCUT_ID]));
        window.localStorage.setItem(timesheetShortcutSeededKey(userId), '1');
      } catch {
        /* localStorage недоступен — пропускаем посев */
      }
    };
    // Скоуп ключей раскладок колонок: на общей рабочей станции раскладки одного
    // оператора не должны быть видны другому (до v3.5.0 ключ был общим).
    setColumnLayoutUser(userId);
    // Скоуп ключей раскладок переставляемых рядов (кнопки тулбара, плашки фильтров) —
    // та же история: перестановка одного оператора не должна уехать к другому.
    setPanelLayoutUser(userId);
    // Скоуп ключей панелей фильтров: свёрнутая панель — тоже настройка интерфейса
    // оператора (промт КАРМАНА #493), и на общей станции она не должна уезжать другому.
    setFacetPanelUser(userId);
    let retryTimer: number | null = null;
    const scheduleRetry = () => {
      // Push остаётся выключенным (ready не выставлен) до первого успешного GET:
      // пуш пустого локального снапшота с fresh-штампом затирал бы серверные
      // настройки (исторический вектор пропажи пинов «Моего круга»). Локальная
      // работа не блокируется — изменения доедут после успешного GET.
      retryTimer = window.setTimeout(() => setUiProfileRetryNonce((n) => n + 1), 60_000);
    };
    void window.matrica.auth
      .uiProfileGet()
      .then((r) => {
        if (!alive) return;
        if (!r?.ok) {
          seedTimesheetShortcut();
          scheduleRetry();
          return;
        }
        const p = r.profile as
          | (Record<string, unknown> & { keyUpdatedAt?: Record<string, number>; updatedAt?: number; shellPrefs?: UserUiProfileShellPrefs })
          | null;
        if (p) {
          if (p.tabsLayout !== undefined) {
            setTabsLayout((p.tabsLayout as TabsLayoutPrefs | null) ?? null);
            void window.matrica.settings.uiSet({ userId, tabsLayout: (p.tabsLayout as TabsLayoutPrefs | null) ?? null }).catch(() => {});
          }
          if (Array.isArray(p.shortcuts)) {
            shortcutsMutationEpochRef.current += 1;
            setPinnedShortcuts(p.shortcuts as string[]);
            void window.matrica.shortcuts.set({ userId, ids: p.shortcuts as string[] }).catch(() => {});
          }
          if (Array.isArray(p.recentVisits)) {
            setRecentVisits(parseRecentVisits(JSON.stringify(p.recentVisits)));
          }
          if (p.quickStartScores) {
            setQuickStartScores(normalizeQuickStartScores(p.quickStartScores));
          }
          uiProfileSigRef.current = JSON.stringify({
            tabsLayout: p.tabsLayout ?? null,
            shortcuts: p.shortcuts ?? [],
            recentVisits: p.recentVisits ?? [],
            quickStartScores: p.quickStartScores ?? {},
          });
          // Per-key штампы/подписи под merge-PATCH: неизменившиеся секции при
          // пуше сохраняют серверные штампы и не могут перетереть более свежее
          // с другой машины.
          uiProfileKeyStampsRef.current = { ...(p.keyUpdatedAt ?? {}) };
          uiProfileKeySigsRef.current = {
            tabsLayout: JSON.stringify(p.tabsLayout ?? null),
            shortcuts: JSON.stringify(p.shortcuts ?? []),
            recentVisits: JSON.stringify(p.recentVisits ?? []),
            quickStartScores: JSON.stringify(p.quickStartScores ?? {}),
            ...(p.shellPrefs ? { shellPrefs: JSON.stringify(p.shellPrefs) } : {}),
          };
          if (p.shellPrefs) {
            roamedShellPrefsRef.current = {
              value: p.shellPrefs,
              stamp: Number(p.keyUpdatedAt?.shellPrefs ?? p.updatedAt ?? 0) || 0,
            };
            setRoamedShellPrefsNonce((n) => n + 1);
          }
          // Раскладки колонок применяются сразу (у каждой свой updatedAt — LWW
          // по-раскладочно, локально более свежие не затираются). Открытые
          // страницы перечитывают состояние по событию из hydrate.
          const layouts = p.columnLayouts as
            | Record<string, { order: string[]; hidden: string[]; widths?: Record<string, number>; updatedAt: number }>
            | undefined;
          if (layouts) {
            const applied = hydrateColumnLayouts(layouts);
            uiProfileKeySigsRef.current.columnLayouts = JSON.stringify(readAllColumnLayouts());
            if (applied > 0) setColumnLayoutsNonce((n) => n + 1);
          }
          // Раскладки переставляемых рядов (порядок кнопок тулбара и плашек фильтров +
          // что убрано под спойлер) — та же форма и тот же канал, LWW по-раскладочно.
          const panelLayouts = p.panelLayouts as
            | Record<string, { order?: unknown; hidden?: unknown; updatedAt?: unknown }>
            | undefined;
          if (panelLayouts) {
            const applied = hydratePanelLayouts(panelLayouts);
            uiProfileKeySigsRef.current.panelLayouts = JSON.stringify(readAllPanelLayouts());
            if (applied > 0) setPanelLayoutsNonce((n) => n + 1);
          }
          // «Верстак»: серверная секция применяется поверх локальной (LWW
          // секцией целиком решает merge на сервере; sanitize терпит незнакомые link'и).
          const desktopSection = sanitizeDesktopSection(p.desktop);
          if (desktopSection) {
            setDesktopUi(desktopSection);
            uiProfileKeySigsRef.current.desktop = JSON.stringify(desktopSection);
          } else {
            // У этого пользователя Верстака на сервере нет — не показывать чужой.
            setDesktopUi(createEmptyDesktop());
          }
          const usageSection = sanitizeDesktopUsageSection(p.desktopUsage);
          setDesktopUsage(usageSection ?? createEmptyDesktopUsage());
          if (usageSection) uiProfileKeySigsRef.current.desktopUsage = JSON.stringify(usageSection);
          // Шаблоны фильтров отчётов: серверная секция гидрирует локальный блоб
          // main-процесса (LWW секцией решает сервер), затем снимок перечитывается.
          const tplSection = p.reportFilterTemplates as Record<string, unknown> | undefined;
          if (tplSection && typeof tplSection === 'object') {
            uiProfileKeySigsRef.current.reportFilterTemplates = JSON.stringify(tplSection);
            void window.matrica.reports
              .filterTemplatesImportAll({ userId, byPreset: tplSection })
              .then(() => setReportTemplatesNonce((n) => n + 1))
              .catch(() => {});
          }
          // Журнал отчётов с сервера вливается в локальный: записи с обеих машин
          // складываются, повторы схлопывает санитайзер main-процесса по набору настроек.
          const historySection = p.reportHistory;
          if (Array.isArray(historySection) && historySection.length > 0) {
            uiProfileKeySigsRef.current.reportHistory = JSON.stringify(historySection);
            void window.matrica.reports
              .historyMerge({ userId, entries: historySection as never })
              .then(() => setReportTemplatesNonce((n) => n + 1))
              .catch(() => {});
          }
          // «Мои отчёты» с другой машины: вливаются, не затирая local-правки (строка,
          // которая уже есть на этой машине, остаётся как есть).
          const customSection = p.customReportTemplates;
          if (Array.isArray(customSection) && customSection.length > 0) {
            uiProfileKeySigsRef.current.customReportTemplates = JSON.stringify(customSection);
            void window.matrica.reports
              .customTemplatesImport({ userId, templates: customSection as unknown[] })
              .then(() => {
                setReportTemplatesNonce((n) => n + 1);
                window.dispatchEvent(new Event('matrica:custom-reports-changed'));
              })
              .catch(() => {});
          }
        } else {
          uiProfileKeyStampsRef.current = {};
          uiProfileKeySigsRef.current = {};
          setDesktopUi(createEmptyDesktop());
        }
        seedTimesheetShortcut();
        uiProfileReadyUserRef.current = userId;
      })
      .catch(() => {
        if (!alive) return;
        seedTimesheetShortcut();
        scheduleRetry();
      });
    return () => {
      alive = false;
      if (retryTimer != null) window.clearTimeout(retryTimer);
    };
  }, [authStatus.loggedIn, authStatus.user?.id, uiProfileRetryNonce]);

  // Одноразовый переезд «Быстрого запуска» в ярлыки Верстака (этап B). Только
  // после успешного GET профиля (ready-гейт): серверный Верстак уже применён, и локальный
  // список не уедет в чужой или пустой Верстак. Отметка роумится — вторая машина переезд
  // не повторит; функциональный setState держит идемпотентность при гонке с пушем.
  useEffect(() => {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId || uiProfileReadyUserRef.current !== userId) return;
    if (desktopUi.shortcutsMigratedAt) return;
    let alive = true;
    const ids = pinnedShortcuts;
    const run = async () => {
      let presets: Array<{ id: string; title: string }> = [];
      if (ids.some((id) => /^report:/i.test(id))) {
        // Подпись отчёта — из списка пресетов, иначе ярлык получил бы техническое имя.
        const r = await window.matrica.reports.presetList().catch(() => null);
        if (!alive) return;
        if (r?.ok) presets = r.presets.map((x: any) => ({ id: String(x.id), title: String(x.title ?? '') }));
      }
      const items = ids
        .map((id) => resolveQuickStartTile(id, presets))
        .filter((tile): tile is NonNullable<typeof tile> => tile != null)
        .map((tile) => ({ label: tile.title, icon: tile.icon, link: tile.link }));
      setDesktopUi((prev) => (prev.shortcutsMigratedAt ? prev : desktopMigrateQuickStart(prev, items, Date.now())));
    };
    void run();
    return () => {
      alive = false;
    };
  }, [authStatus.loggedIn, authStatus.user?.id, desktopUi, pinnedShortcuts]);

  // Push workspace-профиля на сервер: дебаунс против шторма записей; per-key
  // подписи решают, ЧТО изменилось, per-key штампы (merge-LWW на сервере, v3.5.0)
  // гарантируют, что неизменившиеся секции не перетрут более свежее с другой
  // машины. Подпись обновляется только после УСПЕШНОГО PATCH — неудачный пуш
  // ретраится, а не теряется молча.
  useEffect(() => {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId || uiProfileReadyUserRef.current !== userId) return;
    const snapshot: Record<string, unknown> = {
      tabsLayout: tabsLayout ?? null,
      shortcuts: pinnedShortcuts,
      recentVisits: recentVisits.slice(0, RECENT_VISITS_LIMIT),
      quickStartScores: normalizeQuickStartScores(quickStartScores),
    };
    if (shellPrefs && shellPrefsLoadedForRef.current === userId) {
      snapshot.shellPrefs = extractUserUiProfileShellPrefs(shellPrefs);
    }
    const layouts = readAllColumnLayouts();
    if (Object.keys(layouts).length > 0) snapshot.columnLayouts = layouts;
    // Раскладки переставляемых рядов — своей секцией (порядок + состав под спойлером).
    const panelLayouts = readAllPanelLayouts();
    if (Object.keys(panelLayouts).length > 0) snapshot.panelLayouts = panelLayouts;
    // «Верстак» едет своей секцией. Пуш включается только после успешного
    // GET (ready-гейт выше), так что серверный Верстак уже применён и затереть его
    // дефолтом нельзя.
    snapshot.desktop = desktopUi;
    // Счётчик использования — своей секцией. В снимок попадает только СВЁРНУТОЕ значение:
    // открытия копятся локально и вливаются сюда раз в несколько минут. Пустой счётчик не
    // пушим вовсе — иначе каждый вход стоил бы записи профиля ни за что.
    if (Object.keys(desktopUsage.buckets).length > 0) snapshot.desktopUsage = desktopUsage;
    // Шаблоны фильтров отчётов: снимок из main (null до первой выгрузки — не пушим).
    if (reportTemplatesSnap != null) snapshot.reportFilterTemplates = reportTemplatesSnap;
    // Журнал отчётов: пустой не пушим — он появится после первого построения.
    if (reportHistorySnap != null && reportHistorySnap.length > 0) snapshot.reportHistory = reportHistorySnap;
    if (customReportsSnap != null && customReportsSnap.length > 0) snapshot.customReportTemplates = customReportsSnap;
    const keySigs: Record<string, string> = {};
    const changed: string[] = [];
    for (const [k, v] of Object.entries(snapshot)) {
      keySigs[k] = JSON.stringify(v ?? null);
      if (keySigs[k] !== uiProfileKeySigsRef.current[k]) changed.push(k);
    }
    if (changed.length === 0) return;
    let retryTimer: number | null = null;
    const scheduleRetry = () => {
      retryTimer = window.setTimeout(() => setUiProfilePushNonce((n) => n + 1), 30_000);
    };
    const timer = window.setTimeout(() => {
      const now = Date.now();
      const stamps = { ...uiProfileKeyStampsRef.current };
      for (const k of changed) stamps[k] = now;
      void window.matrica.auth
        .uiProfileSet({ profile: { ...snapshot, keyUpdatedAt: stamps, updatedAt: now } })
        .then((r) => {
          if (!r?.ok) {
            scheduleRetry();
            return;
          }
          uiProfileKeySigsRef.current = { ...uiProfileKeySigsRef.current, ...keySigs };
          const merged = (r as { profile?: { keyUpdatedAt?: Record<string, number> } }).profile;
          uiProfileKeyStampsRef.current = merged?.keyUpdatedAt ? { ...merged.keyUpdatedAt } : stamps;
          // stale: какая-то секция на другой машине свежее — подтянем её сразу,
          // а не при следующем логине.
          if (r.stale) setUiProfileRetryNonce((n) => n + 1);
        })
        .catch(() => scheduleRetry());
    }, 1500);
    return () => {
      window.clearTimeout(timer);
      if (retryTimer != null) window.clearTimeout(retryTimer);
    };
  }, [
    authStatus.loggedIn,
    authStatus.user?.id,
    tabsLayout,
    pinnedShortcuts,
    recentVisits,
    quickStartScores,
    shellPrefs,
    uiProfilePushNonce,
    columnLayoutsNonce,
    panelLayoutsNonce,
    desktopUi,
    desktopUsage,
    reportTemplatesSnap,
    reportHistorySnap,
    customReportsSnap,
  ]);

  // Правка колонок на любой странице (порядок/скрытие) поднимает nonce —
  // push-эффект перечитывает раскладки и отправляет секцию своим ключом.
  useEffect(() => {
    function onChange() {
      setColumnLayoutsNonce((n) => n + 1);
    }
    window.addEventListener(COLUMN_LAYOUT_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(COLUMN_LAYOUT_CHANGE_EVENT, onChange);
  }, []);

  // Правка раскладки переставляемого ряда (порядок кнопок/плашек, состав под спойлером)
  // поднимает nonce — push-эффект перечитывает раскладки и отправляет секцию своим ключом.
  useEffect(() => {
    function onChange() {
      setPanelLayoutsNonce((n) => n + 1);
    }
    window.addEventListener(PANEL_LAYOUT_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(PANEL_LAYOUT_CHANGE_EVENT, onChange);
  }, []);

  // Правка «Моих отчётов» (сохранение, удаление, вливание с другой машины) поднимает тот же
  // nonce: снимок для секции профиля перечитывается вместе с шаблонами фильтров.
  useEffect(() => {
    function onChange() {
      setReportTemplatesNonce((n) => n + 1);
    }
    window.addEventListener('matrica:custom-reports-changed', onChange);
    return () => window.removeEventListener('matrica:custom-reports-changed', onChange);
  }, []);

  // Этап работ сохранён/удалён → каталог двигателей приложения обязан перечитаться:
  // «Текущее состояние» в списке «Двигатели» и в отчёте считается по последнему этапу работ, а
  // без этого он менялся только после захода на вкладку «Двигатели» (стенд, 15.09.2026).
  useEffect(() => {
    function onEnginesChanged() {
      void refreshEngines();
    }
    window.addEventListener('matrica:engines-changed', onEnginesChanged);
    return () => window.removeEventListener('matrica:engines-changed', onEnginesChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only: слушатель окна не должен пересоздаваться; refreshEngines стабильна (useCallback) и трогает лишь IPC-мост и setEngines
  }, []);

  // Правка шаблонов фильтров на странице отчёта поднимает nonce → перечитываем
  // блоб из main и отправляем секцию профиля своим ключом.
  useEffect(() => {
    function onChange() {
      setReportTemplatesNonce((n) => n + 1);
    }
    window.addEventListener('matrica:report-templates-changed', onChange);
    return () => window.removeEventListener('matrica:report-templates-changed', onChange);
  }, []);

  useEffect(() => {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId) {
      setReportTemplatesSnap(null);
      return;
    }
    let alive = true;
    void window.matrica.reports
      .filterTemplatesExportAll({ userId })
      .then((r) => {
        if (alive && r?.ok) setReportTemplatesSnap(r.byPreset as Record<string, unknown>);
      })
      .catch(() => {});
    void window.matrica.reports
      .historyList({ userId, limit: 50 })
      .then((r) => {
        if (alive && r?.ok) setReportHistorySnap(r.entries as unknown[]);
      })
      .catch(() => {});
    void window.matrica.reports
      .customTemplatesExport({ userId })
      .then((r) => {
        if (alive && r?.ok) setCustomReportsSnap(r.templates as unknown[]);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [authStatus.loggedIn, authStatus.user?.id, reportTemplatesNonce]);

  // Применение roaming shell-настроек с сервера: ждём, пока загрузится локальный
  // блоб (порядок ответов GET-профиля и ui:prefs:get не определён), сравниваем
  // серверный штамп с временем последней ЛОКАЛЬНОЙ правки — LWW, локальные более
  // свежие правки не затираются. Сессии (открытые вкладки) не роумятся.
  useEffect(() => {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId || !shellPrefs || shellPrefsLoadedForRef.current !== userId) return;
    const roam = roamedShellPrefsRef.current;
    if (!roam) return;
    roamedShellPrefsRef.current = null;
    const stampKey = `matrica:shellPrefsLocalEditAt:${userId}`;
    let localEditAt = 0;
    try {
      localEditAt = Number(window.localStorage.getItem(stampKey) ?? 0) || 0;
    } catch {
      /* localStorage недоступен — применяем серверное */
    }
    if (roam.stamp <= localEditAt) return;
    const merged: UiShellPrefs = {
      ...shellPrefs,
      v2: { ...shellPrefs.v2, ...roam.value.v2, session: shellPrefs.v2.session },
      v3: { ...shellPrefs.v3, sectionsPct: roam.value.v3.sectionsPct, comparePct: roam.value.v3.comparePct },
    };
    try {
      window.localStorage.setItem(stampKey, String(roam.stamp));
    } catch {
      /* ignore */
    }
    // Эхо-гейт: применённое серверное состояние не должно немедленно пушиться
    // назад с fresh-штампом.
    uiProfileKeySigsRef.current.shellPrefs = JSON.stringify(extractUserUiProfileShellPrefs(sanitizeUiShellPrefs(merged)));
    uiProfileKeyStampsRef.current.shellPrefs = roam.stamp;
    void persistShellPrefs(merged);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- roamedShellPrefsNonce сигналит о новом roam-значении; persistShellPrefs стабилен по смыслу
  }, [roamedShellPrefsNonce, shellPrefs, authStatus.loggedIn, authStatus.user?.id]);

  useEffect(() => {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId) {
      setRecentVisits([]);
      setQuickStartScores({});
      lastRecordedVisitSigRef.current = '';
      return;
    }
    try {
      const key = recentVisitsStorageKey(userId);
      setRecentVisits(parseRecentVisits(window.localStorage.getItem(key)));
    } catch {
      setRecentVisits([]);
    }
    try {
      const key = quickStartRatingsStorageKey(userId);
      const raw = window.localStorage.getItem(key);
      if (!raw) {
        setQuickStartScores({});
      } else {
        const parsed = JSON.parse(raw) as unknown;
        setQuickStartScores(normalizeQuickStartScores(parsed));
      }
    } catch {
      setQuickStartScores({});
    }
    lastRecordedVisitSigRef.current = '';
  }, [authStatus.loggedIn, authStatus.user?.id]);

  useEffect(() => {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId) return;
    try {
      const key = recentVisitsStorageKey(userId);
      window.localStorage.setItem(key, JSON.stringify(recentVisits.slice(0, RECENT_VISITS_LIMIT)));
    } catch {
      // ignore localStorage issues
    }
  }, [authStatus.loggedIn, authStatus.user?.id, recentVisits]);

  useEffect(() => {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId) return;
    try {
      const key = quickStartRatingsStorageKey(userId);
      window.localStorage.setItem(key, JSON.stringify(normalizeQuickStartScores(quickStartScores)));
    } catch {
      // ignore localStorage issues
    }
  }, [authStatus.loggedIn, authStatus.user?.id, quickStartScores]);

  // Несвёрнутые открытия ярлыков переживают перезапуск клиента: свёртка редкая, и терять
  // накопленное при закрытии окна нельзя — счётчик тем и полезен, что непрерывен.
  useEffect(() => {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId) {
      desktopUsagePendingRef.current = createEmptyDesktopUsage();
      setDesktopUsage(createEmptyDesktopUsage());
      return;
    }
    try {
      const raw = window.localStorage.getItem(desktopUsagePendingStorageKey(userId));
      desktopUsagePendingRef.current = raw
        ? sanitizeDesktopUsageSection(JSON.parse(raw) as unknown) ?? createEmptyDesktopUsage()
        : createEmptyDesktopUsage();
    } catch {
      desktopUsagePendingRef.current = createEmptyDesktopUsage();
    }
  }, [authStatus.loggedIn, authStatus.user?.id]);

  /** Свёртка: накопленное вливается в роумящийся счёт одной записью профиля. */
  const foldDesktopUsage = useCallback(() => {
    const pending = desktopUsagePendingRef.current;
    if (Object.keys(pending.buckets).length === 0) return;
    const now = Date.now();
    desktopUsagePendingRef.current = createEmptyDesktopUsage();
    const userId = String(authStatus.user?.id ?? '').trim();
    if (userId) {
      try {
        window.localStorage.removeItem(desktopUsagePendingStorageKey(userId));
      } catch {
        // ignore localStorage issues
      }
    }
    const liveIds = desktopUiRef.current.shortcuts.filter((s) => s.deletedAt == null).map((s) => s.id);
    setDesktopUsage((prev) => desktopUsageKeepOnly({ ...desktopUsageAdd(prev, pending, now), foldedAt: now }, liveIds));
  }, [authStatus.user?.id]);

  // Собственный таймер: общий push-эффект просыпается только по своим зависимостям, а
  // счётчик в них не входит — «редкий пуш» внутри него не случился бы никогда.
  useEffect(() => {
    if (!authStatus.loggedIn) return;
    const timer = window.setInterval(foldDesktopUsage, DESKTOP_USAGE_FOLD_MS);
    return () => {
      window.clearInterval(timer);
      foldDesktopUsage();
    };
  }, [authStatus.loggedIn, foldDesktopUsage]);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const r = await window.matrica.backups.status();
        if (!alive) return;
        if (r && (r as any).ok === true) {
          setBackupMode({ mode: (r as any).mode, backupDate: (r as any).backupDate ?? null });
        }
      } catch {
        // ignore
      }
    };
    void poll();
    // Локальный IPC (не прод), но скрытому окну индикатор режима бэкапа не нужен — пауза.
    const stop = pollWhenVisible(() => void poll(), 15_000);
    return () => {
      alive = false;
      stop();
    };
  }, []);

  // When switching live <-> backup mode, reload lists from the current DB.
  useEffect(() => {
    if (!backupMode) return;
    void refreshEngines();
    // Reset opened details when data source changes.
    setSelectedEngineId(null);
    setEngineDetails(null);
    setSelectedContractId(null);
    setSelectedRequestId(null);
    setSelectedWorkOrderId(null);
    setSelectedEngineBrandId(null);
    setSelectedEngineBrandGroupId(null);
    setSelectedEmployeeId(null);
    setSelectedProductId(null);
    setSelectedServiceId(null);
    setServiceOriginTab(null);
    setNomenclatureOriginTab(null);
    setSelectedCounterpartyId(null);
    setSelectedReportPresetId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally keyed on mode+backupDate only: the backupMode object is replaced by a 15s status poll, and re-running on object identity would clobber the user's selection every tick
  }, [backupMode?.mode, backupMode?.backupDate]);

  async function runSyncNow() {
    try {
      if (backupMode?.mode === 'backup') {
        return;
      }
      const r = await window.matrica.sync.run();
      if (r.ok) {
        await refreshEngines();
      }
    } catch {
      // ignore sync request errors during periodic background run
    }
  }

  function handleMenuAction(id: ActionButtonId) {
    switch (id) {
      case 'theme':
        void persistTheme(uiPrefs.theme === 'auto' ? 'light' : uiPrefs.theme === 'light' ? 'dark' : uiPrefs.theme === 'dark' ? 'warm' : 'auto');
        break;
      case 'decor':
        void persistDecor(uiPrefs.decor === 'fancy' ? 'strict' : 'fancy');
        break;
      case 'palette': {
        const current = uiPrefs.palette ?? 'classic';
        const idx = UI_PALETTE_IDS.indexOf(current);
        const next = UI_PALETTE_IDS[(idx + 1) % UI_PALETTE_IDS.length] ?? 'classic';
        void persistPalette(next);
        break;
      }
      case 'search':
        setGlobalSearchOpen(true);
        break;
      case 'basket':
        // Пункт МЕНЮ «Корзина» — та же корзина, что ярлык на Верстаке.
        //
        // Раньше здесь был собственный `trashOpen` оболочки, который НИЧЕГО НЕ РИСОВАЛ
        // (исторически это была «Корзина кнопок» — скрытые кнопки МЕНЮ; фичу убрали,
        // а пункт остался). Оператор нажимал «Корзина» в меню и видел пустоту — отсюда
        // и «корзина не работает ни на одном клиенте».
        dispatchTabs({ type: 'OPEN_SINGLETON', id: 'chat', label: 'Чат', focus: true });
        openDesktopTrash();
        break;
      case 'column_mode':
        toggleListColumnsMode();
        break;
      case 'chat_link':
        void sendCurrentPositionToChat();
        break;
      case 'notes_link':
        void saveCurrentPositionToNotes();
        break;
      case 'client_ops':
        setClientOpsOpen(true);
        break;
      case 'program_feedback':
        setProgramFeedbackOpen(true);
        break;
      case 'sync':
        void runSyncNow();
        break;
      case 'user':
        openSectionTab(userTab);
        break;
      case 'ai_chat':
        // Как обычный раздел: кнопка меню всегда открывает/фокусирует вкладку,
        // закрытие — только ✕ на самой вкладке (решение владельца 2026-08-11).
        dispatchTabs({ type: 'OPEN_SINGLETON', id: 'ai_chat', label: 'ИИваныч', focus: true });
        break;
      case 'chat':
        // Плашка «ЧАТ» слева ведёт в чат и ВИДНУЮ его открывает (владелец 08.12.2026):
        // раньше она переключала вкладку, и второй клик по плашке закрывал чат.
        // Закрыть чат можно крестиком на вкладке.
        dispatchTabs({ type: 'OPEN_SINGLETON', id: 'chat', label: 'Чат', focus: true });
        break;
      case 'tablet_mode':
        toggleUiMode();
        break;
    }
  }

  function resetUserScopedState() {
    setEngines([]);
    setEngineDetails(null);
    setSelectedEngineId(null);
    setSelectedEngineBrandId(null);
    setSelectedEngineBrandGroupId(null);
    setSelectedContractId(null);
    setSelectedRequestId(null);
    setSelectedWorkOrderId(null);
    setSelectedEmployeeId(null);
    setSelectedProductId(null);
    setSelectedServiceId(null);
    setServiceOriginTab(null);
    setNomenclatureOriginTab(null);
    setSelectedCounterpartyId(null);
    setSelectedReportPresetId(null);
    setChatUnreadTotal(0);
    setChatContext({ selectedUserId: null, adminMode: false });
    setHistoryInitialNoteId(null);
    setRecentVisits([]);
    setNavigationHistory([]);
    setNavigationIndex(-1);
    lastRecordedVisitSigRef.current = '';
    isApplyingHistoryRef.current = false;
    queuedHistoryReplayRef.current = null;
    setV2SecondaryCard(null);
    setSecondaryEngineDetails(null);
    setSecondaryEngineLoading(false);
    secondaryCloseRef.current = null;
    pendingCardOpenRef.current = null;
    setEmployeesRefreshKey((k) => k + 1);
    // Полоса вкладок принадлежит пользователю: чужие вкладки не должны пережить смену.
    // Чат и ИИваныч возвращаются открытыми (как прежний useState(true)), но БЕЗ фокуса —
    // иначе они перебивают восстановление сессии карточек.
    dispatchTabs({ type: 'RESET' });
  }

  // When user changes (logout or login as another user), reset state and sync.
  useEffect(() => {
    if (!authReady) return;
    const currentId = authStatus.loggedIn ? authStatus.user?.id ?? null : null;
    const prevId = prevUserId.current;
    if (prevId === currentId) return;
    prevUserId.current = currentId;
    resetUserScopedState();
      if (!currentId) return;
    if (backupMode?.mode === 'backup') return;
    void (async () => {
      await runSyncNow();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires only on a real user-id change (prevUserId ref guard); runSyncNow is recreated every render and listing it would re-run the sync on each render without changing behavior
  }, [authReady, authStatus.loggedIn, authStatus.user?.id, backupMode?.mode]);

  // Periodically sync auth permissions from server (important for delegated permissions).
  useEffect(() => {
    if (!authStatus.loggedIn) return;
    let alive = true;
    const poll = async () => {
      try {
        const s = await window.matrica.auth.sync();
        if (!alive) return;
        setAuthStatus(s);
      } catch {
        // ignore
      }
    };
    // Подхват делегированных прав (`/auth/me`): ≤60с достаточно, чаще — лишний прод-трафик × клиент.
    // Пауза при скрытом окне + refresh при возврате фокуса.
    const stop = pollWhenVisible(() => void poll(), 60_000);
    return () => {
      alive = false;
      stop();
    };
  }, [authStatus.loggedIn]);

  useEffect(() => {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId) {
      setCurrentUserProfile(null);
      return;
    }
    let alive = true;
    void window.matrica.auth
      .profileGet()
      .then((result: any) => {
        if (!alive) return;
        const profile = result?.ok ? result.profile : null;
        if (!profile) {
          setCurrentUserProfile(null);
          return;
        }
        setCurrentUserProfile({
          fullName: String(profile.fullName ?? '').trim(),
          position: String(profile.position ?? '').trim(),
          sectionId: profile.sectionId ? String(profile.sectionId) : null,
          sectionName: profile.sectionName ? String(profile.sectionName) : null,
        });
      })
      .catch(() => {
        if (!alive) return;
        setCurrentUserProfile(null);
      });
    return () => {
      alive = false;
    };
  }, [authStatus.loggedIn, authStatus.user?.id]);

  useEffect(() => {
    const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    const pick = (): 'light' | 'dark' | 'warm' => {
      if (uiPrefs.theme === 'light') return 'light';
      if (uiPrefs.theme === 'dark') return 'dark';
      if (uiPrefs.theme === 'warm') return 'warm';
      return mq?.matches ? 'dark' : 'light';
    };
    setResolvedTheme(pick());
    if (!mq) return;
    const handler = () => setResolvedTheme(pick());
    mq.addEventListener?.('change', handler);
    return () => mq.removeEventListener?.('change', handler);
  }, [uiPrefs.theme]);

  // Оформление «Строго/Красиво» и цветовая гамма — ортогональны теме яркости.
  useEffect(() => {
    try {
      document.documentElement.dataset.decor = uiPrefs.decor;
      document.documentElement.dataset.palette = uiPrefs.palette;
    } catch {
      // ignore
    }
  }, [uiPrefs.decor, uiPrefs.palette]);

  useEffect(() => {
    try {
      document.documentElement.dataset.theme = resolvedTheme;
    } catch {
      // ignore
    }
  }, [resolvedTheme]);

  // Планшетный режим → data-ui-mode на :root; CSS-блоки [data-ui-mode='tablet'] и
  // [data-ui-mode='compact'] в global.css поднимают/опускают хит-таргеты, шрифты и
  // паддинги. На не-планшете (или при выборе «Комп») — 'comp'.
  // 'compact' — режим «под стилус» (владелец 24.11.2026): планшетный контур остаётся,
  // размеры уходят ниже десктопных.
  useEffect(() => {
    try {
      document.documentElement.dataset.uiMode = !tabletActive
        ? 'comp'
        : uiMode === 'compact'
          ? 'compact'
          : 'tablet';
    } catch {
      // ignore
    }
  }, [tabletActive, uiMode]);

  useEffect(() => {
    const root = document.documentElement;
    // Списочный/карточный шрифт задаётся ЭТИМ инлайн-каналом (инлайн > CSS-правило темы),
    // поэтому размер режима подмешиваем здесь же, а не в CSS-блоке. В режиме 'compact'
    // планшетный минимум НЕ применяется: «мелко» — это и есть смысл режима (план #119, п.14).
    const sizeMode: UiSizeMode = !tabletActive ? 'comp' : uiMode === 'compact' ? 'compact' : 'tablet';
    const base = UI_MODE_SIZE_BASE[sizeMode];
    const scale = uiScale;
    let listSize = Math.max(10, Math.min(48, Number(uiPrefs.displayPrefs?.listFontSize ?? DEFAULT_UI_DISPLAY_PREFS.listFontSize)));
    let cardSize = Math.max(10, Math.min(48, Number(uiPrefs.displayPrefs?.cardFontSize ?? DEFAULT_UI_DISPLAY_PREFS.cardFontSize)));
    if (sizeMode !== 'comp') {
      listSize = Math.max(MIN_UI_SIZE, Math.round(base.list * scale));
      cardSize = Math.max(MIN_UI_SIZE, Math.round(base.card * scale));
    }
    root.style.setProperty('--ui-list-font-size', `${listSize}px`);
    root.style.setProperty('--ui-card-font-size', `${cardSize}px`);
  }, [uiPrefs.displayPrefs, tabletActive, uiMode, uiScale]);

  const capsRaw = deriveUiCaps(authStatus.permissions ?? null);
  const userRole = String(authStatus.user?.role ?? '').trim().toLowerCase();
  const roleCanForceMasterdataEdit = (userRole === 'admin' || userRole === 'superadmin') && capsRaw.canViewMasterData;
  const capsBase =
    roleCanForceMasterdataEdit && !capsRaw.canEditMasterData
      ? { ...capsRaw, canEditMasterData: true }
      : capsRaw;
  const viewMode = backupMode?.mode === 'backup';
  // Чат и ИИваныч — по праву `chat.use`, как на компьютере. Раньше платформа
  // прятала их на планшете (домены в мосте не были заведены); по промту
  // КАРМАНА #142 домены подключены, и правила доступа у планшета и компьютера
  // должны быть одни и те же (заказ владельца от 24.11).
  const canChat = !!authStatus.permissions?.['chat.use'];
  const canChatExport = !!authStatus.permissions?.['chat.export'];
  const canChatAdminView = !!authStatus.permissions?.['chat.admin.view'];
  // Журнал действий: выдаваемое право (решение владельца 2026-08-19). У супер-админа
  // есть всегда — иначе он мог бы случайно снять его сам с себя и потерять журнал.
  const canViewAudit =
    String(authStatus.user?.role ?? '').toLowerCase() === 'superadmin' || !!authStatus.permissions?.['audit.view'];
  // «Удалённое за 3 дня» (промт КАРМАНА #169): восстановление меняет данные ⇒ право
  // `deleted.restore` (по умолчанию суперадмин, остальным — поимённо).
  // (гейт показа вкладки «Удалённое» снят 15.12.2026 — право deleted.restore держит сервер)
  // Асинхронный AI-чат (очередь + облачная рутина) не зависит от серверного
  // AI_ENABLED (флаг старого синхронного Anthropic-контура) — только chat.use.
  const canAiAgent = authStatus.loggedIn && canChat;
  const caps = viewMode
    ? {
        ...capsBase,
        canUseSync: false,
        canUseUpdates: false,
        canEditEngines: false,
        canCreateTimesheets: false,
        canEditTimesheets: false,
        canEditOperations: false,
        canCreateSupplyRequests: false,
        canEditSupplyRequests: false,
        canCreateWorkOrders: false,
        canEditWorkOrders: false,
        canSignSupplyRequests: false,
        canApproveSupplyRequests: false,
        canAcceptSupplyRequests: false,
        canFulfillSupplyRequests: false,
        canUploadFiles: false,
        canCreateParts: false,
        canEditParts: false,
        canDeleteParts: false,
        canManageUsers: false,
        canEditMasterData: false,
        canEditContracts: false,
        canViewParts: false,
        canManageEmployees: false,
        canEditEmployeePositions: false,
        canEditEmployeeSizes: false,
        canViewEmployees: false,
        canManageWorkshops: false,
        canEditWorkshopRepairTemplates: false,
        canEditWorkOrderTemplates: false,
        canViewWarehouseLocations: false,
        canManageWarehouseLocations: false,
        canCloseWorkOrders: false,
        canApproveAssemblyShortage: false,
        canRevertWorkOrders: false,
        canConfirmEngineDisassemble: false,
        canAssemblyReturn: false,
        canRevertMovements: false,
        canEditWarehouseDocs: false,
        canPostWarehouseDocs: false,
        canEditNomenclature: false,
      }
    : capsBase;
  const availableTabs: MenuTabId[] = [
    ...(authStatus.loggedIn ? (['history'] as const) : []),
    ...(authStatus.loggedIn ? (['user_screens'] as const) : []),
    ...(['contracts'] as const),
    ...(['engines'] as const),
    // Поиск по файлам оператора: те же права, что у двигателей (карточка — двигатель).
    ...(['file_search'] as const),
    // Реестр номеров РМЗ — тот же контур, что и двигатели (право `engines.view`): там
    // видно, куда делась карточка, и кто её удалил.
    ...(['engine_rmz_numbers'] as const),
    // Заезды двигателя (этап A): реестр заездов — отдельные карточки обычных/повторных/рекламаций.
    ...(['engine_visits'] as const),
    // Партии деталей по позиции договора (решение владельца 25.12.2026): количественный
    // учёт по этапам, одна карточка на позицию, а не на каждую деталь.
    ...(['part_lots'] as const),
    // Изделия (продукция) — свой раздел рядом с двигателями (заказ владельца
    // 09.12.2026). Право отдельное (`products.view`), иначе граница «изделие ≠
    // двигатель» протёкла бы обратно через права.
    ...(['product_items'] as const),
    // Производственная программа (ПП): план производства читает весь производственный
    // контур (право `production_program.view`), ведёт его — тот, кому выдано `.edit`.
    ...(['production_program'] as const),
    // Этапы работ — строки истории ремонта, право то же, что у истории.
    ...(['work_sheets'] as const),
    ...(['assembly_forecast'] as const),
    ...(['engine_brands'] as const),
    ...(['engine_brand_groups'] as const),
    ...(['counterparties'] as const),
    ...(['requests', 'tool_accounting'] as const),
    ...(['services', 'services_by_brand'] as const),
    ...(['service_price_orders'] as const),
    ...(['work_orders'] as const),
    ...(['work_order_templates'] as const),
    // Legacy справочники: меню скрыто, создание/просмотр через Склад → Номенклатура (фильтр по типу).
    // Прямой переход (deeplink, история) по-прежнему работает — компоненты остаются ниже в коде.
    // ...(caps.canViewParts ? (['parts'] as const) : []),
    // ...(caps.canViewMasterData ? (['tools'] as const) : []),
    ...(['employees'] as const),
    // Детский и организационный модули: карточки детей и журнал выдачи подарков.
    ...(['children'] as const),
    ...(['organization'] as const),
    ...(['timesheets'] as const),
    ...(['nomenclature', 'parts_dedupe', 'stock_balances', 'warehouse_locations', 'stock_documents', 'stock_receipts', 'stock_issues', 'stock_transfers', 'stock_inventory', 'repair_fund_audit', 'part_instances', 'warehouse_analytics', 'engine_assembly_bom', 'repair_norms', 'ppe_cards', 'ppe_norms', 'ppe_groups', 'ppe_collective', 'ppe_import', 'ppe_stock', 'ppe_reports', 'ppe_vacations'] as const),
    ...(['changes'] as const),
    ...(authStatus.loggedIn ? (['notes'] as const) : []),
    ...(authStatus.loggedIn ? (['drafts'] as const) : []),
    ...(authStatus.loggedIn ? (['drafts'] as const) : []),
    // Карта функций: карта программы нужна тому, кто разбирается в её устройстве
    // (владелец и разработчик), и вреда от неё нет — это описание самой программы.
    ...(authStatus.loggedIn ? (['feature_map'] as const) : []),
    ...(['reports', 'custom_reports', 'report_templates'] as const),
    ...(['print_forms', 'print_documents'] as const),
    ...(['masterdata'] as const),
    ...(['empty_cards'] as const),
    ...(['workshops', 'workshop_stats'] as const),
    ...(['warehouses_admin'] as const),
    ...(['audit'] as const),
    ...(['deleted'] as const),
    ...(['access_sections'] as const),
    // Управление пользователями (перенос экрана веб-админа в общий рендерер,
    // этап 6 нити веб-паритета): право `admin.users.manage`.
    ...(['admin_users'] as const),
    // Админ-консоль (клиенты парка, диагностика, статистика) — экраны старого
    // веб-админа, перенесённые в общий рендерер 15.12.2026. То же право:
    // `admin.users.manage`, а оно после 15.12.2026 только у супер-админа.
    ...(['admin_console'] as const),
  ];
  // ГРАНИЦА РАЗДЕЛОВ — ТЕПЕРЬ НЕ В ИНТЕРФЕЙСЕ (решение владельца 15.12.2026:
  // «интерфейс одинаковый для всех, роль — к выдаче данных»). Раздел доступен
  // любому пользователю программы, а ДАННЫЕ режет не меню, а гейт разделов в
  // main-процессе (`ipc/sectionGate.ts`): полная база на машине — намеренная
  // модель (решение владельца 02.07.2026), sync не фильтрует, а канал данных
  // закрытого раздела отдаёт отказ. Поэтому раздел открывается пустым, а не
  // выдаёт чужие строки.
  const sectionGatedTabsFull = availableTabs;
  // Операторский пресет меню — ОТДЕЛЬНАЯ НАСТРОЙКА (Настройки → «Операторский
  // пресет меню»), а не урезание по платформе. Промт КАРМАНА #142: «планшетная
  // версия — полный функционал, все модули; версия для компьютера — копия
  // планшетной». Рамки `ANDROID_TABS` больше нет: разделы режет только право и
  // членство в разделе — те же, что на компьютере.
  const operatorPresetOn = operatorMenuPreset && userRole !== 'superadmin';
  const sectionGatedTabs = operatorPresetOn
    ? sectionGatedTabsFull.filter((t) => TABLET_OPERATOR_TABS.includes(t))
    : sectionGatedTabsFull;
  const sectionGatedTabsKey = sectionGatedTabs.join('|');
  // Раздел могут срезать три фильтра, и оператор видел только следствие: раздел
  // исчезал из меню, плашка в левой полосе не появлялась, и почему — неизвестно
  // (претензия владельца 23.11.2026, промт КАРМАНА #84). Здесь считаем причину
  // по каждому разделу, чтобы сказать её словами, а не исчезнуть молча.
  const sectionGateNote = (t: MenuTabId): string | null => {
    const reason = sectionGateReason({
      allowedByRight: availableTabs.includes(t),
      allowedByMembership: sectionGatedTabsFull.includes(t),
      allowedByOperatorPreset: sectionGatedTabs.includes(t),
      membershipSource: sectionMembershipSource,
    });
    return reason ? sectionGateReasonText(reason) : null;
  };
  const userTab: Exclude<
    TabId,
    | 'engine'
    | 'request'
    | 'work_order'
    | 'tool'
    | 'tool_properties'
    | 'tool_property'
    | 'employee'
    | 'contract'
    | 'engine_brand'
    | 'product'
    | 'service'
    | 'nomenclature_item'
    | 'engine_assembly_bom_item'
    | 'stock_document'
    | 'counterparty'
    | 'report_preset'
  > = authStatus.loggedIn ? 'settings' : 'auth';
  const userLabel = authStatus.loggedIn ? authStatus.user?.username ?? 'Пользователь' : 'Вход';
  const menuLabels = MENU_LABELS;

  // Gate: без входа показываем только вкладку "Вход".
  useEffect(() => {
    if (!authStatus.loggedIn && tab !== 'auth') setTab('auth');
  }, [authStatus.loggedIn, tab, setTab]);

  useEffect(() => {
    if (authStatus.loggedIn && tab === 'auth') setTab('history');
  }, [authStatus.loggedIn, tab, setTab]);

  // Вкладки Чат и ИИваныч при старте НЕ открываются (владелец 08.12.2026): программа
  // поднимается на МЕНЮ, а к Чату и ИИванычу оператор идёт плашками слева.
  // Права при этом работают как раньше: права нет — вкладку закрываем.
  useEffect(() => {
    if (!authStatus.loggedIn || !canChat) {
      dispatchTabs({ type: 'CLOSE', id: 'chat' });
    }
  }, [authStatus.loggedIn, canChat]);

  useEffect(() => {
    if (!authStatus.loggedIn || !canAiAgent) {
      dispatchTabs({ type: 'CLOSE', id: 'ai_chat' });
    }
  }, [authStatus.loggedIn, canAiAgent]);

  function resolveChatSoundUrl(fileName: string) {
    try {
      return new URL(fileName, window.location.href).toString();
    } catch {
      return fileName;
    }
  }

  function ensureChatAudioElements() {
    if (!chatNewMessageAudioRef.current) {
      chatNewMessageAudioRef.current = new Audio(resolveChatSoundUrl(CHAT_NEW_MESSAGE_SOUND_FILE));
      chatNewMessageAudioRef.current.preload = 'auto';
    }
    if (!chatPendingAudioRef.current) {
      chatPendingAudioRef.current = new Audio(resolveChatSoundUrl(CHAT_PENDING_SOUND_FILE));
      chatPendingAudioRef.current.preload = 'auto';
    }
  }

  function stopChatPendingSoundTimer() {
    if (chatPendingSoundTimerRef.current == null) return;
    clearInterval(chatPendingSoundTimerRef.current);
    chatPendingSoundTimerRef.current = null;
  }

  function playChatAudioElement(audio: HTMLAudioElement | null, volume = 1) {
    if (!audio) return;
    try {
      audio.pause();
      audio.currentTime = 0;
      audio.volume = Math.max(0, Math.min(1, volume));
      const result = audio.play();
      if (result && typeof result.catch === 'function') {
        void result.catch(() => {
          // Ignore playback errors (eg., autoplay policy).
        });
      }
    } catch {
      // Ignore playback errors to avoid blocking UI.
    }
  }

  function playChatNewMessageSound() {
    ensureChatAudioElements();
    playChatAudioElement(chatNewMessageAudioRef.current);
  }

  /**
   * Напоминание о непрочитанных — приглушённое (владелец 08.12.2026: «надоедливая
   * мелодия брякает всё время»). Громкость прежняя, повтор — раз в 5 минут и только
   * когда чат закрыт; но главное теперь — счётчик умеет стать нулём, поэтому напоминание
   * гаснет вместе с колокольчиком.
   */
  function playChatPendingSound() {
    ensureChatAudioElements();
    playChatAudioElement(chatPendingAudioRef.current, 0.3);
  }

  useEffect(() => {
    ensureChatAudioElements();
    return () => {
      stopChatPendingSoundTimer();
      chatNewMessageAudioRef.current?.pause();
      chatPendingAudioRef.current?.pause();
      chatNewMessageAudioRef.current = null;
      chatPendingAudioRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only audio element setup/teardown; ensureChatAudioElements is recreated every render, and re-running would pause and rebuild the audio elements on each render
  }, []);

  // Обновление: главное окно слушает состояние (одна полоса прогресса).
  // Подписка — на весь сеанс: скачивание идёт в фоне и не спрашивает, открыт ли нужный экран.
  useEffect(() => {
    let alive = true;
    const off = window.matrica.update?.onState?.((state) => {
      if (!alive) return;
      setUpdateState(state as unknown as UpdateStateView);
    });
    void (async () => {
      try {
        const r = await window.matrica.update.status();
        if (alive && r?.ok) setUpdateState(r.status as unknown as UpdateStateView);
      } catch {
        /* состояние обновления — справочное, его отсутствие ничего не ломает */
      }
    })();
    return () => {
      alive = false;
      off?.();
    };
  }, []);

  // Poll unread count (for the "Открыть чат" counter).
  useEffect(() => {
    if (!authStatus.loggedIn || !canChat || viewMode) return;
    let alive = true;
    const tick = async () => {
      try {
        const r = await window.matrica.chat.unreadCount();
        if (!alive) return;
        if ((r as any)?.ok) setChatUnreadTotal(Number((r as any).total ?? 0));
      } catch {
        // ignore
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [authStatus.loggedIn, canChat, viewMode]);

  /**
   * Правило звука чата (одно на весь чат — промт КАРМАНА #1015):
   *
   *  1) ЗВУК НОВОГО СООБЩЕНИЯ — один раз, когда число непрочитанных ВЫРОСЛО.
   *     Рост счётчика = пришло новое сообщение.
   *  2) НАПОМИНАНИЕ (повтор) — не чаще одного раза в 5 минут, и только пока
   *     непрочитанные есть. Повтор НЕ играет, когда вкладка «Верстак» открыта:
   *     оператор и так видит непрочитанное, напоминать ему — шум.
   *
   *  Раньше повтор шёл каждые 60 секунд, пока счётчик больше нуля: при врущем
   *  счётчике (все сообщения прочитаны, а счётчик висел) это превращалось в
   *  непрерывный шум — «на всех клиентах играет музыка» (владелец, 03.12.2026).
   */
  const CHAT_PENDING_SOUND_INTERVAL_MS = 5 * 60 * 1000;

  useEffect(() => {
    // Вкладка «Верстак» = чат (id 'chat' сохранён намеренно — см. SINGLETON_TAB_LABELS).
    chatTabOpenRef.current = tabsState.activeId === 'chat';
  }, [tabsState.activeId]);

  useEffect(() => {
    if (!authStatus.loggedIn || !canChat || viewMode) {
      stopChatPendingSoundTimer();
      chatUnreadTotalRef.current = chatUnreadTotal;
      return;
    }

    const previousUnread = chatUnreadTotalRef.current;

    if (chatUnreadTotal > 0) {
      // Новое сообщение — звук один раз.
      if (chatUnreadTotal > previousUnread) {
        // Если чат открыт, сообщение и так перед глазами — сигнал не нужен
        // (владелец 08.12.2026: лишнего шума в чате быть не должно).
        if (!chatTabOpenRef.current) playChatNewMessageSound();
      }

      // Напоминание: раз в 5 минут, пока непрочитанные есть и чат не открыт.
      if (chatPendingSoundTimerRef.current == null) {
        chatPendingSoundTimerRef.current = window.setInterval(() => {
          if (!authStatus.loggedIn || !canChat || viewMode) return;
          if (chatUnreadTotalRef.current <= 0) return;
          if (chatTabOpenRef.current) return;
          playChatPendingSound();
        }, CHAT_PENDING_SOUND_INTERVAL_MS);
      }
    } else {
      // Прочитанно всё — тишина: ни напоминания, ни таймера.
      stopChatPendingSoundTimer();
    }

    chatUnreadTotalRef.current = chatUnreadTotal;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on unread-count transitions; the playChat* helpers are render-scoped functions recreated every render, adding them would force a useCallback cascade without changing behavior
  }, [authStatus.loggedIn, canChat, viewMode, chatUnreadTotal]);

  // Poll burning notes count for tab indicator.
  // Gate: если вкладка скрылась по permissions/настройкам — переключаем на первую доступную.
  useEffect(() => {
    if (
      tab === 'engine' ||
      tab === 'work_sheet' ||
      tab === 'engine_brand' ||
      tab === 'engine_brand_group' ||
      tab === 'request' ||
      tab === 'work_order' ||
      tab === 'tool' ||
      tab === 'tool_properties' ||
      tab === 'tool_property' ||
      tab === 'employee' ||
      tab === 'timesheet' ||
      tab === 'contract' ||
      tab === 'counterparty' ||
      tab === 'product' ||
      tab === 'service' ||
      tab === 'nomenclature_item' ||
      tab === 'engine_assembly_bom_item' ||
      tab === 'stock_document' ||
      tab === 'report_preset' ||
      tab === 'user_screen'
    )
      return;
    // Гейт только по правам (sectionGatedTabs): скрытие кнопки в МЕНЮ (tabsLayout/buttonLayout)
    // не повод выкидывать из уже открытого раздела. 'history' — нейтральный «дом» МЕНЮ.
    if (sectionGatedTabs.includes(tab as MenuTabId) || tab === userTab || tab === 'history' || tab === 'auth') return;
    setTab(sectionGatedTabs[0] ?? 'auth');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally keyed on the sectionGatedTabsKey string signature because the sectionGatedTabs array identity is not stable across renders; setTab is stable and re-running on it would add no new information
  }, [tab, sectionGatedTabsKey, userTab]);

  async function persistShellPrefs(next: UiShellPrefs) {
    // Санитайзим тем же правилом, что и main на записи (ui:prefs:set): иначе состояние
    // рендерера расходится с БД молча — например, 4-я открытая карточка обрезается
    // только на стороне БД, а процент разделителя клампится к 15..85.
    const safe = sanitizeUiShellPrefs(next);
    setShellPrefs(safe);
    const userId = authStatus.user?.id;
    if (!userId) return;
    await window.matrica.settings.uiSet({ userId, shellPrefs: safe }).catch(() => {});
  }

  /** Правки раскладки пишем только в СВОЙ загруженный блоб: иначе клик в окне между
   *  логином и ответом ui:prefs:get затирал бы prefs дефолтами, а при смене аккаунта —
   *  писал бы раскладку прежнего пользователя в prefs нового. */
  function canWriteShellPrefs(): boolean {
    const userId = String(authStatus.user?.id ?? '').trim();
    return !!shellPrefs && !!userId && shellPrefsLoadedForRef.current === userId;
  }

  /** Штамп последней ЛОКАЛЬНОЙ правки shell-настроек — LWW-граница для roaming:
   *  серверная копия применяется, только если её штамп свежее (см. overlay-эффект). */
  function markShellPrefsLocalEdit() {
    const userId = String(authStatus.user?.id ?? '').trim();
    if (!userId) return;
    try {
      window.localStorage.setItem(`matrica:shellPrefsLocalEditAt:${userId}`, String(Date.now()));
    } catch {
      /* ignore */
    }
  }

  function updateV2Prefs(nextV2: V2Prefs) {
    if (!canWriteShellPrefs() || !shellPrefs) return;
    markShellPrefsLocalEdit();
    void persistShellPrefs({ ...shellPrefs, v2: nextV2 });
  }

  function updateV3Pcts(patch: Partial<Pick<V3Prefs, 'comparePct'>>) {
    if (!canWriteShellPrefs() || !shellPrefs) return;
    markShellPrefsLocalEdit();
    void persistShellPrefs({ ...shellPrefs, v3: { ...shellPrefs.v3, ...patch } });
  }

  // Общий обработчик кнопок меню (v1 Tabs и v2 ButtonPanel): auth-гейт, спец-ярлык
  // «Прогноз сборки» (открывает пресет отчёта), проверка видимости.
  function handleMenuTab(t: MenuTabId) {
    const isUserTab = t === userTab;
    if (!authStatus.loggedIn && t !== 'auth') {
      setTab('auth');
      return;
    }
    // Гейт по правам (sectionGatedTabs); скрытия кнопок МЕНЮ живут в buttonLayout.hidden —
    // второй, независимый список скрытий (tabsLayout) здесь больше не участвует: из-за него
    // видимая кнопка молча «не работала».
    if (!sectionGatedTabs.includes(t) && !isUserTab) {
      // Раздел срезан гейтом — говорим почему, а не делаем вид, что клик не сработал
      // (промт КАРМАНА #84: раздел не должен исчезать молча).
      const note = sectionGateNote(t);
      if (note) notifyOperator(`«${menuLabels[t] ?? t}» не открывается: ${note}.`);
      return;
    }
    if (t === 'assembly_forecast') {
      openReportPreset('assembly_forecast_7d');
      return;
    }
    openSectionTab(t);
  }

  // «Быстрый запуск» (pinnedShortcuts) больше никем не правится: звезда, «Мой круг» и
  // каталог отчётов перешли на ярлыки Верстака (этап B). Список читается ради
  // одноразового переезда и продолжает роумиться как есть, чтобы старый клиент на
  // другой машине не потерял свои пины до обновления.

  // ── Галстук «На Верстак» (этап B): ярлыки Верстака — единая модель закладок ──

  /** Ссылка ярлыка для вкладки — та же форма, что у «Быстрого запуска» и currentAppLink. */
  function desktopLinkForOpenTab(openTab: OpenTab): ChatDeepLinkPayload | null {
    if (openTab.kind === 'list' && openTab.tabId) {
      return { kind: 'app_link', tab: openTab.tabId as ChatDeepLinkPayload['tab'], breadcrumbs: [openTab.label] };
    }
    if (openTab.kind !== 'card' || !openTab.cardKind || !openTab.entityId) return null;
    if (openTab.cardKind === 'report_preset') {
      return { kind: 'app_link', tab: 'report_preset', reportPresetId: openTab.entityId, breadcrumbs: [openTab.label] };
    }
    return {
      kind: 'app_link',
      tab: openTab.cardKind as ChatDeepLinkPayload['tab'],
      cardKind: openTab.cardKind,
      entityId: openTab.entityId,
      breadcrumbs: [openTab.label],
    };
  }

  function desktopIconForTab(tabId: string): string {
    const parent = CARD_PARENT_TAB[tabId as TabId] ?? tabId;
    return TAB_VISUALS[parent as MenuTabId]?.icon ?? (parent === 'reports' ? '📊' : '🔗');
  }

  function isLinkOnDesktop(link: unknown): boolean {
    const key = desktopShortcutLinkKey(link);
    return key != null && desktopUi.shortcuts.some((s) => s.deletedAt == null && desktopShortcutLinkKey(s.link) === key);
  }

  function isOpenTabOnDesktop(openTab: OpenTab): boolean {
    return isLinkOnDesktop(desktopLinkForOpenTab(openTab));
  }

  /**
   * Единственный вход для сообщений оператору — и он рендерится (см. `shell/shellNotice.ts`).
   * В useCallback, потому что зависимостей у него нет вовсе (сеттер состояния и ref), а от его
   * идентичности зависит refreshEngines — а от той уже подписка на импульсы живых данных.
   */
  const notifyOperator = useCallback((text: string, tone: ShellNoticeTone = 'info') => {
    setShellNotice({ text, tone });
    if (shellNoticeTimerRef.current != null) window.clearTimeout(shellNoticeTimerRef.current);
    shellNoticeTimerRef.current = window.setTimeout(() => setShellNotice(null), SHELL_NOTICE_MS[tone]);
  }, []);

  /**
   * Обновление скачано — говорим ОДИН раз и тихо (владелец 08.11.2026: «перезагружать программу
   * только тогда, когда это действительно требуется, а тогда показать сверху: вышло обновление,
   * нажмите ‹Перезапуск›»).
   *
   * Раньше здесь была модалка «Установить сейчас / Позже» — она выскакивала посреди работы и
   * пугала: будто программа сама перезагрузится. Теперь её нет: оператору говорит тихая плашка,
   * а кнопка «Перезапуск» в шапке ставит обновление (см. restartApp). Ничего не теряется:
   * установщик уже записан отложенным и применится при следующем запуске.
   */
  useEffect(() => {
    if (updateState?.state !== 'downloaded') return;
    const version = String(updateState.version ?? '').trim();
    if (!version) return;
    const label = formatAppVersionLabel(version);
    const note = RELEASE_WELCOME_HISTORY.find((r) => r.releaseLabel === version);
    // Первая новинка релиза — коротко, без markdown-звёздочек: плашка показывает чистый текст.
    const first = String(note?.highlights?.[0] ?? '').replace(/\*\*/g, '').trim();
    const text = `${formatUpdateReadyNotice({ versionLabel: label })}${first ? ` ${first}` : ''}`;
    notifyOperator(text, 'reminder');
    // Плашка гаснет, а обновление может ждать сутки — и оператор о нём не знает
    // (владелец 21.11.2026: «у меня стоит 136 версия и не обновляется на следущие»:
    // обновление было готово, но подсказка показалась один раз и пропала).
    // Поэтому напоминаем каждые полчаса, пока обновление не поставили.
    const timer = window.setInterval(() => notifyOperator(text, 'reminder'), UPDATE_REMINDER_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [updateState?.state, updateState?.version, notifyOperator]);

  // Напоминания по заметкам. Сторож живёт на уровне приложения, а не на странице
  // «Заметки»: страница смонтирована только если её открывали, а напоминание
  // должно приходить в любой вкладке.
  useNoteReminderWatcher({
    meUserId: authStatus.user?.id ?? '',
    enabled: Boolean(authStatus.loggedIn) && !viewMode,
    notify: notifyOperator,
  });

  // Часы компьютера против часов сервера (владелец 21.10.2026). Расхождение больше
  // двух минут — плашка в шапке, НЕ модалка: работать можно и нужно, но подписи
  // документов и «свежесть» записей от расхождения страдают.
  const [clockSkew, setClockSkew] = useState<{ problem: boolean; text: string; rttMs: number | null } | null>(null);
  const refreshClockSkew = useCallback(async () => {
    const r = await window.matrica.system.clockStatus().catch(() => null);
    if (!r?.ok) return;
    const problem = r.skewMs != null && Math.abs(r.skewMs) > CLOCK_SKEW_THRESHOLD_MS;
    setClockSkew({ problem, text: formatClockSkew(r.skewMs), rttMs: r.rttMs ?? null });
  }, []);
  useEffect(() => {
    void refreshClockSkew();
    const t = window.setInterval(() => void refreshClockSkew(), 30 * 60 * 1000);
    return () => window.clearInterval(t);
  }, [refreshClockSkew]);
  const syncClockNow = useCallback(async () => {
    const r = await window.matrica.system.clockSync().catch(() => null);
    if (!r?.ok) {
      notifyOperator(r?.error ?? 'не удалось синхронизировать время', 'error');
      return;
    }
    await refreshClockSkew();
    notifyOperator('Время синхронизировано', 'info');
  }, [notifyOperator, refreshClockSkew]);
  const openClockSettings = useCallback(async () => {
    const r = await window.matrica.system.openDateTimeSettings().catch(() => null);
    if (!r?.ok) notifyOperator(r?.error ?? 'не удалось открыть настройки времени', 'error');
  }, [notifyOperator]);
  // Перезапуск программы: штатное гашение (движок, синк, трей) и подъём заново.
  // Если обновление уже скачано — сначала ставим его: «нажмите ‹Перезапуск›» должно дать новую
  // версию, а не просто перезапустить ту же самую (владелец 08.11.2026).
  const restartApp = useCallback(async () => {
    if (updateState?.state === 'downloaded') {
      notifyOperator('Ставлю скачанное обновление и перезапускаю программу…', 'info');
      const applied = await window.matrica.update.installNow().catch(() => null);
      if (applied?.ok) return;
      notifyOperator('Не удалось поставить обновление — перезапускаю как есть.', 'error');
    }
    const r = await window.matrica.system.restart().catch(() => null);
    if (!r?.ok) {
      notifyOperator(r?.error ?? 'не удалось перезапустить программу', 'error');
      return;
    }
    notifyOperator('Перезапускаю программу…', 'info');
  }, [notifyOperator, updateState?.state]);

  /** Сообщение называет то, что произошло: упор в лимит — не «добавлено». */
  function announceDesktopOutcome(outcome: DesktopToggleOutcome | DesktopPutOutcome, label: string) {
    if (outcome === 'limit') {
      notifyOperator('На Верстаке уже 200 ярлыков — освободите место, корзина не в счёт.', 'error');
      return;
    }
    notifyOperator(
      outcome === 'added'
        ? `Ярлык «${label}» добавлен на Верстак.`
        : outcome === 'removed'
          ? `Ярлык «${label}» убран с Верстака (лежит в корзине).`
          : `Ярлык «${label}» уже на Верстаке.`,
    );
  }

  /**
   * «Положить на верстак» из любого места программы (промт КАРМАНА #158).
   *
   * Файлы приходят УЖЕ загруженными на сервер: ярлык Верстака ссылается на серверный
   * файл, а у локального снимка с диска оператора серверного id нет. Запрос приходит
   * по шине (`DesktopAddFilesBus`) — состоянием Верстака владеет оболочка, а действие
   * живёт на странице «Поиск по файлам».
   */
  useDesktopPutFilesRequest((files) => {
    if (!files || files.length === 0) return;
    const put = desktopPutFiles(desktopUiRef.current, files, Date.now());
    setDesktopUi(put.desktop);
    if (put.added > 0) notifyOperator(`На Верстак легло файлов: ${put.added}.`);
    if (put.exists > 0) notifyOperator(`Уже лежали на Верстаке: ${put.exists}.`);
    if (put.limit) notifyOperator('На Верстаке уже 200 ярлыков — освободите место, корзина не в счёт.', 'error');
  });

  /** Ярлык открыли — плюс один в локальный счёт; наверх он уедет свёрткой по таймеру. */
  function bumpDesktopUsage(shortcutId: string) {
    desktopUsagePendingRef.current = desktopUsageBump(desktopUsagePendingRef.current, shortcutId, Date.now());
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId) return;
    try {
      window.localStorage.setItem(desktopUsagePendingStorageKey(userId), JSON.stringify(desktopUsagePendingRef.current));
    } catch {
      // ignore localStorage issues
    }
  }

  /**
   * Новый ярлык стартует с шага 0, а не со дна распределения: одно синтетическое открытие
   * при создании. Ярлык ищется по ключу ссылки — тумблер мог вернуть из корзины СВОЙ
   * прежний ярлык, и сгенерированный только что id к нему отношения не имеет.
   */
  function seedDesktopUsage(next: UserUiProfileDesktop, link: unknown) {
    const key = desktopShortcutLinkKey(link);
    if (key == null) return;
    const s = next.shortcuts.find((x) => x.deletedAt == null && desktopShortcutLinkKey(x.link) === key);
    if (s) bumpDesktopUsage(s.id);
  }

  function toggleOpenTabDesktop(openTab: OpenTab) {
    const link = desktopLinkForOpenTab(openTab);
    if (!link) return;
    const r = desktopToggleShortcut(
      desktopUiRef.current,
      { id: crypto.randomUUID(), label: openTab.label, icon: desktopIconForTab(String(link.tab)), link },
      Date.now(),
    );
    setDesktopUi(r.desktop);
    if (r.outcome === 'added') seedDesktopUsage(r.desktop, link);
    announceDesktopOutcome(r.outcome, openTab.label);
  }

  /**
   * Звёздочка раздела (B8): одна звезда — три поверхности. Включение кладёт раздел
   * в избранное (рельса + звёзды), в «Закреплённые» наверху МЕНЮ и ярлыком на Верстак;
   * выключение снимает со всех трёх. Верстак догоняет после подтверждения моста
   * (оптимистичный ярлык при откате записи избранного остался бы сиротой).
   */
  function toggleSectionFavorite(id: MenuTabId) {
    const userId = authStatus.loggedIn ? String(authStatus.user?.id ?? '').trim() : '';
    if (!userId) return;
    // Пока профиль не прочитан, список в руках пустой — запись по нему стёрла бы
    // выбор оператора (и сняла бы дефолтные разделы, которых он не видел).
    if (!sectionFavoritesLoaded) return;
    const prev = sectionFavorites;
    const next = toggleSectionFavoriteId(prev, id);
    const willBeFav = next.includes(id);
    // Ярлык звезды — той же формы, что клался закрепом (assembly_forecast ведёт
    // в пресет прогноза, а не во вкладку): снятие обязано найти тот же ключ.
    const starLink: ChatDeepLinkPayload =
      id === 'assembly_forecast'
        ? { kind: 'app_link', tab: 'report_preset', reportPresetId: 'assembly_forecast_7d', breadcrumbs: [menuLabels[id] ?? id] }
        : { kind: 'app_link', tab: id as ChatDeepLinkPayload['tab'], breadcrumbs: [menuLabels[id] ?? id] };
    setSectionFavorites(next);
    void window.matrica.sections
      .favoritesSet({ userId, ids: next })
      .then((r) => {
        if (!r?.ok) {
          setSectionFavorites(prev);
          return;
        }
        setSectionFavorites(sanitizeSectionFavoriteIds(r.ids));
        if (willBeFav) {
          const put = desktopPutShortcut(
            desktopUiRef.current,
            { id: crypto.randomUUID(), label: menuLabels[id] ?? id, icon: desktopIconForTab(id), link: starLink },
            Date.now(),
          );
          setDesktopUi(put.desktop);
          if (put.outcome === 'added') seedDesktopUsage(put.desktop, starLink);
          announceDesktopOutcome(put.outcome, menuLabels[id] ?? id);
        } else {
          removeLinkFromDesktop(starLink);
        }
      })
      .catch(() => setSectionFavorites(prev));
  }

  function addReportPresetToDesktop(presetId: string, title: string) {
    const link: ChatDeepLinkPayload = { kind: 'app_link', tab: 'report_preset', reportPresetId: presetId, breadcrumbs: [title] };
    const r = desktopPutShortcut(desktopUiRef.current, { id: crypto.randomUUID(), label: title, icon: '📊', link }, Date.now());
    setDesktopUi(r.desktop);
    if (r.outcome === 'added') seedDesktopUsage(r.desktop, link);
    announceDesktopOutcome(r.outcome, title);
  }

  /** Звезда пресета (B8) = избранное + ярлык. Зовётся страницей после успешной записи. */
  function syncReportPresetDesktop(presetId: string, title: string, favorite: boolean) {
    if (favorite) addReportPresetToDesktop(presetId, title);
    else removeLinkFromDesktop({ kind: 'app_link', tab: 'report_preset', reportPresetId: presetId });
  }

  /** Звезда шаблона «Моих отчётов» (B8) = избранное + ярлык. Зовётся страницей после успешной записи. */
  function syncCustomReportDesktop(templateId: string, title: string, favorite: boolean) {
    if (favorite) {
      const link: ChatDeepLinkPayload = { kind: 'app_link', tab: 'custom_reports', customReportTemplateId: templateId, breadcrumbs: [title] };
      const r = desktopPutShortcut(desktopUiRef.current, { id: crypto.randomUUID(), label: title, icon: '📝', link }, Date.now());
      setDesktopUi(r.desktop);
      if (r.outcome === 'added') seedDesktopUsage(r.desktop, link);
      announceDesktopOutcome(r.outcome, title);
    } else {
      removeLinkFromDesktop({ kind: 'app_link', tab: 'custom_reports', customReportTemplateId: templateId });
    }
  }

  function removeLinkFromDesktop(link: unknown) {
    const key = desktopShortcutLinkKey(link);
    const current = desktopUiRef.current;
    const live = key ? current.shortcuts.find((s) => s.deletedAt == null && desktopShortcutLinkKey(s.link) === key) : null;
    if (!live) return;
    setDesktopUi(desktopMoveToTrash(current, live.id, Date.now()));
    announceDesktopOutcome('removed', live.label);
  }

  const liveDesktopShortcuts = useMemo(() => desktopUi.shortcuts.filter((s) => s.deletedAt == null), [desktopUi]);
  // Файловые ярлыки раздаются карточкам контекстом: панель вложений забирает их сама.
  const desktopFiles = useMemo(() => desktopLiveFileShortcuts(desktopUi), [desktopUi]);

  // Шаг размера считается по СВЁРНУТОМУ счёту, а не по свежим кликам: иначе плитка меняла
  // бы размер прямо под курсором оператора. Распределение строится по ярлыкам Верстака —
  // содержимое папок в нём не участвует и рисуется дефолтным шагом.
  const desktopTileSteps = useMemo(
    () =>
      desktopUsageSteps(
        desktopUsage,
        liveDesktopShortcuts.filter((s) => s.folderId == null).map((s) => s.id),
        Date.now(),
      ),
    [desktopUsage, liveDesktopShortcuts],
  );

  async function _persistChatSide(next: 'left' | 'right') {
    setUiPrefs((prev) => ({ ...prev, chatSide: next }));
    const userId = authStatus.user?.id;
    if (!userId) return;
    await window.matrica.settings.uiSet({ userId, chatSide: next }).catch(() => {});
  }

  // Тема — глобальная (SettingsKey.UiTheme в локальной sysDb), userId не нужен.
  // Оптимистично обновляем стейт (тема применяется сразу через resolvedTheme-эффект), затем пишем.
  async function persistTheme(next: 'auto' | 'light' | 'dark' | 'warm') {
    setUiPrefs((prev) => ({ ...prev, theme: next }));
    await window.matrica.settings.uiSet({ theme: next }).catch(() => {});
  }

  async function persistDecor(next: 'strict' | 'fancy') {
    setUiPrefs((prev) => ({ ...prev, decor: next }));
    await window.matrica.settings.uiSet({ decor: next }).catch(() => {});
  }

  async function persistPalette(next: UiPaletteId) {
    setUiPrefs((prev) => ({ ...prev, palette: next }));
    await window.matrica.settings.uiSet({ palette: next }).catch(() => {});
  }

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const s = await window.matrica.sync.status();
        if (!alive) return;
        setSyncStatus(s);
      } catch {
        // ignore
      }
    };
    void poll();
    // Индикатор синка — визуальный; сам синк идёт в main-процессе и от этого полла не зависит.
    const stop = pollWhenVisible(() => void poll(), 30_000);
    return () => {
      alive = false;
      stop();
    };
  }, []);

  // Плашка «требуется обновление»: состояние читается из локальной базы, поэтому
  // переживает перезапуск; порог клиент не вычисляет — показывает серверный сигнал.
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const r = await window.matrica.sync.upgradeRequired();
        if (!alive) return;
        setUpgradeRequired(r?.required ?? null);
      } catch {
        // ignore
      }
    };
    void poll();
    const stop = pollWhenVisible(() => void poll(), 30_000);
    return () => {
      alive = false;
      stop();
    };
  }, []);

  /** Кнопка плашки: поставить уже скачанное обновление, а если его нет — запросить проверку. */
  async function installUpgradeNow() {
    try {
      const applied = await window.matrica.update.installNow();
      if (applied?.ok) return;
      const checked = await window.matrica.update.check().catch(() => null);
      if (checked && (checked as { ok?: boolean }).ok) {
        notifyOperator('Обновление запрошено: программа скачает его и предложит установку.');
        return;
      }
      notifyOperator('Не удалось запустить обновление — обратитесь к администратору.', 'error');
    } catch {
      notifyOperator('Не удалось запустить обновление — обратитесь к администратору.', 'error');
    }
  }

  // Стабильна по идентичности: sameEngineList/engineRowSignature вынесены в модуль,
  // notifyOperator — в useCallback без зависимостей. Раньше функция пересоздавалась на
  // каждый рендер App и заставляла useLiveDataRefresh переподписываться на импульсы.
  const refreshEngines = useCallback(
    async (reason: EnginesRefreshReason = 'manual') => {
      // Замер: сколько раз и по чьей просьбе перечитывается список — это самый дорогой
      // вызов рендерера (полный скан EAV по всем двигателям в engineService.listEngines).
      perfTrace.count(`engines.refresh:${reason}`);
      try {
        const list = await window.matrica.engines.list();
        setEngines((prev) => (sameEngineList(prev, list) ? prev : list));
      } catch (e) {
        const message = String(e ?? '');
        if (message.includes('permission denied')) {
          setEngines([]);
          notifyOperator('Недостаточно прав для просмотра двигателей.', 'error');
          return;
        }
        notifyOperator(`Ошибка загрузки двигателей: ${message}`, 'error');
      }
    },
    [notifyOperator],
  );

  // Синк на 'done' и импульс живых данных приходят почти одновременно и оба просят
  // перечитать список — коалесер сводит их к одному обращению к базе.
  const requestEnginesRefresh = useMemo(
    () =>
      coalesceCalls<EnginesRefreshReason>((reason) => void refreshEngines(reason), {
        windowMs: ENGINES_REFRESH_WINDOW_MS,
      }),
    [refreshEngines],
  );

  async function openEngine(id: string, opts?: { initialTab?: EngineCardTab }) {
    v2OpenCardGuarded('engine', id, () => {
      void openEngineNow(id, opts);
    });
  }

  async function openEngineNow(id: string, opts?: { initialTab?: EngineCardTab }) {
    setEngineInitialTab(opts?.initialTab ?? 'main');
    // Смена двигателя: сбросить details ДО переключения, иначе карточка нового id
    // монтируется (key-ремоунт) с чужими stale-атрибутами и «снимок создания»
    // (isNewEngine) фиксируется по чужому номеру — трёхвариантный выбор пути при
    // дубле не предлагается на свежесозданной карточке.
    setEngineDetails((prev) => (prev && prev.id !== id ? null : prev));
    setSelectedEngineId(id);
    setTab('engine');
    setEngineOpenError('');
    setEngineLoading(true);
    try {
      const d = await window.matrica.engines.get(id);
      setEngineDetails((prev) => (sameEngineDetails(prev, d) ? prev : d));
    } catch (e) {
      setEngineDetails(null);
      setEngineOpenError(`Ошибка загрузки двигателя: ${String(e)}`);
    } finally {
      setEngineLoading(false);
    }
  }

  async function openRequest(id: string, opts?: { initialPayload?: SupplyRequestPayload }) {
    v2OpenCardGuarded('request', id, () => {
      setNewRequestSeed(opts?.initialPayload ? { id, payload: opts.initialPayload } : null);
      setSelectedRequestId(id);
      setTab('request');
    });
  }

  async function openWorkOrder(id: string, opts?: { initialPayload?: WorkOrderPayload }) {
    v2OpenCardGuarded('work_order', id, () => {
      setNewWorkOrderSeed(opts?.initialPayload ? { id, payload: opts.initialPayload } : null);
      setSelectedWorkOrderId(id);
      setTab('work_order');
    });
  }

  async function openEngineBrand(id: string) {
    v2OpenCardGuarded('engine_brand', id, () => {
      setSelectedEngineBrandId(id);
      setTab('engine_brand');
    });
  }

  async function openEngineBrandGroup(id: string) {
    v2OpenCardGuarded('engine_brand_group', id, () => {
      setSelectedEngineBrandGroupId(id);
      setTab('engine_brand_group');
    });
  }

  /**
   * Карточка изделия (продукции) — заказ владельца 09.12.2026.
   *
   * Отдельная вкладка рядом с карточкой двигателя: изделие не двигатель, и
   * карточка у него своя (свои этапы, своя принадлежность).
   */
  async function openProductItem(id: string) {
    const productId = String(id ?? '').trim();
    if (!productId) return;
    setSelectedProductItemId(productId);
    setTab('product_item');
  }

  /**
   * Карточка этапа работ. `isNew` — заводим новый: id уже сгенерирован списком, но записи
   * ещё нет, и она появится только по «Сохранить» (пустых этапов работ в истории не остаётся).
   */
  async function openWorkSheet(id: string, opts?: { isNew?: boolean; typeCode?: string | null; title?: string }) {
    if (opts?.title) workSheetTitleRef.current.set(id, opts.title);
    v2OpenCardGuarded('work_sheet', id, () => {
      setSelectedWorkSheetId(id);
      setWorkSheetIsNew(opts?.isNew === true);
      setWorkSheetInitialType(opts?.typeCode ?? null);
      setTab('work_sheet');
    });
  }

  async function openContract(id: string) {
    v2OpenCardGuarded('contract', id, () => {
      setSelectedContractId(id);
      setTab('contract');
    });
  }

  // Stage E.2: parts are edited in the nomenclature card now (directory_parts.id ==
  // nomenclature id), the standalone 'part' tab is gone. Kept as a redirect because the
  // contract / work-order / supply-request / engine-brand cards still link "деталь" by id.
  async function openPart(id: string, opts?: { from?: TabId }) {
    return openNomenclature(id, { from: opts?.from ?? 'parts' });
  }

  async function openTool(id: string) {
    v2OpenCardGuarded('tool', id, () => {
      setSelectedToolId(id);
      setTab('tool');
    });
  }

  async function openToolProperty(id: string) {
    v2OpenCardGuarded('tool_property', id, () => {
      setSelectedToolPropertyId(id);
      setTab('tool_property');
    });
  }

  async function openEmployee(id: string) {
    v2OpenCardGuarded('employee', id, () => {
      setSelectedEmployeeId(id);
      setTab('employee');
    });
  }

  /** Карточка СИЗ открывается вкладкой: клик по строке списка карточек (владелец 20.10.2026). */
  async function openPpeCardEmployee(id: string) {
    v2OpenCardGuarded('ppe_card', id, () => {
      setSelectedPpeCardEmployeeId(id);
      setTab('ppe_card');
    });
  }

  async function openProduct(id: string) {
    v2OpenCardGuarded('product', id, () => {
      setSelectedProductId(id);
      setTab('product');
    });
  }

  async function openService(id: string, opts?: { from?: TabId }) {
    v2OpenCardGuarded('service', id, () => {
      setSelectedServiceId(id);
      setServiceOriginTab(opts?.from ?? null);
      setTab('service');
    });
  }

  async function openNomenclature(id: string, opts?: { from?: TabId }) {
    v2OpenCardGuarded('nomenclature_item', id, () => {
      setSelectedNomenclatureId(id);
      setNomenclatureOriginTab(opts?.from ?? null);
      setTab('nomenclature_item');
    });
  }

  function openUserScreen(id: string) {
    v2OpenCardGuarded('user_screen', id, () => {
      setSelectedUserScreenId(id);
      setUserScreenEditMode(false);
      setTab('user_screen');
    });
  }

  function editUserScreen(id: string | null) {
    v2OpenCardGuarded('user_screen', id ?? 'new', () => {
      setSelectedUserScreenId(id ?? 'new');
      setUserScreenEditMode(true);
      setTab('user_screen');
    });
  }

  async function openEngineAssemblyBom(id: string) {
    v2OpenCardGuarded('engine_assembly_bom_item', id, () => {
      setSelectedEngineAssemblyBomId(id);
      setTab('engine_assembly_bom_item');
    });
  }

  async function openStockDocument(id: string, parentTab: StockDocumentParentTab = 'stock_documents') {
    v2OpenCardGuarded('stock_document', id, () => {
      setStockDocumentParentTab(parentTab);
      setSelectedStockDocumentId(id);
      setTab('stock_document');
    });
  }

  async function openCounterparty(id: string) {
    v2OpenCardGuarded('counterparty', id, () => {
      setSelectedCounterpartyId(id);
      setTab('counterparty');
    });
  }

  // Phase 3b: after login, surface any unsaved recovery drafts (crash / forced close /
  // "оставить черновик") once per operator session. Restore navigates to the card, which
  // revives the snapshot on load; discard soft-deletes the draft (synced).
  useEffect(() => {    if (!authStatus.loggedIn) return;
    const userId = String(authStatus.user?.id ?? '').trim();
    if (!userId || recoveryCheckedUserRef.current === userId) return;
    recoveryCheckedUserRef.current = userId;
    void (async () => {
      try {
        const r = await window.matrica.drafts.list();
        if (r.ok) {
          // Only auto-surface recovery snapshots (crash / forced close). Explicit drafts
          // («Сохранить как черновик», Phase 3c) are intentional — found in the «Черновики»
          // section, not popped on every login.
          const recovery = r.drafts.filter((d) => d.kind === 'recovery');
          if (recovery.length > 0) {
            setRecoveryDrafts(
              recovery.map((d) => ({ id: d.id, cardType: d.cardType, cardId: d.cardId, title: d.title, updatedAt: d.updatedAt })),
            );
          }
        }
      } catch {
        // best-effort — recovery never blocks startup
      }
    })();
  }, [authStatus.loggedIn, authStatus.user?.id]);

  function restoreDraft(d: { cardType: string; cardId: string }) {
    setRecoveryDrafts(null);
    if (d.cardType === 'work_order') void openWorkOrder(d.cardId);
    else if (d.cardType === 'supply_request') void openRequest(d.cardId);
    else if (d.cardType === 'product') openProduct(d.cardId);
    else if (d.cardType === 'service') openService(d.cardId);
    else if (d.cardType === 'counterparty') void openCounterparty(d.cardId);
    else if (d.cardType === 'engine_brand') void openEngineBrand(d.cardId);
    else if (d.cardType === 'contract') void openContract(d.cardId);
    else if (d.cardType === 'engine') void openEngine(d.cardId);
    else if (d.cardType === 'employee') void openEmployee(d.cardId);
  }

  /** Типы карточек, чьи details-страницы умеют открываться из черновика (3d). */
  const DRAFT_OPENABLE_CARD_TYPES = ['work_order', 'supply_request', 'product', 'service', 'counterparty', 'engine_brand', 'contract', 'engine', 'employee'];

  // Черновики: счётчик на вкладке (владелец 21.10.2026). Пока черновики есть,
  // вкладка «Черновики» стоит рядом с Ииванычем, горит красным и не закрывается.
  const [draftsCount, setDraftsCount] = useState(0);
  const refreshDraftsCount = useCallback(async () => {
    try {
      const r = await window.matrica.drafts.list();
      if (r?.ok) setDraftsCount(r.drafts.length);
    } catch {
      // best-effort — счётчик не должен ломать работу
    }
  }, []);
  useEffect(() => {
    if (!authStatus.loggedIn) {
      setDraftsCount(0);
      return;
    }
    void refreshDraftsCount();
    // main сообщает о сохранении/удалении черновика — считаем сразу, не дожидаясь синка.
    const off = window.matrica.drafts.onChanged(() => void refreshDraftsCount());
    return () => off();
  }, [authStatus.loggedIn, refreshDraftsCount]);

  // Вкладка «Черновики» появляется сама, как только черновики есть, и стоит рядом
  // с Ииванычем. Фокус не забираем: оператор может быть посреди работы.
  useEffect(() => {
    if (!authStatus.loggedIn) return;
    if (draftsCount <= 0) return;
    const hasDraftsTab = tabsState.tabs.some((t) => t.kind === 'list' && t.tabId === 'drafts');
    if (hasDraftsTab) return;
    dispatchTabs({ type: 'OPEN_LIST', tabId: 'drafts', label: 'Черновики', focus: false, afterTabId: 'ai_chat' });
  }, [authStatus.loggedIn, draftsCount, tabsState.tabs]);

  /** Открыть вкладку «Черновики» из модалки восстановления — список, а не черновик наугад. */
  const openDraftsTab = useCallback(() => {
    setRecoveryDrafts(null);
    dispatchTabs({ type: 'OPEN_LIST', tabId: 'drafts', label: 'Черновики', focus: true, afterTabId: 'ai_chat' });
  }, [dispatchTabs]);

  async function discardDraft(d: { id: string }) {
    try {
      await window.matrica.drafts.clear({ id: d.id });
    } catch {
      // best-effort
    }
    setRecoveryDrafts((prev) => {
      const next = (prev ?? []).filter((x) => x.id !== d.id);
      return next.length > 0 ? next : null;
    });
  }

  function openReportPreset(
    presetId: ReportPresetId,
    opts?: { filters?: Record<string, unknown> | null; disabled?: string[]; label?: string },
  ) {
    logUiUsage('ui.report_open', presetId);
    setReportPresetInitialFilters(
      opts?.filters
        ? {
            presetId,
            filters: opts.filters,
            ...(opts.disabled ? { disabled: opts.disabled } : {}),
            ...(opts.label ? { label: opts.label } : {}),
          }
        : null,
    );
    v2OpenCardGuarded('report_preset', presetId, () => {
      setSelectedReportPresetId(presetId);
      setTab('report_preset');
    });
  }

  /** Открытие шаблона «Моих отчётов» (B8): конструктор сразу на шаблоне. */
  function openCustomReport(templateId: string) {
    const id = String(templateId ?? '').trim();
    if (!id) return;
    setCustomReportInitialTemplateId(id);
    setTab('custom_reports');
  }

  /** Набор настроек для конкретного пресета — только если открывали именно его. */
  function initialFiltersFor(presetId: ReportPresetId) {
    const snap = reportPresetInitialFilters;
    if (!snap || snap.presetId !== presetId) return null;
    return {
      filters: snap.filters as ReportPresetFilters,
      ...(snap.disabled ? { disabled: snap.disabled } : {}),
      ...(snap.label ? { label: snap.label } : {}),
    };
  }

  const openByCode = {
    engine: openEngine,
    work_sheet: (id: string) => void openWorkSheet(id),
    customer: openCounterparty,
    counterparty: openCounterparty,
    contract: openContract,
    part: openPart,
    work_order: openWorkOrder,
    engine_brand: openEngineBrand,
    engineBrand: openEngineBrand,
    engine_brand_group: openEngineBrandGroup,
    service: openService,
    product: openProduct,
    nomenclature: openNomenclature,
    employee: openEmployee,
    ppe_card: openPpeCardEmployee,
    tool: (id: string) => openTool(id),
    tool_property: openToolProperty,
    stock_document: openStockDocument,
    supply_request: openRequest,
    warehouse: () => setTab('warehouse_locations'),
    store: () => setTab('warehouse_locations'),
    workshop: () => setTab('workshops'),
    department: () => setTab('masterdata'),
    section: () => setTab('masterdata'),
    unit: () => setTab('masterdata'),
  };

  // ── Фаза 3: вкладки открытых карточек (v2) ──────────────────────────────────────
  // Текущая карточка в фокусе = (tab, соответствующий selectedXId).
  function v2CurrentCardIdentity(): { kind: TabId; entityId: string } | null {
    if (!isCardTab(tab)) return null;
    const idByTab: Partial<Record<TabId, string | null>> = {
      engine: selectedEngineId,
      work_sheet: selectedWorkSheetId,
      engine_brand: selectedEngineBrandId,
      engine_brand_group: selectedEngineBrandGroupId,
      request: selectedRequestId,
      work_order: selectedWorkOrderId,
      tool: selectedToolId,
      tool_property: selectedToolPropertyId,
      employee: selectedEmployeeId,
      contract: selectedContractId,
      counterparty: selectedCounterpartyId,
      product: selectedProductId,
      service: selectedServiceId,
      nomenclature_item: selectedNomenclatureId,
      engine_assembly_bom_item: selectedEngineAssemblyBomId,
      stock_document: selectedStockDocumentId,
      report_preset: selectedReportPresetId,
      user_screen: selectedUserScreenId,
      ppe_card: selectedPpeCardEmployeeId,
    };
    const id = idByTab[tab];
    return id ? { kind: tab, entityId: String(id) } : null;
  }

  // V2: закрытие карточки любым путём (onClose после «Сохранить и закрыть» / черновика /
  // удаления) зануляет её selected-id — по этому переходу id→null убираем вкладку из
  // полосы вкладок, иначе зависшая вкладка переоткрывает устаревшее состояние карточки.
  const v2SelectedByKind: Partial<Record<TabId, string | null>> = {
    engine: selectedEngineId,
    work_sheet: selectedWorkSheetId,
    engine_brand: selectedEngineBrandId,
    engine_brand_group: selectedEngineBrandGroupId,
    request: selectedRequestId,
    work_order: selectedWorkOrderId,
    tool: selectedToolId,
    tool_property: selectedToolPropertyId,
    employee: selectedEmployeeId,
    contract: selectedContractId,
    counterparty: selectedCounterpartyId,
    product: selectedProductId,
    service: selectedServiceId,
    nomenclature_item: selectedNomenclatureId,
    engine_assembly_bom_item: selectedEngineAssemblyBomId,
    stock_document: selectedStockDocumentId,
    report_preset: selectedReportPresetId,
    user_screen: selectedUserScreenId,
    ppe_card: selectedPpeCardEmployeeId,
  };
  const v2PrevSelectedRef = useRef<Partial<Record<TabId, string | null>>>({});
  // Намеренно без массива зависимостей: диффим каждый рендер против ref. Переход id→null —
  // это и есть «карточку закрыли» (сохранение, удаление, черновик), и вкладка обязана уйти.
  useEffect(() => {
    const prev = v2PrevSelectedRef.current;
    const next: Partial<Record<TabId, string | null>> = {};
    for (const [kind, rawId] of Object.entries(v2SelectedByKind) as Array<[TabId, string | null]>) {
      const id = rawId ? String(rawId) : null;
      next[kind] = id;
      const before = prev[kind];
      if (isV2 && before && !id) {
        dispatchTabs({ type: 'CLOSE_CARD', cardKind: kind, entityId: before });
      }
    }
    v2PrevSelectedRef.current = next;
  });

  function v2CardTitle(kind: TabId, entityId: string): string {
    if (kind === 'engine') {
      const e = engines.find((x) => x.id === entityId);
      const num = e?.engineNumber?.trim();
      const internal = e?.internalNumberFull?.trim();
      if (num) return internal ? `⚙️ ${num} · ${internal}` : `⚙️ ${num}`;
      if (internal) return `⚙️ ${internal}`;
    }
    if (kind === 'work_sheet') {
      const known = workSheetTitleRef.current.get(entityId);
      return known ? `📒 ${known}` : '📒 Этап работ';
    }
    if (kind === 'report_preset') {
      const p = REPORT_PRESET_DEFINITIONS.find((x) => String(x.id) === entityId);
      if (p?.title) return `📊 ${p.title}`;
    }
    return `${appTabTitle(kind)} · ${entityId.slice(0, 6)}`;
  }
  cardTitleFnRef.current = v2CardTitle;

  // Асинхронный резолв человекопонятных заголовков вкладок: EAV-сущности — по атрибутам
  // (name/full_name/…), наряды и складские документы — по своим bridge-get. Ошибки
  // (нет прав/сущность не найдена) молча оставляют фолбэк.
  async function resolveCardTitle(kind: TabId, entityId: string): Promise<string | null> {
    const api = window.matrica as any;
    try {
      if (kind === 'work_order') {
        const r = await api.workOrders.get(entityId);
        const n = r?.payload?.workOrderNumber;
        return n ? `🛠 Наряд № ${n}` : null;
      }
      if (kind === 'stock_document') {
        const r = await api.warehouse.documentGet(entityId);
        const h = r?.document?.header ?? r?.header ?? null;
        const n = String(h?.docNo ?? '').trim();
        return n ? `📦 ${n}` : null;
      }
      if (kind === 'request') {
        const r = await api.supplyRequests.get(entityId);
        const n = r?.payload?.requestNumber ?? r?.payload?.number;
        return n ? `🛒 Заявка № ${n}` : null;
      }
      if (kind === 'user_screen') {
        const r = await api.uiScreens.get(entityId);
        const n = String(r?.name ?? r?.screen?.name ?? '').trim();
        return n ? `🖥 ${n}` : null;
      }
      if (kind === 'report_preset') return null; // статический реестр, резолвится синхронно
      if (kind === 'ppe_card') {
        // id вкладки — строгий сотрудник СИЗ, а не EAV-сущность: обычный резолв по атрибутам
        // вернул бы null, и вкладка всю сессию называлась бы шестью символами id.
        const r = await api.ppe.employees.list();
        const row = r?.ok ? (r.employees as Array<{ id: string; fullName: string }>).find((e) => String(e.id) === entityId) : null;
        return row ? `🦺 ${row.fullName}` : null;
      }
      const d = await api.admin.entities.get(entityId);
      const attrs = d?.attributes ?? {};
      const cand = [attrs.name, attrs.full_name, attrs.title, attrs.contract_number, attrs.number, attrs.login];
      const t = cand.find((x: unknown) => typeof x === 'string' && String(x).trim());
      return t ? `${String(t).trim()}` : null;
    } catch {
      return null;
    }
  }

  // Дорезолв заголовков открытых вкладок (один раз на карточку за сессию).
  const cardTitleResolvedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!isV2) return;
    for (const c of cardTabs(tabsState)) {
      const key = `${c.cardKind}:${c.entityId}`;
      if (!c.titleIsFallback || cardTitleResolvedRef.current.has(key)) continue;
      cardTitleResolvedRef.current.add(key);
      void resolveCardTitle(c.cardKind as TabId, c.entityId).then((t) => {
        if (!t) return;
        dispatchTabs({ type: 'RETITLE', id: c.id, title: t, titleIsFallback: false });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- resolveCardTitle is a render-scoped helper recreated every render; the effect is idempotent per card thanks to cardTitleResolvedRef
  }, [isV2, tabsState.tabs]);

  // Переоткрыть карточку по дескриптору (переиспользует open*-хелперы, включая dirty-guard).
  function reopenV2Card(kind: TabId, entityId: string) {
    switch (kind) {
      case 'engine': return void openEngine(entityId);
      // Восстановленный из сессии этап работ открывается как существующий: черновик нового
      // нигде не сохранён, и делать вид, что он пережил перезапуск, было бы обманом.
      case 'work_sheet': return void openWorkSheet(entityId);
      case 'engine_brand': return void openEngineBrand(entityId);
      case 'engine_brand_group': return void openEngineBrandGroup(entityId);
      case 'request': return void openRequest(entityId);
      case 'work_order': return void openWorkOrder(entityId);
      case 'tool': return void openTool(entityId);
      case 'tool_property': return void openToolProperty(entityId);
      case 'employee': return void openEmployee(entityId);
      case 'contract': return void openContract(entityId);
      case 'counterparty': return void openCounterparty(entityId);
      case 'product': return void openProduct(entityId);
      case 'service': return void openService(entityId);
      case 'nomenclature_item': return void openNomenclature(entityId);
      case 'engine_assembly_bom_item': return void openEngineAssemblyBom(entityId);
      case 'stock_document': return void openStockDocument(entityId);
      case 'report_preset': return void openReportPreset(entityId as ReportPresetId);
      case 'user_screen': return openUserScreen(entityId);
      case 'ppe_card': return void openPpeCardEmployee(entityId);
      default: return;
    }
  }

  function focusV2Card(card: { kind: TabId; entityId: string }) {
    dropSecondaryIfSame(card.kind, card.entityId);
    reopenV2Card(card.kind, card.entityId);
  }

  // Закрыть вкладку карточки. Фокусную закрываем через dirty-guard; фоновую (single-mount:
  // не смонтирована, значит без несохранённого) — просто убираем из полосы.
  function closeV2Card(card: { kind: TabId; entityId: string }) {
    const closingId = cardTabId(card.kind, card.entityId);
    const isFocused = tabsState.activeId === closingId;
    if (!isFocused) {
      dispatchTabs({ type: 'CLOSE', id: closingId });
      return;
    }
    // Куда уедет фокус — спрашиваем редьюсер, а не считаем отдельно: иначе tab и активная
    // вкладка разъезжаются (карточка смонтирована, а dirty-guard уже смотрит на список).
    const nextFocusId = focusAfterClose(tabsState, closingId);
    const nextFocus = parseTabId(nextFocusId);
    const doAfter = () => {
      setV2CardEpoch((e) => e + 1);
      dispatchTabs({ type: 'CLOSE', id: closingId });
      // Сосед слева у карточки — другая карточка, список (карточка встаёт справа от списка,
      // из которого открыта) или служебная вкладка. В последнем случае (закрыли САМУЮ ЛЕВУЮ
      // карточку) остаёмся среди карточек, и лишь когда их не осталось — возвращаемся на
      // родительский список, а не бросаем оператора в чат.
      if (nextFocus?.kind === 'card') {
        reopenV2Card(nextFocus.cardKind as TabId, nextFocus.entityId);
        return;
      }
      if (nextFocus?.kind === 'list') {
        setTabState(nextFocus.tabId as TabId);
        return;
      }
      const remaining = cardTabs(tabsState).filter((c) => c.id !== closingId);
      const last = remaining[remaining.length - 1];
      if (last) reopenV2Card(last.cardKind as TabId, last.entityId);
      else setTabState(CARD_PARENT_TAB[card.kind] ?? 'history');
    };
    const actions = cardCloseActionsRef.current;
    let dirty = false;
    if (actions) {
      try {
        dirty = Boolean(actions.isDirty());
      } catch {
        dirty = true;
      }
    }
    if (!dirty) {
      if (actions) actions.closeWithoutSave();
      doAfter();
      return;
    }
    pendingCardTabRef.current = null;
    pendingCardOpenRef.current = doAfter;
    void closeCardSession({ targetTab: null, appClose: false });
  }

  // ── Split «2 рядом»: вторая (правая) панель ─────────────────────────────────────
  // Виды, которые умеет renderSecondaryCard. Держать в синхроне с его switch: у
  // остальных (user_screen) там default «нельзя открыть во второй панели»,
  // и предлагать оператору ⑃ для них — значит вести его в тупик.
  async function loadSecondaryEngine(entityId: string) {
    setSecondaryEngineDetails(null);
    setSecondaryEngineLoading(true);
    try {
      const d = await window.matrica.engines.get(entityId);
      setSecondaryEngineDetails(d);
    } catch {
      setSecondaryEngineDetails(null);
    } finally {
      setSecondaryEngineLoading(false);
    }
  }

  // Закрепить карточку как вторую панель (справа). engine грузится отдельно (не self-load).
  function openSecondaryCard(card: { kind: TabId; entityId: string; title: string }) {
    setV2SecondaryEpoch((e) => e + 1);
    setV2SecondaryCard(card);
    dispatchTabs({
      type: 'SET_SECONDARY',
      card: {
        cardKind: card.kind,
        entityId: card.entityId,
        title: card.title,
        titleIsFallback: isFallbackCardTitle(card.title),
      },
    });
    if (card.kind === 'engine') void loadSecondaryEngine(card.entityId);
    else {
      setSecondaryEngineDetails(null);
      setSecondaryEngineLoading(false);
    }
  }

  // Закрыть вторую панель с dirty-guard (по своему secondaryCloseRef).
  function closeSecondaryCard() {
    void closeCardSession({ targetTab: null, appClose: false, panes: ['secondary'] });
  }

  // Фокус карточки. Вкладку заводит openCardTab (до записи selected*Id), здесь только фокус —
  // и ТОЛЬКО по факту навигации (смена tab / selected-id). Зависимости намеренно НЕ включают
  // tabsState: иначе любое изменение полосы (открылась фоновая вкладка, приехал заголовок)
  // возвращало бы фокус на карточку и делало недостижимыми Чат/ИИваныч/МЕНЮ.
  useEffect(() => {
    if (!isV2) return;
    const idn = v2CurrentCardIdentity();
    if (!idn) return;
    dispatchTabs({ type: 'FOCUS', id: cardTabId(idn.kind, idn.entityId) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on tab+selected ids which fully drive the focused-card identity; v2CurrentCardIdentity is a render-scoped helper recreated every render
  }, [
    isV2,
    tab,
    selectedEngineId,
    selectedEngineBrandId,
    selectedEngineBrandGroupId,
    selectedRequestId,
    selectedWorkOrderId,
    selectedToolId,
    selectedToolPropertyId,
    selectedEmployeeId,
    selectedContractId,
    selectedCounterpartyId,
    selectedProductId,
    selectedServiceId,
    selectedNomenclatureId,
    selectedEngineAssemblyBomId,
    selectedStockDocumentId,
    selectedReportPresetId,
    selectedUserScreenId,
  ]);

  // Заголовок вкладки двигателя собирается из подгружаемого списка engines, поэтому живёт
  // в отдельном эффекте: фокус он не трогает. Фолбэк «Вид · id6» не затирает уже
  // резолвнутое имя — это правило держит сам редьюсер (withCardTitle).
  useEffect(() => {
    if (!isV2) return;
    for (const t of cardTabs(tabsState)) {
      const title = v2CardTitle(t.cardKind as TabId, t.entityId);
      dispatchTabs({ type: 'RETITLE', id: t.id, title, titleIsFallback: isFallbackCardTitle(title) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- v2CardTitle is a render-scoped helper recreated every render; RETITLE is idempotent (equal title returns the same state reference), so the effect settles in one pass
  }, [isV2, engines, tabsState.tabs]);

  // ── Фаза 4: session-restore полосы вкладок между запусками ─────────────────────
  // R3-PR2: персистится ВСЯ полоса (v3.session), а не только карточки. Dual-write в
  // v2.session снят (обещан «на один релиз» и выпущен в v2026.809.1623); legacy-блоб
  // по-прежнему читается restore-фолбэком, пока станция не переписала v3.session.
  useEffect(() => {
    if (!isV2 || !shellPrefs) return;
    // Не пишем, пока сессия этого пользователя не восстановлена: иначе отложенная
    // на 800мс запись «полоса пуста» затирает сохранённое, а восстановление —
    // одноразовое и второй попытки уже не будет.
    const userId = String(authStatus.user?.id ?? '').trim();
    if (!userId || v2SessionRestoredRef.current !== userId) return;
    // И не пишем в чужой блоб: при смене аккаунта состояние ещё может держать prefs
    // прежнего пользователя.
    if (shellPrefsLoadedForRef.current !== userId) return;
    // Весь снимок выводится из одного состояния — список из 16 selected*Id в зависимостях
    // больше не нужен (и не мог быть полным: user_screen в нём отсутствовал).
    const secondaryCard = sessionSecondaryCard(tabsState);
    const v3session: V3Session = {
      tabs: sessionTabs(tabsState),
      activeId: tabsState.activeId,
      secondaryCard,
    };
    // Состав меняется редко, активная вкладка — на каждый клик, а ui:prefs:set пишет
    // пять ключей настроек и перегоняет весь пользовательский словарь. Поэтому смена
    // одной лишь активной вкладки ждёт дольше.
    const compSig = JSON.stringify({ tabs: v3session.tabs, secondaryCard });
    const fullSig = `${compSig}|${v3session.activeId}`;
    if (fullSig === v3SessionSigRef.current) return;
    const delay = compSig === v3SessionCompSigRef.current ? 4000 : 800;
    const t = window.setTimeout(() => {
      v3SessionSigRef.current = fullSig;
      v3SessionCompSigRef.current = compSig;
      // Фолбэка на дефолты нет намеренно: эффект уже вышел по `!shellPrefs` выше.
      void persistShellPrefs({
        ...shellPrefs,
        v3: { ...shellPrefs.v3, session: v3session },
      });
    }, delay);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounced session persist; persistShellPrefs is a render-scoped function recreated every render, adding it would restart the debounce on each render and never let it settle
  }, [isV2, shellPrefs, tabsState, authStatus.user?.id]);

  // Восстановление сессии: один раз на пользователя после загрузки prefs в v2.
  // Битые/удалённые сущности не страшны: карточка откроется своим error/empty-состоянием.
  useEffect(() => {
    if (!isV2 || !shellPrefs) return;
    const userId = String(authStatus.user?.id ?? '').trim();
    if (!userId || v2SessionRestoredRef.current === userId) return;
    // Восстанавливаем ТОЛЬКО из блоба этого пользователя: при смене аккаунта A→B
    // состояние успевает подержать prefs A, и без этой проверки под B поднялась бы
    // полоса A, а следом персист записал бы её в prefs B.
    if (shellPrefsLoadedForRef.current !== userId) return;
    v2SessionRestoredRef.current = userId;
    const v3s = shellPrefs.v3.session;
    const legacy = shellPrefs.v2.session;
    const restored: RestoredTab[] = [];
    let secondarySource: V2SessionCard | null;
    let storedActiveId: string | null;

    if (v3s.tabs.length > 0) {
      for (const t of v3s.tabs) {
        if (t.kind === 'card') {
          if (!isCardTab(t.card.kind as TabId)) continue;
          restored.push({
            kind: 'card',
            card: {
              cardKind: t.card.kind as TabId,
              entityId: t.card.entityId,
              title: t.card.title,
              titleIsFallback: isFallbackCardTitle(t.card.title),
              // Вкладка-источник переживает перезапуск: иначе возврат после закрытия
              // карточки летел бы «куда попало» (владелец 08.11.2026).
              ...(t.card.originTabId ? { originTabId: t.card.originTabId } : {}),
            },
          });
          continue;
        }
        if (t.kind === 'list') {
          const tabId = t.tabId as TabId;
          // Подпись берём из каталога, а не из prefs: иначе переименование раздела
          // замёрзло бы в сохранённой сессии навсегда.
          if (CARD_DETAIL_TABS.includes(tabId) || !isKnownSectionTab(tabId)) continue;
          restored.push({ kind: 'list', tabId, label: sectionTabLabel(tabId) });
          continue;
        }
        restored.push({ kind: t.kind, label: SINGLETON_TAB_LABELS[t.kind] });
      }
      secondarySource = v3s.secondaryCard;
      storedActiveId = v3s.activeId || null;
    } else {
      // Легаси-блоб предыдущей сборки: карточки есть, состава полосы нет.
      for (const c of legacy.openCards) {
        if (!isCardTab(c.kind as TabId)) continue;
        restored.push({
          kind: 'card',
          card: {
            cardKind: c.kind as TabId,
            entityId: c.entityId,
            title: c.title,
            titleIsFallback: isFallbackCardTitle(c.title),
            ...(c.originTabId ? { originTabId: c.originTabId } : {}),
          },
        });
      }
      secondarySource = legacy.secondary;
      const last = restored[restored.length - 1];
      storedActiveId =
        (legacy.focusedKey ? tabIdFromSessionKey(legacy.focusedKey) : null) ??
        (last && last.kind === 'card' ? cardTabId(last.card.cardKind, last.card.entityId) : null);
    }

    if (restored.length === 0) return;

    // Состав НЕ фильтруется по правам: sectionMembership и backupMode приезжают
    // асинхронно, и транзиентная просадка гейта стёрла бы раскладку насовсем
    // (персист перезаписал бы источник результатом фильтрации). Права решают только
    // куда встанет фокус — иначе App.tab указал бы на негейтнутый раздел и эффект
    // «таб недоступен» увёл бы оператора в случайный список.
    const restoredIds = new Set(
      restored.map((t) =>
        t.kind === 'card'
          ? cardTabId(t.card.cardKind, t.card.entityId)
          : t.kind === 'list'
            ? `list:${t.tabId}`
            : t.kind,
      ),
    );
    const activeParsed = storedActiveId ? parseTabId(storedActiveId) : null;
    const activeAllowed =
      storedActiveId !== null &&
      restoredIds.has(storedActiveId) &&
      (activeParsed?.kind !== 'list' || sectionGatedTabs.includes(activeParsed.tabId as MenuTabId));
    const activeId = activeAllowed ? storedActiveId : null;

    const secondary: CardRef | null =
      secondarySource && isCardTab(secondarySource.kind as TabId)
        ? {
            cardKind: secondarySource.kind as TabId,
            entityId: secondarySource.entityId,
            title: secondarySource.title,
            titleIsFallback: isFallbackCardTitle(secondarySource.title),
          }
        : null;

    dispatchTabs({ type: 'RESTORE_SESSION', tabs: restored, activeId, secondary });

    // App.tab догоняет только те виды, содержимое которых от него зависит: Чат,
    // ИИваныч и Настройки рендерятся собственными renderers мимо App.tab.
    if (activeParsed && activeAllowed) {
      if (activeParsed.kind === 'card') reopenV2Card(activeParsed.cardKind as TabId, activeParsed.entityId);
      else if (activeParsed.kind === 'list') setTabRaw(activeParsed.tabId as TabId);
    }
    if (secondary && (!activeParsed || activeParsed.kind !== 'card' || cardTabId(secondary.cardKind, secondary.entityId) !== storedActiveId)) {
      openSecondaryCard({ kind: secondary.cardKind as TabId, entityId: secondary.entityId, title: secondary.title });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot session restore per user (v2SessionRestoredRef guard); reopenV2Card/openSecondaryCard/setTabRaw are render-scoped helpers recreated every render, and isCardTab is a stable useCallback
  }, [isV2, shellPrefs, authStatus.user?.id]);

  function openNoteFromHistory(noteId?: string | null) {
    setHistoryInitialNoteId(noteId ? String(noteId) : null);
    setTab('notes');
  }

  function openChatFromHistory() {
    dispatchTabs({ type: 'OPEN_SINGLETON', id: 'chat', label: 'Чат', focus: true });
  }

  async function navigateToRoute(route: DeepLinkRoute) {
    if (route.kind === 'card') return reopenV2Card(route.cardKind as TabId, route.id);
    if (route.kind === 'engine') return await openEngine(route.id);
    if (route.kind === 'work_sheet') return await openWorkSheet(route.id);
    if (route.kind === 'request') return await openRequest(route.id);
    if (route.kind === 'tool') return await openTool(route.id);
    if (route.kind === 'tool_property') return await openToolProperty(route.id);
    if (route.kind === 'contract') return await openContract(route.id);
    if (route.kind === 'employee') return await openEmployee(route.id);
    if (route.kind === 'product') return await openProduct(route.id);
    if (route.kind === 'service') return await openService(route.id);
    if (route.kind === 'counterparty') return await openCounterparty(route.id);
    if (route.kind === 'nomenclature') return await openNomenclature(route.id);
    if (route.kind === 'stock_document') return await openStockDocument(route.id);
    if (route.kind === 'work_order') return await openWorkOrder(route.id);
    if (route.kind === 'engine_brand') return await openEngineBrand(route.id);
    if (route.kind === 'report_preset') return openReportPreset(route.id as ReportPresetId);
    if (route.kind === 'custom_report') return openCustomReport(route.id);
    // Старая ссылка на снятый раздел «Сейчас на заводе» (промт КАРМАНА #493): срез остался
    // в списке двигателей (режим + шаблоны), отчётная копия убрана. Ведём на живой раздел,
    // а не в пустоту.
    if (route.id === 'now_at_plant') {
      openSectionTab('engines');
      return;
    }
    setTab(route.id as TabId);
  }

  async function navigateDeepLink(link: ChatDeepLinkPayload) {
    return await navigateToRoute(resolveDeepLinkRoute(link));
  }

  /**
   * Двойной клик по плитке Верстака. Файловый ярлык открывает файл в системе, остальные —
   * переходят на экран. Ярлык на Верстаке доступа к файлу НЕ даёт (`ui_profile_json` не
   * входит в файло-несущие атрибуты сервера), поэтому отказ здесь — штатный исход, и
   * оператору его надо назвать словами, а не сырым «meta HTTP 403».
   */
  // Входящие файлы: читаются из локальной реплики чата, поэтому работают и без сети.
  const reloadDesktopInbox = useCallback(async () => {
    try {
      const r = await window.matrica.desktopTransfer.inbox();
      setDesktopInbox(r.ok ? r.items : []);
    } catch {
      setDesktopInbox([]);
    }
  }, []);

  useEffect(() => {
    if (!authStatus.loggedIn) {
      setDesktopInbox([]);
      return;
    }
    void reloadDesktopInbox();
  }, [authStatus.loggedIn, reloadDesktopInbox]);

  /** Принять присланные файлы: ярлыки ложатся на СВОЙ Верстак, предложение уходит из полосы. */
  function acceptDesktopInbox(items: DesktopInboxItem[]) {
    setDesktopUi((prev) => {
      let next = prev;
      let added = 0;
      for (const item of items) {
        const put = desktopPutShortcut(
          next,
          {
            id: `file-${item.fileId}`,
            label: item.fileName,
            icon: desktopFileIcon(item.fileName),
            // Пометка «от кого и когда пришёл» — в ссылке ярлыка: оператор на Верстаке видит,
            // что файл ПРИСЛАН, а не подобран из своих. В подписи плитки места нет (она занята
            // именем файла), поэтому отправитель рисуется рядом со значком.
            link: desktopFileLink({ id: item.fileId, name: item.fileName, mime: item.mime }, {
              name: item.senderUsername,
              at: item.sentAt,
            }),
          },
          Date.now(),
        );
        if (put.outcome === 'added') added += 1;
        next = put.desktop;
      }
      next = desktopMarkInboxHandled(next, items.map((x) => x.messageId));
      notifyOperator(added > 0 ? `Принято файлов на Верстак: ${added}.` : 'Эти файлы уже лежат на Верстаке.');
      return next;
    });
    setDesktopInbox((prev) => prev.filter((x) => !items.some((i) => i.messageId === x.messageId)));
  }

  /** Отклонить: снимаем предложение с Верстака. Ни файл, ни сообщение не трогаем — чужое. */
  function declineDesktopInbox(items: DesktopInboxItem[]) {
    setDesktopUi((prev) => desktopMarkInboxHandled(prev, items.map((x) => x.messageId)));
    setDesktopInbox((prev) => prev.filter((x) => !items.some((i) => i.messageId === x.messageId)));
  }

  async function sendDesktopFileTo(recipientUserId: string) {
    const target = sendFileTarget;
    if (!target) return;
    const r = await window.matrica.desktopTransfer
      .sendToColleague({ fileId: target.fileId, recipientUserId })
      .catch((e) => ({ ok: false as const, error: String(e) }));
    setSendFileTarget(null);
    if (r.ok) notifyOperator(`Файл «${r.fileName}» отправлен — он появится у коллеги на Верстаке после подтверждения.`);
    else notifyOperator(`Не удалось отправить файл: ${r.error}`, 'error');
  }

  /**
   * Окно обслуживания машины: распаковать архив со скриптами и запустить главный скрипт
   * `matrica-ops.ps1` (окно с вкладками; по умолчанию — «Касперский», где собирается
   * информация о компьютере и готовятся списки исключений и доверенных программ).
   *
   * Прав администратора не спрашиваем: скрипт их не поднимает и работает в учётке
   * пользователя (решение владельца 12.11.2026). Если окно не поднялось — открываем
   * справочное окно: там архив в проводнике, копия в «Загрузки» и пароль, то есть
   * запасной путь не теряется.
   */
  async function launchClientOpsWindow(tab?: 'kaspersky' | 'lan') {
    const res = await window.matrica.clientOps
      .launch(tab ? { tab } : {})
      .catch((e) => ({ ok: false as const, error: String(e) }));
    if (res.ok) {
      notifyOperator('Открываю окно обслуживания — оно появится через несколько секунд.');
      return;
    }
    notifyOperator(`Не удалось открыть окно обслуживания: ${res.error}`, 'error');
    setClientOpsOpen(true);
  }

  async function openDesktopShortcut(link: unknown) {
    // Встроенная плитка ведёт не в раздел программы, а сразу в окно со скриптами
    // обслуживания: решение владельца 19.11.2026 — щелчок по плитке на Верстаке
    // распаковывает архив и поднимает главный скрипт, без лишних окон.
    if (isBuiltinDesktopLink(link)) {
      void launchClientOpsWindow();
      return;
    }
    const file = desktopFileFromLink(link);
    if (!file) {
      await navigateDeepLink(link as ChatDeepLinkPayload);
      return;
    }
    const r = await window.matrica.files.open({ fileId: file.fileId }).catch((e) => ({ ok: false as const, error: String(e) }));
    if (r.ok) return;
    const error = String(r.error);
    const text = /403/.test(error)
      ? `Файл «${file.name}» вам недоступен: он принадлежит другому сотруднику. Попросите приложить его к нужной карточке.`
      : /404/.test(error)
        ? `Файла «${file.name}» больше нет в программе — видимо, его удалили. Ярлык можно убрать с Верстака.`
        : `Не удалось открыть «${file.name}»: ${error}`;
    notifyOperator(text, 'error');
  }
  navigateDeepLinkRef.current = navigateDeepLink;

  useEffect(() => {
    if (!authStatus.loggedIn || !window.matrica?.app?.onDeepLink) return;
    const unsubscribe = window.matrica.app.onDeepLink((link) => {
      void navigateDeepLinkRef.current(link);
    });
    return () => {
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [authStatus.loggedIn]);

  function shortId(id: string | null) {
    if (!id) return '';
    return id.length > 10 ? `${id.slice(0, 8)}…` : id;
  }

  function buildChatBreadcrumbs() {
    const labels: Record<string, string> = {
      history: 'История',
      masterdata: 'Справочники',
      contracts: 'Контракты',
      contract: 'Карточка контракта',
      counterparties: 'Контрагенты',
      counterparty: 'Карточка контрагента',
      changes: 'Изменения',
      engines: 'Продукция',
      work_sheets: 'Этапы ремонта',
      engine_brands: 'Марки двигателей',
      engine_brand: 'Карточка марки двигателя',
      engine: 'Карточка двигателя',
      requests: 'Закупка деталей',
      request: 'Карточка закупки деталей',
      work_orders: 'Наряды',
      work_order: 'Карточка наряда',
      work_order_templates: 'Шаблоны нарядов',
      parts: 'Детали',
      tools: 'Инструменты',
      tool_accounting: 'Учёт инструментов',
      tool: 'Карточка инструмента',
      tool_properties: 'Свойства инструментов',
      tool_property: 'Карточка свойства инструмента',
      products: 'Товары',
      product: 'Карточка товара',
      services: 'Услуги',
    services_by_brand: 'Услуги по маркам',
      service: 'Карточка услуги',
      nomenclature: 'Номенклатура',
      engine_assembly_bom: 'BOM двигателей',
      repair_norms: 'Нормы ремонта',
      engine_assembly_bom_item: 'Карточка BOM двигателя',
      nomenclature_item: 'Карточка номенклатуры',
      stock_balances: 'Остатки',
      stock_receipts: 'Приход',
      stock_issues: 'Расход',
      stock_transfers: 'Перемещения',
      stock_documents: 'Складские документы',
      stock_document: 'Карточка складского документа',
      stock_inventory: 'Инвентаризация',
      employees: 'Сотрудники',
      employee: 'Карточка сотрудника',
      reports: 'Отчёты',
      report_preset: 'Шаблон отчёта',
      admin: 'Админ',
      notes: 'Заметки',
      settings: 'Настройки',
      auth: 'Вход',
    };
    const parent: Record<string, string> = {
      engine: 'Двигатели',
      engine_brand: 'Марки двигателей',
      request: 'Закупка деталей',
      work_order: 'Наряды',
      tool: 'Инструменты',
      tool_property: 'Свойства инструментов',
      contract: 'Контракты',
      counterparty: 'Контрагенты',
      employee: 'Сотрудники',
      product: 'Номенклатура',
      service: 'Номенклатура',
      nomenclature_item: 'Номенклатура',
      engine_assembly_bom_item: 'BOM двигателей',
      stock_document: 'Складские документы',
      report_preset: 'Отчёты',
    };

    const crumbs: string[] = [];
    const parentLabel = parent[tab];
    if (parentLabel) crumbs.push(parentLabel);
    const label = labels[tab] ?? String(tab);
    if (label) crumbs.push(label);

    if (tab === 'engine') {
      const attrs = engineDetails?.attributes as Record<string, unknown> | undefined;
      const number = String(attrs?.engine_number ?? '').trim();
      const internal = formatEngineInternalNumber(
        String(attrs?.[ENGINE_INTERNAL_NUMBER_CODE] ?? ''),
        attrs?.[ENGINE_INTERNAL_NUMBER_YEAR_CODE],
      );
      if (number) crumbs.push(internal ? `№ ${number} (внутр. ${internal})` : `№ ${number}`);
      else if (internal) crumbs.push(`внутр. ${internal}`);
      else if (selectedEngineId) crumbs.push(`ID ${shortId(selectedEngineId)}`);
    }
    if (tab === 'engine_brand' && selectedEngineBrandId) crumbs.push(`ID ${shortId(selectedEngineBrandId)}`);
    if (tab === 'request' && selectedRequestId) crumbs.push(`ID ${shortId(selectedRequestId)}`);
    if (tab === 'work_order' && selectedWorkOrderId) crumbs.push(`ID ${shortId(selectedWorkOrderId)}`);
    if (tab === 'tool' && selectedToolId) crumbs.push(`ID ${shortId(selectedToolId)}`);
    if (tab === 'tool_property' && selectedToolPropertyId) crumbs.push(`ID ${shortId(selectedToolPropertyId)}`);
    if (tab === 'contract' && selectedContractId) crumbs.push(`ID ${shortId(selectedContractId)}`);
    if (tab === 'counterparty' && selectedCounterpartyId) crumbs.push(`ID ${shortId(selectedCounterpartyId)}`);
    if (tab === 'employee' && selectedEmployeeId) crumbs.push(`ID ${shortId(selectedEmployeeId)}`);
    if (tab === 'product' && selectedProductId) crumbs.push(`ID ${shortId(selectedProductId)}`);
    if (tab === 'service' && selectedServiceId) crumbs.push(`ID ${shortId(selectedServiceId)}`);
    if (tab === 'nomenclature_item' && selectedNomenclatureId) crumbs.push(`ID ${shortId(selectedNomenclatureId)}`);
    if (tab === 'engine_assembly_bom_item' && selectedEngineAssemblyBomId) crumbs.push(`ID ${shortId(selectedEngineAssemblyBomId)}`);
    if (tab === 'stock_document' && selectedStockDocumentId) crumbs.push(`ID ${shortId(selectedStockDocumentId)}`);
    if (tab === 'report_preset' && selectedReportPresetId) crumbs.push(`Шаблон: ${selectedReportPresetId}`);

    return crumbs.filter(Boolean);
  }

  const aiContext: AiAgentContext = useMemo(
    () => ({
      tab,
      entityId:
        tab === 'engine'
          ? selectedEngineId ?? null
          : tab === 'engine_brand'
            ? selectedEngineBrandId ?? null
            : tab === 'request'
              ? selectedRequestId ?? null
                : tab === 'tool'
                  ? selectedToolId ?? null
                  : tab === 'tool_property'
                    ? selectedToolPropertyId ?? null
                : tab === 'contract'
                  ? selectedContractId ?? null
                  : tab === 'employee'
                    ? selectedEmployeeId ?? null
                    : tab === 'product'
                      ? selectedProductId ?? null
                      : tab === 'service'
                    ? selectedServiceId ?? null
                    : tab === 'counterparty'
                      ? selectedCounterpartyId ?? null
                      : tab === 'nomenclature_item'
                        ? selectedNomenclatureId ?? null
                        : tab === 'stock_document'
                          ? selectedStockDocumentId ?? null
                      : null,
      entityType:
        tab === 'engine'
          ? 'engine'
          : tab === 'engine_brand'
            ? 'engine_brand'
            : tab === 'request'
              ? 'supply_request'
              : tab === 'tool'
                  ? 'tool'
                  : tab === 'tool_property'
                    ? 'tool_property'
                : tab === 'contract'
                  ? 'contract'
                  : tab === 'employee'
                    ? 'employee'
                    : tab === 'product'
                      ? 'product'
                      : tab === 'service'
                    ? 'service'
                    : tab === 'counterparty'
                      ? 'customer'
                      : tab === 'nomenclature_item'
                        ? 'nomenclature'
                        : tab === 'stock_document'
                          ? 'warehouse_document'
                      : null,
      breadcrumbs: buildChatBreadcrumbs(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- buildChatBreadcrumbs is a render-scoped helper rebuilt every render, so listing it would recompute the memo every render; instead the deps below mirror every piece of state that helper reads (selectedWorkOrderId and selectedEngineAssemblyBomId are read only by it, not by the memo body)
    [
      tab,
      selectedEngineId,
      selectedEngineBrandId,
      selectedRequestId,
      selectedWorkOrderId,
      selectedToolId,
      selectedToolPropertyId,
      selectedContractId,
      selectedEmployeeId,
      selectedProductId,
      selectedServiceId,
      selectedCounterpartyId,
      selectedNomenclatureId,
      selectedEngineAssemblyBomId,
      selectedStockDocumentId,
      selectedReportPresetId,
      engineDetails,
    ],
  );

  // Stable identity: the tracker keeps onEvent in an effect dep, an inline arrow would re-install its
  // document listeners every render and cancel the pending idle timer.
  const handleAiAgentEvent = useCallback((event: AiAgentEvent) => {
    setAiLastEvent(event);
    setAiRecentEvents((prev) => [...prev.slice(-11), event]);
  }, []);

  useAiAgentTracker({
    enabled: canAiAgent,
    context: aiContext,
    onEvent: handleAiAgentEvent,
  });

  const currentAppLink = useMemo(
    () => ({
      kind: 'app_link' as const,
      tab,
      engineId: tab === 'engine' ? selectedEngineId ?? null : null,
      engineBrandId: tab === 'engine_brand' ? selectedEngineBrandId ?? null : null,
      requestId: tab === 'request' ? selectedRequestId ?? null : null,
      partId: null,
      toolId: tab === 'tool' ? selectedToolId ?? null : null,
      toolPropertyId: tab === 'tool_property' ? selectedToolPropertyId ?? null : null,
      contractId: tab === 'contract' ? selectedContractId ?? null : null,
      employeeId: tab === 'employee' ? selectedEmployeeId ?? null : null,
      productId: tab === 'product' ? selectedProductId ?? null : null,
      serviceId: tab === 'service' ? selectedServiceId ?? null : null,
      counterpartyId: tab === 'counterparty' ? selectedCounterpartyId ?? null : null,
      nomenclatureId: tab === 'nomenclature_item' ? selectedNomenclatureId ?? null : null,
      stockDocumentId: tab === 'stock_document' ? selectedStockDocumentId ?? null : null,
      reportPresetId: tab === 'report_preset' ? selectedReportPresetId ?? null : null,
      breadcrumbs: buildChatBreadcrumbs(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- buildChatBreadcrumbs is a render-scoped helper rebuilt every render, so listing it would recompute the memo every render; instead the deps below mirror every piece of state that helper reads (selectedWorkOrderId and selectedEngineAssemblyBomId are read only by it, not by the memo body)
    [
      tab,
      selectedEngineId,
      selectedEngineBrandId,
      selectedRequestId,
      selectedWorkOrderId,
      selectedToolId,
      selectedToolPropertyId,
      selectedContractId,
      selectedEmployeeId,
      selectedProductId,
      selectedServiceId,
      selectedCounterpartyId,
      selectedNomenclatureId,
      selectedEngineAssemblyBomId,
      selectedStockDocumentId,
      selectedReportPresetId,
      engineDetails,
    ],
  );

  useEffect(() => {
    if (!authStatus.loggedIn) return;
    if (isApplyingHistoryRef.current) return;
    if (queuedHistoryReplayRef.current) return;
    const link = currentAppLink as ChatDeepLinkPayload;
    if (!link || link.kind !== 'app_link') return;
    if (link.tab === 'auth') return;

    const normalizedLink: ChatDeepLinkPayload = Array.isArray(link.breadcrumbs)
      ? { ...link, breadcrumbs: [...link.breadcrumbs] }
      : { ...link };
    const signature = appLinkSignature(normalizedLink);
    const truncatedHistory = navigationIndex >= 0 ? navigationHistory.slice(0, navigationIndex + 1) : [];
    const lastStep = truncatedHistory[truncatedHistory.length - 1];
    if (lastStep && appLinkSignature(lastStep.link) === signature) {
      if (truncatedHistory.length !== navigationHistory.length) setNavigationHistory(truncatedHistory);
      if (navigationIndex !== truncatedHistory.length - 1) setNavigationIndex(truncatedHistory.length - 1);
      return;
    }

    const nextHistory = [
      ...truncatedHistory,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        at: Date.now(),
        link: normalizedLink,
      },
    ].slice(-NAVIGATION_HISTORY_LIMIT);

    setNavigationHistory(nextHistory);
    setNavigationIndex(nextHistory.length - 1);
  }, [authStatus.loggedIn, currentAppLink, navigationHistory, navigationIndex]);

  useEffect(() => {
    if (!authStatus.loggedIn) return;
    const link = currentAppLink as ChatDeepLinkPayload;
    if (!link || link.kind !== 'app_link') return;
    if (link.tab === 'auth' || link.tab === 'history') return;
    const signature = appLinkSignature(link);
    if (lastRecordedVisitSigRef.current === signature) return;
    lastRecordedVisitSigRef.current = signature;
    const breadcrumbs = Array.isArray(link.breadcrumbs) ? link.breadcrumbs.filter(Boolean) : [];
    const title = (breadcrumbs.length > 0 ? breadcrumbs.join(' / ') : appTabTitle(String(link.tab))).trim();
    if (!title) return;
    const tabForRating = normalizeQuickStartTab(String(link.tab));
    if (tabForRating) {
      setQuickStartScores((prev) => addQuickStartVisit(prev, String(tabForRating), Date.now()));
    }
    setRecentVisits((prev) =>
      upsertRecentVisit(prev, {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        at: Date.now(),
        title,
        link,
      }),
    );
  }, [authStatus.loggedIn, currentAppLink]);


  async function sendCurrentPositionToChat() {
    if (!authStatus.loggedIn || !canChat) return;
    if (!chatOpen) {
      notifyOperator('Чат закрыт: откройте чат и выберите диалог.', 'error');
      return;
    }
    if (chatContext.adminMode) {
      notifyOperator('Нельзя отправить ссылку в админ-режиме чата.', 'error');
      return;
    }
    const r = await window.matrica.chat
      .sendDeepLink({ recipientUserId: chatContext.selectedUserId ?? null, link: currentAppLink as any })
      .catch(() => null);
    if ((r as any)?.ok) {
      notifyOperator('Ссылка на текущий раздел отправлена в чат.');
      if (!viewMode) void window.matrica.sync.run().catch(() => {});
    } else {
      notifyOperator(`Не удалось отправить ссылку: ${String((r as any)?.error ?? 'нет связи')}`, 'error');
    }
  }

  /**
   * «Правка программы»: замечание/вопрос/просьба уходит личным сообщением
   * суперадмину. Раздел подставляется из того же контекста, что и ссылка в чат,
   * поэтому сообщение и читается как текст, и открывает нужный экран одним
   * кликом. Отдельной сущности не заводим — адресат один, ответ идёт тем же чатом.
   */
  async function submitProgramFeedback(args: { kind: ProgramFeedbackKind; text: string; message: string }): Promise<string | null> {
    if (!authStatus.loggedIn) return 'Нужно войти в программу.';
    if (viewMode) return 'В режиме просмотра архива отправка недоступна.';
    const users = await window.matrica.chat.usersList().catch(() => null);
    const superadmin = ((users as any)?.users ?? []).find((u: any) => String(u?.role ?? '') === 'superadmin' && u?.isActive);
    if (!superadmin?.id) return 'Не удалось найти получателя (суперадминистратора). Попробуйте позже.';
    const r = await window.matrica.chat
      .sendDeepLink({ recipientUserId: String(superadmin.id), link: currentAppLink as any, text: args.message })
      .catch(() => null);
    if (!(r as any)?.ok) return `Не удалось отправить: ${String((r as any)?.error ?? 'нет связи')}`;
    void window.matrica.sync.run().catch(() => {});
    return null;
  }

  /** «На Верстак» из меню действий: ярлык текущего раздела/карточки, без ухода со страницы. */
  async function saveCurrentPositionToNotes() {
    if (!authStatus.loggedIn || viewMode) return;
    const title = buildChatBreadcrumbs().join(' / ').trim() || 'Ссылка на раздел';
    const body = [{ id: crypto.randomUUID(), kind: 'link' as const, appLink: currentAppLink as any }];
    const r = await window.matrica.notes.upsert({ title, body, importance: 'normal' }).catch(() => null);
    if ((r as any)?.ok) {
      notifyOperator('Ссылка на текущий раздел сохранена в заметки.');
      if (!viewMode) void window.matrica.sync.run().catch(() => {});
    } else {
      notifyOperator(`Не удалось сохранить ссылку: ${String((r as any)?.error ?? 'unknown')}`, 'error');
    }
  }

  function noteToChatText(note: { body: Array<any> }) {
    const lines: string[] = [];
    for (const b of note.body ?? []) {
      if (b?.kind === 'text') lines.push(String(b.text ?? ''));
      if (b?.kind === 'link') {
        if (b.url) lines.push(String(b.url));
        if (b.appLink?.tab) lines.push(`app:${String(b.appLink.tab)}`);
      }
    }
    return lines.join('\n').trim();
  }

  async function sendNoteToChat(note: { body: Array<any> }, recipientUserIds: string[]) {
    if (!authStatus.loggedIn || !canChat) return;
    const recipients = Array.from(new Set((recipientUserIds ?? []).map((x) => String(x).trim()).filter(Boolean)));
    if (recipients.length === 0) {
      notifyOperator('Не выбраны получатели.', 'error');
      return;
    }
    if (chatContext.adminMode) {
      notifyOperator('Нельзя отправить заметку в админ-режиме чата.', 'error');
      return;
    }
    const text = noteToChatText(note);
    const imageFileIds = Array.from(
      new Set((note.body ?? []).filter((b) => b?.kind === 'image' && b?.fileId).map((b) => String(b.fileId))),
    );
    let sentCount = 0;
    let failedCount = 0;
    for (const recipientUserId of recipients) {
      if (text) {
        const sentText = await window.matrica.chat.sendText({ recipientUserId, text }).catch(() => null);
        if (sentText && (sentText as any).ok) sentCount += 1;
        else failedCount += 1;
      }
      for (const fileId of imageFileIds) {
        const downloaded = await window.matrica.files.download({ fileId }).catch(() => null);
        if (!downloaded || !(downloaded as any).ok || !(downloaded as any).localPath) {
          failedCount += 1;
          continue;
        }
        const sentFile = await window.matrica.chat
          .sendFile({ recipientUserId, path: String((downloaded as any).localPath) }) // IPC bridge to main (not express res.sendFile); path is an app-downloaded localPath, server-side authz via fileAccessService — nosemgrep
          .catch(() => null);
        if (sentFile && (sentFile as any).ok) sentCount += 1;
        else failedCount += 1;
      }
    }
    if (!viewMode && sentCount > 0) void window.matrica.sync.run().catch(() => {});
    if (failedCount > 0) {
      notifyOperator(`Частично отправлено: успешно ${sentCount}, с ошибкой ${failedCount}`, 'error');
    } else {
      notifyOperator(`Отправлено: ${sentCount}`);
    }
  }

  const reloadEngine = useCallback(async () => {
    if (!selectedEngineId) return;
    setEngineOpenError('');
    setEngineLoading(true);
    try {
      const d = await window.matrica.engines.get(selectedEngineId);
      setEngineDetails((prev) => (sameEngineDetails(prev, d) ? prev : d));
    } catch (e) {
      setEngineDetails(null);
      setEngineOpenError(`Ошибка загрузки двигателя: ${String(e)}`);
    } finally {
      setEngineLoading(false);
    }
  }, [selectedEngineId]);

  // Latest-value ref for the mount-only sync-progress subscription above.
  const reloadEngineRef = useRef(reloadEngine);
  reloadEngineRef.current = reloadEngine;

  useLiveDataRefresh(
    useCallback(async () => {
      // Через коалесер: импульс приходит и сразу после 'done' синка, и по фокусу окна —
      // без него список сканировался бы дважды подряд.
      // Список при открытой карточке не виден, а скан стоит секунд на слабой машине:
      // его перечитывание здесь — чистый прогрев main-потока. На возврат во вкладку
      // списка срабатывает переходный refresh ниже, свежесть не теряется.
      if (tab !== 'engine') requestEnginesRefresh('live_pulse');
      if (tab === 'engine') await reloadEngine();
    }, [requestEnginesRefresh, reloadEngine, tab]),
    {
      enabled: authStatus.loggedIn && tab === 'engine',
      intervalMs: 12000,
      refreshOnSyncDone: false,
    },
  );

  const prevTabRef = useRef<TabId | null>(null);
  useEffect(() => {
    if (tab === 'engines' && prevTabRef.current !== 'engines' && authStatus.loggedIn) {
      void refreshEngines();
    }
    prevTabRef.current = tab;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetches only on the transition into the engines tab (prevTabRef guard); refreshEngines is stable and deliberately left out of the deps
  }, [tab, authStatus.loggedIn]);

  // Audit page is hidden in client app.

  function triggerEmployeesRefresh() {
    setEmployeesRefreshKey((prev) => prev + 1);
  }


  function recordFatalError(error: Error, info?: React.ErrorInfo | null) {
    const message = error?.message || String(error);
    const stack = error?.stack || info?.componentStack || '';
    setFatalError({ message, stack });
    setFatalOpen(true);
    window.matrica?.log?.send?.('error', `renderer fatal: ${message}\n${stack}`).catch(() => {});
  }

  function formatDuration(ms: number | null | undefined) {
    if (!ms || ms <= 0) return '0:00';
    const totalSec = Math.max(0, Math.round(ms / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${min}:${String(sec).padStart(2, '0')}`;
  }

  const syncTableLabels: Record<string, string> = {
    entity_types: 'Справочники: типы сущностей',
    entities: 'Данные: сущности',
    attribute_defs: 'Справочники: поля и атрибуты',
    attribute_values: 'Данные: значения атрибутов',
    operations: 'Производство: операции',
    audit_log: 'Безопасность: аудит',
    chat_messages: 'Чат: сообщения',
    chat_reads: 'Чат: прочтения',
    user_presence: 'Чат: присутствие',
    notes: 'Заметки',
    note_shares: 'Заметки: доступы',
  };

  const syncServiceLabels: Record<string, string> = {
    schema: 'Сервис: схема и совместимость',
    diagnostics: 'Сервис: диагностика клиента',
    ledger: 'Сервис: ledger',
    sync: 'Сервис: синхронизация',
  };
  const entityTypeLabels: Record<string, string> = {
    engine: 'Двигатели',
    engine_brand: 'Марки двигателей',
    customer: 'Заказчики',
    contract: 'Контракты',
    work_order: 'Наряды',
    workshop: 'Цеха',
    section: 'Участки',
    department: 'Подразделения',
    product: 'Товары',
    service: 'Услуги',
    category: 'Категории',
    employee: 'Сотрудники',
    part: 'Запчасти',
    unit: 'Единицы измерения',
    store: 'Склады',
    engine_node: 'Узлы двигателя',
    link_field_rule: 'Подсказки link-полей',
    tool: 'Инструменты',
    tool_property: 'Свойства инструмента',
    tool_catalog: 'Каталог инструмента',
  };

  function formatSyncActivity(evt: SyncProgressEvent): string | null {
    if (!evt) return null;
    const stageLabel = evt.stage
      ? {
          prepare: 'Подготовка',
          push: 'Отправка изменений',
          pull: 'Получение изменений',
          apply: 'Применение изменений',
          ledger: 'Синхронизация ledger',
          finalize: 'Завершение',
        }[evt.stage] ?? evt.stage
      : '';
    const serviceLabel = evt.service ? syncServiceLabels[evt.service] ?? `Сервис: ${evt.service}` : '';
    const tableLabel = evt.table ? syncTableLabels[String(evt.table)] ?? String(evt.table) : '';
    let breakdownText = '';
    if (evt.breakdown?.entityTypes) {
      const entries = Object.entries(evt.breakdown.entityTypes)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([code, count]) => `${entityTypeLabels[code] ?? code}=${count}`);
      const suffix = Object.keys(evt.breakdown.entityTypes).length > 6 ? ', ...' : '';
      if (entries.length > 0) breakdownText = `по типам: ${entries.join(', ')}${suffix}`;
    }
    const parts = [stageLabel, serviceLabel, tableLabel, evt.detail, breakdownText].filter(
      (v) => !!v && String(v).trim().length > 0,
    ) as string[];
    if (parts.length === 0) return null;
    return parts.join(' • ');
  }

  function pushSyncHistory(prev: Array<{ at: number; text: string }>, text: string) {
    const now = Date.now();
    const list = Array.isArray(prev) ? [...prev] : [];
    const last = list[list.length - 1];
    if (last && last.text === text) {
      last.at = now;
      return list;
    }
    list.push({ at: now, text });
    if (list.length > 6) list.splice(0, list.length - 6);
    return list;
  }

  function renderFullSyncModal() {
    if (!fullSyncUi?.open) return null;
    const pct = fullSyncUi.progress != null ? Math.max(0, Math.min(100, Math.round(fullSyncUi.progress * 100))) : 0;
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.6)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1100,
          padding: 20,
        }}
      >
        <div style={{ width: 'min(560px, 95vw)', background: 'var(--surface)', borderRadius: 14, padding: 16 }}>
          <div style={{ fontWeight: 800, fontSize: 16 }}>Полная синхронизация</div>
          <div style={{ marginTop: 8, color: 'var(--muted)' }}>
            Выполняется полная синхронизация с главной базой предприятия. Пожалуйста дождитесь окончания операции.
          </div>
          <div style={{ marginTop: 12 }}>
            <div
              style={{
                position: 'relative',
                height: 18,
                borderRadius: 999,
                background: '#e2e8f0',
                overflow: 'hidden',
                border: '1px solid rgba(37, 99, 235, 0.35)',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: `${pct}%`,
                  background: '#2563eb',
                  transition: 'width 0.4s ease',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '0 10px',
                  color: '#fff',
                  fontWeight: 700,
                  fontSize: 11,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                }}
              >
                <span>Прогресс: {pct}%</span>
                <span>Осталось ~ {formatDuration(fullSyncUi.etaMs)}</span>
              </div>
            </div>
          </div>
          {fullSyncUi.activity && (
            <div style={{ marginTop: 10, color: 'var(--muted)', fontSize: 12 }}>
              Сейчас: {fullSyncUi.activity}
            </div>
          )}
          {fullSyncUi.history && fullSyncUi.history.length > 1 && (
            <div style={{ marginTop: 8, color: 'var(--muted)', fontSize: 12 }}>
              {fullSyncUi.history.slice().reverse().map((item) => (
                <div key={`${item.at}-${item.text}`}>• {item.text}</div>
              ))}
            </div>
          )}
          {fullSyncUi.error && (
            <div style={{ marginTop: 10, color: 'var(--danger)' }}>
              Ошибка синхронизации: {fullSyncUi.error}
            </div>
          )}
          {fullSyncUi.error && (
            <div style={{ marginTop: 12, display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setFullSyncUi(null)}>
                Закрыть
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Enter закрывает окно приветствия (доп. способ к кнопке «За работу!»).
  useEffect(() => {
    if (!releaseWelcomeUi.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || releaseWelcomeUi.closing) return;
      e.preventDefault();
      void closeReleaseWelcome();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [releaseWelcomeUi.open, releaseWelcomeUi.closing]);

  // Ctrl/Cmd+K — global search palette. Disabled while the welcome window is up.
  useEffect(() => {
    if (!authStatus.loggedIn) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k') return;
      if (releaseWelcomeUi.open) return;
      e.preventDefault();
      setGlobalSearchOpen((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [authStatus.loggedIn, releaseWelcomeUi.open]);

  async function closeReleaseWelcome() {
    setReleaseWelcomeUi((prev) => ({ ...prev, closing: true }));
    try {
      await window.matrica.settings.releaseWelcomeAcknowledge();
    } catch {
      // ignore and still close locally
    } finally {
      setReleaseWelcomeUi((prev) => ({ ...prev, open: false, closing: false }));
    }
  }

  function renderReleaseWelcomeModal() {
    if (!releaseWelcomeUi.open || !releaseWelcomeUi.content) return null;
    const c = releaseWelcomeUi.content;
    // Только построчный список новинок + завершающая строка-подсказка. Подробная проза
    // (`intro`) намеренно не показывается: рядом со списком она читалась как второй,
    // дублирующий текст.
    const teleprompterItems = [
      ...c.highlights.map((item) => ({ kind: 'highlight' as const, text: item })),
      { kind: 'outro' as const, text: c.outro },
    ];
    const releaseLabel = c.releaseLabel || (releaseWelcomeUi.currentVersion ? `v${releaseWelcomeUi.currentVersion}` : 'MatricaRMZ');
    return (
      <div className={`release-welcome-overlay release-welcome-overlay--${releaseWelcomeUi.variant}`}>
        <ReleaseWelcomeDecor variant={releaseWelcomeUi.variant} logoDataUrl={releaseWelcomeUi.logoDataUrl} />
        <div className="release-welcome-card">
          <div className="release-welcome-topbar">
            {hasSupportContact(releaseWelcomeUi.supportContact) ? (
              <div className="release-welcome-support">
                <span className="release-welcome-support-icon" aria-hidden="true">📞</span>
                <div className="release-welcome-support-text">
                  <div className="release-welcome-support-title">Техподдержка</div>
                  {releaseWelcomeUi.supportContact.phone ? (
                    <div className="release-welcome-support-phone">{releaseWelcomeUi.supportContact.phone}</div>
                  ) : null}
                  {releaseWelcomeUi.supportContact.person ? (
                    <div className="release-welcome-support-person">{releaseWelcomeUi.supportContact.person}</div>
                  ) : null}
                </div>
              </div>
            ) : null}
            <div className="release-welcome-badge">Обновление {releaseLabel}</div>
          </div>
          {c.epigraph ? (
            <blockquote className="release-welcome-epigraph">«{c.epigraph}»</blockquote>
          ) : (
            <h2 className="release-welcome-title">{c.title}</h2>
          )}
          <div className="release-welcome-subheading">
            <span className="release-welcome-subheading-icon" aria-hidden="true">✨</span>
            <span>Что нового в программе</span>
          </div>
          {/* Кнопка закрытия — НАД текстом: на низких экранах она не уезжает за край,
              остаётся доступной даже если список «что нового» не влез. Enter — тоже закрывает. */}
          <div className="release-welcome-actions">
            <Button
              size="lg"
              onClick={() => void closeReleaseWelcome()}
              disabled={releaseWelcomeUi.closing}
              style={{
                minHeight: 48,
                minWidth: 240,
                fontSize: 18,
                padding: '10px 22px',
                fontWeight: 800,
                letterSpacing: 0.2,
                boxShadow: '0 12px 28px rgba(37, 99, 235, 0.42)',
              }}
            >
              {releaseWelcomeUi.closing ? 'Закрываю...' : 'За работу! (Enter)'}
            </Button>
          </div>
          <div className="release-welcome-teleprompter-shell">
            <div className="release-welcome-teleprompter-glow release-welcome-teleprompter-glow--one" />
            <div className="release-welcome-teleprompter-glow release-welcome-teleprompter-glow--two" />
            {/* Текст стоит сразу и никуда не едет: оператор не ждёт, пока текст уедет.
                Прокрутка осталась запасным путём — если строк всё же больше, чем влезло. */}
            <div className="release-welcome-teleprompter-viewport">
              <div className="release-welcome-teleprompter-sequence">
                {teleprompterItems.map((item, idx) => (
                  <div
                    key={`${idx}-${item.text}`}
                    className={
                      item.kind === 'highlight'
                        ? 'release-welcome-teleprompter-item release-welcome-teleprompter-item--highlight'
                        : 'release-welcome-teleprompter-item'
                    }
                  >
                    {renderReleaseWelcomeLine(item.text, item.kind === 'highlight')}
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="release-welcome-meta">
            {releaseWelcomeUi.previousVersion
              ? `Прошлая версия здесь: v${releaseWelcomeUi.previousVersion} → теперь ${releaseLabel}`
              : 'Добро пожаловать в MatricaRMZ!'}
          </div>
        </div>
      </div>
    );
  }

  /**
   * Тихое сообщение об обновлении (владелец 08.11.2026): «вышло обновление, нажмите
   * ‹Перезапуск›». Модалки «Установить сейчас / Позже» больше нет — она выскакивала
   * посреди работы и пугала: программа якобы собирается перезагрузиться сама.
   *
   * Ничего не теряется: установщик уже записан отложенным (`queuePendingUpdate`) и применится
   * при следующем запуске, а кнопка «Перезапуск» в шапке ставит его сразу. Сообщаем один раз
   * на версию — иначе плашка мигала бы на каждом событии состояния.
   */

  function renderCardCloseModal() {
    if (!cardCloseModalOpen) return null;
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.6)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1200,
          padding: 20,
        }}
      >
        <div style={{ width: 'min(560px, 95vw)', background: 'var(--surface)', borderRadius: 14, padding: 16 }}>
          <div style={{ fontWeight: 800, fontSize: 16 }}>
            {cardClosePaneCount > 1 ? `Закрываются ${cardClosePaneCount} карточки` : 'Карточка закрывается'}
          </div>
          <div style={{ marginTop: 8, color: 'var(--muted)' }}>
            {cardClosePaneCount > 1
              ? 'В обеих панелях есть несохранённые изменения. Сохранить все или отклонить все?'
              : cardCloseSupportsDraft
                ? 'В карточке есть несохранённые изменения. Сохранить их, отклонить или оставить черновик для восстановления позже?'
                : 'Сохранить изменения в карточке?'}
          </div>
          <div style={{ marginTop: 10, color: 'var(--muted)' }}>
            {cardClosePaneCount > 1
              ? 'Пока не выберете действие, изменения не сохраняются, карточки остаются открытыми.'
              : cardCloseSupportsDraft
                ? `Если не выбрать действие, изменения останутся черновиком через ${cardCloseCountdown} сек.`
                : 'Пока не выберете действие, изменения не сохраняются, карточка остаётся открытой.'}
          </div>
          {cardCloseLabels.length > 0 ? (
            <ul data-card-close-list style={{ marginTop: 10, marginBottom: 0, paddingLeft: 20 }}>
              {cardCloseLabels.map((label, i) => (
                <li key={i} style={{ fontWeight: 600 }}>
                  {label}
                </li>
              ))}
            </ul>
          ) : null}
          {cardCloseStatus ? <div style={{ marginTop: 8, color: 'var(--danger)' }}>{cardCloseStatus}</div> : null}
          <div style={{ marginTop: 14, display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            {/* Третий выход (владелец 08.09.2026): не решать вслепую, а пойти и посмотреть.
                Закрытие программы при этом отменяется — окно остаётся открытым. */}
            <Button variant="ghost" data-card-close-goto onClick={cancelCardCloseAndGoBack}>
              Перейти в карточку
            </Button>
            <Button tone="danger" variant="ghost" onClick={() => void finalizeCardClose('discard')}>
              {cardClosePaneCount > 1 ? 'Не сохранять все' : 'Не сохранять'}
            </Button>
            {cardCloseSupportsDraft && cardClosePaneCount === 1 ? (
              <Button variant="ghost" onClick={() => void finalizeCardClose('keepDraft')}>
                Оставить черновик
              </Button>
            ) : null}
            <Button variant="ghost" tone="success" onClick={() => void finalizeCardClose('save')}>
              {cardClosePaneCount > 1 ? 'Сохранить все' : 'Сохранить'}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  function renderAppCloseSyncOverlay() {
    if (!appCloseSyncing) return null;
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.6)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1300,
          padding: 20,
        }}
      >
        <div style={{ width: 'min(420px, 90vw)', background: 'var(--surface)', borderRadius: 14, padding: 20, textAlign: 'center' }}>
          <div style={{ fontWeight: 800, fontSize: 16 }}>Синхронизация с сервером…</div>
          <div style={{ marginTop: 8, color: 'var(--muted)' }}>
            Отправляем несохранённые изменения на сервер. Программа закроется автоматически.
          </div>
        </div>
      </div>
    );
  }

  function renderRecoveryModal() {
    if (!recoveryDrafts || recoveryDrafts.length === 0) return null;
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.6)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1200,
          padding: 20,
        }}
      >
        <div style={{ width: 'min(620px, 95vw)', maxHeight: '80vh', overflow: 'auto', background: 'var(--surface)', borderRadius: 14, padding: 16 }}>
          <div style={{ fontWeight: 800, fontSize: 16 }}>Восстановление несохранённых карточек</div>
          <div style={{ marginTop: 8, color: 'var(--muted)' }}>
            Найдены несохранённые изменения (после сбоя или закрытия без сохранения). Восстановить карточку или отклонить черновик?
          </div>
          <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {recoveryDrafts.map((d) => (
              <div
                key={d.id}
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 10, background: 'var(--surface-2, rgba(148,163,184,0.12))' }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {d.title?.trim() || `Черновик ${d.cardId.slice(0, 8)}…`}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    изменён {new Date(d.updatedAt).toLocaleString('ru-RU')}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  tone="success"
                  onClick={() => restoreDraft(d)}
                  disabled={!DRAFT_OPENABLE_CARD_TYPES.includes(d.cardType)}
                >
                  Восстановить
                </Button>
                <Button variant="ghost" tone="danger" onClick={() => void discardDraft(d)}>
                  Отклонить
                </Button>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button variant="ghost" onClick={() => setRecoveryDrafts(null)}>
              Позже
            </Button>
            <Button variant="primary" onClick={openDraftsTab} data-open-drafts-tab>
              Разобрать черновики
            </Button>
          </div>
        </div>
      </div>
    );
  }

  function renderFatalModal() {
    if (!fatalOpen || !fatalError) return null;
    const details = `${fatalError.message}\n${fatalError.stack ?? ''}`.trim();
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.6)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: 20,
        }}
      >
        <div style={{ width: 'min(640px, 95vw)', background: 'var(--surface)', borderRadius: 14, padding: 16 }}>
          <div style={{ fontWeight: 800, fontSize: 16 }}>Ошибка интерфейса</div>
          <div style={{ marginTop: 8, color: 'var(--muted)' }}>
            Произошла ошибка. Скопируйте текст и отправьте разработчику.
          </div>
          <pre
            style={{
              marginTop: 12,
              padding: 10,
              borderRadius: 10,
              background: 'var(--input-bg)',
              border: '1px solid var(--border)',
              maxHeight: 240,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              fontSize: 12,
            }}
          >
            {details || 'Нет подробностей.'}
          </pre>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <Button
              onClick={() => {
                void navigator.clipboard?.writeText(details);
              }}
            >
              Скопировать для разработчика
            </Button>
            {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                «Закрыть» — в одной группе с кнопками окна, не у правого края. */}
            <Button variant="ghost" onClick={() => setFatalOpen(false)}>
              Закрыть
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const quickStartRatings = useMemo(
    () => projectQuickStartRatings(quickStartScores),
    [quickStartScores],
  );

  // Card remount key: id + v2-эпоха (см. v2CardEpoch). В v1 эпоха константна —
  // поведение key={id} байт-в-байт.
  const cardKey = (id: string) => `${id}::${v2CardEpoch}`;

  // ── Split: рендер второй (правой) панели по (kind, entityId) ────────────────────
  // Параметризованный рендерер: те же detail-страницы, что и в primary, но по произвольному
  // id и со своим close-ref (registerSecondaryCardCloseActions) и onClose=closeSecondaryCard.
  // engine — единственная не-self-load карточка (нужен готовый объект secondaryEngineDetails).
  function renderSecondaryCard(): React.ReactNode {
    const card = v2SecondaryCard;
    if (!card) return null;
    const id = card.entityId;
    const k = `${card.kind}:${id}:${v2SecondaryEpoch}`;
    const reg = registerSecondaryCardCloseActions;
    const close = closeSecondaryCard;
    switch (card.kind) {
      case 'engine':
        if (secondaryEngineLoading || !secondaryEngineDetails) {
          return <div style={{ padding: 16, color: 'var(--muted)' }}>{secondaryEngineLoading ? 'Загрузка карточки двигателя…' : 'Нет данных для отображения.'}</div>;
        }
        return (
          <EngineDetailsPage
            key={k}
            engineId={id}
            engine={secondaryEngineDetails}
            onReload={() => loadSecondaryEngine(id)}
            onEngineUpdated={async () => { await refreshEngines(); await loadSecondaryEngine(id); }}
            canEditEngines={caps.canEditEngines}
            currentUserId={String(authStatus.user?.id ?? '')}
            currentUserRole={userRole}
            canViewOperations={caps.canViewOperations}
            canEditOperations={caps.canEditOperations}
            canEditWorkSheets={caps.canEditWorkSheets}
            canPrintEngineCard={caps.canPrintReports}
            canViewMasterData={caps.canViewMasterData}
            canEditMasterData={caps.canEditMasterData}
            canViewNomenclature={caps.canViewNomenclature}
            canExportReports={caps.canExportReports}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            canViewAudit={canViewAudit}
            canConfirmEngineDisassemble={caps.canConfirmEngineDisassemble}
            canAssemblyReturn={caps.canAssemblyReturn}
            canPostWarehouseDocs={caps.canPostWarehouseDocs}
            canEditWarehouseDocs={caps.canEditWarehouseDocs}
            onOpenStockDocument={openStockDocument}
            currentUserProfile={currentUserProfile ? { fullName: currentUserProfile.fullName, position: currentUserProfile.position } : null}
            registerCardCloseActions={reg}
            requestClose={close}
            onOpenEngine={(x: string) => void openEngine(x)}
            onOpenEngineReclamation={(x: string) => void openEngine(x, { initialTab: 'reclamation' })}
            initialTab="main"
            onOpenEngineBrand={openEngineBrand}
            onOpenCounterparty={openCounterparty}
            onOpenContract={openContract}
            onOpenSupplyRequest={openRequest}
            canCreateSupplyRequest={caps.canCreateSupplyRequests && caps.canEditSupplyRequests}
            canCreateWorkOrder={caps.canCreateWorkOrders}
            onOpenWorkOrder={(x: string) => void openWorkOrder(x)}
            onOpenWorkSheet={(id: string, title?: string) => void openWorkSheet(id, title ? { title } : undefined)}
            onClose={close}
          />
        );
      case 'engine_brand':
        return (
          <EngineBrandDetailsPage key={k} brandId={id} canEdit={caps.canEditMasterData} canViewParts={caps.canViewParts} canCreateParts={caps.canCreateParts} canEditParts={caps.canEditParts} canViewMasterData={caps.canViewMasterData} onOpenPart={openPart} canViewFiles={caps.canViewFiles} canUploadFiles={caps.canUploadFiles} onOpenContract={openContract} registerCardCloseActions={reg} requestClose={close} onClose={close} />
        );
      case 'engine_brand_group':
        return <EngineBrandGroupDetailsPage key={k} groupId={id} canEdit={caps.canEditMasterData} canViewMasterData={caps.canViewMasterData} onClose={close} />;
      case 'request':
        return (
          <SupplyRequestDetailsPage key={k} id={id} canEdit={caps.canEditSupplyRequests} canSign={caps.canSignSupplyRequests} canApprove={caps.canApproveSupplyRequests} canAccept={caps.canAcceptSupplyRequests} canFulfill={caps.canFulfillSupplyRequests} canPrint={caps.canPrintSupplyRequests} canViewMasterData={caps.canViewMasterData} canEditMasterData={caps.canEditMasterData} canViewFiles={caps.canViewFiles} canUploadFiles={caps.canUploadFiles} userPosition={currentUserProfile?.position ?? null} userRole={authStatus.user?.role ?? null} userDepartmentId={currentUserProfile?.sectionId ?? null} registerCardCloseActions={reg} requestClose={close} onOpenProduct={openProduct} onOpenService={openService} onOpenNomenclature={openNomenclature} onOpenPart={openPart} onClose={close} />
        );
      case 'work_order':
        return (
          <WorkOrderDetailsPage key={k} id={id} canEdit={caps.canEditWorkOrders} canEditMasterData={caps.canEditMasterData} canEditServices={caps.canEditServices} canCreateParts={caps.canCreateParts} canCreateEmployees={caps.canManageEmployees} canCloseWorkOrders={caps.canCloseWorkOrders} canApproveAssemblyShortage={caps.canApproveAssemblyShortage} canEditWorkshopRepairTemplates={caps.canEditWorkshopRepairTemplates} canEditWorkOrderTemplates={caps.canEditWorkOrderTemplates} canChangeWorkOrderNumber={userRole === 'superadmin'} registerCardCloseActions={reg} requestClose={close} onOpenPart={openPart} onOpenEngine={openEngine} onOpenService={openService} onOpenEmployee={openEmployee} onOpenWorkOrder={(workOrderId: string) => { void openWorkOrder(workOrderId); }} onClose={close} />
        );
      case 'contract':
        return (
          <ContractDetailsPage key={k} contractId={id} canEdit={caps.canEditContracts} canEditMasterData={caps.canEditMasterData} canViewFiles={caps.canViewFiles} canUploadFiles={caps.canUploadFiles} canViewAudit={canViewAudit} currentUserId={String(authStatus.user?.id ?? '')} registerCardCloseActions={reg} requestClose={close} onClose={close} onOpenCounterparty={openCounterparty} onOpenEngine={openEngine} onOpenPart={openPart} onOpenEngineBrand={openEngineBrand} />
        );
      case 'counterparty':
        return (
          <CounterpartyDetailsPage key={k} counterpartyId={id} canEdit={caps.canEditContracts} canViewFiles={caps.canViewFiles} canUploadFiles={caps.canUploadFiles} onOpenContract={openContract} registerCardCloseActions={reg} requestClose={close} onClose={close} />
        );
      // Во второй панели этап работ открывается только существующий: новый заводится
      // раздвижной строкой в списке, а `isNew` подняло бы пустую карточку без записи.
      case 'work_sheet':
        return (
          <WorkSheetDetailsPage key={k} rowId={id} isNew={false} initialTypeCode={null} canEdit={caps.canEditWorkSheets} engines={engines} workshops={workSheetWorkshops} onOpenEngine={(eid: string) => void openEngine(eid)} registerCardCloseActions={reg} onClose={close} />
        );
      case 'employee':
        return (
          <EmployeeDetailsPage key={k} employeeId={id} canEdit={caps.canManageEmployees} canEditPosition={caps.canEditEmployeePositions} canEditSizes={caps.canEditEmployeeSizes} canViewFiles={caps.canViewFiles} canUploadFiles={caps.canUploadFiles} canManageUsers={caps.canManageUsers} onAccessChanged={triggerEmployeesRefresh} me={authStatus.user} registerCardCloseActions={reg} requestClose={close} onOpenEmployee={openEmployee} onOpenPpeCard={openPpeCardEmployee} onOpenCounterparty={openCounterparty} onOpenContract={openContract} onOpenByCode={openByCode} onClose={close} />
        );
      case 'product':
        return (
          <SimpleMasterdataDetailsPage key={k} title="Карточка товара" entityId={id} ownerType="product" typeCode="product" canEdit={caps.canEditMasterData} canViewFiles={caps.canViewFiles} canUploadFiles={caps.canUploadFiles} registerCardCloseActions={reg} requestClose={close} onOpenCustomer={openCounterparty} onOpenEntity={(pid: string) => void openProduct(pid)} onClose={close} />
        );
      case 'service':
        return (
          <SimpleMasterdataDetailsPage key={k} title="Карточка услуги" entityId={id} ownerType="service" typeCode="service" canEdit={caps.canEditServices} canViewFiles={caps.canViewFiles} canUploadFiles={caps.canUploadFiles} registerCardCloseActions={reg} requestClose={close} onOpenCustomer={openCounterparty} onOpenEntity={(sid: string) => void openService(sid)} onClose={close} />
        );
      case 'nomenclature_item':
        return (
          <NomenclatureDetailsPage key={k} id={id} canEdit={caps.canEditNomenclature} canEditPartFields={caps.canEditMasterData} canViewFiles={caps.canViewFiles} canUploadFiles={caps.canUploadFiles} onOpenCustomer={openCounterparty} onOpenContract={openContract} onOpenEngineBrand={openEngineBrand} onOpenByCode={openByCode} onClose={close} />
        );
      case 'tool':
        return (
          <ToolDetailsPage key={k} toolId={id} canEdit={caps.canEditMasterData} canCreateEmployees={caps.canManageEmployees} canViewFiles={caps.canViewFiles} canUploadFiles={caps.canUploadFiles} registerCardCloseActions={reg} requestClose={close} onOpenToolProperty={openToolProperty} onOpenEmployee={openEmployee} onBack={close} />
        );
      case 'tool_property':
        return (
          <ToolPropertyDetailsPage key={k} id={id} canEdit={caps.canEditMasterData} registerCardCloseActions={reg} requestClose={close} onBack={close} />
        );
      case 'engine_assembly_bom_item':
        return <EngineAssemblyBomDetailsPage key={k} id={id} canEdit={caps.canEditMasterData} onClose={close} registerCardCloseActions={reg} />;
      case 'stock_document':
        return <StockDocumentDetailsPage key={k} id={id} canEdit={caps.canEditWarehouseDocs} canRevert={caps.canRevertMovements} canCreateParts={caps.canCreateParts} onOpenCounterparty={openCounterparty} onOpenEngine={openEngine} onOpenWorkOrder={openWorkOrder} onOpenNomenclature={openNomenclature} onOpenWarehouse={() => setTab('warehouse_locations')} onClose={close} />;
      case 'report_preset':
        return <ReportPresetPage key={k} presetId={id as ReportPresetId} canExport={caps.canExportReports} userId={authStatus.user?.id ?? ''} initialFilters={initialFiltersFor(id as ReportPresetId)} onBack={close} onOpenWorkOrder={openWorkOrder} onOpenSupplyRequest={(x: string, payload: unknown) => void openRequest(x, { initialPayload: payload as SupplyRequestPayload })} engines={engines} onOpenEngine={(x: string) => void openEngine(x)} />;
      default:
        return <div style={{ padding: 16, color: 'var(--muted)' }}>Этот вид карточки нельзя открыть во второй панели.</div>;
    }
  }

  // V2 shell reuses the same page chain: render the content of an arbitrary tab id.
  // v1 passes the single `tab`; v2 calls this separately for the lists column and the
  // workspace column. Body = the original {tab === 'x' && ...} chain with tab -> t.
  const renderTabContent = (t: TabId): React.ReactNode => (
    <>

        {t === 'history' && authStatus.loggedIn && (
          <HistoryPage
            meUserId={authStatus.user?.id ?? ''}
            recentVisits={recentVisits}
            quickStartRatings={quickStartRatings}
            desktopShortcuts={liveDesktopShortcuts}
            onRemoveShortcut={(id: string) => setDesktopUi((prev) => desktopMoveToTrash(prev, id, Date.now()))}
            onNavigate={(link: ChatDeepLinkPayload) => {
              void navigateDeepLink(link);
            }}
            onOpenNotes={(noteId?: string | null) => openNoteFromHistory(noteId)}
            onOpenChat={() => openChatFromHistory()}
          />
        )}

        {/* Единый список этапов (план unified-repair-stages, шаг 7): страница — сводка
            для просмотра/фильтров/печати, заполнение — только в карточке двигателя.
            read-only режим страницы уже умеет всё нужное: щелчок открывает карточку
            этапа, кнопка «Добавить» прячется, редактор не открывается. */}
        {t === 'work_sheets' && (
          <WorkSheetsPage
            canManageTypes={caps.canEditWorkSheetTypes}
            canManageStageTemplates={caps.canEditRepairStageTemplates}
            engines={engines}
            onOpenEngine={(id: string) => void openEngine(id)}
            onOpenSheet={(id: string, opts?: { isNew?: boolean; typeCode?: string | null; title?: string }) => void openWorkSheet(id, opts)}
            onWorkshopsLoaded={setWorkSheetWorkshops}
          />
        )}
        {t === 'production_program' && (
          <ProductionProgramPage
            engines={engines}
            canEdit={caps.canEditProductionProgram}
            canEditStages={caps.canEditWorkSheets}
            canEditSignatureTemplates={caps.canEditProductionProgram}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            canDeleteFiles={caps.canDeleteFiles}
            onOpenEngine={(id: string) => void openEngine(id)}
          />
        )}
        {t === 'work_sheet' && selectedWorkSheetId && (
          <WorkSheetDetailsPage
            key={cardKey(selectedWorkSheetId)}
            rowId={selectedWorkSheetId}
            isNew={workSheetIsNew}
            initialTypeCode={workSheetInitialType}
            canEdit={caps.canEditWorkSheets}
            engines={engines}
            workshops={workSheetWorkshops}
            onOpenEngine={(id: string) => void openEngine(id)}
            registerCardCloseActions={registerCardCloseActions}
            // Иначе режим «новый» живёт вечно: после «Сохранить» карточка
            // перечитывала себя в ветке isNew (= новая пустая форма), и оператор
            // видел «Сохранено» поверх стёртых полей (жалоба 10.10.2026).
            onSaved={() => setWorkSheetIsNew(false)}
            onClose={() => {
              setSelectedWorkSheetId(null);
              setTab('work_sheets');
            }}
          />
        )}
        {t === 'work_sheet' && !selectedWorkSheetId && (
          <div style={{ color: 'var(--muted)' }}>Выберите этап работ из списка.</div>
        )}
        {t === 'engine_rmz_numbers' && <EngineRmzNumbersPage onOpenEngine={(x: string) => void openEngine(x)} />}
        {t === 'engine_visits' && <EngineVisitsPage onOpenEngine={(x: string) => void openEngine(x)} />}
        {t === 'part_instances' && <PartInstancesPage onOpenEngine={(x: string) => void openEngine(x)} />}
        {t === 'part_lots' && <PartLotsPage />}

        {/* Изделия (продукция) — свой раздел рядом с двигателями (заказ владельца
            09.12.2026). Список читает локальную реплику карточек изделий, карточка —
            свои этапы; принадлежность выводится из договора. */}
        {t === 'product_items' && <ProductItemsPage onOpen={(id: string) => void openProductItem(id)} />}
        {t === 'product_item' && selectedProductItemId && (
          <ProductItemDetailsPage
            key={cardKey(selectedProductItemId)}
            productId={selectedProductItemId}
            canEdit={caps.canEditProducts}
            onClose={() => {
              setSelectedProductItemId(null);
              setTab('product_items');
            }}
          />
        )}

        {t === 'file_search' && <FileSearchPage canEdit={caps.canEditEngines} />}

        {t === 'engines' && (
          <EnginesPage
            engines={engines}
            onRefresh={refreshEngines}
            onOpen={openEngine}
            onCreate={async () => {
              try {
                const r = await window.matrica.engines.create();
                await refreshEngines();
                await openEngine(r.id);
              } catch (e) {
                const message = String(e ?? '');
                notifyOperator(`Ошибка создания двигателя: ${message}`, 'error');
              }
            }}
            canCreate={caps.canEditEngines}
            canViewMasterData={caps.canViewMasterData}
            canEditMasterData={caps.canEditMasterData}
            // Право справочника номенклатуры (`erp.dictionary.view`) — приём изделия
            // выбирает позицию номенклатуры (Э5.2).
            canViewNomenclature={caps.canViewNomenclature}
            canEditProductionProgram={caps.canEditProductionProgram}
            // Право записи этапа ремонта (промт КАРМАНА #168): те же два кода, что у
            // карточки двигателя, — гейт считает страница доменным `canWriteRepairHistory`.
            canEditWorkSheets={caps.canEditWorkSheets}
            canEditOperations={caps.canEditOperations}
            onNotify={notifyOperator}
            // Шаблоны фильтров списка живут в профиле оператора (промт КАРМАНА #181).
            userId={authStatus.user?.id ?? ''}
            {...(caps.canCreateWorkOrders
              ? {
                  onCreateAssemblyOrder: (engine: EngineListItem) => {
                    // Тема D: deferred-create сборочного наряда для двигателя из ПКМ-меню
                    // (backend не трогаем — строка/номер материализуются на первом сохранении).
                    void (async () => {
                      try {
                        // Гейт дублей — ДО create(): на двигатель с действующим сборочным нарядом
                        // карточка не открывается вовсе, оператору предлагается открыть прежний.
                        const gate = await checkAssemblyDuplicate({
                          engineId: engine.id,
                          engineLabel: formatEngineGateLabel(engine),
                          pickChoice,
                        });
                        if (gate.action === 'cancel') return;
                        if (gate.action === 'open') {
                          await openWorkOrder(gate.workOrderId);
                          return;
                        }
                        const r = await window.matrica.workOrders.create();
                        if (!r.ok) {
                          notifyOperator(`Ошибка создания наряда: ${r.error}`, 'error');
                          return;
                        }
                        await openWorkOrder(r.id, {
                          initialPayload: { ...r.payload, workOrderKind: WorkOrderKind.Assembly, assemblyEngineId: engine.id },
                        });
                      } catch (e) {
                        notifyOperator(`Ошибка создания наряда: ${String(e ?? '')}`, 'error');
                      }
                    })();
                  },
                }
              : {})}
          />
        )}

        {t === 'engine_brands' && (
          <EngineBrandsPage
            onOpen={openEngineBrand}
            canCreate={caps.canEditMasterData}
            canViewMasterData={caps.canViewMasterData}
          />
        )}

        {t === 'engine_brand_groups' && (
          <EngineBrandGroupsPage
            onOpen={openEngineBrandGroup}
            canCreate={caps.canEditMasterData}
            canViewMasterData={caps.canViewMasterData}
          />
        )}

        {t === 'engine_brand_group' && selectedEngineBrandGroupId && (
          <EngineBrandGroupDetailsPage
            key={cardKey(selectedEngineBrandGroupId)}
            groupId={selectedEngineBrandGroupId}
            canEdit={caps.canEditMasterData}
            canViewMasterData={caps.canViewMasterData}
            onClose={() => {
              setSelectedEngineBrandGroupId(null);
              setTabState('engine_brand_groups');
            }}
          />
        )}

        {t === 'workshops' && (
          <MasterdataWorkshopsPage
            canManage={caps.canManageWorkshops}
            canEditRepairTemplates={caps.canEditWorkshopRepairTemplates}
          />
        )}

        {t === 'warehouses_admin' && (
          <WarehouseLocationsAdminPage
            canManage={caps.canManageWarehouseLocations}
            onOpenWorkshops={() => setTab('workshops')}
          />
        )}

        {t === 'warehouse_locations' && (
          <WarehouseLocationsPage
            onOpenReport={(presetId: string) =>
              setTab(presetId === 'part_movement_journal' ? 'reports' : t)
            }
          />
        )}

        {t === 'contracts' && (
          <ContractsPage
            onOpen={openContract}
            canCreate={caps.canEditContracts}
            canDelete={caps.canEditContracts}
          />
        )}

        {t === 'counterparties' && (
          <CounterpartiesPage
            onOpen={openCounterparty}
            canCreate={caps.canEditContracts}
            canDelete={caps.canEditContracts}
            canViewMasterData={caps.canViewMasterData}
          />
        )}

        {t === 'requests' && (
          <SupplyRequestsPage
            onOpen={openRequest}
            canCreate={caps.canCreateSupplyRequests}
          />
        )}

        {t === 'work_orders' && (
          <WorkOrdersPage
            onOpen={openWorkOrder}
            canCreate={caps.canCreateWorkOrders}
            canDelete={caps.canEditWorkOrders}
            onOpenReport={() => openReportPreset('work_orders_report')}
          />
        )}

        {t === 'work_order_templates' && (
          <WorkOrderTemplatesPage canEdit={caps.canEditWorkOrderTemplates} />
        )}

        {t === 'services' && (
          <ServicesPage
            onOpen={(id: string) => openService(id, { from: 'services' })}
            onOpenNomenclatureCatalog={() => setTab('nomenclature')}
            onCreateDeferred={() => void openService(crypto.randomUUID(), { from: 'services' })}
            canCreate={caps.canEditServices}
            canDelete={caps.canEditMasterData}
            canViewMasterData={caps.canViewMasterData}
          />
        )}

        {t === 'service_price_orders' && (
          <ServicePriceOrdersPage canEdit={caps.canEditNomenclature} onOpenService={(id: string) => openService(id, { from: 'service_price_orders' })} />
        )}

        {t === 'ppe_norms' && (
          <PpeNormsPage
            canEdit={caps.canEditNomenclature}
            onOpenNomenclature={(id: string) => openNomenclature(id, { from: 'ppe_norms' })}
          />
        )}

        {t === 'ppe_groups' && (
          <PpeGroupsPage canEdit={caps.canEditNomenclature} />
        )}

        {t === 'ppe_collective' && (
          <PpeCollectivePage canEdit={caps.canEditNomenclature} canIssue={caps.canPostWarehouseDocs} />
        )}

        {t === 'ppe_import' && (
          <PpeImportPage canEdit={caps.canEditNomenclature} />
        )}

        {t === 'ppe_cards' && (
          <PpeCardsPage onOpen={(employeeId: string) => void openPpeCardEmployee(employeeId)} />
        )}

        {t === 'ppe_card' && selectedPpeCardEmployeeId && (
          <PpeCardDetailsPage
            key={cardKey(selectedPpeCardEmployeeId)}
            employeeId={selectedPpeCardEmployeeId}
            canEdit={caps.canEditNomenclature}
            canIssue={caps.canPostWarehouseDocs}
            canEditEmployee={caps.canManageEmployees}
            canEditSizes={caps.canEditEmployeeSizes}
            canEditSharedTemplates={caps.canEditSharedPrintForms}
            onOpenEmployee={openEmployee}
            onBack={() => setTab('ppe_cards')}
          />
        )}

        {t === 'ppe_stock' && (
          <PpeStockPage canPost={caps.canPostWarehouseDocs} />
        )}

        {t === 'ppe_reports' && (
          <PpeReportsPage onOpen={(presetId: ReportPresetId) => void openReportPreset(presetId)} />
        )}

        {t === 'ppe_vacations' && (
          <PpeVacationSchedulePage canEdit={caps.canEditNomenclature} />
        )}

        {t === 'services_by_brand' && (
          <ServicesByBrandPage
            canEdit={caps.canEditServices}
            canView={caps.canViewMasterData}
            onOpenService={(id: string) => openService(id, { from: 'services_by_brand' })}
          />
        )}

        {t === 'engine' && selectedEngineId && engineDetails && (
          <EngineDetailsPage
            key={cardKey(selectedEngineId)}
            engineId={selectedEngineId}
            engine={engineDetails}
            onReload={reloadEngine}
            onEngineUpdated={async () => {
              await refreshEngines();
              await reloadEngine();
            }}
            canEditEngines={caps.canEditEngines}
            currentUserId={String(authStatus.user?.id ?? '')}
            currentUserRole={userRole}
            canViewOperations={caps.canViewOperations}
            canEditOperations={caps.canEditOperations}
            canEditWorkSheets={caps.canEditWorkSheets}
            canPrintEngineCard={caps.canPrintReports}
            canViewMasterData={caps.canViewMasterData}
            canEditMasterData={caps.canEditMasterData}
            canViewNomenclature={caps.canViewNomenclature}
            canExportReports={caps.canExportReports}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            canViewAudit={canViewAudit}
            canConfirmEngineDisassemble={caps.canConfirmEngineDisassemble}
            canAssemblyReturn={caps.canAssemblyReturn}
            canPostWarehouseDocs={caps.canPostWarehouseDocs}
            canEditWarehouseDocs={caps.canEditWarehouseDocs}
            onOpenStockDocument={openStockDocument}
            currentUserProfile={currentUserProfile ? { fullName: currentUserProfile.fullName, position: currentUserProfile.position } : null}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onOpenEngine={(id: string) => void openEngine(id)}
            onOpenEngineReclamation={(id: string) => void openEngine(id, { initialTab: 'reclamation' })}
            initialTab={engineInitialTab}
            onOpenEngineBrand={openEngineBrand}
            onOpenCounterparty={openCounterparty}
            onOpenContract={openContract}
            onOpenSupplyRequest={openRequest}
            canCreateSupplyRequest={caps.canCreateSupplyRequests && caps.canEditSupplyRequests}
            canCreateWorkOrder={caps.canCreateWorkOrders}
            onOpenWorkOrder={(id: string) => void openWorkOrder(id)}
            onClose={() => {
              setSelectedEngineId(null);
              setEngineDetails(null);
              setTabState('engines');
              void refreshEngines();
            }}
          />
      )}

        {t === 'engine_brand' && selectedEngineBrandId && (
          <EngineBrandDetailsPage
            key={cardKey(selectedEngineBrandId)}
            brandId={selectedEngineBrandId}
            canEdit={caps.canEditMasterData}
            canViewParts={caps.canViewParts}
            canCreateParts={caps.canCreateParts}
            canEditParts={caps.canEditParts}
            canViewMasterData={caps.canViewMasterData}
            onOpenPart={openPart}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onClose={() => {
              setSelectedEngineBrandId(null);
              setTabState('engine_brands');
            }}
          />
        )}
        {t === 'engine' && selectedEngineId && !engineDetails && (
          <div style={{ padding: 16, border: '1px solid #e5e7eb', borderRadius: 12 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Карточка двигателя</div>
            {engineLoading ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: '#6b7280', marginBottom: 12 }}>
                <span className="mx-spinner" style={{ width: 24, height: 24 }} aria-hidden="true" />
                Загрузка карточки...
              </div>
            ) : (
              <div style={{ color: '#6b7280', marginBottom: 12 }}>{engineOpenError || 'Нет данных для отображения.'}</div>
            )}
            <Button onClick={() => setTab('engines')}>Вернуться к списку</Button>
          </div>
        )}

        {t === 'request' && selectedRequestId && (
          <SupplyRequestDetailsPage
            key={cardKey(selectedRequestId)}
            id={selectedRequestId}
            {...(newRequestSeed && newRequestSeed.id === selectedRequestId ? { initialPayload: newRequestSeed.payload } : {})}
            canEdit={caps.canEditSupplyRequests}
            canSign={caps.canSignSupplyRequests}
            canApprove={caps.canApproveSupplyRequests}
            canAccept={caps.canAcceptSupplyRequests}
            canFulfill={caps.canFulfillSupplyRequests}
            canPrint={caps.canPrintSupplyRequests}
            canViewMasterData={caps.canViewMasterData}
            canEditMasterData={caps.canEditMasterData}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            userPosition={currentUserProfile?.position ?? null}
            userRole={authStatus.user?.role ?? null}
            userDepartmentId={currentUserProfile?.sectionId ?? null}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onOpenProduct={openProduct}
            onOpenService={openService}
            onOpenNomenclature={openNomenclature}
            onOpenStockDocument={openStockDocument}
            onOpenPart={openPart}
            onClose={() => {
              setSelectedRequestId(null);
              setTabState('requests');
            }}
          />
        )}

        {t === 'work_order' && selectedWorkOrderId && (
          <WorkOrderDetailsPage
            key={cardKey(selectedWorkOrderId)}
            id={selectedWorkOrderId}
            {...(newWorkOrderSeed && newWorkOrderSeed.id === selectedWorkOrderId ? { initialPayload: newWorkOrderSeed.payload } : {})}
            canEdit={caps.canEditWorkOrders}
            canEditMasterData={caps.canEditMasterData}
            canEditServices={caps.canEditServices}
            canCreateParts={caps.canCreateParts}
            canCreateEmployees={caps.canManageEmployees}
            canCloseWorkOrders={caps.canCloseWorkOrders}
            canApproveAssemblyShortage={caps.canApproveAssemblyShortage}
            canEditWorkshopRepairTemplates={caps.canEditWorkshopRepairTemplates}
            canEditWorkOrderTemplates={caps.canEditWorkOrderTemplates}
            canChangeWorkOrderNumber={userRole === 'superadmin'}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onOpenPart={openPart}
            onOpenEngine={openEngine}
            onOpenService={openService}
            onOpenEmployee={openEmployee}
            onOpenWorkOrder={(workOrderId: string) => {
              void openWorkOrder(workOrderId);
            }}
            onClose={() => {
              setSelectedWorkOrderId(null);
              setTabState('work_orders');
            }}
          />
        )}

        {t === 'parts' && (
          <PartsPage
            onOpen={openPart}
            onOpenNomenclatureCatalog={() => setTab('nomenclature')}
            canCreate={caps.canCreateParts}
            canDelete={caps.canDeleteParts}
          />
        )}

        {t === 'tools' && (
          <ToolsPage
            onOpen={openNomenclature}
            onOpenNomenclatureCatalog={() => setTab('nomenclature')}
            onOpenProperties={() => setTab('tool_properties')}
            canCreate={caps.canEditMasterData}
            canDelete={caps.canEditMasterData}
          />
        )}

        {t === 'tool_accounting' && (
          <SupplyToolMovementsPage
            canEdit={caps.canEditMasterData || caps.canFulfillSupplyRequests}
            canViewMasterData={caps.canViewMasterData}
            onOpenNomenclature={openNomenclature}
            onOpenTool={(id: string) => void openTool(id)}
            onOpenEmployee={(id: string) => void openEmployee(id)}
            canCreateEmployees={caps.canManageEmployees}
          />
        )}

        {t === 'tool_properties' && (
          <ToolPropertiesPage
            onOpen={openToolProperty}
            canCreate={caps.canEditMasterData}
            canDelete={caps.canEditMasterData}
          />
        )}

        {t === 'employees' && (
          <EmployeesPage
            onOpen={(id: string) => openEmployee(id)}
            canCreate={caps.canManageEmployees}
            canDelete={caps.canManageEmployees}
            refreshKey={employeesRefreshKey}
          />
        )}

        {/* Детский модуль: карточки детей сотрудников. */}
        {t === 'children' && (
          <ChildrenPage canEdit={caps.canEditChildren} refreshKey={employeesRefreshKey} />
        )}

        {/* Организационный модуль: мероприятия и журнал выдачи подарков. */}
        {t === 'organization' && (
          <OrganizationPage canEdit={caps.canEditOrganization} refreshKey={employeesRefreshKey} />
        )}

        {t === 'timesheets' && (
          <TimesheetsPage
            canCreate={caps.canCreateTimesheets}
            canEdit={caps.canEditTimesheets}
            onOpen={(id: string) => {
              setSelectedTimesheetId(id);
              setTab('timesheet');
            }}
          />
        )}

        {t === 'timesheet' && selectedTimesheetId && (
          <TimesheetGridPage
            key={selectedTimesheetId}
            timesheetId={selectedTimesheetId}
            canEdit={caps.canEditTimesheets}
            onBack={() => {
              setSelectedTimesheetId(null);
              setTab('timesheets');
            }}
          />
        )}

        {t === 'nomenclature' && (
          <NomenclaturePage
            onOpen={openNomenclature}
            canEdit={caps.canEditNomenclature}
          />
        )}

        {t === 'parts_dedupe' && (
          <PartsDedupePage canEdit={caps.canEditMasterData} />
        )}

        {t === 'empty_cards' && (
          <EmptyCardsCleanupPage canEdit={caps.canEditMasterData} />
        )}

        {t === 'drafts' && (
          <DraftsPage
            onOpenWorkOrder={openWorkOrder}
            onOpenSupplyRequest={openRequest}
            onOpenProduct={openProduct}
            onOpenService={openService}
            onOpenCounterparty={openCounterparty}
            onOpenEngineBrand={openEngineBrand}
            onOpenContract={openContract}
            onOpenEngine={openEngine}
            onOpenEmployee={openEmployee}
          />
        )}

        {t === 'engine_assembly_bom' && (
          <EngineAssemblyBomPage
            canEdit={caps.canEditMasterData}
            onOpen={openEngineAssemblyBom}
          />
        )}

        {t === 'repair_norms' && <RepairNormsPage canEdit={caps.canEditMasterData} />}

        {(t === 'stock_receipts' || t === 'stock_issues' || t === 'stock_transfers' || t === 'stock_documents') && (
          <StockDocumentsPage
            defaultDocType={
              t === 'stock_receipts'
                ? 'stock_receipt'
                : t === 'stock_issues'
                  ? 'stock_issue'
                  : t === 'stock_transfers'
                    ? 'stock_transfer'
                    : undefined
            }
            canEdit={caps.canEditWarehouseDocs}
            onOpen={(id: string) =>
              void openStockDocument(
                id,
                t === 'stock_receipts' || t === 'stock_issues' || t === 'stock_transfers' ? t : 'stock_documents',
              )
            }
          />
        )}

        {t === 'stock_balances' && (
          <StockBalancesPage
            onOpenDocument={(id: string) => void openStockDocument(id, 'stock_documents')}
            onOpenNomenclature={openNomenclature}
            onOpenSupplyRequest={openRequest}
            canCreateSupplyRequest={caps.canCreateSupplyRequests && caps.canEditSupplyRequests}
          />
        )}

        {t === 'stock_inventory' && (
          <StockInventoryPage
            canEdit={caps.canEditWarehouseDocs}
            onOpenDocument={(id: string) => void openStockDocument(id, 'stock_inventory')}
          />
        )}

        {t === 'repair_fund_audit' && (
          <RepairFundAuditPage
            canEdit={caps.canEditWarehouseDocs}
            onOpenDocument={(id: string) => void openStockDocument(id, 'stock_documents')}
          />
        )}

        {t === 'warehouse_analytics' && <WarehouseAnalyticsPage />}

        {t === 'workshop_stats' && <WorkshopStatsPage />}
        {t === 'custom_reports' && (
          <CustomReportsPage
            initialTemplateId={customReportInitialTemplateId}
            onFavoriteChange={(templateId: string, title: string, favorite: boolean) =>
              syncCustomReportDesktop(templateId, title, favorite)
            }
          />
        )}

        {t === 'report_templates' && (
          <ReportTemplatesShowcasePage
            userId={authStatus.user?.id ?? ''}
            onOpenPreset={(
              presetId: ReportPresetId,
              opts?: { filters?: Record<string, unknown> | null; disabled?: string[]; label?: string },
            ) => openReportPreset(presetId, opts)}
            onOpenCustomReport={(templateId: string) => {
              setCustomReportInitialTemplateId(templateId);
              setTab('custom_reports');
            }}
          />
        )}
        {t === 'access_sections' && <AccessSectionsPage onOpenEmployee={openEmployee} />}

        {t === 'print_forms' && (
          <PrintFormsPage canEdit={caps.canEditPrintForms} canEditShared={caps.canEditSharedPrintForms} />
        )}

        {t === 'print_documents' && <PrintDocumentsPage canEdit={caps.canEditPrintForms} />}

        {t === 'tool' && selectedToolId && (
          <ToolDetailsPage
            key={cardKey(selectedToolId)}
            toolId={selectedToolId}
            canEdit={caps.canEditMasterData}
            canCreateEmployees={caps.canManageEmployees}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onOpenToolProperty={openToolProperty}
            onOpenEmployee={openEmployee}
            onBack={() => {
              setSelectedToolId(null);
              setTabState('tools');
            }}
          />
        )}

        {t === 'tool_property' && selectedToolPropertyId && (
          <ToolPropertyDetailsPage
            key={cardKey(selectedToolPropertyId)}
            id={selectedToolPropertyId}
            canEdit={caps.canEditMasterData}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onBack={() => {
              setSelectedToolPropertyId(null);
              setTabState('tool_properties');
            }}
          />
        )}

        {t === 'contract' && selectedContractId && (
          <ContractDetailsPage
            key={cardKey(selectedContractId)}
            contractId={selectedContractId}
            canEdit={caps.canEditContracts}
            canEditMasterData={caps.canEditMasterData}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            canViewAudit={canViewAudit}
            currentUserId={String(authStatus.user?.id ?? '')}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onClose={() => {
              setSelectedContractId(null);
              setTabState('contracts');
            }}
            onOpenCounterparty={openCounterparty}
            onOpenEngine={openEngine}
            onOpenPart={openPart}
            onOpenEngineBrand={openEngineBrand}
          />
        )}

        {t === 'counterparty' && selectedCounterpartyId && (
          <CounterpartyDetailsPage
            key={cardKey(selectedCounterpartyId)}
            counterpartyId={selectedCounterpartyId}
            canEdit={caps.canEditContracts}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            onOpenContract={openContract}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onClose={() => {
              setSelectedCounterpartyId(null);
              setTabState('counterparties');
            }}
          />
        )}

        {t === 'employee' && selectedEmployeeId && (
          <EmployeeDetailsPage
            key={cardKey(selectedEmployeeId)}
            employeeId={selectedEmployeeId}
            canEdit={caps.canManageEmployees}
            canEditPosition={caps.canEditEmployeePositions}
            canEditSizes={caps.canEditEmployeeSizes}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            canManageUsers={caps.canManageUsers}
            onAccessChanged={triggerEmployeesRefresh}
            me={authStatus.user}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onOpenEmployee={openEmployee}
            onOpenPpeCard={openPpeCardEmployee}
            onOpenCounterparty={openCounterparty}
            onOpenContract={openContract}
            onOpenByCode={openByCode}
            onClose={() => {
              setSelectedEmployeeId(null);
              setTabState('employees');
            }}
          />
        )}

        {t === 'product' && selectedProductId && (
          <SimpleMasterdataDetailsPage
            key={cardKey(selectedProductId)}
            title="Карточка товара"
            entityId={selectedProductId}
            ownerType="product"
            typeCode="product"
            nomenclaturePreset={{ directoryKind: PRODUCTS_PRESET.directoryKind, createConfig: PRODUCTS_PRESET.createConfig }}
            canEdit={caps.canEditMasterData}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onOpenCustomer={openCounterparty}
            onOpenEntity={(pid: string) => void openProduct(pid)}
            onClose={() => {
              setSelectedProductId(null);
              setTabState('nomenclature');
            }}
          />
        )}

        {t === 'service' && selectedServiceId && (
          <SimpleMasterdataDetailsPage
            key={cardKey(selectedServiceId)}
            title="Карточка услуги"
            entityId={selectedServiceId}
            ownerType="service"
            typeCode="service"
            nomenclaturePreset={{ directoryKind: SERVICES_PRESET.directoryKind, createConfig: SERVICES_PRESET.createConfig }}
            canEdit={caps.canEditMasterData}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            registerCardCloseActions={registerCardCloseActions}
            requestClose={requestCardClose}
            onOpenCustomer={openCounterparty}
            onOpenEntity={(sid: string) => void openService(sid)}
            onClose={() => {
              const back = serviceOriginTab ?? 'nomenclature';
              setSelectedServiceId(null);
    setServiceOriginTab(null);
              setServiceOriginTab(null);
              setTabState(back);
            }}
          />
        )}

        {t === 'nomenclature_item' && selectedNomenclatureId && (
          <NomenclatureDetailsPage
            key={cardKey(selectedNomenclatureId)}
            id={selectedNomenclatureId}
            canEdit={caps.canEditNomenclature}
            canEditPartFields={caps.canEditMasterData}
            canViewFiles={caps.canViewFiles}
            canUploadFiles={caps.canUploadFiles}
            onOpenCustomer={openCounterparty}
            onOpenContract={openContract}
            onOpenEngineBrand={openEngineBrand}
            onOpenByCode={openByCode}
            onClose={() => {
              const back = nomenclatureOriginTab ?? 'nomenclature';
              setSelectedNomenclatureId(null);
              setNomenclatureOriginTab(null);
              setTabState(back);
            }}
          />
        )}

        {t === 'engine_assembly_bom_item' && selectedEngineAssemblyBomId && (
          <EngineAssemblyBomDetailsPage
            key={cardKey(selectedEngineAssemblyBomId)}
            id={selectedEngineAssemblyBomId}
            canEdit={caps.canEditMasterData}
            onClose={() => {
              setSelectedEngineAssemblyBomId(null);
              setTabState('engine_assembly_bom');
            }}
            registerCardCloseActions={registerCardCloseActions}
          />
        )}

        {t === 'stock_document' && selectedStockDocumentId && (
          <StockDocumentDetailsPage
            key={cardKey(selectedStockDocumentId)}
            id={selectedStockDocumentId}
            canEdit={caps.canEditWarehouseDocs}
            canRevert={caps.canRevertMovements}
            canCreateParts={caps.canCreateParts}
            onOpenCounterparty={openCounterparty}
            onOpenEngine={openEngine}
            onOpenWorkOrder={openWorkOrder}
            onOpenNomenclature={openNomenclature}
            onOpenWarehouse={() => setTab('warehouse_locations')}
            onClose={() => {
              setSelectedStockDocumentId(null);
              setTabState(stockDocumentParentTab);
            }}
          />
        )}

        {t === 'changes' && authStatus.loggedIn && authStatus.user && (
          <ChangesPage
            me={authStatus.user}
            canDecideAsAdmin={['admin', 'superadmin'].includes(String(authStatus.user.role ?? '').toLowerCase())}
          />
        )}

        {t === 'notes' && (
          <NotesPage
            meUserId={authStatus.user?.id ?? ''}
            canEdit={authStatus.loggedIn && !viewMode}
            initialNoteId={historyInitialNoteId}
            onNavigate={(link: ChatDeepLinkPayload) => {
              void navigateDeepLink(link);
            }}
            onSendToChat={sendNoteToChat}
          />
        )}

        {t === 'settings' && (
          <SettingsPage
            uiPrefs={uiPrefs}
            onUiPrefsChange={setUiPrefs}
            onLogout={() => {
              void window.matrica.auth.status().then(setAuthStatus).catch(() => {});
              setTab('auth');
            }}
          />
        )}

        {t === 'user_screens' && (
          <UserScreensPage onOpen={(id: string) => openUserScreen(id)} onEdit={(id: string | null) => editUserScreen(id)} />
        )}
        {t === 'feature_map' && <FeatureMapPage />}
        {t === 'user_screen' && selectedUserScreenId && (
          userScreenEditMode ? (
            <ScreenEditorPage
              screenId={selectedUserScreenId === 'new' ? null : selectedUserScreenId}
              tabOptions={sectionGatedTabs.map((id) => ({ id, label: MENU_TAB_LABELS[id] }))}
              onSaved={(id: string) => setSelectedUserScreenId(id)}
              onDeleted={() => {
                setSelectedUserScreenId(null);
                requestTabSwitch('user_screens');
              }}
            />
          ) : (
            <UserScreenViewPage
              screenId={selectedUserScreenId}
              onEdit={(id: string) => editUserScreen(id)}
              onNavigateTab={(tabId: string) => {
                if ((sectionGatedTabs as string[]).includes(tabId)) setTab(tabId as TabId);
              }}
            />
          )
        )}

        {t === 'reports' && (
          <ReportsCatalogPage
            userId={authStatus.user?.id ?? ''}
            onOpenPreset={(
              presetId: ReportPresetId,
              opts?: { filters?: Record<string, unknown> | null; disabled?: string[]; label?: string },
            ) => openReportPreset(presetId, opts)}
            themeId={reportsThemeId}
            onThemeChange={setReportsThemeId}
            onFavoriteChange={(presetId: ReportPresetId, title: string, favorite: boolean) =>
              syncReportPresetDesktop(presetId, title, favorite)
            }
          />
        )}
        {t === 'report_preset' && selectedReportPresetId && (
          <ReportPresetPage
            presetId={selectedReportPresetId}
            canExport={caps.canExportReports}
            userId={authStatus.user?.id ?? ''}
            initialFilters={initialFiltersFor(selectedReportPresetId)}
            onBack={() => setTab('reports')}
            onOpenWorkOrder={openWorkOrder}
            onOpenSupplyRequest={(id: string, payload: unknown) => void openRequest(id, { initialPayload: payload as SupplyRequestPayload })}
            engines={engines}
            onOpenEngine={(id: string) => void openEngine(id)}
          />
        )}

        {t === 'masterdata' && (
          <MasterdataPage
            canViewMasterData={caps.canViewMasterData}
            canEditMasterData={caps.canEditMasterData}
            userRole={userRole}
          />
        )}

        {t === 'audit' && <SuperadminAuditPage />}

        {t === 'admin_users' && caps.canManageUsers && <AdminUsersPage canManageUsers={caps.canManageUsers} />}
        {t === 'admin_console' && caps.canManageUsers && <SuperadminConsolePage />}
        {t === 'deleted' && <DeletedObjectsPage />}

        {t === 'admin' && <div style={{ color: 'var(--muted)' }}>Раздел перемещён в карточку сотрудника.</div>}

        {t === 'auth' && (
          <AuthPage
            onChanged={(s: AuthStatus) => {
              setAuthStatus(s);
              if (s.loggedIn) setTab('history');
            }}
          />
        )}


        {t === 'engine' && (!selectedEngineId || !engineDetails) && (
          <div style={{ color: 'var(--muted)' }}>Выберите двигатель из списка.</div>
      )}

        {t === 'contract' && !selectedContractId && (
          <div style={{ color: 'var(--muted)' }}>Выберите контракт из списка.</div>
        )}

        {t === 'counterparty' && !selectedCounterpartyId && (
          <div style={{ color: 'var(--muted)' }}>Выберите контрагента из списка.</div>
        )}

        {t === 'request' && !selectedRequestId && (
          <div style={{ color: 'var(--muted)' }}>Выберите заявку из списка.</div>
        )}

        {t === 'work_order' && !selectedWorkOrderId && (
          <div style={{ color: 'var(--muted)' }}>Выберите наряд из списка.</div>
        )}

        {t === 'employee' && !selectedEmployeeId && (
          <div style={{ color: 'var(--muted)' }}>Выберите сотрудника из списка.</div>
        )}

        {t === 'product' && !selectedProductId && (
          <div style={{ color: 'var(--muted)' }}>Выберите товар из списка.</div>
        )}

        {t === 'service' && !selectedServiceId && (
          <div style={{ color: 'var(--muted)' }}>Выберите услугу из списка.</div>
        )}

        {t === 'nomenclature_item' && !selectedNomenclatureId && (
          <div style={{ color: 'var(--muted)' }}>Выберите номенклатуру из списка.</div>
        )}

        {t === 'engine_assembly_bom_item' && !selectedEngineAssemblyBomId && (
          <div style={{ color: 'var(--muted)' }}>Выберите BOM-спецификацию из списка.</div>
        )}

        {t === 'stock_document' && !selectedStockDocumentId && (
          <div style={{ color: 'var(--muted)' }}>Выберите складской документ из списка.</div>
        )}
        {t === 'report_preset' && !selectedReportPresetId && (
          <div style={{ color: 'var(--muted)' }}>Выберите шаблон отчёта из каталога.</div>
        )}
    </>
  );

  const closeTabById = (id: string) => {
    const parsed = parseTabId(id);
    if (!parsed) return;
    if (parsed.kind === 'card') {
      // Разбор через parseTabId, а не split(':') — entityId с двоеточием больше не теряет хвост.
      closeV2Card({ kind: parsed.cardKind as TabId, entityId: parsed.entityId });
      return;
    }
    if (parsed.kind === 'menu') return;
    const wasActive = tabsState.activeId === id;
    const nextFocusId = focusAfterClose(tabsState, id);
    dispatchTabs({ type: 'CLOSE', id });
    if (!wasActive) {
      // Вкладки раздела больше нет — App.tab не должен на неё указывать, иначе повторное
      // открытие того же раздела (меню аккаунта → «Настройки», кнопка «Профиль») придёт в
      // requestTabSwitch с nextTab === tab и молча ничего не сделает.
      const closedSection = parsed.kind === 'list' ? parsed.tabId : parsed.kind;
      if (tab === closedSection) setTabRaw('history');
      return;
    }
    // tab обязан догнать выбор редьюсера, иначе карточка остаётся смонтированной, а
    // dirty-guard уже смотрит на список: несохранённое теряется молча.
    const nextFocus = parseTabId(nextFocusId);
    if (nextFocus?.kind === 'card') reopenV2Card(nextFocus.cardKind as TabId, nextFocus.entityId);
    else if (nextFocus?.kind === 'list') setTabRaw(nextFocus.tabId as TabId);
    else setTabRaw('history');
  };

  const selectTab = (id: string) => {
    const parsed = parseTabId(id);
    if (!parsed) return;
    // Железное правило: с КАРТОЧКИ фокус не уезжает раньше dirty-guard. При single-mount
    // смена активной вкладки размонтирует карточку и обнулит cardCloseActionsRef — кнопка
    // «Сохранить» в диалоге не сохранит ничего. Поэтому фокус откладывается до перехода.
    const deferFocus = (target: string) => {
      pendingFocusRef.current = target;
      requestTabSwitch('history');
    };
    if (parsed.kind === 'menu') {
      // МЕНЮ фокусируется, НИЧЕГО не закрывая: карточка/список остаются «закладками».
      if (isCardTab(tab)) deferFocus(MENU_TAB_ID);
      else dispatchTabs({ type: 'FOCUS', id: MENU_TAB_ID });
      return;
    }
    if (parsed.kind === 'chat' || parsed.kind === 'ai_chat' || parsed.kind === 'settings') {
      if (isCardTab(tab)) {
        // С карточки — только через dirty-guard; фокус приедет следом.
        if (parsed.kind === 'settings') setTab('settings');
        else deferFocus(id);
        return;
      }
      // FOCUS обязателен и здесь: при tab === 'settings' setTab делает no-op
      // (requestTabSwitch выходит на равном табе), и клик по вкладке был бы «мёртвым».
      dispatchTabs({ type: 'FOCUS', id });
      if (parsed.kind === 'settings') setTab('settings');
      return;
    }
    if (parsed.kind === 'list') {
      // Фокус ставим явно: если App.tab уже равен этому разделу (ушли на МЕНЮ со списка —
      // tab при этом не менялся), requestTabSwitch выйдет no-op'ом и вкладка не активируется.
      if (!isCardTab(tab)) dispatchTabs({ type: 'FOCUS', id });
      // setTab (не setTabState): переход с карточки обязан пройти dirty-guard.
      setTab(parsed.tabId as TabId);
      return;
    }
    focusV2Card({ kind: parsed.cardKind as TabId, entityId: parsed.entityId });
  };

  function toOpenTab(t: WorkTab): OpenTab {
    const base: OpenTab = {
      id: t.id,
      kind: t.kind,
      label: t.label,
      // Меню закрыть нельзя — это домашний экран. Верстак и Ииваныч с 21.10.2026 закрываемые:
      // вернуться к ним можно постоянными плашками в левой рельсе, а прежний запрет означал
      // «крестик есть, а не работает».
      canClose: t.kind !== 'menu',
      ...(t.kind === 'list' ? { tabId: t.tabId as TabId } : {}),
      ...(t.kind === 'card'
        ? { tabId: t.cardKind as TabId, cardKind: t.cardKind as TabId, entityId: t.entityId, titleIsFallback: t.titleIsFallback }
        : {}),
    };
    // Вкладка «Черновики», пока черновики есть, закрыть нельзя (владелец 21.10.2026):
    // оператор не должен потерять список, в котором сам же и не разобрался.
    if (t.kind === 'list' && t.tabId === 'drafts' && draftsCount > 0) {
      return { ...base, canClose: false };
    }
    return base;
  }

  // Полоса и активный ключ — одно состояние: рассинхрон «активная вкладка не существует»
  // (пустой экран) стал невозможен по построению.
  const tabList: OpenTab[] = tabsState.tabs.map(toOpenTab);
  const activeTabKey = tabsState.activeId;

  const secondaryCardTab: OpenTab | null = v2SecondaryCard ? {
    id: `card:${v2SecondaryCard.kind}:${v2SecondaryCard.entityId}`,
    kind: "card",
    label: v2SecondaryCard.title,
    tabId: v2SecondaryCard.kind as TabId,
    entityId: v2SecondaryCard.entityId,
    cardKind: v2SecondaryCard.kind as TabId,
    canClose: true,
  } : null;

  // Экран «Верстак» (этап 5, 19.08б): чат слева (дефолт — треть), рабочий
  // Верстак с ярлыками справа; обе границы тянутся мышкой, проценты роумятся в
  // секции `desktop` профиля.
  const renderChatTabContent = () => (
    <div style={{ height: '100%', display: 'flex', minWidth: 0 }}>
      <div style={{ width: `${desktopUi.layout.chatPct}%`, minWidth: 260, flexShrink: 0, display: 'flex', minHeight: 0, borderRight: '1px solid var(--border)' }}>
        <ChatPanel
          meUserId={authStatus.user?.id ?? ""}
          meRole={authStatus.user?.role ?? ""}
          canExport={canChatExport}
          canAdminViewAll={canChatAdminView}
          viewMode={viewMode}
          onChatContextChange={handleChatContextChange}
          onUnreadTotalChange={(total) => setChatUnreadTotal(Number(total) || 0)}
          onNavigate={(link) => { void navigateDeepLink(link); }}
          peoplePct={desktopUi.layout.peoplePct}
          onPeoplePctChange={(pct) => setDesktopUi((prev) => ({ ...prev, layout: { ...prev.layout, peoplePct: pct } }))}
        />
      </div>
      <div
        data-desktop-split-resizer
        role="separator"
        aria-orientation="vertical"
        title="Потяните, чтобы изменить ширину чата"
        onPointerDown={(e) => {
          const container = (e.currentTarget as HTMLDivElement).parentElement;
          if (!container) return;
          e.preventDefault();
          (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
          const onMove = (ev: PointerEvent) => {
            const rect = container.getBoundingClientRect();
            if (rect.width <= 0) return;
            const pct = Math.min(70, Math.max(15, ((ev.clientX - rect.left) / rect.width) * 100));
            setDesktopUi((prev) => ({ ...prev, layout: { ...prev.layout, chatPct: Math.round(pct * 10) / 10 } }));
          };
          const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        }}
        style={{ width: 6, flexShrink: 0, cursor: 'col-resize' }}
      />
      <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <DesktopInboxBar
          items={desktopPendingInbox(desktopUi, desktopInbox)}
          onAccept={acceptDesktopInbox}
          onDecline={declineDesktopInbox}
        />
        <DesktopPane
          // Встроенная плитка «Скрипты обслуживания» подмешивается при отрисовке и вырезается
          // при записи: секция Верстака — LWW, и разложенная в профиль плитка жила бы до
          // первого пуша любого клиента. Вычисляемая есть у всех и сразу.
          desktop={withBuiltinDesktopShortcuts(desktopUi)}
          onChange={(next) => setDesktopUi(stripBuiltinDesktopShortcuts(next))}
          stepOf={desktopTileSteps}
          canUploadFiles={caps.canUploadFiles}
          onNotify={notifyOperator}
          onSendFile={(fileId, name) => setSendFileTarget({ fileId, name })}
          onOpenLink={(link, shortcutId) => {
            bumpDesktopUsage(shortcutId);
            void openDesktopShortcut(link);
          }}
        />
      </div>
    </div>
  );

  /**
   * Открыть панель ИИваныча с готовым текстом вопроса (кнопка Иваныча в разделе,
   * промт КАРМАНА #176, разрез 3).
   *
   * Второго чата не заводим: открывается ТА ЖЕ вкладка «ИИваныч», а контекст раздела
   * едет в тексте вопроса — единственном поле, которое доезжает и до сервера, и до
   * локального агента.
   */
  const openAiChatWith = useCallback((question: string, section?: string | null) => {
    const text = String(question ?? '').trim();
    if (!text) return;
    setAiPrefill(text);
    setAiPrefillSection(section ?? null);
    dispatchTabs({ type: 'OPEN_SINGLETON', id: 'ai_chat', label: 'ИИваныч', focus: true });
  }, []);

  const renderAiChatTabContent = () => (
    <AiAgentChat
      ref={aiChatRef}
      visible={true}
      context={aiContext}
      lastEvent={aiLastEvent}
      recentEvents={aiRecentEvents}
      prefillText={aiPrefill}
      prefillSection={aiPrefillSection}
      onPrefillConsumed={() => {
        setAiPrefill(null);
        setAiPrefillSection(null);
      }}
      onOpenReport={(
        presetId,
        opts?: { filters?: Record<string, unknown> | null; disabled?: string[]; label?: string },
      ) => openReportPreset(presetId as ReportPresetId, opts)}
    />
  );

  const renderSettingsTabContent = () => {
    const onPrefsChanged = (prefs: { theme: 'auto' | 'light' | 'dark' | 'warm'; chatSide: 'left' | 'right'; enterAsTab: boolean; displayPrefs: UiDisplayPrefs }) => {
      setUiPrefs((prev) => ({ ...prev, ...prefs }));
      const userId = authStatus.user?.id;
      if (userId) {
        window.matrica.settings.uiSet({ userId, ...prefs }).catch(() => {});
      }
    };
    return (
      <SettingsPage
        uiPrefs={{ theme: uiPrefs.theme, decor: uiPrefs.decor, palette: uiPrefs.palette, chatSide: uiPrefs.chatSide, enterAsTab: uiPrefs.enterAsTab, displayPrefs: uiPrefs.displayPrefs }}
        onUiPrefsChange={onPrefsChanged}
        onLogout={() => { void (async () => { await window.matrica.auth.logout({}).catch(() => {}); const s = await window.matrica.auth.status(); setAuthStatus(s); setTabState("auth"); })(); }}
        decor={uiPrefs.decor}
        palette={uiPrefs.palette}
        onDecorChange={((decor: 'strict' | 'fancy') => { void persistDecor(decor); })}
        onPaletteChange={((palette: string) => { void persistPalette(palette as UiPaletteId); })}
        onTabletToggle={isTabletDevice ? toggleUiMode : undefined}
        tabletActive={isTabletDevice ? tabletActive : undefined}
        uiMode={uiMode}
        onUiModeChange={setUiMode}
        onUiControlRefresh={refreshEffectiveUiControl}
      />
    );
  };

  return (
    <ErrorBoundary onError={(error, info) => recordFatalError(error, info)}>
      <DesktopFilesProvider value={desktopFiles}>
      {/* Открытие чата «ИИваныча» с вопросом — один на всю программу: кнопка «ИИваныч»
          в разделе говорит «вот раздел», а как открыть чат — знает приложение
          (промт КАРМАНА #176, разрез 4). */}
      <AiChatLauncherProvider openAiChat={openAiChatWith}>
      <Page uiTheme={resolvedTheme}>
        {renderReleaseWelcomeModal()}
        {renderFullSyncModal()}
        {/* Общий прогресс поиска — одна полоса на всю программу (промт КАРМАНА #166). */}
        <SearchProgressBar />
        {/* Переспрос нейросети: пока оператор не ответил, действие не выполняется
            (владелец 09.12.2026). Окно — поверх всего: оператор может быть в другом разделе. */}
        <AiConfirmationDialog />
        {renderFatalModal()}
        {renderCardCloseModal()}
        {renderRecoveryModal()}
        {renderAppCloseSyncOverlay()}
        {tabsState.notice?.code === 'card_limit' && (
          <div
            role="alert"
            style={{
              position: "fixed",
              top: 14,
              left: "50%",
              transform: "translateX(-50%)",
              zIndex: 3000,
              padding: "10px 16px",
              borderRadius: 12,
              border: "1px solid rgba(248, 113, 113, 0.6)",
              background: "#fef2f2",
              color: "#991b1b",
              fontWeight: 700,
              boxShadow: "0 6px 24px rgba(0, 0, 0, 0.18)",
            }}
          >
            Открыто слишком много карточек — закройте ненужную вкладку и повторите.
          </div>
        )}
        {accountMenuPos && (
          <ListContextMenu
            x={accountMenuPos.x}
            y={accountMenuPos.y}
            onClose={() => setAccountMenuPos(null)}
            items={[
              { id: "settings", label: "⚙️ Настройки", onClick: () => { openSectionTab("settings"); } },
              { id: "switch", label: "👥 Смена аккаунта", onClick: () => setAccountSwitchOpen(true) },
              { id: "logout", label: "⏻ Выйти", danger: true, onClick: () => { void (async () => { await window.matrica.auth.logout({}).catch(() => {}); const s = await window.matrica.auth.status(); setAuthStatus(s); setTabState("auth"); })(); } },
            ]}
          />
        )}
        <AccountSwitchDialog
          open={accountSwitchOpen}
          currentLogin={authStatus.user?.username ?? ""}
          onClose={() => setAccountSwitchOpen(false)}
          onSwitched={(s) => { setAuthStatus(s); if (s.loggedIn) setTabState("history"); }}
        />
        <ProgramFeedbackDialog
          open={programFeedbackOpen}
          sectionPath={(currentAppLink.breadcrumbs ?? []).join(' / ')}
          appLink={currentAppLink as any}
          onSubmit={submitProgramFeedback}
          onClose={() => setProgramFeedbackOpen(false)}
        />
        <ClientOpsDialog
          open={clientOpsOpen}
          onClose={() => setClientOpsOpen(false)}
          onOpenInstruction={() => {
            setClientOpsOpen(false);
            setKasperskySetupOpen(true);
          }}
          notify={notifyOperator}
        />
        <KasperskySetupDialog
          open={kasperskySetupOpen}
          notify={notifyOperator}
          onClose={() => setKasperskySetupOpen(false)}
          onDone={() => {
            setKasperskySetupOpen(false);
          }}
          onRunHelper={() => {
            // Помощник готовит два файла для импорта — это и есть «сделать список».
            setKasperskySetupOpen(false);
            void window.matrica.clientOps.launch({ tab: 'kaspersky' }).then((res) => {
              if (!res.ok) notifyOperator(res.error, 'error');
              else notifyOperator('Открываю помощник — он приготовит списки исключений и доверенных программ.');
            });
          }}
        />
        <SendFileToColleagueDialog
          open={sendFileTarget != null}
          fileName={sendFileTarget?.name ?? ''}
          onClose={() => setSendFileTarget(null)}
          onSend={sendDesktopFileTo}
        />
        <div style={{ display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0 }}>
          {viewMode && (
            <div style={{ marginBottom: 10, padding: 10, borderRadius: 12, border: "1px solid rgba(248, 113, 113, 0.5)", background: "rgba(248, 113, 113, 0.16)", color: "var(--danger)", fontWeight: 800 }}>
              Режим просмотра резервной копии, данные изменять невозможно, только копировать и сохранять в файлы
            </div>
          )}
          {upgradeRequired ? (
            <div
              data-upgrade-required-banner
              style={{ marginBottom: 10, padding: 10, borderRadius: 12, border: "1px solid #f59e0b", background: "#fffbeb", color: "#92400e" }}
            >
              <div style={{ fontWeight: 800 }}>Требуется обновление программы</div>
              <div style={{ fontSize: 12, marginTop: 4 }}>
                {`Сервер не принимает запись с этой версии${upgradeRequired.requiredVersion ? ` — нужна версия ${upgradeRequired.requiredVersion} или новее` : ''}. Ваши неотправленные записи не потеряны: они ждут в очереди и уйдут после обновления. Работать офлайн можно как обычно.`}
              </div>
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  data-upgrade-required-install
                  onClick={() => void installUpgradeNow()}
                  style={{ background: "#92400e", color: "#fff", border: "none", borderRadius: 8, padding: "4px 12px", cursor: "pointer", fontWeight: 700 }}
                >
                  Обновить сейчас
                </button>
              </div>
            </div>
          ) : null}
          {(() => {
            const exportState = syncStatus?.pendingExport;
            if (!exportState || exportState.files.length === 0) return null;
            return (
              <div
                data-pending-export-banner
                style={{ marginBottom: 10, padding: 10, borderRadius: 12, border: "1px solid #fca5a5", background: "#fef2f2", color: "#991b1b" }}
              >
                <div>
                  {`Неотправленные данные лежат файлом на этой машине: ${exportState.rows} записей. На сервере их нет.`}
                </div>
                <div style={{ fontSize: 12, marginTop: 4 }}>
                  {`${pendingExportReasonText(exportState.reason)}. Файлы: ${exportState.files.map((f) => f.name).join(', ')} — они в папке данных программы (AppData → MatricaRMZ). Пока файлы не отданы администратору, эти данные не видит никто и они пропадут при переустановке программы.`}
                </div>
                <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    data-pending-export-reveal
                    onClick={() => void revealPendingExport()}
                    style={{
                      background: "#991b1b",
                      color: "#fff",
                      border: "none",
                      borderRadius: 8,
                      padding: "4px 12px",
                      cursor: "pointer",
                      fontWeight: 700,
                    }}
                  >
                    Показать файл в папке
                  </button>
                  <button
                    type="button"
                    data-pending-export-copy
                    onClick={() => void copyPendingExportReport()}
                    style={{
                      background: "#fff",
                      color: "#991b1b",
                      border: "1px solid #fca5a5",
                      borderRadius: 8,
                      padding: "4px 12px",
                      cursor: "pointer",
                      fontWeight: 700,
                    }}
                  >
                    Скопировать отчёт
                  </button>
                  {pendingExportNote ? <span style={{ fontSize: 12 }}>{pendingExportNote}</span> : null}
                  {pendingExportText ? (
                    <button
                      type="button"
                      data-pending-export-copy-text
                      onClick={() => {
                        void navigator.clipboard?.writeText(pendingExportText);
                        notifyOperator('Отчёт скопирован — отправьте его администратору (например, в мессенджер).');
                      }}
                      style={{
                        background: "#fff",
                        color: "#991b1b",
                        border: "1px solid #fca5a5",
                        borderRadius: 8,
                        padding: "4px 12px",
                        cursor: "pointer",
                        fontWeight: 700,
                      }}
                    >
                      Скопировать отчёт ещё раз
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })()}
          {syncStatus?.lastResult?.reservedSkipped ? (
            <div style={{ marginBottom: 10, padding: 10, borderRadius: 12, border: "1px solid #fde68a", background: "#fffbeb", color: "#b45309" }}>
              {`Двигатель занят (${syncStatus.lastResult.reservedSkipped.holders.join(", ") || "другой сотрудник"}): ${syncStatus.lastResult.reservedSkipped.count} изменений пока не приняты — уйдут, когда резерв снимут.`}
            </div>
          ) : null}
          {(() => {
            const rejected = syncStatus?.lastResult?.rejectedRows ?? [];
            const skipped = syncStatus?.lastResult?.dependencySkipped ?? 0;
            if (!(skipped > 0) && rejected.length === 0) return null;
            const total = skipped > 0 ? skipped : rejected.length;
            return (
              <div style={{ marginBottom: 10, padding: 10, borderRadius: 12, border: "1px solid #fca5a5", background: "#fef2f2", color: "#991b1b" }}>
                <div>{`${total} ${total === 1 ? "строка не принята" : "строк не принято"} сервером — повтор не поможет, исправьте данные или отбросьте строку.`}</div>
                {rejected.map((r) => {
                  const key = `${r.table}:${r.rowId}`;
                  const armed = dropConfirmId === key;
                  return (
                    <div key={key} style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6, flexWrap: "wrap" }}>
                      <span style={{ flex: 1 }}>{describeRejectedRow(r)}</span>
                      {r.table === 'operations' ? (
                        <button
                          type="button"
                          title="Убрать строку из очереди (надгробие уедет серверу)"
                          onClick={() => void dropRejectedRow(r.table, r.rowId)}
                          style={{ background: "transparent", border: "1px solid #fca5a5", borderRadius: 8, padding: "2px 10px", color: "#991b1b", cursor: "pointer", fontWeight: armed ? 800 : 400 }}
                        >
                          {armed ? "Точно отбросить?" : "Отбросить"}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            );
          })()}
          {(() => {
            // Правки, отбитые сервером как устаревшие (`lww_rejected`): серверная
            // копия новее, клиент снял `pending` — и правка оператора ТИХО пропала
            // под серверной версией. Данные не потеряны, но об этом надо сказать:
            // иначе оператор считает, что его правка в силе (совет веб-паритета,
            // п. 6: «отказ должен быть виден»). В вебе это особенно важно —
            // там правка ушла в офлайн-реплику, и её затирание необратимо.
            const superseded = syncStatus?.lastResult?.supersededRows ?? [];
            if (superseded.length === 0) return null;
            return (
              <div style={{ marginBottom: 10, padding: 10, borderRadius: 12, border: "1px solid #fde68a", background: "#fffbeb", color: "#b45309" }}>
                <div>
                  {`${superseded.length} ${superseded.length === 1 ? "правка не принята" : "правок не принято"}: на сервере лежит более новая версия — она и станет рабочей, ваша правка заменена.`}
                </div>
                {superseded.map((r) => (
                  <div key={`superseded:${r.table}:${r.rowId}`} style={{ marginTop: 6 }}>{describeSupersededRow(r)}</div>
                ))}
              </div>
            );
          })()}
          {isV3 ? (
            <V3TabShell
              chatUnread={chatUnreadTotal}
              draftsCount={draftsCount}
              clockSkew={clockSkew}
              onClockSync={() => void syncClockNow()}
              onClockOpenSettings={() => void openClockSettings()}
              onRestartApp={
              // Канал `system:restart` на планшете заведён (промт КАРМАНА #142):
              // там это перезагрузка WebView — ровно то, что нужно после сноса
              // реплики. Раньше домен не был подключён, и кнопку прятали.
              () => void restartApp()
            }
              updateProgress={updateProgress}
              updateReady={updateState?.state === 'downloaded'}
              updateVersionLabel={
                updateState?.state === 'downloaded' && updateState?.version
                  ? formatAppVersionLabel(String(updateState.version))
                  : null
              }
              availableTabs={sectionGatedTabs}
              tabletOperatorMenu={operatorPresetOn}
              // Планшетный режим: левое меню уезжает за край после паузы
              // (владелец 23.11.2026). На десктопе полоса постоянна.
              //
              // Привязка — к МАШИНЕ, а не к режиму размеров: полоса отнимает ~11 %
              // маленького экрана, и это свойство экрана, а не шрифтов. Раньше флаг
              // брался из `tabletActive` (машина И размер интерфейса), и переключение
              // «Обычный (как на ПК)» молча выключало авто-уезд — владелец 27.11.2026
              // и пожаловался, что на планшете меню перестало прятаться само.
              railAutoHide={isTabletDevice}
              menuLabels={menuLabels}
              buttonLayout={(shellPrefs ?? DEFAULT_UI_SHELL_PREFS).v2.buttonLayout}
              onButtonLayoutChange={(next) => updateV2Prefs({ ...(shellPrefs ?? DEFAULT_UI_SHELL_PREFS).v2, buttonLayout: next })}
              collapsedSections={collapsedSections}
              onCollapsedSectionsChange={setCollapsedSections}
              onMenuTab={handleMenuTab}
              onAction={handleMenuAction}
              sectionFavorites={sectionFavorites}
              onToggleSectionFavorite={toggleSectionFavorite}
              activeSectionTabId={tab}
              openTabs={tabList}
              activeTabId={activeTabKey}
              onSelectTab={selectTab}
              onCloseTab={closeTabById}
              isOnDesktop={isOpenTabOnDesktop}
              onToggleDesktop={toggleOpenTabDesktop}
              notice={shellNotice}
              secondaryCard={secondaryCardTab}
              renderSecondaryCard={renderSecondaryCard}
              onCloseSecondary={closeSecondaryCard}
              onSplitCard={(card) => {
                if (!card.cardKind || !card.entityId) return;
                openSecondaryCard({ kind: card.cardKind, entityId: card.entityId, title: card.label });
              }}
              canSplitCard={(card) => card.cardKind != null && SECONDARY_CARD_KINDS.includes(card.cardKind)}
              comparePct={(shellPrefs ?? DEFAULT_UI_SHELL_PREFS).v3.comparePct}
              onComparePctChange={(pct) => updateV3Pcts({ comparePct: pct })}
              renderTabContent={renderTabContent}
              renderChatTab={renderChatTabContent}
              renderAiChatTab={renderAiChatTabContent}
              renderSettingsTab={renderSettingsTabContent}
              userLabel={authStatus.loggedIn ? userLabel : null}
              onAccountClick={(pos) => setAccountMenuPos(pos)}
              syncState={syncIndicator.state}
              syncProgress={syncIndicator.progress}
              syncSummary={syncIndicator.summary}
              onSyncClick={async () => {
                setSyncIndicator({ state: "syncing", progress: null, summary: null });
                try { await runSyncNow(); } catch { /* ignore */ }
                // Сообщения о числе обновлённых документов нет (владелец 08.12.2026) —
                // только стрелка кнопки.
                setSyncIndicator({ state: "done", progress: null, summary: null });
                setTimeout(() => setSyncIndicator({ state: "idle", progress: null, summary: null }), 4000);
              }}
            />
          ) : (
            // До входа оболочки нет: только форма. Старая панель разделов рисовала здесь
            // пустую рамку и две всегда неактивные кнопки «← Назад / Вперёд →» — меню до
            // логина пусто по построению, а история навигации начинает копиться только
            // после входа.
            <div className="ui-content-viewport" style={{ marginTop: 6, flex: "1 1 auto", minHeight: 0, overflow: "auto" }}>
              {tab !== "auth" && (
                <div style={{ color: "var(--muted)" }}>Требуется вход.</div>
              )}
              <React.Suspense fallback={<div style={{ padding: 16, color: "var(--muted)" }}>Загрузка раздела...</div>}>
                {renderTabContent(tab)}
              </React.Suspense>
            </div>
          )}
        </div>
        <GlobalSearchOverlay
          open={globalSearchOpen}
          onClose={() => setGlobalSearchOpen(false)}
          onSelect={(hit) => {
            setGlobalSearchOpen(false);
            // Имя вкладки кладём ДО перехода: у карточки этапа работ дорезолва заголовка не
            // будет — `isFallbackCardTitle` признаёт фолбэком только «… · <6 hex>», а
            // безликое «📒 Этап работ» под это не подходит, и вкладка так бы и осталась
            // безымянной. Хит несёт ровно ту строку, что кладёт список.
            if (hit.kind === 'work_sheet') workSheetTitleRef.current.set(hit.id, hit.label);
            void navigateToRoute(searchHitToRoute(hit));
          }}
          onNavigateTab={(tabId) => { void navigateToRoute({ kind: "tab", id: tabId }); }}
        />
        <GlobalInputAssist storageKey="matrica_client_input_assist_history_v1" />
        {/* Окно гейта утиля (промт КАРМАНА #170): одно на приложение — экраны, которые
            заводят этап, разные (карточка, список, производственная программа), а правило
            одно: утильный двигатель ремонт не начинает. */}
        <ScrapStageBlockHost />
      </Page>
      </AiChatLauncherProvider>
      </DesktopFilesProvider>
    </ErrorBoundary>
  );
}
