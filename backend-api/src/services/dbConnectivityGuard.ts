/**
 * Сторож недоступности PostgreSQL: одна авария — одно событие.
 *
 * Инцидент 03.12.2026 (промт КАРМАНА #915): PostgreSQL на секунду перестала
 * отвечать, и под обрыв попали ДВА фоновых воркера сразу:
 *   • «ai chat direct worker tick failed» — с причиной в метаданных;
 *   • «users mirror publish failed» — причины НЕТ: `String(e)` её съел.
 * Оба стали «Критичными ошибками сервера» в ленте владельца и в корзину промтов.
 *
 * Что здесь сделано:
 *   1. Классификатор (в `dbConnectivityNotice.ts`): обрыв связи с PostgreSQL
 *      отличается от ошибки запроса (нетронутая колонка/невалидный UUID — это
 *      дефект кода, а не авария БД).
 *   2. Счётчик: сколько отказов, в каких подсистемах, какая причина.
 *   3. Одно событие на окно вместо события на каждый отказ.
 *   4. Причина доходит до журнала: `describeError` вместо `String(e)`.
 *
 * Серьёзность — по факту, а не по догадке: щуп БД отвечает ⇒ отказ был и
 * восстановился сам (warn, виден в ленте владельца, в Telegram/МАКС и корзину
 * промтов не идёт); не отвечает ⇒ БД лежит (error, доходит до владельца).
 * Так же устроен сторож отказов ИИ-звена (см. `ai/llmFailoverGuard.ts`).
 */
import { logInfo, logWarn } from '../utils/logger.js';
import { ingestServerCriticalEvent } from './criticalEventsService.js';
import { pool } from '../database/db.js';
import { shouldRunBackgroundJobs } from './instanceRole.js';
import {
  listPendingDbConnectivityFailures,
  resetDbConnectivityFailures,
  type PendingDbConnectivityFailure,
} from './dbConnectivityNotice.js';

export const DB_CONNECTIVITY_EVENT_CODE = 'server.db.connection_lost';

/** Окно между повторными тревогами о непрерывном простое. */
export const DB_CONNECTIVITY_COOLDOWN_MS = 15 * 60_000;

/** Как часто сторож смотрит на БД. */
export const DB_CONNECTIVITY_CHECK_INTERVAL_MS = 60_000;

let lastRaisedAt = 0;
let timer: ReturnType<typeof setInterval> | null = null;

function countBy(failures: PendingDbConnectivityFailure[], key: (item: PendingDbConnectivityFailure) => string): Record<string, number> {
  const counts = new Map<string, number>();
  for (const item of failures) counts.set(key(item), (counts.get(key(item)) ?? 0) + item.count);
  return Object.fromEntries(counts);
}

function formatScopes(failures: PendingDbConnectivityFailure[]): string {
  return Object.entries(countBy(failures, (item) => item.scope))
    .sort((a, b) => b[1] - a[1])
    .map(([scope, count]) => `${scope} (${count})`)
    .join(', ');
}

function formatKinds(failures: PendingDbConnectivityFailure[]): string {
  return Object.entries(countBy(failures, (item) => item.kind))
    .sort((a, b) => b[1] - a[1])
    .map(([kind, count]) => `${kind} (${count})`)
    .join(', ');
}

/**
 * Один проход сторожа: поднять ОДНО событие на окно.
 *
 * `reachable` — отвечает ли БД прямо сейчас. От него зависит серьёзность:
 * отвечает ⇒ отказ был и прошёл сам (warn), не отвечает ⇒ БД лежит (error).
 */
