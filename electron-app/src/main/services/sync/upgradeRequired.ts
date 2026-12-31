/**
 * Состояние реплики «требуется обновление» (решение владельца 31.12.2026, совет о пороге 426).
 *
 * Сервер отказал этой сборке в записи (`POST /tx/submit` → 426) или в pull. Отказ — не
 * поломка данных: строки остаются `pending` и уедут после обновления. Оператору нужно
 * объяснение, которое не гаснет через пять секунд, поэтому состояние живёт В БАЗЕ и
 * переживает перезапуск.
 *
 * Правила:
 *  - состояние ставит только серверный сигнал 426; порог клиент сам не вычисляет
 *    (вторая правда рядом с `forcedUpdate` не нужна);
 *  - состояние снимается само, когда версия программы сменилась: обновление — единственный
 *    способ из него выйти, и после него сигнал устарел. Сравнивать версии не нужно —
 *    достаточно «версия другая»;
 *  - офлайн-работу и локальную очередь состояние не трогает: это сигнал, а не барьер.
 */
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { SettingsKey, settingsGetString, settingsSetString } from '../settingsStore.js';

export type UpgradeRequiredState = {
  /** Какую версию требует сервер (из тела ответа 426); `null` — сервер её не назвал. */
  requiredVersion: string | null;
  /** Версия этой машины в момент отказа. */
  clientVersion: string | null;
  /** На какой поверхности пришёл отказ. */
  surface: 'push' | 'pull';
  /** Когда пришёл отказ (unix-мс). */
  at: number;
};

/** Разбор записи из настроек; мусор и пустая строка — состояния нет. */
export function parseUpgradeRequired(raw: string | null | undefined): UpgradeRequiredState | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as Partial<UpgradeRequiredState> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const surface = parsed.surface === 'pull' ? 'pull' : 'push';
    const at = Number(parsed.at ?? 0);
    if (!Number.isFinite(at) || at <= 0) return null;
    return {
      requiredVersion: parsed.requiredVersion != null ? String(parsed.requiredVersion) : null,
      clientVersion: parsed.clientVersion != null ? String(parsed.clientVersion) : null,
      surface,
      at,
    };
  } catch {
    return null;
  }
}

export function serializeUpgradeRequired(state: UpgradeRequiredState): string {
  return JSON.stringify(state);
}

/** Записать состояние (идемпотентно: тот же отказ не плодит записи). */
export async function markUpgradeRequired(db: BetterSQLite3Database, state: UpgradeRequiredState): Promise<void> {
  await settingsSetString(db, SettingsKey.SyncUpgradeRequired, serializeUpgradeRequired(state)).catch(() => {});
}

/**
 * Прочитать состояние для текущей версии программы.
 *
 * Если версия сменилась (программу обновили) — состояние устарело: запись удаляем и
 * отвечаем «нет».
 */
export async function readUpgradeRequired(
  db: BetterSQLite3Database,
  currentVersion: string,
): Promise<UpgradeRequiredState | null> {
  const raw = await settingsGetString(db, SettingsKey.SyncUpgradeRequired).catch(() => null);
  const state = parseUpgradeRequired(raw);
  if (!state) return null;
  if (String(currentVersion ?? '').trim() !== String(state.clientVersion ?? '').trim()) {
    await settingsSetString(db, SettingsKey.SyncUpgradeRequired, '').catch(() => {});
    return null;
  }
  return state;
}

/** Снять состояние (успешная запись после обновления, ручной сброс). */
export async function clearUpgradeRequired(db: BetterSQLite3Database): Promise<void> {
  await settingsSetString(db, SettingsKey.SyncUpgradeRequired, '').catch(() => {});
}
