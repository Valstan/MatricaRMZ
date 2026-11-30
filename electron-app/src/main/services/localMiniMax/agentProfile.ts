// Профиль MiniMax Code на машине оператора: токен-стор и каталоги агента.
//
// Рантайм MiniMax Code читает запись токен-стора из `auth.json` по ключу, который
// выводится из АБСОЛЮТНОГО пути каталога авторизации: `com.minimax.mcode.oauth.prod.en`
// + base64url(sha256(<путь>/auth + "\0" + clientId)). Поэтому профиль привязан к своему
// каталогу на диске и переносить его «в другое место» нельзя.
//
// Требования рантайма к записи (проверено на живом прогоне v0.7.4): обязательны `generation`,
// `loginEpoch`, `tokenType: "Bearer"` и НЕПУСТОЙ `refreshToken` — с пустым значением CLI
// считает запись битой и отказывается работать вовсе. «Карман» refresh не отдаёт (мандат
// владельца 14.11), поэтому туда пишется честно помеченная заглушка: продлить вход ею нельзя —
// после истечения access клиент просто берёт следующий аккаунт.
//
// ВТОРЫЙ ФАЙЛ: кроме `auth.json` рантайм читает `auth-state.json` — состояние входа
// (schemaVersion, status, storeKind, clientId, scopes, audience, buildEnv, region,
// generation). Без него рантайм считает вход анонимным и отвечает «Sign in to MiniMax».
// Токены в state-файл класть нельзя: рантайм это проверяет и отказывается читать такой файл.
//
// ТОКЕН НА ДИСКЕ — ПОД safeStorage (промт КАРМАНА #405, находка аудита F-E02).
//
// Своя сессия приложения лежит под safeStorage/DPAPI (`authService.ts`), а токен-стор профиля
// агента писал `accessToken` обычным текстом: `%APPDATA%\MatricaRMZ\local-minimax\profile\
// data\auth\prod\en\mcode-public\auth.json` читался любым, кто получил доступ к машине
// оператора, и давал чужой аккаунт MiniMax с расходом от его имени. Теперь в файле лежит
// обёртка `{enc,data}` — тот же вид и тот же приём DPAPI, что у сессии приложения, у
// хранилища ключа e2e и у токена комнаты (`roomToken.ts`), а не второе хранилище рядом.
//
// Шифрования нет (машина без OS-хранилища) ⇒ токен на диск не кладётся вовсе (fail-closed,
// как в `authService.ts`): вход живёт в памяти процесса, а не лежит открытым.
//
// ⚠️ РАНТАЙМ ТРЕБУЕТ ОТКРЫТОЕ ЗНАЧЕНИЕ. MiniMax Code 0.7.4 читает `auth.json` сам и
// проверяет запись: `accessToken` должен быть НЕПУСТОЙ СТРОКОЙ, иначе рантайм отвечает
// «stored OAuth credential record is invalid» (валидатор `CREDENTIAL_RECORD_CORRUPT`).
// Зашифрованную обёртку он не примет. Поэтому на время прогона клиент кладёт в файл
// открытое значение (`materializeRuntimeCredential`), а после прогона убирает его обратно
// под safeStorage (`release`). В покое токена на диске нет — в файле лежит обёртка.

import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { SafeStorageLike } from './roomToken.js';

const TOKEN_KEY_PREFIX = 'com.minimax.mcode.oauth.prod.en';
const TOKEN_CLIENT_ID = 'mcode-public';
/** Заглушка refresh: рантайм требует поле непустым, настоящего refresh у нас нет. */
export const REFRESH_PLACEHOLDER = 'mmoat_placeholder_refresh_not_provided';
/** Запасной срок жизни access, если «Карман» не прислал `expires_at_ms`. */
const DEFAULT_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

