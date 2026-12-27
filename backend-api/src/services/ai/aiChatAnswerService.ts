// Прямой движок ИИваныча (D-024): сервер сам отвечает на вопросы ai_chat_requests
// через API нейросети, без облачной рутины. Вопрос приезжает push'ем клиента, воркер
// подхватывает его в ближайший тик (2 с), помечает `processing` — клиент видит
// «ИИваныч думает» — и пишет ответ тем же ledger-путём, что писала рутина.
//
// Почему воркер, а не обработка прямо в push-транзакции: ответ идёт минуты и ходит
// в БД тулами, держать на нём транзакцию синка нельзя. Фоновые джобы крутятся только
// на primary-инстансе (shouldRunBackgroundJobs), поэтому гонки двух воркеров нет;
// внутрипроцессная защита — единственный тик в полёте плюс реклейм зависших строк.
import { and, asc, desc, eq, gt, isNotNull, isNull, lt, or } from 'drizzle-orm';

import { getEffectivePermissionsForUser } from '../../auth/permissions.js';
import { db } from '../../database/db.js';
import { aiChatMeta, aiChatRequests } from '../../database/schema.js';
import { describeError, logError, logInfo } from '../../utils/logger.js';
import {
  getAiChatActor,
  notifySuperadminEscalation,
  nowMs,
  personLabelForLogin,
  questionFileHref,
  uploadAnswerBuffer,
  writeAiChatRow,
  type AiChatActor,
} from './aiChatWriteService.js';
import { AI_ENABLED, AI_MODEL_ANALYTICS, truncate } from './common.js';
import {
  callLlmWithTools,
  getLlmProvider,
  isLlmConfigured,
  isLlmMisconfigured,
  type LlmToolUse,
  type SystemBlock,
} from './llmProvider.js';
import {
  ANSWER_COMPACT_TOOL_NAMES,
  FULL_TOOL_NAMES,
  executeTool,
  getToolDefinitions,
  type ToolContext,
} from './llmTools.js';
import { listBridgedRequestIds } from './aiChatHotlineBridgeService.js';
import { buildAnswerWorkbook } from './answerWorkbook.js';
import { buildAnswerDocx } from './answerDocument.js';
import { getLearningNotes } from './aiChatLearningNotes.js';
import {
  IIVANYCH_TOOLS,
  runIivanychTool,
  type IivanychAnswerSide,
} from './iivanychTools.js';

const TICK_MS = Math.max(500, Number(process.env.AI_CHAT_DIRECT_TICK_MS ?? 2_000));
/** Строка зависла в `processing` (рестарт сервера посреди ответа) — вернуть в очередь. */
const STALE_PROCESSING_MS = Math.max(60_000, Number(process.env.AI_CHAT_DIRECT_STALE_MS ?? 10 * 60_000));
const ANSWER_TIMEOUT_MS = Math.max(30_000, Number(process.env.AI_CHAT_ANSWER_TIMEOUT_MS ?? 5 * 60_000));
/**
 * Бюджет пробы баланса. При `MATRICA_AI_PROVIDER=minimax` проба идёт через
 * полноценный прогон агента `mcode` (на проде 8–46 с), а не быстрый пинг API:
 * прежние 15 с объявляли живой воркер мёртвым и держали очередь закрытой до 6 ч
 * (27.12.2026). Воркер ограничивает прогон остатком этого бюджета.
 */
const CREDIT_PROBE_TIMEOUT_MS = Math.max(30_000, Number(process.env.AI_CHAT_CREDIT_PROBE_TIMEOUT_MS ?? 90_000));
const ANSWER_MAX_TOKENS = Math.max(512, Number(process.env.AI_CHAT_ANSWER_MAX_TOKENS ?? 4_000));
// Потолок 12 — жёсткий (MAX_TOOL_STEPS в llmProvider). Дефолт поднят 10 → 12
// после кейса владельца 2026-08-17: сводка по договору обрывалась на «выборка
// не завершилась из-за исчерпания лимита обращений к инструментам», причём
// половину шагов съедали безрезультатные поиски. Оборванный ответ всё равно
// стоит полного набора токенов и вынуждает переспрашивать — то есть экономии
// на низком дефолте не было.
export const ANSWER_MAX_STEPS = Math.max(1, Math.min(Number(process.env.AI_CHAT_ANSWER_MAX_STEPS ?? 12), 12));
/** Текстовое вложение к вопросу инлайнится в промпт — картинки/офис движок не читает. */
const INLINE_FILE_MAX_BYTES = 200_000;
const INLINE_FILE_EXTENSIONS = ['.txt', '.csv', '.md', '.json', '.log', '.xml', '.yaml', '.yml'];

