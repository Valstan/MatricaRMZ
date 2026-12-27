// HTTP-слой воркера MiniMax: Anthropic-совместимый `/v1/messages`.
//
// Бэкенд ходит сюда тем же SDK, что и в DeepSeek, — поэтому контракт ИИваныча,
// очередь и существующий воркер не трогаем: меняется только транспорт.
//
// ⚠️ Отказы — честные и разные: «аккаунтов нет» (503, reason `pool_empty`) и
// «сервис сломался» (503, reason `karman_unavailable`) — разные вещи. Бэкенд по
// любому из них уходит на платного страхователя (fail-open, D-243).
//
// ⚠️ **Аккаунт берётся один и переиспользуется** — как в «Сарафане». Аккаунт —
// «один потребитель на сутки»: брать новый на каждый вопрос значило бы сжечь
// пул за первые же минуты (прецедент 15.11: 15 аккаунтов за две минуты).
// Поэтому держим «аренду»: следующий аккаунт берём, когда текущий отказал
// (очки кончились, вход протух) или его access истёк.
//
// ⚠️ **Продлений больше нет** (контракт «Кармана» от 15.12.2026): у аккаунта
// ОДИН токен — access на 12 часов, refresh не используется. Истёкший вход не
// продлевается, а заменяется следующим аккаунтом по кругу.

import express from 'express';

import { logError, logInfo, logWarn } from '../utils/logger.js';
import { readVaultSecret } from '../services/karmanVaultClient.js';
import {
  buildAgentSystemPrompt,
  buildAgentUserPayload,
  type AnthropicMessageParam,
  type AnthropicSystemBlock,
  type AnthropicToolDef,
} from './agentPrompt.js';
import { materializeProfile, type MinimaxProfile } from './agentProfile.js';
import {
  KarmanPoolError,
  reportActivation,
  takeAccount,
  type KarmanOffer,
  type KarmanPoolClientOptions,
} from './karmanPool.js';
import { PoolBackoff } from './poolBackoff.js';
import { runAgent } from './minimaxAgent.js';
import {
  MINIMAX_REQUEST_TIMEOUT_HEADER,
  clampTimeoutSec,
  parseRequestTimeoutMs,
} from './requestTimeout.js';
import { shapeAgentAnswer } from './toolUseShaper.js';
import type { MinimaxWorkerConfig } from './config.js';

export type WorkerDeps = {
  takeAccount: (options: KarmanPoolClientOptions & { exclude?: number[] }) => Promise<KarmanOffer>;
  reportActivation: (
    options: KarmanPoolClientOptions,
    payload: { account_id?: number | null; email?: string | null },
  ) => Promise<void>;
  materializeProfile: typeof materializeProfile;
  runAgent: typeof runAgent;
  /** Токен пула: из env или из комнаты Кармана (сервисный грант). */
  resolveToken: (config: MinimaxWorkerConfig) => Promise<string>;
};

export type MinimaxLease = {
  accountId: number;
  email: string | null;
  accessToken: string;
  expiresAtMs: number;
  profile: MinimaxProfile;
};

export type WorkerState = {
  /** id аккаунтов, которые не подошли: Карману их передаём `exclude=`, иначе он отдаст тот же. */
  deadAccountIds: number[];
  /** Пул на паузе после отказа — до какого момента (epoch мс). */
  pausedUntilMs: number;
  /** Текущая аренда: один аккаунт на много запросов (выдача = погашение). */
  lease: MinimaxLease | null;
  /**
   * Когда в последний раз вендор не ответил (epoch мс).
   *
   * ⚠️ Это НЕ пауза пула: пул от вендора не зависит. Метка — для `/health` и
   * для разбора: видно, что причина отказа — вендор, а не пул.
   */
  vendorFailureAt: number | null;
};

const DEFAULT_DEPS: WorkerDeps = {
  takeAccount,
  reportActivation,
  materializeProfile,
  runAgent,
  async resolveToken(config: MinimaxWorkerConfig): Promise<string> {
    if (config.karmanToken) return config.karmanToken;
    const fromVault = await readVaultSecret(config.karmanTokenVaultKey).catch(() => null);
    return String(fromVault ?? '').trim();
  },
};

