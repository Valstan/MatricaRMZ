import { eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { syncState } from '../database/schema.js';

export const SettingsKey = {
  // Network
  ApiBaseUrl: 'apiBaseUrl',

  // Sync cursors / diagnostics
  LastPulledServerSeq: 'lastPulledServerSeq',
  LastSyncAt: 'lastSyncAt',
  /**
   * Последний ПОЛНОСТЬЮ успешный прогон синка (push + pull). Живёт в базе, а не в
   * памяти: счётчик в памяти после перезапуска пуст, и отчёт администратору читался
   * как «последний успешный синк: не было» (инцидент 26.11.2026 — тревога на PC20).
   */
  LastSuccessfulSyncAt: 'sync.lastSuccessfulSyncAt',
  /**
   * Причина последнего НЕУСПЕШНОГО прогона синка. Живёт в базе, а не в памяти:
   * тревога «очередь застряла» поднимается по снимку диагностики уже после
   * перезапуска программы, и причина в памяти к тому моменту пуста — отчёт уходил
   * без объяснения (инцидент 26.11.2026, PC20: решение владельца — «ошибку
   * офлайн-класса не обнулять молча»). Пустая строка — отказа не было.
   */
  LastSyncFailureReason: 'sync.lastFailureReason',
  LastAppliedAt: 'lastAppliedAt',
  DiagnosticsLastSentAt: 'diagnostics.lastSentAt',
  DiagnosticsSchemaLastFetchedAt: 'diagnostics.schemaLastFetchedAt',
  DiagnosticsSchemaJson: 'diagnostics.schemaJson',
  SyncRequestLastId: 'sync.request.lastId',
  LastFullPullDurationMs: 'sync.fullPull.durationMs',
  /**
   * Когда началась пересборка локальной реплики (unix-мс). `0` — пересборки нет.
   *
   * Зачем (инцидент 02.12.2026, PC78 — промт КАРМАНА #675): во время пересборки
   * push не идёт, и строки оператора копятся в очереди. Через 15 минут счётчик
   * «застряло» поднимал тревогу «очередь застряла» — хотя очередь ждала конца
   * пересборки и обнулялась сама (PC78: тревога 10:24:58, очередь обнулилась
   * 10:34:59, данные целы). Пока пересборка идёт, строки, которые появились после
   * её начала, «застреванием» не считаются.
   */
  RebuildStartedAt: 'sync.rebuild.startedAt',
  SyncRepairLastRunAt: 'sync.repair.lastRunAt',
  SyncSchemaFingerprint: 'sync.schemaFingerprint',
  // Карантин строк, у которых нет зависимости ни на сервере, ни здесь
  // (sync/blockedRows.ts). Единственное состояние, которое не воскрешает
  // recoverErroredRows.
  SyncBlockedRows: 'sync.blockedRows',
  /**
   * Строки, которые сервер разобрал и отверг как устаревшие (`lww_rejected`) —
   * серверная копия новее, её привезёт pull (sync/settledRows.ts).
   *
   * Память ДОЛГОВЕЧНАЯ: в памяти процесса она забывалась бы при перезапуске
   * программы, и строка снова пошла бы по кругу «pending → отвергнута → pending»
   * (промт КАРМАНА #1033, машина PC76).
   */
  SyncSettledRows: 'sync.settledRows',
  /** Таблицы, чьи строки pull принёс, а сборка применить не смогла (sync/pullGaps.ts). */
  SyncPullGaps: 'sync.pullGaps',
  /**
   * Состояние «требуется обновление» (sync/upgradeRequired.ts): сервер отказал в записи
   * или в pull по версии сборки. Живёт в базе, а не в памяти: плашка обязана пережить
   * перезапуск — оператор уходит в офлайн и возвращается к тому же отказу.
   */
  SyncUpgradeRequired: 'sync.upgradeRequired',

  // Client schema/migrations
  ClientSchemaVersion: 'schema.clientVersion',
  ServerSchemaHash: 'schema.serverHash',

  /**
   * Набор деталей-критериев утиля уже наполнялся картерными деталями.
   * Флаг в базе клиента: наполнение одноразовое, и снятую владельцем метку
   * seed не должен возвращать при следующем запуске.
   */
  ScrapCriterionSeeded: 'scrapCriterion.seeded',

  // Auth (encrypted JSON payload)
  AuthSession: 'auth.session',

  // Logging
  LoggingEnabled: 'logging.enabled',
  LoggingMode: 'logging.mode',

  // Files
  FilesDownloadDir: 'files.downloadDir',
  /** Папка последней выгрузки списка в Word/Excel — «Сохранить как» начинает с неё. */
  ExportsDir: 'files.exportsDir',
  /**
   * Файлы-источники модуля «Поиск по файлам» — карта по пользователю (JSON).
   * Локально и машинно: путь на другой машине невалиден, роумить его незачем.
   */
  FileSearchSources: 'fileSearch.sources',
  /**
   * Папки-источники модуля «Поиск по файлам» (поиск по названию) — карта по
   * пользователю (JSON). Локально и машинно, как и файлы: путь на другой
   * машине невалиден.
   */
  FileSearchFolders: 'fileSearch.folders',
  /**
   * Настройки съёмки сканера (JSON: разрешение, режим, размер).
   *
   * Локально и МАШИННО: сканер привязан к рабочему месту, а не к человеку.
   * Хранятся, чтобы «Быстрое сканирование» шло с тем, что оператор выбрал в
   * последний раз, а не каждый раз спрашивало (заказ владельца 07.12.2026).
   */
  ScanSettings: 'scan.settings',

  /**
   * Порог простоя оператора для автозакачки фотографий двигателей — в МИНУТАХ.
   *
   * Столько тишины в программе считается «оператор отошёл», и закачка идёт сама.
   * По умолчанию 5 минут. Переменная окружения
   * `MATRICA_ENGINE_PHOTO_COLLECT_IDLE_MINUTES` сильнее: её кладёт тот, кто ставит
   * программу на машину. Настройка — машинно-локальная (у каждой машины своя).
   */
  EnginePhotoCollectIdleMinutes: 'enginePhotoCollect.idleMinutes',

  /**
   * Интервал обхода источников умного переноса данных двигателей — в МИНУТАХ.
   *
   * Как часто программа сама читает книги с данными по двигателям и сверяет их
   * с карточками. Переменная окружения
   * `MATRICA_ENGINE_DATA_IMPORT_INTERVAL_MINUTES` сильнее: её кладёт тот, кто
   * ставит программу на машину. Настройка — машинно-локальная.
   */
  EngineDataImportIntervalMinutes: 'engineDataImport.intervalMinutes',

  // Client identity (stable per workstation)
  ClientId: 'clientId',

  // UI preferences
  UiTheme: 'ui.theme',
  UiDecor: 'ui.decor',
  UiPalette: 'ui.palette',
  UiChatSide: 'ui.chatSide',
  UiEnterAsTab: 'ui.enterAsTab',
  UiTabsLayout: 'ui.tabs.layout',
  UiShellPrefs: 'ui.shell.prefs',
  UiPinnedShortcuts: 'ui.pinnedShortcuts',
  /** Избранные разделы оператора (звёздочки, левая колонка). Локально, per-user scope. */
  SectionFavorites: 'ui.sectionFavorites',
  /**
   * Правки названий владельца в карте функций (заказ владельца 10.12.2026): JSON
   * `{ <id узла карты>: <название> }`.
   *
   * Ключ и форма — по согласованной форме (`docs/feature-map/overrides.example.json`):
   * правки лежат в настройках клиента, локально (на другие машины не уходят), а
   * канонические названия в `docs/feature-map/modules.json` от них не меняются: сверка
   * карты с кодом остаётся честной, а на экране видно, что название изменено владельцем.
   */
  FeatureMapTitleOverrides: 'featureMap.titleOverrides',
  ReportPresetFavorites: 'reports.presetFavorites',
  /** Избранные шаблоны «Моих отчётов» (B8): id шаблонов, per-user scope. */
  ReportTemplateFavorites: 'reports.templateFavorites',
  ReportPresetHistory: 'reports.presetHistory',
  ReportPresetFilterTemplates: 'reports.presetFilterTemplates',
  CustomReportTemplates: 'reports.customReportTemplates',
  UiDefaultsVersionApplied: 'ui.defaultsVersionApplied',
  ReleaseWelcomeSeenVersion: 'ui.releaseWelcomeSeenVersion',
  // Контакт техподдержки окна приветствия — кэш последнего значения с сервера
  // (D-042). Без кэша блок «Техподдержка» исчезал бы у оператора всякий раз, когда
  // сервер недоступен, — а именно тогда звонить и хочется.
  SupportContact: 'ui.supportContact',

  // Advisory-резерв двигателя: очередь СНЯТИЙ, не сделанных из-за отсутствия сети
  // (жест «закончил → вернул» происходит у станка, а не у Wi-Fi).
  EngineReservationPendingRelease: 'engines.reservation.pendingRelease',

  // Remote admin controls
  UpdatesEnabled: 'updates.enabled',
  UpdatesDownloadDir: 'updates.downloadDir',
  TorrentEnabled: 'torrent.enabled',
} as const;

export type SettingsKey = (typeof SettingsKey)[keyof typeof SettingsKey];

function nowMs() {
  return Date.now();
}

function normalizeValue(v: string) {
  // We intentionally DO NOT coerce empty string to null:
  // some call-sites treat empty string as "cleared" value.
  return String(v);
}

export async function settingsGetString(db: BetterSQLite3Database, key: SettingsKey): Promise<string | null> {
  const row = await db.select().from(syncState).where(eq(syncState.key, key)).limit(1);
  const v = row[0]?.value;
  return typeof v === 'string' ? v : null;
}

export async function settingsSetString(db: BetterSQLite3Database, key: SettingsKey, value: string): Promise<void> {
  const ts = nowMs();
  await db
    .insert(syncState)
    .values({ key, value: normalizeValue(value), updatedAt: ts })
    .onConflictDoUpdate({ target: syncState.key, set: { value: normalizeValue(value), updatedAt: ts } });
}

export async function settingsGetNumber(db: BetterSQLite3Database, key: SettingsKey, fallback: number): Promise<number> {
  const raw = await settingsGetString(db, key);
  if (raw == null) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export async function settingsSetNumber(db: BetterSQLite3Database, key: SettingsKey, value: number): Promise<void> {
  await settingsSetString(db, key, String(value));
}

export async function settingsGetBoolean(db: BetterSQLite3Database, key: SettingsKey, fallback: boolean): Promise<boolean> {
  const raw = await settingsGetString(db, key);
  if (raw == null || raw === '') return fallback;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return fallback;
}

export async function settingsSetBoolean(db: BetterSQLite3Database, key: SettingsKey, value: boolean): Promise<void> {
  await settingsSetString(db, key, value ? 'true' : 'false');
}


