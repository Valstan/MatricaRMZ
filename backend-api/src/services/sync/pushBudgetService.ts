/**
 * Бюджет строк клиентского push (промт КАРМАНА #429; находка F-D07 аудита 2026-11-29).
 *
 * ЗАЧЕМ. Клиентский push принимал до 5000 транзакций за запрос, а единственным
 * ограничителем был общий rate-limit 600 запросов в минуту на IP. Каждая строка
 * подписывается и получает свой `seq` — то есть попадает в журнал навсегда. Журнал
 * один на весь парк, и каждую его запись обязаны вытянуть и расшифровать ВСЕ клиенты
 * парка. Скомпрометированная машина с правом `sync.use` раздувала журнал на миллионы
 * строк (инцидент 03.11.2026 — 3.6 млн записей от одной машины за сутки).
 *
 * ЧТО СЧИТАЕМ. Реально записанные строки — те, что получили `seq`. No-op строки
 * (Step 0.5 — содержимое строки не изменилось) в журнал не идут и бюджет НЕ расходуют:
 * клиент, который честно шлёт пачки неизменяемых строк, в потолок упирается зря.
 * Поэтому счётчик живёт в слое записи, а не в маршруте: маршрут видит только размер
 * запроса, а размер запроса — это и no-op строки, и битые строки, и повторы.
 *
 * ТРИ РУЧКИ, все настраиваются переменными окружения (парк разный и меняется):
 *   - `MATRICA_PUSH_MAX_ROWS_PER_REQUEST` — потолок размера батча (строк в запросе);
 *   - `MATRICA_PUSH_ROWS_PER_MINUTE`      — поток (строк в минуту на клиента);
 *   - `MATRICA_PUSH_ROW_BUDGET`            — бюджет окна (строк на окно);
 *   - `MATRICA_PUSH_BUDGET_WINDOW_MS`      — длина окна (по умолчанию час);
 *   - `MATRICA_PUSH_ACTOR_BUDGET_MULTIPLIER` — во сколько раз потолок клиента
 *     умножается для агрегата по аккаунту (ловит подмену `client_id`).
 *
 * ПО КОМУ СЧИТАЕМ. Ключ — `client_id` (машина), а он в схеме необязателен: тогда
 * бюджет считается по аккаунту (id пользователя из токена). IP для этого не годится —
 * весь офис сидит за одним NAT-адресом (см. комментарий про `MATRICA_RATE_LIMIT_AUTH`
 * в `app.ts`), и один офисный IP утащил бы общий потолок. Логин/uid аккаунта клиентом
 * не подделывается — он берётся из токена.
 *
 * ГДЕ СЧЁТЧИК. В памяти процесса: миграции в этой правке не делались (они за владельцем),
 * а без схемы общий счётчик не положить. Известные ограничения описаны в отчёте нитки:
 * счётчик обнуляется при рестарте и не общий между двумя процессами бэкенда (nginx
 * `least_conn` → 3001 и 3002), то есть эффективный потолок парка вдвое выше заданного.
 */
import { randomUUID } from 'node:crypto';

import { db } from '../../database/db.js';
import { auditLog } from '../../database/schema.js';
import { describeError, logWarn } from '../../utils/logger.js';

/** Код отказа: клиент отличает «лимит объёма» от «битая строка»/«конфликт». */
export const PUSH_BUDGET_ERROR_CODE = 'sync_push_budget_exhausted';

/** Действие журнала действий: факт отказа по бюджету строк. */
export const PUSH_BUDGET_AUDIT_ACTION = 'sync.push_budget_exhausted';

/** Окно потока (потолок «строк в минуту»). */
const MINUTE_MS = 60_000;