/** Контракт рантайма MiniMax Code (проверен на живой версии 0.7.4). */
const CREDENTIAL_SCHEMA_VERSION = 1;
const STATE_SCHEMA_VERSION = 2;
const STATE_STORE_KIND = 'file';
const TOKEN_TYPE = 'Bearer';
const TOKEN_SCOPES = ['agent.default'];
const TOKEN_AUDIENCE = 'agent-backend';
const TOKEN_BUILD_ENV = 'prod';
/**
 * Регион аккаунта: 'cn' или 'en'. Рантайм берёт его из `MCODE_REGION` и ищет вход
 * в `<dataDir>/auth/<buildEnv>/<region>/<clientId>/` — если регионы разойдутся, рантайм
 * вход не увидит и ответит «Sign in to MiniMax» (живой прогон 28.11.2026: у нас стояло
 * 'prod' — рантайм взял свой 'cn', а мы писали в 'en').
 */
export const TOKEN_REGION = 'en';

/**
 * Права «только владелец» на файл записи.
 *
 * На POSIX это 0600 (владелец читает и пишет). На Windows биты режима не действуют —
 * там права задаёт ACL каталога данных приложения, который и так принадлежит
 * пользователю; но `mode` в вызове записи всё равно оставляем, чтобы на POSIX
 * файл не уехал в общий доступ по umask-маске.
 */
const OWNER_ONLY_FILE_MODE = 0o600;

export type AgentProfile = {
  /** Каталог профиля (корень). */
  root: string;
  /** MCODE_CONFIG_DIR: настройки CLI. */
  configDir: string;
  /** MINIMAX_DATA_DIR/MAVIS_DATA_DIR: данные, сессии, логи. */
  dataDir: string;
  /** Каталог авторизации — из него выводится ключ токен-стора. */
  authHome: string;
  /** Файл токен-стора: учётные данные записи. */
  storePath: string;
  /** Файл состояния входа: рантайм читает его ОТДЕЛЬНО от учётных данных. */
  statePath: string;
  /** Файл мёртвых аккаунтов: их «Карман» больше не отдаёт. */
  deadAccountsPath: string;
};

export type StoredCredential = {
  accessToken: string;
  expiresAtMs: number;
  accountId?: number;
};

/**
 * Обёртка секрета под safeStorage — тот же вид, что у сессии приложения
 * (`authService.ts`), у хранилища ключа e2e и у токена комнаты (`roomToken.ts`).
 * `data` — шифротекст в hex.
 */
export type SecretWrapper = {
  enc: true;
  data: string;
};

/**
 * Что в профиле по токен-стору.
 *
 * `unreadable` — запись есть, но токен в ней не расшифровывается (ключ машины
 * другой или файл повреждён). Это НЕ «входа нет»: молчать здесь нельзя, профиль
 * обязан остаться рабочим с понятной ошибкой, а не «забыться».
 */
export type CredentialState =
  | { status: 'empty' }
  | { status: 'ready'; credential: StoredCredential }
  | { status: 'unreadable'; reason: string };

/** Ключ записи токен-стора: путь авторизации + clientId → sha256 → base64url без паддинга. */
export function tokenStoreKey(authHome: string): string {
  const digest = createHash('sha256').update(`${authHome}\0${TOKEN_CLIENT_ID}`, 'utf8').digest();
  const suffix = digest.toString('base64url');
  return `${TOKEN_KEY_PREFIX}\0${suffix}`;
}

export function profileDirs(profileRoot: string): AgentProfile {
  const configDir = join(profileRoot, 'config');
  const dataDir = join(profileRoot, 'data');
  const authHome = join(dataDir, 'auth');
  const namespaceHome = join(authHome, TOKEN_BUILD_ENV, TOKEN_REGION, TOKEN_CLIENT_ID);
  return {
    root: profileRoot,
    configDir,
    dataDir,
    authHome,
    storePath: join(namespaceHome, 'auth.json'),
    statePath: join(namespaceHome, 'auth-state.json'),
    deadAccountsPath: join(dataDir, 'dead-accounts.json'),
  };
}

