import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildEngineHistoryFeed,
  assemblyLineStatusLabel,
  engineVisitKindLabel,
  partInstanceStatusLabel,
  splitEngineHistoryByVisitRecords,
  type AssemblyLineRecord,
  type EngineHistoryFeedItem,
  type EngineReclamationDto,
  type EngineVisitKind,
  type EngineVisitRecord,
} from '@matricarmz/shared';

import { Button } from '../components/Button.js';
import { Input } from '../components/Input.js';
import { ListLassoLayer } from '../components/ListLassoLayer.js';
import { ListContextMenu } from '../components/ListContextMenu.js';
import { useListSelection } from '../hooks/useListSelection.js';
import { useListBehaviorSettings } from '../hooks/useListBehaviorSettings.js';
import {
  buildCopyRowsStatus,
  buildListContextMenuItems,
  copyRowsToClipboard,
  listCopyAction,
  listPrintAction,
  printRowsPreview,
  resolveMenuRows,
  type ListActionDeclaration,
  type ListContextColumn,
} from '../utils/listContextActions.js';
import { formatMoscowDate } from '../utils/dateUtils.js';
import { mapEntityRowsToSearchOptions } from '../utils/selectOptions.js';

/**
 * ЗАЕЗДЫ ДВИГАТЕЛЯ (этап A плана engine-visits-and-part-instances-2026-12).
 *
 * Один заезд — одна учётная единица и одна карточка списка: обычный (main), повторный
 * (repeat) или по рекламации (reclamation). Список читает реестр заездов
 * (`erp_engine_visits`) из локальной реплики через IPC `engineVisits:list`.
 *
 * Карточка заезда — собственная страница (не вкладка внутри карточки двигателя): её
 * реквизиты, рекламация (если есть) и история ремонта, разданная по заездам правилом
 * `splitEngineHistoryByVisitRecords`. Кнопка «Открыть карточку двигателя» ведёт в
 * привычную карточку двигателя для правок.
 */

type KindFilter = 'all' | EngineVisitKind;

const FILTER_LABELS: Record<KindFilter, string> = {
  all: 'Все',
  main: 'Обычные',
  repeat: 'Повторные',
  reclamation: 'По рекламации',
};

function dayLabel(ms: number | null): string {
  return ms == null || !Number.isFinite(ms) ? '—' : formatMoscowDate(new Date(ms));
}

function shortId(id: string | null): string {
  const v = String(id ?? '').trim();
  return v ? v.slice(0, 8) + '…' : '—';
}

function visitMatches(row: EngineVisitRecord, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    row.engineNumber ?? '',
    row.engineBrand ?? '',
    engineVisitKindLabel(row.kind),
    String(row.seq),
    row.arrivalInvoice ?? '',
    row.shipmentInvoice ?? '',
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(needle);
}

/** Свежие сверху; пустой приход — в конец; равные даты — по номеру и seq. */
function sortVisitsForList(rows: readonly EngineVisitRecord[]): EngineVisitRecord[] {
  const byNumber = (a: EngineVisitRecord, b: EngineVisitRecord) =>
    String(a.engineNumber ?? '').localeCompare(String(b.engineNumber ?? ''), 'ru') ||
    Number(a.seq ?? 0) - Number(b.seq ?? 0) ||
    String(a.id).localeCompare(String(b.id));
  return [...rows].sort((a, b) => {
    const da = a.arrivalDate;
    const db = b.arrivalDate;
    if (da == null && db == null) return byNumber(a, b);
    if (da == null) return 1;
    if (db == null) return -1;
    return db - da || byNumber(a, b);
  });
}

function sameEngineVisits(rows: readonly EngineVisitRecord[], engineId: string): EngineVisitRecord[] {
  return rows
    .filter((r) => r.engineId === engineId)
    .sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0) || String(a.id).localeCompare(String(b.id)));
}

/** Реквизиты заезда — одна строка «подпись — значение». */
function Fact(props: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div style={{ display: 'flex', gap: 8, fontSize: 13 }}>
      <span style={{ color: '#64748b', minWidth: 170 }}>{props.label}:</span>
      <span>{props.children}</span>
    </div>
  );
}

