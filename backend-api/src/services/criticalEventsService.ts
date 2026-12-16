import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { isLlmFailoverNotice } from './llmFailoverNotice.js';

type ClientLogLevel = 'info' | 'warn' | 'error' | 'debug';
type ServerLogLevel = 'warn' | 'error';

type CriticalCategory = 'sync' | 'network' | 'database' | 'auth' | 'storage' | 'backend' | 'other';

/**
 * Важность события.
 *
 * `info` — СВЕДЕНИЯ, а не инцидент (03.12.2026: владелец законно работает под
 * одним логином на двух машинах и не должен за это получать «критичную ошибку
 * сервера»; решение владельца: «это не должно быть проблемой, программа
 * должна так уметь»). События уровня `info` лежат в той же ленте, но помечены
 * INFO: факт виден, тревоги нет.
 */
type CriticalSeverity = 'info' | 'warn' | 'error' | 'fatal';

function normalizeSeverity(raw: unknown): CriticalSeverity {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === 'fatal') return 'fatal';
  if (value === 'warn') return 'warn';
  if (value === 'info') return 'info';
  return 'error';
}

export type CriticalEventRecord = {
  id: string;
  createdAt: number;
  source: 'client' | 'server';
  severity: CriticalSeverity;
  category: CriticalCategory;
  eventCode: string;
  title: string;
  humanMessage: string;
  aiDetails: string;
  username: string | null;
  clientId: string | null;
  fingerprint: string;
};

const CRITICAL_EVENTS_FILE = 'critical-events.ndjson';
const RETENTION_DAYS = 3;
const MAX_EVENTS = 10_000;
const DEDUP_WINDOW_MS = 60_000;

let lastPruneAt = 0;
const dedupSeen = new Map<string, number>();

type MatchInfo = {
  code: string;
  title: string;
  category: CriticalCategory;
  severity: CriticalSeverity;
};

const CLIENT_PATTERNS: Array<{ re: RegExp; info: MatchInfo }> = [
  {
    // Снимок диагностики: машина не дождалась ответа (обычно 504 от шлюза).
    //
    // Раньше клиент писал «diagnostics snapshot not sent» — и это было неправдой:
    // сервер сохраняет снимок первым действием маршрута, и при истёкшем таймауте
    // прокси снимок в базе уже лежит; не дошёл только ответ (инцидент 07.12.2026,
    // PC79 — промт КАРМАНА #1441: снимок сохранён в 00:00:21, 504 — в 00:00:51).
    //
    // Свой код нужен, чтобы запись читалась как «сервер не ответил вовремя», а не
    // как безымянное «критичное событие клиента»: по прежней надписи разбор
    // уходил читать несуществующую потерю снимка.
    re: /diagnostics snapshot not acknowledged/i,
    info: {
      code: 'client.diagnostics.snapshot_not_acknowledged',
      title: 'Сервер не ответил вовремя на снимок диагностики',
      category: 'other',
      severity: 'error',
    },
  },
  {
    re: /too many sql variables/i,
    info: {
      code: 'client.sqlite.too_many_sql_variables',
      title: 'Клиент уперся в лимит SQLite параметров',
      category: 'database',
      severity: 'error',
    },
  },
  {
    re: /sync_invalid_row/i,
    info: {
      code: 'client.sync.invalid_row',
      title: 'Клиент получил невалидную строку синхронизации',
      category: 'sync',
      severity: 'error',
    },
  },
  {
    // Клиент сам сказал, что не может отправить строки: зависимости нет и у него.
    // До 09.2026 такое было видно только по чужому симптому — счётчику пропусков
    // на сервере, — а работа оператора при этом стояла молча.
    re: /sync blocked rows/i,
    info: {
      code: 'client.sync.blocked_rows',
      title: 'Клиент не может отправить строки: нет зависимости',
      category: 'sync',
      severity: 'error',
    },
  },
  {
    re: /pull http (502|503|504)/i,
    info: {
      code: 'client.sync.pull_gateway_error',
      title: 'Ошибка gateway при pull синхронизации',
      category: 'network',
      severity: 'error',
    },
  },
  {
    re: /sync failed/i,
    info: {
      code: 'client.sync.failed',
      title: 'Сбой синхронизации на клиенте',
      category: 'sync',
      severity: 'error',
    },
  },
  {
    re: /net::err_[a-z_]+/i,
    info: {
      code: 'client.network.net_err',
      title: 'Сетевая ошибка клиента Chromium',
      category: 'network',
      severity: 'error',
    },
  },
  {
    re: /auth refresh failed/i,
    info: {
      code: 'client.auth.refresh_failed',
      title: 'Не удалось обновить токен авторизации клиента',
      category: 'auth',
      severity: 'error',
    },
  },
  {
    re: /backup (download|run|list).*(failed|error)/i,
    info: {
      code: 'client.backup.failed',
      title: 'Ошибка резервного копирования/доступа к бэкапу',
      category: 'storage',
      severity: 'error',
    },
  },
  {
    // Телеметрия апдейтера: существующий клиент скачал полный installer вместо дельты.
    // Свежие установки телеметрию не шлют → это чистый сигнал «дельта не сработала».
    // (Строки method=delta этому паттерну не соответствуют — садятся только в дневной лог.)
    re: /update-applied method=full/i,
    info: {
      code: 'client.update.full_download',
      title: 'Клиент скачал полный installer (дельта не сработала)',
      category: 'network',
      severity: 'warn',
    },
  },
  {
    // Локальный MiniMax на машине оператора не получил аккаунт: пул пуст,
    // поставщик отказал в суточной клетке или сеть легла. Клиент шлёт такую
    // строку с флагом `critical` — оттуда событие уходит и в корзину промтов.
    re: /local-minimax pool unavailable/i,
    info: {
      code: 'client.minimax.pool_unavailable',
      title: 'Локальный пул MiniMax не дал аккаунт',
      category: 'backend',
      severity: 'error',
    },
  },
  {
    // На выданном аккаунте кончился баланс (код 50110 «insufficient balance»):
    // локальный агент не смог посчитать ответ на этом компьютере.
    re: /local-minimax quota exhausted/i,
    info: {
      code: 'client.minimax.quota_exhausted',
      title: 'На аккаунтах MiniMax кончился баланс',
      category: 'backend',
      severity: 'error',
    },
  },
  {
    // Поставщик (MiniMax) не ответил с этой машины: аккаунт выдан, а сеть или
    // IP-лимит вендора не пускают. Аккаунты тут ни при чём — задача сети.
    re: /local-minimax vendor unavailable/i,
    info: {
      code: 'client.minimax.vendor_unavailable',
      title: 'Поставщик MiniMax не отвечает с машины',
      category: 'backend',
      severity: 'error',
    },
  },
];