/**
 * Потолки по умолчанию — из замера живого пула (см. отчёт нитки).
 *
 * Бюджет окна 24 000 строк/час: наблюдаемый максимум клиентской машины — 3 225 строк
 * в час (p95 = 329), а теоретический потолок честного клиента (1 200 строк в push ×
 * 12 push'ей в час при цикле синка 5 минут) — 14 400 строк. Запас: ×7.4 к замеру и
 * ×1.67 к потолку честного клиента.
 *
 * Поток 3 000 строк/мин: один полный push честного клиента — 1 200 строк, два push'а
 * подряд в одну минуту (пробуждение + таймер) — 2 400; замер: максимум 769 строк в
 * push. Запас: ×1.25 к двум полным push'ам и ×3.9 к замеру.
 *
 * Потолок батча 2 500 строк: клиент шлёт максимум 1 200 строк за раз
 * (`MAX_TOTAL_ROWS_PER_PUSH`, так с июня 2026), поэтому 2 500 — двойной запас.
 * Снижен с 5 000 (рекомендация аудита F-D07) и, что важно, держится НИЖЕ потока
 * в минуту: иначе запрос разрешённой величины не проходил бы никогда.
 */
const DEFAULT_ROW_BUDGET = 24_000;
const DEFAULT_WINDOW_MS = 60 * 60_000;
const DEFAULT_ROWS_PER_MINUTE = 3_000;
const DEFAULT_MAX_ROWS_PER_REQUEST = 2_500;
const DEFAULT_ACTOR_BUDGET_MULTIPLIER = 4;

/** Одна запись о расходе: сколько строк и когда. */
type SpendEvent = { at: number; rows: number };

/** Расход по одному ключу: события в хронологическом порядке. */
type Tracker = { events: SpendEvent[] };

/** Счётчики по ключам (`client:<id>` / `actor:<id>`). */
const trackers = new Map<string, Tracker>();

/** Ключи, для которых уже ругались на негодное значение переменной окружения. */
const warnedEnvKeys = new Set<string>();

export type PushBudgetConfig = {
  /** Строк в окно на клиента. */
  rowBudget: number;
  /** Длина окна бюджета (мс). */
  windowMs: number;
  /** Строк в минуту на клиента. */
  rowsPerMinute: number;
  /** Строк в одном запросе. */
  maxRowsPerRequest: number;
  /** Во сколько раз потолок клиента умножается для агрегата по аккаунту. */
  actorBudgetMultiplier: number;
};

export type PushBudgetActor = {
  id: string;
  username: string;
  role?: string | undefined;
};

/** Кому считаем бюджет: машине (`client_id`) или аккаунту (id пользователя). */
export type PushBudgetScope = 'client' | 'actor';

/** Один счётчик, по которому считается расход. */
export type PushBudgetTarget = {
  scope: PushBudgetScope;
  /** Значение ключа: `client_id` либо id аккаунта. */
  value: string;
  /** Какой потолок применять: клиентский или агрегатный по аккаунту. */
  limitKind: 'client' | 'actor';
};

export type PushBudgetPlan = {
  actor: PushBudgetActor;
  targets: PushBudgetTarget[];
};

/** Причина отказа: окно бюджета или поток. */
export type PushBudgetRejectionReason = 'window_budget' | 'rate_limit';

/** Что клиенту показываем в ответе. */
export type PushBudgetRejection = {
  reason: PushBudgetRejectionReason;
  scope: PushBudgetScope;
  limit: number;
  used: number;
  remaining: number;
  requested: number;
  window_ms: number;
  window_reset_at: number;
  retry_after_ms: number;
};

/** Отказ по бюджету: понятный код, ничего не применено. */
export class PushBudgetExceededError extends Error {
  readonly code = PUSH_BUDGET_ERROR_CODE;
  constructor(readonly detail: PushBudgetRejection) {
    super(`${PUSH_BUDGET_ERROR_CODE}: ${detail.reason} (${detail.used}/${detail.limit})`);
    this.name = 'PushBudgetExceededError';
  }
}

/** Резерв расхода: вернуть его можно, если запись в журнал не состоялась. */
export type PushBudgetReservation = {
  rows: number;
  /** Вернуть расход (строка в журнал не попала — платить за неё не за что). */
  refund(): void;
};

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return fallback;
  const n = Number(String(raw).trim());
  if (!Number.isFinite(n) || n <= 0) {
    if (!warnedEnvKeys.has(name)) {
      warnedEnvKeys.add(name);
      logWarn('push budget: негодное значение переменной окружения, беру потолок по умолчанию', {
        env: name,
        value: String(raw).slice(0, 64),
      });
    }
    return fallback;
  }
  return Math.floor(n);
}

