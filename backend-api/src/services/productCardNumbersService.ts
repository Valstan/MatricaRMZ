/**
 * Сквозной номер карточки ИЗДЕЛИЯ (`ИЗД12`) — выдача сервером.
 *
 * По образцу номера карточки двигателя (`engineNumbersService.ts`, `RMZ451`): номер
 * принадлежит СОЗДАНИЮ карточки, не переиспользуется никогда и выдаёт его сервер.
 * Клиент только читает (реплика реестра едет обычным pull) — приложение работает
 * офлайн, а номер обязан быть сквозным по заводу.
 *
 * **Почему сверка, а не хук.** Клиент создаёт карточку офлайн и уходит в push; номер
 * выдаёт сервер. Сверка спрашивает сервер, «какие карточки изделий есть и без номера»,
 * а не ловит событие в момент, когда его может не быть (пока карточка не доехала).
 *
 * **Карточка изделия — та же карточка двигателя** (`entities` типа `engine`), у которой
 * `erp_engine_cards.product_type` = product/part. Поэтому:
 *   · выдача РМЗ-номеров такую карточку ПРОПУСКАЕТ (номер у неё — из этого реестра, а
 *     два номера у одной карточки — бессмыслица; см. `engineNumbersService.ts`);
 *   · выдача номера изделия, наоборот, берёт только такие карточки.
 *
 * Номер лежит в РЕЕСТРЕ (`erp_product_card_numbers`), а не в строке карточки: колонки
 * `product_number` у `erp_engine_cards` нет, и карточка показывает номер из реестра по
 * `product_id` (= id карточки).
 */
import {
  PRODUCT_CARD_PRODUCT_TYPES,
  SyncTableName,
  formatProductCardNumber,
  resolveEngineInternalNumberYear,
} from '@matricarmz/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { db } from '../database/db.js';
import {
  entities,
  entityTypes,
  erpEngineCards,
  erpProductCardNumbers,
} from '../database/schema.js';
import { describeError, logError, logInfo } from '../utils/logger.js';
import { writeSyncChanges, type SyncWriteActor, type SyncWriteInput } from './sync/syncWriteService.js';

/** Код типа карточки двигателя в EAV (`entity_types.code`). */
const ENGINE_ENTITY_TYPE = 'engine';
/** Столько карточек разбираем за один проход; повторный проход догоняет остальные. */
const BATCH_LIMIT = 2000;

const SYSTEM_ACTOR: SyncWriteActor = { id: 'system', username: 'system', role: 'system' };

let running = false;

export type ProductCardNumberReconcileResult = {
  /** Сколько номеров выдано этим проходом. */
  issued: number;
  /** Проход уже идёт в этом процессе — работа передана ему. */
  busy: boolean;
};

function asNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Карточки изделий без номера: `product_type` задан (product/part) ⇒ это изделие или
 * деталь, а не двигатель. Пустое значение вида — двигатель (правило домена
 * `domain/productCard.ts`), и такой карточке номер из этого реестра не выдаётся.
 */
async function findProductCardsWithoutNumber(): Promise<Array<{ id: string; createdAt: number }>> {
  const rows = await db
    .select({ id: entities.id, createdAt: entities.createdAt })
    .from(entities)
    .innerJoin(entityTypes, eq(entityTypes.id, entities.typeId))
    .innerJoin(erpEngineCards, eq(erpEngineCards.id, entities.id))
    .leftJoin(erpProductCardNumbers, eq(erpProductCardNumbers.productId, entities.id))
    .where(
      and(
        eq(entityTypes.code, ENGINE_ENTITY_TYPE),
        isNull(entities.deletedAt),
        // Вид экземпляра — по доменному правилу (`domain/productCard.ts`,
        // набор `PRODUCT_CARD_PRODUCT_TYPES`): product/part ⇒ изделие; пусто, null
        // или явное 'engine' ⇒ двигатель.
        inArray(erpEngineCards.productType, [...PRODUCT_CARD_PRODUCT_TYPES]),
        isNull(erpProductCardNumbers.id),
      ),
    )
    // Порядок обязан быть воспроизводимым: иначе бэкофилл и обычная выдача дадут
    // разные номера одним и тем же карточкам.
    .orderBy(asc(entities.createdAt), asc(entities.id))
    .limit(BATCH_LIMIT);
  return rows.map((r) => ({ id: String(r.id), createdAt: asNumber(r.createdAt) }));
}