// Обрыв связи клиента с сервером: соединение не состоялось или порвалось, сервер ничего не отказывал.
// Сообщение о нём доходит, только когда связь уже вернулась, — «серьёзной ошибкой» оно было шумом
// (11.09.2026: 19 таких тревог за три дня, у одной машины — до четырёх в час). Список — то, что
// реально приходило с парка, плюс ближайшие родственники; HTTP-отказы сервера сюда не входят.
// Планшет (WebView) называет тот же обрыв «TypeError: Failed to fetch»: fetch падает, только когда
// ответа нет вовсе, — на HTTP-ошибку сервера он отвечает статусом, а не исключением.
const TRANSIENT_NETWORK_RE =
  /net::ERR_(?:CONNECTION_(?:TIMED_OUT|RESET|CLOSED|REFUSED|ABORTED|FAILED)|TIMED_OUT|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|ADDRESS_UNREACHABLE|HTTP2_PING_FAILED)\b|\b(?:ETIMEDOUT|ECONNRESET|EAI_AGAIN)\b|TypeError: Failed to fetch/i;

const NETWORK_TRANSIENT: MatchInfo = {
  code: 'client.sync.network_transient',
  title: 'Кратковременный обрыв связи клиента с сервером',
  category: 'network',
  severity: 'warn',
};

// Сигналом обрывы становятся, когда их много у одной машины: тогда одна тревога на машину, не чаще
// раза в шесть часов. Порог выше замеренного максимума (4 в час), который владелец назвал шумом.
const NETWORK_FLAPPING_CODE = 'client.sync.network_flapping';
const NETWORK_FLAPPING_WINDOW_MS = 60 * 60_000;
const NETWORK_FLAPPING_THRESHOLD = 6;
const NETWORK_FLAPPING_COOLDOWN_MS = 6 * 60 * 60_000;

