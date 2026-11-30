import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  REFRESH_PLACEHOLDER,
  clearCredential,
  materializeRuntimeCredential,
  profileDirs,
  readCredential,
  readCredentialState,
  readDeadAccountIds,
  rememberDeadAccount,
  tokenStoreKey,
  writeCredential,
} from './agentProfile.js';
import type { SafeStorageLike } from './roomToken.js';

// Профиль агента — это вход в аккаунт MiniMax на машине оператора. Рантайм MiniMax
// Code ищет запись по ключу, выведенному из абсолютного пути каталога авторизации,
// и отвергает запись без непустого refreshToken. Обе договорённости тут и закреплены.
//
// ТОКЕН НА ДИСКЕ (промт КАРМАНА #405, находка аудита F-E02): access-токен аккаунта
// лежит под safeStorage/DPAPI обёрткой `{enc,data}` — как сессия приложения и токен
// комнаты. В файле хранилища открытого значения быть не должно.

const created: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mrz-lmm-'));
  created.push(dir);
  return dir;
}

/**
 * Заглушка `safeStorage`: шифрование «настоящее», но без участия ОС.
 *
 * XOR с ключом — обратимая операция, но в отличие от простого кодирования значение
 * в файле не лежит ни в каком читаемом виде: расшифровать его без ключа нельзя.
 */
function fakeSafeStorage(): SafeStorageLike {
  const key = 0x5a;
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from([...Buffer.from(plain, 'utf8')].map((b) => b ^ key)),
    decryptString: (data: Buffer) => Buffer.from([...data].map((b) => b ^ key)).toString('utf8'),
  };
}

/** `safeStorage` без OS-хранилища: шифровать нечем. */
function noSafeStorage(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  };
}

/** Запись токен-стора по ключу этого пути — как её видит рантайм. */
function storeRecord(profile: { storePath: string; authHome: string }): any {
  const stored = JSON.parse(readFileSync(profile.storePath, 'utf8'));
  return stored.records[tokenStoreKey(resolve(profile.authHome))];
}

/**
 * Правила валидатора записи рантайма MiniMax Code 0.7.4.
 *
 * Рантайм читает `auth.json` сам и, если хоть одно поле не такое, отвечает
 * «stored OAuth credential record is invalid» (`CREDENTIAL_RECORD_CORRUPT`).
 * Правила сняты с валидатора рантайма — чтобы зашифрованный токен-стор не сломал
 * бы вход тихо.
 */
function runtimeAcceptsRecord(record: any): boolean {
  if (typeof record !== 'object' || record === null) return false;
  if (typeof record.schemaVersion !== 'number' || !Number.isInteger(record.schemaVersion)) return false;
  if (record.schemaVersion < 1 || record.schemaVersion > 1) return false;
  if (typeof record.accessToken !== 'string' || record.accessToken.length === 0) return false;
  if (typeof record.refreshToken !== 'string' || record.refreshToken.length === 0) return false;
  if (record.tokenType !== 'Bearer') return false;
  if (record.clientId !== 'mcode-public') return false;
  if (!Array.isArray(record.scopes) || !record.scopes.every((s: unknown) => typeof s === 'string')) return false;
  if (record.audience !== 'agent-backend') return false;
  if (typeof record.expiresAtMs !== 'number' || !Number.isFinite(record.expiresAtMs)) return false;
  if (!Number.isSafeInteger(record.generation) || record.generation < 0) return false;
  if (record.subject !== undefined && typeof record.subject !== 'string') return false;
  if (record.accountId !== undefined && typeof record.accountId !== 'string') return false;
  if (record.loginEpoch !== undefined && typeof record.loginEpoch !== 'string') return false;
  return true;
}

afterEach(() => {
  while (created.length) rmSync(created.pop()!, { recursive: true, force: true });
});

