/**
 * Сторож отказов ИИ-звена: пул Кармана пуст — запросы уходят на платного страхователя.
 *
 * Что случилось (промт КАРМАНА #675, инцидент 02.12.2026): отказ воркера MiniMax
 * логировался как `logError` — «llm: воркер MiniMax не ответил — ухожу на платного
 * страхователя». Из `logError` растёт событие `server.general.error` с серьёзностью
 * `error`, а правило «всё с префиксом `server.` и уровнем error уходит в корзину
 * промтов» (см. `CRITICAL_EVENTS_TO_BASKET`) отправляло каждое такое в корзину и во
 * внешние каналы. За сутки накопилось 89 одинаковых «критичных ошибок сервера»
 * (из 118 `server.general.error` за 02.12.2026) — при том, что отказ был ожидаемым:
 * пул аккаунтов Кармана пуст (это известное состояние, `docs/pending/minimax-worker-ekspluataciya-na-prode.md`),
 * и fail-open на платного страхователя — это ровно то, что задумано (D-243).
 *
 * Что здесь:
 *  - отказ ВОРКЕРА (503 от пула) и отказ СТРАХОВАТЕЛЯ — разные вещи. Отказ
 *    страхователя (платного звена) означает, что вопрос оператора остался без
 *    ответа: это настоящая беда и она продолжает быть `error`;
 *  - отказ воркера — деградация с работающей заменой: её надо видеть, но не как
 *    «критичную ошибку сервера». Поэтому событие одно на окно, с числом отказов и
 *    причинами, а не по записи на каждый запрос;
 *  - событие с серьёзностью `warn`: живёт в разделе «Критические события», но не
 *    уходит в Telegram/МАКС и не сыпет корзину промтов (та же мера, что у сторожа
 *    неопубликованных строк, `syncUnpublishedRowsGuard`);
 *  - отдельное событие `server.ai.minimax_pool_unavailable` (`error`): «аккаунт
 *    взять нечем» — это задача разработчику, и она уходит в корзину промтов
 *    КАРМАНА. Своё событие, а не сводка: сводка говорит «вопросы обслужил
 *    страхователь» (это штатно), а эта — «пул пуст, наполняйте».
 *
 * Счётчики живут в памяти процесса: это счётчик отказов за окно, а не журнал
 * событий — перезапуск бэкенда сбрасывает его, и это честно (окно короткое, а
 * сам факт «пул пуст» виден и в логе, и в открытом пункте PENDING).
 */
import { ingestServerCriticalEvent } from '../criticalEventsService.js';
import { shouldRunBackgroundJobs } from '../instanceRole.js';
import { logInfo } from '../../utils/logger.js';

/** Код события в «Критических событиях». Свой — чтобы отличить от чужих. */
export const LLM_FAILOVER_EVENT_CODE = 'server.ai.karman_failover';

/**
 * Код события «пул аккаунтов MiniMax не дал аккаунт».
 *
 * Отдельное от сводного fail-over: сводка (`server.ai.karman_failover`) — это
 * «запросы ушли на платного страхователя», и она `warn` (в корзину промтов не
 * идёт). А вот «аккаунт взять нечем» — это уже задача разработчику: пул надо
 * наполнять либо чинить вендора. Поэтому событие своё, с серьёзностью `error`,
 * и оно уходит в корзину промтов КАРМАНА.
 */
export const MINIMAX_POOL_UNAVAILABLE_EVENT_CODE = 'server.ai.minimax_pool_unavailable';

/**
 * Код события «вендор (MiniMax) не ответил с этой машины».
 *
 * ⚠️ Отдельное от «пул не дал аккаунт»: аккаунт-то КАРМАН отдал — сломался
 * вендор (сеть или IP-лимит MiniMax). Это поломка поставщика, а не ёмкость
 * пула, и в корзине промтов она должна читаться по-своему: наполнять пул тут
 * нечем, надо чинить сеть до вендора.
 */
export const MINIMAX_VENDOR_UNAVAILABLE_EVENT_CODE = 'server.ai.minimax_vendor_unavailable';

/**
 * Код события «вендор MiniMax режет запросы по IP/сети (429)».
 *
 * Отдельное от `minimax_vendor_unavailable`: там вендор не ответил (5xx/сеть),
 * здесь — ответил отказом по адресу (429, код 1400011431). Аккаунт при этом не
 * расходуется: воркер ловит 429 до замены аккаунта и оставляет его в аренде.
 */