const SERVER_PATTERNS: Array<{ re: RegExp; info: MatchInfo }> = [
  {
    re: /invalid input syntax for type uuid/i,
    info: {
      code: 'server.db.invalid_uuid',
      title: 'Сервер получил невалидный UUID для БД',
      category: 'database',
      severity: 'fatal',
    },
  },
  {
    re: /sync schema guard failed/i,
    info: {
      code: 'server.sync.schema_guard_failed',
      title: 'Сервер не прошел проверку схемы синхронизации',
      category: 'sync',
      severity: 'fatal',
    },
  },
  {
    // Сверка номеров РМЗ — отдельное событие, а не «Критичная ошибка сервера».
    //
    // Промт КАРМАНА #883, п.4: падение сверки должно быть видно как СВОЁ
    // событие, а не тонуть в общей ленте ошибок сервера. По этой же причине
    // ошибка приходит с `component: 'sync'` — иначе категория считалась бы
    // «backend», и сводка по провалам синхронизации не собрала бы её.
    re: /engine rmz numbers reconcile failed/i,
    info: {
      code: 'server.sync.engine_numbers_reconcile_failed',
      title: 'Сверка номеров двигателей РМЗ не прошла',
      category: 'sync',
      severity: 'error',
    },
  },
  {
    re: /sync pipeline bot poll(?:ing)? failed/i,
    info: {
      code: 'server.sync.pipeline_poll_failed',
      title: 'Сбой фонового опроса sync pipeline',
      category: 'sync',
      severity: 'error',
    },
  },
  {
    re: /auth refresh failed/i,
    info: {
      code: 'server.auth.refresh_failed',
      title: 'Сервер не смог обновить авторизацию',
      category: 'auth',
      severity: 'error',
    },
  },
  {
    re: /diagnostics snapshot failed/i,
    info: {
      code: 'server.diagnostics.snapshot_failed',
      title: 'Сбой диагностического snapshot на сервере',
      category: 'backend',
      severity: 'error',
    },
  },
  {
    re: /ai chat learning failed/i,
    info: {
      code: 'server.ai.learning_failed',
      title: 'Сбой фонового AI обучения чата',
      category: 'backend',
      severity: 'error',
    },
  },
];

function logsDir(): string {
  return process.env.MATRICA_LOGS_DIR?.trim() || 'logs';
}

function eventsPath(): string {
  return join(logsDir(), CRITICAL_EVENTS_FILE);
}

function ensureLogsDir() {
  mkdirSync(logsDir(), { recursive: true });
}

function safeText(value: unknown, max = 4_000): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text.length <= max) return text;
  return `${text.slice(0, max)}...`;
}

function normalizeClientId(value: unknown): string | null {
  const v = String(value ?? '').trim();
  return v ? v : null;
}

function makeAiDetails(payload: Record<string, unknown>): string {
  try {
    return safeText(JSON.stringify(payload, null, 2), 16_000);
  } catch {
    return safeText(String(payload), 16_000);
  }
}

function detectByPattern(text: string, list: Array<{ re: RegExp; info: MatchInfo }>): MatchInfo | null {
  for (const item of list) {
    if (item.re.test(text)) return item.info;
  }
  return null;
}

function isOfflineSyncFailure(message: string, metadata?: Record<string, unknown>): boolean {
  const reason = String(metadata?.reason ?? '').trim().toLowerCase();
  if (reason === 'offline') return true;
  if (!/sync failed/i.test(message)) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes('sync failed: offline') ||
    lower.includes('sync failed: error: offline') ||
    lower.includes('\nerror: offline') ||
    lower.trim() === 'offline' ||
    lower.trim() === 'error: offline'
  );
}

function classifySyncPipelinePollError(metadata?: Record<string, unknown>): 'conflict' | 'transient' | 'misconfigured' | 'other' {
  const raw = String(metadata?.error ?? '').trim().toLowerCase();
  if (!raw) return 'other';
  if (
    (raw.includes('telegram http 409') && raw.includes('getupdates')) ||
    raw.includes('terminated by other getupdates request') ||
    (raw.includes('error_code') && raw.includes('409') && raw.includes('getupdates'))
  ) {
    return 'conflict';
  }
  if (
    raw.includes('telegram http 401') ||
    raw.includes('telegram http 403') ||
    raw.includes('unauthorized') ||
    raw.includes('forbidden') ||
    raw.includes('bot was blocked') ||
    raw.includes('bot is blocked') ||
    raw.includes('invalid token') ||
    raw.includes('token is invalid')
  ) {
    return 'misconfigured';
  }
  if (
    raw.includes('fetch failed') ||
    raw.includes('etimedout') ||
    raw.includes('econnreset') ||
    raw.includes('eai_again') ||
    raw.includes('socket hang up') ||
    raw.includes('timeout') ||
    raw.includes('http 429') ||
    raw.includes('http 500') ||
    raw.includes('http 502') ||
    raw.includes('http 503') ||
    raw.includes('http 504')
  ) {
    return 'transient';
  }
  return 'other';
}

/**
 * Плановые события жизненного цикла сервера — не инциденты.
 *
 * Остановка по SIGTERM (выкатка, рестарт) — плановое действие. «drain timed out» означает,
 * что не все запросы успели завершиться за окно остановки, а не поломку: данные не теряются,
 * клиент спросит снова. В ленте владельца такая строка занимает место аварии и обесценивает
 * ленту (промт КАРМАНА #677: она приходила как «критичная ошибка сервера» на каждой выкатке).
 *
 * Проверка стоит ДО флага `critical`: смена формулировки не должна вернуть шум в ленту.
 */
const PLANNED_LIFECYCLE_MESSAGE_RE = /graceful shutdown/i;

