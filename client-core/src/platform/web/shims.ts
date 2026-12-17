// Платформенные шимы БРАУЗЕРА: защищённое хранилище, E2E-шифрование, ОС.
//
// Три решения, каждое — по решению совета (этап 2, п. 5–6;
// docs/council/2026-12-03-web-admin-stage2-replica/99-verdict.md, п. 6):
//
//  1. ШИФРОВАНИЯ РЕПЛИКИ В БРАУЗЕРЕ НЕТ — и это решение, а не дефект.
//     `safeStorage` в браузере отсутствует ⇒ `isEncryptionAvailable()` = false ⇒
//     сессия живёт только в памяти (перелогин после перезапуска вкладки) —
//     ровно то же правило, что на планшете без ключа в Keystore.
//     Владельцу это надо знать: реплика на планшете — SQLCipher с ключом в
//     Keystore, в вебе — обычная БД профиля браузера.
//
//  2. ШИМ E2E — fail-closed В ТОЧКЕ, ГДЕ ЕСТЬ КЛЮЧ. Если E2E когда-нибудь
//     включат, веб обязан деградировать до читателя; «тихо выключенный E2E»
//     означал бы, что веб запишет `meta_json`/`payload_json` ОТКРЫТЫМ ТЕКСТОМ
//     рядом с шифрованными строками парка. Поэтому `isE2eEnabled()` = false
//     (веб не пишет в E2E-канал), и `encryptRowSensitive`/`decryptRowSensitive`
//     ОТКАЗЫВАЮТ, ЕСЛИ КЛЮЧ ВСЁ-ТАКИ ЕСТЬ.
//     Но без ключа они — no-op, ИМЕННО КАК НА ДЕСКТОПЕ
//     (`electron-app/src/main/services/sync/e2eCrypto.ts:49` и `:61`:
//     `if (!key) return row;` / `if (!keys.length) return row;`).
//     Это не «identity-подмена»: без ключа десктоп тоже пишет строку как есть.
//     Раньше шим отказывал ВСЕГДА, и это ломало запись в вебе целиком:
//     `syncService.ts:1906` (`toLedgerTx`) зовёт `encryptRowSensitive` БЕЗ
//    условия — как на десктопе, где ключа просто нет. Пока шим отказывал на
//     пустом ключе, каждый push веба падал («E2E-шифрование в браузере не
//     поддерживается») ⇒ ни документ, ни карточка не создавались.
//
//  3. ФАЙЛОВОЙ СИСТЕМЫ НЕТ. `tmpdir()` отказывает с причиной: путь, который
//     нельзя записать, — ложь. Каналы файлов и так отказывают по карте
//     отказов (platform/web/failureMap.ts).

import { isDeviceOnline } from '../online.js';

/** Хуки веб-платформы: то, что оболочка может выставить (имя устройства). */
export type WebPlatformHooks = {
  /**
   * Стабильное имя устройства для clientId/heartbeat. По умолчанию — 'web':
   * имя должно быть устойчивым между вкладками, а не случайным.
   */
  deviceName?: () => string;
};

let hooks: WebPlatformHooks = {};

export function setWebPlatformHooks(next: Partial<WebPlatformHooks>): void {
  hooks = { ...hooks, ...next };
}

export function getWebPlatformHooks(): WebPlatformHooks {
  return hooks;
}

/**
 * Защищённое хранилище ОС — в браузере его нет.
 *
 * Fail-closed: `isEncryptionAvailable()` = false, а encrypt/decrypt
 * ОТКАЗЫВАЮТ. Молчащая подмена (identity-шифрование) означала бы, что сессия
 * лежит в БД профиля браузера открытым текстом, а оператор об этом не знает.
 */
export const safeStorage = {
  isEncryptionAvailable(): boolean {
    return false;
  },
  encryptString(_plainText: string): Buffer {
    throw new Error(
      'в браузере нет защищённого хранилища ОС: сессия может жить только в памяти (перелогин после перезапуска вкладки)',
    );
  },
  decryptString(_encrypted: Buffer): string {
    throw new Error(
      'в браузере нет защищённого хранилища ОС: сохранённой сессии не существует',
    );
  },
};

/**
 * E2E-шифрование полей ledger — в браузере выключено, и выключено СТРОГО.
 *
 * `isE2eEnabled()` = false ⇒ веб не пишет в E2E-канал. Шифрование при этом
 * не «пропускается молча», а отказывает: иначе веб записал бы
 * `meta_json`/`payload_json` открытым текстом рядом с шифрованными строками
 * парка (ровно тот «тихий E2E выключен», которого опасался совет).
 */
export const e2eCrypto = {
  isE2eEnabled(): boolean {
    return false;
  },
  getE2eKeys(): { primary: null; all: never[] } {
    return { primary: null, all: [] };
  },
  /**
   * Без ключа — строка идёт как есть (контракт десктопа, `e2eCrypto.ts:49`).
   * С ключом — отказ: ключ в браузере появиться не может, а подмена была бы
   * молчаливой записью чувствительных полей открытым текстом.
   */
  encryptRowSensitive(row: Record<string, unknown>, key: unknown): Record<string, unknown> {
    if (!key) return row;
    throw new Error(
      'E2E-шифрование в браузере не поддерживается: запись чувствительных полей открытым текстом запрещена — браузер деградирует до режима чтения',
    );
  },
  /**
   * Без ключей — строка идёт как есть (контракт десктопа, `e2eCrypto.ts:61`).
   * С ключами — отказ: расшифровать строку парка браузер не может.
   */
  decryptRowSensitive(row: Record<string, unknown>, keys: unknown[]): Record<string, unknown> {
    if (!keys.length) return row;
    throw new Error(
      'E2E-шифрование в браузере не поддерживается: расшифровать строку парка браузер не может',
    );
  },
};

/**
 * Шим 'node:os' для браузера.
 *
 * `hostname()` — устойчивое имя устройства (для clientId/heartbeat), по
 * умолчанию 'web'. `tmpdir()` — честный отказ: временной папки на диске в
 * браузере нет, а вернуть путь, который нельзя записать, — ложь.
 */
export const nodeOs = {
  hostname(): string {
    const name = getWebPlatformHooks().deviceName?.() ?? '';
    return (name || 'web').replace(/[^\w.-]+/g, '-').slice(0, 64);
  },
  tmpdir(): string {
    throw new Error('в браузере нет временной папки: файлы хранятся в профиле браузера');
  },
};

/** Сеть: предикат офлайна живёт в одном доме (`platform/online.ts`). */
export const net = {
  isOnline: isDeviceOnline,
};
