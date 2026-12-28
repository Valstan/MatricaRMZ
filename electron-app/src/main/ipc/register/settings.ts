import { app, ipcMain, net } from 'electron';
import type { SupportContact, UiControlSettings, UiShellPrefs } from '@matricarmz/shared';
import {
  DEFAULT_UI_CONTROL_SETTINGS,
  UI_DEFAULTS_VERSION,
  buildReleaseWelcomeDigest,
  mergeUiControlSettings,
  pickReleaseWelcomeVariant,
  sanitizeSupportContact,
  sanitizeUiControlSettings,
  sanitizeUiShellPrefs,
} from '@matricarmz/shared';

import type { IpcContext } from '../ipcContext.js';
import { getSession } from '../../services/authService.js';
import { SettingsKey, settingsGetBoolean, settingsGetString, settingsSetBoolean, settingsSetString } from '../../services/settingsStore.js';
import { criticalEventDelete, criticalEventsClear, criticalEventsList } from '../../services/criticalEventsService.js';
import { httpAuthed } from '../../services/httpClient.js';
import { readReleaseWelcomeLogo } from '../../services/releaseWelcomeLogo.js';

const THEMES = new Set(['auto', 'light', 'dark', 'warm']);
// Оформление «Строго/Красиво» и цветовая гамма — ортогональны теме яркости
// (план docs/plans/ui-themes-ergonomics-2026-07.md).
const DECORS = new Set(['strict', 'fancy']);
const PALETTES = new Set(['classic', 'emerald', 'terracotta', 'lilac', 'graphite']);
const CHAT_SIDES = new Set(['left', 'right']);

type TabsLayoutPrefs = {
  order?: string[];
  hidden?: string[];
  trashIndex?: number | null;
  groupOrder?: string[];
  hiddenGroups?: string[];
  collapsedGroups?: string[];
  activeGroup?: string | null;
};

function parsePinnedShortcuts(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // ignore invalid JSON
  }
  return {};
}

/** Гарантирует массив строк (в БД иногда попадали не-массивы — тогда UI перебирал символы строки). */
function normalizeShortcutList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((x) => String(x).trim()).filter((s) => s.length > 0);
  }
  if (typeof value === 'string') {
    const s = value.trim();
    return s ? [s] : [];
  }
  return [];
}

function parseTabsLayout(raw: string | null): Record<string, TabsLayoutPrefs> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed as Record<string, TabsLayoutPrefs>;
  } catch {
    // ignore invalid data
  }
  return {};
}

/** V2-shell prefs blob: per-user map, same storage pattern as UiTabsLayout. */
function parseShellPrefs(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // ignore invalid data
  }
  return {};
}

function joinUrl(base: string, path: string) {
  const b = String(base ?? '').trim().replace(/\/+$/, '');
  const p = String(path ?? '').trim().replace(/^\/+/, '');
  return `${b}/${p}`;
}

