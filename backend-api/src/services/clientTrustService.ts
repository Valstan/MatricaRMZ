/**
 * Доверие неаутентифицированному каналу клиента: «это запрос пришёл с той машины,
 * о которой он заявляет?» (промт КАРМАНА #441; находки F-A03 и F-A05 аудита 2026-11-29).
 *
 * ЗАЧЕМ. `GET /client/settings` и `POST /client/watchdog/report` работают БЕЗ
 * аутентификации намеренно: клиенту нужны настройки ДО логина оператора, сторож —
 * отдельная программа (Go), у которой нет сессионного токена. Значит «просто повесить
 * requirePerm» — это снятие функции: клиент останется без настроек, владелец — без
 * правды о своих машинах. Задача — ЗАЩИТИТЬ, НЕ ЗАКРЫВАЯ: оставить путь открытым
 * для своего и перестать верить чужому вводу.
 *
 * ЧЕГО НЕЛЬЗЯ СДЕЛАТЬ СЕРВЕРНОЙ СТОРОНОЙ. Криптографическое доказательство «эта
 * машина» без правок клиента невозможно: клиент шлёт только `clientId` (случайный
 * UUID с префиксом имени хоста), версию, имя хоста, платформу и архитектуру — и
 * ничего, что сервер мог бы проверить «подписью». Любой токен установки, подпись
 * тела или «секрет комнаты» потребовали бы правки клиента (или протокола синка) —
 * это отдельная работа с владельцем. Единственный серверный признак, который
 * отличает «свою машину» от «чужого ввода», — СЕТЕВОЙ АДРЕС запроса плюс
 * ДЕЙСТВУЮЩИЙ ТОКЕН доступа.
 *
 * МЕХАНИЗМ (одна, серверная, без правок клиента):
 *   - адрес машины закрепляется за строкой парка при первом доверенном heartbeat;
 *   - heartbeat с того же адреса — доверенный: метаданные пишутся как факт;
 *   - heartbeat с чужого адреса — НЕдоверенный: строка парка не трогается (ни
 *     версии, ни имени хоста, ни времени активности), владельцу кладётся помеченное
 *     событие, а клиенту — обычный ответ 200 с настройками (функция не снимается);
 *   - heartbeat с действующим токеном доступа и тем же именем хоста — доверенный
 *     и ЗАКРЕПЛЯЕТ новый адрес:
 *     это путь возврата для машины, у которой сменился адрес (сменился IP цеха);
 *   - отчёт сторожа принимается только от известной машины; произвольный текст
 *     постороннего в ленту «Критические события» не попадает.
 *
 * ЧТО ЭТО ЛОМАЕТ (честно, см. отчёт нитки):
 *   - машина, у которой сменился адрес И на которой никто не залогинился, не сможет
 *     обновить метаданные парка, пока не вернётся на прежний адрес или на ней не
 *     войдёт оператор (тогда придёт heartbeat с токеном и адрес перезакрепится);
 *   - атакующий ВНУТРИ сети цеха (тот же адрес, что и у машин парка) не отсекается:
 *     адрес у парка один на всех за офисным NAT;
 *   - счётчики потолков живут в памяти процесса: обнуляются при рестарте и не
 *     общие между двумя процессами бэкенда на проде (nginx `least_conn` → 3001 и
 *     3002), то есть эффективный потолок парка вдвое выше заданного. Общий
 *     счётчик требует миграции — это за владельцем.
 */
import { logWarn } from '../utils/logger.js';

/** Признаки машины, которые меняются только при переустановке/переименовании. */
export type MachineIdentity = {
  hostname: string | null;
  platform: string | null;
  arch: string | null;
};

/** Что сервер знает о машине из строки парка. */
export type StoredMachine = MachineIdentity & {
  clientId: string;
  lastIp: string | null;
  lastSeenAt: number | null;
};

export type HeartbeatTrustReason =
  /** Машина пришла впервые: адрес закрепляется за ней (доверие по первому контакту). */
  | 'new_machine'
  /** Строка парка есть, но адрес в ней ещё не закреплён — закрепляем сейчас. */
  | 'no_pinned_origin'
  /** Запрос пришёл с того же адреса, что и последний доверенный heartbeat машины. */
  | 'same_origin'
  /** Действующий токен доступа + то же имя хоста: адрес перезакрепляется. */
  | 'token_same_identity'
  /** Адрес чужой — метаданные машины не обновляются. */
  | 'origin_mismatch';

