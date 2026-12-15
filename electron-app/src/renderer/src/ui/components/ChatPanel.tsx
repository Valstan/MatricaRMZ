import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { CHAT_ARCHIVE_AGE_DAYS, compareChatConversations, fileTransferPercent } from '@matricarmz/shared';
import type {
  ChatDeepLinkPayload,
  ChatMessageItem,
  ChatRoomItem,
  ChatSearchHit,
  ChatUnreadCountResult,
  ChatUserItem,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { useConfirm } from './ConfirmContext.js';
import { Input } from './Input.js';
import { theme } from '../theme.js';
import { formatChatDaySeparator, formatMoscowTime, moscowDayKey } from '../utils/dateUtils.js';
import { pollWhenVisible } from '../utils/pollWhenVisible.js';
import { useTabVisible } from '../shell/TabVisibilityContext.js';
import { useFileTransfers } from '../hooks/useFileTransfers.js';
import { isAndroidPlatform } from '../platform.js';
import './chat.css';

function onlineDot(online: boolean | null | undefined, size = 9) {
  if (online == null) return null;
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        display: 'inline-block',
        flexShrink: 0,
        background: online ? 'var(--success)' : 'var(--border)',
        boxShadow: online ? '0 0 0 2px rgba(22, 163, 74, 0.18)' : 'none',
      }}
      title={online ? 'В сети' : 'Не в сети'}
    />
  );
}

/**
 * Строка левой колонки. Три рода бесед: общий чат (id `null`), человек и комната. Род
 * хранится явно, а не выводится из `id`: у комнаты идентификатор такой же строки, и без
 * признака она была бы неотличима от собеседника.
 */
type ConversationItem = {
  kind: 'global' | 'person' | 'room';
  id: string | null;
  title: string;
  online: boolean | null;
  unread: number;
  role: string;
  /** Время последнего сообщения — ключ порядка списка (владелец 08.09.2026). */
  lastMessageAt: number;
  canEdit?: boolean;
};

