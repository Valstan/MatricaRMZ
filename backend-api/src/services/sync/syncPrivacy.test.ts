import { describe, expect, it, vi } from 'vitest';

// makePrivacyRowFilter is pure, but the module imports db.js at load — stub it.
vi.mock('../../database/db.js', () => ({ db: {} }));

const { SyncTableName } = await import('@matricarmz/shared');
const { makePrivacyRowFilter, isPrivacyTable } = await import('./syncPrivacy.js');

const ME = 'user-me';
const OTHER = 'user-other';

const operator = (shared: string[] = [], owned: string[] = [], rooms: string[] = []) =>
  makePrivacyRowFilter(
    { id: ME, isAdmin: false, isPending: false },
    { sharedNoteIds: new Set(shared), ownedNoteIds: new Set(owned), visibleRoomIds: new Set(rooms) },
  );

describe('isPrivacyTable', () => {
  it('flags chat/notes tables, not business/presence tables', () => {
    expect(isPrivacyTable(SyncTableName.ChatMessages)).toBe(true);
    expect(isPrivacyTable(SyncTableName.ChatReads)).toBe(true);
    expect(isPrivacyTable(SyncTableName.Notes)).toBe(true);
    expect(isPrivacyTable(SyncTableName.NoteShares)).toBe(true);
    expect(isPrivacyTable(SyncTableName.UserPresence)).toBe(false);
    expect(isPrivacyTable(SyncTableName.Entities)).toBe(false);
  });
});

describe('makePrivacyRowFilter — operator (non-admin)', () => {
  const f = operator();

  it('chat_messages: own sent / received / broadcast visible, others hidden', () => {
    expect(f(SyncTableName.ChatMessages, { sender_user_id: ME, recipient_user_id: OTHER })).toBe(true);
    expect(f(SyncTableName.ChatMessages, { sender_user_id: OTHER, recipient_user_id: ME })).toBe(true);
    expect(f(SyncTableName.ChatMessages, { sender_user_id: OTHER, recipient_user_id: null })).toBe(true); // общий чат
    expect(f(SyncTableName.ChatMessages, { sender_user_id: OTHER, recipient_user_id: undefined })).toBe(true);
    expect(f(SyncTableName.ChatMessages, { sender_user_id: OTHER, recipient_user_id: 'user-third' })).toBe(false);
  });

  it('chat_reads: only own', () => {
    expect(f(SyncTableName.ChatReads, { user_id: ME })).toBe(true);
    expect(f(SyncTableName.ChatReads, { user_id: OTHER })).toBe(false);
  });

  /**
   * Отметка читателя МОЕГО сообщения — видна мне (владелец 08.12.2026:
   * «мне нужно знать именно „прочитано“, когда я отсылаю сообщение… прочитано во
   * столько-то»). Раньше это видел только администратор — отсюда и было «у суперадмина
   * статус есть, у остальных нет».
   */
  it('chat_reads: отметка читателя моего сообщения — видна', () => {
    const withOwn = makePrivacyRowFilter(
      { id: ME, isAdmin: false, isPending: false },
      {
        sharedNoteIds: new Set<string>(),
        ownedNoteIds: new Set<string>(),
        visibleRoomIds: new Set<string>(),
        ownMessageIds: new Set(['my-msg']),
      },
    );
    expect(withOwn(SyncTableName.ChatReads, { user_id: OTHER, message_id: 'my-msg' })).toBe(true);
    // Чужая отметка по ЧУЖОМУ сообщению — по-прежнему не видна.
    expect(withOwn(SyncTableName.ChatReads, { user_id: OTHER, message_id: 'their-msg' })).toBe(false);
    expect(withOwn(SyncTableName.ChatReads, { user_id: ME, message_id: 'their-msg' })).toBe(true);
  });

  it('notes: own + shared-with-me, others hidden', () => {
    expect(f(SyncTableName.Notes, { id: 'n1', owner_user_id: ME })).toBe(true);
    expect(f(SyncTableName.Notes, { id: 'n2', owner_user_id: OTHER })).toBe(false);
    const fShared = operator(['n3']);
    expect(fShared(SyncTableName.Notes, { id: 'n3', owner_user_id: OTHER })).toBe(true);
  });

  it('note_shares: addressed to me + shares of my own notes, others hidden', () => {
    expect(f(SyncTableName.NoteShares, { note_id: 'n1', recipient_user_id: ME })).toBe(true);
    expect(f(SyncTableName.NoteShares, { note_id: 'n2', recipient_user_id: OTHER })).toBe(false);
    const fOwned = operator([], ['n5']);
    expect(fOwned(SyncTableName.NoteShares, { note_id: 'n5', recipient_user_id: OTHER })).toBe(true);
  });

  it('ai_chat_requests: only own visible', () => {
    expect(isPrivacyTable(SyncTableName.AiChatRequests)).toBe(true);
    expect(f(SyncTableName.AiChatRequests, { user_id: ME, status: 'pending' })).toBe(true);
    expect(f(SyncTableName.AiChatRequests, { user_id: OTHER, status: 'answered' })).toBe(false);
  });

  it('non-privacy tables pass through', () => {
    expect(f(SyncTableName.Entities, { id: 'e1' })).toBe(true);
    expect(f(SyncTableName.UserPresence, { user_id: OTHER })).toBe(true);
  });
});

