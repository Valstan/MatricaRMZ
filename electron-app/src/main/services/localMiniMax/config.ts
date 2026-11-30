// Конфигурация локального звена MiniMax на машине оператора (D-243/D-244, 22.11.2026).
//
// Ни токена комнаты «Кармана», ни клиентского ключа DeepSeek в репозитории быть не может:
// репозиторий публичный. Сборка CI кладёт их в `extraResources` (`local-minimax/runtime`),
// а на dev-машине те же значения берутся из переменных окружения.
//
// Пакет «Кармана» (клиентский токен) умеет брать аккаунты MiniMax, а значит умеет и читать
// все секреты своей комнаты — поэтому у клиентов СВОЯ комната (`matricarmz-clients`): в ней
// лежит только клиентский ключ DeepSeek. Продовые ключи (приватный SSH-ключ бокса, Android-
// keystore, hotline-секрет) клиентам не достаются.
//
// ТОКЕН ДОСТАЁТ САМ КЛИЕНТ (промт КАРМАНА #397): переменная окружения → файл ключей
// машины (`%USERPROFILE%\.matricarmz-keys\`) → зашифрованное хранилище машины → бандл
// поставки. Порядок и обоснование — в `roomToken.ts`.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { app, safeStorage } from 'electron';

import type { AiChatLocalCause } from '@matricarmz/shared';

import { resolveMcodeEntry } from './agentRunner.js';
import { createRoomTokenStore, readMachineKarmanUrl, readMachineRoomToken, resolveRoomToken, type SafeStorageLike } from './roomToken.js';

/**
 * Шифрование секретов машины (DPAPI на Windows).
 *
 * Модуль не тянет electron сам: `safeStorage` передаётся сверху (как в
 * `roomToken.ts`), иначе файл нельзя было бы проверить обычным тестом.
 * Токен-стор профиля агента шифрует им же.
 */
export function localSafeStorage(): SafeStorageLike | null {
  return (safeStorage ?? null) as SafeStorageLike | null;
}

/** Каталог модуля на машине оператора. ВНЕ путей уборки следов opencode ('engine'). */
export const LOCAL_MINIMAX_DIR_NAME = 'local-minimax';

export type LocalMiniMaxRuntime = {
  /** Адрес «Кармана». Прод-координата в репозитории не хранится. */
  karmanUrl: string;
  /** Пишущий токен клиентской комнаты: MiniMax-ручки требуют права записи. */
  karmanToken: string;
  /** Имя клиентской комнаты — им «Карман» привязывает аккаунт (X-MiniMax-Project). */
  project: string;
  /** Клиентский ключ DeepSeek: свой баланс, своя ротация (D-244). */
  deepseekApiKey: string;
  /** Node.js рядом с mcode: рантайм MiniMax Code требует Node 22.19+, на машине парка Node нет. */
  nodePath: string;
  /** Исполняемый файл MiniMax Code (`mcode`). */
  mcodePath: string;
  /** MCP-мост к локальной реплике (stdio-сервер, запускает сам mcode). */
  dbMcpPath: string;
  /** MCP-мост действий агента (stdio-сервер, запускает сам mcode). */
  actionsMcpPath: string;
};

export type LocalMiniMaxConfig = {
  /** Готово ли звено к работе. */
  configured: boolean;
  /** Почему не готово — одной строкой, без кодов. */
  reason: string;
  /**
   * Почему не готово — МАШИННЫМ кодом (слова собирает домен).
   *
   * Различаются два случая, и оператор видит их по-разному:
   *   * `not_configured` — нет токена комнаты или адреса «Кармана»: модуль есть,
   *     но его надо «включить» (это в силах владельца, а не оператора);
   *   * `module_failed` — нет САМОГО рантайма (файлов поставки): настроить нечего,
   *     модуль не работает. Слово «не настроен» тут вводило бы в заблуждение.
   */
  cause: AiChatLocalCause | null;
  runtime: LocalMiniMaxRuntime | null;
  /** Каталог профиля агента: авторизация и данные MiniMax Code. */
  profileDir: string;
  /** Рабочий каталог прогона: сюда кладём .mcp.json и входные файлы. */
  workspaceDir: string;
};

type RuntimeBundle = {
  karmanUrl?: string;
  karmanToken?: string;
  project?: string;
  deepseekApiKey?: string;
  node?: string;
  mcode?: string;
};

function resourcesDir(): string {
  return process.resourcesPath ?? '';
}

/**
 * Bundle рантайма: сам файл и его каталог.
 *
 * Относительные пути внутри bundle (`node`, `mcode`) разрешаются ОТ КАТАЛОГА
 * ЭТОГО ФАЙЛА: в сборке это `resources/local-minimax/runtime`, в dev-режиме —
 * `electron-app/build/local-minimax`. Раньше относительные пути всегда
 * смотрели в resources-каталог, и в dev модуль объявлялся «не настроенным».
 */
function readRuntimeBundle(): { bundle: RuntimeBundle; baseDir: string } {
  const candidates = [
    join(resourcesDir(), 'local-minimax', 'runtime', 'config.json'),
    join(process.cwd(), 'electron-app', 'build', 'local-minimax', 'config.json'),
    join(process.cwd(), 'build', 'local-minimax', 'config.json'),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as RuntimeBundle;
      return { bundle: parsed && typeof parsed === 'object' ? parsed : {}, baseDir: dirname(path) };
    } catch {
      return { bundle: {}, baseDir: dirname(path) };
    }
  }
  return { bundle: {}, baseDir: join(resourcesDir(), 'local-minimax', 'runtime') };
}

