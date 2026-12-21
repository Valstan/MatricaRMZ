import React, { useEffect, useState } from 'react';

import { Button } from './Button.js';

/**
 * СКЛАДСКОЕ ДЕЙСТВИЕ С ИЗДЕЛИЕМ — приход или перемещение (нитка «карточка продукции`,
 * шаг Э6.1b).
 *
 * Одно окно на два движения: приход на склад (приёмка изделия на завод) и перемещение
 * между цехами. Копии окон не заводим — различаются только тип документа и поля строки.
 *
 * Что здесь принципиально:
 *  · **Позицию оператор не выбирает.** Позиция изделия — зеркало карточки экземпляра
 *    (`directory_kind='product'`, `directory_ref_id` = id карточки), и в пикерах её нет:
 *    выбирать чужое зеркало нельзя. Клиент отдаёт карточку, сервер находит позицию сам
 *    (контракт шага Э6.1b, PR #2524).
 *  · **Количество — ровно 1.** Позиция отражает ОДИН экземпляр, а не тип изделия:
 *    свободное поле количества позволило бы вписать в остаток чужой карточки.
 *  · **Склады выбирает оператор и они видны.** Молчаливый `default` — это «склад по
 *    умолчанию» без указания, где лежит изделие; для изделия локация — часть смысла
 *    («приёмка на завод», «цех → цех»).
 *  · **Результат честный.** `queued: true` — это «команда в очереди», а не «создано»;
 *    остаток изделия меняется только ПОСЛЕ проведения документа, и окно так и говорит.
 */

export type ProductStockDocumentMode = 'receipt' | 'transfer';

const MODE_TITLES: Record<ProductStockDocumentMode, string> = {
  receipt: 'Приход изделия на склад',
  transfer: 'Перемещение изделия',
};

const MODE_HINTS: Record<ProductStockDocumentMode, string> = {
  receipt: 'Изделие ложится на склад своей складской позицией — одной позицией на один экземпляр.',
  transfer: 'Изделие переезжает между цехами: та же позиция, другое место.',
};

