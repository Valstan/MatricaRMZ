import React, { useCallback, useMemo, useRef, useState } from 'react';

import {
  NOMENCLATURE_ITEM_TYPE_LABELS,
  PRODUCT_WORK_KINDS,
  PRODUCT_WORK_KIND_LABELS,
  type NomenclatureItemType,
  type ProductWorkKind,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { EntityReferenceField } from './EntityReferenceField.js';
import { Input } from './Input.js';
import { fromInputDateValue } from '../utils/dateUtils.js';
import type { SearchSelectOption } from './SearchSelect.js';

/**
 * ПРИЁМ ИЗДЕЛИЯ НА РЕМОНТ (нитка «карточка продукции», шаг Э5.2).
 *
 * Карточка изделия — та же карточка двигателя, но с `product_type` = product: изделие
 * называется своим наименованием (двигатель — маркой), у него есть позиция номенклатуры
 * и вид работ (ремонт/изготовление).
 *
 * **Наименование обязательно уже при создании.** Дверь записи карточки
 * (`saveEngineCardGated`) требует имени у карточки изделия (домен
 * `productCardNameMissing`, Э5.2a) — создать карточку без него нельзя; дописать имя
 * потом можно (оператор сохранит карточку ещё раз).
 *
 * **Карточка пишется локально и уходит push'ем** — та же дверь, что у двигателей:
 * приём работает офлайн (планшет в цеху без сети), карточка уедет на сервер, когда
 * связь появится.
 *
 * **Позиции номенклатуры грузятся лениво и из локальной реплики** (как в карточке
 * двигателя, Э3.2): в реплике их больше двух тысяч, а `warehouse:nomenclature:list`
 * отдаёт локальную копию, когда сервер недоступен ⇒ пикер работает и без сети.
 *
 * Номер изделия выдаёт сервер (Э5.1, реестр `erp_product_card_numbers`): оператор
 * номера не вводит — номер придёт в карточку с pull'ом.
 */
export function ProductIntakeDialog(props: {
  onClose: () => void;
  /** Карточка создана и записана — открыть её. */
  onAccepted: (engineId: string) => void;
  /** Право видеть справочник номенклатуры (`erp.dictionary.view`). */
  canViewNomenclature?: boolean;
}) {
  const [name, setName] = useState('');
  const [positionId, setPositionId] = useState<string | null>(null);
  const [workKind, setWorkKind] = useState<ProductWorkKind | ''>('');
  const [arrivalDate, setArrivalDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [nomenclatureOptions, setNomenclatureOptions] = useState<SearchSelectOption[]>([]);
  const [nomenclatureLoading, setNomenclatureLoading] = useState(false);
  /** Список позиций загружен (или загрузка провалилась) — дальше пустой список значит «нет позиций». */
  const [nomenclatureLoaded, setNomenclatureLoaded] = useState(false);
  const nomenclatureRequestedRef = useRef(false);
  /** Счётчик позиций — нужен сразу после загрузки (state ещё не обновлён). */
  const nomenclatureCountRef = useRef(0);

  const loadNomenclatureOptions = useCallback(async () => {
    if (nomenclatureRequestedRef.current) return;
    if (!props.canViewNomenclature) return;
    nomenclatureRequestedRef.current = true;
    setNomenclatureLoading(true);
    try {
      // Страницами — молча обрезанный список (позиций больше потолка) показал бы
      // оператору не все варианты.
      const pageSize = 500;
      let offset = 0;
      const merged: Array<{ id?: unknown; name?: unknown; code?: unknown; itemType?: unknown }> = [];
      for (;;) {
        const res = await window.matrica.warehouse.nomenclatureList({
          isActive: true,
          limit: pageSize,
          offset,
        });
        if (!res?.ok) {
          nomenclatureRequestedRef.current = false;
          return;
        }
        const batch = (res.rows ?? []) as Array<{
          id?: unknown;
          name?: unknown;
          code?: unknown;
          itemType?: unknown;
        }>;
        merged.push(...batch);
        if (!res.hasMore || batch.length === 0) break;
        offset += pageSize;
        if (offset > 100_000) break;
      }
      setNomenclatureOptions(
        merged.map((row) => ({
          id: String(row.id ?? ''),
          label: `${String(row.name ?? '')}${row.code ? ` (${String(row.code)})` : ''}`,
          hintText:
            NOMENCLATURE_ITEM_TYPE_LABELS[(String(row.itemType ?? '') || 'material') as NomenclatureItemType] ?? '',
        })),
      );
      nomenclatureCountRef.current = merged.length;
    } catch {
      nomenclatureRequestedRef.current = false;
    } finally {
      setNomenclatureLoading(false);
      setNomenclatureLoaded(true);
    }
  }, [props.canViewNomenclature]);

  const trimmedName = name.trim();
  const canPickPosition = props.canViewNomenclature === true;
  async function accept() {
    if (!trimmedName) {
      setError('У изделия должно быть наименование: изделие называется своим именем, а не маркой двигателя.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      // Список позиций мог ещё не подниматься (оператор не открывал пикер). Если право
      // есть — поднимаем сейчас: позиция обязательна, когда её РЕАЛЬНО можно выбрать.
      if (canPickPosition && !nomenclatureLoaded) {
        await loadNomenclatureOptions();
      }
      const mustPickPosition = canPickPosition && nomenclatureCountRef.current > 0;
      if (!positionId && mustPickPosition) {
        setError('Выберите позицию номенклатуры — по ней изделие опознаётся на складе.');
        return;
      }
      // Карточка — та же строка карточки двигателя; вид экземпляра отличает изделие.
      // `engines.create()` только выделяет id (deferred-create) ⇒ отбитая запись не
      // оставит «призрачную» карточку.
      const created = await window.matrica.engines.create();
      const engineId = String(created?.id ?? '');
      if (!engineId) throw new Error('карточка не создана');
      const res = (await window.matrica.engines.card.save({
        id: engineId,
        fields: {
          product_type: 'product',
          product_name: trimmedName,
          // Позицию номенклатуры можно не указать только когда оператор не видит
          // справочник (нет права `erp.dictionary.view`) — тогда её допишут в карточке.
          ...(positionId ? { nomenclature_id: positionId } : {}),
          ...(workKind ? { work_kind: workKind } : {}),
          ...(arrivalDate ? { arrival_date: fromInputDateValue(arrivalDate) } : {}),
        },
      })) as { ok?: boolean; error?: string } | null;
      if (!res?.ok) {
        setError(String(res?.error ?? 'не удалось записать карточку изделия'));
        return;
      }
      props.onAccepted(engineId);
    } catch (e) {
      setError(String(e ?? 'не удалось принять изделие'));
    } finally {
      setBusy(false);
    }
  }

  const positionField = useMemo(
    () => (
      <div
        style={{ display: 'grid', gap: 4 }}
        data-nomenclature-picker
        onPointerDown={() => void loadNomenclatureOptions()}
        onFocusCapture={() => void loadNomenclatureOptions()}
      >
        <EntityReferenceField
          target="nomenclature"
          targetLabel="Позиция номенклатуры"
          value={positionId}
          onChange={setPositionId}
          options={nomenclatureOptions}
          optionsReady={!nomenclatureLoading}
          placeholder={canPickPosition ? 'Найти позицию номенклатуры' : 'Нет права видеть справочник номенклатуры'}
          disabled={!canPickPosition}
        />
      </div>
    ),
    [canPickPosition, loadNomenclatureOptions, nomenclatureLoading, nomenclatureOptions, positionId],
  );

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 60,
      }}
      data-product-intake-dialog
    >
      <div
        style={{
          background: 'var(--surface, #fff)',
          borderRadius: 12,
          padding: 18,
          width: 520,
          maxWidth: '94vw',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ fontWeight: 800, fontSize: 16, flex: '1 1 auto' }}>Принять изделие на ремонт</div>
          <Button variant="ghost" onClick={props.onClose} disabled={busy}>
            ✕ Закрыть
          </Button>
        </div>

        <label style={{ display: 'grid', gap: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Наименование изделия *</span>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Например: Редуктор главный"
            data-product-intake-name
            autoFocus
          />
        </label>

        <label style={{ display: 'grid', gap: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Позиция номенклатуры *</span>
          {positionField}
          {canPickPosition && nomenclatureLoaded && nomenclatureOptions.length === 0 ? (
            // Список пуст (офлайн без реплики или пустой справочник) — приём не
            // блокируем: позицию допишут в карточке.
            <div style={{ fontSize: 12, color: 'var(--warning, #b45309)' }} data-product-intake-position-hint>
              Список позиций номенклатуры недоступен (офлайн?) — принимаем без позиции, её
              допишут в карточке.
            </div>
          ) : null}
        </label>

        <div style={{ display: 'grid', gap: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Вид работ</span>
          <div style={{ display: 'flex', gap: 8 }}>
            {PRODUCT_WORK_KINDS.map((kind) => (
              <Button
                key={kind}
                variant={workKind === kind ? 'primary' : 'outline'}
                onClick={() => setWorkKind(workKind === kind ? '' : kind)}
                disabled={busy}
                data-product-intake-work-kind={kind}
              >
                {PRODUCT_WORK_KIND_LABELS[kind]}
              </Button>
            ))}
          </div>
        </div>

        <label style={{ display: 'grid', gap: 4 }}>
          <span style={{ fontSize: 12, color: 'var(--subtle)' }}>Дата приёмки на завод</span>
          <Input
            type="date"
            value={arrivalDate}
            onChange={(e) => setArrivalDate(e.target.value)}
            data-product-intake-arrival
          />
        </label>

        <div style={{ fontSize: 12, color: 'var(--subtle)' }}>
          Номер изделия выдаст сервер — вводить его не нужно. Карточка запишется локально и
          уйдёт на сервер, когда появится связь.
        </div>

        {error ? (
          <div style={{ color: 'var(--danger)', fontSize: 12 }} data-product-intake-error>
            {error}
          </div>
        ) : null}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button variant="ghost" onClick={props.onClose} disabled={busy}>
            Отмена
          </Button>
          <Button onClick={() => void accept()} disabled={busy} data-product-intake-accept>
            {busy ? 'Принимаем…' : 'Принять изделие'}
          </Button>
        </div>
      </div>
    </div>
  );
}
