/**
 * Diagnostics snapshot collection and reporting for sync health monitoring.
 */
import { createHash } from 'node:crypto';

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  attributeDefs,
  attributeValues,
  auditLog,
  entities,
  entityTypes,
  erpEngineInventoryLines,
  operations,
} from '../../database/schema.js';
import { SettingsKey, settingsGetNumber, settingsGetString, settingsSetNumber } from '../settingsStore.js';
import { getSyncHost } from '../syncHost.js';
import { STUCK_PENDING_MINUTES, isStuckPending, stuckPendingCutoffSince } from '@matricarmz/shared';
import type { SnapshotSection } from './types.js';
import { nowMs } from './progressEmitter.js';
import { logMessage } from '../logService.js';
import { readRebuildStartedAt } from './rebuildState.js';
import { DEFERRED_AUDIT_ACTION_PREFIX } from './localPending.js';
import { countQueueCoverage } from './queueCoverage.js';
import type { SqlExecutor } from '../../database/sqlExecutor.js';

const DIAGNOSTICS_SEND_INTERVAL_MS = 10 * 60_000;

/** Таблицы, по которым снимок считает состояние. */
type SnapshotTable =
  | typeof entityTypes
  | typeof entities
  | typeof attributeDefs
  | typeof attributeValues
  | typeof operations
  | typeof erpEngineInventoryLines
  | typeof auditLog;

function hashSnapshot(count: number, maxUpdatedAt: number | null, sumUpdatedAt: number | null) {
  const raw = `${count}|${maxUpdatedAt ?? ''}|${sumUpdatedAt ?? ''}`;
  return createHash('md5').update(raw).digest('hex');
}

/**
 * Сколько строк висит в `pending` дольше порога и когда застряла самая старая.
 *
 * Считаем по всем `pending`-строкам, включая надгробия (удалённые локально, но ещё не
 * ушедшие на сервер): такие строки тоже висят, и по ним счётчик должен совпадать с тем,
 * что видит оператор у себя в баннере.
 *
 * `rebuildStartedAt` — когда началась пересборка реплики. Пока она идёт, push не
 * идёт, и строки, появившиеся после её начала, ждут конца пересборки, а не застряли
 * (инцидент 02.12.2026, PC78 — промт КАРМАНА #675: тревога «очередь застряла»
 * поднялась через 15 минут после начала пересборки, а очередь обнулилась сама).
 */
async function stuckPendingStats(
  db: BetterSQLite3Database,
  table: SnapshotTable,
  rebuildStartedAt: number | null,
): Promise<{ stuckCount: number; oldestPendingAt: number | null }> {
  const cutoff = stuckPendingCutoffSince(nowMs(), STUCK_PENDING_MINUTES, rebuildStartedAt);
  // Телеметрия интерфейса (`ui.*`) в застрявшие не считается — то же правило, что
  // у пробы очереди на машине (sync/localPending.ts). Иначе снимок показал бы
  // «застрявшую телеметрию», и сервер поднял бы тревогу (инцидент 26.11.2026).
  const deferredCond =
    table === auditLog ? sql`${auditLog.action} not like ${DEFERRED_AUDIT_ACTION_PREFIX}` : undefined;
  const query = db
    .select({
      stuckCount: sql<number>`coalesce(sum(case when ${table.syncStatus} = 'pending' and ${table.updatedAt} < ${cutoff} then 1 else 0 end), 0)`,
      oldestPendingAt: sql<number | null>`min(case when ${table.syncStatus} = 'pending' and ${table.updatedAt} < ${cutoff} then ${table.updatedAt} end)`,
    })
    .from(table);
  const row = await (deferredCond ? query.where(deferredCond) : query).limit(1);
  const r = row[0];
  return {
    stuckCount: Math.max(0, Number(r?.stuckCount ?? 0) || 0),
    oldestPendingAt: r?.oldestPendingAt == null ? null : Number(r.oldestPendingAt),
  };
}

