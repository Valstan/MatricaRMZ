import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { and, desc, eq, lt } from 'drizzle-orm';

import { db } from '../database/db.js';
import { diagnosticsSnapshots } from '../database/schema.js';
import { isAiEnabled } from './ai/common.js';
import { getSuperadminUserId, listEmployeesAuth } from './employeeAuthService.js';
import { getInstanceRole, shouldRunBackgroundJobs } from './instanceRole.js';
import { logError, logInfo, logWarn, describeError } from '../utils/logger.js';

const DEFAULT_INTERVAL_MS = 10 * 60_000;
const DEFAULT_WINDOW_HOURS = 24;
const DEFAULT_LIMIT = 1000;

const STATE_SCOPE = 'ai_agent_chat_state';
const CHAT_SCOPE = 'ai_agent_chat_corpus';
const AI_CORPUS_MODEL_LABEL = process.env.AI_CORPUS_MODEL_LABEL || process.env.AI_MODEL_CHAT || 'claude-haiku-4-5';

type ChatRow = {
  id: string;
  sender_user_id: string;
  sender_username: string;
  recipient_user_id: string | null;
  message_type: string;
  body_text: string | null;
  payload_json: string | null;
  created_at: number;
};

let roPool: Pool | null = null;
let roPoolInitError = false;

function nowMs() {
  return Date.now();
}

