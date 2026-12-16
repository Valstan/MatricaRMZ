// Асинхронный AI-чат (ИИваныч): статусы очереди вопросов и лимит на пользователя.
// Расписание облачной рутины отсюда снято вместе с самой рутиной (D-024): сервер
// отвечает прямым вызовом нейросети, поэтому «когда ответит» больше не вычисляется —
// ответ идёт сразу, а прогресс виден по статусу вопроса.

export const AI_CHAT_MAX_QUESTIONS_PER_HOUR = 5;

export type AiChatRequestStatus = 'pending' | 'processing' | 'answered' | 'escalated' | 'rejected';

/**
 * Какое звено цепочки посчитало ответ.
 *
 * - `engine` — движок завода на проде (MiniMax-воркер, D-243);
 * - `deepseek` — платный DeepSeek на проде: последнее страховочное звено;
 * - `local_minimax` — локальный MiniMax на машине оператора (D-243/D-244);
 * - `deepseek_client` — DeepSeek, вызванный прямо с машины оператора (ключ клиентский).
 */
export type AiChatAnswerSource = 'engine' | 'deepseek' | 'local_minimax' | 'deepseek_client';

/** Источники, которые пишет клиент своим локальным звеном (сервер их не пишет). */
export const CLIENT_ANSWER_SOURCES: readonly AiChatAnswerSource[] = ['local_minimax', 'deepseek_client'];

export function isClientAnswerSource(source: string | null | undefined): source is AiChatAnswerSource {
  return !!source && (CLIENT_ANSWER_SOURCES as readonly string[]).includes(source);
}

export const AI_CHAT_STATUS_LABELS: Record<AiChatRequestStatus, string> = {
  pending: '⏳ ожидает ответа',
  processing: '🤔 ИИваныч думает',
  answered: '✅ отвечен',
  escalated: '⚠️ на рассмотрении',
  rejected: '🚫 отклонён',
};

/** Вопрос ещё в работе — клиент показывает «думает» и опрашивает чаще обычного. */
export function isAiChatInFlight(status: AiChatRequestStatus): boolean {
  return status === 'pending' || status === 'processing';
}

/** Строка ai_chat_requests в форме клиента (camelCase, как в SQLite-реплике). */
export type AiChatRequestItem = {
  id: string;
  userId: string;
  username: string;
  questionText: string;
  questionFileJson: string | null;
  status: AiChatRequestStatus;
  answerText: string | null;
  answerFilesJson: string | null;
  answeredAt: number | null;
  escalationNote: string | null;
  verdictText: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  /**
   * Какое звено цепочки посчитало ответ (`answer_source` из строки).
   * Приходит серверу и всем клиентам: `engine` — движок завода, `deepseek` —
   * последнее звено, `local_minimax` — локальный MiniMax на машине оператора,
   * `deepseek_client` — DeepSeek, вызванный с машины оператора. null — строка
   * ещё не отвечена, отвечена человеком или отвечена до появления поля.
   */
  serverAnswerSource?: AiChatAnswerSource | null;
};

/**
 * Пометка источника ответа для оператора. Локальное звено на клиенте появилось
 * 22.11.2026 (D-243/D-244): ответ может посчитать этот компьютер, резерв с
 * этого компьютера или сервер.
 */
export function formatAiChatAnswerSourceLabel(item: Pick<AiChatRequestItem, 'serverAnswerSource'>): string {
  if (item.serverAnswerSource === 'local_minimax') return 'считал этот компьютер';
  if (item.serverAnswerSource === 'deepseek_client') return 'считал резерв с этого компьютера';
  if (item.serverAnswerSource === 'engine') return 'считал движок завода';
  if (item.serverAnswerSource === 'deepseek') return 'считал резервный движок';
  return 'считал сервер';
}

/**
 * Состояние локального звена на машине оператора — для строки статуса в панели.
 *
 * - `off` — модуль не настроен (нет токена/рантайма): считает сервер;
 * - `ready` — модуль готов, аккаунт пула есть;
 * - `working` — модуль сейчас считает ответ;
 * - `no_accounts` — пул аккаунтов исчерпан (это ёмкость, а не поломка);
 * - `broken` — модуль настроен, но не работает (сломан рантайм/профиль).
 *
 * Красный в этой строке НЕ значит «ИИваныч недоступен»: красный — это «не отвечает
 * никто» (см. `AI_CHAT_ENGINE_UNAVAILABLE_LINE`). Отказ локального звена — синяя
 * строка «считает сервер»: вопрос отпускается в очередь, и его считает сервер.
 */
