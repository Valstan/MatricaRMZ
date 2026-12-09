// Vite-плагин веб-оболочки: подмена модулей, которых в браузере нет.
//
// ЗАЧЕМ. Веб-оболочка собирает ТЕ ЖЕ main-сервисы Electron-клиента
// (`electron-app/src/main/**`), что и планшет, — отличие только в подставляемых
// модулях. Без подмены сборка упадёт на `import … from 'electron'` и
// `node:fs/promises`.
//
// ОБРАЗЕЦ: `android-app/shimsPlugin.ts` (планшет) — тот же приём для WebView.
// Здесь отличия: браузер вместо WebView, и у веба свой набор отказов.
//
// ЧТО ПОДМЕНЯЕТСЯ И ПОЧЕМУ:
//
//   'electron'                    → шим браузера (ин-процесс шина без Electron)
//   'node:crypto'                 → WebCrypto-шим (client-core)
//   'node:path'                   → переносимый path-шим (client-core)
//   'node:os'                     → hostname/tmpdir-шим (client-core)
//   'node:fs', 'node:fs/promises' → файловой шим (OPFS/память), диска нет
//   'node:child_process'          → честный отказ: процессов в браузере нет
//   'node:net', 'node:http'       → честный отказ: сокетов в браузере нет
//   'node:zlib', 'node:stream'    → честный отказ
//   '../database/db.js'           → заглушка: better-sqlite3 в браузере нет
//   './netFetch.js'               → переносимый fetch-шим (client-core)
//   './utils/logger.js'            → логгер в консоль браузера
//   './sync/e2eCrypto.js'         → fail-closed E2E-шим (client-core)
//   './sessionSidecarStore.js'     → localStorage вместо файла на диске
//   './watchdogHandshakeService.js'→ честный отказ: внешнего десктоп-процесса нет
//   './localMiniMaxService.js'     → ИИ-чат через сервер (как на планшете)
//   './fileService.js'             → файловый домен браузера (OPFS)
//   './clientRemovalService.js'    → честный отказ: папки программы нет
//
// ПОЧЕМУ НЕ КОПИЯ. Каждая подмена — либо переиспользование переносимого тела из
// `client-core`, либо честный отказ. Копии шима в вебе означали бы второе
// «правило молча разошлось».

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
// Корень ПАКЕТА (`client-core/src`): от него отсчитываются и шимы, и платформа.
// `resolve(here, '..')` дал бы `client-core/src/platform` — и путь
// «./platform/web/…» превратился бы в «platform/platform/web/…».
const core = resolve(here, '../..');
const repoRoot = resolve(here, '../../../..');
const coreShims = resolve(core, 'shims');
const corePlatform = resolve(core, 'platform');
const webPlatform = resolve(corePlatform, 'web');

/**
 * Тип плагина — структурный, а не `Plugin` из vite.
 *
 * Намеренно НЕ типизируем через vite'овский Plugin: web-admin сидит на vite 5,
 * а vitest 4 тянет vite 7 — их Plugin-типы несовместимы под
 * exactOptionalPropertyTypes. Структурный объект подходит обоим (как в
 * `android-app/shimsPlugin.ts`).
 */
export type WebShimsPlugin = {
  name: string;
  enforce: 'pre';
  resolveId(source: string, importer: string | undefined): string | null;
};

/**
 * Относительные импорты портированных main-сервисов — подменяем по имени файла.
 *
 * КЛЮЧИ — БЕЗ ведущего `./`: реальные импорты в main-сервисах разной глубины
 * (`./netFetch.js` из services/, `../database/db.js` из services/sync/,
 * `../../database/db.js` из services/migrations/). Сопоставление идёт по
 * ПОСЛЕДНЕМУ сегменту пути, поэтому `./` в ключе ломал подмену: для
 * `'../database/db.js'` проверка `endsWith('/./database/db.js')` ложна, и
 * подмена не срабатывала ⇒ в бандл веба попадал `better-sqlite3` (нативный
 * модуль), и оболочка падала в браузере с «e is not a function».
 */
