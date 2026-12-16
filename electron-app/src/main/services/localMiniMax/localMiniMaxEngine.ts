// Оркестратор локального звена MiniMax на машине оператора (D-243/D-244).
//
// Цепочка клиента: локальный MiniMax (бесплатный пул «Кармана») → DeepSeek с клиента
// (клиентский ключ, свой баланс) → сервер (MiniMax на проде → платный DeepSeek сервера).
// Серверный конец — последнее страховочное звено, как и решил владелец.
//
// Claim ленивый (D-244): аккаунт пула берётся на ПЕРВЫЙ вопрос, а не заранее —
// несработанные очки сгорают (D-240). «Аккаунты кончились» — честный отказ с
// причиной, а не тишина.
//
// Промт КАРМАНА #176 (27.11.2026) достроил три вещи:
//   * при отказе аккаунта агент берёт СВЕЖИЙ аккаунт у пула и доводит задание сам;
//   * причина пустоты доезжает до оператора РАЗЛИЧИМОЙ (нет свободных / нет готовых
//     / нет пригодных) — но только когда работать нечем;
//   * оператор не видит служебных подробностей: статус несёт МАШИННЫЙ код причины,
//     а слова оператору собирает домен (`shared/src/domain/aiChatSchedule.ts`).
//
// ⚠️ **Контракт выдачи от 15.12.2026** (решение владельца): «Карман» отдаёт
// аккаунты ПО КРУГУ и без предварительной проверки — каждый запрос одна выдача,
// аккаунт сразу помечается использованным в окне суток (05:00 → 05:00 МСК).
// Отсюда два следствия для клиента:
//   - **продлений нет**: у аккаунта ОДИН токен (access на 12 часов), истёкший вход
//     заменяется следующим аккаунтом, а не обновляется;
//   - **работоспособность проверяет потребитель — у себя, в своей сети**: не
//     сработал аккаунт ⇒ просто запрашиваем следующий. Вендор режет запросы по IP,
//     поэтому отказ вендора — отдельная причина: аккаунты тут ни при чём, и жчь
//     их впустую нельзя.
//
// Порядок звеньев и отступление от формулировки D-243 (prod-MiniMax вторым звеном)
// разобраны в PR этой нитки: локальный MiniMax берёт аккаунт из ТОГО ЖЕ бесплатного
// пула, что и прод-MiniMax, поэтому при пустом пуле второе звено всё равно не
// ответило бы; а пока клиент держит claim, серверный воркер такую строку не берёт —
// иначе ответили бы оба.

import type { AiChatLocalCause, AiChatLocalStatus } from '@matricarmz/shared';
import { MENU_TAB_LABELS, accessSectionForMenuTab } from '@matricarmz/shared';

import { clearCredential, materializeRuntimeCredential, readCredentialState, profileDirs, readDeadAccountIds, rememberDeadAccount, writeCredential, type AgentProfile, type StoredCredential } from './agentProfile.js';
import { runAgent, type AgentActionBrief } from './agentRunner.js';
import { agentToolsForSection } from './agentTools/registry.js';
import { loadLocalMiniMaxConfig, localSafeStorage, type LocalMiniMaxConfig } from './config.js';
import { callDeepSeek } from './deepseekClient.js';
import { KarmanPoolClient } from './karmanPool.js';
import type { SafeStorageLike } from './roomToken.js';
import type { LocalDbBridge } from './dbBridge.js';
import type { ActionBridge } from './actionBridge.js';

/** Звено цепочки, которым посчитан ответ на клиенте. */
export type LocalAnswerSource = 'local_minimax' | 'deepseek_client';

export type LocalAnswerOutcome =
  | { ok: true; source: LocalAnswerSource; answer: string }
  /**
   * Отказ звена: причина машинным кодом (её читает домен), текст — для инженера.
   */
  | { ok: false; reason: string; message: string; cause?: AiChatLocalCause };

