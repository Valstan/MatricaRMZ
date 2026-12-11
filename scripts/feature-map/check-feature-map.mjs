#!/usr/bin/env node
/**
 * Проверка карты функций: сверяет `docs/feature-map/modules.json` с кодом.
 *
 * Запуск:
 *   node scripts/feature-map/check-feature-map.mjs            # проверка (код 1 при расхождениях)
 *   node scripts/feature-map/check-feature-map.mjs --json     # отчёт в JSON
 *   node scripts/feature-map/check-feature-map.mjs --root DIR # другая копия репозитория
 *
 * Расхождение (появился раздел, переехал файл, переименовали кнопку, разошлись
 * названия) ломает CI: карта обязана описывать код, а не помнить его.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkFeatureMap, formatIssues } from './featureMapData.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);

const rootArgIndex = args.indexOf('--root');
const root = rootArgIndex >= 0 ? resolve(args[rootArgIndex + 1]) : resolve(here, '..', '..');
const asJson = args.includes('--json');

const { ok, issues } = checkFeatureMap(root);

if (asJson) {
  console.log(JSON.stringify({ ok, issues }, null, 2));
} else {
  console.log(formatIssues(issues));
}

process.exit(ok ? 0 : 1);
