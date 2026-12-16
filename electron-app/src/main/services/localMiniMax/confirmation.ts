// ПЕРЕСПРОС ОПЕРАТОРА — действие ждёт ответа человека.
//
// ЗАЧЕМ. Владелец (09.12.2026): «переспрашивать его, что делать дальше: сохранить,
// вывести, скопировать, проанализировать». Значит, перед ответственным действием
// нейросеть СПРАШИВАЕТ и ЖДЁТ — а не делает молча.
//
// КАК ЭТО РАБОТАЕТ. Действие агента приходит по именованному каналу (см. `actionBridge.ts`)
// и его сокет держится, пока приложение не ответит. Значит, если здесь просто подождать
// ответа оператора — вызов MCP-инструмента останется незавершённым, и МОДЕЛЬ БУДЕТ БЛОКИРОВАНА
// ровно так, как описал владелец. Никакого второго процесса, никакого «шага назад».
//
// ТАЙМАУТ — ОТКАЗ. Молчаливый оператор не должен оставлять действие висеть: по истечении
// времени действие считается НЕ ОДОБРЕННЫМ (fail-closed). Отказ уходит модели тем же
// текстом, что и отказ оператора: «отказ не проглатывается» (решение совета 27.11.2026).
//
// ГДЕ ЖИВЁТ. В main: окно о подтверждении — renderer, но решение принимает ОКНО, а гейт
// действий — main. Правило «кто спрашивает» живёт здесь, а не в IPC-регистре.

import { BrowserWindow } from 'electron';

import type { AgentConfirmationPayload } from '@matricarmz/shared';

/** Событие окну: «оператор, подтверди действие». */
export const CONFIRMATION_EVENT = 'agentActions:confirmation';

/** Сколько ждём ответа оператора. */
export const CONFIRMATION_TIMEOUT_MS = 5 * 60_000;

/** Запрос подтверждения, который видит оператор. */
export type AgentConfirmationRequest = AgentConfirmationPayload;

/** Ответ оператора на запрос подтверждения. */
export type AgentConfirmationAnswer = {
  id: string;
  /** true — выполнять, false — отменить. */
  approved: boolean;
};

type PendingConfirmation = {
  request: AgentConfirmationRequest;
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
};

const pending = new Map<string, PendingConfirmation>();

/** Счётчик запросов: идентификатор должен быть уникален в пределах сессии. */
let counter = 0;

/** Текст отказа, когда оператор не ответил или отказал. */
export const AGENT_CONFIRMATION_DECLINED = 'оператор не подтвердил действие';
export const AGENT_CONFIRMATION_TIMEOUT = 'оператор не ответил на запрос подтверждения';

/**
 * Спросить оператора и дождаться ответа.
 *
 * false — оператор отказал или не ответил вовремя (действие НЕ выполнять).
 */
export function requestOperatorConfirmation(
  request: Omit<AgentConfirmationRequest, 'id'>,
): Promise<boolean> {
  counter += 1;
  const id = `confirm_${Date.now()}_${counter}`;
  const full: AgentConfirmationRequest = { ...request, id };
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      // Оператор молчит — действие НЕ выполняется (fail-closed).
      pending.delete(id);
      resolve(false);
    }, CONFIRMATION_TIMEOUT_MS);
    pending.set(id, { request: full, resolve, timer });
    broadcast(full);
  });
}

/** Показать запрос всем окнам: оператор работает в том окне, где он сейчас. */
function broadcast(request: AgentConfirmationRequest): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      win.webContents.send(CONFIRMATION_EVENT, request);
    }
  } catch {
    // Окно закрылось — запрос дождётся следующего открытия (см. `pendingConfirmations`).
  }
}

/**
 * Ответ оператора.
 *
 * true — запрос найден и ответ принят. false — такого запроса нет (уже ответили,
 * истёк таймаут или окно перезагрузилось).
 */
export function answerOperatorConfirmation(answer: AgentConfirmationAnswer): boolean {
  const id = String(answer?.id ?? '').trim();
  if (!id) return false;
  const entry = pending.get(id);
  if (!entry) return false;
  pending.delete(id);
  clearTimeout(entry.timer);
  entry.resolve(answer.approved === true);
  return true;
}

/** Запросы, на которые оператор ещё не ответил — окно после перезагрузки их покажет снова. */
export function pendingConfirmations(): AgentConfirmationRequest[] {
  return [...pending.values()].map((entry) => entry.request);
}

/** Сбросить ожидания (конец сессии приложения). */
export function clearPendingConfirmations(): void {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.resolve(false);
  }
  pending.clear();
}
