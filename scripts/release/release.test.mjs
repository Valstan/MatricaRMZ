#!/usr/bin/env node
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
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { changedFiles, classifyFiles, cleanSubject, isMergeCommit, prNumberFromSubject } from './critical-updates.mjs';
import { loadPolicy, ruleOf } from './release-policy.mjs';
import { diffSnapshots } from './capability-snapshot.mjs';
import { clamp, composeEntry, highlightFromSubject, pickEpigraph, stripSubject } from './compose-release-welcome.mjs';
import { ensureBuilds, insertCompletedRow, isLiveRun, isWorkflowRun, welcomeSubjects, waitForAssets } from './auto-release.mjs';
import { checkCiGreen } from './release-gate.mjs';
import { httpStatus, releaseByTag, workflowRuns } from './github-api.mjs';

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

test('номер PR берётся и из темы merge-коммита', () => {
  assert.equal(prNumberFromSubject('Merge pull request #2454 from Valstan/feat/prod-program-single-add'), 2454);
  assert.equal(prNumberFromSubject('Merge branch \'main\' into feat/x'), null);
});

test('тема merge-коммита читаема: номер PR и ветка', () => {
  assert.equal(cleanSubject('Merge pull request #2454 from Valstan/feat/prod-program-single-add'), 'PR #2454 (Valstan/feat/prod-program-single-add)');
});

