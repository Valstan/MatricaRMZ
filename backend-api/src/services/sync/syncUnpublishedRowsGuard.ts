/**
 * Сторож «строка синхронизации без номера в журнале» (промт КАРМАНА #510).
 *
 * Дыра, закрытая промтом КАРМАНА #503 (PR 2263), стоила месяцы тихих потерь:
 * правка значения атрибута лежала в базе, номер в журнале синхронизации ей не
 * выдавался, pull (`last_server_seq > since`) её не привозил — ошибок нет,
 * интерфейс молчит, теряются названия, ИНН, КПП, адреса. Причина найдена и
 * починена, но СТОРОЖА не было: если дыра появится снова (в том числе в новом
 * коде), её заметят только по жалобе «подсказка не работает».
 *
 * Сторож читает (ТОЛЬКО SELECT) строки синхронизации без номера и, если они
 * есть, заводит событие в «Критические события» — владелец видит провал сам,
 * без жалобы.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * ГДЕ `NULL` — АВАРИЯ, А ГДЕ ЗАКОНЕН (главное решение сторожа)
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Инвариант, который держит сторож: **строка помечена опубликованной
 * (`sync_status = 'synced'`), а номера в журнале у неё нет (`last_server_seq IS
 * NULL`) ⇒ строка не будет доставлена парку НИКОГДА**. Инкрементальный pull
 * отбирает строки условием `last_server_seq > since`, а в SQL `NULL > n` не
 * TRUE (см. `ledgerService.ts`: «строка без штампа не доедет до клиентов
 * никогда»).
 *
 * Почему `sync_status` — обязательная часть условия, а не украшение: зеркала
 * серверных дверей пишут строку с `sync_status = 'pending'`, и публикатор
 * зеркала снимает флаг (`applyPushBatch` ставит `sync_status = 'synced'` и
 * штампует `last_server_seq` в одной транзакции). «Опубликовано, но без
 * номера» — дыра; «ждёт публикации» — законное состояние.
 *
 * Второй отсекатель — ВОЗРАСТ строки (`updated_at`): дверь пишет строку и
 * публикует её в том же проходе, между этими шагами есть окно в миллисекунды,
 * где строка уже `synced`, а номера ещё нет. Такое окно — не авария, поэтому
 * сторож смотрит только на строки старше порога (по умолчанию 30 минут).
 *
 * ТАБЛИЦЫ ВНЕ КОНТРАКТА СИНКА (`service_price_history`, `service_price_orders`)
 * в проверку НЕ входят: колонка у них есть, но в `SyncTableName` их нет —
 * это серверные таблицы, sync-колонки у них от шаблона (список
 * `serverOnlySyncTables.ts` — общий со сторожем схемы синка).
 *
 * ─────────────────────────────────────────────────────────────────────────
 * ДЕДУПЛИКАЦИЯ
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Собственная дедупликация сторожа (окно `ingestServerCriticalEvent` — минута,
 * намного меньше интервала сторожа, поэтому её не хватает):
 *  - событие заводится, только если ЧИСЛО строк изменилось (новая правка) или
 *    прошло не меньше суток с прошлого сообщения по этой таблице (напоминание
 *    «дыра всё ещё тут»);
 *  - состояние восстанавливается из файла событий при каждом проходе, поэтому
 *    перезапуск бэкенда не плодит дубликаты;
 *  - `dedupMessage` = «таблица:число» ⇒ отпечаток события одинаков для
 *    одинаковых чисел.
 *
 * Уровень события — `warn`: такие события НЕ уходят в Telegram/МАКС
 * (`shouldAlertEvent` пропускает `warn`) и не попадают в корзину промтов
 * КАРМАНА (`shouldSendEventToBasket` пропускает `warn`) — живут в
 * «Критических событиях» и не заливают ленту тревог. Ложная тревога хуже
 * молчания.
 */
import { pool } from '../../database/db.js';
import { ingestServerCriticalEvent, listCriticalEvents } from '../criticalEventsService.js';
import { getInstanceRole, shouldRunBackgroundJobs } from '../instanceRole.js';
import { describeError, logInfo, logWarn } from '../../utils/logger.js';
import { SERVER_ONLY_SYNC_TABLES } from './serverOnlySyncTables.js';