async function snapshotTable(
  db: BetterSQLite3Database,
  table: SnapshotTable,
  rebuildStartedAt: number | null,
): Promise<SnapshotSection> {
  const row = await db
    .select({
      count: sql<number>`count(*)`,
      maxUpdatedAt: sql<number | null>`max(${table.updatedAt})`,
      sumUpdatedAt: sql<number | null>`sum(${table.updatedAt})`,
    })
    .from(table)
    .where(isNull(table.deletedAt))
    .limit(1);
  const statusRow = await db
    .select({
      pendingCount: sql<number>`coalesce(sum(case when ${table.syncStatus} = 'pending' then 1 else 0 end), 0)`,
      errorCount: sql<number>`coalesce(sum(case when ${table.syncStatus} = 'error' then 1 else 0 end), 0)`,
    })
    .from(table)
    .where(isNull(table.deletedAt))
    .limit(1);
  const r = row[0];
  const count = Number(r?.count ?? 0);
  const maxUpdatedAt = r?.maxUpdatedAt == null ? null : Number(r.maxUpdatedAt);
  const sumUpdatedAt = r?.sumUpdatedAt == null ? null : Number(r.sumUpdatedAt);
  const s = statusRow[0];
  const pendingCount = Number(s?.pendingCount ?? 0);
  const errorCount = Number(s?.errorCount ?? 0);
  const stuck = await stuckPendingStats(db, table, rebuildStartedAt);
  return {
    table: '',
    count,
    maxUpdatedAt,
    sumUpdatedAt,
    hash: hashSnapshot(count, maxUpdatedAt, sumUpdatedAt),
    checksum: hashSnapshot(count, maxUpdatedAt, sumUpdatedAt),
    pendingCount,
    errorCount,
    stuckCount: stuck.stuckCount,
    oldestPendingAt: stuck.oldestPendingAt,
  } as any;
}

async function snapshotEntityType(db: BetterSQLite3Database, typeId: string, rebuildStartedAt: number | null) {
  const row = await db
    .select({
      count: sql<number>`count(*)`,
      maxUpdatedAt: sql<number | null>`max(${entities.updatedAt})`,
      sumUpdatedAt: sql<number | null>`sum(${entities.updatedAt})`,
    })
    .from(entities)
    .where(and(eq(entities.typeId, typeId as any), isNull(entities.deletedAt)))
    .limit(1);
  const statusRow = await db
    .select({
      pendingCount: sql<number>`coalesce(sum(case when ${entities.syncStatus} = 'pending' then 1 else 0 end), 0)`,
      errorCount: sql<number>`coalesce(sum(case when ${entities.syncStatus} = 'error' then 1 else 0 end), 0)`,
    })
    .from(entities)
    .where(and(eq(entities.typeId, typeId as any), isNull(entities.deletedAt)))
    .limit(1);
  const r = row[0];
  const count = Number(r?.count ?? 0);
  const maxUpdatedAt = r?.maxUpdatedAt == null ? null : Number(r.maxUpdatedAt);
  const sumUpdatedAt = r?.sumUpdatedAt == null ? null : Number(r.sumUpdatedAt);
  const s = statusRow[0];
  const cutoff = stuckPendingCutoffSince(nowMs(), STUCK_PENDING_MINUTES, rebuildStartedAt);
  const stuckRow = await db
    .select({
      stuckCount: sql<number>`coalesce(sum(case when ${entities.syncStatus} = 'pending' and ${entities.updatedAt} < ${cutoff} then 1 else 0 end), 0)`,
      oldestPendingAt: sql<number | null>`min(case when ${entities.syncStatus} = 'pending' and ${entities.updatedAt} < ${cutoff} then ${entities.updatedAt} end)`,
    })
    .from(entities)
    .where(and(eq(entities.typeId, typeId as any), isNull(entities.deletedAt)))
    .limit(1);
  const st = stuckRow[0];
  return {
    count,
    maxUpdatedAt,
    checksum: hashSnapshot(count, maxUpdatedAt, sumUpdatedAt),
    pendingCount: Number(s?.pendingCount ?? 0),
    errorCount: Number(s?.errorCount ?? 0),
    stuckCount: Math.max(0, Number(st?.stuckCount ?? 0) || 0),
    oldestPendingAt: st?.oldestPendingAt == null ? null : Number(st.oldestPendingAt),
  };
}

function safeJsonParseValue(raw: string | null | undefined): unknown {
  if (raw == null) return null;
  try {
    return JSON.parse(String(raw));
  } catch {
    return raw;
  }
}

async function findLabelDefId(db: BetterSQLite3Database, typeId: string): Promise<string | null> {
  const rows = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, typeId as any), isNull(attributeDefs.deletedAt)))
    .limit(200);
  const byCode = new Map<string, string>();
  for (const r of rows as any[]) byCode.set(String(r.code), String(r.id));
  for (const key of ['name', 'number', 'engine_number', 'full_name']) {
    const id = byCode.get(key);
    if (id) return id;
  }
  return null;
}

