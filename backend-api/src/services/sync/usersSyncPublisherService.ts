/**
 * B3/R3 — публикатор зеркала аккаунтов.
 *
 * Строки `users` / `user_section_access` собирают PL/pgSQL-триггеры
 * (rebuild_user / rebuild_user_sections, 0086–0088). Через путь записи
 * приложения они не проходят, поэтому `last_server_seq` у них остаётся NULL, а
 * инкрементальный pull отбирает строки условием `last_server_seq > since` —
 * в SQL `NULL > n` не TRUE, значит такая строка не приезжает НИКОГДА.
 *
 * Публикатор закрывает разрыв: берёт заявки, которые триггер положил в
 * `users_sync_outbox` в своей же транзакции, и проводит соответствующие строки
 * через `writeSyncChanges` — настоящий ledger-append выдаёт seq, а обработчик в
 * applyPushBatch штампует его в PG (`updateSeqAndCollect`).
 *
 * Почему seq нельзя проставить проще (`UPDATE ... SET last_server_seq = max+1`):
 * условие доезда строгое `>`, номера раздаёт подписанная цепочка ledger'а, и
 * самодельный номер либо совпал бы с будущей транзакцией, либо ослепил бы
 * клиентов, чей курсор стоит ровно на нём.
 *
 * Живёт только на primary (singleton): ledger-append не должен идти с двух
 * инстансов одновременно.
 */
import { SyncTableName } from '@matricarmz/shared';
import { inArray, sql } from 'drizzle-orm';

import { db } from '../../database/db.js';
import { users, userSectionAccess } from '../../database/schema.js';
import { describeError, logError, logInfo } from '../../utils/logger.js';
import { writeSyncChanges, type SyncWriteInput } from './syncWriteService.js';

const PUBLISH_TICK_MS = 5_000;
/** Потолок одной пачки: ledger-append синхронный, длинная пачка держит event loop. */
const BATCH_LIMIT = 200;

const SYSTEM_ACTOR = { id: 'system', username: 'system', role: 'system' } as const;

type OutboxRow = { rowId: string; tableName: string; enqueuedAt: string };

let running = false;
let timer: NodeJS.Timeout | null = null;

function toUserInput(r: Record<string, unknown>): SyncWriteInput {
  const deletedAt = r['deletedAt'] == null ? null : Number(r['deletedAt']);
  return {
    type: deletedAt == null ? 'upsert' : 'delete',
    table: SyncTableName.Users,
    row_id: String(r['id']),
    row: {
      id: String(r['id']),
      login: String(r['login']),
      system_role: String(r['systemRole']),
      access_enabled: Boolean(r['accessEnabled']),
      delete_requested_at: r['deleteRequestedAt'] == null ? null : Number(r['deleteRequestedAt']),
      delete_requested_by: r['deleteRequestedBy'] == null ? null : String(r['deleteRequestedBy']),
      created_at: Number(r['createdAt']),
      updated_at: Number(r['updatedAt']),
      deleted_at: deletedAt,
    },
  };
}

function toSectionInput(r: Record<string, unknown>): SyncWriteInput {
  const deletedAt = r['deletedAt'] == null ? null : Number(r['deletedAt']);
  return {
    type: deletedAt == null ? 'upsert' : 'delete',
    table: SyncTableName.UserSectionAccess,
    row_id: String(r['id']),
    row: {
      id: String(r['id']),
      user_id: String(r['userId']),
      section_id: String(r['sectionId']),
      level: String(r['level']),
      created_at: Number(r['createdAt']),
      updated_at: Number(r['updatedAt']),
      deleted_at: deletedAt,
    },
  };
}

