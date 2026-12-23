#!/usr/bin/env node
/**
 * Пред-полёт закрытия сессии: контекст + форма служебных файлов памяти.
 *
 * ── Зачем ────────────────────────────────────────────────────────────────
 *
 * Закрытие сессии (`/close_session`, `/close`) — это две разные работы:
 *
 *   1. СМЫСЛОВАЯ — «куда мы шли»: что за нитка, что дальше, что не сделано.
 *      Её делает агент, и она по определению не автоматизируется.
 *   2. МЕХАНИЧЕСКАЯ — собрать контекст, проверить форму документов, убедиться,
 *      что всё запушено. Её можно и нужно делать машиной.
 *
 * Пока вторая часть была ручной, она стоила дороже всего: правила формы
 * живут в стороже `electron-app/src/main/services/docsMemoryLayout.guard.test.ts`,
 * и агент узнаёт о них ТОЛЬКО тогда, когда гейт уже покраснел.
 *
 * Факт из сессии 03.12.2026 (промт КАРМАНА #1086): две правки формы — строка
 * в `COMPLETED.md` длиннее 900 байт и заголовок файла пункта, не совпадающий
 * с текстом ссылки в индексе, — всплыли ПОСЛЕ полного прогона тестов.
 * Цикл «красный гейт → правка → полный прогон заново» стоил ~5 минут и двух
 * прогонов. Тот же дефект ловится здесь за секунды, ДО гейтов.
 *
 * ── Что проверяет `--forms` (зеркало сторожа форм памяти) ─────────────────
 *
 *   • `SESSION_HANDOFF.md` — рабочий размер стикера ≤16 КБ, жёсткий ≤64 КБ;
 *   • `COMPLETED.md` — индекс ≤300 КБ, строка ≤900 байт;
 *   • `PENDING_FOLLOWUPS.md` — индекс ≤100 КБ; за каждой ссылкой стоит файл,
 *     заголовок файла ДОСЛОВНО совпадает с текстом ссылки; каждый файл пункта
 *     есть в индексе; тело пункта ≤50 КБ;
 *   • `GOTCHAS.md` — индекс ≤100 КБ; за каждой ссылкой стоит файл записи,
 *     номер в ссылке совпадает с номером в файле, файл начинается со своего
 *     номера; каждый файл записи есть в индексе;
 *   • `GLOBAL_MODULES.md` — реестр ≤40 КБ и ≤200 строк; каждый путь в нём
 *     существует на диске.
 *
 * Размеры меряются по СОДЕРЖИМОМУ с нормализацией переводов строк (`\r\n` → `\n`),
 * а не по байтам на диске: переводы строк — артефакт платформы, и из-за них
 * один и тот же индекс проходил гейт в CI и падал на машине разработчика.
 *
 * ── Охват ссылок ────────────────────────────────────────────────────────
 *
 * Проверяются относительные ссылки в тех же файлах, формами которых живёт
 * пред-полёт: индексы (handoff, done-индекс, открытые пункты, грабли, реестр)
 * и файлы пунктов/записей (`docs/pending/`, `docs/gotchas/`).
 *
 * Что НЕ проверяется и почему:
 *   • архивы (`docs/plans/_archive`, `docs/pending/_archive`) — по конвенции
 *     архива (`docs/plans/_archive/README.md`) ссылки в исторических
 *     документах после переезда на уровень глубже не чинятся;
 *   • ссылки за пределы репозитория (соседний проект `brain_matrica`) — не
 *     наша память; их наличие проверяется по месту;
 *   • внешние схемы (`http(s):`, `mailto:`), якоря и абсолютные пути.
 *
 * ── Запуск ───────────────────────────────────────────────────────────────
 *
 *   node scripts/docs/close-session-check.mjs              # контекст + формы
 *   node scripts/docs/close-session-check.mjs --collect    # только контекст
 *   node scripts/docs/close-session-check.mjs --forms      # только формы
 *   node scripts/docs/close-session-check.mjs --limits     # потолки в JSON
 *   node scripts/docs/close-session-check.mjs --scope      # охват проверки ссылок
 *   node scripts/docs/close-session-check.mjs --forms --root <каталог>  # другая фикстура
 *
 * `--root` смотрит в другой каталог (`<root>/docs/...`) — так гейт проверяет
 * сам инструмент на заведомо плохих данных: сторож, который молча проходит на
 * плохом входе, хуже его отсутствия.
 *
 * Код выхода: `0` — всё зелёное; `1` — есть нарушения (список ниже);
 * `2` — скрипт не смог проверить (нет репозитория / нет нужных файлов).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);

/** `--root <каталог>` — проверять формы не этого репозитория, а фикстуры. */
function rootArg() {
  const i = args.indexOf('--root');
  if (i < 0) return null;
  const value = args[i + 1];
  if (!value) {
    process.stderr.write('--root требует путь каталога\n');
    process.exit(2);
  }
  return resolve(value);
}