function truncate(text: string, max = 1000) {
  const t = String(text ?? '');
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1)}…`;
}

function getReadonlyPool(): Pool | null {
  if (roPool) return roPool;
  if (roPoolInitError) return null;
  const user = process.env.AI_DB_RO_USER || process.env.OLLAMA_DB_RO_USER;
  const password = process.env.AI_DB_RO_PASSWORD || process.env.OLLAMA_DB_RO_PASSWORD;
  const database = process.env.PGDATABASE;
  if (!user || !password || !database) {
    roPoolInitError = true;
    // logInfo вместо logError: AI отключён означает что эти env не нужны.
    // Если оператор включит AI без настройки RO-credentials — лог поможет понять
    // что нужно настроить AI_DB_RO_USER/PASSWORD, но это не «критичная ошибка».
    logInfo('ai chat learning disabled: missing read-only DB env (set AI_DB_RO_USER / AI_DB_RO_PASSWORD to enable)', {
      missingUser: !user,
      missingPassword: !password,
      missingDatabase: !database,
    });
    return null;
  }
  const host = process.env.PGHOST ?? 'localhost';
  const port = Number(process.env.PGPORT ?? 5432);
  roPool = new Pool({
    host,
    port,
    user,
    password,
    database,
    max: 2,
    idleTimeoutMillis: 10_000,
  });
  // Без слушателя 'error' пул роняет процесс на первой же смерти idle-клиента
  // (`emit('error')` без слушателя в Node бросает исключение).
  roPool.on('error', (err: unknown) => {
    logWarn('postgres read-only pool: idle client error', describeError(err));
  });
  return roPool;
}

async function getUserIdByLogin(login: string) {
  const list = await listEmployeesAuth().catch(() => null);
  if (!list || !list.ok) return null;
  const target = String(login ?? '').trim().toLowerCase();
  const row = list.rows.find((r) => String(r.login ?? '').trim().toLowerCase() === target);
  return row?.id ? String(row.id) : null;
}

async function getLastSeenAt(): Promise<number | null> {
  const rows = await db
    .select({ payload: diagnosticsSnapshots.payloadJson, createdAt: diagnosticsSnapshots.createdAt })
    .from(diagnosticsSnapshots)
    .where(eq(diagnosticsSnapshots.scope, STATE_SCOPE))
    .orderBy(desc(diagnosticsSnapshots.createdAt))
    .limit(1);
  const payloadRaw = rows[0]?.payload ?? null;
  if (!payloadRaw) return null;
  try {
    const parsed = JSON.parse(String(payloadRaw));
    const last = Number(parsed?.lastSeenAt ?? NaN);
    return Number.isFinite(last) ? last : null;
  } catch {
    return null;
  }
}

async function saveState(lastSeenAt: number) {
  const ts = nowMs();
  await db.insert(diagnosticsSnapshots).values({
    id: randomUUID(),
    scope: STATE_SCOPE,
    clientId: null,
    payloadJson: JSON.stringify({ lastSeenAt }),
    createdAt: ts,
  });
  // Метка состояния — не журнал: её читает только getLastSeenAt() (свежайшая строка, limit 1).
  // Без этого каждый тик раз в 10 минут оставлял в таблице ещё одну строку, которую никто
  // не читает, — а таких строк в `diagnostics_snapshots` копится десятками тысяч.
  // Корпус чата (`ai_agent_chat_corpus`) при этом не трогаем: там решение владельца уже есть
  // (docs/pending/dzhob-chat-learning-pishet-korpus-kotorogo-nikto-ne.md).
  await db
    .delete(diagnosticsSnapshots)
    .where(and(eq(diagnosticsSnapshots.scope, STATE_SCOPE), lt(diagnosticsSnapshots.createdAt, ts)));
}

async function storeChatSnapshot(payload: unknown) {
  const ts = nowMs();
  await db.insert(diagnosticsSnapshots).values({
    id: randomUUID(),
    scope: CHAT_SCOPE,
    clientId: null,
    payloadJson: JSON.stringify(payload ?? {}),
    createdAt: ts,
  });
}

async function loadChatMessages(sinceMs: number, windowStartMs: number, limit: number) {
  const pool = getReadonlyPool();
  if (!pool) return [];
  const res = await pool.query(
    `select id, sender_user_id, sender_username, recipient_user_id, message_type, body_text, payload_json, created_at
       from chat_messages
      where deleted_at is null
        and created_at > $1
        and created_at >= $2
      order by created_at asc
      limit $3`,
    [sinceMs, windowStartMs, limit],
  );
  return (res.rows ?? []) as ChatRow[];
}

function normalizeMessage(row: ChatRow) {
  return {
    id: String(row.id),
    senderUserId: String(row.sender_user_id),
    senderUsername: String(row.sender_username),
    recipientUserId: row.recipient_user_id == null ? null : String(row.recipient_user_id),
    messageType: String(row.message_type),
    bodyText: row.body_text == null ? null : truncate(row.body_text, 1500),
    payloadJson: row.payload_json == null ? null : truncate(row.payload_json, 2000),
    createdAt: Number(row.created_at),
  };
}

export function startAiAgentChatLearningService() {
  const instanceRole = getInstanceRole();
  if (!shouldRunBackgroundJobs(instanceRole)) {
    logInfo('ai chat learning service skipped on non-primary instance', { instanceRole: instanceRole || 'primary' }, { critical: true });
    return;
  }

  // Если глобальный AI-рубильник выключен — не запускаем learning вообще.
  // Это устраняет периодические критичные ошибки "missing read-only DB env"
  // в админке, когда AI всё равно отключён (например, из-за geo-block).
  if (!isAiEnabled()) {
    logInfo('ai chat learning service skipped: AI_ENABLED=false');
    return;
  }

  const enabled = String(process.env.AI_CHAT_LEARNING_ENABLED ?? 'true').toLowerCase() === 'true';
  if (!enabled) return;
  const intervalMs = Number(process.env.AI_CHAT_LEARNING_INTERVAL_MS ?? DEFAULT_INTERVAL_MS);
  const windowHours = Number(process.env.AI_CHAT_LEARNING_WINDOW_HOURS ?? DEFAULT_WINDOW_HOURS);
  const limit = Number(process.env.AI_CHAT_LEARNING_LIMIT ?? DEFAULT_LIMIT);

  const tick = async () => {
    try {
      const windowMs = Number.isFinite(windowHours) && windowHours > 0 ? windowHours * 60 * 60_000 : DEFAULT_WINDOW_HOURS * 60 * 60_000;
      const windowStart = nowMs() - windowMs;
      const lastSeen = (await getLastSeenAt()) ?? windowStart;
      const effectiveSince = Math.max(lastSeen, windowStart);
      const rows = await loadChatMessages(effectiveSince, windowStart, Number.isFinite(limit) ? limit : DEFAULT_LIMIT);
      if (!rows.length) return;

      const aiAgentId = await getUserIdByLogin('ai-agent');
      const superadminId = await getSuperadminUserId();
      const messages = rows.map(normalizeMessage);
      const lastRow = messages[messages.length - 1];
      const payload = {
        windowStart,
        windowEnd: nowMs(),
        aiAgentUserId: aiAgentId,
        superadminUserId: superadminId,
        model: AI_CORPUS_MODEL_LABEL,
        channel: 'chat',
        messages,
      };
      await storeChatSnapshot(payload);
      if (lastRow?.createdAt) {
        await saveState(lastRow.createdAt);
      }
      logInfo('ai chat learning snapshot saved', { count: messages.length, lastSeenAt: lastRow?.createdAt ?? null });
    } catch (e) {
      logError('ai chat learning failed', describeError(e));
    }
  };

  void tick();
  setInterval(() => void tick(), Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : DEFAULT_INTERVAL_MS);
}
