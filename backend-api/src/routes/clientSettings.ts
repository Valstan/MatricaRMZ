import { Router } from 'express';
import { z } from 'zod';

import type { ClientLocalCleanupReport } from '@matricarmz/shared';

import {
  acknowledgeClientSyncRequest,
  getGlobalUiDefaults,
  getOrCreateClientSettings,
  recordClientActiveTime,
  touchClientSettings,
} from '../services/clientSettingsService.js';
import { ingestServerCriticalEvent } from '../services/criticalEventsService.js';
import { verifyAccessToken } from '../auth/jwt.js';

/** Пункт отчёта машины об уборке её локальных материалов. */
const cleanupItemSchema = z.object({
  name: z.string().max(300),
  path: z.string().max(1000).optional(),
  scope: z.string().max(40).optional(),
  reason: z.string().max(1000).optional(),
  reasonCode: z.string().max(40).optional(),
});

/** Отчёт машины об уборке её локальных материалов (команда `remove_client`). */
const cleanupReportSchema = z.object({
  at: z.number().int().optional(),
  summary: z.string().max(2000).optional(),
  removed: z.array(cleanupItemSchema).max(1000).optional(),
  kept: z.array(cleanupItemSchema).max(1000).optional(),
  failed: z.array(cleanupItemSchema).max(1000).optional(),
  pending: z.array(z.string().max(300)).max(1000).optional(),
});

/**
 * Отчёт машины об уборке материалов: пустые поля убираем, а не тащим `undefined`
 * (правило проекта: `exactOptionalPropertyTypes` — optional-поле не получает undefined).
 */
function toCleanupReport(raw: z.infer<typeof cleanupReportSchema> | null | undefined): ClientLocalCleanupReport | null {
  if (!raw) return null;
  const item = (i: { name: string; path?: string | undefined; scope?: string | undefined; reason?: string | undefined; reasonCode?: string | undefined }) => ({
    name: i.name,
    ...(i.path ? { path: i.path } : {}),
    ...(i.scope ? { scope: i.scope } : {}),
    ...(i.reason ? { reason: i.reason } : {}),
    ...(i.reasonCode ? { reasonCode: i.reasonCode } : {}),
  });
  return {
    ...(raw.at != null ? { at: raw.at } : {}),
    ...(raw.summary ? { summary: raw.summary } : {}),
    ...(raw.removed ? { removed: raw.removed.map(item) } : {}),
    ...(raw.kept ? { kept: raw.kept.map(item) } : {}),
    ...(raw.failed ? { failed: raw.failed.map(item) } : {}),
    ...(raw.pending ? { pending: raw.pending } : {}),
  };
}

export const clientSettingsRouter = Router();