/** Код события в «Критических событиях». Свой, чтобы отличить от чужих. */
export const UNPUBLISHED_ROWS_EVENT_CODE = 'server.sync.unpublished_rows';

/** Код события о том, что САМ сторож не смог отработать (сторож перестал сторожить). */
export const GUARD_FAILED_EVENT_CODE = 'server.sync.unpublished_guard_failed';

/** Интервал прохода по умолчанию: 15 минут. */
export const DEFAULT_GUARD_INTERVAL_MS = 15 * 60_000;
/** Порог возраста строки по умолчанию: 30 минут (окно «записал, ещё не опубликовал» — миллисекунды). */
export const DEFAULT_GUARD_AGE_MS = 30 * 60_000;
/** Потолок строк, просмотренных по одной таблице за проход. */
export const DEFAULT_GUARD_MAX_ROWS = 1_000;
/** Как часто напоминать о не изменившемся числе (сутки). */
export const DEFAULT_GUARD_REPEAT_AFTER_MS = 24 * 60 * 60_000;
/** Сколько неудачных проходов подряд ⇒ событие «сторож не отработал». */
export const DEFAULT_GUARD_FAILURES_BEFORE_EVENT = 3;

/**
 * Класс строки по способу публикации. От него зависит, что означает `NULL`.
 *
 * - `canonical` — строка пишется и публикуется в одном проходе (клиентский
 *   push → `applyPushBatch`, серверная дверь → `recordSyncChanges`): запись и
 *   штамп `last_server_seq` — одна транзакция. Номера нет ⇒ публикация не
 *   состоялась (или выпала из журнала — дыра промта КАРМАНА #503).
 * - `mirror` — строку ведёт серверная дверь с `sync_status = 'pending'`, а
 *   публикатор зеркала доводит её до журнала и снимает флаг. «`synced` + без
 *   номера» ⇒ флаг снят, а номер не проставлен — дыра с другой стороны.
 */
export type GuardedSyncTableKind = 'canonical' | 'mirror';

export type GuardedSyncTable = {
  /** Имя таблицы в PostgreSQL. */
  table: string;
  /** Способ публикации — см. `GuardedSyncTableKind`. */
  kind: GuardedSyncTableKind;
  /** Почему строка без номера здесь — авария, а не законное состояние. */
  why: string;
};

/**
 * Проверяемые таблицы.
 *
 * Критерий включения: таблица контракта синка (`SyncTableName`), у неё есть
 * колонка `last_server_seq`, и строка в ней обязана получить номер журнала —
 * либо сразу при записи (канонический путь), либо когда её опубликует
 * зеркальный публикатор. В обоих случаях «`synced` + без номера» означает,
 * что строка не будет доставлена парку.
 *
 * Обоснование по каждой таблице — в поле `why`: это и есть ответ на вопрос
 * «где `NULL` — авария, а где законно». Список не копия контракта, а
 * разбирающийся список: полнота проверяется тестом-сторожем
 * (`syncUnpublishedRowsGuard.contract.test.ts`).
 */
