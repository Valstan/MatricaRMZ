import type { PrintSignatureSlot } from '@matricarmz/shared';

import { escapeHtml } from './printPreview.js';

/**
 * Блок подписей на печатной форме карточки ИЗДЕЛИЯ (Э7.3).
 *
 * Вид — как у наряда и акта (`engineInventoryPrintHtml.ts`): должность над строкой,
 * строка «Подпись:» под руку, «ФИО:» (если подписант выбран) и «Дата:».
 * Разметка — инлайном: лист печатается и выгружается в файл, и классы в файле не
 * едут.
 */
export function productSignatureHtml(
  slots: readonly PrintSignatureSlot[],
  opts?: { employeeNames?: Record<string, string> },
): string {
  const names = opts?.employeeNames ?? {};
  const rows = (slots ?? [])
    .map((slot) => {
      const caption = String(slot.caption ?? '').trim();
      const employeeId = String(slot.employeeId ?? '').trim();
      const fullName = String(slot.fullName ?? '').trim() || (employeeId ? String(names[employeeId] ?? '').trim() : '');
      const line = (label: string, value: string) =>
        `<div style="display:flex;gap:6px;align-items:baseline;margin-top:3px">` +
        `<span style="min-width:78px;font-size:11px;color:#555">${escapeHtml(label)}</span>` +
        `<span style="flex:1;border-bottom:1px solid #333;min-height:14px;font-size:11px">${escapeHtml(value)}</span>` +
        `</div>`;
      return (
        `<div style="margin-bottom:14px;break-inside:avoid">` +
        `<div style="font-size:11px;font-weight:700;margin-bottom:2px">${escapeHtml(caption || 'Подпись')}</div>` +
        line('Подпись:', '') +
        line('ФИО:', fullName) +
        line('Дата:', '') +
        `</div>`
      );
    })
    .join('');
  if (!rows) return '';
  return (
    `<div style="margin-top:12px">` +
    `<div style="font-size:11px;color:#555;margin-bottom:6px">Подписи ставятся от руки; ФИО подписанта можно вписать заранее.</div>` +
    rows +
    `</div>`
  );
}
