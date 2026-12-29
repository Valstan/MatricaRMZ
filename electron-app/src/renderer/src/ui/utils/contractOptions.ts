import type { SearchableSelectOption } from './selectOptions.js';
import { buildSearchOption, joinOptionSearch, sortSearchOptions } from './selectOptions.js';

/**
 * Один источник подсказок договоров для полей выбора.
 *
 * Ядро договора живёт в строгой таблице `erp_contracts` (EAV заморожен), поэтому
 * список из `admin.entities.listByEntityType` для новых договоров пуст: ни номера,
 * ни заказчика в подписи, ни поиска по контрагенту. Мерж — строгая таблица плюс
 * легаси-EAV (старые договоры и вложения) — тот же приём, что у контрагентов.
 */

export type ContractOptionRow = {
  id: string;
  number?: string | null;
  internal_number?: string | null;
  customer_id?: string | null;
  sections_json?: string | null;
  updated_at?: number | null;
  /** Эти два поля есть только у EAV-строк. */
  displayName?: string | null;
  searchText?: string | null;
};

/**
 * Подпись договора — ОСНОВНОЙ номер (`number`), и только если его нет — внутренний.
 *
 * Раньше первым шёл `internal_number`, и договор в карточке двигателя назывался
 * «32/ГОЗ-26» вместо казённого номера, хотя список и карточка договора показывают
 * основной номер. Оператор искал договор по основному номеру, не находил глазами и
 * заводил второй договор с тем же номером (29.12.2026, клиент sapegin).
 * Внутренний номер остаётся в поиске — по нему договор по-прежнему можно найти.
 */
export function contractOptionLabel(row: ContractOptionRow): string {
  const number = String(row.number ?? '').trim();
  if (number) return number;
  const internal = String(row.internal_number ?? '').trim();
  if (internal) return internal;
  const eav = String(row.displayName ?? '').trim();
  if (eav) return eav;
  return String(row.id ?? '');
}

export function contractOptionSearchText(row: ContractOptionRow): string {
  return (
    joinOptionSearch([
      contractOptionLabel(row),
      row.id,
      row.number,
      row.internal_number,
      row.customer_id,
      row.sections_json,
      row.searchText,
    ]) ?? ''
  );
}

export function contractSearchOptions(rows: readonly ContractOptionRow[]): SearchableSelectOption[] {
  return sortSearchOptions(
    rows.map((row) =>
      buildSearchOption({
        id: String(row.id),
        label: contractOptionLabel(row),
        searchText: contractOptionSearchText(row),
      }),
    ),
  );
}

/** Строгие договоры первыми; EAV-строки, которых среди них нет, — запасной путь. */
export function mergeContractOptionRows(
  strictRows: readonly ContractOptionRow[],
  eavRows: readonly ContractOptionRow[],
): ContractOptionRow[] {
  const seen = new Set(strictRows.map((row) => String(row.id)));
  return [...strictRows, ...eavRows.filter((row) => !seen.has(String(row.id)))];
}

export async function loadContractSearchOptions(typeId: string): Promise<SearchableSelectOption[]> {
  const strictResult = (await window.matrica.contracts.contract.list().catch(() => null)) as
    | { ok?: boolean; rows?: unknown }
    | null;
  const strictRows =
    strictResult && strictResult.ok && Array.isArray(strictResult.rows)
      ? (strictResult.rows as ContractOptionRow[])
      : [];
  const eavRows = (await window.matrica.admin.entities.listByEntityType(typeId).catch(() => [])) as ContractOptionRow[];
  return contractSearchOptions(mergeContractOptionRows(strictRows, eavRows));
}
