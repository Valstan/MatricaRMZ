import React, { useEffect, useMemo, useState } from 'react';

import {
  PRODUCT_SIGNATURE_DEFAULTS,
  type PrintSignatureSlot,
  type WorkOrderSignatureEmployee,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { PrintSignatureBlockEditor } from './PrintSignatureBlockEditor.js';
import { loadProductSignatureSlots, saveProductSignatureSlots } from '../services/productSignatureStore.js';

/**
 * Окно «Подписи» печатной карточки изделия (Э7.3).
 *
 * Кто подписывает — решение владельца (21.12.2026): слот на форме нужен, и кто именно —
 * выбирает оператор. Состав правится ЗДЕСЬ, а не в окне печати: на бумаге должно быть
 * то, что оператор выбрал (правило владельца 07.12.2026 — гард `PrintSignatureBlockEditor.guard.test.ts`).
 *
 * Роли по умолчанию — «Изделие сдал» и «Изделие принял» (заводской путь изделия); пока
 * оператор не задал своих, печатаются они.
 */
export function ProductSignatureDialog(props: {
  onClose: () => void;
  /** Состав после сохранения — карточка печатает именно его. */
  onSaved: (slots: readonly PrintSignatureSlot[]) => void;
}) {
  const [slots, setSlots] = useState<PrintSignatureSlot[]>([...PRODUCT_SIGNATURE_DEFAULTS]);
  const [employees, setEmployees] = useState<WorkOrderSignatureEmployee[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const loaded = await loadProductSignatureSlots();
      // `null` — прочитать не удалось (нет прав или сервер): показываем роли по умолчанию.
      if (alive) setSlots(loaded ?? [...PRODUCT_SIGNATURE_DEFAULTS]);
      const list = await window.matrica.employees.list().catch(() => [] as unknown[]);
      if (!alive) return;
      setEmployees((list ?? []) as WorkOrderSignatureEmployee[]);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const suggestions = useMemo(() => PRODUCT_SIGNATURE_DEFAULTS.map((slot) => slot.caption), []);

  const save = async () => {
    setBusy(true);
    setError('');
    const result = await saveProductSignatureSlots(slots);
    setBusy(false);
    if (!result.ok) {
      setError(result.error ?? 'не удалось сохранить подписи');
      return;
    }
    props.onSaved(slots);
    props.onClose();
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 5200,
        background: 'rgba(15,23,42,0.45)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: '9vh',
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div
        data-product-signatures=""
        style={{
          width: 'min(640px, 92vw)',
          maxHeight: '78vh',
          overflow: 'auto',
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: 12,
          boxShadow: '0 24px 60px rgba(15,23,42,0.35)',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 16 }}>Подписи печатной карточки изделия</div>
        <div style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.5 }}>
          Должность печатается над строкой подписи, ФИО — если подписант выбран из базы. Пустые строки
          подписывают от руки. Роли по умолчанию — «Изделие сдал» и «Изделие принял».
        </div>
        <PrintSignatureBlockEditor
          slots={slots}
          employees={employees}
          suggestions={suggestions}
          onChange={(next) => setSlots([...next])}
          title="Подписанты"
        />
        {error ? (
          <div style={{ fontSize: 13, color: 'var(--danger, #b91c1c)', background: 'rgba(185,28,28,0.08)', padding: '8px 10px', borderRadius: 8 }}>
            {error}
          </div>
        ) : null}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Button variant="ghost" onClick={props.onClose}>
            Закрыть
          </Button>
          <Button onClick={() => void save()} disabled={busy}>
            Сохранить
          </Button>
        </div>
      </div>
    </div>
  );
}
