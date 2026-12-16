#!/usr/bin/env node
// Автоматический релиз «Матрица РМЗ» по порогу накопленных критических обновлений.
//
// Решение владельца (D-273; промт КАРМАНА #512): релиз не должен ждать слова
// владельца — накопился порог критических обновлений ⇒ версия выходит сама.
//
// Ключевое: срабатывание запускает ТУ ЖЕ процедуру выпуска, что описана в
// проекте (AGENTS.md §Release process и команда `.claude/commands/reliz.md`):
//   версия → текст «что нового» → closeout-документы → PR → гейты → тег →
//   артефакты → приёмка → выкатка.
// Новой процедуры рядом не заводим: этот скрипт берёт те же шаги из того же
// канона и те же скрипты (`scripts/bump-version.mjs`, `deploy-backend.sh`,
// `fetch-client-artifacts.sh`), а то, что требует человека или боевого контура,
// перечисляет списком, а не делает молча.
//
// Подкоманды:
//   check     — вердикт страховок и счёт накопленного (ничего не меняет)
//   prepare   — релизный PR: версия, текст «что нового», снимок возможностей,
//               строка в done-индексе (шаги 1–3 и 5 канона)
//   publish   — после мержа релизного PR: теги, ожидание артефактов, отчёт
//               (шаги 6–7 и 15 канона; выкатка — боевой контур, шаг 8–13)
//
// Общий переключатель: `--dry-run` (ничего не меняет, только печатает план).

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadPolicy, REPO_ROOT } from './release-policy.mjs';
import { createApi } from './github-api.mjs';
import { collectMergedPrs } from './critical-updates.mjs';
import { evaluate } from './release-gate.mjs';
import { buildSnapshot } from './capability-snapshot.mjs';
import { composeEntry, insertEntry, readHistoryText } from './compose-release-welcome.mjs';

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

const GH_REPO = process.env.MATRICA_RELEASE_REPO ?? 'Valstan/MatricaRMZ';
const COMPLETED_PATH = join(REPO_ROOT, 'docs', 'COMPLETED.md');

/** Временные файлы — во временный каталог ОС, а не в дерево репозитория:
 *  параллельная сессия с `git add -A` подхватила бы их (правило репозитория). */
function tempFile(name) {
  return join(tmpdir(), `matricarmz-${name}-${process.pid}`);
}

function git(args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    if (allowFail) return null;
    throw new Error(`git ${args.join(' ')}: ${e.stderr ? String(e.stderr).trim() : e.message}`);
  }
}