export type AiChatLocalLinkState = 'off' | 'ready' | 'working' | 'no_accounts' | 'broken';

/**
 * Причина, по которой считает сервер, — МАШИННЫМ КОДОМ.
 *
 * Слова оператору живут здесь (`AI_CHAT_LOCAL_CAUSE_TEXT`), а не в движке и не в
 * панели: иначе текст размножается по трём местам, и служебные слова («агент»,
 * «Карман», «токен») доезжают до экрана оператора (промт КАРМАНА #176, пп. 3–4).
 *
 * Коды пустоты совпадают с тем, что шлёт «Карман» (контракт выдачи от 15.12.2026):
 * `no_free_accounts` · `no_tokens_ready` · `no_handable_accounts` ·
 * `accounts_exhausted`. Своя копия словаря расходится молча, и тогда третья
 * причина не сойдётся никогда, а оператор всё время видит «свободных аккаунтов
 * нет» (ADR-0011).
 *
 * ⚠️ `vendor_unavailable` — причина НЕ от «Кармана»: выдача к вендору не ходит и
 * такой код не отдаёт. Это наша причина: **вендор (MiniMax) не ответил с этой
 * машины** — сеть или IP-лимит вендора. Аккаунт при этом выдан.
 */
export type AiChatLocalCause =
  | 'not_configured'
  | 'no_free_accounts'
  | 'no_tokens_ready'
  | 'no_handable_accounts'
  /** В окне суток (05:00 → 05:00 МСК) все аккаунты уже отданы: до 05:00 нечего брать. */
  | 'accounts_exhausted'
  /** Вендор (MiniMax) не ответил с этой машины: аккаунт выдан, а сеть не прошла. */
  | 'vendor_unavailable'
  | 'pool_unavailable'
  | 'quota_exhausted'
  | 'module_failed';

export type AiChatLocalStatus = {
  state: AiChatLocalLinkState;
  /** Причина машинным кодом; null — причина неизвестна или уже неактуальна. */
  cause: AiChatLocalCause | null;
  /** Токен комнаты «Кармана» на месте — иначе звено не включится. */
  configured: boolean;
};

export const AI_CHAT_LOCAL_STATE_LABELS: Record<AiChatLocalLinkState, string> = {
  off: '🔵 считает сервер',
  ready: '🟢 считает этот компьютер',
  working: '🟡 считает этот компьютер',
  no_accounts: '🟠 считает сервер',
  broken: '🔵 считает сервер',
};

/** Слова оператору по причине — одной строкой, без кодов и служебных слов. */
export const AI_CHAT_LOCAL_CAUSE_TEXT: Record<AiChatLocalCause, string> = {
  not_configured: 'расчёт на этом компьютере не настроен',
  no_free_accounts: 'бесплатных аккаунтов не осталось',
  no_tokens_ready: 'аккаунты есть, но входы в них ещё не готовы — подождите',
  no_handable_accounts: 'подходящих аккаунтов не нашлось — попробуем позже',
  accounts_exhausted: 'на сегодня аккаунты закончились — вернутся в 05:00',
  vendor_unavailable: 'поставщик не отвечает — попробуем позже',
  pool_unavailable: 'сервис аккаунтов недоступен',
  quota_exhausted: 'аккаунты есть, но баланса на них нет',
  module_failed: 'расчёт на этом компьютере не работает',
};

/** Слова оператору, когда причина неизвестна или протухла. */
export const AI_CHAT_LOCAL_STATE_TEXT: Record<AiChatLocalLinkState, string> = {
  off: 'этот компьютер сейчас не считает',
  ready: 'ИИваныч на связи',
  working: 'считает ответ',
  no_accounts: 'бесплатных аккаунтов не осталось',
  broken: 'расчёт на этом компьютере не работает',
};

