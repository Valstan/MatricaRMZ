import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PART_LOT_IN_PLANT_STATES,
  PART_LOT_STATES,
  PART_LOT_STATE_LABELS,
  partInstanceLocationLabel,
  partInstanceStatusLabel,
  partLotNextStates,
  partLotStateLabel,
  type PartInstanceRecord,
  type PartLotMovementRecord,
  type PartLotRecord,
  type PartLotReportRow,
  type PartLotState,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';
import { formatListDateTime, formatMoscowDate } from '../utils/dateUtils.js';

/**
 * ПАРТИИ ДЕТАЛЕЙ (решение владельца 25.12.2026).
 *
 * Партия — это позиция договора: «люлька 1 — 24 шт» — одна карточка, приходы
 * копятся в ней. Внутри ведётся КОЛИЧЕСТВО по этапам (журнал движений), а не
 * строки по каждой детали: у взаимозаменяемых деталей нет номера.
 *
 * Данные серверные (REST через IPC `partLots:*`), как строки сборки заезда.
 */

type ContractOption = { id: string; label: string };
type NomenclatureOption = { id: string; name: string; code: string };

function contractLabel(row: {
  internal_number?: string | null;
  number?: string | null;
  goz_name?: string | null;
  id: string;
}): string {
  return String(row.internal_number || row.number || row.goz_name || row.id);
}

function dayInput(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(Number(ms))) return '';
  const d = new Date(Number(ms));
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function dayMs(value: string): number | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const ms = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function lotMatches(lot: PartLotRecord, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [lot.lotNo, lot.nomenclatureName ?? '', lot.nomenclatureCode ?? '', lot.contractLabel ?? '']
    .join(' ')
    .toLowerCase()
    .includes(needle);
}

function balanceTotal(lot: PartLotRecord): number {
  return lot.balance.atPlant;
}

const selectStyle: React.CSSProperties = {
  height: 32,
  borderRadius: 6,
  border: '1px solid #cbd5e1',
  padding: '0 8px',
  fontSize: 13,
  background: '#fff',
};

function Fact(props: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', gap: 8, fontSize: 13 }}>
      <span style={{ color: '#64748b', minWidth: 150 }}>{props.label}:</span>
      <span>{props.children}</span>
    </div>
  );
}

function BalanceChips(props: { lot: PartLotRecord }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {PART_LOT_STATES.map((state) => (
        <div
          key={state}
          style={{
            border: '1px solid #e2e8f0',
            borderRadius: 8,
            padding: '4px 10px',
            fontSize: 12,
            background: '#f8fafc',
          }}
        >
          {PART_LOT_STATE_LABELS[state]}: <b>{props.lot.balance.byState[state]}</b>
        </div>
      ))}
    </div>
  );
}