export type ClientTrustVerdict = {
  trusted: boolean;
  reason: HeartbeatTrustReason;
  origin: string | null;
};

export type WatchdogTrustVerdict = {
  /** `trusted` — запрос пришёл с адреса самой машины (или с токеном). */
  /** `untrusted` — машина известна, но адрес чужой. */
  /** `unknown_machine` — машина серверу ещё неизвестна. */
  verdict: 'trusted' | 'untrusted' | 'unknown_machine';
  origin: string | null;
};

/**
 * Нормализованный сетевой адрес запроса. IPv4-mapped IPv6 (`::ffff:1.2.3.4`)
 * приводим к IPv4, иначе один и тот же адрес из разных строк не совпадёт.
 */
export function normalizeOrigin(raw: unknown): string | null {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return null;
  const mapped = value.startsWith('::ffff:') ? value.slice('::ffff:'.length) : value;
  return mapped || null;
}

/** Адрес запроса из express-запроса (за nginx — это адрес клиента, а не прокси). */
export function requestOrigin(req: { ip?: string | undefined; connection?: { remoteAddress?: string | undefined } | undefined }): string | null {
  return normalizeOrigin(req.ip ?? req.connection?.remoteAddress ?? null);
}

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = String(a ?? '').trim().toLowerCase();
  const right = String(b ?? '').trim().toLowerCase();
  return Boolean(left) && left === right;
}

/**
 * Совпадает ли имя хоста машины.
 *
 * Сравнивается ТОЛЬКО имя хоста, и это не слабость, а точность: клиент шлёт
 * `platform`/`arch` по-своему (`win32`/`x64`), а сторож — по-своему
 * (`windows`/`amd64`), и в строке парка эти значения чередуются (старый сторож
 * без метки `source=watchdog` попадает в heartbeat). Имя хоста у них совпадает
 * всегда, и оно же — часть `clientId` машины (`КОМПЬЮТЕР-UUID`), то есть
 * проверять платформу и архитектуру сверх него — значит проверять то, что
 * посторонний и так угадает.
 */
export function identityMatches(stored: MachineIdentity, claim: MachineIdentity): boolean {
  return sameText(stored.hostname, claim.hostname);
}

/**
 * Доверие heartbeat'у: можно ли писать заявленные метаданные в строку парка.
 *
 * `stored === null` — машины серверу ещё неизвестна: доверие по первому контакту
 * (адрес закрепляется). Отдельно этот случай ограничен потолком «новые машины
 * с одного адреса» — иначе посторонний плодил бы строки парка.
 */
export function decideHeartbeatTrust(args: {
  origin: string | null;
  hasValidToken: boolean;
  stored: StoredMachine | null;
  claim: MachineIdentity;
}): ClientTrustVerdict {
  const origin = args.origin ? normalizeOrigin(args.origin) : null;
  if (!args.stored) return { trusted: true, reason: 'new_machine', origin };

  const pinned = normalizeOrigin(args.stored.lastIp);
  if (!pinned) return { trusted: true, reason: 'no_pinned_origin', origin };
  if (origin && origin === pinned) return { trusted: true, reason: 'same_origin', origin };

  // Адрес сменился. Единственный серверный путь вернуть доверие — действующий
  // токен доступа (он есть только у настоящей установки) И то же имя хоста:
  // иначе перезакрепление адреса было бы обходом защиты.
  if (args.hasValidToken && identityMatches(args.stored, args.claim)) {
    return { trusted: true, reason: 'token_same_identity', origin };
  }
  return { trusted: false, reason: 'origin_mismatch', origin };
}

/**
 * Доверие отчёту сторожа. Отчёт не приносит признаков машины (сторож их не
 * знает), поэтому доказательство здесь одно — адрес совпал с адресом машины.
 * Машина, которой сервер не знает, отчёт прислать не может: сторож работает
 * только там, где приложение уже запускалось (сторож читает handshake, который
 * пишет клиент), — значит строка парка есть.
 */
