/**
 * Отчёт «Партии деталей по договору» — общий каталог отчётов (этап 3 плана
 * part-lots-by-contract-position-2026-12).
 *
 * Партии живут в серверных таблицах (`erp_part_lots`/`erp_part_lot_movements`),
 * поэтому отчёт строится через REST `/warehouse/part-lots/contract-report`, а не
 * из локальной реплики. Правило баланса при этом одно — `shared/src/domain/partLots.ts`:
 * его же считает сервер, поэтому цифры здесь совпадают со страницей «Партии деталей».
 */
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import {
  pickHumanText,
  type PartLotReportRow,
  type ReportCellValue,
  type ReportPresetFilters,
  type ReportPresetPreviewResult,
} from '@matricarmz/shared';

import { partLotsContractReport } from '../../partLotService.js';
import { getPreset, loadSnapshot, type ReportBuildContext } from '../context.js';
import { UNKNOWN_CONTRACT_LABEL, entityLabel } from '../format.js';

const REPORT_NOTE =
  'План — из позиций договора (с учётом ручной правки в карточке партии); факты — по журналу партий. ' +
  '«Отремонтировано» = готово + отгружено; «в работе» = на заводе минус готовое; списанное в «отгружено» не входит.';

function asRow(value: unknown): PartLotReportRow | null {
  if (!value || typeof value !== 'object') return null;
  return value as PartLotReportRow;
}

function cellNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export async function buildPartLotsContractReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
  ctx?: ReportBuildContext,
): Promise<ReportPresetPreviewResult> {
  const contractId = String(filters?.contractId ?? '').trim();
  if (!contractId) return { ok: false, error: 'Выберите договор для отчёта' };

  const apiBaseUrl = String(ctx?.apiBaseUrl ?? '').trim();
  if (!ctx?.sysDb || !apiBaseUrl) {
    return { ok: false, error: 'Нужна связь с сервером для отчёта по партиям деталей' };
  }

  const response = await partLotsContractReport(ctx.sysDb, apiBaseUrl, contractId);
  if (!response.ok) {
    return { ok: false, error: String(response.error ?? 'Не удалось построить отчёт по договору') };
  }

  const rows: Array<Record<string, ReportCellValue>> = (response.rows ?? []).map((raw) => {
    const row = asRow(raw) ?? ({} as PartLotReportRow);
    const atPlant = cellNumber(row.atPlant);
    const ready = cellNumber(row.ready);
    return {
      partName: row.nomenclatureName || '—',
      partCode: row.nomenclatureCode ?? '',
      plan: cellNumber(row.plan),
      received: cellNumber(row.received),
      inWork: Math.max(0, atPlant - ready),
      ready,
      repaired: cellNumber(row.repaired),
      shipped: cellNumber(row.shipped),
      scrapped: cellNumber(row.scrapped),
    };
  });

  const totalRaw = asRow(response.total);
  const totalReady = cellNumber(totalRaw?.ready);
  const total = totalRaw
    ? {
        planQty: cellNumber(totalRaw.plan),
        receivedQty: cellNumber(totalRaw.received),
        inWorkQty: Math.max(0, cellNumber(totalRaw.atPlant) - totalReady),
        readyQty: totalReady,
        totalRepaired: cellNumber(totalRaw.repaired),
        shippedQty: cellNumber(totalRaw.shipped),
        scrappedQty: cellNumber(totalRaw.scrapped),
      }
    : undefined;

  const snapshot = await loadSnapshot(db);
  const contractLabel =
    pickHumanText(entityLabel(snapshot.attrsByEntity.get(contractId), '')) || UNKNOWN_CONTRACT_LABEL;
  const preset = getPreset('part_lots_contract');

  return {
    ok: true,
    presetId: 'part_lots_contract',
    title: preset.title,
    subtitle: `Договор ${contractLabel} · позиций: ${rows.length}`,
    columns: preset.columns,
    rows,
    ...(total ? { totals: total } : {}),
    footerNotes: [REPORT_NOTE],
    generatedAt: Date.now(),
  };
}