/**
 * Строка серверного лога — ожидаемое уведомление, а не инцидент?
 *
 * Два случая, оба — штатная работа сервера, а не поломка:
 *
 * 1. **Плановый останов по SIGTERM** (выкатка, рестарт). «drain timed out» означает,
 *    что не все запросы успели завершиться за окно остановки, а не поломку: данные не
 *    теряются, клиент спросит снова. В ленте владельца такая строка занимает место аварии
 *    и обесценивает ленту (промт КАРМАНА #677: она приходила как «критичная ошибка
 *    сервера» на каждой выкатке).
 *
 * 2. **Отказ ИИ-звена с работающей заменой.** Отказ воркера MiniMax — деградация с
 *    работающей заменой (fail-open на платного страхователя, D-243), а не поломка сервера:
 *    вопрос оператора обслужен. Событие по нему заводит сводный сторож `llmFailoverGuard` —
 *    одно на окно, с числом отказов (промт КАРМАНА #675: 89 одинаковых «критичных ошибок
 *    сервера» за сутки 02.12.2026). Заводить событие на каждый запрос нельзя: владелец
 *    перестаёт читать ленту тревог, а это хуже, чем молчание.
 *
 * Проверка стоит ДО флага `critical` и ДО уровня `error`: `logError` всегда ставит
 * `critical: true`, и проверка «после» не работала бы вовсе — а именно так уведомление и
 * попадало в ленту (промт КАРМАНА #937: событие `server.general.error` от 03.12.2026 — сервер
 * отвечал ещё старой сборкой, где уведомление писалось через `logError`; выкатка #675 на прод —
 * шаг владельца).
 *
 * Узнаём уведомление об отказе звена по метке `llmFailover`, а не по тексту: формулировку
 * можно менять — см. [`llmFailoverNotice.ts`](./llmFailoverNotice.ts).
 *
 * Правило читают ДВА слоя, поэтому оно живёт здесь одной функцией: запись строки в журнал
 * (`shouldKeepServerEvent`) и отправка готовой записи владельцу (`isIncidentEvent`). Иначе
 * слои разойдутся молча: правило «это не инцидент» есть при записи, а при доставке его нет —
 * и строка, написанная сборкой ДО правки, доедет до владельца как авария (промт КАРМАНА #949:
 * «graceful shutdown: drain timed out, exiting» от 03.12.2026 06:50:52 написал уходящий
 * инстанс старой сборки, а в корзину промтов её унёс уже новый).
 */
function isExpectedServerNotice(message: string, meta?: Record<string, unknown>): boolean {
  if (PLANNED_LIFECYCLE_MESSAGE_RE.test(message)) return true;
  return isLlmFailoverNotice(message, meta);
}

/**
 * Готовая запись журнала — это инцидент или нет?
 *
 * Правило «не инцидент» живёт в двух местах, и оба нужны:
 *  - **запись** (`shouldKeepServerEvent`): строка лога не заводится в журнал вовсе;
 *  - **доставка** (`isIncidentEvent`): готовая запись не превращается в задачу владельцу.
 *
 * Второе место нужно потому, что журнал критических событий ОБЩИЙ для обоих инстансов
 * сервера и переживает перезапуск. Строку могла написать сборка ДО правки — а в корзину
 * промтов её унёс уже новый инстанс (промт КАРМАНА #949). Значит, «инцидент ли это» решается
 * ещё раз, по тому, что лежит в самой записи.
 *
 * Исходная строка лога лежит в подробностях записи (`aiDetails`) — там её положили при
 * записи. Записи, заведённые не из строки лога (сводные события сторожей через
 * `ingestServerCriticalEvent`), исходной строки не имеют — они инциденты по построению.
 */
export function isIncidentEvent(event: { source?: string | null; aiDetails?: string | null }): boolean {
  // Правило — про строки СЕРВЕРНОГО лога: клиентские записи живут по своим правилам.
  if (event.source !== 'server') return true;
  const notice = serverNoticeFromDetails(event.aiDetails ?? '');
  if (!notice) return true;
  return !isExpectedServerNotice(notice.message, notice.metadata);
}

/** Исходная строка серверного лога из подробностей записи (если запись сделана из строки лога). */
function serverNoticeFromDetails(aiDetails: string): { message: string; metadata?: Record<string, unknown> } | null {
  try {
    const parsed = JSON.parse(aiDetails) as { message?: unknown; metadata?: unknown };
    if (typeof parsed.message !== 'string' || !parsed.message.trim()) return null;
    const metadata =
      parsed.metadata && typeof parsed.metadata === 'object' && !Array.isArray(parsed.metadata)
        ? (parsed.metadata as Record<string, unknown>)
        : undefined;
    return { message: parsed.message, ...(metadata ? { metadata } : {}) };
  } catch {
    return null;
  }
}

