import React, { useEffect, useMemo, useRef, useState } from 'react';

import { canActByPosition, canSignAsDepartmentHead, humanLabel } from '@matricarmz/shared';
import type { SupplyRequestDelivery, SupplyRequestItem, SupplyRequestPayload, WarehouseNomenclatureListItem } from '@matricarmz/shared';

import { Button } from '../components/Button.js';
// Кнопка «ИИваныч» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { EntityReferenceField } from '../components/EntityReferenceField.js';
import { Input } from '../components/Input.js';
import { ListReorderHandle } from '../components/ListReorderHandle.js';
import { useListReorder } from '../hooks/useListReorder.js';
import { SearchSelectWithCreate } from '../components/SearchSelectWithCreate.js';
import { DraggableFieldList } from '../components/DraggableFieldList.js';
import { AttachmentsPanel } from '../components/AttachmentsPanel.js';
import { CardTabs, type CardTab } from '../components/CardTabs.js';

type SupplyRequestCardTab = 'main' | 'items' | 'files';
const SUPPLY_REQUEST_CARD_TABS: CardTab<SupplyRequestCardTab>[] = [
  { key: 'main', label: 'Реквизиты' },
  { key: 'items', label: 'Список товаров' },
  { key: 'files', label: 'Фото и документы' },
];
import { SectionCard } from '../components/SectionCard.js';
import { ListCount } from '../components/ListCount.js';
import { RowNumberCell, RowNumberHeaderCell } from '../components/RowNumberCell.js';
import { keyValueTable, openPrintPreview } from '../utils/printPreview.js';
import { ensureAttributeDefs, orderFieldsByDefs, persistFieldOrder, type AttributeDefRow } from '../utils/fieldOrder.js';
import { formatMoscowDate, formatMoscowDateTime, fromInputDateValue, toInputDateValue } from '../utils/dateUtils.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import { CardActionBar } from '../components/CardActionBar.js';
import { buildCardActions } from '../utils/objectActions.js';
import { useConfirm } from '../components/ConfirmContext.js';
import type { CardCloseActions } from '../cardCloseTypes.js';
import type { SearchSelectOption } from '../components/SearchSelect.js';
import { buildSearchOption, joinOptionHint, joinOptionSearch, mapEntityRowsToSearchOptions } from '../utils/selectOptions.js';
import { runNomenclatureCreateScenario } from '../utils/nomenclatureCreateScenario.js';
import { useDraftWriteGuard } from '../hooks/useDraftWriteGuard.js';
import {
  labelForSupplyRequestCreateKind,
  SUPPLY_REQUEST_LINE_CREATE_PRESETS,
} from './nomenclatureDirectoryPresets.js';

type LinkOpt = SearchSelectOption;

/** Ссылка на строку складской номенклатуры, карточку детали или устаревшие сущности product/service. */
type ProductRefKind = 'nomenclature' | 'part' | 'legacy_product_entity' | 'legacy_service_entity';

type ProductOption = LinkOpt & {
  name: string;
  unit: string;
  refKind: ProductRefKind;
  directoryKind?: string | null;
};

const UI_TYPE_CODE = 'ui_supply_request';

function normalizeForMatch(s: string) {
  return String(s ?? '').trim().toLowerCase();
}

function escapeHtml(s: string) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function statusLabel(s: string): string {
  return humanLabel('supply_request_status', s);
}

function sumDelivered(deliveries: SupplyRequestDelivery[] | undefined): number {
  if (!Array.isArray(deliveries)) return 0;
  return deliveries.reduce((acc, d) => acc + (Number(d?.qty) || 0), 0);
}

function ensureItem(item: SupplyRequestItem | undefined, lineNo: number): SupplyRequestItem {
  return {
    lineNo,
    productId: item?.productId ?? null,
    name: item?.name ?? '',
    qty: Number(item?.qty ?? 0),
    unit: item?.unit ?? '',
    note: item?.note ?? '',
    deliveries: Array.isArray(item?.deliveries) ? item.deliveries : [],
  };
}

function ensureDelivery(d: SupplyRequestDelivery | undefined): SupplyRequestDelivery {
  return {
    deliveredAt: d?.deliveredAt ?? Date.now(),
    qty: Number(d?.qty ?? 0),
    note: d?.note ?? '',
  };
}

function printSupplyRequest(
  p: SupplyRequestPayload,
  departmentLabel: string,
  mode: 'short' | 'full',
  orderedRows?: Array<[string, string]>,
) {
  const items = p.items ?? [];
  const rowsHtml = items
    .map((it, idx) => {
      const delivered = sumDelivered(it.deliveries);
      const remaining = (Number(it.qty) || 0) - delivered;
      const deliveriesHtml = (it.deliveries ?? [])
        .map((d) => {
          const dt = d.deliveredAt ? formatMoscowDate(d.deliveredAt) : '-';
          return `<div>${escapeHtml(dt)}: ${escapeHtml(String(d.qty ?? ''))} ${escapeHtml(it.unit ?? '')}${
            d.note ? ` (${escapeHtml(d.note)})` : ''
          }</div>`;
        })
        .join('');

      if (mode === 'short') {
        return `<tr>
  <td>${idx + 1}</td>
  <td>${escapeHtml(it.name ?? '')}</td>
  <td>${escapeHtml(String(it.qty ?? ''))}</td>
  <td>${escapeHtml(it.unit ?? '')}</td>
  <td>${escapeHtml(it.note ?? '')}</td>
</tr>`;
      }

      return `<tr>
  <td>${idx + 1}</td>
  <td>${escapeHtml(it.name ?? '')}</td>
  <td>${escapeHtml(String(it.qty ?? ''))}</td>
  <td>${escapeHtml(it.unit ?? '')}</td>
  <td>${escapeHtml(it.note ?? '')}</td>
  <td>${escapeHtml(String(delivered))}</td>
  <td>${escapeHtml(String(Math.max(0, remaining)))}</td>
  <td>${deliveriesHtml || '<span class="muted">—</span>'}</td>
</tr>`;
    })
    .join('\n');

  const headName = String(p.signedByHead?.fullName ?? '').trim() || String(p.signedByHead?.username ?? '').trim();
  const headPosition = String(p.signedByHead?.position ?? '').trim();
  const headAt = p.signedByHead?.signedAt ? formatMoscowDateTime(p.signedByHead.signedAt) : '';
  const dirName = String(p.approvedByDirector?.fullName ?? '').trim() || String(p.approvedByDirector?.username ?? '').trim();
  const dirPosition = String(p.approvedByDirector?.position ?? '').trim();
  const dirAt = p.approvedByDirector?.signedAt ? formatMoscowDateTime(p.approvedByDirector.signedAt) : '';
  const supplyName = String(p.acceptedBySupply?.fullName ?? '').trim() || String(p.acceptedBySupply?.username ?? '').trim();
  const supplyPosition = String(p.acceptedBySupply?.position ?? '').trim();
  const supplyAt = p.acceptedBySupply?.signedAt ? formatMoscowDateTime(p.acceptedBySupply.signedAt) : '';

  const footer = `
  <div style="margin-top:18px;">
    <div><b>Подпись начальника цеха:</b> _______________ ([Ф.И.О начальника цеха или подразделения]) ${escapeHtml(headName)} ${
      headPosition ? `(${escapeHtml(headPosition)})` : ''
    } ${escapeHtml(headAt)}</div>
    <div style="margin-top:8px;"><b>К исполнению. Подпись директора:</b> __________________ ([Ф.И.О директора завода или исполняющего обязанности директора]) ${escapeHtml(
      dirName,
    )} ${dirPosition ? `(${escapeHtml(dirPosition)})` : ''} ${escapeHtml(dirAt)}</div>
    <div style="margin-top:8px;"><b>Принято снабжением:</b> _______________________ ([Ф.И.О начальника снабжения]) ${escapeHtml(
      supplyName,
    )} ${supplyPosition ? `(${escapeHtml(supplyPosition)})` : ''} ${escapeHtml(
      supplyAt,
    )}</div>
  </div>`;

  const mainHtml =
    orderedRows && orderedRows.length > 0
      ? keyValueTable(orderedRows)
      : `
        <div><b>Дата составления:</b> ${escapeHtml(formatMoscowDate(p.compiledAt))}</div>
        <div><b>Статус:</b> ${escapeHtml(statusLabel(p.status))}</div>
        <div><b>Подразделение:</b> ${escapeHtml(departmentLabel || p.departmentId || '-')}</div>
        <div><b>Описание:</b> ${escapeHtml(p.title || '-')}</div>
      `;
  const headHtml =
    mode === 'short'
      ? `<tr>
  <th>№</th>
  <th>Товар</th>
  <th>Кол-во</th>
  <th>Ед.</th>
  <th>Примечание</th>
</tr>`
      : `<tr>
  <th>№</th>
  <th>Товар</th>
  <th>Кол-во</th>
  <th>Ед.</th>
  <th>Примечание</th>
  <th>Привезено</th>
  <th>Осталось</th>
  <th>Факт поставок</th>
</tr>`;
  const emptyRow =
    mode === 'short'
      ? '<tr><td colspan="5" class="muted">Нет товаров</td></tr>'
      : '<tr><td colspan="8" class="muted">Нет товаров</td></tr>';
  const itemsHtml = `<table>
  <thead>${headHtml}</thead>
  <tbody>${rowsHtml || emptyRow}</tbody>
</table>`;

  openPrintPreview({
    title: `Заявка ${p.requestNumber}`,
    ...(p.compiledAt ? { subtitle: `Дата: ${formatMoscowDate(p.compiledAt)}` } : {}),
    sections: [
      { id: 'main', title: 'Основное', html: mainHtml },
      { id: 'items', title: 'Товары', html: itemsHtml },
      { id: 'sign', title: 'Подписи', html: footer },
    ],
  });
}

