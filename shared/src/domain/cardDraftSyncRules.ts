/**
 * ПРАВИЛА СИНХРОНИЗАЦИИ ЧЕРНОВИКОВ (`card_drafts`) — одно место для клиента и сервера.
 *
 * Инцидент 03.12.2026 (владелец: «черновики висят и не уходят», машина PC76,
 * оператор sapegin): карточка сохранена, а черновик остался висеть в панели
 * «Черновики» и не уезжал на сервер. Замер на проде: `card_drafts` — 2428 строк
 * (2417 из них — общие старые uuid v4), живых 36; в журнале сервера каждые
 * несколько минут `server.sync.conflict_resolved` по таблице `card_drafts`
 * (conflicts=1, client PC76, user sapegin) — один и тот же отпечаток часами.
 *
 * ПОЧЕМУ ЭТО ЛОМАЛОСЬ (три независимые причины, все — в правилах примитива):
 *
 *  1. СЪЁМ (tombstone) отбивался гейтом устаревания. Сервер сверяет базовый
 *     номер клиента (`last_server_seq`) с текущим номером строки и отказывает
 *     «устаревшей» строке — одинаково для правки содержимого и для СЪЁМА.
 *     Но съём черновика — это не правка содержимого: после сохранения карточки
 *     черновик больше не нужен, и терять его нечего. Отказ по съёму = черновик
 *     навсегда остаётся на сервере живым.
 *  2. Клиент отказ по съёму ТИХО снимал с очереди (`pending` → `synced`): политика
 *     «серверная копия новее — приедет pull'ом» годится для правки содержимого,
 *     но не для съёма: серверная копия живая (старая), pull привозит её обратно —
 *     и черновик ВОСКРЕШАЕТСЯ в панели.
 *  3. Pull применял живую серверную копию поверх локального съёма, который ещё
 *     не подтверждён сервером, — то же воскрешение, только с другой стороны.
 *
 * ПРАВИЛА (их читают и сервер, и клиент — потому что правило примитива должно
 * быть одно, иначе стороны снова разойдутся):
 *
 *   П1 «Съём черновика не отбивается гейтом устаревания» — сервер применяет
 *      tombstone даже тогда, когда базовый номер клиента старше серверного.
 *      Черновик принадлежит одной машине (uuid v5 от владельца+машины+карточки)
 *      и одной карточке: другого писателя у этой строки нет, а содержимое после
 *      сохранения карточки всё равно выбрасывается.
 *   П2 «Живая копия не воскрешает снятый черновик» — клиент не применяет живую
 *      серверную копию поверх локального съёма, который ещё не подтверждён.
 *   П3 «Отказ по съёму не снимает его с очереди» — клиент ждёт подтверждения
 *      сервера, а не выбрасывает съём молча.
 *
 * Правило (навсегда): пространство имён и формат имени машинного id черновика
 * НЕ МЕНЯТЬ (см. `electron-app/src/main/services/cardDraftIdentity.ts`).
 */

/** Таблица черновиков карточек (совпадает с `SyncTableName.CardDrafts`). */
export const CARD_DRAFTS_TABLE = 'card_drafts';

/** Строка черновика в любом из двух видов: DTO (snake_case) или реплика (camelCase). */
export type CardDraftRowLike = {
  deleted_at?: number | null;
  deletedAt?: number | null;
  sync_status?: string | null;
  syncStatus?: string | null;
};

function deletedAtOf(row: CardDraftRowLike | null | undefined): number | null {
  if (!row) return null;
  const raw = row.deleted_at ?? row.deletedAt;
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function syncStatusOf(row: CardDraftRowLike | null | undefined): string {
  if (!row) return '';
  return String(row.sync_status ?? row.syncStatus ?? '');
}

/** Снятый черновик (tombstone)? */
export function isCardDraftTombstone(row: CardDraftRowLike | null | undefined): boolean {
  return deletedAtOf(row) != null;
}

/** Локальный съём, который сервер ещё не подтвердил? */
export function isUnconfirmedCardDraftTombstone(row: CardDraftRowLike | null | undefined): boolean {
  return isCardDraftTombstone(row) && syncStatusOf(row) === 'pending';
}

/**
 * П1. Съём черновика не отбивается гейтом устаревания.
 *
 * Сервер зовёт это ДО сверки версий: если пришла строка-съём, а серверная копия
 * ещё жива, съём применяется. Для всех прочих таблиц правило прежнее (LWW по
 * номеру): там у строки бывает второй писатель, и отказ по устареванию —
 * честный способ не затереть чужую работу.
 */
export function cardDraftTombstoneWins(
  table: string,
  incoming: CardDraftRowLike | null | undefined,
): boolean {
  if (String(table ?? '') !== CARD_DRAFTS_TABLE) return false;
  return isCardDraftTombstone(incoming);
}

/**
 * П2. Живая копия не воскрешает снятый черновик.
 *
 * `incoming` — строка с сервера, `local` — текущая строка реплики клиента.
 * Возвращает false, когда сервер привёз живую копию, а у клиента уже есть
 * неподтверждённый съём: такой съём сервер ещё не принял, и живая копия его
 * не отменяет.
 */
export function shouldApplyIncomingCardDraft(
  incoming: CardDraftRowLike | null | undefined,
  local: CardDraftRowLike | null | undefined,
): boolean {
  if (isCardDraftTombstone(incoming)) return true;
  if (!isUnconfirmedCardDraftTombstone(local)) return true;
  return false;
}

/**
 * П3. Отказ по съёму не снимает его с очереди.
 *
 * Клиент по общему правилу «серверная копия новее — снимаем `pending`» выбрасывает
 * отказанную строку. Для съёма черновика это ложь: серверная копия живая, pull
 * привезёт её обратно, и черновик воскресится. Съём ждёт подтверждения.
 */
export function cardDraftTombstoneKeepsPending(
  table: string,
  local: CardDraftRowLike | null | undefined,
): boolean {
  if (String(table ?? '') !== CARD_DRAFTS_TABLE) return false;
  return isCardDraftTombstone(local);
}
