import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';

import { SyncTableName, SyncTableRegistry } from '@matricarmz/shared';

import { aiChatRequests } from '../../database/schema.js';
import {
  buildAiChatPullConflictSet,
  isAlreadyAnsweredServerError,
  isClientAnswerRow,
  selectClientAnswerRows,
  stripStaleBaseSeq,
} from './clientAnswer.js';

// СТОРОЖ ДОСТАВКИ ОТВЕТА (промт КАРМАНА #274).
//
// Симптом, который сторож ловит: локальный агент посчитал ответ по строке,
// которая УЖЕ уехала на сервер (вопрос отправлен сразу, ответ — через
// минуту-две). Такой ответ — обновление ранее отправленной строки, и он
// обязан попасть в исходящий батч.
//
// Почему раньше не попадал и почему ответ уезжает БЕЗ базового seq:
// сервер проставляет `last_server_seq` PG-строке на этапе подписи журнала
// (ledgerService.appendBatch → stampRowSeq), то есть ДО сверки конфликта в
// applyPushBatch.filterStaleBySeqOrUpdatedAt. База клиента (та версия
// строки, которую клиент видел) отстаёт от сервера ВСЕГДА, поэтому ответ с
// базой отклонялся как `sync_conflict`, а вместе с ним падал весь батч.
// Замерено живьём на стенде lane1 30.11.2026: вопрос — seq 1315, ответ —
// seq 1316 в журнале, HTTP 400 `sync_conflict: ai_chat_requests (1)`.

const ROW_ID = '11111111-2222-4333-8444-555555555555';

/** Реплика: строка вопроса уехала на сервер (seq 1315), статус — synced. */
function questionRowOnServer() {
  return {
    id: ROW_ID,
    userId: 'u1',
    username: 'operator',
    questionText: 'почему станок молчит?',
    questionFileJson: null,
    status: 'processing',
    answerText: null,
    answerFilesJson: null,
    answeredAt: null,
    escalationNote: null,
    verdictText: null,
    answerSource: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    lastServerSeq: 1315,
    deletedAt: null,
    syncStatus: 'synced',
  };
}

/** Локальный агент посчитал ответ: та же строка, но ответ и ожидание отправки. */
function answeredLocally() {
  return {
    ...questionRowOnServer(),
    status: 'answered',
    answerText: 'ответ локального агента',
    answeredAt: 1_700_000_060_000,
    answerSource: 'local_minimax',
    updatedAt: 1_700_000_060_000,
    // lastServerSeq НЕ меняется: клиент знает только ту версию, которую видел.
    syncStatus: 'pending',
  };
}

describe('доставка ответа локального звена (промт #274)', () => {
  it('ответ по уже ушедшей на сервер строке попадает в исходящий батч', () => {
    const rows = [answeredLocally()];
    const selected = selectClientAnswerRows(rows);
    expect(selected).toHaveLength(1);
    expect(String(selected[0]!.id)).toBe(ROW_ID);
    // Ответ едет отдельной операцией — обычным push он не берётся.
    expect(isClientAnswerRow(rows[0])).toBe(true);
  });

  it('исходящая строка ответа едет без устаревшей базы и несёт ответ', () => {
    const dto = SyncTableRegistry.toSyncRow(SyncTableName.AiChatRequests, answeredLocally());
    expect(dto.last_server_seq).toBe(1315);

    const outgoing = stripStaleBaseSeq(dto);
    expect(outgoing.last_server_seq).toBeNull();
    expect(outgoing.status).toBe('answered');
    expect(outgoing.answer_text).toBe('ответ локального агента');
    expect(outgoing.answer_source).toBe('local_minimax');
  });

  it('вопрос без локального ответа в операцию ответа не попадает', () => {
    expect(selectClientAnswerRows([questionRowOnServer()])).toHaveLength(0);
    // Серверный ответ (источник не клиентский) — тоже не наша операция.
    const serverAnswered = { ...questionRowOnServer(), status: 'answered', answerSource: 'deepseek' };
    expect(selectClientAnswerRows([serverAnswered])).toHaveLength(0);
  });

  it('отказ сервера «ответ уже есть» распознаётся', () => {
    expect(isAlreadyAnsweredServerError('Error: sync_policy_denied: ai_chat_not_pending')).toBe(true);
    expect(isAlreadyAnsweredServerError('Error: sync_conflict: ai_chat_requests (1)')).toBe(false);
  });
});

