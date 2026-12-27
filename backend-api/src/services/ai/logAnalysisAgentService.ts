import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { pool } from '../../database/db.js';
import { ingestServerCriticalEvent, listCriticalEvents } from '../criticalEventsService.js';
import { getSyncPipelineHealth } from '../diagnosticsSyncPipelineService.js';
import { describeError, logError, logInfo } from '../../utils/logger.js';
import { AI_ENABLED, AI_MODEL_ANALYTICS, AI_TIMEOUT_ANALYTICS_MS, logSnapshot, nowMs } from './common.js';
import { callLlmJson, isLlmMisconfigured } from './llmProvider.js';
import { parseFailingQuery } from './failingQuery.js';

const DEFAULT_TIME_ZONE = 'Europe/Moscow';
const DEFAULT_TIMES = ['06:00', '18:00'];
const DEFAULT_LOOKBACK_HOURS = 12;
const TICK_MS = 60_000;
/**
 * Бюджет лог-анализа. Это фоновый прогон, а не ответ оператору: через воркер
 * MiniMax он бывает дольше обычных 60–90 с (27.12.2026 в 18:00 агент пережил
 * бюджет и был оборван). Воркер получает остаток бюджета заголовком.
 */
const LOG_ANALYSIS_TIMEOUT_MS = Math.max(
  AI_TIMEOUT_ANALYTICS_MS,
  Number(process.env.AI_LOG_ANALYSIS_TIMEOUT_MS ?? 180_000),
);
const MAX_LOG_LINES = 100;
// Потолок выборки критических событий. Он есть ради памяти, а не ради смысла:
// счёт за окно берётся отфильтрованным, и если выборка упёрлась в потолок,
// число честно помечается как «не меньше чем» (countCriticalEventsInWindow).
const CRITICAL_EVENTS_FETCH_LIMIT = 1_000;
const MAX_LOG_FILE_BYTES = 2 * 1024 * 1024;
const MAX_AI_DETAILS_BYTES = 16_000;

/**
 * Код события САМОГО отчёта анализа.
 *
 * Свои записи в разборе — не симптом. Раньше отчёт попадал в собственное окно и
 * становился находкой №1 («AI-анализ сам зафиксировал критику в логах сервера…
 * подтверждает деградацию backend») — то есть отчёт обвинял сам себя и раздувал
 * счёт событий (промт КАРМАНА #879, отчёт от 02.12.2026 18:00).
 */
export const REPORT_EVENT_CODE = 'server.ai_log_analysis.report';

/**
 * Свои метрики анализа — ОТДЕЛЬНЫЙ scope.
 *
 * `ai_agent_metrics` считает интерактивного помощника (чат и аналитика оператора).
 * Прогоны фонового анализа в него не попадали — и отчёт писал «ИИ-помощник за окно
 * не использовался, его телеметрия не работает», хотя сам анализ только что
 * отработал (промт КАРМАНА #879).
 */
const AGENT_METRICS_SCOPE = 'ai_log_analysis_metrics';

/** Потолок текста события — как `safeText` в журнале событий. */
const HUMAN_MESSAGE_LIMIT = 2_000;

type TimeParts = { year: number; month: number; day: number; hour: number; minute: number };

type AssistMetricsAgg = {
  total: number;
  errors: number;
  timeouts: number;
  byModel: Record<string, number>;
  escalated: number;
};

export type LogAnalysisContext = {
  rangeSinceMs: number;
  rangeUntilMs: number;
  timeZone: string;
  // Число событий ИМЕННО ЗА ОКНО. Раньше здесь лежала длина выборки (все коды
  // за двое суток, упёршиеся в лимит 200), а в промпте она стояла рядом со
  // словами «за окно» — отсюда доклады вида «200 сбоев за 12 часов» при 28
  // фактических. Числа отчёта цитируются владельцу, поэтому величина обязана
  // отвечать ровно на тот вопрос, которым названа.
  criticalEventCount: number;
  // Выборка упёрлась в лимит и обрезана — значит `criticalEventCount` это «не
  // меньше чем», и так его и надо называть в отчёте.
  criticalEventCountIsLowerBound: boolean;
  // Разбивка по кодам за окно: она отвечает на «чего именно много», не оставляя
  // модели повода сочинять число из размера выборки.
  criticalEventsByCode: Array<{ eventCode: string; count: number; severity: string; category: string; title: string }>;
  criticalEventsTop: Array<{ severity: string; category: string; title: string; eventCode: string }>;
  /**
   * Серверные ошибки, свёрнутые по подписи исключения: это и есть «доминирующая
   * причина». Раньше в сводке не было ничего, кроме числа событий, — и отчёт
   * просил владельца «поднять стектрейсы прямо с сервера» (промт #879).
   */
  errorGroups: LogAnalysisErrorGroup[];
  /** Отказы доступа (RBAC) по ролям и правам — владельцу есть что выравнивать. */
  authzDenials: LogAnalysisAuthzGroup[];
  /** События уровня `info` — СВЕДЕНИЯ, а не инциденты (см. note). */
  infoEvents: LogAnalysisInfoEvent[];
  syncPipeline: {
    status: string;
    reasons: string[];
    ledgerToIndexLag: number;
    indexToProjectionLag: number;
    /** Отказы по устареванию (LWW) по таблицам: масштаб решения владельца. */
    skippedRows24h: {
      dependency: number;
      conflict: number;
      byTable: Array<{ table: string; conflict: number; dependency: number }>;
    };
  };
  assistMetrics: AssistMetricsAgg;
  /** Прогоны самого анализа за окно (его собственные метрики). */
  agentRuns: { total: number; errors: number; lastAt: number | null };
  recentLogLines: string[];
  /** Хвост журнала доступен? На проде журнал в systemd, а не в файле — бывает пусто. */
  recentLogLinesAvailable: boolean;
};

