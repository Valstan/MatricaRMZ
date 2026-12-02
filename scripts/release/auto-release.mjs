#!/usr/bin/env node
/* eslint-disable no-console */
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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadPolicy, REPO_ROOT } from './release-policy.mjs';
import { collectMergedPrs, lastReleaseTag } from './critical-updates.mjs';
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

/** Открытые PR на момент релиза — «что не вошло». */
export function openPullRequests() {
  const raw = gh(['pr', 'list', '--repo', GH_REPO, '--state', 'open', '--limit', '100', '--json', 'number,title']);
  if (!raw) return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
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

/** Подготовка релизного PR (шаги 1–3 и 5 канона). */
export async function prepare({ policy, dryRun = false }) {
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
  const existing = gh(['pr', 'list', '--repo', GH_REPO, '--state', 'open', '--head', branch, '--json', 'number,title'], { allowFail: true });
  if (existing) {
    try {
      const list = JSON.parse(existing);
      if (list.length) {
        return { ok: false, stage: 'prepare', verdict, reason: `релизный PR уже открыт: #${list[0].number} ${list[0].title}` };
      }
    } catch {
      /* не смогли разобрать — идём дальше, gh сам скажет */
    }
  }

  // Текст «что нового» — машинный черновик из заголовков слитых PR.
  const subjects = acc.critical.map((e) => e.subject);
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
export async function publish({ policy, dryRun = false }) {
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
  }
  const existingAndroid = git(['rev-parse', '-q', '--verify', `refs/tags/${androidTag}`], { allowFail: true });
  if (!existingAndroid) {
    git(['tag', androidTag]);
    git(['push', 'origin', androidTag]);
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
  const dispatch = dispatchBuilds(tag, androidTag);
  if (!dispatch.ok) {
    const reason = `сборку артефактов запустить не удалось: ${dispatch.detail}`;
    console.error(reason);
    return { ok: false, stage: 'publish', version, tag, androidTag, reason, dispatch };
  }

  // Артефакты: ждём инсталлятор и APK (сборка GitHub Actions).
  const assets = await waitForAssets(tag, androidTag);
  const releaseUrl = gh(['release', 'view', tag, '--repo', GH_REPO, '--json', 'url'], { allowFail: true });
  const url = releaseUrl ? JSON.parse(releaseUrl).url : null;

  const acc = accumulated();
  const report = buildReport({
    version,
    tag,
    androidTag,
    criticalCount: acc.critical.length,
    threshold: policy.autoRelease.criticalUpdatesThreshold,
    plain: acc.plain,
    base: acc.base,
    openPrs: openPullRequests(),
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
 * Явный запуск сборок артефактов по тегу.
 *
 * Нужен только в режиме `GITHUB_TOKEN`: по правилу GitHub события от
 * GITHUB_TOKEN (кроме workflow_dispatch/repository_dispatch) новых прогонов
 * воркфлоу не создают — тег, push'нутый этим токеном, не запустил бы ни
 * «Release Electron (Windows)», ни «Build Android APK», и релиз остался бы
 * без инсталлятора и без APK.
 *
 * `gh workflow run` — это `workflow_dispatch`, исключение из правила: прогон
 * создаётся всегда. Тег при этом на месте: сборщик берёт версию из
 * `github.ref`, а `release-electron-windows.yml` публикует GitHub Release
 * только когда `github.ref` — тег (его шаг «Publish release»).
 *
 * В режиме PAT (`AUTO_RELEASE_TOKEN`) шаг НЕ вызывается: там тег сам запускает
 * сборку, и второй запуск был бы двойной сборкой одного тега (ассеты
 * перетираются — ловушка M206).
 *
 * Android-сборка требует подписи: на теге `android-v*` она падает намеренно,
 * если нет `ANDROID_KEYSTORE_*` (шаг «Require signing key for tag builds»).
 * Это правильное поведение: неподписанный APK планшету не встанет.
 */
export function dispatchBuilds(tag, androidTag, { runner = null } = {}) {
  if (process.env.MATRICA_RELEASE_TOKEN_MODE === 'pat') {
    return { ok: true, started: [], skipped: 'PAT: тег сам запускает сборку, второй запуск не нужен' };
  }
  const targets = [
    { workflow: 'release-electron-windows.yml', ref: tag },
    { workflow: 'android-apk-build.yml', ref: androidTag },
  ];
  const started = [];
  for (const { workflow, ref } of targets) {
    // `runner` подменяет вызов gh — так проверяется решение «запускать или нет»
    // без обращения к GitHub (приёмка идёт в CI, где сети может не быть).
    const out = runner
      ? runner(['workflow', 'run', workflow, '--repo', GH_REPO, '--ref', ref])
      : gh(['workflow', 'run', workflow, '--repo', GH_REPO, '--ref', ref], { allowFail: true });
    if (out === null) {
      return { ok: false, detail: `не удалось запустить ${workflow} (gh не отработал)`, started };
    }
    started.push(`${workflow}@${ref}`);
  }
  return { ok: true, started };
}

/** Ждём ассеты релиза: инсталлятор и APK. */
async function waitForAssets(tag, androidTag, { timeoutMs = 30 * 60_000, pollMs = 20_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  const out = { installer: null, apk: null };
  while (Date.now() < deadline) {
    const rel = gh(['release', 'view', tag, '--repo', GH_REPO, '--json', 'assets'], { allowFail: true });
    if (rel) {
      try {
        const names = (JSON.parse(rel).assets ?? []).map((a) => a.name);
        out.installer = names.find((n) => /\.exe$/i.test(n)) ?? null;
        out.manifest = names.find((n) => n === 'latest.yml') ?? null;
      } catch {
        /* читаем заново */
      }
    }
    const relAndroid = gh(['release', 'view', androidTag, '--repo', GH_REPO, '--json', 'assets'], { allowFail: true });
    if (relAndroid) {
      try {
        const names = (JSON.parse(relAndroid).assets ?? []).map((a) => a.name);
        out.apk = names.find((n) => /\.apk$/i.test(n)) ?? null;
      } catch {
        /* читаем заново */
      }
    }
    if (out.installer && out.apk) return out;
    await sleep(pollMs);
  }
  return out;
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