/** Мост к базе: в сборке — resources, в dev — каталог resources исходников. */
function dbMcpPath(): string {
  const candidates = [
    join(resourcesDir(), 'local-minimax', 'app', 'matrica-db-mcp.mjs'),
    join(process.cwd(), 'electron-app', 'resources', 'local-minimax', 'matrica-db-mcp.mjs'),
    join(process.cwd(), 'resources', 'local-minimax', 'matrica-db-mcp.mjs'),
  ];
  return candidates.find((path) => existsSync(path)) ?? candidates[0]!;
}

/** Мост действий агента: отдельный сервер, отдельный канал (промт КАРМАНА #176). */
function actionsMcpPath(): string {
  const candidates = [
    join(resourcesDir(), 'local-minimax', 'app', 'matrica-actions-mcp.mjs'),
    join(process.cwd(), 'electron-app', 'resources', 'local-minimax', 'matrica-actions-mcp.mjs'),
    join(process.cwd(), 'resources', 'local-minimax', 'matrica-actions-mcp.mjs'),
  ];
  return candidates.find((path) => existsSync(path)) ?? candidates[0]!;
}

function firstNonEmpty(...values: (string | undefined | null)[]): string {
  for (const value of values) {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed) return trimmed;
  }
  return '';
}

/**
 * Путь к рантайму внутри `local-minimax/runtime`: относительные пути в bundle-файле
 * считаются от его каталога, абсолютные берутся как есть.
 */
function runtimePath(baseDir: string, value: string | undefined, fallback: string): string {
  const raw = firstNonEmpty(value, fallback);
  if (!raw) return '';
  return raw.includes(':') || raw.startsWith('/') ? raw : join(baseDir, raw);
}

/**
 * Собрать конфигурацию локального звена. Дёргается на каждый вопрос и на опрос статуса —
 * дешёвая, только читает файлы.
 */
export function loadLocalMiniMaxConfig(): LocalMiniMaxConfig {
  const { bundle, baseDir } = readRuntimeBundle();
  const userData = app.getPath('userData');
  const moduleDir = join(userData, LOCAL_MINIMAX_DIR_NAME);
  const profileDir = join(moduleDir, 'profile');
  const workspaceDir = join(moduleDir, 'workspace');

  // Токен комнаты — САМ: переменная окружения (стенд) → файл ключей машины →
  // зашифрованное хранилище машины → бандл поставки. В лог уходит только
  // ИСТОЧНИК, сам токен не печатается нигде.
  const room = resolveRoomToken({
    envToken: process.env.MATRICA_KARMAN_CLIENT_TOKEN,
    bundleToken: bundle.karmanToken,
    machineToken: readMachineRoomToken(),
    store: createRoomTokenStore(moduleDir, safeStorage),
  });

  const karmanUrl = firstNonEmpty(
    process.env.MATRICA_KARMAN_URL,
    readMachineKarmanUrl(),
    bundle.karmanUrl,
  );
  const karmanToken = room.token;
  const project = firstNonEmpty(bundle.project, 'matricarmz-clients');
  const deepseekApiKey = firstNonEmpty(process.env.MATRICA_DEEPSEEK_CLIENT_KEY, bundle.deepseekApiKey);
  const nodePath = runtimePath(baseDir, bundle.node, 'bin/node.exe');
  // shim npm (.cmd) Node не исполняет — ищем настоящий JS-вход (или .exe).
  const mcodePath = resolveMcodeEntry(runtimePath(baseDir, bundle.mcode, 'bin/mcode.cmd'));
  const bridgePath = dbMcpPath();
  const actionsPath = actionsMcpPath();

  const missing: string[] = [];
  if (!karmanUrl) missing.push('адрес «Кармана»');
  if (!karmanToken) missing.push('токен клиентской комнаты');
  // Отдельно: файлы САМОГО модуля. Их отсутствие — не «не настроено», а «модуля
  // нет»: настроить его на машине оператора нельзя (поставка его не привезла).
  const runtimeMissing: string[] = [];
  if (!existsSync(nodePath)) runtimeMissing.push('рантайм Node.js');
  if (!existsSync(mcodePath)) runtimeMissing.push('рантайм MiniMax Code');
  if (!existsSync(bridgePath)) runtimeMissing.push('мост к базе');
  if (!existsSync(actionsPath)) runtimeMissing.push('мост действий');

  if (missing.length > 0 || runtimeMissing.length > 0) {
    const cause: AiChatLocalCause = runtimeMissing.length > 0 ? 'module_failed' : 'not_configured';
    const parts = [...missing, ...runtimeMissing];
    return {
      configured: false,
      cause,
      reason: `локальный модуль не готов: нет ${parts.join(', ')}`,
      runtime: null,
      profileDir,
      workspaceDir,
    };
  }

  mkdirSync(profileDir, { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });

  return {
    configured: true,
    cause: null,
    reason: 'локальный модуль готов',
    runtime: {
      karmanUrl,
      karmanToken,
      project,
      deepseekApiKey,
      nodePath,
      mcodePath,
      dbMcpPath: bridgePath,
      actionsMcpPath: actionsPath,
    },
    profileDir,
    workspaceDir,
  };
}
