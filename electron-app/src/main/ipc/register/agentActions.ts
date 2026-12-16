// Каналы действий агента для окна программы.
//
// Действие агента живёт в main, а окно «Добавить двигатели списком» — в renderer.
// Пачка номеров лежит в main (см. `agentTools/preparedAdd.ts`), и окно забирает её
// при открытии: `take` — забрать и забыть, `peek` — посмотреть, не забирая.
//
// Права на этом канале нет: забрать пачку может оператор своей машины, а сама пачка
// прошла гейт инструмента (право + раздел) ДО того, как её положили.

import { ipcMain } from 'electron';

import type { IpcContext } from '../ipcContext.js';
import { peekPreparedAdd, takePreparedAdd } from '../../services/localMiniMax/agentTools/preparedAdd.js';
import { answerOperatorConfirmation, pendingConfirmations } from '../../services/localMiniMax/confirmation.js';

export function registerAgentActionsIpc(_ctx: IpcContext) {
  /** Пачка подготовленных номеров (пусто — ждать нечего). */
  ipcMain.handle(
    'agentActions:preparedAdd',
    async (_e, args?: { programId?: string | null; take?: boolean }) => {
      const programId = args?.programId ?? null;
      const batch = args?.take ? takePreparedAdd(programId) : peekPreparedAdd(programId);
      return { ok: true as const, batch };
    },
  );

  /**
   * Ответ оператора на запрос подтверждения.
   *
   * Окно спрашивает — программа ждёт. Ответ «да» возвращает действие модели к жизни,
   * «нет» — отменяет действие (модель получит отказ, а не «сделано»).
   */
  ipcMain.handle('agentActions:confirmAnswer', async (_e, args: { id?: string; approved?: boolean }) => {
    const id = String(args?.id ?? '').trim();
    if (!id) return { ok: false as const, error: 'не указан запрос' };
    const accepted = answerOperatorConfirmation({ id, approved: args?.approved === true });
    return accepted
      ? { ok: true as const }
      : { ok: false as const, error: 'запрос уже не ждёт ответа (окно перезагрузилось или время вышло)' };
  });

  /** Запросы, на которые оператор ещё не ответил (окно после перезагрузки покажет их снова). */
  ipcMain.handle('agentActions:pendingConfirmation', async () => {
    return { ok: true as const, requests: pendingConfirmations() };
  });
}