describe('pull не затирает неподанный локальный ответ (промт #274)', () => {
  function makeDb() {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE ai_chat_requests (
        id text PRIMARY KEY NOT NULL,
        user_id text NOT NULL,
        username text NOT NULL,
        question_text text NOT NULL,
        question_file_json text,
        status text NOT NULL,
        answer_text text,
        answer_files_json text,
        answered_at integer,
        escalation_note text,
        verdict_text text,
        answer_source text,
        created_at integer NOT NULL,
        updated_at integer NOT NULL,
        last_server_seq integer,
        deleted_at integer,
        sync_status text NOT NULL DEFAULT 'synced'
      );
    `);
    return sqlite;
  }

  /** Тот же ups'ерт, что делает applyPulledChanges, — набор берётся из прод-кода. */
  function applyPull(sqlite: Database, row: Record<string, unknown>) {
    const db = drizzle(sqlite as any);
    const set = buildAiChatPullConflictSet(aiChatRequests);
    return db
      .insert(aiChatRequests)
      .values(row as any)
      .onConflictDoUpdate({ target: aiChatRequests.id, set: set as any });
  }

  it('локальный ответ, ждущий отправки, переживает pull серверного вопроса', async () => {
    const sqlite = makeDb();
    const local = answeredLocally();
    sqlite
      .prepare(
        `INSERT INTO ai_chat_requests (id, user_id, username, question_text, status, answer_text, answered_at, answer_source, created_at, updated_at, last_server_seq, sync_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        local.id,
        local.userId,
        local.username,
        local.questionText,
        local.status,
        local.answerText,
        local.answeredAt,
        local.answerSource,
        local.createdAt,
        local.updatedAt,
        local.lastServerSeq,
        local.syncStatus,
      );

    // Сервер прислал свою копию вопроса: ответа ещё нет, статус — processing.
    await applyPull(sqlite, {
      id: ROW_ID,
      userId: 'u1',
      username: 'operator',
      questionText: 'почему станок молчит?',
      questionFileJson: null,
      status: 'processing',
      answerText: null,
      answerFilesJson: null,
      answeredAt: null,
      escalationNote: null,
      verdictText: null,
      answerSource: null,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      lastServerSeq: 1315,
      deletedAt: null,
      syncStatus: 'synced',
    });

    const row = sqlite.prepare('SELECT * FROM ai_chat_requests WHERE id = ?').get(ROW_ID) as any;
    expect(row.status).toBe('answered');
    expect(row.answer_text).toBe('ответ локального агента');
    expect(row.answer_source).toBe('local_minimax');
    expect(row.sync_status).toBe('pending');
    sqlite.close();
  });

  it('ответ сервера побеждает: локальный ответ без ожидания отправки затирается', async () => {
    const sqlite = makeDb();
    sqlite
      .prepare(
        `INSERT INTO ai_chat_requests (id, user_id, username, question_text, status, answer_text, answered_at, answer_source, created_at, updated_at, last_server_seq, sync_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ROW_ID,
        'u1',
        'operator',
        'почему станок молчит?',
        'answered',
        'ответ локального агента',
        1_700_000_060_000,
        'local_minimax',
        1_700_000_000_000,
        1_700_000_060_000,
        1315,
        'synced',
      );

    await applyPull(sqlite, {
      id: ROW_ID,
      userId: 'u1',
      username: 'operator',
      questionText: 'почему станок молчит?',
      questionFileJson: null,
      status: 'answered',
      answerText: 'ответ сервера',
      answerFilesJson: null,
      answeredAt: 1_700_000_090_000,
      escalationNote: null,
      verdictText: null,
      answerSource: 'deepseek',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_090_000,
      lastServerSeq: 1400,
      deletedAt: null,
      syncStatus: 'synced',
    });

    const row = sqlite.prepare('SELECT * FROM ai_chat_requests WHERE id = ?').get(ROW_ID) as any;
    expect(row.answer_text).toBe('ответ сервера');
    expect(row.answer_source).toBe('deepseek');
    expect(row.sync_status).toBe('synced');
    sqlite.close();
  });
});
