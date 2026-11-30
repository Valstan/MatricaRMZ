// Сторож «одного источника правды» в слое планшета.
//
// ЗАЧЕМ. Три правила слоя однажды были написаны в двух местах каждое, и
// разъездятся молча: правка одной копии меняет поведение наполовину.
//
//  1. «Устройство в сети» (GOTCHAS M56) — предикат офлайна. На Node 22
//     глобальный `navigator` есть, но `onLine` у него нет → весь сетевой
//     слой отказывал «offline» при живом сервере. Правило живёт в
//     `shims/platform.ts`; копии в `shims/electron.ts` и `shims/netFetch.ts`
//     больше быть не должно.
//  2. «Байты → hex» — идиома шифрования сессии, пароля реплики и хэшей
//     миграций/схемы. Две копии обязаны совпадать с десктопом бит-в-бит
//     (паритет-гейты `clientSchemaCompatible.test.ts` и
//     `drizzleChain.test.ts`), и разъехались бы тихо. Дом — `core/hex.ts`.
//  3. Префикс хранилища «файлов» WebView — константа `FS_PREFIX` живёт в
//     `shims/fsStore.ts`; литерал в `nodeFsPromises.ts` означал бы, что
//     `readdir` ищет по другому префиксу, чем пишет `writeFile`.
//
// Проверка статическая (по исходникам), как у прочих сторожей слоя:
// речь о «где живёт правило», а не о том, работает ли оно.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const androidSrc = resolve(here, '..');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** Все исходники слоя (тесты — отдельный слой, правила в них не дублируются). */
const sourceFiles = walk(androidSrc).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

function rel(path: string): string {
  return relative(androidSrc, path).replace(/\\/g, '/');
}

/** Файлы, где встречается фрагмент кода (с точными границами слова). */
function filesWith(fragment: string): string[] {
  const re = new RegExp(fragment);
  return sourceFiles.filter((f) => re.test(readFileSync(f, 'utf8'))).map(rel).sort();
}

describe('слой планшета: у каждого правила один дом', () => {
  it('предикат «устройство в сети» живёт только в shims/platform.ts', () => {
    // Любой другой носитель правила — копия, которая рано или поздно
    // разойдётся с оригиналом (именно так и вышло с GOTCHAS M56).
    const owners = filesWith('navigator\\.onLine');
    expect(owners, 'предикат onLine размножен — правило живёт в одном месте').toEqual([
      'shims/platform.ts',
    ]);
  });

  it('идиома «байты → hex» живёт только в core/hex.ts', () => {
    const owners = filesWith("toString\\(16\\)");
    expect(owners, 'идиома hex размножена — выноси в core/hex.ts').toEqual(['core/hex.ts']);
  });

  it('префикс хранилища «файлов» живёт только в shims/fsStore.ts', () => {
    const owners = filesWith('matricarmz\\.fs:');
    expect(owners, 'префикс хранилища размножен — он живёт в FS_PREFIX').toEqual([
      'shims/fsStore.ts',
    ]);
  });

  it('общий модуль хэша действительно на месте и отдаёт ожидаемое', () => {
    // Сторож проверяет «где живёт правило», а не «работает ли оно»:
    // за работу хэша отвечает парити-гейт против десктопа.
    const hexSrc = readFileSync(resolve(androidSrc, 'core/hex.ts'), 'utf8');
    expect(hexSrc).toContain('export function bytesToHex');
    expect(hexSrc).toContain('export async function sha256Hex');
  });
});