export async function runDbConnectivityGuardOnce(
  deps: { probe?: () => Promise<boolean>; now?: () => number } = {},
): Promise<{ raised: number; total: number; reachable: boolean }> {
  const now = deps.now ?? (() => Date.now());
  const probe = deps.probe ?? probeDatabase;
  const reachable = await probe();
  const failures = listPendingDbConnectivityFailures();
  const total = failures.reduce((sum, item) => sum + item.count, 0);

  if (reachable && total === 0) return { raised: 0, total: 0, reachable };

  if (!reachable) {
    // БД не отвечает: тревога одна на окно, а не каждую минуту.
    if (lastRaisedAt !== 0 && now() - lastRaisedAt < DB_CONNECTIVITY_COOLDOWN_MS) {
      return { raised: 0, total, reachable };
    }
    raiseEvent({ reachable, failures, total });
    lastRaisedAt = now();
    resetDbConnectivityFailures();
    return { raised: 1, total, reachable };
  }

  // БД отвечает: отказы были и прошли сами.
  raiseEvent({ reachable, failures, total });
  lastRaisedAt = now();
  resetDbConnectivityFailures();
  return { raised: 1, total, reachable };
}

function raiseEvent(args: {
  reachable: boolean;
  failures: PendingDbConnectivityFailure[];
  total: number;
}): void {
  const scopeText = formatScopes(args.failures);
  const kindText = formatKinds(args.failures);
  const firstDetail = args.failures[0]?.detail ?? '';
  const detail = firstDetail ? ` Причина: ${firstDetail}.` : '';
  const impact = args.failures.length
    ? ` Отказов: ${args.total} в подсистемах: ${scopeText}. Виды обрыва: ${kindText}.`
    : '';
  const state = args.reachable
    ? 'PostgreSQL сейчас отвечает — отказ прошёл сам, данные не потеряны.'
    : 'PostgreSQL сейчас НЕ отвечает — фоновые операции и синхронизация стоят.';

  ingestServerCriticalEvent({
    eventCode: DB_CONNECTIVITY_EVENT_CODE,
    title: args.reachable
      ? 'PostgreSQL временно недоступна (восстановилась сама)'
      : 'PostgreSQL недоступна — сервер не может писать в базу',
    humanMessage: `Обрыв связи с PostgreSQL.${impact}${detail} ${state}`,
    category: 'database',
    severity: args.reachable ? 'warn' : 'error',
    // Ключ дедупа без счётчика: растущий счётчик сделал бы каждое окно новой
    // задачей владельцу.
    dedupMessage: 'db_connection_lost',
    aiDetails: {
      total: args.total,
      scopes: countBy(args.failures, (item) => item.scope),
      kinds: countBy(args.failures, (item) => item.kind),
      firstDetail,
      reachable: args.reachable,
    },
  });
}

/** Отвечает ли БД прямо сейчас. Ошибка — это «нет». */
export async function probeDatabase(): Promise<boolean> {
  try {
    await pool.query('select 1');
    return true;
  } catch {
    return false;
  }
}

/** Сбросить накопленное (тесты). */
export function resetDbConnectivityGuard(): void {
  resetDbConnectivityFailures();
  lastRaisedAt = 0;
}

function guardIntervalMs(): number {
  const raw = Number(process.env.MATRICA_DB_CONNECTIVITY_GUARD_INTERVAL_MS ?? DB_CONNECTIVITY_CHECK_INTERVAL_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DB_CONNECTIVITY_CHECK_INTERVAL_MS;
}

/**
 * Фоновый сторож: смотрит, жива ли БД, и поднимает одно событие на окно.
 *
 * Работает только на primary: там, где крутятся фоновые воркеры и где
 * считаются отказы. На втором инстансе счётчик был бы пустым, а событие —
 * дублирующим.
 */
export function startDbConnectivityGuard(): void {
  if (!shouldRunBackgroundJobs()) return;
  const intervalMs = guardIntervalMs();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const res = await runDbConnectivityGuardOnce();
      if (res.raised > 0) logInfo('db connectivity guard: событие заведено', { total: res.total, reachable: res.reachable });
    } catch (e) {
      // Сторож не сработал — это не «ошибка сервера» (о самой аварии он и сообщает),
      // поэтому пишем в журнал, а не поднимаем тревогу.
      logWarn('db connectivity guard: проход не удался', { error: String(e) });
    } finally {
      running = false;
    }
  };
  void tick();
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  logInfo('db connectivity guard запущен', { intervalMs });
}

export function stopDbConnectivityGuard(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
