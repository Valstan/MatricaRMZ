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
