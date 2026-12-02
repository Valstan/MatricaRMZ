/**
 * «Машина пересобирает реплику» — состояние, которого до сих пор не видел никто.
 *
 * Что случилось (промт КАРМАНА #635, инцидент 02.12.2026, машины PC76 и PC34):
 * очередь отправки «застряла» — 223 строки на PC76 (самая старая ждала 1011 минут)
 * и 3 строки `audit_log` на PC34. Разбор по живым данным показал, что очередь не
 * застряла: машина **пересобирала локальную реплику**, а её собственное
 * автолечение на сервере **заказывало ей новую пересборку** — и тревога поднималась
 * именно потому, что пересборка шла.
 *
 * Механика (проверено на живых снимках диагностики):
 *  - устаревшие строки мастер-данных клиент шлёт каждый тик и сервер отвергает их
 *    БЕЗЫМЯННО (`conflict`) ⇒ клиент держит их в `pending` вечно, они съедают бюджет
 *    push'а, и таблицы за ними (`erp_engine_inventory_lines`, `audit_log`) не уезжают;
 *  - курсор pull'а машины отстаёт от головы журнала на миллионы записей ⇒ сервер
 *    оценивает дрейф как `critical` и заказывает `reset_sync_state_and_pull`;
 *  - машина сбрасывает курсор и тянет журнал заново; восстановленные строки получают
 *    СТАРЫЙ `updated_at` ⇒ через 15 минут счётчик «застряло» срабатывает, и владелец
 *    получает тревогу «очередь застряла» — про пересборку, а не про потерю данных;
 *  - пересборка догоняет журнал, очередь обнуляется сама, но отказ безымянный
 *    возвращается — и круг замыкается.
 *
 * Этот модуль даёт серверу два честных факта:
 *  - курсор pull'а машины по двум последним снимкам (откатился ли он);
 *  - когда сервер последний раз заказывал этой машине пересборку.
 *
 * Правило «машина пересобирается ⇒ её не лечат» и «в отчёте называем пересборку
 * причиной» строятся на этих фактах.
 */
import { and, desc, eq } from 'drizzle-orm';

import { db } from '../database/db.js';
import { diagnosticsSnapshots } from '../database/schema.js';
import { parseJson } from './diagnosticsAutohealState.js';

/**
 * Команды, которыми сервер заказывает машине пересборку реплики.
 * Их клиент исполняет как `resetSyncState` + полный pull.
 */
export const REBUILD_REQUEST_TYPES = ['reset_sync_state_and_pull', 'force_full_pull', 'force_full_pull_v2', 'deep_repair'] as const;

/**
 * Сколько времени заказанная пересборка считается «идущей».
 *
 * Пересборка журнала на 6,5 млн записей у машин парка идёт около часа; берём с
 * запасом, но не настолько, чтобы пересборка прошлого дня мешала разбору сегодняшней
 * беды. Окно нужно и отчёту: «команду отдал сервер тогда-то».
 */
export const REBUILD_WINDOW_MS = 6 * 60 * 60_000;

/**
 * Насколько машина отстала от головы журнала, чтобы это считалось «пересборка идёт».
 * Порог тот же, что у автолечения для `critical` (25 000 записей).
 */
export const REBUILD_LAG_THRESHOLD = 25_000;

/** Курсор pull'а машины по двум последним клиентским снимкам. */
export type PullCursorHistory = {
  /** Курсор в последнем снимке (текущий). */
  current: number | null;
  /** Курсор в предыдущем снимке. */
  previous: number | null;
  /** Время последнего снимка (unix-мс) — когда курсор уже откатился. */
  currentAt?: number | null;
  /** Время предыдущего снимка (unix-мс). */
  previousAt?: number | null;
  /**
   * Время начала пересборки по сообщению МАШИНЫ (из её снимка) — если машина его
   * прислала.
   *
   * Машина знает это точно; сервер вынужден угадывать по откату курсора и узнаёт с
   * опозданием до 10 минут (снимок ходит раз в 10 минут). На этом опоздании класс
   * «ложная тревога о застрявшей очереди» и жил — PC79, 02.12.2026 (промт КАРМАНА #687).
   */
  reportedRebuildStartedAt?: number | null;
};