export type LocalMiniMaxEngineDeps = {
  config?: LocalMiniMaxConfig;
  pool?: KarmanPoolClient;
  run?: typeof runAgent;
  deepseek?: typeof callDeepSeek;
  bridge?: LocalDbBridge | null;
  /** Канал действий агента (отдельный канал: мост к базе остаётся read-only). */
  actionBridge?: ActionBridge | null;
  /**
   * Шифрование секретов машины (safeStorage/DPAPI).
   *
   * Токен-стор профиля лежит под ним; без него секрет на диск не кладётся вовсе
   * (fail-closed). По умолчанию — настоящий `safeStorage` из главного процесса.
   */
  storage?: SafeStorageLike | null;
  now?: () => number;
  /** Идентификатор клиента в аудите «Кармана» — «Карман» клиентов внутри комнаты не различает. */
  area?: string;
  /**
   * Раздел, из которого оператор пришёл (ключ меню: `engines`, `production_program`, …).
   *
   * НУЖЕН ДЛЯ ДВУХ ВЕЩЕЙ: список действий в промпте прогона — модель получает описание
   * действий СВОЕГО модуля; и гейт раздела — общее действие выполняется под правом и
   * правилом того раздела, где оператор работает.
   */
  section?: string | null;
};

/** Шифрование секретов: из зависимостей (тесты) или настоящее safeStorage машины. */
function storageOf(deps: LocalMiniMaxEngineDeps): SafeStorageLike | null {
  return deps.storage !== undefined ? deps.storage : localSafeStorage();
}

/**
 * Access живёт ~12 ч. Продлений нет (контракт «Кармана» от 15.12.2026): вход,
 * который скоро истечёт, не «обновляем», а заменяем — берём следующий аккаунт по
 * кругу. Запас — на время прогона, чтобы отказ не пришёл молча посреди вопроса.
 */
const CREDENTIAL_EXPIRY_MARGIN_MS = 5 * 60 * 1000;

/**
 * Бюджет ожидания оператора.
 *
 * Прогон агента — до 6 минут (`agentRunner.ts`), и он может повториться после
 * смены аккаунта. Два перебора — это до 12 минут ожидания, а вопрос может
 * посчитать сервер. Поэтому свежий аккаунт берём только пока есть время; дальше
 * вопрос отпускается серверу (промт КАРМАНА #176, п. 3).
 */
const LOCAL_ANSWER_BUDGET_MS = 9 * 60 * 1000;

/**
 * Давний отказ протухает.
 *
 * Строка статуса живёт до перезапуска, а «аккаунтов нет» через час — уже неправда.
 * Поэтому отказ старше TTL теряет причину: «считает сервер» остаётся правдой, а
 * выдуманная причина — нет. Заодно оживает локальный claim: после одного отказа
 * клиент не должен молчать до перезапуска.
 */
const FAILURE_TTL_MS = 15 * 60 * 1000;

/**
 * Причины пустоты пула — ровно те коды, что шлёт «Карман».
 *
 * Своя копия словаря расходится молча, и тогда третья причина («все кандидаты
 * отбракованы») не сойдётся никогда, а оператор всё время видит «свободных
 * аккаунтов нет» (ADR-0011). Эталон — серверный словарь причин.
 *
 * `accounts_exhausted` — в окне суток (05:00 → 05:00 МСК) все аккаунты уже отданы:
 * до 05:00 брать нечего. Это НЕ «аккаунтов нет вообще» — в 05:00 они вернутся.
 */
const POOL_EMPTY_CAUSES = new Set<string>([
  'no_free_accounts',
  'no_tokens_ready',
  'no_handable_accounts',
  'accounts_exhausted',
]);

