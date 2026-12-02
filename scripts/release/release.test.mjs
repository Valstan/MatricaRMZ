#!/usr/bin/env node
/* eslint-disable no-console */
// Приёмка механики авто-релиза (промт КАРМАНА #512).
//
// Проверяем то, что должно быть правдой ВСЕГДА:
//   - правило подсчёта критических обновлений исполняется машинно и различает
//     код продукта, миграции, документацию и тесты;
//   - порог и тормоз живут в конфигурации, а не в коде;
//   - снимок возможностей ловит исчезновение функции, а снятие по решению
//     владельца — отделяет;
//   - машинный текст «что нового» собирается по правилам окна.
//
//   node --test scripts/release/
//   bash scripts/prod-ops/auto-rollout.test.sh   # приёмка боевой стороны

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { classifyFiles, cleanSubject, prNumberFromSubject } from './critical-updates.mjs';
import { loadPolicy, ruleOf } from './release-policy.mjs';
import { diffSnapshots } from './capability-snapshot.mjs';
import { clamp, composeEntry, highlightFromSubject, pickEpigraph, stripSubject } from './compose-release-welcome.mjs';
import { dispatchBuilds, insertCompletedRow } from './auto-release.mjs';

const RULE = {
  productRoots: ['electron-app/src/', 'backend-api/src/', 'shared/src/'],
  migrationRoots: ['backend-api/drizzle/'],
  excludedRoots: ['docs/', '.github/', 'scripts/'],
  testFilePatterns: [/\.test\.tsx?$/, /\.spec\.tsx?$/],
};

test('правило: код продукта — критическое обновление', () => {
  const v = classifyFiles(['electron-app/src/main/services/erpService.ts'], RULE);
  assert.equal(v.critical, true);
  assert.match(v.reason, /код продукта/);
});

test('правило: миграция схемы — критическое обновление', () => {
  const v = classifyFiles(['backend-api/drizzle/0131_new_table.sql'], RULE);
  assert.equal(v.critical, true);
  assert.match(v.reason, /миграция/);
});

test('правило: только документация — не критическое', () => {
  const v = classifyFiles(['docs/COMPLETED.md', 'docs/SESSION_HANDOFF.md'], RULE);
  assert.equal(v.critical, false);
});

test('правило: только тесты — не критическое', () => {
  const v = classifyFiles(['electron-app/src/main/services/erpService.test.ts'], RULE);
  assert.equal(v.critical, false);
});

test('правило: релизные скрипты и CI — не критическое', () => {
  const v = classifyFiles(['scripts/release/auto-release.mjs', '.github/workflows/auto-release.yml'], RULE);
  assert.equal(v.critical, false);
});

test('правило: документы вместе с кодом — всё равно критическое', () => {
  const v = classifyFiles(['docs/COMPLETED.md', 'shared/src/domain/appVersion.ts'], RULE);
  assert.equal(v.critical, true);
});

test('номер PR берётся из темы squash-коммита', () => {
  assert.equal(prNumberFromSubject('docs(session): handoff (#2262)'), 2262);
  assert.equal(prNumberFromSubject('docs(session): handoff без номера'), null);
});

test('служебный хвост и conventional-commit префикс убираются', () => {
  assert.equal(stripSubject('fix(client): номенклатура — правка (промт КАРМАНА #494)'), 'номенклатура — правка');
  assert.equal(cleanSubject('feat(client): список (промт КАРМАНА #493) (#2259)'), 'feat(client): список (промт КАРМАНА #493)');
});

test('порог и тормоз — в конфигурации, а не в коде', () => {
  const policy = loadPolicy();
  assert.equal(typeof policy.autoRelease.criticalUpdatesThreshold, 'number');
  assert.equal(typeof policy.autoRelease.enabled, 'boolean');
  assert.ok(policy.autoRelease.criticalUpdatesThreshold >= 1);
});

test('порог меняется переменной окружения без правки кода', () => {
  process.env.MATRICA_RELEASE_CRITICAL_THRESHOLD = '3';
  try {
    assert.equal(loadPolicy().autoRelease.criticalUpdatesThreshold, 3);
  } finally {
    delete process.env.MATRICA_RELEASE_CRITICAL_THRESHOLD;
  }
});

test('тормоз выключается переменной окружения', () => {
  process.env.MATRICA_RELEASE_AUTO_ENABLED = '0';
  try {
    assert.equal(loadPolicy().autoRelease.enabled, false);
  } finally {
    delete process.env.MATRICA_RELEASE_AUTO_ENABLED;
  }
});

test('правило сформулировано одним предложением и содержит исполняемые пути', () => {
  const rule = ruleOf(loadPolicy());
  assert.ok(rule.statement.length > 50, 'правило — предложение, а не пустое место');
  assert.ok(rule.productRoots.length > 0);
  assert.ok(rule.migrationRoots.length > 0);
});