/**
 * Строка серверного лога попадает в журнал как событие?
 *
 * Проверка «это не инцидент» — ДО флага `critical` и ДО уровня `error` (см.
 * `isExpectedServerNotice`): `logError` всегда ставит `critical: true`, и проверка
 * «после» не работала бы вовсе.
 */

/**
 * Штатный отказ по устареванию (LWW) — сведения, а не «критичная ошибка сервера».
 *
 * Инцидент 03.12.2026: две машины под одним логином правят одни и те же строки
 * (`erp_contract_payment_slots`, 15 отказов), сервер отдаёт одну копию по LWW и
 * пишет в журнал `sync conflict rows skipped` уровнем warn. Лог уровня warn
 * попадает в ленту событий — владелец читал это как «критичную ошибку сервера»
 * (03.12.2026, 07:56).
 *
 * Отказ — рабочее поведение, а не поломка: серверная копия новее, клиент по
 * названной причине `lww_rejected` снимает `pending` и берёт серверную копию
 * pull'ом; след в журнале и счётчик отказов (`sync_skipped_rows`) на месте.
 * Поэтому в ленте это — INFO: тот же факт виден, но тревоги нет.
 *
 * Это НЕ «ожидаемое уведомление» в смысле `isExpectedServerNotice`: строка
 * попадает в журнал (факт нужен), просто с важностью INFO — доставки в корзину
 * промтов она не тянет (нотификатор шлёт fatal и error, не info).
 *
 * НЕ входит сюда `engine card rows stale skipped` — там отказ означает
 * ПОТЕРЮ заполненной карточки (20.10.2026), и такой остаётся тревогой.
 */
const ROUTINE_SYNC_CONFLICT_RE =
  /sync conflict rows skipped|sync stale rows rejected \(LWW guard\)|sync rows rejected by LWW guard in upsert|sync stale pair rows skipped \(LWW guard\)/i;

function routineSyncConflictInfo(text: string): MatchInfo | null {
  if (!ROUTINE_SYNC_CONFLICT_RE.test(text)) return null;
  return {
    code: 'server.sync.conflict_resolved',
    title: 'Конфликт синхронизации: серверная копия новее',
    category: 'sync',
    severity: 'info',
  };
}

function shouldKeepServerEvent(level: ServerLogLevel, message: string, meta?: Record<string, unknown>, critical?: boolean): boolean {
  if (isExpectedServerNotice(message, meta)) return false;
  if (critical) return true;
  if (level === 'error') return true;
  const component = String(meta?.component ?? '').toLowerCase();
  if (component === 'sync') return true;
  return /sync|database|gateway|timeout|connection reset|502|503|504/i.test(message);
}

function eventFingerprint(source: 'client' | 'server', username: string | null, clientId: string | null, code: string, message: string): string {
  const raw = `${source}|${username ?? ''}|${clientId ?? ''}|${code}|${message}`;
  return createHash('sha256').update(raw).digest('hex');
}

function shouldSkipDedup(fingerprint: string, now: number): boolean {
  pruneDedupSeen(now);
  const prev = dedupSeen.get(fingerprint) ?? 0;
  dedupSeen.set(fingerprint, now);
  return prev > 0 && now - prev < DEDUP_WINDOW_MS;
}

/**
 * Отпечатки дедупликации живут в памяти процесса, а окно дедупликации — минута.
 * Без уборки карта растёт бесконечно: каждый новый отпечаток — новая запись
 * навсегда (и тем быстрее, чем больше разных «машин» пишет в ленту). Записи
 * старше окна на решение не влияют (сравнение по времени), поэтому их убираем.
 */
const DEDUP_MAX_ENTRIES = 5_000;

function pruneDedupSeen(now: number): void {
  if (dedupSeen.size <= DEDUP_MAX_ENTRIES) return;
  for (const [key, at] of dedupSeen) {
    if (now - at >= DEDUP_WINDOW_MS) dedupSeen.delete(key);
    if (dedupSeen.size <= DEDUP_MAX_ENTRIES) break;
  }
}

function parseLine(line: string): CriticalEventRecord | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as CriticalEventRecord;
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.id || !parsed.createdAt || !parsed.eventCode) return null;
    return parsed;
  } catch {
    return null;
  }
}

function readEvents(): CriticalEventRecord[] {
  const path = eventsPath();
  if (!existsSync(path)) return [];
  try {
    const raw = readFileSync(path, 'utf-8');
    if (!raw.trim()) return [];
    const rows = raw
      .split('\n')
      .map((line) => parseLine(line))
      .filter((item): item is CriticalEventRecord => Boolean(item));
    return rows;
  } catch {
    return [];
  }
}

function writeEvents(rows: CriticalEventRecord[]) {
  ensureLogsDir();
  const path = eventsPath();
  const body = rows.map((row) => JSON.stringify(row)).join('\n');
  writeFileSync(path, body ? `${body}\n` : '', 'utf-8');
}