const MAX_DEAD_IDS = 50;
/**
 * За сколько до истечения access аккаунт считается «протухшим» и берётся следующий.
 *
 * Продлений нет (контракт «Кармана» от 15.12.2026), поэтому истёкший вход —
 * это просто повод взять другой аккаунт по кругу. Запас — на время прогона,
 * чтобы отказ не пришёл молча посреди вопроса.
 */
const LEASE_EXPIRY_MARGIN_MS = 5 * 60_000;

/**
 * Сколько агентов может работать одновременно.
 *
 * ⚠️ На боксе 1536 МБ, swap запрещён: `mcode exec` — пик ~381 МБ по node-процессам
 * (у «Сарафана» воркер один раз убивался по OOM). Два одновременных прогона — это
 * ~800 МБ поверх postgres и двух инстансов бэкенда ⇒ ядро снимает крупнейший процесс.
 * Поэтому прогон агента — **строго один**, остальные ждут в очереди.
 */
const MAX_CONCURRENT_AGENT_RUNS = 1;

/**
 * Подсказка «повторить позже» в ответе при отказе вендора, мс.
 *
 * ⚠️ Это **не пауза пула**: путь выдачи от вендора не зависит, и глушить выдачу
 * его отказом — значит заблокировать пул, который жив и здоров. Значение живёт
 * только в ответе (вызывающий сам решит, когда повторить).
 */
const VENDOR_RETRY_HINT_MS = 15_000;

/** Признаки «аккаунт больше не годится»: вход протух или очки кончились. */
const STALE_LEASE_MARKERS = [
  'token expired',
  'token has expired',
  'expired_token',
  'invalid_grant',
  'unauthorized',
  '401',
  'sign in',
  'not logged in',
  'session has expired',
  'session expired',
  'insufficient balance',
  'quota',
  'usage limit',
  'stored oauth credential record is invalid',
  'credential record is invalid',
  'credentialrecordcorrupt',
];

export function isStaleLeaseFailure(detail: string): boolean {
  const text = String(detail ?? '').toLowerCase();
  return STALE_LEASE_MARKERS.some((marker) => text.includes(marker));
}

/**
 * Признаки того, что отказ — от вендора, а не от аккаунта.
 *
 * Вендор (MiniMax) режет запросы по IP: с бокса он отвечает 429 или 5xx, а с
 * домашней сети владельца проходит (живой случай 15.12.2026: 25 ответов 429
 * подряд при полном пуле). Аккаунт тут ни при чём, и следующий не поможет:
 * поэтому воркер не жжёт аккаунты впустую, а отвечает «вендор недоступен» и
 * встаёт на короткую паузу (см. `poolBackoff.ts`).
 *
 * ⚠️ Проверка идёт ПОСЛЕ проверки аккаунта (`isStaleLeaseFailure`): отказ входа
 * или нулевого баланса — это про аккаунт, и там следующий помогает.
 */
const VENDOR_FAILURE_MARKERS = [
  '429',
  'too many requests',
  'rate limit',
  '500',
  '502',
  '503',
  '504',
  'internal server error',
  'bad gateway',
  'service unavailable',
  'econnrefused',
  'econnreset',
  'enotfound',
  'etimedout',
  'socket hang up',
  'fetch failed',
  // Коды вендора: 1400011431 — лимит по сети, 1406010471 — 5xx вендора.
  '1400011431',
  '1406010471',
];

/**
 * Отказ вендора именно по IP/сети (429, «too many requests», код 1400011431).
 *
 * Это отдельный класс: аккаунт тут ни при чём, и следующий не поможет; при
 * этом отказ 5xx/сеть до вендора — другой случай и другое событие.
 */
const VENDOR_IP_LIMIT_MARKERS = ['429', 'too many requests', 'rate limit', '1400011431'];

export function isVendorFailure(detail: string): boolean {
  const text = String(detail ?? '').toLowerCase();
  return VENDOR_FAILURE_MARKERS.some((marker) => text.includes(marker));
}

export function isVendorIpLimitFailure(detail: string): boolean {
  const text = String(detail ?? '').toLowerCase();
  return VENDOR_IP_LIMIT_MARKERS.some((marker) => text.includes(marker));
}