/**
 * Один идемпотентный проход: выдать номера карточкам изделий, у которых их нет.
 *
 * Номера выдаёт последовательность `product_card_seq` (миграция 0150): nextval не
 * транзакционен, поэтому откат «сжигает» номер — так и просил владелец, номер уже
 * использован.
 */
export async function reconcileProductCardNumbers(
  opts: { actor?: SyncWriteActor } = {},
): Promise<ProductCardNumberReconcileResult> {
  if (running) return { issued: 0, busy: true };
  running = true;
  const actor = opts.actor ?? SYSTEM_ACTOR;
  try {
    const candidates = await findProductCardsWithoutNumber();
    if (candidates.length === 0) return { issued: 0, busy: false };

    const seqResult = await db.execute(
      sql`select nextval('product_card_seq') as seq from generate_series(1, ${candidates.length})`,
    );
    const seqs = ((seqResult as unknown as { rows?: Array<{ seq: unknown }> }).rows ?? []).map((r) =>
      asNumber(r.seq),
    );
    if (seqs.length !== candidates.length) {
      throw new Error(`product_card_seq: выдано ${seqs.length} номеров на ${candidates.length} карточек`);
    }

    const ts = Date.now();
    const year = resolveEngineInternalNumberYear(ts);
    const inputs: SyncWriteInput[] = candidates.map((c, i) => ({
      type: 'upsert',
      // id строки реестра = id карточки (как у реестра номеров РМЗ): тогда
      // повторная выдача — ТОТ ЖЕ upsert по тому же ключу, а не вторая строка с
      // другим номером. «Ровно один номер у карточки» держит сам ключ, а не
      // аккуратность сверки.
      table: SyncTableName.ErpProductCardNumbers,
      row_id: c.id,
      row: {
        id: c.id,
        product_number: formatProductCardNumber(seqs[i]),
        product_id: c.id,
        issued_year: year,
        issued_by: actor.username ?? null,
        issued_at: ts,
        created_at: c.createdAt || ts,
        updated_at: ts,
        deleted_at: null,
      },
    }));
    await writeSyncChanges(inputs, actor, { allowSyncConflicts: true });
    logInfo('product card numbers reconciled', { issued: inputs.length });
    return { issued: inputs.length, busy: false };
  } finally {
    running = false;
  }
}

/**
 * Пинок после push-батча с карточками. Ошибка не летит в ответ маршрута: канон уже
 * записан, номер догонит следующая сверка, а упавший push заставил бы клиента
 * повторять батч из-за чужой беды.
 */
export async function kickProductCardNumberReconcile(): Promise<void> {
  try {
    await reconcileProductCardNumbers();
  } catch (e) {
    // `component: 'sync'` — событие должно попасть в раздел синхронизации, а не в
    // общую ленту ошибок сервера.
    logError('product card numbers reconcile failed', { ...describeError(e), component: 'sync' });
  }
}

/** Старт сервера: разово догнать то, что накопилось без сверки. Только primary. */
export function startProductCardNumbersReconcile(): void {
  void kickProductCardNumberReconcile();
}

/**
 * Пинок выдачи номера карточки ИЗДЕЛИЯ после **клиентского** push карточек.
 *
 * Карточка изделия приходит к серверу push'ом от клиента (цех с планшета, офлайн), поэтому
 * пинок внутри `writeSyncChanges` (серверные записи) её не видит: номер изделия не
 * выдавался, и карточка оставалась без номера до следующего серверного прихода (поймано
 * смоуком 21.12.2026 на локальном стенде).
 *
 * `sawCards` — были ли в батче **применённые** карточки: сверка нужна только после батча с
 * карточками, а не после каждого пуша (иначе она крутится вхолостую).
 */
export async function kickProductCardNumberReconcileAfterPush(sawCards: boolean): Promise<void> {
  if (!sawCards) return;
  await kickProductCardNumberReconcile();
}
