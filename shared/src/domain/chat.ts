/**
 * Правила чата: что значит «прочитано», что значит «архив» и как считается
 * непрочитанное. Одно место — одна правда (промт КАРМАНА #1015).
 *
 * Откуда это правило: колокольчик непрочитанных на вкладке «Верстак» не гас
 * почти ни на одной машине, хотя оператор всё прочитал. Причина оказалась не в
 * правах, а в РАСХОЖДЕНИИ ДВУХ ПРАВИЛ:
 *
 *  - СЧЁТ (`chatUnreadCount` в клиенте) считает непрочитанным любое сообщение
 *    от другого человека, у которого нет моей строки в `chat_reads`, — во всех
 *    беседах сразу.
 *  - ПОМЕТКА (`ChatPanel.refreshMessages`) ставила отметку только у сообщений
 *    ОТКРЫТОЙ беседы, только у тех, что влезли в одну загрузку (не больше 200),
 *    и только при видимой вкладке.
 *
 * Всё, что правило пометки не покрывало, оставалось «непрочитанным» навсегда:
 * сообщения старше 200 в открытой беседе и сообщения бесед, куда оператор ни
 * разу не заходил. Счётчик врал, колокольчик висел, а «напоминание» повторялось
 * каждые 60 секунд.
 *
 * Теперь правило ОДНО и написано здесь:
 *
 *   ПРОЧИТАНО — сообщение, у которого в реплике оператора есть строка
 *   `chat_reads` (пара «сообщение + мой userId»).
 *
 *   Отметку оператор ставит, ОТКРЫВ беседу: прочитаны все её сообщения от
 *   других людей, что пришли не позже момента открытия. Отметка не зависит от
 *   того, сколько сообщений влезло в одну загрузку (раньше — только 200, и
 *   всё, что старше, считалось непрочитанным вечно).
 *
 *   НЕПРОЧИТАННО — сообщение от другого человека, не помеченное по правилу
 *   выше и не старше отсечки архива. Свои сообщения в счёт не идут, но задают
 *   время последнего разговора.
 *
 * Архив — это «спрятать из чата», а не «стереть»: сообщения старше отсечки
 * остаются в базе, в выгрузке и в админском просмотре, но не грузятся в ленту
 * и не тревожат колокольчиком.
 */

/** Отсечка архива переписки: ориентир владельца — три месяца. */
export const CHAT_ARCHIVE_AGE_DAYS = 90;

/** Отсечка архива в миллисекундах. */
export const CHAT_ARCHIVE_AGE_MS = CHAT_ARCHIVE_AGE_DAYS * 24 * 60 * 60 * 1000;

/**
 * Граница архива: сообщения, созданные раньше, — архивные.
 *
 * Считается от «сейчас», а не от даты последнего сообщения: иначе архив
 * «уезжал» бы вместе с перепиской.
 */
export function chatArchiveCutoffMs(nowMs: number = Date.now()): number {
  return Number(nowMs) - CHAT_ARCHIVE_AGE_MS;
}

/** Сообщение старше отсечки — архивное: в ленту не грузится, счётчиком не считается. */
export function isArchivedChatMessage(createdAt: number, nowMs: number = Date.now()): boolean {
  const at = Number(createdAt);
  if (!Number.isFinite(at)) return false;
  return at < chatArchiveCutoffMs(nowMs);
}

/** Сообщение в окне чата (не старше отсечки архива). */
export function isLiveChatMessage(createdAt: number, nowMs: number = Date.now()): boolean {
  return !isArchivedChatMessage(createdAt, nowMs);
}

/** Минимальный срок сообщения в ленте чата — тот же, что и «окно чата». */
export const CHAT_FEED_WINDOW_MS = CHAT_ARCHIVE_AGE_MS;

/** Сообщение чата в виде, нужном счётчику и пометке. */
export type ChatCounterMessage = {
  id: string;
  senderUserId: string;
  recipientUserId?: string | null;
  roomId?: string | null;
  createdAt: number;
};

