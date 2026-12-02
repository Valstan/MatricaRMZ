#!/usr/bin/env node
/* eslint-disable no-console */
// Страховки перед релизом: собирает вердикт «можно выпускать / нельзя и почему».
//
// Каждая страховка возвращает честный результат: зелёная — с доказательством,
// красная — с причиной. Красная страховка = релиз не идёт; причина попадает
// в отчёт (критерий приёмки #512). Ни одна страховка не «молчит»: неизвестное
// состояние считается красным (fail-closed) — иначе гейт был бы декорацией.
//
// Проверки (все обязательны, если не выключены политикой):
//   1. ci-green       — CI на текущем head'е main зелёный;
//   2. invariant      — «функциональность не убывает»: снимок возможностей;
//   3. threshold      — накопилось достаточно критических обновлений;
//   4. brake          — авто-релиз не выключен владельцем;
//   5. daily-cap      — не больше N авто-релизов за сутки;
//   6. confirmation   — первый авто-релиз требует подтверждения человека.
//
//   node scripts/release/release-gate.mjs            # вердикт, человекочитаемо
//   node scripts/release/release-gate.mjs --json     # машинно (для CI)

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadPolicy, ruleOf, REPO_ROOT } from './release-policy.mjs';
import { collectMergedPrs, lastReleaseTag } from './critical-updates.mjs';
import { buildSnapshot, diffSnapshots, materializeRef, sanctionedRemovals } from './capability-snapshot.mjs';

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

const GH_REPO = process.env.MATRICA_RELEASE_REPO ?? 'Valstan/MatricaRMZ';

/**
 * Воркфлоу самого авто-релиза: его собственный прогон не считается проверкой CI
 * для его же страховок (см. checkCiGreen). Список — точечный: остальные воркфлоу
 * учитываются как обычно.
 */
const SELF_WORKFLOW_NAMES = ['Auto release (by threshold)'];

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
    throw new Error(`git ${args.join(' ')} не отработал: ${e.stderr ? String(e.stderr).trim() : e.message}`);
  }
}

function gh(args, { allowFail = true } = {}) {
  try {
    return execFileSync('gh', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    if (allowFail) return null;
    throw e;
  }
}

/** Текущий коммит ветки (head). */
export function headSha() {
  return (git(['rev-parse', 'HEAD']) ?? '').trim();
}

/** Сколько релизных тегов поставлено сегодня (по дате коммита тега). */
export function releasesToday() {
  const out = git(['for-each-ref', '--format=%(refname:short) %(creatordate:short)', 'refs/tags/v*'], {
    allowFail: true,
  });
  if (!out) return 0;
  const today = new Date().toISOString().slice(0, 10);
  return out
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length === 2 && parts[1] === today).length;
}

/** Страховка 1: CI на текущем head'е зелёный. */
export function checkCiGreen({ excludeWorkflows = SELF_WORKFLOW_NAMES } = {}) {
  const sha = headSha();
  const raw = gh(['run', 'list', '--repo', GH_REPO, '--commit', sha, '--limit', '20', '--json', 'conclusion,status,workflowName,url']);
  if (raw === null) {
    return { id: 'ci-green', ok: false, detail: 'gh не отработал (нет сети или нет авторизации) — состояние CI неизвестно, считаем красным' };
  }
  let runs = [];
  try {
    runs = JSON.parse(raw);
  } catch {
    return { id: 'ci-green', ok: false, detail: 'gh вернул нечитаемый ответ — состояние CI неизвестно, считаем красным' };
  }
  // Свой собственный прогон (воркфлоу «Auto release») из проверки исключается:
  // он идёт на том же коммите и в этот момент ещё не завершён — без исключения
  // страховка всегда была бы красной, и релиз не выходил бы НИКОГДА.
  const excluded = new Set(excludeWorkflows);
  runs = runs.filter((r) => !excluded.has(r.workflowName));
  if (!runs.length) {
    return { id: 'ci-green', ok: false, detail: `для коммита ${sha.slice(0, 12)} проверки ещё не зарегистрированы (нет ни одного прогона CI)` };
  }
  const pending = runs.filter((r) => r.status !== 'completed');
  if (pending.length > 0) {
    return {
      id: 'ci-green',
      ok: false,
      detail: `проверки ещё идут: ${pending.map((r) => r.workflowName).join(', ')}`,
    };
  }
  const failed = runs.filter((r) => r.conclusion !== 'success');
  if (failed.length > 0) {
    return {
      id: 'ci-green',
      ok: false,
      detail: `красные проверки: ${failed.map((r) => `${r.workflowName} (${r.conclusion})`).join(', ')}`,
    };
  }
  return { id: 'ci-green', ok: true, detail: `зелёные проверки: ${runs.map((r) => r.workflowName).join(', ')}` };
}

