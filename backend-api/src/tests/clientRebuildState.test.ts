import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeQueuedSelectMock } from './utils/dbMockHelpers.js';

/**
 * «Машина пересобирает реплику» — признак, которого до сих пор не видел никто.
 *
 * Инцидент 02.12.2026, машины PC76 и PC34 (промт КАРМАНА #635): очередь «застряла»
 * (223 строки на PC76, 3 на PC34), но застревала она НЕ сама: машина пересобирала
 * локальную реплику, а серверное автолечение заказывало ей ещё одну пересборку —
 * поверх идущей. Восстановленные строки получали старый `updated_at`, и через 15
 * минут счётчик «застряло» поднимал тревогу. Когда пересборка догоняла журнал,
 * очередь обнулялась сама (PC76 — к 10:18, PC34 — к 10:18).
 *
 * Проверяем правило: пересборку узнаём по курсору pull'а (откатился / идёт вперёд
 * при большом отставании) и по нашей собственной записи о заказе пересборки.
 */
let selectQueue: any[][] = [];

vi.mock('../database/db.js', () => ({
  db: {
    select: makeQueuedSelectMock(selectQueue),
    insert: vi.fn(() => ({ values: vi.fn().mockResolvedValue({}) })),
  },
}));

const { isRebuildInProgress, readRebuildState } = await import('../services/clientRebuildState.js');

const HEAD = 6_495_041;

describe('признак «машина пересобирает реплику»', () => {
  beforeEach(() => {
    selectQueue.length = 0;
  });

  it('курсор откатился — машина пересобрала реплику (PC76, 02.12 08:18: курсор 6 476 315 → 1 223 643)', () => {
    expect(
      isRebuildInProgress({
        history: { current: 1_223_643, previous: 6_476_315 },
        serverHead: HEAD,
        lastRequest: null,
      }),
    ).toBe(true);
  });

  it('курсор далеко позади, но идёт вперёд — машина догоняет журнал, это пересборка', () => {
    expect(
      isRebuildInProgress({
        history: { current: 2_045_437, previous: 1_725_627 },
        serverHead: HEAD,
        lastRequest: null,
      }),
    ).toBe(true);
  });

  it('курсор стоит на месте — машина реально застряла, её по-прежнему надо лечить', () => {
    expect(
      isRebuildInProgress({
        history: { current: 1_000_000, previous: 1_000_000 },
        serverHead: HEAD,
        lastRequest: null,
      }),
    ).toBe(false);
  });

  it('мы заказали пересборку, а машина ещё не догнала журнал — команду ждём, новую не даём', () => {
    expect(
      isRebuildInProgress({
        history: { current: 1_800_000, previous: 1_900_000 },
        serverHead: HEAD,
        lastRequest: { at: Date.now() - 60_000, requestType: 'reset_sync_state_and_pull' },
      }),
    ).toBe(true);
  });

  it('пересборки не видно — курсор у головы журнала, лечить можно', () => {
    expect(
      isRebuildInProgress({
        history: { current: HEAD, previous: HEAD - 700 },
        serverHead: HEAD,
        lastRequest: null,
      }),
    ).toBe(false);
  });

  it('снимков нет — неизвестное не страшнее нуля: машину не помечаем пересобирающей', () => {
    expect(
      isRebuildInProgress({ history: { current: null, previous: null }, serverHead: HEAD, lastRequest: null }),
    ).toBe(false);
  });
});

