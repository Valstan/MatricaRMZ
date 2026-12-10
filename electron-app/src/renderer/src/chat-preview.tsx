/**
 * Стенд чата: живой показ нового вида чата без сервера и без боевых данных.
 *
 * Зачем он: заказ владельца (08.12.2026) — про ВИД чата, и вид надо посмотреть
 * глазами, а не только в коде. Этот стенд поднимает настоящий `ChatPanel` с
 * подставным мостом `window.matrica`: список собеседников с зелёным огоньком и
 * новым порядком, лента с временами отправки/прочтения и контекстное меню «⋯».
 *
 * Никакие боевые данные не используются: все сообщения выдуманы, сервер не
 * трогается, синк не запускается.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';

import './ui/global.css';
import { ChatPanel } from './ui/components/ChatPanel.js';
import { ConfirmProvider } from './ui/components/ConfirmContext.js';

const ME = 'me-1111';
const OTHER_A = 'u-2222';
const OTHER_B = 'u-3333';
const OTHER_C = 'u-4444';

const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;

const USERS = [
  { id: OTHER_A, username: 'abramov', chatDisplayName: 'Абрамов Пётр', role: 'user', isActive: true, lastActivityAt: NOW, online: true },
  { id: OTHER_B, username: 'yakovlev', chatDisplayName: 'Яковлев Сергей', role: 'user', isActive: true, lastActivityAt: NOW, online: false },
  { id: OTHER_C, username: 'petrova', chatDisplayName: 'Петрова Анна', role: 'admin', isActive: true, lastActivityAt: NOW, online: true },
];

/** Беседы: у «в сети» — старая переписка, у офлайн — свежая (порядок должен поставить онлайн выше). */
const LAST_AT = {
  [OTHER_A]: NOW - 3 * HOUR,
  [OTHER_B]: NOW - 5 * MIN,
  [OTHER_C]: NOW - 30 * MIN,
};

const MESSAGES = [
  {
    id: 'm1',
    senderUserId: OTHER_A,
    senderUsername: 'abramov',
    recipientUserId: null,
    roomId: null,
    messageType: 'text',
    bodyText: 'Пётр, добрый день! Отправил смету по ремонту Д-245, посмотрите, пожалуйста.',
    payload: null,
    createdAt: NOW - 3 * HOUR,
    updatedAt: NOW - 3 * HOUR,
    readAt: null,
    readByCount: 0,
  },
  {
    id: 'm2',
    senderUserId: ME,
    senderUsername: 'me',
    recipientUserId: null,
    roomId: null,
    messageType: 'text',
    bodyText: 'Добрый день! Смету получил, сегодня посмотрю и вернусь с замечаниями.',
    payload: null,
    createdAt: NOW - 2 * HOUR - 40 * MIN,
    updatedAt: NOW - 2 * HOUR - 40 * MIN,
    readAt: NOW - 2 * HOUR - 30 * MIN,
    readByCount: 1,
  },
  {
    id: 'm3',
    senderUserId: OTHER_C,
    senderUsername: 'petrova',
    recipientUserId: null,
    roomId: null,
    messageType: 'text',
    bodyText: 'Коллеги, напоминаю: планёрка в пятницу в 10:00 в кабинете 3.',
    payload: null,
    createdAt: NOW - 40 * MIN,
    updatedAt: NOW - 40 * MIN,
    readAt: null,
    readByCount: 0,
  },
  {
    id: 'm4',
    senderUserId: ME,
    senderUsername: 'me',
    recipientUserId: null,
    roomId: null,
    messageType: 'text',
    bodyText: 'Принято. Кузнец, ещё вопрос по двигателю: заявка на замену коленвала согласована?',
    payload: null,
    createdAt: NOW - 12 * MIN,
    updatedAt: NOW - 12 * MIN,
    readAt: NOW - 7 * MIN,
    readByCount: 2,
  },
  {
    id: 'm5',
    senderUserId: OTHER_A,
    senderUsername: 'abramov',
    recipientUserId: null,
    roomId: null,
    messageType: 'file',
    bodyText: 'Заявка_Д-245.pdf',
    payload: { id: 'file-1', name: 'Заявка_Д-245.pdf', mime: 'application/pdf' },
    createdAt: NOW - 5 * MIN,
    updatedAt: NOW - 5 * MIN,
    readAt: null,
    readByCount: 0,
  },
];