/** Что сервер знает о пересборке конкретной машины. */
export type RebuildState = {
  /** Машина пересобирает реплику прямо сейчас. */
  rebuilding: boolean;
  /** Курсор до отката и после — для отчёта («курсор откатился с X на Y»). */
  fromSeq: number | null;
  toSeq: number | null;
  /** Когда сервер заказал пересборку (unix-мс), если заказывал. */
  requestedAt: number | null;
  /** Что именно было заказано. */
  requestType: string | null;
  /**
   * Когда пересборка началась (unix-мс) — самый ранний правдоподобный момент.
   *
   * Зачем (инцидент 02.12.2026, PC78 — промт КАРМАНА #675): во время пересборки
   * push не идёт, и строки оператора копятся в очереди. Отличать «очередь ждёт
   * конца пересборки» от «очередь застряла» можно только по времени: строка, которая к
   * началу пересборки ещё не дожила до порога, ждёт её конца; просроченная к началу
   * пересборки — застряла.
   *
   * Источники — по убыванию точности:
   *  1. **сообщение машины** (`rebuildStartedAt` в её снимке) — машина знает время
   *     начала точно (промт КАРМАНА #687, PC79);
   *  2. **наш собственный заказ** — машина начала не позже, чем получила команду;
   *  3. **откат курсора** — откат виден только в следующем снимке (до 10 минут спустя),
   *     поэтому за начало берём время ПРЕДЫДУЩЕГО снимка: в нём курсор ещё стоял у
   *     головы журнала, то есть машина ещё НЕ пересобирала. Это нижняя граница окна
   *     «началась где-то между двумя снимками» — ждать её нельзя, промолчать о
   *     настоящей беде тоже нельзя.
   */
  startedAt: number | null;
};

