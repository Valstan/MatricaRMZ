// Гейт подмены модулей веб-оболочки: подмена обязана ОДИНАКОВОЙ быть с тем,
// что сборщик и так положил бы в бандл.
//
// ЧТО БЫЛО. Плагин подмены (`shimsPlugin.ts`) возвращал идентификатор модуля
// как есть: на Windows `path.resolve` даёт `D:\…\electron.ts`. Сборщик (vite)
// нормализует свои идентификаторы в posix (`\` → `/`), и модуль, найденный по
// разным записям, попадал в бандл ДВАЖДЫ.
//
// ПОЧЕМУ ЭТО ТИХО ЛИШИЛОСЬ. Две копии шима IPC — это две РАЗНЫЕ шины: у каждой
// свои реестр обработчиков и свой список пропущенных каналов. Домены
// регистрировались на одной шине, а рендерер говорил с другой — и видел
// «канал не заведён» на КАЖДЫЙ вызов, включая `app:ping`. То же самое
// разошлось бы с шимами, у которых есть состояние (E2E-ключи, сессия в
// localStorage): две копии — два независимых состояния.
//
// ПРАВИЛО. Идентификатор, который отдаёт плагин, должен совпадать с тем, что
// сборщик получит из своих резолверов: значит — в posix-виде, всегда.

import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { webShims } from './shimsPlugin.js';

/** Подмены, которые плагин обязан отдавать. */
const PLUGIN = webShims();

/**
 * Корень репозитория — как его видит плагин. Подмена относительных импортов
 * работает ТОЛЬКО для файлов из `electron-app/src/main/**`, поэтому в тесте
 * нужен настоящий путь, а не выдуманный.
 */
const REPO_ROOT = resolve(__dirname, '../../../..').replace(/\\/g, '/');
/** Импортёр из перенесённых main-сервисов — его подмены и касаются. */
const PORTED_IMPORTER = `${REPO_ROOT}/electron-app/src/main/services/sync/x.ts`;

/** Все модули, которые плагин вообще подменяет. */
function allSubstitutions(): Array<{ source: string; importer: string; id: string | null }> {
  const out: Array<{ source: string; importer: string; id: string | null }> = [];
  for (const source of [
    'electron',
    'node:crypto',
    'node:path',
    'node:os',
    'node:fs',
    'node:fs/promises',
    'node:url',
    'node:child_process',
    'node:net',
    'node:http',
    'node:zlib',
    'node:stream',
    'node:events',
    'node:dns',
    'node:util',
    'node:perf_hooks',
    './netFetch.js',
    '../database/db.js',
    '../../database/db.js',
    './utils/logger.js',
    './sync/e2eCrypto.js',
    './sessionSidecarStore.js',
    './watchdogHandshakeService.js',
    './localMiniMaxService.js',
    './fileService.js',
    './clientRemovalService.js',
    '/db/asyncSqlite.js',
    '/db/drizzleAsync.js',
    '/db/migrate.js',
    '/db/migrations/clientSchemaCompatible.js',
    '/db/migrations/drizzleChain.js',
    '/db/selectAliasing.js',
    '/core/hex.js',
  ]) {
    out.push({ source, importer: PORTED_IMPORTER, id: PLUGIN.resolveId(source, PORTED_IMPORTER) });
  }
  return out;
}

describe('подмена модулей веб-оболочки', () => {
  it('идентификатор подмены — всегда posix (иначе модуль попадёт в бандл дважды)', () => {
    const bad = allSubstitutions()
      .filter((s) => s.id !== null && s.id.includes('\\'))
      .map((s) => `${s.source} → ${s.id}`);
    expect(bad, 'подмена вернула путь с обратными слэшами — сборщик положит модуль дважды').toEqual([]);
  });

  it('подмена шима electron указывает на шим веба, а не на настоящий Electron', () => {
    const id = PLUGIN.resolveId('electron', '/repo/electron-app/src/preload/index.ts');
    expect(id).not.toBeNull();
    expect(String(id)).toContain('client-core/src/platform/web/electron.ts');
  });

  it('нативные модули Node подменены — в бандле их быть не должно', () => {
    for (const source of ['node:fs', 'node:child_process', 'node:net', 'node:http']) {
      expect(PLUGIN.resolveId(source, '/repo/electron-app/src/main/services/x.ts'), source).not.toBeNull();
    }
  });

  it('нативный better-sqlite3 подменён — иначе бандл веба не соберётся в браузере', () => {
    const id = PLUGIN.resolveId('../database/db.js', PORTED_IMPORTER);
    expect(id).not.toBeNull();
    expect(String(id)).toContain('platform/web/dbHandle.ts');
  });

  it('гейт ловит заведомую поломку: путь с обратными слэшами', () => {
    const broken = {
      name: 'web-shims',
      enforce: 'pre' as const,
      resolveId: (source: string): string | null =>
        source === 'electron' ? 'D:\\repo\\client-core\\src\\platform\\web\\electron.ts' : null,
    };
    const bad = ['electron']
      .map((s) => broken.resolveId(s))
      .filter((id): id is string => id !== null && id.includes('\\'));
    expect(bad.length).toBeGreaterThan(0);
  });
});
