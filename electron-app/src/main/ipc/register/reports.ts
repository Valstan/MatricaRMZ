import { ipcMain } from 'electron';
import {
  LIST_FILTER_TEMPLATE_KEYS,
  REPORT_PRESET_ALIASES,
  REPORT_PRESET_DEFINITIONS,
  reportHistorySignature,
  resolveFilterTemplateKey,
  resolveReportPresetId,
  sanitizeCustomReportSpec,
  type CustomReportTemplate,
} from '@matricarmz/shared';

import type { IpcContext } from '../ipcContext.js';
import { requirePermOrResult } from '../ipcContext.js';
import { findTemplate, listTemplates, removeTemplate, sanitizeTemplateRow, upsertTemplate } from '../../services/customReportTemplatesBucket.js';

import {
  buildReportByPreset,
  buildPeriodStagesCsv,
  buildPeriodStagesCsvByLink,
  buildDefectSupplyReport,
  exportReportPreset1cXml,
  exportReportPresetCsv,
  exportReportPresetPdf,
  exportDefectSupplyReportPdf,
  getReportPresetList,
  printDefectSupplyReport,
  printReportPreset,
} from '../../services/reportService.js';
import { SettingsKey, settingsGetString, settingsSetString } from '../../services/settingsStore.js';
import { and, desc, eq, gte, isNull, like } from 'drizzle-orm';
import { auditLog } from '../../database/schema.js';
import {
  exportCustomReportCsv,
  listCustomReportSources,
  printCustomReport,
  runCustomReport,
} from '../../services/customReportService.js';
import {
  reportsBuilderExport,
  reportsBuilderExportPdf,
  reportsBuilderMeta,
  reportsBuilderPreview,
  reportsBuilderPrint,
} from '../../services/reportsBuilderService.js';

// Валидны и канонические id, и алиасы прежних отчётов (engines_list и т.п.):
// старые ссылки/избранное/шаблоны резолвятся в объединённый пресет.
const VALID_PRESET_IDS = new Set<string>([
  ...REPORT_PRESET_DEFINITIONS.map((preset) => String(preset.id)),
  ...Object.keys(REPORT_PRESET_ALIASES),
]);

/**
 * Ключи шаблонов фильтров: пресеты отчётов И списки программы (промт КАРМАНА #181).
 * Список двигателей берёт тот же механизм шаблонов, поэтому его ключ должен проходить
 * ту же дверь — иначе шаблоны не доедут в профиль и не переживут другой компьютер.
 */
const VALID_FILTER_TEMPLATE_KEYS = new Set<string>([...VALID_PRESET_IDS, ...LIST_FILTER_TEMPLATE_KEYS]);
const REPORT_HISTORY_LIMIT = 50;
const REPORT_HISTORY_DEFAULT_LIMIT = 20;
const REPORT_USER_SCOPE_FALLBACK = '__global__';

type ReportHistoryEntry = {
  presetId: string;
  title: string;
  generatedAt: number;
  filters?: Record<string, unknown>;
  disabled?: string[];
  rowCount?: number;
  times?: number;
};

/** Потолок на объём сохранённых настроек — как у шаблонов фильтров: журнал не должен пухнуть. */
const HISTORY_FILTERS_JSON_LIMIT = 4000;

function sanitizeHistoryFilters(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'object' || raw == null || Array.isArray(raw)) return undefined;
  try {
    const json = JSON.stringify(raw);
    if (!json || json.length > HISTORY_FILTERS_JSON_LIMIT) return undefined;
  } catch {
    return undefined;
  }
  return raw as Record<string, unknown>;
}

function resolveUserScope(rawUserId: unknown): string {
  const userId = String(rawUserId ?? '').trim();
  return userId || REPORT_USER_SCOPE_FALLBACK;
}

function parseByScope<T>(raw: string | null): Record<string, T> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed as Record<string, T>;
  } catch {
    // ignore broken JSON
  }
  return {};
}

function sanitizePresetIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const value of ids) {
    const id = resolveReportPresetId(String(value ?? '').trim());
    if (!id || !VALID_PRESET_IDS.has(id)) continue;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** Id шаблонов «Моих отчётов» — uuid из их же хранилища; форма та же, что у пресетов. */
const TEMPLATE_FAVORITE_IDS_LIMIT = 100;
function sanitizeTemplateIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const value of ids) {
    const id = String(value ?? '').trim().slice(0, 80);
    if (!id || out.includes(id)) continue;
    out.push(id);
    if (out.length >= TEMPLATE_FAVORITE_IDS_LIMIT) break;
  }
  return out;
}

const FILTER_TEMPLATES_LIMIT = 20;

