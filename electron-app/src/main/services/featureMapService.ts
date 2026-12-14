// Карта функций программы: чтение данных карты и хранение правок владельца.
//
// ДАННЫЕ — файл `docs/feature-map/modules.json` (собирает отдельная нитка, сверяется
// с кодом гейтом `scripts/feature-map/check-feature-map.mjs`). Интерфейс их только
// показывает: здесь файл читается с диска, а показываемое название собирается из
// канона и пользовательской правки.
//
// ГДЕ ИЩЕМ ФАЙЛ (по порядку):
//   1. `MATRICA_FEATURE_MAP_PATH` — прямой путь (стенд, проверка);
//   2. `resources/feature-map/modules.json` — собранная программа;
//   3. `<репозиторий>/docs/feature-map/modules.json` — запуск из исходников.
// Файла нет — это НЕ ошибка: карта ещё не собрана, экран показывает пустое состояние.
//
// ПРАВКИ ВЛАДЕЛЬЦА живут отдельно от канона: в настройках клиента под ключом
// `featureMap.titleOverrides` (форма — `docs/feature-map/overrides.example.json`:
// `{"<id узла>": "<название>"}`). Канонический файл от этого не меняется — сверка
// карты с кодом остаётся честной.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { app } from 'electron';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import {
  applyFeatureMapOwnerRenames,
  parseFeatureMapNodes,
  type FeatureMapNode,
  type FeatureMapOwnerRenames,
  type FeatureMapViewNode,
} from '@matricarmz/shared';

import { SettingsKey, settingsGetString, settingsSetString } from './settingsStore.js';

/** Куда смотреть файл карты. Пустой массив — файла нет нигде. */
export function featureMapFileCandidates(): string[] {
  const out: string[] = [];
  try {
    const override = String(process.env.MATRICA_FEATURE_MAP_PATH ?? '').trim();
    if (override) out.push(override);
  } catch {
    // окружения нет (браузер) — идём дальше
  }
  try {
    const resources = process.resourcesPath;
    if (resources) out.push(join(resources, 'feature-map', 'modules.json'));
  } catch {
    // ресурсов сборки нет (веб/планшет)
  }
  try {
    const appPath = app.getAppPath();
    // В исходниках программа лежит в `<репозиторий>/electron-app` — корень рядом.
    // Второй кандидат — когда приложение запускают из каталога уровнем выше.
    if (appPath) {
      out.push(join(appPath, '..', 'docs', 'feature-map', 'modules.json'));
      out.push(join(appPath, '..', '..', 'docs', 'feature-map', 'modules.json'));
    }
  } catch {
    // пути приложения нет (веб-оболочка)
  }
  return out;
}

export type FeatureMapLoad = {
  nodes: FeatureMapViewNode[];
  source: string | null;
  emptyReason: string | null;
};

/**
 * Читает файл карты. Отсутствие файла и битый JSON — не исключение, а пустое
 * состояние с текстом: экран должен открываться всегда.
 */
export function readFeatureMapFile(): { nodes: FeatureMapNode[]; source: string | null; emptyReason: string | null } {
  const candidates = featureMapFileCandidates();
  for (const path of candidates) {
    let raw: string;
    try {
      if (!existsSync(path)) continue;
      raw = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return {
        nodes: [],
        source: path,
        emptyReason: `Файл карты не читается: ${String(e)}`,
      };
    }
    const nodes = parseFeatureMapNodes(parsed);
    return {
      nodes,
      source: path,
      emptyReason: nodes.length ? null : 'В файле карты нет ни одного узла — карта ещё не собрана.',
    };
  }
  return {
    nodes: [],
    source: null,
    emptyReason:
      'Файл карты ещё не собран (docs/feature-map/modules.json). Карта появится в программе, ' +
      'как только данные будут выгружены.',
  };
}

/** Правки названий владельца: `{ <id узла>: <название> }`. */
export async function readFeatureMapTitleOverrides(
  sysDb: BetterSQLite3Database,
): Promise<FeatureMapOwnerRenames> {
  const raw = await settingsGetString(sysDb, SettingsKey.FeatureMapTitleOverrides);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: FeatureMapOwnerRenames = {};
    for (const [id, title] of Object.entries(parsed)) {
      const text = String(title ?? '').trim();
      if (text) out[id] = text;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Записывает правку названия. Пустое название — снять правку (вернуть каноническое).
 * Узел с `ownerRenameable: false` переименовать нельзя.
 */
export async function writeFeatureMapTitleOverride(
  sysDb: BetterSQLite3Database,
  nodeId: string,
  title: string,
  allowed: boolean,
): Promise<FeatureMapOwnerRenames> {
  const id = String(nodeId ?? '').trim();
  if (!id) throw new Error('не указан узел карты');
  if (!allowed) throw new Error('этот узел нельзя переименовать');
  const current = await readFeatureMapTitleOverrides(sysDb);
  const next = { ...current };
  const text = String(title ?? '').trim();
  if (text) next[id] = text;
  else delete next[id];
  await settingsSetString(sysDb, SettingsKey.FeatureMapTitleOverrides, JSON.stringify(next));
  return next;
}

/** Карта для экрана: канон из файла + правки владельца. */
export async function loadFeatureMap(sysDb: BetterSQLite3Database): Promise<FeatureMapLoad> {
  const file = readFeatureMapFile();
  const overrides = await readFeatureMapTitleOverrides(sysDb);
  return {
    nodes: applyFeatureMapOwnerRenames(file.nodes, overrides),
    source: file.source,
    emptyReason: file.emptyReason,
  };
}