/**
 * Сколько мёртвых аккаунтов помним.
 *
 * «Карман» отдаёт «любой свободный»: без списка исключений он выдаст тот же id
 * снова, и мы опять получим «insufficient balance» (живой факт 16.11 у «Сарафана»:
 * 69 → 70 → 71 подряд, у каждого баланс ноль).
 */
const DEAD_ACCOUNTS_LIMIT = 50;

/** Аккаунты, на которых кончились очки: их «Карман» больше не отдаёт. */
export function readDeadAccountIds(profile: AgentProfile): number[] {
  try {
    const parsed = JSON.parse(readFileSync(profile.deadAccountsPath, 'utf8')) as { ids?: unknown };
    const ids: unknown[] = Array.isArray(parsed?.ids) ? parsed.ids : [];
    return ids.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0);
  } catch {
    return [];
  }
}

/**
 * Запомнить аккаунт без очков — чтобы не просить его снова.
 *
 * Список лежит В ПРОФИЛЕ, а не в памяти процесса: клиент перезапускается на
 * каждой смене вкладки оператора, и мёртвый аккаунт не должен снова попасть
 * в выдачу после перезапуска.
 */
export function rememberDeadAccount(profile: AgentProfile, accountId: number): number[] {
  const ids = readDeadAccountIds(profile);
  if (!Number.isInteger(accountId) || accountId <= 0) return ids;
  const next = [...ids.filter((id) => id !== accountId), accountId].slice(-DEAD_ACCOUNTS_LIMIT);
  try {
    mkdirSync(profile.dataDir, { recursive: true });
    writeJsonAtomic(profile.deadAccountsPath, { ids: next });
  } catch {
    // Не записали — переживёт только до перезапуска; работать не мешает.
  }
  return next;
}

function readStore(storePath: string): Record<string, any> {
  try {
    const parsed = JSON.parse(readFileSync(storePath, 'utf8'));
    const records = parsed?.records;
    return records && typeof records === 'object' ? records : {};
  } catch {
    return {};
  }
}

/** Обёртка ли это секрета (а не открытое значение)? */
function isSecretWrapper(value: unknown): value is SecretWrapper {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as SecretWrapper).enc === true &&
    typeof (value as SecretWrapper).data === 'string'
  );
}

/** Зашифровать значение под safeStorage. null — зашифровать нечем. */
function wrapSecret(storage: SafeStorageLike | null, plain: string): SecretWrapper | null {
  if (!storage || !storage.isEncryptionAvailable()) return null;
  try {
    return { enc: true, data: storage.encryptString(plain).toString('hex') };
  } catch {
    return null;
  }
}

/** Расшифровать значение. null — расшифровать не удалось. */
function unwrapSecret(storage: SafeStorageLike | null, wrapped: SecretWrapper): string | null {
  if (!storage || !storage.isEncryptionAvailable()) return null;
  try {
    return storage.decryptString(Buffer.from(wrapped.data, 'hex'));
  } catch {
    return null;
  }
}

/**
 * Вход в памяти процесса — запасной путь для машин без OS-хранилища.
 *
 * Как `memorySession` в `authService.ts`: секрет открытым на диск не кладём
 * никогда, поэтому без DPAPI профиль живёт только до перезапуска клиента.
 * Ключ — путь токен-стора: профилей на машине может быть несколько.
 */
const memoryCredentials = new Map<string, StoredCredential>();

/**
 * Профили с открытым «видом рантайма» (см. `materializeRuntimeCredential`).
 *
 * Пока вид открыт, лежащее в файле значение — не легаси-запись, а текущий вид для
 * рантайма: переписывать его в обёртку посреди прогона нельзя — рантайм перестанет
 * видеть вход («stored OAuth credential record is invalid»).
 */
const openRuntimeViews = new Set<string>();

