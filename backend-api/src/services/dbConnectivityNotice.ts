/**
 * Обрыв связи с PostgreSQL: признак, классификатор и счётчик отказов.
 *
 * Живёт отдельным файлом без единого импорта — его читают три слоя:
 *  - логгер (`utils/logger.ts`) — узнаёт обрыв в строке лога и уводит её из
 *    ленты тревог в счётчик;
 *  - сторож (`services/dbConnectivityGuard.ts`) — поднимает одно сводное событие;
 *  - писатели — кладут в метаданные причину через `describeError`.
 *
 * Отдельный файл — не украшение: логгер лежит выше по графу импортов, чем
 * сторож, и если бы классификатор жил в стороже, кольцо импортов
 * `logger → guard → logger` ломало бы инициализацию модулей. Поэтому здесь
 * нет ни одного импорта: всё, что нужно снаружи, приходит аргументом.
 *
 * Инцидент 03.12.2026 (промт КАРМАНА #915): PostgreSQL на секунду перестала
 * отвечать, и под обрыв попали ДВА фоновых воркера сразу — «ai chat direct
 * worker tick failed» и «users mirror publish failed». Оба стали «критичными
 * ошибками сервера» и ушли в корзину промтов как две разные задачи.
 */

export const DB_CONNECTIVITY_MARKER_KEY = 'dbConnectivity';

export type DbConnectivityKind =
  | 'connect_timeout'
  | 'pool_timeout'
  | 'connection_refused'
  | 'connection_reset'
  | 'server_restarting'
  | 'too_many_connections'
  | 'connection_lost';

const KIND_EXPLAIN: Record<DbConnectivityKind, string> = {
  connect_timeout: 'не успели открыть соединение с PostgreSQL за отведённое время',
  pool_timeout: 'пул соединений исчерпан: свободного соединения не дождались',
  connection_refused: 'PostgreSQL отказал в соединении',
  connection_reset: 'соединение с PostgreSQL оборвано',
  server_restarting: 'PostgreSQL перезапускается или восстанавливается',
  too_many_connections: 'PostgreSQL отказал: предел соединений исчерпан',
  connection_lost: 'соединение с PostgreSQL потеряно',
};

/**
 * Тексты, по которым отказ опознаётся как обрыв связи с БД.
 *
 * Тексты взяты из pg-pool и pg: пул рвёт соединение сам по таймауту
 * («Connection terminated due to connection timeout» — это pg-pool, а не PG),
 * а PG про свои состояния пишет своими словами.
 */
const SIGNATURES: Array<{ re: RegExp; kind: DbConnectivityKind }> = [
  { re: /Connection terminated due to connection timeout/i, kind: 'connect_timeout' },
  { re: /timeout exceeded when trying to connect/i, kind: 'pool_timeout' },
  { re: /ECONNREFUSED/i, kind: 'connection_refused' },
  { re: /ECONNRESET|connection reset by peer|server closed the connection unexpectedly/i, kind: 'connection_reset' },
  {
    re: /the database system is (starting up|in recovery mode)|terminating connection due to administrator command/i,
    kind: 'server_restarting',
  },
  { re: /too many clients already/i, kind: 'too_many_connections' },
  { re: /connection terminated unexpectedly/i, kind: 'connection_lost' },
];

/** SQLSTATE, по которым запрос означает «связи нет», а не «запрос неверен». */
const SQLSTATE_KINDS: Record<string, DbConnectivityKind> = {
  '08000': 'connection_lost',
  '08001': 'connection_refused',
  '08003': 'connection_lost',
  '08004': 'connection_refused',
  '08006': 'connection_lost',
  '08007': 'connection_lost',
  '53300': 'too_many_connections',
  '57P01': 'server_restarting',
  '57P02': 'server_restarting',
  '57P03': 'connection_lost',
};

export type DbConnectivityFailure = {
  kind: DbConnectivityKind;
  /** Человеческое объяснение причины. */
  explain: string;
  /** Что именно сказал драйвер — для разбора. */
  detail: string;
};