clientSettingsRouter.get('/settings', async (req, res) => {
  const schema = z.object({
    clientId: z.string().min(2).max(200),
    version: z.string().max(50).optional().nullable(),
    hostname: z.string().max(200).optional().nullable(),
    platform: z.string().max(50).optional().nullable(),
    arch: z.string().max(50).optional().nullable(),
    username: z.string().max(200).optional().nullable(),
    activeMs: z.coerce.number().int().min(0).max(86_400_000).optional().nullable(),
    activeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
    source: z.string().max(50).optional().nullable(),
  });
  const parsed = schema.safeParse({
    clientId: String(req.query.clientId ?? ''),
    version: req.query.version ? String(req.query.version) : null,
    hostname: req.query.hostname ? String(req.query.hostname) : null,
    platform: req.query.platform ? String(req.query.platform) : null,
    arch: req.query.arch ? String(req.query.arch) : null,
    username: req.query.username ? String(req.query.username) : null,
    activeMs: req.query.activeMs != null ? String(req.query.activeMs) : null,
    activeDate: req.query.activeDate ? String(req.query.activeDate) : null,
    source: req.query.source ? String(req.query.source) : null,
  });
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });

  // The heartbeat itself stays unauthenticated (pre-login clients need settings),
  // but user attribution (lastUsername / active-time) is only trusted when the
  // request carries a valid access token for that same login — otherwise anyone
  // could spoof activity onto another operator. (security-hardening-2026-06)
  let trustedUsername: string | null = null;
  if (parsed.data.username) {
    const authHeader = String(req.headers.authorization ?? '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (token) {
      const tokenUser = await verifyAccessToken(token).catch(() => null);
      if (tokenUser && String(tokenUser.username).trim().toLowerCase() === parsed.data.username.trim().toLowerCase()) {
        trustedUsername = parsed.data.username;
      }
    }
  }

  // Watchdog polls the same endpoint (needs the reinstall command), but it is
  // NOT the app: its GET must not count as «клиент жив» — otherwise the row of a
  // long-dead install stays fresh forever, fakes «живой клиент на старой версии»
  // in reports and feeds ghost rows into the multi-machine window. New watchdogs
  // self-mark with source=watchdog; pre-fix binaries send neither hostname nor
  // username (the app always sends hostname, even before login) — same skip.
  const isWatchdogPoll =
    parsed.data.source === 'watchdog' || (!parsed.data.hostname && !parsed.data.username);

  try {
    const row = await getOrCreateClientSettings(parsed.data.clientId);
    const globalUiDefaults = await getGlobalUiDefaults();
    const ip = req.ip || req.connection?.remoteAddress || null;
    if (isWatchdogPoll) {
      return res.json({
        ok: true,
        settings: {
          clientId: row.clientId,
          updatesEnabled: row.updatesEnabled,
          torrentEnabled: row.torrentEnabled,
          loggingEnabled: row.loggingEnabled,
          loggingMode: row.loggingMode,
          uiGlobalSettingsJson: globalUiDefaults.settings,
          uiDefaultsVersion: globalUiDefaults.version,
          syncRequestId: row.syncRequestId ?? null,
          syncRequestType: row.syncRequestType ?? null,
          syncRequestAt: row.syncRequestAt ?? null,
          syncRequestPayload: row.syncRequestPayload ?? null,
        },
      });
    }
    await touchClientSettings(parsed.data.clientId, {
      version: parsed.data.version ?? null,
      hostname: parsed.data.hostname ?? null,
      platform: parsed.data.platform ?? null,
      arch: parsed.data.arch ?? null,
      ip: ip ? String(ip) : null,
      // trusted → write it; no username sent → logged out, clear; username sent
      // but unverified (old client / spoof) → keep the stored value untouched.
      ...(trustedUsername ? { username: trustedUsername } : !parsed.data.username ? { username: null } : {}),
    });
    if (trustedUsername && parsed.data.activeDate && parsed.data.activeMs != null) {
      await recordClientActiveTime({
        clientId: parsed.data.clientId,
        login: trustedUsername,
        activeDate: parsed.data.activeDate,
        activeMs: parsed.data.activeMs,
      }).catch(() => {});
    }
    return res.json({
      ok: true,
      settings: {
        clientId: row.clientId,
        updatesEnabled: row.updatesEnabled,
        torrentEnabled: row.torrentEnabled,
        loggingEnabled: row.loggingEnabled,
        loggingMode: row.loggingMode,
        uiGlobalSettingsJson: globalUiDefaults.settings,
        uiDefaultsVersion: globalUiDefaults.version,
        syncRequestId: row.syncRequestId ?? null,
        syncRequestType: row.syncRequestType ?? null,
        syncRequestAt: row.syncRequestAt ?? null,
        syncRequestPayload: row.syncRequestPayload ?? null,
      },
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});
clientSettingsRouter.post('/settings/sync-request/ack', async (req, res) => {
  const schema = z.object({
    clientId: z.string().min(2).max(200),
    requestId: z.string().min(1),
    status: z.enum(['ok', 'error']),
    error: z.string().max(2000).optional().nullable(),
    at: z.number().int().optional(),
    // Отчёт машины об уборке её локальных материалов (команда `remove_client`).
    report: cleanupReportSchema.optional().nullable(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  try {
    const report = toCleanupReport(parsed.data.report);
    const row = await acknowledgeClientSyncRequest(parsed.data.clientId, {
      requestId: parsed.data.requestId,
      status: parsed.data.status,
      error: parsed.data.error ?? null,
      ...(parsed.data.at != null ? { at: parsed.data.at } : {}),
      ...(report ? { report } : {}),
    });
    return res.json({
      ok: true,
      row: {
        clientId: row.clientId,
        syncRequestId: row.syncRequestId ?? null,
        syncRequestType: row.syncRequestType ?? null,
        syncRequestAt: row.syncRequestAt ?? null,
      },
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});

// Unauthenticated ingest channel for the external watchdog process (a separate
// Go binary that runs when the app may be gone, so it has no session token).
// Mirrors the unauthenticated `/client/settings` heartbeat channel. Watchdog
// recovery outcomes surface in «Критические события» (per project policy that
// all critical signals land in the in-app section, not external channels).
clientSettingsRouter.post('/watchdog/report', async (req, res) => {
  const schema = z.object({
    clientId: z.string().min(2).max(200),
    // `autostart_broken` шлёт сам клиент (не Go-сторож): его самолечение не смогло
    // вернуть сторожу автозапуск. Прежде такая неудача жила только в локальном
    // matricarmz.log — на rmz4val она копилась с 20.08 по 25.08 и осталась незамеченной.
    kind: z.enum(['recovered', 'failed', 'app_missing', 'autostart_broken']),
    version: z.string().max(50).optional().nullable(),
    detail: z.string().max(4000).optional().nullable(),
    exitCode: z.number().int().optional().nullable(),
    logTail: z.string().max(16_000).optional().nullable(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const { clientId, kind, version, detail, exitCode, logTail } = parsed.data;
  try {
    const verSuffix = version ? ` (версия ${version})` : '';
    if (kind === 'failed') {
      ingestServerCriticalEvent({
        eventCode: 'client.watchdog.recovery_failed',
        title: 'Watchdog не смог восстановить клиент',
        humanMessage: `Watchdog не восстановил приложение на клиенте${verSuffix}.${detail ? ` ${detail}` : ''}`,
        category: 'storage',
        severity: 'error',
        clientId,
        aiDetails: { kind, version: version ?? null, exitCode: exitCode ?? null, detail: detail ?? null, logTail: logTail ?? null },
        dedupMessage: `watchdog-failed:${clientId}`,
      });
    } else if (kind === 'autostart_broken') {
      ingestServerCriticalEvent({
        eventCode: 'client.watchdog.autostart_broken',
        title: 'На клиенте нет автозапуска сторожа',
        humanMessage: `Клиент не смог вернуть сторожу автозапуск${verSuffix} — сторож не поднимется сам, если приложение перестанет запускаться.${detail ? ` ${detail}` : ''}`,
        category: 'storage',
        severity: 'warn',
        clientId,
        aiDetails: { kind, version: version ?? null, detail: detail ?? null },
        dedupMessage: `watchdog-autostart-broken:${clientId}`,
      });
    } else if (kind === 'app_missing') {
      // Standalone «приложение пропало» signal sent at the top of the watchdog's
      // recovery branch — visible to the owner even when the recovery itself
      // succeeds seconds later (the recovered/failed pair only reports outcomes).
      ingestServerCriticalEvent({
        eventCode: 'client.watchdog.app_missing',
        title: 'Watchdog: приложение на клиенте пропало',
        humanMessage: `Watchdog обнаружил, что приложение на клиенте отсутствует или повреждено${verSuffix} — запускается восстановление.${detail ? ` ${detail}` : ''}`,
        category: 'storage',
        severity: 'warn',
        clientId,
        aiDetails: { kind, version: version ?? null, exitCode: exitCode ?? null, detail: detail ?? null },
        dedupMessage: `watchdog-app-missing:${clientId}`,
      });
    } else {
      ingestServerCriticalEvent({
        eventCode: 'client.watchdog.recovered',
        title: 'Watchdog восстановил клиент',
        humanMessage: `Watchdog переустановил приложение на клиенте${verSuffix}.`,
        category: 'storage',
        severity: 'warn',
        clientId,
        aiDetails: { kind, version: version ?? null, exitCode: exitCode ?? null, detail: detail ?? null },
        dedupMessage: `watchdog-recovered:${clientId}`,
      });
    }
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});