const ROOT = rootArg() ?? REPO;
const DOCS = join(ROOT, 'docs');

/**
 * Потолки формы памяти — зеркало `electron-app/src/main/services/docsMemoryLayout.guard.test.ts`.
 *
 * Сторож держит их у себя, скрипт — здесь. Расхождение ловит гейт
 * `electron-app/src/main/services/closeSessionCheck.guard.test.ts`: он сверяет
 * эти числа с числами сторожа (по его исходнику) и падает на расхождении.
 */
export const LIMITS = {
  /** Handoff: рабочий размер стикера (мандат brain D-265). */
  HANDOFF_STICKER_LIMIT_BYTES: 16 * 1024,
  /** Handoff: жёсткий потолок. */
  HANDOFF_LIMIT_BYTES: 64 * 1024,
  /** Done-индекс целиком. */
  COMPLETED_LIMIT_BYTES: 300 * 1024,
  /** Одна строка done-индекса: тезис + PR + короткий итог. */
  COMPLETED_ROW_MAX_BYTES: 900,
  /** Индекс открытых пунктов. */
  PENDING_INDEX_LIMIT_BYTES: 100 * 1024,
  /** Тело одного пункта. */
  PENDING_CHUNK_LIMIT_BYTES: 50 * 1024,
  /** Индекс грабель. */
  GOTCHAS_INDEX_LIMIT_BYTES: 100 * 1024,
  /** Реестр глобальных модулей: байты (потолок поднят 36 → 40 КБ 10.12.2026 — шестой случай ряда, см. комментарий в `globalModules.guard.test.ts`). */
  // 42 КБ с 23.12.2026: строка реестра про заезды двигателя (этап A) — тот же
  // случай, что и подъёмы в стороже `globalModules.guard.test.ts` (там — источник правды).
  REGISTRY_BYTE_LIMIT: 42 * 1024,
  /** Реестр глобальных модулей: строки. */
  REGISTRY_LINE_LIMIT: 200,
};

/** Только для `--limits`: потолки в JSON — их сверяет гейт. */
if (has('--limits')) {
  process.stdout.write(`${JSON.stringify(LIMITS, null, 2)}\n`);
  process.exit(0);
}

const problems = [];
const notes = [];

/** Нарушение формы: покажем файл и что именно с ним не так. */
function fail(where, what) {
  problems.push({ where, what });
}

/** Просто сведения — не нарушение. */
function note(what) {
  notes.push(what);
}

function readText(path) {
  return readFileSync(path, 'utf8');
}

/** Размер содержимого в байтах — то, что уедет в git (без артефакта платформы). */
function contentBytes(path) {
  return Buffer.byteLength(readText(path).replace(/\r\n/g, '\n'), 'utf8');
}

function kb(bytes) {
  return `${(bytes / 1024).toFixed(1)} КБ`;
}