function maybePrune(now: number) {
  if (now - lastPruneAt < 60_000) return;
  lastPruneAt = now;
  const cutoff = now - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const rows = readEvents()
    .filter((row) => Number(row.createdAt) >= cutoff)
    .sort((a, b) => Number(a.createdAt) - Number(b.createdAt));
  const trimmed = rows.length > MAX_EVENTS ? rows.slice(rows.length - MAX_EVENTS) : rows;
  writeEvents(trimmed);
}

function appendEvent(event: CriticalEventRecord) {
  const now = Date.now();
  if (shouldSkipDedup(event.fingerprint, now)) return;
  if (isTestRunWithoutExplicitLogsDir()) return;
  ensureLogsDir();
  appendFileSync(eventsPath(), `${JSON.stringify(event)}\n`, 'utf-8');
  maybePrune(now);
}

/**
 * Тесты не пишут в БОЕВОЙ журнал.
 *
 * Промт КАРМАНА #883: владелец смотрел журнал на машине разработчика и увидел
 * 247 записей о провалах синхронизации — из них значительная часть была шумом
 * тестов: тест гоняет сверку номеров на моке без `leftJoin`, падение ловится,
 * пишется в `logs/critical-events.ndjson` — и разработчик (и владелец) читал
 * тестовые ошибки как провалы боевого парка. Число 247 было неправдой.
 *
 * Поэтому журнал пишется ТОЛЬКО когда путь к логам задан явно
 * (`MATRICA_LOGS_DIR`) — так делают тесты, которым журнал нужен как предмет
 * проверки (`criticalEventsService.test.ts` и др.). Без явного пути (боевой
 * запуск, локальный сервер разработчика) пишем как раньше.
 *
 * Отличать надо по env, а не по `process.argv`: тестовый раннер запускает
 * тесты через vite-node, и argv не содержит признака «это тест».
 */
function isTestRunWithoutExplicitLogsDir(): boolean {
  if (process.env.MATRICA_LOGS_DIR?.trim()) return false;
  return Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
}

/**
 * Одна тревога на машину, которая теряет связь часто. Считаем по файлу событий, а не в памяти: клиентские
 * логи принимают оба экземпляра сервера, и счёт в памяти одного из них видел бы половину обрывов.
 */
function raiseIfNetworkFlapping(args: { username: string; clientId: string | null; at: number }) {
  const rows = readEvents().filter((row) => (args.clientId ? row.clientId === args.clientId : row.username === args.username));
  const now = Date.now();
  if (rows.some((row) => row.eventCode === NETWORK_FLAPPING_CODE && now - Number(row.createdAt) < NETWORK_FLAPPING_COOLDOWN_MS)) return;
  const drops = rows.filter((row) => {
    const age = args.at - Number(row.createdAt);
    return row.eventCode === NETWORK_TRANSIENT.code && age >= 0 && age < NETWORK_FLAPPING_WINDOW_MS;
  }).length;
  if (drops < NETWORK_FLAPPING_THRESHOLD) return;

  const title = 'Клиент часто теряет связь с сервером';
  appendEvent({
    id: randomUUID(),
    createdAt: now,
    source: 'client',
    severity: 'error',
    category: 'network',
    eventCode: NETWORK_FLAPPING_CODE,
    title,
    humanMessage: `${title}: ${drops} обрывов за час. Разовые обрывы в Telegram не приходят — это сводка по машине.`,
    aiDetails: makeAiDetails({ source: 'client', username: args.username, clientId: args.clientId, drops, windowMs: NETWORK_FLAPPING_WINDOW_MS }),
    username: args.username ? String(args.username) : null,
    clientId: args.clientId,
    fingerprint: eventFingerprint('client', args.username, args.clientId, NETWORK_FLAPPING_CODE, String(now)),
  });
}