export const MINIMAX_VENDOR_IP_LIMITED_EVENT_CODE = 'server.ai.minimax_vendor_ip_limited';

/**
 * Причины отказа, за которыми стоит «аккаунт взять нечем».
 *
 * `pool_empty` / `pool_no_tokens` / `no_handable_accounts` — честная пустота пула,
 * `accounts_exhausted` — на сегодня (окно 05:00 → 05:00 МСК) все аккаунты уже
 * отданы, `karman_unavailable` — сеть или сервис Кармана. Отказ страхователя
 * (платного звена) сюда не входит: он означает, что вопрос остался без ответа.
 *
 * ⚠️ `vendor_unavailable` здесь НЕ входит: по контракту выдачи от 15.12.2026
 * аккаунт в этом случае выдан, а отказ — от вендора (см. событие выше).
 */
const POOL_UNAVAILABLE_REASONS = new Set([
  'pool_empty',
  'pool_no_tokens',
  'pool_no_handable',
  'accounts_exhausted',
  'karman_unavailable',
]);

/**
 * Причины отказа, за которыми стоит «вендор не ответил с этой машины».
 *
 * Отдельная причина с отдельным событием: аккаунт выдан, а работать не с чем —
 * сеть или IP-лимит MiniMax. Пул тут ни при чём, и наполнять его бесполезно.
 */
const VENDOR_UNAVAILABLE_REASONS = new Set(['vendor_unavailable']);

/**
 * Причины «вендор режет по IP/сети»: 429, «too many requests», код 1400011431.
 * Отдельное событие, потому что лечится сетью/прокси, а не ожиданием или
 * наполнением пула; аккаунты пула при этом не расходуются.
 */
const VENDOR_IP_LIMITED_REASONS = new Set(['vendor_ip_limited']);

/** Интервал прохода по умолчанию: 15 минут. */
export const DEFAULT_FAILOVER_GUARD_INTERVAL_MS = 15 * 60_000;

/** Причина отказа — короткая метка из ответа воркера (`pool_empty`, `pool_no_tokens`, …). */
export type LlmFailoverReason = {
  /** Что звали (scope): `engine_photo_advice`, `ai_chat`, … */
  scope: string;
  /** Почему воркер не ответил — коротко, из его ответа. */
  reason: string;
  /** Сколько раз. */
  count: number;
  /** Когда первый раз в этом окне (unix-мс). */
  firstAt: number;
  /** Когда последний раз (unix-мс). */
  lastAt: number;
};

type PendingFailovers = Map<string, LlmFailoverReason>;

const pending: PendingFailovers = new Map();

/** Таймер фонового прохода (для остановки в тестах). */
let timer: ReturnType<typeof setInterval> | null = null;

function keyOf(scope: string, reason: string) {
  return `${scope}|${reason}`;
}

/**
 * Причина отказа из тела ошибки: воркер отвечает JSON-строкой вида
 * `Error: 503 {"error":"no_free_accounts","reason":"pool_empty"}`.
 *
 * Берём поле `reason` — оно и есть машинное имя причины; если его нет, оставляем
 * текст отказа как есть (усечённый), чтобы в сводке было видно, что произошло.
 *
 * Отдельно — таймаут: воркер не ответил за потолок. Это не «ошибка HTTP» и не
 * «пул пуст», а ЗАВИСАНИЕ звена — и владельцу это надо видеть отдельной причиной
 * (промт КАРМАНА #879: «воркер MiniMax не ответил» — это ровно этот случай).
 */
export function failoverReasonOf(error: unknown): string {
  const text = String((error as { message?: unknown } | null | undefined)?.message ?? error ?? '');
  const match = /"reason"\s*:\s*"([^"]+)"/.exec(text);
  if (match?.[1]) return match[1];
  const name = String((error as { name?: unknown } | null | undefined)?.name ?? '');
  if (/timeout|aborterror/i.test(name) || /\b(timeout|timed out|aborted)\b/i.test(text)) return 'timeout';
  const status = (error as { status?: unknown } | null | undefined)?.status;
  if (typeof status === 'number') return `http_${status}`;
  const short = text.replace(/\s+/g, ' ').trim();
  return short ? short.slice(0, 120) : 'unknown';
}