async function fetchJsonWithAuth(
  ctx: IpcContext,
  args: { path: string; method?: 'GET' | 'PATCH'; body?: unknown },
): Promise<any | null> {
  const apiBaseUrl = String(ctx.mgr.getApiBaseUrl() ?? '').trim();
  if (!apiBaseUrl) return null;
  const session = await getSession(ctx.sysDb).catch(() => null);
  const token = String(session?.accessToken ?? '').trim();
  if (!token) return null;
  const res = await net.fetch(joinUrl(apiBaseUrl, args.path), {
    method: args.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(args.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(args.body !== undefined ? { body: JSON.stringify(args.body) } : {}),
  });
  if (!res.ok) return null;
  return await res.json().catch(() => null);
}

async function fetchClientGlobalDefaults(ctx: IpcContext): Promise<{ globalDefaults: UiControlSettings; uiDefaultsVersion: number }> {
  const apiBaseUrl = String(ctx.mgr.getApiBaseUrl() ?? '').trim();
  const clientId = String((await settingsGetString(ctx.sysDb, SettingsKey.ClientId)) ?? '').trim();
  if (!apiBaseUrl || !clientId) {
    return { globalDefaults: DEFAULT_UI_CONTROL_SETTINGS, uiDefaultsVersion: UI_DEFAULTS_VERSION };
  }
  const url = joinUrl(apiBaseUrl, `/client/settings?clientId=${encodeURIComponent(clientId)}`);
  const res = await net.fetch(url);
  if (!res.ok) return { globalDefaults: DEFAULT_UI_CONTROL_SETTINGS, uiDefaultsVersion: UI_DEFAULTS_VERSION };
  const json = (await res.json().catch(() => null)) as any;
  const rawSettings = json?.settings?.uiGlobalSettingsJson;
  const rawVersion = Number(json?.settings?.uiDefaultsVersion ?? UI_DEFAULTS_VERSION);
  if (!rawSettings) return { globalDefaults: DEFAULT_UI_CONTROL_SETTINGS, uiDefaultsVersion: rawVersion };
  try {
    return {
      globalDefaults: sanitizeUiControlSettings(JSON.parse(String(rawSettings))),
      uiDefaultsVersion: Number.isFinite(rawVersion) ? rawVersion : UI_DEFAULTS_VERSION,
    };
  } catch {
    return { globalDefaults: DEFAULT_UI_CONTROL_SETTINGS, uiDefaultsVersion: UI_DEFAULTS_VERSION };
  }
}

function safeTabsLayout(value: unknown): TabsLayoutPrefs | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as TabsLayoutPrefs;
  const order = Array.isArray(raw.order) ? raw.order.map((x) => String(x)) : undefined;
  const hidden = Array.isArray(raw.hidden) ? raw.hidden.map((x) => String(x)) : undefined;
  const groupOrder = Array.isArray(raw.groupOrder) ? raw.groupOrder.map((x) => String(x)) : undefined;
  const hiddenGroups = Array.isArray(raw.hiddenGroups) ? raw.hiddenGroups.map((x) => String(x)) : undefined;
  const collapsedGroups = Array.isArray(raw.collapsedGroups) ? raw.collapsedGroups.map((x) => String(x)) : undefined;
  const trashIndex = raw.trashIndex == null ? null : Number(raw.trashIndex);
  const activeGroup = raw.activeGroup == null ? null : String(raw.activeGroup);
  return {
    ...(order ? { order } : {}),
    ...(hidden ? { hidden } : {}),
    ...(groupOrder ? { groupOrder } : {}),
    ...(hiddenGroups ? { hiddenGroups } : {}),
    ...(collapsedGroups ? { collapsedGroups } : {}),
    ...(activeGroup != null ? { activeGroup } : {}),
    trashIndex: Number.isFinite(trashIndex ?? NaN) ? trashIndex : null,
  };
}