function failure(kind: DbConnectivityKind, detail: string): DbConnectivityFailure {
  return { kind, explain: KIND_EXPLAIN[kind], detail };
}

/**
 * Вся цепочка `cause` (drizzle → pg-pool → pg → сокет): причина обрыва лежит
 * не в верхнем сообщении, а в самом низу. Сюда же попадает код SQLSTATE.
 */
function errorChain(error: unknown): Array<{ message: string; code: string }> {
  const out: Array<{ message: string; code: string }> = [];
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current != null; depth += 1) {
    const e = current as { message?: unknown; code?: unknown; cause?: unknown };
    const message = typeof e.message === 'string' ? e.message : '';
    const code = typeof e.code === 'string' ? e.code : '';
    if (message || code) out.push({ message, code });
    current = e.cause;
  }
  return out;
}

function classifyChain(chain: Array<{ message: string; code: string }>): DbConnectivityFailure | null {
  if (chain.length === 0) return null;

  for (const link of chain) {
    const kind = SQLSTATE_KINDS[link.code];
    if (kind) return failure(kind, link.message || link.code);
  }

  for (const link of chain) {
    for (const signature of SIGNATURES) {
      if (signature.re.test(link.message)) return failure(signature.kind, link.message);
    }
  }

  return null;
}

/**
 * Опризнать обрыв связи с PostgreSQL.
 *
 * Ошибка ЗАПРОСА (нет такой колонки, невалидный UUID, нарушение уникальности)
 * обрывом НЕ считается: это дефект кода, и он должен остаться видимым.
 */
export function classifyDbConnectivityFailure(error: unknown): DbConnectivityFailure | null {
  return classifyChain(errorChain(error));
}

/**
 * Опризнать обрыв по метаданным строки лога.
 *
 * Метаданные — уже разобранная строка (`describeError`): верхний текст ошибки
 * и её причина (`cause`), плюс код SQLSTATE, если драйвер его отдал. Признак
 * обрыва ищется в cause, а не в верхнем тексте: у запроса к базе верхний текст
 * всегда «Failed query: …» — по нему отказ от запроса от обрыва связи не
 * отличить.
 */
export function classifyDbConnectivityMeta(meta?: Record<string, unknown>): DbConnectivityFailure | null {
  if (!meta) return null;
  const code = typeof meta.code === 'string' ? meta.code : '';
  const kind = SQLSTATE_KINDS[code];
  if (kind) {
    const detail = typeof meta.cause === 'string' && meta.cause.trim() ? meta.cause : code;
    return failure(kind, detail);
  }
  const cause = typeof meta.cause === 'string' ? meta.cause : '';
  if (!cause) return null;
  for (const signature of SIGNATURES) {
    if (signature.re.test(cause)) return failure(signature.kind, cause);
  }
  return null;
}

/** Строка лога помечена как обрыв связи с БД? */
export function isDbConnectivityNotice(meta?: Record<string, unknown>): boolean {
  const marker = String(meta?.[DB_CONNECTIVITY_MARKER_KEY] ?? '').trim();
  return marker.length > 0;
}

export type PendingDbConnectivityFailure = {
  /** Что звали: сообщение упавшей операции. */
  scope: string;
  kind: DbConnectivityKind;
  detail: string;
  count: number;
};

let pending: PendingDbConnectivityFailure[] = [];

/** Записать отказ фоновой операции. */
export function noteDbConnectivityFailure(scope: string, failureInfo: DbConnectivityFailure): void {
  const existing = pending.find((item) => item.scope === scope && item.kind === failureInfo.kind);
  if (existing) {
    existing.count += 1;
    return;
  }
  pending.push({ scope, kind: failureInfo.kind, detail: failureInfo.detail, count: 1 });
}

/** Отказы, накопленные с прошлого прохода сторожа. */
export function listPendingDbConnectivityFailures(): PendingDbConnectivityFailure[] {
  return [...pending].sort((a, b) => b.count - a.count);
}

/** Сбросить накопленное (тесты и проход сторожа). */
export function resetDbConnectivityFailures(): void {
  pending = [];
}