/** Учётные данные из записи токен-стора. */
function credentialFromRecord(record: Record<string, any>, accessToken: string): StoredCredential {
  const raw = record.accountId;
  const accountId = typeof raw === 'number' ? raw : typeof raw === 'string' && raw ? Number(raw) : undefined;
  // `exactOptionalPropertyTypes`: необязательное поле либо есть, либо его нет вовсе —
  // «undefined» в объект не кладём.
  const base = {
    accessToken,
    expiresAtMs: typeof record.expiresAtMs === 'number' ? record.expiresAtMs : 0,
  };
  return typeof accountId === 'number' && Number.isFinite(accountId) ? { ...base, accountId } : base;
}

/**
 * Что в профиле уже есть: запись токен-стора по ключу этого пути.
 *
 * Старая запись (токен лежал открытым) читается как есть, но при первом же чтении
 * токен переписывается в защищённый вид. Запись, которую расшифровать не удалось, —
 * честная ошибка с причиной, а не «входа нет».
 */
export function readCredentialState(profile: AgentProfile, storage: SafeStorageLike | null): CredentialState {
  const records = readStore(profile.storePath);
  const record = records[tokenStoreKey(resolve(profile.authHome))];
  const raw = record?.accessToken;

  if (typeof raw === 'string' && raw) {
    // Легаси: токен лежал открытым. Значение приложению доступно, но в файл он
    // больше не ложится — переписываем обёрткой (если шифрование есть).
    const credential = credentialFromRecord(record, raw);
    if (!openRuntimeViews.has(profile.storePath)) protectPlaintextRecord(profile, storage);
    return { status: 'ready', credential };
  }

  if (isSecretWrapper(raw)) {
    if (!storage || !storage.isEncryptionAvailable()) {
      return {
        status: 'unreadable',
        reason:
          'запись входа в профиле агента не расшифровывается: на этой машине недоступно шифрование (safeStorage), а запись лежит под ключом',
      };
    }
    const plain = unwrapSecret(storage, raw);
    if (plain === null) {
      return {
        status: 'unreadable',
        reason:
          'запись входа в профиле агента не расшифровывается: ключ этой машины другой или файл повреждён',
      };
    }
    if (!plain) {
      const memory = memoryCredentials.get(profile.storePath);
      return memory ? { status: 'ready', credential: memory } : { status: 'empty' };
    }
    return { status: 'ready', credential: credentialFromRecord(record, plain) };
  }

  const memory = memoryCredentials.get(profile.storePath);
  return memory ? { status: 'ready', credential: memory } : { status: 'empty' };
}

/** Учётные данные профиля либо null (входа нет или запись нечитаема). */
export function readCredential(profile: AgentProfile, storage: SafeStorageLike | null): StoredCredential | null {
  const state = readCredentialState(profile, storage);
  return state.status === 'ready' ? state.credential : null;
}

/**
 * Записать файл целиком: обрыв на середине = битый вход.
 *
 * Временный файл — только владельцу (0600) и с уникальным именем: иначе он лежит
 * рядом общим доступом, а при ошибке записи остаётся с секретом внутри. При ошибке
 * временный файл убираем — «запись упала» не должна оставлять после себя мусор.
 */
function writeJsonAtomic(path: string, payload: unknown): void {
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      mode: OWNER_ONLY_FILE_MODE,
      flag: 'wx',
    });
    // На POSIX без chmod файл ушёл бы с маской umask (0644) — «в общем доступе».
    // На Windows биты режима не действуют: там права задаёт ACL каталога данных.
    if (process.platform !== 'win32') chmodSync(tmp, OWNER_ONLY_FILE_MODE);
    renameSync(tmp, path);
  } catch (e) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Убирать нечего (файла нет) — тикать тут не о чем.
    }
    throw e;
  }
}

/** Каталоги профиля: без них запись упала бы «не найден путь». */
function ensureProfileDirs(profile: AgentProfile): void {
  mkdirSync(join(profile.authHome, TOKEN_BUILD_ENV, TOKEN_REGION, TOKEN_CLIENT_ID), { recursive: true });
  mkdirSync(profile.configDir, { recursive: true });
  mkdirSync(profile.dataDir, { recursive: true });
}