// Phase 3d: cardType key for this editor's recovery drafts (window.matrica.drafts.*).
const SUPPLY_REQUEST_DRAFT_TYPE = 'supply_request';

/**
 * ФАКТИЧЕСКИЕ ПОСТАВКИ позиции заявки — отдельный список внутри позиции.
 *
 * Отдельный компонент, а не часть карточки: у каждой позиции СВОЙ список поставок,
 * и у каждого списка — своя граница перетаскивания (перетаскивание поставки в одной
 * позиции не должно целить в поставки другой). Список поставок — по общему киту
 * (промт КАРМАНА #67), как и всё остальное.
 */
function SupplyRequestDeliveries(props: {
  deliveries: SupplyRequestDelivery[];
  canEdit: boolean;
  /** Ключ строки поставки для React. */
  rowKey: (index: number) => string;
  onChange: (deliveries: SupplyRequestDelivery[]) => void;
  onRemove: (index: number) => void;
  children: (row: SupplyRequestDelivery, index: number) => React.ReactNode;
}) {
  const reorder = useListReorder({
    rows: props.deliveries,
    canReorder: props.canEdit,
    onReorder: (rows) => props.onChange(rows),
  });

  return (
    <div ref={reorder.scopeRef}>
      {props.deliveries.map((d, di) => (
        <div
          key={props.rowKey(di)}
          // Маркер строки для кита перестановки (промт КАРМАНА #67).
          data-list-row="true"
          data-list-row-key={reorder.keys[di] ?? ''}
          style={{
            display: 'grid',
            gridTemplateColumns: props.canEdit ? '160px 120px 1fr auto' : '160px 120px 1fr',
            gap: 10,
            alignItems: 'center',
            marginBottom: 6,
            ...reorder.rowStyle(reorder.keys[di] ?? ''),
          }}
          onDragOver={reorder.onDragOver}
          onDrop={reorder.onDrop}
        >
          {props.children(d, di)}
          {props.canEdit ? (
            <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              <ListReorderHandle
                {...reorder.handleProps(reorder.keys[di] ?? '', { label: `поставка ${di + 1}` })}
              />
              <Button variant="ghost" onClick={() => props.onRemove(di)}>
                Удалить
              </Button>
            </div>
          ) : (
            <div />
          )}
        </div>
      ))}
    </div>
  );
}