/**
 * Ворота прогона агента: одновременно работает `limit` агентов, остальные ждут.
 *
 * Слот передаётся ожидающему **напрямую** (без гонки за свободный слот) — иначе
 * два запроса, разбуженных одновременно, могли бы взять слот каждый и запустить
 * по два CLI-процесса.
 */
export function createAgentGate(limit: number) {
  let active = 0;
  const waiters: Array<() => void> = [];
  return {
    get active(): number {
      return active;
    },
    get queued(): number {
      return waiters.length;
    },
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (active < limit) {
        active += 1;
      } else {
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
      try {
        return await fn();
      } finally {
        const next = waiters.shift();
        if (next) next();
        else active -= 1;
      }
    },
  };
}

/**
 * Код ответа по причине отказа.
 *
 * ⚠️ Все «сейчас нельзя» (пул пуст, Карман недоступен, лимит) — это 503: по
 * правилу fail-open бэкенд уходит на платного страхователя (D-243). 400/401/403
 * откатом **не** считаются: это наша ошибка или нет доступа, и молчаливый откат
 * спрятал бы поломку.
 */
function statusForFailure(error: KarmanPoolError): number {
  switch (error.reason) {
    case 'pool_empty':
    case 'pool_no_tokens':
    case 'pool_no_handable':
    case 'accounts_exhausted':
    case 'karman_unavailable':
    case 'token_read_only':
    case 'token_unauthorized':
    case 'rate_limited':
      return 503;
    case 'bad_request':
      return 400;
    case 'account_not_found':
    case 'account_not_ours':
      return 409;
    default:
      return 500;
  }
}

function systemBlocksOf(body: Record<string, unknown>): AnthropicSystemBlock[] {
  const raw = body.system;
  if (typeof raw === 'string') return raw.trim() ? [{ type: 'text', text: raw }] : [];
  if (Array.isArray(raw)) {
    return raw
      .map((block) => {
        const item = block as { type?: string; text?: string };
        return item?.type === 'text' && typeof item.text === 'string'
          ? ({ type: 'text', text: item.text } as AnthropicSystemBlock)
          : null;
      })
      .filter((b): b is AnthropicSystemBlock => b !== null);
  }
  return [];
}

