import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { CardExportSpec, ChatDeepLinkPayload, EngineBulkIntakeApplyInput, EngineDataImportProgress, FileRef, FileSearchFolderSearchScope, FileSearchFolderSource, FileSearchSource, FolderIndexProgress, ListExportFormat, ListExportSpec, PartMetadata, ScanDeviceState, ScanProgressEvent, ScanSettings, SearchProgressEvent, ValentinkiProgress, ValentinkiSettings } from '@matricarmz/shared';
import { normalizeValentinkiState } from '@matricarmz/shared';
import type { MailAttachmentSpec } from '../main/services/mailService.js';

// Нативный сканер QR ставит сюда планшет (android-app/src/platform/qrScan.ts) до
// загрузки renderer. На десктопе хука нет — мост честно отвечает unsupported,
// кнопка скана в поиске не рисуется.
type NativeQrScanFn = () => Promise<
  { ok: true; text: string } | { ok: false; error: string; cancelled?: boolean }
>;
function nativeQrScanHook(): NativeQrScanFn | undefined {
  const fn = (globalThis as Record<string, unknown>).__matricarmzQrScan;
  return typeof fn === 'function' ? (fn as NativeQrScanFn) : undefined;
}

// API, доступный в renderer. Дальше будем расширять CRUD и синхронизацию.
const matricaApi = {
  ping: async () => ipcRenderer.invoke('app:ping'),
  app: {
    version: async () => ipcRenderer.invoke('app:version'),
    navigateDeepLink: async (link: ChatDeepLinkPayload) => ipcRenderer.invoke('app:navigateDeepLink', link),
    onDeepLink: (handler: (link: ChatDeepLinkPayload) => void) => {
      const wrapped = (_e: Electron.IpcRendererEvent, link: ChatDeepLinkPayload) => handler(link);
      ipcRenderer.on('app:deep-link-event', wrapped);
      return () => ipcRenderer.removeListener('app:deep-link-event', wrapped);
    },
    onCloseRequest: (handler: () => void) => {
      const wrapped = () => handler();
      ipcRenderer.on('app:close-request', wrapped);
      return () => ipcRenderer.removeListener('app:close-request', wrapped);
    },
    respondToCloseRequest: (args: { allowClose: boolean }) => {
      ipcRenderer.send('app:close-response', args);
    },
  },
  search: {
    global: async (args: { q: string; limit?: number }) => ipcRenderer.invoke('search:global', args),
    cardContent: async (args: { entityIds: string[]; q: string }) => ipcRenderer.invoke('search:cardContent', args),
    enginesByStampedNumber: async (args: { q: string; limit?: number }) =>
      ipcRenderer.invoke('search:enginesByStampedNumber', args),
    // Общий прогресс поиска (промт КАРМАНА #166): событие из главного процесса.
    // Подписка ОДНА на всю программу — в `ui/services/searchProgressService.ts`.
    onProgress: (handler: (event: SearchProgressEvent) => void) => {
      const wrapped = (_e: Electron.IpcRendererEvent, payload: SearchProgressEvent) => handler(payload);
      ipcRenderer.on('search:progress', wrapped);
      return () => ipcRenderer.removeListener('search:progress', wrapped);
    },
    /** Отменить поиск: работа прекращается, отдаётся частичный результат. */
    cancel: async (args: { searchId: string }) => ipcRenderer.invoke('search:cancel', args),
    /** Текущие состояния поисков — окно открылось посреди операции. */
    progressList: async () => ipcRenderer.invoke('search:progress:list'),
  },
  scan: {
    qrSupported: async () => ({ ok: true as const, supported: typeof nativeQrScanHook() === 'function' }),
    qrScan: async () => {
      const fn = nativeQrScanHook();
      if (typeof fn !== 'function') return { ok: false as const, error: 'Сканирование QR доступно только на планшете' };
      try {
        return await fn();
      } catch (e) {
        return { ok: false as const, error: e instanceof Error ? e.message : String(e ?? 'Не удалось отсканировать') };
      }
    },
    // Сканер документов: канал живёт в main (WIA — Windows), на планшете мост
    // отвечает отказом с названной причиной (см. android-app/src/core/tabletDomains.ts).
    // Что умеет сканер — спрашивается при открытии окна скана (промт #178).
    capabilities: async () => ipcRenderer.invoke('scan:capabilities'),
    /**
     * Состояние устройства — что программа знает о сканере ПРЯМО СЕЙЧАС:
     * устройство, его параметры и когда их прочитали. Без новой разведки.
     */
    device: async () => ipcRenderer.invoke('scan:device'),
    /**
     * Следить за устройством, пока открыто окно скана: параметры перечитываются
     * на лету, и сканер, который оператор включил, появляется в окне сам.
     */
    watch: async (args: { active?: boolean }) => ipcRenderer.invoke('scan:watch', args),
    /** Настройки оператора — помнятся между съёмками. */
    settingsGet: async () => ipcRenderer.invoke('scan:settings:get'),
    settingsSet: async (args: { settings?: unknown }) => ipcRenderer.invoke('scan:settings:set', args),
    document: async (args: { label?: string; settings?: ScanSettings }) =>
      ipcRenderer.invoke('scan:document', args),
    place: async (args: { path: string; fileName: string; label?: string }) =>
      ipcRenderer.invoke('scan:place', args),
    discard: async (args: { path: string }) => ipcRenderer.invoke('scan:discard', args),
    /** Прогресс съёма: этапы «ищем сканер → снимаем → сохраняем». */
    onProgress: (handler: (event: ScanProgressEvent) => void) => {
      const wrapped = (_e: unknown, payload: ScanProgressEvent) => handler(payload);
      ipcRenderer.on('scan:progress', wrapped);
      return () => ipcRenderer.removeListener('scan:progress', wrapped);
    },
    /** Устройство или его параметры изменились — показать оператору новое. */
    onDevice: (handler: (state: ScanDeviceState) => void) => {
      const wrapped = (_e: unknown, payload: ScanDeviceState) => handler(payload);
      ipcRenderer.on('scan:device', wrapped);
      return () => ipcRenderer.removeListener('scan:device', wrapped);
    },
  },
  activity: {
    report: (args: { activeDate: string; activeMs: number }) => ipcRenderer.send('activity:report', args),
  },
  log: {
    send: async (level: 'debug' | 'info' | 'warn' | 'error', message: string) =>
      ipcRenderer.invoke('log:send', { level, message }),
  },
  auth: {
    status: async () => ipcRenderer.invoke('auth:status'),
    sync: async () => ipcRenderer.invoke('auth:sync'),
    login: async (args: { username: string; password: string }) => ipcRenderer.invoke('auth:login', args),
    loginSuggest: async (args: { q: string }) => ipcRenderer.invoke('auth:loginSuggest', args),
    loginMru: async () => ipcRenderer.invoke('auth:loginMru'),
    register: async (args: { login: string; password: string; fullName: string; position: string }) =>
      ipcRenderer.invoke('auth:register', args),
    logout: async (args: { refreshToken?: string }) => ipcRenderer.invoke('auth:logout', args),
    changePassword: async (args: { currentPassword: string; newPassword: string }) => ipcRenderer.invoke('auth:changePassword', args),
    profileGet: async () => ipcRenderer.invoke('auth:profileGet'),
    profileUpdate: async (args: {
      fullName?: string | null;
      position?: string | null;
      sectionName?: string | null;
      chatDisplayName?: string | null;
      telegramLogin?: string | null;
      maxLogin?: string | null;
    }) =>
      ipcRenderer.invoke('auth:profileUpdate', args),
    uiProfileGet: async () => ipcRenderer.invoke('auth:uiProfileGet'),
    uiProfileSet: async (args: { profile: unknown }) => ipcRenderer.invoke('auth:uiProfileSet', args),
    /** Токен для публикации релиза (сервер выдаёт его только админу). */
    releaseToken: async (ttlHours?: number) => ipcRenderer.invoke('auth:releaseToken', { ttlHours }),
  },
  presence: {
    me: async () => ipcRenderer.invoke('presence:me'),
  },
  engines: {
    list: async () => ipcRenderer.invoke('engine:list'),
    create: async () => ipcRenderer.invoke('engine:create'),
    get: async (id: string) => ipcRenderer.invoke('engine:get', id),
    setAttr: async (engineId: string, code: string, value: unknown) =>
      ipcRenderer.invoke('engine:setAttr', engineId, code, value),
    advanceStatus: async (args: { engineId: string; target: 'status_repair_started' | 'status_repaired'; dateMs: number }) =>
      ipcRenderer.invoke('engine:advanceStatus', args),
    delete: async (engineId: string, reason: string) => ipcRenderer.invoke('engine:delete', engineId, reason),
    rmzNumbers: async () => ipcRenderer.invoke('engine:rmzNumbers'),
    findDuplicateCandidates: async (args: { engineNumber: string; excludeEngineId?: string }) =>
      ipcRenderer.invoke('engine:findDuplicateCandidates', args),
    reclamationNatures: async () => ipcRenderer.invoke('engine:reclamationNatures'),
    findInternalNumberDuplicate: async (args: {
      internalNumber: string;
      internalNumberYear: number;
      excludeEngineId?: string;
    }) => ipcRenderer.invoke('engine:findInternalNumberDuplicate', args),
    findExactByNumber: async (args: { query: string }) => ipcRenderer.invoke('engine:findExactByNumber', args),
    characteristics: async () => ipcRenderer.invoke('engine:characteristics'),
    reservation: {
      get: async (engineId: string) => ipcRenderer.invoke('engine:reservation:get', engineId),
      acquire: async (engineId: string) => ipcRenderer.invoke('engine:reservation:acquire', engineId),
      release: async (engineId: string) => ipcRenderer.invoke('engine:reservation:release', engineId),
    },
    dedupeAnalyze: async (args?: { mode?: 'exact' | 'similar' }) =>
      ipcRenderer.invoke('engine:dedupe:analyze', args),
    dedupeMerge: async (args: { survivorId: string; loserIds: string[] }) => ipcRenderer.invoke('engine:dedupe:merge', args),
    card: {
      get: async (id: string) => ipcRenderer.invoke('engines:card:get', id),
      save: async (args: { id: string; fields: Record<string, unknown> }) =>
        ipcRenderer.invoke('engines:card:save', args),
    },
    bulkIntake: {
      preview: async (args: { text: string }) => ipcRenderer.invoke('engines:bulkIntake:preview', args),
      apply: async (args: EngineBulkIntakeApplyInput) => ipcRenderer.invoke('engines:bulkIntake:apply', args),
    },
  },
  // Изделия (продукция) — отдельная сущность рядом с двигателями (заказ
  // владельца 09.12.2026). Чтение — из локальной реплики, отметка этапа —
  // в журнал операций.
  products: {
    list: async () => ipcRenderer.invoke('products:list'),
    get: async (id: string) => ipcRenderer.invoke('products:get', id),
    markStage: async (args: { id: string; code: string; at: number }) =>
      ipcRenderer.invoke('products:stage', args),
  },
  fileSearch: {
    pick: async () => ipcRenderer.invoke('fileSearch:pick'),
    search: async (args: { sources: FileSearchSource[]; query: string }) =>
      ipcRenderer.invoke('fileSearch:search', args),
    context: async (args: { source: FileSearchSource; paragraphIndex: number; count?: number }) =>
      ipcRenderer.invoke('fileSearch:context', args),
    /** Названия для ссылок карточки: id → номер договора / название заказчика. */
    resolveLabels: async (args: { ids: string[] }) => ipcRenderer.invoke('fileSearch:resolveLabels', args),
    sources: {
      get: async () => ipcRenderer.invoke('fileSearch:sources:get'),
      set: async (args: { sources: FileSearchSource[] }) => ipcRenderer.invoke('fileSearch:sources:set', args),
    },
    /** Поиск по папкам: по названию папки или файла (промт КАРМАНА #88). */
    pickFolder: async () => ipcRenderer.invoke('fileSearch:pickFolder'),
    searchFolders: async (args: { query: string; scope?: FileSearchFolderSearchScope }) =>
      ipcRenderer.invoke('fileSearch:searchFolders', args),
    /** Подсказки номера двигателя по неполному номеру («0889» → полный номер). */
    engineNumberSuggestions: async (args: { q: string; limit?: number }) =>
      ipcRenderer.invoke('fileSearch:engineNumberSuggestions', args),
    /** Крупное превью картинки по id, выданному главным процессом. */
    imagePreview: async (args: { id: string }) => ipcRenderer.invoke('fileSearch:imagePreview', args),
    /** Отобранные картинки — на печать (системный диалог печати). */
    printImages: async (args: { ids: string[]; mode?: 'dialog' | 'os' }) =>
      ipcRenderer.invoke('fileSearch:printImages', args),
    /** Умеет ли машина системный мастер печати фотографий (кнопка прячется сама). */
    printCapabilities: async () => ipcRenderer.invoke('fileSearch:printCapabilities'),
    /** Действия над отмеченными локальными файлами (промт КАРМАНА #158). */
    assemblePdf: async (args: { ids: string[]; defaultName?: string }) =>
      ipcRenderer.invoke('fileSearch:assemblePdf', args),
    /** Мастер печати фотографий на все отмеченные снимки сразу (одно окно). */
    printWizard: async (args: { ids: string[] }) => ipcRenderer.invoke('fileSearch:printWizard', args),
    /** Открыть папку, где лежат отмеченные файлы. */
    revealFolder: async (args: { ids: string[] }) => ipcRenderer.invoke('fileSearch:revealFolder', args),
    /** Копии отмеченных файлов во временную папку (для почты и отправки). */
    stageForShare: async (args: { ids: string[]; label?: string }) =>
      ipcRenderer.invoke('fileSearch:stageForShare', args),
    /** Убрать временные копии. */
    cleanupTempFolder: async (args: { folder: string }) => ipcRenderer.invoke('fileSearch:cleanupTempFolder', args),
    /** Скопировать пути отмеченных файлов в буфер. */
    copyPaths: async (args: { ids: string[] }) => ipcRenderer.invoke('fileSearch:copyPaths', args),
    folders: {
      get: async () => ipcRenderer.invoke('fileSearch:folders:get'),
      set: async (args: { folders: FileSearchFolderSource[] }) => ipcRenderer.invoke('fileSearch:folders:set', args),
    },
    /** Карта дерева папки: индекс в фоне, прогресс — оператору (промт КАРМАНА #180). */
    folderIndex: {
      status: async () => ipcRenderer.invoke('fileSearch:folderIndex:status'),
      build: async (args: { sourceIds?: string[] }) => ipcRenderer.invoke('fileSearch:folderIndex:build', args),
      onProgress: (handler: (progress: FolderIndexProgress) => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, payload: FolderIndexProgress) => handler(payload);
        ipcRenderer.on('fileSearch:folderIndex:progress', wrapped);
        return () => ipcRenderer.removeListener('fileSearch:folderIndex:progress', wrapped);
      },
    },
    /** Автосбор фотографий двигателей из папок (промт КАРМАНА #279). */
    photoCollect: {
      /** Отчёт последнего прохода: собрано, пропущено и почему, советы нейросети. */
      report: async () => ipcRenderer.invoke('fileSearch:photoCollect:report'),
      /** Идёт ли сбор сейчас и когда был последний проход. */
      status: async () => ipcRenderer.invoke('fileSearch:photoCollect:status'),
      /** Собрать сейчас — по кнопке оператора. */
      run: async () => ipcRenderer.invoke('fileSearch:photoCollect:run'),
    },
    /** Умный перенос данных двигателей из внешних файлов (09.12.2026). */
    dataImport: {
      /** Отчёт последнего прохода и вопросы, ждущие оператора. */
      report: async () => ipcRenderer.invoke('fileSearch:dataImport:report'),
      /** Идёт ли перенос сейчас и когда был последний проход. */
      status: async () => ipcRenderer.invoke('fileSearch:dataImport:status'),
      /**
       * Текущий снимок хода переноса: что модуль реально сделал.
       *
       * Отдаёт и то, что уже сделано (в т.ч. в фоновом проходе, который
       * начался до открытия панели) — подписка ниже даёт только будущее.
       */
      progress: async () => ipcRenderer.invoke('fileSearch:dataImport:progress'),
      /** Снимок хода по ходу работы — из главного процесса. */
      onProgress: (handler: (progress: EngineDataImportProgress) => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, payload: EngineDataImportProgress) =>
          handler(payload);
        ipcRenderer.on('fileSearch:dataImport:progress', wrapped);
        return () => ipcRenderer.removeListener('fileSearch:dataImport:progress', wrapped);
      },
      /** Перенести сейчас — по кнопке оператора. */
      run: async () => ipcRenderer.invoke('fileSearch:dataImport:run'),
      /** Ответ оператора на вопрос: «записать» или «не записывать». */
      answer: async (args: {
        questionId: string;
        decision: 'write' | 'skip';
        fieldCode?: string | undefined;
        kind?: 'military' | 'civil' | undefined;
      }) => ipcRenderer.invoke('fileSearch:dataImport:answer', args),
    },
  },
  desktopTransfer: {
    sendToColleague: async (args: { fileId: string; recipientUserId: string }) => ipcRenderer.invoke('desktopTransfer:send', args),
    inbox: async () => ipcRenderer.invoke('desktopTransfer:inbox'),
  },
  clientOps: {
    bundle: async () => ipcRenderer.invoke('clientOps:bundle'),
    launch: async (args?: { tab?: string }) => ipcRenderer.invoke('clientOps:launch', args ?? {}),
    reveal: async () => ipcRenderer.invoke('clientOps:reveal'),
    saveCopy: async () => ipcRenderer.invoke('clientOps:saveCopy'),
    adminInstruction: async () => ipcRenderer.invoke('clientOps:adminInstruction'),
    valentinki: {
      // Ответ канала приводим к честному состоянию: на планшете канала нет, мост отвечает
      // отказом, и без приведения renderer обещал бы там оформление, которого не будет.
      status: async () => normalizeValentinkiState(await ipcRenderer.invoke('clientOps:valentinki:status')),
      // Поднять нативное оформление (оверлей).
      launch: async () => ipcRenderer.invoke('clientOps:valentinki:launch'),
      // Снять нативное оформление.
      stop: async () => ipcRenderer.invoke('clientOps:valentinki:stop'),
      // Решение по отдельной программе «Валентинки»: заменить нативной или оставить.
      legacyChoice: async (choice: 'replace' | 'keep') =>
        ipcRenderer.invoke('clientOps:valentinki:legacy-choice', choice),
      // Настройки оформления — прямо в «Матрице РМЗ» (заказ владельца 07.12.2026).
      settings: async () => ipcRenderer.invoke('clientOps:valentinki:settings'),
      setSettings: async (patch: Partial<ValentinkiSettings>) =>
        ipcRenderer.invoke('clientOps:valentinki:settings-set', patch),
      onProgress: (handler: (progress: ValentinkiProgress) => void) => {
        const wrapped = (_e: Electron.IpcRendererEvent, payload: ValentinkiProgress) => handler(payload);
        ipcRenderer.on('clientOps:valentinki:progress', wrapped);
        return () => ipcRenderer.removeListener('clientOps:valentinki:progress', wrapped);
      },
    },
  },
  maintenance: {
    emptyCardsAnalyze: async () => ipcRenderer.invoke('maintenance:emptyCards:analyze'),
    emptyCardsDelete: async (args: { ids: string[] }) => ipcRenderer.invoke('maintenance:emptyCards:delete', args),
  },
  drafts: {
    save: async (args: { cardType: string; cardId: string; kind?: 'recovery' | 'explicit'; title?: string | null; payloadJson?: string | null; baseUpdatedAt?: number | null }) =>
      ipcRenderer.invoke('drafts:save', args),
    list: async () => ipcRenderer.invoke('drafts:list'),
    get: async (args: { cardType: string; cardId: string }) => ipcRenderer.invoke('drafts:get', args),
    clear: async (args: { id?: string; cardType?: string; cardId?: string }) => ipcRenderer.invoke('drafts:clear', args),
    // Событие «черновики изменились»: счётчик на вкладке не должен ждать синка.
    onChanged: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on('drafts:changed', listener);
      return () => ipcRenderer.removeListener('drafts:changed', listener);
    },
  },
  system: {
    clockStatus: async () => ipcRenderer.invoke('system:clockStatus'),
    clockCheck: async () => ipcRenderer.invoke('system:clockCheck'),
    clockSync: async () => ipcRenderer.invoke('system:clockSync'),
    openDateTimeSettings: async () => ipcRenderer.invoke('system:openDateTimeSettings'),
    restart: async () => ipcRenderer.invoke('system:restart'),
  },
  operations: {
    list: async (engineId: string) => ipcRenderer.invoke('ops:list', engineId),
    add: async (engineId: string, operationType: string, status: string, note?: string, metaJson?: string | null) =>
      ipcRenderer.invoke('ops:add', engineId, operationType, status, note, metaJson),
    remove: async (id: string) => ipcRenderer.invoke('ops:delete', id),
    updateManual: async (engineId: string, id: string, patch: { action?: string; at?: number; note?: string; workshopId?: string; workshopName?: string }) =>
      ipcRenderer.invoke('ops:updateManual', engineId, id, patch),
  },
  audit: {
    list: async () => ipcRenderer.invoke('audit:list'),
    add: async (args: { action: string; entityId?: string | null; tableName?: string | null; payload?: unknown }) =>
      ipcRenderer.invoke('audit:add', args),
  },
  sync: {
    run: async () => ipcRenderer.invoke('sync:run'),
    status: async () => ipcRenderer.invoke('sync:status'),
    // Постоянное состояние «требуется обновление» (сервер отказал по версии сборки).
    upgradeRequired: async () => ipcRenderer.invoke('sync:upgradeRequired'),
    configGet: async () => ipcRenderer.invoke('sync:config:get'),
    configSet: async (args: { apiBaseUrl: string }) => ipcRenderer.invoke('sync:config:set', args),
    reset: async () => ipcRenderer.invoke('sync:reset'),
    fullPull: async () => ipcRenderer.invoke('sync:fullPull'),
    resetLocalDb: async () => ipcRenderer.invoke('sync:resetLocalDb'),
    dropRejectedRow: async (args: { table: string; rowId: string }) =>
      ipcRenderer.invoke('sync:dropRejectedRow', args),
    /**
     * Сообщить администратору о застрявшей очереди отправки на сервер (кнопка в
     * баннере). Отчёт уходит на сервер — он кладёт его в чат администратора и во
     * внешние каналы (Telegram, МАКС).
     */
    reportStuckPending: async () => ipcRenderer.invoke('sync:stuckPending:report'),
    /**
     * Текст отчёта по неотправленным данным, лежащим файлом на машине. Отчёт НЕ уходит
     * на сервер: администратору нужен сам файл, а текст оператор копирует и прикладывает
     * к нему.
     */
    pendingExportReport: async () => ipcRenderer.invoke('sync:pendingExport:report'),
    /** Показать файл-выгрузку в Проводнике — чтобы оператор приложил его к отчёту. */
    revealPendingExport: async (args: { name: string }) => ipcRenderer.invoke('sync:pendingExport:reveal', args),
    onProgress: (handler: (event: any) => void) => {
      const wrapped = (_e: Electron.IpcRendererEvent, payload: any) => handler(payload);
      ipcRenderer.on('sync:progress', wrapped);
      return () => ipcRenderer.removeListener('sync:progress', wrapped);
    },
  },
  changes: {
    list: async (args?: { status?: string; limit?: number }) => ipcRenderer.invoke('changes:list', args),
    apply: async (args: { id: string }) => ipcRenderer.invoke('changes:apply', args),
    reject: async (args: { id: string }) => ipcRenderer.invoke('changes:reject', args),
  },
  server: {
    health: async () => ipcRenderer.invoke('server:health'),
  },
  diagnostics: {
    criticalEventsList: async (args?: { days?: number; limit?: number }) => ipcRenderer.invoke('diagnostics:criticalEvents:list', args),
    criticalEventsDelete: async (args: { id: string }) => ipcRenderer.invoke('diagnostics:criticalEvents:delete', args),
    criticalEventsClear: async () => ipcRenderer.invoke('diagnostics:criticalEvents:clear'),
  },
  reports: {
    presetList: async () => ipcRenderer.invoke('reports:presetList'),
    presetPreview: async (args: { presetId: string; filters?: Record<string, unknown> }) => ipcRenderer.invoke('reports:presetPreview', args),
    presetPdf: async (args: { presetId: string; filters?: Record<string, unknown> }) => ipcRenderer.invoke('reports:presetPdf', args),
    presetCsv: async (args: { presetId: string; filters?: Record<string, unknown> }) => ipcRenderer.invoke('reports:presetCsv', args),
    preset1cXml: async (args: { presetId: string; filters?: Record<string, unknown> }) => ipcRenderer.invoke('reports:preset1cXml', args),
    presetPrint: async (args: { presetId: string; filters?: Record<string, unknown> }) => ipcRenderer.invoke('reports:presetPrint', args),
    favoritesGet: async (args?: { userId?: string }) => ipcRenderer.invoke('reports:favoritesGet', args),
    favoritesSet: async (args: { userId?: string; ids: string[] }) => ipcRenderer.invoke('reports:favoritesSet', args),
    templateFavoritesGet: async (args?: { userId?: string }) => ipcRenderer.invoke('reports:templateFavoritesGet', args),
    templateFavoritesSet: async (args: { userId?: string; ids: string[] }) =>
      ipcRenderer.invoke('reports:templateFavoritesSet', args),
    historyList: async (args?: { userId?: string; limit?: number }) => ipcRenderer.invoke('reports:historyList', args),
    historyAdd: async (args: {
      userId?: string;
      entry: {
        presetId: string;
        title: string;
        generatedAt: number;
        filters?: Record<string, unknown>;
        disabled?: string[];
        rowCount?: number;
      };
    }) => ipcRenderer.invoke('reports:historyAdd', args),
    historyMerge: async (args: { userId?: string; entries: unknown[] }) => ipcRenderer.invoke('reports:historyMerge', args),
    customTemplatesExport: async (args: { userId?: string }) => ipcRenderer.invoke('reports:customTemplatesExport', args),
    customTemplatesImport: async (args: { userId?: string; templates: unknown[] }) =>
      ipcRenderer.invoke('reports:customTemplatesImport', args),
    filterTemplatesList: async (args: { userId?: string; presetId: string }) =>
      ipcRenderer.invoke('reports:filterTemplatesList', args),
    filterTemplatesExportAll: async (args: { userId?: string }) => ipcRenderer.invoke('reports:filterTemplatesExportAll', args),
    popularFilters: async (args: { presetId: string }) => ipcRenderer.invoke('reports:popularFilters', args),
    filterTemplatesImportAll: async (args: { userId?: string; byPreset: Record<string, unknown> }) =>
      ipcRenderer.invoke('reports:filterTemplatesImportAll', args),
    filterTemplateSave: async (args: {
      userId?: string;
      presetId: string;
      // `enabled` — перечень включённых ступеней (список двигателей, промт КАРМАНА #181):
      // без него шаблон потерял бы половину состояния по дороге в профиль оператора.
      // `mode` — режим списка (`all` | `atPlant`, промт КАРМАНА #493): список двигателей
      // помнит в шаблоне срез «Сейчас на заводе».
      template: { id?: string; name: string; filters: Record<string, unknown>; disabled: string[]; enabled?: string[]; mode?: string; description?: string };
    }) => ipcRenderer.invoke('reports:filterTemplateSave', args),
    filterTemplateDelete: async (args: { userId?: string; presetId: string; templateId: string }) =>
      ipcRenderer.invoke('reports:filterTemplateDelete', args),
    customSources: async () => ipcRenderer.invoke('reports:customSources'),
    customRun: async (args: { spec: unknown }) => ipcRenderer.invoke('reports:customRun', args),
    customPrint: async (args: { spec: unknown }) => ipcRenderer.invoke('reports:customPrint', args),
    customCsv: async (args: { spec: unknown }) => ipcRenderer.invoke('reports:customCsv', args),
    customTemplatesList: async (args?: { userId?: string }) => ipcRenderer.invoke('reports:customTemplatesList', args),
    customTemplateSave: async (args: { userId?: string; template: { id?: string; name: string; spec: unknown; shared?: boolean } }) =>
      ipcRenderer.invoke('reports:customTemplateSave', args),
    customTemplateDelete: async (args: { userId?: string; templateId: string }) =>
      ipcRenderer.invoke('reports:customTemplateDelete', args),
    periodStagesCsv: async (args: { startMs?: number; endMs: number }) => ipcRenderer.invoke('reports:periodStagesCsv', args),
    periodStagesByLinkCsv: async (args: { startMs?: number; endMs: number; linkAttrCode: string }) =>
      ipcRenderer.invoke('reports:periodStagesByLinkCsv', args),
    defectSupplyPreview: async (args: {
      startMs?: number;
      endMs: number;
      contractIds?: string[];
      brandIds?: string[];
      includePurchases?: boolean;
    }) => ipcRenderer.invoke('reports:defectSupplyPreview', args),
    defectSupplyPdf: async (args: {
      startMs?: number;
      endMs: number;
      contractIds?: string[];
      contractLabels: string[];
      brandIds?: string[];
      includePurchases?: boolean;
    }) =>
      ipcRenderer.invoke('reports:defectSupplyPdf', args),
    defectSupplyPrint: async (args: {
      startMs?: number;
      endMs: number;
      contractIds?: string[];
      contractLabels: string[];
      brandIds?: string[];
      includePurchases?: boolean;
    }) =>
      ipcRenderer.invoke('reports:defectSupplyPrint', args),
  },
  sections: {
    favoritesGet: async (args?: { userId?: string }) => ipcRenderer.invoke('sections:favoritesGet', args),
    favoritesSet: async (args: { userId?: string; ids: string[] }) => ipcRenderer.invoke('sections:favoritesSet', args),
  },
  /**
   * Карта функций программы: разделы, модули, списки, действия, сущности — как
   * называются в исходниках и как связаны. Правка названия живёт отдельно от
   * канонических данных.
   */
  featureMap: {
    list: async () => ipcRenderer.invoke('featureMap:list'),
    setTitle: async (args: { id: string; title: string }) => ipcRenderer.invoke('featureMap:setTitle', args),
  },
  scrapCriterion: {
    /** Детали-критерии утиля: помеченные на карточках деталей. */
    /** Наполнить набор критериями по умолчанию (картерные детали) — одноразово. */
    seed: async () => ipcRenderer.invoke('scrap:criterion:seed'),
    /** Текущее состояние метки по детали (для карточки детали). */
    get: async (args: { partId: string }) => ipcRenderer.invoke('scrap:criterion:get', args),
    list: async () => ipcRenderer.invoke('scrap:criterion:list'),
    /** Сухой прогон: сколько двигателей затронет метка на этих деталях. */
    impact: async (args: { partIds: string[] }) => ipcRenderer.invoke('scrap:criterion:impact', args),
    /** Поставить/снять метку «уводит двигатель в утиль» на детали. */
    set: async (args: { partId: string; enabled: boolean }) => ipcRenderer.invoke('scrap:criterion:set', args),
  },
  engineScrap: {
    /** Причины снятия утиля (закупка / ремонт / иное) — их спрашивает программа. */
    reasons: async () => ipcRenderer.invoke('engines:scrap:reasons'),
    /**
     * «Деталь отремонтирована»: снять утиль двигателя (след в истории ремонта с причиной
     * и автором + снятие глобального статуса + возврат детали в ремонтный фонд).
     */
    resolve: async (args: {
      engineId: string;
      partId?: string | null;
      partLabel?: string | null;
      outcome?: 'repaired' | 'replaced';
      reason: string;
      atMs?: number | null;
    }) => ipcRenderer.invoke('engines:scrap:resolve', args),
    /** Проверка согласованности «утиль ↔ этап ремонта»: перечень расхождений. */
    consistency: async () => ipcRenderer.invoke('engines:scrap:consistency'),
  },
  reportsBuilder: {
    meta: async () => ipcRenderer.invoke('reportsBuilder:meta'),
    preview: async (args: any) => ipcRenderer.invoke('reportsBuilder:preview', args),
    export: async (args: any) => ipcRenderer.invoke('reportsBuilder:export', args),
    exportPdf: async (args: any) => ipcRenderer.invoke('reportsBuilder:exportPdf', args),
    print: async (args: any) => ipcRenderer.invoke('reportsBuilder:print', args),
  },
  admin: {
    // Админ-консоль: клиенты парка, диагностика, статистика журнала.
    // Экраны старого веб-админа, перенесённые в общий рендерер (15.12.2026):
    // дверь одна и та же (сервер), копии интерфейса нет.
    clients: {
      list: async () => ipcRenderer.invoke('admin:clients:list'),
      update: async (args: { clientId: string; updatesEnabled?: boolean; torrentEnabled?: boolean; loggingEnabled?: boolean; loggingMode?: string }) =>
        ipcRenderer.invoke('admin:clients:update', args),
      syncRequest: async (args: { clientId: string; type: string; payload?: unknown }) =>
        ipcRenderer.invoke('admin:clients:syncRequest', args),
      remove: async (args: { clientId: string }) => ipcRenderer.invoke('admin:clients:remove', args),
    },
    diagnostics: {
      consistency: async () => ipcRenderer.invoke('admin:diagnostics:consistency'),
      runConsistency: async () => ipcRenderer.invoke('admin:diagnostics:runConsistency'),
      pipelineHealth: async () => ipcRenderer.invoke('admin:diagnostics:pipelineHealth'),
      clientLastError: async (args: { clientId: string }) => ipcRenderer.invoke('admin:diagnostics:clientLastError', args),
    },
    statisticsStatus: async () => ipcRenderer.invoke('admin:statistics:status'),
    entityTypes: {
      list: async () => ipcRenderer.invoke('admin:entityTypes:list'),
      upsert: async (args: { id?: string; code: string; name: string }) => ipcRenderer.invoke('admin:entityTypes:upsert', args),
      deleteInfo: async (entityTypeId: string) => ipcRenderer.invoke('admin:entityTypes:deleteInfo', entityTypeId),
      delete: async (args: { entityTypeId: string; deleteEntities: boolean; deleteDefs: boolean }) =>
        ipcRenderer.invoke('admin:entityTypes:delete', args),
      resyncFromServer: async (entityTypeId: string) => ipcRenderer.invoke('admin:entityTypes:resyncFromServer', entityTypeId),
      resyncAllFromServer: async () => ipcRenderer.invoke('admin:entityTypes:resyncAllFromServer'),
    },
    attributeDefs: {
      listByEntityType: async (entityTypeId: string) => ipcRenderer.invoke('admin:attributeDefs:listByEntityType', entityTypeId),
      upsert: async (args: {
        id?: string;
        entityTypeId: string;
        code: string;
        name: string;
        dataType: string;
        isRequired?: boolean;
        sortOrder?: number;
        metaJson?: string | null;
      }) => ipcRenderer.invoke('admin:attributeDefs:upsert', args),
      deleteInfo: async (attributeDefId: string) => ipcRenderer.invoke('admin:attributeDefs:deleteInfo', attributeDefId),
      delete: async (args: { attributeDefId: string; deleteValues: boolean }) => ipcRenderer.invoke('admin:attributeDefs:delete', args),
    },
    services: {
      list: async () => ipcRenderer.invoke('admin:services:list'),
      get: async (id: string) => ipcRenderer.invoke('admin:services:get', id),
      save: async (args: unknown) => ipcRenderer.invoke('admin:services:save', args),
    },
    entities: {
      listByEntityType: async (entityTypeId: string) => ipcRenderer.invoke('admin:entities:listByEntityType', entityTypeId),
      // Список типа сразу с атрибутами: один вызов вместо «список + get на каждую строку».
      listByEntityTypeWithAttrs: async (entityTypeId: string) =>
        ipcRenderer.invoke('admin:entities:listByEntityTypeWithAttrs', entityTypeId) as Promise<
          Array<{ id: string; updatedAt: number; attributes: Record<string, unknown> }>
        >,
      create: async (entityTypeId: string) => ipcRenderer.invoke('admin:entities:create', entityTypeId),
      get: async (id: string, fallbackTypeId?: string) => ipcRenderer.invoke('admin:entities:get', id, fallbackTypeId),
      setAttr: async (entityId: string, code: string, value: unknown, fallbackTypeId?: string) =>
        ipcRenderer.invoke('admin:entities:setAttr', entityId, code, value, fallbackTypeId),
      findDuplicates: async (args: { entityTypeId: string; query: { name?: string; article?: string; inn?: string; price?: number }; excludeEntityId?: string }) =>
        ipcRenderer.invoke('admin:entities:findDuplicates', args),
      deleteInfo: async (entityId: string) => ipcRenderer.invoke('admin:entities:deleteInfo', entityId),
      incomingReferences: async (entityId: string) => ipcRenderer.invoke('admin:entities:incomingReferences', entityId),
      resolveAndDelete: async (entityId: string, opts: { mode: 'remove' | 'replace' | 'leave'; replacementId?: string }) =>
        ipcRenderer.invoke('admin:entities:resolveAndDelete', entityId, opts),
      detachLinksAndDelete: async (entityId: string) => ipcRenderer.invoke('admin:entities:detachLinksAndDelete', entityId),
      softDelete: async (entityId: string) => ipcRenderer.invoke('admin:entities:softDelete', entityId),
    },
    users: {
      list: async () => ipcRenderer.invoke('admin:users:list'),
      create: async (args: { login: string; password: string; role: string; fullName?: string; accessEnabled?: boolean }) =>
        ipcRenderer.invoke('admin:users:create', args),
      update: async (userId: string, args: { role?: string; accessEnabled?: boolean; password?: string; login?: string; fullName?: string }) =>
        ipcRenderer.invoke('admin:users:update', userId, args),
      deleteRequest: async (userId: string) => ipcRenderer.invoke('admin:users:deleteRequest', userId),
      deleteConfirm: async (userId: string) => ipcRenderer.invoke('admin:users:deleteConfirm', userId),
      deleteCancel: async (userId: string) => ipcRenderer.invoke('admin:users:deleteCancel', userId),
      changeRequestsList: async () => ipcRenderer.invoke('admin:users:changeRequestsList'),
      changeRequestsDecide: async (args: { id: string; action: 'approve' | 'reject'; note?: string }) =>
        ipcRenderer.invoke('admin:users:changeRequestsDecide', args),
      pendingApprove: async (args: { pendingUserId: string; action: 'approve' | 'merge'; role?: 'user' | 'admin'; targetUserId?: string }) =>
        ipcRenderer.invoke('admin:users:pendingApprove', args),
      permissionsGet: async (userId: string) => ipcRenderer.invoke('admin:users:permissionsGet', userId),
      permissionsSet: async (userId: string, set: Record<string, boolean>) => ipcRenderer.invoke('admin:users:permissionsSet', userId, set),
      sectionAccessSet: async (userId: string, membership: Record<string, string>) =>
        ipcRenderer.invoke('admin:users:sectionAccessSet', userId, membership),
      sectionAccessSetOne: async (userId: string, sectionId: string, level: 'viewer' | 'editor' | null) =>
        ipcRenderer.invoke('admin:users:sectionAccessSetOne', userId, sectionId, level),
      delegationsList: async (userId: string) => ipcRenderer.invoke('admin:users:delegationsList', userId),
      delegationCreate: async (args: {
        fromUserId: string;
        toUserId: string;
        permCode: string;
        startsAt?: number;
        endsAt: number;
        note?: string;
      }) => ipcRenderer.invoke('admin:users:delegationCreate', args),
      delegationRevoke: async (args: { id: string; note?: string }) => ipcRenderer.invoke('admin:users:delegationRevoke', args),
      // Отчёт о доступах и пересинхронизация сотрудников — экраны админ-консоли
      // веба переезжают в общий рендерер, и мост должен дотянуть эти два вызова.
      accessReport: async () => ipcRenderer.invoke('admin:users:accessReport'),
      resyncEmployees: async () => ipcRenderer.invoke('admin:users:resyncEmployees'),
    },
    // Публикация релиза и метаданные обновления — блок «Ledger: публикация
    // релиза» экрана «Админ». В вебе эти адреса звались напрямую, теперь идут
    // через мост: тело то же, запрос летит из главного процесса.
    releases: {
      publish: async (args: {
        version: string;
        notes?: string;
        sha256?: string;
        fileName?: string;
        size?: number;
        metadata?: Record<string, unknown>;
      }) => ipcRenderer.invoke('admin:releases:publish', args),
      latest: async () => ipcRenderer.invoke('admin:releases:latest'),
    },
    updates: {
      latestMeta: async () => ipcRenderer.invoke('admin:updates:latestMeta'),
    },
    audit: {
      list: async (args?: { limit?: number; fromMs?: number; toMs?: number; actor?: string; actionType?: string }) =>
        ipcRenderer.invoke('admin:audit:list', args),
      dailySummary: async (args?: { date?: string; cutoffHour?: number }) => ipcRenderer.invoke('admin:audit:dailySummary', args),
      document: async (args: { entityId: string; limit?: number }) => ipcRenderer.invoke('admin:audit:document', args),
    },
    /** «Удалённое за 3 дня»: список, восстановление, окончательное удаление. */
    deleted: {
      list: async (args?: { days?: number }) => ipcRenderer.invoke('admin:deleted:list', args),
      describe: async (args: { kind: string; id: string }) => ipcRenderer.invoke('admin:deleted:describe', args),
      restore: async (args: { kind: string; id: string }) => ipcRenderer.invoke('admin:deleted:restore', args),
      purge: async (args: { kind: string; id: string }) => ipcRenderer.invoke('admin:deleted:purge', args),
    },
  },
  access: {
    sectionsSelf: async () => ipcRenderer.invoke('access:sections:self'),
    /**
     * Откуда взят membership: `replica` (канон) / `legacy_eav` (замороженное зеркало —
     * ответ не авторитетен) / `none`. Меню говорит по нему ПРАВДУ, почему закрыт раздел.
     */
    sectionsSelfSource: async () => ipcRenderer.invoke('access:sections:self:source'),
  },
  employees: {
    list: async () => ipcRenderer.invoke('employees:list'),
    get: async (id: string) => ipcRenderer.invoke('employees:get', id),
    create: async () => ipcRenderer.invoke('employees:create'),
    setAttr: async (employeeId: string, code: string, value: unknown, opts?: { force?: boolean }) =>
      ipcRenderer.invoke('employees:setAttr', employeeId, code, value, opts),
    cardSave: async (employeeId: string, fields: Record<string, unknown>, opts?: { force?: boolean }) =>
      ipcRenderer.invoke('employees:card:save', employeeId, fields, opts),
    dedupeOverride: async (args: { employeeId: string; reason: string }) =>
      ipcRenderer.invoke('employees:dedupeOverride', args),
    delete: async (employeeId: string) => ipcRenderer.invoke('employees:delete', employeeId),
    merge: async () => ipcRenderer.invoke('employees:merge'),
    resyncFromServer: async () => ipcRenderer.invoke('employees:resyncFromServer'),
    dedupeAnalyze: async () => ipcRenderer.invoke('employees:dedupeAnalyze'),
    dedupeCheck: async (args: { fullName?: string; personnelNumber?: string; excludeId?: string }) =>
      ipcRenderer.invoke('employees:dedupeCheck', args),
    dedupeMerge: async (args: { survivorId: string; loserIds: string[]; dryRun?: boolean }) =>
      ipcRenderer.invoke('employees:dedupeMerge', args),
    departmentsList: async () => ipcRenderer.invoke('employees:departments:list'),
    positionsList: async () => ipcRenderer.invoke('employees:positions:list'),
    positionsCreate: async (label: string) => ipcRenderer.invoke('employees:positions:create', label),
    defs: async () => ipcRenderer.invoke('employees:defs'),
    permissionsGet: async (userId: string) => ipcRenderer.invoke('employees:permissionsGet', userId),
    sectionMembershipGet: async (userId: string) => ipcRenderer.invoke('employees:sectionMembershipGet', userId),
  },
  timesheets: {
    codes: async () => ipcRenderer.invoke('timesheets:codes'),
    departments: async () => ipcRenderer.invoke('timesheets:departments'),
    list: async (args?: { workshopId?: string; departmentId?: string; year?: number }) => ipcRenderer.invoke('timesheets:list', args),
    get: async (id: string) => ipcRenderer.invoke('timesheets:get', id),
    create: async (args: { workshopId?: string; departmentId?: string; year: number; month: number; weekMode?: 5 | 6; shiftHours?: number }) =>
      ipcRenderer.invoke('timesheets:create', args),
    update: async (args: { id: string; status?: 'draft' | 'closed'; weekMode?: 5 | 6; normHours?: number | null }) =>
      ipcRenderer.invoke('timesheets:update', args),
    delete: async (id: string) => ipcRenderer.invoke('timesheets:delete', id),
    addRows: async (args: { timesheetId: string; employees: Array<{ employeeId: string; tabNumber?: string | null; position?: string | null }> }) =>
      ipcRenderer.invoke('timesheets:addRows', args),
    removeRow: async (rowId: string) => ipcRenderer.invoke('timesheets:removeRow', rowId),
    reorderRows: async (args: { timesheetId: string; rowIds: string[] }) => ipcRenderer.invoke('timesheets:reorderRows', args),
    setCells: async (args: { rowId: string; cells: Array<{ day: number; code?: string | null; hours?: number | null; comment?: string | null }> }) =>
      ipcRenderer.invoke('timesheets:setCells', args),
  },
  update: {
    check: async () => ipcRenderer.invoke('update:check'),
    status: async () => ipcRenderer.invoke('update:status'),
    reset: async () => ipcRenderer.invoke('update:reset'),
    downloadDirGet: async () => ipcRenderer.invoke('update:downloadDir:get'),
    downloadDirPick: async () => ipcRenderer.invoke('update:downloadDir:pick'),
    installNow: async () => ipcRenderer.invoke('update:installNow'),
    onState: (handler: (payload: any) => void) => {
      const wrapped = (_e: Electron.IpcRendererEvent, payload: any) => handler(payload);
      ipcRenderer.on('update:appState', wrapped);
      return () => ipcRenderer.removeListener('update:appState', wrapped);
    },
  },
  checklists: {
    templatesList: async (args?: { stage?: string }) => ipcRenderer.invoke('checklists:templates:list', args),
    engineGet: async (args: { engineId: string; stage: string }) => ipcRenderer.invoke('checklists:engine:get', args),
    engineSave: async (args: {
      engineId: string;
      stage: string;
      templateId: string;
      operationId?: string | null;
      answers: unknown;
      auto?: boolean;
    }) =>
      ipcRenderer.invoke('checklists:engine:save', args),
    engineActSnapshot: async (args: {
      engineId: string;
      actType: 'completeness' | 'defect' | 'claim';
      rows: unknown[];
      header: { engineBrand: string; engineNumber: string; contractNumber: string; engineInternalNumber?: string };
      answers: unknown;
      selectedCount: number;
    }) => ipcRenderer.invoke('checklists:engine:actSnapshot', args),
    engineActVersions: async (args: { engineId: string; actType: 'completeness' | 'defect' | 'claim' }) =>
      ipcRenderer.invoke('checklists:engine:actVersions', args),
    engineSetAnswerDate: async (args: { engineId: string; stage: string; code: string; atMs: number }) =>
      ipcRenderer.invoke('checklists:engine:setAnswerDate', args),
    enginePartStatusEvents: async (args: { engineId: string }) =>
      ipcRenderer.invoke('checklists:engine:partStatusEvents', args),
    engineStampedInstances: async (args: { engineId: string }) =>
      ipcRenderer.invoke('checklists:engine:stampedInstances', args),
    requirementVersions: async (args: { engineId: string }) =>
      ipcRenderer.invoke('checklists:engine:requirementVersions', args),
    requirementSnapshot: async (args: {
      engineId: string;
      instances: unknown[];
      header: { engineBrand: string; engineNumber: string; contractNumber: string; engineInternalNumber?: string };
    }) => ipcRenderer.invoke('checklists:engine:requirementSnapshot', args),
  },
  supplyRequests: {
    list: async (args?: { q?: string; month?: string }) => ipcRenderer.invoke('supplyRequests:list', args),
    get: async (id: string) => ipcRenderer.invoke('supplyRequests:get', id),
    create: async () => ipcRenderer.invoke('supplyRequests:create'),
    update: async (args: { id: string; payload: unknown }) => ipcRenderer.invoke('supplyRequests:update', args),
    delete: async (id: string) => ipcRenderer.invoke('supplyRequests:delete', id),
    transition: async (args: { id: string; action: string; note?: string | null }) => ipcRenderer.invoke('supplyRequests:transition', args),
  },
  uiScreens: {
    list: async () => ipcRenderer.invoke('uiScreens:list'),
    get: async (id: string) => ipcRenderer.invoke('uiScreens:get', id),
    save: async (args: { id?: string; name: string; sectionId: string; specJson: string }) =>
      ipcRenderer.invoke('uiScreens:save', args),
    delete: async (id: string) => ipcRenderer.invoke('uiScreens:delete', id),
  },
  workOrders: {
    list: async (args?: { q?: string; month?: string }) => ipcRenderer.invoke('workOrders:list', args),
    get: async (id: string) => ipcRenderer.invoke('workOrders:get', id),
    // «Где используется деталь»: один вызов вместо открытия каждого наряда по очереди.
    usageByPart: async (partId: string) => ipcRenderer.invoke('workOrders:usageByPart', partId),
    activeAssemblyVariant: async (engineId: string) => ipcRenderer.invoke('workOrders:activeAssemblyVariant', engineId),
    // Гейт дублей: сборочные наряды этого двигателя (кроме `excludeId` — самого редактируемого).
    assemblyForEngine: async (args: { engineId: string; excludeId?: string }) =>
      ipcRenderer.invoke('workOrders:assemblyForEngine', args),
    create: async () => ipcRenderer.invoke('workOrders:create'),
    update: async (args: { id: string; payload: unknown }) => ipcRenderer.invoke('workOrders:update', args),
    setNumber: async (args: { id: string; workOrderNumber: number }) => ipcRenderer.invoke('workOrders:setNumber', args),
    delete: async (id: string) => ipcRenderer.invoke('workOrders:delete', id),
    close: async (args: { operationId: string; expectedUpdatedAt?: number }) => ipcRenderer.invoke('workOrders:close', args),
    saveAssemblyDraft: async (args: { operationId: string; expectedUpdatedAt?: number }) =>
      ipcRenderer.invoke('workOrders:saveAssemblyDraft', args),
    issueAssembly: async (args: { operationId: string }) => ipcRenderer.invoke('workOrders:issueAssembly', args),
    setIssuedState: async (args: { operationId: string; issued: boolean; reason?: string }) =>
      ipcRenderer.invoke('workOrders:setIssuedState', args),
    requestAssemblyShortageApproval: async (args: { operationId: string; reason: string }) =>
      ipcRenderer.invoke('workOrders:requestAssemblyShortageApproval', args),
    getAssemblyShortageApproval: async (args: { operationId: string }) =>
      ipcRenderer.invoke('workOrders:getAssemblyShortageApproval', args),
    decideAssemblyShortageApproval: async (args: { approvalId: string; approve: boolean; reason: string }) =>
      ipcRenderer.invoke('workOrders:decideAssemblyShortageApproval', args),
    postAssembly: async (args: { operationId: string; expectedUpdatedAt?: number }) =>
      ipcRenderer.invoke('workOrders:postAssembly', args),
    deleteAssemblyDraft: async (args: { operationId: string; expectedUpdatedAt?: number }) =>
      ipcRenderer.invoke('workOrders:deleteAssemblyDraft', args),
    createAssemblyFromForecast: async (args: {
      variantKey: string;
      brandId: string;
      engineBrandName?: string;
      requiredParts: Array<{ partId: string; qty: number; partLabel: string; sourceWarehouseId?: string }>;
      engineId?: string;
      engineNumber?: string;
    }) => ipcRenderer.invoke('workOrders:createAssemblyFromForecast', args),
    assemblyReturn: async (args: {
      engineId: string;
      reason?: string | null;
      docDate?: number;
      lines: Array<{ nomenclatureId: string; qty: number; mode: 'rework' | 'scrap' }>;
    }) => ipcRenderer.invoke('workOrders:assemblyReturn', args),
    assemblyInProgress: async (engineId: string) => ipcRenderer.invoke('workOrders:assemblyInProgress', engineId),
    createRepairFromDefects: async (args: {
      engineId: string;
      engineNumber?: string;
      engineBrandId?: string;
      engineBrandName?: string;
      items: Array<{ partId: string; qty: number; partLabel: string }>;
    }) => ipcRenderer.invoke('workOrders:createRepairFromDefects', args),
    engineRepairPartStates: async (engineId: string) => ipcRenderer.invoke('workOrders:engineRepairPartStates', engineId),
  },
  workOrderTemplates: {
    list: async (args?: { kind?: string }) => ipcRenderer.invoke('workOrderTemplates:list', args),
    get: async (id: string) => ipcRenderer.invoke('workOrderTemplates:get', id),
    create: async (args: {
      workOrderKind: string;
      name: string;
      payloadOverrides?: Record<string, unknown>;
      hiddenFields?: string[];
      lines?: Array<Record<string, unknown>>;
    }) => ipcRenderer.invoke('workOrderTemplates:create', args),
    update: async (args: {
      id: string;
      name?: string;
      payloadOverrides?: Record<string, unknown>;
      hiddenFields?: string[];
      lines?: Array<Record<string, unknown>>;
    }) => ipcRenderer.invoke('workOrderTemplates:update', args),
    delete: async (id: string) => ipcRenderer.invoke('workOrderTemplates:delete', id),
  },
  engineActTemplates: {
    list: async (args?: { engineBrandId?: string }) => ipcRenderer.invoke('engineActTemplates:list', args),
    get: async (id: string) => ipcRenderer.invoke('engineActTemplates:get', id),
    create: async (args: { engineBrandId: string; name: string; payload?: Record<string, unknown> }) =>
      ipcRenderer.invoke('engineActTemplates:create', args),
    update: async (args: { id: string; name?: string; payload?: Record<string, unknown> }) =>
      ipcRenderer.invoke('engineActTemplates:update', args),
    delete: async (id: string) => ipcRenderer.invoke('engineActTemplates:delete', id),
  },
  signatureCaptions: {
    list: async () => ipcRenderer.invoke('signatureCaptions:list'),
    add: async (args: { text: string }) => ipcRenderer.invoke('signatureCaptions:add', args),
  },
  workshops: {
    list: async (args?: { activeOnly?: boolean }) => ipcRenderer.invoke('workshops:list', args),
    stats: async (args?: { from?: string; to?: string; workshopId?: string }) =>
      ipcRenderer.invoke('workshops:stats', args),
    upsert: async (args: { id?: string; code: string; name: string; isActive?: boolean; displayOrder?: number; metadataJson?: string | null }) =>
      ipcRenderer.invoke('workshops:upsert', args),
    delete: async (id: string) => ipcRenderer.invoke('workshops:delete', id),
    getRepairTemplate: async (workshopId: string) =>
      ipcRenderer.invoke('workshops:getRepairTemplate', workshopId),
    setRepairTemplate: async (args: {
      workshopId: string;
      lines: Array<{ nomenclatureId: string; unit: string; defaultQty?: number; serviceId?: string }>;
    }) => ipcRenderer.invoke('workshops:setRepairTemplate', args),
    listRepairTemplates: async (workshopId: string) =>
      ipcRenderer.invoke('workshops:listRepairTemplates', workshopId),
    getRepairTemplateById: async (args: { workshopId: string; templateId: string }) =>
      ipcRenderer.invoke('workshops:getRepairTemplateById', args),
    createRepairTemplate: async (args: {
      workshopId: string;
      name: string;
      lines: Array<{ nomenclatureId: string; unit: string; defaultQty?: number; serviceId?: string }>;
    }) => ipcRenderer.invoke('workshops:createRepairTemplate', args),
    updateRepairTemplate: async (args: {
      workshopId: string;
      templateId: string;
      name?: string;
      lines?: Array<{ nomenclatureId: string; unit: string; defaultQty?: number; serviceId?: string }>;
    }) => ipcRenderer.invoke('workshops:updateRepairTemplate', args),
    deleteRepairTemplate: async (args: { workshopId: string; templateId: string }) =>
      ipcRenderer.invoke('workshops:deleteRepairTemplate', args),
  },
  warehouseLocations: {
    list: async (args?: { type?: 'system' | 'workshop' | 'regular'; activeOnly?: boolean }) =>
      ipcRenderer.invoke('warehouseLocations:list', args),
    registerUsage: async () => ipcRenderer.invoke('warehouseLocations:registerUsage'),
    upsert: async (args: {
      id?: string;
      type: 'workshop' | 'regular';
      code: string;
      name: string;
      workshopId?: string | null;
      isActive?: boolean;
      sortOrder?: number;
      metadataJson?: string | null;
    }) => ipcRenderer.invoke('warehouseLocations:upsert', args),
    delete: async (id: string) => ipcRenderer.invoke('warehouseLocations:delete', id),
  },
  servicePricing: {
    orders: {
      list: async (args?: { status?: string }) => ipcRenderer.invoke('servicePricing:orders:list', args),
      upsert: async (args: {
        id?: string;
        orderNumber: string;
        orderDate: number;
        title: string;
        notes?: string | null;
        documentLink?: string | null;
        issuedByEmployeeId?: string | null;
        effectiveFrom: number;
        status?: string;
      }) => ipcRenderer.invoke('servicePricing:orders:upsert', args),
      delete: async (id: string) => ipcRenderer.invoke('servicePricing:orders:delete', id),
    },
    history: {
      list: async (args?: { orderId?: string; serviceId?: string; nomenclatureId?: string }) => ipcRenderer.invoke('servicePricing:history:list', args),
      set: async (args: { serviceId: string; orderId: string; price: number; effectiveFrom?: number; notes?: string | null }) =>
        ipcRenderer.invoke('servicePricing:history:set', args),
      delete: async (id: string) => ipcRenderer.invoke('servicePricing:history:delete', id),
    },
    current: async (serviceId: string) => ipcRenderer.invoke('servicePricing:current', serviceId),
  },
  ppe: {
    norms: {
      // Вид набора: 'workwear' — спецодежда, 'soap' — мыло (промты КАРМАНА #21/#26).
      list: async (args?: { postTitle?: string; gender?: 'M' | 'F'; season?: 'winter' | 'summer'; kind?: 'workwear' | 'soap' }) =>
        ipcRenderer.invoke('ppe:norms:list', args),
      get: async (id: string) => ipcRenderer.invoke('ppe:norms:get', id),
      // Срок носки по позиции проставляет кладовщик: у годовой нормы срока в приказе нет.
      setWearPeriod: async (args: { id: string; wearMonths: number | null }) =>
        ipcRenderer.invoke('ppe:normLines:wearPeriod:set', args),
      upsert: async (args: {
        id?: string;
        name: string;
        postTitle?: string | null;
        departmentId?: string | null;
        gender?: 'M' | 'F' | null;
        season?: 'winter' | 'summer' | null;
        isDuty?: boolean;
        kind?: 'workwear' | 'soap' | null;
        validFrom?: number;
        validTo?: number | null;
        lines: Array<{ nomenclatureId: string; qty: number; wearMonths: number | null; wearKind?: string | null }>;
      }) => ipcRenderer.invoke('ppe:norms:upsert', args),
    },
    // Журнал приёмки СИЗ: факты выдачи + контекст нормы + отчёт «невыданное».
    journal: {
      list: async (args: { fromMs?: number; toMs?: number; employeeId?: string | null }) =>
        ipcRenderer.invoke('ppe:journal:list', args),
    },
    cards: {
      // Вид карточки: 'workwear' — спецодежда, 'soap' — мыло (промты КАРМАНА #21/#26).
      open: async (args: { employeeId: string; kind?: 'workwear' | 'soap' }) => ipcRenderer.invoke('ppe:cards:open', args),
      get: async (id: string) => ipcRenderer.invoke('ppe:cards:get', id),
      /** Список карточек: строка на сотрудника, сроки считает сервер тем же ядром, что и карточка. */
      overview: async () => ipcRenderer.invoke('ppe:cards:overview'),
      byEmployee: async (employeeId: string, kind?: 'workwear' | 'soap') => ipcRenderer.invoke('ppe:cards:byEmployee', employeeId, kind),
      assignNorms: async (args: { cardId: string; normSetIds: string[] }) => ipcRenderer.invoke('ppe:cards:assignNorms', args),
      /**
       * Набор норм заводится прямо из карточки СИЗ — одним действием (промт КАРМАНА #21):
       * набор создаётся и сразу назначается карточке, без правки приказа.
       */
      createNormSet: async (args: {
        cardId: string;
        name: string;
        kind?: 'workwear' | 'soap' | null;
        postTitle?: string | null;
        lines: Array<{ nomenclatureId: string; qty: number; wearMonths: number | null }>;
      }) => ipcRenderer.invoke('ppe:cards:createNormSet', args),
      close: async (id: string) => ipcRenderer.invoke('ppe:cards:close', id),
      issue: async (args: { cardId: string; warehouseId: string; docNo?: string; lines: Array<{ nomenclatureId: string; qty: number }> }) =>
        ipcRenderer.invoke('ppe:cards:issue', args),
    },
    // Возврат СИЗ (миграция 0126): «получил обратно» по строке выдачи.
    issueEntries: {
      markReturned: async (args: { entryId: string; returnedAt?: number | null; wearPercent?: number | null }) =>
        ipcRenderer.invoke('ppe:issueEntries:markReturned', args),
      undoReturn: async (args: { entryId: string }) => ipcRenderer.invoke('ppe:issueEntries:undoReturn', args),
    },
    absences: {
      list: async (args?: { employeeId?: string }) => ipcRenderer.invoke('ppe:absences:list', args),
      create: async (args: { employeeId: string; fromMs: number; toMs: number; kind?: string }) => ipcRenderer.invoke('ppe:absences:create', args),
      delete: async (id: string) => ipcRenderer.invoke('ppe:absences:delete', id),
    },
    groups: {
      list: async () => ipcRenderer.invoke('ppe:groups:list'),
      create: async (args: { name: string }) => ipcRenderer.invoke('ppe:groups:create', args),
      delete: async (id: string) => ipcRenderer.invoke('ppe:groups:delete', id),
      members: {
        get: async (groupId: string) => ipcRenderer.invoke('ppe:groups:members:get', groupId),
        set: async (args: { groupId: string; employeeIds: string[] }) => ipcRenderer.invoke('ppe:groups:members:set', args),
      },
      norms: {
        get: async (groupId: string) => ipcRenderer.invoke('ppe:groups:norms:get', groupId),
        set: async (args: { groupId: string; normSetIds: string[] }) => ipcRenderer.invoke('ppe:groups:norms:set', args),
      },
    },
    employees: {
      // Вид карточки: нормы мыла не должны попадать в карточку спецодежды и наоборот.
      normSets: async (employeeId: string, kind?: 'workwear' | 'soap') => ipcRenderer.invoke('ppe:employees:normSets', employeeId, kind),
      list: async () => ipcRenderer.invoke('ppe:employees:list'),
      /** Личная карточка СИЗ по форме приложения №3 + реквизиты для подстановки. */
      card: async (employeeId: string) => ipcRenderer.invoke('ppe:employees:card', employeeId),
      /** Правка реквизитов личной карточки (размеры, примечания, подписи). */
      updateCard: async (args: { id: string; patch: Record<string, unknown> }) =>
        ipcRenderer.invoke('ppe:employees:card:update', args),
    },
    // Приказ о СИЗ (Минтруд 767н).
    occupations: {
      /** Справочник профессий приказа: код пункта приложения → профессия. */
      list: async () => ipcRenderer.invoke('ppe:occupations:list'),
    },
    /** Подбор норм по должности: профессия → наборы норм (основной и зимний 766н). */
    normsByPost: async (args: { postTitle: string; gender?: string; season?: string }) =>
      ipcRenderer.invoke('ppe:norms:byPost', args),
    /** Строки нормы для печати личной карточки (четыре колонки формы приложения №3). */
    cardNormRows: async (args: { normSetIds: string[] }) => ipcRenderer.invoke('ppe:cardNormRows', args),
    printTemplates: {
      list: async (args: { formKey: string }) => ipcRenderer.invoke('ppe:printTemplates:list', args),
      save: async (args: {
        id?: string;
        ownerId?: string;
        formKey: string;
        name: string;
        layoutJson: string;
        isDefault?: boolean;
      }) => ipcRenderer.invoke('ppe:printTemplates:save', args),
      delete: async (id: string) => ipcRenderer.invoke('ppe:printTemplates:delete', id),
    },
    /** Выгрузка для 1С: XLSX или CSV по фиксированной структуре. */
    oneCExport: async (args: {
      kind: 'norms' | 'issues';
      format: 'xlsx' | 'csv';
      fromMs?: number;
      toMs?: number;
      period?: string;
      who?: string;
    }) => ipcRenderer.invoke('ppe:onec:export', args),
    collectives: {
      list: async (args?: { departmentId?: string }) => ipcRenderer.invoke('ppe:collectives:list', args),
      get: async (id: string) => ipcRenderer.invoke('ppe:collectives:get', id),
      open: async (args: { id?: string; departmentId: string; warehouseId: string; lines?: Array<{ employeeId: string; nomenclatureId: string; qty: number }> }) =>
        ipcRenderer.invoke('ppe:collectives:open', args),
      distribute: async (args: { collectiveId: string; docNo?: string }) => ipcRenderer.invoke('ppe:collectives:distribute', args),
      close: async (id: string) => ipcRenderer.invoke('ppe:collectives:close', id),
    },
    duty: {
      issue: async (args: { normSetId: string; warehouseId: string; docNo?: string }) => ipcRenderer.invoke('ppe:duty:issue', args),
    },
    import: {
      preview: async (args: { filename: string; contentBase64: string }) => ipcRenderer.invoke('ppe:import:preview', args),
      apply: async (args: { previewId: string; contentBase64: string; dryRun?: boolean }) => ipcRenderer.invoke('ppe:import:apply', args),
    },
    // Остатки склада СИЗ по отчёту (выгрузка 1С «Остатки товаров»).
    stockImport: {
      preview: async (args: { filename: string; contentBase64: string }) => ipcRenderer.invoke('ppe:stockImport:preview', args),
      apply: async (args: { previewId: string; contentBase64: string }) => ipcRenderer.invoke('ppe:stockImport:apply', args),
    },
  },
  signatureDefaults: {
    list: async () => ipcRenderer.invoke('signatureDefaults:list'),
    set: async (args: { fieldKey: string; employeeId: string | null }) => ipcRenderer.invoke('signatureDefaults:set', args),
  },
  productionProgram: {
    list: async () => ipcRenderer.invoke('productionProgram:list'),
    /** План со строками С СЕРВЕРА (реплика отстаёт на минуту, а набор строк заменяется целиком). */
    get: async (id: string) => ipcRenderer.invoke('productionProgram:get', id),
    create: async (args: {
      periodStart: number;
      periodEnd: number;
      shop: string;
      /** Цех из справочника (id): сервер сам возьмёт имя и запишет снимком. */
      workshopId?: string | null;
      title: string;
      status?: string;
      signatureSlots?: string | null;
    }) => ipcRenderer.invoke('productionProgram:create', args),
    update: async (args: {
      id: string;
      periodStart?: number;
      periodEnd?: number;
      shop?: string;
      /** Цех из справочника (id): сервер сам возьмёт имя и запишет снимком. */
      workshopId?: string | null;
      title?: string;
      status?: string;
      signatureSlots?: string | null;
      /** Фото и документы программы: что ПРИКРЕПИТЬ (дельта, а не весь перечень). */
      attachments?: FileRef[];
      /** Что СНЯТЬ с программы — по id файла. */
      removeAttachmentIds?: string[];
    }) => ipcRenderer.invoke('productionProgram:update', args),
    saveRows: async (args: {
      id: string;
      rows: Array<{
        id?: string | null;
        orderNo: number;
        contractId?: string | null;
        groupLabel: string;
        contractKind?: string | null;
        engineId?: string | null;
        engineMark?: string;
        engineNumber?: string;
        /** Позиция номенклатуры (деталь) — промт КАРМАНА #876, п.13. */
        nomenclatureId?: string | null;
        nomenclatureName?: string;
        state?: string | null;
        shippingPlanAt?: number | null;
        factors?: string;
        note?: string;
      }>;
    }) => ipcRenderer.invoke('productionProgram:saveRows', args),
    remove: async (id: string) => ipcRenderer.invoke('productionProgram:remove', id),
    /**
     * Перенести выбранные строки на следующую половину месяца: программа
     * следующей половины того же цеха находится или создаётся на сервере.
     */
    moveRowsToNextPeriod: async (args: { programId: string; rowIds: string[] }) =>
      ipcRenderer.invoke('productionProgram:moveRowsToNextPeriod', args),
    /**
     * Ручная отметка оператора на строке плана ('attention' — особое внимание).
     * Своя дверь: полная замена набора строк (saveRows) отметку не трогает.
     */
    setRowOperatorNote: async (args: { programId: string; rowId: string; mark: string | null }) =>
      ipcRenderer.invoke('productionProgram:setRowOperatorNote', args),
    /**
     * Шаблон подписей ПП (промт КАРМАНА #120): общий для завода набор подписей,
     * который подставляют в новые программы. Живёт на сервере — клиент ходит
     * своей дверью REST.
     */
    listSignatureTemplates: async () => ipcRenderer.invoke('productionProgram:listSignatureTemplates'),
    saveSignatureTemplate: async (args: {
      id?: string | null;
      name: string;
      slots: string;
      isDefault?: boolean;
    }) => ipcRenderer.invoke('productionProgram:saveSignatureTemplate', args),
    deleteSignatureTemplate: async (id: string) =>
      ipcRenderer.invoke('productionProgram:deleteSignatureTemplate', id),
  },
  children: {
    list: async () => ipcRenderer.invoke('children:list'),
    save: async (args: {
      id?: string | null;
      employeeId?: string | null;
      fullName: string;
      birthDate?: number | null;
      gender?: string | null;
      tags?: string[] | null;
      note?: string | null;
    }) => ipcRenderer.invoke('children:save', args),
    remove: async (id: string) => ipcRenderer.invoke('children:remove', id),
  },
  organization: {
    list: async () => ipcRenderer.invoke('organization:list'),
    saveEvent: async (args: {
      id?: string | null;
      title: string;
      kind?: string | null;
      eventDate?: number | null;
      description?: string | null;
      selections?: Array<{ childId: string; invited: boolean; reason?: string | null }> | null;
    }) => ipcRenderer.invoke('organization:saveEvent', args),
    removeEvent: async (id: string) => ipcRenderer.invoke('organization:removeEvent', id),
    saveGift: async (args: {
      id?: string | null;
      eventId?: string | null;
      recipientKind?: string | null;
      recipientEmployeeId?: string | null;
      recipientChildId?: string | null;
      kind?: string | null;
      title?: string | null;
      place?: string | null;
      givenAt?: number | null;
      note?: string | null;
    }) => ipcRenderer.invoke('organization:saveGift', args),
    removeGift: async (id: string) => ipcRenderer.invoke('organization:removeGift', id),
  },
  /**
   * Модуль печатных форм: шаблоны форм и документы.
   * Читаются и пишутся по REST (таблицы вне sync-контракта) — как шаблоны печати СИЗ.
   */
  printForms: {
    templates: {
      list: async (args?: { entityKey?: string }) => ipcRenderer.invoke('printForms:templates:list', args ?? {}),
      save: async (args: {
        id?: string;
        ownerId?: 'shared' | 'personal';
        entityKey: string;
        formKey?: string;
        name: string;
        layoutJson: string;
        isDefault?: boolean;
      }) => ipcRenderer.invoke('printForms:templates:save', args),
      delete: async (id: string) => ipcRenderer.invoke('printForms:templates:delete', id),
    },
    documents: {
      list: async (args?: { scope?: 'inbox' | 'sent' | 'drafts' }) =>
        ipcRenderer.invoke('printForms:documents:list', args ?? {}),
      incomingCount: async () => ipcRenderer.invoke('printForms:documents:incomingCount'),
      create: async (args: {
        entityKey: string;
        formKey?: string;
        templateId?: string | null;
        title: string;
        valuesJson?: string;
        layoutJson?: string;
        note?: string;
      }) => ipcRenderer.invoke('printForms:documents:create', args),
      send: async (args: {
        id: string;
        recipientId?: string | null;
        recipientUsername: string;
        note?: string;
      }) => ipcRenderer.invoke('printForms:documents:send', args),
      decide: async (args: { id: string; decision: 'accepted' | 'rejected'; note?: string }) =>
        ipcRenderer.invoke('printForms:documents:decide', args),
      delete: async (id: string) => ipcRenderer.invoke('printForms:documents:delete', id),
    },
  },
  engineReclamations: {
    list: async (engineId: string) => ipcRenderer.invoke('engineReclamations:list', engineId),
    save: async (args: {
      engineId: string;
      rows: Array<{
        id?: string | null;
        queueNo: number;
        acceptedAt?: number | null;
        shippedAt?: number | null;
        /** Договор заезда — свой у каждого заезда. */
        contractId?: string | null;
        /** Контрагент заезда (заказчик/поставщик) — запасной путь. */
        customerId?: string | null;
        /** Накладные заезда (номера). */
        arrivalInvoice?: string | null;
        shipmentInvoice?: string | null;
        customerReason?: string | null;
        actualDefect?: string | null;
        defectNature?: string | null;
        actNumber?: string | null;
        actDate?: number | null;
        comment?: string | null;
      }>;
      mainArrivalDate?: number | null;
      mainShippingDate?: number | null;
    }) => ipcRenderer.invoke('engineReclamations:save', args),
  },
  engineVisits: {
    list: async (engineId?: string | null) => ipcRenderer.invoke('engineVisits:list', engineId ?? null),
  },
  partInstances: {
    list: async (args?: { query?: string | null; status?: string | null; nomenclatureId?: string | null; lotId?: string | null }) =>
      ipcRenderer.invoke('partInstances:list', args ?? {}),
    events: async (instanceId: string) => ipcRenderer.invoke('partInstances:events', instanceId),
    setLot: async (args: { instanceId: string; lotId: string | null }) =>
      ipcRenderer.invoke('partInstances:setLot', args),
  },
  assemblyLines: {
    list: async (args?: { visitId?: string | null; engineId?: string | null; status?: string | null }) =>
      ipcRenderer.invoke('assemblyLines:list', args ?? {}),
    reserve: async (args: { visitId: string; nomenclatureId?: string | null; partInstanceId?: string | null; qty?: number; note?: string | null }) =>
      ipcRenderer.invoke('assemblyLines:reserve', args),
    install: async (lineId: string) => ipcRenderer.invoke('assemblyLines:install', lineId),
    cancel: async (lineId: string) => ipcRenderer.invoke('assemblyLines:cancel', lineId),
    uninstall: async (args: { lineId: string; target?: 'in_fund' | 'scrapped' }) =>
      ipcRenderer.invoke('assemblyLines:uninstall', args),
  },
  partLots: {
    list: async (args?: { contractId?: string | null; search?: string | null }) =>
      ipcRenderer.invoke('partLots:list', args ?? {}),
    get: async (lotId: string) => ipcRenderer.invoke('partLots:get', lotId),
    receipt: async (args: {
      lotId?: string | null;
      contractId?: string | null;
      contractSection?: string | null;
      nomenclatureId: string;
      qty: number;
      occurredAt?: number | null;
      documentRef?: string | null;
      note?: string | null;
      plannedQty?: number | null;
      createNew?: boolean;
    }) => ipcRenderer.invoke('partLots:receipt', args),
    move: async (args: {
      lotId: string;
      fromState: string;
      toState: string;
      qty: number;
      occurredAt?: number | null;
      documentRef?: string | null;
      note?: string | null;
    }) => ipcRenderer.invoke('partLots:move', args),
    updatePlan: async (args: { lotId: string; plannedQty: number; note?: string | null }) =>
      ipcRenderer.invoke('partLots:updatePlan', args),
    contractReport: async (contractId: string) =>
      ipcRenderer.invoke('partLots:contractReport', contractId),
  },
  workSheets: {
    types: {
      list: async (args?: { includeArchived?: boolean }) => ipcRenderer.invoke('workSheets:types:list', args),
      upsert: async (args: {
        id?: string;
        code?: string;
        name: string;
        workshopId?: string | null;
        completesRepair?: boolean;
        columns?: unknown[];
        sortOrder?: number;
      }) => ipcRenderer.invoke('workSheets:types:upsert', args),
      archive: async (id: string) => ipcRenderer.invoke('workSheets:types:archive', id),
      restore: async (id: string) => ipcRenderer.invoke('workSheets:types:restore', id),
    },
    rows: {
      list: async (args?: { sinceMs?: number | null; typeCode?: string | null }) => ipcRenderer.invoke('workSheets:rows:list', args),
      get: async (id: string) => ipcRenderer.invoke('workSheets:rows:get', id),
      search: async (args: { q: string; limit?: number }) => ipcRenderer.invoke('workSheets:rows:search', args),
      save: async (args: unknown) => ipcRenderer.invoke('workSheets:rows:save', args),
      delete: async (id: string, opts?: { rollbackRepair?: boolean }) => ipcRenderer.invoke('workSheets:rows:delete', id, opts),
    },
    stages: {
      templates: {
        list: async (args?: { includeArchived?: boolean }) => ipcRenderer.invoke('workSheets:stages:templates', args),
        upsert: async (args: unknown) => ipcRenderer.invoke('workSheets:stages:templates:upsert', args),
        archive: async (id: string) => ipcRenderer.invoke('workSheets:stages:templates:archive', id),
        restore: async (id: string) => ipcRenderer.invoke('workSheets:stages:templates:restore', id),
        reorder: async (ids: string[]) => ipcRenderer.invoke('workSheets:stages:templates:reorder', ids),
        merge: async (args: { sourceId: string; targetId: string; dryRun?: boolean }) =>
          ipcRenderer.invoke('workSheets:stages:templates:merge', args),
        remove: async (id: string) => ipcRenderer.invoke('workSheets:stages:templates:remove', id),
      },
      list: async (engineId: string) => ipcRenderer.invoke('workSheets:stages:list', engineId),
      lastMarks: async (engineIds: string[]) => ipcRenderer.invoke('workSheets:stages:lastMarks', engineIds),
      save: async (args: unknown) => ipcRenderer.invoke('workSheets:stages:save', args),
      remove: async (id: string) => ipcRenderer.invoke('workSheets:stages:remove', id),
      deleted: async (engineId: string) => ipcRenderer.invoke('workSheets:stages:deleted', engineId),
      restore: async (id: string) => ipcRenderer.invoke('workSheets:stages:restore', id),
      transfer: async (args: { sourceEngineId: string; targetEngineId: string; sourceLabel: string; targetLabel: string }) =>
        ipcRenderer.invoke('workSheets:stages:transfer', args),
    },
  },
  contractPayments: {
    get: async (contractId: string) => ipcRenderer.invoke('contractPayments:get', contractId),
    save: async (args: { contractId: string; next: unknown }) => ipcRenderer.invoke('contractPayments:save', args),
  },
  contracts: {
    counterparty: {
      get: async (id: string) => ipcRenderer.invoke('contracts:counterparty:get', id),
      list: async () => ipcRenderer.invoke('contracts:counterparty:list'),
      save: async (args: { id: string; fields: Record<string, unknown> }) =>
        ipcRenderer.invoke('contracts:counterparty:save', args),
      create: async (args: { id?: string; fields: Record<string, unknown> }) =>
        ipcRenderer.invoke('contracts:counterparty:create', args),
    },
    contract: {
      get: async (id: string) => ipcRenderer.invoke('contracts:contract:get', id),
      list: async () => ipcRenderer.invoke('contracts:contract:list'),
      save: async (args: { id: string; fields: Record<string, unknown> }) =>
        ipcRenderer.invoke('contracts:contract:save', args),
      create: async (args: { id?: string; fields: Record<string, unknown> }) =>
        ipcRenderer.invoke('contracts:contract:create', args),
    },
  },
  tools: {
    list: async (args?: { q?: string }) => ipcRenderer.invoke('tools:list', args),
    get: async (id: string) => ipcRenderer.invoke('tools:get', id),
    create: async () => ipcRenderer.invoke('tools:create'),
    setAttr: async (args: { toolId: string; code: string; value: unknown }) => ipcRenderer.invoke('tools:setAttr', args),
    delete: async (id: string) => ipcRenderer.invoke('tools:delete', id),
    exportPdf: async (toolId: string) => ipcRenderer.invoke('tools:exportPdf', toolId),
    scope: async () => ipcRenderer.invoke('tools:scope'),
    movements: {
      list: async (toolId: string) => ipcRenderer.invoke('tools:movements:list', toolId),
      listAll: async () => ipcRenderer.invoke('tools:movements:listAll'),
      add: async (args: {
        toolId: string;
        movementAt: number;
        mode: 'received' | 'returned';
        employeeId?: string | null;
        confirmed?: boolean;
        confirmedById?: string | null;
        comment?: string | null;
      }) => ipcRenderer.invoke('tools:movements:add', args),
      update: async (args: {
        id: string;
        toolId: string;
        movementAt: number;
        mode: 'received' | 'returned';
        employeeId?: string | null;
        confirmed?: boolean;
        confirmedById?: string | null;
        comment?: string | null;
      }) => ipcRenderer.invoke('tools:movements:update', args),
      delete: async (args: { id: string; toolId: string }) => ipcRenderer.invoke('tools:movements:delete', args),
    },
    properties: {
      list: async () => ipcRenderer.invoke('tools:properties:list'),
      get: async (id: string) => ipcRenderer.invoke('tools:properties:get', id),
      create: async () => ipcRenderer.invoke('tools:properties:create'),
      setAttr: async (args: { id: string; code: string; value: unknown }) => ipcRenderer.invoke('tools:properties:setAttr', args),
      delete: async (id: string) => ipcRenderer.invoke('tools:properties:delete', id),
      valueHints: async (propertyId: string) => ipcRenderer.invoke('tools:properties:valueHints', propertyId),
    },
    catalog: {
      list: async () => ipcRenderer.invoke('tools:catalog:list'),
      create: async (args: { name: string }) => ipcRenderer.invoke('tools:catalog:create', args),
    },
    employees: {
      list: async (args?: { departmentId?: string | null }) => ipcRenderer.invoke('tools:employees:list', args),
    },
    report: async (args: {
      startMs?: number | null;
      endMs?: number | null;
      nameQuery?: string | null;
      propertyId?: string | null;
      propertyValue?: string | null;
      location?: 'store' | 'in_use' | 'unknown' | null;
    }) => ipcRenderer.invoke('tools:report', args),
  },
  parts: {
    list: async (args?: { q?: string; limit?: number; offset?: number; engineBrandId?: string; templateId?: string }) =>
      ipcRenderer.invoke('parts:list', args),
    get: async (partId: string) => ipcRenderer.invoke('parts:get', partId),
    create: async (args?: { attributes?: Record<string, unknown> }) => ipcRenderer.invoke('parts:create', args),
    createAttributeDef: async (args: {
      code: string;
      name: string;
      dataType: 'text' | 'number' | 'boolean' | 'date' | 'json' | 'link';
      isRequired?: boolean;
      sortOrder?: number;
      metaJson?: string | null;
    }) => ipcRenderer.invoke('parts:attributeDefCreate', args),
    updateAttribute: async (args: { partId: string; attributeCode: string; value: unknown }) =>
      ipcRenderer.invoke('parts:updateAttribute', args),
    partBrandLinks: {
      list: async (args: { partId?: string; engineBrandId?: string }) => ipcRenderer.invoke('parts:partBrandLinks:list', args),
      upsert: async (args: {
        partId: string;
        linkId?: string;
        engineBrandId: string;
        assemblyUnitNumber: string;
        quantity: number;
      }) =>
        ipcRenderer.invoke('parts:partBrandLinks:upsert', {
          partId: args.partId,
          engineBrandId: args.engineBrandId,
          assemblyUnitNumber: args.assemblyUnitNumber,
          quantity: args.quantity,
          ...(args.linkId ? { linkId: args.linkId } : {}),
        }),
      delete: async (args: { partId: string; linkId: string }) => ipcRenderer.invoke('parts:partBrandLinks:delete', args),
    },
    delete: async (partId: string) => ipcRenderer.invoke('parts:delete', partId),
    getFiles: async (partId: string) => ipcRenderer.invoke('parts:getFiles', partId),
  },
  warehouse: {
    lookupsGet: async () => ipcRenderer.invoke('warehouse:lookups:get'),
    nomenclatureGroupCreate: async (args: { name: string; kind?: string | null }) =>
      ipcRenderer.invoke('warehouse:nomenclatureGroup:create', args),
    unitCreate: async (args: { name: string; shortCode?: string | null }) =>
      ipcRenderer.invoke('warehouse:unit:create', args),
    writeoffReasonCreate: async (args: { name: string; code?: string | null; reasonClass?: string | null }) =>
      ipcRenderer.invoke('warehouse:writeoffReason:create', args),
    analyticsEngineOutput: async (args?: { metric?: string; bucket?: string; from?: string; to?: string; workshopId?: string }) =>
      ipcRenderer.invoke('warehouse:analytics:engineOutput', args),
    nomenclatureItemTypesList: async () => ipcRenderer.invoke('warehouse:nomenclature:itemTypes:list'),
    nomenclatureItemTypeUpsert: async (args: Record<string, unknown>) => ipcRenderer.invoke('warehouse:nomenclature:itemTypes:upsert', args),
    nomenclatureItemTypeDelete: async (id: string) => ipcRenderer.invoke('warehouse:nomenclature:itemTypes:delete', id),
    nomenclaturePropertiesList: async () => ipcRenderer.invoke('warehouse:nomenclature:properties:list'),
    nomenclaturePropertyUpsert: async (args: Record<string, unknown>) => ipcRenderer.invoke('warehouse:nomenclature:properties:upsert', args),
    nomenclaturePropertyDelete: async (id: string) => ipcRenderer.invoke('warehouse:nomenclature:properties:delete', id),
    nomenclatureTemplatesList: async () => ipcRenderer.invoke('warehouse:nomenclature:templates:list'),
    nomenclatureTemplateUpsert: async (args: Record<string, unknown>) => ipcRenderer.invoke('warehouse:nomenclature:templates:upsert', args),
    nomenclatureTemplateDelete: async (id: string) => ipcRenderer.invoke('warehouse:nomenclature:templates:delete', id),
    nomenclatureList: async (args?: {
      id?: string;
      search?: string;
      itemType?: string;
      directoryKind?: string;
      directoryRefId?: string;
      groupId?: string;
      isActive?: boolean;
      limit?: number;
      offset?: number;
    }) => ipcRenderer.invoke('warehouse:nomenclature:list', args),
    nomenclatureGroupCounts: async (args?: { search?: string; itemType?: string; directoryKind?: string }) =>
      ipcRenderer.invoke('warehouse:nomenclature:groupCounts', args),
    stockBalancesByWorkshop: async (args: { workshopId: string; nomenclatureIds: string[] }) =>
      ipcRenderer.invoke('warehouse:stockBalancesByWorkshop', args),
    nomenclatureUpsert: async (args: Record<string, unknown>) => ipcRenderer.invoke('warehouse:nomenclature:upsert', args),
    nomenclatureDelete: async (id: string) => ipcRenderer.invoke('warehouse:nomenclature:delete', id),
    nomenclaturePartSpecsList: async (args?: { templateId?: string; engineBrandId?: string }) =>
      ipcRenderer.invoke('warehouse:nomenclature:partSpecs:list', args),
    nomenclaturePartSpecGet: async (args: { nomenclatureId: string }) => ipcRenderer.invoke('warehouse:nomenclature:partSpec:get', args),
    nomenclaturePartSpecUpdate: async (args: { nomenclatureId: string; spec: Record<string, unknown>; metadata?: PartMetadata }) =>
      ipcRenderer.invoke('warehouse:nomenclature:partSpec:update', args),
    nomenclatureDirectoryPartCreate: async (args: { name: string; code?: string | null }) =>
      ipcRenderer.invoke('warehouse:directoryPart:create', args),
    partsDedupeAnalyze: async () => ipcRenderer.invoke('warehouse:partsDedupe:analyze'),
    partsDedupeMerge: async (args: { survivorId: string; mergedIds: string[] }) =>
      ipcRenderer.invoke('warehouse:partsDedupe:merge', args),
    stockList: async (args?: {
      warehouseId?: string;
      nomenclatureId?: string;
      search?: string;
      similar?: boolean;
      lowStockOnly?: boolean;
      /** Срез «Продукция на заводе» (Э6.1c): только позиции-зеркала карточек изделий. */
      productOnly?: boolean;
      limit?: number;
      offset?: number;
    }) => ipcRenderer.invoke('warehouse:stock:list', args),
    documentsList: async (args?: {
      status?: string;
      docType?: string;
      excludeCancelled?: boolean;
      statusIn?: string[];
      fromDate?: number;
      toDate?: number;
      search?: string;
      warehouseId?: string;
      limit?: number;
      offset?: number;
    }) => ipcRenderer.invoke('warehouse:documents:list', args),
    documentGet: async (id: string) => ipcRenderer.invoke('warehouse:documents:get', id),
    documentCreate: async (args: Record<string, unknown>) => ipcRenderer.invoke('warehouse:documents:create', args),
    documentPlan: async (id: string) => ipcRenderer.invoke('warehouse:documents:plan', id),
    documentPost: async (id: string) => ipcRenderer.invoke('warehouse:documents:post', id),
    repairFundIntake: async (args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> }) =>
      ipcRenderer.invoke('warehouse:repairFund:intake', args),
    defectConduct: async (args: import('@matricarmz/shared').DefectConductRequest) =>
      ipcRenderer.invoke('warehouse:defects:conduct', args),
    defectVersions: async (engineId: string) => ipcRenderer.invoke('warehouse:defects:versions', engineId),
    defectHistory: async (engineId: string) => ipcRenderer.invoke('warehouse:defects:history', engineId),
    defectAvailableInstances: async (nomenclatureIds: string[]) =>
      ipcRenderer.invoke('warehouse:defects:availableInstances', nomenclatureIds),
    defectIssuedInstances: async (engineId: string) => ipcRenderer.invoke('warehouse:defects:issuedInstances', engineId),
    repairFundIntakePreview: async (args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> }) =>
      ipcRenderer.invoke('warehouse:repairFund:intakePreview', args),
    scrapIntake: async (args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> }) =>
      ipcRenderer.invoke('warehouse:scrap:intake', args),
    scrapIntakePreview: async (args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> }) =>
      ipcRenderer.invoke('warehouse:scrap:intakePreview', args),
    // Промт КАРМАНА #483: обратное складское движение «утиль → ремонтный фонд».
    scrapReturnToRepairFund: async (args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> }) =>
      ipcRenderer.invoke('warehouse:scrap:returnToRepairFund', args),
    // Промт КАРМАНА #483: read-only замер расхождений «фонд ↔ утиль».
    scrapFundDiscrepancies: async () => ipcRenderer.invoke('warehouse:scrap:fundDiscrepancies'),
    repairFundCaptureInstances: async (args: {
      engineId: string;
      instances: Array<{ partId: string; partLabel: string; stampedNumber: string; classification: string }>;
    }) => ipcRenderer.invoke('warehouse:repairFund:captureInstances', args),
    repairFundSetInstanceRepaired: async (args: { operationId: string; repaired: boolean }) =>
      ipcRenderer.invoke('warehouse:repairFund:setInstanceRepaired', args),
    documentCancel: async (id: string) => ipcRenderer.invoke('warehouse:documents:cancel', id),
    documentReverse: async (arg: string | { id: string; expectedUpdatedAt?: number }) => ipcRenderer.invoke('warehouse:documents:reverse', arg),
    assemblyBomList: async (args?: { engineBrandId?: string; engineBrandIds?: string[]; engineNomenclatureId?: string; status?: string }) =>
      ipcRenderer.invoke('warehouse:assemblyBom:list', args),
    repairNormList: async (args?: { engineBrandId?: string; status?: string }) =>
      ipcRenderer.invoke('warehouse:repairNorm:list', args),
    repairNormGet: async (id: string) => ipcRenderer.invoke('warehouse:repairNorm:get', id),
    repairNormUpsert: async (args: Record<string, unknown>) => ipcRenderer.invoke('warehouse:repairNorm:upsert', args),
    assemblyPlanResolve: async (args: { engineId: string; bomId?: string }) =>
      ipcRenderer.invoke('warehouse:assemblyPlan:resolve', args),
    assemblyBomSchemaGet: async () => ipcRenderer.invoke('warehouse:assemblyBom:schema:get'),
    assemblyBomSchemaSet: async (args: { schema: unknown; renames?: Array<{ fromTypeId: string; toTypeId: string }> }) =>
      ipcRenderer.invoke('warehouse:assemblyBom:schema:set', args),
    assemblyBomSchemaUsageGet: async () => ipcRenderer.invoke('warehouse:assemblyBom:schema:usage:get'),
    assemblyBomGet: async (id: string) => ipcRenderer.invoke('warehouse:assemblyBom:get', id),
    assemblyBomUpsert: async (args: Record<string, unknown>) => ipcRenderer.invoke('warehouse:assemblyBom:upsert', args),
    assemblyBomDelete: async (id: string) => ipcRenderer.invoke('warehouse:assemblyBom:delete', id),
    assemblyBomActivateDefault: async (id: string) => ipcRenderer.invoke('warehouse:assemblyBom:activateDefault', id),
    assemblyBomArchive: async (id: string) => ipcRenderer.invoke('warehouse:assemblyBom:archive', id),
    assemblyBomHistory: async (args: { engineBrandId: string }) => ipcRenderer.invoke('warehouse:assemblyBom:history', args),
    assemblyBomPrint: async (id: string) => ipcRenderer.invoke('warehouse:assemblyBom:print', id),
    engineInstancesList: async (args?: { nomenclatureId?: string; contractId?: string; contractSectionNumber?: string; warehouseId?: string; status?: string; search?: string; limit?: number; offset?: number }) =>
      ipcRenderer.invoke('warehouse:engineInstances:list', args),
    engineInstanceUpsert: async (args: { id?: string; nomenclatureId: string; serialNumber: string; contractId?: string | null; contractSectionNumber?: string | null; warehouseId?: string; currentStatus?: string }) =>
      ipcRenderer.invoke('warehouse:engineInstances:upsert', args),
    engineInstanceDelete: async (id: string) => ipcRenderer.invoke('warehouse:engineInstances:delete', id),
    contractSectionsGet: async (contractId: string) => ipcRenderer.invoke('warehouse:contracts:sections:get', contractId),
    // Промт КАРМАНА #877: приход по контракту, обратный след по договору и позиция номенклатуры.
    contractReceiptCreate: async (args: { contractId: string; nomenclatureId: string; qty: number; docDate?: number; warehouseId?: string }) =>
      ipcRenderer.invoke('warehouse:contracts:receipt:create', args),
    contractDocumentsList: async (contractId: string) => ipcRenderer.invoke('warehouse:contracts:documents:list', contractId),
    contractPositionResolve: async (args: { nomenclatureId?: string; partId?: string }) =>
      ipcRenderer.invoke('warehouse:contracts:position:resolve', args),
    movementsList: async (args?: { nomenclatureId?: string; warehouseId?: string; documentHeaderId?: string; fromDate?: number; toDate?: number; limit?: number }) =>
      ipcRenderer.invoke('warehouse:movements:list', args),
    forecastIncomingGet: async (args: { from: number; to: number; warehouseId?: string }) => ipcRenderer.invoke('warehouse:forecast:incoming:get', args),
    forecastBomGet: async (args: { engineBrandId: string; targetEnginesPerDay?: number; horizonDays?: number; warehouseIds?: string[] }) =>
      ipcRenderer.invoke('warehouse:forecast:bom:get', args),
  },
  files: {
    upload: async (args: {
      path: string;
      fileName?: string;
      scope?: { ownerType: string; ownerId: string; category: string };
      transferId?: string;
    }) => ipcRenderer.invoke('files:upload', args),
    // Прогресс передачи файла: события из main (полоса в углу и подпись под файлом в чате).
    onProgress: (handler: (state: any) => void) => {
      const wrapped = (_e: Electron.IpcRendererEvent, payload: any) => handler(payload);
      ipcRenderer.on('files:progress', wrapped);
      return () => ipcRenderer.removeListener('files:progress', wrapped);
    },
    progressList: async () => ipcRenderer.invoke('files:progress:list'),
    // Активная вкладка — к какой вкладке привязана полоса прогресса (владелец
    // 10.12.2026): полоса видна в той вкладке, из которой вызвана, и не мешает в других.
    setProgressScope: async (scope: string | null) => ipcRenderer.invoke('files:progress:scope', { scope }),
    meta: async (args: { fileId: string }) => ipcRenderer.invoke('files:meta', args),
    // Переименование файла: меняется имя записи на сервере (скачанная копия
    // называется по нему), список карточки правит сама карточка.
    rename: async (args: { fileId: string; name: string }) => ipcRenderer.invoke('files:rename', args),
    pick: async () => ipcRenderer.invoke('files:pick'),
    // Путь брошенного файла умеет достать только preload (webUtils) и только у
    // настоящего File из события drop/paste — renderer произвольный путь не подсунет.
    dropped: async (files: File[]) =>
      ipcRenderer.invoke('files:registerDropped', {
        paths: files.map((f) => webUtils.getPathForFile(f)).filter(Boolean),
      }),
    clipboardRead: async () => ipcRenderer.invoke('files:clipboardRead'),
    clipboardText: async () => ipcRenderer.invoke('files:clipboardText'),
    pickText: async () => ipcRenderer.invoke('files:pickText'),
    // Планшет: пути к файлу нет, содержимое приходит из Blob (галерея/камера).
    uploadBlob: async (args: { name: string; mime?: string; dataBase64: string; scope?: { ownerType: string; ownerId: string; category: string } }) =>
      ipcRenderer.invoke('files:uploadBlob', args),
    download: async (args: { fileId: string; transferId?: string }) => ipcRenderer.invoke('files:download', args),
    open: async (args: { fileId: string; transferId?: string }) => ipcRenderer.invoke('files:open', args),
    delete: async (args: { fileId: string }) => ipcRenderer.invoke('files:delete', args),
    previewGet: async (args: { fileId: string }) => ipcRenderer.invoke('files:preview:get', args),
    originalGet: async (args: { fileId: string }) => ipcRenderer.invoke('files:original:get', args),
    copyImage: async (args: { fileId: string }) => ipcRenderer.invoke('files:clipboard:copyImage', args),
    copyToFolder: async (args: { fileIds: string[]; transferId?: string }) => ipcRenderer.invoke('files:copyToFolder', args),
    revealForShare: async (args: { fileIds: string[]; label?: string; mailto?: boolean }) =>
      ipcRenderer.invoke('files:revealForShare', args),
    /** Собрать файлы в папку с человеческими именами и выдать пути к копиям (почта, чат, ИИ). */
    stageForShare: async (args: { fileIds: string[]; label?: string }) =>
      ipcRenderer.invoke('files:stageForShare', args),
    assemblePdf: async (args: { fileIds: string[]; defaultName?: string }) => ipcRenderer.invoke('files:assemblePdf', args),
    print: async (args: { fileIds: string[]; listHtml?: string }) => ipcRenderer.invoke('files:print', args),
    // Системный мастер печати фотографий для вложений карточки (промт КАРМАНА #159 + #160).
    printWizard: async (args: { fileIds: string[]; label?: string }) => ipcRenderer.invoke('files:printWizard', args),
    openObjectDir: async (args: { fileIds: string[]; label?: string }) => ipcRenderer.invoke('files:openObjectDir', args),
    downloadDirGet: async () => ipcRenderer.invoke('files:downloadDir:get'),
    downloadDirPick: async () => ipcRenderer.invoke('files:downloadDir:pick'),
  },
  exports: {
    list: async (args: { format: ListExportFormat; spec: ListExportSpec }) => ipcRenderer.invoke('exports:list', args),
    card: async (args: CardExportSpec) => ipcRenderer.invoke('exports:card', args),
  },
  /**
   * Письмо с вложением (кнопка «Почта» у печати и выгрузки).
   *
   * Без этого блока окно письма открывалось, а вложение не собиралось никогда:
   * `window.matrica.mail` был undefined, и вызов падал молча — оператор видел
   * «готовим файл…» до бесконечности (смоук ПП-меню 20.11.2026).
   */
  mail: {
    prepareAttachment: async (args: MailAttachmentSpec) => ipcRenderer.invoke('mail:prepareAttachment', args),
    revealAttachment: async (args: { path: string }) => ipcRenderer.invoke('mail:revealAttachment', args),
    openDraft: async (args: { to?: string; cc?: string; subject: string; body: string }) =>
      ipcRenderer.invoke('mail:openDraft', args),
    /** «Отправить на почту» для локальных файлов: папка с копиями + почтовый клиент. */
    prepareLocalAttachment: async (args: { paths: string[]; label?: string; subject?: string; body?: string }) =>
      ipcRenderer.invoke('mail:prepareLocalAttachment', args),
  },
  chat: {
    usersList: async () => ipcRenderer.invoke('chat:usersList'),
    list: async (args: { mode: 'global' | 'private' | 'room'; withUserId?: string | null; roomId?: string | null; limit?: number; includeArchived?: boolean }) =>
      ipcRenderer.invoke('chat:list', args),
    /** Архив переписки: сообщения старше отсечки (в ленте их нет). */
    archive: async (args: { mode: 'global' | 'private' | 'room'; withUserId?: string | null; roomId?: string | null; limit?: number }) =>
      ipcRenderer.invoke('chat:archive', args),
    /** Поиск по сообщениям беседы — по окну чата и по архиву. */
    search: async (args: { mode: 'global' | 'private' | 'room'; withUserId?: string | null; roomId?: string | null; query: string; limit?: number; includeArchived?: boolean }) =>
      ipcRenderer.invoke('chat:search', args),
    adminListPair: async (args: { userAId: string; userBId: string; limit?: number }) => ipcRenderer.invoke('chat:adminListPair', args),
    sendText: async (args: { recipientUserId?: string | null; text: string }) => ipcRenderer.invoke('chat:sendText', args),
    sendTextEverywhere: async (args: { recipientUserId?: string | null; text: string }) =>
      ipcRenderer.invoke('chat:sendTextEverywhere', args),
    sendFile: async (args: { recipientUserId?: string | null; path: string; transferId?: string }) =>
      ipcRenderer.invoke('chat:sendFile', args),
    sendDeepLink: async (args: { recipientUserId?: string | null; link: unknown; text?: string | null }) =>
      ipcRenderer.invoke('chat:sendDeepLink', args),
    markRead: async (args: { messageIds: string[] }) => ipcRenderer.invoke('chat:markRead', args),
    /** Пометить прочитанным беседу целиком (правило «открыл — прочитал»). */
    markConversationRead: async (args: { mode: 'global' | 'private' | 'room'; withUserId?: string | null; roomId?: string | null }) =>
      ipcRenderer.invoke('chat:markConversationRead', args),
    /** Пометить прочитанным всё, что оператор видел в чате (владелец 08.12.2026). */
    markAllRead: async () => ipcRenderer.invoke('chat:markAllRead'),
    unreadCount: async () => ipcRenderer.invoke('chat:unreadCount'),
    roomsList: async () => ipcRenderer.invoke('chat:roomsList'),
    roomSave: async (args: any) => ipcRenderer.invoke('chat:roomSave', args),
    roomDelete: async (args: any) => ipcRenderer.invoke('chat:roomDelete', args),
    export: async (args: { startMs: number; endMs: number }) => ipcRenderer.invoke('chat:export', args),
    deleteMessage: async (args: { messageId: string }) => ipcRenderer.invoke('chat:deleteMessage', args),
  },
  notes: {
    usersList: async () => ipcRenderer.invoke('notes:usersList'),
    list: async () => ipcRenderer.invoke('notes:list'),
    upsert: async (args: {
      id?: string;
      title: string;
      body: Array<{ id: string; kind: string }>;
      importance: 'normal' | 'important' | 'burning' | 'later';
      dueAt?: number | null;
      /** Точки напоминания: несколько дат-времён на заметку (и по дням, и внутри дня). */
      reminders?: number[];
      sortOrder?: number;
    }) => ipcRenderer.invoke('notes:upsert', args),
    delete: async (args: { noteId: string }) => ipcRenderer.invoke('notes:delete', args),
    share: async (args: { noteId: string; recipientUserId: string }) => ipcRenderer.invoke('notes:share', args),
    unshare: async (args: { noteId: string; recipientUserId: string }) => ipcRenderer.invoke('notes:unshare', args),
    hide: async (args: { noteId: string; hidden: boolean }) => ipcRenderer.invoke('notes:hide', args),
    reorder: async (args: { noteId: string; sortOrder: number }) => ipcRenderer.invoke('notes:reorder', args),
  },
  aiChat: {
    list: async () => ipcRenderer.invoke('aiChat:list'),
    create: async (args: { questionText: string; filePath?: string; section?: string | null }) => ipcRenderer.invoke('aiChat:create', args),
    update: async (args: { id: string; questionText: string }) => ipcRenderer.invoke('aiChat:update', args),
    delete: async (args: { id: string }) => ipcRenderer.invoke('aiChat:delete', args),
    setVerdict: async (args: { id: string; verdictText: string }) => ipcRenderer.invoke('aiChat:setVerdict', args),
    meta: async () => ipcRenderer.invoke('aiChat:meta'),
    /** Состояние локального звена: считает этот компьютер или сервер. */
    localStatus: async () => ipcRenderer.invoke('aiChat:localStatus'),
  },
  /**
   * Действия агента (промт КАРМАНА #176, разрез 2): подготовленный список номеров
   * для окна «Добавить двигатели списком».
   */
  agentActions: {
    /** Пачка подготовленных номеров (take — забрать и забыть). */
    preparedAdd: async (args?: { programId?: string | null; take?: boolean }) =>
      ipcRenderer.invoke('agentActions:preparedAdd', args ?? {}),
    /** Событие: список номеров готов (окно может открыться по нему). */
    onPreparedAdd: (handler: (batch: any) => void) => {
      const wrapped = (_e: Electron.IpcRendererEvent, payload: any) => handler(payload);
      ipcRenderer.on('agentActions:preparedAdd', wrapped);
      return () => ipcRenderer.removeListener('agentActions:preparedAdd', wrapped);
    },
    /**
     * Ответ оператора на запрос подтверждения действия агента.
     *
     * Нейросеть спрашивает оператора перед ответственным действием (сохранить, вывести,
     * скопировать) и ЖДЁТ ответа: действие выполняется только после «да».
     */
    answerConfirmation: async (args: { id: string; approved: boolean }) =>
      ipcRenderer.invoke('agentActions:confirmAnswer', args),
    /** Событие: нейросеть просит подтвердить действие. */
    onConfirmation: (handler: (request: any) => void) => {
      const wrapped = (_e: Electron.IpcRendererEvent, payload: any) => handler(payload);
      ipcRenderer.on('agentActions:confirmation', wrapped);
      return () => ipcRenderer.removeListener('agentActions:confirmation', wrapped);
    },
    /** Запросы, на которые оператор ещё не ответил (окно после перезагрузки). */
    pendingConfirmation: async () => ipcRenderer.invoke('agentActions:pendingConfirmation'),
    /** Событие: агент сделал шаг (или его отменили). */
    onStep: (handler: (step: any) => void) => {
      const wrapped = (_e: Electron.IpcRendererEvent, payload: any) => handler(payload);
      ipcRenderer.on('agentActions:step', wrapped);
      return () => ipcRenderer.removeListener('agentActions:step', wrapped);
    },
  },
  aiAgent: {
    // Синхронный AI-контур (ai:assist / ai:conversations:*) снесён 2026-07-25 —
    // пользовательский чат работает через асинхронную очередь aiChat (v2026.719.1555).
    logEvent: async (args: unknown) => ipcRenderer.invoke('ai:log', args),
  },
  logging: {
    getConfig: async () => ipcRenderer.invoke('logging:getConfig'),
    setEnabled: async (enabled: boolean) => ipcRenderer.invoke('logging:setEnabled', enabled),
    setMode: async (mode: 'dev' | 'prod') => ipcRenderer.invoke('logging:setMode', mode),
  },
  settings: {
    uiGet: async (args?: { userId?: string }) => ipcRenderer.invoke('ui:prefs:get', args),
    uiSet: async (args: {
      theme?: string;
      decor?: string;
      palette?: string;
      chatSide?: string;
      enterAsTab?: boolean;
      userId?: string;
      tabsLayout?: {
        order?: string[];
        hidden?: string[];
        trashIndex?: number | null;
        groupOrder?: string[];
        hiddenGroups?: string[];
        collapsedGroups?: string[];
        activeGroup?: string | null;
      } | null;
      shellPrefs?: unknown;
    }) =>
      ipcRenderer.invoke('ui:prefs:set', args),
    uiControlGet: async () => ipcRenderer.invoke('ui:control:get'),
    uiControlSetGlobal: async (args: { uiSettings: unknown; bumpVersion?: boolean }) => ipcRenderer.invoke('ui:control:setGlobal', args),
    uiControlSetUser: async (args: { uiSettings: unknown }) => ipcRenderer.invoke('ui:control:setUser', args),
    releaseWelcomeGet: async () => ipcRenderer.invoke('ui:releaseWelcome:get'),
    releaseWelcomeAcknowledge: async () => ipcRenderer.invoke('ui:releaseWelcome:acknowledge'),
  },
  shortcuts: {
    get: async (args: { userId: string }) => ipcRenderer.invoke('shortcuts:get', args),
    set: async (args: { userId: string; ids: string[] }) => ipcRenderer.invoke('shortcuts:set', args),
  },
  e2eKeys: {
    status: async () => ipcRenderer.invoke('e2e:keys:status'),
    export: async () => ipcRenderer.invoke('e2e:keys:export'),
    rotate: async () => ipcRenderer.invoke('e2e:keys:rotate'),
  },
  backups: {
    status: async () => ipcRenderer.invoke('backups:status'),
    nightlyList: async () => ipcRenderer.invoke('backups:nightly:list'),
    nightlyEnter: async (args: { date: string }) => ipcRenderer.invoke('backups:nightly:enter', args),
    nightlyRunNow: async () => ipcRenderer.invoke('backups:nightly:runNow'),
    exit: async () => ipcRenderer.invoke('backups:exit'),
  },
};

contextBridge.exposeInMainWorld('matrica', matricaApi);
