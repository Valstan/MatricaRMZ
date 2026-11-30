// ТОКЕН КОМНАТЫ «КАРМАНА» НА МАШИНЕ ОПЕРАТОРА (промт КАРМАНА #397).
//
// Пока токена нет, звено не настроено: панель пишет «расчёт на этом компьютере не
// настроен», и модуль не поднять. Токен выпускает владелец (комната
// `matricarmz-clients`) — но ДОСТАВАТЬ его клиент должен сам, без ручной правки
// файлов на машине оператора.
//
// ОТКУДА ТОКЕН (порядок — от «ближе к машине» к «общему для парка»):
//
//   1. `MATRICA_KARMAN_CLIENT_TOKEN` — переменная окружения: стенд и диагностика.
//   2. Файл ключа машины `%USERPROFILE%\.matricarmz-keys\karman-client-token`.
//      «КАК У КРУГА»: токен раздела КАРМАНА лежит на машине владельца файлом
//      (`prompts-token`), и публичный репозиторий его не касается. Сюда же
//      администратор кладёт токен клиентской комнаты — и клиент поднимает его сам.
//   3. Зашифрованное хранилище машины (`safeStorage`/DPAPI) — копия токена,
//      которую клиент положил сам при первом чтении файла: после этого файл с
//      токеном можно убрать, а модуль продолжит работать.
//   4. Бандл поставки (`config.json` в extraResources) — токен из секрета CI.
//      Это путь «без ручной настройки», но он кладёт ПИШУЩИЙ токен комнаты в
//      ПУБЛИЧНЫЙ инсталлятор (аудит 29.11.2026: F-F03 подтверждена, F-E01) ⇒
//      машинам, где токен положен на диск, он не нужен.
//
// СЕКРЕТ В ЛОГ НЕ ПОПадает: наружу уходит только ИСТОЧНИК токена (`env`,
// `machine-file`, `machine-store`, `bundle`) — сам токен не печатается нигде.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Каталог ключей машины — тот же, где лежит токен раздела промтов проекта. */
export const MACHINE_KEYS_DIR_NAME = '.matricarmz-keys';
/** Имя файла с токеном клиентской комнаты «Кармана». */
export const ROOM_TOKEN_FILE_NAME = 'karman-client-token';
/** Имя файла с адресом «Кармана» на машине (как у раздела промтов проекта). */
export const KARMAN_URL_FILE_NAME = 'vault-url';
/** Файл зашифрованного хранилища токена (в каталоге модуля в userData). */
export const ROOM_TOKEN_STORE_FILE = 'room-token.json';
/**
 * Хвост адреса хранилища: адрес в файле машины указывает на ручки секретов,
 * а клиент зовёт ручки ПУЛА (`/api/minimax/…`). Отбрасываем хвост — так же, как
 * это делает серверный воркер (`backend-api/src/minimaxWorker/config.ts`).
 */
const SECRETS_URL_SUFFIX = '/api/secrets';

/** Откуда взят токен — в лог и в диагностику, но не сам токен. */
export type RoomTokenSource = 'env' | 'machine-file' | 'machine-store' | 'bundle' | 'none';

export type RoomToken = {
  /** Значение токена (пустое — токена нет). */
  token: string;
  /** Источник значения. */
  source: RoomTokenSource;
};

/**
 * Тот кусок `safeStorage`, который нужен модулю.
 *
 * Модуль НЕ тянет electron сам: `safeStorage` передаётся сверху (см. `config.ts`),
 * иначе файл нельзя было бы проверить обычным тестом.
 */
export type SafeStorageLike = {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(data: Buffer): string;
};

/** Путь файла ключа машины с токеном комнаты. */
export function machineRoomTokenPath(home: string = homedir()): string {
  return join(home, MACHINE_KEYS_DIR_NAME, ROOM_TOKEN_FILE_NAME);
}

/**
 * Адрес «Кармана» с машины — из файла ключей (`vault-url`).
 *
 * Файл хранит адрес ручек секретов (`…/api/secrets`), а клиенту нужен корень
 * сервиса: он сам дописывает `/api/minimax/…`.
 */
