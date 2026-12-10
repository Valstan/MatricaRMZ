import React, { useCallback, useEffect, useMemo, useState } from 'react';

import {
  DEFAULT_PRODUCT_STAGE_TEMPLATES,
  PRODUCT_ITEM_HOLDING_LABELS,
  moscowDateText,
  productItemHasContract,
  type ProductItemCard,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';

/**
 * Карточка изделия (продукции) — заказ владельца 09.12.2026.
 *
 * ЧТО ЗДЕСЬ ВАЖНО (правило владельца, а не оформление):
 *
 *  1. **Принадлежность «На ремфонде / По заказу» — НЕ ФЛАГ.** Её нельзя ни
 *     поставить, ни снять: она ВЫВОДИТСЯ из договора (есть договор → «По
 *     заказу», нет → «На ремфонде», домен `productItemHolding`). Хранимый флаг
 *     разошёлся бы с договором при первом же переносе изделия из фонда в заказ.
 *     Поэтому в карточке она показана как вывод, а не как поле ввода.
 *
 *  2. **Этапы — свой список**, по кодам изделия (`product_*`). Общий код этапа
 *     двигателя означал бы, что изделие попадёт в отчёты по двигателям: в
 *     журнале `operations` нет колонки «тип карточки», вид определяется кодом
 *     операции.
 */

const DATE_FMT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Moscow',
});

/**
 * Дата этапа разбирается по полдню (`T12:00:00`) — как у этапов двигателя:
 * смена идёт целым днём, а полночная метка уводила бы её на предыдущие сутки.
 */
function fromInputDate(value: string): number | null {
  const ms = value ? Date.parse(`${value}T12:00:00`) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
}

function toInputDate(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow' }).format(d);
}

function fmtDay(ms: number | null | undefined): string {
  return ms && Number.isFinite(ms) ? DATE_FMT.format(new Date(ms)) : '—';
}

function Field(props: { label: string; value: React.ReactNode }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span style={{ fontSize: 12, color: '#64748b' }}>{props.label}</span>
      <span style={{ fontSize: 14 }}>{props.value}</span>
    </div>
  );
}