/** Признаки того, что вход протух и запись токен-стора надо переписать. */
const AUTH_FAILURE_MARKERS = [
  'token has expired',
  'expired_token',
  'invalid_grant',
  'authentication error',
  'stored oauth credential record is invalid',
  'credential record is invalid',
  'credentialrecordcorrupt',
  // Рантайм пишет «не залогинен» в stderr прогона, а не в сообщение результата:
  // без этого признака клиент не брал бы свежий аккаунт, а молчал бы «агент упал».
  'sign in to minimax',
  'auth.login_required',
];

/**
 * Признаки того, что на аккаунте кончились очки.
 *
 * Это ОТДЕЛЬНЫЙ класс от отказа во входе: аккаунт живой, а баланс ноль — и
 * «insufficient balance (1008)» приходит от модели, а не от рантайма. Продлевать
 * такой аккаунт бессмысленно (баланс сам не появится), а вот следующий — можно.
 *
 * Набор — как у серверного воркера (`backend-api/src/minimaxWorker/server.ts`) и
 * «Сарафана» (`modules/minimax_engine.py`): свой список разошёлся бы с ними молча,
 * и тогда одна и та же поломка на клиенте и на сервере выглядела бы по-разному.
 */
const QUOTA_FAILURE_MARKERS = [
  'insufficient balance',
  'insufficient_balance',
  'insufficient quota',
  'insufficient_quota',
  'available balance',
  'credits exhausted',
  'free usage limit',
  'usage limit',
  'quota exceeded',
  'out of budget',
  'quota',
  '50110',
  '余额不足',
  '额度不足',
];

/**
 * Весь текст отказа: сообщение, код и stderr прогона.
 *
 * Рантайм пишет причину в stderr, а результат несёт общий текст («локальный агент
 * не вернул результат») ⇒ смотреть только на сообщение — значит не увидеть отказ
 * вовсе (живой прогон 28.11.2026).
 */
function failureText(attempt: { reason?: string; message?: string; details?: unknown }): string {
  const stderr = String((attempt?.details as { stderr?: unknown } | undefined)?.stderr ?? '');
  return `${attempt?.reason ?? ''} ${attempt?.message ?? ''} ${stderr}`.toLowerCase();
}

/** Отказ во входе — и в сообщении результата, и в stderr прогона. */
function isAuthFailure(attempt: { reason?: string; message?: string; details?: unknown }): boolean {
  const text = failureText(attempt);
  return AUTH_FAILURE_MARKERS.some((marker) => text.includes(marker));
}

/** Кончились очки на аккаунте: вход живой, баланса нет. */
function isQuotaFailure(attempt: { reason?: string; message?: string; details?: unknown }): boolean {
  const text = failureText(attempt);
  return QUOTA_FAILURE_MARKERS.some((marker) => text.includes(marker));
}

/**
 * Признаки того, что отказ — от вендора, а не от аккаунта.
 *
 * Вендор (MiniMax) режет запросы по IP: с одной сети проходит, с другой — 429 или
 * 5xx (живой случай 15.12.2026 у «Кармана»: 25 ответов 429 подряд при полном
 * пуле). Аккаунт тут ни при чём, и следующий не поможет: поэтому клиент не жжёт
 * аккаунты впустую, а честно говорит «поставщик не отвечает».
 *
 * ⚠️ Набор — как у серверного воркера (`backend-api/src/minimaxWorker/server.ts`):
 * свой список разошёлся бы с ним молча, и одна и та же поломка выглядела бы на
 * клиенте и на сервере по-разному.
 *
 * ⚠️ Проверка идёт ПОСЛЕ проверок аккаунта (вход, баланс): там следующий помогает.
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

/** Отказ от вендора: сеть или IP-лимит, а не аккаунт. */
function isVendorFailure(attempt: { reason?: string; message?: string; details?: unknown }): boolean {
  const text = failureText(attempt);
  return VENDOR_FAILURE_MARKERS.some((marker) => text.includes(marker));
}

