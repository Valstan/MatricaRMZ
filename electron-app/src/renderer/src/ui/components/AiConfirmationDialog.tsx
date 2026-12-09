// ОКНО ПОДТВЕРЖДЕНИЯ ДЕЙСТВИЯ НЕЙРОСЕТИ — оператор решает, выполнять или отменить.
//
// ЗАЧЕМ. Владелец (09.12.2026): «нажимая кнопки вместо пользователя, но переспрашивать
// его, что делать дальше: сохранить, вывести, скопировать, проанализировать». Пока
// оператор не ответил — действие НЕ выполняется: программа держит вызов инструмента и
// ждёт.
//
// ПОЧЕМУ ПОВЕРХ ВСЕГО. Оператор может быть в другом разделе, когда нейросеть дошла до
// шага с подтверждением. Диалог поверх окна — единственный способ не пропустить вопрос.
//
// ОТВЕТ — ОДНО РЕШЕНИЕ. «Выполнить» возвращает действие модели к жизни, «Отменить» —
// действие не выполняется, и модель получает отказ (а не «сделано»).

import React, { useCallback, useEffect, useState } from 'react';

import type { AgentConfirmationPayload } from '@matricarmz/shared';

import { Button } from './Button.js';
import { IvanychFigure } from './IvanychFigure.js';

export function AiConfirmationDialog() {
  const [request, setRequest] = useState<AgentConfirmationPayload | null>(null);
  const [busy, setBusy] = useState(false);

  // Новый запрос — показать. Запросов может быть несколько: показываем по одному.
  useEffect(() => {
    const off = window.matrica.agentActions.onConfirmation((payload: AgentConfirmationPayload) => {
      setRequest(payload ?? null);
    });
    return off;
  }, []);

  // Окно перезагрузилось, а действие ещё ждёт ответа — покажем его снова.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await window.matrica.agentActions.pendingConfirmation();
        if (!alive || !res?.ok) return;
        const list = Array.isArray(res.requests) ? res.requests : [];
        if (list.length > 0) setRequest(list[0] as AgentConfirmationPayload);
      } catch {
        // best-effort: без этого окно просто не покажет прошлый запрос.
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const answer = useCallback(async (approved: boolean) => {
    if (!request) return;
    setBusy(true);
    try {
      await window.matrica.agentActions.answerConfirmation({ id: request.id, approved });
    } catch {
      // Ответ не дошёл — действие отменяется по таймауту (fail-closed).
    } finally {
      setBusy(false);
      setRequest(null);
    }
  }, [request]);

  if (!request) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-ai-confirmation="open"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.45)',
        padding: 16,
      }}
    >
      <div
        style={{
          width: 'min(560px, 100%)',
          maxHeight: '85vh',
          overflow: 'auto',
          background: 'var(--ui-surface, #fff)',
          color: 'var(--ui-text, #111)',
          border: '1px solid var(--ui-border, #ccc)',
          borderRadius: 'var(--ui-radius-md, 10px)',
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.35)',
          padding: 16,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <IvanychFigure size={30} />
          <strong style={{ fontSize: 15 }}>ИИваныч просит подтвердить действие</strong>
        </div>

        <div style={{ fontSize: 14, marginBottom: 6 }}>{request.titleRu}</div>
        {request.bodyRu ? (
          <div style={{ fontSize: 13, opacity: 0.85, marginBottom: 8, whiteSpace: 'pre-wrap' }}>
            {request.bodyRu}
          </div>
        ) : null}

        {request.detailsRu ? (
          <pre
            data-ai-confirmation-details="true"
            style={{
              margin: '0 0 12px',
              padding: 8,
              maxHeight: 180,
              overflow: 'auto',
              background: 'var(--ui-surface-alt, rgba(0,0,0,0.04))',
              border: '1px solid var(--ui-border, #ddd)',
              borderRadius: 'var(--ui-radius-sm, 6px)',
              fontSize: 12,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {request.detailsRu}
          </pre>
        ) : null}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Button
            variant="outline"
            data-ai-confirmation="decline"
            disabled={busy}
            onClick={() => void answer(false)}
          >
            Отменить
          </Button>
          <Button
            variant="primary"
            tone="info"
            data-ai-confirmation="approve"
            disabled={busy}
            onClick={() => void answer(true)}
          >
            Выполнить
          </Button>
        </div>
      </div>
    </div>
  );
}