/** Git-команда: при неудаче возвращает пометку, а не падает. */
function git(argsList, fallback = '—') {
  try {
    return execFileSync('git', argsList, {
      cwd: REPO,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
    }).trim();
  } catch {
    return fallback;
  }
}

/* ── Ссылки в файлах памяти ─────────────────────────────────────────────── */

/**
 * Охват проверки относительных ссылок — те же файлы, формами которых живёт
 * пред-полёт. Архивы внутри каталогов (`_archive`) в охват НЕ входят: по
 * конвенции архива ссылки в исторических документах не чинятся.
 */
export const LINK_SCOPE = {
  /** Индексы и стикеры памяти (относительно `docs/`). */
  files: [
    'SESSION_HANDOFF.md',
    'COMPLETED.md',
    'PENDING_FOLLOWUPS.md',
    'GOTCHAS.md',
    'GLOBAL_MODULES.md',
  ],
  /** Каталоги файлов пунктов и файлов записей — берём только верхний уровень. */
  chunkDirs: ['pending', 'gotchas'],
};

/** Файлы памяти, в которых проверяются относительные ссылки. */
export function linkScopeFiles() {
  const files = LINK_SCOPE.files.map((name) => join(DOCS, name)).filter((p) => existsSync(p));
  for (const dir of LINK_SCOPE.chunkDirs) {
    const base = join(DOCS, dir);
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base)) {
      const p = join(base, name);
      if (!name.endsWith('.md') || !statSync(p).isFile()) continue;
      files.push(p);
    }
  }
  return files;
}

/** Ссылка в markdown: `[текст](путь)` — заголовок ссылки не важен. */
const LINK_RE = /\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

/** Код в документе ссылкой не является — вырезаем блоки и инлайновый код. */
function withoutCode(text) {
  return text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
}

/**
 * Относительные ссылки в файлах памяти ведут в существующий файл.
 *
 * Зачем: переезд документов на уровень глубже (`docs/x.md` → `docs/папка/x.md`)
 * сдвигает относительные ссылки, и они молча начинают вести в никуда — читатель
 * и агент теряют адрес. Правило простое: ссылка внутри репозитория ведёт в файл,
 * который есть.
 */
