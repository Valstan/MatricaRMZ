import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '../components/Button.js';
// Кнопка «ИИваныч» в разделе — одна на всю программу (промт КАРМАНА #176, разрез 4).
import { AiSectionButton } from '../ai/AiSectionButton.js';
import { Input } from '../components/Input.js';
import { EntityCardShell } from '../components/EntityCardShell.js';
import { CardActionBar } from '../components/CardActionBar.js';
import { buildCardActions } from '../utils/objectActions.js';
import type { CardCloseActions } from '../cardCloseTypes.js';
import { SectionCard } from '../components/SectionCard.js';
import { AttachmentsPanel } from '../components/AttachmentsPanel.js';
import { DraggableFieldList } from '../components/DraggableFieldList.js';
import { SearchSelectWithCreate } from '../components/SearchSelectWithCreate.js';
import type { SearchSelectOption } from '../components/SearchSelect.js';
import { MultiSearchSelect } from '../components/MultiSearchSelect.js';
import { DuplicateWarningDialog } from '../components/DuplicateWarningDialog.js';
import { useFileUploadFlow } from '../hooks/useFileUploadFlow.js';
import { useLiveDataRefresh } from '../hooks/useLiveDataRefresh.js';
import type { DuplicateCandidate, FileRef } from '@matricarmz/shared';
import { ensureAttributeDefs, orderFieldsByDefs, persistFieldOrder, type AttributeDefRow } from '../utils/fieldOrder.js';
import { mapEntityRowsToSearchOptions } from '../utils/selectOptions.js';
import { parseIdArray } from '../utils/groupBrandIds.js';
import { createNomenclatureRowForSource } from '../utils/createWarehouseNomenclatureFromDirectory.js';
import { runNomenclatureCreateScenario } from '../utils/nomenclatureCreateScenario.js';
import { useDraftWriteGuard } from '../hooks/useDraftWriteGuard.js';
import type { NomenclatureCreateConfig } from './nomenclatureDirectoryPresets.js';

type PhotoFileRef = FileRef & { isObsolete?: boolean };