/** Потолки бюджета: из окружения, с запасным значением по умолчанию. */
export function readPushBudgetConfig(): PushBudgetConfig {
  return {
    rowBudget: envInt('MATRICA_PUSH_ROW_BUDGET', DEFAULT_ROW_BUDGET),
    windowMs: envInt('MATRICA_PUSH_BUDGET_WINDOW_MS', DEFAULT_WINDOW_MS),
    rowsPerMinute: envInt('MATRICA_PUSH_ROWS_PER_MINUTE', DEFAULT_ROWS_PER_MINUTE),
    maxRowsPerRequest: envInt('MATRICA_PUSH_MAX_ROWS_PER_REQUEST', DEFAULT_MAX_ROWS_PER_REQUEST),
    actorBudgetMultiplier: envInt('MATRICA_PUSH_ACTOR_BUDGET_MULTIPLIER', DEFAULT_ACTOR_BUDGET_MULTIPLIER),
  };
}

function trackerFor(key: string): Tracker {
  let t = trackers.get(key);
  if (!t) {
    t = { events: [] };
    trackers.set(key, t);
  }
  return t;
}

function targetKey(target: PushBudgetTarget): string {
  return `${target.scope}:${target.value}`;
}

/** Сумма расхода за окно (скользящее окно) и время самого раннего события в нём. */
function windowUsage(tracker: Tracker, windowMs: number, now: number): { used: number; oldestAt: number | null } {
  const cutoff = now - windowMs;
  let used = 0;
  let oldestAt: number | null = null;
  for (const e of tracker.events) {
    if (e.at <= cutoff) continue;
    used += e.rows;
    if (oldestAt === null) oldestAt = e.at;
  }
  return { used, oldestAt };
}

/**
 * Чистка счётчика: события старше окна уходят, а длинная история схлопывается
 * (иначе клиент, шлющий часто, копил бы события и память росла бы).
 */
function prune(tracker: Tracker, now: number, maxWindowMs: number): void {
  const cutoff = now - maxWindowMs;
  let drop = 0;
  while (drop < tracker.events.length && tracker.events[drop]!.at <= cutoff) drop += 1;
  if (drop > 0) tracker.events.splice(0, drop);
  while (tracker.events.length > 512) {
    const older = tracker.events.shift()!;
    const newer = tracker.events.shift()!;
    tracker.events.unshift({ at: newer.at, rows: older.rows + newer.rows });
  }
}

/**
 * Кому и по чему считаем.
 *
 * `client_id` пришёл — считаем по машине (и дополнительно по агрегату аккаунта:
 * подмена `client_id` не должна обнулять бюджет). Не пришёл — считаем по аккаунту:
 * молча пропускать push без `client_id` нельзя, это и есть обход гейта.
 */
export function buildPushBudgetPlan(
  clientId: string | null | undefined,
  actor: PushBudgetActor,
): PushBudgetPlan {
  const raw = String(clientId ?? '').trim();
  const targets: PushBudgetTarget[] = raw
    ? [
        { scope: 'client', value: raw, limitKind: 'client' },
        { scope: 'actor', value: actor.id, limitKind: 'actor' },
      ]
    : [{ scope: 'actor', value: actor.id, limitKind: 'client' }];
  return {
    actor: {
      id: actor.id,
      username: actor.username,
      ...(actor.role != null ? { role: actor.role } : {}),
    },
    targets,
  };
}

function limitsFor(limitKind: 'client' | 'actor', cfg: PushBudgetConfig): { window: number; minute: number } {
  const mult = limitKind === 'actor' ? cfg.actorBudgetMultiplier : 1;
  return {
    window: Math.max(1, Math.floor(cfg.rowBudget * mult)),
    minute: Math.max(1, Math.floor(cfg.rowsPerMinute * mult)),
  };
}

