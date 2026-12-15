// Гейт границы веб-оболочки: в `web-admin/src` не появляются вещи, которые
// принадлежат общему клиентскому слою.
//
// ЗАЧЕМ. Веб-оболочка сегодня — админ-консоль поверх HTTP. Настоящий клиент
// (реплика БД, мост доменов, мигратор) — это общий слой, и он лежит в пакетах
// `@matricarmz/client-core` и `android-app`. Если веб начнёт объявлять своё
// (свой `AsyncSqlite`, свой `ipcMain`, свою копию `MIGRATIONS`, свою карту
// отказов), то через полгода это будет две разные копии правил, и они
// разъедутся МОЛЧА: покажет не ошибка, а «миграция прошла, данные не те».
//
// Это ровно тот класс дефекта, который совет описал как «не ошибку, а тихий
// rebuild реплики» (docs/council/2026-12-03-web-admin-stage2-replica/
// 99-verdict.md, п. 9а) — и запрет на копирование зафиксирован гейтом.
//
// Проверка статическая (по исходникам), как у прочих сторожей слоя.
//
// Где живут запрещённые вещи:
//   * шов `AsyncSqlite`            — client-core/src/db/asyncSqlite.ts;
//   * ин-процесс шина ipcMain/ipcRenderer — android-app/src/shims/electron.ts;
//   * цепочка миграций `MIGRATIONS` — мигратор клиентской схемы;
//   * карта отказов                 — client-core/src/platform/failures.ts
//     (механизм) и platform/web/failureMap.ts (список веба).

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const webSrc = resolve(repoRoot, 'web-admin/src');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const webFiles = walk(webSrc).filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith('.test.ts'));

function rel(path: string): string {
  return relative(repoRoot, path).replace(/\\/g, '/');
}

/**
 * Запрещённые в вебе вещи. Для каждой — почему она принадлежит общему слою.
 */
const forbidden: Array<{ id: string; pattern: RegExp; why: string }> = [
  {
    id: 'шов AsyncSqlite',
    pattern: /\bAsyncSqlite\b/,
    why: 'объявление шва БД живёт в client-core (android-app и веб — реализации, а не объявления)',
  },
  {
    id: 'ин-процесс шина Electron',
    pattern: /\bipcMain\b|\bipcRenderer\b/,
    why: 'шина ipcMain/ipcRenderer — платформенная обвязка общего слоя, веб подключает её снаружи',
  },
  {
    id: 'цепочка миграций',
    pattern: /\bMIGRATIONS\b/,
    why: 'цепочка миграций клиентской схемы принадлежит мигратору общего слоя (копия = тихий rebuild реплики)',
  },
  {
    id: 'карта отказов',
    pattern: /\bWEB_FAILURE_MAP\b|\bWEB_DOMAIN_EXCEPTIONS\b|\bWEB_CHANNEL_RULES\b|\bTABLET_DOMAIN_EXCEPTIONS\b|\bTABLET_CHANNEL_RULES\b/,
    why: 'карта отказов — параметр платформы, объявленный в client-core (механизм один, списки свои)',
  },
  {
    id: 'прямой импорт движка SQLite',
    pattern: /@sqlite\.org\/sqlite-wasm/,
    why: 'движок и реплику выбирает клиентское ядро; веб-оболочка их не объявляет',
  },
];

describe('веб-оболочка: граница с общим клиентским слоем', () => {
  it('исходники веб-оболочки на месте (гейт проверяет, а не молчит)', () => {
    // После переключения (этап 6) в `web-admin/src` осталась оболочка: вход,
    // ассеты сборки и html. Проверять «файлов больше 5» смысла нет — список
    // стал меньше; проверяем, что оболочка вообще есть и её что-то смотрит.
    expect(webFiles.length, 'в web-admin/src нет исходников оболочки — гейт молчал бы').toBeGreaterThan(0);
    expect(
      webFiles.some((f) => f.endsWith(`${join('web', 'main.tsx')}`)),
      'в web-admin/src нет входа оболочки (web/main.tsx)',
    ).toBe(true);
  });

  it('в вебе нет ни шва БД, ни шины Electron, ни миграций, ни карты отказов', () => {
    const violations: string[] = [];
    for (const file of webFiles) {
      const text = readFileSync(file, 'utf8');
      for (const rule of forbidden) {
        if (rule.pattern.test(text)) {
          violations.push(`${rel(file)}: ${rule.id} — ${rule.why}`);
        }
      }
    }
    expect(violations, 'веб-оболочка объявила своё — это копия, а не клиент').toEqual([]);
  });
});