/**
 * Страховочный проход: строка без seq не доедет инкрементально никогда, поэтому
 * такие строки возвращаются в очередь независимо от заявок. Закрывает случай
 * проглоченной заявки (mirror_enqueue не имеет права ронять писателя, поэтому
 * своё исключение он гасит) и любой ручной правки в обход триггеров.
 *
 * B3/R4b, вторая сеть (инвариант 2): «строка новее своей публикации». Прямой
 * писатель после cutover — тоже вне пути записи приложения, и его триггер тоже
 * глотает отказ заявки барьером. Тогда у строки ЕСТЬ seq, но он старше её
 * содержимого: паблишер прочитал строку вне транзакции записи, опубликовал
 * протухшее, apply отбросил как stale, а ack снял заявку безусловно. Ловим
 * сравнением `updated_at` строки со штампом времени её же seq в журнале.
 */
async function enqueueSeqlessRows(): Promise<void> {
  await db.execute(sql`
    insert into users_sync_outbox (row_id, table_name, enqueued_at)
    select id, 'users', (extract(epoch from clock_timestamp()) * 1000)::bigint
      from users where last_server_seq is null
    on conflict (row_id, table_name) do nothing
  `);
  await db.execute(sql`
    insert into users_sync_outbox (row_id, table_name, enqueued_at)
    select id, 'user_section_access', (extract(epoch from clock_timestamp()) * 1000)::bigint
      from user_section_access where last_server_seq is null
    on conflict (row_id, table_name) do nothing
  `);
  await db.execute(sql`
    insert into users_sync_outbox (row_id, table_name, enqueued_at)
    select u.id, 'users', (extract(epoch from clock_timestamp()) * 1000)::bigint
      from users u
      join ledger_tx_index j on j.server_seq = u.last_server_seq
     where u.last_server_seq is not null and u.updated_at > j.created_at
    on conflict (row_id, table_name) do nothing
  `);
  await db.execute(sql`
    insert into users_sync_outbox (row_id, table_name, enqueued_at)
    select s.id, 'user_section_access', (extract(epoch from clock_timestamp()) * 1000)::bigint
      from user_section_access s
      join ledger_tx_index j on j.server_seq = s.last_server_seq
     where s.last_server_seq is not null and s.updated_at > j.created_at
    on conflict (row_id, table_name) do nothing
  `);
}

/**
 * Порядок публикации задаёт порядок seq, а тот — порядок применения на клиенте.
 *
 * ТУМБСТОУНЫ ИДУТ РАНЬШЕ ЖИВЫХ СТРОК. Логин освобождается отзывом аккаунта и
 * может быть выдан другому — сценарий штатный, 0086 его прямо разрешает. Если
 * новый владелец логина приедет к клиенту раньше тумбстоуна прежнего, апсерт
 * упрётся в частичный `users_login_live_uq`, applyPulledChanges бросит
 * исключение, курсор не сдвинется — и машина перестанет синхронизироваться
 * СОВСЕМ, повторяя ту же страницу вечно. Лечится только сносом локальной базы.
 *
 * Порядок SELECT'а такой гарантии не даёт: он зависит от плана запроса. Поэтому
 * он задан здесь явно и проверяется юнит-тестом, а не наблюдением на живой базе,
 * где нужный порядок может получиться случайно.
 */
export function orderRowsForPublication<T extends Record<string, unknown>>(rows: T[]): T[] {
  const byAge = (a: T, b: T) =>
    Number(a['updatedAt'] ?? 0) - Number(b['updatedAt'] ?? 0) || String(a['id']).localeCompare(String(b['id']));
  const isTombstone = (r: T) => r['deletedAt'] != null;
  return [...rows.filter(isTombstone).sort(byAge), ...rows.filter((r) => !isTombstone(r)).sort(byAge)];
}

/**
 * Читает пачку заявок, НЕ удаляя их. Удаление — только после успешной публикации
 * (`ackBatch`), и только если заявка с тех пор не переставлялась.
 *
 * Прежняя форма (DELETE ... RETURNING одной транзакцией до публикации) давала
 * at-most-once: падение между claim и записью теряло изменение навсегда, а
 * страховочный проход его не подбирал — он ищет строки БЕЗ seq, а у уже
 * публиковавшейся строки seq есть, просто устаревший.
 */