export function SupplyRequestDetailsPage(props: {
  id: string;
  /** Phase 2 (deferred-create): seed for a freshly-created, not-yet-saved request. The operations
   * row does not exist yet; the first save materializes it (number assigned then). */
  initialPayload?: SupplyRequestPayload;
  canEdit: boolean;
  canSign: boolean;
  canApprove: boolean;
  canAccept: boolean;
  canFulfill: boolean;
  canPrint: boolean;
  canViewMasterData: boolean;
  canEditMasterData: boolean;
  canViewFiles: boolean;
  canUploadFiles: boolean;
  userPosition?: string | null;
  userRole?: string | null;
  userDepartmentId?: string | null;
  onOpenProduct?: (productId: string) => void;
  onOpenService?: (serviceId: string) => void;
  onOpenNomenclature?: (nomenclatureId: string) => void;
  onOpenPart?: (partId: string) => void;
  onOpenStockDocument?: (documentId: string) => void;
  onClose: () => void;
  registerCardCloseActions?: (actions: CardCloseActions | null) => void;
  requestClose?: () => void;
}) {
  const { confirm: confirmModal, pickChoice, promptText } = useConfirm();
  const [payload, setPayload] = useState<SupplyRequestPayload | null>(null);
  const [saveStatus, setSaveStatus] = useState<string>('');
  const [activeTab, setActiveTab] = useState<SupplyRequestCardTab>('main');
  const [expandedLine, setExpandedLine] = useState<number | null>(null);

  const [linkLists, setLinkLists] = useState<Record<string, LinkOpt[]>>({});
  const typeIdByCode = useRef<Record<string, string>>({});
  const [productOptions, setProductOptions] = useState<ProductOption[]>([]);
  const [unitOptions, setUnitOptions] = useState<LinkOpt[]>([]);
  const [uiTypeId, setUiTypeId] = useState<string>('');
  const [uiDefs, setUiDefs] = useState<AttributeDefRow[]>([]);
  const [coreDefsReady, setCoreDefsReady] = useState(false);

  const lastSavedJson = useRef<string>('');
  const initialSessionJson = useRef<string>('');
  const sessionHadChanges = useRef<boolean>(false);
  const payloadRef = useRef<SupplyRequestPayload | null>(null);
  const itemRowKeysRef = useRef<string[]>([]);
  // Phase 3d: debounced recovery-draft autosave (same engine as the work-order pilot).
  // draftTimerRef debounces writes; draftRestoredRef makes the open-time restore run
  // once per card mount (an explicit reset reloads the committed payload instead).
  const draftTimerRef = useRef<number | null>(null);
  const draftRestoredRef = useRef(false);
  const { guardDraftWrite, clearDraftSafely } = useDraftWriteGuard();

  function buildDraftTitle(p: SupplyRequestPayload): string {
    const num = String(p.requestNumber ?? '').trim();
    return `Заявка ${num || '(новая)'}${p.title?.trim() ? ` — ${p.title.trim()}` : ''}`;
  }

  async function saveDraftNow(p: SupplyRequestPayload, kind: 'recovery' | 'explicit' = 'recovery') {
    if (!props.canEdit) return false;
    return guardDraftWrite(async () => {
      try {
        const r = await window.matrica.drafts.save({
          cardType: SUPPLY_REQUEST_DRAFT_TYPE,
          cardId: props.id,
          kind,
          title: buildDraftTitle(p),
          payloadJson: JSON.stringify(p),
          baseUpdatedAt: null,
        });
        return Boolean(r?.ok);
      } catch {
        // autosave is best-effort — a write failure must never block editing
        return false;
      }
    });
  }

  function cancelPendingDraftSave() {
    if (draftTimerRef.current != null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
  }

  async function clearDraft() {
    // Порядок снятия черновика — общий (`useDraftWriteGuard.clearDraftSafely`):
    // сессия чистая → таймер автосейва снят → дождались записей в полёте → сняли
    // черновик. Иначе поздний автосейв воскресит черновик, и он снова появится в
    // панели «Черновики» после сохранения карточки (инцидент 03.12.2026).
    await clearDraftSafely({
      markSessionClean: () => {
        sessionHadChanges.current = false;
      },
      cancelTimer: cancelPendingDraftSave,
      clear: () => window.matrica.drafts.clear({ cardType: SUPPLY_REQUEST_DRAFT_TYPE, cardId: props.id }),
    });
  }

  function makeRowKey() {
    return `supply-request-item-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  }

  function syncItemRowKeys(items: SupplyRequestItem[]) {
    const current = itemRowKeysRef.current.slice(0, items.length);
    while (current.length < items.length) current.push(makeRowKey());
    itemRowKeysRef.current = current;
  }

  async function load() {
    setSaveStatus('Загрузка…');
    const r = await window.matrica.supplyRequests.get(props.id);
    // Phase 2 (deferred-create): no row yet for a freshly-created request → seed from
    // initialPayload. Empty & untouched → не dirty → закрытие не материализует строку.
    const seed = r.ok ? r.payload : props.initialPayload ?? null;
    // Phase 3d: an unsaved snapshot (crash / forced close / «оставить черновик») wins over
    // the committed copy; for a never-materialized new request it IS the seed (first save
    // materializes the row + number). Once per card mount (draftRestoredRef) so an explicit
    // reset reloads the committed payload instead of re-reviving the draft.
    let draft: SupplyRequestPayload | null = null;
    if (props.canEdit && !draftRestoredRef.current) {
      try {
        const d = await window.matrica.drafts.get({ cardType: SUPPLY_REQUEST_DRAFT_TYPE, cardId: props.id });
        if (d.ok && d.draft?.payloadJson) draft = JSON.parse(d.draft.payloadJson) as SupplyRequestPayload;
      } catch {
        // corrupt/absent draft → fall back to the committed payload
      }
    }
    const effective = draft ?? seed;
    if (!effective) {
      setSaveStatus(`Ошибка: ${r.ok ? 'нет данных' : r.error}`);
      return;
    }
    setPayload(effective);
    payloadRef.current = effective;
    syncItemRowKeys(effective.items ?? []);
    const json = JSON.stringify(seed ?? effective);
    lastSavedJson.current = json;
    initialSessionJson.current = json;
    sessionHadChanges.current = draft != null;
    if (draft) draftRestoredRef.current = true;
    setSaveStatus('');
  }

  async function loadLinkLists() {
    if (!props.canViewMasterData) return;
    const types = await window.matrica.admin.entityTypes.list();
    typeIdByCode.current = Object.fromEntries(types.map((t) => [String(t.code), String(t.id)]));
    const typeIdByCodeMap = new Map(types.map((t) => [t.code, t.id] as const));
    let uiTypeId = typeIdByCodeMap.get(UI_TYPE_CODE) ?? '';
    if (!uiTypeId && props.canEditMasterData) {
      const created = await window.matrica.admin.entityTypes.upsert({ code: UI_TYPE_CODE, name: 'UI: Заявка в снабжение' });
      if (created?.ok && created?.id) uiTypeId = String(created.id);
    }
    if (uiTypeId) {
      setUiTypeId(String(uiTypeId));
      const defs = await window.matrica.admin.attributeDefs.listByEntityType(String(uiTypeId));
      setUiDefs(defs as AttributeDefRow[]);
      setCoreDefsReady(false);
    }
    async function loadType(code: string, key: string) {
      const tid = typeIdByCodeMap.get(code);
      if (!tid) return;
      const rows = await window.matrica.admin.entities.listByEntityType(tid);
      const opts = mapEntityRowsToSearchOptions(rows);
      setLinkLists((p) => ({
        ...p,
        [key]: opts,
      }));
    }
    await loadType('department', 'departmentId');

    const items: ProductOption[] = [];

    const nomKinds = ['part', 'tool', 'good', 'service'] as const;
    for (const dk of nomKinds) {
      const res = await window.matrica.warehouse.nomenclatureList({ directoryKind: dk, limit: 3000 });
      if (!res?.ok) continue;
      for (const row of res.rows ?? []) {
        const wr = row as WarehouseNomenclatureListItem;
        const name = String(wr.name ?? '').trim();
        if (!name) continue;
        const id = String(wr.id ?? '').trim();
        if (!id) continue;
        const unit = String(wr.unitName ?? '').trim();
        const dkNorm = String(wr.directoryKind ?? dk).trim().toLowerCase();
        const kindLabel = labelForSupplyRequestCreateKind(dkNorm);
        const label = dkNorm === 'service' ? `${name} (услуга)` : name;
        items.push({
          ...buildSearchOption({
            id,
            label,
            hintText: joinOptionHint([kindLabel, unit && `Ед. ${unit}`]),
            searchText: joinOptionSearch([name, id, dkNorm, unit, kindLabel, 'услуга', 'товар', 'деталь', 'инструмент', wr.code ?? '']),
          }),
          name,
          unit,
          refKind: 'nomenclature',
          directoryKind: dkNorm,
        });
      }
    }

    const productTid = typeIdByCodeMap.get('product');
    if (productTid) {
      const rows = await window.matrica.admin.entities.listByEntityType(productTid);
      rows.forEach((r: any) => {
        const name = String(r.displayName ?? '').trim();
        if (!name) return;
        const id = String(r.id);
        if (items.some((x) => x.id === id)) return;
        items.push({
          ...buildSearchOption({
            id,
            label: `${name} (справочник: товар)`,
            hintText: 'Устаревшая сущность product',
            searchText: joinOptionSearch([name, r.id, r.searchText, 'product', 'товар']),
          }),
          name,
          unit: '',
          refKind: 'legacy_product_entity',
          directoryKind: null,
        });
      });
    }
    const serviceRows = await window.matrica.admin.services.list().catch(() => []);
    serviceRows.forEach((r) => {
      const name = String(r.name ?? '').trim();
      if (!name) return;
      const id = String(r.id);
      if (items.some((x) => x.id === id)) return;
      items.push({
        ...buildSearchOption({
          id,
          label: `${name} (услуга, справочник)`,
          hintText: 'Устаревшая сущность service',
          searchText: joinOptionSearch([name, id, 'услуга', 'service']),
        }),
        name,
        unit: '',
        refKind: 'legacy_service_entity',
        directoryKind: null,
      });
    });

    const knownIds = new Set(items.map((x) => x.id));
    for (const it of payloadRef.current?.items ?? []) {
      const pid = it.productId ? String(it.productId).trim() : '';
      if (!pid || knownIds.has(pid)) continue;
      // Phase 3 Stage F: part fields come from directory_parts (part id == nomenclature id),
      // not parts.get — name from the part-spec (every part has a directory row), unit from the
      // nomenclature row (same source the refKind='nomenclature' branch below already uses).
      const sp = await window.matrica.warehouse.nomenclaturePartSpecGet({ nomenclatureId: pid });
      if (!sp?.ok || !sp.name) continue;
      knownIds.add(pid);
      const partName = String(sp.name ?? '').trim() || `Деталь ${pid.slice(0, 8)}…`;
      const nl = await window.matrica.warehouse.nomenclatureList({ id: pid, limit: 1 }).catch(() => null);
      const unit = nl?.ok && nl.rows?.[0]
        ? String((nl.rows[0] as WarehouseNomenclatureListItem).unitName ?? '').trim()
        : '';
      items.push({
        ...buildSearchOption({
          id: pid,
          label: partName,
          hintText: joinOptionHint(['Деталь (карточка детали)', unit && `Ед. ${unit}`]),
          searchText: joinOptionSearch([partName, pid, 'part', 'деталь', unit]),
        }),
        name: partName,
        unit,
        refKind: 'part',
        directoryKind: 'part',
      });
    }

    items.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
    setProductOptions(items);

    const unitTypeId = typeIdByCodeMap.get('unit');
    if (unitTypeId) {
      const rows = await window.matrica.admin.entities.listByEntityType(String(unitTypeId));
      setUnitOptions(mapEntityRowsToSearchOptions(rows));
    } else {
      setUnitOptions([]);
    }
  }

  useEffect(() => {
    void load();
    void loadLinkLists();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot card load keyed on the opened request id; load()/loadLinkLists() are re-created every render, and re-running them would refetch the whole nomenclature and overwrite the user's in-progress edits with the committed payload
  }, [props.id]);

  useEffect(() => {
    if (!props.canEditMasterData || !uiTypeId || uiDefs.length === 0 || coreDefsReady) return;
    const desired = [
      { code: 'request_number', name: 'Номер заявки', dataType: 'text', sortOrder: 10 },
      { code: 'compiled_at', name: 'Дата составления', dataType: 'date', sortOrder: 20 },
      { code: 'status', name: 'Статус', dataType: 'text', sortOrder: 30 },
      { code: 'title', name: 'Описание', dataType: 'text', sortOrder: 40 },
      { code: 'department_id', name: 'Подразделение', dataType: 'link', sortOrder: 50, metaJson: JSON.stringify({ linkTargetTypeCode: 'department' }) },
    ];
    void ensureAttributeDefs(uiTypeId, desired, uiDefs).then((next) => {
      if (next.length !== uiDefs.length) setUiDefs(next);
      setCoreDefsReady(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot core-def bootstrap per loaded card; `uiDefs.length` is the deliberate trigger, depending on the `uiDefs` array identity would re-fire the attribute-def write on every setUiDefs (e.g. field reorder)
  }, [props.canEditMasterData, uiTypeId, uiDefs.length, coreDefsReady]);

  useEffect(() => {
    if (!payload || productOptions.length === 0) return;
    let changed = false;
    const items = (payload.items ?? []).map((it) => {
      if (it.productId) return it;
      const match = productOptions.find((p) => normalizeForMatch(p.name) === normalizeForMatch(String(it.name ?? '')));
      if (!match) return it;
      changed = true;
      return {
        ...it,
        productId: match.id,
        name: match.name,
        unit: it.unit || match.unit || '',
      };
    });
    if (changed || payload.version !== 2) scheduleSave({ ...payload, version: 2, items }, false);
  }, [payload, productOptions]);

  async function enrichUnitIfMissing(optionId: string) {
    const opt = productOptions.find((p) => p.id === optionId);
    if (!opt || (opt.unit && opt.unit.trim())) return opt;
    try {
      let unit = '';
      let dkForLabel = String(opt.directoryKind ?? '').trim().toLowerCase();

      if (opt.refKind === 'nomenclature' || opt.refKind === 'part') {
        // Phase 3 Stage F: parts resolve unit from the nomenclature row (part id ==
        // nomenclature id), the same path as nomenclature — no parts.get.
        const res = await window.matrica.warehouse.nomenclatureList({ id: optionId, limit: 1 });
        if (res?.ok && res.rows?.[0]) {
          const row = res.rows[0] as WarehouseNomenclatureListItem;
          unit = String(row.unitName ?? '').trim();
          dkForLabel = String(row.directoryKind ?? dkForLabel).trim().toLowerCase();
        }
      } else if (opt.refKind === 'legacy_service_entity') {
        const replica = await window.matrica.admin.services.get(optionId).catch(() => null);
        unit = String(replica?.unit ?? '').trim();
      } else if (opt.refKind === 'legacy_product_entity') {
        const details = await window.matrica.admin.entities.get(optionId);
        unit = String((details as { attributes?: { unit?: string } })?.attributes?.unit ?? '').trim();
      }

      if (!unit) return opt;

      const kindLabel =
        opt.refKind === 'legacy_service_entity'
          ? 'Услуга (справочник)'
          : opt.refKind === 'legacy_product_entity'
            ? 'Товар (справочник)'
            : labelForSupplyRequestCreateKind(dkForLabel);
      const nextOptions = productOptions.map((p) => {
        if (p.id !== optionId) return p;
        const hintText = joinOptionHint([kindLabel, unit && `Ед. ${unit}`]);
        const searchText = joinOptionSearch([p.name, p.id, p.refKind, dkForLabel, unit]);
        return {
          ...p,
          unit,
          ...(hintText ? { hintText } : {}),
          ...(searchText ? { searchText } : {}),
        };
      });
      setProductOptions(nextOptions);
      const hintText = joinOptionHint([kindLabel, unit && `Ед. ${unit}`]);
      const searchText = joinOptionSearch([opt.name, opt.id, opt.refKind, dkForLabel, unit]);
      return {
        ...opt,
        unit,
        ...(hintText ? { hintText } : {}),
        ...(searchText ? { searchText } : {}),
      };
    } catch {
      return opt;
    }
  }

  async function createMasterDataItem(typeCode: string, label: string): Promise<string | null> {
    if (!props.canEditMasterData) return null;
    const typeId = typeIdByCode.current[typeCode];
    if (!typeId) return null;
    const created = await window.matrica.admin.entities.create(typeId);
    if (!created.ok || !created.id) return null;
    const attrByType: Record<string, string> = {
      department: 'name',
      product: 'name',
      service: 'name',
      unit: 'name',
    };
    const attr = attrByType[typeCode] ?? 'name';
    await window.matrica.admin.entities.setAttr(created.id, attr, label);
    await loadLinkLists();
    return created.id;
  }

  function updateRequestItem(
    index: number,
    updater: (current: SupplyRequestItem) => SupplyRequestItem,
    markSessionChange = true,
  ) {
    const currentPayload = payloadRef.current;
    if (!currentPayload) return;
    const items = [...(currentPayload.items ?? [])];
    items[index] = updater(ensureItem(items[index], index + 1));
    scheduleSave({ ...currentPayload, items }, markSessionChange);
  }

  function replaceRequestItems(items: SupplyRequestItem[], options?: { rowKeys?: string[]; markSessionChange?: boolean }) {
    const currentPayload = payloadRef.current;
    if (!currentPayload) return;
    const normalized = items.map((item, idx) => ({ ...ensureItem(item, idx + 1), lineNo: idx + 1 }));
    itemRowKeysRef.current = options?.rowKeys?.slice(0, normalized.length) ?? itemRowKeysRef.current.slice(0, normalized.length);
    syncItemRowKeys(normalized);
    scheduleSave({ ...currentPayload, items: normalized }, options?.markSessionChange ?? true);
  }

  /**
   * ПОЗИЦИИ ЗАЯВКИ — по общему киту (промт КАРМАНА #67).
   *
   * Ключи строк (`itemRowKeysRef`) переставляются по ТОЙ ЖЕ перестановке, что и строки:
   * ключ — это React-ключ строки, и разъехавшийся ключ означал бы, что React перепутал
   * строки при следующей перерисовке (значение из одной строки появлялось бы в другой).
   */
  const itemsReorder = useListReorder({
    rows: payload?.items ?? [],
    canReorder: props.canEdit,
    onReorder: (rows, order) => {
      const currentPayload = payloadRef.current;
      if (!currentPayload) return;
      const rowKeys = order
        .map((key) => itemRowKeysRef.current[Number(key)])
        .filter((key): key is string => Boolean(key));
      setExpandedLine(null);
      replaceRequestItems(rows, { rowKeys });
    },
  });

  function removeRequestItem(index: number) {
    const currentPayload = payloadRef.current;
    if (!currentPayload) return;
    const items = [...(currentPayload.items ?? [])];
    const rowKeys = [...itemRowKeysRef.current];
    if (index < 0 || index >= items.length) return;
    items.splice(index, 1);
    rowKeys.splice(index, 1);
    setExpandedLine((current) => {
      if (current == null) return current;
      if (current === index) return null;
      return current > index ? current - 1 : current;
    });
    replaceRequestItems(items, { rowKeys });
  }

  async function confirmRemoveRequestItem(index: number) {
    const currentPayload = payloadRef.current;
    if (!currentPayload) return;
    const cur = currentPayload.items?.[index];
    const lineNo = cur?.lineNo ?? index + 1;
    const label = (cur?.name?.trim() || cur?.productId || 'без названия').slice(0, 160);
    const ok = await confirmModal({
      detail: `Будет удалена строка №${lineNo} из заявки №${String(currentPayload.requestNumber ?? '').trim() || props.id}: «${label}».`,
    });
    if (!ok) return;
    removeRequestItem(index);
  }

  async function saveNow(next: SupplyRequestPayload): Promise<boolean> {
    if (!props.canEdit) return false;
    try {
      setSaveStatus('Сохраняю…');
      // Cancel any pending autosave so it can't re-write the draft after the commit clears it.
      if (draftTimerRef.current != null) {
        window.clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
      const r = await window.matrica.supplyRequests.update({ id: props.id, payload: next });
      if (!r.ok) {
        setSaveStatus(`Ошибка: ${r.error}`);
        return false;
      }
      // A commit supersedes the recovery snapshot — drop it. A later edit re-arms autosave.
      await clearDraft();
      // Phase 2: the first save materializes the row and assigns the number — reflect it so the
      // card shows the real «Z-…» instead of «новая».
      if (r.requestNumber && next.requestNumber !== r.requestNumber) {
        const materialized = { ...next, requestNumber: r.requestNumber };
        setPayload(materialized);
        payloadRef.current = materialized;
        lastSavedJson.current = JSON.stringify(materialized);
      } else {
        lastSavedJson.current = JSON.stringify(next);
      }
      setSaveStatus('Сохранено');
      setTimeout(() => setSaveStatus(''), 700);
      return true;
    } catch (e) {
      setSaveStatus(`Ошибка: ${String(e)}`);
      return false;
    }
  }

  async function saveAllAndClose(): Promise<boolean> {
    if (payload) {
      if (!(await saveNow(payload))) return false;
    }
    sessionHadChanges.current = false;
    return true;
  }

  /**
   * Смена статуса с flush (аудит кнопок 10.10.2026): setPayload(r.payload) поверх
   * несохранённых правок терял грязное. Сначала коммитим локальное, потом переходим;
   * провал коммита — стоп, статус не меняем.
   */
  async function transitionWithFlush(action: string) {
    if (sessionHadChanges.current && payloadRef.current) {
      if (!(await saveNow(payloadRef.current))) return;
    }
    const r = await window.matrica.supplyRequests.transition({ id: props.id, action });
    if (!r.ok) {
      setSaveStatus(`Ошибка: ${r.error}`);
      return;
    }
    setPayload(r.payload);
    payloadRef.current = r.payload;
    lastSavedJson.current = JSON.stringify(r.payload);
    sessionHadChanges.current = false;
  }

  async function handleDelete() {
    try {
      setSaveStatus('Удаление…');
      const r = await window.matrica.supplyRequests.delete(props.id);
      if (!r.ok) {
        setSaveStatus(`Ошибка: ${r.error ?? 'unknown'}`);
        return;
      }
      setSaveStatus('Удалено');
      setTimeout(() => setSaveStatus(''), 900);
      props.onClose();
    } catch (e) {
      setSaveStatus(`Ошибка: ${String(e)}`);
    }
  }

  function scheduleSave(next: SupplyRequestPayload, markSessionChange = true) {
    setPayload(next);
    payloadRef.current = next;
    if (!markSessionChange) return;
    const json = JSON.stringify(next);
    if (initialSessionJson.current && json !== initialSessionJson.current) sessionHadChanges.current = true;
  }

  function diffSummaryRu(initial: any, cur: any): { fieldsChanged: string[]; summaryRu: string } {
    const fields: string[] = [];
    const push = (field: string, ru: string, a: any, b: any) => {
      const av = a == null ? '' : String(a);
      const bv = b == null ? '' : String(b);
      if (av !== bv) fields.push(ru);
    };
    push('title', 'Описание', initial?.title, cur?.title);
    push('status', 'Статус', initial?.status, cur?.status);
    push('departmentId', 'Подразделение', initial?.departmentId, cur?.departmentId);
    const itemsA = Array.isArray(initial?.items) ? initial.items : [];
    const itemsB = Array.isArray(cur?.items) ? cur.items : [];
    if (itemsA.length !== itemsB.length) fields.push('Товары');
    const summaryRu = fields.length ? `Изменил: ${fields.join(', ')}` : 'Без изменений';
    return { fieldsChanged: fields, summaryRu };
  }

  async function auditEditDone(p: SupplyRequestPayload | null) {
    try {
      if (!p) return;
      if (!sessionHadChanges.current) return;
      const initial = initialSessionJson.current ? JSON.parse(initialSessionJson.current) : null;
      const diff = diffSummaryRu(initial, p);
      if (!diff.fieldsChanged.length) return;
      await window.matrica.audit.add({
        action: 'ui.supply_request.edit_done',
        entityId: String(p.operationId ?? props.id),
        tableName: 'operations',
        payload: {
          operationId: String(p.operationId ?? props.id),
          requestNumber: p.requestNumber,
          title: p.title ?? '',
          status: p.status,
          departmentId: p.departmentId ?? '',
          fieldsChanged: diff.fieldsChanged,
          summaryRu: diff.summaryRu,
        },
      });
      sessionHadChanges.current = false;
      initialSessionJson.current = JSON.stringify(p);
    } catch {
      // ignore audit failures
    }
  }

  useEffect(() => {
    return () => {
      void auditEditDone(payloadRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount-only audit flush; auditEditDone is re-created every render, so depending on it would run the cleanup and write an «edit_done» audit record on every render
  }, []);

  // Phase 3d: debounced recovery-draft autosave. Fires ~1.5s after the last edit while the
  // card is dirty & editable; each new edit cancels the pending write (true debounce). The
  // snapshot persists to card_drafts (synced, owner-private) so a crash / forced close /
  // «оставить черновик» leaves the unsaved work recoverable on next start.
  useEffect(() => {
    if (!props.canEdit || !payload || !sessionHadChanges.current) return;
    const snapshot = payload;
    const timer = window.setTimeout(() => {
      void saveDraftNow(snapshot);
    }, 1500);
    draftTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (draftTimerRef.current === timer) draftTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the 1.5s debounce must restart only on an actual payload edit; saveDraftNow is re-created every render, so depending on it would re-arm the timer on every render and the autosave would never fire
  }, [payload, props.canEdit]);

  useEffect(() => {
    if (!props.registerCardCloseActions) return;
    props.registerCardCloseActions({
      isDirty: () => sessionHadChanges.current,
      saveAndClose: async () => {
        if (!(await saveAllAndClose())) throw new Error('сохранение не удалось — панель оставлена открытой');
      },
      reset: async () => {
        sessionHadChanges.current = false;
        if (draftTimerRef.current != null) {
          window.clearTimeout(draftTimerRef.current);
          draftTimerRef.current = null;
        }
        await clearDraft();
        await load();
      },
      closeWithoutSave: () => {
        sessionHadChanges.current = false;
        void clearDraft();
      },
      keepDraft: async () => {
        if (draftTimerRef.current != null) {
          window.clearTimeout(draftTimerRef.current);
          draftTimerRef.current = null;
        }
        if (payload && props.canEdit) await saveDraftNow(payload);
        sessionHadChanges.current = false;
      },
      copyToNew: async () => {
        const r = await window.matrica.supplyRequests.create();
        if (r?.ok && r.id && payload) {
          const copy = { ...payload, id: r.id, requestNumber: '', status: 'draft' as const };
          await window.matrica.supplyRequests.update({ id: r.id, payload: copy });
        }
      },
    });
    return () => { props.registerCardCloseActions?.(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-registration is deliberately keyed on the payload the close actions capture; clearDraft/load/saveAllAndClose/saveDraftNow and the whole `props` object are re-created every render, so depending on them would unregister+re-register the card close actions on every render
  }, [payload, props.registerCardCloseActions, props.id]);

  useLiveDataRefresh(
    async () => {
      if (sessionHadChanges.current) return;
      await load();
    },
    { intervalMs: 60000, domains: ['supply', 'directories', 'drafts', 'warehouse'] },
  );

  const departmentLabel = useMemo(() => {
    if (!payload) return '';
    const v = payload.departmentId || '';
    const opt = (linkLists.departmentId ?? []).find((x) => x.id === v);
    return opt?.label ?? '';
  }, [payload, linkLists.departmentId]);
  if (!payload) {
    return <div style={{ color: 'var(--subtle)' }}>{saveStatus || '...'}</div>;
  }

  syncItemRowKeys(payload.items ?? []);

  const canTransitionSign =
    props.canSign &&
    payload.status === 'draft' &&
    canActByPosition('sign', props.userPosition ?? null, props.userRole ?? null) &&
    (String(props.userRole ?? '').trim().toLowerCase() === 'superadmin' ||
      canSignAsDepartmentHead('sign', props.userDepartmentId ?? null, payload.departmentId ?? null));
  const canTransitionApprove =
    props.canApprove &&
    payload.status === 'signed' &&
    canActByPosition('director_approve', props.userPosition ?? null, props.userRole ?? null);
  const canTransitionAccept =
    props.canAccept &&
    payload.status === 'director_approved' &&
    canActByPosition('accept', props.userPosition ?? null, props.userRole ?? null);
  const canTransitionFulfill =
    props.canFulfill &&
    payload.status === 'accepted' &&
    canActByPosition('fulfill_full', props.userPosition ?? null, props.userRole ?? null);

  const mainFields = orderFieldsByDefs(
    [
      {
        code: 'request_number',
        defaultOrder: 10,
        label: 'Номер закупки',
        value: payload.requestNumber || 'новая',
        render: <div style={{ fontWeight: 700 }}>{payload.requestNumber?.trim() || 'новая'}</div>,
      },
      {
        code: 'compiled_at',
        defaultOrder: 20,
        label: 'Дата составления',
        value: toInputDateValue(payload.compiledAt),
        render: (
          <Input
            type="date"
            value={toInputDateValue(payload.compiledAt)}
            disabled={!props.canEdit}
            onChange={(e) => {
              const ms = fromInputDateValue(e.target.value);
              if (!ms) return;
              scheduleSave({ ...payload, compiledAt: ms });
            }}
          />
        ),
      },
      {
        code: 'sent_at',
        defaultOrder: 25,
        label: 'Дата отправки заявки',
        value: toInputDateValue(payload.sentAt ?? null),
        render: (
          <Input
            type="date"
            value={toInputDateValue(payload.sentAt ?? null)}
            disabled={!props.canEdit}
            onChange={(e) => scheduleSave({ ...payload, sentAt: fromInputDateValue(e.target.value) })}
          />
        ),
      },
      {
        code: 'expected_delivery_at',
        defaultOrder: 25.5,
        label: 'Ожидаемая дата поставки',
        value: toInputDateValue(payload.expectedDeliveryAt ?? null),
        render: (
          <Input
            type="date"
            value={toInputDateValue(payload.expectedDeliveryAt ?? null)}
            disabled={!props.canEdit}
            onChange={(e) => scheduleSave({ ...payload, expectedDeliveryAt: fromInputDateValue(e.target.value) })}
          />
        ),
      },
      {
        code: 'arrived_at',
        defaultOrder: 26,
        label: 'Дата поступления товаров на завод',
        value: toInputDateValue(payload.arrivedAt ?? null),
        render: (
          <Input
            type="date"
            value={toInputDateValue(payload.arrivedAt ?? null)}
            disabled={!props.canEdit}
            onChange={(e) => scheduleSave({ ...payload, arrivedAt: fromInputDateValue(e.target.value) })}
          />
        ),
      },
      {
        code: 'status',
        defaultOrder: 30,
        label: 'Статус',
        value: statusLabel(payload.status),
        render: <div style={{ fontWeight: 700 }}>{statusLabel(payload.status)}</div>,
      },
      {
        code: 'title',
        defaultOrder: 40,
        label: 'Описание заявки',
        value: payload.title ?? '',
        render: (
          <Input
            value={payload.title}
            disabled={!props.canEdit}
            onChange={(e) => scheduleSave({ ...payload, title: e.target.value })}
            placeholder="Краткое описание заявки…"
          />
        ),
      },
      {
        code: 'department_id',
        defaultOrder: 50,
        label: 'Подразделение',
        value: departmentLabel || payload.departmentId || '',
        render: props.canViewMasterData ? (
          <EntityReferenceField
            target="department"
            targetLabel="Подразделение"
            value={payload.departmentId || null}
            options={linkLists.departmentId ?? []}
            disabled={!props.canEdit}
            canCreate={props.canEditMasterData}
            createLabel="Новое подразделение"
            onChange={(next) => scheduleSave({ ...payload, departmentId: next ?? '' })}
            onCreate={async (label) => createMasterDataItem('department', label)}
          />
        ) : (
          <Input value={payload.departmentId} disabled />
        ),
      },
    ],
    uiDefs,
  );
  const orderedPrintRows = mainFields.map((f) => [f.label, String(f.value ?? '')] as [string, string]);
  const rightHeaderStyle: React.CSSProperties = { textAlign: 'right' };
  const rightCellStyle: React.CSSProperties = { textAlign: 'right', whiteSpace: 'nowrap' };
  const compactInputStyle: React.CSSProperties = { padding: '6px 8px', boxShadow: 'none' };
  const numericInputStyle: React.CSSProperties = { ...compactInputStyle, textAlign: 'right' };

  return (
    <div>
      <div style={{ borderBottom: '1px solid var(--border)', marginBottom: 4 }}>
        <CardActionBar
          canEdit={props.canEdit}
          cardLabel="Заявка"
          // ИИваныч в разделе (промт КАРМАНА #176, разрез 4): кнопка в шапке карточки,
          // рядом с прочими действиями карточки.
          extraActionsLeft={<AiSectionButton section="requests" />}
          deleteConfirmDetail={`Будет удалена заявка на закупку №${String(payload.requestNumber ?? '').trim() || props.id}${payload.title?.trim() ? ` — «${payload.title.trim()}»` : ''}.`}
          deleteLabel="Удалить заявку"
          actions={buildCardActions({
            kind: 'supply_request',
            canEdit: props.canEdit,
            labels: { delete: 'Удалить заявку' },
            handlers: {
              copy_to_new: () => {
                void (async () => {
                  const r = await window.matrica.supplyRequests.create();
                  if (r?.ok && r.id && payload) {
                    const copy = { ...payload, requestNumber: '', status: 'draft' as const };
                    await window.matrica.supplyRequests.update({ id: r.id, payload: copy });
                  }
                })();
              },
              save: () => {
                void saveAllAndClose().catch(() => undefined);
              },
              save_and_close: () => {
                void saveAllAndClose().then((ok) => { if (ok) props.onClose(); }).catch(() => undefined);
              },
              save_as_draft: () => {
                void (async () => {
                  if (!payload || !props.canEdit) return;
                  // Park as an explicit draft — no commit to operations (no row / number for a new
                  // request). Cancel the pending autosave so it can't re-stamp it back to «recovery».
                  if (draftTimerRef.current != null) {
                    window.clearTimeout(draftTimerRef.current);
                    draftTimerRef.current = null;
                  }
                  const ok = await saveDraftNow(payload, 'explicit');
                  if (!ok) {
                    setSaveStatus('Ошибка: не удалось сохранить черновик');
                    return;
                  }
                  sessionHadChanges.current = false;
                  props.onClose();
                })();
              },
              reset: () => {
                void (async () => {
                  sessionHadChanges.current = false;
                  if (draftTimerRef.current != null) {
                    window.clearTimeout(draftTimerRef.current);
                    draftTimerRef.current = null;
                  }
                  await clearDraft();
                  await load();
                })();
              },
              delete: payload.requestNumber?.trim() ? () => void handleDelete() : undefined,
              close: () => props.requestClose?.(),
              print: () => printSupplyRequest(payload, departmentLabel, 'full', orderedPrintRows),
            },
          })}
        />
      </div>
      {saveStatus && <div style={{ color: saveStatus.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)', fontSize: 12, padding: '0 0 4px' }}>{saveStatus}</div>}
      {payload ? (
        <div style={{ marginTop: 6, color: 'var(--subtle)', fontSize: 12 }}>
          Подразделение: <span style={{ color: 'var(--text)', fontWeight: 700 }}>{departmentLabel || payload.departmentId || '-'}</span>
        </div>
      ) : null}

      {/* Заявка шла одним полотном: реквизиты, длинная таблица товаров и вложения.
          Разложено по вкладкам; панели НЕ размонтируются (hidden) — сохранение при
          закрытии карточки читает их state. */}
      <CardTabs tabs={SUPPLY_REQUEST_CARD_TABS} active={activeTab} onChange={setActiveTab} />
      <div data-card-tab="main" hidden={activeTab !== 'main'}>
      <SectionCard style={{ marginTop: 12, padding: 12 }}>
        <DraggableFieldList
          items={mainFields}
          getKey={(f) => f.code}
          canDrag={props.canEditMasterData}
          onReorder={(next) => {
            if (!uiTypeId) return;
            void persistFieldOrder(
              next.map((f) => f.code),
              uiDefs,
              { entityTypeId: uiTypeId },
            ).then(() => setUiDefs([...uiDefs]));
          }}
          renderItem={(field, itemProps, _dragHandleProps, state) => (
            <div
              {...itemProps}
              className="card-row"
              style={{
                display: 'grid',
                gridTemplateColumns: 'minmax(150px, 200px) 1fr',
                gap: 8,
                alignItems: 'center',
                padding: '4px 6px',
                border: state.isOver ? '1px dashed var(--input-border-focus)' : '1px solid var(--card-row-border)',
                background: state.isDragging ? 'var(--card-row-drag-bg)' : undefined,
              }}
            >
              <div style={{ color: 'var(--subtle)' }}>{field.label}</div>
              {field.render}
            </div>
          )}
        />

        <div style={{ display: 'flex', gap: 10, marginTop: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          {canTransitionSign && (
            <Button
              onClick={() => {
                void transitionWithFlush('sign');
              }}
            >
              Подписать (начальник)
            </Button>
          )}
          {canTransitionApprove && (
            <Button
              onClick={() => {
                void transitionWithFlush('director_approve');
              }}
            >
              Одобрить (директор)
            </Button>
          )}
          {canTransitionAccept && (
            <Button
              onClick={() => {
                void transitionWithFlush('accept');
              }}
            >
              Принять к исполнению (снабжение)
            </Button>
          )}
          {canTransitionFulfill && (
            <>
              <Button
                onClick={() => {
                  void transitionWithFlush('fulfill_full');
                }}
              >
                Исполнена полностью
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  void transitionWithFlush('fulfill_partial');
                }}
              >
                Исполнена частично
              </Button>
            </>
          )}

          {props.canFulfill &&
            payload &&
            ['accepted', 'fulfilled_partial', 'fulfilled_full'].includes(String(payload.status ?? '')) && (
              <Button
                variant="ghost"
                onClick={async () => {
                  const p = payload;
                  if (!p) return;
                  const items = Array.isArray(p.items) ? p.items : [];
                  const lines = items.flatMap((it) => {
                    const ordered = Number(it.qty ?? 0);
                    const delivered = sumDelivered(it.deliveries);
                    const qty = delivered > 0 ? delivered : ordered;
                    if (!(qty > 0)) return [];
                    const pid = String(it.productId ?? '').trim();
                    const ref = pid ? productOptions.find((o) => o.id === pid) : undefined;
                    const isNomenclature = Boolean(ref && (ref.refKind === 'nomenclature' || ref.refKind === 'part'));
                    return [
                      {
                        qty,
                        ...(isNomenclature ? { nomenclatureId: pid } : {}),
                        ...(it.unit ? { unit: String(it.unit) } : {}),
                        note: String(it.name ?? '').trim() || null,
                      },
                    ];
                  });
                  if (lines.length === 0) {
                    setSaveStatus('Нет позиций с количеством — приход оформлять не из чего.');
                    return;
                  }
                  const now = Date.now();
                  const num = String(p.requestNumber ?? '').trim();
                  const created = await window.matrica.warehouse.documentCreate({
                    docType: 'purchase_receipt',
                    docNo: `WH-${String(now).slice(-8)}`,
                    docDate: now,
                    header: {
                      warehouseId: 'default',
                      expectedDate: p.arrivedAt ?? p.expectedDeliveryAt ?? now,
                      sourceType: 'supplier_purchase',
                      sourceRef: `Заявка ${num || '—'} · ${props.id}`,
                      reason: `Приход по заявке снабжения ${num || props.id}`,
                      counterpartyId: null,
                    },
                    lines,
                  });
                  if (!created?.ok || !created.id) {
                    setSaveStatus(`Ошибка создания прихода: ${String(!created?.ok && created ? created.error : 'неизвестная ошибка')}`);
                    return;
                  }
                  setSaveStatus(`Черновик прихода создан (${lines.length} строк) — проверьте и проведите.`);
                  props.onOpenStockDocument?.(String(created.id));
                }}
              >
                Оформить приход на склад
              </Button>
            )}

          <div style={{ flex: 1 }} />
          {props.canEdit && <div style={{ color: 'var(--subtle)', fontSize: 12 }}>Черновик: несохранённое переживёт крах и закроется вопросом, сама заявка пишется кнопкой «Сохранить».</div>}
        </div>
      </SectionCard>

      </div>
      <div data-card-tab="items" hidden={activeTab !== 'items'}>
      <div style={{ marginTop: 14 }}>
        <h2 style={{ margin: '8px 0' }}>Список товаров</h2>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 10 }}>
          <div style={{ flex: 1, color: 'var(--subtle)' }}>
            Товары заявки выровнены по колонкам: сначала основное наименование, справа фиксированные поля количества, единицы, примечания и поставки.
          </div>
        </div>

        <ListCount total={(payload.items ?? []).length} shown={(payload.items ?? []).length} />
        {/* Граница списка: перетаскивание считает строки ТОЛЬКО этого списка (позиций заявки). */}
        <div className="list-table-wrap list-table-wrap--single" ref={itemsReorder.scopeRef}>
          <table className="list-table list-table--single-mode work-order-table supply-request-items-table">
            <colgroup>
              <col style={{ width: 54 }} />
              {props.canEdit ? <col style={{ width: 74 }} /> : null}
              <col />
              <col style={{ width: 124 }} />
              <col style={{ width: 132 }} />
              <col style={{ width: 220 }} />
              <col style={{ width: 140 }} />
              <col style={{ width: 120 }} />
              <col style={{ width: 178 }} />
            </colgroup>
            <thead>
              <tr>
                <RowNumberHeaderCell />
                {props.canEdit && <th style={{ textAlign: 'center' }}>Порядок</th>}
                <th style={{ textAlign: 'left' }} data-col-kind="name">Товар</th>
                <th style={rightHeaderStyle} data-col-kind="num" title="Заказано">Заказано</th>
                <th style={{ textAlign: 'left' }}>Ед.</th>
                <th style={{ textAlign: 'left' }} data-col-kind="text">Примечание</th>
                <th style={rightHeaderStyle} data-col-kind="num" title="Пришло">Пришло</th>
                <th style={rightHeaderStyle} data-col-kind="num" title="Недовезли">Недовезли</th>
                <th style={{ textAlign: 'center' }}>Действия</th>
              </tr>
            </thead>
            <tbody>
              {(payload.items ?? []).map((it, idx) => {
                const delivered = sumDelivered(it.deliveries);
                const remaining = Math.max(0, (Number(it.qty) || 0) - delivered);
                const linkedProduct = productOptions.find((p) => p.id === it.productId);
                const onOpenItem =
                  linkedProduct?.refKind === 'nomenclature'
                    ? props.onOpenNomenclature
                    : linkedProduct?.refKind === 'part'
                      ? props.onOpenPart
                      : linkedProduct?.refKind === 'legacy_service_entity'
                        ? props.onOpenService
                        : linkedProduct?.refKind === 'legacy_product_entity'
                          ? props.onOpenProduct
                          : null;
                return (
                  <React.Fragment key={itemRowKeysRef.current[idx] ?? `supply-request-item-${idx}`}>
                    <tr
                      // Маркер строки для кита перестановки (промт КАРМАНА #67).
                      data-list-row="true"
                      data-list-row-key={itemsReorder.keys[idx] ?? ''}
                      style={{
                        ...(expandedLine === idx ? { background: 'var(--list-row-bg-hover)' } : {}),
                        ...itemsReorder.rowStyle(itemsReorder.keys[idx] ?? ''),
                      }}
                      onDragOver={itemsReorder.onDragOver}
                      onDrop={itemsReorder.onDrop}
                    >
                      <RowNumberCell n={idx + 1} />
                      {props.canEdit && (
                        <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: 4 }}>
                            <ListReorderHandle
                              {...itemsReorder.handleProps(itemsReorder.keys[idx] ?? '', {
                                label: `позиция ${idx + 1}`,
                              })}
                            />
                          </div>
                        </td>
                      )}
                      <td data-col-kind="name">
                        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8, alignItems: 'start' }}>
                          <EntityReferenceField
                            target={
                              linkedProduct?.refKind === 'part'
                                ? 'part'
                                : linkedProduct?.refKind === 'legacy_service_entity'
                                  ? 'service'
                                  : linkedProduct?.refKind === 'legacy_product_entity'
                                    ? 'product'
                                    : 'nomenclature'
                            }
                            targetLabel="Позиция заявки"
                            value={it.productId ?? ''}
                            options={productOptions}
                            disabled={!props.canEdit}
                            canCreate={props.canEditMasterData}
                            createLabel="Создать позицию (деталь, инструмент, товар, услуга…)"
                            onChange={(next) => {
                              const selected = productOptions.find((p) => p.id === next);
                              updateRequestItem(idx, (current) => ({
                                ...current,
                                productId: next || null,
                                name: selected?.name ?? '',
                                unit: selected?.unit ?? '',
                              }));
                              if (next) {
                                void (async () => {
                                  const enriched = await enrichUnitIfMissing(next);
                                  if (!enriched?.unit) return;
                                  updateRequestItem(
                                    idx,
                                    (current) => (current.productId === next ? { ...current, unit: enriched.unit ?? '' } : current),
                                    false,
                                  );
                                })();
                              }
                            }}
                            {...(onOpenItem ? { onOpen: onOpenItem } : {})}
                            onCreate={async (label) => {
                              const name = label.trim();
                              if (!name) return null;
                              const choice = await pickChoice({
                                title: 'Выберите, что создать',
                                detail: `Наименование: ${name}`,
                                choices: SUPPLY_REQUEST_LINE_CREATE_PRESETS.map((preset) => ({
                                  id: preset.directoryKind,
                                  label: labelForSupplyRequestCreateKind(preset.directoryKind),
                                })),
                              });
                              if (!choice) return null;
                              const preset = SUPPLY_REQUEST_LINE_CREATE_PRESETS.find((p) => p.directoryKind === choice);
                              if (!preset) return null;
                              // Единый сценарий создания (промт КАРМАНА #494): артикул, запись,
                              // разблокировка интерфейса и догоняющее перечитывание — как везде.
                              let createdId = '';
                              const outcome = await runNomenclatureCreateScenario({
                                promptText,
                                directoryKind: preset.directoryKind,
                                createConfig: preset.createConfig,
                                displayName: name,
                                refresh: loadLinkLists,
                                onStatus: setSaveStatus,
                                onResult: async (result) => {
                                  if (result.kind === 'created' || result.kind === 'duplicate') {
                                    createdId = result.nomenclatureId;
                                    await loadLinkLists();
                                    updateRequestItem(idx, (current) => ({
                                      ...current,
                                      productId: result.nomenclatureId,
                                      name,
                                      unit: current.unit ?? '',
                                    }));
                                  } else if (result.kind === 'error') {
                                    setSaveStatus(`Ошибка: ${result.message}`);
                                  }
                                },
                              });
                              if (outcome.kind === 'duplicate') {
                                setSaveStatus(outcome.message);
                                return outcome.nomenclatureId;
                              }
                              if (outcome.kind !== 'created') return null;
                              return createdId || outcome.nomenclatureId;
                            }}
                          />
                          {!it.productId && it.name?.trim() && (
                            <span style={{ color: 'var(--danger)', fontSize: 12 }}>Нет совпадения: {it.name}</span>
                          )}
                        </div>
                      </td>
                      <td data-col-kind="num" style={rightCellStyle}>
                        <Input
                          type="number"
                          step={1}
                          inputMode="numeric"
                          value={String(it.qty ?? '')}
                          disabled={!props.canEdit}
                          onChange={(e) => {
                            const n = Number(e.target.value);
                            const items = [...(payload.items ?? [])];
                            items[idx] = { ...ensureItem(items[idx], idx + 1), qty: Number.isFinite(n) ? n : 0 };
                            scheduleSave({ ...payload, items });
                          }}
                          style={numericInputStyle}
                        />
                      </td>
                      <td>
                        <SearchSelectWithCreate
                          value={unitOptions.find((o) => o.label === String(it.unit ?? ''))?.id ?? null}
                          options={unitOptions}
                          disabled={!props.canEdit}
                          canCreate={props.canEditMasterData}
                          createLabel="Новая единица"
                          placeholder="Ед. измерения"
                          onChange={(next) => {
                            const label = unitOptions.find((o) => o.id === next)?.label ?? '';
                            const items = [...(payload.items ?? [])];
                            items[idx] = { ...ensureItem(items[idx], idx + 1), unit: label };
                            scheduleSave({ ...payload, items });
                          }}
                          onCreate={async (label) => {
                            const id = await createMasterDataItem('unit', label);
                            if (!id) return null;
                            const clean = label.trim();
                            const nextUnits = [...unitOptions, { id, label: clean }].sort((a, b) => a.label.localeCompare(b.label, 'ru'));
                            setUnitOptions(nextUnits);
                            const items = [...(payload.items ?? [])];
                            items[idx] = { ...ensureItem(items[idx], idx + 1), unit: clean };
                            scheduleSave({ ...payload, items });
                            return id;
                          }}
                        />
                      </td>
                      <td data-col-kind="text">
                        <Input
                          value={String(it.note ?? '')}
                          disabled={!props.canEdit}
                          onChange={(e) => {
                            const items = [...(payload.items ?? [])];
                            items[idx] = { ...ensureItem(items[idx], idx + 1), note: e.target.value };
                            scheduleSave({ ...payload, items });
                          }}
                          style={compactInputStyle}
                        />
                      </td>
                      <td data-col-kind="num" style={rightCellStyle}>
                        <Input
                          type="number"
                          step={1}
                          inputMode="numeric"
                          value={String(delivered)}
                          disabled={!props.canEdit}
                          onChange={(e) => {
                            const n = Number(e.target.value);
                            const qty = Number.isFinite(n) ? n : 0;
                            const items = [...(payload.items ?? [])];
                            const cur = ensureItem(items[idx], idx + 1);
                            const deliveredAt = payload.arrivedAt ?? Date.now();
                            items[idx] = { ...cur, deliveries: qty > 0 ? [{ deliveredAt, qty, note: '' }] : [] };
                            scheduleSave({ ...payload, items });
                          }}
                          style={numericInputStyle}
                        />
                      </td>
                      <td data-col-kind="num" style={rightCellStyle}>{remaining}</td>
                      <td>
                        <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setExpandedLine((v) => (v === idx ? null : idx))}
                          >
                            Поставки
                          </Button>
                          {props.canEdit && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                void confirmRemoveRequestItem(idx);
                              }}
                            >
                              Удалить
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {expandedLine === idx && (
                      <tr>
                        <td colSpan={props.canEdit ? 9 : 8} style={{ padding: 10, background: 'var(--surface-2)' }}>
                          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
                            <div style={{ fontWeight: 700 }}>Фактические поставки</div>
                            {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                                «Добавить поставку» — сразу за заголовком, не у правого края. */}
                            {props.canEdit && (
                              <Button
                                onClick={() => {
                                  const items = [...(payload.items ?? [])];
                                  const cur = ensureItem(items[idx], idx + 1);
                                  const deliveries = [...(cur.deliveries ?? [])];
                                  deliveries.push({ deliveredAt: Date.now(), qty: 0, note: '' });
                                  items[idx] = { ...cur, deliveries };
                                  scheduleSave({ ...payload, items });
                                }}
                              >
                                Добавить поставку
                              </Button>
                            )}
                          </div>

                          {(it.deliveries ?? []).length === 0 && <div style={{ color: 'var(--subtle)' }}>Поставок пока нет.</div>}

                          <SupplyRequestDeliveries
                            deliveries={it.deliveries ?? []}
                            canEdit={props.canEdit}
                            rowKey={(di) => `supply-request-delivery-${idx}-${di}`}
                            onChange={(deliveries) => {
                              const items = [...(payload.items ?? [])];
                              const cur = ensureItem(items[idx], idx + 1);
                              items[idx] = { ...cur, deliveries };
                              scheduleSave({ ...payload, items });
                            }}
                            onRemove={(di) => {
                              void (async () => {
                                const ok = await confirmModal({
                                  detail: `Будет удалена запись фактической поставки №${di + 1} по строке заявки №${it.lineNo ?? idx + 1} («${(it.name ?? '').trim() || 'без названия'}»).`,
                                });
                                if (!ok) return;
                                const items = [...(payload.items ?? [])];
                                const cur = ensureItem(items[idx], idx + 1);
                                const deliveries = [...(cur.deliveries ?? [])];
                                deliveries.splice(di, 1);
                                items[idx] = { ...cur, deliveries };
                                scheduleSave({ ...payload, items });
                              })();
                            }}
                          >
                            {(d, di) => (
                              <>
                              <Input
                                type="date"
                                value={toInputDateValue(d.deliveredAt)}
                                disabled={!props.canEdit}
                                onChange={(e) => {
                                  const ms = fromInputDateValue(e.target.value);
                                  if (!ms) return;
                                  const items = [...(payload.items ?? [])];
                                  const cur = ensureItem(items[idx], idx + 1);
                                  const deliveries = [...(cur.deliveries ?? [])];
                                  deliveries[di] = { ...ensureDelivery(deliveries[di]), deliveredAt: ms };
                                  items[idx] = { ...cur, deliveries };
                                  scheduleSave({ ...payload, items });
                                }}
                                style={compactInputStyle}
                              />
                              <Input
                                type="number"
                                step={1}
                                inputMode="numeric"
                                value={String(d.qty ?? '')}
                                disabled={!props.canEdit}
                                onChange={(e) => {
                                  const n = Number(e.target.value);
                                  const items = [...(payload.items ?? [])];
                                  const cur = ensureItem(items[idx], idx + 1);
                                  const deliveries = [...(cur.deliveries ?? [])];
                                  deliveries[di] = { ...ensureDelivery(deliveries[di]), qty: Number.isFinite(n) ? n : 0 };
                                  items[idx] = { ...cur, deliveries };
                                  scheduleSave({ ...payload, items });
                                }}
                                style={numericInputStyle}
                              />
                              <Input
                                value={String(d.note ?? '')}
                                disabled={!props.canEdit}
                                onChange={(e) => {
                                  const items = [...(payload.items ?? [])];
                                  const cur = ensureItem(items[idx], idx + 1);
                                  const deliveries = [...(cur.deliveries ?? [])];
                                  deliveries[di] = { ...ensureDelivery(deliveries[di]), note: e.target.value };
                                  items[idx] = { ...cur, deliveries };
                                  scheduleSave({ ...payload, items });
                                }}
                                style={compactInputStyle}
                                placeholder="Примечание…"
                              />
                              </>
                            )}
                          </SupplyRequestDeliveries>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}

              {(payload.items ?? []).length === 0 && (
                <tr>
                  <td style={{ padding: 12, color: 'var(--subtle)' }} colSpan={props.canEdit ? 9 : 8}>
                    Товары не добавлены
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {props.canEdit && (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 10 }}>
            {/* Управляющие кнопки влево (владелец 24.11.2026, промт КАРМАНА #141):
                «Добавить строку» — сразу за таблицей, не у правого края. */}
            <Button
              onClick={() => {
                const nextItem: SupplyRequestItem = {
                  lineNo: (payload.items?.length ?? 0) + 1,
                  productId: null,
                  name: '',
                  qty: 1,
                  unit: 'шт',
                  note: '',
                  deliveries: [],
                };
                itemRowKeysRef.current = [...itemRowKeysRef.current, makeRowKey()];
                scheduleSave({ ...payload, items: [...(payload.items ?? []), nextItem] });
              }}
            >
              Добавить товар
            </Button>
          </div>
        )}
      </div>

      </div>
      <div data-card-tab="files" hidden={activeTab !== 'files'}>
      <AttachmentsPanel
        title="Вложения к заявке"
        value={payload.attachments}
        canView={props.canViewFiles}
        canUpload={props.canUploadFiles && props.canEdit}
        onChange={async (next) => {
          scheduleSave({ ...payload, attachments: next });
          return { ok: true as const };
        }}
      />
      </div>
    </div>
  );
}