function gh(args, { allowFail = false } = {}) {
  try {
    return execFileSync('gh', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    if (allowFail) return null;
    throw new Error(`gh ${args.join(' ')}: ${e.stderr ? String(e.stderr).trim() : e.message}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Текущая версия в рабочем дереве (VERSION). */
export function currentVersion() {
  return readFileSync(join(REPO_ROOT, 'VERSION'), 'utf8').trim();
}

/** Следующая версия — как считает `scripts/bump-version.mjs` (тот же алгоритм). */
export function nextVersion(current) {
  const m = String(current).match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return '3.1.0';
  return `${m[1]}.${Number(m[2]) + 1}.0`;
}

/**
 * Открытые PR на момент релиза — «что не вошло».
 *
 * Чтение — REST (`api`): GraphQL у fine-grained PAT не работает (HTTP 401).
 * Отчёт справочный: его неудача НЕ должна ронять публикацию — пишем
 * предупреждение и идём дальше.
 */
export function openPullRequests(api = createApi()) {
  const res = api.pullRequests({ state: 'open' });
  if (!res.ok) {
    console.warn(`Открытые PR не прочитаны (${res.status ?? 'ошибка'}): ${res.detail}`);
    return [];
  }
  return res.items;
}

/** Критические обновления, накопленные к текущему моменту (для отчёта). */
export function accumulated() {
  const { base, entries } = collectMergedPrs({});
  const critical = entries.filter((e) => e.critical);
  const plain = entries.filter((e) => !e.critical);
  return { base, critical, plain, total: entries.length };
}

/** Текст отчёта о выходе версии (тот же формат для PR, релиза и сводки CI). */
export function buildReport({ version, tag, androidTag, criticalCount, threshold, plain, base, openPrs, artifacts, acceptanceNote }) {
  const lines = [];
  lines.push(`## Релиз v${version} — авто-релиз по порогу`);
  lines.push('');
  lines.push(`- **Версия:** ${version}`);
  lines.push(`- **Теги:** \`${tag}\`, \`${androidTag}\``);
  lines.push(`- **Сборка:** ${artifacts?.installer ?? 'собирается GitHub Actions'} (релиз GitHub: ${artifacts?.releaseUrl ?? '—'})`);
  lines.push(`- **Критических обновлений к моменту релиза:** ${criticalCount} (порог ${threshold ?? '—'}${base ? `, отсчёт от \`${base}\`` : ''})`);
  lines.push(`- **Обычных слияний в том же отрезке:** ${plain.length} (документация, CI, тесты — по правилу критическими не считаются)`);
  lines.push('');
  lines.push('### Что не вошло');
  if (openPrs.length === 0) {
    lines.push('- Открытых PR на момент релиза нет — всё слитое вошло.');
  } else {
    lines.push(`- Открытые PR (${openPrs.length}) — не слиты, в релиз не вошли:`);
    for (const pr of openPrs.slice(0, 20)) lines.push(`  - #${pr.number} ${pr.title}`);
    if (openPrs.length > 20) lines.push(`  - … и ещё ${openPrs.length - 20}`);
  }
  lines.push('');
  lines.push('### Что дальше');
  lines.push('- Обновления продолжают копиться: следующий авто-релиз сработает, когда накопление снова перейдёт порог.');
  lines.push('- Тормоз авто-релизов: `autoRelease.enabled` в `scripts/release/release-policy.json` (глушится и переменной `MATRICA_RELEASE_AUTO_ENABLED=0`).');
  if (acceptanceNote) {
    lines.push('');
    lines.push('### Приёмка');
    lines.push(`- ${acceptanceNote}`);
  }
  return lines.join('\n');
}

/** Строка в done-индекс (docs/COMPLETED.md) — по форме индекса.
 *  Форма короткая: сторож `docsMemoryLayout.guard.test.ts` ловит строку длиннее
 *  900 байт (кириллица — два байта на знак), поэтому итог здесь короткий. */
export function completedRow({ version, date, criticalCount, threshold }) {
  return `| ${date} | **Релиз v${version} — авто-релиз по порогу накопленных обновлений (промт #512)** | \`release/v${version}\` | Порог ${threshold}, критических обновлений ${criticalCount}: версия вышла сама, без команды владельца (D-273). Текст «что нового» собран машинно из заголовков слитых PR. |`;
}

/**
 * Вставка строки в done-индекс (docs/COMPLETED.md) — в начало таблицы.
 *
 * Индекс заведён «свежие сверху» (проверено: первые строки — 2026-12-01,
 * последние — 2026-11-30). Новая строка дописывается в КОНЕЦ файла — она
 * оказалась бы в хвосте, под записями месячной давности, и глайт (глазами
 * читающий) не нашёл бы её. Поэтому вставляем сразу после строк-разделителей
 * таблицы, а не в конец.
 */
export function insertCompletedRow(text, row) {
  const lines = text.split('\n');
  // Заголовок таблицы: строка-разделитель вида |---|---|---| (или | --- | --- |).
  const sepIndex = lines.findIndex((l) => /^\|[\s:|-]+\|[\s:|-]*$/.test(l.trim()) && l.includes('-'));
  if (sepIndex === -1) {
    // Формат не распознан — дописываем в конец (как раньше), чтобы не потерять строку.
    return lines.join('\n').replace(/\n$/, '') + '\n' + row + '\n';
  }
  lines.splice(sepIndex + 1, 0, row);
  return lines.join('\n');
}

/**
 * Темы для машинного текста «что нового».
 *
 * Тема merge-коммита техническая («PR #2454 (ветка)») — оператору такая не
 * годится, а настоящий заголовок PR лежит в API. Для merge-PR берём заголовок
 * оттуда; если API не ответил — остаётся техническая тема (в окне будет
 * «PR #2454 …» — не красиво, но честно).
 *
 * @param {Array<{merge?: boolean, pr?: number|null, subject: string}>} entries
 * @param {Map<number, string>} titles — номер PR → заголовок PR
 */
export function welcomeSubjects(entries, titles = new Map()) {
  return entries.map((e) => (e.merge && e.pr && titles.get(e.pr)) || e.subject);
}

/** Заголовки слитых PR (номер → заголовок) — для текста «что нового». */
export function mergedPrTitles(api) {
  const res = api.pullRequests({ state: 'closed' });
  if (!res.ok) return new Map();
  return new Map(res.items.map((p) => [p.number, p.title]));
}

/** Подготовка релизного PR (шаги 1–3 и 5 канона). */
export async function prepare({ policy, dryRun = false, api = createApi() }) {
  const verdict = evaluate({ policy });
  if (!verdict.release) {
    return { ok: false, stage: 'prepare', verdict, reason: verdict.reasons.join('; ') || `вердикт: ${verdict.verdict}` };
  }

  const version = nextVersion(currentVersion());
  const tag = `v${version}`;
  const androidTag = `android-v${version}`;
  const branch = `release/${tag}`;
  const date = new Date().toISOString().slice(0, 10);
  const acc = accumulated();

  // Уже есть открытый релизный PR? Не плодим второй.
  const existing = api.pullRequests({ state: 'open', head: `${api.repo.split('/')[0]}:${branch}` });
  if (existing.ok && existing.items.length) {
    return { ok: false, stage: 'prepare', verdict, reason: `релизный PR уже открыт: #${existing.items[0].number} ${existing.items[0].title}` };
  }
  if (!existing.ok) {
    console.warn(`открытые PR не прочитаны (${existing.status ?? 'ошибка'}): ${existing.detail} — риск второго релизного PR`);
  }

  // Текст «что нового» — машинный черновик из заголовков слитых PR.
  // У merge-коммитов заголовок PR лежит в API — подменяем техническую тему.
  const subjects = welcomeSubjects(acc.critical, mergedPrTitles(api));
  const entry = composeEntry({ version, date, subjects, historyText: readHistoryText() });

  const snapshot = buildSnapshot({ root: REPO_ROOT, version });
  const reportsDir = join(REPO_ROOT, policy.autoRelease.reportsDir ?? 'docs/releases');
  const snapshotRel = join(policy.autoRelease.reportsDir ?? 'docs/releases', `capabilities-${version}.json`);

  const report = buildReport({
    version,
    tag,
    androidTag,
    criticalCount: acc.critical.length,
    threshold: verdict.threshold,
    plain: acc.plain,
    base: acc.base,
    openPrs: openPullRequests(),
    artifacts: null,
  });

  const prBody = [
    report,
    '',
    '---',
    '',
    '### Текст «что нового» (черновик, машинный)',
    '',
    'Собран из заголовков слитых PR — по правилу окна (жирный только зачин, ≤160 знаков, без `*`).',
    verdict.needsHuman
      ? '**Первый авто-релиз — с подтверждением человека:** прочитайте строки ниже и поправьте язык, если нужно. Мерж PR = подтверждение.'
      : 'Строки проверены на прошлом авто-релизе; правьте, если формулировка неудачна.',
    '',
    entry.highlights.map((h) => `- ${h}`).join('\n'),
    '',
    '### Снимок возможностей',
    '',
    `Файл: \`${snapshotRel}\` (${snapshot.count} возможностей). Инвариант «функциональность не убывает» проверяется автоматически на каждом прогоне.`,
    '',
    '### Шаги, которые остаются за человеком',
    '',
    '- Подпись/публикация в магазине — если появится такой канал (сейчас нет).',
    '- Боевой контур: выкатка выполняется на сервере проекта отдельным скриптом по тегу (см. `scripts/prod-ops/auto-rollout.sh`), вручную — по команде владельца.',
    '- Деструктивная миграция (гейт #025) — если релиз её везёт, авто-релиз останавливается и ждёт владельца.',
  ].join('\n');

  if (dryRun) {
    console.log('ПЛАН (dry-run, ничего не меняется):');
    console.log(`  ветка: ${branch}`);
    console.log(`  версия: ${version} (теги ${tag}, ${androidTag})`);
    console.log(`  новинок: ${entry.highlights.length}`);
    console.log(`  снимок возможностей: ${snapshotRel} (${snapshot.count})`);
    console.log(`  PR: ${verdict.needsHuman ? 'черновик (ждёт подтверждения человека)' : 'обычный (авто-мерж по зелёному CI)'}`);
    console.log('');
    console.log(prBody);
    return { ok: true, stage: 'prepare', dryRun: true, version, tag, androidTag, branch, entry, snapshot, report };
  }

  // Ветка и правки.
  git(['checkout', '-b', branch]);
  execFileSync('node', [join('scripts', 'bump-version.mjs')], { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const welcomePath = join('shared', 'src', 'domain', 'releaseWelcome.ts');
  writeFileSync(join(REPO_ROOT, welcomePath), insertEntry(readHistoryText(), entry), 'utf8');
  mkdirSync(reportsDir, { recursive: true });
  writeFileSync(join(REPO_ROOT, snapshotRel), JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
  const completed = readFileSync(COMPLETED_PATH, 'utf8');
  const row = completedRow({ version, date, criticalCount: acc.critical.length, threshold: verdict.threshold });
  writeFileSync(COMPLETED_PATH, insertCompletedRow(completed, row), 'utf8');

  git(['add', 'VERSION', 'electron-app/package.json', 'backend-api/package.json', 'shared/package.json', 'web-admin/package.json', welcomePath, snapshotRel, 'docs/COMPLETED.md']);
  git(['-c', 'user.name=matricarmz-auto-release', '-c', 'user.email=auto-release@users.noreply.github.com', 'commit', '-m', `release: ${tag} — авто-релиз по порогу накопленных обновлений (промт КАРМАНА #512)`]);
  git(['push', '-u', 'origin', branch]);

  const bodyFile = tempFile('release-pr-body.md');
  writeFileSync(bodyFile, prBody, 'utf8');
  const draftArgs = verdict.needsHuman ? ['--draft'] : [];
  const created = gh([
    'pr', 'create', '--repo', GH_REPO, '--base', 'main', '--head', branch,
    '--title', `release: ${tag} — авто-релиз по порогу (промт КАРМАНА #512)`,
    '--body-file', bodyFile,
    ...draftArgs,
  ]);
  const prUrl = String(created ?? '').trim();

  return { ok: true, stage: 'prepare', verdict, version, tag, androidTag, branch, entry, snapshot, report, prUrl };
}

/** Публикация релиза: теги, ожидание артефактов, отчёт (шаги 6–7 и 15 канона). */
export async function publish({ policy, dryRun = false, api = createApi() }) {
  const version = currentVersion();
  const tag = `v${version}`;
  const androidTag = `android-v${version}`;

  // Тормоз проверяем ТУТ — перед необратимым шагом (тег).
  if (policy.autoRelease.enabled !== true) {
    return { ok: false, stage: 'publish', reason: 'тормоз включён (autoRelease.enabled = false) — тег не ставим' };
  }

  const existingTag = git(['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { allowFail: true });
  if (dryRun) {
    console.log(`ПЛАН (dry-run): теги ${tag} и ${androidTag} на текущем HEAD, затем ожидание артефактов и отчёт.`);
    return { ok: true, stage: 'publish', dryRun: true, version, tag, androidTag, alreadyTagged: Boolean(existingTag) };
  }

  if (!existingTag) {
    git(['tag', tag]);
    git(['push', 'origin', tag]);
    console.log(`тег ${tag} поставлен и отправлен`);
  } else {
    console.log(`тег ${tag} уже есть — переставлять не будем`);
  }
  const existingAndroid = git(['rev-parse', '-q', '--verify', `refs/tags/${androidTag}`], { allowFail: true });
  if (!existingAndroid) {
    git(['tag', androidTag]);
    git(['push', 'origin', androidTag]);
    console.log(`тег ${androidTag} поставлен и отправлен`);
  } else {
    console.log(`тег ${androidTag} уже есть — переставлять не будем`);
  }

  // Сборка артефактов — ЗАПУСКАЕМ ЯВНО, а не «тегом».
  //
  // Почему: `GITHUB_TOKEN` не порождает событий, запускающих воркфлоу (правило
  // GitHub: события от GITHUB_TOKEN, кроме workflow_dispatch/repository_dispatch,
  // новых прогонов не создают). Тег, push'нутый этим токеном, НЕ запустит ни
  // «Release Electron (Windows)», ни «Build Android APK» — сборка просто не
  // начнётся, и релиз останется без инсталлятора и без APK.
  //
  // Поэтому после постановки тегов сборки запускаются ЯВНЫМ вызовом
  // `gh workflow run` (workflow_dispatch — исключение из правила GitHub, оно
  // создаёт прогон всегда). Тот же приём, что и в ручном релизе: сборщик сам
  // берёт тег из `github.ref`.
  const builds = await ensureBuilds(tag, androidTag, { api, log: (m) => console.log(m) });
  if (!builds.ok) {
    const reason = `сборку артефактов запустить не удалось: ${builds.problems.join('; ')}`;
    console.error(reason);
    return { ok: false, stage: 'publish', version, tag, androidTag, reason, builds };
  }

  // Артефакты: ждём инсталлятор и APK (сборка GitHub Actions).
  const assets = await waitForAssets(tag, androidTag, { api, log: (m) => console.log(m) });
  if (assets.error) {
    console.error(`ассеты не собраны: ${assets.error}`);
    return { ok: false, stage: 'publish', version, tag, androidTag, reason: assets.error, builds, assets };
  }
  const rel = api.releaseByTag(tag);
  const url = rel.ok ? rel.url : null;

  const acc = accumulated();
  const report = buildReport({
    version,
    tag,
    androidTag,
    criticalCount: acc.critical.length,
    threshold: policy.autoRelease.criticalUpdatesThreshold,
    plain: acc.plain,
    base: acc.base,
    openPrs: openPullRequests(api),
    artifacts: {
      installer: assets.installer ?? 'не собран',
      apk: assets.apk ?? 'не собран',
      releaseUrl: url,
    },
    acceptanceNote: 'Выкатка на боевой контур выполняется на сервере проекта по тегу (scripts/prod-ops/auto-rollout.sh); приёмка — в его отчёте.',
  });

  // Отчёт — в принятом для проекта канале: текст релиза GitHub + сводка прогона CI.
  const notesFile = tempFile('release-notes.md');
  writeFileSync(notesFile, report + '\n', 'utf8');
  gh(['release', 'edit', tag, '--repo', GH_REPO, '--notes-file', notesFile], { allowFail: true });
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      writeFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n', 'utf8');
    } catch {
      /* сводка CI — необязательна */
    }
  }

  return { ok: true, stage: 'publish', version, tag, androidTag, assets, report, url };
}

/**
 * Живой прогон: идущий или успешный.
 *
 * Отменённый и упавший прогон «живым» не считаем — он артефактов не дал,
 * сборку надо перезапустить.
 */
export function isLiveRun(run) {
  if (!run) return false;
  if (run.status !== 'completed') return true;
  return run.conclusion === 'success';
}

/**
 * Прогон нужного воркфлоу.
 *
 * В REST у прогона `name` — отображаемое имя («Release Electron (Windows)»),
 * а файл воркфлоу лежит в `path` («.github/workflows/release-electron-windows.yml»).
 * Сверяем по файлу, а по имени — только если `path` в ответе нет.
 */
export function isWorkflowRun(run, workflowFile) {
  if (!run) return false;
  if (run.path) return run.path.endsWith(`/${workflowFile}`);
  return run.name === workflowFile;
}

/** Последний прогон по ref (тег или ветка) — с фильтром по воркфлоу. */
export function findRun(ref, api, { workflow = null } = {}) {
  const res = api.workflowRuns({ branch: ref });
  if (!res.ok) return { ok: false, status: res.status, detail: res.detail, run: null };
  const items = res.items.filter((r) => (workflow ? isWorkflowRun(r, workflow) : true));
  return { ok: true, status: 200, detail: '', run: items[0] ?? null };
}

/** Ждём появления прогона по ref (после явного запуска сборки). */
export async function waitForRun(ref, api, { workflow = null, timeoutMs = 120_000, pollMs = 10_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = api.workflowRuns({ branch: ref });
    if (res.ok) {
      const items = res.items.filter((r) => (workflow ? isWorkflowRun(r, workflow) : true));
      if (items.length) return { ok: true, run: items[0] };
    }
    if (Date.now() >= deadline) return { ok: res.ok, run: null, detail: res.ok ? '' : res.detail };
    await sleep(pollMs);
  }
}

/**
 * Сборки по тегу: СНАЧАЛА смотрим, есть ли живой прогон, и только потом запускаем.
 *
 * Почему не «всегда запускаем»: две сборки одного тега перетирают ассеты релиза
 * (ловушка M206) — манифест и инсталлятор могут оказаться от разных сборок.
 * Почему не «никогда не запускаем»: push тега не всегда порождает прогон
 * (M271) — релиз остаётся без инсталлятора и без APK.
 *
 * Режим токена здесь не решает ничего: право решает у GitHub, а не у нас.
 */
export async function ensureBuilds(tag, androidTag, { api = createApi(), timeoutMs = 120_000, pollMs = 10_000, log = () => {} } = {}) {
  const targets = [
    { workflow: 'release-electron-windows.yml', ref: tag, kind: 'инсталлятор' },
    { workflow: 'android-apk-build.yml', ref: androidTag, kind: 'APK' },
  ];
  const started = [];
  const skipped = [];
  const problems = [];
  for (const t of targets) {
    const found = findRun(t.ref, api, { workflow: t.workflow });
    if (!found.ok) {
      problems.push(`прогоны по ${t.ref} не прочитаны (${found.status ?? 'ошибка'}): ${found.detail}`);
      continue;
    }
    if (found.run && isLiveRun(found.run)) {
      skipped.push(`${t.workflow}@${t.ref} — уже есть живой прогон #${found.run.id} (${found.run.status}/${found.run.conclusion ?? '—'})`);
      log(`${t.kind}: живой прогон уже есть — #${found.run.id} (${found.run.status})`);
      continue;
    }
    const res = api.dispatchWorkflow(t.workflow, t.ref);
    if (!res.ok) {
      problems.push(`запуск ${t.workflow}@${t.ref} не удался (${res.status ?? 'ошибка'}): ${res.detail}`);
      continue;
    }
    started.push(`${t.workflow}@${t.ref}`);
    log(`${t.kind}: сборка запущена по тегу ${t.ref}`);
    const appeared = await waitForRun(t.ref, api, { workflow: t.workflow, timeoutMs, pollMs });
    if (!appeared.run) {
      problems.push(`после запуска прогон ${t.workflow}@${t.ref} не появился за ${Math.round(timeoutMs / 1000)} с — сборка не началась`);
    } else {
      log(`${t.kind}: прогон #${appeared.run.id} (${appeared.run.status})`);
    }
  }
  return { ok: problems.length === 0, started, skipped, problems };
}

/**
 * Ждём ассеты релиза: инсталлятор и APK.
 *
 * Отличие от прежней версии: отказ в доступе (401/403) останавливает ожидание
 * СРАЗУ и с причиной. Прежде `allowFail` превращал отказ токена в 30 минут
 * пустого ожидания, а потом — в падение с непонятным кодом (M272).
 */
export async function waitForAssets(tag, androidTag, { api = createApi(), timeoutMs = 30 * 60_000, pollMs = 20_000, log = () => {} } = {}) {
  const out = { installer: null, manifest: null, apk: null, error: null };
  const deadline = Date.now() + timeoutMs;
  let lastProblem = '';
  let lastLogAt = 0;
  for (;;) {
    const rel = api.releaseByTag(tag);
    if (rel.ok) {
      out.installer = rel.assets.find((n) => /\.exe$/i.test(n)) ?? null;
      out.manifest = rel.assets.find((n) => n === 'latest.yml') ?? null;
    } else if (rel.status === 401 || rel.status === 403) {
      out.error = `токен не даёт доступ к API GitHub (HTTP ${rel.status}) — ждать сборку бессмысленно: ${rel.detail}`;
      return out;
    } else {
      lastProblem = `релиз ${tag}: HTTP ${rel.status ?? 'ошибка'}`;
    }
    const relAndroid = api.releaseByTag(androidTag);
    if (relAndroid.ok) {
      out.apk = relAndroid.assets.find((n) => /\.apk$/i.test(n)) ?? null;
    } else if (relAndroid.status === 401 || relAndroid.status === 403) {
      out.error = `токен не даёт доступ к API GitHub (HTTP ${relAndroid.status}) — ждать сборку бессмысленно: ${relAndroid.detail}`;
      return out;
    } else if (!lastProblem) {
      lastProblem = `релиз ${androidTag}: HTTP ${relAndroid.status ?? 'ошибка'}`;
    }
    if (out.installer && out.apk) return out;
    if (Date.now() - lastLogAt > 60_000) {
      lastLogAt = Date.now();
      log(`жду ассеты: инсталлятор ${out.installer ? 'есть' : 'нет'}, APK ${out.apk ? 'есть' : 'нет'}${lastProblem ? ` (${lastProblem})` : ''}`);
    }
    if (Date.now() >= deadline) {
      const missing = [];
      if (!out.installer) missing.push('инсталлятор');
      if (!out.apk) missing.push('APK');
      out.error = `истекло время ожидания (${Math.round(timeoutMs / 60_000)} мин): не появилось — ${missing.join(', ') || 'ничего'}${lastProblem ? ` (${lastProblem})` : ''}`;
      return out;
    }
    await sleep(pollMs);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const command = args.find((a) => !a.startsWith('-')) ?? 'check';
  const dryRun = args.includes('--dry-run');
  const policy = loadPolicy();

  if (command === 'check') {
    const verdict = evaluate({ policy });
    const acc = accumulated();
    console.log(JSON.stringify({ ...verdict, base: acc.base, criticalSample: acc.critical.slice(0, 10).map((e) => ({ pr: e.pr, subject: e.subject })) }, null, 2));
    return;
  }
  if (command === 'prepare') {
    const res = await prepare({ policy, dryRun });
    console.log(JSON.stringify({ ...res, entry: res.entry ? undefined : undefined }, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }
  if (command === 'publish') {
    const res = await publish({ policy, dryRun });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }
  console.error(`Неизвестная подкоманда: ${command} (доступны: check, prepare, publish)`);
  process.exitCode = 2;
}

if (isMain) {
  main().catch((e) => {
    console.error(String(e.message ?? e));
    process.exit(1);
  });
}