/**
 * Перевести открытое значение токена в записи в защищённое.
 *
 * Шифрования нет — переписать нечем, и тогда значение из файла убирается вовсе
 * (fail-closed): открытый секрет на диске не остаётся ни при каких условиях, а
 * вход продолжает жить в памяти процесса.
 */
function protectPlaintextRecord(profile: AgentProfile, storage: SafeStorageLike | null): void {
  const key = tokenStoreKey(resolve(profile.authHome));
  const records = readStore(profile.storePath);
  const record = records[key];
  if (!record || typeof record !== 'object') return;
  const raw = (record as Record<string, unknown>).accessToken;
  if (typeof raw !== 'string' || !raw) return; // уже обёртка — нечего трогать
  const wrapped = wrapSecret(storage, raw);
  const next: Record<string, unknown> = { ...(record as Record<string, unknown>) };
  if (wrapped) next.accessToken = wrapped;
  else delete next.accessToken;
  try {
    writeJsonAtomic(profile.storePath, { schemaVersion: CREDENTIAL_SCHEMA_VERSION, records: { [key]: next } });
  } catch {
    // Не переписали — значение остаётся как было; работать не мешает.
    return;
  }
  if (!wrapped) {
    // Шифрования нет: вход живёт в памяти процесса (как `memorySession` в authService).
    memoryCredentials.set(profile.storePath, credentialFromRecord(record, raw));
  }
}

/**
 * Записать вход аккаунта в токен-стор. `generation` наследуется из прежней записи
 * (счётчик входа), `loginEpoch` — свежая метка: новый токен = новый вход.
 *
 * Пишем ДВА файла: учётные данные (`auth.json`) и состояние входа (`auth-state.json`).
 * Рантайм читает их раздельно, и без state-файла он считает вход анонимным и
 * отвечает «Sign in to MiniMax» (живой прогон 28.11.2026, MiniMax Code 0.7.4).
 *
 * Токен в `auth.json` лежит под safeStorage (обёртка `{enc,data}`). Шифрования нет ⇒
 * токен на диск не кладём вовсе: вход живёт в памяти процесса (fail-closed).
 */
export function writeCredential(
  profile: AgentProfile,
  credential: StoredCredential,
  storage: SafeStorageLike | null,
): void {
  const key = tokenStoreKey(resolve(profile.authHome));
  const records = readStore(profile.storePath);
  const previous = records[key] ?? {};
  const generation = typeof previous.generation === 'number' ? previous.generation : 1;
  const expiresAtMs = credential.expiresAtMs || Date.now() + DEFAULT_TOKEN_TTL_MS;
  const wrapped = wrapSecret(storage, credential.accessToken);
  const record: Record<string, unknown> = {
    schemaVersion: CREDENTIAL_SCHEMA_VERSION,
    // Токен — только обёрткой. Открытое значение на диске не остаётся никогда.
    ...(wrapped ? { accessToken: wrapped } : {}),
    refreshToken: REFRESH_PLACEHOLDER,
    // Рантайм требует эти поля и отвергает запись без них как битую.
    tokenType: TOKEN_TYPE,
    clientId: TOKEN_CLIENT_ID,
    scopes: TOKEN_SCOPES,
    audience: TOKEN_AUDIENCE,
    expiresAtMs,
    generation,
    loginEpoch: randomUUID(),
    // accountId рантайм ждёт строкой: числовой id он считает битой записью.
    accountId: credential.accountId === undefined ? undefined : String(credential.accountId),
  };
  ensureProfileDirs(profile);
  writeJsonAtomic(profile.storePath, { schemaVersion: CREDENTIAL_SCHEMA_VERSION, records: { [key]: record } });
  if (wrapped) {
    // Файл — канон: память процесса больше не нужна.
    memoryCredentials.delete(profile.storePath);
  } else {
    // Шифрования нет: вход живёт только в памяти процесса.
    memoryCredentials.set(profile.storePath, { ...credential, expiresAtMs });
  }
  writeJsonAtomic(profile.statePath, {
    schemaVersion: STATE_SCHEMA_VERSION,
    status: 'authenticated',
    storeKind: STATE_STORE_KIND,
    clientId: TOKEN_CLIENT_ID,
    scopes: TOKEN_SCOPES,
    audience: TOKEN_AUDIENCE,
    buildEnv: TOKEN_BUILD_ENV,
    region: TOKEN_REGION,
    generation,
    expiresAtMs,
  });
}