async function loadLabelMap(db: BetterSQLite3Database, entityIds: string[], labelDefId: string | null) {
  if (!labelDefId || entityIds.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ entityId: attributeValues.entityId, valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(and(inArray(attributeValues.entityId, entityIds as any), eq(attributeValues.attributeDefId, labelDefId as any), isNull(attributeValues.deletedAt)))
    .limit(50_000);
  const map = new Map<string, string>();
  for (const r of rows as any[]) {
    const id = String(r.entityId ?? '');
    if (!id || map.has(id)) continue;
    const parsed = safeJsonParseValue(r.valueJson == null ? null : String(r.valueJson));
    if (parsed == null || parsed === '') continue;
    map.set(id, String(parsed));
  }
  return map;
}

async function listPendingEntities(db: BetterSQLite3Database, typeId: string, limit = 5) {
  const rows = await db
    .select({ id: entities.id, updatedAt: entities.updatedAt, syncStatus: entities.syncStatus })
    .from(entities)
    .where(and(eq(entities.typeId, typeId as any), isNull(entities.deletedAt), inArray(entities.syncStatus, ['pending', 'error'] as any)))
    .orderBy(sql`${entities.updatedAt} desc`)
    .limit(limit);
  if (!rows.length) return [];
  const ids = rows.map((r) => String(r.id));
  const labelDefId = await findLabelDefId(db, typeId);
  const labelMap = await loadLabelMap(db, ids, labelDefId);
  return rows.map((r: any) => {
    const id = String(r.id);
    const label = labelMap.get(id) ?? id.slice(0, 8);
    const status = r.syncStatus === 'error' ? 'error' : 'pending';
    const updatedAt = r.updatedAt == null ? null : Number(r.updatedAt);
    return { id, label, status, updatedAt, stuck: isStuckPending(updatedAt, nowMs()) };
  });
}

/**
 * Снимок диагностики: что сервер знает о машине.
 *
 * `exec` — исполнитель сырого SQL по локальной реплике. Он нужен для **полного**
 * покрытия очереди: типизированные секции ниже описывают семь таблиц, а застрянуть
 * может любая таблица контракта. Список берётся по факту (интроспекция локальной БД —
 * тот же список, что у пробы очереди), иначе сервер видел бы только часть затора.
 *
 * Инцидент 04.12.2026 (промт КАРМАНА #1164, машина `COMPUTER`): сервер отверг этой
 * машине 2 строки `erp_contract_payment_slots`, а тревога показала только
 * `audit_log: 1` — таблицы отказа в снимке не было, и разбор уводил не туда.
 */
export async function buildDiagnosticsSnapshot(db: BetterSQLite3Database, exec?: SqlExecutor | null) {
  // Пока идёт пересборка реплики, push не идёт: строки, появившиеся после её
  // начала, ждут конца пересборки, а не застряли (инцидент 02.12.2026, PC78 —
  // промт КАРМАНА #675). Читаем метку один раз на весь снимок.
  const rebuildStartedAt = await readRebuildStartedAt(db);
  const tables: Record<string, any> = {
    entity_types: await snapshotTable(db, entityTypes, rebuildStartedAt),
    entities: await snapshotTable(db, entities, rebuildStartedAt),
    attribute_defs: await snapshotTable(db, attributeDefs, rebuildStartedAt),
    attribute_values: await snapshotTable(db, attributeValues, rebuildStartedAt),
    operations: await snapshotTable(db, operations, rebuildStartedAt),
    // Строки списка деталей двигателя (E3) — своя таблица реплики. Без неё в
    // снимке не было видно застрявшую очередь именно по ней: сервер (и автолечение)
    // считал парк здоровым (инцидент 25.11.2026 — 622 строки на Android-машине).
    erp_engine_inventory_lines: await snapshotTable(db, erpEngineInventoryLines, rebuildStartedAt),
    // Журнал действий (`audit_log`). Таблицы не было в снимке — и потому её очередь
    // не видел НИ сервер, НИ автолечение: тревога доходила только потому, что
    // оператор жал кнопку (инцидент 26.11.2026 — 3 строки на PC20 висели двое суток).
    audit_log: await snapshotTable(db, auditLog, rebuildStartedAt),
  };
  // Остальные таблицы очереди — по факту, а не перечислением: застрявшая строка в
  // `chat_messages`, `notes`, `erp_contract_payment_slots` или `erp_contract_payments`
  // иначе серверу не видна вообще. Секция появляется только у таблиц с застрявшими
  // строками — то есть ровно тогда, когда очередь машины разбирать надо.
  if (exec) {
    const coverage = await countQueueCoverage(exec, {
      rebuildStartedAt,
      skipTables: Object.keys(tables),
    }).catch(() => null);
    for (const [name, stat] of Object.entries(coverage ?? {})) {
      if (stat.stuckCount <= 0) continue;
      tables[name] = {
        table: '',
        count: 0,
        maxUpdatedAt: null,
        sumUpdatedAt: null,
        hash: '',
        checksum: '',
        pendingCount: stat.pendingCount,
        errorCount: stat.errorCount,
        stuckCount: stat.stuckCount,
        oldestPendingAt: stat.oldestPendingAt,
      } as any;
    }
  }
  const types = await db
    .select({ id: entityTypes.id, code: entityTypes.code })
    .from(entityTypes)
    .where(isNull(entityTypes.deletedAt))
    .limit(5000);
  const typeByCode: Record<string, string> = {};
  for (const t of types as any[]) {
    const code = String(t.code);
    if (['engine', 'engine_brand', 'part', 'contract', 'customer', 'employee'].includes(code)) {
      typeByCode[code] = String(t.id);
    }
  }
  const entityTypesSnapshot: Record<string, any> = {};
  for (const code of ['engine', 'engine_brand', 'part', 'contract', 'customer', 'employee']) {
    const typeId = typeByCode[code];
    if (!typeId) {
      entityTypesSnapshot[code] = { count: 0, maxUpdatedAt: null, checksum: null };
      continue;
    }
    const snapshot = await snapshotEntityType(db, typeId, rebuildStartedAt);
    const pendingItems = (await listPendingEntities(db, typeId, 5)).map((item) => ({
      ...item,
      status: (item.status === 'error' ? 'error' : 'pending') as 'error' | 'pending',
    }));
    entityTypesSnapshot[code] = pendingItems.length > 0 ? { ...snapshot, pendingItems } : snapshot;
  }
  return { tables, entityTypes: entityTypesSnapshot };
}

/**
 * Факты о машине, без которых отчёт администратору врёт.
 *
 * Инцидент 02.12.2026, машина PC51 (промт КАРМАНА #631): авто-аларм «очередь
 * застряла» напечатал «последний успешный синк: не было» — а снимок диагностики
 * этого времени НЕ НЁС: сервер собирает отчёт из снимка, и строка печаталась
 * безусловно (то же на живых данных 30.11, PC76 — нитка #306). Разбор по такой
 * записи начать нельзя: playbook требует «найти причину по разбору по таблицам и
 * последней ошибке синка», а причины в записи не было.
 *
 * Поэтому снимок несёт:
 *  - `appVersion` — версию программы (для разбора «старая ли сборка»);
 *  - `lastSyncAt` — время последнего УСПЕШНОГО прогона из базы (`0` — не было ни
 *    разу: машина знает это точно, в отличие от «неизвестно»);
 *  - `lastError` — причину последнего отказа из базы (`null` — отказа не было);
 *  - `rebuildStartedAt` — когда машина начала пересобирать реплику (`null` — не
 *    пересобирает). Машина знает это точно, сервер вынужден угадывать по откату курсора
 *    pull'а и узнаёт с опозданием до 10 минут — на этом опоздании класс «ложная тревога
 *    о застрявшей очереди» и жил (промт КАРМАНА #687, PC79).
 *
 * Всё это — из БАЗЫ, а не из памяти: снимок уходит уже после перезапуска
 * программы, где счётчики в памяти пусты (инцидент 26.11.2026, PC20).
 */
async function readClientSyncFacts(db: BetterSQLite3Database): Promise<{
  appVersion: string;
  lastSyncAt: number;
  lastError: string | null;
  rebuildStartedAt: number | null;
}> {
  const lastSyncAt = await settingsGetNumber(db, SettingsKey.LastSuccessfulSyncAt, 0);
  const rawError = String((await settingsGetString(db, SettingsKey.LastSyncFailureReason)) ?? '').trim();
  return {
    // Версию берём у платформенного хоста: десктоп, воркер и планшет — один путь.
    appVersion: String(getSyncHost().appVersion() ?? '').trim(),
    lastSyncAt: lastSyncAt > 0 ? lastSyncAt : 0,
    lastError: rawError ? rawError : null,
    // Когда машина начала пересобирать реплику — машина знает это точно, а сервер
    // вынужден угадывать по откату курсора pull'а и узнаёт с опозданием до 10 минут
    // (снимок ходит раз в 10 минут). С опозданием машина PC79 (промт КАРМАНА #687)
    // выглядела «застрявшей до пересборки» — тревога была ложной.
    rebuildStartedAt: await readRebuildStartedAt(db),
  };
}

export async function sendDiagnosticsSnapshot(
  db: BetterSQLite3Database,
  apiBaseUrl: string,
  clientId: string,
  serverSeq: number,
  syncRunId: string,
  fetchAuthed: (db: BetterSQLite3Database, apiBaseUrl: string, url: string, init: RequestInit, opts: Record<string, unknown>) => Promise<Response>,
  exec?: SqlExecutor | null,
) {
  const lastSentAt = await settingsGetNumber(db, SettingsKey.DiagnosticsLastSentAt, 0);
  const now = nowMs();
  if (now - lastSentAt < DIAGNOSTICS_SEND_INTERVAL_MS) return;
  const snapshot = await buildDiagnosticsSnapshot(db, exec);
  const facts = await readClientSyncFacts(db);
  const url = `${apiBaseUrl}/diagnostics/consistency/report`;
  const r = await fetchAuthed(
    db,
    apiBaseUrl,
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId,
        syncRunId,
        serverSeq,
        tables: snapshot.tables,
        entityTypes: snapshot.entityTypes,
        appVersion: facts.appVersion,
        lastSyncAt: facts.lastSyncAt,
        lastError: facts.lastError,
        // Время начала пересборки реплики (если идёт). Старые клиенты поле не
        // присылают — тогда сервер ведёт себя как раньше (промт КАРМАНА #687).
        rebuildStartedAt: facts.rebuildStartedAt,
      }),
    },
    { attempts: 3, timeoutMs: 60_000, label: 'push' },
  );
  if (r.ok) {
    await settingsSetNumber(db, SettingsKey.DiagnosticsLastSentAt, now);
  } else {
    // Отказ отправки снимка — НЕ молчим: иначе парк, который снимки не шлёт
    // (android-парк не шёл ни одного), выглядит для сервера здоровым, и класс
    // «застрявшая очередь» остаётся невидимым (инцидент 25.11.2026).
    //
    // Троттлинг — по ПОПЫТКЕ, а не по успеху: при недоступном сервере иначе
    // снимок пробовался бы на каждой пробе сторожа (три попытки × тик).
    await settingsSetNumber(db, SettingsKey.DiagnosticsLastSentAt, now);
    //
    // Формулировка — честная: машина знает, что не пришёл ОТВЕТ, а не что снимок
    // не дошёл. Старая надпись «снимок не отправлен» была неправдой: сервер
    // сохраняет снимок первым действием маршрута, и при истёкшем таймауте шлюза
    // (504) снимок в базе уже лежит — не дошёл только ответ (инцидент
    // 07.12.2026, PC79 — промт КАРМАНА #1441: снимок сохранён в 00:00:21,
    // 504 пришёл в 00:00:51). Ложь в журнале уводила и разбор, и владельца.
    const gatewayTimeout = r.status === 504;
    await logMessage(db, apiBaseUrl, 'error', 'diagnostics snapshot not acknowledged', {
      component: 'sync',
      action: 'diagnostics',
      // Флаг оставляем: «сервер не ответил вовремя» — настоящий сбой, и он должен
      // быть виден владельцу. Ложной делала его ФОРМУЛИРОВКА, а не сам факт.
      critical: true,
      status: r.status,
      // Машина названа: без `clientId` запись в корзине промтов остаётся
      // «машина неизвестна», а по ней нельзя ни найти машину, ни отличить две
      // разные машины (см. `docs/pending/korzina-promtov-dyry-i-gotovnost-267.md` §3).
      clientId,
      ...(gatewayTimeout ? { gatewayTimeout: true } : {}),
    }).catch(() => {});
  }
}
