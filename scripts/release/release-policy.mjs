/* eslint-disable no-console */
// Загрузка политики автоматического релиза: файл + переменные окружения.
//
// Файл — `scripts/release/release-policy.json` (одно место: порог, тормоз, правило).
// Переменные окружения перекрывают файл на конкретный прогон — ими удобно
// проверять поведение («выпусти с порогом 1») и глушить авто-релиз на одном прогоне
// CI, не правя файл в git.
//
// Скрипты в `scripts/` намеренно dependency-free (как `bump-version.mjs`): их
// запускает и CI, и боевой контур, где собранного `@matricarmz/shared` может не быть.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const POLICY_PATH = join(HERE, 'release-policy.json');

/** Репозиторий — корень, где лежит `scripts/`. */
export const REPO_ROOT = resolve(HERE, '..', '..');

function readBoolEnv(name) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const v = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on', 'да'].includes(v)) return true;
  if (['0', 'false', 'no', 'off', 'нет'].includes(v)) return false;
  throw new Error(`${name}: не булево значение «${raw}» (ожидалось true/false/1/0)`);
}

/**
 * Политика с применёнными переопределениями окружения.
 * @param {string} [path] путь к файлу политики (для тестов — фикстура)
 */
export function loadPolicy(path = POLICY_PATH) {
  const raw = readFileSync(path, 'utf8');
  let policy;
  try {
    policy = JSON.parse(raw);
  } catch (e) {
    throw new Error(`Политика релиза не разобрана (${path}): ${e.message}`);
  }

  const auto = policy.autoRelease ?? {};
  const rule = policy.criticalUpdateRule ?? {};

  // Переопределения окружением (важнее файла: так «гасят» авто-релиз на одном прогоне).
  const envEnabled = readBoolEnv('MATRICA_RELEASE_AUTO_ENABLED');
  if (envEnabled !== undefined) auto.enabled = envEnabled;

  const envThreshold = process.env.MATRICA_RELEASE_CRITICAL_THRESHOLD;
  if (envThreshold !== undefined && String(envThreshold).trim() !== '') {
    const n = Number(String(envThreshold).trim());
    if (!Number.isInteger(n) || n < 1) {
      throw new Error(`MATRICA_RELEASE_CRITICAL_THRESHOLD: «${envThreshold}» — нужен целый положительный номер`);
    }
    auto.criticalUpdatesThreshold = n;
  }

  validate(policy);
  return policy;
}

function validate(policy) {
  const auto = policy.autoRelease ?? {};
  if (typeof auto.enabled !== 'boolean') throw new Error('Политика: autoRelease.enabled должен быть булевым');
  if (!Number.isInteger(auto.criticalUpdatesThreshold) || auto.criticalUpdatesThreshold < 1) {
    throw new Error('Политика: autoRelease.criticalUpdatesThreshold — целое число ≥ 1');
  }
  if (typeof auto.requireHumanConfirmation !== 'boolean') {
    throw new Error('Политика: autoRelease.requireHumanConfirmation должен быть булевым');
  }
  const rule = policy.criticalUpdateRule ?? {};
  if (!Array.isArray(rule.productRoots) || rule.productRoots.length === 0) {
    throw new Error('Политика: criticalUpdateRule.productRoots пуст — правило подсчёта нечем исполнять');
  }
  if (typeof rule.statement !== 'string' || rule.statement.trim().length < 20) {
    throw new Error('Политика: criticalUpdateRule.statement должен быть предложением правила');
  }
}

/** Правило подсчёта в виде, удобном исполнителю (scripts/release/critical-updates.mjs). */
export function ruleOf(policy) {
  const rule = policy.criticalUpdateRule ?? {};
  return {
    statement: rule.statement ?? '',
    productRoots: rule.productRoots ?? [],
    migrationRoots: rule.migrationRoots ?? [],
    excludedRoots: rule.excludedRoots ?? [],
    testFilePatterns: (rule.testFilePatterns ?? []).map((p) => new RegExp(p)),
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const policy = loadPolicy();
  console.log(JSON.stringify(policy, null, 2));
}
