import { randomUUID, createHash } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';

import { db } from '../database/db.js';
import { clientSettings, diagnosticsSnapshots } from '../database/schema.js';
import { getConsistencyReportForClient, type ConsistencyClientReport } from './diagnosticsConsistencyService.js';
import { setClientSyncRequest } from './clientSettingsService.js';
import { ingestServerCriticalEvent } from './criticalEventsService.js';
import { parseJson } from './diagnosticsAutohealState.js';
import { readRebuildState } from './clientRebuildState.js';
import { describeError, logError, logInfo } from '../utils/logger.js';

type AutohealAction = 'force_full_pull_v2' | 'reset_sync_state_and_pull' | 'deep_repair';
type AutohealSignalLevel = 'normal' | 'observe' | 'degraded' | 'critical';

/** Как часто можно поднимать тревогу «лечение отложено» на один клиент. */
const DEFERRED_ALERT_COOLDOWN_MS = 6 * 60 * 60_000;

type AutohealSignal = {
  kind: 'autoheal_signal';
  at: number;
  level: AutohealSignalLevel;
  fingerprint: string;
  driftCount: number;
  warningCount: number;
  unknownCount: number;
  totalComparable: number;
  driftRatio: number;
  warningRatio: number;
  lagAbs: number;
  lagRatio: number;
  /**
   * Машина пересобирает реплику прямо сейчас.
   *
   * Инцидент 02.12.2026, машины PC76 и PC34 (промт КАРМАНА #635): пересборка
   * роняет курсор pull'а, отставание от головы журнала выглядит как дрейф
   * `critical`, и автолечение **заказывает ещё одну пересборку** — поверх идущей.
   * Восстановленные строки получают старый `updated_at`, счётчик «застряло»
   * срабатывает, и владелец получает тревогу про очередь, хотя очередь обнулится
   * сама. Лечить машину, которая уже лечится, — значит лечить её дважды.
   */
  rebuilding?: boolean;
};

type AutohealActionAudit = {
  kind: 'autoheal';
  at: number;
  action: 'enqueue' | 'skip';
  requestType?: AutohealAction;
  reason?: string;
  fingerprint?: string;
  /** Уровень сигнала, при котором сервер принимал решение. */
  level?: AutohealSignalLevel;
  /** Лечение было нужно, но бюджет его не пустил — «лечение отложено». */
  deferred?: boolean;
};

/** Состояние автолечения по клиенту — что сервер видел и что с этим сделал. */
export type { ClientAutohealState } from './diagnosticsAutohealState.js';

function nowMs() {
  return Date.now();
}

function isAutohealEnabled() {
  return String(process.env.MATRICA_SYNC_AUTOHEAL_ENABLED ?? '1').trim() !== '0';
}

function autohealCooldownMs() {
  const raw = Number(process.env.MATRICA_SYNC_AUTOHEAL_COOLDOWN_MS ?? 30 * 60_000);
  return Number.isFinite(raw) && raw > 0 ? raw : 30 * 60_000;
}

function sameFingerprintCooldownMs() {
  const raw = Number(process.env.MATRICA_SYNC_AUTOHEAL_SAME_FINGERPRINT_COOLDOWN_MS ?? 12 * 60 * 60_000);
  return Number.isFinite(raw) && raw > 0 ? raw : 12 * 60 * 60_000;
}

function driftThresholdCount() {
  const raw = Number(process.env.MATRICA_SYNC_DRIFT_THRESHOLD ?? 2);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 2;
}