export function ingestClientLogForCriticalEvent(args: {
  username: string;
  level: ClientLogLevel;
  message: string;
  metadata?: Record<string, unknown>;
  timestamp?: number;
}) {
  const text = safeText(args.message, 8_000);
  if (!text) return;
  if (isOfflineSyncFailure(text, args.metadata)) return;
  const detected = detectByPattern(text, CLIENT_PATTERNS);
  const isCritical = args.metadata?.critical === true;
  if (!detected && !isCritical) return;

  const transient =
    (detected?.code === 'client.sync.failed' || detected?.code === 'client.network.net_err') && TRANSIENT_NETWORK_RE.test(text);
  const info: MatchInfo =
    (transient ? NETWORK_TRANSIENT : detected) ??
    ({
      code: 'client.critical.flagged',
      title: 'Клиент отправил событие с критичным флагом',
      category: 'other',
      severity: args.level === 'warn' ? 'warn' : 'error',
    } as const);
  const createdAt = Number(args.timestamp ?? Date.now());
  const at = Number.isFinite(createdAt) ? createdAt : Date.now();
  const clientId = normalizeClientId(args.metadata?.clientId);
  const humanMessage = safeText(`${info.title}: ${text}`, 2_000);
  const aiDetails = makeAiDetails({
    source: 'client',
    level: args.level,
    username: args.username,
    clientId,
    message: args.message,
    metadata: args.metadata ?? {},
    timestamp: createdAt,
  });

  appendEvent({
    id: randomUUID(),
    createdAt: at,
    source: 'client',
    severity: info.severity,
    category: info.category,
    eventCode: info.code,
    title: info.title,
    humanMessage,
    aiDetails,
    username: args.username ? String(args.username) : null,
    clientId,
    // Клиент копит логи, пока нет связи, и присылает пачкой: одинаковый текст обрыва с разным временем —
    // разные обрывы. Склей их окно дублей — сводке было бы нечего считать.
    fingerprint: eventFingerprint('client', args.username, clientId, info.code, transient ? `${at}|${text}` : text),
  });
  if (transient) raiseIfNetworkFlapping({ username: args.username, clientId, at });
}

export function ingestServerLogForCriticalEvent(args: {
  level: ServerLogLevel;
  message: string;
  metadata?: Record<string, unknown>;
  critical?: boolean;
}) {
  const text = safeText(args.message, 8_000);
  if (!text) return;
  if (!shouldKeepServerEvent(args.level, text, args.metadata, args.critical)) return;

  const detected = detectByPattern(text, SERVER_PATTERNS);
  const routine = routineSyncConflictInfo(text);
  const component = String(args.metadata?.component ?? '').trim().toLowerCase();
  let info: MatchInfo =
    routine ??
    detected ??
    ({
      code: `server.${component || 'general'}.error`,
      title: component ? `Критичная ошибка сервера (${component})` : 'Критичная ошибка сервера',
      category: component === 'sync' ? 'sync' : 'backend',
      severity: args.level === 'warn' ? 'warn' : 'error',
    } as const);

  if (detected?.code === 'server.sync.pipeline_poll_failed') {
    const pollErrorKind = classifySyncPipelinePollError(args.metadata);
    if (pollErrorKind === 'conflict') {
      info = {
        code: 'server.sync.pipeline_poll_conflict',
        title: 'Конфликт опроса Telegram-бота sync pipeline',
        category: 'network',
        // error, а не warn: 409 означает второго потребителя (или нахлёст при
        // рестарте) — владельцу это надо видеть; нотификатор шлёт error/network
        // по умолчанию, warn — никогда. Шум режется антифлудом (3 на код за 10 мин).
        severity: 'error',
      };
    } else if (pollErrorKind === 'misconfigured') {
      info = {
        code: 'server.sync.pipeline_poll_misconfigured',
        title: 'Проблема конфигурации Telegram-бота sync pipeline',
        category: 'auth',
        severity: 'warn',
      };
    } else if (pollErrorKind === 'transient') {
      info = {
        code: 'server.sync.pipeline_poll_transient',
        title: 'Временный сбой опроса Telegram-бота sync pipeline',
        category: 'network',
        severity: 'warn',
      };
    } else {
      // Polling bot updates is auxiliary and should not produce "serious error" alerts.
      info = {
        code: 'server.sync.pipeline_poll_failed',
        title: 'Сбой фонового опроса Telegram-бота sync pipeline',
        category: 'network',
        severity: 'warn',
      };
    }
  }

  const humanMessage = safeText(`${info.title}: ${text}`, 2_000);
  const aiDetails = makeAiDetails({
    source: 'server',
    level: args.level,
    message: args.message,
    metadata: args.metadata ?? {},
    timestamp: Date.now(),
  });

  appendEvent({
    id: randomUUID(),
    createdAt: Date.now(),
    source: 'server',
    severity: info.severity,
    category: info.category,
    eventCode: info.code,
    title: info.title,
    humanMessage,
    aiDetails,
    username: null,
    clientId: normalizeClientId(args.metadata?.clientId),
    fingerprint: eventFingerprint('server', null, normalizeClientId(args.metadata?.clientId), info.code, text),
  });
}

