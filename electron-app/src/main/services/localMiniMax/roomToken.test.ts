import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  createRoomTokenStore,
  karmanRootFromVaultUrl,
  readMachineKarmanUrl,
  readMachineRoomToken,
  resolveRoomToken,
  type SafeStorageLike,
} from './roomToken.js';

// ТОКЕН КОМНАТЫ «КАРМАНА» НА МАШИНЕ ОПЕРАТОРА (промт КАРМАНА #397).
//
// Пока токена нет, звено не настроено. Клиент достаёт его САМ: переменная
// окружения → файл ключей машины → зашифрованное хранилище машины → бандл
// поставки. Здесь проверяется сам порядок и то, что токен не остаётся на диске
// открытым.

const created: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mrz-room-token-'));
  created.push(dir);
  return dir;
}

/** Заглушка `safeStorage`: шифрование «настоящее», но без участия ОС. */
function fakeSafeStorage(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (data: Buffer) => data.toString('utf8').replace(/^enc:/, ''),
  };
}

function machineHome(token?: string, url?: string): string {
  const home = tempDir();
  const keys = join(home, '.matricarmz-keys');
  mkdirSync(keys, { recursive: true });
  if (token !== undefined) writeFileSync(join(keys, 'karman-client-token'), token, 'utf8');
  if (url !== undefined) writeFileSync(join(keys, 'vault-url'), url, 'utf8');
  return home;
}

afterEach(() => {
  while (created.length) rmSync(created.pop()!, { recursive: true, force: true });
});

describe('токен комнаты «Кармана» на машине оператора', () => {
  it('переменная окружения сильнее всего: ею гоняют стенд и диагностику', () => {
    const store = createRoomTokenStore(tempDir(), fakeSafeStorage());
    const resolved = resolveRoomToken({
      envToken: 'env-token',
      bundleToken: 'bundle-token',
      machineToken: 'file-token',
      store,
    });
    expect(resolved.token).toBe('env-token');
    expect(resolved.source).toBe('env');
  });

  it('файл ключей машины перекрывает бандл поставки: машина важнее парка', () => {
    const store = createRoomTokenStore(tempDir(), fakeSafeStorage());
    const resolved = resolveRoomToken({
      bundleToken: 'bundle-token',
      machineToken: 'file-token',
      store,
    });
    expect(resolved.token).toBe('file-token');
    expect(resolved.source).toBe('machine-file');
  });

  it('прочитанный из файла токен ложится в зашифрованное хранилище машины', () => {
    // Файл с открытым токеном после первого запуска можно убрать: копия лежит
    // под DPAPI, и модуль продолжает работать.
    const dir = tempDir();
    const store = createRoomTokenStore(dir, fakeSafeStorage());
    const resolved = resolveRoomToken({ machineToken: 'file-token', store });
    expect(resolved.source).toBe('machine-file');
    const stored = readFileSync(join(dir, 'room-token.json'), 'utf8');
    expect(stored).not.toContain('file-token');
    expect(store.read()).toBe('file-token');
  });

  it('хранилище не переписывается на каждом опросе статуса', () => {
    // Конфиг читается на каждый вопрос и на каждый опрос статуса ⇒ запись в файл
    // без нужды (шифр + перезапись) — лишняя работа на каждый пульс.
    const dir = tempDir();
    const store = createRoomTokenStore(dir, fakeSafeStorage());
    resolveRoomToken({ machineToken: 'file-token', store });
    const first = readFileSync(join(dir, 'room-token.json'), 'utf8');
    resolveRoomToken({ machineToken: 'file-token', store });
    expect(readFileSync(join(dir, 'room-token.json'), 'utf8')).toBe(first);
  });

  it('без файла берётся хранилище машины, а не бандл', () => {
    const dir = tempDir();
    const store = createRoomTokenStore(dir, fakeSafeStorage());
    store.write('stored-token');
    const resolved = resolveRoomToken({ bundleToken: 'bundle-token', store });
    expect(resolved.token).toBe('stored-token');
    expect(resolved.source).toBe('machine-store');
  });

  it('бандл поставки — последний источник: он общий для парка', () => {
    const store = createRoomTokenStore(tempDir(), fakeSafeStorage());
    const resolved = resolveRoomToken({ bundleToken: 'bundle-token', store });
    expect(resolved.token).toBe('bundle-token');
    expect(resolved.source).toBe('bundle');
  });

  it('токена нет нигде — честное «нет», а не пустая строка из воздуха', () => {
    const store = createRoomTokenStore(tempDir(), fakeSafeStorage());
    const resolved = resolveRoomToken({ store });
    expect(resolved.token).toBe('');
    expect(resolved.source).toBe('none');
  });

  it('без шифрования токен на диск не кладётся (fail-closed)', () => {
    const dir = tempDir();
    const store = createRoomTokenStore(dir, {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.alloc(0),
      decryptString: () => '',
    });
    store.write('file-token');
    expect(store.read()).toBe('');
  });

  it('файл ключей машины читается как есть, пустой файл — пустой токен', () => {
    const home = machineHome('  file-token\n');
    expect(readMachineRoomToken(home)).toBe('file-token');
    const empty = machineHome('   ');
    expect(readMachineRoomToken(empty)).toBe('');
    const missing = tempDir();
    expect(readMachineRoomToken(missing)).toBe('');
  });

  it('адрес «Кармана» с машины — корень сервиса, а не адрес ручек секретов', () => {
    const home = machineHome(undefined, 'https://karman.example/api/secrets\n');
    expect(readMachineKarmanUrl(home)).toBe('https://karman.example');
    expect(karmanRootFromVaultUrl('https://karman.example/api/secrets')).toBe('https://karman.example');
    expect(karmanRootFromVaultUrl('https://karman.example/')).toBe('https://karman.example');
    expect(karmanRootFromVaultUrl('')).toBe('');
  });
});