function numOrNull(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Курсор pull'а по двум последним клиентским снимкам.
 *
 * Снимок клиента несёт `serverSeq` — это его курсор pull'а на момент снимка. Откат
 * курсора означает ровно одно: машина сбросила состояние синка и тянет журнал заново.
 */
export async function readPullCursorHistory(clientId: string): Promise<PullCursorHistory> {
  const rows = await db
    .select({ payloadJson: diagnosticsSnapshots.payloadJson, createdAt: diagnosticsSnapshots.createdAt })
    .from(diagnosticsSnapshots)
    .where(and(eq(diagnosticsSnapshots.scope, 'client'), eq(diagnosticsSnapshots.clientId, clientId)))
    .orderBy(desc(diagnosticsSnapshots.createdAt))
    .limit(2);
  const seqs: number[] = [];
  const times: number[] = [];
  for (const row of rows as any[]) {
    const payload = parseJson(row?.payloadJson);
    const seq = numOrNull(payload?.serverSeq);
    // Время снимка — вместе с его курсором: иначе «предыдущий снимок» мог бы
    // оказаться не тем, в котором курсор был у головы журнала.
    if (seq != null) {
      seqs.push(seq);
      times.push(numOrNull(row?.createdAt) ?? 0);
    }
  }
  // Время начала пересборки берём ТОЛЬКО из самого свежего снимка: машина присылает
  // его, пока пересборка идёт, и перестаёт, когда она кончилась. Ответ более старого
  // снимка — это уже прошлая пересборка, и выдавать её за текущую нельзя.
  const reportedRebuildStartedAt = rows.length > 0 ? numOrNull(parseJson((rows[0] as any)?.payloadJson)?.rebuildStartedAt) : null;
  return {
    current: seqs[0] ?? null,
    previous: seqs[1] ?? null,
    currentAt: times[0] ?? null,
    previousAt: times[1] ?? null,
    reportedRebuildStartedAt,
  };
}

/**
 * Когда сервер последний раз заказывал этой машине пересборку реплики.
 *
 * Заказ виден в собственной ленте автолечения (`diagnostics_snapshots`, scope='server',
 * kind='autoheal', action='enqueue') — это запись о нашем решении, а не догадка.
 */
export async function readLastRebuildRequest(
  clientId: string,
  now: number = Date.now(),
): Promise<{ at: number; requestType: string } | null> {
  const rows = await db
    .select({ payloadJson: diagnosticsSnapshots.payloadJson, createdAt: diagnosticsSnapshots.createdAt })
    .from(diagnosticsSnapshots)
    .where(and(eq(diagnosticsSnapshots.scope, 'server'), eq(diagnosticsSnapshots.clientId, clientId)))
    .orderBy(desc(diagnosticsSnapshots.createdAt))
    .limit(200);
  for (const row of rows as any[]) {
    const payload = parseJson(row?.payloadJson);
    if (String(payload?.kind ?? '') !== 'autoheal') continue;
    if (String(payload?.action ?? '') !== 'enqueue') continue;
    const requestType = String(payload?.requestType ?? '');
    if (!(REBUILD_REQUEST_TYPES as readonly string[]).includes(requestType)) continue;
    const at = numOrNull(payload?.at) ?? Number(row?.createdAt ?? 0);
    if (!at) continue;
    if (now - at > REBUILD_WINDOW_MS) return null;
    return { at, requestType };
  }
  return null;
}

/**
 * Пересобирает ли машина реплику прямо сейчас.
 *
 * Три признака, по которым это узнаётся:
 *  1. **курсор откатился** (текущий меньше предыдущего) — машина только что сбросила
 *     состояние синка; кто бы это ни сделал (сервер или её собственный авто-ремонт),
 *     лечение поверх пересборки — вторая пересборка;
 *  2. **сервер заказал пересборку недавно, а машина ещё не догнала журнал** — команда
 *     исполняется, ждать надо её, а не заказывать новую;
 *  3. **курсор далеко позади, но идёт вперёд** — машина догоняет журнал, это и есть
 *     пересборка (у ещё не начавшей её машины курсор стоит на месте).
 *
 * Чего этот признак НЕ делает: машина с курсором, который стоит на месте (реально
 * застряла), пересборкой не считается — её по-прежнему лечат.
 */
export function isRebuildInProgress(args: {
  history: PullCursorHistory;
  serverHead: number | null;
  lastRequest?: { at: number; requestType: string } | null;
  now?: number;
}): boolean {
  const current = args.history.current;
  const previous = args.history.previous;
  const head = numOrNull(args.serverHead);

  // 1. Курсор откатился — машина пересобрала (или начала пересобирать) реплику.
  if (current != null && previous != null && current < previous) return true;

  const lag = head != null && current != null ? Math.max(0, head - current) : 0;

  // 2. Мы заказали пересборку, а машина ещё не догнала журнал — команда в работе.
  if (args.lastRequest && lag >= REBUILD_LAG_THRESHOLD) return true;

  // 3. Курсор далеко позади, но идёт вперёд — машина догоняет журнал.
  if (current != null && previous != null && current > previous && lag >= REBUILD_LAG_THRESHOLD) return true;

  return false;
}

/**
 * Полная картина по пересборке: для автолечения («лечить или ждать») и для отчёта
 * владельцу («почему очередь застряла»).
 */
export async function readRebuildState(
  clientId: string,
  serverHead: number | null,
  now: number = Date.now(),
): Promise<RebuildState> {
  const history = await readPullCursorHistory(clientId);
  const lastRequest = await readLastRebuildRequest(clientId, now);
  const rebuilding = isRebuildInProgress({ history, serverHead, lastRequest, now });
  // Откат курсора виден в том снимке, где он уже откатился, — это верхняя граница
  // времени начала пересборки. Нижняя граница — время ПРЕДЫДУЩЕГО снимка: в нём курсор
  // ещё стоял у головы журнала, значит машина ещё не пересобирала (пересборка сбрасывает
  // курсор в ноль сразу). Берём нижнюю: она честнее для отчёта и не даёт опоздать с
  // началом на целый интервал снимков (10 минут) — на этом опоздании класс «ложная
  // тревога о застрявшей очереди» и жил (промт КАРМАНА #687, PC79).
  const rolledBack =
    history.current != null && history.previous != null && history.current < history.previous;
  const rollbackLowerBound = rolledBack ? numOrNull(history.previousAt) : null;
  // Что машина сказала сама — точнее любой нашей эвристики.
  const startedAt = history.reportedRebuildStartedAt ?? lastRequest?.at ?? rollbackLowerBound ?? null;
  return {
    rebuilding,
    fromSeq: history.previous,
    toSeq: history.current,
    requestedAt: lastRequest?.at ?? null,
    requestType: lastRequest?.requestType ?? null,
    startedAt,
  };
}
