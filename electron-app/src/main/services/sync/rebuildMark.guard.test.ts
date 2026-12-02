import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Сторож: любая пересборка реплики на клиенте помечена.
 *
 * Что было (промт КАРМАНА #687, машина PC79, 02.12.2026): пересборка реплики бывает
 * нескольких видов, и метка «идёт пересборка» стояла не на всех:
 *  - команда сервера (`reset_sync_state_and_pull` и прочие — `clientAdminService.ts`) —
 *    помечена;
 *  - полный pull по кнопке оператора (`ipc/register/authAndSync.ts`) — помечена;
 *  - **собственный авто-ремонт машины** на отказе сервера (`sync_conflict` /
 *    `sync_dependency_missing` → курсор в ноль и полный pull журнала,
 *    `syncService.ts`) — НЕ помечен. А это и есть путь PC79: машина сама ушла в
 *    пересборку, строки оператора копятся, пока push не идёт, счётчик «застряло» считает
 *    их застрявшими и поднимает ложную тревогу «строки не уходят — их не видит никто»
 *    (очередь при этом обнулялась сама).
 *
 * Сторож — вторая линия: новый путь пересборки обязан поставить метку, иначе гейт red.
 */

const here = dirname(fileURLToPath(import.meta.url));
const readSource = (rel: string) => readFileSync(resolve(here, '..', '..', rel), 'utf8');

/**
 * Пути, которые пересобирают реплику, и признак каждого из них в исходнике.
 *
 * `scope: 'near'` — метка обязана стоять рядом (в пределах `lookback` строк) с КАЖДЫМ
 * таким местом: до или после (как в `clientAdminService`, где сначала проверяется тип
 * запроса, и только потом ставится метка); `scope: 'body'` — маркер это имя функции,
 * и метка обязана стоять в её теле (пересборка идёт внутри).
 */
const REBUILD_PATHS: Array<{
  file: string;
  marker: string;
  scope: 'near' | 'body';
  lookback?: number;
}> = [
  // Собственный авто-ремонт машины: курсор в ноль и полный pull журнала.
  { file: 'services/syncService.ts', marker: 'pullAll(0)', scope: 'near' },
  // Полный снимок состояния (холодный старт, команда сервера, пересборка с чужой
  // линии) — метка ставится внутри обёртки `pullFullState`.
  { file: 'services/syncService.ts', marker: 'const pullFullState = async () => {', scope: 'body' },
  // Полный pull по кнопке оператора.
  { file: 'ipc/register/authAndSync.ts', marker: 'fullPull: { reason:', scope: 'near' },
  // Пересборка по команде сервера.
  { file: 'services/clientAdminService.ts', marker: 'REBUILD_REQUEST_TYPES.has(', scope: 'near' },
];

/** Метка ставится рядом с триггером — окно с запасом на комментарий. */
const MARK_LOOKBACK_LINES = 12;

/** Сколько текста читать после определения функции, чтобы найти метку в её теле. */
const MARK_BODY_CHARS = 900;

function linesBefore(sourceBefore: string, count: number): string {
  const lines = sourceBefore.split('\n');
  return lines.slice(Math.max(0, lines.length - count)).join('\n');
}

function linesAfter(sourceAfter: string, count: number): string {
  return sourceAfter.split('\n').slice(0, count).join('\n');
}

describe('сторож: каждая пересборка реплики помечена', () => {
  for (const path of REBUILD_PATHS) {
    it(`${path.file}: путь «${path.marker}» ставит метку пересборки`, () => {
      const source = readSource(path.file);
      const occurrences = source.split(path.marker).length - 1;
      expect(occurrences).toBeGreaterThan(0);
      const withoutMark: number[] = [];
      let from = 0;
      for (let i = 0; i < occurrences; i++) {
        const idx = source.indexOf(path.marker, from);
        if (idx < 0) break;
        from = idx + path.marker.length;
        if (path.scope === 'near') {
          const before = linesBefore(source.slice(0, idx), path.lookback ?? MARK_LOOKBACK_LINES);
          const after = linesAfter(source.slice(idx), path.lookback ?? MARK_LOOKBACK_LINES);
          if (!before.includes('markRebuildStarted(') && !after.includes('markRebuildStarted(')) {
            withoutMark.push(idx);
          }
        } else {
          const body = source.slice(idx, idx + MARK_BODY_CHARS);
          if (!body.includes('markRebuildStarted(')) withoutMark.push(idx);
        }
      }
      expect(withoutMark).toEqual([]);
    });

    it(`${path.file}: метка пересборки импортирована из своего модуля`, () => {
      const source = readSource(path.file);
      expect(source).toMatch(/import\s*\{[^}]*markRebuildStarted[^}]*\}\s*from\s*'[^']*rebuildState\.js'/);
    });
  }
});
