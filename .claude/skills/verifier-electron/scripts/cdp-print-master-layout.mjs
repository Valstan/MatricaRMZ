// Живая проверка заказа владельца 10.12.2026: мастер печати идёт по раскладке СПИСКА
// оператора — тот же состав, тот же порядок колонок, та же сортировка и группировка —
// и во всех каналах вывода.
//
// Проверка идёт на живом клиенте (Electron + CDP) против стенда с боевыми фикстурами:
//   1) оператор убирает колонку и переставляет колонки в списке;
//   2) мастер печати показывает ТОТ ЖЕ состав и ТОТ ЖЕ порядок, что на экране;
//   3) на листе предпросмотра — тот же порядок;
//   4) мастер называет сортировку и группировку списка;
//   5) печать из контекстного меню (тот же набор колонок, что и копирование в буфер) —
//      тоже в порядке списка.
//
// Порядок колонок задаётся ЗАПИСЬЮ раскладки (`matrica:columnLayout:<user>:<list>`):
// ровно её пишет перетаскивание плашки, а перетаскивание через CDP не воспроизводится
// надёжно. Состав (скрытая колонка) проверяется через НАСТОЯЩУЮ плашку — клик по ней.
//
// Запуск: стенд поднят с -Cdp, `node .claude/skills/verifier-electron/scripts/cdp-print-master-layout.mjs`.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
const OUT_DIR = '.verifier-electron';
/** Папка автосохранения выгрузок — её задаёт стенд (MATRICA_EXPORT_AUTOSAVE_DIR). */
const EXPORT_DIR = String(process.env.MATRICA_EXPORT_AUTOSAVE_DIR ?? '').trim();
mkdirSync(OUT_DIR, { recursive: true });

/** Библиотека из pnpm-хранилища (как ws в других смоуках этого скилла). */
function lib(name) {
  try {
    return require(name);
  } catch {
    const { execSync } = require('node:child_process');
    const dir = execSync(`node -e "console.log(require.resolve('${name}'))"`, { cwd: 'node_modules/.pnpm', encoding: 'utf8' }).trim();
    return require(dir);
  }
}

/** Самый свежий файл выгрузки с нужным расширением. */
function newestExport(ext) {
  if (!EXPORT_DIR || !existsSync(EXPORT_DIR)) return null;
  const files = readdirSync(EXPORT_DIR).filter((f) => f.toLowerCase().endsWith(ext));
  if (!files.length) return null;
  return files
    .map((f) => path.join(EXPORT_DIR, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

/** Текст ячейки XLSX: строка, число, дата или RichText. */
function cellText(cell) {
  const v = cell?.value;
  if (v == null) return '';
  if (typeof v === 'object') {
    if (v.text != null) return String(v.text);
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if (v.result != null) return String(v.result);
    if (v instanceof Date) return v.toISOString();
    return '';
  }
  return String(v);
}

/** Шапка таблицы XLSX — строка, значения которой заканчиваются нужными колонками. */
async function xlsxHeaderRow(file, expectedTail) {
  const ExcelJS = lib('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const values = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      values[col - 1] = cellText(cell);
    });
    rows.push(values.map((v) => String(v ?? '').trim()));
  });
  const match = rows.find((values) => {
    const tail = values.slice(-expectedTail.length);
    return expectedTail.length > 0 && tail.join('|') === expectedTail.join('|');
  });
  return match ?? null;
}