describe('журнал действий: оператор видит СВОИ строки (решение владельца 26.11.2026)', () => {
  const ctx = { sharedNoteIds: new Set<string>(), ownedNoteIds: new Set<string>(), visibleRoomIds: new Set<string>() };
  const withLogin = (username: string | null) =>
    makePrivacyRowFilter({ id: ME, isAdmin: false, isPending: false, username }, ctx);

  it('таблица помечена приватной — её нельзя раздавать целиком', () => {
    expect(isPrivacyTable(SyncTableName.AuditLog)).toBe(true);
  });

  it('свои строки видны, чужие — нет', () => {
    const f = withLogin('me-login');
    expect(f(SyncTableName.AuditLog, { id: 'a1', actor: 'me-login' })).toBe(true);
    expect(f(SyncTableName.AuditLog, { id: 'a2', actor: 'other-login' })).toBe(false);
  });

  it('без логина не видно ничего (лучше пусто, чем чужие строки)', () => {
    const f = withLogin(null);
    expect(f(SyncTableName.AuditLog, { id: 'a1', actor: 'me-login' })).toBe(false);
  });

  it('админ видит журнал целиком, pending — ничего', () => {
    const admin = makePrivacyRowFilter({ id: ME, isAdmin: true, isPending: false, username: 'me-login' }, ctx);
    const pending = makePrivacyRowFilter({ id: ME, isAdmin: false, isPending: true, username: 'me-login' }, ctx);
    expect(admin(SyncTableName.AuditLog, { id: 'a2', actor: 'other-login' })).toBe(true);
    expect(pending(SyncTableName.AuditLog, { id: 'a1', actor: 'me-login' })).toBe(false);
  });
});

describe('makePrivacyRowFilter — admin sees all, pending sees none', () => {
  const admin = makePrivacyRowFilter(
    { id: ME, isAdmin: true, isPending: false },
    { sharedNoteIds: new Set(), ownedNoteIds: new Set(), visibleRoomIds: new Set() },
  );
  const pending = makePrivacyRowFilter(
    { id: ME, isAdmin: false, isPending: true },
    { sharedNoteIds: new Set(), ownedNoteIds: new Set(), visibleRoomIds: new Set() },
  );

  it('admin: every privacy row visible', () => {
    expect(admin(SyncTableName.ChatMessages, { sender_user_id: OTHER, recipient_user_id: 'user-third' })).toBe(true);
    expect(admin(SyncTableName.Notes, { id: 'n2', owner_user_id: OTHER })).toBe(true);
  });

  it('pending: no privacy rows, business rows still pass', () => {
    expect(pending(SyncTableName.ChatMessages, { sender_user_id: OTHER, recipient_user_id: null })).toBe(false);
    expect(pending(SyncTableName.Notes, { id: 'n1', owner_user_id: ME })).toBe(false);
    expect(pending(SyncTableName.Entities, { id: 'e1' })).toBe(true);
  });
});
