/**
 * Промт КАРМАНА #483: разбор ответа движения «утиль → ремонтный фонд» для оператора.
 *
 * Правило нити: молчаливая частичная отгрузка хуже отказа. Поэтому эта функция НИКОГДА
 * не отвечает «всё хорошо» по умолчанию: каждая позиция заявки получает состояние
 * («перемещено» / «перемещено частично» / «не перемещено») и причину, если не перемещена:
 * невалидная номенклатура, не хватает остатка в утиле, отказ сервера, повтор без изменений.
 *
 * Числа берутся из двух источников, и это важно:
 *  · ответ сервера (`posted`, `movedQty`, `unchanged`, `skippedNoNom`) — ЧТО сделал сервер;
 *  · остатки локации «утиль» ДО и ПОСЛЕ — ЧТО фактически ушло из утиля.
 *
 * Второй источник нужен потому, что сервер называет ЧИСЛО перемещённых позиций, но не
 * называет, какие именно: без «до/после» частичное исполнение нельзя показать поимённо,
 * а «часть легла, часть нет — молча» запрещено пунктом 3 промта.
 */

import { getRowPartId, type ChecklistTableRow } from './repairChecklistRows.js';

/** Позиция заявки: какую деталь и сколько единиц оператор отдаёт в ремонтный фонд. */
export type ScrapReturnPosition = {
  partId: string;
  partLabel: string;
  qty: number;
};

export type ScrapReturnRowState = 'moved' | 'partial' | 'not_moved';

export type ScrapReturnRow = {
  partId: string;
  partLabel: string;
  requestedQty: number;
  movedQty: number;
  state: ScrapReturnRowState;
  /** Почему не перемещено (для перемещённых — пустая строка). */
  reason: string;
};

export type ScrapReturnOutcomeKind = 'moved' | 'partial' | 'unchanged' | 'refused';

export type ScrapReturnOutcome = {
  kind: ScrapReturnOutcomeKind;
  rows: ScrapReturnRow[];
  requestedPositions: number;
  requestedQty: number;
  movedPositions: number;
  movedQty: number;
  /** Заголовок результата — что оператор видит первым. */
  headline: string;
  /** Менялся ли склад. При отказе и повторе — нет. */
  stockChanged: boolean;
  /** Причина отказа сервера (если был). */
  serverError?: string;
  /** Сколько позиций сервер пропустил из-за номенклатуры. */
  skippedNoNom?: number;
  /** След движения в истории склада (документ перемещения). */
  documentId?: string | null;
  /** Предупреждения разбора: чтение остатков отстало или не удалось. */
  warnings: string[];
};

/** Ответ сервера по контракту `POST /warehouse/scrap/return-to-repair-fund`. */
export type ScrapReturnResponse =
  | {
      ok: true;
      posted?: number;
      movedQty?: number;
      nomenclatureCount?: number;
      unchanged?: boolean;
      documentId?: string | null;
      skippedNoNom?: number;
    }
  | { ok: false; error: string };