describe('профиль MiniMax Code', () => {
  it('ключ записи зависит от пути каталога авторизации', () => {
    const a = tokenStoreKey(join('C:\\', 'profile-a', 'data', 'auth'));
    const b = tokenStoreKey(join('C:\\', 'profile-b', 'data', 'auth'));
    expect(a).not.toBe(b);
    expect(a.startsWith('com.minimax.mcode.oauth.prod.en\0')).toBe(true);
    expect(a).toBe(tokenStoreKey(join('C:\\', 'profile-a', 'data', 'auth')));
  });

  it('запись входа читается обратно и лежит по ключу своего пути', () => {
    const profile = profileDirs(join(tempDir(), 'profile'));
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123, accountId: 67 }, fakeSafeStorage());

    const stored = JSON.parse(readFileSync(profile.storePath, 'utf8'));
    const key = tokenStoreKey(resolve(profile.authHome));
    expect(stored.schemaVersion).toBe(1);
    expect(Object.keys(stored.records)).toEqual([key]);

    const credential = readCredential(profile, fakeSafeStorage());
    expect(credential?.accessToken).toBe('access-1');
    expect(credential?.expiresAtMs).toBe(123);
    expect(credential?.accountId).toBe(67);
  });

  it('refreshToken непустой: рантайм иначе считает запись битой', () => {
    const profile = profileDirs(join(tempDir(), 'profile'));
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 1 }, fakeSafeStorage());
    const record = storeRecord(profile);
    expect(record.refreshToken).toBe(REFRESH_PLACEHOLDER);
    expect(record.refreshToken.length).toBeGreaterThan(0);
    expect(typeof record.generation).toBe('number');
    expect(record.loginEpoch).toBeTruthy();
    expect(record.clientId).toBe('mcode-public');
  });

  it('мёртвый аккаунт помнится и переживает перезапуск', () => {
    // Аккаунт без очков «Карман» отдаст снова (он отдаёт «любой свободный»), а
    // клиент перезапускается на каждой смене вкладки оператора. Список мёртвых
    // лежит в профиле — иначе после рестарта мы снова берём тот же пустой.
    const root = join(tempDir(), 'profile');
    const profile = profileDirs(root);
    expect(readDeadAccountIds(profile)).toEqual([]);

    rememberDeadAccount(profile, 67);
    rememberDeadAccount(profile, 68);

    // Новый экземпляр профиля — тот же файл на диске.
    expect(readDeadAccountIds(profileDirs(root))).toEqual([67, 68]);
  });

  it('запись входа содержит всё, что рантайм требует (живой контракт MiniMax Code 0.7.4)', () => {
    // Без tokenType/строкового accountId рантайм считает запись битой и не пускает агента.
    const profile = profileDirs(join(tempDir(), 'profile'));
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123, accountId: 67 }, fakeSafeStorage());
    const record = storeRecord(profile);
    expect(record.tokenType).toBe('Bearer');
    expect(record.clientId).toBe('mcode-public');
    expect(record.scopes).toEqual(['agent.default']);
    expect(record.audience).toBe('agent-backend');
    expect(typeof record.expiresAtMs).toBe('number');
    expect(Number.isSafeInteger(record.generation)).toBe(true);
    expect(typeof record.accountId).toBe('string');
    // Обратное чтение даёт число, как было.
    expect(readCredential(profile, fakeSafeStorage())?.accountId).toBe(67);
  });

  it('состояние входа лежит отдельным файлом — без него рантайм считает вход анонимным', () => {
    const profile = profileDirs(join(tempDir(), 'profile'));
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123 }, fakeSafeStorage());
    const state = JSON.parse(readFileSync(profile.statePath, 'utf8'));
    expect(state.status).toBe('authenticated');
    expect(state.storeKind).toBe('file');
    expect(state.clientId).toBe('mcode-public');
    expect(state.audience).toBe('agent-backend');
    expect(state.buildEnv).toBe('prod');
    expect(state.region).toBe('en');
    expect(Number.isSafeInteger(state.generation)).toBe(true);
    // Токенов в состоянии быть не может: рантайм это проверяет и отказывается читать файл.
    expect(JSON.stringify(state)).not.toMatch(/access[_-]?token|refresh[_-]?token/i);
  });

  it('смена аккаунта сносит и учётные данные, и состояние входа', () => {
    const profile = profileDirs(join(tempDir(), 'profile'));
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 1 }, fakeSafeStorage());
    clearCredential(profile);
    expect(readCredential(profile, fakeSafeStorage())).toBeNull();
    const state = JSON.parse(readFileSync(profile.statePath, 'utf8'));
    expect(state.status).toBe('anonymous');
  });

  it('перезапись входа наследует поколение и меняет эпоху входа', () => {
    const profile = profileDirs(join(tempDir(), 'profile'));
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 1 }, fakeSafeStorage());
    const first = storeRecord(profile);
    const firstEpoch = first.loginEpoch;

    writeCredential(profile, { accessToken: 'access-2', expiresAtMs: 2 }, fakeSafeStorage());
    const second = storeRecord(profile);

    expect(second.generation).toBe(first.generation);
    expect(second.loginEpoch).not.toBe(firstEpoch);
    // Токен в записи — обёртка: второе значение лежит под шифрованием, а не открытым.
    expect(second.accessToken).not.toBe('access-2');
    expect(readCredential(profile, fakeSafeStorage())?.accessToken).toBe('access-2');
  });

  it('пустой профиль — входа нет, это не ошибка', () => {
    const profile = profileDirs(join(tempDir(), 'profile'));
    expect(readCredential(profile, fakeSafeStorage())).toBeNull();
    expect(readCredentialState(profile, fakeSafeStorage()).status).toBe('empty');
  });

  // ── Токен на диске (промт КАРМАНА #405, F-E02) ────────────────────────────────

  it('в файле хранилища значения токена нет — только защищённая обёртка', () => {
    // Дыра аудита F-E02: access-токен аккаунта MiniMax лежал в `auth.json` открытым
    // текстом, и любой, кто получил доступ к машине оператора, читал чужой аккаунт.
    const profile = profileDirs(join(tempDir(), 'profile'));
    const token = 'eyJhbGciOiJIUzI1NiJ9.SECRET-ACCESS-TOKEN.sig';
    writeCredential(profile, { accessToken: token, expiresAtMs: 123 }, fakeSafeStorage());

    // Читаем файл С ДИСКА — так, как его прочёл бы тот, кто добрался до машины.
    const onDisk = readFileSync(profile.storePath, 'utf8');
    expect(onDisk).not.toContain(token);
    expect(onDisk).not.toContain('SECRET-ACCESS-TOKEN');

    const record = storeRecord(profile);
    expect(record.accessToken.enc).toBe(true);
    expect(typeof record.accessToken.data).toBe('string');
    // И даже распаковав обёртку, значения токена там нет — оно зашифровано, а не закодировано.
    expect(Buffer.from(record.accessToken.data, 'hex').toString('utf8')).not.toContain('SECRET');
  });

  it('после чтения файла учётные данные возвращаются как надо', () => {
    const profile = profileDirs(join(tempDir(), 'profile'));
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123, accountId: 67 }, fakeSafeStorage());

    const credential = readCredential(profile, fakeSafeStorage());
    expect(credential?.accessToken).toBe('access-1');
    expect(credential?.expiresAtMs).toBe(123);
    expect(credential?.accountId).toBe(67);
  });

  it('старый профиль с открытым токеном читается и переписывается в защищённый вид', () => {
    // Профиль, записанный ДО починки: токен лежит открытым текстом.
    const profile = profileDirs(join(tempDir(), 'profile'));
    const key = tokenStoreKey(resolve(profile.authHome));
    mkdirSync(join(profile.authHome, 'prod', 'en', 'mcode-public'), { recursive: true });
    writeFileSync(
      profile.storePath,
      JSON.stringify({
        schemaVersion: 1,
        records: {
          [key]: {
            schemaVersion: 1,
            accessToken: 'legacy-plain-token',
            refreshToken: REFRESH_PLACEHOLDER,
            tokenType: 'Bearer',
            clientId: 'mcode-public',
            scopes: ['agent.default'],
            audience: 'agent-backend',
            expiresAtMs: 123,
            generation: 1,
            loginEpoch: 'epoch-1',
            accountId: '67',
          },
        },
      }),
      'utf8',
    );

    // Значение приложению доступно — профиль рабочий.
    const credential = readCredential(profile, fakeSafeStorage());
    expect(credential?.accessToken).toBe('legacy-plain-token');
    expect(credential?.accountId).toBe(67);

    // И при чтении токен переписывается уже в защищённом виде.
    const onDisk = readFileSync(profile.storePath, 'utf8');
    expect(onDisk).not.toContain('legacy-plain-token');
    expect(storeRecord(profile).accessToken.enc).toBe(true);
    expect(readCredential(profile, fakeSafeStorage())?.accessToken).toBe('legacy-plain-token');
  });

  it('запись, которую не расшифровать, — понятная ошибка, а не молчание', () => {
    // Ключ машины другой (или файл побит) — молчать здесь нельзя: профиль обязан
    // остаться рабочим с понятной ошибкой, а не «забыться».
    const profile = profileDirs(join(tempDir(), 'profile'));
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123 }, fakeSafeStorage());

    const state = readCredentialState(profile, noSafeStorage());
    expect(state.status).toBe('unreadable');
    if (state.status === 'unreadable') {
      expect(state.reason).toMatch(/не расшифровывается/);
      expect(state.reason.length).toBeGreaterThan(10);
    }
  });

  it('без шифрования токен на диск не кладётся (fail-closed)', () => {
    // Машина без OS-хранилища: открытый секрет на диске хуже, чем его отсутствие.
    const profile = profileDirs(join(tempDir(), 'profile'));
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123 }, noSafeStorage());

    const onDisk = readFileSync(profile.storePath, 'utf8');
    expect(onDisk).not.toContain('access-1');
    expect(storeRecord(profile).accessToken).toBeUndefined();
    // Вход при этом живой — в памяти процесса, как `memorySession` в authService.
    expect(readCredential(profile, noSafeStorage())?.accessToken).toBe('access-1');
  });

  it('временный файл записи доступен только владельцу', () => {
    // На Windows биты режима не действуют (там ACL), но на POSIX файл не должен
    // уезжать в общий доступ по маске umask.
    const profile = profileDirs(join(tempDir(), 'profile'));
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123 }, fakeSafeStorage());
    if (process.platform !== 'win32') {
      expect(statSync(profile.storePath).mode & 0o777).toBe(0o600);
    }
  });

  it('при ошибке записи временный файл удаляется, а не остаётся лежать рядом', () => {
    // Раньше временный файл писался рядом с рабочим без прав и оставался после
    // ошибки записи — с токеном внутри.
    const profile = profileDirs(join(tempDir(), 'profile'));
    mkdirSync(join(profile.authHome, 'prod', 'en', 'mcode-public'), { recursive: true });
    // Цель записи — каталог: переименование не пройдёт, запись упадёт.
    mkdirSync(profile.storePath, { recursive: true });

    expect(() => writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123 }, fakeSafeStorage())).toThrow();

    const nsDir = join(profile.authHome, 'prod', 'en', 'mcode-public');
    const leftovers = readdirSync(nsDir).filter((name) => name.includes('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('вид рантайма: на время прогона значение открытое, после — снова обёртка', () => {
    // Рантайм MiniMax Code читает `auth.json` сам и требует `accessToken` непустой
    // строкой: шифрованную обёртку он считает битой записью. Поэтому на время
    // прогона значение кладётся открытым, а потом закрывается обратно.
    const profile = profileDirs(join(tempDir(), 'profile'));
    const storage = fakeSafeStorage();
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123, accountId: 67 }, storage);

    const view = materializeRuntimeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123, accountId: 67 }, storage);
    const during = storeRecord(profile);
    expect(during.accessToken).toBe('access-1');
    // Запись в покое такая, что рантайм её принимает.
    expect(runtimeAcceptsRecord(during)).toBe(true);

    view.release();
    const after = storeRecord(profile);
    expect(after.accessToken.enc).toBe(true);
    expect(readFileSync(profile.storePath, 'utf8')).not.toContain('access-1');
    // Вход после прогона на месте — и поколение с эпохой те же.
    expect(after.generation).toBe(during.generation);
    expect(after.loginEpoch).toBe(during.loginEpoch);
    expect(readCredential(profile, storage)?.accessToken).toBe('access-1');
  });

  it('вид рантайма освобождается повторным вызовом и не ломает запись', () => {
    const profile = profileDirs(join(tempDir(), 'profile'));
    const storage = fakeSafeStorage();
    writeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123 }, storage);
    const view = materializeRuntimeCredential(profile, { accessToken: 'access-1', expiresAtMs: 123 }, storage);
    view.release();
    view.release();
    expect(readCredential(profile, storage)?.accessToken).toBe('access-1');
    expect(readFileSync(profile.storePath, 'utf8')).not.toContain('access-1');
  });
});