/** Счётчик непрочитанных: сколько, где и когда последний раз общались. */
export type ChatUnreadCounts = {
  /** Всего непрочитанных (общий чат + личные + комнаты). */
  total: number;
  /** Непрочитанных в общем чате. */
  global: number;
  /** Непрочитанных по каждому собеседнику. */
  byUser: Record<string, number>;
  /** Непрочитанных по каждой комнате. */
  byRoom: Record<string, number>;
  /**
   * Время последнего сообщения беседы — по нему список бесед упорядочен
   * (владелец 08.09.2026). Считается по ЛЮБОМУ сообщению, включая своё.
   */
  lastAt: { global: number; byUser: Record<string, number>; byRoom: Record<string, number> };
  /**
   * Время САМОГО СТАРОГО непрочитанного сообщения беседы — по нему лента
   * рисует разделитель «непрочитанные сообщения». 0 — непрочитанных нет.
   */
  firstUnreadAt: { global: number; byUser: Record<string, number>; byRoom: Record<string, number> };
};

/** Пустой счётчик — так выглядит «прочитанного ничего не осталось». */
export function emptyChatUnreadCounts(): ChatUnreadCounts {
  return {
    total: 0,
    global: 0,
    byUser: {},
    byRoom: {},
    lastAt: { global: 0, byUser: {}, byRoom: {} },
    firstUnreadAt: { global: 0, byUser: {}, byRoom: {} },
  };
}

/**
 * ЕДИНЫЙ счётчик непрочитанных чата.
 *
 * Правило (одно, см. шапку файла): непрочитанным считается сообщение от
 * другого человека, у которого нет моей отметки о прочтении и которое не
 * старше отсечки архива. Свои сообщения в счёт не идут, но задают время
 * последнего разговора.
 *
 * Функция чистая и общая для клиента и тестов: правило не может «разъехаться»
 * между счётчиком и пометкой — обе стороны берут его отсюда.
 */
export function computeChatUnreadCounts(args: {
  /** Сообщения, видимые оператору (уже отфильтрованные по доступу). */
  messages: ChatCounterMessage[];
  /** Идентификаторы сообщений, помеченных прочитанным (`chat_reads` оператора). */
  readMessageIds: Iterable<string>;
  /** Кто считает. */
  meUserId: string;
  /** «Сейчас» — для отсечки архива. */
  nowMs?: number;
}): ChatUnreadCounts {
  const me = String(args.meUserId ?? '').trim();
  const readSet = new Set<string>();
  for (const id of args.readMessageIds ?? []) {
    const v = String(id ?? '');
    if (v) readSet.add(v);
  }
  const nowMs = Number(args.nowMs ?? Date.now());

  const counts = emptyChatUnreadCounts();
  const bump = (map: Record<string, number>, key: string, at: number) => {
    if (!key) return;
    if ((map[key] ?? 0) < at) map[key] = at;
  };

  for (const m of args.messages ?? []) {
    const id = String(m.id ?? '');
    if (!id) continue;
    const senderUserId = String(m.senderUserId ?? '');
    const recipientUserId = m.recipientUserId == null ? null : String(m.recipientUserId);
    const roomId = m.roomId == null ? null : String(m.roomId);
    const createdAt = Number(m.createdAt ?? 0) || 0;

    // Время беседы считаем по ЛЮБОМУ сообщению, включая своё: «когда здесь last общались».
    if (roomId) bump(counts.lastAt.byRoom, roomId, createdAt);
    else if (!recipientUserId) counts.lastAt.global = Math.max(counts.lastAt.global, createdAt);
    else bump(counts.lastAt.byUser, senderUserId === me ? recipientUserId : senderUserId, createdAt);

    // Своё сообщение в счёт не идёт.
    if (senderUserId === me) continue;
    // Прочитанное — по отметке оператора.
    if (readSet.has(id)) continue;
    // Архивное сообщение не тревожит: в ленту оно не грузится, в счётчик — тоже.
    if (isArchivedChatMessage(createdAt, nowMs)) continue;

    if (roomId) counts.byRoom[roomId] = (counts.byRoom[roomId] ?? 0) + 1;
    else if (!recipientUserId) counts.global += 1;
    else counts.byUser[senderUserId] = (counts.byUser[senderUserId] ?? 0) + 1;

    // Самое старое непрочитанное — по нему лента рисует разделитель.
    const first = counts.firstUnreadAt;
    if (roomId) {
      if (!first.byRoom[roomId] || createdAt < first.byRoom[roomId]) first.byRoom[roomId] = createdAt;
    } else if (!recipientUserId) {
      if (!first.global || createdAt < first.global) first.global = createdAt;
    } else {
      const key = senderUserId;
      if (!first.byUser[key] || createdAt < first.byUser[key]) first.byUser[key] = createdAt;
    }
  }

  counts.total =
    counts.global +
    Object.values(counts.byUser).reduce((a, b) => a + b, 0) +
    Object.values(counts.byRoom).reduce((a, b) => a + b, 0);
  return counts;
}

