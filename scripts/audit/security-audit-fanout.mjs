#!/usr/bin/env node
/**
 * Обезличенный скелет веерного security-аудита: plan → merge → refute → coverage.
 *
 * Проект-нейтральный: пути и поверхности лежат в конфиге, скрипт их не знает.
 * Назначение — покрытие воспроизводимо: отчёт о покрытии печатается из артефактов
 * прогона, а не из памяти агента (brain #293: «чисто» не отличить от «не заглядывали»).
 *
 *   node scripts/audit/security-audit-fanout.mjs plan     --config <config.json> --out <dir>
 *   node scripts/audit/security-audit-fanout.mjs merge    --dir <dir>
 *   node scripts/audit/security-audit-fanout.mjs refute   --dir <dir> [--refuters 2] [--needed 2]
 *   node scripts/audit/security-audit-fanout.mjs coverage --dir <dir> [--format md|text]
 *   node scripts/audit/security-audit-fanout.mjs selftest
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const MODELS = {
  a: 'Неаутентифицированный внешний: что достижимо без токена — открытые роуты, дефолтные креды, дебаг-эндпоинты, утечка сведений в ошибках и ответах.',
  b: 'Аутентифицированный злоумышленник-оператор: IDOR, подъём привилегий, обход RBAC, mass assignment, чтение чужих данных через списки, поиск, экспорт.',
  c: 'Скомпрометированный клиент: что клиентский код может отправить или вытянуть сверх положенного — каналы синхронизации, массовые операции, подмена атрибуции.',
  d: 'Данные at rest и в транзите: шифрование локальных кэшей, ключи в репозитории и логах, TLS-обвязка, бэкапы.',
  e: 'Supply chain и CI: секреты в workflow, неподписанные артефакты, автообновление без проверки целостности, протухание токенов.',
  f: 'Инфраструктура: слушающие порты наружу, дефолты firewall, systemd-юниты под лишними правами, заголовки nginx.',
};

const FINDING_CONTRACT = [
  'Контракт находки (в ответе агента — массив findings):',
  '{ "id": "F-<NNN>", "title": "...", "file": "path/to/file.ts", "line": 123,',
  '  "severity": "critical|high|medium|low", "exploit_class": "<короткий класс: unauth|idor|path-traversal|secret-leak|rbac-bypass|ssrf|injection|mass-assignment|spoofing|tls|supply-chain|privilege>",',
  '  "exploit_path": "<как именно: кто → что → какой код/роут → что получает>",',
  '  "evidence": "<цитата кода или факт из конфига>", "recommendation": "<что сделать>" }',
  '',
  'Плюс по измерению — что реально смотрел:',
  '{ "dimension": "<key>", "reviewed_paths": ["<путь, который открыл>"],',
  '  "not_reviewed": [{ "path": "<путь>", "reason": "<почему не смотрел>" }],',
  '  "findings": [ ... ] }',
  '',
  'Правила ответа:',
  '- только чтение кода и конфигов: прод не бить, эксплойты не запускать, файлы не менять;',
  '- находка без факта (file:line) не считается находкой — пиши «мнение» и не включай в findings;',
  '- молчаливый пропуск хуже отсутствия находки: не просмотренный путь пиши в not_reviewed с причиной;',
  '- severity по эксплуатируемости, а не по «страшности»: недостижимый код — не critical.',
].join('\n');

const REFUTE_CONTRACT = [
  'Ты скептик. Твоя задача — ОПРОВЕРГНУТЬ находку, а не подтвердить её.',
  'Подтверждай только с цитатой кода (file:line).',
  'Вердикт:',
  '{ "finding_id": "<id>", "verdicts": [ { "refuted": true|false|null, "why": "<почему>", "citation": "<file:line>" } ] }',
  '',
  'refuted: true — эксплойт не работает (гейт выше по стеку / путь недостижим / мёртвый код / требует прав, которых нет).',
  'refuted: false — находка держится (цитата обязательна).',
  'refuted: null — не смог ответить (нет доступа, не нашёл) — это «мёртвый» вердикт, его перепрогоняют, а не считают за опровержение.',
  'При неуверенности по умолчанию refuted: true.',
].join('\n');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, data) => writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8');

function dedupKey(finding) {
  const file = String(finding.file ?? '')
    .trim()
    .toLowerCase();
  const exploit = String(finding.exploit_class ?? '')
    .trim()
    .toLowerCase();
  return `${file}::${exploit}`;
}

function renderPrompt(dimension, config) {
  const lines = [
    `# Измерение: ${dimension.key} (модель угроз ${dimension.model})`,
    '',
    `**Вопрос измерения:** ${dimension.title}`,
    '',
    `**Модель угроз:** ${MODELS[dimension.model] ?? dimension.model}`,
    '',
    '**Поверхности к обходу (план покрытия):**',
    ...dimension.paths.map((p) => `- ${p}`),
    '',
    dimension.focus ? `**Фокус:** ${dimension.focus}` : '',
    '',
    FINDING_CONTRACT,
    '',
    '**Границы:** прод не трогать, файлы не менять, эксплойты не запускать. Только чтение.',
    `**Конфиг прогона:** ${config.audit?.configPath ?? '—'}`,
  ];
  return `${lines.filter((l) => l !== '').join('\n')}\n`;
}

function renderRefutePrompt(finding) {
  return [
    `# Оппровержение находки ${finding.id}`,
    '',
    `**Находка:** ${finding.title}`,
    `**Файл:** ${finding.file}${finding.line ? `:${finding.line}` : ''}`,
    `**Класс:** ${finding.exploit_class}`,
    `**Путь эксплуатации:** ${finding.exploit_path}`,
    '',
    REFUTE_CONTRACT,
  ].join('\n');
}

function cmdPlan(args) {
  if (!args.config || !args.out) fail('plan: нужны --config и --out');
  const config = readJson(resolve(args.config));
  config.audit = { ...(config.audit ?? {}), configPath: args.config };
  const dir = resolve(args.out);
  const promptsDir = join(dir, 'prompts');
  mkdirSync(promptsDir, { recursive: true });
  const dimensions = config.dimensions.map((dimension) => {
    writeFileSync(join(promptsDir, `${dimension.key}.md`), renderPrompt(dimension, config), 'utf8');
    return {
      key: dimension.key,
      model: dimension.model,
      title: dimension.title,
      paths: dimension.paths,
      prompt: `prompts/${dimension.key}.md`,
    };
  });
  writeJson(join(dir, 'plan.json'), { audit: config.audit ?? {}, dimensions });
  console.log(`план: ${dimensions.length} измерений, промпты → ${promptsDir}`);
}

function readDimensionResults(dir) {
  const findingsDir = join(dir, 'findings');
  if (!existsSync(findingsDir)) return [];
  return readdirSync(findingsDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => readJson(join(findingsDir, f)));
}

function cmdMerge(args) {
  if (!args.dir) fail('merge: нужен --dir');
  const dir = resolve(args.dir);
  const results = readDimensionResults(dir);
  const raw = [];
  for (const result of results) {
    for (const finding of result.findings ?? []) {
      raw.push({ ...finding, dimension: result.dimension ?? null });
    }
  }
  const byKey = new Map();
  for (const finding of raw) {
    const key = dedupKey(finding);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...finding, duplicates: 0 });
    } else {
      existing.duplicates += 1;
      if (!existing.cross_references) existing.cross_references = [];
      if (finding.dimension) existing.cross_references.push(finding.dimension);
    }
  }
  const findings = [...byKey.values()];
  writeJson(join(dir, 'findings.raw.json'), { rawCount: raw.length, findings: raw });
  writeJson(join(dir, 'findings.unique.json'), {
    rawCount: raw.length,
    uniqueCount: findings.length,
    findings,
  });
  writeJson(join(dir, 'dimensions-status.json'), {
    dimensions: results.map((r) => ({
      dimension: r.dimension ?? null,
      reviewed_paths: r.reviewed_paths ?? [],
      not_reviewed: r.not_reviewed ?? [],
      findings: (r.findings ?? []).length,
    })),
  });
  console.log(`находки: сырых ${raw.length}, уникальных ${findings.length}`);
}

function cmdRefute(args) {
  if (!args.dir) fail('refute: нужен --dir');
  const dir = resolve(args.dir);
  const refuters = Number(args.refuters ?? 2);
  const needed = Number(args.needed ?? 2);
  const uniquePath = join(dir, 'findings.unique.json');
  if (!existsSync(uniquePath)) fail('refute: сначала merge');
  const unique = readJson(uniquePath);
  const promptsDir = join(dir, 'prompts', 'refute');
  mkdirSync(promptsDir, { recursive: true });
  for (const finding of unique.findings) {
    writeFileSync(join(promptsDir, `${finding.id}.md`), renderRefutePrompt(finding), 'utf8');
  }
  const buckets = { confirmed: [], refuted: [], dead: [], unchecked: [] };
  for (const finding of unique.findings) {
    const path = join(dir, 'refutations', `${finding.id}.json`);
    if (!existsSync(path)) {
      buckets.unchecked.push(finding.id);
      continue;
    }
    const verdicts = readJson(path).verdicts ?? [];
    const refuting = verdicts.filter((v) => v.refuted === true).length;
    const holding = verdicts.filter((v) => v.refuted === false).length;
    const dead = verdicts.filter((v) => v.refuted === null || v.refuted === undefined).length;
    if (holding >= needed) buckets.confirmed.push(finding.id);
    else if (refuting >= needed) buckets.refuted.push(finding.id);
    else buckets.dead.push(finding.id);
    finding.verdicts = { refuting, holding, dead };
  }
  const total =
    buckets.confirmed.length +
    buckets.refuted.length +
    buckets.dead.length +
    buckets.unchecked.length;
  writeJson(join(dir, 'verdicts.json'), { refuters, needed, ...buckets, total });
  console.log(
    `вердикты: подтверждено ${buckets.confirmed.length}, опровергнуто ${buckets.refuted.length}, мёртвых ${buckets.dead.length}, не проверено ${buckets.unchecked.length} (нужно ${needed} из ${refuters})`,
  );
  if (total !== unique.uniqueCount) {
    fail(`G98: уникальных ${unique.uniqueCount}, а в buckets ${total} — находка потеряна`);
  }
  console.log(
    `G98: ${unique.uniqueCount} = ${buckets.confirmed.length} + ${buckets.refuted.length} + ${buckets.dead.length} + ${buckets.unchecked.length}`,
  );
}

function dimensionStatus(dimension, result) {
  const planned = new Set(dimension.paths);
  const reviewed = new Set(result?.reviewed_paths ?? []);
  const notReviewed = result?.not_reviewed ?? [];
  const reviewedPlanned = [...planned].filter((p) => reviewed.has(p));
  const missed = [...planned].filter((p) => !reviewed.has(p));
  const reasons = notReviewed.filter((entry) => entry?.path && entry?.reason);
  let status;
  if (!result) status = 'failed';
  else if (missed.length === 0 && planned.size > 0) status = 'covered';
  else if (reviewedPlanned.length > 0) status = 'partial';
  else status = 'skipped';
  return {
    key: dimension.key,
    model: dimension.model,
    title: dimension.title,
    status,
    planned: planned.size,
    reviewed: reviewedPlanned.length,
    missed,
    reasons,
    findings: Array.isArray(result?.findings) ? result.findings.length : 0,
  };
}

function cmdCoverage(args) {
  if (!args.dir) fail('coverage: нужен --dir');
  const dir = resolve(args.dir);
  const planPath = join(dir, 'plan.json');
  if (!existsSync(planPath)) fail('coverage: сначала plan');
  const plan = readJson(planPath);
  const results = readDimensionResults(dir);
  const byDimension = new Map(results.map((r) => [r.dimension, r]));
  const statuses = plan.dimensions.map((dimension) =>
    dimensionStatus(dimension, byDimension.get(dimension.key) ?? null),
  );

  const plannedPaths = new Set();
  for (const dimension of plan.dimensions) for (const p of dimension.paths) plannedPaths.add(p);
  const reviewedPaths = new Set();
  for (const result of results) for (const p of result.reviewed_paths ?? []) reviewedPaths.add(p);
  const reviewedPlanned = [...plannedPaths].filter((p) => reviewedPaths.has(p));
  const missedPlanned = [...plannedPaths].filter((p) => !reviewedPaths.has(p));

  const done = statuses.filter((s) => s.status === 'covered');
  const partial = statuses.filter((s) => s.status === 'partial');
  const failed = statuses.filter((s) => s.status === 'failed' || s.status === 'skipped');
  const unexplained = [...partial, ...failed].filter((s) => s.reasons.length === 0);

  const report = {
    audit: plan.audit ?? {},
    totals: {
      dimensions_planned: plan.dimensions.length,
      dimensions_covered: done.length,
      dimensions_partial: partial.length,
      dimensions_failed: failed.length,
      paths_planned: plannedPaths.size,
      paths_reviewed: reviewedPlanned.length,
    },
    dimensions_done: done.map((s) => s.key),
    dimensions_failed: failed.map((s) => s.key),
    dimensions_partial: partial.map((s) => s.key),
    unexplained,
    missed_paths: missedPlanned,
    statuses,
  };
  const verdictsPath = join(dir, 'verdicts.json');
  if (existsSync(verdictsPath)) {
    const verdicts = readJson(verdictsPath);
    report.verdicts = {
      refuters: verdicts.refuters,
      needed: verdicts.needed,
      confirmed: verdicts.confirmed.length,
      refuted: verdicts.refuted.length,
      dead: verdicts.dead.length,
      unchecked: verdicts.unchecked.length,
      total: verdicts.total,
    };
  }
  writeJson(join(dir, 'coverage.json'), report);

  const format = args.format ?? 'md';
  if (format === 'json') {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const text = renderCoverageText(report, format);
    writeFileSync(join(dir, 'coverage.md'), `${text}\n`, 'utf8');
    console.log(text);
  }
  if (unexplained.length > 0) {
    throw new Error(
      `непокрытое измерение без причины: ${unexplained.map((s) => s.key).join(', ')} — «чисто» не отличить от «не заглядывали»`,
    );
  }
}

function renderCoverageText(report, format) {
  const { totals } = report;
  const lines = [];
  const md = format === 'md';
  lines.push(md ? '# Отчёт о покрытии' : 'Отчёт о покрытии');
  lines.push('');
  lines.push(
    md
      ? `**Покрытие:** ${totals.paths_reviewed} из ${totals.paths_planned} путей · измерения: ${totals.dimensions_covered} из ${totals.dimensions_planned} покрыты полностью, ${totals.dimensions_partial} частично, ${totals.dimensions_failed} не покрыты.`
      : `Покрытие: ${totals.paths_reviewed} из ${totals.paths_planned} путей; измерений покрыто ${totals.dimensions_covered} из ${totals.dimensions_planned}`,
  );
  lines.push('');
  lines.push(
    md
      ? '| Измерение | Модель | Статус | Пути | Находок |'
      : 'Измерение · модель · статус · пути · находок',
  );
  if (md) lines.push('|---|---|---|---|---|');
  for (const s of report.statuses) {
    const cell = `${s.reviewed}/${s.planned}`;
    lines.push(
      md
        ? `| ${s.key} | ${s.model} | ${s.status} | ${cell} | ${s.findings} |`
        : `${s.key} · ${s.model} · ${s.status} · ${cell} · находок ${s.findings}`,
    );
  }
  lines.push('');
  lines.push(md ? '**dimensions_done:**' : 'dimensions_done:');
  lines.push(report.dimensions_done.length ? report.dimensions_done.join(', ') : '—');
  lines.push(md ? '**dimensions_failed:**' : 'dimensions_failed:');
  lines.push(report.dimensions_failed.length ? report.dimensions_failed.join(', ') : '—');
  if (report.dimensions_partial.length) {
    lines.push(md ? '**dimensions_partial:**' : 'dimensions_partial:');
    lines.push(report.dimensions_partial.join(', '));
  }
  if (report.verdicts) {
    const v = report.verdicts;
    lines.push('');
    lines.push(
      md
        ? `**Фаза опровержения:** подтверждено ${v.confirmed}, опровергнуто ${v.refuted}, мёртвых вердиктов ${v.dead}, не проверено скептиками ${v.unchecked} (порог: ${v.needed} из ${v.refuters}).`
        : `Фаза опровержения: подтверждено ${v.confirmed}, опровергнуто ${v.refuted}, мёртвых ${v.dead}, не проверено ${v.unchecked} (порог ${v.needed} из ${v.refuters})`,
    );
  }
  lines.push('');
  lines.push(md ? '## Не смотрели и почему' : 'Не смотрели и почему:');
  const reasons = [];
  for (const s of report.statuses) {
    for (const reason of s.reasons)
      reasons.push(`- ${reason.path} — ${reason.reason} (измерение ${s.key})`);
    if (s.missed.length && s.reasons.length === 0) {
      reasons.push(`- ${s.missed.join(', ')} — причина не названа (измерение ${s.key})`);
    }
  }
  lines.push(reasons.length ? reasons.join('\n') : '- ничего не пропущено');
  if (report.missed_paths.length) {
    lines.push('');
    lines.push(md ? '**Пути вне покрытия:**' : 'Пути вне покрытия:');
    lines.push(report.missed_paths.map((p) => `- ${p}`).join('\n'));
  }
  return lines.join('\n');
}

function cmdSynthesis(args) {
  if (!args.dir) fail('synthesis: нужен --dir');
  const dir = resolve(args.dir);
  const unique = readJson(join(dir, 'findings.unique.json'));
  const verdictsPath = join(dir, 'verdicts.json');
  const verdicts = existsSync(verdictsPath) ? readJson(verdictsPath) : null;
  const state = new Map();
  if (verdicts) {
    for (const id of verdicts.confirmed) state.set(id, 'подтверждена');
    for (const id of verdicts.refuted) state.set(id, 'опровергнута');
    for (const id of verdicts.dead) state.set(id, 'мёртвый вердикт');
    for (const id of verdicts.unchecked) state.set(id, 'не проверена скептиками');
  }
  const order = { critical: 0, high: 1, medium: 2, low: 3 };
  const findings = [...unique.findings].sort(
    (a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9) || a.id.localeCompare(b.id),
  );
  const lines = [];
  lines.push('# Синтез находок');
  lines.push('');
  lines.push(
    `Сырых находок: ${unique.rawCount}; уникальных (дедуп по файлу и классу эксплойта): ${unique.uniqueCount}.`,
  );
  if (verdicts) {
    lines.push(
      `Опровержение (порог ${verdicts.needed} из ${verdicts.refuters}): подтверждено ${verdicts.confirmed.length}, опровергнуто ${verdicts.refuted.length}, мёртвых вердиктов ${verdicts.dead.length}, не проверено ${verdicts.unchecked.length}.`,
    );
  }
  lines.push('');
  lines.push('| Находка | Критичность | Измерение | Место | Вердикт | Суть |');
  lines.push('|---|---|---|---|---|---|');
  for (const finding of findings) {
    lines.push(
      `| ${finding.id} | ${finding.severity} | ${finding.dimension ?? '—'} | ${finding.file}:${finding.line ?? '—'} | ${state.get(finding.id) ?? '—'} | ${finding.title} |`,
    );
  }
  lines.push('');
  lines.push('## Подробности');
  for (const finding of findings) {
    lines.push('');
    lines.push(`### ${finding.id} — ${finding.title}`);
    lines.push('');
    lines.push(
      `- **Критичность:** ${finding.severity} · **класс:** ${finding.exploit_class ?? '—'} · **вердикт:** ${state.get(finding.id) ?? '—'}`,
    );
    lines.push(`- **Место:** \`${finding.file}\`:${finding.line ?? '—'}`);
    if (finding.baseline) lines.push(`- **Связь с базой (June-аудит):** ${finding.baseline}`);
    lines.push(`- **Путь эксплуатации:** ${finding.exploit_path ?? '—'}`);
    lines.push(`- **Доказательство:** ${finding.evidence ?? '—'}`);
    lines.push(`- **Что делать:** ${finding.recommendation ?? '—'}`);
  }
  writeFileSync(join(dir, 'findings.md'), `${lines.join('\n')}\n`, 'utf8');
  console.log(`синтез: ${findings.length} находок → findings.md`);
}

function cmdSelftest() {
  const dir = join(tmpdir(), `security-audit-selftest-${process.pid}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const configPath = join(dir, 'config.json');
  writeJson(configPath, {
    audit: { id: 'selftest', title: 'самотест', date: '1970-01-01' },
    dimensions: [
      { key: 'dim-a', model: 'a', title: 'первое', paths: ['src/a.ts', 'src/b.ts'] },
      { key: 'dim-b', model: 'b', title: 'второе', paths: ['src/c.ts'] },
    ],
  });
  cmdPlan({ config: configPath, out: dir });
  mkdirSync(join(dir, 'findings'), { recursive: true });
  writeJson(join(dir, 'findings', 'dim-a.json'), {
    dimension: 'dim-a',
    reviewed_paths: ['src/a.ts', 'src/b.ts'],
    not_reviewed: [],
    findings: [
      {
        id: 'F-001',
        title: 'находка',
        file: 'src/a.ts',
        line: 1,
        severity: 'high',
        exploit_class: 'idor',
        exploit_path: 'оператор → /x → чужой id',
      },
    ],
  });
  writeJson(join(dir, 'findings', 'dim-b.json'), {
    dimension: 'dim-b',
    reviewed_paths: [],
    not_reviewed: [{ path: 'src/c.ts', reason: 'нет доступа к модулю' }],
    findings: [],
  });
  cmdMerge({ dir });
  const unique = readJson(join(dir, 'findings.unique.json'));
  assert(unique.rawCount === 1 && unique.uniqueCount === 1, 'дедуп сломан');
  mkdirSync(join(dir, 'refutations'), { recursive: true });
  writeJson(join(dir, 'refutations', 'F-001.json'), {
    finding_id: 'F-001',
    verdicts: [
      { refuted: false, why: 'гейта выше нет', citation: 'src/a.ts:1' },
      { refuted: false, why: 'путь достижим', citation: 'src/a.ts:1' },
    ],
  });
  cmdRefute({ dir });
  const verdicts = readJson(join(dir, 'verdicts.json'));
  assert(verdicts.confirmed.length === 1, 'подтверждение сломано');

  cmdCoverage({ dir, format: 'text' });
  const coverage = readJson(join(dir, 'coverage.json'));
  assert(coverage.totals.paths_reviewed === 2, 'покрытие путей считается неверно');
  assert(coverage.totals.paths_planned === 3, 'план путей считается неверно');
  assert(
    coverage.dimensions_done.length === 1 &&
      coverage.dimensions_failed.length === 1 &&
      coverage.dimensions_partial.length === 0,
    'статусы измерений неверны',
  );
  assert(coverage.unexplained.length === 0, 'причина пропуска не подхвачена');

  cmdSynthesis({ dir });
  assert(existsSync(join(dir, 'findings.md')), 'синтез не записал findings.md');

  writeJson(join(dir, 'findings', 'dim-b.json'), {
    dimension: 'dim-b',
    reviewed_paths: [],
    not_reviewed: [],
    findings: [],
  });
  cmdMerge({ dir });
  let failed = false;
  try {
    cmdCoverage({ dir, format: 'text' });
  } catch {
    failed = true;
  }
  assert(failed, 'измерение без причины должно ронять покрытие');
  rmSync(dir, { recursive: true, force: true });
  console.log('selftest: OK');
}

function assert(condition, message) {
  if (!condition) fail(`selftest: ${message}`);
}

function fail(message) {
  console.error(`ошибка: ${message}`);
  process.exit(1);
}

const COMMANDS = {
  plan: cmdPlan,
  merge: cmdMerge,
  refute: cmdRefute,
  coverage: cmdCoverage,
  synthesis: cmdSynthesis,
  selftest: () => cmdSelftest(),
};

const args = parseArgs(process.argv.slice(2));
const command = args._[0];
if (!command || !COMMANDS[command]) {
  console.error(`команда: ${Object.keys(COMMANDS).join(' | ')}`);
  process.exit(1);
}
try {
  COMMANDS[command](args);
} catch (error) {
  console.error(`ошибка: ${error.message}`);
  process.exit(1);
}