export function readMachineKarmanUrl(home: string = homedir()): string {
  try {
    const path = join(home, MACHINE_KEYS_DIR_NAME, KARMAN_URL_FILE_NAME);
    if (!existsSync(path)) return '';
    return karmanRootFromVaultUrl(readFileSync(path, 'utf8'));
  } catch {
    return '';
  }
}

/** Корень сервиса «Кармана» из адреса хранилища. */
export function karmanRootFromVaultUrl(value: string): string {
  const url = String(value ?? '').trim().replace(/\/+$/, '');
  if (!url) return '';
  return url.endsWith(SECRETS_URL_SUFFIX) ? url.slice(0, -SECRETS_URL_SUFFIX.length) : url;
}

/**
 * Токен из файла ключа машины.
 *
 * Пусто — файла нет или он пустой. Ошибка чтения — тоже пусто: клиент без токена
 * честно скажет «не настроен», а не упадёт.
 */
export function readMachineRoomToken(home: string = homedir()): string {
  try {
    const path = machineRoomTokenPath(home);
    if (!existsSync(path)) return '';
    return readFileSync(path, 'utf8').trim();
  } catch {
    return '';
  }
}

/** Хранилище токена машины: зашифрованное файлом (DPAPI на Windows). */
export type RoomTokenStore = {
  /** Токен из хранилища (пусто — нет). */
  read: () => string;
  /** Положить токен в хранилище. */
  write: (token: string) => void;
};

/** Запись файла целиком: обрыв на середине = битое хранилище. */
function writeJsonAtomic(path: string, payload: unknown): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8' });
  renameSync(tmp, path);
}

/**
 * Хранилище токена машины.
 *
 * Если шифрование недоступно — токен НЕ сохраняется (fail-closed, как в
 * `authService.ts`): незашифрованный токен комнаты на диске хуже, чем его
 * отсутствие. В этом случае машина работает, пока файл ключа на месте.
 */
export function createRoomTokenStore(dir: string, storage: SafeStorageLike | null): RoomTokenStore {
  const path = join(dir, ROOM_TOKEN_STORE_FILE);
  return {
    read: () => {
      if (!storage || !storage.isEncryptionAvailable()) return '';
      try {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as { enc?: unknown; data?: unknown };
        if (parsed?.enc !== true || typeof parsed.data !== 'string') return '';
        return storage.decryptString(Buffer.from(parsed.data, 'hex')).trim();
      } catch {
        return '';
      }
    },
    write: (token: string) => {
      const value = token.trim();
      if (!value || !storage || !storage.isEncryptionAvailable()) return;
      try {
        mkdirSync(dir, { recursive: true });
        writeJsonAtomic(path, { enc: true, data: storage.encryptString(value).toString('hex') });
      } catch {
        // Не записали — токен останется в файле ключа машины, работа не ломается.
      }
    },
  };
}

/**
 * Найти токен комнаты и сказать, откуда он.
 *
 * Порядок источников — см. шапку модуля. Файл ключа машины перекрывает
 * хранилище: положенный администратором новый токен действует сразу, а не после
 * того, как хранилище перезапишется.
 */
export function resolveRoomToken(params: {
  /** Токен из переменной окружения. */
  envToken?: string | undefined;
  /** Токен из бандла поставки (секрет CI). */
  bundleToken?: string | undefined;
  /** Токен из файла ключа машины. */
  machineToken?: string | undefined;
  /** Зашифрованное хранилище машины. */
  store: RoomTokenStore;
}): RoomToken {
  const envToken = (params.envToken ?? '').trim();
  if (envToken) return { token: envToken, source: 'env' };

  const machineToken = (params.machineToken ?? '').trim();
  if (machineToken) {
    // Копию в хранилище кладём сами: после этого файл ключа можно убрать.
    // Пишем только когда хранилище ещё не держит этот токен: конфиг читается на
    // КАЖДЫЙ вопрос и на КАЖДЫЙ опрос статуса, а переписывать файл без нужды —
    // значит лишний шифр и лишняя запись на диске.
    if (params.store.read() !== machineToken) params.store.write(machineToken);
    return { token: machineToken, source: 'machine-file' };
  }

  const stored = params.store.read().trim();
  if (stored) return { token: stored, source: 'machine-store' };

  const bundleToken = (params.bundleToken ?? '').trim();
  if (bundleToken) return { token: bundleToken, source: 'bundle' };

  return { token: '', source: 'none' };
}