function toInt(value: unknown): number {
  const n = Math.trunc(Number(value ?? 0) || 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Позиции к возврату — из строк акта дефектовки.
 *
 * Строка акта — это и есть «карточка детали в утиле»: колонка «Утиль» (`scrap_qty`)
 * и id детали (`__brand_part_id` / `__part_id`). Позиции с нулевым утилем и строки без
 * id детали в заявку не идут: сервер их всё равно не знает.
 *
 * Строки с одним id детали СВОРАЧИВАЮТСЯ в одну позицию — так же, как сервер
 * складывает их по номенклатуре (`target` в `resolveTargetItems`).
 */
export function collectScrapPositions(rows: Array<Record<string, unknown>>): ScrapReturnPosition[] {
  const byPart = new Map<string, ScrapReturnPosition>();
  for (const raw of rows ?? []) {
    const row = raw as ChecklistTableRow;
    const partId = getRowPartId(row);
    if (!partId) continue;
    const qty = Math.max(0, toInt(row.scrap_qty));
    if (qty <= 0) continue;
    const label = String(row.part_name ?? '').trim() || String(row.part_number ?? '').trim() || partId;
    const cur = byPart.get(partId);
    if (cur) {
      cur.qty += qty;
      if (!cur.partLabel) cur.partLabel = label;
      continue;
    }
    byPart.set(partId, { partId, partLabel: label, qty });
  }
  return [...byPart.values()];
}

/** Остатки локации «утиль» по номенклатуре: `{ nomenclatureId → количество }`. */
export function scrapBalancesFromStockRows(
  rows: Array<{ nomenclatureId?: string | null; qty?: number | null }>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of rows ?? []) {
    const id = String(row?.nomenclatureId ?? '').trim();
    if (!id) continue;
    out[id] = Math.max(0, toInt(row?.qty));
  }
  return out;
}

/**
 * Разбор ответа движения в вид, который видит оператор.
 *
 * `balancesBefore` / `balancesAfter` — остатки утиля до и после движения. Если их нет
 * (офлайн, ошибка чтения), разбор честно говорит об этом словами и показывает числа
 * сервера, но НЕ выдумывает, какая именно позиция перемещена.
 */
export function buildScrapReturnOutcome(args: {
  requested: ScrapReturnPosition[];
  response: ScrapReturnResponse;
  balancesBefore?: Record<string, number> | null;
  balancesAfter?: Record<string, number> | null;
}): ScrapReturnOutcome {
  const requested = (args.requested ?? []).filter((p) => p.partId && p.qty > 0);
  const requestedPositions = requested.length;
  const requestedQty = requested.reduce((sum, p) => sum + p.qty, 0);
  const before = args.balancesBefore ?? null;
  const after = args.balancesAfter ?? null;
  const canDiff = before != null && after != null;
  const warnings: string[] = [];

  // 1. Отказ сервера: склад не изменился, причина — словами сервера.
  if (!args.response.ok) {
    const reason = `Сервер отказал: ${args.response.error}`;
    return {
      kind: 'refused',
      rows: requested.map((p) => ({
        partId: p.partId,
        partLabel: p.partLabel,
        requestedQty: p.qty,
        movedQty: 0,
        state: 'not_moved',
        reason,
      })),
      requestedPositions,
      requestedQty,
      movedPositions: 0,
      movedQty: 0,
      headline: 'Отказ сервера — склад не изменился',
      stockChanged: false,
      serverError: args.response.error,
      warnings,
    };
  }

  // 2. Повтор без изменений: движение уже было, остатки не тронуты (идемпотентность).
  if (args.response.unchanged) {
    const reason = 'Повтор без изменений: движение уже было — остатки не тронуты';
    return {
      kind: 'unchanged',
      rows: requested.map((p) => ({
        partId: p.partId,
        partLabel: p.partLabel,
        requestedQty: p.qty,
        movedQty: 0,
        state: 'not_moved',
        reason,
      })),
      requestedPositions,
      requestedQty,
      movedPositions: 0,
      movedQty: 0,
      headline: 'Повтор без изменений — склад не изменился',
      stockChanged: false,
      documentId: args.response.documentId ?? null,
      warnings,
    };
  }

  const serverMovedQty = Math.max(0, toInt(args.response.movedQty));
  const serverPosted = Math.max(0, toInt(args.response.posted));
  const skippedNoNom = Math.max(0, toInt(args.response.skippedNoNom));

  if (!canDiff) {
    warnings.push(
      'Остатки утиля прочитать не удалось — сервер называет число перемещённых позиций, но не называет какие именно. Показаны числа сервера.',
    );
  }

  const rows: ScrapReturnRow[] = requested.map((p) => {
    const beforeQty = before ? Math.max(0, toInt(before[p.partId])) : null;
    const afterQty = after ? Math.max(0, toInt(after[p.partId])) : null;
    let movedQty = 0;
    if (canDiff && beforeQty != null && afterQty != null) {
      movedQty = Math.max(0, Math.min(p.qty, beforeQty - afterQty));
    } else if (requestedPositions === 1) {
      // Единственная позиция: число сервера относится к ней однозначно.
      movedQty = Math.min(p.qty, serverMovedQty);
    } else if (serverPosted >= requestedPositions && serverMovedQty >= requestedQty) {
      movedQty = p.qty;
    }

    if (movedQty >= p.qty) {
      return { partId: p.partId, partLabel: p.partLabel, requestedQty: p.qty, movedQty, state: 'moved', reason: '' };
    }
    if (movedQty > 0) {
      return {
        partId: p.partId,
        partLabel: p.partLabel,
        requestedQty: p.qty,
        movedQty,
        state: 'partial',
        reason: `Перемещено ${movedQty} из ${p.qty} — сервер взял меньше, чем просили`,
      };
    }

    // Причина — по тому, кто её знает точно. Сервер сказал, сколько позиций пропустил
    // (номенклатура не найдена) — это ЕГО действие, и клиент этому верит. Наблюдение
    // клиента «в утиле было 0» в том же случае обманчиво: номенклатуры, которой нет,
    // нет и в остатках — иначе пришлось бы врать «не хватает остатка».
    let reason: string;
    if (skippedNoNom > 0) {
      reason = 'Сервер пропустил позицию (номенклатура не найдена)';
    } else if (beforeQty != null && beforeQty < p.qty) {
      reason = `В утиле было ${beforeQty}, просили ${p.qty} — не хватает остатка`;
    } else {
      reason = 'Сервер не переместил позицию — остаток по ней не изменился';
    }
    return { partId: p.partId, partLabel: p.partLabel, requestedQty: p.qty, movedQty: 0, state: 'not_moved', reason };
  });

  const movedPositions = rows.filter((r) => r.movedQty > 0).length;
  const movedQty = rows.reduce((sum, r) => sum + r.movedQty, 0);
  const allMoved = rows.length > 0 && rows.every((r) => r.state === 'moved');

  if (canDiff && movedQty === 0 && serverMovedQty > 0) {
    warnings.push(
      `Чтение остатков утиля не показало уменьшения, а сервер сообщил о перемещении ${serverMovedQty} шт. — сверьте остаток в утиле вручную.`,
    );
  }

  return {
    kind: allMoved ? 'moved' : 'partial',
    rows,
    requestedPositions,
    requestedQty,
    movedPositions,
    movedQty,
    headline: allMoved
      ? `Перемещено в ремонтный фонд: ${movedPositions} поз., ${movedQty} шт.`
      : `Частично: перемещено ${movedPositions} из ${requestedPositions} поз. (${movedQty} из ${requestedQty} шт.)`,
    stockChanged: movedQty > 0,
    ...(skippedNoNom > 0 ? { skippedNoNom } : {}),
    documentId: args.response.documentId ?? null,
    warnings,
  };
}