export function SimpleMasterdataDetailsPage(props: {
  title: string;
  entityId: string;
  ownerType?: string;
  typeCode?: string;
  canEdit: boolean;
  canViewFiles: boolean;
  canUploadFiles: boolean;
  onOpenCustomer?: (customerId: string) => void;
  /** Переход в карточку другой записи ТОГО ЖЕ типа — «Открыть существующую» в окне дублей. */
  onOpenEntity?: (entityId: string) => void;
  onClose: () => void;
  registerCardCloseActions?: (actions: CardCloseActions | null) => void;
  requestClose?: () => void;
  /**
   * Deferred-create (номенклатурный путь): пресет для дотяжки номенклатурной строки на
   * первом сохранении. Задан для товаров/услуг — «Сохранить» новой карточки материализует
   * EAV-сущность И создаёт позицию номенклатуры (directoryRefId=entityId), как это делала
   * кнопка каталога. Без пресета поведение прежнее (чистый EAV-редактор).
   */
  nomenclaturePreset?: { directoryKind: string; createConfig: NomenclatureCreateConfig };
}) {
  const [status, setStatus] = useState<string>('');
  const [name, setName] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [attachments, setAttachments] = useState<unknown>([]);
  const [shop, setShop] = useState<string>('');
  const [article, setArticle] = useState<string>('');
  const [unit, setUnit] = useState<string>('');
  const [price, setPrice] = useState<string>('');
  const [photos, setPhotos] = useState<PhotoFileRef[]>([]);
  const [mainPhotoId, setMainPhotoId] = useState<string | null>(null);
  const [photoThumbs, setPhotoThumbs] = useState<Record<string, { dataUrl: string | null; status: 'idle' | 'loading' | 'done' | 'error' }>>({});
  const thumbsRef = useRef(photoThumbs);
  const [entityTypeId, setEntityTypeId] = useState<string>('');
  const [defs, setDefs] = useState<AttributeDefRow[]>([]);
  const [coreDefsReady, setCoreDefsReady] = useState(false);
  const [defsLoaded, setDefsLoaded] = useState(false);
  const [unitOptions, setUnitOptions] = useState<SearchSelectOption[]>([]);
  const [storeOptions, setStoreOptions] = useState<SearchSelectOption[]>([]);
  const [unitTypeId, setUnitTypeId] = useState<string>('');
  const [storeTypeId, setStoreTypeId] = useState<string>('');
  /** Для услуг: ограничение «применимо к маркам двигателей». Пусто = универсальная услуга. */
  const [engineBrandIds, setEngineBrandIds] = useState<string[]>([]);
  const [engineBrandOptions, setEngineBrandOptions] = useState<SearchSelectOption[]>([]);
  const uploadFlow = useFileUploadFlow();
  const dirtyRef = useRef(false);
  // Deferred-create: карточка может быть открыта по id НОМЕНКЛАТУРЫ (клик в списке
  // услуг/товаров) — реальный id EAV-сущности резолвится в load() (directoryRefId строки;
  // легаси-строка без source и несохранённая новая — сам props.entityId, материализуется
  // первым сохранением через fallbackTypeId).
  const resolvedEntityIdRef = useRef<string>(props.entityId);
  const entityTypeIdRef = useRef<string>('');

  async function resolveTypeIdOnce(): Promise<string> {
    if (entityTypeIdRef.current) return entityTypeIdRef.current;
    if (!props.typeCode) return '';
    try {
      const types = await window.matrica.admin.entityTypes.list();
      const type = (types as any[]).find((t) => String(t.code) === String(props.typeCode)) ?? null;
      const id = type?.id ? String(type.id) : '';
      if (id) entityTypeIdRef.current = id;
      return id;
    } catch {
      return '';
    }
  }

  /** setAttr по резолвленной сущности; fallbackTypeId материализует строку на первой записи. */
  async function setOwnAttr(code: string, value: unknown) {
    const typeId = await resolveTypeIdOnce();
    return window.matrica.admin.entities.setAttr(resolvedEntityIdRef.current, code, value, typeId || undefined);
  }
  // Phase 3d: recovery-draft движок пилота (наряды/заявки) для EAV-редактора товаров/услуг.
  // Снимок = локальные несохранённые поля (файлы/фото пишутся сразу и в черновик не входят).
  const draftTimerRef = useRef<number | null>(null);
  const draftRestoredRef = useRef(false);
  const { guardDraftWrite, clearDraftSafely } = useDraftWriteGuard();
  const draftCardType = props.typeCode === 'product' || props.typeCode === 'service' ? props.typeCode : null;

  type MasterdataDraftSnapshot = {
    name: string;
    description: string;
    shop: string;
    article: string;
    unit: string;
    price: string;
    engineBrandIds: string[];
  };

  function currentDraftSnapshot(): MasterdataDraftSnapshot {
    return { name, description, shop, article, unit, price, engineBrandIds };
  }

  function buildDraftTitle(s: MasterdataDraftSnapshot): string {
    const label = props.typeCode === 'service' ? 'Услуга' : 'Товар';
    return `${label} «${s.name.trim() || 'без названия'}»`;
  }

  async function saveDraftNow(s: MasterdataDraftSnapshot, kind: 'recovery' | 'explicit' = 'recovery') {
    if (!props.canEdit || !draftCardType) return false;
    return guardDraftWrite(async () => {
      try {
        const r = await window.matrica.drafts.save({
          cardType: draftCardType,
          cardId: props.entityId,
          kind,
          title: buildDraftTitle(s),
          payloadJson: JSON.stringify(s),
          baseUpdatedAt: null,
        });
        return Boolean(r?.ok);
      } catch {
        // autosave is best-effort — a write failure must never block editing
        return false;
      }
    });
  }

  async function clearDraft() {
    if (!draftCardType) return;
    // Порядок снятия черновика — общий (`useDraftWriteGuard.clearDraftSafely`):
    // сессия чистая → таймер автосейва снят → дождались записей в полёте → сняли
    // черновик. Иначе поздний автосейв воскресит черновик, и он снова появится в
    // панели «Черновики» после сохранения карточки (инцидент 03.12.2026).
    await clearDraftSafely({
      markSessionClean: () => {
        dirtyRef.current = false;
      },
      cancelTimer: cancelPendingDraftSave,
      clear: () => window.matrica.drafts.clear({ cardType: draftCardType, cardId: props.entityId }),
    });
  }

  function cancelPendingDraftSave() {
    if (draftTimerRef.current != null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
  }

  function applyDraftSnapshot(s: Partial<MasterdataDraftSnapshot>) {
    setName(String(s.name ?? ''));
    setDescription(String(s.description ?? ''));
    setShop(String(s.shop ?? ''));
    setArticle(String(s.article ?? ''));
    setUnit(String(s.unit ?? ''));
    setPrice(String(s.price ?? ''));
    if (props.typeCode === 'service') {
      setEngineBrandIds(Array.isArray(s.engineBrandIds) ? s.engineBrandIds.map(String) : []);
    }
  }

  // Duplicate detection state
  const [dupCandidates, setDupCandidates] = useState<DuplicateCandidate[]>([]);
  const [dupDialogOpen, setDupDialogOpen] = useState(false);
  const [pendingSaveAction, setPendingSaveAction] = useState<'save' | 'saveAndClose' | null>(null);
  const dupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  async function load() {
    try {
      setStatus('Загрузка…');
      const typeId = await resolveTypeIdOnce();
      let resolved = props.entityId;
      let details: { attributes?: Record<string, unknown> } | null = null;
      try {
        details = await window.matrica.admin.entities.get(props.entityId);
      } catch {
        details = null;
      }
      if (!details) {
        // Сущности с этим id нет: карточка открыта по id номенклатуры (список услуг/товаров)
        // или это несохранённая новая. directoryRefId строки → реальный id сущности;
        // легаси-строка без source / новая карточка → пустая форма, материализация на save.
        const nom = await window.matrica.warehouse
          .nomenclatureList({ id: props.entityId, limit: 1 })
          .catch(() => null);
        const nomRow = nom && nom.ok ? ((nom.rows ?? [])[0] as { directoryRefId?: string | null } | undefined) ?? null : null;
        const ref = String(nomRow?.directoryRefId ?? '').trim();
        if (ref) {
          resolved = ref;
          try {
            details = await window.matrica.admin.entities.get(ref, typeId || undefined);
          } catch {
            details = null;
          }
        }
        if (!details && typeId) {
          details = await window.matrica.admin.entities.get(resolved, typeId).catch(() => null);
        }
        if (!details) {
          setStatus('Ошибка: Сущность не найдена');
          return;
        }
      }
      resolvedEntityIdRef.current = resolved;
      const attrs = details?.attributes ?? {};
      if (props.typeCode === 'service') {
        const replica = await window.matrica.admin.services.get(resolved).catch(() => null);
        setName(String(replica ? replica.name : attrs.name ?? ''));
        setDescription(String(replica ? replica.description ?? '' : attrs.description ?? ''));
        setUnit(String(replica ? replica.unit ?? '' : attrs.unit ?? ''));
        setPrice(replica ? (replica.price != null ? String(replica.price) : '') : attrs.price != null ? String(attrs.price) : '');
        setEngineBrandIds(replica ? replica.engineBrandIds : parseIdArray(attrs.engine_brand_ids));
      } else {
        setName(String(attrs.name ?? ''));
        setDescription(String(attrs.description ?? ''));
        setUnit(String(attrs.unit ?? ''));
        setPrice(attrs.price != null ? String(attrs.price) : '');
      }
      setAttachments(attrs.attachments ?? []);
      setShop(String(attrs.shop ?? ''));
      setArticle(String(attrs.article ?? ''));
      const nextPhotos = Array.isArray(attrs.photos) ? attrs.photos.filter(isFileRef) : [];
      setPhotos(nextPhotos);
      setMainPhotoId(nextPhotos[0]?.id ?? null);
      dirtyRef.current = false;
      // Phase 3d: несохранённый снимок (крах / «оставить черновик») побеждает committed-копию.
      // Один раз на маунт карточки (draftRestoredRef) — явный «Сброс» перезагружает committed.
      if (props.canEdit && draftCardType && !draftRestoredRef.current) {
        try {
          const d = await window.matrica.drafts.get({ cardType: draftCardType, cardId: props.entityId });
          if (d.ok && d.draft?.payloadJson) {
            applyDraftSnapshot(JSON.parse(d.draft.payloadJson) as Partial<MasterdataDraftSnapshot>);
            dirtyRef.current = true;
            draftRestoredRef.current = true;
          }
        } catch {
          // битый/отсутствующий черновик → остаёмся на committed-копии
        }
      }
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }

  const loadDefs = useCallback(async () => {
    if (!props.typeCode) return;
    setDefsLoaded(false);
    try {
      const types = await window.matrica.admin.entityTypes.list();
      const type = (types as any[]).find((t) => String(t.code) === String(props.typeCode)) ?? null;
      if (!type?.id) return;
      setEntityTypeId(String(type.id));
      const rows = await window.matrica.admin.attributeDefs.listByEntityType(String(type.id));
      setDefs(rows as AttributeDefRow[]);
      setDefsLoaded(true);
      setCoreDefsReady(false);
    } catch {
      setDefs([]);
      setDefsLoaded(true);
    }
  }, [props.typeCode]);

  function isFileRef(x: any): x is PhotoFileRef {
    return x && typeof x === 'object' && typeof x.id === 'string' && typeof x.name === 'string';
  }

  useEffect(() => {
    thumbsRef.current = photoThumbs;
  }, [photoThumbs]);

  useEffect(() => {
    if (!props.canViewFiles) return;
    let alive = true;
    const run = async () => {
      for (const f of photos) {
        if (!alive) return;
        const cur = thumbsRef.current[f.id];
        if (cur && (cur.status === 'loading' || cur.status === 'done' || cur.status === 'error')) continue;
        setPhotoThumbs((p) => ({ ...p, [f.id]: { dataUrl: null, status: 'loading' } }));
        try {
          const r = await window.matrica.files.previewGet({ fileId: f.id });
          if (!alive) return;
          if (r.ok) setPhotoThumbs((p) => ({ ...p, [f.id]: { dataUrl: r.dataUrl ?? null, status: 'done' } }));
          else setPhotoThumbs((p) => ({ ...p, [f.id]: { dataUrl: null, status: 'error' } }));
        } catch {
          if (!alive) return;
          setPhotoThumbs((p) => ({ ...p, [f.id]: { dataUrl: null, status: 'error' } }));
        }
      }
    };
    void run();
    return () => {
      alive = false;
    };
  }, [props.canViewFiles, photos]);

  useEffect(() => {
    void loadDefs();
  }, [props.typeCode, loadDefs]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const types = await window.matrica.admin.entityTypes.list();
        const unitType = (types as any[]).find((t) => String(t.code) === 'unit') ?? null;
        const storeType = (types as any[]).find((t) => String(t.code) === 'customer') ?? null;
        if (!alive) return;
        setUnitTypeId(unitType?.id ? String(unitType.id) : '');
        setStoreTypeId(storeType?.id ? String(storeType.id) : '');
        if (unitType?.id) {
          const rows = await window.matrica.admin.entities.listByEntityType(String(unitType.id));
          setUnitOptions(mapEntityRowsToSearchOptions(rows));
        }
        if (storeType?.id) {
          const rows = await window.matrica.admin.entities.listByEntityType(String(storeType.id));
          setStoreOptions(mapEntityRowsToSearchOptions(rows));
        }
        if (props.typeCode === 'service') {
          const engineBrandType = (types as any[]).find((t) => String(t.code) === 'engine_brand') ?? null;
          if (engineBrandType?.id) {
            const rows = await window.matrica.admin.entities.listByEntityType(String(engineBrandType.id));
            if (alive) setEngineBrandOptions(mapEntityRowsToSearchOptions(rows));
          }
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      alive = false;
    };
  }, [props.typeCode]);

  async function createLookupEntity(typeId: string, label: string) {
    const name = label.trim();
    if (!typeId || !name) return null;
    const created = await window.matrica.admin.entities.create(typeId);
    if (!created?.ok || !created.id) return null;
    await window.matrica.admin.entities.setAttr(created.id, 'name', name);
    return created.id;
  }

  function normalizeNumberValue(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const normalized = trimmed.replace(',', '.');
    const value = Number(normalized);
    return Number.isFinite(value) ? value : null;
  }

  useEffect(() => {
    if (!props.canEdit || !entityTypeId || !defsLoaded || coreDefsReady) return;
    const isService = props.typeCode === 'service';
    const desired = [
      { code: 'name', name: 'Название', dataType: 'text', sortOrder: 10 },
      { code: 'description', name: 'Описание', dataType: 'text', sortOrder: 20 },
      ...(isService ? [] : [
        { code: 'shop', name: 'Магазин', dataType: 'text', sortOrder: 30 },
        { code: 'article', name: 'Артикул', dataType: 'text', sortOrder: 40 },
      ]),
      { code: 'unit', name: 'Ед. измерения', dataType: 'text', sortOrder: 50 },
      { code: 'price', name: 'Цена', dataType: 'number', sortOrder: 60 },
      ...(isService ? [
        {
          code: 'engine_brand_ids',
          name: 'Марки двигателей',
          dataType: 'json',
          sortOrder: 70,
          metaJson: JSON.stringify({ linkTargetTypeCode: 'engine_brand', multi: true }),
        },
      ] : []),
      { code: 'attachments', name: 'Файлы', dataType: 'json', sortOrder: 300 },
      ...(isService ? [] : [
        { code: 'photos', name: 'Фото', dataType: 'json', sortOrder: 310 },
      ]),
    ];
    void ensureAttributeDefs(entityTypeId, desired, defs).then((next) => {
      if (next.length !== defs.length) setDefs(next);
      setCoreDefsReady(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot ensure of core attribute defs gated by defsLoaded/coreDefsReady; the effect writes defs itself, so listing defs (or typeCode, already implied by the loadDefs cycle) risks re-entrant runs that could double-create defs mid-flight
  }, [props.canEdit, entityTypeId, defsLoaded, coreDefsReady]);

  async function saveName() {
    if (!props.canEdit) return;
    try {
      setStatus('Сохранение…');
      const r = await setOwnAttr('name', name.trim());
      if (!r?.ok) {
        throw new Error(r?.error ?? 'save failed');
      }
      setStatus('Сохранено');
      setTimeout(() => setStatus(''), 700);
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
      throw e;
    }
  }

  async function saveDescription() {
    if (!props.canEdit) return;
    try {
      setStatus('Сохранение…');
      const r = await setOwnAttr('description', description.trim() || null);
      if (!r?.ok) {
        throw new Error(r?.error ?? 'save failed');
      }
      setStatus('Сохранено');
      setTimeout(() => setStatus(''), 700);
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
      throw e;
    }
  }

  async function saveFiles(code: 'attachments' | 'photos', value: unknown, setter: (v: unknown) => void) {
    if (!props.canEdit) return { ok: false as const, error: 'no permission' };
    try {
      const r = await setOwnAttr(code, value);
      if (!r?.ok) return { ok: false as const, error: r?.error ?? 'save failed' };
      setter(value);
      return { ok: true as const };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  }

  async function saveField(code: string, value: unknown) {
    if (!props.canEdit) return;
    try {
      setStatus('Сохранение…');
      const r = await setOwnAttr(code, value);
      if (!r?.ok) {
        throw new Error(r?.error ?? 'save failed');
      }
      setStatus('Сохранено');
      setTimeout(() => setStatus(''), 700);
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
      throw e;
    }
  }

  /**
   * Услуга пишется строгой дверью `services.edit` (B5a-2 2b-2b): поля карточки — на сервер
   * и в локальную реплику `directory_services`; в EAV остаются только вложения и `part_ids`.
   * Без сети дверь отвечает честной ошибкой — офлайн-правка услуг не поддерживается (как у договоров).
   */
  async function saveServiceStrict() {
    if (!props.canEdit) return;
    try {
      setStatus('Сохранение…');
      const parsedPrice = normalizeNumberValue(price);
      if (price.trim() && parsedPrice == null) throw new Error('Цена должна быть числом');
      const r = await window.matrica.admin.services.save({
        id: resolvedEntityIdRef.current,
        fields: {
          name: name.trim(),
          description: description.trim() || null,
          unit: unit.trim() || null,
          price: parsedPrice,
          engine_brand_ids: engineBrandIds.length > 0 ? engineBrandIds : null,
        },
      });
      if (!r?.ok) throw new Error(r?.error ?? 'save failed');
      setStatus('Сохранено');
      setTimeout(() => setStatus(''), 700);
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
      throw e;
    }
  }

  async function createServiceCopy() {
    const parsedPrice = normalizeNumberValue(price);
    const r = await window.matrica.admin.services.save({
      fields: {
        name: `${name.trim()} (копия)`,
        description: description.trim() || null,
        unit: unit.trim() || null,
        price: parsedPrice,
        engine_brand_ids: engineBrandIds.length > 0 ? engineBrandIds : null,
      },
    });
    if (!r?.ok) throw new Error(r?.error ?? 'Не удалось создать копию услуги');
  }

  // --- Duplicate detection ---

  const checkDuplicates = useCallback(async () => {
    if (!entityTypeId || !props.canEdit) return;
    const parsedPrice = price.trim() ? normalizeNumberValue(price) : undefined;
    const queryName = name.trim();
    const queryArticle = article.trim();
    if (!queryName && !queryArticle) {
      setDupCandidates([]);
      return;
    }
    try {
      const dupQuery: { name?: string; article?: string; price?: number } = {};
      if (queryName) dupQuery.name = queryName;
      if (queryArticle) dupQuery.article = queryArticle;
      if (parsedPrice != null) dupQuery.price = parsedPrice;
      const candidates = await window.matrica.admin.entities.findDuplicates({
        entityTypeId,
        query: dupQuery,
        excludeEntityId: resolvedEntityIdRef.current,
      });
      setDupCandidates(candidates);
    } catch {
      // ignore errors during duplicate check
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- props.entityId is deliberately kept: the callback reads the id via resolvedEntityIdRef, but its identity must change when the opened card switches so the debounced duplicate check re-runs for the new entity
  }, [entityTypeId, props.canEdit, props.entityId, name, article, price]);

  // Debounced duplicate check on field changes
  useEffect(() => {
    if (!entityTypeId) return;
    if (dupTimerRef.current) clearTimeout(dupTimerRef.current);
    dupTimerRef.current = setTimeout(() => {
      void checkDuplicates();
    }, 600);
    return () => {
      if (dupTimerRef.current) clearTimeout(dupTimerRef.current);
    };
  }, [checkDuplicates, entityTypeId]);

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (dupTimerRef.current) clearTimeout(dupTimerRef.current);
    };
  }, []);

  async function checkDuplicatesBeforeSave(action: 'save' | 'saveAndClose') {
    if (!entityTypeId) {
      // No type info, just save
      await saveAll();
      if (action === 'saveAndClose') props.onClose();
      return;
    }
    // Run check immediately (don't wait for debounce)
    const parsedPrice = price.trim() ? normalizeNumberValue(price) : undefined;
    const queryName = name.trim();
    const queryArticle = article.trim();
    if (!queryName && !queryArticle) {
      await saveAll();
      if (action === 'saveAndClose') props.onClose();
      return;
    }
    try {
      const dupQuery: { name?: string; article?: string; price?: number } = {};
      if (queryName) dupQuery.name = queryName;
      if (queryArticle) dupQuery.article = queryArticle;
      if (parsedPrice != null) dupQuery.price = parsedPrice;
      const candidates = await window.matrica.admin.entities.findDuplicates({
        entityTypeId,
        query: dupQuery,
        excludeEntityId: resolvedEntityIdRef.current,
      });
      if (candidates.length > 0) {
        setDupCandidates(candidates);
        setPendingSaveAction(action);
        setDupDialogOpen(true);
        return;
      }
    } catch {
      // ignore, proceed with save
    }
    // No duplicates found
    // Пишем сами и закрываем сами: раньше здесь стоял вызов saveAllAndClose, а тот
    // звал checkDuplicatesBeforeSave — и так карточка уходила в бесконечную рекурсию
    // (кнопка «Сохранить и выйти» не делала ничего: ни записи, ни закрытия).
    await saveAll();
    if (action === 'saveAndClose') props.onClose();
  }

  async function handleDuplicateAction(action: 'cancel' | 'merge' | 'replace' | 'continue' | 'open', candidateId?: string) {
    setDupDialogOpen(false);
    if (action === 'cancel') {
      setPendingSaveAction(null);
      return;
    }
    if (action === 'open' && candidateId) {
      // Ничего не удаляем, в отличие от 'merge': до первого «Сохранить» строки сущности ещё нет
      // (deferred-create), а если она есть — это существующая запись, которую правил оператор.
      setPendingSaveAction(null);
      dirtyRef.current = false;
      cancelPendingDraftSave();
      props.onOpenEntity?.(candidateId);
      return;
    }
    if (action === 'merge' && candidateId) {
      // Merge: copy all non-empty fields from new to existing, then delete new
      try {
        setStatus('Объединение…');
        if (props.typeCode === 'service') {
          const p = normalizeNumberValue(price);
          const saved = await window.matrica.admin.services.save({
            id: candidateId,
            fields: {
              ...(name.trim() ? { name: name.trim() } : {}),
              ...(description.trim() ? { description: description.trim() } : {}),
              ...(unit.trim() ? { unit: unit.trim() } : {}),
              ...(p != null ? { price: p } : {}),
              ...(engineBrandIds.length > 0 ? { engine_brand_ids: engineBrandIds } : {}),
            },
          });
          if (!saved?.ok) throw new Error(saved?.error ?? 'save failed');
        } else {
          if (name.trim()) await window.matrica.admin.entities.setAttr(candidateId, 'name', name.trim());
          if (description.trim()) await window.matrica.admin.entities.setAttr(candidateId, 'description', description.trim());
          if (shop.trim()) await window.matrica.admin.entities.setAttr(candidateId, 'shop', shop.trim());
          if (article.trim()) await window.matrica.admin.entities.setAttr(candidateId, 'article', article.trim());
          if (unit.trim()) await window.matrica.admin.entities.setAttr(candidateId, 'unit', unit.trim());
          const p = normalizeNumberValue(price);
          if (p != null) await window.matrica.admin.entities.setAttr(candidateId, 'price', p);
        }
        // Delete the new (empty or partially filled) entity
        await window.matrica.admin.entities.softDelete(resolvedEntityIdRef.current);
        setStatus('Объединено');
        setTimeout(() => setStatus(''), 1200);
        dirtyRef.current = false;
        props.onClose();
      } catch (e) {
        setStatus(`Ошибка объединения: ${String(e)}`);
      }
      setPendingSaveAction(null);
      return;
    }
    if (action === 'replace' && candidateId) {
      // Replace: delete old entity, save new data to current (new) entity
      try {
        setStatus('Замена…');
        await window.matrica.admin.entities.softDelete(candidateId);
        // Now save current entity's data (it already has the right entityId)
        await saveAll();
        setStatus('Заменено');
        setTimeout(() => setStatus(''), 1200);
        if (pendingSaveAction === 'saveAndClose') {
          dirtyRef.current = false;
          props.onClose();
        }
      } catch (e) {
        setStatus(`Ошибка замены: ${String(e)}`);
      }
      setPendingSaveAction(null);
      return;
    }
    if (action === 'continue') {
      // Save as new despite duplicates
      // Дубли оператор уже подтвердил — повторно их не проверяем (иначе диалог
      // открылся бы снова и снова).
      if (pendingSaveAction === 'saveAndClose') {
        await saveAll();
        props.onClose();
      } else await saveAll();
      setPendingSaveAction(null);
      return;
    }
    setPendingSaveAction(null);
  }

  async function saveAll() {
    if (!props.canEdit) return;
    const errors: string[] = [];
    async function trySave(fn: () => Promise<void>) {
      try { await fn(); } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
    }
    if (props.typeCode === 'service') {
      await trySave(() => saveServiceStrict());
    } else {
      await trySave(() => saveName());
      await trySave(() => saveDescription());
      await trySave(() => saveField('shop', shop.trim() || null));
      await trySave(() => saveField('article', article.trim() || null));
      await trySave(() => saveField('unit', unit.trim() || null));
      const parsedPrice = normalizeNumberValue(price);
      if (price.trim() && parsedPrice == null) {
        errors.push('Цена должна быть числом');
      } else {
        await trySave(() => saveField('price', parsedPrice));
      }
    }
    // Deferred-create (номенклатурный путь): первый save дотягивает весь пресет —
    // если для карточки ещё нет позиции номенклатуры, создаём её (directoryRefId=entityId),
    // чтобы товар/услуга появились в номенклатурном списке, как раньше делала кнопка каталога.
    if (props.nomenclaturePreset && errors.length === 0) {
      await trySave(() => ensureNomenclatureRow());
    }
    dirtyRef.current = false;
    if (errors.length > 0) {
      setStatus(`Частично сохранено. Ошибки (${errors.length}): ${errors[0]}`);
      throw new Error(errors.join('; '));
    }
    // Полный коммит вытесняет recovery-снимок; отменяем отложенный автосейв,
    // чтобы он не переписал черновик после очистки.
    cancelPendingDraftSave();
    await clearDraft();
  }

  /**
   * Гарантирует номенклатурную строку для карточки: ищет по id карточки (легаси: id строки =
   * id сущности) и по directoryRefId (deferred-create: строка ссылается на сущность);
   * не нашлась — создаёт по пресету. Идемпотентно, зовётся из каждого saveAll.
   */
  async function ensureNomenclatureRow() {
    const preset = props.nomenclaturePreset;
    if (!preset) return;
    const byOpenId = await window.matrica.warehouse
      .nomenclatureList({ id: props.entityId, limit: 1 })
      .catch(() => null);
    if (byOpenId && byOpenId.ok && (byOpenId.rows ?? []).length > 0) return;
    const byRef = await window.matrica.warehouse
      .nomenclatureList({ directoryKind: preset.directoryKind, directoryRefId: resolvedEntityIdRef.current, limit: 1 })
      .catch(() => null);
    if (byRef && byRef.ok && (byRef.rows ?? []).length > 0) return;
    // Единый сценарий создания (промт КАРМАНА #494): та же функция, что и на странице
    // номенклатуры, только с обработчиком записи этого экрана.
    const outcome = await runNomenclatureCreateScenario({
      directoryKind: preset.directoryKind,
      createConfig: preset.createConfig,
      displayName: name.trim(),
      // Зеркалящий deferred-create на сохранении карточки, а не «оператор заводит
      // позицию»: спрашивать артикул модалкой посреди сохранения нельзя. Оставляем
      // пусто по конвенции «нет артикула = пустая строка» — заполняется в карточке
      // номенклатуры. Синтетику здесь не штампуем ни при каких условиях.
      askArticle: false,
      article: '',
      create: async ({ displayName }) => {
        let lastError = '';
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const created = await createNomenclatureRowForSource({
            directoryKind: preset.directoryKind,
            createConfig: preset.createConfig,
            displayName,
            sourceId: resolvedEntityIdRef.current,
            article: '',
          });
          if (created.ok) {
            return {
              ok: true as const,
              nomenclatureId: String(created.nomenclatureId),
              sourceId: resolvedEntityIdRef.current,
            };
          }
          lastError = created.error;
          if (!/не найден или удал/i.test(lastError)) break;
          // Сущность материализована локально, а upsert серверный — до прихода
          // авто-пуша сервер отвечает «источник не найден». Раньше здесь гоняли
          // принудительный прогон синка (до четырёх за сохранение) — теперь достаточно
          // дождаться авто-пуша: сторож своих правок толкает локальные изменения
          // раз в секунду (промт КАРМАНА #494).
          await new Promise((r) => setTimeout(r, 2000));
        }
        return { ok: false as const, error: `Позиция номенклатуры не создана: ${lastError}` };
      },
      onStatus: setStatus,
    });
    if (outcome.kind === 'created' || outcome.kind === 'duplicate') return;
    if (outcome.kind === 'error') throw new Error(outcome.message);
  }

  async function saveAllAndClose() {
    await checkDuplicatesBeforeSave('saveAndClose');
  }

  async function handleDelete() {
    if (!props.canEdit) return;
    try {
      setStatus('Удаление…');
      const r = await window.matrica.admin.entities.softDelete(resolvedEntityIdRef.current);
      if (!r.ok) {
        setStatus(`Ошибка: ${r.error ?? 'unknown'}`);
        return;
      }
      setStatus('Удалено');
      setTimeout(() => setStatus(''), 900);
      props.onClose();
    } catch (e) {
      setStatus(`Ошибка: ${String(e)}`);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the opened entity id changes; load() is body-declared and overwrites all form fields, so re-running it on helper identity churn would clobber in-progress user edits
  }, [props.entityId]);

  // Phase 3d: debounced recovery-автосейв (~1.5с после последней правки, пока карточка dirty).
  // Снимок уезжает в card_drafts — крах / принудительное закрытие / «оставить черновик»
  // оставляют несохранённое восстановимым при следующем старте.
  useEffect(() => {
    if (!props.canEdit || !draftCardType || !dirtyRef.current) return;
    const snapshot = currentDraftSnapshot();
    const timer = window.setTimeout(() => {
      void saveDraftNow(snapshot);
    }, 1500);
    draftTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (draftTimerRef.current === timer) draftTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- debounce is intentionally keyed on the form-field values only; currentDraftSnapshot/saveDraftNow are body-declared helpers (draftCardType derives from props.typeCode) and re-keying on their per-render identity would reset the 1.5s autosave timer on every render
  }, [name, description, shop, article, unit, price, engineBrandIds, props.canEdit]);

  useEffect(() => {
    if (!props.registerCardCloseActions) return;
    props.registerCardCloseActions({
      isDirty: () => dirtyRef.current,
      saveAndClose: async () => {
        await saveAllAndClose();
      },
      reset: async () => {
        await load();
        dirtyRef.current = false;
      },
      closeWithoutSave: () => {
        dirtyRef.current = false;
        void clearDraft();
      },
      keepDraft: async () => {
        cancelPendingDraftSave();
        if (props.canEdit && draftCardType) await saveDraftNow(currentDraftSnapshot());
        dirtyRef.current = false;
      },
      copyToNew: async () => {
        if (props.typeCode === 'service') {
          await createServiceCopy();
          return;
        }
        if (!entityTypeId) return;
        const created = await window.matrica.admin.entities.create(entityTypeId);
        if (created?.ok && 'id' in created) {
          await window.matrica.admin.entities.setAttr(created.id, 'name', name.trim() + ' (копия)');
          if (description.trim()) await window.matrica.admin.entities.setAttr(created.id, 'description', description.trim());
          if (shop.trim()) await window.matrica.admin.entities.setAttr(created.id, 'shop', shop.trim());
          if (article.trim()) await window.matrica.admin.entities.setAttr(created.id, 'article', article.trim());
          if (unit.trim()) await window.matrica.admin.entities.setAttr(created.id, 'unit', unit.trim());
          const p = normalizeNumberValue(price);
          if (p != null) await window.matrica.admin.entities.setAttr(created.id, 'price', p);
        }
      },
    });
    return () => { props.registerCardCloseActions?.(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-registers the card-close callbacks exactly when the values those closures capture change; the missing entries (load/saveAllAndClose/saveDraftNow/clearDraft/currentDraftSnapshot and props as a whole) are body-declared helpers whose per-render identity would force an unregister/re-register cycle on every render
  }, [
    name,
    description,
    shop,
    article,
    unit,
    price,
    engineBrandIds,
    props.canEdit,
    props.typeCode,
    entityTypeId,
    props.registerCardCloseActions,
  ]);

  useLiveDataRefresh(
    async () => {
      if (dirtyRef.current) return;
      await load();
    },
    { intervalMs: 20000, domains: ['directories', 'drafts'] },
  );

  const ownerType = props.ownerType ?? 'masterdata';
  const activePhoto = useMemo(() => photos.find((p) => p.id === mainPhotoId) ?? photos[0] ?? null, [photos, mainPhotoId]);

  function isObsoleteFile(file: PhotoFileRef): boolean {
    return file.isObsolete === true;
  }

  async function togglePhotoObsoleteFlag(fileId: string, nextObsolete: boolean) {
    if (!props.canEdit || !props.canUploadFiles) return;
    const nextPhotos = photos.map((file) => {
      if (file.id !== fileId) return file;
      if (nextObsolete) return { ...file, isObsolete: true } as PhotoFileRef;
      const { isObsolete: _isObsolete, ...clean } = file;
      return clean as PhotoFileRef;
    });
    const saved = await saveFiles('photos', nextPhotos, (v) => setPhotos(Array.isArray(v) ? v.filter(isFileRef) : []));
    if (!saved.ok) {
      uploadFlow.setStatusWithTimeout(`Неуспешно: ${saved.error}`, 4500);
      return;
    }
    uploadFlow.setStatusWithTimeout(nextObsolete ? 'Фото помечено как «Устаревшая версия»' : 'Пометка снята', 1600);
  }

  const photosBlock = (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
        <strong>Фото</strong>
        <div style={{ flex: 1 }} />
        {activePhoto && props.canUploadFiles && props.canEdit && (
          <Button
            variant="ghost"
            onClick={() => {
              void togglePhotoObsoleteFlag(activePhoto.id, !isObsoleteFile(activePhoto));
            }}
          >
            {isObsoleteFile(activePhoto) ? 'Снять пометку' : 'Пометить устаревшей'}
          </Button>
        )}
        {props.canUploadFiles && props.canEdit && (
          <Button
            variant="ghost"
            onClick={async () => {
              const pickResult = await window.matrica.files.pick();
              if (!pickResult.ok || !pickResult.paths?.length) return;
              const uploads = await uploadFlow.buildTasks(pickResult.paths);
              if (!uploads) {
                uploadFlow.setStatusWithTimeout('Загрузка отменена пользователем', 1500);
                return;
              }
              uploadFlow.setStatus('');
              const uploadResult = await uploadFlow.runUploads<FileRef>(
                uploads,
                async (task, transferId) => {
                  const r = await window.matrica.files.upload({
                    path: task.path,
                    fileName: task.fileName,
                    transferId,
                    scope: { ownerType, ownerId: resolvedEntityIdRef.current, category: 'photos' },
                  });
                  return r.ok ? { ok: true as const, value: r.file } : { ok: false as const, error: r.error };
                },
                { continueOnError: true },
              );
              const added = uploadResult.successes.map((x) => x.value);
              const failed = uploadResult.failures.map((f) => `${f.task.fileName}: ${f.error}`);
              if (added.length === 0) {
                uploadFlow.setProgress({ active: false, percent: 0, label: '' });
                uploadFlow.setStatusWithTimeout(`Неуспешно: ${failed[0] ?? 'не удалось загрузить файлы'}`, 4500);
                return;
              }
              const merged = [...photos];
              for (const f of added) {
                if (!merged.find((x) => x.id === f.id)) merged.push(f);
              }
              uploadFlow.setProgress({ active: true, percent: 98, label: 'Сохранение изменений...' });
              const saved = await saveFiles('photos', merged, (v) => setPhotos(Array.isArray(v) ? v.filter(isFileRef) : []));
              uploadFlow.setProgress({ active: false, percent: 0, label: '' });
              if (!saved.ok) failed.push(`сохранение: ${saved.error}`);
              if (!mainPhotoId && merged[0]) setMainPhotoId(merged[0].id);
              if (failed.length > 0) {
                uploadFlow.setStatusWithTimeout(`Неуспешно: ${failed[0]}`, 4500);
                return;
              }
              uploadFlow.setStatusWithTimeout(`Успешно: прикреплено файлов — ${added.length}`, 1400);
            }}
          >
            Добавить фото
          </Button>
        )}
      </div>
      {uploadFlow.status ? (
        <div style={{ marginBottom: 8, color: uploadFlow.status.startsWith('Неуспешно') ? 'var(--danger)' : 'var(--subtle)', fontSize: 12 }}>{uploadFlow.status}</div>
      ) : null}
      {uploadFlow.progress.active ? (
        <div style={{ marginBottom: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--subtle)', marginBottom: 4 }}>
            <span>{uploadFlow.progress.label}</span>
            <span>{Math.max(0, Math.min(100, Math.round(uploadFlow.progress.percent)))}%</span>
          </div>
          <div style={{ height: 8, borderRadius: 0, background: 'var(--border)', overflow: 'hidden' }}>
            <div
              style={{
                width: `${Math.max(0, Math.min(100, uploadFlow.progress.percent))}%`,
                height: '100%',
                background: 'var(--button-primary-bg)',
                transition: 'width 0.2s ease',
              }}
            />
          </div>
        </div>
      ) : null}
      {activePhoto ? (
        <div style={{ display: 'grid', gap: 8 }}>
          {isObsoleteFile(activePhoto) ? (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                width: 'fit-content',
                padding: '3px 10px',
                borderRadius: 999,
                fontSize: 12,
                fontWeight: 600,
                color: '#991b1b',
                background: '#fee2e2',
                border: '1px solid #fecaca',
              }}
            >
              Устаревшая версия
            </div>
          ) : null}
          <div style={{ overflow: 'hidden', border: '1px solid var(--border)', background: 'var(--surface)' }}>
            {photoThumbs[activePhoto.id]?.dataUrl ? (
              <img
                src={photoThumbs[activePhoto.id]?.dataUrl ?? ''}
                alt=""
                style={{ width: '100%', height: 320, objectFit: 'contain', display: 'block', background: 'var(--surface)' }}
              />
            ) : (
              <div style={{ height: 320, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--subtle)' }}>
                Предпросмотр недоступен
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {photos.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setMainPhotoId(p.id)}
                style={{
                  border: p.id === activePhoto.id ? '2px solid var(--input-border-focus)' : '1px solid var(--border)',
                  borderRadius: 0,
                  overflow: 'hidden',
                  padding: 0,
                  position: 'relative',
                  background: 'var(--surface)',
                  width: 80,
                  height: 80,
                  cursor: 'pointer',
                }}
              >
                {photoThumbs[p.id]?.dataUrl ? (
                  <img
                    src={photoThumbs[p.id]?.dataUrl ?? ''}
                    alt=""
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      ...(isObsoleteFile(p) ? { filter: 'grayscale(35%) brightness(0.9)' } : {}),
                    }}
                  />
                ) : (
                  <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--subtle)' }}>
                    Фото
                  </div>
                )}
                {isObsoleteFile(p) ? (
                  <div
                    style={{
                      position: 'absolute',
                      left: 2,
                      right: 2,
                      bottom: 2,
                      padding: '2px 4px',
                      fontSize: 9,
                      fontWeight: 700,
                      textAlign: 'center',
                      color: '#fff',
                      background: 'rgba(153, 27, 27, 0.9)',
                    }}
                  >
                    Устаревшая версия
                  </div>
                ) : null}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div style={{ color: 'var(--subtle)' }}>Фото не добавлены.</div>
      )}
    </div>
  );

  const attachmentsBlock = (
    <AttachmentsPanel
      title="Файлы"
      value={attachments}
      canView={props.canViewFiles}
      canUpload={props.canUploadFiles && props.canEdit}
      scope={{ ownerType, ownerId: resolvedEntityIdRef.current, category: 'attachments' }}
      onChange={(next) => saveFiles('attachments', next, setAttachments)}
    />
  );

  const isService = props.typeCode === 'service';

  const mainFields = orderFieldsByDefs(
    [
      {
        code: 'name',
        defaultOrder: 10,
        label: 'Название',
        value: name,
        render: (
          <Input
            value={name}
            disabled={!props.canEdit}
            onChange={(e) => { dirtyRef.current = true; setName(e.target.value); }}
          />
        ),
      },
      {
        code: 'description',
        defaultOrder: 20,
        label: 'Описание',
        value: description,
        render: (
          <textarea
            value={description}
            disabled={!props.canEdit}
            onChange={(e) => { dirtyRef.current = true; setDescription(e.target.value); }}
            rows={3}
            style={{
              width: '100%',
              padding: '8px 10px',
              borderRadius: 0,
              border: '1px solid var(--input-border)',
              background: props.canEdit ? 'var(--input-bg)' : 'var(--input-bg-disabled)',
              color: 'var(--text)',
              fontSize: 14,
              lineHeight: 1.4,
              resize: 'vertical',
            }}
          />
        ),
      },
      ...(isService ? [] : [{
        code: 'shop',
        defaultOrder: 30,
        label: 'Магазин',
        value: shop,
        render: (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'start' }}>
            <SearchSelectWithCreate
              value={storeOptions.find((o) => o.label === shop)?.id ?? null}
              options={storeOptions}
              disabled={!props.canEdit}
              canCreate={props.canEdit}
              createLabel="Добавить контрагента"
              onChange={(next) => {
                dirtyRef.current = true;
                const label = storeOptions.find((o) => o.id === next)?.label ?? '';
                setShop(label);
              }}
              onCreate={async (label) => {
                const id = await createLookupEntity(storeTypeId, label);
                if (!id) return null;
                const opt = { id, label: label.trim() };
                setStoreOptions((prev) => [...prev, opt].sort((a, b) => a.label.localeCompare(b.label, 'ru')));
                dirtyRef.current = true;
                setShop(label.trim());
                return id;
              }}
            />
            {props.onOpenCustomer && storeOptions.find((o) => o.label === shop)?.id ? (
              <Button variant="outline" tone="neutral" size="sm" onClick={() => props.onOpenCustomer?.(storeOptions.find((o) => o.label === shop)?.id ?? '')}>
                Открыть
              </Button>
            ) : null}
          </div>
        ),
      },
      {
        code: 'article',
        defaultOrder: 40,
        label: 'Артикул',
        value: article,
        render: (
          <Input
            value={article}
            disabled={!props.canEdit}
            onChange={(e) => {
              dirtyRef.current = true;
              setArticle(e.target.value);
            }}
          />
        ),
      },
      ]),
      {
        code: 'unit',
        defaultOrder: 50,
        label: 'Ед. измерения',
        value: unit,
        render: (
          <SearchSelectWithCreate
            value={unitOptions.find((o) => o.label === unit)?.id ?? null}
            options={unitOptions}
            disabled={!props.canEdit}
            canCreate={props.canEdit}
            createLabel="Добавить единицу"
            onChange={(next) => {
              dirtyRef.current = true;
              const label = unitOptions.find((o) => o.id === next)?.label ?? '';
              setUnit(label);
            }}
            onCreate={async (label) => {
              const id = await createLookupEntity(unitTypeId, label);
              if (!id) return null;
              const opt = { id, label: label.trim() };
              setUnitOptions((prev) => [...prev, opt].sort((a, b) => a.label.localeCompare(b.label, 'ru')));
              dirtyRef.current = true;
              setUnit(label.trim());
              return id;
            }}
          />
        ),
      },
      {
        code: 'price',
        defaultOrder: 60,
        label: 'Цена',
        value: price,
        render: (
          <Input
            type="number"
            step="0.01"
            value={price}
            disabled={!props.canEdit}
            onChange={(e) => { dirtyRef.current = true; setPrice(e.target.value); }}
            placeholder="0"
          />
        ),
      },
      ...(isService ? [{
        code: 'engine_brand_ids',
        defaultOrder: 70,
        label: 'Марки двигателей',
        value: engineBrandIds.length,
        render: (
          <div style={{ display: 'grid', gap: 4 }}>
            <MultiSearchSelect
              values={engineBrandIds}
              options={engineBrandOptions}
              placeholder="Все марки (универсальная услуга)"
              disabled={!props.canEdit}
              onChange={(next) => {
                dirtyRef.current = true;
                setEngineBrandIds(next);
              }}
            />
            <span style={{ fontSize: 11, color: 'var(--subtle)' }}>
              Если пусто — услуга предлагается в любом наряде. Если выбраны марки — только в нарядах по этим маркам двигателя.
            </span>
          </div>
        ),
      }] : []),
      ...(isService ? [] : [
        { code: 'photos', defaultOrder: 300, label: 'Фото', value: photos.length, render: photosBlock },
      ]),
      { code: 'attachments', defaultOrder: 310, label: 'Файлы', value: Array.isArray(attachments) ? attachments.length : 0, render: attachmentsBlock },
    ],
    defs,
  );

  const headerTitle = isService ? '' : (name.trim() ? name.trim() : props.title);

  return (
    <EntityCardShell
      title={headerTitle}
      layout="two-column"
      contentMaxWidth={1280}
      cardActions={
        <CardActionBar
          canEdit={props.canEdit}
          cardLabel={isService ? 'Услуга' : undefined}
          // ИИваныч в разделе (промт КАРМАНА #176, разрез 4): кнопка в шапке карточки,
          // рядом с прочими действиями карточки.
          extraActionsLeft={<AiSectionButton section="masterdata" />}
          deleteConfirmDetail={`Будет удалена (помечена удалённой) запись справочника «${props.title}» (${props.typeCode}): «${name.trim() || props.entityId}».`}
          actions={buildCardActions({
            kind: 'masterdata',
            canEdit: props.canEdit,
            handlers: {
              save: () => {
                void saveAll().catch(() => undefined);
              },
              save_as_draft: draftCardType
                  ? () => {
                      void (async () => {
                        // Явная парковка в черновик: без записи в EAV; отменяем отложенный
                        // автосейв, чтобы он не перештамповал kind обратно в recovery.
                        cancelPendingDraftSave();
                        const ok = await saveDraftNow(currentDraftSnapshot(), 'explicit');
                        if (!ok) {
                          setStatus('Ошибка: не удалось сохранить черновик');
                          return;
                        }
                        dirtyRef.current = false;
                        props.onClose();
                      })();
                    }
                  : undefined,
              copy_to_new: () => {
                void (async () => {
                  if (props.typeCode === 'service') {
                    await createServiceCopy();
                    return;
                  }
                  if (!entityTypeId) return;
                  const created = await window.matrica.admin.entities.create(entityTypeId);
                  if (created?.ok && 'id' in created) {
                    await window.matrica.admin.entities.setAttr(created.id, 'name', name.trim() + ' (копия)');
                    if (description.trim()) await window.matrica.admin.entities.setAttr(created.id, 'description', description.trim());
                    if (shop.trim()) await window.matrica.admin.entities.setAttr(created.id, 'shop', shop.trim());
                    if (article.trim()) await window.matrica.admin.entities.setAttr(created.id, 'article', article.trim());
                    if (unit.trim()) await window.matrica.admin.entities.setAttr(created.id, 'unit', unit.trim());
                    const p = normalizeNumberValue(price);
                    if (p != null) await window.matrica.admin.entities.setAttr(created.id, 'price', p);
                  }
                })();
              },
              save_and_close: () => {
                // Закрытие — внутри saveAllAndClose и только после успешной записи.
                // Раньше закрытие висело в безусловном .then, а проверка дублей уходила
                // в рекурсию: кнопка не делала ничего — ни записи, ни закрытия.
                void saveAllAndClose().catch(() => undefined);
              },
              reset: () => {
                void load().then(() => {
                  dirtyRef.current = false;
                });
              },
              delete: () => void handleDelete(),
              close: () => props.requestClose?.(),
            },
          })}
        />
      }
      status={status ? <div style={{ color: status.startsWith('Ошибка') ? 'var(--danger)' : 'var(--subtle)' }}>{status}</div> : null}
    >
        <SectionCard style={{ padding: 12 }}>
          <DraggableFieldList
            items={mainFields}
            getKey={(f) => f.code}
            canDrag={props.canEdit}
            onReorder={(next) => {
              if (!entityTypeId) return;
              void persistFieldOrder(
                next.map((f) => f.code),
                defs,
                { entityTypeId },
              ).then(() => setDefs([...defs]));
            }}
            renderItem={(field, itemProps, _dragHandleProps, state) => (
              <div
                {...itemProps}
                className="card-row"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(160px, 200px) 1fr',
                  gap: 8,
                  alignItems: 'center',
                  padding: '4px 6px',
                  border: state.isOver ? '1px dashed var(--input-border-focus)' : '1px solid var(--card-row-border)',
                  background: state.isDragging ? 'var(--card-row-drag-bg)' : undefined,
                }}
              >
                <div
                  style={{
                    color: 'var(--subtle)',
                    alignSelf: field.code === 'description' ? 'start' : 'center',
                    paddingTop: field.code === 'description' ? 6 : 0,
                  }}
                >
                  {field.label}
                </div>
                {field.render}
              </div>
            )}
          />
        </SectionCard>
      
      {uploadFlow.renameDialog}
      <DuplicateWarningDialog
        open={dupDialogOpen}
        candidates={dupCandidates}
        newEntityData={(() => {
          const d: { name?: string; article?: string; price?: number } = {};
          const nt = name.trim();
          const at = article.trim();
          if (nt) d.name = nt;
          if (at) d.article = at;
          if (price.trim()) {
            const p = normalizeNumberValue(price);
            if (p != null) d.price = p;
          }
          return d;
        })()}
        onAction={handleDuplicateAction}
      />
    </EntityCardShell>
  );
}
