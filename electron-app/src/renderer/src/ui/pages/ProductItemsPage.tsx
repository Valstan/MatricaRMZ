import React, { useCallback, useEffect, useMemo, useState } from 'react';

import {
  PRODUCT_ITEM_HOLDING_LABELS,
  PRODUCT_ITEM_KIND_LABELS,
  PRODUCT_ITEM_KINDS,
  ProductItemHolding,
  ProductItemKind,
  ProductItemListRow,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';

/**
 * Раздел «Изделия» (продукция) — список изделий завода.
 *
 * Заказ владельца 09.12.2026: «Сейчас мы этот же редуктор, например, заводим
 * как двигатель. Это нехорошо нам, потому что это не двигатель». Значит изделию
 * нужен СВОЙ список: редуктор, каркас и прочая продукция ведутся по своим
 * этапам и не смешиваются с двигателями.
 *
 * РАЗДЕЛЕНИЕ — ПО ТИПУ КАРТОЧКИ, а не фильтром: список изделий читает таблицу
 * `erp_product_cards`, список двигателей — карточки типа `engine`. Пересечения
 * нет по построению, поэтому сюда не может «затечь» двигатель.
 *
 * ПРИНАДЛЕЖНОСТЬ («На ремфонде» / «По заказу») — ВЫВОД из договора (домен
 * `productItemHolding`), а не редактируемый флаг: есть договор → «По заказу»,
 * нет договора → «На ремфонде».
 */

type HoldingFilter = 'all' | ProductItemHolding;
type KindFilter = 'all' | ProductItemKind;

const HOLDING_FILTERS: Array<{ id: HoldingFilter; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'repair_fund', label: PRODUCT_ITEM_HOLDING_LABELS.repair_fund },
  { id: 'contract', label: PRODUCT_ITEM_HOLDING_LABELS.contract },
];

const KIND_FILTERS: Array<{ id: KindFilter; label: string }> = [
  { id: 'all', label: 'Все' },
  ...PRODUCT_ITEM_KINDS.map((kind) => ({ id: kind as KindFilter, label: PRODUCT_ITEM_KIND_LABELS[kind] })),
];

const DATE_FMT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'Europe/Moscow',
});

function fmtDay(ms: number | null | undefined): string {
  return ms && Number.isFinite(ms) ? DATE_FMT.format(new Date(ms)) : '—';
}

function matches(row: ProductItemListRow, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [row.productName, row.productNumber, row.label].join(' ').toLowerCase().includes(needle);
}