// Общие (для всех операторов) шаблоны «Моих отчётов» живут в том же блобе под
// служебным scope-ключом; он не пересекается с userId (uuid) и с '__global__'.
// Запись в бакет — только через services/customReportTemplatesBucket.ts: она трогает одну
// строку и переписывает остальные как лежали (в т.ч. непонятые санитайзером).
const CUSTOM_REPORT_SHARED_SCOPE = '__shared__';

type ReportFilterTemplate = {
  id: string;
  name: string;
  createdAt: number;
  filters: Record<string, unknown>;
  disabled: string[];
  /** Какие ступени/фильтры шаблон включает (список двигателей, промт КАРМАНА #181). */
  enabled?: string[];
  /**
   * Режим списка, который шаблон помнит (промт КАРМАНА #493): `all` — весь список,
   * `atPlant` — срез «Сейчас на заводе». У шаблонов отчётов поле пустое.
   */
  mode?: string;
  description?: string;
};

/** Потолок описания шаблона: это подпись в одну строку, а не место для повести. */
const FILTER_TEMPLATE_DESCRIPTION_LIMIT = 200;

/** Потолок списка включённых ступеней: их число ограничено числом ступеней списка. */
const FILTER_TEMPLATE_ENABLED_LIMIT = 100;

/**
 * Потолок и набор режимов шаблона (промт КАРМАНА #493). Режим — одно слово: неизвестное
 * значение молча превращается в «весь список», чтобы шаблон не открыл список срезом,
 * которого оператор не выбирал.
 */
const FILTER_TEMPLATE_MODES = new Set<string>(['all', 'atPlant']);

// Blob-структура: { [userScope]: { [presetId]: ReportFilterTemplate[] } }
function sanitizeFilterTemplates(entries: unknown): ReportFilterTemplate[] {
  if (!Array.isArray(entries)) return [];
  const out: ReportFilterTemplate[] = [];
  for (const row of entries) {
    const id = String((row as any)?.id ?? '').trim();
    const name = String((row as any)?.name ?? '').trim();
    if (!id || !name) continue;
    const createdAtRaw = Number((row as any)?.createdAt ?? 0);
    const filters = (row as any)?.filters;
    const disabledRaw = (row as any)?.disabled;
    const enabledRaw = (row as any)?.enabled;
    const description = String((row as any)?.description ?? '').trim().slice(0, FILTER_TEMPLATE_DESCRIPTION_LIMIT);
    const enabled = Array.isArray(enabledRaw)
      ? enabledRaw.map((v: unknown) => String(v ?? '').trim()).filter(Boolean).slice(0, FILTER_TEMPLATE_ENABLED_LIMIT)
      : [];
    const modeRaw = String((row as any)?.mode ?? '').trim();
    out.push({
      id,
      name,
      createdAt: Number.isFinite(createdAtRaw) && createdAtRaw > 0 ? Math.floor(createdAtRaw) : 0,
      filters: filters && typeof filters === 'object' && !Array.isArray(filters) ? (filters as Record<string, unknown>) : {},
      disabled: Array.isArray(disabledRaw) ? disabledRaw.map((v: unknown) => String(v ?? '').trim()).filter(Boolean) : [],
      ...(enabled.length > 0 ? { enabled } : {}),
      ...(FILTER_TEMPLATE_MODES.has(modeRaw) ? { mode: modeRaw } : {}),
      ...(description ? { description } : {}),
    });
    if (out.length >= FILTER_TEMPLATES_LIMIT) break;
  }
  return out;
}

function sanitizeHistoryEntries(entries: unknown): ReportHistoryEntry[] {
  if (!Array.isArray(entries)) return [];
  const out: ReportHistoryEntry[] = [];
  for (const row of entries) {
    const presetId = resolveReportPresetId(String((row as any)?.presetId ?? '').trim());
    if (!presetId || !VALID_PRESET_IDS.has(presetId)) continue;
    const generatedAtRaw = Number((row as any)?.generatedAt ?? 0);
    const generatedAt = Number.isFinite(generatedAtRaw) && generatedAtRaw > 0 ? Math.floor(generatedAtRaw) : 0;
    if (generatedAt <= 0) continue;
    const titleRaw = String((row as any)?.title ?? '').trim();
    const fallbackTitle = REPORT_PRESET_DEFINITIONS.find((preset) => String(preset.id) === presetId)?.title ?? presetId;
    const filters = sanitizeHistoryFilters((row as any)?.filters);
    const disabledRaw = (row as any)?.disabled;
    const disabled = Array.isArray(disabledRaw)
      ? disabledRaw.map((v: unknown) => String(v ?? '').trim()).filter(Boolean).slice(0, 50)
      : [];
    const rowCountRaw = Number((row as any)?.rowCount);
    const timesRaw = Number((row as any)?.times);
    out.push({
      presetId,
      title: titleRaw || fallbackTitle,
      generatedAt,
      ...(filters ? { filters } : {}),
      ...(disabled.length > 0 ? { disabled } : {}),
      ...(Number.isFinite(rowCountRaw) && rowCountRaw >= 0 ? { rowCount: Math.floor(rowCountRaw) } : {}),
      ...(Number.isFinite(timesRaw) && timesRaw > 1 ? { times: Math.floor(timesRaw) } : {}),
    });
  }
  out.sort((a, b) => b.generatedAt - a.generatedAt);
  // Схлопывание по НАБОРУ настроек, а не по «пресет+время»: тот же отчёт с теми же
  // фильтрами — одна строка с растущим счётчиком, иначе список повторов вытеснял бы
  // из журнала всё остальное и «популярное» посчитать было бы нечем.
  const uniq: ReportHistoryEntry[] = [];
  const seen = new Map<string, ReportHistoryEntry>();
  for (const row of out) {
    const signature = reportHistorySignature(row.presetId, row.filters, row.disabled);
    const prev = seen.get(signature);
    if (prev) {
      // Максимум, а не сумма: счётчик ведёт точка записи, а санитайзер лишь
      // убирает дубли (иначе каждое чтение блоба удваивало бы число повторов).
      const merged = Math.max(prev.times ?? 1, row.times ?? 1);
      if (merged > 1) prev.times = merged;
      continue;
    }
    seen.set(signature, row);
    uniq.push(row);
    if (uniq.length >= REPORT_HISTORY_LIMIT) break;
  }
  return uniq;
}