export function ProductItemDetailsPage(props: {
  productId: string;
  canEdit?: boolean;
  onClose?: () => void;
}): React.JSX.Element {
  const [card, setCard] = useState<ProductItemCard | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  // Форма отметки этапа.
  const [stageCode, setStageCode] = useState<string>(DEFAULT_PRODUCT_STAGE_TEMPLATES[0]?.code ?? 'product_arrival');
  const [stageDate, setStageDate] = useState<string>(() => toInputDate(Date.now()));

  const load = useCallback(async () => {
    try {
      const res = await window.matrica.products.get(props.productId);
      if (!res.ok) {
        setStatus(`Ошибка: ${String(res.error ?? 'unknown')}`);
        return;
      }
      if (!res.card) {
        setCard(null);
        setStatus('Изделие не найдено в локальной реплике.');
        return;
      }
      setCard(res.card);
      setStatus('');
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }, [props.productId]);

  useEffect(() => {
    void load();
  }, [load]);

  const markStage = useCallback(async () => {
    if (!card) return;
    const at = fromInputDate(stageDate);
    if (!at) {
      setStatus('Укажите дату этапа.');
      return;
    }
    setBusy(true);
    try {
      const res = await window.matrica.products.markStage({ id: card.id, code: stageCode, at });
      if (!res.ok) {
        setStatus(`Ошибка: ${String(res.error ?? 'unknown')}`);
        return;
      }
      setCard(res.card);
      setStatus('Этап отмечен. Запись уйдёт на сервер при синхронизации.');
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  }, [card, stageCode, stageDate]);

  const stages = useMemo(() => card?.stages ?? [], [card]);

  if (!card) {
    return (
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontWeight: 600 }}>Карточка изделия</div>
        <div style={{ color: '#64748b', fontSize: 13 }}>
          {status || 'Загрузка карточки...'}
        </div>
        {props.onClose && (
          <div>
            <Button variant="ghost" onClick={props.onClose}>
              Назад к списку
            </Button>
          </div>
        )}
      </div>
    );
  }

  const hasContract = productItemHasContract({ contractId: card.contractId });

  return (
    <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16, height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <h2 style={{ margin: '0 0 4px' }}>{card.productName || 'Изделие'}</h2>
          <div style={{ fontSize: 13, color: '#64748b' }}>
            {card.productNumber ? `№ ${card.productNumber}` : 'Без номера'} · {card.productKindLabel || 'Вид не задан'}
          </div>
        </div>
        {props.onClose && (
          <Button variant="ghost" onClick={props.onClose}>
            Назад к списку
          </Button>
        )}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
          gap: '12px 20px',
          border: '1px solid #e2e8f0',
          borderRadius: 8,
          padding: 12,
        }}
      >
        <Field label="Наименование" value={card.productName || '—'} />
        <Field label="Номер" value={card.productNumber || '—'} />
        <Field label="Вид" value={card.productKindLabel || '—'} />
        <Field
          label="Принадлежность"
          value={
            <span
              style={{
                display: 'inline-block',
                padding: '1px 8px',
                borderRadius: 12,
                fontSize: 12,
                border: `1px solid ${hasContract ? '#a7f3d0' : '#fde68a'}`,
                background: hasContract ? '#ecfdf5' : '#fffbeb',
                color: hasContract ? '#047857' : '#92400e',
              }}
            >
              {hasContract ? PRODUCT_ITEM_HOLDING_LABELS.contract : PRODUCT_ITEM_HOLDING_LABELS.repair_fund}
            </span>
          }
        />
        <Field label="Договор" value={card.contractId ? (card.contractSectionNumber ? `Раздел ${card.contractSectionNumber}` : 'Задан') : '—'} />
        <Field label="Заказчик" value={card.customerId ? 'Задан' : '—'} />
        <Field label="Цех" value={card.workshopId ? 'Задан' : '—'} />
        <Field label="Дата приёмки" value={moscowDateText(card.arrivalDate ?? 0) || '—'} />
        <Field label="Дата отгрузки" value={moscowDateText(card.shippingDate ?? 0) || '—'} />
        <Field label="Текущий этап" value={card.currentStageName || '—'} />
        <Field label="Дата этапа" value={fmtDay(card.currentStageAt)} />
        <Field label="Примечание" value={card.productNote || '—'} />
      </div>

      <div style={{ fontSize: 12, color: '#64748b' }}>
        Принадлежность не редактируется: она выводится из договора —{' '}
        {hasContract
          ? 'договор задан, значит изделие числится по заказу.'
          : 'договор не задан, значит изделие числится на ремфонде.'}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, flex: '1 1 auto' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Этапы</h3>
          <span style={{ fontSize: 12, color: '#94a3b8' }}>({stages.length})</span>
          {props.canEdit && (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12, color: '#64748b' }}>
                Этап
                <select
                  value={stageCode}
                  onChange={(e) => setStageCode(e.target.value)}
                  style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1' }}
                >
                  {DEFAULT_PRODUCT_STAGE_TEMPLATES.map((t) => (
                    <option key={t.code} value={t.code}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12, color: '#64748b' }}>
                Дата
                <Input type="date" value={stageDate} onChange={(e) => setStageDate(e.target.value)} />
              </label>
              <Button disabled={busy} onClick={() => void markStage()}>
                Отметить этап
              </Button>
            </>
          )}
          {status && (
            <span style={{ fontSize: 13, color: status.startsWith('Ошибка') ? '#dc2626' : '#64748b' }}>{status}</span>
          )}
        </div>

        <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
            <thead style={{ position: 'sticky', top: 0, background: '#f8fafc', zIndex: 1 }}>
              <tr style={{ textAlign: 'left', borderBottom: '2px solid #e2e8f0' }}>
                <th style={{ padding: '8px 10px' }}>Дата</th>
                <th style={{ padding: '8px 10px' }}>Этап</th>
                <th style={{ padding: '8px 10px' }}>Код</th>
                <th style={{ padding: '8px 10px' }}>Кто отметил</th>
              </tr>
            </thead>
            <tbody>
              {stages.map((stage, index) => (
                <tr
                  key={`${stage.code}-${stage.at}-${index}`}
                  style={{
                    borderBottom: '1px solid #f1f5f9',
                    fontWeight: stage.code === card.currentStageCode && stage.at === card.currentStageAt ? 700 : 400,
                  }}
                >
                  <td style={{ padding: '8px 10px' }}>{fmtDay(stage.at)}</td>
                  <td style={{ padding: '8px 10px' }}>
                    {stage.name}
                    {stage.code === card.currentStageCode && stage.at === card.currentStageAt ? ' — текущий' : ''}
                  </td>
                  <td style={{ padding: '8px 10px', color: '#64748b' }}>{stage.code}</td>
                  <td style={{ padding: '8px 10px' }}>{stage.by || '—'}</td>
                </tr>
              ))}
              {stages.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ padding: '16px 10px', color: '#94a3b8', textAlign: 'center' }}>
                    Этапов ещё нет. Первый этап отмечает мастер цеха.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