/**
 * Системный промпт Ииваныча. Экспортирован не для красоты: сторож сверяет, что
 * каждый инструмент, упомянутый тут поимённо, реально есть в меню, которое модель
 * видит. Промпт, зовущий инструмент, которого нет, — тихая поломка: модель либо
 * уходит в эскалацию, либо отвечает «не найдено» там, где всё есть.
 */
export const IIVANYCH_BASE_PROMPT =
  'Ты ИИваныч — помощник работников ремонтно-механического завода в ERP-программе «Матрица РМЗ». ' +
  'Отвечай по-русски, по делу, без воды: сначала прямой ответ, затем при необходимости пояснение. ' +
  'Данные бери ТОЛЬКО из tools (read-only доступ к базе) — не выдумывай числа, названия и функции программы. ' +
  'Пользователи пишут неточно: сокращённые названия, опечатки, внутренний жаргон. ' +
  'Прежде чем сказать «не найдено / не существует» — ОБЯЗАТЕЛЬНО поищи через find_entity (нечёткий поиск). ' +
  'Если запрос неоднозначен или кандидатов несколько — задай пользователю короткий уточняющий вопрос ' +
  'обычным ответом (перечисли найденные варианты); его следующее сообщение придёт с контекстом этого диалога. ' +
  'Когда уточнение раскрыло, что пользователь имел в виду (синоним, сокращение, где лежат данные) — ' +
  'сохрани это одной фразой через save_learning_note, чтобы в следующий раз не переспрашивать. ' +
  'Если данных для точного ответа нет или прав пользователя не хватает — вызови escalate_to_admin, а не гадай. ' +
  'Тебе дан компактный набор инструментов — он покрывает обычные вопросы. Если данных в нём явно не хватает — ' +
  'вызови enable_full_tools (без лишних слов) и получишь расширенный набор; он останется до конца ответа. ' +
  'Отвечай, как только данных хватило: не перебирай варианты запроса и не проверяй одно и то же разными ' +
  'инструментами — каждый лишний вызов стоит оператору времени. ' +
  'Ответ оформляй простым markdown (заголовки, списки, таблицы до ~15 строк). ' +
  'Длинные таблицы отдавай файлом через attach_table. ' +
  'Если задаче пользователя отвечает готовый отчёт программы — зови suggest_report и вставь в ответ строку из поля ' +
  'marker КАК ЕСТЬ, целиком: клиент отрисует её кнопкой «Открыть отчёт», и отчёт откроется с уже подставленными ' +
  'настройками (период, марка, договор, заказчик из вопроса). Маркер не сочиняй и внутрь него ничего не дописывай — ' +
  'испорченная строка откроет отчёт без отбора, и человек об этом не узнает. Словами скажи, что подставлено. ' +
  'К каждому текстовому ответу сервер сам прикладывает документ Word — отдельно собирать его не нужно.';

/**
 * Системные блоки ответа — ровно те, что уходят в прод.
 *
 * В system остаётся только то, что не меняется от ответа к ответу: базовый промпт и
 * правила администратора (их правят руками и редко). Блок правил присутствует ВСЕГДА —
 * при пустых правилах заглушкой: иначе число блоков плавало бы и меняло сериализацию
 * запроса само по себе. Метка кэша стоит на последнем стабильном блоке — это граница
 * префикса для anthropic-пути; DeepSeek кэширует сам и метку игнорирует.
 *
 * Вынесено отдельной функцией, потому что стенд замера (`scripts/measureAnswer.ts`)
 * должен мерить ровно тот запрос, который уходит в прод: свой промпт у стенда рано или
 * поздно разошёлся бы с боевым, и цифры стали бы враньём.
 */
