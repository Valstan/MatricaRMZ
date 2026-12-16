// Клей между локальным звеном и репликой вопросов.
//
// Локальный модуль (services/localMiniMax) считает ответ; этот сервис кладёт его в
// строку вопроса и отпускает вопрос обратно в очередь, если локальное звено не
// справилось (D-243/D-244). Пишет он только автор своего вопроса — тем же путём,
// что и вопрос, поэтому ответ уезжает на сервер и виден на других машинах оператора.

import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import type { AiChatLocalCause, AiChatLocalStatus } from '@matricarmz/shared';

import { aiChatAnswerLocally, aiChatReleaseQuestion } from './aiChatService.js';
import { startActionBridge, type ActionBridge } from './localMiniMax/actionBridge.js';
import { createSqliteReader, startLocalDbBridge, type LocalDbBridge } from './localMiniMax/dbBridge.js';
import { answerQuestionLocally, getLocalLinkStatus } from './localMiniMax/localMiniMaxEngine.js';
import { logMessage } from './logService.js';
import { SettingsKey, settingsGetString } from './settingsStore.js';
import type { IpcContext } from '../ipc/ipcContext.js';

let bridge: LocalDbBridge | null = null;
let actionBridge: ActionBridge | null = null;

/**
 * Мост «реплика → агент» поднимается один раз за сессию: канал одноразовый,
 * имя у него случайное. Если мост не поднялся — агент просто не получит доступ
 * к базе и ответит по вопросу, а программа продолжит работать.
 */
function ensureBridge(db: BetterSQLite3Database): LocalDbBridge | null {
  if (bridge) return bridge;
  const client = (db as unknown as { $client?: unknown }).$client as
    | { prepare(sql: string): { reader: boolean; all(...params: unknown[]): unknown[] } }
    | undefined;
  if (!client || typeof client.prepare !== 'function') return null;
  bridge = startLocalDbBridge(createSqliteReader(client));
  return bridge;
}

/**
 * Канал действий агента — тоже один раз за сессию и тоже со своим токеном.
 *
 * Отдельно от моста к базе: мост read-only по замыслу («писать в реплику агент не
 * может»), а действия идут другим каналом (решение владельца, промт КАРМАНА #176).
 * Поднимается лениво — вместе с первым заданием, как и мост к базе.
 */
function ensureActionBridge(ctx: IpcContext): ActionBridge | null {
  if (actionBridge) return actionBridge;
  actionBridge = startActionBridge(ctx);
  return actionBridge;
}

/** Статус локального звена для панели ИИваныча. */
export function localLinkStatus(): AiChatLocalStatus {
  return getLocalLinkStatus();
}

/**
 * Коды клиентских событий о локальном звене MiniMax.
 *
 * Клиент про корзину промтов КАРМАНА не знает ничего (сторож
 * `App.operatorCriticalMessages.guard.test.ts`): путь один — строка в журнал
 * клиента (`POST /logs/client`), а сервер заводит из неё событие и несёт его в
 * корзину сам (`criticalEventsKarmanService`).
 *
 * Три беды — три кода: пул пуст (ёмкость), кончился баланс (свойства аккаунта) и
 * не отвечает поставщик (сеть/IP вендора). Задачи у них разные, и в корзине
 * промтов они должны читаться по-разному.
 */
const LOCAL_MINIMAX_POOL_EVENT_CODE = 'client.minimax.pool_unavailable';
const LOCAL_MINIMAX_QUOTA_EVENT_CODE = 'client.minimax.quota_exhausted';
const LOCAL_MINIMAX_VENDOR_EVENT_CODE = 'client.minimax.vendor_unavailable';

/**
 * Причины, за которыми локальный пул не дал аккаунт.
 *
 * `pool_unavailable` — сеть или сам «Карман»; остальные — честная пустота пула
 * (`accounts_exhausted` — на сегодня все аккаунты уже отданы, вернутся в 05:00).
 */
const LOCAL_MINIMAX_POOL_CAUSES = new Set<AiChatLocalCause>([
  'no_free_accounts',
  'no_tokens_ready',
  'no_handable_accounts',
  'accounts_exhausted',
  'pool_unavailable',
]);