export function registerSettingsIpc(ctx: IpcContext) {
  ipcMain.handle('ui:prefs:get', async (_e, args?: { userId?: string }) => {
    const theme = (await settingsGetString(ctx.sysDb, SettingsKey.UiTheme)) ?? 'auto';
    const decor = (await settingsGetString(ctx.sysDb, SettingsKey.UiDecor)) ?? 'strict';
    const palette = (await settingsGetString(ctx.sysDb, SettingsKey.UiPalette)) ?? 'classic';
    const chatSide = (await settingsGetString(ctx.sysDb, SettingsKey.UiChatSide)) ?? 'right';
    const enterAsTab = await settingsGetBoolean(ctx.sysDb, SettingsKey.UiEnterAsTab, false);
    const userId = String(args?.userId ?? '').trim();
    let tabsLayout: TabsLayoutPrefs | null = null;
    let shellPrefs: UiShellPrefs | null = null;
    if (userId) {
      const raw = await settingsGetString(ctx.sysDb, SettingsKey.UiTabsLayout);
      const data = parseTabsLayout(raw);
      tabsLayout = data[userId] ?? null;
      const rawShell = await settingsGetString(ctx.sysDb, SettingsKey.UiShellPrefs);
      const shellData = parseShellPrefs(rawShell);
      shellPrefs = shellData[userId] != null ? sanitizeUiShellPrefs(shellData[userId]) : null;
    }
    return {
      ok: true,
      theme: THEMES.has(theme) ? theme : 'auto',
      decor: DECORS.has(decor) ? decor : 'strict',
      palette: PALETTES.has(palette) ? palette : 'classic',
      chatSide: CHAT_SIDES.has(chatSide) ? chatSide : 'right',
      enterAsTab,
      tabsLayout,
      shellPrefs,
    };
  });

  ipcMain.handle(
    'ui:prefs:set',
    async (
      _e,
      args: {
        theme?: string;
        decor?: string;
        palette?: string;
        chatSide?: string;
        enterAsTab?: boolean;
        userId?: string;
        tabsLayout?: TabsLayoutPrefs | null;
        shellPrefs?: UiShellPrefs | null;
      },
    ) => {
      const currentTheme = (await settingsGetString(ctx.sysDb, SettingsKey.UiTheme)) ?? 'auto';
      const currentChatSide = (await settingsGetString(ctx.sysDb, SettingsKey.UiChatSide)) ?? 'right';
      const currentEnterAsTab = await settingsGetBoolean(ctx.sysDb, SettingsKey.UiEnterAsTab, false);
      const theme =
        args.theme == null ? String(currentTheme).trim() || 'auto' : String(args.theme ?? '').trim() || 'auto';
      const chatSide =
        args.chatSide == null ? String(currentChatSide).trim() || 'right' : String(args.chatSide ?? '').trim() || 'right';
      const enterAsTab = args.enterAsTab == null ? currentEnterAsTab : args.enterAsTab === true;
      const currentDecor = (await settingsGetString(ctx.sysDb, SettingsKey.UiDecor)) ?? 'strict';
      const currentPalette = (await settingsGetString(ctx.sysDb, SettingsKey.UiPalette)) ?? 'classic';
      const decor = args.decor == null ? String(currentDecor).trim() || 'strict' : String(args.decor ?? '').trim() || 'strict';
      const palette = args.palette == null ? String(currentPalette).trim() || 'classic' : String(args.palette ?? '').trim() || 'classic';
      const safeTheme = THEMES.has(theme) ? theme : 'auto';
      const safeDecor = DECORS.has(decor) ? decor : 'strict';
      const safePalette = PALETTES.has(palette) ? palette : 'classic';
      const safeChatSide = CHAT_SIDES.has(chatSide) ? chatSide : 'right';
      await settingsSetString(ctx.sysDb, SettingsKey.UiDecor, safeDecor);
      await settingsSetString(ctx.sysDb, SettingsKey.UiPalette, safePalette);
      await settingsSetString(ctx.sysDb, SettingsKey.UiTheme, safeTheme);
      await settingsSetString(ctx.sysDb, SettingsKey.UiChatSide, safeChatSide);
      await settingsSetBoolean(ctx.sysDb, SettingsKey.UiEnterAsTab, enterAsTab);

      const userId = String(args.userId ?? '').trim();
      const nextLayout = safeTabsLayout(args.tabsLayout);
      if (userId && nextLayout) {
        const raw = await settingsGetString(ctx.sysDb, SettingsKey.UiTabsLayout);
        const data = parseTabsLayout(raw);
        data[userId] = nextLayout;
        await settingsSetString(ctx.sysDb, SettingsKey.UiTabsLayout, JSON.stringify(data));
      }

      let nextShellPrefs: UiShellPrefs | null = null;
      if (userId && args.shellPrefs != null) {
        nextShellPrefs = sanitizeUiShellPrefs(args.shellPrefs);
        const rawShell = await settingsGetString(ctx.sysDb, SettingsKey.UiShellPrefs);
        const shellData = parseShellPrefs(rawShell);
        shellData[userId] = nextShellPrefs;
        await settingsSetString(ctx.sysDb, SettingsKey.UiShellPrefs, JSON.stringify(shellData));
      }

      return { ok: true, theme: safeTheme, decor: safeDecor, palette: safePalette, chatSide: safeChatSide, enterAsTab, tabsLayout: nextLayout, shellPrefs: nextShellPrefs };
    },
  );

  ipcMain.handle('ui:control:get', async () => {
    try {
      const globalPayload = await fetchClientGlobalDefaults(ctx);
      const appliedVersion = Number((await settingsGetString(ctx.sysDb, SettingsKey.UiDefaultsVersionApplied)) ?? 0);
      if (globalPayload.uiDefaultsVersion > (Number.isFinite(appliedVersion) ? appliedVersion : 0)) {
        await settingsSetString(ctx.sysDb, SettingsKey.UiDefaultsVersionApplied, String(globalPayload.uiDefaultsVersion)).catch(() => {});
      }
      // Личные настройки интерфейса оператора (владелец 29.12.2026): сервер уже
      // умеет хранить их по пользователю (`/auth/ui-settings`), клиент их просто не
      // спрашивал. До входа/без сети остаёмся на глобальных дефолтах.
      const personal = await fetchJsonWithAuth(ctx, { path: '/auth/ui-settings' }).catch(() => null);
      if (personal?.ok && personal.effective) {
        const globalDefaults = sanitizeUiControlSettings(personal.globalDefaults ?? globalPayload.globalDefaults);
        const userSettings = personal.userSettings ? sanitizeUiControlSettings(personal.userSettings) : null;
        return {
          ok: true,
          uiDefaultsVersion: Number(personal.uiDefaultsVersion ?? globalPayload.uiDefaultsVersion ?? UI_DEFAULTS_VERSION),
          globalDefaults,
          userSettings,
          effective: sanitizeUiControlSettings(personal.effective),
        };
      }
      const effective = globalPayload.globalDefaults;
      return {
        ok: true,
        uiDefaultsVersion: Number(globalPayload.uiDefaultsVersion ?? UI_DEFAULTS_VERSION),
        globalDefaults: globalPayload.globalDefaults,
        userSettings: null,
        effective,
      };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  ipcMain.handle('ui:control:setGlobal', async (_e, args: { uiSettings: unknown; bumpVersion?: boolean }) => {
    try {
      const safeSettings = sanitizeUiControlSettings(args?.uiSettings ?? DEFAULT_UI_CONTROL_SETTINGS);
      const res = await fetchJsonWithAuth(ctx, {
        path: '/auth/ui-settings/global',
        method: 'PATCH',
        body: { uiSettings: safeSettings, bumpVersion: args?.bumpVersion !== false },
      });
      if (!res?.ok) return { ok: false, error: String(res?.error ?? 'request failed') };
      const globalDefaults = sanitizeUiControlSettings(res.globalDefaults ?? safeSettings);
      return {
        ok: true,
        uiDefaultsVersion: Number(res.uiDefaultsVersion ?? UI_DEFAULTS_VERSION),
        globalDefaults,
      };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  ipcMain.handle('ui:control:setUser', async (_e, args: { uiSettings: unknown }) => {
    try {
      const safeSettings = sanitizeUiControlSettings(args?.uiSettings ?? DEFAULT_UI_CONTROL_SETTINGS);
      const res = await fetchJsonWithAuth(ctx, {
        path: '/auth/ui-settings',
        method: 'PATCH',
        body: { uiSettings: safeSettings },
      });
      if (!res?.ok) return { ok: false, error: String(res?.error ?? 'request failed') };
      const globalDefaults = sanitizeUiControlSettings(res.globalDefaults ?? DEFAULT_UI_CONTROL_SETTINGS);
      const userSettings = res.userSettings ? sanitizeUiControlSettings(res.userSettings) : safeSettings;
      const effective = res.effective
        ? sanitizeUiControlSettings(res.effective)
        : mergeUiControlSettings(globalDefaults, userSettings);
      return {
        ok: true,
        uiDefaultsVersion: Number(res.uiDefaultsVersion ?? UI_DEFAULTS_VERSION),
        globalDefaults,
        userSettings,
        effective,
      };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  /**
   * Контакт техподдержки для окна приветствия (D-042): в коде его больше нет,
   * значение приезжает из настроек экземпляра. Сеть может не ответить — тогда
   * показываем последнее известное значение из локального кэша, и только если и
   * его нет, блок «Техподдержка» не рисуется вовсе.
   */
  async function loadSupportContact(context: IpcContext): Promise<SupportContact> {
    const rawCached = (await settingsGetString(context.sysDb, SettingsKey.SupportContact)) ?? '';
    let cached: SupportContact;
    try {
      cached = sanitizeSupportContact(rawCached ? JSON.parse(rawCached) : null);
    } catch {
      cached = sanitizeSupportContact(null);
    }
    const apiBaseUrl = String(context.mgr.getApiBaseUrl() ?? '').trim();
    if (!apiBaseUrl) return cached;
    try {
      const res = await httpAuthed(context.sysDb, apiBaseUrl, '/auth/support-contact', { method: 'GET' });
      if (!res.ok) return cached;
      const json = (await res.json().catch(() => null)) as { ok?: boolean; contact?: unknown } | null;
      if (!json?.ok) return cached;
      const fresh = sanitizeSupportContact(json.contact);
      await settingsSetString(context.sysDb, SettingsKey.SupportContact, JSON.stringify(fresh));
      return fresh;
    } catch {
      return cached;
    }
  }

  ipcMain.handle('ui:releaseWelcome:get', async () => {
    try {
      const currentVersion = String(app.getVersion() ?? '').trim();
      const previouslySeenVersion = String(
        (await settingsGetString(ctx.sysDb, SettingsKey.ReleaseWelcomeSeenVersion)) ?? '',
      ).trim();

      if (!currentVersion) {
        return { ok: false as const, error: 'current version is empty' };
      }

      // Оформление окна выбираем здесь, в главном процессе: машина знает свою
      // идентичность, а рендерер своей случайности иметь не должен — иначе оформление
      // прыгало бы при перезапуске программы (промт КАРМАНА #162).
      const clientId = String((await settingsGetString(ctx.sysDb, SettingsKey.ClientId)) ?? '').trim();
      const variant = pickReleaseWelcomeVariant(clientId, currentVersion);

      if (!previouslySeenVersion) {
        await settingsSetString(ctx.sysDb, SettingsKey.ReleaseWelcomeSeenVersion, currentVersion);
        return {
          ok: true as const,
          shouldShow: false,
          currentVersion,
          previouslySeenVersion: null,
          variant,
        };
      }

      if (previouslySeenVersion === currentVersion) {
        return {
          ok: true as const,
          shouldShow: false,
          currentVersion,
          previouslySeenVersion,
          variant,
        };
      }

      const logo = await readReleaseWelcomeLogo();

      return {
        ok: true as const,
        shouldShow: true,
        currentVersion,
        previouslySeenVersion,
        variant,
        ...(logo ? { logoDataUrl: logo.dataUrl } : {}),
        welcome: buildReleaseWelcomeDigest(currentVersion),
        supportContact: await loadSupportContact(ctx),
      };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle('ui:releaseWelcome:acknowledge', async () => {
    try {
      const currentVersion = String(app.getVersion() ?? '').trim();
      if (!currentVersion) return { ok: false as const, error: 'current version is empty' };
      await settingsSetString(ctx.sysDb, SettingsKey.ReleaseWelcomeSeenVersion, currentVersion);
      return { ok: true as const, version: currentVersion };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle('diagnostics:criticalEvents:list', async (_e, args?: { days?: number; limit?: number }) => {
    try {
      const session = await getSession(ctx.sysDb).catch(() => null);
      const role = String(session?.user?.role ?? '').trim().toLowerCase();
      if (role !== 'superadmin') return { ok: false as const, error: 'permission denied: superadmin only' };
      return await criticalEventsList(ctx.sysDb, ctx.mgr.getApiBaseUrl(), {
        days: Number(args?.days ?? 3),
        limit: Number(args?.limit ?? 300),
      });
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle('diagnostics:criticalEvents:delete', async (_e, args?: { id?: string }) => {
    try {
      const session = await getSession(ctx.sysDb).catch(() => null);
      const role = String(session?.user?.role ?? '').trim().toLowerCase();
      if (role !== 'superadmin') return { ok: false as const, error: 'permission denied: superadmin only' };
      const id = String(args?.id ?? '').trim();
      if (!id) return { ok: false as const, error: 'event id is required' };
      return await criticalEventDelete(ctx.sysDb, ctx.mgr.getApiBaseUrl(), { id });
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle('diagnostics:criticalEvents:clear', async () => {
    try {
      const session = await getSession(ctx.sysDb).catch(() => null);
      const role = String(session?.user?.role ?? '').trim().toLowerCase();
      if (role !== 'superadmin') return { ok: false as const, error: 'permission denied: superadmin only' };
      return await criticalEventsClear(ctx.sysDb, ctx.mgr.getApiBaseUrl());
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle('shortcuts:get', async (_e, args?: { userId?: string }) => {
    try {
      const userId = String(args?.userId ?? '').trim();
      if (!userId) return { ok: true as const, ids: [] as string[] };
      const raw = await settingsGetString(ctx.sysDb, SettingsKey.UiPinnedShortcuts);
      const byUser = parsePinnedShortcuts(raw);
      return { ok: true as const, ids: normalizeShortcutList(byUser[userId]) };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });

  ipcMain.handle('shortcuts:set', async (_e, args?: { userId?: string; ids?: string[] }) => {
    try {
      const userId = String(args?.userId ?? '').trim();
      if (!userId) return { ok: false as const, error: 'userId required' };
      const ids = normalizeShortcutList(args?.ids);
      const raw = await settingsGetString(ctx.sysDb, SettingsKey.UiPinnedShortcuts);
      const byUser = parsePinnedShortcuts(raw);
      byUser[userId] = ids;
      await settingsSetString(ctx.sysDb, SettingsKey.UiPinnedShortcuts, JSON.stringify(byUser));
      return { ok: true as const, ids };
    } catch (e) {
      return { ok: false as const, error: String(e) };
    }
  });
}