async function takeBatch(limit: number): Promise<OutboxRow[]> {
  const res = await db.execute(sql`
    select row_id, table_name, enqueued_at
      from users_sync_outbox
     order by enqueued_at asc, row_id asc
     limit ${limit}
  `);
  const rows = (res as unknown as { rows?: Array<Record<string, unknown>> }).rows ?? (res as unknown as Array<Record<string, unknown>>);
  return (rows ?? []).map((r) => ({
    rowId: String(r['row_id']),
    tableName: String(r['table_name']),
    enqueuedAt: String(r['enqueued_at']),
  }));
}

/**
 * Снимает заявки ПО КЛЮЧУ (row_id, table_name, enqueued_at). Если триггер
 * переставил заявку, пока шла публикация, её enqueued_at изменился — такая
 * заявка переживает ack и будет опубликована следующим проходом уже свежим
 * содержимым. Без этого правки, случившиеся во время публикации, терялись бы.
 */
async function ackBatch(claimed: OutboxRow[]): Promise<void> {
  if (claimed.length === 0) return;
  const tuples = sql.join(
    claimed.map((c) => sql`(${c.rowId}::uuid, ${c.tableName}::text, ${c.enqueuedAt}::bigint)`),
    sql`, `,
  );
  await db.execute(sql`
    delete from users_sync_outbox
     where (row_id, table_name, enqueued_at) in (${tuples})
  `);
}

/**
 * Аккаунты, которые обязаны уехать вместе со своими доступами.
 *
 * ЗАЧЕМ. Membership на клиенте собирается как INNER JOIN `users ⋈
 * user_section_access`: строка доступа без строки аккаунта бесполезна (логина в
 * ней нет, сопоставлять не с чем). А строка аккаунта публикуется в журнал ОДИН
 * раз — при заведении учётной записи, — тогда как строка доступа публикуется
 * позже, при каждой выдаче/снятии. Условие доезда строгое
 * `last_server_seq > since`, поэтому клиент, чей курсор уже выше номера строки
 * аккаунта, строку аккаунта НЕ получит НИКОГДА.
 *
 * Измерено на стенде lane1 (25.11.2026): `users` опубликованы под seq 124/125,
 * а `user_section_access` — под 678; клиент с курсором выше 125 получил доступ,
 * но не аккаунт, и membership читался пустым («раздел не выдан» при выданном).
 *
 * Поэтому аккаунт едет вместе со своими доступами: публикатор обновляет его
 * номер тем же проходом, и пара `users ⋈ user_section_access` приезжает к
 * клиенту одним окном. Порядок внутри пачки — аккаунты раньше доступов (FK),
 * его задаёт публикатор.
 */
export function accountRowsForAccessRows<
  A extends { id?: unknown },
  S extends { userId?: unknown },
>(accessRows: S[], accountsById: Map<string, A>, alreadyPublished: ReadonlySet<string> = new Set()): A[] {
  const ids = new Set<string>();
  for (const r of accessRows) {
    const id = String((r as { userId?: unknown })?.userId ?? '');
    if (id) ids.add(id);
  }
  const out: A[] = [];
  for (const id of ids) {
    if (alreadyPublished.has(id)) continue;
    const account = accountsById.get(id);
    if (account) out.push(account);
  }
  return out;
}

