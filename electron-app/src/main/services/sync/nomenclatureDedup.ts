/**
 * Дедуп номенклатуры по артикулу (реплика клиента).
 *
 * Строки с ОДНИМ артикулом — это одна и та же позиция (зеркало детали и её складская
 * карточка едут разными строками) ⇒ оставляем новейшую.
 *
 * Строка БЕЗ артикула — своя позиция: деталь без артикула (решение владельца 12.07.2026:
 * «артикула нет — честно пусто») и позиция изделия (артикула у изделия нет вовсе, шаг
 * Э6.1 нитки «карточка продукции»). Раньше такие строки ТЕРЯЛИСЬ из реплики: пикер позиций
 * номенклатуры был пуст, и приём изделия на ремонт не давал выбрать позицию (поймано
 * смоуком 21.12.2026 на стенде lane1).
 */

export type DeduplicableNomenclatureRow = {
  id?: unknown;
  code?: unknown;
  lastServerSeq?: unknown;
  updatedAt?: unknown;
};

/** Новее ли строка: по номеру журнала, а если его нет — по времени правки. */
function isNewerRow(prev: DeduplicableNomenclatureRow, next: DeduplicableNomenclatureRow): boolean {
  const prevSeq = Number(prev?.lastServerSeq ?? 0);
  const nextSeq = Number(next?.lastServerSeq ?? 0);
  if (prevSeq > 0 || nextSeq > 0) return nextSeq >= prevSeq;
  return Number(prev?.updatedAt ?? 0) < Number(next?.updatedAt ?? 0);
}

/**
 * Схлопывает строки номенклатуры: по `id` (в батче одна строка может прийти дважды) и по
 * артикулу (одна позиция — разные строки). Строки без артикула ОСТАЮТСЯ: своя позиция —
 * своя строка.
 */
export function dedupNomenclatureByCode<T extends DeduplicableNomenclatureRow>(rows: T[]): T[] {
  const byId = new Map<string, T>();
  for (const r of rows) {
    const id = String(r.id ?? '');
    if (!id) continue;
    const prev = byId.get(id);
    if (!prev || isNewerRow(prev, r)) byId.set(id, r);
  }

  const byCode = new Map<string, T>();
  const withoutCode: T[] = [];
  for (const r of byId.values()) {
    const code = String(r.code ?? '').trim();
    if (!code) {
      withoutCode.push(r);
      continue;
    }
    const prev = byCode.get(code);
    if (!prev || isNewerRow(prev, r)) byCode.set(code, r);
  }
  return [...Array.from(byCode.values()), ...withoutCode];
}