/** Причина серверных ошибок, свёрнутая по подписи исключения. */
export type LogAnalysisErrorGroup = {
  /** Подпись: по ней разные записи одной причины становятся одной строкой. */
  signature: string;
  /** Сколько раз за окно. */
  count: number;
  /** Пример сообщения журнала (как писалось в логе). */
  example: string;
  /** Подсистема, из которой пришла ошибка (если она названа в метаданных). */
  component: string;
  /**
   * Таблица упавшего запроса — разобрана из текста ошибки, а не угадана.
   *
   * Промт КАРМАНА #1095: отчёт назвал «erp_engine_inventory_lines», а запрос
   * был к `erp_reg_stock_movements` (в тексте есть `engine_id`, и модель
   * выбрала таблицу по нему). Разбор — в `failingQuery.ts`.
   */
  table: string | null;
  /** Колонка, которой на сервере нет (если PostgreSQL её назвал). */
  missingColumn: string | null;
  /** Операция запроса: select / insert / update / delete. */
  operation: string | null;
  firstAt: number;
  lastAt: number;
};

/** Отказ доступа, свёрнутый по роли, праву и адресу. */
export type LogAnalysisAuthzGroup = {
  role: string;
  permCode: string;
  endpoint: string;
  count: number;
  logins: string[];
};

/** Событие уровня `info`: сведения, а не инцидент. */
export type LogAnalysisInfoEvent = {
  eventCode: string;
  count: number;
  /** Что это значит — чтобы модель не выдавала сведения за проблему. */
  note: string;
};

export type LogAnalysisFinding = {
  what: string;
  why?: string;
  recommendation?: string;
};

export type LogAnalysisReport = {
  severity: 'ok' | 'warn' | 'critical';
  summary: string;
  findings: LogAnalysisFinding[];
  suggested_actions?: string[];
};

