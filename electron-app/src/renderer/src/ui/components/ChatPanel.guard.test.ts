import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Чат: переход в беседу, отметка о прочтении, архив (промт КАРМАНА #1015).
 *
 * Сторож держит стыки, которые рвутся молча: правило «прочитано» в UI и в
 * счётчике, мгновенный переход к последнему сообщению, якорь «вниз» и
 * подсказку о новых сообщениях, архивную отсечку.
 */
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

const PANEL = src('./ChatPanel.tsx');
const APP = src('../App.tsx');
const SERVICE = src('../../../../main/services/chatService.ts');
const SYNC = src('../../../../main/services/syncService.ts');
const SHARED_CHAT_ROOMS = src('../../../../../../shared/src/domain/chatRooms.ts');
const RECOVERY = src('../../../../main/services/sync/errorRecovery.ts');
const IPC = src('../../../../main/ipc/register/chat.ts');

describe('переход в беседу — сразу к последнему сообщению', () => {
  it('плавной прокрутки всей истории больше нет', () => {
    // Раньше: scrollIntoView({ behavior: 'smooth' }) на каждое изменение длины
    // ленты — при длинной переписке это и было «прокручивает от начала до конца».
    expect(PANEL, 'плавная прокрутка всей истории — ровно то, что видел владелец').not.toContain("behavior: 'smooth'");
    expect(PANEL, 'плавная прокрутка всей истории — ровно то, что видел владелец').not.toContain('behavior: "smooth"');
  });

  it('лента прижимается к низу мгновенно, а не «догоняет» историю', () => {
    expect(PANEL).toContain('feed.scrollTop = feed.scrollHeight');
    expect(PANEL).toContain('const feedRef = useRef<HTMLDivElement | null>(null)');
    expect(PANEL).toContain('onScroll={handleFeedScroll}');
  });

  it('есть якорь «вниз» и подсказка «пришли новые сообщения»', () => {
    expect(PANEL).toContain('data-chat-jump-bottom');
    expect(PANEL).toContain('data-chat-new-messages-hint');
    expect(PANEL).toContain('Пришли новые сообщения');
    expect(PANEL).toContain('scrollToBottom');
  });
});

describe('правило «прочитано» одно', () => {
  it('отметка ставится по беседе, а не по тем сообщениям, что влезли в загрузку', () => {
    expect(PANEL).toContain('markConversationRead');
    expect(PANEL, 'помечать по списку загруженных id — снова оставит хвост непрочитанным').not.toContain(
      'chat.markRead({ messageIds: ids })',
    );
  });

  it('клиент считает непрочитанные по общему правилу, а не своей копией', () => {
    expect(SERVICE).toContain('computeChatUnreadCounts');
    expect(SERVICE).toContain('chatMessagesToMarkRead');
  });

  it('отметка не теряется: ошибка «дубликат» больше не удаляет строку', () => {
    expect(RECOVERY).toContain('export async function settlePendingChatReads');
    expect(RECOVERY, 'удаление отметки = «я это не читал» = колокольчик загорается снова').not.toContain(
      '.delete(chatReads)',
    );
  });

  it('полный pull не стирает состояние прочтения', () => {
    // Отметка о прочтении — состояние оператора, а не чужие данные: стирать её
    // при пересборке реплики нельзя, иначе колокольчик возвращается после pull.
    const clearBlock = SYNC.slice(
      SYNC.indexOf('async function clearLocalSyncTablesForFullPull'),
      SYNC.indexOf('async function clearLocalSyncTablesForFullPull') + 2000,
    );
    expect(clearBlock).not.toContain('delete(chatReads)');
  });
});

describe('архив переписки', () => {
  it('в ленту идут только сообщения окна чата, архив живёт отдельно', () => {
    expect(SERVICE).toContain('chatArchiveCutoffMs');
    expect(SERVICE).toContain('export async function chatArchiveList');
    expect(SERVICE).toContain('export async function chatSearchMessages');
  });

  it('архив доступен оператору из беседы и ищется', () => {
    expect(IPC).toContain("ipcMain.handle('chat:archive'");
    expect(IPC).toContain("ipcMain.handle('chat:search'");
    expect(PANEL).toContain('data-chat-archive-toggle');
    expect(PANEL).toContain('data-chat-search-toggle');
    expect(PANEL).toContain('data-chat-archive-panel');
    expect(PANEL).toContain('data-chat-search-panel');
  });

  it('архивные сообщения видно и в админском просмотре (ничего не пропало)', () => {
    // Админский просмотр пары сотрудников отсечку не применяет — архивные строки
    // в нём остаются.
    const adminBlock = SERVICE.slice(
      SERVICE.indexOf('export async function chatAdminListPair'),
      SERVICE.indexOf('export async function chatAdminListPair') + 1800,
    );
    expect(adminBlock).not.toContain('chatArchiveCutoffMs');
  });
});

describe('прочтение видно явно', () => {
  it('в беседе и в списке бесед видно, прочитано или нет', () => {
    expect(PANEL).toContain('data-chat-read-state');
    expect(PANEL).toContain('data-chat-conversation-read');
    expect(PANEL).toContain('data-chat-message-read');
    expect(PANEL).toContain('data-chat-unread-divider');
  });
});

describe('колокольчик на вкладке «Верстак» гаснет сразу', () => {
  it('панель сообщает число непрочитанных наверх — без ожидания опроса', () => {
    // Иначе бейдж на вкладке гас бы с задержкой в один цикл опроса (30 с) —
    // владелец видел бы «висящий колокольчик» даже после прочтения.
    expect(PANEL).toContain('onUnreadTotalChange');
    expect(APP).toContain('onUnreadTotalChange={(total) => setChatUnreadTotal(Number(total) || 0)}');
  });

  it('число для пометки берётся свежим, а не из прошлого рендера', () => {
    expect(PANEL).toContain('conversationUnreadRef.current = Number(res.global ?? 0);');
  });
});

/**
 * Чат по заказу владельца от 08.12.2026 (голосовое 15:07).
 *
 * Сторож держит четыре вещи, которые легко откатить тихо:
 *  1) колокольчик непрочитанных гаснет — отметка ставится по ВСЕМУ, что оператор
 *     видел, а не только по открытой беседе (иначе беседы, куда не заходили, держали
 *     колокольчик вечно, а с ним и «надоедливую мелодию»);
 *  2) порядок списка — сначала «в сети», потом по последнему обращению;
 *  3) «прочитано» — у СВОИХ сообщений, с временем отправки и прочтения;
 *  4) действия сообщения — в контекстном меню «⋯» и по правой кнопке мыши, а не
 *     кнопками под каждым сообщением.
 */
describe('заказ владельца 08.12.2026: чат по-новому', () => {
  it('отметка о прочтении ставится по всему, что оператор видел — колокольчик гаснет', () => {
    expect(PANEL, 'без общей отметки колокольчик висит вечно').toContain('markAllRead');
    expect(SERVICE).toContain('export async function chatMarkAllRead');
    expect(IPC).toContain("ipcMain.handle('chat:markAllRead'");
  });

  it('порядок списка: сначала «в сети», потом по последнему обращению', () => {
    // Правило живёт в общем домене — там же, где «прочитано».
    expect(src('../../../../../../shared/src/domain/chatRooms.ts')).toContain('export function compareChatConversations');
    expect(SHARED_CHAT_ROOMS).toContain('a.online === true');
  });

  it('статус «прочитано» — у своих сообщений, с временем отправки и прочтения', () => {
    expect(PANEL).toContain('Отправлено в');
    expect(PANEL).toContain('прочитано в');
    expect(PANEL).toContain('data-chat-message-read');
    // Галочка «прочитано» больше не рисуется у ВХОДЯЩИХ сообщений.
    expect(PANEL).not.toContain('!mine && !adminMode ? (');
  });

  it('действия сообщения — в контекстном меню «⋯» и по правой кнопке мыши', () => {
    expect(PANEL).toContain('data-chat-message-menu');
    expect(PANEL).toContain('data-chat-message-menu-btn');
    expect(PANEL).toContain('onContextMenu');
    expect(PANEL).toContain('Копировать');
    // Кнопок действий под сообщением больше нет.
    expect(PANEL).not.toContain('data-chat-actions');
    expect(PANEL).not.toContain('ChatActionLink');
  });
});