export function decideWatchdogTrust(args: {
  origin: string | null;
  hasValidToken: boolean;
  stored: StoredMachine | null;
}): WatchdogTrustVerdict {
  const origin = args.origin ? normalizeOrigin(args.origin) : null;
  if (!args.stored) return { verdict: 'unknown_machine', origin };
  if (args.hasValidToken) return { verdict: 'trusted', origin };
  const pinned = normalizeOrigin(args.stored.lastIp);
  if (pinned && origin && origin === pinned) return { verdict: 'trusted', origin };
  return { verdict: 'untrusted', origin };
}

/* --- Потолки потока ------------------------------------------------------- */

export type ClientQuotaKind = 'heartbeat_origin' | 'watchdog_client' | 'watchdog_origin' | 'new_machine_origin';

export type ClientQuotaResult = {
  allowed: boolean;
  limit: number;
  windowMs: number;
  resetAt: number;
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

type QuotaSpec = { limit: () => number; windowMs: number; envName: string; fallback: number };

/**
 * Потолки по умолчанию — с запасом к честному парку, потому что за офисным NAT
 * один адрес у всех машин (комментарий про `MATRICA_RATE_LIMIT_AUTH` в `app.ts`):
 * heartbeat идёт раз в минуту с каждой машины (`clientAdminService.ts`, цикл
 * 60 секунд), сторож опрашивает сервер раз в ~15 минут.
 *
 *   - `MATRICA_CLIENT_RATE_LIMIT_HEARTBEAT` — запросов heartbeat в минуту с одного
 *     адреса (240: офис из 40 машин — 40/мин плюс опросы сторожей);
 *   - `MATRICA_CLIENT_RATE_LIMIT_WATCHDOG` — отчётов сторожа в минуту на машину;
 *   - `MATRICA_CLIENT_RATE_LIMIT_WATCHDOG_IP` — отчётов сторожа в минуту с адреса;
 *   - `MATRICA_CLIENT_RATE_LIMIT_NEW_MACHINES` — новых машин в час с одного адреса
 *     (главный ограничитель «плодить строки парка»: подделка хоть и не знает
 *     clientId, но адреса не выбирает).
 */
const QUOTAS: Record<ClientQuotaKind, QuotaSpec> = {
  heartbeat_origin: {
    limit: () => envInt('MATRICA_CLIENT_RATE_LIMIT_HEARTBEAT', 240),
    windowMs: MINUTE_MS,
    envName: 'MATRICA_CLIENT_RATE_LIMIT_HEARTBEAT',
    fallback: 240,
  },
  watchdog_client: {
    limit: () => envInt('MATRICA_CLIENT_RATE_LIMIT_WATCHDOG', 10),
    windowMs: MINUTE_MS,
    envName: 'MATRICA_CLIENT_RATE_LIMIT_WATCHDOG',
    fallback: 10,
  },
  watchdog_origin: {
    limit: () => envInt('MATRICA_CLIENT_RATE_LIMIT_WATCHDOG_IP', 60),
    windowMs: MINUTE_MS,
    envName: 'MATRICA_CLIENT_RATE_LIMIT_WATCHDOG_IP',
    fallback: 60,
  },
  new_machine_origin: {
    limit: () => envInt('MATRICA_CLIENT_RATE_LIMIT_NEW_MACHINES', 20),
    windowMs: HOUR_MS,
    envName: 'MATRICA_CLIENT_RATE_LIMIT_NEW_MACHINES',
    fallback: 20,
  },
};

function envInt(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.floor(raw);
}

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

/**
 * Счётчик потока в памяти процесса (как бюджет строк push): без миграции в БД
 * общий счётчик не положить. Ограничения — в шапке модуля.
 */
export function checkClientQuota(kind: ClientQuotaKind, scope: string): ClientQuotaResult {
  const spec = QUOTAS[kind];
  const limit = spec.limit();
  const now = Date.now();
  const key = `${kind}:${scope}`;
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + spec.windowMs });
    return { allowed: true, limit, windowMs: spec.windowMs, resetAt: now + spec.windowMs };
  }
  bucket.count += 1;
  const allowed = bucket.count <= limit;
  if (!allowed) {
    logWarn(`client quota ${kind} exceeded: scope=${scope} count=${bucket.count} limit=${limit}`);
  }
  return { allowed, limit, windowMs: spec.windowMs, resetAt: bucket.resetAt };
}

/** Сброс счётчиков — для тестов и для перезапуска процесса. */
export function resetClientQuotas(): void {
  buckets.clear();
}
