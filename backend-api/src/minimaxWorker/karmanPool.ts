// Клиент пула аккаунтов MiniMax в КАРМАНе (контракт ручек — plan #57; пересмотрен
// под выдачу по окну суток, решение владельца 15.12.2026 14:54, сервер в бою
// `origin/main` = 5b98b27).
//
// Две ручки, и только две: `accounts/available` (выдача) и `activations`
// (наблюдение: сколько очков было на токене).
//
// ⚠️ Свой пул и свою логику подбора здесь не заводим — это зона Кармана (D-214, D-216).
// Ручки `release` у Кармана нет: выдача = погашение, отказы серверу не отправляем.
//
// ⚠️ **Контракт выдачи (15.12.2026):**
//   - `accounts/available` НЕ ходит к вендору за клеткой и никогда не отвечает
//     `vendor_unavailable`/`network_unavailable`. Ответ всегда 200: либо аккаунт,
//     либо `account: null` с честной причиной;
//   - каждый запрос = одна выдача: аккаунт сразу помечается использованным в окне
//     05:00→05:00 МСК и в это окно повторно не выдаётся (на следующем окне — снова
//     доступен);
//   - `points_next` и `activation_index` теперь `null` (клетку и очки потребитель
//     берёт у себя в своей сети), `tier` = `unverified`, `hint_source` = `model`;
//   - токен у аккаунта ОДИН: access на 12 часов, refresh не используется ⇒ ручка
//     `renew` потребителю не нужна. Истёкший или уже отданный другому access в
//     выдачу не попадает — сервер берёт следующего;
//   - не сработал у потребителя — просто запрашивает следующий.

export type KarmanPoolAccount = {
  id: number;
  title?: string | null;
  email?: string | null;
  /**
   * Клетка и очки — теперь всегда `null`: клетку и очки потребитель берёт у себя,
   * в своей сети. Это НОРМА нового контракта, а не поломка ответа.
   */
  activation_index?: number | null;
  points_next?: number | null;
  streak?: number | null;
  next_bonus_in_days?: number | null;
  /** Окно выдачи, в котором аккаунт отдан ('YYYY-MM-DD'), — граница 05:00 МСК. */
  used_on?: string | null;
  /** Срок жизни access-токена (ISO) — сколько ещё живёт выданный вход. */
  token_expires_at?: string | null;
  quota_exhausted?: boolean | null;
  unverified?: boolean | null;
  hint_source?: string | null;
};

/**
 * Причины «честной пустоты» — что именно у Кармана кончилось.
 *
 * Разные причины ⇒ разные ответы владельцу: «свободных аккаунтов нет»,
 * «аккаунты есть, а пар токенов нет» и «все кандидаты непригодны» — это
 * разные вещи, а не одно «пусто» (ADR-0017 «Сарафана»: «кончились аккаунты»
 * и «кончилась квота» — разные причины и разные сообщения; brain G619).
 */
export type KarmanEmptyReason =
  | 'no_free_accounts'
  | 'no_tokens_ready'
  | 'no_handable_accounts'
  /**
   * В окне суток (05:00 → 05:00 МСК) все аккаунты уже отданы: до 05:00 брать
   * нечего. Причина НОВАЯ (сервер в бою 15.12.2026, `origin/main` = 5b98b27).
   */
  | 'accounts_exhausted';

export type KarmanOffer = {
  account: KarmanPoolAccount | null;
  tier?: string | null;
  /** Причина пустоты: у Кармана — поле `reason` (всегда при `account: null`). */
  reason?: KarmanEmptyReason | null;
  recommended?: boolean;
  why?: string;
  free?: number;
  soon?: number;
  project?: string;
  today?: string;
  /** Вход в аккаунт: только access (refresh Карман наружу не отдаёт). */
  access_token?: string;
  expires_at_ms?: number | null;
};

/**
 * Причины отказа **пути выдачи** — те, что может вернуть сам «Карман».
 *
 * Различаются намеренно: «аккаунтов нет» и «сервис сломался» — разные вещи.
 * Словарь ровно тот, что сервер отдаёт в `reason` (ADR-0011: своя копия
 * расходится молча).
 */