function checkRelativeLinks() {
  const files = linkScopeFiles();
  let broken = 0;
  for (const file of files) {
    const dir = dirname(file);
    const where = relative(ROOT, file).replace(/\\/g, '/');
    for (const m of withoutCode(readText(file)).matchAll(LINK_RE)) {
      const href = m[2];
      if (/^(https?:|mailto:|tel:|#|\/)/i.test(href)) continue;
      if (/^[A-Za-z]:[\\/]/.test(href)) continue;
      const clean = href.split('#')[0].split('?')[0];
      if (!clean) continue;
      const target = resolve(dir, clean);
      if (relative(ROOT, target).startsWith('..')) continue;
      if (!existsSync(target)) {
        broken += 1;
        fail(where, `ссылка ведёт в никуда: ${href}`);
      }
    }
  }
  note(`ссылки памяти: файлов ${files.length}, битых ссылок ${broken}`);
}

/* ── Формы ───────────────────────────────────────────────────────────────── */

function checkHandoff() {
  const path = join(DOCS, 'SESSION_HANDOFF.md');
  if (!existsSync(path)) {
    fail('docs/SESSION_HANDOFF.md', 'файла нет — закрытие без handoff невозможно');
    return;
  }
  const bytes = contentBytes(path);
  if (bytes > LIMITS.HANDOFF_LIMIT_BYTES) {
    fail('docs/SESSION_HANDOFF.md', `${kb(bytes)} — жёсткий потолок ${kb(LIMITS.HANDOFF_LIMIT_BYTES)}`);
  } else if (bytes > LIMITS.HANDOFF_STICKER_LIMIT_BYTES) {
    fail(
      'docs/SESSION_HANDOFF.md',
      `${kb(bytes)} — рабочий размер стикера ${kb(LIMITS.HANDOFF_STICKER_LIMIT_BYTES)} (всё лишнее — в свой дом: PENDING, планы, git log)`,
    );
  } else {
    note(`handoff: ${kb(bytes)} (стикер ≤ ${kb(LIMITS.HANDOFF_STICKER_LIMIT_BYTES)})`);
  }
}

function checkCompleted() {
  const path = join(DOCS, 'COMPLETED.md');
  if (!existsSync(path)) {
    fail('docs/COMPLETED.md', 'файла нет');
    return;
  }
  const bytes = contentBytes(path);
  if (bytes > LIMITS.COMPLETED_LIMIT_BYTES) {
    fail('docs/COMPLETED.md', `${kb(bytes)} — потолок ${kb(LIMITS.COMPLETED_LIMIT_BYTES)} (ротация: scripts/docs/rotate-completed-index.mjs)`);
  }
  const lines = readText(path).split(/\r?\n/);
  let long = 0;
  lines.forEach((line, i) => {
    if (!/^\| \d{4}-\d{2}-\d{2} \|/.test(line)) return;
    const rowBytes = Buffer.byteLength(line, 'utf8');
    if (rowBytes > LIMITS.COMPLETED_ROW_MAX_BYTES) {
      long += 1;
      fail(
        `docs/COMPLETED.md:${i + 1}`,
        `строка ${rowBytes} байт — потолок ${LIMITS.COMPLETED_ROW_MAX_BYTES}. Сократить до тезиса + PR + одной строки итога`,
      );
    }
  });
  if (!long) note(`done-индекс: ${kb(bytes)}, строки в форме`);
}

function checkPending() {
  const indexPath = join(DOCS, 'PENDING_FOLLOWUPS.md');
  const chunksDir = join(DOCS, 'pending');
  if (!existsSync(indexPath)) {
    fail('docs/PENDING_FOLLOWUPS.md', 'файла нет');
    return;
  }
  const bytes = contentBytes(indexPath);
  if (bytes > LIMITS.PENDING_INDEX_LIMIT_BYTES) {
    fail('docs/PENDING_FOLLOWUPS.md', `${kb(bytes)} — потолок ${kb(LIMITS.PENDING_INDEX_LIMIT_BYTES)}`);
  }
  const text = readText(indexPath);
  const links = [
    ...text.matchAll(/^## \[(.+)\]\(pending\/([a-z0-9-]+)\.md\)$/gm),
    ...text.matchAll(/^- \[(.+)\]\(pending\/([a-z0-9-]+)\.md\)$/gm),
  ];
  const linked = new Set();
  for (const m of links) {
    const [, title, slug] = m;
    linked.add(slug);
    const chunk = join(chunksDir, `${slug}.md`);
    if (!existsSync(chunk)) {
      fail(`docs/PENDING_FOLLOWUPS.md → ${slug}`, 'ссылка на пункт, которого нет: файл не создан');
      continue;
    }
    const h1 = readText(chunk).split(/\r?\n/)[0] ?? '';
    if (h1 !== `# ${title}`) {
      fail(
        `docs/pending/${slug}.md`,
        `заголовок «${h1}» не совпадает с текстом ссылки «# ${title}» — сторож требует дословно`,
      );
    }
    const chunkBytes = contentBytes(chunk);
    if (chunkBytes > LIMITS.PENDING_CHUNK_LIMIT_BYTES) {
      fail(`docs/pending/${slug}.md`, `${kb(chunkBytes)} — потолок тела ${kb(LIMITS.PENDING_CHUNK_LIMIT_BYTES)}`);
    }
  }
  if (existsSync(chunksDir)) {
    for (const file of readdirSync(chunksDir)) {
      if (!/^[a-z0-9-]+\.md$/.test(file)) continue;
      const slug = file.replace(/\.md$/, '');
      if (!linked.has(slug)) {
        fail(`docs/pending/${file}`, 'файл пункта есть, а строки в индексе нет — пункт выпал из реестра');
      }
    }
  }
  note(`индекс открытых пунктов: ${kb(bytes)}, пунктов в индексе — ${links.length}`);
}

function checkGotchas() {
  const indexPath = join(DOCS, 'GOTCHAS.md');
  const chunksDir = join(DOCS, 'gotchas');
  if (!existsSync(indexPath)) {
    fail('docs/GOTCHAS.md', 'файла нет');
    return;
  }
  const bytes = contentBytes(indexPath);
  if (bytes > LIMITS.GOTCHAS_INDEX_LIMIT_BYTES) {
    fail('docs/GOTCHAS.md', `${kb(bytes)} — потолок ${kb(LIMITS.GOTCHAS_INDEX_LIMIT_BYTES)}`);
  }
  const rows = readText(indexPath)
    .split(/\r?\n/)
    .map((line) => line.match(/^\| \[(M\d+)\]\(gotchas\/(M\d+)\.md\) \| .+ \|$/))
    .filter((m) => m !== null);
  const indexed = new Set();
  for (const m of rows) {
    const [, id, fileId] = m;
    indexed.add(fileId);
    if (id !== fileId) {
      fail('docs/GOTCHAS.md', `номер в ссылке (${id}) не совпадает с номером в файле (${fileId})`);
    }
    const chunk = join(chunksDir, `${fileId}.md`);
    if (!existsSync(chunk)) {
      fail('docs/GOTCHAS.md', `за ссылкой [${id}] нет файла gotchas/${fileId}.md`);
      continue;
    }
    const head = readText(chunk).split(/\r?\n/)[0] ?? '';
    if (!head.startsWith(`# ${id} `)) {
      fail(`docs/gotchas/${fileId}.md`, `файл должен начинаться со «# ${id} », а начинается с «${head.slice(0, 60)}»`);
    }
  }
  if (existsSync(chunksDir)) {
    for (const file of readdirSync(chunksDir)) {
      if (!/^M\d+\.md$/.test(file)) continue;
      const id = file.replace(/\.md$/, '');
      if (!indexed.has(id)) {
        fail(`docs/gotchas/${file}`, 'файл записи есть, а строки в индексе нет');
      }
    }
  }
  note(`индекс грабель: ${kb(bytes)}, записей — ${rows.length}`);
}

function checkRegistry() {
  const path = join(DOCS, 'GLOBAL_MODULES.md');
  if (!existsSync(path)) {
    fail('docs/GLOBAL_MODULES.md', 'файла нет');
    return;
  }
  const text = readText(path);
  const bytes = Buffer.byteLength(text.replace(/\r\n/g, '\n'), 'utf8');
  const lines = text.split(/\r?\n/).length;
  if (bytes > LIMITS.REGISTRY_BYTE_LIMIT) {
    fail('docs/GLOBAL_MODULES.md', `${kb(bytes)} — потолок ${kb(LIMITS.REGISTRY_BYTE_LIMIT)}`);
  }
  if (lines > LIMITS.REGISTRY_LINE_LIMIT) {
    fail('docs/GLOBAL_MODULES.md', `${lines} строк — потолок ${LIMITS.REGISTRY_LINE_LIMIT}`);
  }
  const missing = [];
  for (const m of text.matchAll(/`([A-Za-z0-9_./-]+\.(?:ts|tsx|md|sql|json))`/g)) {
    const p = m[1];
    if (!p.includes('/')) continue;
    if (!existsSync(resolve(ROOT, p))) missing.push(p);
  }
  if (missing.length) {
    fail('docs/GLOBAL_MODULES.md', `названы несуществующие файлы: ${[...new Set(missing)].join(', ')}`);
  }
  note(`реестр глобальных модулей: ${kb(bytes)}, строк ${lines}`);
}

function checkForms() {
  checkHandoff();
  checkCompleted();
  checkPending();
  checkGotchas();
  checkRegistry();
  checkRelativeLinks();
}

/* ── Контекст ────────────────────────────────────────────────────────────── */

function collect() {
  const lines = [];
  const add = (title, body) => lines.push(`── ${title} ${'─'.repeat(Math.max(0, 58 - title.length))}`, body || '(пусто)', '');

  add('последние коммиты', git(['log', '--oneline', '-10']));
  add('рабочее дерево', git(['status', '--short']));
  add('отложенные правки (stash)', git(['stash', 'list']));
  add('локальные ветки', git(['branch', '--list', '--format=%(refname:short) %(upstream:short)']));
  // Diff к origin/main — честный признак «слита или нет»: `git branch --no-merged`
  // показывает и squash-слитые ветки (M232), а пустой diff ⇒ содержимое уже в main.
  const localBranches = git(['branch', '--format=%(refname:short)'], '')
    .split('\n')
    .map((b) => b.trim())
    .filter((b) => b && b !== 'main');
  add(
    'локальные ветки: diff к origin/main',
    localBranches.length
      ? localBranches
          .map((b) => `${b}: ${git(['diff', '--stat', `origin/main...${b}`], '(различий нет — содержимое уже в main)') || '(различий нет — содержимое уже в main)'}`)
          .join('\n')
      : '(нет — кроме main ничего нет)',
  );
  add('последние теги', git(['tag', '-l', '--sort=-v:refname', '--format=%(refname:short)'], '(нет тегов)'));
  add(
    'открытые PR',
    (() => {
      try {
        return execFileSync('gh', ['pr', 'list', '--state', 'open', '--limit', '20'], {
          cwd: REPO,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
      } catch {
        return '(gh недоступен или PR недоступны — проверь вручную)';
      }
    })(),
  );

  const handoffPath = join(DOCS, 'SESSION_HANDOFF.md');
  if (existsSync(handoffPath)) {
    const head = readText(handoffPath)
      .split(/\r?\n/)
      .filter((l) => /^\*\*(Status|Updated|Branch|Last released version)\*\*/.test(l))
      .join('\n');
    add('шапка handoff', head);
  }
  add(
    'очередь промтов (КАРМАН)',
    'node scripts/karman/prompts-section.mjs list   (токен и адрес — в %USERPROFILE%\\.matricarmz-keys)',
  );
  lines.push('── закрытие ──────────────────────────────────────────────────────────');
  lines.push('пред-полёт форм: node scripts/docs/close-session-check.mjs --forms');
  lines.push('sync-гейт:       powershell -NoProfile -ExecutionPolicy Bypass -File scripts/git_sync_check.ps1 -Gate');
  lines.push('');
  return lines.join('\n');
}

/* ── Итог ────────────────────────────────────────────────────────────────── */

/** Только для `--scope`: что именно проверяет проверка ссылок (её читает гейт). */
if (has('--scope')) {
  process.stdout.write(
    `${JSON.stringify({ ...LINK_SCOPE, checked: linkScopeFiles().length }, null, 2)}\n`,
  );
  process.exit(0);
}

const formsOnly = has('--forms');
const collectOnly = has('--collect');

if (formsOnly) {
  checkForms();
} else if (collectOnly) {
  process.stdout.write(`${collect()}\n`);
} else {
  process.stdout.write(`${collect()}\n`);
  checkForms();
}

if (problems.length === 0) {
  if (!collectOnly) {
    process.stdout.write('ФОРМА ПАМЯТИ: ок — можно гонять гейты.\n');
  }
  process.exit(0);
}

process.stdout.write('\nНАРУШЕНИЯ ФОРМЫ (чинить ДО гейтов — иначе цикл «красный гейт → правка → полный прогон»):\n');
for (const p of problems) {
  process.stdout.write(`  ✘ ${p.where}\n      ${p.what}\n`);
}
if (notes.length) {
  process.stdout.write('\nпроверено:\n');
  for (const n of notes) process.stdout.write(`  ✔ ${n}\n`);
}
process.exit(1);
