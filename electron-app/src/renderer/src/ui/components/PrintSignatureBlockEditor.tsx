import React, { useId, useMemo } from 'react';

import {
  addPrintSignatureSlot,
  productionProgramSignatureEmployeeName,
  removePrintSignatureSlot,
  updatePrintSignatureSlot,
  type PrintSignatureSlot,
  type WorkOrderSignatureEmployee,
} from '@matricarmz/shared';

import { Button } from './Button.js';
import { EntityReferenceField } from './EntityReferenceField.js';
import { Input } from './Input.js';
import { ListReorderHandle } from './ListReorderHandle.js';
import { useListReorder } from '../hooks/useListReorder.js';

/**
 * Редактор блока подписей печатной формы — общий слой (заказ владельца 23.11.2026).
 *
 * «В печатной форме блок подписей нужно сделать редактируемым, чтобы можно было
 * добавлять другие подписи, с другими людьми, с другими профессиями, должностями.
 * Добавлять и удалять подписи.»
 *
 * Строка подписи — это должность (печатается над линией) и человек: сотрудник из
 * базы **или** ФИО, вписанное от руки. Пустая строка — подпись подписывают от руки.
 *
 * Образец — блок подписей в наряде (`WorkOrderDetailsPage.tsx`): там уже умеют
 * добавлять, менять и удалять подписантов. Здесь тот же паттерн, но вынесенный в
 * общий компонент: форм, печатаемых мимо шаблона, больше одной (сегодня —
 * производственная программа), и правило подписей должно быть одно.
 *
 * Правка слота идёт **наверх** (`onChange`) — хранит её документ, а не окно
 * предпросмотра: иначе подпись, добавленная «на печать», не печаталась бы в
 * следующий раз.
 */
