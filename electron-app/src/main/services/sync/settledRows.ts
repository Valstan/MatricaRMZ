import { SyncTableName } from '@matricarmz/shared';

/**
 * Строки, которые сервер УЖЕ РАЗОБРАЛ — их нельзя возвращать в очередь.
 *
 * Что было (промт КАРМАНА #1033, машина PC76, 03.12.2026): сервер отверг строку
 * как устаревшую (`lww_rejected` — серверная копия новее присланной). Клиент снял
 * с неё `pending` — и на этом всё кончилось. Дальше сработало его собственное
 * самолечение `requeueUnconfirmedRows` («отправлено, но сервером не подтверждено»):
 * строка помечена `synced`, номера журнала у неё нет (серверная копия ещё не
 * приехала pull'ом — а курсор машины отставал от журнала на 5,9 млн записей), и
 * через 30 минут строка снова становилась `pending`.
 *
 * Получался круг: `pending` → сервер отверг → `synced` → самолечение вернуло в
 * `pending` → сервер отверг → … Строка уходила в push каждый цикл, съедала бюджет
 * push'а, из-за неё очередь не уменьшалась никогда, а тревога «очередь отправки на
 * сервер застряла» поднималась снова и снова. Рядом висел второй ряд — строка
 * `operations`, ждущая своего родителя по зависимости `engine_entity`, — и висел он
 * ровно потому же.
 *
 * Что здесь: память о строках, которые сервер РАЗОБРАЛ и отверг — с ней клиент
 * ждёт pull'а (серверная копия приедет и заменит клиентскую), а не толкает
 * устаревшую копию обратно в очередь.
 *
 * Правило LWW этим НЕ меняется: серверная копия как выигрывала, так и выигрывает.
 * Меняется только то, что клиент перестаёт бесконечно переотправлять копию,
 * которую сервер уже отверг — при любом варианте LWW (LWW как есть / слияние по
 * полям / мягкая блокировка / баннер «правку перекрыли») это лишнее: клиентская
 * копия всё равно проиграла.
 *
 * Память ДОЛГОВЕЧНАЯ (в `sync_state`): в памяти процесса она бы забылась при
 * перезапуске программы, и круг начался бы заново — ровно тот класс, который
 * самолечение и лечило (M52, инцидент PC63 17–25.11.2026).
 */

/** Строка, которую сервер разобрал и отверг. */
export type SettledRow = {
  table: SyncTableName;
  id: string;
  /** Когда сервер её отверг (unix-мс). */
  since: number;
};

/**
 * Потолок списка. Записи лежат одной строкой в `sync_state`, а распухший JSON
 * там стоит дорого (M105: файл состояния упирался в предел строки V8).
 * Реальные значения — единицы строк (отвергают обычно пару строк за раз).
 */
export const SETTLED_ROWS_CAP = 500;

/**
 * Сколько живёт запись. После этого срока серверная копия (если она вообще
 * придёт) давно должна была приехать pull'ом; запись протухает, чтобы список не
 * копил мусор. Срок — как у окна самолечения (45 дней).
 */
export const SETTLED_ROWS_TTL_MS = 45 * 24 * 3_600_000;

const SYNC_TABLES = new Set<string>(Object.values(SyncTableName));

function isSettledRow(v: unknown): v is SettledRow {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.table === 'string' &&
    SYNC_TABLES.has(r.table) &&
    typeof r.id === 'string' &&
    r.id.length > 0 &&
    typeof r.since === 'number' &&
    Number.isFinite(r.since)
  );
}

export function parseSettledRows(raw: string | null | undefined): SettledRow[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const out: SettledRow[] = [];
  for (const item of parsed) {
    if (!isSettledRow(item)) continue;
    const key = `${item.table}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ table: item.table, id: item.id, since: item.since });
  }
  return out;
}

export function serializeSettledRows(rows: readonly SettledRow[]): string {
  return JSON.stringify(rows);
}

/**
 * Добавить строки в список разобранных. Возвращает и новый список, и то, что
 * добавилось впервые (по этому вызывающий решает, писать ли в базу).
 *
 * Переполнение потолка НЕ вытесняет старые записи: старые — те, что залипли
 * давно, и вытеснение вернуло бы их в круг. Лишние просто не берутся (файл
 * сообщает об этом), и строка снова может вернуться в очередь — но это уже
 * предел, а не норма.
 */
export function mergeSettledRows(
  existing: readonly SettledRow[],
  incoming: ReadonlyArray<{ table: SyncTableName; id: string }>,
  now: number,
): { rows: SettledRow[]; added: SettledRow[]; overflow: number } {
  const rows = existing.filter((r) => now - r.since <= SETTLED_ROWS_TTL_MS);
  const index = new Set(rows.map((r) => `${r.table}:${r.id}`));
  const added: SettledRow[] = [];
  let overflow = 0;
  for (const item of incoming) {
    if (!item?.id || !SYNC_TABLES.has(String(item.table))) continue;
    const key = `${item.table}:${item.id}`;
    if (index.has(key)) continue;
    if (rows.length >= SETTLED_ROWS_CAP) {
      overflow += 1;
      continue;
    }
    index.add(key);
    rows.push({ table: item.table, id: item.id, since: now });
    added.push({ table: item.table, id: item.id, since: now });
  }
  return { rows, added, overflow };
}

/** Убрать строки, которые сервер ПРИНЯЛ (серверная копия актуальна — ждать нечего). */
export function removeSettledRows(
  existing: readonly SettledRow[],
  applied: ReadonlyArray<{ table: SyncTableName; id: string }>,
): { rows: SettledRow[]; removed: number } {
  if (applied.length === 0) return { rows: [...existing], removed: 0 };
  const appliedKeys = new Set(applied.map((r) => `${r.table}:${r.id}`));
  const rows = existing.filter((r) => !appliedKeys.has(`${r.table}:${r.id}`));
  return { rows, removed: existing.length - rows.length };
}

/** Id строк, разобранных сервером, по таблице. */
export function settledIdsForTable(rows: readonly SettledRow[], table: SyncTableName): Set<string> {
  const out = new Set<string>();
  for (const r of rows) if (r.table === table) out.add(r.id);
  return out;
}

/**
 * Какие из строк самолечение возвращает в очередь.
 *
 * Правило одно: вернуть всё, кроме строк, которые сервер УЖЕ РАЗОБРАЛ и отверг.
 * Такие строки ждут pull'а (серверная копия приедет и заменит клиентскую), и
 * возвращать их в очередь бессмысленно — они там и сидят кругом.
 *
 * Отдельная функция — чтобы правило было видно и проверялось тестом: раньше оно
 * жило внутри `collectPending` (`syncService.ts`), и проверить его можно было
 * только подъёмом всей машины.
 */
export function pickRowsToRequeue(
  candidates: readonly string[],
  settled: ReadonlySet<string>,
): string[] {
  return candidates.map((id) => String(id)).filter((id) => id && !settled.has(id));
}
