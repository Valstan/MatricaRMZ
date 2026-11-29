import { describe, expect, it } from 'vitest';

import {
  AI_CHAT_ENGINE_UNAVAILABLE_LINE,
  AI_CHAT_LOCAL_STATE_LABELS,
  aiChatEngineUnavailableLine,
  aiChatLocalStatusLine,
  formatAiChatAnswerSourceLabel,
  isClientAnswerSource,
} from './aiChatSchedule.js';

describe('formatAiChatAnswerSourceLabel', () => {
  it('называет звено серверной цепочки', () => {
    expect(formatAiChatAnswerSourceLabel({ serverAnswerSource: 'engine' })).toBe('считал движок завода');
    expect(formatAiChatAnswerSourceLabel({ serverAnswerSource: 'deepseek' })).toBe('считал резервный движок');
  });

  it('называет локальное звено на машине оператора', () => {
    expect(formatAiChatAnswerSourceLabel({ serverAnswerSource: 'local_minimax' })).toBe('считал этот компьютер');
    expect(formatAiChatAnswerSourceLabel({ serverAnswerSource: 'deepseek_client' })).toBe('считал резерв с этого компьютера');
  });

  it('старые строки без answer_source показывают «считал сервер»', () => {
    expect(formatAiChatAnswerSourceLabel({ serverAnswerSource: null })).toBe('считал сервер');
    expect(formatAiChatAnswerSourceLabel({})).toBe('считал сервер');
  });
});

describe('isClientAnswerSource', () => {
  it('клиентские источники — только те, что пишет компьютер оператора', () => {
    expect(isClientAnswerSource('local_minimax')).toBe(true);
    expect(isClientAnswerSource('deepseek_client')).toBe(true);
    expect(isClientAnswerSource('engine')).toBe(false);
    expect(isClientAnswerSource('deepseek')).toBe(false);
    expect(isClientAnswerSource(null)).toBe(false);
  });
});

describe('кто ответит на вопрос', () => {
  it('красная строка — только когда не ответит НИКТО', () => {
    // Сервер без ИИ, но локальное звено настроено ⇒ считает этот компьютер, и
    // красная строка была бы враньём (живой прогон 30.11.2026 на стенде).
    expect(aiChatEngineUnavailableLine({ engineReady: false, local: { state: 'off', cause: null, configured: true } })).toBeNull();
    // Сервер без ИИ и без локального звена ⇒ не ответит никто.
    expect(
      aiChatEngineUnavailableLine({ engineReady: false, local: { state: 'off', cause: null, configured: false } }),
    ).toBeTruthy();
    // Сервер готов ⇒ красной строки нет вовсе.
    expect(
      aiChatEngineUnavailableLine({ engineReady: true, local: { state: 'off', cause: null, configured: false } }),
    ).toBeNull();
  });

  it('настроенное локальное звено — «считает этот компьютер»', () => {
    const line = aiChatLocalStatusLine({ state: 'off', cause: null, configured: true });
    expect(line.label).toContain('этот компьютер');
  });

  it('без локального звена — «считает сервер»', () => {
    const line = aiChatLocalStatusLine({ state: 'off', cause: null, configured: false });
    expect(line.label).toContain('сервер');
  });
});

describe('состояния локального звена', () => {
  const states = ['off', 'ready', 'working', 'no_accounts', 'broken'] as const;
  const causes = [
    'not_configured',
    'no_free_accounts',
    'no_tokens_ready',
    'no_handable_accounts',
    'pool_unavailable',
    'quota_exhausted',
    'module_failed',
  ] as const;

  it('у каждого состояния есть подпись для панели', () => {
    for (const state of states) {
      expect(AI_CHAT_LOCAL_STATE_LABELS[state]).toBeTruthy();
    }
    expect(AI_CHAT_LOCAL_STATE_LABELS.ready).toContain('этот компьютер');
    expect(AI_CHAT_LOCAL_STATE_LABELS.no_accounts).toContain('считает сервер');
  });

  it('красный — только когда не отвечает никто', () => {
    // Отказ локального звена — не красный: вопрос отпускается в очередь, его считает
    // сервер. Красный в панели — это «сервер тоже не берёт вопрос».
    expect(AI_CHAT_LOCAL_STATE_LABELS.broken).not.toContain('🔴');
    expect(AI_CHAT_ENGINE_UNAVAILABLE_LINE.label).toContain('🔴');
  });

  it('причины пустоты различаются — оператор видит разное', () => {
    const empty = aiChatLocalStatusLine({ state: 'no_accounts', cause: 'no_free_accounts', configured: true });
    const noTokens = aiChatLocalStatusLine({ state: 'no_accounts', cause: 'no_tokens_ready', configured: true });
    const noHandleable = aiChatLocalStatusLine({ state: 'no_accounts', cause: 'no_handable_accounts', configured: true });
    const broken = aiChatLocalStatusLine({ state: 'broken', cause: 'pool_unavailable', configured: true });
    expect(empty.text).not.toBe(noTokens.text);
    expect(empty.text).not.toBe(noHandleable.text);
    expect(empty.text).not.toBe(broken.text);
  });

  it('кончилась квота — это не то же самое, что «аккаунтов нет»', () => {
    // brain G619: «кончились аккаунты» и «кончилась квота» — разные причины, и
    // оператор должен видеть разное: в первом случае надо ждать новых аккаунтов,
    // во втором — баланса на выданном нет.
    const quota = aiChatLocalStatusLine({ state: 'broken', cause: 'quota_exhausted', configured: true });
    const empty = aiChatLocalStatusLine({ state: 'no_accounts', cause: 'no_free_accounts', configured: true });
    expect(quota.text).not.toBe(empty.text);
    expect(quota.title).not.toBe(empty.title);
    expect(quota.text).toContain('баланс');
  });

  it('в строке нет ни кодов, ни служебных слов', () => {
    // Правило промта #176: оператор не видит кодов причин, названий сервисов и
    // внутренних терминов — только человеческие слова.
    const forbidden = /no_free_accounts|no_tokens_ready|no_handable_accounts|Карман|пул|токен|MiniMax|агент/i;
    for (const state of states) {
      for (const cause of causes) {
        const line = aiChatLocalStatusLine({ state, cause, configured: true });
        expect(`${line.label} ${line.text} ${line.title}`).not.toMatch(forbidden);
      }
    }
  });
});