export function ingestServerCriticalEvent(args: {
  eventCode: string;
  title: string;
  humanMessage: string;
  category?: CriticalCategory;
  severity?: CriticalSeverity;
  aiDetails?: string | Record<string, unknown>;
  clientId?: string | null;
  dedupMessage?: string;
}) {
  const eventCode = safeText(args.eventCode, 200);
  const title = safeText(args.title, 300);
  const humanMessage = safeText(args.humanMessage, 2_000);
  if (!eventCode || !title || !humanMessage) return;
  const categoryRaw = String(args.category ?? 'other').trim().toLowerCase();
  const severityRaw = String(args.severity ?? 'error').trim().toLowerCase();
  const category: CriticalCategory =
    categoryRaw === 'sync' ||
    categoryRaw === 'network' ||
    categoryRaw === 'database' ||
    categoryRaw === 'auth' ||
    categoryRaw === 'storage' ||
    categoryRaw === 'backend'
      ? categoryRaw
      : 'other';
  const severity: CriticalSeverity = normalizeSeverity(severityRaw);
  const clientId = normalizeClientId(args.clientId);
  const aiDetails =
    typeof args.aiDetails === 'string'
      ? safeText(args.aiDetails, 16_000)
      : makeAiDetails({
          source: 'server',
          eventCode,
          title,
          humanMessage,
          ...(args.aiDetails && typeof args.aiDetails === 'object' ? args.aiDetails : {}),
          timestamp: Date.now(),
        });
  const fingerprintMessage = safeText(args.dedupMessage ?? humanMessage, 4_000);
  appendEvent({
    id: randomUUID(),
    createdAt: Date.now(),
    source: 'server',
    severity,
    category,
    eventCode,
    title,
    humanMessage,
    aiDetails,
    username: null,
    clientId,
    fingerprint: eventFingerprint('server', null, clientId, eventCode, fingerprintMessage || humanMessage),
  });
}

/**
 * Клиентское событие — отсюда оно попадает и в раздел «Критические события», и в
 * рассылку (Telegram/МАКС). Отдельный вход, а не через логи клиента: сообщение о
 * застрявшей очереди — это НЕ лог-строка, а факт «оператор нажал кнопку», и в
 * журнале событий оно должно лежать отдельной записью с машиной и человеком.
 */
export function ingestClientCriticalEvent(args: {
  eventCode: string;
  title: string;
  humanMessage: string;
  category?: CriticalCategory;
  severity?: CriticalSeverity;
  aiDetails?: string | Record<string, unknown>;
  clientId?: string | null;
  username?: string | null;
  /** Отпечаток для склейки повторов; по умолчанию — текст события. */
  dedupMessage?: string;
}) {
  const eventCode = safeText(args.eventCode, 200);
  const title = safeText(args.title, 300);
  const humanMessage = safeText(args.humanMessage, 2_000);
  if (!eventCode || !title || !humanMessage) return;
  const categoryRaw = String(args.category ?? 'other').trim().toLowerCase();
  const severityRaw = String(args.severity ?? 'error').trim().toLowerCase();
  const category: CriticalCategory =
    categoryRaw === 'sync' ||
    categoryRaw === 'network' ||
    categoryRaw === 'database' ||
    categoryRaw === 'auth' ||
    categoryRaw === 'storage' ||
    categoryRaw === 'backend'
      ? categoryRaw
      : 'other';
  const severity: CriticalSeverity = normalizeSeverity(severityRaw);
  const clientId = normalizeClientId(args.clientId);
  const username = args.username == null ? null : safeText(args.username, 120) || null;
  const aiDetails =
    typeof args.aiDetails === 'string'
      ? safeText(args.aiDetails, 16_000)
      : makeAiDetails({
          source: 'client',
          username,
          clientId,
          eventCode,
          title,
          humanMessage,
          ...(args.aiDetails && typeof args.aiDetails === 'object' ? args.aiDetails : {}),
          timestamp: Date.now(),
        });
  const fingerprintMessage = safeText(args.dedupMessage ?? humanMessage, 4_000);
  appendEvent({
    id: randomUUID(),
    createdAt: Date.now(),
    source: 'client',
    severity,
    category,
    eventCode,
    title,
    humanMessage,
    aiDetails,
    username,
    clientId,
    fingerprint: eventFingerprint('client', username, clientId, eventCode, fingerprintMessage || humanMessage),
  });
}

export function listCriticalEvents(args?: { days?: number; limit?: number }): CriticalEventRecord[] {
  // Ensure retention is enforced even on read-only periods (no new events appended).
  maybePrune(Date.now());
  const days = Math.max(1, Math.min(30, Number(args?.days ?? RETENTION_DAYS)));
  const limit = Math.max(1, Math.min(1_000, Number(args?.limit ?? 300)));
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const rows = readEvents()
    .filter((row) => Number(row.createdAt) >= cutoff)
    .sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  return rows.slice(0, limit);
}

export function deleteCriticalEventById(eventId: string): { deleted: boolean } {
  const id = String(eventId ?? '').trim();
  if (!id) return { deleted: false };
  const rows = readEvents();
  if (rows.length === 0) return { deleted: false };
  const next = rows.filter((row) => String(row.id) !== id);
  if (next.length === rows.length) return { deleted: false };
  writeEvents(next);
  return { deleted: true };
}

export function deleteAllCriticalEvents(): { deleted: number } {
  const rows = readEvents();
  const deleted = rows.length;
  if (deleted > 0) writeEvents([]);
  return { deleted };
}

