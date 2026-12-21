import {
  parsePrintTemplateLayout,
  PRODUCT_SIGNATURE_ENTITY_KEY,
  PRODUCT_SIGNATURE_TEMPLATE_NAME,
  resolveProductSignatureSlots,
  type PrintSignatureSlot,
  type PrintTemplateRow,
} from '@matricarmz/shared';

/**
 * Состав подписей печатной карточки ИЗДЕЛИЯ (Э7.3) — чтение и запись.
 *
 * Где живут: личный шаблон печати под ВИДОМ ОБЪЕКТА `engine_card_product` (свой вид —
 * чтобы шаблон состава не вытеснял личный шаблон печати карточки: `resolvePrintTemplate`
 * берёт из личных шаблонов вида первый). Новая схема хранения не заводится: тот же
 * механизм личных шаблонов печати, что и ширины колонок.
 *
 * Права: чтение — `print_forms.view`, запись — `print_forms.edit`. Прав может не быть
 * (или сервер может лежать) — тогда печать идёт с ролями по умолчанию, а не падает:
 * карточка изделия печатается всегда, даже когда подписи править нельзя.
 */

/** Личный шаблон, где живёт состав подписей. */
function personalSignatureTemplate(rows: readonly PrintTemplateRow[]): PrintTemplateRow | null {
  return (
    rows.find(
      (row) => row.ownerId !== 'shared' && String(row.name ?? '').trim() === PRODUCT_SIGNATURE_TEMPLATE_NAME,
    ) ?? null
  );
}

/**
 * Слоты подписей карточки изделия.
 *
 * `null` — прочитать не удалось (нет права `print_forms.view`, сервер недоступен):
 * печать идёт с ролями по умолчанию, а не падает. Пустой массив — оператор снял все
 * подписи, и это УВАЖАЕТСЯ (общее правило подписей программы).
 */
export async function loadProductSignatureSlots(): Promise<PrintSignatureSlot[] | null> {
  try {
    const res = await window.matrica.printForms.templates.list({ entityKey: PRODUCT_SIGNATURE_ENTITY_KEY });
    if (!res?.ok) return null;
    const rows = (res.rows ?? []) as PrintTemplateRow[];
    const row = personalSignatureTemplate(rows);
    if (!row) return resolveProductSignatureSlots(null);
    const layout = parsePrintTemplateLayout(row.layoutJson);
    return resolveProductSignatureSlots(layout.signatureSlots ?? null);
  } catch {
    return null;
  }
}

/**
 * Сохранить состав подписей: правится ТОЛЬКО состав — раскладка шаблона (колонки,
 * примечания, картинки) остаётся как была.
 */
export async function saveProductSignatureSlots(slots: readonly PrintSignatureSlot[]): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await window.matrica.printForms.templates.list({ entityKey: PRODUCT_SIGNATURE_ENTITY_KEY });
    const rows = res?.ok ? ((res.rows ?? []) as PrintTemplateRow[]) : [];
    const row = personalSignatureTemplate(rows);
    const layout = row ? parsePrintTemplateLayout(row.layoutJson) : {};
    const saved = await window.matrica.printForms.templates.save({
      ...(row?.id ? { id: row.id } : {}),
      ownerId: 'personal',
      entityKey: PRODUCT_SIGNATURE_ENTITY_KEY,
      formKey: PRODUCT_SIGNATURE_ENTITY_KEY,
      name: PRODUCT_SIGNATURE_TEMPLATE_NAME,
      layoutJson: JSON.stringify({ ...layout, signatureSlots: slots }),
      isDefault: false,
    });
    if (!saved?.ok) return { ok: false, error: String(saved?.error ?? 'не удалось сохранить подписи') };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}