describe('разбор состояния пересборки по данным сервера', () => {
  beforeEach(() => {
    selectQueue.length = 0;
  });

  it('находит откат курсора и наш собственный заказ пересборки', async () => {
    const now = Date.now();
    selectQueue.push(
      [
        { payloadJson: JSON.stringify({ serverSeq: 1_223_643 }) },
        { payloadJson: JSON.stringify({ serverSeq: 6_476_315 }) },
      ],
      [
        {
          payloadJson: JSON.stringify({
            kind: 'autoheal',
            action: 'enqueue',
            requestType: 'reset_sync_state_and_pull',
            at: now - 60_000,
          }),
          createdAt: now - 60_000,
        },
      ],
    );
    const state = await readRebuildState('PC76-1', HEAD, now);
    expect(state.rebuilding).toBe(true);
    expect(state.fromSeq).toBe(6_476_315);
    expect(state.toSeq).toBe(1_223_643);
    expect(state.requestType).toBe('reset_sync_state_and_pull');
    expect(state.requestedAt).toBe(now - 60_000);
  });

  it('здоровая машина пересборкой не считается', async () => {
    const now = Date.now();
    selectQueue.push(
      [
        { payloadJson: JSON.stringify({ serverSeq: HEAD }) },
        { payloadJson: JSON.stringify({ serverSeq: HEAD - 700 }) },
      ],
      [],
    );
    const state = await readRebuildState('PC79-1', HEAD, now);
    expect(state.rebuilding).toBe(false);
    expect(state.requestedAt).toBeNull();
  });

  it('старый заказ пересборки (за окном) пересборкой не считается — сегодняшняя беда разбирается отдельно', async () => {
    const now = Date.now();
    selectQueue.push(
      [
        { payloadJson: JSON.stringify({ serverSeq: HEAD }) },
        { payloadJson: JSON.stringify({ serverSeq: HEAD - 700 }) },
      ],
      [
        {
          payloadJson: JSON.stringify({
            kind: 'autoheal',
            action: 'enqueue',
            requestType: 'reset_sync_state_and_pull',
            at: now - 10 * 60 * 60_000,
          }),
          createdAt: now - 10 * 60 * 60_000,
        },
      ],
    );
    const state = await readRebuildState('PC79-1', HEAD, now);
    expect(state.rebuilding).toBe(false);
    expect(state.requestedAt).toBeNull();
  });

  // Промт КАРМАНА #675 (PC78, 02.12.2026): по времени начала пересборки сервер
  // отличает «очередь ждёт конца пересборки» от «очередь застряла». Начало берём
  // по нашему собственному заказу — он и есть команда машине.
  it('время начала пересборки — по нашему заказу: очередь ждёт её конца', async () => {
    const now = Date.now();
    const requestedAt = now - 40 * 60_000;
    selectQueue.push(
      [
        { payloadJson: JSON.stringify({ serverSeq: 6_046_361 }), createdAt: now - 5 * 60_000 },
        { payloadJson: JSON.stringify({ serverSeq: 6_490_757 }), createdAt: now - 15 * 60_000 },
      ],
      [
        {
          payloadJson: JSON.stringify({
            kind: 'autoheal',
            action: 'enqueue',
            requestType: 'reset_sync_state_and_pull',
            at: requestedAt,
          }),
          createdAt: requestedAt,
        },
      ],
    );
    const state = await readRebuildState('PC78-1', HEAD, now);
    expect(state.rebuilding).toBe(true);
    expect(state.startedAt).toBe(requestedAt);
    expect(state.requestedAt).toBe(requestedAt);
  });

  // Промт КАРМАНА #687 (PC79, 02.12.2026): машина пересобрала реплику САМА (свой
  // авто-ремонт на `sync_conflict`), заказа пересборки у нас не было. Откат курсора
  // сервер видит только в следующем снимке — то есть с опозданием до 10 минут. Если
  // за начало пересборки брать этот момент, строки PC79 (появились в 10:26:56, откат
  // заметили в 10:42) выглядят «застрявшими ДО пересборки» ⇒ ложная тревога 🚨.
  //
  // Правильная нижняя граница — время ПРЕДЫДУЩЕГО снимка: в нём курсор ещё стоял у
  // головы журнала, то есть машина ещё не пересобирала.
  it('пересборка без нашего заказа (машина пересобрала сама) — начало по нижней границе окна отката', async () => {
    const now = Date.now();
    const seenAt = now - 5 * 60_000;
    const beforeRebuild = now - 15 * 60_000;
    selectQueue.push(
      [
        { payloadJson: JSON.stringify({ serverSeq: 1_584_208 }), createdAt: seenAt },
        { payloadJson: JSON.stringify({ serverSeq: 6_490_757 }), createdAt: beforeRebuild },
      ],
      [],
    );
    const state = await readRebuildState('PC78-2', HEAD, now);
    expect(state.rebuilding).toBe(true);
    expect(state.requestedAt).toBeNull();
    expect(state.startedAt).toBe(beforeRebuild);
  });

  // Промт КАРМАНА #687: машина знает время начала пересборки точно — и говорит его
  // серверу в снимке. Это точнее любой нашей эвристики (откат курсора виден с
  // опозданием, заказ — нижняя граница).
  it('время начала пересборки от машины — точнее наших эвристик', async () => {
    const now = Date.now();
    const reported = now - 12 * 60_000;
    selectQueue.push(
      [
        {
          payloadJson: JSON.stringify({ serverSeq: 1_951_679, rebuildStartedAt: reported }),
          createdAt: now - 2 * 60_000,
        },
        { payloadJson: JSON.stringify({ serverSeq: 6_496_065 }), createdAt: now - 12 * 60_000 },
      ],
      [],
    );
    const state = await readRebuildState('PC79-3c27dbde', HEAD, now);
    expect(state.rebuilding).toBe(true);
    expect(state.startedAt).toBe(reported);
    expect(state.requestedAt).toBeNull();
  });

  it('здоровая машина: пересборки нет — и времени начала тоже нет', async () => {
    const now = Date.now();
    selectQueue.push(
      [
        { payloadJson: JSON.stringify({ serverSeq: HEAD }), createdAt: now },
        { payloadJson: JSON.stringify({ serverSeq: HEAD - 700 }), createdAt: now - 600_000 },
      ],
      [],
    );
    const state = await readRebuildState('PC79-2', HEAD, now);
    expect(state.rebuilding).toBe(false);
    expect(state.startedAt).toBeNull();
  });
});