/**
 * Детали отказа — в лог клиента.
 *
 * Оператору они не помогут, инженеру нужны: без stderr отказ выглядит как
 * «локальный агент отказал», и живой прогон 30.11.2026 не показал, что на самом
 * деле кончились шаги (limit_exceeded).
 */
function agentDetail(attempt: { details?: unknown }): string {
  const details = attempt.details as { stderr?: unknown; status?: unknown } | undefined;
  const status = details?.status ? ` status=${String(details.status)}` : '';
  const stderr = String(details?.stderr ?? '').trim();
  return `${status}${stderr ? ` stderr=${stderr}` : ''}`;
}

/** Причина пустоты пула → код причины для оператора; иначе null. */
function poolEmptyCause(reason: string | null | undefined): AiChatLocalCause | null {
  if (!reason) return null;
  return POOL_EMPTY_CAUSES.has(reason) ? (reason as AiChatLocalCause) : null;
}

let lastState: { state: AiChatLocalStatus['state']; cause: AiChatLocalCause | null; at: number } = {
  state: 'off',
  cause: null,
  at: 0,
};

/**
 * Запомнить состояние звена.
 *
 * В состоянии — ТОЛЬКО коды: что показывать оператору, решает домен. Подробности
 * (ответ сервера, код, причина отказа) уходят в лог клиента — туда, где их и
 * разбирают, а не в строку статуса перед оператором.
 */
function setState(state: AiChatLocalStatus['state'], cause: AiChatLocalCause | null, at: number): void {
  lastState = { state, cause, at };
}

/** Статус локального звена для строки в панели ИИваныча. */
export function getLocalLinkStatus(deps: LocalMiniMaxEngineDeps = {}): AiChatLocalStatus {
  const config = deps.config ?? loadLocalMiniMaxConfig();
  if (!config.configured) {
    // Причина — из конфига, а не всегда «не настроен»: нет ФАЙЛОВ модуля — это
    // «расчёт на этом компьютере не работает» (настроить нечего), а нет токена
    // комнаты — «не настроен» (включить может владелец).
    return { state: 'off', cause: config.cause ?? 'not_configured', configured: false };
  }
  const now = deps.now?.() ?? Date.now();
  const failure = lastState.state === 'broken' || lastState.state === 'no_accounts';
  if (failure && now - lastState.at > FAILURE_TTL_MS) {
    // Давний отказ: «считает сервер» — правда, «аккаунтов нет» — уже нет.
    return { state: 'off', cause: null, configured: true };
  }
  return { state: lastState.state, cause: lastState.cause, configured: true };
}

function profileOf(config: LocalMiniMaxConfig): AgentProfile {
  return profileDirs(config.profileDir);
}

function poolOf(config: LocalMiniMaxConfig, deps: LocalMiniMaxEngineDeps): KarmanPoolClient {
  if (deps.pool) return deps.pool;
  const runtime = config.runtime!;
  return new KarmanPoolClient({
    baseUrl: runtime.karmanUrl,
    token: runtime.karmanToken,
    project: runtime.project,
    area: deps.area ?? 'matricarmz-client',
  });
}

type CredentialResult =
  | { ok: true; credential: { accessToken: string; expiresAtMs: number; accountId?: number } }
  | { ok: false; reason: string; cause: AiChatLocalCause; message: string };

/**
 * Живой вход в аккаунт. Claim ленивый: если вход ещё живой — новый аккаунт не берём.
 * Иначе берём один аккаунт у «Кармана» и пишем его в профиль.
 */