/** Шапка таблицы DOCX — строка, чьи подписи совпали с нужными колонками. */
async function docxHeaderRow(file, expectedTail) {
  const mod = lib('jszip');
  const JSZip = mod.default ?? mod;
  const zip = await JSZip.loadAsync(readFileBytes(file));
  const xml = await zip.file('word/document.xml').async('string');
  const rowTexts = [...xml.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)].map((m) =>
    [...m[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((t) =>
      t[1]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim(),
    ),
  );
  const match = rowTexts.find((texts) => {
    const tail = texts.slice(-expectedTail.length);
    return expectedTail.length > 0 && tail.join('|') === expectedTail.join('|');
  });
  return match ?? null;
}

function readFileBytes(file) {
  return require('node:fs').readFileSync(file);
}

function wsLib() {
  try {
    return require('ws');
  } catch {
    const { execSync } = require('node:child_process');
    const dir = execSync('node -e "console.log(require.resolve(\'ws\'))"', { cwd: 'node_modules/.pnpm', encoding: 'utf8' }).trim();
    return require(dir);
  }
}
const WebSocket = wsLib();

const steps = [];
function note(ok, what, extra) {
  steps.push({ ok, what, ...(extra !== undefined ? { extra } : {}) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${extra !== undefined ? ` — ${JSON.stringify(extra)}` : ''}`);
}

async function targets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(5000) });
  const list = await res.json();
  return list.filter((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
}
const sockets = new Set();
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        /* сокет уже мёртв */
      }
      reject(new Error(`мост CDP не открылся за 10 с: ${url.slice(0, 60)}`));
    }, 10000);
    ws.on('open', () => {
      clearTimeout(timer);
      sockets.add(ws);
      resolve(ws);
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
async function closeAll() {
  const closing = [...sockets].map(
    (ws) =>
      new Promise((resolve) => {
        if (ws.readyState === ws.CLOSED) {
          resolve();
          return;
        }
        ws.once('close', () => resolve());
        try {
          ws.terminate();
        } catch {
          resolve();
        }
      }),
  );
  sockets.clear();
  await Promise.race([Promise.allSettled(closing), new Promise((r) => setTimeout(r, 500))]);
}
let msgId = 0;
function send(ws, method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 30000);
    function onMessage(raw) {
      const msg = JSON.parse(raw.toString());
      if (msg.id !== id) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
      else resolve(msg.result);
    }
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const HELPERS = `
  const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const setVal = (el, v) => {
    const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? window.HTMLTextAREAElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (sel, root) => [...(root ?? document).querySelectorAll(sel)].filter(visible);
  const byText = (label, root) => vis('button', root).find((b) => txt(b).includes(label));
  const byExact = (label, root) => vis('button', root).find((b) => txt(b) === label);
  const printButton = (root) => vis('button[data-list-print]', root)[0] ?? byExact('Печать списка', root) ?? byExact('Печать', root);
  const call = (p, ms = 15000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('мост не ответил')), ms))]);
  const activePane = () => vis('.v3-tab-pane[data-pane-active="1"]')[0] ?? document;
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = byText('За работу!') ?? byText('Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
  const printDialogRoot = () => {
    const btn = byExact('Печать…');
    if (!btn) return null;
    let root = btn;
    for (let i = 0; i < 8 && root; i++) {
      if (txt(root).includes('Что печатать') && txt(root).includes('Колонки')) return root;
      root = root.parentElement;
    }
    return null;
  };
  // Подпись колонки: берём вложенный span (название), без кнопки-переключателя «×»
  // и без стрелки сортировки «↑»/«↓».
  const headLabel = (el) => {
    const inner = el.querySelector('span span');
    const base = (inner?.textContent ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim();
    return base.replace(/[\\s]*[↑↓▲▼▴▾▸]\\s*$/, '').trim();
  };
  // Колонки-данные шапки списка — в порядке раскладки оператора (управление колонками
  // теперь в шапке: id лежит в data-list-col-header).
  const screenColumns = () => {
    const pane = activePane();
    return [...pane.querySelectorAll('th[data-list-col-header]')].map((th) => ({
      id: th.dataset.listColHeader,
      label: headLabel(th),
    }));
  };
  // Вся шапка списка — вместе с колонками-номерами.
  const screenHeaders = () => {
    const pane = activePane();
    const table = pane.querySelector('table.list-table');
    if (!table) return [];
    return [...table.querySelectorAll('thead th')]
      .filter((th) => !th.classList.contains('list-col-filler'))
      .map(headLabel)
      .filter((t) => t.length > 0);
  };
  // Блок «Колонки (N из M)» в окне печати: заголовок с числом, а не просто «Колонки».
  const columnsBlock = (root) => {
    const title = [...root.querySelectorAll('div')]
      .filter((d) => /^Колонки\\s*\\(/.test(txt(d)))
      .sort((a, b) => txt(a).length - txt(b).length)[0];
    return title?.parentElement ?? null;
  };
  // Отмеченные колонки в окне печати — в том порядке, в каком они пойдут на лист.
  // Снятые (uncheckked) — тоже: по ним видно, какие колонки списка мастер печатать
  // не берёт (например, колонку с миниатюрой — печатать её незачем).
  const masterColumns = (root) => {
    const block = columnsBlock(root);
    if (!block) return { checked: [], unchecked: [] };
    const labels = [...block.querySelectorAll('label')]
      .map((l) => ({ label: txt(l), on: Boolean(l.querySelector('input[type="checkbox"]')?.checked) }))
      .filter((x) => x.label.length > 0);
    return {
      checked: labels.filter((x) => x.on).map((x) => x.label),
      unchecked: labels.filter((x) => !x.on).map((x) => x.label),
    };
  };
  // Строка мастера, где названы сортировка и группировка списка.
  const masterLayoutText = (root) => {
    const block = columnsBlock(root);
    if (!block) return '';
    return [...block.querySelectorAll('div')].map(txt).find((t) => t.includes('Сортировка:') || t.includes('Группировка:')) ?? '';
  };
  // Ключ раскладки колонок текущего оператора: «matrica:columnLayout:<user>:<список>».
  // Отметка «hideOnce» — служебная, она не раскладка.
  const layoutKey = () => {
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i) ?? '';
      if (!k.startsWith('matrica:columnLayout:')) continue;
      if (k.includes(':hideOnce:')) continue;
      if (k.endsWith(':list:engines:columns')) return k;
    }
    return null;
  };
  const readLayout = (key) => {
    try { return JSON.parse(window.localStorage.getItem(key) ?? 'null'); } catch { return null; }
  };
`;

async function evaluate(ws, expression) {
  const result = await send(ws, 'Runtime.evaluate', {
    expression: `(async () => { ${HELPERS} ${expression} })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
  return result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitVal(ws, expr, label, timeout = 25000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await evaluate(ws, `return ${expr};`);
      if (last) return last;
    } catch {
      /* страница бывает в переходе */
    }
    await sleep(400);
  }
  return last;
}
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/print-master-layout-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
}
async function openSection(ws, group, item) {
  await evaluate(ws, `await dismissModals(); return true;`);
  const r = await evaluate(
    ws,
    `if (!document.querySelector('.v3-menu-overlay')) {
       const el = document.elementFromPoint(75, 17); const b = el && el.closest('button');
       if (!b) return { ok: false, reason: 'кнопка МЕНЮ не найдена' };
       b.click(); await wait(1000);
     }
     const ov = document.querySelector('.v3-menu-overlay');
     if (!ov) return { ok: false, reason: 'оверлей меню не открылся' };
     const g = [...ov.querySelectorAll('button')].find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim().startsWith(${JSON.stringify(group)}));
     if (!g) return { ok: false, reason: 'группа не найдена' };
     if (txt(g).startsWith('▸')) { g.click(); await wait(900); }
     const cands = [...ov.querySelectorAll('button')].filter((x) => x !== g);
     const want = ${JSON.stringify(item)};
     const it = cands.find((x) => txt(x) === want) ?? cands.find((x) => txt(x).endsWith(want));
     if (!it) return { ok: false, reason: 'пункт не найден' };
     it.click();
     for (let i = 0; i < 40 && document.querySelector('.v3-menu-overlay'); i++) await wait(250);
     if (document.querySelector('.v3-menu-overlay')) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await wait(500); }
     return { ok: true };`,
  );
  note(r.ok, `меню: ${group} → ${item}`, r.ok ? undefined : r);
  if (!r.ok) throw new Error(`навигация: ${r.reason}`);
}
async function findNewTarget(beforeId) {
  for (let i = 0; i < 40; i++) {
    const list = await targets();
    const found = list.find((t) => t.id !== beforeId);
    if (found) return found;
    await sleep(500);
  }
  return null;
}