export function ProductStockDocumentDialog(props: {
  /** id карточки изделия. */
  cardId: string;
  /** Наименование изделия — для глаза оператора. */
  productLabel?: string;
  /** Приход на склад или перемещение между цехами. */
  mode: ProductStockDocumentMode;
  /** Право `erp.documents.edit` — без него кнопки нет, а сервер всё равно отобьёт. */
  canEdit: boolean;
  onClose: () => void;
  /** Документ создан (или поставлен в очередь) — уведомление для родителя. */
  onCreated?: (docId: string, docNo: string, queued: boolean) => void;
  /** Открыть документ (карточку складского документа). Без него кнопки открытия нет. */
  onOpenDocument?: (docId: string) => void;
}) {
  const [warehouses, setWarehouses] = useState<Array<{ id: string; label: string }>>([]);
  const [fromWarehouseId, setFromWarehouseId] = useState('');
  const [toWarehouseId, setToWarehouseId] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ docId: string; docNo: string; queued: boolean } | null>(null);

  const isTransfer = props.mode === 'transfer';

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setLoadError('');
      try {
        const res = await window.matrica.warehouse.lookupsGet();
        const list = res?.ok && res.lookups ? res.lookups.warehouses : [];
        if (cancelled) return;
        setWarehouses(
          list
            .map((w: { id?: string | null; label?: string | null }) => ({
              id: String(w.id ?? ''),
              label: String(w.label ?? ''),
            }))
            .filter((w: { id: string }) => Boolean(w.id)),
        );
      } catch (e) {
        if (!cancelled) setLoadError(String(e instanceof Error ? e.message : e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function createDocument() {
    if (!props.canEdit) {
      setError('Нет права вести складские документы.');
      return;
    }
    if (!fromWarehouseId) {
      setError(
        isTransfer
          ? 'Выберите склад, откуда переезжает изделие.'
          : 'Выберите склад — изделие должно лечь на конкретный склад.',
      );
      return;
    }
    if (isTransfer && !toWarehouseId) {
      setError('Выберите склад, куда переезжает изделие.');
      return;
    }
    if (isTransfer && fromWarehouseId === toWarehouseId) {
      setError('Склады откуда и куда совпадают — перемещение нечего делать.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const now = Date.now();
      const docNo = `WH-${String(now).slice(-8)}`;
      const created = await window.matrica.warehouse.documentCreate({
        docType: isTransfer ? 'stock_transfer' : 'stock_receipt',
        docNo,
        docDate: now,
        header: { warehouseId: fromWarehouseId },
        // Позицию выбирать нельзя — только карточка: сервер найдёт зеркало сам.
        lines: [
          isTransfer
            ? {
                qty: 1,
                productCardId: props.cardId,
                fromWarehouseId,
                toWarehouseId,
              }
            : { qty: 1, productCardId: props.cardId, warehouseId: fromWarehouseId },
        ],
      });
      if (!created?.ok) {
        setError(String(created && !created.ok ? created.error : 'Не удалось создать документ'));
        return;
      }
      setResult({ docId: String(created.id), docNo, queued: created.queued === true });
      props.onCreated?.(String(created.id), docNo, created.queued === true);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  const warehouseSelect = (
    label: string,
    value: string,
    onChange: (next: string) => void,
    marker: string,
    placeholder: string,
  ) => (
    <label style={{ display: 'grid', gap: 4 }}>
      <span style={{ fontSize: 13 }}>{label}</span>
      <select
        value={value}
        disabled={busy || loading || Boolean(result)}
        data-product-stock-document-warehouse={marker}
        onChange={(e) => onChange(e.target.value)}
        style={{ padding: 6, borderRadius: 6, border: '1px solid #d1d5db', background: 'transparent', color: 'inherit' }}
      >
        <option value="">{loading ? 'Читаю склады…' : placeholder}</option>
        {warehouses.map((w) => (
          <option key={w.id} value={w.id}>
            {w.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div
      role="dialog"
      aria-label={MODE_TITLES[props.mode]}
      data-product-stock-document
      data-product-stock-document-mode={props.mode}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.4)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
      onClick={() => {
        if (!busy) props.onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'var(--panel-bg, #fff)',
          color: 'var(--text, #111)',
          borderRadius: 12,
          padding: 18,
          minWidth: 460,
          maxWidth: 640,
          display: 'grid',
          gap: 12,
          boxShadow: '0 12px 40px rgba(0,0,0,0.25)',
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 16 }}>{MODE_TITLES[props.mode]}</div>
        <div style={{ fontSize: 13, color: 'var(--muted)' }}>
          {MODE_HINTS[props.mode]} {props.productLabel ? <>Изделие: <b>{props.productLabel}</b>.</> : null}
        </div>

        {loadError ? (
          <div style={{ fontSize: 12, color: 'var(--danger, #b91c1c)' }} data-product-stock-document-load-error>
            {loadError}
          </div>
        ) : null}

        {warehouseSelect(
          isTransfer ? 'Откуда' : 'Склад',
          fromWarehouseId,
          setFromWarehouseId,
          isTransfer ? 'from' : 'to',
          isTransfer ? '— выберите склад откуда —' : '— выберите склад —',
        )}
        {isTransfer
          ? warehouseSelect('Куда', toWarehouseId, setToWarehouseId, 'to', '— выберите склад куда —')
          : null}

        {error ? (
          <div style={{ fontSize: 12, color: 'var(--danger, #b91c1c)' }} data-product-stock-document-error>
            {error}
          </div>
        ) : null}

        {result ? (
          <div style={{ display: 'grid', gap: 6 }} data-product-stock-document-result>
            <div style={{ fontSize: 13, color: 'var(--success, #15803d)' }}>
              {result.queued
                ? `Документ №${result.docNo} поставлен в очередь — серверу он уедет при связи.`
                : `Документ №${result.docNo} создан (черновик).`}
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
              Остаток изделия изменится только после проведения документа.
            </div>
          </div>
        ) : null}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <Button variant="ghost" disabled={busy} onClick={() => props.onClose()}>
            Закрыть
          </Button>
          {result ? (
            props.onOpenDocument ? (
              <Button
                variant="outline"
                onClick={() => props.onOpenDocument?.(result.docId)}
                data-product-stock-document-open
              >
                Открыть документ
              </Button>
            ) : null
          ) : (
            <Button
              disabled={busy || loading || !props.canEdit}
              onClick={() => void createDocument()}
              data-product-stock-document-create
            >
              {busy ? 'Создаю…' : isTransfer ? 'Создать перемещение' : 'Создать приход'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
