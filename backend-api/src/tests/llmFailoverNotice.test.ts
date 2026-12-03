import { describe, expect, it } from 'vitest';

import {
  isLlmFailoverNotice,
  LLM_FAILOVER_NOTICE_MESSAGE,
  LLM_FAILOVER_NOTICE_MARKER_KEY,
  LLM_FAILOVER_NOTICE_MARKER_VALUE,
  llmFailoverNoticeMetadata,
} from '../services/llmFailoverNotice.js';

/**
 * Метка уведомления о переходе ИИ-звена на платного страхователя.
 *
 * Промт КАРМАНА #937 (событие `server.general.error` от 03.12.2026): уведомление
 * пришло в ленту владельца как «критичная ошибка сервера». Причина — не формулировка,
 * а то, что строка была помечена как ошибка: `logError` всегда ставит `critical: true`,
 * и лента тревог заводила событие раньше, чем смотрела, что за отказ.
 *
 * Теперь уведомление опознаётся по метке (`llmFailover`) — формулировку можно менять,
 * и она перестанет быть признаком инцидента.
 */
describe('метка уведомления о переходе ИИ-звена на запасное', () => {
  it('уведомление узнаётся по метке, а не по тексту', () => {
    const meta = llmFailoverNoticeMetadata({ scope: 'log-analysis', reason: 'pool_empty', error: '503' });

    expect(meta[LLM_FAILOVER_NOTICE_MARKER_KEY]).toBe(LLM_FAILOVER_NOTICE_MARKER_VALUE);
    // Формулировку переписали — уведомление всё равно узнаётся.
    expect(isLlmFailoverNotice('llm: воркер MiniMax молчит — иду к платному страхователю', meta)).toBe(true);
  });

  it('строка без метки узнаётся только целиком', () => {
    // Строка старой сборки (до метки) — узнаётся, пока текст не тронули.
    expect(isLlmFailoverNotice(LLM_FAILOVER_NOTICE_MESSAGE)).toBe(true);
    // А вот строка, к которой добавили ещё что-то, — инцидентом остаётся.
    expect(isLlmFailoverNotice(`${LLM_FAILOVER_NOTICE_MESSAGE}; страхователь тоже не ответил`)).toBe(false);
    expect(isLlmFailoverNotice(`${LLM_FAILOVER_NOTICE_MESSAGE}.`)).toBe(false);
  });

  it('чужая строка без метки уведомлением не считается', () => {
    expect(isLlmFailoverNotice('db query failed: connection terminated unexpectedly')).toBe(false);
    expect(isLlmFailoverNotice('db query failed: connection terminated unexpectedly', { llmFailover: 'deepseek' })).toBe(false);
  });
});
