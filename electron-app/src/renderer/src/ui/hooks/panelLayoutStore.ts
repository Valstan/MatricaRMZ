// Хранилище раскладок переставляемых рядов (порядок + состав под спойлером).
//
// Общее для usePanelLayout и для roaming-канала профиля пользователя.
//
// Прямой потомок хранилища раскладок колонок (`columnLayoutStore.ts`) — с теми же
// свойствами:
//  1) ключ привязан к пользователю (`…:<userId>:<layoutId>`) — на общей рабочей
//     станции раскладка одного оператора не видна другому;
//  2) у записи есть `updatedAt` — граница LWW для синхронизации между машинами
//     (профиль пользователя едет на любой клиент).
//
// Ключи раскладок разные у разных рядов (кнопки тулбара — свои, плашки фильтров —
// свои), а правило одно: `toolbar:<список>` и `facetchips:<список>`.

import type { PanelLayoutEntry } from '@matricarmz/shared';

const STORAGE_PREFIX = 'matrica:panelLayout:';

export const PANEL_LAYOUT_CHANGE_EVENT = 'matrica:panel-layout-changed';

let currentUserId = '';

/** Скоуп ключей: вызывается из App при логине/смене пользователя. */
export function setPanelLayoutUser(userId: string): void {
  currentUserId = String(userId ?? '').trim();
}

function scopedKey(layoutId: string): string {
  return currentUserId ? `${STORAGE_PREFIX}${currentUserId}:${layoutId}` : `${STORAGE_PREFIX}${layoutId}`;
}

function parseEntry(raw: string | null): PanelLayoutEntry | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PanelLayoutEntry>;
    const updatedAt = Number(parsed.updatedAt);
    return {
      order: Array.isArray(parsed.order) ? parsed.order.map(String) : [],
      hidden: Array.isArray(parsed.hidden) ? parsed.hidden.map(String) : [],
      // Легаси-запись без штампа: 0 — любая серверная копия считается свежее.
      updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0,
    };
  } catch {
    return null;
  }
}

export function readPanelLayout(layoutId: string): PanelLayoutEntry | null {
  if (!layoutId) return null;
  try {
    return parseEntry(window.localStorage.getItem(scopedKey(layoutId)));
  } catch {
    return null;
  }
}

export function writePanelLayout(
  layoutId: string,
  state: { order: string[]; hidden: string[] },
  opts?: { updatedAt?: number },
): void {
  if (!layoutId) return;
  const entry: PanelLayoutEntry = {
    order: state.order,
    hidden: state.hidden,
    updatedAt: opts?.updatedAt ?? Date.now(),
  };
  try {
    window.localStorage.setItem(scopedKey(layoutId), JSON.stringify(entry));
    window.dispatchEvent(new CustomEvent(PANEL_LAYOUT_CHANGE_EVENT, { detail: { layoutId } }));
  } catch {
    // localStorage недоступен — раскладка живёт только в стейте страницы.
  }
}

/** Сброс к умолчанию — операция локальная (как у раскладок колонок). */
export function clearPanelLayout(layoutId: string): void {
  if (!layoutId) return;
  try {
    window.localStorage.removeItem(scopedKey(layoutId));
    window.dispatchEvent(new CustomEvent(PANEL_LAYOUT_CHANGE_EVENT, { detail: { layoutId } }));
  } catch {
    // ignore
  }
}

/** Все раскладки текущего пользователя — сырьё для пуша в профиль. */
export function readAllPanelLayouts(): Record<string, PanelLayoutEntry> {
  const out: Record<string, PanelLayoutEntry> = {};
  if (!currentUserId) return out;
  try {
    const prefix = `${STORAGE_PREFIX}${currentUserId}:`;
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i) ?? '';
      if (!key.startsWith(prefix)) continue;
      const layoutId = key.slice(prefix.length);
      if (!layoutId) continue;
      const entry = parseEntry(window.localStorage.getItem(key));
      if (entry) out[layoutId] = entry;
    }
  } catch {
    // ignore
  }
  return out;
}

/**
 * Применение серверных раскладок: запись принимается, только если её штамп
 * свежее локального (LWW). Возвращает число применённых раскладок.
 */
export function hydratePanelLayouts(
  entries: Record<string, { order?: unknown; hidden?: unknown; updatedAt?: unknown }> | null | undefined,
): number {
  if (!entries || typeof entries !== 'object') return 0;
  let applied = 0;
  for (const [layoutId, raw] of Object.entries(entries)) {
    if (!layoutId || !raw || typeof raw !== 'object') continue;
    const incoming: PanelLayoutEntry = {
      order: Array.isArray(raw.order) ? raw.order.map(String) : [],
      hidden: Array.isArray(raw.hidden) ? raw.hidden.map(String) : [],
      updatedAt: Number(raw.updatedAt) || 0,
    };
    const local = readPanelLayout(layoutId);
    if (local && local.updatedAt >= incoming.updatedAt) continue;
    writePanelLayout(layoutId, { order: incoming.order, hidden: incoming.hidden }, { updatedAt: incoming.updatedAt });
    applied += 1;
  }
  return applied;
}