export const GUARDED_SYNC_TABLES: readonly GuardedSyncTable[] = [
  // ── Канонический путь: запись и публикация в одном проходе ──────────────
  { table: 'entity_types', kind: 'canonical', why: 'клиент регистрирует типы, дверь публикует тут же — номера нет ⇒ строка не доехала' },
  { table: 'entities', kind: 'canonical', why: 'карточка сущности: дверь публикует в том же проходе — номера нет ⇒ карточка не доехала' },
  { table: 'attribute_defs', kind: 'canonical', why: 'поле карточки: публикация синхронна с записью — номера нет ⇒ поле не доехало' },
  { table: 'attribute_values', kind: 'canonical', why: 'значение поля: та же дыра, что стоила месяцев потерь (промт #503) — номера нет ⇒ правка не доехала' },
  { table: 'operations', kind: 'canonical', why: 'операция: публикуется вместе с записью — номера нет ⇒ операция не доехала' },
  { table: 'notes', kind: 'canonical', why: 'заметка: публикуется вместе с записью — номера нет ⇒ заметка не доехала' },
  { table: 'note_shares', kind: 'canonical', why: 'доступ к заметке: публикуется вместе с записью — номера нет ⇒ доступ не доехал' },
  { table: 'card_drafts', kind: 'canonical', why: 'черновик карточки: публикуется вместе с записью — номера нет ⇒ черновик не доехал' },
  { table: 'chat_messages', kind: 'canonical', why: 'сообщение чата: публикуется вместе с записью — номера нет ⇒ сообщение не доехало' },
  { table: 'chat_reads', kind: 'canonical', why: 'отметка о прочтении: публикуется вместе с записью — номера нет ⇒ отметка не доехала' },
  { table: 'chat_rooms', kind: 'canonical', why: 'комната чата: публикуется вместе с записью — номера нет ⇒ комната не доехала' },
  { table: 'ai_chat_requests', kind: 'canonical', why: 'запрос ИИ: публикуется вместе с записью — номера нет ⇒ запрос не доехал' },
  { table: 'erp_nomenclature', kind: 'canonical', why: 'номенклатура: писатели идут через журнал (`signAndAppendDetailed`/`recordSyncChanges`), который и штампует номер' },
  { table: 'erp_engine_assembly_bom', kind: 'canonical', why: 'спецификация сборки: публикуется вместе с записью — номера нет ⇒ спецификация не доехала' },
  { table: 'erp_engine_assembly_bom_lines', kind: 'canonical', why: 'строки спецификации: публикуются вместе с записью — номера нет ⇒ строки не доехали' },
  { table: 'erp_engine_assembly_bom_brand_links', kind: 'canonical', why: 'связи спецификации с марками: публикуются вместе с записью — номера нет ⇒ связи не доехали' },
  { table: 'erp_engine_instances', kind: 'canonical', why: 'карточка двигателя (строгая): публикуется вместе с записью — номера нет ⇒ карточка не доехала' },
  { table: 'erp_engine_inventory_lines', kind: 'canonical', why: 'детали двигателя: публикуются вместе с записью — номера нет ⇒ детали не доехали' },
  { table: 'erp_contract_payment_slots', kind: 'canonical', why: 'платёжные слоты договора: публикуются вместе с записью — номера нет ⇒ слоты не доехали' },
  { table: 'erp_contract_payments', kind: 'canonical', why: 'платежи договора: публикуются вместе с записью — номера нет ⇒ платежи не доехали' },
  { table: 'erp_engine_cards', kind: 'canonical', why: 'карточка двигателя (E3): публикуется вместе с записью — номера нет ⇒ карточка не доехала' },
  { table: 'erp_product_cards', kind: 'canonical', why: 'карточка изделия (заказ 09.12.2026): публикуется вместе с записью — номера нет ⇒ карточка не доехала' },
  { table: 'erp_product_card_numbers', kind: 'mirror', why: 'реестр номеров изделий: сервер выдаёт номер, публикатор зеркала ведёт строку в журнал' },

  // ── Зеркала серверных дверей: номер даёт публикатор зеркала ─────────────
  { table: 'users', kind: 'mirror', why: 'зеркало аккаунтов: публикатор B3/R3 снимает флаг только после проштамповки seq' },
  { table: 'user_section_access', kind: 'mirror', why: 'зеркало доступов: тот же публикатор — снятый флаг без номера означает потерянную строку доступа' },
  { table: 'warehouse_locations', kind: 'mirror', why: 'зеркало складов и цехов: публикатор доводит строку до журнала' },
  { table: 'erp_counterparties', kind: 'mirror', why: 'зеркало контрагентов (сборщик словарей) — без номера теряются названия, ИНН, КПП, адреса' },
  { table: 'erp_contracts', kind: 'mirror', why: 'зеркало договоров (сборщик словарей) — без номера договор парку не приедет' },
  { table: 'directory_engine_brands', kind: 'mirror', why: 'зеркало марок двигателей (сборщик словарей)' },
  { table: 'directory_services', kind: 'mirror', why: 'зеркало услуг (сборщик словарей, B5a)' },
  { table: 'directory_nomenclature_groups', kind: 'mirror', why: 'зеркало групп номенклатуры (сборщик словарей, B5b)' },
  { table: 'directory_units', kind: 'mirror', why: 'зеркало единиц измерения (сборщик словарей, B5b)' },
  { table: 'directory_stock_write_off_reasons', kind: 'mirror', why: 'зеркало причин списания (сборщик словарей, B5b)' },
  { table: 'directory_categories', kind: 'mirror', why: 'категории (сборщик словарей + дверь /categories, B5d)' },
  { table: 'directory_positions', kind: 'mirror', why: 'должности (сборщик словарей + дверь /positions, B5d)' },
  { table: 'directory_departments', kind: 'mirror', why: 'подразделения (сборщик словарей + дверь /departments, B5d)' },
  { table: 'ui_screens', kind: 'mirror', why: 'экраны конструктора (публикатор словарей + push клиента, B5d)' },
  { table: 'erp_tool_instances', kind: 'mirror', why: 'зеркало инструмента (сборщик словарей, B5c)' },
  { table: 'directory_tool_properties', kind: 'mirror', why: 'зеркало свойств инструмента (сборщик словарей, B5c)' },
  { table: 'erp_engine_numbers', kind: 'mirror', why: 'реестр номеров РМЗ: сервер выдаёт номер, публикатор зеркала ведёт строку в журнал' },
  { table: 'erp_employee_cards', kind: 'mirror', why: 'карточки сотрудников (ЗУП): публикатор зеркала доводит строку до журнала' },
  { table: 'employees', kind: 'mirror', why: 'HR-карточки сотрудников (B6.1a): триггеры EAV + публикатор словарей' },
  { table: 'ppe_norm_sets', kind: 'mirror', why: 'наборы норм СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_norm_lines', kind: 'mirror', why: 'нормы СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_norm_line_specs', kind: 'mirror', why: 'спеки норм СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_issue_cards', kind: 'mirror', why: 'карточки выдачи СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_card_norms', kind: 'mirror', why: 'нормы по карточкам СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_issue_entries', kind: 'mirror', why: 'выдачи СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_absences', kind: 'mirror', why: 'отсутствия СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_groups', kind: 'mirror', why: 'группы СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_group_members', kind: 'mirror', why: 'состав групп СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_group_norms', kind: 'mirror', why: 'нормы групп СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_collectives', kind: 'mirror', why: 'коллективы СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_collective_lines', kind: 'mirror', why: 'строки коллективов СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_occupation_ref', kind: 'mirror', why: 'профессии по приказу Минтруда: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_employee_cards', kind: 'mirror', why: 'карточки сотрудников СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'ppe_print_templates', kind: 'mirror', why: 'печатные формы СИЗ: публикатор зеркала доводит строку до журнала' },
  { table: 'signature_defaults', kind: 'mirror', why: 'умолчания подписей: публикатор зеркала доводит строку до журнала' },
  { table: 'erp_production_programs', kind: 'mirror', why: 'шапка производственной программы: публикатор зеркала доводит строку до журнала' },
  { table: 'erp_production_program_rows', kind: 'mirror', why: 'строки производственной программы: публикатор зеркала доводит строку до журнала' },
  { table: 'erp_engine_reclamations', kind: 'mirror', why: 'рекламации двигателя: публикатор зеркала доводит строку до журнала' },
  { table: 'erp_engine_visits', kind: 'mirror', why: 'реестр заездов двигателя: публикатор зеркала доводит строку до журнала' },
  { table: 'erp_part_instances', kind: 'mirror', why: 'экземпляры деталей: публикатор зеркала доводит строку до журнала' },
  { table: 'erp_part_instance_events', kind: 'mirror', why: 'события экземпляров: публикатор зеркала доводит строку до журнала' },
  { table: 'erp_employee_children', kind: 'mirror', why: 'карточки детей сотрудников: публикатор зеркала доводит строку до журнала' },
  { table: 'erp_org_events', kind: 'mirror', why: 'организационные мероприятия: публикатор зеркала доводит строку до журнала' },
  { table: 'erp_gift_records', kind: 'mirror', why: 'журнал выдачи подарков: публикатор зеркала доводит строку до журнала' },
];

/**
 * Таблицы, которые сторож НЕ проверяет, и почему.
 *
 * «Ложная тревога хуже молчания»: сторож, который регулярно кричит на
 * ожидаемое, перестают читать. Здесь каждое «не проверяем» — с причиной.
 */
export const SKIPPED_SYNC_TABLES: readonly { table: string; why: string }[] = [
  {
    table: 'user_presence',
    why: 'по замыслу НЕ входит в журнал: индикатор «онлайн» живёт только в своей таблице и в журнал не пишется (syncWriteService.ts, фильтр ledgerInputs). NULL здесь — норма, а не авария',
  },
  {
    table: 'audit_log',
    why: 'журнал действий: серверные строки пишутся напрямую (pushBudgetService, clientRemovalService, deletedObjectsService, statisticsAuditService) и по контракту в журнал синка не публикуются — тот же вывод сделан в restampUnjournaledRows.ts (таблица пропускается)',
  },
  {
    table: 'erp_reg_stock_balance',
    why: 'колонки last_server_seq у таблицы нет вовсе: регистр считает сервер по проведённым документам',
  },
  {
    table: 'erp_reg_stock_movements',
    why: 'колонки last_server_seq у таблицы нет вовсе: регистр считает сервер по проведённым документам',
  },
  // Серверные таблицы вне контракта синка — список общий со сторожем схемы
  // (serverOnlySyncTables.ts): один источник правды на двоих, иначе списки разъедутся
  // и один из сторожей снова закричит на законное состояние.
  ...SERVER_ONLY_SYNC_TABLES.map((item) => ({ table: item.table, why: item.why })),
];

/** Имя таблицы — только из белого списка: параметром в SQL не подставляется. */
const SAFE_TABLE_NAME = /^[a-z0-9_]+$/;

export type UnpublishedRowsFinding = {
  table: string;
  /** Сколько строк без номера насчитал проход (потолок — `maxRows`). */
  count: number;
  /** Из них живых (не удалённых). */
  live: number;
  /** Проход упёрся в потолок просмотра — число неполное. */
  capped: boolean;
};

export type UnpublishedRowsGuardOptions = {
  /** Порог возраста строки (мс): строки свежее него не считаются. */
  ageGuardMs?: number;
  /** Потолок строк, просмотренных по одной таблице за проход. */
  maxRows?: number;
  /** Как часто напоминать о не изменившемся числе. */
  repeatAfterMs?: number;
};

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  return fallback;
}

function parseNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(raw ?? fallback);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

/**
 * Включён ли сторож. По умолчанию — ДА: сторож без выключателя был бы
 * сторожем, который никто не включил; выключатель нужен владельцу, чтобы
 * снять его на боевом экземпляре одной переменной окружения.
 */
export function isUnpublishedRowsGuardEnabled(): boolean {
  return parseBool(process.env.MATRICA_SYNC_UNPUBLISHED_GUARD_ENABLED, true);
}

export function unpublishedRowsGuardIntervalMs(): number {
  return parseNumber(
    process.env.MATRICA_SYNC_UNPUBLISHED_GUARD_INTERVAL_MS,
    DEFAULT_GUARD_INTERVAL_MS,
    60_000,
    24 * 60 * 60_000,
  );
}

function unpublishedRowsGuardAgeMs(): number {
  return parseNumber(process.env.MATRICA_SYNC_UNPUBLISHED_GUARD_AGE_MS, DEFAULT_GUARD_AGE_MS, 0, 30 * 24 * 60 * 60_000);
}

function unpublishedRowsGuardMaxRows(): number {
  return parseNumber(process.env.MATRICA_SYNC_UNPUBLISHED_GUARD_MAX_ROWS, DEFAULT_GUARD_MAX_ROWS, 1, 100_000);
}

