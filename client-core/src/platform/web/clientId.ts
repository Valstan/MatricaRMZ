// Устойчивый идентификатор клиента для БРАУЗЕРА.
//
// ФОРМАТ ТОТ ЖЕ, что у десктопа и планшета: `<host>-<uuid>` (его понимают
// sidecar-валидация и флот-инструменты web-admin). Правило — одно на все
// платформы; различается только носитель: десктоп — файл рядом с программой,
// планшет — localStorage WebView, веб — localStorage вкладки.
//
// ЗАЧЕМ УСТОЙЧИВЫЙ. clientId определяет, КАКОЙ это клиент в ledger. Если он
// менялся при каждой перезагрузке вкладки, веб-оператор плодил бы себе
// «новые машины» в сводке парка, а его правки висели бы на несуществующем
// клиенте. Поэтому: сгенерировали один раз — храним.
//
// ХРАНИЛИЩЕ. localStorage переживает перезагрузку вкладки. Если хранилище
// недоступно (приватный режим) — клиентId живёт только в памяти вкладки: это
// честнее, чем молча сменить идентичность парка.
//
// ОБРАЗЕЦ: `android-app/src/core/clientId.ts` (планшет) — тот же порядок
// «БД → sidecar → генерация», тот же формат.

import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import {
  SettingsKey,
  settingsGetString,
  settingsSetString,
} from '../../../../electron-app/src/main/services/settingsStore.js';

const CLIENT_ID_KEY = 'matricarmz.clientId';
const CLIENT_ID_RE = /^[\w.-]{1,64}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Kv = { get(key: string): string | null; set(key: string, value: string): void };

/**
 * Хранилище clientId — localStorage, с честной деградацией до памяти.
 *
 * Ошибки localStorage (приватный режим, переполнение) — не ошибка клиента:
 * клиентId тогда живёт только в этой вкладке.
 */
function defaultKv(): Kv {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (ls) {
      return { get: (k) => ls.getItem(k), set: (k, v) => ls.setItem(k, v) };
    }
  } catch {
    // localStorage может быть недоступен — переходим к памяти
  }
  const mem = new Map<string, string>();
  return { get: (k) => mem.get(k) ?? null, set: (k, v) => void mem.set(k, v) };
}

/**
 * Прочитать clientId из хранилища.
 *
 * Возвращает пустую строку, если записи нет или она битая (не проходит
 * формат) — тогда будет сгенерирован новый.
 */
function readSidecar(kv: Kv): string {
  const raw = String(kv.get(CLIENT_ID_KEY) ?? '').trim();
  return CLIENT_ID_RE.test(raw) ? raw : '';
}

/**
 * Устойчивый clientId клиента.
 *
 * Порядок — как на десктопе: БД → sidecar → генерация; пишем всегда в оба.
 * Правило «у каждого правила один дом» — тело в ядре/общем пакете, значение
 * хранилища задаёт платформа.
 */
export async function ensureClientId(
  db: BetterSQLite3Database,
  deviceName: string,
  kv: Kv = defaultKv(),
): Promise<string> {
  const fromDb = String((await settingsGetString(db, SettingsKey.ClientId).catch(() => null)) ?? '').trim();
  if (CLIENT_ID_RE.test(fromDb)) {
    if (readSidecar(kv) !== fromDb) kv.set(CLIENT_ID_KEY, fromDb);
    return fromDb;
  }
  const fromSidecar = readSidecar(kv);
  if (fromSidecar) {
    await settingsSetString(db, SettingsKey.ClientId, fromSidecar);
    return fromSidecar;
  }
  const generated = `${deviceName}-${globalThis.crypto.randomUUID()}`;
  await settingsSetString(db, SettingsKey.ClientId, generated);
  kv.set(CLIENT_ID_KEY, generated);
  return generated;
}