export function PrintSignatureBlockEditor(props: {
  /** Слоты блока: что печатается и что правится. */
  slots: readonly PrintSignatureSlot[];
  /** Сотрудники — из них выбирают подписанта. */
  employees: readonly WorkOrderSignatureEmployee[];
  /** Правка слотов: добавление, изменение, удаление. */
  onChange: (slots: readonly PrintSignatureSlot[]) => void;
  /** Подсказки должностей (подсказки в поле ввода — оператор может вписать свою). */
  suggestions?: readonly string[];
  /** Блок запрещено править (печать без права правки). */
  disabled?: boolean;
  /**
   * Режим показа.
   *
   * `edit` — правится (раздел «Подписи» в производственной программе): состав и
   * порядок подписантов задаёт оператор ЗДЕСЬ.
   *
   * `list` — только показать (окно печати): состав и порядок приходят из
   * программы, и править их здесь нельзя — иначе на бумаге окажется не то, что
   *operator выбрал в программе (заказ владельца 07.12.2026).
   */
  mode?: 'edit' | 'list';
  /** Ключ рейтинга подписантов (кто в списке выбора выше). */
  rankKey?: string;
  /** Заголовок блока над списком. */
  title?: string;
  /**
   * Индексы слотов, которые печатаются (галочка «снять подпись»). `null` — галочек
   * нет: печатаются все слоты блока.
   */
  printedIndexes?: readonly number[] | null;
  /** Переключить «печатать / не печатать» для слота (правка только этого окна). */
  onTogglePrinted?: (index: number) => void;
  /**
   * Подписи ЗАФИксированы (программа утверждена): показываем снимок и править
   * не даём — утверждённая программа хранит подписи как есть для истории.
   */
  frozen?: boolean;
}) {
  const listId = useId();
  const slots = props.slots ?? [];
  const canReorder = props.disabled !== true;

  // Перестановка строк блока — общим китом списков (промт КАРМАНА #67, D-248):
  // блок подписей наряда уже на ките (ручка «⠿»), и два одинаковых блока подписей
  // в двух формах должны вести себя одинаково.
  const reorder = useListReorder({
    rows: slots,
    canReorder,
    onReorder: (rows) => props.onChange(rows),
  });

  const employeeOptions = useMemo(
    () =>
      (props.employees ?? [])
        .map((employee) => {
          const id = String(employee.id ?? '').trim();
          if (!id) return null;
          const name = String(employee.fullName ?? employee.displayName ?? '').trim();
          const position = String(employee.position ?? '').trim();
          return { id, label: [name, position].filter(Boolean).join(' · ') };
        })
        .filter((option): option is { id: string; label: string } => option !== null),
    [props.employees],
  );

  const setSlot = (index: number, patch: Partial<PrintSignatureSlot>) => {
    props.onChange(updatePrintSignatureSlot(slots, index, patch));
  };

  /**
   * Выбор сотрудника: должность и ФИО берутся из его карточки
   * (промт КАРМАНА #876, п.2–3).
   *
   * Правило для должности — «подставить, только если её не вводили руками»:
   *  · пусто — подставляем;
   *  · в поле стоит должность ПРЕДЫДУЩЕГО выбранного сотрудника — значит, её
   *    подставили мы, и она должна уехать вместе с сотрудником;
   *  · в поле стоит одна из ролей по умолчанию (`suggestions`) — тоже шаблонная
   *    подпись, её меняем на настоящую должность;
   *  · во всех остальных случаях должность вписана руками — НЕ трогаем
   *    (владелец: «введённая руками должность не затирается»).
   *
   * Должность, вписанная руками, ПОМЕЧАЕТСЯ (`captionManual`): с неё снят
   * вопрос «карточная это должность или написанная от руки», и с этого момента
   * её не перебивает ни карточка сотрудника (смена должности в базе), ни печать.
   *
   * ФИО подставляется всегда: слот с выбранным сотрудником печатается по его
   * карточке, и в поле должно быть то же, что уйдёт на бумагу («И.О. Фамилия»).
   */
  const applyEmployee = (index: number, employeeId: string) => {
    const slot = slots[index];
    if (!slot) return;
    const employee = employeeId
      ? (props.employees ?? []).find((e) => String(e.id ?? '').trim() === employeeId) ?? null
      : null;
    const patch: Partial<PrintSignatureSlot> = { employeeId: employeeId || null };
    if (employee) {
      const position = String(employee.position ?? '').trim();
      const previous = slot.employeeId
        ? (props.employees ?? []).find((e) => String(e.id ?? '').trim() === slot.employeeId) ?? null
        : null;
      const previousPosition = String(previous?.position ?? '').trim();
      const current = String(slot.caption ?? '').trim();
      const isTemplate =
        slot.captionManual !== true &&
        (!current ||
          (!!previousPosition && current === previousPosition) ||
          (props.suggestions ?? []).some((s) => String(s ?? '').trim() === current));
      if (position && isTemplate) patch.caption = position;
      // Пометка «должность вручную»: шаблонная должность — карточная (false),
      // введённая руками — её больше не трогает никто.
      patch.captionManual = !isTemplate;
      const name = productionProgramSignatureEmployeeName(employee);
      if (name) patch.fullName = name;
    }
    props.onChange(updatePrintSignatureSlot(slots, index, patch));
  };

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {props.title ? <div style={{ fontWeight: 600, fontSize: 13 }}>{props.title}</div> : null}
      <datalist id={listId}>
        {(props.suggestions ?? []).map((caption) => (
          <option key={caption} value={caption} />
        ))}
      </datalist>
      {/* Граница списка: перетаскивание строки не должно целить в соседние списки
          формы (у наряда их три — бригада, подписи, виды работ). */}
      <div ref={reorder.scopeRef} style={{ display: 'grid', gap: 6 }}>
        {slots.map((slot, index) => {
          const employee = slot.employeeId
            ? (props.employees ?? []).find((e) => String(e.id ?? '').trim() === slot.employeeId)
            : undefined;
          const frozen = props.frozen === true;
          // Должность, которая уйдёт на печать: у черновика — ЖИВАЯ (из карточки
          // сотрудника), у утверждённой программы и у вписанной руками — как в
          // документе. Поле показывает именно её: оператор сверяет то, что уйдёт
          // на бумагу (принцип модуля).
          const livePosition = String(employee?.position ?? '').trim();
          const effectiveCaption =
            frozen || slot.captionManual === true
              ? String(slot.caption ?? '')
              : livePosition || String(slot.caption ?? '');
          // Расшифровка на печати: у черновика — из карточки («И.О. Фамилия»), у
          // утверждённой — та, что зафиксирована. В ПОЛЕ ФИО остаётся то, что
          // вписано (иначе набор текста прыгал бы на live-значение), а на
          // печати — строка подсказки ниже.
          const effectiveName = frozen
            ? String(slot.fullName ?? '').trim()
            : productionProgramSignatureEmployeeName(employee) || String(slot.fullName ?? '').trim();
          const unitLine = employee
            ? `${frozen ? 'Зафиксировано' : 'На печати'}: ${[effectiveCaption, effectiveName].filter(Boolean).join(' · ')}`
            : '';
          // Должность ИЗ КАРТОЧКИ — отдельной строкой (заказ владельца 07.12.2026):
          // оператор должен видеть, что в базе записано, иначе устаревшая должность
          // в карточке остаётся незаметной (а печатается именно она).
          const cardPositionLine = employee
            ? `В карточке: ${livePosition || '—'}`
            : '';
          const rowKey = reorder.keys[index] ?? '';
          // Режим показа: в окне печати состав и порядок приходят из программы —
          // здесь их только перечисляют (правки нет, поля не показываем).
          const readOnly = props.mode === 'list';
          if (readOnly) {
            return (
              <div
                key={`pp-signature-slot-${index}`}
                data-print-signature-row={index}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 13,
                  padding: '2px 0',
                }}
              >
                {props.printedIndexes ? (
                  <input
                    type="checkbox"
                    data-print-signature-printed={index}
                    checked={props.printedIndexes.includes(index)}
                    onChange={() => props.onTogglePrinted?.(index)}
                    title="Подпись печатается"
                    style={{ marginTop: 2 }}
                  />
                ) : null}
                <span style={{ fontWeight: 600 }}>
                  {index + 1}. {[effectiveName, effectiveCaption].filter(Boolean).join(' — ')}
                </span>
                {cardPositionLine ? (
                  <span style={{ color: 'var(--muted)' }}>{cardPositionLine}</span>
                ) : null}
              </div>
            );
          }
          return (
            <div
              // Ключ строки — НЕ по должности: должность редактируется, и ключ с ней
              // пересоздавал бы строку на каждом нажатии клавиши (терялся фокус поля).
              key={`pp-signature-slot-${index}`}
              // Маркеры кита перестановки: строки блока — обычные строки списка.
              data-list-row="true"
              data-list-row-key={rowKey}
              style={{
                display: 'grid',
                gap: 6,
                padding: '8px 10px',
                border: '1px solid var(--border)',
                borderRadius: 8,
                background: 'var(--surface)',
                ...reorder.rowStyle(rowKey),
              }}
              onDragOver={reorder.onDragOver}
              onDrop={reorder.onDrop}
            >
              <div
                style={{
                  // Поля складываются по ширине: в узкой колонке превью (240–300 px)
                  // четыре поля в ряд нечитаемы, в широкой — помещаются в строку.
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                  gap: 8,
                  alignItems: 'center',
                }}
              >
                {props.printedIndexes ? (
                  <input
                    type="checkbox"
                    data-print-signature-printed={index}
                    checked={props.printedIndexes.includes(index)}
                    onChange={() => props.onTogglePrinted?.(index)}
                    title="Подпись печатается"
                    style={{ marginTop: 2 }}
                  />
                ) : null}
                <Input
                  list={listId}
                  value={effectiveCaption}
                  disabled={props.disabled === true}
                  placeholder="Должность (напр. «Начальник цеха»)"
                  // Правка должности руками — пометка в слоте: её больше не
                  // перебивает карточка сотрудника (смена должности в базе).
                  onChange={(e) => setSlot(index, { caption: e.target.value, captionManual: true })}
                />
                <EntityReferenceField
                  target="employee"
                  targetLabel="Сотрудник"
                  value={slot.employeeId || null}
                  options={employeeOptions}
                  disabled={props.disabled === true}
                  optionsReady
                  rankKey={props.rankKey ?? 'employee:print-signature'}
                  onChange={(next) => applyEmployee(index, next || '')}
                  placeholder="Сотрудник (пусто — подпись от руки)"
                />
                <Input
                  value={slot.fullName}
                  disabled={props.disabled === true}
                  placeholder="ФИО (пусто — из карточки сотрудника)"
                  onChange={(e) => setSlot(index, { fullName: e.target.value })}
                />
                {props.disabled ? (
                  <span />
                ) : (
                  <Button
                    variant="ghost"
                    style={{ color: 'var(--danger)' }}
                    onClick={() => props.onChange(removePrintSignatureSlot(slots, index))}
                  >
                    Удалить
                  </Button>
                )}
                {/* Ручка перемещения — общая (кит списков), как в блоке подписей наряда. */}
                {canReorder ? (
                  <ListReorderHandle {...reorder.handleProps(rowKey, { label: `подпись ${index + 1}` })} />
                ) : (
                  <span />
                )}
              </div>
              <div style={{ fontSize: 12, color: 'var(--muted)', minHeight: 14, wordBreak: 'break-word' }}>
                {unitLine || (slot.employeeId ? '' : 'Подпись и расшифровка от руки')}
                {cardPositionLine ? (
                  <>
                    {unitLine ? ' · ' : ''}
                    {cardPositionLine}
                  </>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      {slots.length === 0 ? <div style={{ color: 'var(--muted)', fontSize: 12 }}>Подписи не добавлены</div> : null}
      {props.disabled ? null : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="ghost" onClick={() => props.onChange(addPrintSignatureSlot(slots, {}))}>
            + Добавить подпись
          </Button>
        </div>
      )}
    </div>
  );
}