/** След отказа в журнале действий: кто, какая машина, сколько просил, сколько осталось. */
async function recordPushBudgetDenial(
  plan: PushBudgetPlan,
  target: PushBudgetTarget,
  detail: PushBudgetRejection,
): Promise<void> {
  const ts = Date.now();
  try {
    await db.insert(auditLog).values({
      id: randomUUID(),
      actor: plan.actor.username,
      action: PUSH_BUDGET_AUDIT_ACTION,
      entityId: null,
      tableName: 'ledger_tx_index',
      payloadJson: JSON.stringify({
        clientId: target.scope === 'client' ? target.value : null,
        budgetScope: target.scope,
        budgetLimitKind: target.limitKind,
        actorId: plan.actor.id,
        actorRole: plan.actor.role ?? null,
        reason: detail.reason,
        requestedRows: detail.requested,
        limit: detail.limit,
        used: detail.used,
        remaining: detail.remaining,
        windowMs: detail.window_ms,
        windowResetAt: detail.window_reset_at,
      }),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
      lastServerSeq: null,
    });
  } catch (e) {
    // След в журнале — не повод пропустить отказ: гейт должен сработать и без следа.
    logWarn('push budget: не удалось записать след отказа в журнал действий', { ...describeError(e) });
  }
}

/**
 * Занять бюджет под `rows` строк.
 *
 * Проверка идёт ДО записи в журнал: отказ = всё или ничего, ни одна строка батча
 * не подписывается. Возвращает резерв — его можно вернуть, если подпись не состоялась.
 */
export async function reservePushRows(plan: PushBudgetPlan, rows: number): Promise<PushBudgetReservation> {
  const amount = Math.max(0, Math.floor(Number(rows) || 0));
  if (amount === 0) return { rows: 0, refund: () => {} };

  const cfg = readPushBudgetConfig();
  const now = Date.now();
  const charged: Array<{ tracker: Tracker; rows: number }> = [];

  for (const target of plan.targets) {
    const tracker = trackerFor(targetKey(target));
    prune(tracker, now, Math.max(cfg.windowMs, MINUTE_MS));
    const limits = limitsFor(target.limitKind, cfg);
    const win = windowUsage(tracker, cfg.windowMs, now);
    const minute = windowUsage(tracker, MINUTE_MS, now);

    if (win.used + amount > limits.window) {
      const resetAt = (win.oldestAt ?? now) + cfg.windowMs;
      const detail: PushBudgetRejection = {
        reason: 'window_budget',
        scope: target.scope,
        limit: limits.window,
        used: win.used,
        remaining: Math.max(0, limits.window - win.used),
        requested: amount,
        window_ms: cfg.windowMs,
        window_reset_at: resetAt,
        retry_after_ms: Math.max(0, resetAt - now),
      };
      await recordPushBudgetDenial(plan, target, detail);
      throw new PushBudgetExceededError(detail);
    }

    if (minute.used + amount > limits.minute) {
      const resetAt = (minute.oldestAt ?? now) + MINUTE_MS;
      const detail: PushBudgetRejection = {
        reason: 'rate_limit',
        scope: target.scope,
        limit: limits.minute,
        used: minute.used,
        remaining: Math.max(0, limits.minute - minute.used),
        requested: amount,
        window_ms: MINUTE_MS,
        window_reset_at: resetAt,
        retry_after_ms: Math.max(0, resetAt - now),
      };
      await recordPushBudgetDenial(plan, target, detail);
      throw new PushBudgetExceededError(detail);
    }

    charged.push({ tracker, rows: amount });
  }

  for (const c of charged) c.tracker.events.push({ at: now, rows: c.rows });

  return {
    rows: amount,
    refund(): void {
      for (const c of charged) {
        const last = c.tracker.events[c.tracker.events.length - 1];
        if (!last) continue;
        if (last.rows === c.rows) {
          c.tracker.events.pop();
        } else {
          last.rows -= c.rows;
        }
      }
    },
  };
}

/** Сброс счётчиков (тесты). */
export function resetPushBudgetState(): void {
  trackers.clear();
}