export function buildIivanychSystemBlocks(rulesMd: string | null): SystemBlock[] {
  return [
    { type: 'text', text: IIVANYCH_BASE_PROMPT },
    {
      type: 'text',
      text: rulesMd
        ? `Правила ответов, заданные администратором:\n${rulesMd}`
        : 'Правила ответов, заданные администратором: не заданы.',
      cacheable: true,
    },
  ];
}

const MAX_ATTEMPTS = Math.max(1, Number(process.env.AI_CHAT_ANSWER_MAX_ATTEMPTS ?? 3));

/**
 * Гафф на 402 (счёт закончен у DeepSeek): каждый следующий запрос всё равно
 * ошибки копит, а вопросам логичнее уехать в Телефон (D-111). Строку отпускаем
 * в pending и замолкаем до пробы, но попытки считаем: без счёта вопрос висел бы
 * вечно и человек не узнал бы, что ответа не будет.
 */
function isCreditExhausted(e: unknown): boolean {
  const s = String(e ?? '');
  return /402|Insufficient Balance|invalid_request_error/.test(s) && /balance|402|Insufficient/i.test(s);
}
let creditExhaustedAt = 0;
/**
 * Проба баланса стоит одного настоящего запроса к провайдеру, поэтому пауза между
 * пробами растёт вдвое после каждой неудачи: 5 мин → 10 → 20 … до 6 ч. С фиксированным
 * интервалом проба молотит в пустоту круглосуточно: 25.10 на проде — 430 записей `402`
 * за неделю, ровно 12/час и ночью, при 11 вопросах операторов за те же 7 дней.
 *
 * Три ответа, и разница между ними важна:
 *   `alive`   — счёт жив, можно работать;
 *   `dead`    — провайдер только что подтвердил: денег нет;
 *   `backoff` — мы ещё не пробовали (пауза не вышла), ответа провайдера не было.
 */
type CreditProbe = 'alive' | 'dead' | 'backoff';

const CREDIT_PROBE_BASE_MS = 5 * 60_000;
const CREDIT_PROBE_MAX_MS = 6 * 60 * 60_000;
let creditProbeFailures = 0;

function creditProbeDelayMs(): number {
  return Math.min(CREDIT_PROBE_MAX_MS, CREDIT_PROBE_BASE_MS * 2 ** creditProbeFailures);
}

async function probeCredit(): Promise<CreditProbe> {
  const now = nowMs();
  if (creditExhaustedAt > 0 && now - creditExhaustedAt < creditProbeDelayMs()) return 'backoff';
  try {
    const { callLlm } = await import('./llmProvider.js');
    await callLlm({
      model: AI_MODEL_ANALYTICS,
      system: 'ping',
      user: 'ping',
      scope: 'creditProbe',
      options: { maxTokens: 1, timeoutMs: CREDIT_PROBE_TIMEOUT_MS },
    });
    creditExhaustedAt = 0;
    creditProbeFailures = 0;
    logInfo('ai chat direct: credit probe ok', {}, { critical: true });
    return 'alive';
  } catch (e) {
    creditProbeFailures += 1;
    creditExhaustedAt = now;
    logError('ai chat direct: credit probe failed', {
      ...describeError(e),
      nextProbeInMin: Math.round(creditProbeDelayMs() / 60_000),
    });
    return 'dead';
  }
}

let running = false;
let timer: NodeJS.Timeout | null = null;
const inFlight = new Set<string>();
/** Счётчик неудач на вопрос — чтобы вечно падающий вопрос не крутился в цикле. */
const attempts = new Map<string, number>();

async function getRulesMd(): Promise<string | null> {
  const rows = await db.select().from(aiChatMeta).where(eq(aiChatMeta.key, 'rules_md')).limit(1);
  const value = rows[0]?.value ?? null;
  return value && String(value).trim() ? String(value) : null;
}