export function ChatPanel(props: {
  meUserId: string;
  meRole: string;
  canExport: boolean;
  canAdminViewAll: boolean;
  onNavigate: (link: ChatDeepLinkPayload) => void;
  onChatContextChange?: (ctx: { selectedUserId: string | null; adminMode: boolean }) => void;
  /**
   * Всего непрочитанных во всех беседах — колокольчик на вкладке «Верстак».
   * Панель сообщает число сразу после прочтения, чтобы бейдж гас в ту же
   * секунду, а не через цикл опроса (промт КАРМАНА #1015).
   */
  onUnreadTotalChange?: (total: number) => void;
  viewMode: boolean;
  /**
   * Ширина колонки собеседников в процентах зоны чата (экран «Верстак»,
   * этап 5). Без этих пропсов колонка остаётся фиксированной, как раньше.
   */
  peoplePct?: number;
  onPeoplePctChange?: (pct: number) => void;
}) {
  const { confirm } = useConfirm();
  // Скрытая вкладка чата не поллит и, что важнее, не помечает входящие прочитанными.
  const tabVisible = useTabVisible();
  const [users, setUsers] = useState<ChatUserItem[]>([]);
  const [rooms, setRooms] = useState<ChatRoomItem[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  /** Выбрана комната. Взаимоисключимо с `selectedUserId`: беседа на экране всегда одна. */
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [roomDialog, setRoomDialog] = useState<{ open: boolean; id: string | null; title: string; memberIds: string[] }>({
    open: false,
    id: null,
    title: '',
    memberIds: [],
  });
  const [adminMode, setAdminMode] = useState<boolean>(false);
  const [adminPair, setAdminPair] = useState<{ aId: string; bId: string }>({ aId: '', bId: '' });
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [text, setText] = useState<string>('');
  const [unread, setUnread] = useState<ChatUnreadCountResult | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportRange, setExportRange] = useState<{ start: string; end: string }>({ start: '', end: '' });
  const [peopleQuery, setPeopleQuery] = useState('');
  const [dropActive, setDropActive] = useState(false);
  const [busyNote, setBusyNote] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Планшет: файл выбирает WebView (галерея/камера) — отдельным input'ом.
  const androidFileRef = useRef<HTMLInputElement | null>(null);
  const chatRootRef = useRef<HTMLDivElement | null>(null);
  // Лента: свой контейнер прокрутки — по нему считаем «оператор внизу» и
  // прижимаем ленту к низу (промт КАРМАНА #1015: переход в беседу — сразу к
  // последнему сообщению, без прокрутки всей истории).
  const feedRef = useRef<HTMLDivElement | null>(null);
  /** Оператор внизу ленты? Если да — новые сообщения прижимают её к низу. */
  const atBottomRef = useRef(true);
  /** То же самое для отрисовки: ref сам рендер не перезапускает. */
  const [atBottom, setAtBottom] = useState(true);
  /** Сколько сообщений пришло, пока оператор листал вверх. */
  const [newMessagesBelow, setNewMessagesBelow] = useState(0);
  /** Сколько сообщений было в прошлый раз — по разнице считаем «пришли новые». */
  const messageCountRef = useRef(0);
  /** Какой беседе соответствует содержимое ленты (смена беседы — сброс прокрутки). */
  const conversationKeyRef = useRef('');
  /** Поиск по беседе (окно чата + архив). */
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<ChatSearchHit[]>([]);
  const [searchNote, setSearchNote] = useState('');
  /** Архив переписки беседы (старше отсечки). */
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveMessages, setArchiveMessages] = useState<ChatMessageItem[]>([]);
  const [archiveNote, setArchiveNote] = useState('');
  const [noteDialog, setNoteDialog] = useState<{ open: boolean; message: ChatMessageItem | null; title: string }>({
    open: false,
    message: null,
    title: '',
  });
  /**
   * Контекстное меню сообщения (владелец 08.12.2026).
   *
   * Действия из-под сообщения убраны: владелец попросил «⋯» справа от сообщения и
   * то же меню по правой кнопке мыши. В меню: Ответить, Ответить лично, Отправить
   * в заметки, Удалить, Копировать.
   */
  const [messageMenu, setMessageMenu] = useState<{ message: ChatMessageItem; x: number; y: number } | null>(null);

  const byUserUnread = useMemo(() => {
    if (!unread || (unread as any).ok !== true) return {} as Record<string, number>;
    return ((unread as any).byUser ?? {}) as Record<string, number>;
  }, [unread]);
  const globalUnread = useMemo(() => {
    if (!unread || (unread as any).ok !== true) return 0;
    return Number((unread as any).global ?? 0);
  }, [unread]);
  const byRoomUnread = useMemo(() => {
    if (!unread || (unread as any).ok !== true) return {} as Record<string, number>;
    return ((unread as any).byRoom ?? {}) as Record<string, number>;
  }, [unread]);
  const lastAt = useMemo(() => {
    const empty = { global: 0, byUser: {} as Record<string, number>, byRoom: {} as Record<string, number> };
    if (!unread || (unread as any).ok !== true) return empty;
    return ((unread as any).lastAt ?? empty) as typeof empty;
  }, [unread]);
  /** Непрочитанных в открытой беседе — по этому числу решаем, надо ли помечать прочитанным. */
  const conversationUnread = useMemo(() => {
    if (!unread || (unread as any).ok !== true) return 0;
    if (selectedRoomId) return Number((unread as any).byRoom?.[selectedRoomId] ?? 0);
    if (selectedUserId) return Number((unread as any).byUser?.[selectedUserId] ?? 0);
    return Number((unread as any).global ?? 0);
  }, [unread, selectedRoomId, selectedUserId]);
  /** Самое старое непрочитанное сообщение открытой беседы — рисуем по нему разделитель. */
  const conversationFirstUnreadAt = useMemo(() => {
    if (!unread || (unread as any).ok !== true) return 0;
    if (selectedRoomId) return Number((unread as any).firstUnreadAt?.byRoom?.[selectedRoomId] ?? 0);
    if (selectedUserId) return Number((unread as any).firstUnreadAt?.byUser?.[selectedUserId] ?? 0);
    return Number((unread as any).firstUnreadAt?.global ?? 0);
  }, [unread, selectedRoomId, selectedUserId]);
  /**
   * Ссылка на актуальное число: опрос чата живёт вне рендера, значение в ref —
   * всегда свежее. Обновляется СРАЗУ по ответу счётчика (`refreshUnread`):
   * иначе следующий шаг опроса (пометка прочтения) прочитал бы старое
   * значение, и колокольчик гас бы на пол-минуты позже.
   */
  const conversationUnreadRef = useRef(0);
  useEffect(() => {
    conversationUnreadRef.current = conversationUnread;
  }, [conversationUnread]);
  /**
   * Всего непрочитанных во всех беседах — этим числом живёт колокольчик на
   * вкладке «Верстак». Панель сообщает его наверх сразу после прочтения, иначе
   * бейдж на вкладке гас бы с задержкой на один цикл опроса (30 с).
   */
  const unreadTotal = useMemo(() => {
    if (!unread || (unread as any).ok !== true) return 0;
    const byUser = ((unread as any).byUser ?? {}) as Record<string, number>;
    const byRoom = ((unread as any).byRoom ?? {}) as Record<string, number>;
    const sum = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + Number(b ?? 0), 0);
    return Number((unread as any).global ?? 0) + sum(byUser) + sum(byRoom);
  }, [unread]);
  const { onUnreadTotalChange } = props;
  useEffect(() => {
    onUnreadTotalChange?.(unreadTotal);
  }, [unreadTotal, onUnreadTotalChange]);

  const usersById = useMemo(() => {
    const map = new Map<string, ChatUserItem>();
    for (const u of users) map.set(u.id, u);
    return map;
  }, [users]);

  const role = String(props.meRole ?? '').toLowerCase();
  const isAdmin = ['admin', 'superadmin'].includes(role);
  const isPending = role === 'pending';

  // Левая колонка: общий чат, комнаты и собеседники — одним списком по свежести переписки
  // (владелец 08.09.2026: «в котором чате последний раз общался, тот и выше»). Комнаты не
  // выделены в отдельную группу намеренно — они такие же беседы.
  const conversations = useMemo<ConversationItem[]>(() => {
    const base = isPending ? users.filter((u) => u.role === 'superadmin') : users;
    const people = base
      .filter((u) => u.isActive && u.id !== props.meUserId)
      .map<ConversationItem>((u) => ({
        kind: 'person',
        id: u.id,
        title: (u.chatDisplayName || u.username || '').trim() || 'Пользователь',
        online: u.online ?? false,
        unread: byUserUnread[u.id] ?? 0,
        role: u.role ?? '',
        lastMessageAt: Number(lastAt.byUser[u.id] ?? 0) || 0,
      }));
    const roomItems: ConversationItem[] = isPending
      ? []
      : rooms.map<ConversationItem>((r) => ({
          kind: 'room',
          id: r.id,
          title: r.title,
          online: null,
          unread: byRoomUnread[r.id] ?? 0,
          role: '',
          lastMessageAt: Number(lastAt.byRoom[r.id] ?? 0) || 0,
          canEdit: r.canEdit,
        }));
    const general: ConversationItem[] = isPending
      ? []
      : [
          {
            kind: 'global',
            id: null,
            title: 'Общий чат',
            online: null,
            unread: globalUnread,
            role: '',
            lastMessageAt: Number(lastAt.global ?? 0) || 0,
          },
        ];
    const all = [...general, ...roomItems, ...people].sort(compareChatConversations);
    const q = peopleQuery.trim().toLowerCase();
    return q ? all.filter((c) => c.title.toLowerCase().includes(q)) : all;
  }, [users, rooms, isPending, props.meUserId, byUserUnread, byRoomUnread, globalUnread, lastAt, peopleQuery]);

  const privateWith = !adminMode && selectedUserId ? usersById.get(selectedUserId) ?? null : null;
  const isPrivate = !!privateWith;
  /**
   * Бот обмена и пересылки живёт в переписке с администратором: он отвечает оттуда
   * же (имя «Бот обмена»), отдельной учётной записи в программе нет.
   */
  const botUserId = useMemo(
    () => users.find((u) => String(u.role ?? '').toLowerCase() === 'superadmin')?.id ?? null,
    [users],
  );
  const isBotConversation = !adminMode && !selectedRoomId && !!selectedUserId && selectedUserId === botUserId;
  const selectedRoom = useMemo(
    () => (selectedRoomId ? rooms.find((r) => r.id === selectedRoomId) ?? null : null),
    [selectedRoomId, rooms],
  );
  const conversationTitle = adminMode
    ? 'Админ: просмотр переписки'
    : selectedRoom
      ? `Комната: ${selectedRoom.title}`
      : privateWith
        ? (privateWith.chatDisplayName || privateWith.username || 'Пользователь')
        : 'Общий чат';

  // Destructured on purpose: this effect keeps the callback in its deps, so a caller passing an inline arrow
  // would re-fire it on every parent render and store a new context object each time (a render feedback loop).
  const { onChatContextChange } = props;
  useEffect(() => {
    onChatContextChange?.({ selectedUserId, adminMode });
  }, [selectedUserId, adminMode, onChatContextChange]);

  async function refreshUsers() {
    const r = await window.matrica.chat.usersList().catch(() => null);
    if (r && (r as any).ok) setUsers((r as any).users ?? []);
  }

  async function refreshRooms() {
    const r = await window.matrica.chat.roomsList().catch(() => null);
    if (r && (r as any).ok) setRooms(((r as any).rooms ?? []) as ChatRoomItem[]);
  }

  async function refreshUnread() {
    const r = await window.matrica.chat.unreadCount().catch(() => null);
    if (r) {
      setUnread(r as any);
      // Сразу в ref: следующий шаг опроса (пометка прочтения) читает это
      // значение, не дожидаясь рендера. Иначе колокольчик гас бы с задержкой
      // на один цикл опроса.
      const res = r as any;
      if (res?.ok === true) {
        if (selectedRoomId) conversationUnreadRef.current = Number(res.byRoom?.[selectedRoomId] ?? 0);
        else if (selectedUserId) conversationUnreadRef.current = Number(res.byUser?.[selectedUserId] ?? 0);
        else conversationUnreadRef.current = Number(res.global ?? 0);
      }
    }
  }

  async function refreshMessages() {
    if (adminMode && props.canAdminViewAll) {
      const aId = adminPair.aId.trim();
      const bId = adminPair.bId.trim();
      if (!aId || !bId || aId === bId) {
        setMessages([]);
        return;
      }
      const r = await window.matrica.chat.adminListPair({ userAId: aId, userBId: bId, limit: 400 }).catch(() => null);
      if (r && (r as any).ok) setMessages((r as any).messages as ChatMessageItem[]);
      return;
    }

    if (isPending && !selectedUserId) return;
    const mode = selectedRoomId ? 'room' : selectedUserId ? 'private' : 'global';
    const r = await window.matrica.chat
      .list({
        mode,
        withUserId: selectedUserId,
        roomId: selectedRoomId,
        limit: 200,
      })
      .catch(() => null);
    if (r && (r as any).ok) {
      const msgs = (r as any).messages as ChatMessageItem[];
      setMessages(msgs);
      // Пометить прочитанным (best-effort); в режиме бэкапа лента — снимок, пометка
      // прочтения ушла бы в живую базу (её же теперь отклоняет и main-процесс).
      //
      // Правило «прочитано» ОДНО (промт КАРМАНА #1015): открытая оператором
      // беседа прочитана целиком. Раньше помечались только сообщения, попавшие в
      // одну загрузку (не больше 200), — всё, что старше, оставалось
      // непрочитанным навсегда, колокольчик не гас и музыка не замолкала.
      if (!props.viewMode && conversationUnreadRef.current > 0) {
        await window.matrica.chat
          .markConversationRead({ mode, withUserId: selectedUserId, roomId: selectedRoomId })
          .catch(() => null);
        // Счётчик — сразу, а не через следующий опрос: колокольчик должен гаснуть
        // в ту же секунду, когда оператор открыл беседу.
        await refreshUnread();
      }
    }
  }

  /** Архив переписки беседы: сообщения старше отсечки (в ленте их нет). */
  async function openArchive() {
    setArchiveOpen((v) => !v);
    if (archiveOpen) return;
    const mode = selectedRoomId ? 'room' : selectedUserId ? 'private' : 'global';
    const r = await window.matrica.chat
      .archive({ mode, withUserId: selectedUserId, roomId: selectedRoomId, limit: 300 })
      .catch(() => null);
    if (r && (r as any).ok) {
      const list = ((r as any).messages ?? []) as ChatMessageItem[];
      setArchiveMessages(list);
      setArchiveNote(
        list.length > 0
          ? `Архив: ${list.length} сообщ. (старше ${CHAT_ARCHIVE_AGE_DAYS} дней). Ничего не удалено — сообщения лежат в базе и видны в выгрузке.`
          : `Архив беседы пуст (сообщений старше ${CHAT_ARCHIVE_AGE_DAYS} дней ещё не было).`,
      );
    } else {
      setArchiveMessages([]);
      setArchiveNote('Архив недоступен.');
    }
  }

  /** Поиск по сообщениям беседы — по окну чата и по архиву. */
  async function runSearch() {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits([]);
      setSearchNote('');
      return;
    }
    const mode = selectedRoomId ? 'room' : selectedUserId ? 'private' : 'global';
    const r = await window.matrica.chat
      .search({ mode, withUserId: selectedUserId, roomId: selectedRoomId, query: q, limit: 100 })
      .catch(() => null);
    if (r && (r as any).ok) {
      const hits = ((r as any).hits ?? []) as ChatSearchHit[];
      setSearchHits(hits);
      const archivedCount = hits.filter((h) => h.archived).length;
      setSearchNote(
        hits.length > 0
          ? `Найдено: ${hits.length}${archivedCount > 0 ? ` (из них в архиве: ${archivedCount})` : ''}`
          : 'Ничего не найдено.',
      );
    } else {
      setSearchHits([]);
      setSearchNote('Поиск недоступен.');
    }
  }

  /** Переход к найденному сообщению в ленте (для сообщений окна чата). */
  function jumpToMessage(messageId: string) {
    const node = feedRef.current?.querySelector(`[data-chat-message-id="${CSS.escape(messageId)}"]`);
    if (!node) return;
    node.scrollIntoView({ block: 'center' });
  }

  // When chat is open: more frequent sync & refresh for responsiveness.
  useEffect(() => {
    if (props.viewMode || !tabVisible) return;
    const stop = pollWhenVisible(() => {
      void window.matrica.sync.run().catch(() => {});
    }, 60_000);
    return () => stop();
  }, [props.viewMode, tabVisible]);

  // Poll users/unread/messages. Пауза при скрытом окне — заодно скрытый чат не
  // помечает входящие прочитанными, пока оператор реально не смотрит на окно.
  useEffect(() => {
    if (!tabVisible) return;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      await refreshUsers();
      await refreshRooms();
      // Оператор смотрит чат → всё, что пришло к нему, прочитано (владелец 08.12.2026).
      //
      // Раньше отметка ставилась ТОЛЬКО у открытой беседы: сообщения личных бесед и
      // комнат, куда оператор не заходил, оставались непрочитанными навсегда — и
      // колокольчик на вкладке не мог погаснуть ни при каком чтении («заходишь в чат, а
      // непрочитанных нету», владелец 08.12.2026). Напоминание повторялось каждые 5
      // минут — это и была надоедливая мелодия.
      if (!props.viewMode && !adminMode) {
        await window.matrica.chat.markAllRead().catch(() => null);
      }
      await refreshUnread();
      await refreshMessages();
    };
    void tick();
    const stop = pollWhenVisible(() => void tick(), 30_000);
    return () => {
      alive = false;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the poll is keyed to the chat selection only; refreshMessages is re-created on every render, so depending on it would tear down and restart the poll (refetching messages and marking them read) on every render
  }, [selectedUserId, selectedRoomId, adminMode, adminPair.aId, adminPair.bId, tabVisible, props.meUserId, props.meRole, props.canAdminViewAll]);

  // Контекстное меню сообщения: закрывается по Escape и при смене беседы.
  useEffect(() => {
    if (!messageMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMessageMenu(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [messageMenu]);

  useEffect(() => {
    setMessageMenu(null);
  }, [selectedUserId, selectedRoomId, adminMode]);

  // Комната, из которой оператора исключили, перестаёт приходить с сервера: если она была
  // открыта — уводим на общий чат, иначе на экране осталась бы мёртвая переписка.
  useEffect(() => {
    if (!selectedRoomId) return;
    if (rooms.some((r) => r.id === selectedRoomId)) return;
    setSelectedRoomId(null);
  }, [rooms, selectedRoomId]);

  useEffect(() => {
    if (!isPending) return;
    if (adminMode) setAdminMode(false);
    const superadmin = users.find((u) => u.role === 'superadmin') ?? null;
    if (superadmin && selectedUserId !== superadmin.id) setSelectedUserId(superadmin.id);
  }, [isPending, users, selectedUserId, adminMode]);

  /**
   * Ключ беседы: смена беседы — это новая лента (счётчики прокрутки сбрасываются).
   */
  const conversationKey = adminMode
    ? `admin:${adminPair.aId}:${adminPair.bId}`
    : selectedRoomId
      ? `room:${selectedRoomId}`
      : selectedUserId
        ? `private:${selectedUserId}`
        : 'global';

  /**
   * Лента стоит внизу — открытие беседы показывает последнее сообщение сразу.
   *
   * Раньше лента приводилась к низу плавной прокруткой на каждое изменение
   * длины: при длинной переписке это выглядело как «прокручивает от
   * начала до конца все сообщения» (владелец, 03.12.2026). Теперь прокрутка
   * мгновенная и только если оператор и так внизу; если он листает вверх —
   * лента не дёргается, а рядом с якорем появляется подсказка «пришли новые
   * сообщения» (промт КАРМАНА #1015).
   */
  useLayoutEffect(() => {
    const feed = feedRef.current;
    const count = messages.length;
    const prev = messageCountRef.current;
    const conversationChanged = conversationKeyRef.current !== conversationKey;
    if (conversationChanged) {
      // Другая беседа — другая лента: встаём вниз, «новые» обнуляем.
      conversationKeyRef.current = conversationKey;
      messageCountRef.current = count;
      atBottomRef.current = true;
      setAtBottom(true);
      setNewMessagesBelow(0);
      if (feed) feed.scrollTop = feed.scrollHeight;
      return;
    }
    messageCountRef.current = count;
    if (!feed || count === prev) return;
    if (atBottomRef.current) {
      feed.scrollTop = feed.scrollHeight;
      setNewMessagesBelow(0);
    } else {
      setNewMessagesBelow((n) => n + (count - prev));
    }
  }, [messages.length, conversationKey]);

  /** Оператор внизу ленты? По этому признаку лента либо прижимается к низу, либо нет. */
  const handleFeedScroll = useCallback(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const distance = feed.scrollHeight - feed.scrollTop - feed.clientHeight;
    // Допуск 24 px: «у самого низа» и «на палец выше низа» — одно и то же.
    const at = distance <= 24;
    if (at === atBottomRef.current) return;
    atBottomRef.current = at;
    setAtBottom(at);
    if (at) setNewMessagesBelow(0);
  }, []);

  /** Якорь «вниз»: вернуться к последнему сообщению (мгновенно, без анимации). */
  const scrollToBottom = useCallback(() => {
    const feed = feedRef.current;
    if (!feed) return;
    feed.scrollTop = feed.scrollHeight;
    atBottomRef.current = true;
    setAtBottom(true);
    setNewMessagesBelow(0);
  }, []);

  function getMessageUser(m: ChatMessageItem) {
    const u = usersById.get(m.senderUserId) ?? null;
    const displayName = u?.chatDisplayName?.trim() || u?.username?.trim() || '';
    return {
      name: displayName || m.senderUsername || 'Пользователь',
      role: u?.role ?? '',
      online: u?.online ?? null,
    };
  }

  function insertMention(name: string) {
    const mention = `@${name}`.trim();
    setText((prev) => {
      const base = prev.trim();
      return base ? `${base} ${mention} ` : `${mention} `;
    });
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  function handleReply(message: ChatMessageItem) {
    insertMention(getMessageUser(message).name);
  }

  function handleReplyPrivate(message: ChatMessageItem) {
    const info = getMessageUser(message);
    const targetUserId =
      message.senderUserId === props.meUserId ? (message.recipientUserId ? String(message.recipientUserId) : null) : message.senderUserId;
    if (!targetUserId) return;
    setAdminMode(false);
    setSelectedUserId(targetUserId);
    insertMention(info.name);
  }

  async function handleDeleteMessage(message: ChatMessageItem) {
    const preview =
      message.messageType === 'text' || message.messageType === 'text_notify'
        ? String(message.bodyText ?? '').trim().slice(0, 200)
        : message.messageType === 'file'
          ? `файл: ${String(message.bodyText ?? '').trim() || 'вложение'}`
          : 'сообщение';
    const ok = await confirm({
      detail: `Будет удалено сообщение в чате (${preview ? `содержимое: «${preview}»` : 'без текста'}).`,
    });
    if (!ok) return;
    const r = await window.matrica.chat.deleteMessage({ messageId: message.id }).catch(() => null);
    if (r && (r as any).ok) {
      await refreshMessages();
      await refreshUnread();
    }
  }

  function openNoteDialog(message: ChatMessageItem) {
    setNoteDialog({ open: true, message, title: 'Заметка из чата' });
  }

  /**
   * Открыть контекстное меню сообщения (владелец 08.12.2026).
   *
   * Меню открывается и по «⋯» справа от сообщения, и по правой кнопке мыши.
   * Позицию прижимаем к краю окна, иначе меню уезжает за границу экрана.
   */
  function openMessageMenu(message: ChatMessageItem, x: number, y: number) {
    const menuW = 210;
    const menuH = 210;
    const left = Math.max(8, Math.min(x, (window.innerWidth || 1200) - menuW - 8));
    const top = Math.max(8, Math.min(y, (window.innerHeight || 800) - menuH - 8));
    setMessageMenu({ message, x: left, y: top });
  }

  /** Текст сообщения целиком — для «Копировать» (владелец 08.12.2026). */
  function messageText(message: ChatMessageItem): string {
    if (message.messageType === 'file') {
      const name = String((message.payload as any)?.name ?? '').trim();
      return name ? `Файл: ${name}` : String(message.bodyText ?? '').trim() || 'Файл';
    }
    if (message.messageType === 'deep_link') {
      return String(message.bodyText ?? '').trim() || 'Ссылка на раздел';
    }
    return String(message.bodyText ?? '');
  }

  /** Скопировать сообщение целиком в буфер обмена. */
  async function copyMessageText(message: ChatMessageItem) {
    const text = messageText(message);
    try {
      await navigator.clipboard.writeText(text);
      setBusyNote('Сообщение скопировано');
    } catch {
      setBusyNote('Не удалось скопировать сообщение');
    }
    setTimeout(() => setBusyNote(''), 2000);
  }

  function closeNoteDialog() {
    setNoteDialog({ open: false, message: null, title: '' });
  }

  async function submitNoteFromMessage() {
    const msg = noteDialog.message;
    if (!msg) return;
    const title = noteDialog.title.trim() || 'Заметка из чата';
    const body: any[] = [];
    if (msg.messageType === 'text' || msg.messageType === 'text_notify') {
      body.push({ id: crypto.randomUUID(), kind: 'text', text: msg.bodyText || '' });
    }
    if (msg.messageType === 'deep_link') {
      body.push({ id: crypto.randomUUID(), kind: 'link', appLink: msg.payload });
    }
    if (msg.messageType === 'file') {
      const file = msg.payload as any;
      const mime = String(file?.mime ?? '');
      if (mime.startsWith('image/')) {
        body.push({ id: crypto.randomUUID(), kind: 'image', fileId: file?.id, name: file?.name, mime });
      } else {
        body.push({ id: crypto.randomUUID(), kind: 'text', text: `Файл: ${String(file?.name ?? 'Файл')}` });
      }
    }
    const r = await window.matrica.notes.upsert({ title, body, importance: 'normal' }).catch(() => null);
    if ((r as any)?.ok && !props.viewMode) void window.matrica.sync.run().catch(() => {});
    closeNoteDialog();
  }

  async function saveRoom() {
    const title = roomDialog.title.trim();
    if (!title) {
      setBusyNote('Название комнаты обязательно');
      return;
    }
    const r = await window.matrica.chat
      .roomSave({ id: roomDialog.id, title, memberIds: roomDialog.memberIds })
      .catch(() => null);
    if (!r || (r as any).ok !== true) {
      setBusyNote(`Комната не сохранена: ${(r as any)?.error ?? 'ошибка'}`);
      return;
    }
    setRoomDialog({ open: false, id: null, title: '', memberIds: [] });
    if (!props.viewMode) void window.matrica.sync.run().catch(() => {});
    await refreshRooms();
    // Только что созданную комнату сразу открываем: иначе оператор ищет её в списке глазами.
    if (!roomDialog.id) {
      setSelectedRoomId(String((r as any).id));
      setSelectedUserId(null);
    }
  }

  async function deleteRoom() {
    if (!roomDialog.id) return;
    const ok = await confirm({
      title: 'Удалить комнату?',
      detail: 'Комната пропадёт у всех участников. Переписка останется в базе, но открыть её будет негде.',
      confirmLabel: 'Удалить',
      confirmTone: 'danger',
    });
    if (!ok) return;
    const r = await window.matrica.chat.roomDelete({ id: roomDialog.id }).catch(() => null);
    if (!r || (r as any).ok !== true) {
      setBusyNote(`Комната не удалена: ${(r as any)?.error ?? 'ошибка'}`);
      return;
    }
    if (selectedRoomId === roomDialog.id) setSelectedRoomId(null);
    setRoomDialog({ open: false, id: null, title: '', memberIds: [] });
    if (!props.viewMode) void window.matrica.sync.run().catch(() => {});
    await refreshRooms();
  }

  async function sendText() {
    const t = text.trim();
    if (!t) return;
    if (adminMode) return;
    setText('');
    const r = await window.matrica.chat.sendText({ recipientUserId: selectedUserId, roomId: selectedRoomId, text: t });
    if ((r as any)?.ok && !props.viewMode) void window.matrica.sync.run().catch(() => {});
    await refreshMessages();
    await refreshUnread();
  }

  async function sendTextEverywhere() {
    const t = text.trim();
    if (!t) return;
    if (adminMode) return;
    setText('');
    const r = await window.matrica.chat.sendTextEverywhere({ recipientUserId: selectedUserId, text: t });
    if ((r as any)?.ok && !props.viewMode) void window.matrica.sync.run().catch(() => {});
    await refreshMessages();
    await refreshUnread();
  }

  /** Общий хвост отправки файлов: и для выбора через диалог, и для перетаскивания. */
  async function sendFilePaths(paths: string[]) {
    const list = paths.map((p) => String(p ?? '').trim()).filter(Boolean);
    if (list.length === 0 || adminMode) return;
    let sent = 0;
    for (const [i, path] of list.entries()) {
      setBusyNote(list.length > 1 ? `Отправка файлов: ${i + 1} из ${list.length}…` : 'Отправка файла…');
      // IPC bridge to main (not express res.sendFile); main accepts only paths it issued
      // itself — the file dialog or files:registerDropped — via consumeIssuedPath.
      // transferId — чтобы полоса прогресса в углу показала, ЧТО именно летит: раньше
      // отправка файла выглядела как «ничего не происходит».
      const r = await window.matrica.chat.sendFile({ recipientUserId: selectedUserId, path, transferId: crypto.randomUUID() }).catch(() => null); // nosemgrep: javascript.express.security.audit.express-res-sendfile.express-res-sendfile
      if ((r as any)?.ok) sent += 1;
    }
    setBusyNote(sent < list.length ? `Отправлено ${sent} из ${list.length}: часть файлов не ушла` : '');
    if (sent > 0 && !props.viewMode) void window.matrica.sync.run().catch(() => {});
    await refreshMessages();
    await refreshUnread();
    if (sent === list.length) setTimeout(() => setBusyNote(''), 1500);
  }

  async function sendFile() {
    if (adminMode) return;
    // На планшете файловых диалогов нет: файл выбирает сам WebView, а сообщение с
    // файлом создаётся по его id (`desktopTransfer:send`) — тем же путём, что и на
    // компьютере, только без пути на диске.
    if (isAndroidPlatform()) {
      androidFileRef.current?.click();
      return;
    }
    const picked = await window.matrica.files.pick().catch(() => null);
    if (!picked || !(picked as any).ok) return;
    await sendFilePaths(((picked as any).paths ?? []) as string[]);
  }

  /** Планшет: файл из галереи/камеры → загрузка в программу → сообщение с файлом. */
  async function sendTabletFile(file: File) {
    if (adminMode) return;
    const recipientUserId = String(selectedUserId ?? '').trim();
    if (!recipientUserId) {
      setBusyNote('Сначала выберите, кому отправить файл');
      return;
    }
    setBusyNote('Загрузка файла…');
    try {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('не удалось прочитать файл'));
        reader.onload = () => resolve(String(reader.result ?? '').split(',')[1] ?? '');
        reader.readAsDataURL(file);
      });
      const up = await window.matrica.files.uploadBlob({
        name: file.name,
        ...(file.type ? { mime: file.type } : {}),
        dataBase64,
        // Тот же scope, что у файлов чата на компьютере: от него зависит уборка
        // старых файлов на сервере.
        scope: { ownerType: 'chat', ownerId: 'chat-files', category: 'chat-files' },
      });
      if (!up.ok) throw new Error(up.error);
      const sent = await window.matrica.desktopTransfer.sendToColleague({
        fileId: String((up.file as any)?.id ?? ''),
        recipientUserId,
      });
      if (!sent.ok) throw new Error(sent.error);
      setBusyNote('Файл отправлен');
    } catch (e) {
      setBusyNote(`Ошибка: ${String(e)}`);
    }
  }

  // Перетаскивание из проводника: реальный путь брошенного файла умеет достать
  // только preload (webUtils) и только у настоящего File из события drop.
  async function onDrop(event: React.DragEvent) {
    event.preventDefault();
    setDropActive(false);
    if (adminMode || props.viewMode) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    const res = await window.matrica.files.dropped(files).catch(() => null);
    const paths = ((res as any)?.paths ?? []) as string[];
    if (paths.length === 0) {
      setBusyNote('Не удалось прочитать перетащенные файлы (папки отправлять нельзя)');
      return;
    }
    await sendFilePaths(paths);
  }

  const fileMessages = useMemo(
    () => messages.filter((m) => m.messageType === 'file' && (m.payload as any)?.id),
    [messages],
  );

  // Скачивание файла из переписки: оператор жаловался, что жмёт на файл десять раз,
  // не видя, что файл качается. Держим идентификатор операции по файлу: второй клик
  // по уже качающемуся файлу игнорируем, а рядом с именем показываем прогресс.
  const { byId: transferById } = useFileTransfers();
  const [openingFiles, setOpeningFiles] = useState<Record<string, string>>({});

  function fileDownloadText(m: ChatMessageItem): string | null {
    if (m.messageType !== 'file') return null;
    const fileId = (m.payload as any)?.id ? String((m.payload as any).id) : '';
    const transferId = fileId ? openingFiles[fileId] : '';
    if (!transferId) return null;
    const t = transferById(transferId);
    if (!t) return null;
    const pct = fileTransferPercent(t);
    return pct != null ? `Скачиваем… ${pct}%` : 'Скачиваем…';
  }

  /** «Сохранить все» — все файлы открытой переписки одной папкой. */
  async function saveAllFiles() {
    const ids = fileMessages.map((m) => String((m.payload as any).id)).filter(Boolean);
    if (ids.length === 0) return;
    setBusyNote(`Сохранение файлов: ${ids.length} шт…`);
    const r = await window.matrica.files.copyToFolder({ fileIds: ids }).catch(() => null);
    setBusyNote((r as any)?.ok ? `Сохранено файлов: ${ids.length}` : 'Не удалось сохранить файлы');
    setTimeout(() => setBusyNote(''), 2500);
  }

  async function exportChats() {
    if (!props.canExport || !props.canAdminViewAll) return;
    const startMs = exportRange.start ? new Date(exportRange.start).getTime() : NaN;
    const endMs = exportRange.end ? new Date(exportRange.end).getTime() : NaN;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return;
    void window.matrica.chat.export({ startMs, endMs });
  }

  // Лента режется на дни: подпись ставится перед первым сообщением каждых
  // московских суток (иначе у машин в разных поясах разделители встали бы
  // в разных местах одной переписки). Плюс разделитель «непрочитанные» —
  // по нему видно, где кончилось прочитанное.
  const feed = useMemo(() => {
    const out: Array<
      | { kind: 'day'; key: string; label: string }
      | { kind: 'unread'; key: string }
      | { kind: 'msg'; message: ChatMessageItem }
    > = [];
    let lastDay = '';
    let dividerPlaced = false;
    for (const m of messages) {
      const day = moscowDayKey(m.createdAt);
      if (day !== lastDay) {
        out.push({ kind: 'day', key: day, label: formatChatDaySeparator(m.createdAt) });
        lastDay = day;
      }
      if (!dividerPlaced && conversationFirstUnreadAt > 0 && m.createdAt >= conversationFirstUnreadAt) {
        out.push({ kind: 'unread', key: 'unread-divider' });
        dividerPlaced = true;
      }
      out.push({ kind: 'msg', message: m });
    }
    return out;
  }, [messages, conversationFirstUnreadAt]);

  const composerDisabled = adminMode || props.viewMode;

  return (
    <div ref={chatRootRef} data-input-assist="off" style={{ height: '100%', display: 'flex', minWidth: 0 }}>
      {/* Левая колонка: собеседники */}
      {!adminMode && (
        <div
          data-chat-people
          style={{
            width: props.peoplePct != null ? `${props.peoplePct}%` : 232,
            minWidth: 140,
            maxWidth: props.peoplePct != null ? '70%' : undefined,
            flexShrink: 0,
            borderRight: `1px solid ${theme.colors.border}`,
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
            background: theme.colors.surface2,
          }}
        >
          <div style={{ padding: 8, borderBottom: `1px solid ${theme.colors.border}`, display: 'grid', gap: 6 }}>
            <Input
              value={peopleQuery}
              data-autogrow="off"
              onChange={(e) => setPeopleQuery(e.target.value)}
              placeholder="Поиск беседы…"
            />
            {!isPending && !props.viewMode && (
              <Button
                variant="ghost"
                data-chat-room-create
                onClick={() => setRoomDialog({ open: true, id: null, title: '', memberIds: [] })}
                title="Создать комнату и пригласить в неё сотрудников"
              >
                + Комната
              </Button>
            )}
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 6 }}>
            {conversations.length === 0 && (
              <div style={{ color: theme.colors.muted, fontSize: 12, padding: 8 }}>Собеседников нет.</div>
            )}
            {conversations.map((c) => {
              const isRoom = c.kind === 'room';
              const active = isRoom ? selectedRoomId === c.id : !selectedRoomId && selectedUserId === c.id;
              const initial = (c.title || '?').trim().charAt(0).toUpperCase();
              return (
                <button
                  key={`${c.kind}:${c.id ?? '__global__'}`}
                  type="button"
                  className={`chatPersonRow${active ? ' chatPersonRowActive' : ''}`}
                  data-chat-person={c.id ?? 'global'}
                  data-chat-room={isRoom ? c.id : undefined}
                  data-active={active ? '1' : undefined}
                  onClick={() => {
                    if (isRoom) {
                      setSelectedRoomId(c.id);
                      setSelectedUserId(null);
                      return;
                    }
                    setSelectedRoomId(null);
                    setSelectedUserId(c.id);
                  }}
                  title={isRoom ? 'Комната: видят только приглашённые' : c.online == null ? 'Общий чат' : c.online ? 'В сети' : 'Не в сети'}
                >
                  {/* Аватар: у человека — буква, у комнаты — значок, у общего чата — «#».
                      Зелёный огонёк — в углу аватара (как в WhatsApp): «кто в сети» видно
                      сразу, не читая ни одной подписи. */}
                  <span className="chatAvatar" aria-hidden>
                    {isRoom ? '👥' : c.id == null ? '#' : initial}
                    {c.online === true ? <span className="chatOnlineDot" title="В сети" /> : null}
                  </span>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {c.title}
                  </span>
                  {/* Прочтение видно явно: галочка — прочитано, красный бейдж — непрочитано. */}
                  {c.unread === 0 ? (
                    <span
                      data-chat-conversation-read
                      title="Прочитано"
                      style={{ fontSize: 11, color: theme.colors.muted, opacity: 0.75, flexShrink: 0 }}
                    >
                      ✓
                    </span>
                  ) : null}
                  {isRoom && c.canEdit && !props.viewMode ? (
                    <span
                      role="button"
                      tabIndex={0}
                      data-chat-room-edit={c.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        const room = rooms.find((r) => r.id === c.id);
                        if (room) setRoomDialog({ open: true, id: room.id, title: room.title, memberIds: [...room.memberIds] });
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return;
                        e.stopPropagation();
                        const room = rooms.find((r) => r.id === c.id);
                        if (room) setRoomDialog({ open: true, id: room.id, title: room.title, memberIds: [...room.memberIds] });
                      }}
                      title="Кто в комнате"
                      style={{ fontSize: 12, opacity: 0.7, cursor: 'pointer' }}
                    >
                      ⚙
                    </span>
                  ) : null}
                  {/* Время последнего обращения — вторым ключом порядка списка. */}
                  {c.lastMessageAt > 0 ? (
                    <span className="chatPersonTime" title={new Date(c.lastMessageAt).toISOString()}>
                      {formatMoscowTime(c.lastMessageAt)}
                    </span>
                  ) : null}
                  {c.unread > 0 ? (
                    <span
                      className="chatBlink"
                      style={{
                        minWidth: 20,
                        height: 20,
                        padding: '0 6px',
                        borderRadius: 999,
                        background: 'var(--danger)',
                        color: '#fff',
                        fontSize: 11,
                        fontWeight: 800,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                      title="Непрочитанные сообщения"
                    >
                      {c.unread}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Граница «участники ↔ переписка» тянется мышкой (экран «Верстак») */}
      {!adminMode && props.peoplePct != null && props.onPeoplePctChange && (
        <div
          data-chat-people-resizer
          role="separator"
          aria-orientation="vertical"
          onPointerDown={(e) => {
            const root = chatRootRef.current;
            if (!root) return;
            e.preventDefault();
            (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
            const onMove = (ev: PointerEvent) => {
              const rect = root.getBoundingClientRect();
              if (rect.width <= 0) return;
              const pct = Math.min(70, Math.max(10, ((ev.clientX - rect.left) / rect.width) * 100));
              props.onPeoplePctChange?.(Math.round(pct * 10) / 10);
            };
            const onUp = () => {
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
          }}
          style={{ width: 6, flexShrink: 0, cursor: 'col-resize', background: 'transparent' }}
          title="Потяните, чтобы изменить ширину списка собеседников"
        />
      )}

      {/* Правая колонка: переписка */}
      <div
        style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0, position: 'relative' }}
        onDragOver={(e) => {
          if (composerDisabled) return;
          if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
          e.preventDefault();
          setDropActive(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDropActive(false);
        }}
        onDrop={(e) => void onDrop(e)}
      >
        <div
          style={{
            padding: '8px 10px',
            borderBottom: `1px solid ${theme.colors.border}`,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            minHeight: 44,
          }}
        >
          <div style={{ fontWeight: 900, color: theme.colors.text, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {conversationTitle}
          </div>
          {isPrivate ? <span style={{ fontSize: 12, color: theme.colors.muted }}>личная переписка</span> : null}
          {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
              «Сохранить все» — сразу за заголовком переписки, не у правого края. */}
          {fileMessages.length > 0 && !adminMode ? (
            <Button variant="ghost" onClick={() => void saveAllFiles()} title="Сохранить все файлы этой переписки в папку">
              Сохранить все ({fileMessages.length})
            </Button>
          ) : null}
          {props.canAdminViewAll && (
            <Button variant="ghost" onClick={() => setAdminMode((v) => !v)} title="Админ просмотр всех чатов">
              {adminMode ? 'Обычный режим' : 'Админ режим'}
            </Button>
          )}
          {props.canAdminViewAll && props.canExport && (
            <Button variant="ghost" onClick={() => setExportOpen((v) => !v)} title="Выгрузка переписки за период">
              Экспорт
            </Button>
          )}
          {!adminMode && (
            <>
              <Button
                variant="ghost"
                data-chat-search-toggle
                onClick={() => setSearchOpen((v) => !v)}
                title="Поиск по сообщениям беседы (включая архив)"
              >
                Поиск
              </Button>
              <Button
                variant="ghost"
                data-chat-archive-toggle
                onClick={() => void openArchive()}
                title={`Архив переписки: сообщения старше ${CHAT_ARCHIVE_AGE_DAYS} дней`}
              >
                Архив
              </Button>
            </>
          )}
          {/* Прочтение видно явно: сколько в беседе непрочитанных. */}
          {!adminMode && !props.viewMode ? (
            <span data-chat-read-state style={{ fontSize: 12, color: theme.colors.muted, marginLeft: 'auto' }}>
              {conversationUnread > 0 ? `Непрочитанных: ${conversationUnread}` : 'Прочитано'}
            </span>
          ) : null}
        </div>

        {searchOpen && !adminMode && (
          <div
            data-chat-search-panel
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: 8,
              borderBottom: `1px solid ${theme.colors.border}`,
              maxHeight: 260,
              overflowY: 'auto',
            }}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <Input
                value={searchQuery}
                data-autogrow="off"
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e: any) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void runSearch();
                  }
                }}
                placeholder="Поиск по сообщениям беседы…"
              />
              <Button variant="ghost" onClick={() => void runSearch()}>
                Найти
              </Button>
              <Button variant="ghost" onClick={() => setSearchOpen(false)}>
                Закрыть
              </Button>
            </div>
            {searchNote ? <div style={{ fontSize: 12, color: theme.colors.muted }}>{searchNote}</div> : null}
            {searchHits.map((h) => (
              <button
                key={h.id}
                type="button"
                data-chat-search-hit={h.id}
                onClick={() => {
                  if (!h.archived) jumpToMessage(h.id);
                }}
                title={h.archived ? 'Сообщение из архива — в ленте его нет' : 'Показать в ленте'}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  textAlign: 'left',
                  border: '1px solid transparent',
                  borderRadius: 8,
                  padding: '6px 8px',
                  background: 'transparent',
                  cursor: h.archived ? 'default' : 'pointer',
                }}
              >
                <span style={{ fontSize: 11, color: theme.colors.muted }}>
                  {formatMoscowTime(h.createdAt)} · {h.senderUsername}
                  {h.archived ? ' · в архиве' : ''}
                </span>
                <span style={{ fontSize: 13, color: theme.colors.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {h.bodyText}
                </span>
              </button>
            ))}
          </div>
        )}

        {archiveOpen && !adminMode && (
          <div
            data-chat-archive-panel
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: 8,
              borderBottom: `1px solid ${theme.colors.border}`,
              maxHeight: 300,
              overflowY: 'auto',
            }}
          >
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ fontWeight: 800 }}>Архив переписки</span>
              <Button variant="ghost" onClick={() => setArchiveOpen(false)}>
                Закрыть
              </Button>
            </div>
            {archiveNote ? <div style={{ fontSize: 12, color: theme.colors.muted }}>{archiveNote}</div> : null}
            {archiveMessages.map((m) => (
              <div
                key={m.id}
                data-chat-archive-message={m.id}
                style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '4px 0' }}
              >
                <span style={{ fontSize: 11, color: theme.colors.muted }}>
                  {formatMoscowTime(m.createdAt)} · {m.senderUsername}
                </span>
                <span style={{ fontSize: 13, color: theme.colors.text, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                  {m.bodyText || (m.messageType === 'file' ? `📎 ${m.bodyText || 'Файл'}` : '')}
                </span>
              </div>
            ))}
          </div>
        )}

        {adminMode && (
          <div style={{ display: 'flex', gap: 8, padding: 8, borderBottom: `1px solid ${theme.colors.border}` }}>
            <select
              value={adminPair.aId}
              onChange={(e) => setAdminPair((s) => ({ ...s, aId: e.target.value }))}
              style={{ width: '100%', padding: 6 }}
              title="Пользователь A"
            >
              <option value="">Пользователь A…</option>
              {users.filter((u) => u.isActive).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.chatDisplayName || u.username}
                </option>
              ))}
            </select>
            <select
              value={adminPair.bId}
              onChange={(e) => setAdminPair((s) => ({ ...s, bId: e.target.value }))}
              style={{ width: '100%', padding: 6 }}
              title="Пользователь B"
            >
              <option value="">Пользователь B…</option>
              {users.filter((u) => u.isActive).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.chatDisplayName || u.username}
                </option>
              ))}
            </select>
          </div>
        )}

        {exportOpen && props.canAdminViewAll && props.canExport && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: 8, borderBottom: `1px dashed ${theme.colors.border}` }}>
            <Input
              value={exportRange.start}
              onChange={(e) => setExportRange((s) => ({ ...s, start: e.target.value }))}
              placeholder="с (2026-01-01)"
            />
            <Input
              value={exportRange.end}
              onChange={(e) => setExportRange((s) => ({ ...s, end: e.target.value }))}
              placeholder="по (2026-01-31)"
            />
            <Button variant="ghost" onClick={() => void exportChats()}>
              Выгрузить…
            </Button>
          </div>
        )}

        <div
          ref={feedRef}
          onScroll={handleFeedScroll}
          data-chat-feed
          className="chatFeedWallpaper"
          style={{
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: 12,
            background: theme.colors.chatFeedBg,
          }}
        >
          {feed.length === 0 && <div style={{ color: theme.colors.muted }}>Сообщений пока нет.</div>}
          {feed.map((item) => {
            if (item.kind === 'unread') {
              return (
                <div
                  key={item.key}
                  data-chat-unread-divider
                  style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '12px 0 10px' }}
                >
                  <span style={{ flex: 1, height: 1, background: theme.colors.border }} />
                  <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--danger)' }}>Непрочитанные сообщения</span>
                  <span style={{ flex: 1, height: 1, background: theme.colors.border }} />
                </div>
              );
            }
            if (item.kind === 'day') {
              return (
                <div key={`day-${item.key}`} style={{ display: 'flex', justifyContent: 'center', margin: '10px 0 12px' }}>
                  <span
                    data-chat-day
                    style={{
                      padding: '3px 12px',
                      borderRadius: 999,
                      background: theme.colors.surface2,
                      border: `1px solid ${theme.colors.border}`,
                      color: theme.colors.muted,
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    {item.label}
                  </span>
                </div>
              );
            }
            const m = item.message;
            const mine = m.senderUserId === props.meUserId;
            const info = getMessageUser(m);
            const linkPayload = m.messageType === 'deep_link' ? (m.payload as any) : null;
            const breadcrumbs = (Array.isArray(linkPayload?.breadcrumbs) ? linkPayload.breadcrumbs : [])
              .map((x: any) => String(x ?? '').trim())
              .filter(Boolean);
            const breadcrumbText = breadcrumbs.join(' / ');
            const isClickable = m.messageType === 'file' || m.messageType === 'deep_link';
            return (
              <div
                key={m.id}
                data-chat-message={mine ? 'mine' : 'other'}
                data-chat-message-id={m.id}
                // Правая кнопка мыши — то же контекстное меню, что и «⋯» (владелец 08.12.2026).
                onContextMenu={(e) => {
                  e.preventDefault();
                  openMessageMenu(m, e.clientX, e.clientY);
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: mine ? 'flex-end' : 'flex-start',
                  marginBottom: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-end',
                    gap: 4,
                    maxWidth: 'min(86%, 700px)',
                    // «⋯» — ВСЕГДА справа от сообщения (владелец 08.12.2026), в том
                    // числе у своих сообщений.
                    flexDirection: 'row',
                  }}
                >
                  <div
                    className="chatBubble"
                    data-chat-bubble={mine ? 'mine' : 'other'}
                    style={{
                      minWidth: 120,
                      padding: '7px 11px',
                      // Свои — на своём цвете, собеседника — на чужом: различие видно
                      // даже боковым зрением, не вчитываясь в имя.
                      background: mine ? theme.colors.chatMineBg : theme.colors.chatOtherBg,
                      border: `1px solid ${mine ? theme.colors.chatMineBorder : theme.colors.chatOtherBorder}`,
                      borderRadius: mine ? '16px 16px 4px 16px' : '16px 16px 16px 4px',
                      boxShadow: '0 1px 2px rgba(15, 23, 42, 0.08)',
                    }}
                  >
                    {!mine && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                        {onlineDot(info.online, 8)}
                        <span style={{ fontWeight: 800, fontSize: 12, color: theme.colors.text }}>{info.name}</span>
                        {info.role ? <span style={{ fontSize: 11, color: theme.colors.muted }}>({info.role})</span> : null}
                      </div>
                    )}
                    <div
                      onClick={() => {
                        if (m.messageType === 'file') {
                          const fileId = (m.payload as any)?.id ? String((m.payload as any).id) : '';
                          if (fileId) {
                            // Уже качается — второй клик игнорируем (оператор жаловался,
                            // что жмёт по файлу десять раз, не видя прогресса).
                            const running = openingFiles[fileId];
                            if (running && transferById(running)) return;
                            const transferId = crypto.randomUUID();
                            setOpeningFiles((prev) => ({ ...prev, [fileId]: transferId }));
                            void window.matrica.files
                              .open({ fileId, transferId })
                              .catch(() => null)
                              .finally(() => {
                                setOpeningFiles((prev) => {
                                  const next = { ...prev };
                                  delete next[fileId];
                                  return next;
                                });
                              });
                          }
                        }
                        if (m.messageType === 'deep_link') {
                          const link = m.payload as any;
                          if (link && link.kind === 'app_link') props.onNavigate(link as ChatDeepLinkPayload);
                        }
                      }}
                      style={{
                        color: theme.colors.text,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        cursor: isClickable ? 'pointer' : 'text',
                        textDecoration: isClickable ? 'underline' : 'none',
                      }}
                    >
                      {(m.messageType === 'text' || m.messageType === 'text_notify') && (m.bodyText || '')}
                      {m.messageType === 'file' && `📎 ${m.bodyText || 'Файл'}`}
                      {m.messageType === 'file' && fileDownloadText(m) && (
                        <div style={{ fontSize: 11, color: theme.colors.muted, marginTop: 2 }}>{fileDownloadText(m)}</div>
                      )}
                      {m.messageType === 'deep_link' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {/* Подпись к ссылке (например, «Правка программы») — текст и
                            переход на экран приходят одним сообщением. */}
                          <span>{m.bodyText?.trim() || 'Ссылка на раздел'}</span>
                          {breadcrumbText ? <span style={{ fontSize: 12, color: theme.colors.muted }}>{breadcrumbText}</span> : null}
                        </div>
                      )}
                    </div>
                  </div>
                  {/* «⋯» — вход в контекстное меню сообщения (владелец 08.12.2026).
                      Кнопок действий под сообщением больше нет. */}
                  <button
                    type="button"
                    data-chat-message-menu-btn={m.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      const rect = (e.currentTarget as HTMLButtonElement).getBoundingClientRect();
                      openMessageMenu(m, rect.left - 200, rect.bottom + 4);
                    }}
                    title="Действия с сообщением"
                    aria-label="Действия с сообщением"
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: theme.colors.muted,
                      fontSize: 16,
                      lineHeight: 1,
                      padding: '4px 6px',
                      borderRadius: 8,
                      cursor: 'pointer',
                      flexShrink: 0,
                    }}
                  >
                    ⋯
                  </button>
                </div>
                {/* Под сообщением — время отправки и время прочтения (владелец 08.12.2026).
                    Статус «прочитано» — только у СВОИХ сообщений: раньше он стоял у
                    входящих, то есть у сообщения, которое оператор и так прочитал. */}
                <div
                  data-chat-message-meta
                  className="chatMessageMeta"
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 6,
                    marginTop: 2,
                    padding: mine ? '0 2px 0 0' : '0 0 0 2px',
                    justifyContent: mine ? 'flex-end' : 'flex-start',
                  }}
                >
                  <span title={new Date(m.createdAt).toISOString()}>
                    {mine ? `Отправлено в ${formatMoscowTime(m.createdAt)}` : formatMoscowTime(m.createdAt)}
                  </span>
                  {mine && m.readAt ? (
                    <span
                      data-chat-message-read
                      className="chatMessageMetaRead"
                      title="Прочитано"
                    >
                      ✓ прочитано в {formatMoscowTime(Number(m.readAt))}
                      {m.readByCount && m.readByCount > 1 ? ` (${m.readByCount} чел.)` : ''}
                    </span>
                  ) : null}
                  {mine && !m.readAt ? (
                    <span data-chat-message-read title="Ещё не прочитано" style={{ opacity: 0.7 }}>
                      ✓ отправлено
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>

        {/* Якорь «вниз» и подсказка о новых сообщениях — висят над лентой.
            Видны, когда оператор ушёл вверх: лента не дёргается сама, но он
            видит, что внизу ждёт новое, и может вернуться одним нажатием. */}
        {(!atBottom || newMessagesBelow > 0) && (
          <div
            data-chat-down-anchor
            style={{
              position: 'absolute',
              right: 16,
              bottom: 16,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              gap: 6,
              zIndex: 4,
            }}
          >
            {newMessagesBelow > 0 && (
              <button
                type="button"
                data-chat-new-messages-hint
                onClick={() => scrollToBottom()}
                title="Показать новые сообщения"
                style={{
                  border: `1px solid ${theme.colors.border}`,
                  borderRadius: 999,
                  background: theme.colors.surface,
                  color: theme.colors.text,
                  fontSize: 12,
                  fontWeight: 800,
                  padding: '5px 12px',
                  cursor: 'pointer',
                  boxShadow: '0 2px 8px rgba(15,23,42,0.18)',
                }}
              >
                ↓ Пришли новые сообщения ({newMessagesBelow})
              </button>
            )}
            <button
              type="button"
              data-chat-jump-bottom
              onClick={() => scrollToBottom()}
              title="К последнему сообщению"
              style={{
                width: 34,
                height: 34,
                borderRadius: 999,
                border: `1px solid ${theme.colors.border}`,
                background: theme.colors.surface,
                color: theme.colors.text,
                fontSize: 16,
                fontWeight: 800,
                cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(15,23,42,0.18)',
              }}
            >
              ↓
            </button>
          </div>
        )}

        {busyNote ? (
          <div style={{ padding: '4px 10px', fontSize: 12, color: theme.colors.muted, borderTop: `1px solid ${theme.colors.border}` }}>
            {busyNote}
          </div>
        ) : null}

        <div style={{ borderTop: `1px solid ${theme.colors.border}`, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {isBotConversation ? (
            <div data-chat-bot-hint style={{ fontSize: 12, color: theme.colors.muted }}>
              🤖 Бот обмена: пришлите файл — перешлю на компьютер, где вы работаете. Ответ на его вопрос — номером.
            </div>
          ) : null}
          {isAndroidPlatform() ? (
            <input
              ref={androidFileRef}
              type="file"
              style={{ display: 'none' }}
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? [])[0] ?? null;
                e.target.value = '';
                if (picked) void sendTabletFile(picked);
              }}
            />
          ) : null}
          <Input
            ref={inputRef}
            value={text}
            // Поле сообщения занимает всю ширину: авто-подгонка по длине текста
            // (общая для полей форм) ужимала бы его до ширины плейсхолдера.
            data-autogrow="off"
            onChange={(e) => setText(e.target.value)}
            placeholder={composerDisabled ? 'Отправка недоступна в этом режиме' : 'Введите сообщение… (файлы можно перетащить сюда)'}
            disabled={composerDisabled}
            onKeyDown={(e: any) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendText();
              }
            }}
          />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Button onClick={() => void sendText()} disabled={composerDisabled || !text.trim()}>
              Отправить
            </Button>
            <Button variant="ghost" onClick={() => void sendTextEverywhere()} disabled={composerDisabled || !text.trim()}>
              Отправить везде
            </Button>
            <Button variant="ghost" onClick={() => void sendFile()} disabled={composerDisabled}>
              Файл…
            </Button>
          </div>
        </div>

        {dropActive && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 5,
              border: `2px dashed ${theme.colors.chatMineBorder}`,
              background: 'rgba(37, 99, 235, 0.08)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
              fontWeight: 800,
              color: theme.colors.text,
            }}
          >
            Отпустите файлы — отправлю их в переписку
          </div>
        )}
      </div>

      {roomDialog.open && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.4)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 2000,
          }}
        >
          <div
            data-chat-room-dialog
            style={{
              background: theme.colors.surface,
              border: `1px solid ${theme.colors.border}`,
              borderRadius: 12,
              padding: 16,
              width: 460,
              maxHeight: '80vh',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
            }}
          >
            <div style={{ fontWeight: 800, marginBottom: 8 }}>
              {roomDialog.id ? 'Комната' : 'Новая комната'}
            </div>
            <Input
              value={roomDialog.title}
              onChange={(e) => setRoomDialog((prev) => ({ ...prev, title: e.target.value }))}
              placeholder="Название комнаты (например, «Ремонт Д-245»)"
            />
            <div style={{ color: theme.colors.muted, fontSize: 12, margin: '10px 0 6px' }}>
              Кого пригласить. Кто не отмечен — комнату не увидит вовсе.
            </div>
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', border: `1px solid ${theme.colors.border}`, borderRadius: 8, padding: 6 }}>
              {users
                .filter((u) => u.isActive && u.id !== props.meUserId)
                .map((u) => {
                  const checked = roomDialog.memberIds.includes(u.id);
                  return (
                    <label
                      key={u.id}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 6px', cursor: 'pointer' }}
                    >
                      <input
                        type="checkbox"
                        data-chat-room-member={u.id}
                        checked={checked}
                        onChange={(e) =>
                          setRoomDialog((prev) => ({
                            ...prev,
                            memberIds: e.target.checked
                              ? [...prev.memberIds, u.id]
                              : prev.memberIds.filter((x) => x !== u.id),
                          }))
                        }
                      />
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {(u.chatDisplayName || u.username || '').trim() || 'Пользователь'}
                      </span>
                    </label>
                  );
                })}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
              <Button variant="primary" data-chat-room-save onClick={() => void saveRoom()}>
                Сохранить
              </Button>
              {roomDialog.id ? (
                <Button variant="ghost" data-chat-room-delete onClick={() => void deleteRoom()}>
                  Удалить комнату
                </Button>
              ) : null}
              {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                  «Отмена» — в одной группе с «Сохранить», не у правого края подвала. */}
              <Button variant="ghost" onClick={() => setRoomDialog({ open: false, id: null, title: '', memberIds: [] })}>
                Отмена
              </Button>
            </div>
          </div>
        </div>
      )}

      {messageMenu ? (
        <>
          {/* Затемнение под меню: клик мимо закрывает меню. */}
          <div
            data-chat-message-menu-backdrop
            onClick={() => setMessageMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMessageMenu(null);
            }}
            style={{ position: 'fixed', inset: 0, zIndex: 3000 }}
          />
          <div
            data-chat-message-menu
            className="chatMessageMenu"
            style={{
              left: messageMenu.x,
              top: messageMenu.y,
              background: theme.colors.chatMenuBg,
              border: `1px solid ${theme.colors.chatMenuBorder}`,
              boxShadow: theme.colors.chatMenuShadow,
            }}
          >
            {!props.viewMode && !adminMode ? (
              <>
                <ChatMenuItem
                  onClick={() => {
                    const target = messageMenu.message;
                    setMessageMenu(null);
                    handleReply(target);
                  }}
                >
                  Ответить
                </ChatMenuItem>
                <ChatMenuItem
                  onClick={() => {
                    const target = messageMenu.message;
                    setMessageMenu(null);
                    handleReplyPrivate(target);
                  }}
                >
                  Ответить лично
                </ChatMenuItem>
                <ChatMenuItem
                  onClick={() => {
                    const target = messageMenu.message;
                    setMessageMenu(null);
                    openNoteDialog(target);
                  }}
                >
                  Отправить в заметки
                </ChatMenuItem>
              </>
            ) : null}
            <ChatMenuItem
              onClick={() => {
                const target = messageMenu.message;
                setMessageMenu(null);
                void copyMessageText(target);
              }}
            >
              Копировать
            </ChatMenuItem>
            {(messageMenu.message.senderUserId === props.meUserId || isAdmin) && !props.viewMode ? (
              <ChatMenuItem
                danger
                onClick={() => {
                  const target = messageMenu.message;
                  setMessageMenu(null);
                  void handleDeleteMessage(target);
                }}
              >
                Удалить
              </ChatMenuItem>
            ) : null}
          </div>
        </>
      ) : null}

      {noteDialog.open && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.4)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 2000,
          }}
        >
          <div style={{ background: theme.colors.surface, border: `1px solid ${theme.colors.border}`, borderRadius: 12, padding: 16, width: 420 }}>
            <div style={{ fontWeight: 800, marginBottom: 8 }}>Новая заметка</div>
            <Input
              value={noteDialog.title}
              onChange={(e) => setNoteDialog((prev) => ({ ...prev, title: e.target.value }))}
              placeholder="Заголовок заметки"
              onKeyDown={(e: any) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void submitNoteFromMessage();
                }
              }}
            />
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <Button variant="primary" onClick={() => void submitNoteFromMessage()}>
                Добавить
              </Button>
              <Button variant="ghost" onClick={closeNoteDialog}>
                Отмена
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Пункт контекстного меню сообщения (владелец 08.12.2026).
 *
 * Раньше те же действия висели кнопками под каждым сообщением — владелец попросил
 * собрать их в меню «⋯» справа от сообщения (и то же — по правой кнопке мыши).
 */
function ChatMenuItem(props: { onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      className={`chatMessageMenuItem${props.danger ? ' chatMessageMenuItemDanger' : ''}`}
      data-chat-menu-item={String(props.children ?? '')}
      onClick={props.onClick}
      style={{ color: props.danger ? theme.colors.danger : theme.colors.text }}
    >
      {props.children}
    </button>
  );
}
