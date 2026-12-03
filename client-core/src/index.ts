// Публичная поверхность клиентского ядра (`@matricarmz/client-core`).
//
// Пакет — переносимое ядро клиента: шов БД, переносимые шимы, предикаты-
// правила и веб-платформа (этап 2 нитки веб-паритета,
// docs/plans/web-admin-parity-2026-12.md §Этап 2, п. 1).
//
// Правило пакета: «у каждого правила один дом». Здесь живут тела правил;
// платформенные (Capacitor-драйвер, SQLCipher-реплика планшета, карта отказов
// конкретной платформы) — в своих пакетах и ссылаются сюда.
//
// Что НЕ в корневом экспорте и почему:
//   * `./sqlite/sqliteWasmNode` — только для node-гейта паритета мигратора;
//     в корне его нет, чтобы node-сборка движка не попадала в браузерный бандл.

export type { AsyncSqlite, RunResult, SqlValue } from './db/asyncSqlite.js';

export { bytesToHex, sha256Hex } from './core/hex.js';

export { FS_PREFIX, fsKey, fsRead, fsRemove, fsStat, fsStore, fsWrite } from './shims/fsStore.js';
export { createHash, randomBytes, randomUUID } from './shims/nodeCrypto.js';
export { basename, dirname, extname, join, resolve } from './shims/nodePath.js';
export {
  downloadToFileWithProgress,
  downloadWithResume,
  fetchWithRetry,
  isTransientNetworkError,
  putBufferWithProgress,
} from './shims/netFetch.js';
export type { RetryOptions } from './shims/netFetch.js';

export { isDeviceOnline } from './platform/online.js';

export { channelRefusalReason, exceptionDomains } from './platform/failures.js';
export type {
  ChannelRefusalRule,
  DomainRefusalRule,
  PlatformFailureMap,
} from './platform/failures.js';

export {
  WEB_CHANNEL_RULES,
  WEB_DOMAIN_EXCEPTIONS,
  WEB_FAILURE_MAP,
} from './platform/web/failureMap.js';
export {
  e2eCrypto,
  getWebPlatformHooks,
  net,
  nodeOs,
  safeStorage,
  setWebPlatformHooks,
} from './platform/web/shims.js';
export type { WebPlatformHooks } from './platform/web/shims.js';

export { openSqliteWasmDatabase } from './sqlite/sqliteWasmEngine.js';
export type {
  SqliteWasmDatabase,
  SqliteWasmOpenOptions,
} from './sqlite/sqliteWasmEngine.js';
export { createSqliteWasmAsyncAdapter } from './sqlite/sqliteWasmAdapter.js';
export { openWebSqliteAdapter } from './sqlite/webSqlite.js';
export type { WebSqliteOptions } from './sqlite/webSqlite.js';
