/**
 * Отчёты этапа D плана engine-visits-and-part-instances-2026-12: состав сборки,
 * ушедшие на двигатели детали за период, история экземпляра и резервы ремфонда.
 *
 * Строки сборки — серверная таблица (`/warehouse/assembly-lines`), поэтому первые два
 * отчёта и резервы читают её через REST; история экземпляра — из локальной реплики
 * (`erp_part_instances`/`erp_part_instance_events`).
 */
import { isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import {
  assemblyLineStatusLabel,
  engineVisitKindLabel,
  partInstanceEventLabel,
  partInstanceStatusLabel,
  pickHumanText,
  type AssemblyLineRecord,
  type ReportCellValue,
  type ReportPresetFilters,
  type ReportPresetPreviewResult,
} from '@matricarmz/shared';

import {
  erpEngineVisits,
  erpNomenclature,
  erpPartInstanceEvents,
  erpPartInstances,
} from '../../../database/schema.js';
import { assemblyLinesList } from '../../assemblyLineService.js';
import { asArray, normalizeText, readPeriod, safeJsonParse, toNumber } from '../format.js';
import { getPreset, loadSnapshot, type ReportBuildContext, type Snapshot } from '../context.js';
import { BRAND_MISSING, UNKNOWN_ENGINE_NUMBER_LABEL, relatedEntityLabel } from '../options.js';

function engineIdentity(snapshot: Snapshot, engineId: string): { number: string; brand: string } {
  const attrs = snapshot.attrsByEntity.get(engineId) ?? {};
  const number = pickHumanText(attrs.engine_number) || snapshot.rmzByEngineId.get(engineId) || UNKNOWN_ENGINE_NUMBER_LABEL;
  const brandId = normalizeText(attrs.engine_brand_id, '');
  const brand = pickHumanText(relatedEntityLabel(snapshot, brandId), attrs.engine_brand) || BRAND_MISSING;
  return { number, brand };
}

function visitLabel(seq: number | null | undefined, kind: string | null | undefined): string {
  if (seq == null) return '—';
  const kindLabel = kind ? engineVisitKindLabel(kind) : '';
  return 'Заезд ' + seq + (kindLabel ? ' · ' + kindLabel : '');
}

async function loadAssemblyRows(
  ctx: ReportBuildContext | undefined,
  args?: { status?: string | null },
): Promise<{ ok: true; rows: AssemblyLineRecord[] } | { ok: false; error: string }> {
  const apiBaseUrl = String(ctx?.apiBaseUrl ?? '').trim();
  if (!ctx?.sysDb || !apiBaseUrl) return { ok: false, error: 'Нужна связь с сервером для отчёта по сборке' };
  const res = await assemblyLinesList(ctx.sysDb, apiBaseUrl, args ?? {});
  if (!res.ok) return { ok: false, error: String(res.error ?? 'Не удалось получить строки сборки') };
  return { ok: true, rows: (res.rows ?? []) as AssemblyLineRecord[] };
}

function matchesPartQuery(line: AssemblyLineRecord, query: string): boolean {
  if (!query) return true;
  const hay = [line.nomenclatureName ?? '', line.nomenclatureCode ?? '', line.serialNumber ?? '', line.partInstanceId ?? '']
    .join(' ')
    .toLowerCase();
  return hay.includes(query);
}

export async function buildAssemblyCompositionReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
  ctx?: ReportBuildContext,
): Promise<ReportPresetPreviewResult> {
  const engineIds = asArray(filters?.engineIds);
  const status = normalizeText(filters?.status, 'all');
  const partQuery = normalizeText(filters?.partSearch, '').toLowerCase();
  const fetched = await loadAssemblyRows(ctx, status && status !== 'all' ? { status } : {});
  if (!fetched.ok) return { ok: false, error: fetched.error };
  const snapshot = await loadSnapshot(db);
  const rows: Array<Record<string, ReportCellValue>> = [];
  for (const line of fetched.rows) {
    if (engineIds.length > 0 && !engineIds.includes(line.engineEntityId)) continue;
    if (!matchesPartQuery(line, partQuery)) continue;
    const engine = engineIdentity(snapshot, line.engineEntityId);
    rows.push({
      engineLabel: engine.number,
      engineBrand: engine.brand,
      visit: visitLabel(line.visitSeq, line.visitKind),
      partName: line.nomenclatureName || line.partInstanceId || '—',
      partCode: line.nomenclatureCode || '',
      serialNumber: line.serialNumber || '',
      qty: line.qty,
      statusLabel: assemblyLineStatusLabel(line.status),
      installedAt: line.installedAt ?? null,
      removedAt: line.removedAt ?? null,
      author: line.createdBy || '',
    });
  }
  rows.sort((a, b) => String(a.engineLabel).localeCompare(String(b.engineLabel), 'ru') || String(a.visit).localeCompare(String(b.visit), 'ru'));
  const preset = getPreset('assembly_composition');
  return {
    ok: true,
    presetId: 'assembly_composition',
    title: preset.title,
    subtitle: rows.length === 0 ? 'Нет строк сборки по фильтру' : 'Строк: ' + rows.length,
    columns: preset.columns,
    rows,
    totals: { lines: rows.length, totalQty: rows.reduce((sum, row) => sum + Number(row.qty ?? 0), 0) },
    generatedAt: Date.now(),
  };
}

export async function buildAssemblyConsumedPeriodReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
  ctx?: ReportBuildContext,
): Promise<ReportPresetPreviewResult> {
  const period = readPeriod(filters);
  const engineIds = asArray(filters?.engineIds);
  const partQuery = normalizeText(filters?.partSearch, '').toLowerCase();
  const fetched = await loadAssemblyRows(ctx, {});
  if (!fetched.ok) return { ok: false, error: fetched.error };
  const snapshot = await loadSnapshot(db);
  const rows: Array<Record<string, ReportCellValue>> = [];
  for (const line of fetched.rows) {
    if (line.installedAt == null) continue;
    if (period.startMs !== undefined && line.installedAt < period.startMs) continue;
    if (line.installedAt > period.endMs) continue;
    if (engineIds.length > 0 && !engineIds.includes(line.engineEntityId)) continue;
    if (!matchesPartQuery(line, partQuery)) continue;
    const engine = engineIdentity(snapshot, line.engineEntityId);
    rows.push({
      installedAt: line.installedAt,
      engineLabel: engine.number,
      engineBrand: engine.brand,
      visit: visitLabel(line.visitSeq, line.visitKind),
      partName: line.nomenclatureName || line.partInstanceId || '—',
      partCode: line.nomenclatureCode || '',
      serialNumber: line.serialNumber || '',
      qty: line.qty,
      removedAt: line.removedAt ?? null,
      statusLabel: assemblyLineStatusLabel(line.status),
      author: line.createdBy || '',
    });
  }
  rows.sort((a, b) => Number(b.installedAt ?? 0) - Number(a.installedAt ?? 0));
  const preset = getPreset('assembly_consumed_period');
  return {
    ok: true,
    presetId: 'assembly_consumed_period',
    title: preset.title,
    subtitle: rows.length === 0 ? 'Нет установленных деталей за период' : 'Установлено строк: ' + rows.length,
    columns: preset.columns,
    rows,
    totals: { lines: rows.length, totalQty: rows.reduce((sum, row) => sum + Number(row.qty ?? 0), 0) },
    generatedAt: Date.now(),
  };
}

export async function buildPartInstanceHistoryReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
): Promise<ReportPresetPreviewResult> {
  const period = readPeriod(filters);
  const query = normalizeText(filters?.instanceQuery, '').toLowerCase();
  const [eventRows, instanceRows, visitRows, nomenRows, snapshot] = await Promise.all([
    db.select().from(erpPartInstanceEvents).where(isNull(erpPartInstanceEvents.deletedAt)),
    db.select().from(erpPartInstances).where(isNull(erpPartInstances.deletedAt)),
    db.select().from(erpEngineVisits).where(isNull(erpEngineVisits.deletedAt)),
    db.select({ id: erpNomenclature.id, code: erpNomenclature.code, name: erpNomenclature.name }).from(erpNomenclature).where(isNull(erpNomenclature.deletedAt)),
    loadSnapshot(db),
  ]);
  const instanceById = new Map<string, typeof erpPartInstances.$inferSelect>();
  for (const row of instanceRows) instanceById.set(String(row.id), row);
  const nomenById = new Map<string, { code: string; name: string }>();
  for (const row of nomenRows) nomenById.set(String(row.id), { code: String(row.code ?? ''), name: String(row.name ?? '') });
  const visitById = new Map<string, typeof erpEngineVisits.$inferSelect>();
  for (const row of visitRows) visitById.set(String(row.id), row);

  const rows: Array<Record<string, ReportCellValue>> = [];
  for (const raw of eventRows) {
    const eventAt = Number(raw.createdAt ?? 0);
    if (period.startMs !== undefined && eventAt < period.startMs) continue;
    if (eventAt > period.endMs) continue;
    const instance = instanceById.get(String(raw.instanceId));
    const nomen = instance ? nomenById.get(String(instance.nomenclatureId)) : undefined;
    const instanceQueryText = [
      instance?.serialNumber ?? '',
      instance?.partLabel ?? '',
      nomen?.name ?? '',
      nomen?.code ?? '',
    ]
      .join(' ')
      .toLowerCase();
    if (query && !instanceQueryText.includes(query)) continue;
    const payloadRaw = safeJsonParse(raw.payloadJson ?? null);
    const payload = payloadRaw && typeof payloadRaw === 'object' && !Array.isArray(payloadRaw)
      ? (payloadRaw as Record<string, unknown>)
      : null;
    const engineId = String(raw.engineEntityId ?? instance?.sourceEngineEntityId ?? '');
    const engine = engineIdentity(snapshot, engineId);
    const visitId = String(raw.visitId ?? '');
    const visit = visitId ? visitById.get(visitId) : undefined;
    const documentNo = payload && typeof payload.documentDocNo === 'string' ? payload.documentDocNo : '';
    const qtyValue = payload && payload.qty != null ? toNumber(payload.qty) : null;
    rows.push({
      eventAt,
      eventLabel: partInstanceEventLabel(String(raw.eventType ?? '')),
      partName: nomen?.name || instance?.partLabel || '—',
      partCode: nomen?.code || '',
      serialNumber: instance?.serialNumber || '',
      qty: qtyValue,
      instanceStatusLabel: instance ? partInstanceStatusLabel(String(instance.status)) : '—',
      author: raw.createdBy ? String(raw.createdBy) : '',
      engineLabel: engineId ? engine.number : '—',
      visit: visit ? visitLabel(visit.seq, visit.kind) : '—',
      document: documentNo || '',
      note: raw.note ? String(raw.note) : '',
    });
  }
  rows.sort((a, b) => Number(b.eventAt ?? 0) - Number(a.eventAt ?? 0));
  const preset = getPreset('part_instance_history');
  return {
    ok: true,
    presetId: 'part_instance_history',
    title: preset.title,
    subtitle: rows.length === 0 ? 'Нет событий по фильтру' : 'Записей: ' + rows.length,
    columns: preset.columns,
    rows,
    totals: { events: rows.length },
    generatedAt: Date.now(),
  };
}

export async function buildRepairFundReservesReport(
  db: BetterSQLite3Database,
  filters: ReportPresetFilters | undefined,
  ctx?: ReportBuildContext,
): Promise<ReportPresetPreviewResult> {
  const engineIds = asArray(filters?.engineIds);
  const partQuery = normalizeText(filters?.partSearch, '').toLowerCase();
  const fetched = await loadAssemblyRows(ctx, { status: 'reserved' });
  if (!fetched.ok) return { ok: false, error: fetched.error };
  const snapshot = await loadSnapshot(db);
  const rows: Array<Record<string, ReportCellValue>> = [];
  for (const line of fetched.rows) {
    if (engineIds.length > 0 && !engineIds.includes(line.engineEntityId)) continue;
    if (!matchesPartQuery(line, partQuery)) continue;
    const engine = engineIdentity(snapshot, line.engineEntityId);
    rows.push({
      engineLabel: engine.number,
      engineBrand: engine.brand,
      visit: visitLabel(line.visitSeq, line.visitKind),
      partName: line.nomenclatureName || line.partInstanceId || '—',
      partCode: line.nomenclatureCode || '',
      serialNumber: line.serialNumber || '',
      qty: line.qty,
      reservedAt: line.createdAt,
      author: line.createdBy || '',
    });
  }
  rows.sort((a, b) => Number(b.reservedAt ?? 0) - Number(a.reservedAt ?? 0));
  const preset = getPreset('repair_fund_reserves');
  return {
    ok: true,
    presetId: 'repair_fund_reserves',
    title: preset.title,
    subtitle: rows.length === 0 ? 'Активных резервов нет' : 'Резервов: ' + rows.length,
    columns: preset.columns,
    rows,
    totals: { lines: rows.length, totalQty: rows.reduce((sum, row) => sum + Number(row.qty ?? 0), 0) },
    generatedAt: Date.now(),
  };
}