function n(value: string | undefined, fallback: number) {
  const parsed = Number(value ?? fallback);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function dailyActionBudget() {
  return Math.max(1, Math.floor(n(process.env.MATRICA_SYNC_AUTOHEAL_MAX_ACTIONS_PER_24H, 2)));
}

function deepRepairBudget() {
  return Math.max(1, Math.floor(n(process.env.MATRICA_SYNC_AUTOHEAL_MAX_DEEP_REPAIR_PER_24H, 1)));
}

function deepRepairEnabled() {
  return String(process.env.MATRICA_SYNC_AUTOHEAL_ENABLE_DEEP_REPAIR ?? '0').trim() === '1';
}

function maxSnapshotAgeMs() {
  return Math.max(60_000, Math.floor(n(process.env.MATRICA_SYNC_AUTOHEAL_MAX_SNAPSHOT_AGE_MS, 20 * 60_000)));
}

function observeThresholdRatio() {
  return Math.max(0.01, Math.min(0.95, n(process.env.MATRICA_SYNC_AUTOHEAL_OBSERVE_RATIO, 0.1)));
}

function degradedThresholdRatio() {
  return Math.max(0.01, Math.min(0.95, n(process.env.MATRICA_SYNC_AUTOHEAL_DEGRADED_RATIO, 0.22)));
}

function criticalThresholdRatio() {
  return Math.max(0.01, Math.min(0.95, n(process.env.MATRICA_SYNC_AUTOHEAL_CRITICAL_RATIO, 0.45)));
}

function resetConsecutiveThreshold() {
  return Math.max(3, Math.floor(n(process.env.MATRICA_SYNC_AUTOHEAL_RESET_CONSECUTIVE, 6)));
}

function criticalConsecutiveThreshold() {
  return Math.max(2, Math.floor(n(process.env.MATRICA_SYNC_AUTOHEAL_CRITICAL_CONSECUTIVE, 3)));
}

function forceFullPullConsecutiveThreshold() {
  return Math.max(6, Math.floor(n(process.env.MATRICA_SYNC_AUTOHEAL_FORCE_PULL_CONSECUTIVE, 12)));
}

function levelWeight(level: AutohealSignalLevel) {
  switch (level) {
    case 'normal':
      return 0;
    case 'observe':
      return 1;
    case 'degraded':
      return 2;
    case 'critical':
      return 3;
  }
}

function compareAtLeast(level: AutohealSignalLevel, minimum: AutohealSignalLevel) {
  return levelWeight(level) >= levelWeight(minimum);
}

function consecutiveAtLeast(signals: AutohealSignal[], minimum: AutohealSignalLevel) {
  let count = 0;
  for (const signal of signals) {
    // Сигнал «машина пересобирает реплику» обрывает серию. Пересборка сбрасывает
    // состояние машины, и считать её «ещё одним плохим сигналом» нельзя: иначе
    // сразу после окончания пересборки автолечение заказало бы ещё одну — ровно тот
    // круг, который стоил машине PC76 одиннадцать пересборок за сутки
    // (промт КАРМАНА #635).
    if (signal.rebuilding === true) break;
    if (!compareAtLeast(signal.level, minimum)) break;
    count += 1;
  }
  return count;
}

function chooseSignal(
  report: ConsistencyClientReport,
  serverSeq: number | null,
  opts?: { rebuilding?: boolean },
) {
  const driftCount = report.diffs.filter((d) => d.status === 'drift').length;
  const warningCount = report.diffs.filter((d) => d.status === 'warning').length;
  const unknownCount = report.diffs.filter((d) => d.status === 'unknown').length;
  const comparable = report.diffs.filter((d) => d.status !== 'unknown').length;
  const totalComparable = Math.max(1, comparable);
  const driftRatio = driftCount / totalComparable;
  const warningRatio = warningCount / totalComparable;
  const mismatchCount = driftCount + warningCount;
  const mismatchRatio = mismatchCount / totalComparable;
  const lag = Math.max(0, Number(serverSeq ?? 0) - Number(report.lastPulledServerSeq ?? 0));
  const lagRatio = Number(serverSeq ?? 0) > 0 ? lag / Number(serverSeq ?? 1) : 0;

  let level: AutohealSignalLevel = 'normal';
  // Best-practice policy: don't heal on single warning blips, escalate only on clear error budgets burn.
  if (
    driftRatio >= criticalThresholdRatio() ||
    driftCount >= Math.max(8, driftThresholdCount() * 3) ||
    (lag > 25_000 && lagRatio >= 0.25 && mismatchRatio >= Math.max(0.08, observeThresholdRatio()))
  ) {
    level = 'critical';
  } else if (
    driftRatio >= degradedThresholdRatio() ||
    driftCount >= Math.max(4, driftThresholdCount() * 2) ||
    (lag > 12_000 && mismatchRatio >= observeThresholdRatio())
  ) {
    level = 'degraded';
  } else if (
    driftRatio >= observeThresholdRatio() ||
    warningRatio >= 0.3 ||
    warningCount >= Math.max(6, driftThresholdCount() * 3) ||
    (lag > 5000 && mismatchCount > 0)
  ) {
    level = 'observe';
  }

  return {
    kind: 'autoheal_signal' as const,
    at: nowMs(),
    level,
    fingerprint: buildFingerprint(report),
    driftCount,
    warningCount,
    unknownCount,
    totalComparable,
    driftRatio,
    warningRatio,
    lagAbs: lag,
    lagRatio,
    ...(opts?.rebuilding ? { rebuilding: true } : {}),
  };
}

function buildFingerprint(report: ConsistencyClientReport) {
  const raw = report.diffs
    .filter((d) => d.status === 'drift' || d.status === 'warning')
    .map((d) => `${d.kind}:${d.name}:${d.status}`)
    .sort()
    .join('|');
  return createHash('sha1').update(raw || 'empty').digest('hex');
}

async function saveDiagnosticsPayload(clientId: string, payload: Record<string, unknown>) {
  try {
    await db.insert(diagnosticsSnapshots).values({
      id: randomUUID(),
      scope: 'server',
      clientId,
      payloadJson: JSON.stringify({
        kind: 'autoheal',
        at: nowMs(),
        ...payload,
      }),
      createdAt: nowMs(),
    });
  } catch (e) {
    logError('autoheal diagnostics insert failed', { clientId, ...describeError(e) });
  }
}

async function auditAutohealEvent(clientId: string, payload: Record<string, unknown>) {
  await saveDiagnosticsPayload(clientId, {
    kind: 'autoheal',
    at: nowMs(),
    ...payload,
  });
}

async function saveAutohealSignal(clientId: string, signal: AutohealSignal) {
  await saveDiagnosticsPayload(clientId, signal);
}

/**
 * Тревога «лечение отложено».
 *
 * Инцидент 16.11.2026: клиент висел в `critical` неделями, автолечение каждый раз
 * скипалось с `daily_budget_exceeded`, и это знал только журнал — владелец узнал
 * случайно, когда сотрудник исчез из карточек. Теперь отложенное лечение — тревога.
 *
 * Не чаще раза в 6 часов на клиента: тревога, которая повторяется каждые 10 минут,
 * превращается в шум, а шум владелец отключает — и сторож снова становится молчаливым.
 */
async function alertDeferredHeal(args: {
  clientId: string;
  reason: string;
  budget: number;
  signal: AutohealSignal;
  history: Array<AutohealActionAudit & { createdAt: number }>;
}) {
  if (args.signal.level !== 'critical') return;
  const now = nowMs();
  const lastSkipAt = args.history
    .filter((a) => a.reason === args.reason)
    .reduce((max, a) => Math.max(max, Number(a.createdAt ?? 0)), 0);
  if (lastSkipAt > 0 && now - lastSkipAt < DEFERRED_ALERT_COOLDOWN_MS) return;
  ingestServerCriticalEvent({
    eventCode: 'server.sync.autoheal_deferred',
    title: 'Автолечение клиента отложено',
    humanMessage:
      `Клиент ${args.clientId}: расхождение с сервером на уровне critical, автолечение отложено ` +
      `(${args.reason}, дневной бюджет ${args.budget}). Дрейф сам не пройдёт — починить вручную может администратор.`,
    category: 'sync',
    severity: 'error',
    clientId: args.clientId,
    dedupMessage: `autoheal_deferred:${args.reason}`,
    aiDetails: {
      clientId: args.clientId,
      reason: args.reason,
      budget: args.budget,
      level: args.signal.level,
      driftCount: args.signal.driftCount,
      driftRatio: args.signal.driftRatio,
      lagAbs: args.signal.lagAbs,
      at: now,
    },
  });
}

/**
 * Состояние автолечения по всем клиентам разом — для отчёта «Диагностика клиентов».
 *
 * Считаем по серверным снимкам за сутки: там лежат и сигналы (уровень расхождения), и
 * действия автолечения (поставили починку / отложили и почему).
 */

async function loadRecentAutoheal(clientId: string) {
  const rows = await db
    .select({ payloadJson: diagnosticsSnapshots.payloadJson, createdAt: diagnosticsSnapshots.createdAt })
    .from(diagnosticsSnapshots)
    .where(and(eq(diagnosticsSnapshots.scope, 'server'), eq(diagnosticsSnapshots.clientId, clientId)))
    .orderBy(desc(diagnosticsSnapshots.createdAt))
    .limit(200);
  const signals: AutohealSignal[] = [];
  const actions: Array<AutohealActionAudit & { createdAt: number }> = [];
  for (const row of rows as any[]) {
    const payload = parseJson(row?.payloadJson);
    if (!payload || typeof payload !== 'object') continue;
    const kind = String((payload as any).kind ?? '');
    if (kind === 'autoheal_signal') {
      const levelRaw = String((payload as any).level ?? '');
      if (!['normal', 'observe', 'degraded', 'critical'].includes(levelRaw)) continue;
      signals.push({
        kind: 'autoheal_signal',
        at: Number((payload as any).at ?? row.createdAt ?? 0),
        level: levelRaw as AutohealSignalLevel,
        fingerprint: String((payload as any).fingerprint ?? ''),
        driftCount: Number((payload as any).driftCount ?? 0),
        warningCount: Number((payload as any).warningCount ?? 0),
        unknownCount: Number((payload as any).unknownCount ?? 0),
        totalComparable: Number((payload as any).totalComparable ?? 1),
        driftRatio: Number((payload as any).driftRatio ?? 0),
        warningRatio: Number((payload as any).warningRatio ?? 0),
        lagAbs: Number((payload as any).lagAbs ?? 0),
        lagRatio: Number((payload as any).lagRatio ?? 0),
        ...((payload as any).rebuilding === true ? { rebuilding: true } : {}),
      });
      continue;
    }
    if (kind === 'autoheal') {
      const requestTypeRaw = (payload as any).requestType;
      const reasonRaw = (payload as any).reason;
      const fpRaw = (payload as any).fingerprint;
      const levelRaw = (payload as any).level;
      actions.push({
        kind: 'autoheal',
        at: Number((payload as any).at ?? row.createdAt ?? 0),
        action: String((payload as any).action ?? 'skip') === 'enqueue' ? 'enqueue' : 'skip',
        ...(requestTypeRaw ? { requestType: requestTypeRaw as AutohealAction } : {}),
        ...(reasonRaw ? { reason: String(reasonRaw) } : {}),
        ...(fpRaw ? { fingerprint: String(fpRaw) } : {}),
        ...(levelRaw && ['normal', 'observe', 'degraded', 'critical'].includes(String(levelRaw))
          ? { level: String(levelRaw) as AutohealSignalLevel }
          : {}),
        ...((payload as any).deferred ? { deferred: true } : {}),
        createdAt: Number(row?.createdAt ?? 0),
      });
    }
  }
  return { signals, actions };
}

function computeStreaks(signal: AutohealSignal, history: AutohealSignal[]) {
  const chain = [signal, ...history];
  const criticalStreak = consecutiveAtLeast(chain, 'critical');
  const degradedStreak = consecutiveAtLeast(chain, 'degraded');
  const observeStreak = consecutiveAtLeast(chain, 'observe');
  return { criticalStreak, degradedStreak, observeStreak };
}

function chooseAction(signal: AutohealSignal, history: AutohealSignal[]): AutohealAction | null {
  // Машина пересобирает реплику прямо сейчас — лечить её нельзя. Отставание от
  // головы журнала в этот момент создаёт САМА пересборка, и заказ ещё одной
  // превращает одну пересборку в две (инцидент 02.12.2026, PC76 и PC34 — промт
  // КАРМАНА #635). Дождаться конца текущей — правильнее, чем лечить поверх.
  if (signal.rebuilding) return null;
  const { criticalStreak, degradedStreak, observeStreak } = computeStreaks(signal, history);

  // Critical drift must heal even when lagAbs is 0 (cursor is up-to-date but data is wrong).
  if (
    signal.level === 'critical' &&
    criticalStreak >= criticalConsecutiveThreshold() &&
    signal.driftRatio >= criticalThresholdRatio()
  ) {
    if (deepRepairEnabled() && signal.lagAbs > 15_000) {
      return 'deep_repair';
    }
    return 'reset_sync_state_and_pull';
  }

  if (compareAtLeast(signal.level, 'degraded') && degradedStreak >= resetConsecutiveThreshold()) {
    if (signal.lagAbs <= 4_000 && signal.driftRatio < degradedThresholdRatio()) return null;
    return 'reset_sync_state_and_pull';
  }
  if (signal.level === 'observe' && observeStreak >= forceFullPullConsecutiveThreshold() && signal.lagAbs > 15_000) {
    return 'force_full_pull_v2';
  }
  return null;
}

export async function evaluateAutohealForClient(clientId: string) {
  if (!isAutohealEnabled()) return { queued: false as const, reason: 'disabled' };
  try {
    // Отчёт берём ТОЛЬКО по этой машине. Флотный разбор (1000 клиентских снимков,
    // 5000 строк настроек, 5000 строк состояния, 4000 записей автолечения) на каждый
    // снимок машины не укладывался в 30 секунд шлюза ⇒ 504, и машина писала ложное
    // «снимок не отправлен» (инцидент 07.12.2026, PC79 — промт КАРМАНА #1441).
    const { server, client: report } = await getConsistencyReportForClient(clientId);
    if (!server) {
      // Серверного снимка нет — сверять не с чем, и пересчитывать его здесь нельзя:
      // пересчёт читает журнал целиком, и он ровно тот запрос, что ронял шлюз.
      // Снимок напишет планировщик (раз в 10 минут) — решение вернётся на следующем
      // снимке машины.
      await auditAutohealEvent(clientId, { action: 'skip', reason: 'server_snapshot_missing' });
      return { queued: false as const, reason: 'server_snapshot_missing' };
    }
    if (!report) return { queued: false as const, reason: 'no_report' };
    const snapshotAt = Number(report.snapshotAt ?? 0);
    if (!snapshotAt || nowMs() - snapshotAt > maxSnapshotAgeMs()) {
      await auditAutohealEvent(clientId, { action: 'skip', reason: 'stale_client_snapshot', snapshotAt });
      return { queued: false as const, reason: 'stale_client_snapshot' };
    }
    if (server.source === 'unknown') {
      await auditAutohealEvent(clientId, { action: 'skip', reason: 'server_snapshot_unknown' });
      return { queued: false as const, reason: 'server_snapshot_unknown' };
    }
    const serverHead = server.serverSeq ?? null;
    // Пересобирает ли машина реплику прямо сейчас. Если да — лечение не трогаем:
    // отставание от головы журнала в этот момент создаёт сама пересборка.
    const rebuild = await readRebuildState(clientId, serverHead);
    const signal = chooseSignal(report, serverHead, { rebuilding: rebuild.rebuilding });
    await saveAutohealSignal(clientId, signal);
    const history = await loadRecentAutoheal(clientId);
    const priorSignals = history.signals.filter((s) => s.at < signal.at).slice(0, 50);
    const streaks = computeStreaks(signal, priorSignals);
    const action = chooseAction(signal, priorSignals);
    if (!action) {
      // Причина пропуска должна быть названа: «машина пересобирает» — это и есть
      // ответ на вопрос «почему машина отстаёт» (инцидент 02.12.2026 — промт
      // КАРМАНА #635), а не «below_action_threshold».
      const reason = rebuild.rebuilding
        ? 'client_rebuilding'
        : signal.level === 'normal'
          ? 'status_ok'
          : 'below_action_threshold';
      await auditAutohealEvent(clientId, {
        action: 'skip',
        reason,
        level: signal.level,
        driftRatio: signal.driftRatio,
        lagAbs: signal.lagAbs,
        streaks,
        ...(rebuild.rebuilding
          ? {
              rebuilding: true,
              cursorFrom: rebuild.fromSeq,
              cursorTo: rebuild.toSeq,
              ...(rebuild.requestedAt ? { rebuildRequestedAt: rebuild.requestedAt } : {}),
              ...(rebuild.requestType ? { rebuildRequestType: rebuild.requestType } : {}),
            }
          : {}),
      });
      return { queued: false as const, reason };
    }
    // Keep autoheal silent and non-intrusive: ignore one-off warning states.
    if (signal.level === 'observe' && signal.driftRatio < observeThresholdRatio() * 1.5 && signal.lagAbs < 20_000) {
      await auditAutohealEvent(clientId, { action: 'skip', reason: 'observe_non_intrusive_mode' });
      return { queued: false as const, reason: 'observe_non_intrusive_mode' };
    }

    const row = (await db.select().from(clientSettings).where(eq(clientSettings.clientId, clientId)).limit(1))[0] ?? null;
    const cooldown = autohealCooldownMs();
    const now = nowMs();
    if (row?.syncRequestType) {
      await auditAutohealEvent(clientId, { action: 'skip', reason: 'pending_request', requestType: row.syncRequestType, level: signal.level });
      return { queued: false as const, reason: 'pending_request' };
    }
    if (row?.syncRequestAt && now - Number(row.syncRequestAt) < cooldown) {
      await auditAutohealEvent(clientId, { action: 'skip', reason: 'cooldown', syncRequestAt: Number(row.syncRequestAt), level: signal.level });
      return { queued: false as const, reason: 'cooldown' };
    }

    const since24h = now - 24 * 60 * 60_000;
    const actionEvents = history.actions.filter((a) => a.action === 'enqueue' && a.createdAt >= since24h);
    if (actionEvents.length >= dailyActionBudget()) {
      await auditAutohealEvent(clientId, {
        action: 'skip',
        reason: 'daily_budget_exceeded',
        budget: dailyActionBudget(),
        level: signal.level,
        deferred: true,
      });
      await alertDeferredHeal({
        clientId,
        reason: 'daily_budget_exceeded',
        budget: dailyActionBudget(),
        signal,
        history: history.actions,
      });
      return { queued: false as const, reason: 'daily_budget_exceeded' };
    }
    const deepRepairCount = actionEvents.filter((a) => a.requestType === 'deep_repair').length;
    if (action === 'deep_repair' && deepRepairCount >= deepRepairBudget()) {
      await auditAutohealEvent(clientId, {
        action: 'skip',
        reason: 'deep_repair_budget_exceeded',
        budget: deepRepairBudget(),
        level: signal.level,
        deferred: true,
      });
      await alertDeferredHeal({
        clientId,
        reason: 'deep_repair_budget_exceeded',
        budget: deepRepairBudget(),
        signal,
        history: history.actions,
      });
      return { queued: false as const, reason: 'deep_repair_budget_exceeded' };
    }

    const sameFpRecent = history.actions.find(
      (a) =>
        a.action === 'enqueue' &&
        a.fingerprint &&
        a.fingerprint === signal.fingerprint &&
        now - Number(a.createdAt ?? 0) < sameFingerprintCooldownMs(),
    );
    if (sameFpRecent) {
      await auditAutohealEvent(clientId, {
        action: 'skip',
        reason: 'same_fingerprint_cooldown',
        fingerprint: signal.fingerprint,
        previousActionAt: sameFpRecent.createdAt,
        level: signal.level,
      });
      return { queued: false as const, reason: 'same_fingerprint_cooldown' };
    }

    const requestId = randomUUID();
    const payload = {
      autoheal: {
        fingerprint: signal.fingerprint,
        signalLevel: signal.level,
        driftCount: signal.driftCount,
        warningCount: signal.warningCount,
        driftRatio: signal.driftRatio,
        warningRatio: signal.warningRatio,
        lagAbs: signal.lagAbs,
        lagRatio: signal.lagRatio,
        requestedAt: now,
        serverSeq: server.serverSeq ?? null,
      },
    };
    await setClientSyncRequest(clientId, {
      id: requestId,
      type: action,
      at: now,
      payload: JSON.stringify(payload),
    });
    await auditAutohealEvent(clientId, {
      action: 'enqueue',
      requestId,
      requestType: action,
      fingerprint: signal.fingerprint,
      level: signal.level,
      payload,
    });
    logInfo('autoheal sync request enqueued', { clientId, requestId, requestType: action });
    return { queued: true as const, requestId, requestType: action };
  } catch (e) {
    logError('autoheal evaluation failed', { clientId, ...describeError(e) });
    return { queued: false as const, reason: 'error', error: String(e) };
  }
}