function parseTime(value: string): string | null {
  const m = String(value ?? '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function parseTimes(raw: string | undefined | null): string[] {
  if (!raw) return DEFAULT_TIMES;
  const parts = raw
    .split(',')
    .map((p) => parseTime(p))
    .filter((p): p is string => Boolean(p));
  return parts.length ? Array.from(new Set(parts)) : DEFAULT_TIMES;
}

function getTimeParts(timeZone: string): TimeParts {
  const fmt = new Intl.DateTimeFormat('ru-RU', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(new Date());
  const map = new Map(parts.map((p) => [p.type, p.value]));
  return {
    year: Number(map.get('year') ?? 0),
    month: Number(map.get('month') ?? 0),
    day: Number(map.get('day') ?? 0),
    hour: Number(map.get('hour') ?? 0),
    minute: Number(map.get('minute') ?? 0),
  };
}

function formatDateKey(parts: TimeParts) {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

function formatTimeKey(parts: TimeParts) {
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
}

function logsDir(): string {
  return process.env.MATRICA_LOGS_DIR?.trim() || 'logs';
}

async function loadRecentServerLogLines(maxLines = MAX_LOG_LINES): Promise<string[]> {
  try {
    const dir = logsDir();
    const entries = await readdir(dir).catch(() => [] as string[]);
    const candidates = entries
      .filter((f) => /^server.*\.log(\.\d+)?$/i.test(f))
      .sort()
      .reverse()
      .slice(0, 3);
    const collected: string[] = [];
    for (const file of candidates) {
      const path = join(dir, file);
      try {
        const content = await readFile(path, { encoding: 'utf8' });
        const slice = content.length > MAX_LOG_FILE_BYTES ? content.slice(-MAX_LOG_FILE_BYTES) : content;
        const lines = slice
          .split(/\r?\n/)
          .filter((l) => /\b(error|warn|warning|fatal|critical|ошибк)\b/i.test(l));
        for (const line of lines.slice(-maxLines)) {
          collected.push(line.length > 500 ? `${line.slice(0, 500)}…` : line);
          if (collected.length >= maxLines) break;
        }
      } catch {
        // ignore unreadable file
      }
      if (collected.length >= maxLines) break;
    }
    return collected;
  } catch {
    return [];
  }
}

async function loadAssistMetrics(rangeSinceMs: number, rangeUntilMs: number): Promise<AssistMetricsAgg> {
  const agg: AssistMetricsAgg = { total: 0, errors: 0, timeouts: 0, byModel: {}, escalated: 0 };
  try {
    const res = await pool.query(
      `select payload_json from diagnostics_snapshots
        where scope = 'ai_agent_metrics' and created_at >= $1 and created_at <= $2
        order by created_at desc, id desc limit 5000`,
      [rangeSinceMs, rangeUntilMs],
    );
    for (const row of res.rows ?? []) {
      let parsed: any;
      try {
        parsed = JSON.parse((row as any).payload_json ?? 'null');
      } catch {
        continue;
      }
      if (!parsed) continue;
      agg.total += 1;
      if (parsed.ok === false) agg.errors += 1;
      if (parsed.timeout === true) agg.timeouts += 1;
      if (parsed.escalated === true) agg.escalated += 1;
      const model = String(parsed.model ?? '').trim();
      if (model) agg.byModel[model] = (agg.byModel[model] ?? 0) + 1;
    }
  } catch {
    // db error — leave zeroed
  }
  // Ключи объекта сериализуются в порядке вставки, то есть в порядке строк выборки.
  // Сортируем, чтобы одинаковый по сути срез давал одинаковый текст промпта.
  agg.byModel = Object.fromEntries(Object.entries(agg.byModel).sort((x, y) => x[0].localeCompare(y[0])));
  return agg;
}

/**
 * Прогоны самого анализа за окно.
 *
 * Отдельный счётчик от `assistMetrics`: там — интерактивный помощник (чат и
 * аналитика оператора), а здесь — фоновый разбор логов. Без него отчёт писал
 * «ИИ-помощник за окно не использовался, его телеметрия не работает», хотя сам
 * анализ только что отработал (промт КАРМАНА #879).
 */
async function loadAgentRuns(rangeSinceMs: number, rangeUntilMs: number): Promise<{ total: number; errors: number; lastAt: number | null }> {
  const agg = { total: 0, errors: 0, lastAt: null as number | null };
  try {
    const res = await pool.query(
      `select payload_json, created_at from diagnostics_snapshots
        where scope = $1 and created_at >= $2 and created_at <= $3
        order by created_at desc limit 200`,
      [AGENT_METRICS_SCOPE, rangeSinceMs, rangeUntilMs],
    );
    for (const row of res.rows ?? []) {
      agg.total += 1;
      const createdAt = Number((row as { created_at?: unknown }).created_at ?? 0);
      if (createdAt > (agg.lastAt ?? 0)) agg.lastAt = createdAt;
      try {
        const parsed = JSON.parse(String((row as { payload_json?: unknown }).payload_json ?? '{}'));
        if (parsed?.ok === false) agg.errors += 1;
      } catch {
        // битая полка снимка — не повод сбивать счётчик
      }
    }
  } catch {
    // db error — считаем нули
  }
  return agg;
}

/** Записать прогон анализа. Телеметрия не должна ронять разбор. */
async function recordAgentRun(payload: Record<string, unknown>): Promise<void> {
  try {
    await logSnapshot(AGENT_METRICS_SCOPE, { at: nowMs(), ...payload });
  } catch {
    // ignore: снимок — не бизнес-данные
  }
}

function pickTopCriticalEvents(events: ReturnType<typeof listCriticalEvents>, sinceMs: number) {
  return events
    .filter((e) => e.createdAt >= sinceMs && e.eventCode !== REPORT_EVENT_CODE)
    .slice(0, 20)
    .map((e) => ({
      severity: e.severity,
      category: e.category,
      title: e.title,
      eventCode: e.eventCode,
    }));
}

/**
 * События окна, свёрнутые по коду. Модель получает «сколько чего», а не только
 * первые двадцать штук и общий счётчик: последнее она пересказывала числом
 * выборки («200 повторяющихся сбоев за 12 часов» при 28 реальных).
 */
export function foldCriticalEventsByCode(
  events: ReturnType<typeof listCriticalEvents>,
  sinceMs: number,
  untilMs: number,
  maxCodes = 15,
) {
  const byCode = new Map<string, { eventCode: string; count: number; severity: string; category: string; title: string }>();
  for (const e of events) {
    if (e.createdAt < sinceMs || e.createdAt > untilMs) continue;
    // Собственные записи отчёта в разборе — не данные (см. REPORT_EVENT_CODE).
    if (e.eventCode === REPORT_EVENT_CODE) continue;
    const code = String(e.eventCode ?? 'unknown');
    const cur = byCode.get(code);
    if (cur) {
      cur.count += 1;
      continue;
    }
    byCode.set(code, {
      eventCode: code,
      count: 1,
      severity: String(e.severity ?? ''),
      category: String(e.category ?? ''),
      title: String(e.title ?? ''),
    });
  }
  return Array.from(byCode.values())
    .sort((a, b) => b.count - a.count || a.eventCode.localeCompare(b.eventCode))
    .slice(0, maxCodes);
}

/**
 * Сколько событий попало в окно и можно ли доверять этому числу как точному.
 *
 * Выборка приходит отсортированной от новых к старым и обрезана лимитом. Если
 * в ней есть хоть одно событие СТАРШЕ окна — значит окно выбрано целиком, и
 * счёт точен. Если же все до одного попали в окно и выборка упёрлась в лимит —
 * за границей могло остаться ещё сколько-то, и число honestly «не меньше чем».
 */
export function countCriticalEventsInWindow(
  events: ReturnType<typeof listCriticalEvents>,
  sinceMs: number,
  untilMs: number,
  fetchLimit: number,
): { count: number; isLowerBound: boolean } {
  const inWindow = events.filter((e) => e.createdAt >= sinceMs && e.createdAt <= untilMs);
  const sawOlderThanWindow = events.some((e) => e.createdAt < sinceMs);
  return { count: inWindow.length, isLowerBound: !sawOlderThanWindow && events.length >= fetchLimit };
}

/**
 * Хвост журнала, обрезанный по тому же окну. Строки сервера начинаются с ISO-
 * метки в квадратных скобках; строка без разбираемой метки (продолжение
 * стектрейса) остаётся — она принадлежит своей записи, а не окну.
 */
export function filterLogLinesToWindow(lines: readonly string[], sinceMs: number, untilMs: number): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const m = /^\[(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)\]/.exec(line);
    if (!m) {
      out.push(line);
      continue;
    }
    const ts = Date.parse(m[1] as string);
    if (!Number.isFinite(ts) || (ts >= sinceMs && ts <= untilMs)) out.push(line);
  }
  return out;
}

/**
 * Подпись исключения: по ней 185 записей складываются в handful причин.
 *
 * Нормализуем то, что меняется от записи к записи (uuid, номера), и берём первую
 * строку: у ошибки PostgreSQL это `column "contract_id" does not exist`, у отказа
 * пула — `Error: 503 {"error":"no_free_accounts",...}`.
 */
export function errorSignature(text: string): string {
  const first = String(text ?? '')
    .split(/\r?\n/)
    .find((l) => l.trim());
  const normalized = (first ?? '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<hex>')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return 'без текста ошибки';
  return normalized.length > 140 ? `${normalized.slice(0, 140)}…` : normalized;
}

function detailsOf(event: { aiDetails?: string | null }): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(event.aiDetails ?? '{}'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Текст ошибки из записи журнала: сперва `metadata.error`, потом сама строка лога. */
function errorTextOf(event: { aiDetails?: string | null; humanMessage?: string | null }): string {
  const details = detailsOf(event);
  const meta = (details.metadata && typeof details.metadata === 'object' ? details.metadata : {}) as Record<string, unknown>;
  const err = String(meta.error ?? '').trim();
  if (err) return err;
  const message = String(details.message ?? '').trim();
  if (message) return message;
  return String(event.humanMessage ?? '').trim();
}

/**
 * Подсистема, из которой пришла ошибка.
 *
 * Метаданные её называют (`component: 'sync'`), а по коду события она видна иначе:
 * `server.sync.*` ⇒ sync. Это «адрес запроса» в том смысле, в каком он доступен:
 * журнал ошибок не хранит URL, но хранит подсистему.
 */
function componentOf(event: { aiDetails?: string | null; eventCode?: string | null }): string {
  const details = detailsOf(event);
  const meta = (details.metadata && typeof details.metadata === 'object' ? details.metadata : {}) as Record<string, unknown>;
  const fromMeta = String(meta.component ?? '').trim();
  if (fromMeta) return fromMeta;
  const code = String(event.eventCode ?? '');
  const match = /^server\.([a-z_]+)\./.exec(code);
  return match?.[1] === 'general' ? '' : (match?.[1] ?? '');
}

/**
 * Текст ошибки и её причина.
 *
 * Drizzle оборачивает ошибку PostgreSQL в `cause` (там `column "…" does not
 * exist`, SQLSTATE и detail) — без причины в отчёте нет ни колонки, ни
 * причины, а верхний текст у всех запросов один и тот же: «Failed query: …».
 */
function errorTextsOf(event: { aiDetails?: string | null; humanMessage?: string | null }): { error: string; cause: string } {
  const details = detailsOf(event);
  const meta = (details.metadata && typeof details.metadata === 'object' ? details.metadata : {}) as Record<string, unknown>;
  return {
    error: String(meta.error ?? '').trim(),
    cause: String(meta.cause ?? '').trim(),
  };
}

/**
 * Серверные ошибки окна, свёрнутые по подписи исключения.
 *
 * Это ответ на вопрос «какая причина доминирует» — без него отчёт умел только
 * сказать «185 ошибок» (промт КАРМАНА #879, рекомендация «сгруппировать по типу
 * исключения»: группировать было нечем, хвост журнала на проде недоступен).
 */
export function groupServerErrorsBySignature(
  events: ReturnType<typeof listCriticalEvents>,
  sinceMs: number,
  untilMs: number,
  maxGroups = 8,
): LogAnalysisErrorGroup[] {
  const bySignature = new Map<string, LogAnalysisErrorGroup>();
  for (const e of events) {
    if (e.createdAt < sinceMs || e.createdAt > untilMs) continue;
    if (e.source !== 'server') continue;
    if (e.severity !== 'error' && e.severity !== 'fatal') continue;
    if (e.eventCode === REPORT_EVENT_CODE) continue;
    const text = errorTextOf(e);
    const signature = errorSignature(text);
    const cur = bySignature.get(signature);
    if (cur) {
      cur.count += 1;
      cur.firstAt = Math.min(cur.firstAt, e.createdAt);
      cur.lastAt = Math.max(cur.lastAt, e.createdAt);
      continue;
    }
    // Таблица и недостающая колонка — разбором, а не догадкой (промт #1095).
    const texts = errorTextsOf(e);
    const query = parseFailingQuery([texts.error, texts.cause, text]);
    bySignature.set(signature, {
      signature,
      count: 1,
      example: text.slice(0, 240),
      component: componentOf(e),
      table: query.table,
      missingColumn: query.missingColumn,
      operation: query.operation,
      firstAt: e.createdAt,
      lastAt: e.createdAt,
    });
  }
  return [...bySignature.values()]
    .sort((a, b) => b.count - a.count || a.signature.localeCompare(b.signature))
    .slice(0, maxGroups);
}

/**
 * Отказы доступа (RBAC), свёрнутые по роли, праву и адресу.
 *
 * Числа «9 отказов» владельцу нечего было с этим делать: какие роли и права —
 * неизвестно (промт КАРМАНА #879). Данные лежат в подробностях записи — берём их.
 */
export function groupAuthzDenials(
  events: ReturnType<typeof listCriticalEvents>,
  sinceMs: number,
  untilMs: number,
  maxGroups = 8,
): LogAnalysisAuthzGroup[] {
  const byKey = new Map<string, LogAnalysisAuthzGroup>();
  for (const e of events) {
    if (e.createdAt < sinceMs || e.createdAt > untilMs) continue;
    if (e.eventCode !== 'server.authz.denied') continue;
    const details = detailsOf(e);
    const role = String(details.role ?? '?').trim() || '?';
    const deniedTypes = Array.isArray(details.deniedTypes) ? details.deniedTypes.map(String) : [];
    const permCode =
      String(details.permCode ?? '').trim() || deniedTypes.join(', ') || String(details.source ?? '?');
    const endpoint = String(details.endpoint ?? '').trim() || 'запись в журнал (ledger)';
    const login = String(details.login ?? '').trim();
    const key = `${role}|${permCode}|${endpoint}`;
    const cur = byKey.get(key);
    if (cur) {
      cur.count += 1;
      if (login && !cur.logins.includes(login)) cur.logins.push(login);
      continue;
    }
    byKey.set(key, { role, permCode, endpoint, count: 1, logins: login ? [login] : [] });
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count).slice(0, maxGroups);
}

/**
 * Что значит каждое событие уровня `info`.
 *
 * Ключевой случай — `auth.multi_machine_login`: один логин на двух машинах это
 * РАЗРЕШЁННОЕ владельцем состояние (решение 03.12.2026), а отчёт называл его
 * «подозрительной параллельной работой» и требовал «развести доступ» (промт
 * КАРМАНА #879).
 */
const INFO_EVENT_NOTES: Record<string, string> = {
  'auth.multi_machine_login':
    'разрешённое владельцем состояние: один логин работает на нескольких машинах. Черновики принадлежат машинам, правки друг друга не затирают. Не инцидент.',
  'server.sync.conflict_resolved':
    'штатный отказ по устареванию (LWW): серверная копия новее, правка клиента отброшена. Теряется правка, а не данные. Не инцидент.',
};

/** События уровня `info` за окно — сведения, а не инциденты. */
export function groupInfoEvents(
  events: ReturnType<typeof listCriticalEvents>,
  sinceMs: number,
  untilMs: number,
  maxGroups = 8,
): LogAnalysisInfoEvent[] {
  const byCode = new Map<string, LogAnalysisInfoEvent>();
  for (const e of events) {
    if (e.createdAt < sinceMs || e.createdAt > untilMs) continue;
    if (e.severity !== 'info') continue;
    const code = String(e.eventCode ?? 'unknown');
    const cur = byCode.get(code);
    if (cur) {
      cur.count += 1;
      continue;
    }
    byCode.set(code, {
      eventCode: code,
      count: 1,
      note: INFO_EVENT_NOTES[code] ?? 'сведения, а не инцидент.',
    });
  }
  return [...byCode.values()].sort((a, b) => b.count - a.count).slice(0, maxGroups);
}

export async function collectLogAnalysisContext(args?: { lookbackHours?: number; timeZone?: string }): Promise<LogAnalysisContext> {
  const timeZone = args?.timeZone || DEFAULT_TIME_ZONE;
  const lookbackHours = Math.max(1, Math.min(72, args?.lookbackHours ?? DEFAULT_LOOKBACK_HOURS));
  const untilMs = nowMs();
  const sinceMs = untilMs - lookbackHours * 60 * 60 * 1000;

  const [allEvents, syncHealth, assistMetrics, recentLogLines, agentRuns] = await Promise.all([
    Promise.resolve(listCriticalEvents({ days: Math.ceil(lookbackHours / 24) + 1, limit: CRITICAL_EVENTS_FETCH_LIMIT })),
    getSyncPipelineHealth().catch(() => null),
    loadAssistMetrics(sinceMs, untilMs),
    loadRecentServerLogLines(),
    loadAgentRuns(sinceMs, untilMs),
  ]);
  // Собственные записи отчёта из разбора убираем: отчёт — не симптом (см. REPORT_EVENT_CODE).
  const criticalEvents = allEvents.filter((e) => e.eventCode !== REPORT_EVENT_CODE);
  const windowed = countCriticalEventsInWindow(criticalEvents, sinceMs, untilMs, CRITICAL_EVENTS_FETCH_LIMIT);
  const skipped = (syncHealth as { skippedRows24h?: { dependency?: number; conflict?: number; byTable?: Record<string, { dependency?: number; conflict?: number }> } } | null)
    ?.skippedRows24h;
  const byTable = Object.entries(skipped?.byTable ?? {})
    .map(([table, v]) => ({
      table,
      conflict: Number(v?.conflict ?? 0),
      dependency: Number(v?.dependency ?? 0),
    }))
    .sort((a, b) => b.conflict - a.conflict || b.dependency - a.dependency);

  return {
    rangeSinceMs: sinceMs,
    rangeUntilMs: untilMs,
    timeZone,
    criticalEventCount: windowed.count,
    criticalEventCountIsLowerBound: windowed.isLowerBound,
    criticalEventsByCode: foldCriticalEventsByCode(criticalEvents, sinceMs, untilMs),
    criticalEventsTop: pickTopCriticalEvents(criticalEvents, sinceMs),
    errorGroups: groupServerErrorsBySignature(criticalEvents, sinceMs, untilMs),
    authzDenials: groupAuthzDenials(criticalEvents, sinceMs, untilMs),
    infoEvents: groupInfoEvents(criticalEvents, sinceMs, untilMs),
    syncPipeline: syncHealth
      ? {
          status: syncHealth.status,
          reasons: syncHealth.reasons,
          ledgerToIndexLag: syncHealth.seq.ledgerToIndexLag,
          indexToProjectionLag: syncHealth.seq.indexToProjectionLag,
          skippedRows24h: {
            dependency: Number(skipped?.dependency ?? 0),
            conflict: Number(skipped?.conflict ?? 0),
            byTable,
          },
        }
      : {
          status: 'unknown',
          reasons: ['sync pipeline health unavailable'],
          ledgerToIndexLag: 0,
          indexToProjectionLag: 0,
          skippedRows24h: { dependency: 0, conflict: 0, byTable: [] },
        },
    assistMetrics,
    agentRuns,
    recentLogLines: filterLogLinesToWindow(recentLogLines, sinceMs, untilMs),
    recentLogLinesAvailable: recentLogLines.length > 0,
  };
}

function buildPrompt(ctx: LogAnalysisContext): { system: string; user: string } {
  const system =
    'Ты SRE-аналитик для production-сервера ERP Матрица РМЗ. Тебе дают сводку логов и метрик ' +
    'за последние часы. Твоя задача — оценить severity (ok / warn / critical), кратко описать ' +
    'находки и предложить действия. Отвечай на русском. Если всё спокойно — severity=ok, summary ' +
    'из 1-2 фраз, findings и suggested_actions могут быть пустыми. Если есть тревога — каждой ' +
    'находке давай what (что произошло), why (почему важно) и recommendation (что сделать). ' +
    'ЧТО СЧИТАТЬ ИНЦИДЕНТОМ. ' +
    '1) criticalEvents.infoEvents — события уровня info: это СВЕДЕНИЯ, а не инциденты. Не поднимай ' +
    'их находкой, если в поле note не сказано иное. ' +
    '2) criticalEvents.errorGroups — серверные ошибки, свёрнутые по подписи исключения. ' +
    'Доминирующая причина — та группа, у которой count больше: называй её своими словами, ' +
    'не выдумывай причину по одному числу событий. ' +
    '2a) В группе есть поле table — это ТАБЛИЦА упавшего запроса, разобранная из текста ошибки: ' +
    'называй именно её, и НЕ угадывай таблицу по словам запроса. ' +
    'Промт КАРМАНА #1095: отчёт назвал «erp_engine_inventory_lines», а запрос был к ' +
    '«erp_reg_stock_movements» — угаданная таблица уводит разбор не туда. ' +
    'Если table пустое, а имя таблицы не названо — так и напиши «таблица не названа в тексте ошибки», ' +
    'и НЕ называй таблицу по-другому. ' +
    '2b) Поле missingColumn — колонка, которой нет на сервере (её назвал PostgreSQL); ' +
    'она и есть вероятная причина падений вида «column … does not exist». ' +
    '3) criticalEvents.authzDenials — отказы доступа: называй роли и права (role, permCode), ' +
    'а не только их количество. ' +
    '4) syncPipeline.skippedRows24h — отказы по устареванию (LWW): теряется правка клиента, ' +
    'а не данные. Масштаб назови по таблицам (byTable), но правило разрешения конфликтов ' +
    'предлагать НЕ меняй — это решение владельца. ' +
    '5) recentLogLines может быть пустым: на проде журнал ведёт systemd, а не файл. Тогда ' +
    'причину сбоев читай по errorGroups, а не по журналу. ' +
    '6) assistMetrics — расход ИНТЕРАКТИВНОГО помощника (чат и аналитика оператора); ' +
    'agentRuns — прогоны этого фонового анализа. Ноль в assistMetrics при ненуле в agentRuns — ' +
    'это «оператор не пользовался помощником», а не «телеметрия сломалась».';
  // Сообщение открывается СТАБИЛЬНОЙ легендой, а окно разбора уехало последним ключом:
  // прежде 33-м символом user-сообщения стояла дата прогона, и общий с прошлым прогоном
  // префикс кончался ровно там (R29). Ключи объекта идут в порядке объявления, поэтому
  // новые изменчивые поля класть только ПОСЛЕ range.
  const user =
    'Сводка состояния сервера. Поля: criticalEvents.count — сколько событий произошло ЗА ОКНО ' +
    '(если countIsLowerBound=true, событий было не меньше этого; точное число неизвестно); ' +
    'criticalEvents.byCode — сколько раз за окно случился каждый код; criticalEvents.top — первые ' +
    'события окна для примера, это НЕ счётчик; criticalEvents.errorGroups — серверные ошибки по ' +
    'подписи причины (count у группы — сколько раз повторилась; component — подсистема, откуда ' +
    'пришла ошибка; table — таблица упавшего запроса, разобранная из текста ошибки; ' +
    'missingColumn — колонка, которой нет на сервере; operation — select/insert/update/delete); ' +
    'criticalEvents.authzDenials — ' +
    'отказы доступа по ролям и правам; criticalEvents.infoEvents — сведения уровня info (не ' +
    'инциденты); syncPipeline — здоровье конвейера синхронизации, skippedRows24h — отказы по ' +
    'устареванию по таблицам; assistMetrics — расход интерактивного ИИ-помощника; agentRuns — ' +
    'прогоны этого анализа; recentLogLines — хвост журнала за то же окно (может быть пустым — ' +
    'тогда причина читается по errorGroups); range — границы окна разбора. Числа бери только из ' +
    'полей count, никогда не выводи их из длины списков: списки обрезаны.\n' +
    JSON.stringify(
      {
        criticalEvents: {
          count: ctx.criticalEventCount,
          countIsLowerBound: ctx.criticalEventCountIsLowerBound,
          byCode: ctx.criticalEventsByCode,
          top: ctx.criticalEventsTop,
          errorGroups: ctx.errorGroups,
          authzDenials: ctx.authzDenials,
          infoEvents: ctx.infoEvents,
        },
        syncPipeline: ctx.syncPipeline,
        assistMetrics: ctx.assistMetrics,
        agentRuns: ctx.agentRuns,
        recentLogLinesAvailable: ctx.recentLogLinesAvailable,
        recentLogLines: ctx.recentLogLines.slice(-MAX_LOG_LINES),
        range: {
          sinceIso: new Date(ctx.rangeSinceMs).toISOString(),
          untilIso: new Date(ctx.rangeUntilMs).toISOString(),
          hours: Math.round((ctx.rangeUntilMs - ctx.rangeSinceMs) / 3600_000),
        },
      },
      null,
      2,
    );
  return { system, user };
}

/**
 * Обрезка по границе слова: обрывок на полуслове читается как поломка отчёта
 * («Рекомендация: Выясни» — так заканчивался текст события 02.12.2026).
 */
function clipAtWord(text: string, max: number): string {
  const t = String(text ?? '').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function formatFinding(finding: LogAnalysisFinding, n: number): string {
  const lines = [`${n}. ${String(finding.what ?? '?').trim() || '?'}`];
  if (finding.why) lines.push(`   Почему важно: ${finding.why}`);
  if (finding.recommendation) lines.push(`   Рекомендация: ${finding.recommendation}`);
  return lines.join('\n');
}

/**
 * Текст события: сводка + находки ЦЕЛИКОМ.
 *
 * Раньше было `slice(0, 2000)` — отчёт обрывался посреди слова, и владелец читал
 * обрывок вместо вывода. Теперь находка, которая не влезла, не вставляется вовсе,
 * а не вставляется наполовину; полный отчёт лежит в подробностях события.
 */
export function buildReportMessage(summary: string, findings: LogAnalysisFinding[]): string {
  const limit = HUMAN_MESSAGE_LIMIT - 120; // запас на хвостовую строку
  const head = clipAtWord(summary, limit);
  const parts: string[] = [head];
  let used = head.length;
  let included = 0;
  const total = Math.min(findings.length, 10);
  for (const finding of findings.slice(0, 10)) {
    const block = formatFinding(finding, included + 1);
    if (used + block.length + 1 > limit) break;
    parts.push(block);
    used += block.length + 1;
    included += 1;
  }
  if (included < total) {
    parts.push(`…и ещё ${total - included} находок — полный отчёт в подробностях события.`);
  }
  return parts.join('\n');
}

function clipDetails(payload: Record<string, unknown>): Record<string, unknown> {
  const json = JSON.stringify(payload);
  if (json.length <= MAX_AI_DETAILS_BYTES) return payload;
  // Отбрасываем самые тяжёлые куски по очереди: сводка и находки остаются целыми.
  const trimmed: Record<string, unknown> = { ...payload };
  for (const key of ['errorGroups', 'authzDenials', 'infoEvents', 'syncPipeline', 'recentLogLines']) {
    delete trimmed[key];
    if (JSON.stringify(trimmed).length <= MAX_AI_DETAILS_BYTES) return trimmed;
  }
  return { ...trimmed, truncated: true, originalBytes: json.length };
}

export async function runLogAnalysisOnce(args?: { lookbackHours?: number; timeZone?: string }): Promise<{
  ok: true;
  report: LogAnalysisReport;
  contextRange: { sinceMs: number; untilMs: number };
  emitted: boolean;
} | { ok: false; error: string }> {
  if (!AI_ENABLED) {
    return { ok: false, error: 'AI отключён администратором (AI_ENABLED=false)' };
  }
  const context = await collectLogAnalysisContext(args);
  const { system, user } = buildPrompt(context);

  let report: LogAnalysisReport | null;
  try {
    report = await callLlmJson<LogAnalysisReport>({
      model: AI_MODEL_ANALYTICS,
      system,
      user,
      scope: 'log-analysis',
      toolName: 'submit_log_analysis_report',
      toolDescription: 'Сформируй структурированный отчёт о состоянии сервера по предоставленным данным.',
      schema: {
        properties: {
          severity: {
            type: 'string',
            enum: ['ok', 'warn', 'critical'],
            description: 'Общая оценка состояния сервера.',
          },
          summary: { type: 'string', description: 'Краткое описание (1-3 фразы) состояния.' },
          findings: {
            type: 'array',
            description: 'Список конкретных находок (если severity != ok).',
            items: {
              type: 'object',
              properties: {
                what: { type: 'string' },
                why: { type: 'string' },
                recommendation: { type: 'string' },
              },
              required: ['what'],
            },
          },
          suggested_actions: {
            type: 'array',
            description: 'Короткие шаги для оператора.',
            items: { type: 'string' },
          },
        },
        required: ['severity', 'summary'],
      },
      // 2048 упиралось в потолок в 3 вечерних прогонах из 10 (сентябрь): раздумья делят бюджет с отчётом.
      options: { timeoutMs: LOG_ANALYSIS_TIMEOUT_MS, temperature: 0, maxTokens: 4096 },
    });
  } catch (err) {
    await recordAgentRun({ ok: false, model: AI_MODEL_ANALYTICS, error: String(err) });
    if (isLlmMisconfigured(err)) {
      return { ok: false, error: 'MATRICA_AI_CLAUDE_API_KEY не задан' };
    }
    return { ok: false, error: String(err) };
  }
  if (!report || typeof report !== 'object') {
    await recordAgentRun({ ok: false, model: AI_MODEL_ANALYTICS, error: 'Модель не вернула отчёт' });
    return { ok: false, error: 'Модель не вернула отчёт' };
  }
  const severity = report.severity === 'critical' || report.severity === 'warn' || report.severity === 'ok' ? report.severity : 'warn';
  const findings = Array.isArray(report.findings) ? report.findings : [];
  const summary = String(report.summary ?? '').trim() || 'Без подробностей.';

  let emitted = false;
  if (severity !== 'ok') {
    const mappedSeverity = severity === 'critical' ? 'fatal' : 'warn';
    const title = severity === 'critical' ? 'Критика в логах сервера (AI-анализ)' : 'Предупреждение в логах (AI-анализ)';
    const humanMessage = buildReportMessage(summary, findings);
    ingestServerCriticalEvent({
      eventCode: REPORT_EVENT_CODE,
      title,
      humanMessage: humanMessage || summary,
      category: 'backend',
      severity: mappedSeverity,
      dedupMessage: `ai_log_analysis|${severity}|${summary.slice(0, 200)}`,
      aiDetails: clipDetails({
        source: 'ai_log_analysis',
        severity,
        summary,
        findings: findings.slice(0, 10),
        suggestedActions: Array.isArray(report.suggested_actions) ? report.suggested_actions.slice(0, 10) : [],
        contextRange: {
          sinceIso: new Date(context.rangeSinceMs).toISOString(),
          untilIso: new Date(context.rangeUntilMs).toISOString(),
        },
        assistMetrics: context.assistMetrics,
        agentRuns: context.agentRuns,
        syncPipeline: context.syncPipeline,
        criticalEventCount: context.criticalEventCount,
        errorGroups: context.errorGroups,
        authzDenials: context.authzDenials,
        infoEvents: context.infoEvents,
      }),
    });
    emitted = true;
  }

  await recordAgentRun({
    ok: true,
    severity,
    findings: findings.length,
    model: AI_MODEL_ANALYTICS,
    emitted,
  });

  return {
    ok: true,
    report: { ...report, severity, summary, findings },
    contextRange: { sinceMs: context.rangeSinceMs, untilMs: context.rangeUntilMs },
    emitted,
  };
}

let schedulerStarted = false;

export function startLogAnalysisAgent(args?: { times?: string[]; timeZone?: string }) {
  if (schedulerStarted) return;
  if (!AI_ENABLED) {
    logInfo('ai log analysis scheduler skipped: AI_ENABLED=false');
    return;
  }
  const enabled = String(process.env.AI_LOG_ANALYSIS_ENABLED ?? 'false').toLowerCase() === 'true';
  if (!enabled) return;
  schedulerStarted = true;
  const timeZone = args?.timeZone || String(process.env.AI_LOG_ANALYSIS_TZ ?? DEFAULT_TIME_ZONE);
  const times = args?.times?.length ? args.times : parseTimes(process.env.AI_LOG_ANALYSIS_TIMES);
  const lookbackHours = Math.max(1, Math.min(72, Number(process.env.AI_LOG_ANALYSIS_LOOKBACK_HOURS ?? DEFAULT_LOOKBACK_HOURS)));
  const lastDoneBySlot = new Map<string, string>();

  const tick = async () => {
    try {
      const parts = getTimeParts(timeZone);
      const dateKey = formatDateKey(parts);
      const timeKey = formatTimeKey(parts);
      if (!times.includes(timeKey)) return;
      if (lastDoneBySlot.get(timeKey) === dateKey) return;
      lastDoneBySlot.set(timeKey, dateKey);
      const result = await runLogAnalysisOnce({ lookbackHours, timeZone });
      if (!result.ok) {
        logError('ai log analysis failed', { error: result.error, timeKey, dateKey });
        return;
      }
      logInfo('ai log analysis done', {
        timeKey,
        dateKey,
        severity: result.report.severity,
        emitted: result.emitted,
        findings: result.report.findings.length,
      });
    } catch (e) {
      logError('ai log analysis tick error', describeError(e));
    }
  };

  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  setTimeout(() => void tick(), 30_000).unref?.();
  logInfo('ai log analysis scheduler started', { times, timeZone, lookbackHours });
}

export function _resetLogAnalysisSchedulerForTests() {
  schedulerStarted = false;
}