function PartLotCard(props: { lotId: string; onBack: () => void }): React.JSX.Element {
  const [lot, setLot] = useState<PartLotRecord | null>(null);
  const [movements, setMovements] = useState<PartLotMovementRecord[]>([]);
  const [instances, setInstances] = useState<PartInstanceRecord[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [fromState, setFromState] = useState<string>('incoming');
  const [toState, setToState] = useState<string>('in_defect');
  const [qty, setQty] = useState('1');
  const [moveDate, setMoveDate] = useState(dayInput(Date.now()));
  const [moveNote, setMoveNote] = useState('');
  const [planInput, setPlanInput] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await window.matrica.partLots.get(props.lotId);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setLot(res.lot);
      setMovements(Array.isArray(res.movements) ? res.movements : []);
      try {
        const instRes = await window.matrica.partInstances.list({ lotId: props.lotId });
        setInstances(instRes.ok && Array.isArray(instRes.rows) ? instRes.rows : []);
      } catch {
        setInstances([]);
      }
      setPlanInput(String(res.lot.plannedQty ?? 0));
      const available = PART_LOT_IN_PLANT_STATES.filter((s) => (res.lot.balance.byState[s] ?? 0) > 0);
      const nextFrom = available[0] ?? 'incoming';
      setFromState(nextFrom);
      const allowed = partLotNextStates(nextFrom);
      setToState(allowed[0] ?? 'in_defect');
    } catch (e) {
      setError(String(e));
    }
  }, [props.lotId]);

  useEffect(() => {
    void load();
  }, [load]);

  const nextStates = useMemo(() => partLotNextStates(fromState), [fromState]);
  const availableFrom = useMemo(
    () => PART_LOT_IN_PLANT_STATES.filter((s) => (lot?.balance.byState[s] ?? 0) > 0),
    [lot],
  );

  async function savePlan(): Promise<void> {
    if (!lot) return;
    setBusy(true);
    setError('');
    try {
      const res = await window.matrica.partLots.updatePlan({
        lotId: lot.id,
        plannedQty: Math.max(0, Math.trunc(Number(planInput || '0'))),
      });
      if (!res.ok) setError(res.error);
      else await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doMove(): Promise<void> {
    if (!lot) return;
    setBusy(true);
    setError('');
    try {
      const res = await window.matrica.partLots.move({
        lotId: lot.id,
        fromState,
        toState,
        qty: Math.max(1, Math.trunc(Number(qty || '1'))),
        occurredAt: dayMs(moveDate) ?? Date.now(),
        note: moveNote || null,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setMoveNote('');
      setQty('1');
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!lot) {
    return (
      <div style={{ display: 'grid', gap: 10 }}>
        <div>
          <Button variant="ghost" onClick={props.onBack}>
            ← К списку партий
          </Button>
        </div>
        {error ? <div style={{ color: '#dc2626', fontSize: 13 }}>{error}</div> : <div style={{ color: '#64748b' }}>Загрузка…</div>}
      </div>
    );
  }

  return (
    <div data-part-lot-card={lot.id} style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Button variant="ghost" onClick={props.onBack}>
          ← К списку партий
        </Button>
        <Button variant="ghost" onClick={() => void load()}>
          Обновить
        </Button>
        <span style={{ fontWeight: 700, fontSize: 16 }}>Партия {lot.lotNo}</span>
        <span style={{ fontSize: 13, color: '#475569' }}>
          {lot.nomenclatureName ?? 'деталь не найдена'}
          {lot.nomenclatureCode ? ` (${lot.nomenclatureCode})` : ''}
        </span>
      </div>

      {error ? <div style={{ color: '#dc2626', fontSize: 13 }}>{error}</div> : null}

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 14px', display: 'grid', gap: 6 }}>
        <Fact label="Договор">{lot.contractLabel ?? '— (вне договора)'}</Fact>
        <Fact label="План по позиции">
          <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <span style={{ width: 90 }}>
              <Input value={planInput} onChange={(e) => setPlanInput(e.target.value)} placeholder="шт" />
            </span>
            <Button variant="ghost" disabled={busy} onClick={() => void savePlan()}>
              Сохранить план
            </Button>
          </span>
        </Fact>
        <Fact label="Поступило">{lot.balance.received}</Fact>
        <Fact label="На заводе">{balanceTotal(lot)}</Fact>
        <Fact label="Отремонтировано">{lot.balance.repaired}</Fact>
        <Fact label="Отгружено">{lot.balance.shipped}</Fact>
        <Fact label="Списано">{lot.balance.scrapped}</Fact>
        <Fact label="Заведена">{formatListDateTime(lot.createdAt)}</Fact>
        <div style={{ marginTop: 4 }}>
          <BalanceChips lot={lot} />
        </div>
      </div>

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 14px', display: 'grid', gap: 8 }}>
        <div style={{ fontWeight: 600 }}>Перевести количество по этапам</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 13, color: '#64748b' }}>С этапа</span>
          <select
            style={selectStyle}
            value={fromState}
            onChange={(e) => {
              const next = e.target.value;
              setFromState(next);
              const allowed = partLotNextStates(next);
              if (!allowed.includes(toState as PartLotState)) setToState(allowed[0] ?? 'in_defect');
            }}
          >
            {(availableFrom.length > 0 ? availableFrom : PART_LOT_IN_PLANT_STATES).map((s) => (
              <option key={s} value={s}>
                {partLotStateLabel(s)} ({lot.balance.byState[s] ?? 0})
              </option>
            ))}
          </select>
          <span style={{ fontSize: 13, color: '#64748b' }}>на этап</span>
          <select style={selectStyle} value={toState} onChange={(e) => setToState(e.target.value)}>
            {nextStates.map((s) => (
              <option key={s} value={s}>
                {partLotStateLabel(s)}
              </option>
            ))}
          </select>
          <span style={{ width: 80 }}>
            <Input value={qty} onChange={(e) => setQty(e.target.value)} placeholder="кол-во" />
          </span>
          <input
            type="date"
            style={selectStyle}
            value={moveDate}
            onChange={(e) => setMoveDate(e.target.value)}
            aria-label="Дата движения"
          />
          <span style={{ width: 200 }}>
            <Input value={moveNote} onChange={(e) => setMoveNote(e.target.value)} placeholder="Примечание" />
          </span>
          <Button
            variant="primary"
            disabled={busy || nextStates.length === 0 || lot.balance.atPlant <= 0}
            onClick={() => void doMove()}
          >
            Перевести
          </Button>
        </div>
        <div style={{ fontSize: 12, color: '#64748b' }}>
          Отгрузить можно только из «готово»; списать — из любого состояния на заводе. Перед отгрузкой переведите готовое количество в «готово».
        </div>
      </div>

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
        <div style={{ fontWeight: 600, padding: '10px 14px', borderBottom: '1px solid #e2e8f0' }}>
          Экземпляры партии ({instances.length})
        </div>
        {instances.length === 0 ? (
          <div style={{ padding: '10px 14px', color: '#94a3b8', fontSize: 13 }}>
            Номерных экземпляров в партии нет. Приход по договору с серийными номерами привязывает
            их автоматически; вручную партию выбирают в карточке экземпляра. Количество партии
            ведёт журнал движений — экземпляры лишь ярлыки внутри неё.
          </div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: '#f8fafc', color: '#64748b', textAlign: 'left' }}>
                <th style={{ padding: '6px 10px' }}>Серийный номер</th>
                <th style={{ padding: '6px 10px' }}>Статус</th>
                <th style={{ padding: '6px 10px' }}>Место</th>
              </tr>
            </thead>
            <tbody>
              {instances.map((instance) => (
                <tr key={instance.id} data-part-lot-instance={instance.id} style={{ borderTop: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '6px 10px', fontWeight: 700 }}>{instance.serialNumber}</td>
                  <td style={{ padding: '6px 10px' }}>{partInstanceStatusLabel(instance.status)}</td>
                  <td style={{ padding: '6px 10px' }}>{partInstanceLocationLabel(instance.location)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, overflow: 'hidden' }}>
        <div style={{ fontWeight: 600, padding: '10px 14px', borderBottom: '1px solid #e2e8f0' }}>
          Журнал движений
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ background: '#f8fafc', color: '#64748b', textAlign: 'left' }}>
              <th style={{ padding: '6px 10px' }}>Дата</th>
              <th style={{ padding: '6px 10px' }}>Откуда</th>
              <th style={{ padding: '6px 10px' }}>Куда</th>
              <th style={{ padding: '6px 10px' }}>Кол-во</th>
              <th style={{ padding: '6px 10px' }}>Документ</th>
              <th style={{ padding: '6px 10px' }}>Примечание</th>
              <th style={{ padding: '6px 10px' }}>Кто</th>
            </tr>
          </thead>
          <tbody>
            {movements.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ padding: 12, color: '#94a3b8' }}>
                  Движений пока нет
                </td>
              </tr>
            ) : (
              movements.map((m) => (
                <tr key={m.id} data-part-lot-movement={m.id} style={{ borderTop: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '6px 10px' }}>{formatMoscowDate(new Date(m.occurredAt))}</td>
                  <td style={{ padding: '6px 10px' }}>{m.fromState ? partLotStateLabel(m.fromState) : 'приход'}</td>
                  <td style={{ padding: '6px 10px' }}>{partLotStateLabel(m.toState)}</td>
                  <td style={{ padding: '6px 10px' }}>{m.qty}</td>
                  <td style={{ padding: '6px 10px' }}>{m.documentRef ?? '—'}</td>
                  <td style={{ padding: '6px 10px' }}>{m.note ?? '—'}</td>
                  <td style={{ padding: '6px 10px' }}>{m.createdBy ?? '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function PartLotsPage(): React.JSX.Element {
  const [lots, setLots] = useState<PartLotRecord[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const [contractId, setContractId] = useState('');
  const [partQuery, setPartQuery] = useState('');
  const [partMatches, setPartMatches] = useState<NomenclatureOption[]>([]);
  const [part, setPart] = useState<NomenclatureOption | null>(null);
  const [qty, setQty] = useState('1');
  const [receiptDate, setReceiptDate] = useState(dayInput(Date.now()));
  const [receiptNote, setReceiptNote] = useState('');
  const [receiptDoc, setReceiptDoc] = useState('');
  const [createNew, setCreateNew] = useState(false);

  const [reportContractId, setReportContractId] = useState('');
  const [reportRows, setReportRows] = useState<PartLotReportRow[] | null>(null);
  const [reportTotal, setReportTotal] = useState<PartLotReportRow | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await window.matrica.partLots.list({});
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setLots(Array.isArray(res.rows) ? res.rows : []);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await window.matrica.contracts.contract.list();
        if (!res.ok) return;
        const rows = (res.rows ?? []) as Array<{
          id: string;
          internal_number?: string | null;
          number?: string | null;
          goz_name?: string | null;
        }>;
        setContracts(rows.map((row) => ({ id: String(row.id), label: contractLabel(row) })));
      } catch {
        /* список договоров — подсказка формы; без него приход можно завести вне договора */
      }
    })();
  }, []);

  const visibleLots = useMemo(() => lots.filter((lot) => lotMatches(lot, search)), [lots, search]);

  async function searchNomenclature(): Promise<void> {
    const q = partQuery.trim();
    if (!q) {
      setPartMatches([]);
      return;
    }
    try {
      const res = await window.matrica.warehouse.nomenclatureList({ search: q, limit: 10 });
      if (!res.ok) {
        setError('Ошибка поиска детали: ' + res.error);
        return;
      }
      setPartMatches(
        (res.rows ?? []).map((row) => ({
          id: String(row.id),
          name: String(row.name ?? ''),
          code: String(row.code ?? ''),
        })),
      );
      if ((res.rows ?? []).length === 0) setStatus('Деталь не найдена');
    } catch (e) {
      setError(String(e));
    }
  }

  async function submitReceipt(): Promise<void> {
    if (!part) {
      setError('Сначала выберите деталь');
      return;
    }
    const n = Math.max(1, Math.trunc(Number(qty || '0')));
    if (!Number.isFinite(n) || n <= 0) {
      setError('Количество должно быть больше нуля');
      return;
    }
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const res = await window.matrica.partLots.receipt({
        contractId: contractId || null,
        nomenclatureId: part.id,
        qty: n,
        occurredAt: dayMs(receiptDate) ?? Date.now(),
        documentRef: receiptDoc || null,
        note: receiptNote || null,
        createNew,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setStatus(`Партия ${res.lot.lotNo}: приход ${n} шт. ${res.created ? '(заведена новая карточка)' : '(добавлено в существующую)'}`);
      setQty('1');
      setReceiptNote('');
      setReceiptDoc('');
      setPart(null);
      setPartMatches([]);
      setPartQuery('');
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function loadReport(): Promise<void> {
    if (!reportContractId) {
      setError('Выберите договор для отчёта');
      return;
    }
    setError('');
    try {
      const res = await window.matrica.partLots.contractReport(reportContractId);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setReportRows(res.rows ?? []);
      setReportTotal(res.total ?? null);
    } catch (e) {
      setError(String(e));
    }
  }

  if (selectedId) {
    return (
      <div style={{ display: 'grid', gap: 12 }}>
        <PartLotCard lotId={selectedId} onBack={() => { setSelectedId(null); void load(); }} />
      </div>
    );
  }

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>Партии деталей</h2>
        <span style={{ fontSize: 13, color: '#64748b' }}>
          Позиция договора — одна карточка: приходы копятся в ней, готовность ведётся количеством по этапам.
        </span>
      </div>

      {error ? <div style={{ color: '#dc2626', fontSize: 13 }}>{error}</div> : null}
      {status ? <div style={{ color: '#0f766e', fontSize: 13 }}>{status}</div> : null}

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 14px', display: 'grid', gap: 8 }}>
        <div style={{ fontWeight: 600 }}>Приход партии</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select style={selectStyle} value={contractId} onChange={(e) => setContractId(e.target.value)} aria-label="Договор">
            <option value="">— без договора —</option>
            {contracts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          <span style={{ width: 220 }}>
            <Input value={partQuery} onChange={(e) => setPartQuery(e.target.value)} placeholder="Деталь: название или код" />
          </span>
          <Button variant="ghost" onClick={() => void searchNomenclature()}>
            Найти деталь
          </Button>
          {part ? (
            <span style={{ fontSize: 13 }}>
              Выбрано: <b>{part.name}</b>
              {part.code ? ` (${part.code})` : ''}
            </span>
          ) : null}
        </div>
        {partMatches.length > 0 && !part ? (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {partMatches.map((m) => (
              <Button
                key={m.id}
                variant="ghost"
                onClick={() => {
                  setPart(m);
                  setPartMatches([]);
                }}
              >
                {m.name}
                {m.code ? ` (${m.code})` : ''}
              </Button>
            ))}
          </div>
        ) : null}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ width: 90 }}>
            <Input value={qty} onChange={(e) => setQty(e.target.value)} placeholder="кол-во" />
          </span>
          <input
            type="date"
            style={selectStyle}
            value={receiptDate}
            onChange={(e) => setReceiptDate(e.target.value)}
            aria-label="Дата прихода"
          />
          <span style={{ width: 160 }}>
            <Input value={receiptDoc} onChange={(e) => setReceiptDoc(e.target.value)} placeholder="Накладная" />
          </span>
          <span style={{ width: 220 }}>
            <Input value={receiptNote} onChange={(e) => setReceiptNote(e.target.value)} placeholder="Примечание" />
          </span>
          {!contractId ? (
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={createNew} onChange={(e) => setCreateNew(e.target.checked)} />
              Завести отдельную партию
            </label>
          ) : null}
          <Button variant="primary" disabled={busy || !part} onClick={() => void submitReceipt()}>
            Оприходовать
          </Button>
        </div>
        <div style={{ fontSize: 12, color: '#64748b' }}>
          С договором приход ложится в карточку этой позиции договора (или заводит её). Без договора — в партию по детали;
          отдельная партия — если нужна вторая карточка.
          Приход по складскому документу с договором тоже попадает сюда сам; отгрузка складским
          списанием по договору переводит готовое в «отгружено» (документ виден в журнале партии).
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ width: 280 }}>
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Поиск: номер партии, деталь, договор" />
        </span>
        <Button variant="ghost" onClick={() => void load()}>
          Обновить
        </Button>
        <span style={{ fontSize: 13, color: '#64748b' }}>Партий: {visibleLots.length}</span>
      </div>

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ background: '#f8fafc', color: '#64748b', textAlign: 'left' }}>
              <th style={{ padding: '6px 10px' }}>Партия</th>
              <th style={{ padding: '6px 10px' }}>Деталь</th>
              <th style={{ padding: '6px 10px' }}>Договор</th>
              <th style={{ padding: '6px 10px' }}>План</th>
              <th style={{ padding: '6px 10px' }}>Поступило</th>
              <th style={{ padding: '6px 10px' }}>На заводе</th>
              <th style={{ padding: '6px 10px' }}>Отремонтировано</th>
              <th style={{ padding: '6px 10px' }}>Отгружено</th>
              <th style={{ padding: '6px 10px' }}>Списано</th>
            </tr>
          </thead>
          <tbody>
            {visibleLots.length === 0 ? (
              <tr>
                <td colSpan={9} style={{ padding: 12, color: '#94a3b8' }}>
                  Партий пока нет — оприходуйте первую.
                </td>
              </tr>
            ) : (
              visibleLots.map((lot) => (
                <tr
                  key={lot.id}
                  data-part-lot-row={lot.id}
                  style={{ borderTop: '1px solid #f1f5f9', cursor: 'pointer' }}
                  onClick={() => setSelectedId(lot.id)}
                >
                  <td style={{ padding: '6px 10px', fontWeight: 600 }}>{lot.lotNo}</td>
                  <td style={{ padding: '6px 10px' }}>
                    {lot.nomenclatureName ?? '—'}
                    {lot.nomenclatureCode ? ` (${lot.nomenclatureCode})` : ''}
                  </td>
                  <td style={{ padding: '6px 10px' }}>{lot.contractLabel ?? '—'}</td>
                  <td style={{ padding: '6px 10px' }}>{lot.plannedQty}</td>
                  <td style={{ padding: '6px 10px' }}>{lot.balance.received}</td>
                  <td style={{ padding: '6px 10px' }}>{lot.balance.atPlant}</td>
                  <td style={{ padding: '6px 10px' }}>{lot.balance.repaired}</td>
                  <td style={{ padding: '6px 10px' }}>{lot.balance.shipped}</td>
                  <td style={{ padding: '6px 10px' }}>{lot.balance.scrapped}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 14px', display: 'grid', gap: 8 }}>
        <div style={{ fontWeight: 600 }}>Отчёт по договору</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select style={selectStyle} value={reportContractId} onChange={(e) => setReportContractId(e.target.value)} aria-label="Договор отчёта">
            <option value="">— выберите договор —</option>
            {contracts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          <Button variant="ghost" onClick={() => void loadReport()}>
            Показать отчёт
          </Button>
        </div>
        {reportRows ? (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }} data-part-lot-report="true">
            <thead>
              <tr style={{ background: '#f8fafc', color: '#64748b', textAlign: 'left' }}>
                <th style={{ padding: '6px 10px' }}>Позиция</th>
                <th style={{ padding: '6px 10px' }}>План</th>
                <th style={{ padding: '6px 10px' }}>Поступило</th>
                <th style={{ padding: '6px 10px' }}>В работе</th>
                <th style={{ padding: '6px 10px' }}>Готово</th>
                <th style={{ padding: '6px 10px' }}>Отремонтировано</th>
                <th style={{ padding: '6px 10px' }}>Отгружено</th>
                <th style={{ padding: '6px 10px' }}>Списано</th>
              </tr>
            </thead>
            <tbody>
              {reportRows.map((row) => (
                <tr key={row.nomenclatureId || 'total'} style={{ borderTop: '1px solid #f1f5f9', fontWeight: row.nomenclatureId ? 400 : 600 }}>
                  <td style={{ padding: '6px 10px' }}>
                    {row.nomenclatureName ?? '—'}
                    {row.nomenclatureCode ? ` (${row.nomenclatureCode})` : ''}
                  </td>
                  <td style={{ padding: '6px 10px' }}>{row.plan}</td>
                  <td style={{ padding: '6px 10px' }}>{row.received}</td>
                  <td style={{ padding: '6px 10px' }}>{row.atPlant - row.ready}</td>
                  <td style={{ padding: '6px 10px' }}>{row.ready}</td>
                  <td style={{ padding: '6px 10px' }}>{row.repaired}</td>
                  <td style={{ padding: '6px 10px' }}>{row.shipped}</td>
                  <td style={{ padding: '6px 10px' }}>{row.scrapped}</td>
                </tr>
              ))}
              {reportTotal ? (
                <tr style={{ borderTop: '1px solid #cbd5e1', fontWeight: 700 }}>
                  <td style={{ padding: '6px 10px' }}>Итого</td>
                  <td style={{ padding: '6px 10px' }}>{reportTotal.plan}</td>
                  <td style={{ padding: '6px 10px' }}>{reportTotal.received}</td>
                  <td style={{ padding: '6px 10px' }}>{reportTotal.atPlant - reportTotal.ready}</td>
                  <td style={{ padding: '6px 10px' }}>{reportTotal.ready}</td>
                  <td style={{ padding: '6px 10px' }}>{reportTotal.repaired}</td>
                  <td style={{ padding: '6px 10px' }}>{reportTotal.shipped}</td>
                  <td style={{ padding: '6px 10px' }}>{reportTotal.scrapped}</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        ) : (
          <div style={{ fontSize: 12, color: '#64748b' }}>
            Итоги по позициям договора: план, поступление, работа, готовность, отгрузка, списание.
          </div>
        )}
      </div>
    </div>
  );
}
