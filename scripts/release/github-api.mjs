#!/usr/bin/env node
// REST-клиент GitHub для релизных скриптов (`auto-release.mjs`, `release-gate.mjs`).
//
// ПОЧЕМУ REST, А НЕ `gh ... --json`:
// `gh pr list --json` и `gh release view --json` ходят в **GraphQL**, а токен
// авто-релиза — fine-grained PAT (см. `docs/pending/avto-reliz-po-porogu-odnakratnaya-ustanovka.md`).
// GraphQL для fine-grained токенов недоступен: GitHub отвечает `HTTP 401: Bad credentials`.
// Прецедент в проекте — `scripts/prod-ops/fetch-client-artifacts.sh`: digest'ы ассетов
// релиза берутся через `gh api` (REST) с запасным путём через публичный API.
//
// ПОЧЕМУ ДВА ТОКЕНА:
//   - `GH_TOKEN` — пользовательский PAT. Он нужен там, где важно СОБЫТИЕ от
//     пользователя: создание релизного PR и его слияние. События от `GITHUB_TOKEN`
//     не порождают прогонов workflow, поэтому PR, созданный `GITHUB_TOKEN`, не
//     запускает CI — авто-мерж по зелёному CI не сработал бы никогда.
//   - `MATRICA_RELEASE_ACTIONS_TOKEN` — токен с правами Actions (по умолчанию
//     `GITHUB_TOKEN` самого прогона): список прогонов и запуск сборок по тегу
//     (`gh workflow run`). Права Actions у PAT может не быть, а у токена прогона
//     они есть (`permissions: actions: write` в воркфлоу).
//
// Всё, что ниже, ходит в REST и потому работает с обоими токенами.

import { execFileSync } from 'node:child_process';
import { REPO_ROOT } from './release-policy.mjs';

export const REPO = process.env.MATRICA_RELEASE_REPO ?? 'Valstan/MatricaRMZ';

/**
 * Прогон `gh` без исключений: результат всегда с кодом и текстом ошибки.
 *
 * `allowFail: false` — бросить исключение (для шагов, где молчание опаснее падения).
 */
export function makeRunner({ cwd = REPO_ROOT, execFile = execFileSync } = {}) {
  return function run(args, { token = null, allowFail = true } = {}) {
    const env = token ? { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token } : process.env;
    try {
      const out = execFile('gh', args, {
        cwd,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
      });
      return { ok: true, out: String(out).trim(), err: '' };
    } catch (e) {
      if (!allowFail) throw e;
      return { ok: false, out: '', err: String(e.stderr ?? e.message ?? e) };
    }
  };
}

/** HTTP-код из текста ошибки `gh` (`gh: Not Found (HTTP 404)`) — или null. */
export function httpStatus(result) {
  const m = /HTTP (\d{3})/.exec(result?.err ?? '');
  return m ? Number(m[1]) : null;
}

/** Релиз по тегу: имена ассетов и ссылка на страницу. */
export function releaseByTag(tag, { repo = REPO, run, token = null } = {}) {
  const res = run(['api', `repos/${repo}/releases/tags/${tag}`], { token });
  if (!res.ok) return { ok: false, status: httpStatus(res), detail: res.err, assets: [], url: null };
  try {
    const data = JSON.parse(res.out);
    return {
      ok: true,
      status: 200,
      detail: '',
      url: data.html_url ?? null,
      assets: (data.assets ?? []).map((a) => a.name),
    };
  } catch (e) {
    return { ok: false, status: null, detail: `нечитаемый ответ GitHub: ${e.message}`, assets: [], url: null };
  }
}

/** Открытые PR (или по ветке) — для отчёта «что не вошло» и для защиты от двойного PR. */
export function pullRequests({ repo = REPO, run, token = null, state = 'open', head = null } = {}) {
  const params = [`state=${state}`, 'per_page=100'];
  if (head) params.push(`head=${encodeURIComponent(head)}`);
  const res = run(['api', `repos/${repo}/pulls?${params.join('&')}`], { token });
  if (!res.ok) return { ok: false, status: httpStatus(res), detail: res.err, items: [] };
  try {
    const data = JSON.parse(res.out);
    return {
      ok: true,
      status: 200,
      detail: '',
      items: (Array.isArray(data) ? data : []).map((p) => ({ number: p.number, title: p.title })),
    };
  } catch (e) {
    return { ok: false, status: null, detail: `нечитаемый ответ GitHub: ${e.message}`, items: [] };
  }
}

/**
 * Прогоны workflow. Поля REST: `name` (имя воркфлоу!), `status`, `conclusion`,
 * `head_branch`, `event`. Внимание: в GraphQL это было бы `workflowName` —
 * путаница снимает исключение собственного воркфлоу в проверке CI.
 */
export function workflowRuns({ repo = REPO, run, token = null, event = null, branch = null, headSha = null, perPage = 100 } = {}) {
  const params = [`per_page=${perPage}`];
  if (event) params.push(`event=${event}`);
  if (branch) params.push(`branch=${encodeURIComponent(branch)}`);
  if (headSha) params.push(`head_sha=${headSha}`);
  const res = run(['api', `repos/${repo}/actions/runs?${params.join('&')}`], { token });
  if (!res.ok) return { ok: false, status: httpStatus(res), detail: res.err, items: [] };
  try {
    const data = JSON.parse(res.out);
    return {
      ok: true,
      status: 200,
      detail: '',
      items: (data.workflow_runs ?? []).map((r) => ({
        id: r.id,
        // `name` — отображаемое имя воркфлоу («Release Electron (Windows)»),
        // `path` — файл воркфлоу («.github/workflows/release-electron-windows.yml»).
        // В GraphQL это было бы `workflowName` — путаница снимает исключение
        // собственного воркфлоу в проверке CI.
        name: r.name,
        path: r.path ?? null,
        status: r.status,
        conclusion: r.conclusion,
        headBranch: r.head_branch,
        event: r.event,
      })),
    };
  } catch (e) {
    return { ok: false, status: null, detail: `нечитаемый ответ GitHub: ${e.message}`, items: [] };
  }
}

/**
 * Явный запуск сборки по тегу (`workflow_dispatch` — единственное событие,
 * которое создаёт прогон даже от `GITHUB_TOKEN`).
 */
export function dispatchWorkflow({ repo = REPO, run, token = null, workflow, ref }) {
  const res = run(['workflow', 'run', workflow, '--repo', repo, '--ref', ref], { token });
  if (!res.ok) return { ok: false, status: httpStatus(res), detail: res.err };
  return { ok: true, status: 0, detail: `${workflow}@${ref}` };
}

/**
 * Готовый клиент для релизных скриптов.
 *
 * `actionsToken` — токен с правами Actions (список прогонов и запуск сборок);
 * если он не задан, используется `GH_TOKEN`.
 */
export function createApi({ repo = REPO, cwd = REPO_ROOT, run = null, actionsToken = process.env.MATRICA_RELEASE_ACTIONS_TOKEN ?? null } = {}) {
  const runner = run ?? makeRunner({ cwd });
  const api = {
    repo,
    run: runner,
    actionsToken,
    releaseByTag: (tag) => releaseByTag(tag, { repo, run: runner }),
    pullRequests: (opts = {}) => pullRequests({ repo, run: runner, ...opts }),
    workflowRuns: (opts = {}) => workflowRuns({ repo, run: runner, token: actionsToken, ...opts }),
    dispatchWorkflow: (workflow, ref) => dispatchWorkflow({ repo, run: runner, token: actionsToken, workflow, ref }),
  };
  return api;
}
