import { app, net } from 'electron';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { hostname as getHostname } from 'node:os';

import type { ClientLocalCleanupReport } from '@matricarmz/shared';

import { logMessageSetEnabled, logMessageSetMode } from './logService.js';
import { getSession } from './authService.js';
import {
  SettingsKey,
  settingsGetBoolean,
  settingsGetNumber,
  settingsGetString,
  settingsSetBoolean,
  settingsSetString,
} from './settingsStore.js';
import { resetSyncState, runSync } from './syncService.js';
import { markRebuildFinished, markRebuildStarted } from './sync/rebuildState.js';
import { httpAuthed } from './httpClient.js';
import { getEntityDetails } from './entityService.js';
import { reportWatchdogAutostartIfBroken, writeWatchdogHandshake } from './watchdogHandshakeService.js';
import { clientTraceDir, clientUserDataDir, removeClientMaterials } from './clientRemovalService.js';
import { attributeValues, entities, operations } from '../database/schema.js';

export type RemoteClientSettings = {
  updatesEnabled: boolean;
  torrentEnabled: boolean;
  loggingEnabled: boolean;
  loggingMode: 'dev' | 'prod';
};

type SyncProgressEvent = {
  mode: 'force_full_pull';
  state: 'start' | 'progress' | 'done' | 'error';
  startedAt: number;
  elapsedMs: number;
  estimateMs: number | null;
  etaMs: number | null;
  progress: number | null;
  stage?: 'prepare' | 'push' | 'pull' | 'apply' | 'ledger' | 'finalize';
  service?: 'schema' | 'diagnostics' | 'ledger' | 'sync';
  detail?: string;
  table?: string;
  counts?: {
    total?: number;
    batch?: number;
  };
  breakdown?: {
    entityTypes?: Record<string, number>;
  };
  pulled?: number;
  error?: string;
};

type RemoteSettingsResponse = {
  ok: boolean;
  settings?: {
    updatesEnabled?: boolean;
    torrentEnabled?: boolean;
    loggingEnabled?: boolean;
    loggingMode?: 'dev' | 'prod';
    syncRequestId?: string | null;
    syncRequestType?:
      | 'sync_now'
      | 'force_full_pull'
      | 'force_full_pull_v2'
      | 'reset_sync_state_and_pull'
      | 'deep_repair'
      | 'entity_diff'
      | 'delete_local_entity'
      | 'remove_client'
      | 'reinstall'
      | null;
    syncRequestAt?: number | null;
    syncRequestPayload?: string | null;
  };
  error?: string;
};

function joinUrl(base: string, path: string) {
  const b = String(base ?? '').trim().replace(/\/+$/, '');
  const p = String(path ?? '').trim().replace(/^\/+/, '');
  return `${b}/${p}`;
}

async function fetchWithTimeout(url: string, timeoutMs: number, headers?: Record<string, string>): Promise<Response> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(new Error('timeout')), timeoutMs);
  try {
    return await net.fetch(url, { signal: ac.signal as any, ...(headers ? { headers } : {}) });
  } finally {
    clearTimeout(t);
  }
}

async function ackSyncRequest(args: {
  apiBaseUrl: string;
  clientId: string;
  requestId: string;
  status: 'ok' | 'error';
  error?: string | null;
  /** Отчёт о снятых материалах (команда `remove_client`). */
  report?: ClientLocalCleanupReport | null;
}) {
  await net.fetch(joinUrl(args.apiBaseUrl, '/client/settings/sync-request/ack'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: args.clientId,
      requestId: args.requestId,
      status: args.status,
      error: args.error ?? null,
      at: Date.now(),
      ...(args.report ? { report: args.report } : {}),
    }),
  });
}

/**
 * Команды, которые эта версия программы понимает.
 *
 * Незнакомая команда — не «молчаливый успех»: клиент отвечает отказом с
 * понятным текстом, и админ видит, что машина этой версии команду не выполнила
 * (иначе снятый клиент выглядел бы снятым по умолчанию).
 */
const KNOWN_SYNC_REQUEST_TYPES = new Set([
  'sync_now',
  'force_full_pull',
  'force_full_pull_v2',
  'reset_sync_state_and_pull',
  'deep_repair',
  'entity_diff',
  'delete_local_entity',
  'remove_client',
]);

/**
 * Команды, которые ПЕРЕСОБИРАЮТ локальную реплику.
 *
 * Пока такая пересборка идёт, push не идёт: машина занята полным pull'ом журнала
 * (на 6,5 млн записей это десятки минут), а строки, которые оператор заводит в это
 * время, копятся в очереди. Считать их «застрявшими» нельзя — они ждут конца
 * пересборки, а не застряли (инцидент 02.12.2026, PC78 — промт КАРМАНА #675:
 * тревога «очередь застряла» поднялась через 15 минут после начала пересборки, а
 * очередь обнулилась сама, когда пересборка догнала журнал).
 */