function isInlineableFile(name: string): boolean {
  const lower = name.toLowerCase();
  return INLINE_FILE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Текстовое вложение вопроса — в промпт; всё остальное честно помечаем непрочитанным. */
async function describeQuestionFile(questionFileJson: string | null): Promise<string | null> {
  if (!questionFileJson) return null;
  let name = 'файл';
  let size = 0;
  try {
    const ref = JSON.parse(questionFileJson) as { name?: string; size?: number };
    name = String(ref?.name ?? name);
    size = Number(ref?.size ?? 0);
  } catch {
    return null;
  }
  if (!isInlineableFile(name) || size > INLINE_FILE_MAX_BYTES) {
    return `К вопросу приложен файл «${name}» — прочитать его ты не можешь. Если ответ зависит от содержимого, скажи об этом и попроси прислать данные текстом.`;
  }
  const href = await questionFileHref(questionFileJson).catch(() => null);
  if (!href) return `К вопросу приложен файл «${name}», но скачать его не удалось.`;
  try {
    const resp = await fetch(href);
    if (!resp.ok) return `К вопросу приложен файл «${name}», но скачать его не удалось (HTTP ${resp.status}).`;
    const text = truncate(await resp.text(), 40_000);
    return `Содержимое приложенного файла «${name}»:\n${text}`;
  } catch (e) {
    return `К вопросу приложен файл «${name}», но прочитать его не удалось (${String(e)}).`;
  }
}

/** Забрать вопрос в работу: pending → processing (виден клиенту как «думает»). */
async function claim(row: any, actor: AiChatActor): Promise<boolean> {
  const ts = nowMs();
  const res = await writeAiChatRow(actor, { ...row, status: 'processing', updatedAt: ts });
  if (res.skipped.length > 0) {
    logInfo('ai chat direct: claim skipped', { id: String(row.id), skipped: res.skipped });
    return false;
  }
  return true;
}

async function finish(
  row: any,
  actor: AiChatActor,
  patch: {
    status: string;
    answerText?: string | null;
    answerFilesJson?: string | null;
    escalationNote?: string | null;
    /** Звено, посчитавшее ответ; null/не задано — ответа не было (эскалация). */
    answerSource?: 'engine' | 'deepseek' | null;
  },
) {
  const ts = nowMs();
  await writeAiChatRow(actor, {
    ...row,
    status: patch.status,
    answerText: patch.answerText ?? null,
    answerFilesJson: patch.answerFilesJson ?? null,
    escalationNote: patch.escalationNote ?? null,
    answerSource: patch.answerSource ?? null,
    answeredAt: patch.status === 'answered' || patch.status === 'rejected' ? ts : null,
    updatedAt: ts,
  });
}

const DIALOGUE_WINDOW_MS = 6 * 60 * 60_000;
const DIALOGUE_MAX_TURNS = 3;
const DIALOGUE_TEXT_CAP = 1_200;

/**
 * Последние отвеченные вопросы того же сотрудника — контекст диалога.
 * Без него каждое сообщение — «с чистого листа», и уточняющий вопрос модели
 * («какого именно контрагента?») не может получить осмысленный ответ.
 */
async function recentDialogueForUser(userId: string, excludeRequestId: string): Promise<string | null> {
  const rows = await db
    .select({
      id: aiChatRequests.id,
      questionText: aiChatRequests.questionText,
      answerText: aiChatRequests.answerText,
      answeredAt: aiChatRequests.answeredAt,
    })
    .from(aiChatRequests)
    .where(
      and(
        isNull(aiChatRequests.deletedAt),
        eq(aiChatRequests.userId, userId),
        eq(aiChatRequests.status, 'answered'),
        gt(aiChatRequests.answeredAt, nowMs() - DIALOGUE_WINDOW_MS),
      ),
    )
    // Вторичный ключ обязателен: два ответа в одну миллисекунду иначе меняются местами
    // между вызовами, и текст «недавнего диалога» пляшет на одних и тех же данных.
    .orderBy(desc(aiChatRequests.answeredAt), desc(aiChatRequests.id))
    .limit(DIALOGUE_MAX_TURNS + 1);
  const turns = rows
    .filter((r) => String(r.id) !== excludeRequestId && r.answerText)
    .slice(0, DIALOGUE_MAX_TURNS)
    .reverse();
  if (turns.length === 0) return null;
  const cap = (t: string) => (t.length > DIALOGUE_TEXT_CAP ? `${t.slice(0, DIALOGUE_TEXT_CAP)}…` : t);
  return turns
    .map((t) => `Сотрудник: ${cap(String(t.questionText))}\nИИваныч: ${cap(String(t.answerText))}`)
    .join('\n---\n');
}

async function answerOne(row: any, actor: AiChatActor): Promise<void> {
  const requestId = String(row.id);
  const userId = String(row.userId);
  const permissions = await getEffectivePermissionsForUser(userId);
  const toolCtx: ToolContext = { actorId: userId, permissions };
  const rulesMd = await getRulesMd();
  const fileBlock = await describeQuestionFile(row.questionFileJson ?? null);

  // В system остаётся только то, что не меняется от ответа к ответу: базовый промпт и
  // правила администратора (их правят руками и редко). Блок правил присутствует ВСЕГДА —
  // при пустых правилах заглушкой: иначе число блоков плавало бы и меняло сериализацию
  // запроса само по себе. Метка кэша стоит на последнем стабильном блоке — это граница
  // префикса для anthropic-пути; DeepSeek кэширует сам и метку игнорирует.
  //
  // Заметки самообучения и вердикт администратора ушли в user-сообщение: заметки модель
  // дописывает себе сама после каждого ответа (а при переполнении блок ещё и съезжает
  // вытеснением с головы), вердикт же относится к одному конкретному обращению. И то и
  // другое, стоя в system, обнуляло префикс-кэш на каждом запросе — R29.
  const systemBlocks: SystemBlock[] = buildIivanychSystemBlocks(rulesMd);
  const learningMd = await getLearningNotes().catch(() => null);

  const personLabel = await personLabelForLogin(String(row.username));
  // Недавний диалог того же сотрудника — контекст для уточняющих вопросов:
  // «какого именно?» → следующее сообщение пользователя должно пониматься
  // как ответ на уточнение, а не как вопрос с чистого листа.
  const recent = await recentDialogueForUser(userId, requestId);
  const userMessage = [
    ...(recent ? [`Недавний диалог с этим сотрудником (для контекста):\n${recent}`, ''] : []),
    `Вопрос сотрудника ${personLabel}:`,
    String(row.questionText),
    ...(fileBlock ? ['', fileBlock] : []),
    ...(learningMd
      ? ['', `Твои накопленные заметки о том, как понимать пользователей (самообучение):\n${learningMd}`]
      : []),
    ...(row.verdictText
      ? ['', `Администратор дал вердикт по этому вопросу — отвечай в соответствии с ним:\n${String(row.verdictText)}`]
      : []),
  ].join('\n');

  const side: IivanychAnswerSide = { escalationReason: null, tables: [], fullToolsEnabled: false };

  // Цепочка звеньев (D-243): MiniMax на продсервере — рабочее звено, платный DeepSeek —
  // последний (fail-open, как в «Сарафане»). Контракт ИИваныча, очередь и воркер при
  // этом не меняются: правка только в транспорте (`llmProvider.ts`).
  //
  // Контур A (движок opencode на проде) снят 06.11.2026 по решению владельца: счёт
  // DeepSeek оплачен, и движок стал лишним звеном — он не давал ничего, чего не умеет
  // прямой путь, зато тянул за собой free-тир, ВПН с ротацией выходов и 203 МБ бинаря
  // на боксе. Прямой путь вдобавок единственный, кто берёт кэш префикса: движок ходил
  // в провайдера своим промптом, и cache_read по нему всегда был 0.
  const result = await callLlmWithTools({
    model: AI_MODEL_ANALYTICS,
    systemBlocks,
    userMessage,
    // Меню инструментов перечитывается на каждом шаге: по умолчанию — компактное
    // (бытовой вопрос не должен перебирать все 19), а полное модель включает сама
    // вызовом enable_full_tools, когда компактного не хватило. Способность отвечать
    // не теряется — теряется только время на перебор.
    tools: () =>
      side.fullToolsEnabled
        ? [...getToolDefinitions(FULL_TOOL_NAMES), ...IIVANYCH_TOOLS]
        : [...getToolDefinitions(ANSWER_COMPACT_TOOL_NAMES), ...IIVANYCH_TOOLS],
    scope: 'iivanych',
    options: { timeoutMs: ANSWER_TIMEOUT_MS, maxTokens: ANSWER_MAX_TOKENS, temperature: 0.2 },
    maxSteps: ANSWER_MAX_STEPS,
    executeTool: async (toolUse: LlmToolUse) => {
      const own = await runIivanychTool(toolUse, side);
      if (own) return own;
      return executeTool(toolUse, toolCtx);
    },
  });

  if (side.escalationReason) {
    await finish(row, actor, { status: 'escalated', escalationNote: side.escalationReason });
    await notifySuperadminEscalation(actor, {
      username: String(row.username),
      questionText: String(row.questionText),
      reason: side.escalationReason,
    }).catch((e) => logError('ai chat direct: superadmin DM failed', { id: requestId, ...describeError(e) }));
    logInfo('ai chat direct: escalated', { id: requestId, reason: side.escalationReason });
    return;
  }

  // Какое звено посчитало ответ: воркер MiniMax (`engine`) или платный страхователь
  // (`deepseek`). Значение видно оператору в окне чата — по нему видно, что контур
  // ушёл в платного, а не «молча сломался».
  const answerSource = result.answerSource ?? 'deepseek';
  const answerSourceLabel = answerSource === 'engine' ? 'MiniMax-воркер' : 'DeepSeek';

  const answerText = result.text.trim();
  if (!answerText) {
    await finish(row, actor, {
      status: 'escalated',
      escalationNote: `${answerSourceLabel} вернул пустой ответ (исчерпаны шаги или лимит токенов).`,
    });
    // Имена вызванных tools показывают, на чём именно закольцевался ответ.
    logError('ai chat direct: empty answer', {
      id: requestId,
      steps: result.steps,
      stopReason: result.stopReason,
      tools: result.toolUses.map((t) => t.name).join(','),
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      cacheReadTokens: result.cacheReadTokens,
    });
    return;
  }

  const attachRefs: Record<string, unknown>[] = [];
  for (const table of side.tables) {
    try {
      const bytes = await buildAnswerWorkbook(table);
      attachRefs.push(await uploadAnswerBuffer(requestId, `${table.filename}.xlsx`, bytes, actor.id));
    } catch (e) {
      logError('ai chat direct: attachment failed', { id: requestId, ...describeError(e) });
    }
  }
  // По умолчанию ответ дублируется документом Word (решение владельца 2026-08-17):
  // пользователь открывает, правит и печатает. Если модель уже приложила файл
  // (пользователь выбрал другой формат, напр. Excel) — docx не дублируем.
  if (attachRefs.length === 0) {
    try {
      const bytes = await buildAnswerDocx({ question: String(row.questionText ?? ''), answerMarkdown: answerText });
      attachRefs.push(await uploadAnswerBuffer(requestId, 'Ответ ИИваныча.docx', bytes, actor.id));
    } catch (e) {
      logError('ai chat direct: docx attachment failed', { id: requestId, ...describeError(e) });
    }
  }

  await finish(row, actor, {
    status: 'answered',
    answerText,
    answerFilesJson: attachRefs.length > 0 ? JSON.stringify(attachRefs) : null,
    // Источник ответа виден оператору в окне чата (не только в логе прода, где
    // INFO не пишется вовсе): воркер MiniMax или платный DeepSeek.
    answerSource,
  });
  logInfo('ai chat direct: answered', {
    id: requestId,
    source: answerSource,
    steps: result.steps,
    tools: result.toolUses.length,
    // Имена вызванных инструментов: без них по журналу видно только ЧИСЛО вызовов,
    // и разбираться приходится вслепую (07.11.2026 — вопрос «сколько двигателей»
    // на 11 шагов, и по журналу не понять, куда ушла половина шагов).
    toolNames: result.toolUses.map((t) => t.name).join(','),
    // Какой набор инструментов довёл до ответа: 'compact' — бытовой вопрос обошёлся
    // без расширения, 'full' — модели не хватило компактного. Это то, чем измеряется
    // эффект компактного старта: сколько ответов стоили расширения.
    toolSet: side.fullToolsEnabled ? 'full' : 'compact',
    attachments: attachRefs.length,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    cacheReadTokens: result.cacheReadTokens,
    // critical:true — иначе строки нет в журнале прода, и «турны на вопрос»
    // (сколько сообщений API ушло на один ответ) нечем измерить: brain просит
    // именно эту величину, а не токены (директива 2026-10-22).
  }, { critical: true });
}

/** Строки, застрявшие в `processing` после рестарта, — обратно в очередь. */
async function reclaimStale(actor: AiChatActor): Promise<void> {
  const rows = await db
    .select()
    .from(aiChatRequests)
    .where(
      and(
        isNull(aiChatRequests.deletedAt),
        eq(aiChatRequests.status, 'processing'),
        lt(aiChatRequests.updatedAt, nowMs() - STALE_PROCESSING_MS),
      ),
    )
    .limit(20);
  for (const row of rows as any[]) {
    if (inFlight.has(String(row.id))) continue;
    logInfo('ai chat direct: reclaiming stale request', { id: String(row.id) });
    await writeAiChatRow(actor, { ...row, status: 'pending', updatedAt: nowMs() });
  }
}

/** Новые вопросы + эскалированные, по которым суперадмин уже дал вердикт. */
async function listPending(): Promise<any[]> {
  const rows = (await db
    .select()
    .from(aiChatRequests)
    .where(
      and(
        isNull(aiChatRequests.deletedAt),
        or(
          eq(aiChatRequests.status, 'pending'),
          and(eq(aiChatRequests.status, 'escalated'), isNotNull(aiChatRequests.verdictText)),
        ),
      ),
    )
    .orderBy(asc(aiChatRequests.createdAt))
    .limit(20)) as any[];
  // Строки, забранные мостом в Телефон (D-111), отвечает живая сессия — движок их не трогает.
  const bridged = await listBridgedRequestIds().catch(() => new Set<string>());
  if (bridged.size === 0) return rows;
  return rows.filter((r) => !bridged.has(String(r.id)));
}

/**
 * Провайдер подтвердил: денег на счёте нет. Вопрос ждёт пополнения, но висеть вечно
 * не должен — после MAX_ATTEMPTS подтверждений он уходит человеку (GOTCHAS M174).
 * Раньше эту роль играл резервный движок: он отвечал, пока DeepSeek был без денег.
 * Счёт оплачен, движка нет — значит и ждать незачем, оператору нужен живой ответ.
 */
async function escalateExhausted(actor: AiChatActor): Promise<number> {
  let escalated = 0;
  for (const row of await listPending()) {
    const id = String(row.id);
    if (inFlight.has(id)) continue;
    const failed = (attempts.get(id) ?? 0) + 1;
    attempts.set(id, failed);
    if (failed < MAX_ATTEMPTS) continue;
    attempts.delete(id);
    await finish(row, actor, {
      status: 'escalated',
      escalationNote: `Счёт DeepSeek на нуле (попыток: ${MAX_ATTEMPTS}). Нужен ответ администратора.`,
    }).catch(() => undefined);
    await notifySuperadminEscalation(actor, {
      username: String(row.username),
      questionText: String(row.questionText),
      reason: 'Счёт DeepSeek на нуле — вопрос остался без ответа.',
    }).catch(() => undefined);
    escalated += 1;
  }
  return escalated;
}

/** Один проход очереди. Экспортируется для тестов и ручного прогона. */
export async function aiChatDirectTick(): Promise<{ processed: number }> {
  if (!AI_ENABLED) return { processed: 0 };
  // Единственное звено — DeepSeek: без ключа отвечать некому.
  if (!isLlmConfigured()) return { processed: 0 };
  const actor = await getAiChatActor();
  await reclaimStale(actor).catch((e) => logError('ai chat direct: reclaim failed', describeError(e)));

  let processed = 0;
  // До пробы — не трогаем pending: всё равно пустим в 402 и зажжём эскалации.
  // Продолжаем только если вопрос реально может обслужить провайдер: счёт жив.
  // Иначе каждый тик дёргал бы DeepSeek с 402 — так и случилось на проде 21.10.
  if (creditExhaustedAt > 0) {
    const probe = await probeCredit();
    // Пауза между пробами не вышла — провайдера не спрашивали, состояние прежнее.
    if (probe === 'backoff') return { processed: 0 };
    // Провайдер подтвердил: денег нет. Вопросы копятся, но висят не вечно — через
    // MAX_ATTEMPTS подтверждений уходят человеку.
    if (probe === 'dead') {
      await escalateExhausted(actor);
      return { processed: 0 };
    }
  }
  for (const row of await listPending()) {
    const id = String(row.id);
    if (inFlight.has(id)) continue;
    if (!(await claim(row, actor))) continue;
    inFlight.add(id);
    try {
      await answerOne({ ...row, status: 'processing' }, actor);
      attempts.delete(id);
      // Ответ получен — значит счёт жив: снимаем гафф и не тратим пробы впустую.
      creditExhaustedAt = 0;
      creditProbeFailures = 0;
      processed += 1;
    } catch (e) {
      const misconfigured = isLlmMisconfigured(e);
      // Счёт у DeepSeek закончился. Строку отпускаем в pending (ждать пополнения),
      // но попытки НЕ обнуляем: раньше `attempts.delete` в этой ветке делал счётчик
      // бесполезным, и вопрос крутился вечно — 25.10 две попытки по 240 с, ни
      // ответа оператору, ни эскалации администратору. После MAX_ATTEMPTS — отдаём
      // человеку с понятной пометкой.
      if (isCreditExhausted(e)) {
        creditExhaustedAt = Date.now();
        const failed = (attempts.get(id) ?? 0) + 1;
        attempts.set(id, failed);
        logError('ai chat direct: credit exhausted — вопрос ждёт пополнения счёта', {
          id,
          attempt: failed,
          ...describeError(e),
        });
        if (failed >= MAX_ATTEMPTS) {
          attempts.delete(id);
          await finish(row, actor, {
            status: 'escalated',
            escalationNote: `DeepSeek не ответил, а счёт на нуле (попыток: ${MAX_ATTEMPTS}). Нужен ответ администратора.`,
          }).catch(() => undefined);
          await notifySuperadminEscalation(actor, {
            username: String(row.username),
            questionText: String(row.questionText),
            reason: 'DeepSeek не ответил, счёт на нуле — вопрос остался без ответа.',
          }).catch(() => undefined);
        } else {
          await writeAiChatRow(actor as any, { ...row, status: 'pending', updatedAt: nowMs() }).catch(() => undefined);
        }
        break;
      }
      const failed = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, failed);
      logError('ai chat direct: answer failed', { id, attempt: failed, ...describeError(e), misconfigured });
      if (failed >= MAX_ATTEMPTS && !misconfigured) {
        // Дальше молотить бессмысленно — отдаём человеку, а не крутим цикл.
        attempts.delete(id);
        await finish(row, actor, {
          status: 'escalated',
          escalationNote: `Технический сбой движка (${MAX_ATTEMPTS} попытки): ${truncate(String(e), 300)}`,
        }).catch(() => undefined);
        await notifySuperadminEscalation(actor, {
          username: String(row.username),
          questionText: String(row.questionText),
          reason: 'ИИваныч не смог ответить из-за технической ошибки — нужен взгляд администратора.',
        }).catch(() => undefined);
      } else {
        // Возвращаем строку в исходный статус: следующий тик повторит попытку.
        await writeAiChatRow(actor, { ...row, updatedAt: nowMs() }).catch(() => undefined);
      }
      if (misconfigured) break;
    } finally {
      inFlight.delete(id);
    }
  }
  return { processed };
}

export function startAiChatDirectWorker(): void {
  if (timer) return;
  if (!AI_ENABLED) {
    logInfo('ai chat direct worker: disabled (AI_ENABLED=false)');
    return;
  }
  if (!isLlmConfigured()) {
    logError('ai chat direct worker: LLM key missing — questions will queue until it is configured');
  }
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await aiChatDirectTick();
    } catch (e) {
      logError('ai chat direct worker tick failed', describeError(e));
    } finally {
      running = false;
    }
  };
  timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  // critical:true — иначе на проде строки не будет вовсе (logger режет info вне dev),
  // и после деплоя нечем подтвердить, что движок вообще поднялся.
  logInfo(
    'ai chat direct worker started',
    { tickMs: TICK_MS, model: AI_MODEL_ANALYTICS, provider: getLlmProvider(), keyConfigured: isLlmConfigured() },
    { critical: true },
  );
}