/**
 * Страховка 2: инвариант «функциональность не убывает».
 * «До» — снимок возможностей предыдущего релиза; «после» — текущее дерево.
 */
export function checkInvariant(policy) {
  const reportsDir = policy.autoRelease?.reportsDir ?? 'docs/releases';
  const tag = lastReleaseTag();
  if (!tag) {
    return { id: 'invariant', ok: false, detail: 'не найден релизный тег — не с чем сравнивать снимок возможностей' };
  }
  const version = tag.replace(/^v/, '');
  const beforePath = join(REPO_ROOT, reportsDir, `capabilities-${version}.json`);
  if (!existsSync(beforePath)) {
    return {
      id: 'invariant',
      ok: false,
      detail: `нет снимка возможностей предыдущего релиза (${reportsDir}/capabilities-${version}.json) — «до/после» не приложен`,
    };
  }
  const before = JSON.parse(readFileSync(beforePath, 'utf8'));
  const after = buildSnapshot({ root: REPO_ROOT });
  const sanctionedMap = sanctionedRemovals(policy);
  const { lost, sanctioned, added } = diffSnapshots(before, after, new Set(sanctionedMap.keys()));
  if (lost.length > 0) {
    return {
      id: 'invariant',
      ok: false,
      detail: `функциональность убыла: исчезло возможностей — ${lost.length} (${lost.slice(0, 5).join(', ')}${lost.length > 5 ? ', …' : ''})`,
      lost,
    };
  }
  const sanctionedNote = sanctioned.length
    ? `; снято по решению владельца: ${sanctioned.join(', ')}`
    : '';
  return {
    id: 'invariant',
    ok: true,
    detail: `возможностей до ${before.capabilities?.length ?? 0}, после ${after.count}, потеряно 0, добавлено ${added.length}${sanctionedNote}`,
  };
}

/** Страховка 3: накопилось ли достаточно критических обновлений. */
export function checkThreshold(policy) {
  const rule = ruleOf(policy);
  const threshold = policy.autoRelease.criticalUpdatesThreshold;
  const { base, entries } = collectMergedPrs({});
  const critical = entries.filter((e) => e.critical);
  const ok = critical.length >= threshold;
  return {
    id: 'threshold',
    ok,
    detail: ok
      ? `критических обновлений ${critical.length} ≥ порога ${threshold} (отсчёт от ${base ?? 'начала истории'})`
      : `критических обновлений ${critical.length} < порога ${threshold} — ждём дальше (отсчёт от ${base ?? 'начала истории'})`,
    criticalCount: critical.length,
    threshold,
    base,
    critical,
  };
}

/** Страховка 4: тормоз (главный выключатель авто-релизов). */
export function checkBrake(policy) {
  const enabled = policy.autoRelease.enabled === true;
  return {
    id: 'brake',
    ok: enabled,
    detail: enabled
      ? 'тормоз не включён — авто-релиз разрешён'
      : 'тормоз включён (autoRelease.enabled = false) — авто-релиз не идёт',
  };
}

/** Страховка 5: потолок авто-релизов за сутки. */
export function checkDailyCap(policy) {
  const cap = policy.autoRelease.maxReleasesPerDay;
  const today = releasesToday();
  if (!Number.isInteger(cap) || cap < 1) {
    return { id: 'daily-cap', ok: true, detail: 'потолок авто-релизов за сутки не задан — ограничение выключено' };
  }
  return {
    id: 'daily-cap',
    ok: today < cap,
    detail: `релизов за сегодня ${today}, потолок ${cap}`,
  };
}