const REBUILD_REQUEST_TYPES = new Set([
  'force_full_pull',
  'force_full_pull_v2',
  'reset_sync_state_and_pull',
  'deep_repair',
]);

export async function getCachedClientSettings(db: BetterSQLite3Database): Promise<RemoteClientSettings> {
  const updatesEnabled = await settingsGetBoolean(db, SettingsKey.UpdatesEnabled, true);
  // Умолчание «выключено»: раздача открывает слушающий порт, поэтому её нельзя включать по
  // умолчанию — ни на новой машине, ни когда сервер недоступен и значение брать неоткуда.
  const torrentEnabled = await settingsGetBoolean(db, SettingsKey.TorrentEnabled, false);
  const loggingEnabled = await settingsGetBoolean(db, SettingsKey.LoggingEnabled, true);
  const rawMode = await settingsGetString(db, SettingsKey.LoggingMode);
  const loggingMode = rawMode ? (rawMode === 'dev' ? 'dev' : 'prod') : 'dev';
  return { updatesEnabled, torrentEnabled, loggingEnabled, loggingMode };
}

// Последняя «активность» от renderer (input-based active-time). Едет доп. query-параметром на
// уже идущем 60-сек heartbeat'е — без отдельных запросов. Кумулятив за локальный день клиента.
let reportedActivity: { activeDate: string; activeMs: number } | null = null;
export function setReportedActivity(v: { activeDate?: unknown; activeMs?: unknown } | null): void {
  const activeDate = String(v?.activeDate ?? '').trim();
  const activeMs = Math.trunc(Number(v?.activeMs ?? NaN));
  reportedActivity =
    /^\d{4}-\d{2}-\d{2}$/.test(activeDate) && Number.isFinite(activeMs) && activeMs >= 0
      ? { activeDate, activeMs }
      : null;
}