/**
 * Текст запроса по одной таблице.
 *
 * Только SELECT. Значения подставляются параметрами: `$1` — порог возраста
 * строки (мс), `$2` — потолок просмотренных строк. Потолок ограничивает
 * ПРОСМОТРЕННЫЕ строки (не результат): у таблиц с индексом `*_seq_idx` проход
 * идёт по индексу, и NULL-строки в нём лежат — то есть большие таблицы целиком
 * не сканируются. Для таблиц без такого индекса планировщик делает
 * последовательное сканирование (замер — в отчёте нитки); миграции с индексами
 * — вне границ этой задачи.
 */
export function buildUnpublishedRowsQuery(table: string): string {
  if (!SAFE_TABLE_NAME.test(table)) {
    throw new Error(`sync_unpublished_guard: недопустимое имя таблицы: ${table}`);
  }
  return `select count(*)::int as seen,
               count(*) filter (where deleted_at is null)::int as live
          from (
            select deleted_at
              from public.${table}
             where last_server_seq is null
               and sync_status = 'synced'
               and updated_at < $1
             limit $2
           ) s`;
}

/**
 * Один проход: читает строки синхронизации без номера. Ничего не пишет.
 */
export async function scanUnpublishedSyncRows(
  opts: UnpublishedRowsGuardOptions = {},
): Promise<UnpublishedRowsFinding[]> {
  const ageGuardMs = opts.ageGuardMs ?? unpublishedRowsGuardAgeMs();
  const maxRows = opts.maxRows ?? unpublishedRowsGuardMaxRows();
  const threshold = Date.now() - ageGuardMs;
  const findings: UnpublishedRowsFinding[] = [];

  for (const { table } of GUARDED_SYNC_TABLES) {
    const sql = buildUnpublishedRowsQuery(table);
    const res = await pool.query(sql, [threshold, maxRows]);
    const seen = Number(res?.rows?.[0]?.seen ?? 0);
    const live = Number(res?.rows?.[0]?.live ?? 0);
    if (seen > 0) findings.push({ table, count: seen, live, capped: seen >= maxRows });
  }
  return findings;
}

