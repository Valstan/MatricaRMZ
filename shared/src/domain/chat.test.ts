import { describe, expect, it } from 'vitest';

import {
  CHAT_ARCHIVE_AGE_DAYS,
  CHAT_ARCHIVE_AGE_MS,
  chatArchiveCutoffMs,
  chatMessagesToMarkRead,
  computeChatMessageReadStates,
  computeChatUnreadCounts,
  isArchivedChatMessage,
} from './chat.js';

/**
 * Правила чата (промт КАРМАНА #1015). Здесь — то, что раньше было размазано по
 * трём местам кода и разошлось: счётчик считал ВСЁ от других людей, а пометка
 * закрывала только 200 сообщений открытой беседы. Из-за этого колокольчик
 * непрочитанных висел на всех клиентах, а музыка повторялась каждые 60 секунд.
 */

const ME = 'u-me';
const OTHER = 'u-other';
const NOW = Date.UTC(2026, 11, 3, 9, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function msg(over: Partial<Parameters<typeof computeChatUnreadCounts>[0]['messages'][number]> = {}) {
  return {
    id: 'm1',
    senderUserId: OTHER,
    recipientUserId: null,
    roomId: null,
    createdAt: NOW - DAY,
    ...over,
  };
}

describe('отсечка архива', () => {
  it('ориентир владельца — три месяца', () => {
    expect(CHAT_ARCHIVE_AGE_DAYS).toBe(90);
    expect(CHAT_ARCHIVE_AGE_MS).toBe(90 * DAY);
  });

  it('сообщение старше отсечки — архивное, свежее — нет', () => {
    expect(isArchivedChatMessage(NOW - CHAT_ARCHIVE_AGE_MS - 1, NOW)).toBe(true);
    expect(isArchivedChatMessage(NOW - CHAT_ARCHIVE_AGE_MS + 1, NOW)).toBe(false);
    expect(chatArchiveCutoffMs(NOW)).toBe(NOW - CHAT_ARCHIVE_AGE_MS);
  });
});

describe('счётчик непрочитанных', () => {
  it('чужое сообщение без отметки — непрочитанное', () => {
    const counts = computeChatUnreadCounts({
      messages: [msg({ id: 'a' }), msg({ id: 'b' })],
      readMessageIds: [],
      meUserId: ME,
      nowMs: NOW,
    });
    expect(counts.global).toBe(2);
    expect(counts.total).toBe(2);
  });

  it('помеченное прочитанным в счёт не идёт', () => {
    const counts = computeChatUnreadCounts({
      messages: [msg({ id: 'a' }), msg({ id: 'b' })],
      readMessageIds: ['a'],
      meUserId: ME,
      nowMs: NOW,
    });
    expect(counts.global).toBe(1);
    expect(counts.total).toBe(1);
  });

  it('свои сообщения в счёт не идут, но задают время последнего разговора', () => {
    const counts = computeChatUnreadCounts({
      messages: [msg({ id: 'a', senderUserId: ME, createdAt: NOW - 1000 })],
      readMessageIds: [],
      meUserId: ME,
      nowMs: NOW,
    });
    expect(counts.global).toBe(0);
    expect(counts.total).toBe(0);
    expect(counts.lastAt.global).toBe(NOW - 1000);
  });

  it('личная переписка считается по собеседнику, комната — по комнате', () => {
    const counts = computeChatUnreadCounts({
      messages: [
        msg({ id: 'a', recipientUserId: ME }),
        msg({ id: 'b', roomId: 'r1' }),
        msg({ id: 'c', roomId: 'r1' }),
      ],
      readMessageIds: [],
      meUserId: ME,
      nowMs: NOW,
    });
    expect(counts.byUser[OTHER]).toBe(1);
    expect(counts.byRoom.r1).toBe(2);
    expect(counts.global).toBe(0);
    expect(counts.total).toBe(3);
  });

  it('АРХИВНЫЕ сообщения счётчик не считает (иначе колокольчик вернётся вместе с архивом)', () => {
    const old = msg({ id: 'old', createdAt: NOW - CHAT_ARCHIVE_AGE_MS - DAY });
    const counts = computeChatUnreadCounts({
      messages: [old, msg({ id: 'fresh' })],
      readMessageIds: [],
      meUserId: ME,
      nowMs: NOW,
    });
    expect(counts.global).toBe(1);
    expect(counts.total).toBe(1);
    // Время беседы архивное сообщение всё же задаёт — переписка была.
    expect(counts.lastAt.global).toBe(NOW - DAY);
  });

  it('самое старое непрочитанное известно — по нему рисуется разделитель', () => {
    const counts = computeChatUnreadCounts({
      messages: [msg({ id: 'a', createdAt: NOW - 5000 }), msg({ id: 'b', createdAt: NOW - 1000 })],
      readMessageIds: [],
      meUserId: ME,
      nowMs: NOW,
    });
    expect(counts.firstUnreadAt.global).toBe(NOW - 5000);
  });
});

describe('правило пометки: открыл беседу — прочитал её', () => {
  it('помечаются ВСЕ чужие сообщения беседы, а не только те, что влезли в загрузку', () => {
    const messages = Array.from({ length: 250 }, (_, i) => msg({ id: `m${i}` }));
    const toMark = chatMessagesToMarkRead({
      messages,
      readMessageIds: [],
      meUserId: ME,
      nowMs: NOW,
    });
    expect(toMark).toHaveLength(250);
  });

  it('свои и уже помеченные не трогаются', () => {
    const toMark = chatMessagesToMarkRead({
      messages: [msg({ id: 'a' }), msg({ id: 'b', senderUserId: ME }), msg({ id: 'c' })],
      readMessageIds: ['a'],
      meUserId: ME,
      nowMs: NOW,
    });
    expect(toMark).toEqual(['c']);
  });

  it('архивные сообщения не помечаются — они и не тревожат', () => {
    const toMark = chatMessagesToMarkRead({
      messages: [msg({ id: 'old', createdAt: NOW - CHAT_ARCHIVE_AGE_MS - DAY })],
      readMessageIds: [],
      meUserId: ME,
      nowMs: NOW,
    });
    expect(toMark).toEqual([]);
  });
});

/**
 * Статус «прочитано» у СВОИХ сообщений (владелец 08.12.2026).
 *
 * Раньше галочка «✓ прочитано» стояла у ВХОДЯЩИХ сообщений — то есть у сообщения,
 * которое оператор сам и прочитал. Владелец: «мне нужно знать именно „прочитано“,
 * когда я отсылаю сообщение… прочитано во столько-то».
 */
describe('прочтение своих сообщений', () => {
  it('у своего сообщения — время прочтения и число читателей', () => {
    const states = computeChatMessageReadStates({
      messages: [msg({ id: 'mine', senderUserId: ME })],
      receipts: [
        { messageId: 'mine', userId: OTHER, readAt: NOW - 1000 },
        { messageId: 'mine', userId: 'u-third', readAt: NOW - 500 },
      ],
      meUserId: ME,
    });
    expect(states.mine).toBeTruthy();
    // Время — ПЕРВОЕ прочтение (когда сообщение прочитали), а не последнее.
    expect(states.mine.readAt).toBe(NOW - 1000);
    expect(states.mine.readBy).toBe(2);
  });

  it('у чужого сообщения прочтения нет — это не моё сообщение', () => {
    const states = computeChatMessageReadStates({
      messages: [msg({ id: 'theirs', senderUserId: OTHER })],
      receipts: [{ messageId: 'theirs', userId: ME, readAt: NOW - 1000 }],
      meUserId: ME,
    });
    expect(states.theirs).toBeUndefined();
  });

  it('своя отметка о прочтении не считается прочтением другим человеком', () => {
    const states = computeChatMessageReadStates({
      messages: [msg({ id: 'mine', senderUserId: ME })],
      receipts: [{ messageId: 'mine', userId: ME, readAt: NOW - 1000 }],
      meUserId: ME,
    });
    expect(states.mine).toBeUndefined();
  });

  it('непрочитанное своё сообщение — без времени прочтения', () => {
    const states = computeChatMessageReadStates({
      messages: [msg({ id: 'mine', senderUserId: ME })],
      receipts: [],
      meUserId: ME,
    });
    expect(states.mine).toBeUndefined();
  });
});