export async function applyRemoteClientSettings(args: {
  db: BetterSQLite3Database;
  apiBaseUrl: string;
  clientId: string;
  version: string;
  log?: (msg: string) => void;
  onSyncProgress?: (event: SyncProgressEvent) => void;
  // Sync gate (SyncManager.runOnce): admin-triggered syncs must go through the
  // same single-flight guard as scheduled ones — two concurrent runSync calls
  // are exactly the setup for refresh races and duplicated pulls.
  runSyncGate?: (opts?: Parameters<typeof runSync>[3]) => ReturnType<typeof runSync>;
}): Promise<RemoteClientSettings> {
  const { db, apiBaseUrl, clientId, version } = args;
  const runSyncGated = (opts?: Parameters<typeof runSync>[3]) =>
    args.runSyncGate ? args.runSyncGate(opts) : runSync(db, args.clientId, args.apiBaseUrl, opts);
  // Refresh the watchdog handshake on every heartbeat so the external watchdog
  // always has the current clientId / apiBaseUrl / install path. Fire-and-forget.
  void writeWatchdogHandshake({ clientId, apiBaseUrl, version });
  // Самолечение сторожа отрабатывает при старте, когда адрес сервера ещё не на
  // руках; первый heartbeat досылает его неудачу в «Критические события».
  void reportWatchdogAutostartIfBroken({ clientId, apiBaseUrl, version });
  const hostname = getHostname();
  const platform = process.platform;
  const arch = process.arch;
  const session = await getSession(db).catch(() => null);
  const username = session?.user?.username ? String(session.user.username).trim() : '';
  const url = joinUrl(
    apiBaseUrl,
    `/client/settings?clientId=${encodeURIComponent(clientId)}&version=${encodeURIComponent(version ?? '')}` +
      `&hostname=${encodeURIComponent(hostname)}&platform=${encodeURIComponent(platform)}&arch=${encodeURIComponent(arch)}` +
      (username ? `&username=${encodeURIComponent(username)}` : '') +
      (reportedActivity ? `&activeDate=${reportedActivity.activeDate}&activeMs=${reportedActivity.activeMs}` : ''),
  );
  try {
    // The server only trusts the username/active-time attribution when the
    // heartbeat carries a valid access token for that login.
    const res = await fetchWithTimeout(
      url,
      8_000,
      session?.accessToken ? { Authorization: `Bearer ${session.accessToken}` } : undefined,
    );
    const json = (await res.json().catch(() => null)) as RemoteSettingsResponse | null;
    if (!res.ok || !json?.ok || !json.settings) {
      args.log?.(`remote settings fetch failed: HTTP ${res.status}`);
      return await getCachedClientSettings(db);
    }
    const updatesEnabled = json.settings.updatesEnabled !== false;
    // Именно `=== true`, а не «всё, что не false»: отсутствие поля в ответе не должно открывать
    // слушающий порт на машине цеха. Для остальных настроек цена ошибки другая, там мягче.
    const torrentEnabled = json.settings.torrentEnabled === true;
    const loggingEnabled = json.settings.loggingEnabled === true;
    const loggingMode = json.settings.loggingMode === 'dev' ? 'dev' : 'prod';

    await settingsSetBoolean(db, SettingsKey.UpdatesEnabled, updatesEnabled);
    await settingsSetBoolean(db, SettingsKey.TorrentEnabled, torrentEnabled);

    await logMessageSetEnabled(db, loggingEnabled, apiBaseUrl);
    await logMessageSetMode(db, loggingMode);

    const syncReqId = json.settings.syncRequestId ?? null;
    const syncReqType = json.settings.syncRequestType ?? null;
    const syncReqPayload = json.settings.syncRequestPayload ?? null;
    // Watchdog-targeted commands (e.g. `reinstall`) are consumed by the external
    // watchdog process, not the app. Leave them in the request slot — never ack,
    // clear, or run a sync for them, or the watchdog (≈15-min cadence) would never
    // observe a command the app (60-sec cadence) raced to consume first.
    const isWatchdogCommand = syncReqType === 'reinstall';
    if (syncReqId && syncReqType && !isWatchdogCommand) {
      const lastApplied = (await settingsGetString(db, SettingsKey.SyncRequestLastId).catch(() => null)) ?? '';
      if (lastApplied !== syncReqId) {
        let payload: any = null;
        if (syncReqPayload) {
          try {
            payload = JSON.parse(String(syncReqPayload));
          } catch {
            payload = null;
          }
        }
        let requestStatus: 'ok' | 'error' = 'ok';
        let requestError: string | null = null;
        let skipDefaultSync = false;
        let cleanupReport: ClientLocalCleanupReport | null = null;
        // Метка «идёт пересборка» — на время команды: пока она стоит, очередь ждёт
        // конца пересборки, а не застряла (промт КАРМАНА #675, PC78).
        const isRebuildRequest = REBUILD_REQUEST_TYPES.has(String(syncReqType));
        if (isRebuildRequest) await markRebuildStarted(db).catch(() => {});
        try {
          if (syncReqType === 'force_full_pull' || syncReqType === 'force_full_pull_v2') {
            args.log?.(`sync request: ${syncReqType} id=${syncReqId}`);
            const startedAt = Date.now();
            const lastDuration = await settingsGetNumber(db, SettingsKey.LastFullPullDurationMs, 0);
            const estimateMs = Math.max(60_000, Math.min(15 * 60_000, lastDuration || 180_000));
            args.onSyncProgress?.({
              mode: 'force_full_pull',
              state: 'start',
              startedAt,
              elapsedMs: 0,
              estimateMs,
              etaMs: estimateMs,
              progress: 0,
            });
            await resetSyncState(db);
            const result = await runSyncGated({
              fullPull: { reason: 'force_full_pull', startedAt, estimateMs, onProgress: args.onSyncProgress as any },
            });
            if (!result.ok) {
              requestStatus = 'error';
              requestError = result.error ?? 'force_full_pull failed';
            }
            skipDefaultSync = true;
          } else if (syncReqType === 'reset_sync_state_and_pull') {
            args.log?.(`sync request: reset_sync_state_and_pull id=${syncReqId}`);
            await resetSyncState(db);
            const result = await runSyncGated();
            if (!result.ok) {
              requestStatus = 'error';
              requestError = result.error ?? 'reset_sync_state_and_pull failed';
            }
            skipDefaultSync = true;
          } else if (syncReqType === 'deep_repair') {
            args.log?.(`sync request: deep_repair id=${syncReqId}`);
            await resetSyncState(db);
            const startedAt = Date.now();
            const estimateMs = Math.max(120_000, Math.min(20 * 60_000, (await settingsGetNumber(db, SettingsKey.LastFullPullDurationMs, 0)) || 300_000));
            const result = await runSyncGated({
              fullPull: { reason: 'force_full_pull', startedAt, estimateMs, onProgress: args.onSyncProgress as any },
            });
            if (!result.ok) {
              requestStatus = 'error';
              requestError = result.error ?? 'deep_repair failed';
            }
            skipDefaultSync = true;
          } else if (syncReqType === 'sync_now') {
            args.log?.(`sync request: sync_now id=${syncReqId}`);
          } else if (syncReqType === 'entity_diff') {
            const entityId = payload?.entityId ? String(payload.entityId) : '';
            if (entityId) {
              args.log?.(`sync request: entity_diff id=${syncReqId} entityId=${entityId}`);
              const entity = await getEntityDetails(db, entityId);
              await httpAuthed(
                db,
                apiBaseUrl,
                '/diagnostics/entity-diff/report',
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ clientId, entityId, entity }),
                },
                { timeoutMs: 20_000 },
              );
            }
          } else if (syncReqType === 'delete_local_entity') {
            const entityId = payload?.entityId ? String(payload.entityId) : '';
            if (entityId) {
              args.log?.(`sync request: delete_local_entity id=${syncReqId} entityId=${entityId}`);
              await db.delete(attributeValues).where(eq(attributeValues.entityId, entityId as any));
              await db.delete(operations).where(eq(operations.engineEntityId, entityId as any));
              await db.delete(entities).where(eq(entities.id, entityId as any));
            }
          } else if (syncReqType === 'remove_client') {
            // Снятие клиента: машина убирает СВОИ материалы (реплику базы с фото и
            // вложениями карточек, собранные из сетевых папок фотографии, журналы,
            // индекс папок) и честно отчитывается, что именно снято.
            //
            // Синка после этого НЕ делаем: он заново наполнил бы только что убранную
            // папку, и снятый клиент снова оставил бы мусор на месте.
            args.log?.(`sync request: remove_client id=${syncReqId}`);
            const appDataDir = app.getPath('appData');
            const report = await removeClientMaterials({
              userDataDir: clientUserDataDir(appDataDir),
              traceDir: clientTraceDir(appDataDir),
              // Программа жива: базу и её ключ держит процесс — они уйдут при
              // следующем старте (метка уборки), а не молча сейчас.
              keepLiveDb: true,
              log: (line) => args.log?.(line),
            });
            cleanupReport = {
              at: report.at,
              summary: report.summary,
              removed: report.removed.map((r) => ({ name: r.name, path: r.path, scope: r.scope })),
              kept: report.kept.map((k) => ({
                name: k.name,
                path: k.path,
                ...(k.reason ? { reason: k.reason } : {}),
                ...(k.reasonCode ? { reasonCode: k.reasonCode } : {}),
              })),
              failed: report.failed.map((f) => ({
                name: f.name,
                path: f.path,
                ...(f.reason ? { reason: f.reason } : {}),
              })),
              pending: report.pending,
            };
            skipDefaultSync = true;
            if (report.failed.length > 0) {
              requestStatus = 'error';
              requestError = `не все материалы сняты: ${report.failed.map((f) => f.name).join(', ')}`;
            }
          } else if (!KNOWN_SYNC_REQUEST_TYPES.has(String(syncReqType))) {
            // Незнакомая команда — отказ с текстом, а не молчаливый «ок»: машина этой
            // версии команду не выполнила, и админ должен это видеть.
            requestStatus = 'error';
            requestError = 'команда не поддерживается этой версией программы';
          }
          if (!skipDefaultSync) {
            const result = await runSyncGated();
            if (!result.ok) {
              requestStatus = 'error';
              requestError = result.error ?? 'sync request failed';
            }
          }
        } catch (e) {
          requestStatus = 'error';
          requestError = String(e);
        } finally {
          // Пересборка кончилась (или не началась) — отсрочка кончилась вместе с ней.
          if (isRebuildRequest) await markRebuildFinished(db).catch(() => {});
        }
        await ackSyncRequest({
          apiBaseUrl,
          clientId,
          requestId: syncReqId,
          status: requestStatus,
          error: requestError,
          report: cleanupReport,
        }).catch((e) => {
          args.log?.(`sync request ack failed: ${String(e)}`);
        });
        await settingsSetString(db, SettingsKey.SyncRequestLastId, syncReqId);
        if (requestStatus === 'error') {
          args.log?.(`sync request failed type=${syncReqType} id=${syncReqId}: ${requestError ?? 'unknown'}`);
        }
      }
    }

    return { updatesEnabled, torrentEnabled, loggingEnabled, loggingMode };
  } catch (e) {
    args.log?.(`remote settings fetch error: ${String(e)}`);
    return await getCachedClientSettings(db);
  }
}

export function startClientSettingsPolling(args: {
  db: BetterSQLite3Database;
  apiBaseUrl: string;
  clientId: string;
  version: string;
  log?: (msg: string) => void;
  onApplied?: (settings: RemoteClientSettings) => void;
  onSyncProgress?: (event: SyncProgressEvent) => void;
  runSyncGate?: (opts?: Parameters<typeof runSync>[3]) => ReturnType<typeof runSync>;
}) {
  const intervalMs = 60_000;
  const tick = () =>
    void applyRemoteClientSettings(args)
      .then((settings) => args.onApplied?.(settings))
      .catch(() => {});
  tick();
  setInterval(tick, intervalMs);
}