type ReportedState = { count: number; at: number };

/**
 * Состояние «что уже сообщали» по каждой таблице.
 *
 * Восстанавливается из файла событий, поэтому перезапуск бэкенда не плодит
 * дубликаты: событие живёт в ленте «Критических событий» с теми же полями.
 */
function readReportedState(): Map<string, ReportedState> {
  const state = new Map<string, ReportedState>();
  for (const event of listCriticalEvents({ days: 3, limit: 1000 })) {
    if (event.eventCode !== UNPUBLISHED_ROWS_EVENT_CODE) continue;
    try {
      const details = JSON.parse(event.aiDetails ?? '{}') as { table?: string; count?: number };
      const table = String(details.table ?? '').trim();
      if (!table) continue;
      // События отсортированы по убыванию времени ⇒ первое по таблице и есть
      // последнее сообщение по ней.
      if (state.has(table)) continue;
      state.set(table, { count: Number(details.count ?? 0), at: Number(event.createdAt ?? 0) });
    } catch {
      // Событие без разобранных деталей — просто не даёт нам состояния.
    }
  }
  return state;
}

function buildHumanMessage(table: string, count: number, live: number, capped: boolean): string {
  const amount = capped ? `не менее ${count}` : String(count);
  const rows = count === 1 ? 'строка' : 'строки';
  return (
    `Таблица ${table}: ${amount} ${rows} без номера в журнале синхронизации` +
    ` (из них живых ${live}). Такие строки лежат в базе, но номер в журнале им не выдан,` +
    ` поэтому инкрементальный pull их парку не привезёт — правки в них молча теряются.`
  );
}

/**
 * Один полный проход сторожа: обход → события.
 *
 * Возвращает, сколько событий заведено (0 — всё чисто).
 */
