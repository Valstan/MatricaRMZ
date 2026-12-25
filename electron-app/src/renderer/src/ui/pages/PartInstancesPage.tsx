import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  partInstanceEventLabel,
  partInstanceLocationLabel,
  partInstanceStatusLabel,
  type PartInstanceEventRecord,
  type PartInstanceRecord,
  type PartLotRecord,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';
import { formatListDateTime } from '../utils/dateUtils.js';

/**
 * ЭКЗЕМПЛЯРЫ ДЕТАЛЕЙ (этап B плана engine-visits-and-part-instances-2026-12).
 *
 * Реестр номерных экземпляров (`erp_part_instances`) и журнал их жизни
 * (`erp_part_instance_events`) читаются из локальной реплики через IPC
 * `partInstances:list` / `partInstances:events`. Поиск по серийному номеру —
 * глобальный, без указания детали: оператор вводит номер и находит экземпляр.
 */

type StatusFilter = 'all' | 'in_fund' | 'in_stock' | 'installed' | 'scrapped';

const STATUS_FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'in_fund', label: 'В ремфонде' },
  { id: 'in_stock', label: 'На складе' },
  { id: 'installed', label: 'Установлены' },
  { id: 'scrapped', label: 'В утиль' },
];

function dayTime(ms: number | null): string {
  return ms == null || !Number.isFinite(ms) ? '—' : formatListDateTime(ms);
}

function shortId(id: string | null): string {
  const v = String(id ?? '').trim();
  return v ? v.slice(0, 8) + '…' : '—';
}

/** Документ из payload_json события (приход/перемещение по складскому документу). */
function eventDocument(event: PartInstanceEventRecord): string {
  if (!event.payloadJson) return '—';
  try {
    const payload = JSON.parse(event.payloadJson) as Record<string, unknown>;
    const no = typeof payload.documentDocNo === 'string' ? payload.documentDocNo.trim() : '';
    return no || '—';
  } catch {
    return '—';
  }
}

function instanceMatches(row: PartInstanceRecord, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    row.serialNumber,
    row.partLabel ?? '',
    row.nomenclatureName ?? '',
    row.nomenclatureCode ?? '',
    partInstanceStatusLabel(row.status),
    partInstanceLocationLabel(row.location),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(needle);
}

function Fact(props: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', gap: 8, fontSize: 13 }}>
      <span style={{ color: '#64748b', minWidth: 170 }}>{props.label}:</span>
      <span>{props.children}</span>
    </div>
  );
}