async function ensureCredential(
  config: LocalMiniMaxConfig,
  deps: LocalMiniMaxEngineDeps,
  now: number,
): Promise<CredentialResult> {
  const profile = profileOf(config);
  const storage = storageOf(deps);
  const state = readCredentialState(profile, storage);
  if (state.status === 'unreadable') {
    // Молчать здесь нельзя: запись есть, а токен в ней не читается. Говорим в лог
    // (оператору — код причины) и берём свежий аккаунт: профиль обязан остаться
    // рабочим с понятной ошибкой, а не «забыться».
    console.warn('[local-minimax] вход в профиле агента не читается:', state.reason, '— берём свежий аккаунт');
  }
  const existing = state.status === 'ready' ? state.credential : null;
  if (existing && existing.expiresAtMs - now > CREDENTIAL_EXPIRY_MARGIN_MS) {
    return { ok: true, credential: existing };
  }
  const pool = poolOf(config, deps);
  // Мёртвые (кончившиеся очками) в выдачу не идут: «Карман» в окне суток их и не
  // отдаст, но список остаётся страховкой — иначе можно сесть на тот же id, на
  // котором баланса нет.
  const offer = await pool.available(readDeadAccountIds(profile));
  if (!offer.ok) {
    return {
      ok: false,
      reason: offer.reason,
      cause: 'pool_unavailable',
      message: offer.message,
    };
  }
  if (!offer.value.account || !offer.value.accessToken) {
    // Причина пустоты — конкретный случай (нет свободных / нет готовых / нет
    // пригодных), а не «аккаунты кончились на сегодня». Различие доезжает до
    // оператора — но только когда работать нечем.
    const reason = offer.value.reason ?? 'no_free_accounts';
    return {
      ok: false,
      reason,
      cause: poolEmptyCause(reason) ?? 'no_free_accounts',
      message: `пул аккаунтов пуст (${reason})`,
    };
  }
  const credential = {
    accessToken: offer.value.accessToken,
    expiresAtMs: offer.value.expiresAtMs ?? now + 8 * 60 * 60 * 1000,
    accountId: offer.value.account.id,
  };
  writeCredential(profile, credential, storage);
  return { ok: true, credential };
}

/**
 * Посчитать ответ локально. Порядок: локальный MiniMax → DeepSeek с клиента.
 * Любая неудача звена — это честный отказ с причиной, а не тишина.
 */