export function createWorkerApp(
  config: MinimaxWorkerConfig,
  deps: Partial<WorkerDeps> = {},
): { app: express.Express; state: WorkerState } {
  const resolved: WorkerDeps = { ...DEFAULT_DEPS, ...deps };
  const state: WorkerState = { deadAccountIds: [], pausedUntilMs: 0, lease: null, vendorFailureAt: null };
  /**
   * Паузы между попытками взять аккаунт.
   *
   * ⚠️ Раньше пауза была одна на все отказы (10 с): пустой пул на сутки и
   * «Карман не ответил» ждали одинаково, а лимит Кармана (60 запросов в минуту
   * на токен и IP) в это укладывается впритык. Теперь пауза зависит от причины
   * и растёт при повторных отказах (см. `poolBackoff.ts`).
   */
  const backoff = new PoolBackoff();
  const gate = createAgentGate(MAX_CONCURRENT_AGENT_RUNS);
  const app = express();

  app.use(express.json({ limit: '8mb' }));

  // Локальный эндпойнт воркера: доступ с хоста — по токену. Наружу не выставляем.
  //
  // ⚠️ Anthropic SDK шлёт ключ как `X-Api-Key` (при `apiKey`), а не `Authorization: Bearer`
  // (тот идёт от `authToken`). Поэтому принимаем оба заголовка: иначе бэкенд, ходящий
  // тем же SDK, получил бы 401 — и не смог бы уйти на платного страхователя.
  app.use((req, res, next) => {
    if (req.path === '/health') return next();
    const bearer = String(req.headers.authorization ?? '');
    const bearerToken = bearer.startsWith('Bearer ') ? bearer.slice(7).trim() : '';
    const apiKey = String(req.headers['x-api-key'] ?? '').trim();
    const token = bearerToken || apiKey;
    if (!token || token !== config.serviceToken) {
      res.status(401).json({ error: 'Требуется токен воркера (X-Api-Key или Authorization: Bearer)' });
      return;
    }
    next();
  });

  app.get('/health', async (_req, res) => {
    const snapshot = backoff.snapshot();
    // Наличие токена пула — отдельное поле: «pool: configured» говорит только
    // про адрес ручек, и по нему нельзя понять, почему /v1/messages отвечает
    // token_missing. Сам токен наружу не отдаём — только признак.
    const token = await resolved.resolveToken(config).catch(() => '');
    res.json({
      ok: true,
      service: 'minimax-worker',
      pool: config.karmanApiBase ? 'configured' : 'not_configured',
      poolToken: String(token ?? '').trim() ? 'configured' : 'not_configured',
      cli: config.cli,
      model: config.model,
      paused: backoff.isPaused(),
      /** До какого момента пул не опрашиваем — видно, когда ждать снова. */
      pausedUntilMs: snapshot.pausedUntilMs || null,
      /** Причина последнего отказа пула: пул пуст / Карман недоступен / лимит. */
      lastFailure: snapshot.lastReason,
      /**
       * Когда вендор не ответил в последний раз (epoch мс).
       *
       * ⚠️ Паузы пула это не создаёт (пул от вендора не зависит) — метка нужна,
       * чтобы отличить «пул кончился» от «вендор не пускает».
       */
      vendorFailureAt: state.vendorFailureAt,
      account: state.lease?.accountId ?? null,
      agentsActive: gate.active,
      agentsQueued: gate.queued,
    });
  });

  /**
   * Аккаунт не годится: выбрасываем его и говорим «Карману», чтобы не отдали снова.
   *
   * ⚠️ «Карман» и сам не отдаст его в этом окне (аккаунт, отданный однажды,
   * помечен), но список `exclude` остаётся страховкой от повторов и виден в аудите.
   */
  function dropLease(lease: MinimaxLease, reason: string): void {
    state.lease = null;
    if (lease.accountId) {
      state.deadAccountIds = [...state.deadAccountIds, lease.accountId].slice(-MAX_DEAD_IDS);
    }
    logWarn('minimax worker: аккаунт не годится — беру следующий', {
      account: lease.accountId,
      reason,
    });
  }

  /**
   * Аккаунт для работы: текущая аренда (пока вход жив) или новый из пула.
   *
   * `fresh` —true, когда аккаунт только что взят: тогда его активацию надо отметить
   * в журнале Кармана (наблюдение: сколько очков было на выданном токене).
   *
   * ⚠️ Продлений нет: истёкший вход не «обновляем», а заменяем следующим
   * аккаунтом по кругу (контракт «Кармана» от 15.12.2026 — у аккаунта ОДИН токен).
   */
  async function acquireLease(
    poolOptions: KarmanPoolClientOptions,
  ): Promise<{ lease: MinimaxLease; fresh: boolean }> {
    const current = state.lease;
    if (current && current.expiresAtMs - Date.now() > LEASE_EXPIRY_MARGIN_MS) {
      return { lease: current, fresh: false };
    }
    if (current) {
      state.lease = null;
      logInfo('minimax worker: вход аккаунта истёк — беру следующий', { account: current.accountId });
    }

    const offer = await resolved.takeAccount({ ...poolOptions, exclude: state.deadAccountIds });
    const account = offer.account!;
    const accessToken = String(offer.access_token ?? '');
    if (!accessToken) {
      throw new KarmanPoolError('pool_empty', 200, 'Карман не отдал вход в аккаунт');
    }
    const profile = await resolved.materializeProfile({
      accountsDir: config.accountsDir,
      area: config.area,
      accessToken,
      expiresAtMs: offer.expires_at_ms ?? null,
      accountId: account.id,
      email: account.email ?? null,
    });
    const lease: MinimaxLease = {
      accountId: account.id,
      email: account.email ?? null,
      accessToken,
      expiresAtMs: Number(offer.expires_at_ms ?? 0),
      profile,
    };
    state.lease = lease;

    await resolved
      .reportActivation(poolOptions, {
        account_id: account.id,
        email: account.email ?? null,
      })
      .catch((e) => logWarn('minimax worker: активация не отмечена', { error: String(e) }));

    if (lease.expiresAtMs - Date.now() <= LEASE_EXPIRY_MARGIN_MS) {
      // «Карман» обещает живой access, но пришёл уже под исход: продлить нельзя,
      // а отказ придёт молча посреди вопроса. Предупреждаем — и идём работать:
      // если вход не сработает, путь отказа сам возьмёт следующий аккаунт.
      logWarn('minimax worker: Карман отдал вход уже под исход', {
        account: lease.accountId,
        expiresAtMs: lease.expiresAtMs,
      });
    }

    return { lease, fresh: true };
  }

  app.post('/v1/messages', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const messages = (body.messages ?? []) as AnthropicMessageParam[];
    const tools = (body.tools ?? []) as AnthropicToolDef[];
    const requestTimeoutMs = parseRequestTimeoutMs(req.get(MINIMAX_REQUEST_TIMEOUT_HEADER));
    const requestDeadlineAt = requestTimeoutMs == null ? null : Date.now() + requestTimeoutMs;
    if (!Array.isArray(messages) || messages.length === 0) {
      res.status(400).json({ error: 'Нет messages в запросе' });
      return;
    }

    if (backoff.isPaused()) {
      res.status(503).json({
        error: 'Пул Кармана на паузе после отказа',
        reason: 'pool_paused',
        retryAfterMs: backoff.remainingMs(),
      });
      return;
    }

    const token = await resolved.resolveToken(config);
    if (!token) {
      res.status(503).json({
        error: 'Нет токена пула Кармана: положите его в комнату под ключом ' + config.karmanTokenVaultKey,
        reason: 'token_missing',
      });
      return;
    }
    if (!config.karmanApiBase) {
      res.status(503).json({ error: 'Не задан адрес ручек пула Кармана', reason: 'pool_not_configured' });
      return;
    }

    const poolOptions: KarmanPoolClientOptions = {
      base: config.karmanApiBase,
      token,
      project: config.project,
      area: config.area,
      emails: config.karmanEmails,
    };

    const system = buildAgentSystemPrompt({ systemBlocks: systemBlocksOf(body), tools });
    const user = buildAgentUserPayload({ messages });

    const runAgentFor = (profile: MinimaxProfile) =>
      gate.run(() => {
        // Бюджет считается от момента приёма запроса, а не от входа в ворота:
        // пока запрос ждёт единственный слот, вызывающий уже мог перестать ждать.
        const remainingMs = requestDeadlineAt == null ? null : requestDeadlineAt - Date.now();
        if (remainingMs != null && remainingMs <= 0) {
          return Promise.resolve({
            ok: false as const,
            reason: 'timeout',
            detail: 'клиент перестал ждать — прогон не начат',
            payload: null,
          });
        }
        return resolved.runAgent(
          { system, user, task: 'Ответь сотруднику по заданию выше.' },
          {
            cli: config.cli,
            model: config.model,
            maxSteps: config.maxSteps,
            mode: config.cliMode,
            timeoutSec: clampTimeoutSec(config.timeoutSec, remainingMs),
            configDir: profile.configDir,
            dataDir: profile.dataDir,
            maxOldSpaceMb: config.maxOldSpaceMb,
          },
        );
      });

    let lease: MinimaxLease;
    try {
      lease = (await acquireLease(poolOptions)).lease;
    } catch (e) {
      const failure =
        e instanceof KarmanPoolError ? e : new KarmanPoolError('karman_unavailable', 0, String(e));
      const delayMs = backoff.noteFailure(failure.reason);
      state.pausedUntilMs = Date.now() + delayMs;
      logWarn('minimax worker: пул Кармана не ответил', {
        reason: failure.reason,
        detail: failure.detail,
        retryInMs: delayMs,
      });
      res.status(statusForFailure(failure)).json({
        error: failure.detail,
        reason: failure.reason,
        retryAfterMs: delayMs,
      });
      return;
    }

    let run = await runAgentFor(lease.profile);

    // Аккаунт отказал (очки кончились / вход протух) — выбрасываем его и берём
    // следующий, один повтор. Иначе вопрос уйдёт в платного страхователя зря.
    if (!run.ok && isStaleLeaseFailure(run.detail)) {
      dropLease(lease, run.reason);
      try {
        lease = (await acquireLease(poolOptions)).lease;
        run = await runAgentFor(lease.profile);
      } catch (e) {
        const failure =
          e instanceof KarmanPoolError ? e : new KarmanPoolError('karman_unavailable', 0, String(e));
        const delayMs = backoff.noteFailure(failure.reason);
        state.pausedUntilMs = Date.now() + delayMs;
        logWarn('minimax worker: пул Кармана не ответил', {
          reason: failure.reason,
          detail: failure.detail,
          retryInMs: delayMs,
        });
        res.status(statusForFailure(failure)).json({
          error: failure.detail,
          reason: failure.reason,
          retryAfterMs: delayMs,
        });
        return;
      }
      // И следующий не годен — выбрасываем и его: на следующий вопрос пул не
      // отдаст тот же id, иначе клиент будет биться в ту же стену.
      if (!run.ok && isStaleLeaseFailure(run.detail)) {
        dropLease(lease, run.reason);
      }
    }

    // Отказ вендора: он режет запросы по IP (с бокса — HTTP 429 / код
    // 1400011431, с домашней сети владельца проходит). Аккаунт тут ни при чём,
    // и следующий не поможет: жжём аккаунты впустую.
    //
    // ⚠️ **Паузы пула тут нет.** Путь выдачи от вендора не зависит (выдача к
    // вендору не ходит — контракт 15.12.2026), и «глушить выдачу» отказом
    // вендора — значит заблокировать пул, который жив и здоров. Аккаунт
    // остаётся в аренде: следующий запрос попробует тот же, а новая выдача
    // (а с ней и суточная клетка аккаунта) не сгорает зря.
    //
    // ⚠️ Проверка вендора — ПОСЛЕ проверки аккаунта: отказ входа или нулевого
    // баланса это про аккаунт, и там следующий помогает.
    if (!run.ok && isVendorFailure(run.detail) && !isStaleLeaseFailure(run.detail)) {
      const ipLimited = isVendorIpLimitFailure(run.detail);
      state.vendorFailureAt = Date.now();
      logWarn('minimax worker: вендор не ответил — аккаунты не трогаю', {
        account: lease.accountId,
        reason: run.reason,
        vendorReason: ipLimited ? 'vendor_ip_limited' : 'vendor_unavailable',
        retryInMs: VENDOR_RETRY_HINT_MS,
      });
      res.status(503).json({
        error: run.detail,
        reason: ipLimited ? 'vendor_ip_limited' : 'vendor_unavailable',
        // Подсказка вызывающему, а не пауза пула: пул не трогаем.
        retryAfterMs: VENDOR_RETRY_HINT_MS,
      });
      return;
    }

    if (!run.ok) {
      logError('minimax worker: агент не ответил', { reason: run.reason, detail: run.detail, account: lease.accountId });
      res.status(502).json({ error: run.detail, reason: run.reason });
      return;
    }

    // Пул снова в работе — счётчики неудач обнуляются, иначе пауза росла бы
    // на ровном месте после одного успеха.
    backoff.noteSuccess();
    state.pausedUntilMs = 0;

    const shaped = shapeAgentAnswer(run.text, tools.map((t) => ({ name: t.name })));
    if (shaped.warnings.length) {
      logWarn('minimax worker: ответ агента разобран с замечаниями', {
        warnings: shaped.warnings.join('; '),
        account: lease.accountId,
      });
    }

    logInfo(
      'minimax worker: ответ готов',
      {
        account: lease.accountId,
        blocks: shaped.blocks.length,
        stopReason: shaped.stopReason,
        durationMs: run.payload?.durationMs ?? null,
      },
      { critical: true },
    );

    res.json({
      id: `msg_${Date.now().toString(16)}`,
      type: 'message',
      role: 'assistant',
      model: String(body.model ?? config.model),
      content: shaped.blocks,
      stop_reason: shaped.stopReason,
      stop_sequence: null,
      usage: {
        input_tokens: Number(run.payload?.usage?.inputTokens ?? 0),
        output_tokens: Number(run.payload?.usage?.outputTokens ?? 0),
      },
    });
  });

  return { app, state };
}