/** Сборка заезда: резерв → установка → снятие (этап C плана заездов). */
function VisitAssemblySection(props: { visitId: string }): React.JSX.Element {
  const [lines, setLines] = useState<AssemblyLineRecord[]>([]);
  const [status, setStatus] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [serialQuery, setSerialQuery] = useState('');
  const [partQuery, setPartQuery] = useState('');
  const [partQty, setPartQty] = useState('1');
  const [partMatches, setPartMatches] = useState<Array<{ id: string; name: string; code: string }>>([]);

  const load = useCallback(async () => {
    try {
      const res = await window.matrica.assemblyLines.list({ visitId: props.visitId });
      if (!res.ok) {
        setStatus('Ошибка загрузки сборки: ' + res.error);
        return;
      }
      setLines(Array.isArray(res.rows) ? res.rows : []);
    } catch (e) {
      setStatus('Ошибка загрузки сборки: ' + String(e));
    }
  }, [props.visitId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  async function runAction(
    action: () => Promise<{ ok: true } | { ok: false; error: string }>,
    done: string,
  ): Promise<void> {
    setStatus('');
    try {
      const res = await action();
      if (!res.ok) {
        setStatus('Ошибка: ' + res.error);
        return;
      }
      setStatus(done);
      setRefreshKey((n) => n + 1);
    } catch (e) {
      setStatus('Ошибка: ' + String(e));
    }
  }

  async function reserveBySerial(): Promise<void> {
    const serial = serialQuery.trim();
    if (!serial) {
      setStatus('Укажите серийный номер');
      return;
    }
    setStatus('');
    try {
      const res = await window.matrica.partInstances.list({ query: serial });
      if (!res.ok) {
        setStatus('Ошибка поиска экземпляра: ' + res.error);
        return;
      }
      const needle = serial.toLowerCase();
      const row =
        res.rows.find((r) => r.serialNumber.toLowerCase() === needle) ??
        res.rows.find((r) => r.serialNumber.toLowerCase().includes(needle));
      if (!row) {
        setStatus('Экземпляр №' + serial + ' не найден в реестре');
        return;
      }
      if (row.status !== 'in_fund') {
        setStatus('Экземпляр №' + row.serialNumber + ' сейчас «' + partInstanceStatusLabel(row.status) + '» — резерв невозможен');
        return;
      }
      await runAction(
        () =>
          window.matrica.assemblyLines.reserve({
            visitId: props.visitId,
            partInstanceId: row.id,
            nomenclatureId: row.nomenclatureId,
            qty: 1,
          }),
        'Экземпляр №' + row.serialNumber + ' зарезервирован',
      );
      setSerialQuery('');
    } catch (e) {
      setStatus('Ошибка: ' + String(e));
    }
  }

  async function searchNomenclature(): Promise<void> {
    const q = partQuery.trim();
    if (!q) {
      setPartMatches([]);
      return;
    }
    try {
      const res = await window.matrica.warehouse.nomenclatureList({ search: q, limit: 10 });
      if (!res.ok) {
        setStatus('Ошибка поиска номенклатуры: ' + res.error);
        return;
      }
      setPartMatches(res.rows.slice(0, 10).map((r) => ({ id: String(r.id), name: String(r.name ?? ''), code: String(r.code ?? '') })));
      if (res.rows.length === 0) setStatus('Номенклатура не найдена');
    } catch (e) {
      setStatus('Ошибка: ' + String(e));
    }
  }

  async function reserveQuantitative(item: { id: string; name: string }): Promise<void> {
    const qty = Math.max(1, Math.trunc(Number(partQty || '1')));
    if (!Number.isFinite(qty)) {
      setStatus('Количество должно быть числом');
      return;
    }
    await runAction(
      () => window.matrica.assemblyLines.reserve({ visitId: props.visitId, nomenclatureId: item.id, qty }),
      'Деталь ' + item.name + ' зарезервирована (' + qty + ' шт.)',
    );
    setPartMatches([]);
    setPartQuery('');
  }

  return (
    <div data-assembly-section="true" style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '10px 14px', display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ fontWeight: 600 }}>Сборка</div>
        <span style={{ fontSize: 12, color: '#64748b' }}>
          Детали из ремфонда: резерв → установка → снятие. Установка списывает остаток, снятие возвращает.
        </span>
        <Button variant="ghost" onClick={() => setRefreshKey((n) => n + 1)}>
          Обновить сборку
        </Button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <div style={{ width: 220 }}>
            <Input
              value={serialQuery}
              onChange={(e) => setSerialQuery(e.target.value)}
              placeholder="Серийный номер"
              data-assembly-serial-input="true"
            />
          </div>
          <Button variant="ghost" onClick={() => void reserveBySerial()}>
            Зарезервировать по номеру
          </Button>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ width: 240 }}>
            <Input
              value={partQuery}
              onChange={(e) => setPartQuery(e.target.value)}
              placeholder="Номенклатура (название или код)"
            />
          </div>
          <div style={{ width: 80 }}>
            <Input value={partQty} onChange={(e) => setPartQty(e.target.value)} placeholder="Кол-во" />
          </div>
          <Button variant="ghost" onClick={() => void searchNomenclature()}>
            Найти деталь
          </Button>
        </div>
      </div>

      {partMatches.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {partMatches.map((item) => (
            <Button key={item.id} variant="ghost" onClick={() => void reserveQuantitative(item)}>
              {item.name}{item.code ? ' (' + item.code + ')' : ''}
            </Button>
          ))}
        </div>
      ) : null}

      {status ? (
        <div style={{ fontSize: 12, color: status.startsWith('Ошибка') ? '#dc2626' : '#475569' }}>{status}</div>
      ) : null}

      <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
        <thead>
          <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0' }}>
            <th style={{ padding: '3px 6px' }}>Деталь</th>
            <th style={{ padding: '3px 6px' }}>Серийный номер</th>
            <th style={{ padding: '3px 6px' }}>Кол-во</th>
            <th style={{ padding: '3px 6px' }}>Статус</th>
            <th style={{ padding: '3px 6px' }}>Добавлено</th>
            <th style={{ padding: '3px 6px' }}>Действия</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => (
            <tr
              key={line.id}
              data-assembly-line={line.id}
              data-assembly-status={line.status}
              data-assembly-instance={line.partInstanceId ?? ''}
              data-assembly-serial={line.serialNumber ?? ''}
              style={{ borderBottom: '1px solid #f1f5f9' }}
            >
              <td style={{ padding: '3px 6px' }}>
                {line.nomenclatureName || line.nomenclatureCode || shortId(line.nomenclatureId)}
              </td>
              <td style={{ padding: '3px 6px', fontWeight: 700 }}>{line.serialNumber || '—'}</td>
              <td style={{ padding: '3px 6px' }}>{line.qty}</td>
              <td style={{ padding: '3px 6px' }}>{assemblyLineStatusLabel(line.status)}</td>
              <td style={{ padding: '3px 6px', whiteSpace: 'nowrap' }}>{dayLabel(line.createdAt)}</td>
              <td style={{ padding: '3px 6px' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {line.status === 'reserved' ? (
                    <>
                      <Button variant="primary" onClick={() => void runAction(() => window.matrica.assemblyLines.install(line.id), 'Деталь установлена')}>
                        Установить
                      </Button>
                      <Button variant="ghost" onClick={() => void runAction(() => window.matrica.assemblyLines.cancel(line.id), 'Резерв снят')}>
                        Снять резерв
                      </Button>
                    </>
                  ) : null}
                  {line.status === 'installed' ? (
                    <>
                      <Button variant="ghost" onClick={() => void runAction(() => window.matrica.assemblyLines.uninstall({ lineId: line.id, target: 'in_fund' }), 'Деталь возвращена в ремфонд')}>
                        Снять
                      </Button>
                      <Button variant="ghost" onClick={() => void runAction(() => window.matrica.assemblyLines.uninstall({ lineId: line.id, target: 'scrapped' }), 'Деталь списана в утиль')}>
                        В утиль
                      </Button>
                    </>
                  ) : null}
                  {line.status === 'removed' ? <span style={{ color: '#94a3b8' }}>—</span> : null}
                </div>
              </td>
            </tr>
          ))}
          {lines.length === 0 ? (
            <tr>
              <td colSpan={6} style={{ padding: '8px 6px', color: '#94a3b8' }}>
                Пока ничего не добавлено. Найдите деталь по серийному номеру или по номенклатуре.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

function EngineVisitCardView(props: {

  visit: EngineVisitRecord;
  visitsOfEngine: EngineVisitRecord[];
  contractNames: Record<string, string>;
  customerNames: Record<string, string>;
  onBack: () => void;
  onSelectVisit: (id: string) => void;
  onOpenEngine: (id: string) => void;
}): React.JSX.Element {
  const { visit } = props;
  const [reclamation, setReclamation] = useState<EngineReclamationDto | null>(null);
  const [feed, setFeed] = useState<EngineHistoryFeedItem[]>([]);
  const [status, setStatus] = useState('');

  const loadHistory = useCallback(async () => {
    setStatus('');
    setReclamation(null);
    setFeed([]);
    try {
      if (visit.kind === 'reclamation') {
        const res = await window.matrica.engineReclamations.list(visit.engineId).catch(() => null);
        if (res && res.ok) {
          const queueNo = Math.max(1, Number(visit.seq ?? 0) - 1);
          const row = (res.rows ?? []).find((r) => Number(r.queueNo) === queueNo) ?? null;
          setReclamation(row);
        }
      }
      try {
        const ops = await window.matrica.operations.list(visit.engineId);
        setFeed(buildEngineHistoryFeed(Array.isArray(ops) ? ops : []));
      } catch (e) {
        setStatus('История ремонта недоступна: ' + String(e));
      }
    } catch (e) {
      setStatus('Ошибка загрузки карточки заезда: ' + String(e));
    }
  }, [visit.engineId, visit.kind, visit.seq]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const feedByVisit = useMemo(
    () => splitEngineHistoryByVisitRecords(props.visitsOfEngine, feed),
    [props.visitsOfEngine, feed],
  );
  const items = feedByVisit.get(visit.id) ?? [];

  const contractLabel = visit.contractId
    ? props.contractNames[visit.contractId] ?? shortId(visit.contractId)
    : '—';
  const customerLabel = visit.customerId
    ? props.customerNames[visit.customerId] ?? shortId(visit.customerId)
    : '—';

  return (
    <div data-engine-visit-card={visit.id} data-visit-kind={visit.kind} style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <Button variant="ghost" onClick={props.onBack}>
          ← К списку заездов
        </Button>
        <Button variant="ghost" onClick={() => props.onOpenEngine(visit.engineId)}>
          Открыть карточку двигателя
        </Button>
        {status ? <span style={{ fontSize: 13, color: '#dc2626' }}>{status}</span> : null}
      </div>

      <div>
        <h2 style={{ margin: '0 0 4px' }} data-engine-visit-title>
          Заезд {visit.seq} · {engineVisitKindLabel(visit.kind)}
        </h2>
        <div style={{ fontSize: 14, color: '#334155' }}>
          Двигатель: <b>{visit.engineNumber || '—'}</b>
          {visit.engineBrand ? ' · ' + visit.engineBrand : ''}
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
          background: visit.kind === 'reclamation' ? 'rgba(37, 99, 235, 0.06)' : '#f8fafc',
        }}
      >
        <Fact label="Вид заезда">{engineVisitKindLabel(visit.kind)}</Fact>
        <Fact label="Приход">{dayLabel(visit.arrivalDate)}</Fact>
        <Fact label="Отгрузка">{dayLabel(visit.shippingDate)}</Fact>
        <Fact label="Договор">{contractLabel}</Fact>
        <Fact label="Контрагент">{customerLabel}</Fact>
        <Fact label="Накладная прихода">{visit.arrivalInvoice || '—'}</Fact>
        <Fact label="Накладная отгрузки">{visit.shipmentInvoice || '—'}</Fact>
      </div>

      {visit.kind === 'reclamation' ? (
        <div style={{ border: '1px solid #bfdbfe', borderRadius: 10, padding: '10px 14px', background: 'rgba(37, 99, 235, 0.04)' }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Рекламация</div>
          {reclamation ? (
            <div style={{ display: 'grid', gap: 4 }}>
              <Fact label="Заявленный дефект">{reclamation.customerReason || '—'}</Fact>
              <Fact label="Фактический дефект">{reclamation.actualDefect || '—'}</Fact>
              <Fact label="Характер дефекта">{reclamation.defectNature || '—'}</Fact>
              <Fact label="Акт исследования">
                {reclamation.actNumber ? reclamation.actNumber + (reclamation.actDate != null ? ' от ' + dayLabel(reclamation.actDate) : '') : '—'}
              </Fact>
              <Fact label="Комментарий">{reclamation.comment || '—'}</Fact>
            </div>
          ) : (
            <div className="ui-muted" style={{ fontSize: 12 }}>
              Подробности рекламации не загружены (нет связи или данных).
            </div>
          )}
        </div>
      ) : null}

      <VisitAssemblySection visitId={visit.id} />

      <div>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>История ремонта заезда</div>
        {items.length === 0 ? (
          <div className="ui-muted" style={{ fontSize: 12 }}>
            По этому заезду этапов не записано.
          </div>
        ) : (
          <table className="engine-visit-table" style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
            <thead>
              <tr>
                {['Дата', 'Этап', 'Цех', 'Примечание', 'Кто'].map((h) => (
                  <th key={h} style={{ textAlign: 'left', padding: '3px 6px', borderBottom: '1px solid #e2e8f0' }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td style={{ padding: '3px 6px', whiteSpace: 'nowrap' }}>{dayLabel(item.at)}</td>
                  <td style={{ padding: '3px 6px' }}>{item.title}</td>
                  <td style={{ padding: '3px 6px' }}>{item.workshopName || '—'}</td>
                  <td style={{ padding: '3px 6px' }}>{item.note || item.reason || '—'}</td>
                  <td style={{ padding: '3px 6px' }}>{item.by || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {props.visitsOfEngine.length > 1 ? (
        <div>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Заезды этого двигателя</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {props.visitsOfEngine.map((v) => (
              <Button
                key={v.id}
                variant={v.id === visit.id ? 'primary' : 'ghost'}
                onClick={() => props.onSelectVisit(v.id)}
              >
                Заезд {v.seq} · {engineVisitKindLabel(v.kind)}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function EngineVisitsPage(props: { onOpenEngine?: (engineId: string) => void }): React.JSX.Element {
  const [rows, setRows] = useState<EngineVisitRecord[]>([]);
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [contractNames, setContractNames] = useState<Record<string, string>>({});
  const [customerNames, setCustomerNames] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setStatus('');
    try {
      const res = await window.matrica.engineVisits.list();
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

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const types = await window.matrica.admin.entityTypes.list();
        const byCode = new Map(types.map((t) => [String(t.code), String(t.id)]));
        async function loadNames(code: string): Promise<Record<string, string>> {
          const typeId = byCode.get(code);
          if (!typeId) return {};
          try {
            const items = await window.matrica.admin.entities.listByEntityType(typeId);
            const opts = mapEntityRowsToSearchOptions(items as never[]);
            return Object.fromEntries(opts.map((o) => [o.id, o.label]));
          } catch {
            return {};
          }
        }
        const [contracts, customers] = await Promise.all([loadNames('contract'), loadNames('customer')]);
        if (cancelled) return;
        setContractNames(contracts);
        setCustomerNames(customers);
      } catch {
        /* справочники недоступны — покажем короткий id в карточке */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const counts = useMemo(() => {
    const out: Record<KindFilter, number> = { all: rows.length, main: 0, repeat: 0, reclamation: 0 };
    for (const r of rows) if (r.kind === 'main' || r.kind === 'repeat' || r.kind === 'reclamation') out[r.kind] += 1;
    return out;
  }, [rows]);

  const visible = useMemo(() => {
    const byKind = rows.filter((r) => kindFilter === 'all' || r.kind === kindFilter);
    return sortVisitsForList(byKind.filter((r) => visitMatches(r, query)));
  }, [rows, kindFilter, query]);

  const selected = useMemo(() => rows.find((r) => r.id === selectedId) ?? null, [rows, selectedId]);

  const selection = useListSelection(visible.map((r) => r.id));
  const listBehavior = useListBehaviorSettings();
  const [menu, setMenu] = useState<{ x: number; y: number; targetIds: string[]; bulk: boolean } | null>(null);
  const rowById = useMemo(() => new Map(rows.map((r) => [r.id, r] as const)), [rows]);
  const menuRows = menu ? resolveMenuRows(menu.targetIds, rowById) : [];

  const contextColumns = useMemo<ListContextColumn<EngineVisitRecord>[]>(
    () => [
      { title: 'Заезд', value: (r) => String(r.seq) },
      { title: 'Номер', value: (r) => r.engineNumber || '—' },
      { title: 'Марка', value: (r) => r.engineBrand || '—' },
      { title: 'Вид заезда', value: (r) => engineVisitKindLabel(r.kind) },
      { title: 'Приход', value: (r) => dayLabel(r.arrivalDate) },
      { title: 'Отгрузка', value: (r) => dayLabel(r.shippingDate) },
      { title: 'Накладная прихода', value: (r) => r.arrivalInvoice || '—' },
      { title: 'Накладная отгрузки', value: (r) => r.shipmentInvoice || '—' },
    ],
    [],
  );

  function printRows(items: EngineVisitRecord[]) {
    printRowsPreview({
      title: items.length > 1 ? 'Выделенные заезды (' + items.length + ')' : 'Заезд: ' + (items[0]?.engineNumber ?? '(без номера)'),
      sectionTitle: 'Заезды двигателей',
      rows: items,
      columns: contextColumns,
    });
  }

  async function copyRows(items: EngineVisitRecord[]) {
    await copyRowsToClipboard(items, contextColumns);
    setStatus(buildCopyRowsStatus(items.length));
  }

  const openVisitAction: ListActionDeclaration<EngineVisitRecord> = {
    id: 'open-visit',
    label: 'Открыть карточку заезда',
    available: menuRows.length > 0,
    scope: 'single',
    run: (items) => {
      const id = items[0]?.id;
      if (id) setSelectedId(id);
    },
  };

  const openEngineAction: ListActionDeclaration<EngineVisitRecord> = {
    id: 'open-engine-visit',
    label: 'Открыть карточку двигателя',
    available: menuRows.length > 0 && menuRows.every((r) => Boolean(r.engineId)),
    scope: 'single',
    run: (items) => {
      const engineId = items[0]?.engineId;
      if (engineId) props.onOpenEngine?.(engineId);
    },
  };

  if (selected) {
    return (
      <div data-list-root="true" style={{ padding: 16, height: '100%', overflow: 'auto', boxSizing: 'border-box' }}>
        <EngineVisitCardView
          visit={selected}
          visitsOfEngine={sameEngineVisits(rows, selected.engineId)}
          contractNames={contractNames}
          customerNames={customerNames}
          onBack={() => setSelectedId(null)}
          onSelectVisit={(id) => setSelectedId(id)}
          onOpenEngine={(id) => props.onOpenEngine?.(id)}
        />
      </div>
    );
  }

  return (
    <div data-list-root="true" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12, height: '100%', minHeight: 0, boxSizing: 'border-box' }}>
      <div>
        <h2 style={{ margin: '0 0 4px' }}>🧭 Заезды</h2>
        <div style={{ fontSize: 13, color: '#64748b' }}>
          Каждый заезд — отдельная карточка: обычный, повторный или по рекламации. У заезда свои даты,
          договор, контрагент, накладные и история ремонта.
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(Object.keys(FILTER_LABELS) as KindFilter[]).map((id) => (
            <Button key={id} variant={kindFilter === id ? 'primary' : 'ghost'} onClick={() => setKindFilter(id)}>
              {FILTER_LABELS[id]} ({counts[id]})
            </Button>
          ))}
        </div>
        <div style={{ minWidth: 280, flex: '0 1 360px' }}>
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск: номер двигателя, марка, вид заезда, накладная…"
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
              <th style={{ padding: '8px 10px' }}>Заезд</th>
              <th style={{ padding: '8px 10px' }}>Номер</th>
              <th style={{ padding: '8px 10px' }}>Марка</th>
              <th style={{ padding: '8px 10px' }}>Вид заезда</th>
              <th style={{ padding: '8px 10px' }}>Приход</th>
              <th style={{ padding: '8px 10px' }}>Отгрузка</th>
              <th style={{ padding: '8px 10px' }}>Накладные</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr
                key={row.id}
                data-engine-visit-row={row.id}
                data-visit-kind={row.kind}
                data-list-selected={selection.isSelected(row.id) ? 'true' : undefined}
                data-list-row="true"
                data-list-row-key={row.id}
                onClick={() => {
                  selection.onRowPrimaryAction(row.id);
                  setSelectedId(row.id);
                }}
                onContextMenu={(e) => {
                  const result = selection.onRowContextMenu(e, row.id);
                  if (!result.openMenu) return;
                  setMenu({ x: e.clientX, y: e.clientY, targetIds: result.targetIds, bulk: result.bulk });
                }}
                title="Открыть карточку заезда"
                style={{
                  borderBottom: '1px solid #f1f5f9',
                  cursor: 'pointer',
                  background: row.kind === 'reclamation' ? 'rgba(37, 99, 235, 0.05)' : undefined,
                }}
              >
                <td style={{ padding: '8px 10px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{row.seq}</td>
                <td style={{ padding: '8px 10px' }}>{row.engineNumber || '—'}</td>
                <td style={{ padding: '8px 10px' }}>{row.engineBrand || '—'}</td>
                <td style={{ padding: '8px 10px' }}>{engineVisitKindLabel(row.kind)}</td>
                <td style={{ padding: '8px 10px' }}>{dayLabel(row.arrivalDate)}</td>
                <td style={{ padding: '8px 10px' }}>{dayLabel(row.shippingDate)}</td>
                <td style={{ padding: '8px 10px' }}>
                  {row.arrivalInvoice || row.shipmentInvoice
                    ? 'приход ' + (row.arrivalInvoice || '—') + ' · отгрузка ' + (row.shipmentInvoice || '—')
                    : '—'}
                </td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={7} style={{ padding: '16px 10px', color: '#94a3b8', textAlign: 'center' }}>
                  {rows.length === 0
                    ? 'Заездов пока нет: реестр заездов приедет синхронизацией.'
                    : 'Ничего не найдено по этому отбору.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <ListLassoLayer enabled={listBehavior.lasso} onSelect={selection.selectMany} />
      {menu ? (
        <ListContextMenu
          x={menu.x}
          y={menu.y}
          items={buildListContextMenuItems({
            rows: menuRows,
            bulk: menu.bulk,
            getId: (row) => row.id,
            onSelect: selection.toggleSelect,
            onClearSelection: selection.clearSelection,
            hasSelection: selection.selectedCount > 0,
            actions: [
              openVisitAction,
              openEngineAction,
              listPrintAction({ available: true, print: printRows }),
              listCopyAction({ available: true, copy: copyRows }),
            ],
          })}
          onClose={() => setMenu(null)}
        />
      ) : null}

      <div style={{ fontSize: 12, color: '#94a3b8' }}>
        Показано {visible.length} из {rows.length}. Реестр заездов читается из локальной реплики.
      </div>
    </div>
  );
}