/**
 * Отказ локального звена — в журнал критических событий сервера.
 *
 * Текст строки несёт метку, по которой сервер узнаёт код события (паттерны в
 * `criticalEventsService.ts`), подробности — в метаданных. Флаг `critical` —
 * чтобы строка ушла на сервер даже в prod-режиме журналирования.
 *
 * ⚠️ Не настроенный и сломанный модуль сюда НЕ идут: «этот компьютер не считает»
 * — штатное состояние машины, а не задача разработчику (иначе каждая машина без
 * модуля писала бы в корзину промтов на каждом вопросе).
 */
async function reportLocalMiniMaxFailure(params: {
  ctx: IpcContext | undefined;
  cause: AiChatLocalCause;
  reason: string;
  message: string;
}): Promise<void> {
  const ctx = params.ctx;
  if (!ctx) return;
  const quota = params.cause === 'quota_exhausted';
  const vendor = params.cause === 'vendor_unavailable';
  if (!quota && !vendor && !LOCAL_MINIMAX_POOL_CAUSES.has(params.cause)) return;
  const code = quota
    ? LOCAL_MINIMAX_QUOTA_EVENT_CODE
    : vendor
      ? LOCAL_MINIMAX_VENDOR_EVENT_CODE
      : LOCAL_MINIMAX_POOL_EVENT_CODE;
  const line = quota
    ? 'local-minimax quota exhausted'
    : vendor
      ? 'local-minimax vendor unavailable'
      : 'local-minimax pool unavailable';
  // Машина в подписи события: без неё записи разных машин слипаются в одну.
  const clientId = await settingsGetString(ctx.sysDb, SettingsKey.ClientId).catch(() => null);
  await logMessage(ctx.sysDb, ctx.mgr.getApiBaseUrl(), 'error', `${line}: ${params.cause}`, {
    component: 'local-minimax',
    critical: true,
    code,
    cause: params.cause,
    reason: params.reason,
    ...(clientId ? { clientId } : {}),
    ...(params.message ? { detail: params.message } : {}),
  }).catch(() => undefined);
}

/**
 * Считать ответ локально и положить его в строку вопроса.
 *
 * Возвращает, каким звеном посчитан ответ. Ошибка локального звена — не ошибка
 * вопроса: вопрос возвращается в очередь, и его считает сервер.
 */
export async function runLocalAnswer(params: {
  db: BetterSQLite3Database;
  id: string;
  questionText: string;
  /** Пинк синка: без него ответ не уедет на сервер. */
  runSync: () => void;
  /** Контекст программы: нужен гейту разделов для действий агента. */
  ctx?: IpcContext;
  /** Раздел, из которого оператор пришёл (ключ меню). */
  section?: string | null;
}): Promise<{ ok: boolean; source?: string; reason?: string }> {
  const outcome = await answerQuestionLocally(params.questionText, {
    bridge: ensureBridge(params.db),
    actionBridge: params.ctx ? ensureActionBridge(params.ctx) : null,
    section: params.section ?? null,
  });
  if (!outcome.ok) {
    void reportLocalMiniMaxFailure({
      ctx: params.ctx,
      cause: outcome.cause ?? 'module_failed',
      reason: outcome.reason,
      message: outcome.message,
    });
    const released = await aiChatReleaseQuestion(params.db, { id: params.id });
    // Отказ локального звена виден только в логе: оператору он ничего не скажет,
    // а инженеру — всё (пул пуст? рантайм упал? вопрос не отпущен?). Раньше этот
    // путь молчал, и вопрос висел в «processing» без объяснения.
    console.warn(
      '[local-minimax] локальный ответ не удался:',
      outcome.reason,
      'вопрос отпущен в очередь:',
      released.ok,
      released.ok ? '' : released.error,
    );
    if (released.ok) params.runSync();
    return { ok: false, reason: outcome.reason };
  }
  const written = await aiChatAnswerLocally(params.db, {
    id: params.id,
    answerText: outcome.answer,
    source: outcome.source,
  });
  if (!written.ok) {
    // Ответ посчитан, но в строку он не записался (вопрос не нашёлся, не наш
    // автор, не в «processing»). Без этой строки видно было бы только «вопрос
    // висит» — а почему, не скажет никто.
    console.warn('[local-minimax] ответ не записан в строку вопроса:', written.error);
    return { ok: false, reason: written.error };
  }
  params.runSync();
  return { ok: true, source: outcome.source };
}
