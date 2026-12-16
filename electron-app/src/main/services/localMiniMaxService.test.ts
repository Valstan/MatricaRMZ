import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiChatLocalCause } from '@matricarmz/shared';

/**
 * Отказ локального звена MiniMax на машине оператора уходит на сервер.
 *
 * Клиент про корзину промтов КАРМАНА не знает ничего (сторож
 * `App.operatorCriticalMessages.guard.test.ts`): путь один — строка в журнал
 * клиента (`POST /logs/client`), а сервер заводит из неё событие и несёт его в
 * корзину сам. Здесь проверяем ровно эту половину: клиент пишет строку с флагом
 * `critical` и стабильным кодом, по которому сервер узнаёт событие.
 */
vi.mock('./logService.js', () => ({ logMessage: vi.fn(async () => undefined) }));
vi.mock('./aiChatService.js', () => ({
  aiChatAnswerLocally: vi.fn(async () => ({ ok: true })),
  aiChatReleaseQuestion: vi.fn(async () => ({ ok: true })),
}));
vi.mock('./localMiniMax/actionBridge.js', () => ({ startActionBridge: vi.fn(() => null) }));
vi.mock('./localMiniMax/dbBridge.js', () => ({
  createSqliteReader: vi.fn(() => null),
  startLocalDbBridge: vi.fn(() => null),
}));
vi.mock('./localMiniMax/localMiniMaxEngine.js', () => ({
  answerQuestionLocally: vi.fn(
    async (): Promise<{ ok: false; reason: string; message: string; cause: AiChatLocalCause }> => ({
      ok: false,
      reason: 'accounts_exhausted',
      message: 'аккаунты на сегодня кончились (accounts_exhausted)',
      cause: 'accounts_exhausted',
    }),
  ),
  getLocalLinkStatus: vi.fn(() => ({ state: 'no_accounts', cause: 'accounts_exhausted', configured: true })),
}));
vi.mock('./settingsStore.js', () => ({
  SettingsKey: { ClientId: 'clientId' },
  settingsGetString: vi.fn(async () => 'PC20-test'),
}));

import { logMessage } from './logService.js';
import { answerQuestionLocally } from './localMiniMax/localMiniMaxEngine.js';
import { runLocalAnswer } from './localMiniMaxService.js';
import type { IpcContext } from '../ipc/ipcContext.js';

const logMessageMock = vi.mocked(logMessage);
const engineMock = vi.mocked(answerQuestionLocally);

function ctx(): IpcContext {
  return {
    sysDb: {} as never,
    mgr: { getApiBaseUrl: () => 'https://api.test' } as never,
  } as unknown as IpcContext;
}

async function run(): Promise<void> {
  await runLocalAnswer({
    db: {} as never,
    id: 'q-1',
    questionText: 'вопрос',
    runSync: () => undefined,
    ctx: ctx(),
  });
  // Отчёт уходит «в огонь» (fire-and-forget): ждём, пока он долетит до строки журнала.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('отказ локального MiniMax уходит на сервер как критичное событие', () => {
  beforeEach(() => {
    logMessageMock.mockClear();
    engineMock.mockClear();
  });

  it('пул не дал аккаунт — строка с флагом critical и стабильным кодом', async () => {
    await run();

    expect(logMessageMock).toHaveBeenCalledTimes(1);
    const call = logMessageMock.mock.calls[0];
    expect(call?.[2]).toBe('error');
    expect(call?.[3]).toContain('local-minimax pool unavailable');
    expect(call?.[4]).toMatchObject({
      critical: true,
      code: 'client.minimax.pool_unavailable',
      // Машина в подписи события: без неё записи разных машин слипаются в одну.
      clientId: 'PC20-test',
    });
  });

  it('поставщик не отвечает — своя строка и свой код, а не «пул пуст»', async () => {
    // Три беды — три кода: пул пуст (ёмкость), кончился баланс (свойства
    // аккаунта) и не отвечает поставщик (сеть/IP вендора). Задачи у них разные.
    engineMock.mockResolvedValueOnce({
      ok: false,
      reason: 'vendor_unavailable',
      message: 'HTTP 429: Too Many Requests',
      cause: 'vendor_unavailable',
    });
    await run();

    expect(logMessageMock).toHaveBeenCalledTimes(1);
    const call = logMessageMock.mock.calls[0];
    expect(call?.[3]).toContain('local-minimax vendor unavailable');
    expect(call?.[4]).toMatchObject({ critical: true, code: 'client.minimax.vendor_unavailable' });
  });

  it('кончился баланс на аккаунте — своя строка и свой код', async () => {
    engineMock.mockResolvedValueOnce({
      ok: false,
      reason: 'quota_exhausted',
      message: 'insufficient balance (1008)',
      cause: 'quota_exhausted',
    });
    await run();

    expect(logMessageMock).toHaveBeenCalledTimes(1);
    const call = logMessageMock.mock.calls[0];
    expect(call?.[3]).toContain('local-minimax quota exhausted');
    expect(call?.[4]).toMatchObject({ critical: true, code: 'client.minimax.quota_exhausted' });
  });

  it('не настроенный модуль — не беда: в корзину не пишем', async () => {
    engineMock.mockResolvedValueOnce({
      ok: false,
      reason: 'not_configured',
      message: 'нет токена комнаты',
      cause: 'not_configured',
    });
    await run();

    expect(logMessageMock).not.toHaveBeenCalled();
  });
});
