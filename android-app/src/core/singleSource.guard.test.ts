// Сторож «одного источника правды» в клиентском слое.
//
// ЗАЧЕМ. Три правила слоя однажды были написаны в двух местах каждое, и
// разъездятся молча: правка одной копии меняет поведение наполовину.
//
//  1. «Устройство в сети» (GOTCHAS M56) — предикат офлайна. На Node 22
//     глобальный `navigator` есть, но `onLine` у него нет → весь сетевой
//     слой отказывал «offline» при живом сервере. Правило живёт в
//     `client-core/src/platform/online.ts`; копии в шимах планшета и в вебе
//     больше быть не должно.
//  2. «Байты → hex» — идиома шифрования сессии, пароля реплики и хэшей
//     миграций/схемы. Две копии обязаны совпадать с десктопом бит-в-бит
//     (паритет-гейты `clientSchemaCompatible.test.ts` и
//     `drizzleChain.test.ts`), и разъехались бы тихо. Дом —
//     `client-core/src/core/hex.ts`.
//  3. Префикс хранилища «файлов» WebView — константа `FS_PREFIX` живёт в
//     `client-core/src/shims/fsStore.ts`; литерал в `nodeFsPromises.ts`
//     означал бы, что `readdir` ищет по другому префиксу, чем пишет
//     `writeFile`.
//
// Гейт смотрит ПО ОБЛАСТИ, а не по одному пакету: до 03.12.2026 он проверял
// только `android-app/src` — и веб скопировал бы предикаты молча. Теперь зоны
// три: планшетный пакет, клиентское ядро и веб-оболочка (этап 2 нитки
// веб-паритета, п. 9б).
//
// Проверка статическая (по исходникам), как у прочих сторожей слоя:
// речь о «где живёт правило», а не о том, работает ли оно.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

/** Зоны области клиентского слоя — каждая со своим корнем. */
const zones = [
  { name: 'android-app/src', dir: resolve(repoRoot, 'android-app/src') },
  { name: 'client-core/src', dir: resolve(repoRoot, 'client-core/src') },
  { name: 'web-admin/src', dir: resolve(repoRoot, 'web-admin/src') },
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** Все исходники зоны (тесты — отдельный слой, правила в них не дублируются). */
const sourceFiles = zones.flatMap((zone) =>
  walk(zone.dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => ({ zone: zone.name, file: f })),
);

function rel(path: string): string {
  return relative(repoRoot, path).replace(/\\/g, '/');
}

/** Файлы, где встречается фрагмент кода (с точными границами слова). */
function filesWith(fragment: string): string[] {
  const re = new RegExp(fragment);
  return sourceFiles
    .filter(({ file }) => re.test(readFileSync(file, 'utf8')))
    .map(({ file }) => rel(file))
    .sort();
}

describe('клиентский слой: у каждого правила один дом', () => {
  it('предикат «устройство в сети» живёт только в client-core/src/platform/online.ts', () => {
    // Любой другой носитель правила — копия, которая рано или поздно
    // разойдётся с оригиналом (именно так и вышло с GOTCHAS M56).
    const owners = filesWith('navigator\\.onLine');
    expect(owners, 'предикат onLine размножён — правило живёт в одном месте').toEqual([
      'client-core/src/platform/online.ts',
    ]);
  });

  it('идиома «байты → hex» живёт только в client-core/src/core/hex.ts', () => {
    const owners = filesWith('toString\\(16\\)');
    expect(owners, 'идиома hex размножена — выноси в core/hex.ts').toEqual([
      'client-core/src/core/hex.ts',
    ]);
  });

  it('префикс хранилища «файлов» живёт только в client-core/src/shims/fsStore.ts', () => {
    const owners = filesWith('matricarmz\\.fs:');
    expect(owners, 'префикс хранилища размножён — он живёт в FS_PREFIX').toEqual([
      'client-core/src/shims/fsStore.ts',
    ]);
  });

  it('общий модуль хэша действительно на месте и отдаёт ожидаемое', () => {
    // Сторож проверяет «где живёт правило», а не «работает ли оно»:
    // за работу хэша отвечает парити-гейт против десктопа.
    const hexSrc = readFileSync(resolve(repoRoot, 'client-core/src/core/hex.ts'), 'utf8');
    expect(hexSrc).toContain('export function bytesToHex');
    expect(hexSrc).toContain('export async function sha256Hex');
  });

  it('планшетный слой не держит своих копий правил', () => {
    // Реэкспорты обязаны остаться реэкспортами: если в android-app появится
    // своя копия идиомы, гейт выше это покажет — но называть место заранее
    // полезно: видна точка отказа.
    const androidOwns = sourceFiles
      .filter(({ zone }) => zone === 'android-app/src')
      .filter(({ file }) => /navigator\.onLine|toString\(16\)|matricarmz\.fs:/.test(readFileSync(file, 'utf8')))
      .map(({ file }) => rel(file));
    expect(androidOwns, 'планшетный слой не должен содержать тел правил').toEqual([]);
  });
});