export function registerReportsIpc(ctx: IpcContext) {
  ipcMain.handle('reports:presetList', async () => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return getReportPresetList(ctx.dataDb(), { sysDb: ctx.sysDb, apiBaseUrl: ctx.mgr.getApiBaseUrl(), viewer: await ctx.currentViewer() });
  });

  ipcMain.handle('reports:presetPreview', async (_e, args) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return buildReportByPreset(ctx.dataDb(), args, { sysDb: ctx.sysDb, apiBaseUrl: ctx.mgr.getApiBaseUrl(), viewer: await ctx.currentViewer() });
  });

  ipcMain.handle('reports:presetPdf', async (_e, args) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return exportReportPresetPdf(ctx.dataDb(), args, { sysDb: ctx.sysDb, apiBaseUrl: ctx.mgr.getApiBaseUrl(), viewer: await ctx.currentViewer() });
  });

  ipcMain.handle('reports:presetCsv', async (_e, args) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return exportReportPresetCsv(ctx.dataDb(), args, { sysDb: ctx.sysDb, apiBaseUrl: ctx.mgr.getApiBaseUrl(), viewer: await ctx.currentViewer() });
  });

  ipcMain.handle('reports:preset1cXml', async (_e, args) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return exportReportPreset1cXml(ctx.dataDb(), args, { sysDb: ctx.sysDb, apiBaseUrl: ctx.mgr.getApiBaseUrl(), viewer: await ctx.currentViewer() });
  });

  ipcMain.handle('reports:presetPrint', async (_e, args) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return printReportPreset(ctx.dataDb(), args, { sysDb: ctx.sysDb, apiBaseUrl: ctx.mgr.getApiBaseUrl(), viewer: await ctx.currentViewer() });
  });

  ipcMain.handle('reports:favoritesGet', async (_e, args?: { userId?: string }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportPresetFavorites);
    const byScope = parseByScope<unknown>(raw);
    return { ok: true as const, ids: sanitizePresetIds(byScope[scope]) };
  });

  ipcMain.handle('reports:favoritesSet', async (_e, args?: { userId?: string; ids?: string[] }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportPresetFavorites);
    const byScope = parseByScope<unknown>(raw);
    const ids = sanitizePresetIds(args?.ids ?? []);
    byScope[scope] = ids;
    await settingsSetString(ctx.sysDb, SettingsKey.ReportPresetFavorites, JSON.stringify(byScope));
    return { ok: true as const, ids };
  });

  // Избранные шаблоны «Моих отчётов» (B8): та же per-user схема, что у пресетов.
  ipcMain.handle('reports:templateFavoritesGet', async (_e, args?: { userId?: string }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportTemplateFavorites);
    const byScope = parseByScope<unknown>(raw);
    return { ok: true as const, ids: sanitizeTemplateIds(byScope[scope]) };
  });

  ipcMain.handle('reports:templateFavoritesSet', async (_e, args?: { userId?: string; ids?: string[] }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportTemplateFavorites);
    const byScope = parseByScope<unknown>(raw);
    const ids = sanitizeTemplateIds(args?.ids ?? []);
    byScope[scope] = ids;
    await settingsSetString(ctx.sysDb, SettingsKey.ReportTemplateFavorites, JSON.stringify(byScope));
    return { ok: true as const, ids };
  });

  // «Популярные настройки» (этап 7, 19.08б): дефолт фильтров при открытии пресета
  // из телеметрии ui.report_build в ЛОКАЛЬНОМ audit_log (свои прогоны оператора).
  // Значение фильтра побеждает, когда встречалось минимум дважды и не реже, чем
  // в 40% последних прогонов.
  ipcMain.handle('reports:popularFilters', async (_e, args?: { presetId?: string }) => {
    try {
      const gate = await requirePermOrResult(ctx, 'reports.view');
      if (!gate.ok) return gate as any;
      const presetId = resolveReportPresetId(String(args?.presetId ?? '').trim());
      if (!presetId || !VALID_PRESET_IDS.has(presetId)) return { ok: false as const, error: 'Некорректный presetId' };
      const sourceIds = [presetId, ...Object.entries(REPORT_PRESET_ALIASES).filter(([, t]) => t === presetId).map(([a2]) => a2)];
      const sinceMs = Date.now() - 90 * 24 * 60 * 60 * 1000;
      const rowsAll: Array<{ payloadJson: string | null }> = [];
      for (const sid of sourceIds) {
        const rows = await ctx
          .dataDb()
          .select({ payloadJson: auditLog.payloadJson })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.action, 'ui.report_build'),
              isNull(auditLog.deletedAt),
              gte(auditLog.createdAt, sinceMs),
              like(auditLog.payloadJson, `%"label":"${sid}"%`),
            ),
          )
          .orderBy(desc(auditLog.createdAt))
          .limit(100);
        rowsAll.push(...(rows as Array<{ payloadJson: string | null }>));
      }
      const counts = new Map<string, Map<string, { value: unknown; n: number }>>();
      let builds = 0;
      for (const row of rowsAll.slice(0, 200)) {
        let payload: any = null;
        try {
          payload = row.payloadJson ? JSON.parse(String(row.payloadJson)) : null;
        } catch {
          continue;
        }
        const filters = payload?.filters;
        if (!filters || typeof filters !== 'object' || Array.isArray(filters)) continue;
        builds += 1;
        for (const [key, value] of Object.entries(filters as Record<string, unknown>)) {
          let sig = '';
          try {
            sig = JSON.stringify(value);
          } catch {
            continue;
          }
          const byValue = counts.get(key) ?? new Map<string, { value: unknown; n: number }>();
          const entry = byValue.get(sig) ?? { value, n: 0 };
          entry.n += 1;
          byValue.set(sig, entry);
          counts.set(key, byValue);
        }
      }
      if (builds < 2) return { ok: true as const, filters: null, builds };
      const popular: Record<string, unknown> = {};
      for (const [key, byValue] of counts.entries()) {
        const best = [...byValue.values()].sort((a2, b2) => b2.n - a2.n)[0];
        if (best && best.n >= 2 && best.n >= builds * 0.4) popular[key] = best.value;
      }
      return { ok: true as const, filters: Object.keys(popular).length > 0 ? popular : null, builds };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  // Roaming шаблонов фильтров через ui_profile (этап 6.3, 19.08б): App выгружает
  // весь пользовательский блоб в секцию профиля и загружает серверную обратно.
  ipcMain.handle('reports:filterTemplatesExportAll', async (_e, args?: { userId?: string }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportPresetFilterTemplates);
    const byScope = parseByScope<Record<string, unknown>>(raw);
    const byPreset: Record<string, ReturnType<typeof sanitizeFilterTemplates>> = {};
    for (const [presetKeyRaw, bucket] of Object.entries(byScope[scope] ?? {})) {
      const presetKey = resolveFilterTemplateKey(presetKeyRaw);
      if (!VALID_FILTER_TEMPLATE_KEYS.has(presetKey)) continue;
      const templates = sanitizeFilterTemplates(bucket);
      if (templates.length === 0) continue;
      const merged = [...(byPreset[presetKey] ?? [])];
      for (const tpl of templates) if (!merged.some((t) => t.id === tpl.id)) merged.push(tpl);
      byPreset[presetKey] = merged;
    }
    return { ok: true as const, byPreset };
  });

  ipcMain.handle('reports:filterTemplatesImportAll', async (_e, args?: { userId?: string; byPreset?: Record<string, unknown> }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportPresetFilterTemplates);
    const byScope = parseByScope<Record<string, unknown>>(raw);
    const next: Record<string, unknown> = {};
    for (const [presetKeyRaw, bucket] of Object.entries(args?.byPreset ?? {})) {
      const presetKey = resolveFilterTemplateKey(String(presetKeyRaw));
      if (!VALID_FILTER_TEMPLATE_KEYS.has(presetKey)) continue;
      const templates = sanitizeFilterTemplates(bucket);
      if (templates.length > 0) next[presetKey] = templates;
    }
    byScope[scope] = next;
    await settingsSetString(ctx.sysDb, SettingsKey.ReportPresetFilterTemplates, JSON.stringify(byScope));
    return { ok: true as const };
  });

  ipcMain.handle('reports:filterTemplatesList', async (_e, args?: { userId?: string; presetId?: string }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const presetId = resolveFilterTemplateKey(String(args?.presetId ?? '').trim());
    if (!presetId || !VALID_FILTER_TEMPLATE_KEYS.has(presetId)) return { ok: false as const, error: 'Некорректный presetId' };
    const scope = resolveUserScope(args?.userId);
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportPresetFilterTemplates);
    const byScope = parseByScope<Record<string, unknown>>(raw);
    // Шаблоны, сохранённые под прежними id (алиасами), продолжают показываться
    // в объединённом пресете — дозачитываем их корзины следом за канонической.
    const aliasBuckets = Object.entries(REPORT_PRESET_ALIASES)
      .filter(([, target]) => target === presetId)
      .map(([aliasId]) => sanitizeFilterTemplates(byScope[scope]?.[aliasId]));
    const merged = [...sanitizeFilterTemplates(byScope[scope]?.[presetId])];
    for (const bucket of aliasBuckets) {
      for (const tpl of bucket) if (!merged.some((t) => t.id === tpl.id)) merged.push(tpl);
    }
    return { ok: true as const, templates: merged };
  });

  ipcMain.handle(
    'reports:filterTemplateSave',
    async (
      _e,
      args?: {
        userId?: string;
        presetId?: string;
        template?: {
          id?: string;
          name?: string;
          filters?: Record<string, unknown>;
          disabled?: string[];
          enabled?: string[];
          /** Режим списка, который шаблон помнит (промт КАРМАНА #493): `all` | `atPlant`. */
          mode?: string;
          description?: string;
        };
      },
    ) => {
      const gate = await requirePermOrResult(ctx, 'reports.view');
      if (!gate.ok) return gate as any;
      const presetId = resolveFilterTemplateKey(String(args?.presetId ?? '').trim());
      if (!presetId || !VALID_FILTER_TEMPLATE_KEYS.has(presetId)) return { ok: false as const, error: 'Некорректный presetId' };
      const name = String(args?.template?.name ?? '').trim();
      if (!name) return { ok: false as const, error: 'Пустое имя шаблона' };
      const scope = resolveUserScope(args?.userId);
      const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportPresetFilterTemplates);
      const byScope = parseByScope<Record<string, unknown>>(raw);
      const current = sanitizeFilterTemplates(byScope[scope]?.[presetId]);
      const id = String(args?.template?.id ?? '').trim() || `tpl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const entry = sanitizeFilterTemplates([
        {
          id,
          name,
          createdAt: Date.now(),
          filters: args?.template?.filters ?? {},
          disabled: args?.template?.disabled ?? [],
          enabled: args?.template?.enabled ?? [],
          mode: args?.template?.mode ?? '',
          description: args?.template?.description ?? '',
        },
      ])[0];
      if (!entry) return { ok: false as const, error: 'Некорректный шаблон' };
      // Замена по id или по имени (пересохранение под тем же именем перезаписывает шаблон).
      const next = [entry, ...current.filter((t) => t.id !== entry.id && t.name !== entry.name)].slice(0, FILTER_TEMPLATES_LIMIT);
      byScope[scope] = { ...(byScope[scope] ?? {}), [presetId]: next };
      await settingsSetString(ctx.sysDb, SettingsKey.ReportPresetFilterTemplates, JSON.stringify(byScope));
      return { ok: true as const, templates: next };
    },
  );

  ipcMain.handle(
    'reports:filterTemplateDelete',
    async (_e, args?: { userId?: string; presetId?: string; templateId?: string }) => {
      const gate = await requirePermOrResult(ctx, 'reports.view');
      if (!gate.ok) return gate as any;
      const presetId = resolveFilterTemplateKey(String(args?.presetId ?? '').trim());
      if (!presetId || !VALID_FILTER_TEMPLATE_KEYS.has(presetId)) return { ok: false as const, error: 'Некорректный presetId' };
      const templateId = String(args?.templateId ?? '').trim();
      const scope = resolveUserScope(args?.userId);
      const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportPresetFilterTemplates);
      const byScope = parseByScope<Record<string, unknown>>(raw);
      const next = sanitizeFilterTemplates(byScope[scope]?.[presetId]).filter((t) => t.id !== templateId);
      byScope[scope] = { ...(byScope[scope] ?? {}), [presetId]: next };
      await settingsSetString(ctx.sysDb, SettingsKey.ReportPresetFilterTemplates, JSON.stringify(byScope));
      return { ok: true as const, templates: next };
    },
  );

  // «Мои отчёты»: конструктор поверх пресетов (источник → фильтры/колонки/сортировка → шаблон).
  ipcMain.handle('reports:customSources', async () => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return { ok: true as const, sources: listCustomReportSources() };
  });

  ipcMain.handle('reports:customRun', async (_e, args?: { spec?: unknown }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return runCustomReport(ctx.dataDb(), args?.spec, { sysDb: ctx.sysDb, apiBaseUrl: ctx.mgr.getApiBaseUrl(), viewer: await ctx.currentViewer() });
  });

  ipcMain.handle('reports:customPrint', async (_e, args?: { spec?: unknown }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return printCustomReport(ctx.dataDb(), args?.spec, { sysDb: ctx.sysDb, apiBaseUrl: ctx.mgr.getApiBaseUrl(), viewer: await ctx.currentViewer() });
  });

  ipcMain.handle('reports:customCsv', async (_e, args?: { spec?: unknown }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return exportCustomReportCsv(ctx.dataDb(), args?.spec, { sysDb: ctx.sysDb, apiBaseUrl: ctx.mgr.getApiBaseUrl(), viewer: await ctx.currentViewer() });
  });

  const isAdminViewer = async (): Promise<boolean> => {
    const role = String((await ctx.currentViewer()).role ?? '').toLowerCase();
    return role === 'admin' || role === 'superadmin';
  };

  // Комбинированный список: личные шаблоны + общие (shared-бакет, помечены shared/ownerId).
  const listCustomTemplates = (byScope: Record<string, unknown>, scope: string): CustomReportTemplate[] => {
    const personal = listTemplates(byScope[scope]);
    const shared = listTemplates(byScope[CUSTOM_REPORT_SHARED_SCOPE]).map((t) => ({
      ...t,
      shared: true as const,
    }));
    return [...personal, ...shared];
  };

  ipcMain.handle('reports:customTemplatesList', async (_e, args?: { userId?: string }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.CustomReportTemplates);
    const byScope = parseByScope<unknown>(raw);
    return { ok: true as const, templates: listCustomTemplates(byScope, scope) };
  });

  ipcMain.handle(
    'reports:customTemplateSave',
    async (_e, args?: { userId?: string; template?: { id?: string; name?: string; spec?: unknown; shared?: boolean } }) => {
      const gate = await requirePermOrResult(ctx, 'reports.view');
      if (!gate.ok) return gate as any;
      const name = String(args?.template?.name ?? '').trim().slice(0, 200);
      if (!name) return { ok: false as const, error: 'Пустое имя шаблона' };
      const spec = sanitizeCustomReportSpec(args?.template?.spec);
      if (!spec) return { ok: false as const, error: 'Некорректная спецификация отчёта' };
      const scope = resolveUserScope(args?.userId);
      const shared = args?.template?.shared === true;
      const bucket = shared ? CUSTOM_REPORT_SHARED_SCOPE : scope;
      const raw = await settingsGetString(ctx.sysDb, SettingsKey.CustomReportTemplates);
      const byScope = parseByScope<unknown>(raw);
      const id = String(args?.template?.id ?? '').trim() || `crt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      // Замена по id или по имени (пересохранение под тем же именем перезаписывает шаблон).
      const replaced = findTemplate(byScope[bucket], { id, name });
      if (shared && replaced && replaced.ownerId && replaced.ownerId !== scope && !(await isAdminViewer())) {
        return { ok: false as const, error: 'Общий шаблон может изменить только автор или администратор' };
      }
      const entry: CustomReportTemplate = {
        id,
        name,
        createdAt: Date.now(),
        spec,
        ...(shared ? { ownerId: replaced?.ownerId ?? scope } : {}),
      };
      const next = upsertTemplate(byScope[bucket], entry);
      if (!next.ok) return { ok: false as const, error: next.error };
      byScope[bucket] = next.bucket;
      await settingsSetString(ctx.sysDb, SettingsKey.CustomReportTemplates, JSON.stringify(byScope));
      return { ok: true as const, templates: listCustomTemplates(byScope as Record<string, unknown>, scope), id };
    },
  );

  ipcMain.handle('reports:customTemplateDelete', async (_e, args?: { userId?: string; templateId?: string }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    const templateId = String(args?.templateId ?? '').trim();
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.CustomReportTemplates);
    const byScope = parseByScope<unknown>(raw);
    if (!templateId) return { ok: false as const, error: 'Шаблон не указан' };
    const personal = removeTemplate(byScope[scope], templateId);
    if (personal.removed) {
      byScope[scope] = personal.bucket;
    } else {
      const target = findTemplate(byScope[CUSTOM_REPORT_SHARED_SCOPE], { id: templateId });
      if (!target) return { ok: false as const, error: 'Шаблон не найден — возможно, уже удалён' };
      if (target.ownerId && target.ownerId !== scope && !(await isAdminViewer())) {
        return { ok: false as const, error: 'Общий шаблон может удалить только автор или администратор' };
      }
      byScope[CUSTOM_REPORT_SHARED_SCOPE] = removeTemplate(byScope[CUSTOM_REPORT_SHARED_SCOPE], templateId).bucket;
    }
    await settingsSetString(ctx.sysDb, SettingsKey.CustomReportTemplates, JSON.stringify(byScope));
    return { ok: true as const, templates: listCustomTemplates(byScope as Record<string, unknown>, scope) };
  });

  ipcMain.handle('reports:historyList', async (_e, args?: { userId?: string; limit?: number }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    const limitRaw = Number(args?.limit ?? REPORT_HISTORY_DEFAULT_LIMIT);
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(REPORT_HISTORY_LIMIT, Math.floor(limitRaw)))
      : REPORT_HISTORY_DEFAULT_LIMIT;
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportPresetHistory);
    const byScope = parseByScope<unknown>(raw);
    const entries = sanitizeHistoryEntries(byScope[scope]).slice(0, limit);
    return { ok: true as const, entries };
  });

  ipcMain.handle(
    'reports:historyAdd',
    async (
      _e,
      args?: {
        userId?: string;
        entry?: {
          presetId?: string;
          title?: string;
          generatedAt?: number;
          filters?: Record<string, unknown>;
          disabled?: string[];
          rowCount?: number;
        };
      },
    ) => {
      const gate = await requirePermOrResult(ctx, 'reports.view');
      if (!gate.ok) return gate as any;
      const scope = resolveUserScope(args?.userId);
      const presetId = String(args?.entry?.presetId ?? '').trim();
      if (!presetId || !VALID_PRESET_IDS.has(presetId)) {
        return { ok: false as const, error: 'Некорректный presetId' };
      }
      const generatedAtRaw = Number(args?.entry?.generatedAt ?? Date.now());
      const generatedAt = Number.isFinite(generatedAtRaw) && generatedAtRaw > 0 ? Math.floor(generatedAtRaw) : Date.now();
      const fallbackTitle = REPORT_PRESET_DEFINITIONS.find((preset) => String(preset.id) === presetId)?.title ?? presetId;
      const title = String(args?.entry?.title ?? '').trim() || fallbackTitle;
      const filters = sanitizeHistoryFilters(args?.entry?.filters);
      const disabled = Array.isArray(args?.entry?.disabled)
        ? args!.entry!.disabled!.map((v) => String(v ?? '').trim()).filter(Boolean).slice(0, 50)
        : [];
      const rowCountRaw = Number(args?.entry?.rowCount);

      const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportPresetHistory);
      const byScope = parseByScope<unknown>(raw);
      const current = sanitizeHistoryEntries(byScope[scope]);
      // Счётчик повторов ведём здесь: санитайзер только складывает уже известные числа,
      // а «этот набор построили ещё раз» знает именно точка записи.
      const signature = reportHistorySignature(resolveReportPresetId(presetId), filters, disabled);
      const prev = current.find((row) => reportHistorySignature(row.presetId, row.filters, row.disabled) === signature);
      const entry: ReportHistoryEntry = {
        presetId,
        title,
        generatedAt,
        ...(filters ? { filters } : {}),
        ...(disabled.length > 0 ? { disabled } : {}),
        ...(Number.isFinite(rowCountRaw) && rowCountRaw >= 0 ? { rowCount: Math.floor(rowCountRaw) } : {}),
        ...(prev ? { times: (prev.times ?? 1) + 1 } : {}),
      };
      // Прежняя строка того же набора убирается здесь, а не схлопыванием в санитайзере:
      // так счётчик растёт ровно на одно построение.
      const rest = prev
        ? current.filter((row) => reportHistorySignature(row.presetId, row.filters, row.disabled) !== signature)
        : current;
      const next = sanitizeHistoryEntries([entry, ...rest]).slice(0, REPORT_HISTORY_LIMIT);
      byScope[scope] = next;
      await settingsSetString(ctx.sysDb, SettingsKey.ReportPresetHistory, JSON.stringify(byScope));
      return { ok: true as const };
    },
  );

  // Слияние журнала с другой машины (секция профиля `reportHistory`): записи обеих
  // сторон складываются, повторы схлопывает санитайзер по набору настроек, счётчик
  // берётся максимумом — так журнал не теряет ни одной машины и не удваивает числа.
  ipcMain.handle('reports:historyMerge', async (_e, args?: { userId?: string; entries?: unknown[] }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const incoming = sanitizeHistoryEntries(args?.entries);
    if (incoming.length === 0) return { ok: true as const, entries: [] };
    const scope = resolveUserScope(args?.userId);
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.ReportPresetHistory);
    const byScope = parseByScope<unknown>(raw);
    const current = sanitizeHistoryEntries(byScope[scope]);
    const next = sanitizeHistoryEntries([...current, ...incoming]).slice(0, REPORT_HISTORY_LIMIT);
    byScope[scope] = next;
    await settingsSetString(ctx.sysDb, SettingsKey.ReportPresetHistory, JSON.stringify(byScope));
    return { ok: true as const, entries: next };
  });

  // Роуминг «Моих отчётов»: личный бакет выгружается в секцию профиля и вливается обратно
  // на другой машине. Общий бакет (`__shared__`) НЕ роумится — профиль личный, и общий
  // шаблон, приехав в него, стал бы личной копией у каждого оператора.
  ipcMain.handle('reports:customTemplatesExport', async (_e, args?: { userId?: string }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    if (scope === REPORT_USER_SCOPE_FALLBACK) return { ok: true as const, templates: [] };
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.CustomReportTemplates);
    const byScope = parseByScope<unknown>(raw);
    // Только личный бакет: общие шаблоны в личный профиль не выгружаем.
    return { ok: true as const, templates: listTemplates(byScope[scope]) };
  });

  ipcMain.handle('reports:customTemplatesImport', async (_e, args?: { userId?: string; templates?: unknown[] }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    const scope = resolveUserScope(args?.userId);
    if (scope === REPORT_USER_SCOPE_FALLBACK) return { ok: true as const, templates: [] };
    const incoming = Array.isArray(args?.templates) ? args!.templates! : [];
    if (incoming.length === 0) return { ok: true as const, templates: [] };
    const raw = await settingsGetString(ctx.sysDb, SettingsKey.CustomReportTemplates);
    const byScope = parseByScope<unknown>(raw);
    let bucket = byScope[scope];
    let changed = false;
    for (const row of incoming) {
      const entry = sanitizeTemplateRow(row);
      if (!entry) continue;
      // Шаблон, уже лежащий на этой машине, не трогаем: локальная правка свежее приехавшей
      // копии, а серверная секция обновляется следом (LWW секцией, как у фильтров).
      if (findTemplate(bucket, { id: entry.id })) continue;
      const outcome = upsertTemplate(bucket, entry);
      if (!outcome.ok) break;
      bucket = outcome.bucket;
      changed = true;
    }
    if (changed) {
      byScope[scope] = bucket as unknown[];
      await settingsSetString(ctx.sysDb, SettingsKey.CustomReportTemplates, JSON.stringify(byScope));
    }
    return { ok: true as const, templates: listTemplates(byScope[scope]) };
  });

  ipcMain.handle('reports:periodStagesCsv', async (_e, args: { startMs?: number; endMs: number }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return buildPeriodStagesCsv(ctx.dataDb(), args);
  });

  ipcMain.handle('reports:periodStagesByLinkCsv', async (_e, args: { startMs?: number; endMs: number; linkAttrCode: string }) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return buildPeriodStagesCsvByLink(ctx.dataDb(), args);
  });

  ipcMain.handle(
    'reports:defectSupplyPreview',
    async (
      _e,
      args: { startMs?: number; endMs: number; contractIds?: string[]; brandIds?: string[]; includePurchases?: boolean },
    ) => {
      const gate = await requirePermOrResult(ctx, 'reports.view');
      if (!gate.ok) return gate as any;
      return buildDefectSupplyReport(ctx.dataDb(), args);
    },
  );

  ipcMain.handle(
    'reports:defectSupplyPdf',
    async (
      _e,
      args: {
        startMs?: number;
        endMs: number;
        contractIds?: string[];
        contractLabels: string[];
        brandIds?: string[];
        includePurchases?: boolean;
      },
    ) => {
      const gate = await requirePermOrResult(ctx, 'reports.view');
      if (!gate.ok) return gate as any;
      return exportDefectSupplyReportPdf(ctx.dataDb(), args);
    },
  );

  ipcMain.handle(
    'reports:defectSupplyPrint',
    async (
      _e,
      args: {
        startMs?: number;
        endMs: number;
        contractIds?: string[];
        contractLabels: string[];
        brandIds?: string[];
        includePurchases?: boolean;
      },
    ) => {
      const gate = await requirePermOrResult(ctx, 'reports.view');
      if (!gate.ok) return gate as any;
      return printDefectSupplyReport(ctx.dataDb(), args);
    },
  );

  ipcMain.handle('reportsBuilder:meta', async () => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return reportsBuilderMeta(ctx.sysDb, ctx.mgr.getApiBaseUrl());
  });

  ipcMain.handle('reportsBuilder:preview', async (_e, args) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return reportsBuilderPreview(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });

  ipcMain.handle('reportsBuilder:export', async (_e, args) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return reportsBuilderExport(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });

  ipcMain.handle('reportsBuilder:exportPdf', async (_e, args) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return reportsBuilderExportPdf(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });

  ipcMain.handle('reportsBuilder:print', async (_e, args) => {
    const gate = await requirePermOrResult(ctx, 'reports.view');
    if (!gate.ok) return gate as any;
    return reportsBuilderPrint(ctx.sysDb, ctx.mgr.getApiBaseUrl(), args);
  });
}


