#!/usr/bin/env node
/**
 * Пересборка карты функций по коду.
 *
 * Что делает:
 *  - выводит из кода разделы (реестр разделов + `App.tsx` + реестр списков),
 *    кнопки меню и штатные кнопки списка;
 *  - добавляет в `docs/feature-map/modules.json` НОВЫЕ разделы, которых в карте
 *    ещё нет (заготовка с пометкой `verified: false`);
 *  - обновляет машинные поля (`code.route`, `code.component`, `code.path`,
 *    `status`, `kind`) по коду;
 *  - НЕ трогает курируемые поля (`title`, `aliases`, `summary`, `links`,
 *    `ownerRenameable`) — их правит человек, и пересборка их не затирает.
 *
 * Запуск:
 *   node scripts/feature-map/build-feature-map.mjs            # пересобрать (записать файл)
 *   node scripts/feature-map/build-feature-map.mjs --dry-run  # показать, что изменится
 *   node scripts/feature-map/build-feature-map.mjs --root DIR # другая копия репозитория
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAP_PATH, deriveNodes } from './featureMapData.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const rootArgIndex = args.indexOf('--root');
const root = rootArgIndex >= 0 ? resolve(args[rootArgIndex + 1]) : resolve(here, '..', '..');
const dryRun = args.includes('--dry-run');

const mapPath = join(root, MAP_PATH);
const map = existsSync(mapPath) ? JSON.parse(readFileSync(mapPath, 'utf8')) : [];
const byId = new Map(map.map((n) => [n.id, n]));

const { nodes } = deriveNodes(root);
const changes = [];

for (const [id, node] of nodes) {
  const mine = byId.get(id);
  if (!mine) {
    changes.push({ id, what: 'добавлен', node });
    continue;
  }
  // Машинные поля приводим к коду; курируемые — не трогаем.
  for (const field of ['kind', 'status']) {
    if (node[field] !== undefined && mine[field] !== node[field]) {
      changes.push({ id, what: `поле ${field}: ${mine[field] ?? '—'} → ${node[field]}` });
      mine[field] = node[field];
    }
  }
  for (const field of ['route', 'component', 'path']) {
    const want = node.code?.[field];
    if (want !== undefined && mine.code?.[field] !== want) {
      changes.push({ id, what: `code.${field}: ${mine.code?.[field] ?? '—'} → ${want}` });
      mine.code = { ...(mine.code ?? {}), [field]: want };
    }
  }
  if (!mine.summary) {
    changes.push({ id, what: 'пустое назначение — заполни вручную' });
    mine.summary = '';
    mine.verified = false;
  }
}

// НОВЫЕ узлы: заготовка с честной пометкой «не проверено».
for (const [id, node] of nodes) {
  if (byId.has(id)) continue;
  const fresh = {
    id,
    title: node.title,
    aliases: [],
    kind: node.kind,
    code: node.code,
    summary: '!! ТРЕБУЕТ ЗАПОЛНЕНИЯ: назначение узла не описано.',
    links: node.links ?? [],
    ownerRenameable: true,
    verified: false,
  };
  map.push(fresh);
  byId.set(id, fresh);
}

if (!changes.length && !dryRun) {
  console.log('Карта в порядке: пересобирать нечего.');
} else {
  console.log(`Изменений: ${changes.length}`);
  for (const c of changes) console.log(`  • ${c.id}: ${c.what}`);
}

if (!dryRun) {
  writeFileSync(mapPath, `${JSON.stringify(map, null, 2)}\n`, 'utf8');
  console.log(`Записано: ${MAP_PATH} (узлов: ${map.length}).`);
}