/** Страховка 6: первый авто-релиз — с подтверждением человека. */
export function checkConfirmation(policy) {
  const needs = policy.autoRelease.requireHumanConfirmation === true;
  return {
    id: 'confirmation',
    ok: true, // это не блокирующая страховка, а режим запуска
    needsHuman: needs,
    detail: needs
      ? 'первый авто-релиз — с подтверждением человека: релизный PR будет создан черновиком и ждёт владельца'
      : 'подтверждение человека не требуется — релиз идёт сам',
  };
}

/**
 * Полный вердикт.
 * @param {{phase?: 'check'|'prepare'|'publish'}} opts
 */
export function evaluate({ policy = loadPolicy() } = {}) {
  const checks = [];
  const safeguards = policy.safeguards ?? {};

  checks.push(checkBrake(policy));

  if (safeguards.requireCiGreen !== false) checks.push(checkCiGreen());
  if (safeguards.requireCapabilitySnapshot !== false) checks.push(checkInvariant(policy));
  checks.push(checkThreshold(policy));
  checks.push(checkDailyCap(policy));
  const confirmation = checkConfirmation(policy);
  checks.push(confirmation);

  const blocking = checks.filter((c) => c.ok === false);
  const threshold = checks.find((c) => c.id === 'threshold');

  let verdict;
  if (!checks.find((c) => c.id === 'brake').ok) {
    verdict = 'stopped-by-brake';
  } else if (blocking.length > 0) {
    verdict = 'blocked';
  } else if (!threshold?.ok) {
    verdict = 'waiting-threshold';
  } else if (confirmation.needsHuman) {
    verdict = 'needs-human';
  } else {
    verdict = 'ready';
  }

  return {
    verdict,
    release: verdict === 'ready' || verdict === 'needs-human',
    criticalUpdates: threshold?.criticalCount ?? 0,
    threshold: threshold?.threshold ?? null,
    base: threshold?.base ?? null,
    needsHuman: confirmation.needsHuman === true,
    checks: checks.map(({ lost, ...rest }) => rest),
    reasons: blocking.map((c) => `${c.id}: ${c.detail}`),
  };
}

function printVerdict(v) {
  const labels = {
    ready: 'РЕЛИЗ МОЖНО ВЫПУСКАТЬ',
    'needs-human': 'РЕЛИЗ ГОТОВ, НО НУЖНО ПОДТВЕРЖДЕНИЕ ЧЕЛОВЕКА',
    'waiting-threshold': 'ЖДЁМ ПОРОГ',
    blocked: 'РЕЛИЗ НЕ ИДЁТ — СТРАХОВКА КРАСНАЯ',
    'stopped-by-brake': 'РЕЛИЗ НЕ ИДЁТ — ТОРМОЗ ВКЛЮЧЁН',
  };
  console.log(`Вердикт: ${labels[v.verdict] ?? v.verdict}`);
  console.log(`Критических обновлений накоплено: ${v.criticalUpdates} (порог ${v.threshold}, отсчёт от ${v.base ?? '—'})`);
  console.log('Страховки:');
  for (const c of v.checks) {
    const mark = c.ok === false ? 'КРАСНАЯ' : 'зелёная';
    console.log(`  [${mark}] ${c.id}: ${c.detail}`);
  }
  if (v.reasons.length > 0) {
    console.log('Причины, по которым релиз не идёт:');
    for (const r of v.reasons) console.log(`  - ${r}`);
  }
}

if (isMain) {
  try {
    const v = evaluate();
    if (process.argv.includes('--json')) console.log(JSON.stringify(v, null, 2));
    else printVerdict(v);
    // Код возврата: 0 — можно выпускать (или ждём порога), 1 — красная страховка.
    process.exit(v.verdict === 'blocked' || v.verdict === 'stopped-by-brake' ? 1 : 0);
  } catch (e) {
    console.error(String(e.message ?? e));
    process.exit(2);
  }
}