export type KarmanPoolFailureReason =
  | 'karman_unavailable'
  | 'token_unauthorized'
  | 'token_read_only'
  | 'rate_limited'
  /** Свободных аккаунтов нет вовсе (`no_free_accounts`). */
  | 'pool_empty'
  /** Аккаунты свободны, а пары токенов нет (`no_tokens_ready`). */
  | 'pool_no_tokens'
  /** Кандидаты есть, но все непригодны (`no_handable_accounts`). */
  | 'pool_no_handable'
  /**
   * В окне суток (05:00 → 05:00 МСК) все аккаунты уже отданы
   * (`accounts_exhausted`): до 05:00 брать нечего. Вендор в пути выдачи не
   * участвует — отказаться «из-за вендора» в нём нечем.
   */
  | 'accounts_exhausted'
  | 'account_not_found'
  | 'account_not_ours'
  | 'bad_request';

/**
 * Причины отказа в целом — путь выдачи плюс **наша собственная**.
 *
 * ⚠️ `vendor_unavailable` — причина НЕ от «Кармана»: пул эту причину больше не
 * отдаёт (выдача не ходит к вендору — см. контракт выше). Это наша собственная
 * причина: **вендор (MiniMax) не ответил с этой машины** — сеть или IP-лимит
 * вендора. Её ставит потребитель, когда агент не смог отработать на выданном
 * аккаунте (см. `server.ts`).
 *
 * ⚠️ Отдельным словом — не «просто ещё одна причина», а **не из пути выдачи**:
 * именно поэтому её нет в `KarmanPoolFailureReason` и в паузах пула
 * (`poolBackoff.ts`). Путь выдачи о вендоре ничего не знает и знать не может.
 */
export type KarmanFailureReason = KarmanPoolFailureReason | 'vendor_unavailable';

export class KarmanPoolError extends Error {
  /**
   * Причина — только из пути выдачи.
   *
   * ⚠️ `vendor_unavailable` сюда НЕ входит намеренно: это отказ нашего агента,
   * а не ответ пула. Ошибка пула — про пул, и пауза пула её глушит.
   */
  readonly reason: KarmanPoolFailureReason;
  readonly status: number;
  readonly detail: string;

  constructor(reason: KarmanPoolFailureReason, status: number, detail: string) {
    super(`${reason}: ${detail}`);
    this.name = 'KarmanPoolError';
    this.reason = reason;
    this.status = status;
    this.detail = detail;
  }
}

const REQUEST_TIMEOUT_MS = 20_000;

export type KarmanPoolClientOptions = {
  base: string;
  token: string;
  project: string;
  area: string;
  /** Необязательный фильтр выдачи по почтам (через запятую в query `emails`). */
  emails?: string[];
  fetchImpl?: typeof fetch;
};

function consumerHeaders(options: KarmanPoolClientOptions): Record<string, string> {
  return {
    'X-MiniMax-Project': options.project,
    'X-MiniMax-Area': options.area,
  };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text().catch(() => '');
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return { error: text.slice(0, 300) };
  }
}

/** Статус → причина. Ошибки провайдера не размазываем: у каждой свой смысл. */
function failureForStatus(status: number, body: Record<string, unknown>): KarmanPoolError {
  const detail = String(body.error ?? body.message ?? `HTTP ${status}`);
  if (status === 401) return new KarmanPoolError('token_unauthorized', status, detail);
  if (status === 403) return new KarmanPoolError('token_read_only', status, detail);
  if (status === 429) return new KarmanPoolError('rate_limited', status, detail);
  if (status === 404) return new KarmanPoolError('account_not_found', status, detail);
  if (status === 409) return new KarmanPoolError('account_not_ours', status, detail);
  if (status === 400) return new KarmanPoolError('bad_request', status, detail);
  return new KarmanPoolError('karman_unavailable', status, detail);
}