/** Записать отказ воркера: он попадёт в сводное событие, а не в ленту ошибок. */
export function noteLlmFailover(args: { scope: string; reason: string; at?: number }): void {
  const at = Number(args.at ?? Date.now());
  const scope = String(args.scope ?? '').trim() || 'unknown';
  const reason = String(args.reason ?? '').trim() || 'unknown';
  const key = keyOf(scope, reason);
  const existing = pending.get(key);
  if (existing) {
    existing.count += 1;
    existing.lastAt = at;
    return;
  }
  pending.set(key, { scope, reason, count: 1, firstAt: at, lastAt: at });
}

/** Отказы, накопленные с прошлого прохода (для тестов и отчётности). */
export function listPendingFailovers(): LlmFailoverReason[] {
  return [...pending.values()].sort((a, b) => b.count - a.count);
}

/** Сбросить накопленное (тесты). */
export function resetLlmFailoverCounters(): void {
  pending.clear();
}

function formatSummary(reasons: LlmFailoverReason[]): string {
  const total = reasons.reduce((sum, r) => sum + r.count, 0);
  const byReason = new Map<string, number>();
  for (const r of reasons) byReason.set(r.reason, (byReason.get(r.reason) ?? 0) + r.count);
  const reasonsText = [...byReason.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([reason, n]) => `${reason} — ${n}`)
    .join(', ');
  const scopes = [...new Set(reasons.map((r) => r.scope))].sort();
  return `Отказов воркера MiniMax за окно: ${total}. Причины: ${reasonsText}. Сферы: ${scopes.join(', ')}.`;
}

/**
 * Один проход сторожа: заводит ОДНО событие на все отказы, накопленные с прошлого
 * прохода, и обнуляет счётчики.
 *
 * Отказов не было — события нет (пустой отчёт хуже отсутствия отчёта).
 *
 * ⚠️ Событий может быть два: сводка о fail-over (`warn`, «вопросы обслужил
 * страхователь») и — если аккаунт взять было нечем — `error` с кодом
 * `server.ai.minimax_pool_unavailable`. Второе уходит в корзину промтов: это
 * задача разработчику, а не шум в ленте. Оба события — одно на окно, а не на
 * каждый запрос.
 */
