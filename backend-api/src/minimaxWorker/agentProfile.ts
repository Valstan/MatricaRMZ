// Профиль аккаунта MiniMax Code: токен-стор + конфиг CLI.
//
// Формат записи токен-стора — не наш: рантайм MiniMax Code ищет запись по ключу,
// который выводится из **абсолютного пути** каталога данных профиля, и отвергает
// запись без `refreshToken`, `generation` и `loginEpoch` («stored OAuth credential
// record is invalid»). Проверено по коду CLI в «Сарафане» (ADR-0017) — оттуда же
// взят алгоритм ключа.
//
// ⚠️ Refresh Карман наружу не отдаёт, а рантайм требует поле непустым: пишем
// заглушку. Продлить ею вход нельзя — после истечения access берём следующий аккаунт.

import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const TOKEN_KEY_PREFIX = 'com.minimax.mcode.oauth.prod.en';
export const TOKEN_CLIENT_ID = 'mcode-public';
export const REFRESH_PLACEHOLDER = 'mmoat_placeholder_refresh_not_provided';
/** Запасной срок жизни access, если Карман не прислал `expires_at_ms` (замерено ≈9 ч). */
export const DEFAULT_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

export type TokenStoreRecord = {
  schemaVersion: number;
  accessToken: string;
  tokenType: string;
  clientId: string;
  scopes: string[];
  audience: string;
  expiresAtMs: number;
  generation: number;
  loginEpoch: string;
  refreshToken: string;
};

export type TokenStore = {
  schemaVersion: number;
  records: Record<string, TokenStoreRecord>;
};

/** Ключ записи токен-стора: sha256 от пути и id клиента, base64url без padding. */
export function tokenStoreKey(authHome: string): string {
  const digest = createHash('sha256')
    .update(`${authHome}\0${TOKEN_CLIENT_ID}`)
    .digest('base64url')
    .replace(/=+$/, '');
  return `${TOKEN_KEY_PREFIX}\0${digest}`;
}

export function buildTokenRecord(params: {
  accessToken: string;
  expiresAtMs?: number | null;
  generation?: number;
  loginEpoch?: string;
}): TokenStoreRecord {
  return {
    schemaVersion: 1,
    accessToken: params.accessToken,
    tokenType: 'Bearer',
    clientId: TOKEN_CLIENT_ID,
    scopes: ['agent.default'],
    audience: 'agent-backend',
    expiresAtMs: Number(
      params.expiresAtMs ?? Date.now() + DEFAULT_TOKEN_TTL_MS,
    ),
    generation: Math.max(1, Number(params.generation ?? 1)),
    loginEpoch: params.loginEpoch || randomUUID(),
    refreshToken: REFRESH_PLACEHOLDER,
  };
}

export type MinimaxProfile = {
  /** Корень профиля: в нём `config` (MCODE_CONFIG_DIR) и `data` (токен-стор). */
  root: string;
  configDir: string;
  dataDir: string;
  authPath: string;
  authStatePath: string;
  accountId: number | null;
  email: string | null;
};

/**
 * Прежняя эпоха входа и номер поколения профиля.
 *
 * Рантайм сверяет `loginEpoch` на каждом запросе и отдаёт «Authentication session
 * changed.», если эпоха поменялась посреди работы. Поэтому при замене токена
 * сохраняем прежнюю эпоху и поднимаем `generation`, как это делает локальная
 * рутина владельца (`minimax_install_pair.py`), а не заводим новую сессию.
 */