async function request(
  options: KarmanPoolClientOptions,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!options.base) {
    throw new KarmanPoolError('karman_unavailable', 0, 'не задан адрес ручек пула Кармана');
  }
  if (!options.token) {
    throw new KarmanPoolError('token_unauthorized', 0, 'не задан токен пула Кармана');
  }
  const doFetch = options.fetchImpl ?? fetch;
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${options.token}`,
      Accept: 'application/json',
      ...consumerHeaders(options),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  };
  let res: Response;
  try {
    res = await doFetch(`${options.base}${path}`, init);
  } catch (e) {
    throw new KarmanPoolError('karman_unavailable', 0, String(e));
  }
  const parsed = await readJson(res);
  if (!res.ok) throw failureForStatus(res.status, parsed);
  return parsed;
}

/**
 * Взять аккаунт из пула.
 *
 * `exclude` — id аккаунтов, которые нам не подошли: «Карман» в этом окне их
 * и не отдаст (аккаунт, отданный однажды, помечен и в следующий запрос не
 * выдаётся) — но список оставляем: он страхует от повторов и виден в аудите.
 *
 * ⚠️ Честная пустота — это HTTP 200 с `account: null`, а не ошибка: у Кармана
 * так помечается «сейчас нельзя». Причины разные, и различать их надо:
 *   - `no_free_accounts`     — в пуле нет ни одного аккаунта;
 *   - `no_tokens_ready`      — аккаунты есть, а пары токенов нет (отдавать нечего);
 *   - `no_handable_accounts` — кандидаты были, но все отбракованы (неделя
 *     исчерпана или всё отсечено фильтрами запроса);
 *   - `accounts_exhausted`   — в окне суток (05:00 → 05:00 МСК) все аккаунты уже
 *     отданы: до 05:00 брать нечего.
 * ⚠️ `vendor_unavailable` в этом списке НЕТ: выдача к вендору не ходит и такой
 * причины не отдаёт (контракт 15.12.2026). Отказ вендора — наша собственная
 * причина, её ставит потребитель, когда агент не отработал на аккаунте.
 * Схлопывать причины в одно «пусто» нельзя: у них разные сроки ожидания и разные
 * причины (ADR-0017 «Сарафана», brain G619).
 */
export async function takeAccount(
  options: KarmanPoolClientOptions & { exclude?: number[] },
): Promise<KarmanOffer> {
  const query = new URLSearchParams();
  const exclude = (options.exclude ?? []).filter((id) => Number.isInteger(id) && id > 0);
  if (exclude.length) query.set('exclude', exclude.join(','));
  const emails = (options.emails ?? []).map((email) => email.trim()).filter(Boolean);
  if (emails.length) query.set('emails', emails.join(','));
  const suffix = query.toString() ? `?${query.toString()}` : '';
  const body = await request(options, 'GET', `/accounts/available${suffix}`);
  const offer = body as unknown as KarmanOffer;
  if (!offer.account) {
    const reason = (String(offer.reason ?? 'no_free_accounts') || 'no_free_accounts') as KarmanEmptyReason;
    throw new KarmanPoolError(emptyReasonToFailure(reason), 200, reason);
  }
  return offer;
}

/** Причина пустоты → класс отказа: чем «пустее», тем дольше ждать. */
export function emptyReasonToFailure(reason: string): KarmanPoolFailureReason {
  if (reason === 'no_tokens_ready') return 'pool_no_tokens';
  if (reason === 'no_handable_accounts') return 'pool_no_handable';
  if (reason === 'accounts_exhausted') return 'accounts_exhausted';
  return 'pool_empty';
}

/**
 * Отметить активацию: сколько очков было на выданном токене.
 *
 * ⚠️ Это **наблюдение**, а не управление учётом: пара токенов сюда не принимается,
 * активацию и окно ведёт сам Карман. Поэтому шлём только «кто именно работал» —
 * `account_id` и почту.
 *
 * ⚠️ **Поля не отправляем пустыми.** Схема Кармана — `z.coerce.number()`: значение
 * `null` превращается в число (`points: null` → `0`!), а `null` в строке и в
 * `activation_index` даёт 400. Явный `null` в теле — это либо ложное наблюдение
 * («очков было 0»), либо отказ ручки. Отсутствующее поле надо **не слать вовсе**.
 *
 * Очки и клетку (`points`, `activation_index`) мы не отправляем: это факт панели
 * MiniMax, которого у нас нет, — Карман посчитает их сам (`source: computed`).
 */
export async function reportActivation(
  options: KarmanPoolClientOptions,
  payload: { account_id?: number | null; email?: string | null },
): Promise<void> {
  const body: Record<string, unknown> = {};
  if (typeof payload.account_id === 'number' && Number.isInteger(payload.account_id)) {
    body.account_id = payload.account_id;
  }
  const email = String(payload.email ?? '').trim();
  if (email) body.email = email;
  // Ничего опознающего не осталось — ручка скажет «Нужен account_id или email».
  if (!body.account_id && !body.email) {
    throw new KarmanPoolError('bad_request', 0, 'нечего отмечать: нет ни account_id, ни почты');
  }
  await request(options, 'POST', '/activations', body);
}
