import {
  classifySyncSkipReason,
  isSelfResolvingSkipReason,
  parseEngineReservationSkipReason,
  type SyncSkipAction,
} from '@matricarmz/shared';

/**
 * Что клиент делает с отказом сервера по конкретной строке.
 *
 *  - `reserved` — временный замок двигателя: строка ждёт своего часа (в очередь);
 *  - `superseded` — серверная копия новее: клиент СНИМАЕТ `pending` (не error,
 *    не ретрай) — план #114, шаг 28; сюда же отказ сервера безымянный (`conflict`,
 *    сервер 3.152.0 и раньше) — инцидент 02.12.2026, PC76 и PC78;
 *  - `permanent` — отказ, который ретраем не лечится: карантин и баннер оператору;
 *  - `dependency` — не хватает зависимости: строка ждёт pull'а.
 *
 * Правило набора — в `shared/src/domain/syncSkipReasons.ts`: он ЗАКРЫТ и общий для
 * сервера и клиента. Причина, которую клиент не знает, — не «вечное ожидание»,
 * а постоянный отказ: иначе строка молча крутится в очереди, счётчик застрявших
 * строк не обнуляется и операторская работа не видна никому (PC76 и PC78,
 * 02.12.2026).
 */
export type SkippedRowAction = SyncSkipAction;

export type SkippedRowLike = {
  table?: string | null;
  row_id?: string | null;
  reason?: string | null;
  permanent?: boolean | null;
};

export function skippedRowAction(row: SkippedRowLike): SkippedRowAction {
  const reason = String(row?.reason ?? '');
  if (parseEngineReservationSkipReason(reason)) return 'reserved';
  return classifySyncSkipReason(reason, { permanent: row?.permanent === true });
}

/**
 * Строки, с которых снимается `pending`: сервер отверг их как устаревшие —
 * серверная копия новее, её привезёт pull.
 *
 * Данные при этом НЕ теряются: серверная копия строки новее и приедет pull'ом.
 * Раньше отказ был молчаливым — строка навсегда оставалась `pending` и уходила
 * в каждый push снова и снова (класс «строка создана локально, а на сервер не
 * уехала», письмо проекта в Мозг 24.11.2026, п.2).
 *
 * Сюда же — безымянный отказ сервера `conflict` (сервер 3.152.0 и раньше): по
 * смыслу это тот же «серверная копия новее», и клиент, который его не понимает,
 * держит строку в очереди вечно (инцидент 02.12.2026, PC76 и PC78).
 */
export function supersededRowsByTable(rows: SkippedRowLike[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const row of rows ?? []) {
    if (skippedRowAction(row) !== 'superseded') continue;
    const table = String(row?.table ?? '');
    const rowId = String(row?.row_id ?? '');
    if (!table || !rowId) continue;
    const arr = out.get(table) ?? [];
    arr.push(rowId);
    out.set(table, arr);
  }
  return out;
}

/**
 * Строки, отказ по которым сервер объяснил как «серверная копия новее» —
 * без флага `permanent` и без разбора по таблицам. Нужно там, где важно не
 * путать такой отказ с постоянным (карантин + баннер оператору).
 */
export function isSupersededSkip(row: SkippedRowLike): boolean {
  return isSelfResolvingSkipReason(String(row?.reason ?? '')) && row?.permanent !== true;
}