/** Один проход публикации. Возвращает число опубликованных строк. */
export async function publishPendingUserRows(): Promise<number> {
  const claimed = await takeBatch(BATCH_LIMIT);
  if (claimed.length === 0) return 0;

  const userIds = claimed.filter((c) => c.tableName === SyncTableName.Users).map((c) => c.rowId);
  const sectionIds = claimed.filter((c) => c.tableName === SyncTableName.UserSectionAccess).map((c) => c.rowId);

  const userRows = userIds.length
    ? await db.select().from(users).where(inArray(users.id, userIds as string[]))
    : [];
  const sectionRows = sectionIds.length
    ? await db.select().from(userSectionAccess).where(inArray(userSectionAccess.id, sectionIds as string[]))
    : [];

  // Аккаунт едет вместе со своим доступом: без него клиент не соберёт membership
  // (INNER JOIN users ⋈ user_section_access) — см. accountRowsForAccessRows.
  const accessUserIds = [...new Set(sectionRows.map((r) => String(r.userId)))];
  const companionAccounts = accessUserIds.length
    ? await db.select().from(users).where(inArray(users.id, accessUserIds as string[]))
    : [];
  const accountsById = new Map(companionAccounts.map((r) => [String(r.id), r]));
  const alreadyPublished = new Set(userRows.map((r) => String(r.id)));
  const companionRows = accountRowsForAccessRows(
    sectionRows as Array<{ userId?: unknown }>,
    accountsById as Map<string, (typeof companionAccounts)[number]>,
    alreadyPublished,
  );

  // Заявка на строку, которой в PG больше нет, просто снимается: публиковать
  // нечего, а тумбстоуны зеркало держит само (0088).
  const inputs: SyncWriteInput[] = [
    // Аккаунты раньше доступов: FK user_id -> users, и клиентская чистка
    // FK-сирот снесла бы доступы, приехавшие раньше своего аккаунта.
    ...orderRowsForPublication(userRows as Array<Record<string, unknown>>).map(toUserInput),
    ...orderRowsForPublication(companionRows as Array<Record<string, unknown>>).map(toUserInput),
    ...orderRowsForPublication(sectionRows as Array<Record<string, unknown>>).map(toSectionInput),
  ];

  if (inputs.length > 0) {
    // allowSyncConflicts: публикуем ТЕКУЩЕЕ содержимое строки из PG — это не
    // клиентский пуш, конфликтовать не с чем; этот же флаг служит обработчику в
    // applyPushBatch признаком серверной записи.
    await writeSyncChanges(inputs, SYSTEM_ACTOR, { allowSyncConflicts: true });
  }
  // Ack только после успешной записи: исключение выше оставляет заявки в очереди.
  await ackBatch(claimed);
  // Возвращаем число ОБРАБОТАННЫХ ЗАЯВОК, а не опубликованных строк: цикл в
  // runUsersSyncPublisherOnce должен останавливаться на «заявок больше нет», а
  // не на «публиковать было нечего» (заявка на исчезнувшую строку легальна).
  return claimed.length;
}

/**
 * Один полный проход: страховочный сбор бесшовных строк + опустошение очереди.
 * Экспортируется ради приёмки в CI и ops-прогона; серверные двери его НЕ зовут
 * специально — обязанность «не забыть опубликовать» и есть то, что этот
 * механизм убирает. Задержка публикации ограничена тиком.
 */
export async function runUsersSyncPublisherOnce(): Promise<number> {
  await enqueueSeqlessRows();
  let total = 0;
  // Пачками, пока очередь не опустеет: разовый бэкфилл (0088) кладёт в неё
  // сразу все строки, и одним проходом их брать незачем.
  //
  // Потолок итераций — страховка от бесконечного цикла: заявка, переставленная
  // во время публикации, ack переживает намеренно, и при непрерывном потоке
  // правок очередь могла бы не опустеть никогда. Недоделанное подберёт
  // следующий тик; терять нечего, потому что заявки остаются в очереди.
  const MAX_PASSES = 100;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const n = await publishPendingUserRows();
    total += n;
    if (n === 0) break;
  }
  return total;
}

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const total = await runUsersSyncPublisherOnce();
    if (total > 0) logInfo('users mirror published', { claims: total });
  } catch (e) {
    logError('users mirror publish failed', describeError(e));
  } finally {
    running = false;
  }
}

export function startUsersSyncPublisher(): void {
  if (timer) return;
  timer = setInterval(() => void tick(), PUBLISH_TICK_MS);
  timer.unref?.();
  void tick();
  logInfo('users sync publisher started', { tickMs: PUBLISH_TICK_MS });
}

export function stopUsersSyncPublisher(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