const RELATIVE_SHIMS: Record<string, string> = {
  'netFetch.js': resolve(coreShims, 'netFetch.ts'),
  'utils/logger.js': resolve(corePlatform, 'web/logger.ts'),
  'database/db.js': resolve(webPlatform, 'dbHandle.ts'),
  'sync/e2eCrypto.js': resolve(webPlatform, 'e2eCrypto.ts'),
  'sessionSidecarStore.js': resolve(webPlatform, 'sessionSidecarStore.ts'),
  'watchdogHandshakeService.js': resolve(webPlatform, 'watchdogHandshake.ts'),
  'localMiniMaxService.js': resolve(webPlatform, 'localMiniMaxService.ts'),
  'fileService.js': resolve(webPlatform, 'fileService.ts'),
  'clientRemovalService.js': resolve(webPlatform, 'clientRemoval.ts'),
};

export function webShims(): WebShimsPlugin {
  return {
    name: 'web-shims',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === 'electron') return resolve(webPlatform, 'electron.ts');
      if (source === 'node:crypto' || source === 'crypto') return resolve(coreShims, 'nodeCrypto.ts');
      if (source === 'node:path' || source === 'path') return resolve(coreShims, 'nodePath.ts');
      if (source === 'node:os' || source === 'os') return resolve(webPlatform, 'nodeOs.ts');
      if (source === 'node:fs' || source === 'fs') return resolve(webPlatform, 'nodeFs.ts');
      if (source === 'node:fs/promises') return resolve(webPlatform, 'nodeFsPromises.ts');
      if (source === 'node:url' || source === 'url') return resolve(webPlatform, 'nodeUrl.ts');
      if (source === 'node:child_process') return resolve(webPlatform, 'refusal.ts');
      if (source === 'node:net') return resolve(webPlatform, 'refusal.ts');
      if (source === 'node:http' || source === 'node:https') return resolve(webPlatform, 'refusal.ts');
      if (source === 'node:zlib') return resolve(webPlatform, 'refusal.ts');
      if (source === 'node:stream' || source === 'node:stream/promises') {
        return resolve(webPlatform, 'refusal.ts');
      }
      if (source === 'node:events') return resolve(webPlatform, 'refusal.ts');
      if (source === 'node:dns') return resolve(webPlatform, 'refusal.ts');
      if (source === 'node:util') return resolve(webPlatform, 'refusal.ts');
      if (source === 'node:perf_hooks') return resolve(webPlatform, 'refusal.ts');

      // Относительные импорты портированных main-сервисов: без подмены они
      // резолвятся в electron-версии (node:fs / better-sqlite3 / cipher).
      const fromPortedMain = !!importer && norm(importer).startsWith(norm(resolve(repoRoot, 'electron-app/src/main')));
      if (fromPortedMain) {
        // Сопоставление по ПОСЛЕДНЕМУ сегменту пути: реальные импорты разной
        // глубины ('./netFetch.js', '../database/db.js', '../../database/db.js'),
        // и сравнение по полному ключу с './' ломало подмену (см. RELATIVE_SHIMS).
        const tail = norm(source).split('/').slice(-2).join('/');
        for (const [suffix, target] of Object.entries(RELATIVE_SHIMS)) {
          if (tail === suffix || norm(source).endsWith(`/${suffix}`)) return target;
        }
        // Мигратор клиентской схемы и раннер drizzle-цепочки — переносимые тела
        // из client-core (перенос 09.12.2026): в вебе они те же самые, что и на
        // планшете, — иначе реплики разойдутся по схеме молча.
        if (source.endsWith('/db/asyncSqlite.js')) return resolve(core, 'db/asyncSqlite.ts');
        if (source.endsWith('/db/drizzleAsync.js')) return resolve(core, 'db/drizzleAsync.ts');
        if (source.endsWith('/db/migrate.js')) return resolve(core, 'db/migrate.ts');
        if (source.endsWith('/db/migrations/clientSchemaCompatible.js')) {
          return resolve(core, 'db/migrations/clientSchemaCompatible.ts');
        }
        if (source.endsWith('/db/migrations/drizzleChain.js')) return resolve(core, 'db/migrations/drizzleChain.ts');
        if (source.endsWith('/db/selectAliasing.js')) return resolve(core, 'db/selectAliasing.ts');
        if (source.endsWith('/core/hex.js')) return resolve(core, 'core/hex.ts');
      }
      return null;
    },
  };
}

function norm(p: string): string {
  return p.replace(/\\/g, '/');
}
