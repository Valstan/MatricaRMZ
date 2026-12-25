import { parsePartSerialNumbers } from '@matricarmz/shared';

/**
 * Фактическая цена приходной строки складского документа на дату события
 * (решение владельца 24.12.2026, T8 вариант 1).
 *
 * Для номенклатуры берётся последняя проведённая приходная строка с датой
 * документа не позже события; для номерного экземпляра сначала ищется строка,
 * в которой указан его серийный номер. Цена строки — `price`, иначе `payload.cost`.
 * Нет строки/цены — null (в отчёте пустая ячейка).
 */

export const INCOMING_PRICE_DOC_TYPES: string[] = [
  'stock_receipt',
  'inventory_opening',
  'purchase_receipt',
  'production_release',
  'repair_recovery',
  'engine_dismantling',
  'customer_supplied',
];

export type IncomingPriceSourceRow = {
  nomenclatureId: string | null;
  price: number | null;
  payloadJson: string | null;
  docDate: number;
  createdAt?: number | null;
  lineNo?: number | null;
};

type IncomingPriceLine = {
  docDate: number;
  createdAt: number;
  lineNo: number;
  price: number | null;
  serials: Set<string>;
};

export type IncomingPriceIndex = Map<string, IncomingPriceLine[]>;

function parsePayload(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readPrice(price: unknown, payload: Record<string, unknown> | null): number | null {
  if (price != null && price !== '') {
    const n = Number(price);
    if (Number.isFinite(n)) return n;
  }
  const cost = payload?.cost;
  if (cost != null && cost !== '') {
    const n = Number(cost);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

export function buildIncomingPriceIndex(rows: readonly IncomingPriceSourceRow[]): IncomingPriceIndex {
  const index: IncomingPriceIndex = new Map();
  for (const row of rows) {
    const payload = parsePayload(row.payloadJson);
    const nomenclatureId = String(row.nomenclatureId ?? payload?.nomenclatureId ?? '').trim();
    if (!nomenclatureId) continue;
    const serials = new Set(
      parsePartSerialNumbers(payload?.serialNumbers ?? payload?.serials ?? payload?.serialNumber).map((serial) =>
        serial.toLowerCase(),
      ),
    );
    const line: IncomingPriceLine = {
      docDate: Number(row.docDate ?? 0),
      createdAt: Number(row.createdAt ?? 0),
      lineNo: Number(row.lineNo ?? 0),
      price: readPrice(row.price, payload),
      serials,
    };
    const list = index.get(nomenclatureId) ?? [];
    list.push(line);
    index.set(nomenclatureId, list);
  }
  for (const list of index.values()) {
    list.sort((a, b) => a.docDate - b.docDate || a.createdAt - b.createdAt || a.lineNo - b.lineNo);
  }
  return index;
}

export function priceAtDate(
  index: IncomingPriceIndex,
  nomenclatureId: string,
  serialNumber: string | null | undefined,
  eventAt: number,
): number | null {
  const event = Number(eventAt);
  if (!Number.isFinite(event)) return null;
  const lines = index.get(String(nomenclatureId ?? '').trim());
  if (!lines || lines.length === 0) return null;
  const serial = String(serialNumber ?? '').trim().toLowerCase();
  if (serial) {
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i]!;
      if (line.docDate > event) continue;
      if (line.serials.has(serial)) return line.price;
    }
  }
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (line.docDate <= event) return line.price;
  }
  return null;
}