export async function answerQuestionLocally(
  question: string,
  deps: LocalMiniMaxEngineDeps = {},
): Promise<LocalAnswerOutcome> {
  const config = deps.config ?? loadLocalMiniMaxConfig();
  const now = deps.now?.() ?? Date.now();
  if (!config.configured || !config.runtime) {
    // Что именно не готово — в лог: это часть машины, не забота оператора.
    const cause = config.cause ?? 'not_configured';
    console.warn('[local-minimax] модуль не готов:', cause, config.reason);
    setState('off', cause, now);
    return { ok: false, reason: cause, message: config.reason, cause };
  }
  const runtime = config.runtime;
  const profile = profileOf(config);
  const run = deps.run ?? runAgent;
  const deepseek = deps.deepseek ?? callDeepSeek;
  const nowMs = (): number => deps.now?.() ?? Date.now();

  // РАЗДЕЛ ОПЕРАТОРА. Из него — и список действий для модели, и гейт раздела для
  // общих инструментов («скопировать», «подготовить данные для вывода»).
  const sectionKey = String(deps.section ?? '').trim();
  const accessSection = accessSectionForMenuTab(sectionKey);
  const sectionTitle = (MENU_TAB_LABELS as Record<string, string>)[sectionKey] ?? null;
  const actions: AgentActionBrief[] = agentToolsForSection(accessSection).map((tool) => ({
    name: tool.id,
    descriptionRu: tool.descriptionRu,
    requiresConfirm: Boolean(tool.confirm),
  }));

  const credential = await ensureCredential(config, deps, now);
  if (!credential.ok) {
    const empty = poolEmptyCause(credential.cause) !== null;
    setState(empty ? 'no_accounts' : 'broken', credential.cause, now);
    // Подробность — в лог клиента: оператору она не поможет, инженеру нужна.
    console.warn('[local-minimax] вход в аккаунт не получен:', credential.reason, credential.message);
    return { ok: false, reason: credential.reason, message: credential.message, cause: credential.cause };
  }

  setState('working', null, now);
  const dbMcp = deps.bridge
    ? {
        name: 'matrica-db',
        command: runtime.nodePath,
        args: [runtime.dbMcpPath],
        env: { MATRICA_DB_PIPE: deps.bridge.pipePath, MATRICA_DB_TOKEN: deps.bridge.token },
      }
    : null;
  // Действия агента — отдельный MCP-сервер и отдельный канал: чтение базы и
  // действия программы не смешиваются (решение владельца, промт КАРМАНА #176).
  const actionsMcp = deps.actionBridge
    ? {
        name: 'matrica-actions',
        command: runtime.nodePath,
        args: [runtime.actionsMcpPath],
        env: {
          MATRICA_ACTIONS_PIPE: deps.actionBridge.pipePath,
          MATRICA_ACTIONS_TOKEN: deps.actionBridge.token,
          // Раздел прогона: по нему приложение отдаёт модели действия ЕЁ модуля
          // и проверяет раздел общего действия.
          MATRICA_ACTIONS_SECTION: sectionKey,
        },
      }
    : null;

  /**
   * Вход, с которым идёт текущий прогон: он меняется при подмене аккаунта.
   *
   * Рантайм MiniMax Code читает токен-стор сам и требует `accessToken` непустой
   * строкой — шифрованную обёртку он считает битой записью. Поэтому на время
   * прогона клиент кладёт в файл открытое значение, а после прогона убирает его
   * обратно под safeStorage: в покое на диске лежит только обёртка.
   */
  let currentCredential: StoredCredential = credential.credential;

  const runOnce = async () => {
    const view = materializeRuntimeCredential(profile, currentCredential, storageOf(deps));
    try {
      return await run({
        mcodePath: runtime.mcodePath,
        nodePath: runtime.nodePath,
        profile,
        workspaceDir: config.workspaceDir,
        question,
        sectionTitle,
        actions,
        dbMcp,
        actionsMcp,
      });
    } finally {
      view.release();
    }
  };

  let attempt = await runOnce();
  /** Пул оказался пуст уже во время перебора — оператору важна именно эта причина. */
  let emptyCause: AiChatLocalCause | null = null;
  /** Очки кончились — это видно оператору отдельной причиной, а не «модуль сломан». */
  let quotaCause = false;
  const pool = poolOf(config, deps);
  /** Аккаунт, на котором сейчас идёт работа: он меняется при подмене. */
  let currentAccountId = credential.credential.accountId;

  /**
   * Взять свежий аккаунт у пула и повторить задание.
   *
   * Мёртвые (кончившиеся очками или отказавшие во входе) в выдачу не идут — иначе
   * «Карман» отдаст тот же id снова, и мы опять получим «insufficient balance»
   * (живой факт 16.11: 69 → 70 → 71 подряд, у каждого баланс ноль).
   */
  const takeFresh = async (): Promise<void> => {
    const offer = await pool.available(readDeadAccountIds(profile));
    if (!offer.ok) {
      console.warn('[local-minimax] свежий аккаунт не взят:', offer.reason, offer.message);
      return;
    }
    if (!offer.value.account || !offer.value.accessToken) {
      emptyCause = poolEmptyCause(offer.value.reason) ?? 'no_free_accounts';
      return;
    }
    if (currentAccountId && offer.value.account.id === currentAccountId) {
      // Тот же аккаунт выдали снова — крутиться на нём бессмысленно.
      console.warn('[local-minimax] пул вернул тот же аккаунт — дальше не крутимся');
      return;
    }
    // Прежний аккаунт не годится (вход отказал или очки кончились) — запоминаем,
    // чтобы пул не отдал его снова ни в этом окне, ни после перезапуска клиента.
    if (currentAccountId) rememberDeadAccount(profile, currentAccountId);
    currentAccountId = offer.value.account.id;
    currentCredential = {
      accessToken: offer.value.accessToken,
      expiresAtMs: offer.value.expiresAtMs ?? now + 8 * 60 * 60 * 1000,
      accountId: offer.value.account.id,
    };
    writeCredential(profile, currentCredential, storageOf(deps));
    attempt = await runOnce();
  };

  if (!attempt.ok && isAuthFailure(attempt)) {
    // Вход отказал — свой аккаунт больше не годится. Продлений нет (контракт
    // «Кармана» от 15.12.2026: у аккаунта ОДИН токен), поэтому берём СВЕЖИЙ
    // аккаунт у пула и доводим задание (промт #176, п. 3). Ограничения: не крутимся
    // на том же аккаунте, успеваем в бюджет ожидания.
    if (nowMs() - now < LOCAL_ANSWER_BUDGET_MS) {
      await takeFresh();
    }
    // Отказавший вход в профиле не оставляем: следующий вопрос не должен
    // переиспользовать мёртвый токен (иначе клиент до перезапуска молчит).
    if (!attempt.ok && isAuthFailure(attempt)) {
      clearCredential(profile);
    }
  }

  // Отказ по квоте: аккаунт ЖИВ, но очки на нём кончились. Продлевать его
  // бессмысленно — баланс не появится, — а вот следующий аккаунт может годный.
  // Без этой ветки клиент сидел бы на мёртвом аккаунте до перезапуска: токен
  // живой ещё часами, и каждый следующий вопрос падал бы так же.
  if (!attempt.ok && isQuotaFailure(attempt)) {
    quotaCause = true;
    if (currentAccountId) rememberDeadAccount(profile, currentAccountId);
    // Мёртвый вход в профиле не оставляем: следующий вопрос берёт другой аккаунт.
    clearCredential(profile);
    if (nowMs() - now < LOCAL_ANSWER_BUDGET_MS) {
      await takeFresh();
    }
  }

  if (attempt.ok) {
    setState('ready', null, nowMs());
    return { ok: true, source: 'local_minimax', answer: attempt.answer };
  }

  // Локальный MiniMax не справился — клиент пробует свой DeepSeek.
  if (runtime.deepseekApiKey) {
    const fallback = await deepseek({ apiKey: runtime.deepseekApiKey, question });
    if (fallback.ok) {
      setState('ready', null, nowMs());
      return { ok: true, source: 'deepseek_client', answer: fallback.answer };
    }
    console.warn('[local-minimax] резерв с клиента не ответил:', fallback.reason, fallback.message);
  }

  // Работать нечем: оператору — одно понятное сообщение (слова — в домене), подробность — в лог.
  console.warn('[local-minimax] локальный агент не ответил:', attempt.reason, attempt.message, agentDetail(attempt));
  // Причина пустоты пула важнее прочих: «аккаунтов нет» — это ёмкость, а «кончилась
  // квота» — свойства выданного аккаунта (brain G619: это разные причины).
  // Отказ вендора — тоже своя причина: аккаунт выдан, а сеть до вендора не прошла.
  //
  // ⚠️ Порядок тот же, что у серверного воркера (`backend-api/src/minimaxWorker/server.ts`):
  // отказ аккаунта (во входе или по балансу) — это про аккаунт, и там следующий
  // помогает. Отказ вендора засчитывается только когда дело не в аккаунте —
  // иначе «HTTP 500 … token has expired» уехал бы в «вендор не отвечает».
  const vendorCause =
    !attempt.ok && !isAuthFailure(attempt) && !isQuotaFailure(attempt) && isVendorFailure(attempt);
  const cause: AiChatLocalCause =
    emptyCause ?? (quotaCause ? 'quota_exhausted' : vendorCause ? 'vendor_unavailable' : 'module_failed');
  setState(emptyCause ? 'no_accounts' : 'broken', cause, nowMs());
  return { ok: false, reason: attempt.reason, message: attempt.message, cause };
}