/**
 * Отметка о прочтении: кто прочитал сообщение и когда.
 *
 * Отметка лежит в таблице `chat_reads` по паре «сообщение + читатель», поэтому у
 * ОДНОГО сообщения может быть несколько отметок — в комнате и в общем чате читают
 * несколько человек.
 */
export type ChatReadReceipt = {
  messageId: string;
  userId: string;
  readAt: number;
};

/** Состояние прочтения СВОЕГО сообщения: когда прочитали и сколько человек прочитало. */
export type ChatMessageReadState = {
  /** Когда прочитали (первый прочитавший), 0 — не прочитано. */
  readAt: number;
  /** Сколько человек прочитало. */
  readBy: number;
};

/**
 * Статус «прочитано» для ИСХОДЯЩИХ сообщений (владелец 08.12.2026).
 *
 * Раньше галочка «✓ прочитано» стояла у ВХОДЯЩИХ сообщений — то есть у сообщения,
 * которое оператор сам и прочитал. Это бессмыслица: «прочитано» нужно отправителю,
 * чтобы знать, прочитали его сообщение или нет, и когда.
 *
 * Правило: у своих сообщений смотрим отметки ЧИТАТЕЛЕЙ (чужие `chat_reads` по моим
 * сообщениям); время — первое прочтение, счётчик — сколько человек прочитало.
 * Своя собственная отметка о прочтении в счёт не идёт: я знаю, что прочитал.
 */
export function computeChatMessageReadStates(args: {
  /** Сообщения беседы (те, что сейчас на экране). */
  messages: ChatCounterMessage[];
  /** Отметки о прочтении (строки `chat_reads`). */
  receipts: Iterable<ChatReadReceipt>;
  /** Кто смотрит. */
  meUserId: string;
}): Record<string, ChatMessageReadState> {
  const me = String(args.meUserId ?? '').trim();
  const mine = new Set<string>();
  for (const m of args.messages ?? []) {
    const id = String(m.id ?? '');
    if (!id) continue;
    if (String(m.senderUserId ?? '') === me) mine.add(id);
  }
  const out: Record<string, ChatMessageReadState> = {};
  for (const r of args.receipts ?? []) {
    const messageId = String(r.messageId ?? '');
    if (!messageId || !mine.has(messageId)) continue;
    const readerId = String(r.userId ?? '').trim();
    if (!readerId || readerId === me) continue;
    const readAt = Number(r.readAt ?? 0) || 0;
    const prev = out[messageId];
    if (!prev) {
      out[messageId] = { readAt, readBy: 1 };
      continue;
    }
    prev.readBy += 1;
    if (readAt > 0 && (prev.readAt === 0 || readAt < prev.readAt)) prev.readAt = readAt;
  }
  return out;
}

/**
 * Правило пометки: какие сообщения беседы помечать прочитанными, когда
 * оператор её открыл.
 *
 * Открытая беседа — это ВСЕ её сообщения от других людей в окне чата (не
 * старше отсечки архива), а не «те, что влезли в одну загрузку». Раньше
 * помечались только последние 200, и всё, что старше, оставалось
 * непрочитанным навсегда — колокольчик не гас (промт КАРМАНА #1015).
 *
 * Возвращает идентификаторы сообщений, которым ещё НЕТ отметки: уже
 * помеченные повторно не трогаем.
 */
export function chatMessagesToMarkRead(args: {
  /** Сообщения беседы (все, что оператор видит в ней). */
  messages: ChatCounterMessage[];
  /** Кто смотрит беседу. */
  meUserId: string;
  /** Уже помеченные прочитанным (идентификаторы сообщений). */
  readMessageIds: Iterable<string>;
  /** «Сейчас» — для отсечки архива. */
  nowMs?: number;
}): string[] {
  const me = String(args.meUserId ?? '').trim();
  const readSet = new Set<string>();
  for (const id of args.readMessageIds ?? []) {
    const v = String(id ?? '');
    if (v) readSet.add(v);
  }
  const nowMs = Number(args.nowMs ?? Date.now());
  const out: string[] = [];
  for (const m of args.messages ?? []) {
    const id = String(m.id ?? '');
    if (!id) continue;
    if (String(m.senderUserId ?? '') === me) continue;
    if (readSet.has(id)) continue;
    if (isArchivedChatMessage(Number(m.createdAt ?? 0), nowMs)) continue;
    out.push(id);
  }
  return out;
}
