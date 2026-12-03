import { Router } from 'express';
import { z } from 'zod';

import type { ClientLocalCleanupReport } from '@matricarmz/shared';

import {
  acknowledgeClientSyncRequest,
  defaultClientSettingsSnapshot,
  findClientSettings,
  getGlobalUiDefaults,
  getOrCreateClientSettings,
  recordClientActiveTime,
  touchClientSettings,
  type ClientSettingsRow,
} from '../services/clientSettingsService.js';
import { ingestServerCriticalEvent } from '../services/criticalEventsService.js';
import {
  checkClientQuota,
  decideHeartbeatTrust,
  decideWatchdogTrust,
  requestOrigin,
} from '../services/clientTrustService.js';
import { describeError, logWarn } from '../utils/logger.js';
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

/** Ответ с настройками для клиента — одна форма на все ветки heartbeat'а. */
function settingsPayload(row: ClientSettingsRow, globalUiDefaults: { settings: string; version: number }) {
  return {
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
  };
}

/**
 * Управляющие символы — в пробел (перевод строки и табуляцию оставляем: они
 * не ломают ни текст, ни разметку). Символы перебираются по кодам, а не
 * регуляркой: регулярка с управляющими символами внутри ловится линтером
 * (`no-control-regex`) и читается хуже.
 */
function stripControlChars(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const isControl = code < 0x20 || code === 0x7f;
    const isWhitespace = ch === '\n' || ch === '\r' || ch === '\t';
    out += isControl && !isWhitespace ? ' ' : ch;
  }
  return out;
}

/**
 * Текст, пришедший с машины, перед тем как попасть в ленту владельца: режем
 * управляющие символы и обрезаем. Текст машины — это текст машины; но в ленту
 * он попадает только из ДОВЕРЕННОГО источника (см. `decideWatchdogTrust`).
 */
function sanitizeMachineText(raw: unknown, max: number): string | null {
  const text = stripControlChars(String(raw ?? '')).trim();
  if (!text) return null;
  return text.length <= max ? text : `${text.slice(0, max)}...`;
}