export async function runLlmFailoverGuardOnce(): Promise<{ raised: number; total: number }> {
  const reasons = listPendingFailovers();
  pending.clear();
  if (reasons.length === 0) return { raised: 0, total: 0 };
  const total = reasons.reduce((sum, r) => sum + r.count, 0);
  ingestServerCriticalEvent({
    eventCode: LLM_FAILOVER_EVENT_CODE,
    title: 'Пул Кармана пуст — запросы ИИ уходят на платного страхователя',
    humanMessage:
      `${formatSummary(reasons)} Запросы оператора обслуживает платный страхователь (DeepSeek) — ` +
      `это штатный fail-open, но пул бесплатных аккаунтов нужно наполнить.`,
    category: 'backend',
    severity: 'warn',
    dedupMessage: `karman_failover:${reasons.map((r) => `${r.scope}:${r.reason}`).sort().join(',')}`,
    aiDetails: {
      total,
      reasons: reasons.map((r) => ({ scope: r.scope, reason: r.reason, count: r.count, firstAt: r.firstAt, lastAt: r.lastAt })),
    },
  });
  let raised = 1;
  const poolFailures = reasons.filter((r) => POOL_UNAVAILABLE_REASONS.has(r.reason));
  if (poolFailures.length > 0) {
    raised += 1;
    const poolTotal = poolFailures.reduce((sum, r) => sum + r.count, 0);
    const causeText = [...new Set(poolFailures.map((r) => r.reason))].sort().join(', ');
    ingestServerCriticalEvent({
      eventCode: MINIMAX_POOL_UNAVAILABLE_EVENT_CODE,
      title: 'Пул аккаунтов MiniMax не дал аккаунт',
      humanMessage:
        `Пул аккаунтов MiniMax не дал аккаунт (${causeText}) — ${poolTotal} отказов за окно. ` +
        'Запросы оператора обслуживает платный страхователь (DeepSeek), но бесплатный пул надо наполнять.',
      category: 'backend',
      severity: 'error',
      // Отпечаток без числа отказов: одна и та же беда не должна плодить записи в корзине.
      dedupMessage: `minimax_pool_unavailable:${causeText}`,
      aiDetails: {
        total: poolTotal,
        reasons: poolFailures.map((r) => ({ scope: r.scope, reason: r.reason, count: r.count, firstAt: r.firstAt, lastAt: r.lastAt })),
      },
    });
  }
  // Отказ вендора — отдельное событие: аккаунт КАРМАН отдал, а вендор не ответил
  // с этой машины (сеть или IP-лимит MiniMax). Наполнять пул тут нечем.
  const vendorFailures = reasons.filter((r) => VENDOR_UNAVAILABLE_REASONS.has(r.reason));
  if (vendorFailures.length > 0) {
    raised += 1;
    const vendorTotal = vendorFailures.reduce((sum, r) => sum + r.count, 0);
    ingestServerCriticalEvent({
      eventCode: MINIMAX_VENDOR_UNAVAILABLE_EVENT_CODE,
      title: 'Вендор MiniMax не отвечает с этой машины',
      humanMessage:
        `Поставщик MiniMax не ответил с этой машины — ${vendorTotal} отказов за окно. ` +
        'Аккаунты «Карман» отдал, работать не с чем: проверять сеть до вендора и лимит по адресу ' +
        '(в боксовой сети MiniMax отвечает 429 / код 1400011431 — «Too many free accounts are active ' +
        'from your current network»). Запросы оператора обслуживает платный страхователь (DeepSeek).',
      category: 'backend',
      severity: 'error',
      dedupMessage: 'minimax_vendor_unavailable',
      aiDetails: {
        total: vendorTotal,
        reasons: vendorFailures.map((r) => ({ scope: r.scope, reason: r.reason, count: r.count, firstAt: r.firstAt, lastAt: r.lastAt })),
      },
    });
  }
  // 429 вендора по IP/сети — свой код события: это не «вендор недоступен
  // вообще» и не «пул пуст», а лимит по адресу; аккаунты пула не расходуются.
  const ipLimitedFailures = reasons.filter((r) => VENDOR_IP_LIMITED_REASONS.has(r.reason));
  if (ipLimitedFailures.length > 0) {
    raised += 1;
    const ipTotal = ipLimitedFailures.reduce((sum, r) => sum + r.count, 0);
    ingestServerCriticalEvent({
      eventCode: MINIMAX_VENDOR_IP_LIMITED_EVENT_CODE,
      title: 'Вендор MiniMax режет запросы по IP',
      humanMessage:
        `Поставщик MiniMax ответил 429 / лимитом по сети — ${ipTotal} отказов за окно. ` +
        'Аккаунт «Карман» отдан, но с этой машины вендор не пускает (код 1400011431 — ' +
        '«Too many free accounts are active from your current network»). Аккаунты пула не расходуются; ' +
        'чинить сеть до вендора (или прокси/адрес выхода). Запросы оператора обслуживает платный страхователь (DeepSeek).',
      category: 'backend',
      severity: 'error',
      dedupMessage: 'minimax_vendor_ip_limited',
      aiDetails: {
        total: ipTotal,
        reasons: ipLimitedFailures.map((r) => ({ scope: r.scope, reason: r.reason, count: r.count, firstAt: r.firstAt, lastAt: r.lastAt })),
      },
    });
  }
  return { raised, total };
}

function guardEnabled() {
  return String(process.env.MATRICA_AI_FAILOVER_GUARD_ENABLED ?? '1').trim() !== '0';
}

function guardIntervalMs() {
  const raw = Number(process.env.MATRICA_AI_FAILOVER_GUARD_INTERVAL_MS ?? DEFAULT_FAILOVER_GUARD_INTERVAL_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_FAILOVER_GUARD_INTERVAL_MS;
}

/**
 * Фоновый режим сторожа.
 *
 * На не-primary инстансе не поднимается (там второй экземпляр того же бэкенда —
 * его отказы считались бы дважды), и снимается выключателем
 * `MATRICA_AI_FAILOVER_GUARD_ENABLED=0`.
 */
export function startLlmFailoverGuard(): void {
  if (!guardEnabled()) return;
  if (!shouldRunBackgroundJobs()) return;
  const intervalMs = guardIntervalMs();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const res = await runLlmFailoverGuardOnce();
      if (res.raised > 0) logInfo('llm failover guard: событие заведено', { total: res.total });
    } catch (e) {
      // Сторож не сработал — это не «ошибка сервера» (вопрос оператора при этом
      // обслужил страхователь), поэтому пишем в лог, а не поднимаем тревогу.
      logInfo('llm failover guard: проход не удался', { error: String(e) });
    } finally {
      running = false;
    }
  };
  void tick();
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  logInfo('llm failover guard запущен', { intervalMs });
}

export function stopLlmFailoverGuard(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