async function readExistingProfileState(
  authPath: string,
  authStatePath: string,
): Promise<{ generation: number; loginEpoch?: string }> {
  let generation = 0;
  let loginEpoch: string | undefined;
  try {
    const store = JSON.parse(await readFile(authPath, 'utf8')) as {
      records?: Record<string, { generation?: unknown; loginEpoch?: unknown }>;
    };
    for (const record of Object.values(store.records ?? {})) {
      const value = Number(record.generation);
      if (Number.isFinite(value)) generation = Math.max(generation, value);
      if (!loginEpoch && typeof record.loginEpoch === 'string' && record.loginEpoch) {
        loginEpoch = record.loginEpoch;
      }
    }
  } catch {
    // Профиля ещё нет — начинаем с первого поколения.
  }
  try {
    const state = JSON.parse(await readFile(authStatePath, 'utf8')) as { generation?: unknown };
    const value = Number(state.generation);
    if (Number.isFinite(value)) generation = Math.max(generation, value);
  } catch {
    // `auth-state.json` ещё не создан — не ошибка.
  }
  return { generation, ...(loginEpoch ? { loginEpoch } : {}) };
}

/**
 * Положить выданный токен в рабочую область.
 *
 * Рабочая область одна (как в «Сарафане»): токен перезаписывает токен-стор, а не
 * плодит профили — путь области постоянен, значит и ключ записи (он выводится из
 * пути) остаётся верным.
 */
export async function materializeProfile(params: {
  accountsDir: string;
  area: string;
  accessToken: string;
  expiresAtMs?: number | null;
  accountId?: number | null;
  email?: string | null;
  nowMs?: number;
}): Promise<MinimaxProfile> {
  const root = path.join(params.accountsDir, params.area);
  const dataDir = path.join(root, 'data');
  const authHome = path.join(dataDir, 'auth');
  const authPath = path.join(authHome, 'prod', 'en', TOKEN_CLIENT_ID, 'auth.json');
  const authStatePath = path.join(path.dirname(authPath), 'auth-state.json');
  const configDir = path.join(root, 'config');
  const key = tokenStoreKey(authHome);

  const existing = await readExistingProfileState(authPath, authStatePath);
  const record = buildTokenRecord({
    accessToken: params.accessToken,
    expiresAtMs: params.expiresAtMs ?? null,
    generation: existing.generation + 1,
    ...(existing.loginEpoch ? { loginEpoch: existing.loginEpoch } : {}),
  });
  const store: TokenStore = { schemaVersion: 1, records: { [key]: record } };
  // `auth-state.json` — то, по чему `mcode` считает вход состоявшимся. Без него
  // CLI отвечает «Sign in to MiniMax», даже когда запись токена на месте.
  const authState = {
    schemaVersion: 2,
    status: 'authenticated',
    storeKind: 'file',
    clientId: TOKEN_CLIENT_ID,
    scopes: record.scopes,
    audience: record.audience,
    buildEnv: 'prod',
    region: 'en',
    generation: record.generation,
    expiresAtMs: record.expiresAtMs,
  };

  await mkdir(path.dirname(authPath), { recursive: true });
  await mkdir(configDir, { recursive: true });
  // `mcode` отказывается работать с OAuth-файлом, доступным не только владельцу:
  // «The OAuth credential file permissions are not private.» Права ставим явно:
  // `writeFile` их не меняет, если файл уже существует.
  await writeFile(authPath, `${JSON.stringify(store, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await writeFile(authStatePath, `${JSON.stringify(authState, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  await chmod(authPath, 0o600);
  await chmod(authStatePath, 0o600);
  await chmod(path.dirname(authPath), 0o700);

  const now = params.nowMs ?? Date.now();
  const meta = {
    karman_account_id: params.accountId ?? null,
    email: params.email ?? null,
    updated_at_ms: now,
    // День получения токена: отчёт об активации привязан к выдаче, а не к календарю.
    leased_day: moscowDate(now),
  };
  await writeFile(path.join(root, 'profile.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  return {
    root,
    configDir,
    dataDir,
    authPath,
    authStatePath,
    accountId: params.accountId ?? null,
    email: params.email ?? null,
  };
}

/** Московская дата `YYYY-MM-DD` — как у Кармана (его `used_on`). */
export function moscowDate(nowMs: number = Date.now()): string {
  const shifted = new Date(nowMs + 3 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}