export async function runUnpublishedRowsGuardOnce(
  opts: UnpublishedRowsGuardOptions = {},
): Promise<{ raised: number; findings: UnpublishedRowsFinding[] }> {
  const repeatAfterMs = opts.repeatAfterMs ?? DEFAULT_GUARD_REPEAT_AFTER_MS;
  const reported = readReportedState();
  const findings = await scanUnpublishedSyncRows(opts);
  let raised = 0;

  for (const finding of findings) {
    const prev = reported.get(finding.table);
    const now = Date.now();
    const changed = !prev || prev.count !== finding.count;
    const stale = !prev || now - prev.at >= repeatAfterMs;
    if (!changed && !stale) continue;

    ingestServerCriticalEvent({
      eventCode: UNPUBLISHED_ROWS_EVENT_CODE,
      title: `Строки синхронизации без номера: ${finding.table}`,
      humanMessage: buildHumanMessage(finding.table, finding.count, finding.live, finding.capped),
      category: 'sync',
      severity: 'warn',
      aiDetails: {
        source: 'server',
        table: finding.table,
        count: finding.count,
        live: finding.live,
        capped: finding.capped,
        ageGuardMs: opts.ageGuardMs ?? unpublishedRowsGuardAgeMs(),
        maxRows: opts.maxRows ?? unpublishedRowsGuardMaxRows(),
        at: now,
      },
      // Отпечаток одинаков для одинаковых чисел: повторный проход с тем же
      // числом не должен плодить события.
      dedupMessage: `${finding.table}:${finding.count}`,
    });
    reported.set(finding.table, { count: finding.count, at: now });
    raised += 1;
  }

  // Таблицы, где строк не осталось, из состояния убираем: новая дыра в той же
  // таблице должна быть замечена сразу, а не через сутки.
  const dirty = new Set(findings.map((f) => f.table));
  for (const table of Array.from(reported.keys())) {
    if (!dirty.has(table)) reported.delete(table);
  }

  if (raised > 0) {
    logInfo(
      'sync guard: строки синхронизации без номера в журнале',
      { tables: findings.map((f) => `${f.table}:${f.count}`) },
      { critical: true },
    );
  }
  return { raised, findings };
}

let timer: NodeJS.Timeout | null = null;
let running = false;
let consecutiveFailures = 0;
let failureEventRaised = false;

/**
 * Запуск в фоне — тем же паттерном, что соседние службы
 * (`startCriticalEventsTelegramService`): интервал через `setInterval` и
 * проверка роли инстанса, чтобы на не-primary экземпляре сторож не поднимался.
 */
export function startUnpublishedRowsGuard(): void {
  if (timer) return;

  const instanceRole = getInstanceRole();
  if (!shouldRunBackgroundJobs(instanceRole)) {
    logInfo(
      'sync guard (строки без номера) не поднят: не-primary инстанс',
      { instanceRole: instanceRole || 'primary' },
      { critical: true },
    );
    return;
  }

  if (!isUnpublishedRowsGuardEnabled()) {
    logInfo(
      'sync guard (строки без номера) выключен через MATRICA_SYNC_UNPUBLISHED_GUARD_ENABLED',
      {},
      { critical: true },
    );
    return;
  }

  const intervalMs = unpublishedRowsGuardIntervalMs();

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runUnpublishedRowsGuardOnce();
      consecutiveFailures = 0;
      failureEventRaised = false;
    } catch (e) {
      consecutiveFailures += 1;
      // warn, а не error: неисправность самого сторожа не должна превращаться
      // в поток тревог. Но и молчать нельзя — сторож, который перестал
      // сторожить, хуже отсутствия сторожа: событие заводится один раз на
      // весь сбой (а не на каждый проход), и снимается после первого удачного.
      logWarn('sync guard (строки без номера) не отработал', { ...describeError(e), failures: consecutiveFailures });
      if (!failureEventRaised && consecutiveFailures >= DEFAULT_GUARD_FAILURES_BEFORE_EVENT) {
        failureEventRaised = true;
        ingestServerCriticalEvent({
          eventCode: GUARD_FAILED_EVENT_CODE,
          title: 'Сторож строк синхронизации без номера не отработал',
          humanMessage:
            `Сторож «строка синхронизации без номера» не смог отработать ${consecutiveFailures} раз(а) подряд.` +
            ` Пока сторож молчит, дыра в журнале синхронизации остаётся незамеченной.`,
          category: 'sync',
          severity: 'error',
          aiDetails: { source: 'server', failures: consecutiveFailures, error: String(e) },
          dedupMessage: GUARD_FAILED_EVENT_CODE,
        });
      }
    } finally {
      running = false;
    }
  };

  void tick();
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  logInfo('sync guard (строки без номера) запущен', { intervalMs }, { critical: true });
}

export function stopUnpublishedRowsGuard(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