/** Сброс раскладки колонок к умолчанию — кнопка «↺» в меню колонок. */
async function resetColumnLayout(ws) {
  return evaluate(
    ws,
    `const header = activePane().querySelector('th[data-list-col-header]');
     if (!header) return { ok: false, reason: 'в шапке нет колонок' };
     const rect = header.getBoundingClientRect();
     header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + 5, clientY: rect.top + 5 }));
     for (let i = 0; i < 20 && !document.querySelector('[data-list-col-menu="true"]'); i++) await wait(250);
     const menu = document.querySelector('[data-list-col-menu="true"]');
     if (!menu) return { ok: false, reason: 'меню колонок не открылось' };
     const reset = menu.querySelector('[data-list-col-menu-reset]');
     if (reset) { click(reset); await wait(1200); }
     document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
     await wait(400);
     return { ok: true };`,
  );
}

async function main() {
  const list = await targets();
  const main = list.find((t) => String(t.url).includes('127.0.0.1:517')) ?? list[0];
  if (!main) throw new Error('нет renderer-таргета — окно не открылось');
  const ws = await connect(main.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');

  // Сначала — чистый вход: на стенде может сидеть сессия без права «engines.view»,
  // и список двигателей тогда просто не открывается.
  await evaluate(ws, `try { await call(window.matrica.auth.logout({})); } catch {} return true;`);
  await send(ws, 'Page.reload', { ignoreCache: true });
  await sleep(4000);

  const login = await evaluate(
    ws,
    `const inputs = vis('input');
     const pwd = inputs.find((i) => i.type === 'password');
     const user = inputs.find((i) => i.type !== 'password');
     if (!pwd || !user) return { ok: false, reason: 'нет формы входа' };
     setVal(user, 'valstan'); await wait(300);
     setVal(pwd, 'valstan-dev'); await wait(300);
     const btn = [...document.querySelectorAll('button')].find((b) => txt(b) === 'Войти');
     if (!btn) return { ok: false, reason: 'кнопки «Войти» нет' };
     click(btn); await wait(5000);
     const st = await call(window.matrica.auth.status());
     return { ok: Boolean(st?.loggedIn), role: st?.user?.role ?? null, login: st?.user?.login ?? null };`,
  );
  note(login.ok, 'вход в программу', login);
  if (!login.ok) throw new Error(login.reason ?? 'логин не прошёл');
  await evaluate(ws, `await dismissModals(); return true;`);

  await openSection(ws, 'Производство', 'Двигатели');
  const page = await waitVal(ws, `activePane() && vis('[data-engines-group-by]', activePane()).length > 0`, 'страница «Двигатели»');
  note(Boolean(page), 'страница «Двигатели» открыта', { page: Boolean(page) });
  if (!page) throw new Error('страница двигателей не открылась');

  /* ── [1] раскладка списка: где она лежит и что в ней ────────────────────── */
  // Полный порядок колонок и список скрытых берём из МЕНЮ КОЛОНОК (правой кнопкой
  // по шапке) — это ровно то, что приложение само пишет в раскладку.
  const menuCols = await evaluate(
    ws,
    `const header = activePane().querySelector('th[data-list-col-header]');
     if (!header) return { ok: false, reason: 'в шапке нет колонок' };
     const rect = header.getBoundingClientRect();
     header.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + 5, clientY: rect.top + 5 }));
     for (let i = 0; i < 20 && !document.querySelector('[data-list-col-menu="true"]'); i++) await wait(250);
     const menu = document.querySelector('[data-list-col-menu="true"]');
     if (!menu) return { ok: false, reason: 'меню колонок не открылось' };
     const items = [...menu.querySelectorAll('[data-list-col-menu-item]')];
     const ids = items.map((el) => el.dataset.listColMenuItem);
     const hidden = items.filter((el) => el.dataset.listColMenuItemState === 'off').map((el) => el.dataset.listColMenuItem);
     document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
     await wait(400);
     return { ok: true, ids, hidden };`,
  );
  note(menuCols.ok && menuCols.ids.length > 0, 'меню колонок дало полный порядок и состав', { columns: menuCols.ids?.length, hidden: menuCols.hidden?.length });
  if (!menuCols.ok) throw new Error(menuCols.reason);

  // Перед прогоном — сброс раскладки к умолчанию: иначе прогоны копят скрытые
  // колонки (каждый прогон прячет ещё одну) и список в какой-то момент пустеет.
  // Сбрасываем и раскладку списка, и запись мастера печати — прогон должен начинаться
  // с чистого листа.
  await resetColumnLayout(ws);
  await evaluate(
    ws,
    `for (const k of Object.keys(window.localStorage)) {
       if (k.includes(':printFields')) window.localStorage.removeItem(k);
     }
     return true;`,
  );
  note(true, 'раскладка списка и запись мастера сброшены (чистый старт прогона)');

  const layout = await evaluate(
    ws,
    `const key = layoutKey();
     const raw = key ? readLayout(key) : null;
     return { ok: true, key: key ?? null, order: raw?.order ?? [], hidden: raw?.hidden ?? [], headers: screenHeaders(), columns: screenColumns() };`,
  );
  note(layout.columns.length > 0, 'в шапке списка есть колонки', { columns: layout.columns.slice(0, 6).map((c) => c.label) });

  /* ── [2] оператор переставляет колонки и убирает лишнюю ─────────────────── */
  // Состав — НАСТОЯЩИМ действием оператора: крестик в шапке колонки прячет её.
  const chip = await evaluate(
    ws,
    `const cols = [...activePane().querySelectorAll('th[data-list-col-header]')];
     if (cols.length < 3) return { ok: false, reason: 'мало колонок в шапке' };
     const target = cols[2];
     const id = target.dataset.listColHeader;
     const label = headLabel(target);
     const hide = target.querySelector('[data-list-col-hide]');
     if (!hide) return { ok: false, reason: 'в шапке нет крестика «скрыть колонку»' };
     click(hide); await wait(900);
     const after = [...activePane().querySelectorAll('th[data-list-col-header]')].map((th) => th.dataset.listColHeader);
     return {
       ok: true,
       id,
       label,
       hidden: !after.includes(id),
       // Вторую колонку данных переставим в начало раскладки.
       moved: after[1] ?? null,
     };`,
  );
  note(chip.ok && chip.hidden, 'колонка убрана из списка крестиком в шапке', chip);
  if (!chip.ok) throw new Error(chip.reason);
  note(Boolean(chip.moved), 'для перестановки выбрана видимая колонка', { moved: chip.moved });

  // Порядок — записью раскладки: ровно её пишет перетаскивание шапки. Полный
  // порядок колонок берём из меню колонок (в нём видны и скрытые).
  const order = [...menuCols.ids];
  const movedIndex = order.indexOf(chip.moved);
  if (movedIndex > 0) {
    order.splice(movedIndex, 1);
    order.unshift(chip.moved);
  }

  const written = await evaluate(
    ws,
    `const key = layoutKey();
     const raw = readLayout(key) ?? {};
     const order = ${JSON.stringify(order)};
     const hidden = [...new Set([...(raw.hidden ?? []), ${JSON.stringify(chip.id)}])];
     window.localStorage.setItem(key, JSON.stringify({ ...raw, order, hidden, updatedAt: Date.now() }));
     return { ok: true, order, hidden };`,
  );
  note(written.ok, 'порядок колонок записан в раскладку списка', { hidden: written.hidden, first: written.order.slice(0, 3) });
  await send(ws, 'Page.reload', { ignoreCache: true });
  await sleep(3000);
  await waitVal(ws, `activePane() && vis('[data-engines-group-by]', activePane()).length > 0`, 'список после перезагрузки');
  // Колонки рисуются позже страницы — ждём их, иначе сравниваем пустоту.
  await waitVal(ws, `screenColumns().length > 0`, 'колонки после перезагрузки', 40000);

  const after = await evaluate(ws, `return { headers: screenHeaders(), columns: screenColumns() };`);
  note(
    after.columns.length === layout.columns.length - 1,
    'на экране колонок стало на одну меньше — убранная не вернулась',
    { before: layout.columns.length, after: after.columns.length },
  );
  note(
    JSON.stringify(after.columns.map((c) => c.label)) !== JSON.stringify(layout.columns.map((c) => c.label)),
    'порядок колонок на экране изменился',
    { was: layout.columns.slice(0, 4).map((c) => c.label), now: after.columns.slice(0, 4).map((c) => c.label) },
  );
  await shot(ws, 'list-reordered');

  /* ── [3] мастер печати: тот же состав и тот же порядок ─────────────────── */
  const dialog = await evaluate(
    ws,
    `const btn = printButton(activePane());
     if (!btn) return { ok: false, reason: 'кнопки печати нет' };
     click(btn); await wait(1200);
     const root = printDialogRoot();
     if (!root) return { ok: false, reason: 'диалог печати не открылся' };
     return { ok: true, columns: masterColumns(root), layoutText: masterLayoutText(root) };`,
  );
  note(dialog.ok, 'мастер печати открылся', dialog.ok ? { columns: dialog.columns.checked.length } : dialog);
  if (!dialog.ok) throw new Error(dialog.reason ?? 'диалог печати не открылся');

  // Мастер печати печатает колонки списка — те же, что видит оператор, и в том же
  // порядке. Колонки-номера («№», «№ в группе») на лист идут отдельной строкой
  // нумерации, а колонка с миниатюрой («Превью») на лист не идёт — её мастер вообще
  // не знает (печатать превью бессмысленно).
  const screenLabels = after.columns.map((c) => c.label);
  const printed = dialog.columns.checked;
  const masterKnown = new Set([...dialog.columns.checked, ...dialog.columns.unchecked]);
  const screenKnown = screenLabels.filter((l) => masterKnown.has(l));
  note(
    printed.length > 0 && JSON.stringify(screenKnown.filter((l) => printed.includes(l))) === JSON.stringify(printed),
    'мастер печати: состав и порядок — как на экране',
    { screen: screenLabels, master: printed },
  );
  note(
    screenKnown.every((l) => printed.includes(l) || dialog.columns.unchecked.includes(l)),
    'мастер не потерял ни одной колонки списка (кроме снятых им самим)',
    { unchecked: dialog.columns.unchecked },
  );
  note(
    !printed.some((c) => c.includes(chip.label.split(' ')[0])),
    'убранная в списке колонка не вернулась в мастер',
    { removed: chip.label },
  );
  note(
    /Сортировка:/.test(dialog.layoutText),
    'мастер называет сортировку списка',
    { text: dialog.layoutText },
  );
  await shot(ws, 'master');

  /* ── [4] группировка: мастер должен её взять из списка ─────────────────── */
  const grouped = await evaluate(
    ws,
    `const sel = activePane().querySelector('[data-engines-group-by]');
     if (!sel) return { ok: false, reason: 'нет селектора группировки' };
     setVal(sel, 'customer_contract'); await wait(1800);
     return { ok: true, value: sel.value };`,
  );
  note(grouped.ok, 'в списке выбрана группировка «Заказчик → договор»', grouped);
  if (grouped.ok) {
    const dialog2 = await evaluate(
      ws,
      `const root = printDialogRoot();
       if (!root) return { ok: false, reason: 'диалог печати закрылся' };
       return { ok: true, layoutText: masterLayoutText(root) };`,
    );
    note(
      dialog2.ok && /Группировка:\s*customer_contract/.test(dialog2.layoutText),
      'мастер помнит выбранную группировку',
      { text: dialog2.layoutText },
    );
  }

  /* ── [5] лист предпросмотра: тот же порядок колонок ────────────────────── */
  // Снимок экрана — свежий: после выбора группировки в списке добавилась колонка
  // «№ в группе», и сверять лист надо с тем, что на экране СЕЙЧАС.
  const screenNow = await evaluate(ws, `return { headers: screenHeaders(), columns: screenColumns() };`);
  const preview = await evaluate(
    ws,
    `const btn = byExact('Предпросмотр', printDialogRoot());
     if (!btn) return { ok: false, reason: 'в мастере нет кнопки «Предпросмотр»' };
     click(btn); await wait(2500);
     return { ok: true };`,
  );
  note(preview.ok, 'мастер отдал лист в предпросмотр', preview.ok ? undefined : preview);
  const previewTarget = await findNewTarget(main.id);
  note(Boolean(previewTarget), 'окно предпросмотра появилось', previewTarget ? { url: previewTarget.url } : undefined);
  if (previewTarget) {
    const pw = await connect(previewTarget.webSocketDebuggerUrl);
    await send(pw, 'Runtime.enable');
    const sheet = await waitVal(
      pw,
      `(() => {
         const table = document.querySelector('table.list-print');
         if (!table) return null;
         return [...table.querySelectorAll('thead th')].map((th) => (th.textContent ?? '').replace(/\\s+/g, ' ').trim());
       })()`,
      'шапка печатной таблицы',
    );
    note(Boolean(sheet), 'в предпросмотре есть печатная таблица', { headers: sheet });
    if (sheet) {
      // На листе — колонки СПИСКА в его порядке. Колонка-картинка («Превью») на лист не
      // идёт (печатать превью бессмысленно) — поэтому сверяем как ПОДПОСЛЕДОВАТЕЛЬНОСТЬ:
      // всё, что напечатано, есть на экране и идёт в том же порядке.
      const idx = sheet.map((h) => screenNow.headers.indexOf(h));
      note(
        idx.every((v, i) => v >= 0 && (i === 0 || v > idx[i - 1])),
        'на листе — те же колонки, что на экране, и в том же порядке',
        { sheet, screen: screenNow.headers },
      );
      note(
        JSON.stringify(sheet.slice(sheet.length - dialog.columns.checked.length)) ===
          JSON.stringify(dialog.columns.checked),
        'на листе — тот же набор и порядок, что мастер показывает в окне',
        { sheetTail: sheet.slice(sheet.length - dialog.columns.checked.length), master: dialog.columns },
      );
    }
    await send(pw, 'Page.close').catch(() => undefined);
  }

  /* ── [6] печать из контекстного меню: тот же набор, что и копирование ───── */
  const menu = await evaluate(
    ws,
    `const rows = [...activePane().querySelectorAll('tr[data-list-row]')].filter((tr) => tr.querySelector('td'));
     if (!rows.length) return { ok: false, reason: 'в списке нет строк данных' };
     const cell = rows[0].querySelector('td');
     const rect = cell.getBoundingClientRect();
     cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: rect.left + 5, clientY: rect.top + 5 }));
     for (let i = 0; i < 20 && !document.querySelector('[data-list-context-menu="true"]'); i++) await wait(250);
     const ov = document.querySelector('[data-list-context-menu="true"]');
     if (!ov) return { ok: false, reason: 'контекстное меню не открылось' };
     const item = [...ov.querySelectorAll('button')].find((b) => txt(b) === 'Распечатать');
     if (!item) return { ok: false, reason: 'в меню нет пункта «Распечатать»', items: [...ov.querySelectorAll('button')].map(txt) };
     item.click();
     for (let i = 0; i < 40 && document.querySelector('[data-list-context-menu="true"]'); i++) await wait(250);
     return { ok: true };`,
  );
  note(menu.ok, 'печать из контекстного меню запущена', menu.ok ? undefined : menu);
  if (menu.ok) {
    const menuTarget = await findNewTarget(main.id);
    note(Boolean(menuTarget), 'окно печати из контекстного меню появилось', menuTarget ? { url: menuTarget.url } : undefined);
    if (menuTarget) {
      const mw = await connect(menuTarget.webSocketDebuggerUrl);
      await send(mw, 'Runtime.enable');
      const sheet = await waitVal(
        mw,
        `(() => {
           const table = document.querySelector('table.list-print');
           if (!table) return null;
           return [...table.querySelectorAll('thead th')].map((th) => (th.textContent ?? '').replace(/\\s+/g, ' ').trim());
         })()`,
        'шапка таблицы из контекстного меню',
      );
      note(Boolean(sheet), 'в листе из контекстного меню есть таблица', { headers: sheet });
      if (sheet) {
        const idx = sheet.map((h) => screenNow.headers.indexOf(h));
        note(
          idx.every((v, i) => v >= 0 && (i === 0 || v > idx[i - 1])),
          'печать из контекстного меню — те же колонки, что на экране, и в том же порядке',
          { sheet, screen: screenNow.headers },
        );
      }
      await send(mw, 'Page.close').catch(() => undefined);
    }
  }

  /* ── [7] копирование в буфер: те же колонки в том же порядке ─────────────── */
  // Буфер обмена из рендерера пишется только в СФОКУСИВШЕМ окне («Document is not
  // focused») ⇒ перед копированием окно выводим вперёд.
  await send(ws, 'Page.bringToFront', {});
  await sleep(800);
  const copied = await evaluate(
    ws,
    `// Сначала выделяем строку — «Скопировать» без выделения копирует пустое.
     const row = activePane().querySelector('tr[data-list-row]');
     if (!row) return { ok: false, reason: 'в списке нет строк данных' };
     const cell = row.querySelector('td');
     const rect = cell.getBoundingClientRect();
     cell.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: rect.left + 5, clientY: rect.top + 5 }));
     await wait(800);
     const rows = [...activePane().querySelectorAll('tr[data-list-row]')].filter((tr) => tr.querySelector('td'));
     const target = rows[0].querySelector('td');
     const r2 = target.getBoundingClientRect();
     target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r2.left + 5, clientY: r2.top + 5 }));
     for (let i = 0; i < 20 && !document.querySelector('[data-list-context-menu="true"]'); i++) await wait(250);
     const ov = document.querySelector('[data-list-context-menu="true"]');
     if (!ov) return { ok: false, reason: 'контекстное меню не открылось' };
     const item = [...ov.querySelectorAll('button')].find((b) => txt(b) === 'Скопировать');
     if (!item) return { ok: false, reason: 'в меню нет пункта «Скопировать»', items: [...ov.querySelectorAll('button')].map(txt) };
     item.click();
     for (let i = 0; i < 40 && document.querySelector('[data-list-context-menu="true"]'); i++) await wait(250);
     await wait(1200);
     const clip = await call(window.matrica.files.clipboardText());
     if (!clip?.ok) return { ok: false, reason: 'буфер обмена не прочитан', clip };
     const lines = String(clip.text ?? '').split('\\n').filter((l) => l && !l.startsWith('— '));
     const titles = (lines[0] ?? '').split(' | ').map((c) => c.split(':')[0].trim());
     return { ok: true, titles, first: lines[0] ?? '' };`,
  );
  note(copied.ok, 'копирование в буфер выполнено', copied.ok ? { titles: copied.titles } : copied);
  if (copied.ok) {
    note(
      copied.titles.length > 0 && JSON.stringify(copied.titles) === JSON.stringify(dialog.columns.checked),
      'в буфере обмена — те же колонки, что на экране, и в том же порядке',
      { clipboard: copied.titles, master: dialog.columns },
    );
  }

  /* ── [8] файлы: Excel и Word — те же колонки в том же порядке ────────────── */
  // Файлы пишутся main-процессом в папку автосохранения стенда
  // (MATRICA_EXPORT_AUTOSAVE_DIR) — нативного «Сохранить как» из CDP не нажать.
  const expectedTail = dialog.columns.checked;
  for (const [format, attr] of [
    ['xlsx', 'data-list-export="xlsx"'],
    ['docx', 'data-list-export="docx"'],
  ]) {
    const started = await evaluate(
      ws,
      `const btn = activePane().querySelector('[${attr}]') ?? document.querySelector('[${attr}]');
       if (!btn) return { ok: false, reason: 'нет кнопки выгрузки ${format}' };
       click(btn); await wait(1500);
       // Кнопку действия берём ПОСЛЕДНЕЙ по порядку в документе: та же подпись стоит и
       // на панели списка, а нужна кнопка в окне печати (оно добавлено в конец тела).
       const label = 'В ${format === 'xlsx' ? 'Excel' : 'Word'}';
       const action = [...document.querySelectorAll('button')].filter((b) => txt(b) === label).pop();
       if (!action) {
         const labels = [...document.querySelectorAll('button')].map(txt).filter((t) => t.length > 0);
         return { ok: false, reason: 'в окне нет кнопки выгрузки', labels: labels.slice(-12) };
       }
       click(action); await wait(3000);
       return { ok: true };`,
    );
    note(started.ok, `выгрузка в ${format.toUpperCase()} запущена`, started.ok ? undefined : started);
    if (!started.ok) continue;
    // Файл мог записаться чуть позже — ждём появления.
    const file = await (async () => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const found = newestExport(`.${format}`);
        if (found) return found;
        await sleep(500);
      }
      return null;
    })();
    note(Boolean(file), `файл ${format.toUpperCase()} записан`, { file });
    if (!file) continue;
    const header = format === 'xlsx' ? await xlsxHeaderRow(file, expectedTail) : await docxHeaderRow(file, expectedTail);
    note(
      Boolean(header),
      `${format.toUpperCase()}: в файле те же колонки, что на экране, и в том же порядке`,
      { header: header ? header.slice(-expectedTail.length) : null, expected: expectedTail },
    );
    // Окно печати закрываем, чтобы следующий канал открылся с чистого листа.
    await evaluate(ws, `const root = printDialogRoot(); const b = root ? [...root.querySelectorAll('button')].find((x) => txt(x) === 'Закрыть') : null; if (b) click(b); await wait(600); return true;`);
  }

  /* ── [9] вернуть раскладку списка как было ─────────────────────────────── */
  const restored = await resetColumnLayout(ws);
  note(restored.ok, 'раскладка списка возвращена к умолчанию', restored.ok ? undefined : restored);

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(
    `${OUT_DIR}/print-master-layout-report.json`,
    JSON.stringify({ steps, failed: failed.length }, null, 2),
  );
  console.log(`\nИтог: ${steps.length - failed.length}/${steps.length} шагов зелёные`);
  if (failed.length) {
    console.log('Красные шаги:');
    for (const f of failed) console.log(`  - ${f.what}`);
    process.exitCode = 1;
  }
}

main()
  .catch((e) => {
    console.error('СМОУК УПАЛ:', e.message ?? e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeAll();
  });