/** Понятный отказ по потолку потока: код, причина и когда повторить. */
function quotaRefused(res: any, args: { reason: string; error: string; resetAt: number }) {
  return res.status(429).json({
    ok: false,
    error: args.error,
    reason: args.reason,
    retryAfterMs: Math.max(0, args.resetAt - Date.now()),
  });
}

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

  const clientId = parsed.data.clientId;
  const origin = requestOrigin(req);

  // Потолок потока с одного адреса: за офисным NAT адрес общий на весь парк,
  // поэтому потолок по умолчанию с запасом, а настраивается переменной окружения.
  const originQuota = checkClientQuota('heartbeat_origin', origin ?? 'unknown');
  if (!originQuota.allowed) {
    return quotaRefused(res, {
      reason: 'client_heartbeat_rate_limit',
      error: 'Слишком много запросов heartbeat с этого адреса. Повторите позже.',
      resetAt: originQuota.resetAt,
    });
  }

  // The heartbeat itself stays unauthenticated (pre-login clients need settings),
  // but user attribution (lastUsername / active-time) is only trusted when the
  // request carries a valid access token for that same login — otherwise anyone
  // could spoof activity onto another operator. (security-hardening-2026-06)
  // Токен — ещё и второй ключ доверия адресу: он есть только у настоящей
  // установки, поэтому им можно перезакрепить адрес машины (см. clientTrustService).
  let trustedUsername: string | null = null;
  let hasValidToken = false;
  const authHeader = String(req.headers.authorization ?? '');
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (token) {
    const tokenUser = await verifyAccessToken(token).catch(() => null);
    if (tokenUser) {
      hasValidToken = true;
      if (parsed.data.username && String(tokenUser.username).trim().toLowerCase() === parsed.data.username.trim().toLowerCase()) {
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
    // Строка парка читается БЕЗ создания: чужой `clientId` больше не оставляет
    // после себя строку (промт КАРМАНА #441, находка F-A03).
    const stored = await findClientSettings(clientId);
    const globalUiDefaults = await getGlobalUiDefaults();

    if (isWatchdogPoll) {
      const row = stored ?? defaultClientSettingsSnapshot(clientId);
      return res.json({ ok: true, settings: settingsPayload(row, globalUiDefaults) });
    }

    const claim = {
      hostname: parsed.data.hostname ?? null,
      platform: parsed.data.platform ?? null,
      arch: parsed.data.arch ?? null,
    };
    const verdict = decideHeartbeatTrust({
      origin,
      hasValidToken,
      stored: stored
        ? {
            clientId: stored.clientId,
            lastIp: stored.lastIp ?? null,
            lastSeenAt: stored.lastSeenAt ?? null,
            hostname: stored.lastHostname ?? null,
            platform: stored.lastPlatform ?? null,
            arch: stored.lastArch ?? null,
          }
        : null,
      claim,
    });

    if (!stored) {
      // Машина пришла впервые: доверие по первому контакту (адрес закрепляется
      // за ней), но количество новых машин с одного адреса ограничено — иначе
      // посторонний плодил бы строки парка.
      const newMachineQuota = checkClientQuota('new_machine_origin', origin ?? 'unknown');
      if (!newMachineQuota.allowed) {
        return quotaRefused(res, {
          reason: 'client_new_machine_rate_limit',
          error: 'Слишком много новых машин с этого адреса за час. Повторите позже.',
          resetAt: newMachineQuota.resetAt,
        });
      }
      await getOrCreateClientSettings(clientId);
    }

    if (verdict.trusted) {
      await touchClientSettings(clientId, {
        version: parsed.data.version ?? null,
        hostname: claim.hostname,
        platform: claim.platform,
        arch: claim.arch,
        ip: origin,
        // trusted → write it; no username sent → logged out, clear; username sent
        // but unverified (old client / spoof) → keep the stored value untouched.
        ...(trustedUsername ? { username: trustedUsername } : !parsed.data.username ? { username: null } : {}),
      });
      // Активное время — только от доверенного heartbeat'а И с токеном на тот же
      // логин: иначе можно было бы нарисовать чужую статистику работы.
      if (trustedUsername && parsed.data.activeDate && parsed.data.activeMs != null) {
        await recordClientActiveTime({
          clientId,
          login: trustedUsername,
          activeDate: parsed.data.activeDate,
          activeMs: parsed.data.activeMs,
        }).catch(() => {});
      }
    } else {
      // Запрос не от той машины: строку парка НЕ трогаем (ни версии, ни имени
      // хоста, ни времени активности) — чужие метаданные не должны выдаваться за
      // факт. Клиенту — обычный ответ с настройками (функция не снимается),
      // владельцу — помеченное событие (один раз на машину в полчаса).
      ingestServerCriticalEvent({
        eventCode: 'client.heartbeat.unverified_source',
        title: 'Heartbeat пришёл не с адреса машины',
        humanMessage:
          `Heartbeat для машины ${clientId} пришёл с чужого адреса (${origin ?? 'неизвестен'}), ` +
          'поэтому метаданные парка не обновлены. Если это ваша машина сменила адрес — войдите на ней ' +
          'в программу: доверенный запрос вернёт адрес в строку парка.',
        category: 'auth',
        severity: 'warn',
        clientId,
        dedupMessage: `client-heartbeat-unverified:${clientId}:${Math.floor(Date.now() / (30 * 60_000))}`,
        aiDetails: { origin, claimed: claim, storedOrigin: stored?.lastIp ?? null },
      });
    }

    const row = stored ?? (await findClientSettings(clientId)) ?? defaultClientSettingsSnapshot(clientId);
    return res.json({ ok: true, settings: settingsPayload(row, globalUiDefaults) });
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
//
// Промт КАРМАНА #441 (F-A05): маршрут без аутентификации писал в ленту владельца
// ПРОИЗВОЛЬНЫЙ ТЕКСТ (`detail`, `logTail` уходили в `humanMessage` и `aiDetails`
// как есть). Теперь произвольный текст попадает в ленту только от ДОВЕРЕННОЙ
// машины — с её адреса или с действующим токеном; посторонний отчёт получает
// серверный текст без чужих подробностей.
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
  const origin = requestOrigin(req);

  // Потолки потока: один и тот же отчёт не должен забивать ленту (промт #441,
  // пункт «ограничить то, что можно залить сверх»). Потолки настраиваются.
  const clientQuota = checkClientQuota('watchdog_client', clientId);
  if (!clientQuota.allowed) {
    return quotaRefused(res, {
      reason: 'client_watchdog_report_rate_limit',
      error: 'Слишком много отчётов сторожа для этой машины. Повторите позже.',
      resetAt: clientQuota.resetAt,
    });
  }
  const originWatchdogQuota = checkClientQuota('watchdog_origin', origin ?? 'unknown');
  if (!originWatchdogQuota.allowed) {
    return quotaRefused(res, {
      reason: 'client_watchdog_report_rate_limit_ip',
      error: 'Слишком много отчётов сторожа с этого адреса. Повторите позже.',
      resetAt: originWatchdogQuota.resetAt,
    });
  }

  try {
    // Строка парка нужна для решения о доверии. Если БД недоступна — решение
    // деградирует до «машина неизвестна»: сигнал сторожа всё равно доходит
    // (функцию снять нельзя), но без подробностей.
    const stored = await findClientSettings(clientId).catch((e) => {
      logWarn(`client watchdog report: client_settings read failed for ${clientId}: ${String(e)}`, describeError(e));
      return null;
    });
    const authHeader = String(req.headers.authorization ?? '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const hasValidToken = token ? Boolean(await verifyAccessToken(token).catch(() => null)) : false;
    const trust = decideWatchdogTrust({
      origin,
      hasValidToken,
      stored: stored
        ? {
            clientId: stored.clientId,
            lastIp: stored.lastIp ?? null,
            lastSeenAt: stored.lastSeenAt ?? null,
            hostname: stored.lastHostname ?? null,
            platform: stored.lastPlatform ?? null,
            arch: stored.lastArch ?? null,
          }
        : null,
    });

    const trusted = trust.verdict === 'trusted';
    // Текст машины принимается в ленту только от доверенного источника.
    const machineDetail = trusted ? sanitizeMachineText(detail, 4000) : null;
    const machineLogTail = trusted ? sanitizeMachineText(logTail, 16_000) : null;
    const verSuffix = version ? ` (версия ${version})` : '';

    if (!trusted && trust.verdict === 'untrusted') {
      // Машина известна, но отчёт пришёл не с её адреса: это попытка подменить
      // правду о машине. В ленту кладём серверный текст (без чужих подробностей)
      // — владелец видит, что кто-то говорит не от этой машины.
      ingestServerCriticalEvent({
        eventCode: 'client.watchdog.unverified',
        title: 'Отчёт сторожа пришёл не с адреса машины',
        humanMessage:
          `Отчёт сторожа для машины ${clientId} (сигнал: ${kind}) пришёл не с её адреса (${origin ?? 'неизвестен'}). ` +
          'Подробности отчёта не приняты: произвольный текст постороннего в ленту не попадает.',
        category: 'auth',
        severity: 'warn',
        clientId,
        dedupMessage: `client-watchdog-unverified:${clientId}:${kind}:${Math.floor(Date.now() / (30 * 60_000))}`,
        aiDetails: { kind, version: version ?? null, origin, machineKnown: true },
      });
      return res.json({ ok: true });
    }

    // Машина серверу ещё не известна: сигнал не теряем (сторож работает только
    // там, где приложение уже запускалось, — значит строка парка обычно есть,
    // но на первом heartbeat'е отчёт может прийти раньше строки). Текст при этом
    // не принимаем: подтвердить, что он с машины, нечем.
    const unknownMachineNote = trust.verdict === 'unknown_machine'
      ? ' Машина серверу ещё не известна — подробности отчёта не приняты.'
      : '';

    if (kind === 'failed') {
      ingestServerCriticalEvent({
        eventCode: 'client.watchdog.recovery_failed',
        title: 'Watchdog не смог восстановить клиент',
        humanMessage: `Watchdog не восстановил приложение на клиенте${verSuffix}.${machineDetail ? ` ${machineDetail}` : ''}${unknownMachineNote}`,
        category: 'storage',
        severity: 'error',
        clientId,
        aiDetails: { kind, version: version ?? null, exitCode: exitCode ?? null, detail: machineDetail, logTail: machineLogTail },
        dedupMessage: `watchdog-failed:${clientId}`,
      });
    } else if (kind === 'autostart_broken') {
      ingestServerCriticalEvent({
        eventCode: 'client.watchdog.autostart_broken',
        title: 'На клиенте нет автозапуска сторожа',
        humanMessage: `Клиент не смог вернуть сторожу автозапуск${verSuffix} — сторож не поднимется сам, если приложение перестанет запускаться.${machineDetail ? ` ${machineDetail}` : ''}${unknownMachineNote}`,
        category: 'storage',
        severity: 'warn',
        clientId,
        aiDetails: { kind, version: version ?? null, detail: machineDetail },
        dedupMessage: `watchdog-autostart-broken:${clientId}`,
      });
    } else if (kind === 'app_missing') {
      // Standalone «приложение пропало» signal sent at the top of the watchdog's
      // recovery branch — visible to the owner even when the recovery itself
      // succeeds seconds later (the recovered/failed pair only reports outcomes).
      ingestServerCriticalEvent({
        eventCode: 'client.watchdog.app_missing',
        title: 'Watchdog: приложение на клиенте пропало',
        humanMessage: `Watchdog обнаружил, что приложение на клиенте отсутствует или повреждено${verSuffix} — запускается восстановление.${machineDetail ? ` ${machineDetail}` : ''}${unknownMachineNote}`,
        category: 'storage',
        severity: 'warn',
        clientId,
        aiDetails: { kind, version: version ?? null, exitCode: exitCode ?? null, detail: machineDetail, logTail: machineLogTail },
        dedupMessage: `watchdog-app-missing:${clientId}`,
      });
    } else {
      ingestServerCriticalEvent({
        eventCode: 'client.watchdog.recovered',
        title: 'Watchdog восстановил клиент',
        humanMessage: `Watchdog переустановил приложение на клиенте${verSuffix}.${unknownMachineNote}`,
        category: 'storage',
        severity: 'warn',
        clientId,
        aiDetails: { kind, version: version ?? null, exitCode: exitCode ?? null, detail: machineDetail, logTail: machineLogTail },
        dedupMessage: `watchdog-recovered:${clientId}`,
      });
    }
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
});