const UNREAD = {
  ok: true,
  total: 4,
  global: 3,
  byUser: { [OTHER_A]: 1 },
  byRoom: {},
  lastAt: { global: NOW - 5 * MIN, byUser: LAST_AT, byRoom: {} },
  firstUnreadAt: { global: NOW - 40 * MIN, byUser: { [OTHER_A]: NOW - 3 * HOUR }, byRoom: {} },
};

const mock = {
  chat: {
    usersList: async () => ({ ok: true, users: USERS }),
    roomsList: async () => ({ ok: true, rooms: [] }),
    unreadCount: async () => UNREAD,
    list: async () => ({ ok: true, messages: MESSAGES }),
    markConversationRead: async () => ({ ok: true, marked: 0 }),
    markAllRead: async () => ({ ok: true, marked: 0 }),
    archive: async () => ({ ok: true, messages: [] }),
    search: async () => ({ ok: true, hits: [], scanned: 0 }),
    adminListPair: async () => ({ ok: true, messages: [] }),
    roomSave: async () => ({ ok: true, id: 'room-1' }),
    roomDelete: async () => ({ ok: true }),
    sendText: async () => ({ ok: true, id: 'new-1' }),
    sendTextEverywhere: async () => ({ ok: true, id: 'new-2' }),
    sendFile: async () => ({ ok: true, id: 'new-3' }),
    sendDeepLink: async () => ({ ok: true, id: 'new-4' }),
    deleteMessage: async () => ({ ok: true }),
    export: async () => ({ ok: true, path: '' }),
  },
  sync: { run: async () => ({ ok: true }) },
  notes: { upsert: async () => ({ ok: true }) },
  files: {
    progressList: async () => ({ ok: true, items: [] }),
    onProgress: () => () => {},
    meta: async () => ({ ok: true }),
    rename: async () => ({ ok: true }),
    open: async () => ({ ok: true }),
    pick: async () => ({ ok: true, paths: [] }),
    dropped: async () => ({ ok: true, paths: [] }),
    clipboardRead: async () => ({ ok: true }),
    clipboardText: async () => ({ ok: true }),
    pickText: async () => ({ ok: true }),
    download: async () => ({ ok: true }),
    delete: async () => ({ ok: true }),
    copyToFolder: async () => ({ ok: true }),
    uploadBlob: async () => ({ ok: true, file: { id: 'f' } }),
  },
  app: { version: async () => '3.159.0' },
  presence: { me: async () => ({ ok: true, online: true }) },
};

// Мост рендерера на стенде — без него панель чата не поедет.
(window as any).matrica = mock;

function Preview() {
  return (
    <div style={{ height: '100vh', display: 'flex', minWidth: 0, background: 'var(--surface)' }}>
      {/* Панель чата в программе сама не тянется: ширину ей задаёт колонка-Verстак.
          На стенде растягиваем её сами. */}
      <style>{`[data-input-assist="off"] { flex: 1 1 auto; }`}</style>
      <div style={{ flex: 1, display: 'flex', minHeight: 0, minWidth: 0 }}>
        <ChatPanel
          meUserId={ME}
          meRole="superadmin"
          canExport={false}
          canAdminViewAll={false}
          onNavigate={() => {}}
          viewMode={false}
        />
      </div>
    </div>
  );
}

const root = createRoot(document.getElementById('root') as HTMLElement);
root.render(
  <React.StrictMode>
    <ConfirmProvider>
      <Preview />
    </ConfirmProvider>
  </React.StrictMode>,
);