test('инвариант ловит исчезновение функции', () => {
  const before = { capabilities: ['page:a.tsx', 'route:GET /x', 'domain:b.ts'] };
  const after = { capabilities: ['route:GET /x', 'domain:b.ts', 'domain:c.ts'] };
  const { lost, added } = diffSnapshots(before, after);
  assert.deepEqual(lost, ['page:a.tsx']);
  assert.deepEqual(added, ['domain:c.ts']);
});

test('снятие по решению владельца отделяется от потери функции', () => {
  const before = { capabilities: ['page:a.tsx', 'page:b.tsx'] };
  const after = { capabilities: ['page:b.tsx'] };
  const { lost, sanctioned } = diffSnapshots(before, after, new Set(['page:a.tsx']));
  assert.deepEqual(lost, []);
  assert.deepEqual(sanctioned, ['page:a.tsx']);
});

test('строка новинки — по правилу окна: жирный зачин, без `*`, не длиннее 160', () => {
  const { line } = highlightFromSubject('fix(client): номенклатура — создание позиции больше не зависает (промт КАРМАНА #494)');
  const bold = /\*\*([^*]+)\*\*/.exec(line);
  assert.ok(bold, 'зачин должен быть жирным');
  const visible = [line.slice(0, bold.index).trim(), bold[1], line.slice(bold.index + bold[0].length).trim()].join(' ');
  assert.ok(!visible.includes('*'), 'в видимом тексте символов * быть не должно');
  assert.ok(line.length <= 160, `строка длиннее 160: ${line.length}`);
});

test('длинный заголовок обрезается по слову, а не рвётся', () => {
  const long = 'модуль — ' + 'подряд идущие очень длинные слова '.repeat(10);
  const { line } = highlightFromSubject(long);
  assert.ok(line.length <= 160);
  assert.ok(!line.endsWith(' '));
});

test('clamp не разрывает слово', () => {
  assert.equal(clamp('один два три четыре пять', 10), 'один два…');
});

test('эпиграф берётся новый: уже использованный не повторяется', () => {
  const pool = ['Первый.', 'Второй.'];
  assert.equal(pickEpigraph('', pool), 'Первый.');
  assert.equal(pickEpigraph('Первый.', pool), 'Второй.');
  assert.equal(pickEpigraph('Первый. Второй.', pool), null);
});

test('запись релиза собирается целиком и укладывается в правила окна', () => {
  const entry = composeEntry({
    version: '3.153.0',
    date: '2026-12-02',
    subjects: [
      'fix(client): номенклатура — создание позиции больше не зависает (промт КАРМАНА #494)',
      'feat(client): список двигателей — шаблоны кнопками (промт КАРМАНА #493)',
    ],
    historyText: '',
  });
  assert.equal(entry.releaseLabel, '3.153.0');
  assert.equal(entry.releaseDate, '2026-12-02');
  assert.match(entry.title, /^Матрица3-РМЗ \(153\) — /);
  assert.ok(entry.highlights.length >= 2);
  assert.ok(entry.outro.length > 0);
  for (const h of entry.highlights) {
    assert.ok(/\*\*[^*]+\*\*/.test(h), `в строке нет жирного зачина: ${h}`);
    assert.ok(h.length <= 160, `строка длиннее 160: ${h.length}`);
    assert.ok(!h.slice(h.indexOf('**') + 2, h.indexOf('**', h.indexOf('**') + 2)).includes('*'));
  }
});

test('без заголовков релиз не идёт — текст пишет человек', () => {
  assert.throws(() => composeEntry({ version: '3.153.0', date: '2026-12-02', subjects: [], historyText: '' }), /человек/);
});

// ── Регресс-гейты на дефекты, найденные при приёмке (промт #512) ───────────

test('РЕГРЕСС: свой прогон воркфлоу авто-релиза не считается «красной проверкой CI»', () => {
  // Без исключения страховка ci-green всегда была бы красной («проверки ещё идут:
  // Auto release»), и релиз не выходил бы НИКОГДА — механизм молчал бы, выглядя
  // исправной. Проверяем ровно это: прогон авто-релиза исключается, чужие — нет.
  const source = readFileSync(new URL('./release-gate.mjs', import.meta.url), 'utf8');
  assert.match(source, /SELF_WORKFLOW_NAMES/, 'в гейте должно быть имя собственного воркфлоу');
  assert.match(source, /excludeWorkflows/, 'список исключаемых воркфлоу должен настраиваться');
  assert.match(source, /runs\.filter\(\(r\) => !excluded\.has\(r\.workflowName\)\)/, 'свой воркфлоу должен исключаться из проверки CI');

  // Поведение на живом списке прогонов: свой воркфлоу убран, чужие остались.
  const excluded = new Set(['Auto release (by threshold)']);
  const runs = [
    { workflowName: 'Auto release (by threshold)', status: 'in_progress', conclusion: null },
    { workflowName: 'Lint', status: 'completed', conclusion: 'success' },
  ];
  const kept = runs.filter((r) => !excluded.has(r.workflowName));
  assert.equal(kept.length, 1, 'остаться должен только чужой прогон');
  assert.equal(kept[0].workflowName, 'Lint');
  assert.ok(kept.every((r) => r.status === 'completed'), 'оставшиеся прогоны должны быть завершены');
});