test('файлы merge-коммита — диф слитого PR, а не «пустой диф»', () => {
  // Репозиторий сливает PR и squash-ом, и merge-коммитом (длинные серии).
  // `git show` для merge-коммита файлов не печатает ⇒ такие PR выпадали из
  // счёта критических обновлений (16.12.2026: PR #2454, #2436).
  const dir = mkdtempSync(join(tmpdir(), 'release-merge-'));
  const run = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  try {
    run(['init', '-b', 'main']);
    run(['config', 'user.email', 'release@example.com']);
    run(['config', 'user.name', 'Release Test']);
    writeFileSync(join(dir, 'README.md'), 'base\n');
    run(['add', '.']);
    run(['commit', '-m', 'chore: base']);
    run(['checkout', '-b', 'feat/thing']);
    mkdirSync(join(dir, 'electron-app', 'src'), { recursive: true });
    writeFileSync(join(dir, 'electron-app', 'src', 'thing.ts'), 'export const thing = 1;\n');
    run(['add', '.']);
    run(['commit', '-m', 'feat(thing): добавлено']);
    run(['checkout', 'main']);
    run(['merge', '--no-ff', '-m', 'Merge pull request #999 from Valstan/feat/thing', 'feat/thing']);
    const mergeSha = run(['rev-parse', 'HEAD']).trim();
    assert.equal(isMergeCommit(mergeSha, dir), true);
    const files = changedFiles(mergeSha, dir);
    assert.ok(files.includes('electron-app/src/thing.ts'), `диф merge-коммита должен содержать файлы PR: ${files.join(', ')}`);
    const verdict = classifyFiles(files, RULE);
    assert.equal(verdict.critical, true, 'PR, слитый merge-коммитом, обязан считаться критическим');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('текст «что нового» берёт заголовок PR для merge-коммита', () => {
  const entries = [
    { merge: false, pr: 2453, subject: 'feat(pp): бледная палитра плашек цехов' },
    { merge: true, pr: 2454, subject: 'PR #2454 (Valstan/feat/prod-program-single-add)' },
  ];
  const titles = new Map([[2454, 'feat(production-program): одиночное добавление по выбору из меню']]);
  assert.deepEqual(welcomeSubjects(entries, titles), [
    'feat(pp): бледная палитра плашек цехов',
    'feat(production-program): одиночное добавление по выбору из меню',
  ]);
  // Без API остаётся техническая тема — окно не должно падать.
  assert.deepEqual(welcomeSubjects(entries, new Map()), [
    'feat(pp): бледная палитра плашек цехов',
    'PR #2454 (Valstan/feat/prod-program-single-add)',
  ]);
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
  assert.match(source, /runs\.filter\(\(r\) => !excluded\.has\(r\.name\)\)/, 'свой воркфлоу должен исключаться из проверки CI');

  // Поведение на живом списке прогонов: свой воркфлоу убран, чужие остались.
  const excluded = new Set(['Auto release (by threshold)']);
  const runs = [
    { name: 'Auto release (by threshold)', status: 'in_progress', conclusion: null },
    { name: 'Lint', status: 'completed', conclusion: 'success' },
  ];
  const kept = runs.filter((r) => !excluded.has(r.name));
  assert.equal(kept.length, 1, 'остаться должен только чужой прогон');
  assert.equal(kept[0].name, 'Lint');
  assert.ok(kept.every((r) => r.status === 'completed'), 'оставшиеся прогоны должны быть завершены');
});

test('РЕГРЕСС: гейт читает прогоны по имени воркфлоу, а не по файлу', () => {
  // В REST у прогона `name` — отображаемое имя («Auto release (by threshold)»),
  // а `path` — файл воркфлоу. Если бы исключение искало по файлу, собственный
  // прогон не исключался бы — и страховка «CI зелёный» была бы красной всегда.
  const source = readFileSync(new URL('./release-gate.mjs', import.meta.url), 'utf8');
  assert.ok(!source.includes('r.workflowName'), 'в гейте не должно остаться поля GraphQL');
  assert.match(source, /excluded\.has\(r\.name\)/, 'исключать надо по отображаемому имени');
});

// ── Фикс авто-релиза: REST вместо GraphQL, запуск сборок, fail-fast ──────────

/** Подставной клиент GitHub: ответы задаются тестом, все вызовы записываются. */
function fakeApi({ runs = [], afterDispatch = [], release = null, androidRelease = null, dispatchOk = true, status = 200 } = {}) {
  const calls = [];
  const dispatched = new Set();
  const fail = { ok: false, status, detail: `HTTP ${status}: Bad credentials`, items: [], assets: [], url: null };
  return {
    calls,
    repo: 'Valstan/MatricaRMZ',
    workflowRuns: ({ branch } = {}) => {
      calls.push(['workflowRuns', branch]);
      if (status !== 200) return fail;
      const items = [...runs];
      // После явного запуска сборки прогон появляется — но только для своего ref.
      if (branch && dispatched.has(branch)) {
        items.push(...afterDispatch.filter((r) => !r.headBranch || r.headBranch === branch));
      }
      return { ok: true, status: 200, detail: '', items };
    },
    releaseByTag: (tag) => {
      calls.push(['releaseByTag', tag]);
      if (status !== 200) return fail;
      const doc = tag.startsWith('android-') ? androidRelease : release;
      if (!doc) return { ok: false, status: 404, detail: 'HTTP 404: Not Found', assets: [], url: null };
      return { ok: true, status: 200, detail: '', assets: doc.assets, url: doc.url ?? null };
    },
    dispatchWorkflow: (workflow, ref) => {
      calls.push(['dispatchWorkflow', workflow, ref]);
      if (!dispatchOk) return { ok: false, status: 403, detail: 'HTTP 403: Forbidden' };
      dispatched.add(ref);
      return { ok: true, status: 0, detail: `${workflow}@${ref}` };
    },
    pullRequests: () => ({ ok: true, status: 200, detail: '', items: [] }),
  };
}

const RUN_ELECTRON = {
  id: 111,
  name: 'Release Electron (Windows)',
  path: '.github/workflows/release-electron-windows.yml',
  headBranch: 'v3.159.0',
  status: 'completed',
  conclusion: 'success',
};
const RUN_APK = {
  id: 222,
  name: 'Build Android APK (tablet)',
  path: '.github/workflows/android-apk-build.yml',
  headBranch: 'android-v3.159.0',
  status: 'completed',
  conclusion: 'success',
};

test('РЕГРЕСС: сборка по тегу запускается явно, если прогона по тегу нет', async () => {
  // Push тега не всегда порождает прогон (M271) — релиз остался бы без
  // инсталлятора и без APK. Поэтому сборка запускается явно.
  const api = fakeApi({ afterDispatch: [RUN_ELECTRON, RUN_APK] });
  const res = await ensureBuilds('v3.159.0', 'android-v3.159.0', { api, timeoutMs: 50, pollMs: 1 });
  assert.equal(res.ok, true, `сборку запустить не удалось: ${res.problems.join('; ')}`);
  assert.equal(res.started.length, 2, 'должны быть запущены обе сборки');
  const dispatches = api.calls.filter((c) => c[0] === 'dispatchWorkflow');
  assert.equal(dispatches.length, 2, 'к GitHub должно уйти ровно два запуска');
  assert.ok(dispatches.some((c) => c[1] === 'release-electron-windows.yml' && c[2] === 'v3.159.0'), 'сборка инсталлятора — по тегу vX.Y.Z');
  assert.ok(dispatches.some((c) => c[1] === 'android-apk-build.yml' && c[2] === 'android-v3.159.0'), 'сборка APK — по тегу android-vX.Y.Z');
});

test('РЕГРЕСС: если по тегу уже есть живой прогон — второй раз не запускаем', async () => {
  // Две сборки одного тега перетирают ассеты релиза (M206): манифест и
  // инсталлятор могут оказаться от разных сборок.
  const api = fakeApi({ runs: [RUN_ELECTRON, RUN_APK] });
  const res = await ensureBuilds('v3.159.0', 'android-v3.159.0', { api, timeoutMs: 50, pollMs: 1 });
  assert.equal(res.ok, true, res.problems.join('; '));
  assert.equal(res.started.length, 0, 'живой прогон уже есть — запускать второй раз нельзя');
  assert.equal(api.calls.filter((c) => c[0] === 'dispatchWorkflow').length, 0, 'к GitHub не должно уйти ни одного запуска');
});

test('РЕГРЕСС: упавший или отменённый прогон живым не считается — сборка перезапускается', async () => {
  const failed = { ...RUN_ELECTRON, status: 'completed', conclusion: 'failure' };
  const cancelled = { ...RUN_APK, status: 'completed', conclusion: 'cancelled' };
  assert.equal(isLiveRun(failed), false, 'упавший прогон не живой');
  assert.equal(isLiveRun(cancelled), false, 'отменённый прогон не живой');
  assert.equal(isLiveRun({ status: 'in_progress', conclusion: null }), true, 'идущий прогон живой');
  assert.equal(isLiveRun({ status: 'completed', conclusion: 'success' }), true, 'успешный прогон живой');

  const api = fakeApi({ runs: [failed, cancelled], afterDispatch: [RUN_ELECTRON, RUN_APK] });
  const res = await ensureBuilds('v3.159.0', 'android-v3.159.0', { api, timeoutMs: 50, pollMs: 1 });
  assert.equal(res.started.length, 2, 'упавшую и отменённую сборки надо перезапустить');
});

test('РЕГРЕСС: прогон нужного воркфлоу ищется по файлу, а не по отображаемому имени', () => {
  assert.equal(isWorkflowRun(RUN_ELECTRON, 'release-electron-windows.yml'), true, 'по файлу — наш прогон');
  assert.equal(isWorkflowRun(RUN_APK, 'release-electron-windows.yml'), false, 'чужой воркфлоу — не наш');
  assert.equal(isWorkflowRun({ name: 'release-electron-windows.yml' }, 'release-electron-windows.yml'), true, 'без path — сверяем по имени');
});

test('РЕГРЕСС: отказ в доступе останавливает ожидание сразу и с причиной', async () => {
  // Прежде 401 превращался в 30 минут молчания, а потом — в падение с кодом 1
  // без объяснения (M272). Теперь причина называется сразу.
  const api = fakeApi({ status: 401 });
  const res = await waitForAssets('v3.159.0', 'android-v3.159.0', { api, timeoutMs: 60_000, pollMs: 1 });
  assert.ok(res.error, 'ожидание должно прерваться с ошибкой');
  assert.match(res.error, /401/, 'в причине должен быть код ответа');
  assert.match(res.error, /доступ/, 'в причине должно быть сказано про доступ');
});

test('РЕГРЕСС: истёкшее время ожидания называет, чего не хватает', async () => {
  // Путь таймаута — единственный, который раньше никто не проходил: в нём стояла
  // не объявленная переменная `deadline`, и ожидание падало с ReferenceError вместо
  // внятной причины. Релиз без ассетов обязан кончаться объяснением, а не стеком.
  const api = fakeApi({ release: null, androidRelease: null });
  const res = await waitForAssets('v3.159.0', 'android-v3.159.0', { api, timeoutMs: 30, pollMs: 1 });
  assert.ok(res.error, 'по истечении времени должно быть объяснение');
  assert.match(res.error, /истекло время ожидания/, 'в причине должно быть сказано про время');
  assert.match(res.error, /инсталлятор/, 'в причине должно быть назван недостающий инсталлятор');
  assert.match(res.error, /APK/, 'в причине должен быть назван недостающий APK');
});

test('РЕГРЕСС: ассеты найдены — ожидание заканчивается успехом', async () => {
  const api = fakeApi({
    release: { assets: ['MatricaRMZ-Setup-3.159.0.exe', 'latest.yml', 'MatricaRMZ-Setup-3.159.0.exe.blockmap'] },
    androidRelease: { assets: ['app-release.apk'] },
  });
  const res = await waitForAssets('v3.159.0', 'android-v3.159.0', { api, timeoutMs: 1000, pollMs: 1 });
  assert.equal(res.error, null, `ошибка ожидания: ${res.error ?? ''}`);
  assert.equal(res.installer, 'MatricaRMZ-Setup-3.159.0.exe');
  assert.equal(res.manifest, 'latest.yml');
  assert.equal(res.apk, 'app-release.apk');
});

test('РЕГРЕСС: клиент ходит в REST, а не в GraphQL', () => {
  // GraphQL у fine-grained PAT отвечает 401 (M272) — весь релизный контур
  // обязан ходить в REST.
  const calls = [];
  const run = (args) => {
    calls.push(args);
    return { ok: true, out: JSON.stringify({ html_url: 'u', assets: [{ name: 'a.exe' }], workflow_runs: [] }), err: '' };
  };
  const rel = releaseByTag('v3.159.0', { run });
  assert.equal(rel.ok, true);
  assert.deepEqual(rel.assets, ['a.exe']);
  const runs = workflowRuns({ run, headSha: 'abc' });
  assert.equal(runs.ok, true);
  for (const c of calls) {
    assert.equal(c[0], 'api', `команда должна быть REST (gh api), а не «${c.join(' ')}»`);
  }
  assert.ok(calls.every((c) => !c.includes('--json')), 'REST-клиент не должен ходить через --json (это GraphQL)');
});

test('РЕГРЕСС: код отказа читается из ответа gh', () => {
  assert.equal(httpStatus({ err: 'gh: Not Found (HTTP 404)' }), 404);
  assert.equal(httpStatus({ err: 'HTTP 401: Bad credentials' }), 401);
  assert.equal(httpStatus({ err: 'что-то другое' }), null);
});

test('РЕГРЕСС: страховка «CI зелёный» читает прогоны и называет причину провала', () => {
  const api = fakeApi({ runs: [{ ...RUN_ELECTRON, name: 'Lint', conclusion: 'success' }] });
  const green = checkCiGreen({ api, excludeWorkflows: new Set() });
  assert.equal(green.ok, true, green.detail);

  const failedApi = fakeApi({ runs: [{ ...RUN_ELECTRON, name: 'Test', conclusion: 'failure' }] });
  const failed = checkCiGreen({ api: failedApi, excludeWorkflows: new Set() });
  assert.equal(failed.ok, false, 'красная проверка должна быть красной');
  assert.match(failed.detail, /красные проверки/, 'причина должна называть провалы');

  const denied = checkCiGreen({ api: fakeApi({ status: 401 }), excludeWorkflows: new Set() });
  assert.equal(denied.ok, false, 'неизвестное состояние — считаем красным (fail-closed)');
  assert.match(denied.detail, /401/, 'причина должна называть код отказа');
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

test('РЕГРЕСС: решение о запуске сборки принимает не режим токена, а наличие прогона', async () => {
  // Прежде режим PAT означал «тег сам запустит сборку» — и если он её не
  // запускал (а он не запускал: push тега не всегда даёт триггер, M271),
  // релиз оставался без инсталлятора. Теперь режим токена не решает ничего:
  // решение принимается по факту — есть ли живой прогон по тегу.
  const saved = process.env.MATRICA_RELEASE_TOKEN_MODE;
  process.env.MATRICA_RELEASE_TOKEN_MODE = 'pat';
  try {
    const withoutRun = fakeApi({ afterDispatch: [RUN_ELECTRON, RUN_APK] });
    const res = await ensureBuilds('v3.159.0', 'android-v3.159.0', { api: withoutRun, timeoutMs: 50, pollMs: 1 });
    assert.equal(res.started.length, 2, 'в режиме PAT без прогона сборку надо запустить явно');

    const withRun = fakeApi({ runs: [RUN_ELECTRON, RUN_APK] });
    const res2 = await ensureBuilds('v3.159.0', 'android-v3.159.0', { api: withRun, timeoutMs: 50, pollMs: 1 });
    assert.equal(res2.started.length, 0, 'в режиме PAT с живым прогоном второй запуск не нужен');
  } finally {
    if (saved === undefined) delete process.env.MATRICA_RELEASE_TOKEN_MODE;
    else process.env.MATRICA_RELEASE_TOKEN_MODE = saved;
  }
});

// ── Сторож воркфлоу: под `set -u` нельзя ссылаться на переменную, которую
// никто не пробросил (живой случай 05.12.2026, прогон 47560448594: шаг
// настройки токенов упал с «GITHUB_TOKEN: unbound variable» — GitHub не
// отдаёт GITHUB_TOKEN в окружение шага сам) ────────────────────────────────────

/** Переменные, которые раннер отдаёт шагу сам (документация GitHub). */
const RUNNER_DEFAULTS = new Set([
  'CI', 'DEBIAN_FRONTEND', 'GITHUB_ACTION', 'GITHUB_ACTIONS', 'GITHUB_ACTOR',
  'GITHUB_API_URL', 'GITHUB_BASE_REF', 'GITHUB_ENV', 'GITHUB_EVENT_NAME',
  'GITHUB_EVENT_PATH', 'GITHUB_GRAPHQL_URL', 'GITHUB_HEAD_REF', 'GITHUB_JOB',
  'GITHUB_OUTPUT', 'GITHUB_PATH', 'GITHUB_REF', 'GITHUB_REF_NAME',
  'GITHUB_REF_PROTECTED', 'GITHUB_REF_TYPE', 'GITHUB_REPOSITORY',
  'GITHUB_REPOSITORY_ID', 'GITHUB_REPOSITORY_OWNER', 'GITHUB_REPOSITORY_OWNER_ID',
  'GITHUB_RETENTION_DAYS', 'GITHUB_RUN_ATTEMPT', 'GITHUB_RUN_ID', 'GITHUB_RUN_NUMBER',
  'GITHUB_SERVER_URL', 'GITHUB_SHA', 'GITHUB_STEP_SUMMARY', 'GITHUB_TRIGGERING_ACTOR',
  'GITHUB_WORKFLOW', 'GITHUB_WORKFLOW_REF', 'GITHUB_WORKSPACE',
  'HOME', 'PATH', 'PWD', 'RUNNER_ARCH', 'RUNNER_DEBUG', 'RUNNER_OS', 'RUNNER_TEMP',
  'RUNNER_TOOL_CACHE', 'TMPDIR',
]);

/**
 * Отрезает YAML-комментарий от значения.
 *
 * `#` начинает комментарий, только если перед ним пробел (или он в начале
 * строки) и он не внутри кавычек — иначе это часть значения.
 */
export function stripYamlComment(value) {
  let quote = null;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(value[i - 1]))) return value.slice(0, i).trim();
  }
  return value.trim();
}

/**
 * Разбор воркфлоу на шаги: имя, ключи `env:` и тело `run:`.
 *
 * YAML-парсера в корне репозитория нет, поэтому разбор текстовый — но по
 * отступам, как их пишут в workflows этого репозитория.
 */
export function parseWorkflowSteps(source) {
  const steps = [];
  let cur = null;
  let section = null;
  for (const line of source.split(/\r?\n/)) {
    const stepStart = line.match(/^ {6}- name: (.*)$/);
    if (stepStart) {
      cur = { name: stepStart[1].trim(), env: new Map(), run: [] };
      steps.push(cur);
      section = null;
      continue;
    }
    if (!cur) continue;
    if (/^ {8}env:\s*$/.test(line)) {
      section = 'env';
      continue;
    }
    const envKey = line.match(/^ {10}([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
    if (section === 'env' && envKey) {
      cur.env.set(envKey[1], stripYamlComment(envKey[2]));
      continue;
    }
    if (/^ {8}run: \|\s*$/.test(line)) {
      section = 'run';
      continue;
    }
    const inlineRun = line.match(/^ {8}run: (.+)$/);
    if (inlineRun) {
      cur.run.push(inlineRun[1]);
      section = null;
      continue;
    }
    if (section === 'run') {
      if (line.trim() === '') {
        cur.run.push('');
        continue;
      }
      if (/^ {0,8}\S/.test(line)) {
        section = null;
        continue;
      }
      cur.run.push(line);
    }
  }
  return steps;
}

/** Переменные, на которые тело шага ссылается БЕЗ значения по умолчанию. */
export function referencedVars(runBody) {
  const names = new Set();
  for (const m of runBody.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) names.add(m[1]);
  for (const m of runBody.matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)/g)) names.add(m[1]);
  return names;
}

test('РЕГРЕСС: диагностика называет тот токен, который реально в работе', () => {
  // Подпись «REST repo (PAT)» вводила в заблуждение: при откате PAT на токен
  // прогона эти пробы отвечает уже токен прогона, а GraphQL отвечает успехом
  // вместо «ожидаем 401». Лог, который врёт, отнимает у следующего часы.
  const source = readFileSync(new URL('../../.github/workflows/auto-release.yml', import.meta.url), 'utf8');
  const step = parseWorkflowSteps(source).find((s) => s.name === 'Проверка доступа (токен и API)');
  assert.ok(step, 'шаг диагностики доступа должен быть в воркфлоу');
  const body = step.run.join('\n');
  assert.ok(!body.includes('(PAT)'), 'подписи проб не должны называть PAT: токен в работе может быть другим');
  assert.ok(body.includes('текущий токен'), 'пробы REST должны называть токен, который реально отвечает');
  assert.ok(body.includes('401 ожидается только в режиме pat'), 'GraphQL-проба должна говорить, когда 401 ожидаем, а когда нет');
});

test('РЕГРЕСС: PAT проверяется пробой до того, как на нём строится решение', () => {
  // Живой случай 05.12.2026: секрет `AUTO_RELEASE_TOKEN` заведён, но REST и
  // GraphQL отвечают «Bad credentials» — мёртвый PAT хуже отсутствующего: он
  // молча уводит релиз в 401. Поэтому PAT сначала проверяется пробой, и если
  // проба не прошла — воркфлоу честно переходит на токен прогона.
  const source = readFileSync(new URL('../../.github/workflows/auto-release.yml', import.meta.url), 'utf8');
  const step = parseWorkflowSteps(source).find((s) => s.name === 'Настроить gh и git');
  assert.ok(step, 'шаг настройки токенов должен быть в воркфлоу');
  const body = step.run.join('\n');
  const probe = body.indexOf('GH_TOKEN="$PAT" gh api');
  const use = body.indexOf('export GH_TOKEN="$PAT"');
  assert.ok(probe >= 0, 'PAT должен проверяться пробой REST до использования');
  assert.ok(use >= 0, 'PAT должен выдаваться как GH_TOKEN, когда проба прошла');
  assert.ok(probe < use, 'проба PAT обязана идти РАНЬШЕ, чем решение строят на PAT');
  assert.ok(body.includes('use_pat=1'), 'успешная проба обязана переключать режим на PAT');
  assert.ok(body.includes('if [ "$use_pat" = "1" ]'), 'выбор режима должен зависеть от пробы, а не от наличия секрета');
});

test('РЕГРЕСС: под set -u в workflow нет ссылки на непроброшенную переменную', () => {
  const dir = new URL('../../.github/workflows/', import.meta.url);
  const files = ['auto-release.yml', 'android-apk-build.yml', 'android-signing-check.yml'];
  const problems = [];
  for (const file of files) {
    const source = readFileSync(new URL(file, dir), 'utf8');
    for (const step of parseWorkflowSteps(source)) {
      const body = step.run.join('\n');
      if (!/set\s+-[a-z]*u/.test(body)) continue; // без -u unset не роняет шаг
      const locals = new Set();
      for (const line of step.run) {
        const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/);
        if (m) locals.add(m[1]);
      }
      for (const name of referencedVars(body)) {
        if (locals.has(name) || RUNNER_DEFAULTS.has(name)) continue;
        // Проброшенной считаем переменную с НЕПУСТЫМ значением: пустое
        // значение (`VAR: ""`) под `set -u` — та же мина, что и отсутствие ключа.
        const value = step.env.get(name);
        if (value !== undefined && value !== '' && value !== '""' && value !== "''") continue;
        problems.push(`${file} → шаг «${step.name}»: \${${name}} не проброшен в env: шага (под set -u шаг упадёт)`);
      }
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});