/** Подсказка (title) по причине — тоже из дома. */
const AI_CHAT_LOCAL_CAUSE_TITLE: Record<AiChatLocalCause, string> = {
  not_configured: 'Отвечает сервер — этот компьютер считать не умеет',
  no_free_accounts: 'Аккаунты закончились, новых пока нет',
  no_tokens_ready: 'Аккаунты есть, но входы в них ещё не готовы — подождите',
  no_handable_accounts: 'Подходящих аккаунтов не нашлось — попробуем позже',
  accounts_exhausted: 'На сегодня аккаунты закончились — вернутся в 05:00',
  vendor_unavailable: 'Поставщик не отвечает — попробуем позже',
  pool_unavailable: 'Отвечает сервер',
  quota_exhausted: 'Аккаунты без баланса закончились',
  module_failed: 'Отвечает сервер',
};

/** Строка статуса: кто считает + чем это кончилось, если кончилось. */
export type AiChatLocalLine = { label: string; text: string; title: string };

/**
 * Строка статуса собирается ТОЛЬКО здесь: панель не сочиняет своих слов (устав
 * «не второй экземпляр правила»). Внутренних подробностей в строке нет по
 * устройству — причину несёт код, а не текст.
 */
export function aiChatLocalStatusLine(status: AiChatLocalStatus): AiChatLocalLine {
  const label = AI_CHAT_LOCAL_STATE_LABELS[status.state];
  if (status.state === 'ready') {
    return { label, text: AI_CHAT_LOCAL_STATE_TEXT.ready, title: '' };
  }
  if (status.state === 'working') {
    return { label, text: AI_CHAT_LOCAL_STATE_TEXT.working, title: 'Отвечает этот компьютер' };
  }
  // Локальное звено НАСТРОЕНО, но ещё не считало: вопрос посчитает этот компьютер
  // (клиент забирает вопрос в работу и отвечает сам). Слова «считает сервер» тут
  // были бы неправдой: сервер отвечает, только если локальная попытка не вышла.
  if (status.state === 'off' && status.configured) {
    return { label: '🟢 считает этот компьютер', text: 'ИИваныч на связи', title: 'Этот компьютер считает вопросы сам' };
  }
  const cause = status.cause;
  const text = cause ? AI_CHAT_LOCAL_CAUSE_TEXT[cause] : AI_CHAT_LOCAL_STATE_TEXT[status.state];
  const title = cause ? AI_CHAT_LOCAL_CAUSE_TITLE[cause] : '';
  return { label, text, title };
}

/**
 * Красная строка «ИИваныч сейчас недоступен» — только когда не ответит НИКТО.
 *
 * Серверный движок может быть не готов (DeepSeek сервера выключен), а локальное
 * звено — настроено: тогда вопрос посчитает этот компьютер, и красная строка была
 * бы враньём (живой прогон 30.11.2026 на стенде: сервер без ИИ, локальный модуль
 * настроен — панель писала «ИИваныч сейчас недоступен»).
 *
 * Правило живёт здесь, а не в панели: иначе «кто ответит» разъезжается по двум
 * местам (устав «не второй экземпляр правила»).
 */
export function aiChatEngineUnavailableLine(input: {
  /** Готов ли серверный движок (null — ещё не спросили). */
  engineReady: boolean | null | undefined;
  /** Состояние локального звена на машине оператора. */
  local: AiChatLocalStatus | null | undefined;
}): AiChatLocalLine | null {
  if (input.engineReady !== false) return null;
  if (input.local?.configured) return null;
  return AI_CHAT_ENGINE_UNAVAILABLE_LINE;
}

/** Строка «не отвечает никто» — единственное честное красное в панели. */
export const AI_CHAT_ENGINE_UNAVAILABLE_LINE: AiChatLocalLine = {
  label: '🔴 ИИваныч сейчас недоступен',
  text: 'вопрос сохранится и будет обработан позже',
  title: 'Сервер не может принять вопрос прямо сейчас — вопрос сохранится и будет обработан позже',
};

/** Состояние движка ИИваныча, как его видит сервер (роут `/ai-chat/meta`). */
export type AiChatEngineMeta = {
  /** Ключ движка настроен и ИИваныч включён — можно обещать ответ «прямо сейчас». */
  ready: boolean;
};

export type AiChatMetaResult = ({ ok: true } & AiChatEngineMeta) | { ok: false; error: string };