function PartInstanceCard(props: {
  instance: PartInstanceRecord;
  onBack: () => void;
  onOpenEngine?: (engineId: string) => void;
}): React.JSX.Element {
  const { instance } = props;
  const [events, setEvents] = useState<PartInstanceEventRecord[]>([]);
  const [status, setStatus] = useState('');
  const [lots, setLots] = useState<PartLotRecord[]>([]);
  const [lotId, setLotId] = useState<string | null>(instance.lotId);
  const [lotBusy, setLotBusy] = useState(false);
  const [lotStatus, setLotStatus] = useState('');

  const loadEvents = useCallback(async () => {
    setStatus('');
    try {
      const res = await window.matrica.partInstances.events(instance.id);
      if (!res.ok) {
        setStatus('Ошибка: ' + res.error);
        return;
      }
      setEvents(Array.isArray(res.rows) ? res.rows : []);
    } catch (e) {
      setStatus('Ошибка: ' + String(e));
    }
  }, [instance.id]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  useEffect(() => {
    setLotId(instance.lotId);
    setLotStatus('');
  }, [instance.id, instance.lotId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await window.matrica.partLots.list({});
        if (!cancelled && res.ok) setLots(Array.isArray(res.rows) ? res.rows : []);
      } catch {
        if (!cancelled) setLots([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function saveLot(next: string | null): Promise<void> {
    setLotBusy(true);
    setLotStatus('');
    try {
      const res = await window.matrica.partInstances.setLot({ instanceId: instance.id, lotId: next });
      if (!res.ok) {
        setLotStatus('Ошибка: ' + res.error);
        return;
      }
      setLotId(res.lotId ?? null);
      setLotStatus('Сохранено; журнал обновится после синхронизации');
    } catch (e) {
      setLotStatus('Ошибка: ' + String(e));
    } finally {
      setLotBusy(false);
    }
  }

  return (
    <div data-part-instance-card={instance.id} style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <Button variant="ghost" onClick={props.onBack}>
          ← К списку экземпляров
        </Button>
        {instance.sourceEngineEntityId && props.onOpenEngine ? (
          <Button variant="ghost" onClick={() => props.onOpenEngine?.(instance.sourceEngineEntityId ?? '')}>
            Открыть карточку двигателя
          </Button>
        ) : null}
        <Button variant="ghost" onClick={() => void loadEvents()}>
          Обновить журнал
        </Button>
        {status ? <span style={{ fontSize: 13, color: '#dc2626' }}>{status}</span> : null}
      </div>

      <div>
        <h2 style={{ margin: '0 0 4px' }} data-part-instance-title>
          Экземпляр {instance.serialNumber}
        </h2>
        <div style={{ fontSize: 14, color: '#334155' }}>
          {instance.nomenclatureName || instance.partLabel || 'Деталь не названа'}
          {instance.nomenclatureCode ? ' · ' + instance.nomenclatureCode : ''}
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(420px, 1fr))',
          gap: '6px 24px',
          border: '1px solid #e2e8f0',
          borderRadius: 10,
          padding: '12px 14px',
          background: '#f8fafc',
        }}
      >
        <Fact label="Серийный номер">{instance.serialNumber}</Fact>
        <Fact label="Статус">{partInstanceStatusLabel(instance.status)}</Fact>
        <Fact label="Место">{partInstanceLocationLabel(instance.location)}</Fact>
        <Fact label="Партия">
          <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <select
              data-part-instance-lot
              value={lotId ?? ''}
              disabled={lotBusy}
              onChange={(e) => void saveLot(e.target.value || null)}
              style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 13 }}
            >
              <option value="">— вне партии —</option>
              {lots
                .filter((lot) => lot.nomenclatureId === instance.nomenclatureId)
                .map((lot) => (
                  <option key={lot.id} value={lot.id}>
                    {lot.lotNo}
                    {lot.contractLabel ? ` · ${lot.contractLabel}` : ''}
                  </option>
                ))}
              {lotId && !lots.some((lot) => lot.id === lotId) ? (
                <option value={lotId}>Партия {shortId(lotId)}</option>
              ) : null}
            </select>
            {lotStatus ? (
              <span style={{ fontSize: 12, color: lotStatus.startsWith('Ошибка') ? '#dc2626' : '#64748b' }}>
                {lotStatus}
              </span>
            ) : null}
          </span>
        </Fact>
        <Fact label="Деталь">{instance.nomenclatureName || instance.partLabel || '—'}</Fact>
        <Fact label="Код детали">{instance.nomenclatureCode || '—'}</Fact>
        <Fact label="Классификация">{instance.classification || '—'}</Fact>
        <Fact label="Двигатель-источник">
          {instance.sourceEngineEntityId ? shortId(instance.sourceEngineEntityId) : '—'}
        </Fact>
        <Fact label="Заезд-источник">{instance.sourceVisitId ? shortId(instance.sourceVisitId) : '—'}</Fact>
        <Fact label="Создан">{dayTime(instance.createdAt)}</Fact>
        <Fact label="Изменён">{dayTime(instance.updatedAt)}</Fact>
        <Fact label="Кто создал">{instance.createdBy || '—'}</Fact>
      </div>

      <div>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>Журнал экземпляра</div>
        {events.length === 0 ? (
          <div className="ui-muted" style={{ fontSize: 12 }}>
            Событий по экземпляру ещё нет.
          </div>
        ) : (
          <table className="engine-visit-table" style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
            <thead>
              <tr>
                {['Дата', 'Событие', 'Кто', 'Документ', 'Примечание', 'Заезд / двигатель'].map((h) => (
                  <th key={h} style={{ textAlign: 'left', padding: '3px 6px', borderBottom: '1px solid #e2e8f0' }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id} data-part-instance-event={event.id} data-event-type={event.eventType}>
                  <td style={{ padding: '3px 6px', whiteSpace: 'nowrap' }}>{dayTime(event.createdAt)}</td>
                  <td style={{ padding: '3px 6px' }}>{partInstanceEventLabel(event.eventType)}</td>
                  <td style={{ padding: '3px 6px' }}>{event.createdBy || '—'}</td>
                  <td style={{ padding: '3px 6px', whiteSpace: 'nowrap' }}>{eventDocument(event)}</td>
                  <td style={{ padding: '3px 6px' }}>{event.note || '—'}</td>
                  <td style={{ padding: '3px 6px' }}>
                    {event.engineEntityId ? shortId(event.engineEntityId) : event.visitId ? shortId(event.visitId) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function PartInstancesPage(props: { onOpenEngine?: (engineId: string) => void }): React.JSX.Element {
  const [rows, setRows] = useState<PartInstanceRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState('');

  const load = useCallback(async () => {
    setStatus('');
    try {
      const res = await window.matrica.partInstances.list();
      if (!res.ok) {
        setStatus('Ошибка: ' + res.error);
        return;
      }
      setRows(Array.isArray(res.rows) ? res.rows : []);
    } catch (e) {
      setStatus('Ошибка: ' + String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const counts = useMemo(() => {
    const out: Record<StatusFilter, number> = { all: rows.length, in_fund: 0, in_stock: 0, installed: 0, scrapped: 0 };
    for (const row of rows) {
      if (row.status === 'in_fund' || row.status === 'in_stock' || row.status === 'installed' || row.status === 'scrapped') {
        out[row.status] += 1;
      }
    }
    return out;
  }, [rows]);

  const visible = useMemo(() => {
    return rows.filter((row) => {
      if (statusFilter !== 'all' && row.status !== statusFilter) return false;
      return instanceMatches(row, query);
    });
  }, [rows, statusFilter, query]);

  const selected = useMemo(() => rows.find((row) => row.id === selectedId) ?? null, [rows, selectedId]);

  if (selected) {
    return (
      <div data-list-root="true" style={{ padding: 16, height: '100%', overflow: 'auto', boxSizing: 'border-box' }}>
        <PartInstanceCard
          instance={selected}
          onBack={() => setSelectedId(null)}
          {...(props.onOpenEngine ? { onOpenEngine: props.onOpenEngine } : {})}
        />
      </div>
    );
  }

  return (
    <div data-list-root="true" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, height: '100%', minHeight: 0, boxSizing: 'border-box' }}>
      <div>
        <h2 style={{ margin: '0 0 4px' }}>🧩 Экземпляры деталей</h2>
        <div style={{ fontSize: 13, color: '#64748b' }}>
          Номерные экземпляры из ремфонда, склада и выпуска. Поиск по серийному номеру —
          без указания детали; карточка показывает историю экземпляра.
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {STATUS_FILTERS.map((filter) => (
            <Button
              key={filter.id}
              variant={statusFilter === filter.id ? 'primary' : 'ghost'}
              onClick={() => setStatusFilter(filter.id)}
            >
              {filter.label} ({counts[filter.id]})
            </Button>
          ))}
        </div>
        <div style={{ minWidth: 280, flex: '0 1 360px' }} data-part-instance-search>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Серийный номер, деталь, код, статус…"
          />
        </div>
        <Button variant="ghost" onClick={() => void load()}>
          Обновить
        </Button>
        {status ? (
          <span style={{ fontSize: 13, color: status.startsWith('Ошибка') ? '#dc2626' : '#64748b' }}>{status}</span>
        ) : null}
      </div>

      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'auto', border: '1px solid #e2e8f0', borderRadius: 8 }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13 }}>
          <thead style={{ position: 'sticky', top: 0, background: '#f8fafc', zIndex: 1 }}>
            <tr style={{ textAlign: 'left', borderBottom: '2px solid #e2e8f0' }}>
              <th style={{ padding: '8px 10px' }}>Серийный номер</th>
              <th style={{ padding: '8px 10px' }}>Деталь</th>
              <th style={{ padding: '8px 10px' }}>Статус</th>
              <th style={{ padding: '8px 10px' }}>Место</th>
              <th style={{ padding: '8px 10px' }}>Источник</th>
              <th style={{ padding: '8px 10px' }}>Изменён</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr
                key={row.id}
                data-part-instance-row={row.id}
                data-part-instance-serial={row.serialNumber}
                data-list-row="true"
                data-list-row-key={row.id}
                onClick={() => setSelectedId(row.id)}
                title="Открыть карточку экземпляра"
                style={{ borderBottom: '1px solid #f1f5f9', cursor: 'pointer' }}
              >
                <td style={{ padding: '8px 10px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{row.serialNumber}</td>
                <td style={{ padding: '8px 10px' }}>
                  {row.nomenclatureName || row.partLabel || '—'}
                  {row.nomenclatureCode ? ' (' + row.nomenclatureCode + ')' : ''}
                </td>
                <td style={{ padding: '8px 10px' }}>{partInstanceStatusLabel(row.status)}</td>
                <td style={{ padding: '8px 10px' }}>{partInstanceLocationLabel(row.location)}</td>
                <td style={{ padding: '8px 10px' }}>
                  {row.sourceEngineEntityId
                    ? 'двигатель ' + shortId(row.sourceEngineEntityId)
                    : row.sourceVisitId
                      ? 'заезд ' + shortId(row.sourceVisitId)
                      : '—'}
                </td>
                <td style={{ padding: '8px 10px' }}>{dayTime(row.updatedAt)}</td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={6} style={{ padding: '16px 10px', color: '#94a3b8', textAlign: 'center' }}>
                  {rows.length === 0
                    ? 'Экземпляров пока нет: они появятся после прихода номерных деталей на склад или в ремфонд.'
                    : 'Ничего не найдено по этому отбору.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div style={{ fontSize: 12, color: '#94a3b8' }}>
        Показано {visible.length} из {rows.length}. Реестр экземпляров читается из локальной реплики.
      </div>
    </div>
  );
}