/**
 * Открытый «вид рантайма» токен-стора.
 *
 * Рантайм MiniMax Code читает `auth.json` сам и требует `accessToken` непустой
 * строкой, поэтому на время прогона клиент кладёт открытое значение, а после
 * прогона убирает его обратно под safeStorage.
 */
export type RuntimeCredentialView = {
  /** Вернуть токен-стор в защищённый вид. Звать можно несколько раз. */
  release: () => void;
};

/**
 * Положить открытое значение токена в токен-стор — на время прогона рантайма.
 *
 * Всё остальное в записи сохраняется: поколение и эпоха входа те же, что были
 * до прогона, иначе рантайм решит, что вход сменился.
 */
export function materializeRuntimeCredential(
  profile: AgentProfile,
  credential: StoredCredential,
  storage: SafeStorageLike | null,
): RuntimeCredentialView {
  const key = tokenStoreKey(resolve(profile.authHome));
  const records = readStore(profile.storePath);
  const previous = (records[key] ?? {}) as Record<string, unknown>;
  const record: Record<string, unknown> = {
    ...previous,
    schemaVersion: CREDENTIAL_SCHEMA_VERSION,
    accessToken: credential.accessToken,
    refreshToken: typeof previous.refreshToken === 'string' ? previous.refreshToken : REFRESH_PLACEHOLDER,
    tokenType: TOKEN_TYPE,
    clientId: TOKEN_CLIENT_ID,
    scopes: TOKEN_SCOPES,
    audience: TOKEN_AUDIENCE,
    expiresAtMs: typeof previous.expiresAtMs === 'number' ? previous.expiresAtMs : credential.expiresAtMs,
    generation: typeof previous.generation === 'number' ? previous.generation : 1,
    loginEpoch: typeof previous.loginEpoch === 'string' ? previous.loginEpoch : randomUUID(),
    accountId: credential.accountId === undefined ? undefined : String(credential.accountId),
  };
  ensureProfileDirs(profile);
  openRuntimeViews.add(profile.storePath);
  try {
    writeJsonAtomic(profile.storePath, { schemaVersion: CREDENTIAL_SCHEMA_VERSION, records: { [key]: record } });
  } catch (e) {
    openRuntimeViews.delete(profile.storePath);
    throw e;
  }

  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      openRuntimeViews.delete(profile.storePath);
      // Рантайм мог обновить токен сам (свой refresh) — тогда в файле лежит его
      // новое открытое значение: его и закрываем обёрткой.
      protectPlaintextRecord(profile, storage);
    },
  };
}

/** Снести запись входа: профиль следующего аккаунта не должен унаследовать чужой. */
export function clearCredential(profile: AgentProfile): void {
  memoryCredentials.delete(profile.storePath);
  openRuntimeViews.delete(profile.storePath);
  if (existsSync(profile.storePath)) {
    writeJsonAtomic(profile.storePath, { schemaVersion: CREDENTIAL_SCHEMA_VERSION, records: {} });
  }
  // Состояние — тоже: запись пуста, а состояние «вход живой» сбило бы рантайм с толку.
  writeJsonAtomic(profile.statePath, {
    schemaVersion: STATE_SCHEMA_VERSION,
    status: 'anonymous',
    storeKind: STATE_STORE_KIND,
    clientId: TOKEN_CLIENT_ID,
    scopes: TOKEN_SCOPES,
    audience: TOKEN_AUDIENCE,
    buildEnv: TOKEN_BUILD_ENV,
    region: TOKEN_REGION,
    generation: 0,
  });
}