export function ProductItemsPage(props: { onOpen?: (productId: string) => void }): React.JSX.Element {
  const [rows, setRows] = useState<ProductItemListRow[]>([]);
  const [holding, setHolding] = useState<HoldingFilter>('all');
  const [kind, setKind] = useState<KindFilter>('all');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  // Подписи справочников: без них в списке были бы uuid вместо названий.
  const [workshopNames, setWorkshopNames] = useState<Map<string, string>>(new Map());
  const [contractLabels, setContractLabels] = useState<Map<string, string>>(new Map());
  const [counterpartyNames, setCounterpartyNames] = useState<Map<string, string>>(new Map());

  const load = useCallback(async () => {
    try {
      setStatus('Загрузка…');
      const res = await window.matrica.products.list();
      if (!res.ok) {
        setStatus(`Ошибка: ${String(res.error ?? 'unknown')}`);
        return;
      }
      setRows(Array.isArray(res.rows) ? res.rows : []);
      setStatus('');
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Справочники — отдельно и мягко: их отсутствие не должно ронять список.
  useEffect(() => {
    void (async () => {
      try {
        const res = await window.matrica.workshops.list({ activeOnly: true });
        if (res.ok) setWorkshopNames(new Map(res.rows.map((w) => [String(w.id), String(w.name ?? '')])));
      } catch {
        /* ignore */
      }
      try {
        const res = await window.matrica.contracts.contract.list();
        if (res.ok) {
          setContractLabels(
            new Map(
              res.rows.map((c) => {
                const label = String(c.goz_name ?? '').trim() || String(c.number ?? '').trim();
                return [String(c.id), label || 'Договор без номера'];
              }),
            ),
          );
        }
      } catch {
        /* ignore */
      }
      try {
        const res = await window.matrica.contracts.counterparty.list();
        if (res.ok) {
          setCounterpartyNames(new Map(res.rows.map((c) => [String(c.id), String(c.name ?? '')])));
        }
      } catch {
        /* ignore */
      }
    })();
  }, []);

  const visible = useMemo(
    () =>
      rows.filter((row) => {
        if (holding !== 'all' && row.holding !== holding) return false;
        if (kind !== 'all' && row.productKind !== kind) return false;
        return matches(row, query);
      }),
    [rows, holding, kind, query],
  );

  const counts = useMemo(
    () => ({
      repairFund: rows.filter((r) => r.holding === 'repair_fund').length,
      contract: rows.filter((r) => r.holding === 'contract').length,
    }),
    [rows],
  );

  function contractCell(row: ProductItemListRow): string {
    if (!row.contractId) return '—';
    const contract = contractLabels.get(row.contractId) ?? 'Договор';
    const customerId = row.customerId ?? '';
    const customer = customerId ? counterpartyNames.get(customerId) : '';
    if (!customer) return contract;
    return `${contract} · ${customer}`;
  }

  return (
    <div data-list-root="true" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, height: '100%', minHeight: 0 }}>
      <div>
        <h2 style={{ margin: '0 0 4px' }}>📦 Изделия</h2>
        <div style={{ fontSize: 13, color: '#64748b' }}>
          Редукторы, каркасы и прочая продукция завода — отдельно от двигателей: своя карточка, свои
          этапы. Принадлежность выводится из договора: есть договор — «По заказу», нет — «На ремфонде».
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12, color: '#64748b' }}>
          Принадлежность
          <select
            value={holding}
            onChange={(e) => setHolding(e.target.value as HoldingFilter)}
            style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1' }}
          >
            {HOLDING_FILTERS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.id === 'all' ? `${f.label} (${rows.length})` : `${f.label} (${f.id === 'repair_fund' ? counts.repairFund : counts.contract})`}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12, color: '#64748b' }}>
          Вид
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as KindFilter)}
            style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1' }}
          >
            {KIND_FILTERS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <div style={{ minWidth: 260, flex: '0 1 360px' }}>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск: наименование или номер изделия…"
          />
        </div>
        <Button variant="ghost" onClick={() => void load()}>
          Обновить
        </Button>
        {status && (
          <span style={{ fontSize: 13, color: status.startsWith('Ошибка') ? '#dc2626' : '#64748b' }}>{status}</span>
        )}
      </div>

      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
          <thead style={{ position: 'sticky', top: 0, background: '#f8fafc', zIndex: 1 }}>
            <tr style={{ textAlign: 'left', borderBottom: '2px solid #e2e8f0' }}>
              <th style={{ padding: '8px 10px' }}>Наименование (номер)</th>
              <th style={{ padding: '8px 10px' }}>Вид</th>
              <th style={{ padding: '8px 10px' }}>Принадлежность</th>
              <th style={{ padding: '8px 10px' }}>Текущий этап</th>
              <th style={{ padding: '8px 10px' }}>Дата этапа</th>
              <th style={{ padding: '8px 10px' }}>Договор / заказчик</th>
              <th style={{ padding: '8px 10px' }}>Цех</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr
                key={row.id}
                data-list-row="true"
                data-list-row-key={row.id}
                onClick={() => props.onOpen?.(row.id)}
                title="Открыть карточку изделия"
                style={{ borderBottom: '1px solid #f1f5f9', cursor: 'pointer' }}
              >
                <td style={{ padding: '8px 10px', fontWeight: 600 }}>{row.label || '—'}</td>
                <td style={{ padding: '8px 10px' }}>{row.productKindLabel || '—'}</td>
                <td style={{ padding: '8px 10px' }}>
                  <span
                    style={{
                      display: 'inline-block',
                      padding: '1px 8px',
                      borderRadius: 12,
                      fontSize: 12,
                      border: `1px solid ${row.holding === 'contract' ? '#a7f3d0' : '#fde68a'}`,
                      background: row.holding === 'contract' ? '#ecfdf5' : '#fffbeb',
                      color: row.holding === 'contract' ? '#047857' : '#92400e',
                    }}
                  >
                    {row.holdingLabel}
                  </span>
                </td>
                <td style={{ padding: '8px 10px' }}>{row.currentStageName || '—'}</td>
                <td style={{ padding: '8px 10px', color: '#64748b' }}>{fmtDay(row.currentStageAt)}</td>
                <td style={{ padding: '8px 10px', maxWidth: 280 }}>{contractCell(row)}</td>
                <td style={{ padding: '8px 10px' }}>
                  {row.workshopId ? workshopNames.get(row.workshopId) ?? '—' : '—'}
                </td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={7} style={{ padding: '16px 10px', color: '#94a3b8', textAlign: 'center' }}>
                  {rows.length === 0
                    ? 'Изделий пока нет: карточка заводится на сервере, и приедет первым же синком.'
                    : 'Ничего не найдено по этим условиям.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div style={{ fontSize: 12, color: '#94a3b8' }}>
        Показано {visible.length} из {rows.length}. На ремфонде — {counts.repairFund}, по заказу — {counts.contract}.
      </div>
    </div>
  );
}