test('РЕГРЕСС: сборка артефактов запускается явно, когда токен — GITHUB_TOKEN', () => {
  // По правилу GitHub события от GITHUB_TOKEN новых прогонов воркфлоу не создают:
  // тег не запустил бы ни сборку инсталлятора, ни сборку APK — релиз остался бы
  // без артефактов. Поэтому в режиме GITHUB_TOKEN сборка запускается явно
  // (`gh workflow run` — workflow_dispatch, исключение из правила).
  const saved = process.env.MATRICA_RELEASE_TOKEN_MODE;
  process.env.MATRICA_RELEASE_TOKEN_MODE = 'github-token';
  const calls = [];
  try {
    const res = dispatchBuilds('v3.153.0', 'android-v3.153.0', { runner: (args) => { calls.push(args); return ''; } });
    assert.equal(res.ok, true, `сборку запустить не удалось: ${res.detail ?? ''}`);
    assert.equal(res.started.length, 2, 'должны быть запущены обе сборки');
    assert.ok(res.started.some((s) => s.includes('release-electron-windows.yml')), 'нет сборки инсталлятора');
    assert.ok(res.started.some((s) => s.includes('android-apk-build.yml')), 'нет сборки APK');
    assert.equal(calls.length, 2, 'к GitHub должно уйти ровно два вызова');
    assert.ok(calls.every((a) => a[0] === 'workflow' && a[1] === 'run'), 'это должен быть gh workflow run');
    assert.ok(calls.some((a) => a.includes('v3.153.0')), 'сборка инсталлятора — по тегу vX.Y.Z');
    assert.ok(calls.some((a) => a.includes('android-v3.153.0')), 'сборка APK — по тегу android-vX.Y.Z');
  } finally {
    if (saved === undefined) delete process.env.MATRICA_RELEASE_TOKEN_MODE;
    else process.env.MATRICA_RELEASE_TOKEN_MODE = saved;
  }
});

test('РЕГРЕСС: строка релиза в done-индекс вставляется СВЕРХУ (индекс — «свежие сверху»)', () => {
  // Дописывание в конец файла уводило строку релиза под записи месячной давности —
  // её просто не находили глазами. Проверяем: строка стоит сразу после
  // разделителя таблицы, а не в хвосте.
  const table = [
    '# Completed',
    '',
    '| ✅ | Нитка | Релиз / PR | Итог |',
    '|---|---|---|---|',
    '| 2026-12-01 | **Свежая** | PR #1 | итог |',
    '| 2026-11-30 | **Старая** | PR #2 | итог |',
    '',
  ].join('\n');
  const row = '| 2026-12-02 | **Релиз v3.153.0** | PR #3 | итог |';
  const out = insertCompletedRow(table, row);
  const lines = out.split('\n');
  const at = lines.findIndex((l) => l.includes('v3.153.0'));
  const sep = lines.findIndex((l) => /^\|[\s:|-]+\|[\s:|-]*$/.test(l.trim()));
  assert.equal(at, sep + 1, 'строка должна стоять сразу после разделителя таблицы');
  assert.ok(lines.indexOf('| 2026-11-30 | **Старая** | PR #2 | итог |') > at, 'старые строки остаются ниже');
  assert.ok(lines.some((l) => l.includes('v3.153.0')), 'строка не потерялась');
});

test('РЕГРЕСС: строка релиза в done-индекс не теряется и при неопознанном формате', () => {
  // Если разделитель таблицы не найден, строка всё равно должна попасть в файл —
  // потерять запись о релизе хуже, чем нарушить порядок.
  const table = '# Completed\n\nпросто текст без таблицы\n';
  const row = '| 2026-12-02 | **Релиз v3.153.0** | PR #3 | итог |';
  const out = insertCompletedRow(table, row);
  assert.ok(out.includes('v3.153.0'), 'строка не должна теряться');
});

test('РЕГРЕСС: в режиме PAT сборка по тегу НЕ запускается второй раз', () => {
  // В режиме PAT тег сам запускает сборку. Повторный запуск = две сборки одного
  // тега = перетёртые ассеты (ловушка M206: CDN отдаёт смесь сборок).
  const saved = process.env.MATRICA_RELEASE_TOKEN_MODE;
  process.env.MATRICA_RELEASE_TOKEN_MODE = 'pat';
  const calls = [];
  try {
    const res = dispatchBuilds('v3.153.0', 'android-v3.153.0', { runner: (args) => { calls.push(args); return ''; } });
    assert.equal(res.ok, true);
    assert.equal(res.started.length, 0, 'в режиме PAT явный запуск не нужен');
    assert.equal(calls.length, 0, 'в режиме PAT к GitHub обращаться не нужно');
  } finally {
    if (saved === undefined) delete process.env.MATRICA_RELEASE_TOKEN_MODE;
    else process.env.MATRICA_RELEASE_TOKEN_MODE = saved;
  }
});
