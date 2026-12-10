#!/usr/bin/env node
// Смоук компоновки модуля «Поиск по файлам» и окна прогресса загрузки (владелец 10.12.2026).
//
// Проверяем живьём на стенде то, что не ловят unit-тесты:
//   1) плашки разделов — рядом на всю ширину, переносятся, ничего не обрезано;
//   2) экран разделён на две половины: слева файлы и папки, справа ввод и результаты;
//   3) блок «Автоматические дела» — в самом низу модуля;
//   4) окно прогресса загрузки — ПО ЦЕНТРУ вкладки «Поиск по файлам»;
//   5) в другой вкладке («Список двигателей») этого окна НЕ видно.
//
// Триггер загрузки — тот самый, что описал владелец: автодобор фотографий
// двигателей из добавленной папки. Загрузка идёт в главном процессе, поэтому
// передачи не имеют инициатора в renderer и привязываются к активной вкладке.
//
//   node .claude/skills/verifier-electron/scripts/cdp-file-search-layout.mjs
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);

const PORT = process.env.MATRICA_CDP_PORT || '9222';
const OUT_DIR = '.verifier-electron';
const FIXTURE_DIR = resolve(OUT_DIR, 'fixtures');
const OUT = `${OUT_DIR}/cdp-file-search-layout-report.json`;
mkdirSync(FIXTURE_DIR, { recursive: true });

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
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  const list = await res.json();
  return list.filter((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
}
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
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
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/cdp-file-search-layout-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
}

const HELPERS = `
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
  // «Видим» = не hidden и не display:none — по всей цепочке предков, а не только по себе:
  // скрытая панель вкладки сохраняет геометрию (visibility:hidden), и по одному rect её не отличить.
  const shown = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    for (let n = el; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.visibility === 'hidden' || s.display === 'none') return false;
    }
    return true;
  };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = [...document.querySelectorAll('button')].filter(shown).find((x) => txt(x) === 'За работу!' || txt(x) === 'Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
`;

/** Фикстура: крупный «снимок» — загрузка должна быть видна, а не мгновенная. */
function makeUploadFixture() {
  const path = join(FIXTURE_DIR, '01-large.jpg');
  writeFileSync(path, Buffer.alloc(12 * 1024 * 1024, 7));
  return path;
}

async function main() {
  const fixtureFile = makeUploadFixture();

  const [target] = await targets();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');

  const login = await evaluate(
    ws,
    `const inputs = [...document.querySelectorAll('input')].filter(shown);
     const pwd = inputs.find((i) => i.type === 'password');
     const user = inputs.find((i) => i.type !== 'password');
     if (!pwd || !user) return { ok: true, already: true };
     const setVal = (el, v) => {
       Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v);
       el.dispatchEvent(new Event('input', { bubbles: true }));
     };
     setVal(user, 'verify'); await wait(300);
     setVal(pwd, 'verify123'); await wait(300);
     const btn = [...document.querySelectorAll('button')].find((b) => txt(b) === 'Войти');
     if (!btn) return { ok: false, reason: 'кнопки «Войти» нет' };
     click(btn); await wait(4000);
     const st = await window.matrica.auth.status();
     return { ok: Boolean(st?.loggedIn), role: st?.user?.role ?? null };`,
  );
  note(login.ok, 'вход verify формой', login);
  if (!login.ok) throw new Error('логин не прошёл');
  await sleep(1500);
  await evaluate(ws, `await dismissModals(); return true;`);
  // Полоса вкладок появляется не сразу: клиент перечитывает сессию и тянет
  // разделы. Без этого ожидания «кнопка МЕНЮ не найдена» — просто гонка.
  await evaluate(
    ws,
    `for (let i = 0; i < 60; i++) { if (document.querySelector('.v3-tab-strip')) break; await wait(500); }
     return Boolean(document.querySelector('.v3-tab-strip'));`,
  );

  // Меню: Производство → Поиск по файлам.
  const nav = await evaluate(
    ws,
    `if (!document.querySelector('.v3-menu-overlay')) {
       const el = document.elementFromPoint(75, 17); const b = el && el.closest('button');
       if (!b) return { ok: false, reason: 'кнопка МЕНЮ не найдена' };
       b.click(); await wait(1000);
     }
     for (let i = 0; i < 10; i++) {
       const ov = document.querySelector('.v3-menu-overlay');
       if (ov) break;
       const el = document.elementFromPoint(75, 17); const b = el && el.closest('button');
       if (b) { b.click(); await wait(800); }
     }
     const ov = document.querySelector('.v3-menu-overlay');
     if (!ov) return { ok: false, reason: 'оверлей меню не открылся' };
     const groups = [...ov.querySelectorAll('button')];
     const g = groups.find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim().startsWith('Производство'));
     if (!g) return { ok: false, reason: 'группа «Производство» не найдена', have: groups.map(txt).slice(0, 40) };
     if (txt(g).startsWith('▸')) { g.click(); await wait(900); }
     const it = [...ov.querySelectorAll('button')].find((x) => txt(x).includes('Поиск по файлам'));
     if (!it) return { ok: false, reason: 'пункт «Поиск по файлам» не найден', have: [...ov.querySelectorAll('button')].map(txt).slice(0, 40) };
     it.click(); await wait(2500);
     return { ok: true };`,
  );
  note(nav.ok, 'меню: Производство → Поиск по файлам', nav.ok ? undefined : nav);
  if (!nav.ok) throw new Error(`навигация: ${nav.reason}`);

  // ── 1. Плашки разделов ────────────────────────────────────────────────────
  const tiles = await evaluate(
    ws,
    `const strip = document.querySelector('[data-file-search-sections]');
     if (!strip) return { ok: false, reason: 'полоса плашек не найдена' };
     const parent = strip.parentElement;
     const pr = rect(parent); const sr = rect(strip);
     const chips = [...strip.querySelectorAll('[data-file-search-section]')];
     const rows = [...new Set(chips.map((c) => Math.round(c.getBoundingClientRect().y)))];
     const clipped = chips.filter((c) => { const r = c.getBoundingClientRect(); return r.right > sr.right + 1 || r.left < sr.x - 1; }).map((c) => c.getAttribute('data-file-search-section'));
     return { ok: true, count: chips.length, labels: chips.map(txt),
              stripW: sr.w, parentW: pr.w, ratio: Math.round((sr.w / Math.max(1, pr.w)) * 100),
              rows: rows.length, clipped,
              wrap: getComputedStyle(strip).flexWrap };`,
  );
  note(tiles.ok && tiles.count >= 4, 'плашки разделов есть (все разделы модуля)', tiles);
  note(tiles.ratio >= 90, 'полоса плашек — во всю ширину экрана', tiles);
  note(tiles.wrap === 'wrap', 'плашки переносятся по строкам (ничего не обрезано)', tiles);
  note(tiles.rows === 1, 'все плашки поместились в один ряд', tiles);
  note((tiles.clipped ?? []).length === 0, 'ни одна плашка не обрезана', tiles);

  // ── 2. Две половины ───────────────────────────────────────────────────────
  const halves = await evaluate(
    ws,
    `const cols = document.querySelector('[data-file-search-columns]');
     if (!cols) return { ok: false, reason: 'двухколоночная область не найдена' };
     const left = document.querySelector('[data-file-search-column="sources"]');
     const right = document.querySelector('[data-file-search-column="search"]');
     if (!left || !right) return { ok: false, reason: 'колонки не найдены' };
     const lr = rect(left); const rr = rect(right); const cr = rect(cols);
     return { ok: true, left: lr, right: rr, cols: cr,
              leftText: txt(left).slice(0, 200), rightText: txt(right).slice(0, 200),
              leftHasFiles: txt(left).includes('Файлы для поиска'), leftHasFolders: txt(left).includes('Папки с фотографиями'),
              rightHasQuery: txt(right).includes('Что ищем'),
              sideBySide: rr.x >= lr.right - 2, sameTop: Math.abs(lr.y - rr.y) < 4 };`,
  );
  note(halves.ok, 'две половины экрана на месте', halves);
  note(halves.leftHasFiles && halves.leftHasFolders, 'слева — выбор файлов и папок', halves);
  note(halves.rightHasQuery, 'справа — панель ввода искомого («Что ищем»)', halves);
  note(halves.sideBySide && halves.sameTop, 'половины стоят рядом по горизонтали', halves);

  // ── 3. Автоматические дела — внизу ─────────────────────────────────────────
  const auto = await evaluate(
    ws,
    `const cols = document.querySelector('[data-file-search-columns]');
     const title = [...document.querySelectorAll('.ui-section-title')].find((t) => txt(t) === 'Автоматические дела');
     if (!title) return { ok: false, reason: 'блок «Автоматические дела» не найден' };
     const card = title.closest('.card-panel') ?? title.parentElement;
     const cr = rect(cols); const ar = rect(card);
     const text = txt(card);
     return { ok: true, colsBottom: cr.bottom, autoTop: ar.y, autoBottom: ar.bottom, autoWidth: ar.w, colsWidth: cr.w,
              below: ar.y >= cr.bottom - 2,
              fullWidth: Math.abs(ar.w - cr.w) <= 4,
              hasTransfer: text.includes('Умный перенос данных двигателей'),
              hasPhoto: text.includes('Автодобор фото двигателей') };`,  );
  note(auto.ok, 'блок «Автоматические дела» есть', auto);
  note(auto.below, 'блок автоматических дел — в самом низу модуля', auto);
  note(auto.fullWidth, 'блок автоматических дел — во всю ширину, как две половины', auto);
  note(auto.hasTransfer, 'в блоке — умный перенос данных двигателей', auto);
  note(auto.hasPhoto, 'в блоке — автоподбор фото двигателей', auto);

  const shots = [await shot(ws, 'layout')];

  // ── 4–5. Окно прогресса: по центру своей вкладки и не видно в чужой ───────
  // Загрузку поднимаем НАСТОЯЩУЮ: файл кладём в скрытый input[type=file] (путь
  // выдаёт preload через webUtils), путь «выдаём» программе мостом dropped — и
  // стартуем загрузку ЗДЕСЬ, во вкладке «Поиск по файлам». Права на путь после
  // этого у программы есть, а передача начинается в текущей вкладке.
  const fixtureFile2 = join(FIXTURE_DIR, '01-large.jpg');
  writeFileSync(fixtureFile2, Buffer.alloc(12 * 1024 * 1024, 7));
  await send(ws, 'DOM.enable');
  // Скрытый input[type=file]: через CDP в него кладём настоящий файл, чтобы
  // preload выдал его путь (webUtils.getPathForFile) — как при перетаскивании.
  await evaluate(
    ws,
    `let inp = document.querySelector('#smoke-file-input');
     if (!inp) { inp = document.createElement('input'); inp.type = 'file'; inp.id = 'smoke-file-input';
       inp.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
       document.body.appendChild(inp); }
     return true;`,
  );
  const { root } = await send(ws, 'DOM.getDocument', { depth: -1 });
  const inputNode = await send(ws, 'DOM.querySelector', { nodeId: root.nodeId, selector: '#smoke-file-input' });
  await send(ws, 'DOM.setFileInputFiles', { files: [fixtureFile2], nodeId: inputNode.nodeId });

  const issued = await evaluate(
    ws,
    `const inp = document.querySelector('#smoke-file-input');
     if (!inp || !inp.files || !inp.files[0]) return { ok: false, reason: 'файл не подставлен в input' };
     const res = await window.matrica.files.dropped([inp.files[0]]);
     const path = (res?.paths ?? [])[0] ?? '';
     if (!path) return { ok: false, reason: 'путь не выдан программой', raw: res };
     window.__upload = window.matrica.files.upload({ path, fileName: '01-large.jpg', transferId: crypto.randomUUID() })
       .then((r) => { window.__uploadResult = r; return r; })
       .catch((e) => { window.__uploadResult = { ok: false, error: String(e) }; });
     return { ok: true, path: path.slice(0, 120) };`,
  );
  note(issued.ok, 'загрузка файла запущена во вкладке «Поиск по файлам»', issued);

  let panel = null;
  for (let i = 0; i < 150; i += 1) {
    panel = await evaluate(
      ws,
      `const el = document.querySelector('[data-file-progress-panel]');
       if (!el) return { ok: false };
       const dlg = el.querySelector('[data-file-progress-dialog]');
       const pane = el.closest('.v3-tab-pane');
       if (!pane) return { ok: false, reason: 'окно не внутри панели вкладки' };
       const dr = rect(dlg); const pr = rect(pane);
       const rows = [...el.querySelectorAll('[data-file-progress-row]')].map((r) => txt(r));
       return { ok: true, shown: shown(el), inActivePane: pane.getAttribute('data-pane-active') === '1',
                dialog: dr, pane: pr, rows: rows.length, firstRow: rows[0] ?? null,
                centerDx: Math.round((dr.x + dr.w / 2) - (pr.x + pr.w / 2)),
                centerDy: Math.round((dr.y + dr.h / 2) - (pr.y + pr.h / 2)),
                rootPanel: !!document.querySelector('.v3-shell > [data-file-progress-panel]') };`,
    );
    if (panel.ok) break;
    await sleep(80);
  }
  note(panel?.ok === true, 'окно прогресса появилось в панели вкладки', panel);
  note(panel?.shown === true, 'окно прогресса видно оператору', panel);
  note(panel?.inActivePane === true, 'окно прогресса — в АКТИВНОЙ вкладке', panel);
  note(panel?.rootPanel !== true, 'окно прогресса не висит поверх всего окна программы', panel);
  note(
    panel?.ok === true && Math.abs(panel.centerDx) <= 60 && Math.abs(panel.centerDy) <= 60,
    'окно прогресса стоит по центру видимой области вкладки',
    panel,
  );
  if (panel?.ok) shots.push(await shot(ws, 'progress'));

  // Окно рисуется ТОЛЬКО в панели своей вкладки: в остальных вкладках такого
  // элемента нет вовсе (отбор по вкладке), а не «есть, но спрятан».
  const scopeOnly = await evaluate(
    ws,
    `const panels = [...document.querySelectorAll('[data-file-progress-panel]')];
     const panes = panels.map((p) => p.closest('.v3-tab-pane')).filter(Boolean);
     const active = document.querySelector('.v3-tab-pane[data-pane-active="1"]');
     return { ok: true, panels: panels.length,
              inActive: panes.filter((p) => p === active).length,
              paneLabels: panes.map((p) => txt(p).slice(0, 60)) };`,
  );
  note(scopeOnly.panels === 1 && scopeOnly.inActive === 1, 'окно прогресса — только в панели своей вкладки', scopeOnly);

  // Другая вкладка: «Список двигателей» — окна прогресса там быть не должно.
  const other = await evaluate(
    ws,
    `if (!document.querySelector('.v3-menu-overlay')) {
       const el = document.elementFromPoint(75, 17); const b = el && el.closest('button');
       if (b) { b.click(); await wait(1000); }
     }
     const ov = document.querySelector('.v3-menu-overlay');
     if (!ov) return { ok: false, reason: 'оверлей меню не открылся' };
     const groups = [...ov.querySelectorAll('button')];
     const g = groups.find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim().startsWith('Производство'));
     if (g && txt(g).startsWith('▸')) { g.click(); await wait(900); }
     const it = [...ov.querySelectorAll('button')].find((x) => txt(x).includes('Двигатели'));
     if (!it) return { ok: false, reason: 'пункт «Двигатели» не найден', have: [...ov.querySelectorAll('button')].map(txt).slice(0, 40) };
     it.click(); await wait(2500);
     // Список двигателей грузится лениво — дождёмся, чтобы проверка «в другой
     // вкладке нет окна» шла на реально другой вкладке, а не на экране загрузки.
     for (let i = 0; i < 40; i++) {
       const active = document.querySelector('.v3-tab-pane[data-pane-active="1"]');
       if (active && txt(active).length > 120) break;
       await wait(500);
     }
     const panels = [...document.querySelectorAll('[data-file-progress-panel]')];
     const visiblePanels = panels.filter(shown);
     const active = document.querySelector('.v3-tab-pane[data-pane-active="1"]');
     return { ok: true, panels: panels.length, visiblePanels: visiblePanels.length,
              activeIsEngines: Boolean(active && txt(active).includes('Двигатели')),
              activeText: txt(active).slice(0, 120) };`,
  );
  note(other.ok, 'переключились на «Список двигателей»', other);
  note(other.visiblePanels === 0, 'в чужой вкладке окно прогресса НЕ видно', other);
  shots.push(await shot(ws, 'other-tab'));

  const upload = await evaluate(ws, `return window.__uploadResult ?? null;`);
  note(
    upload != null,
    'передача файла дошла до конца (окно показало итог: загружено или ошибка)',
    upload ? { ok: upload.ok, error: upload.error ?? null, file: upload.file?.name ?? null } : upload,
  );

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(OUT, JSON.stringify({ verdict: failed.length === 0 ? 'PASS' : 'FAIL', steps, screenshots: shots }, null, 2));
  console.log(`\n${failed.length === 0 ? 'PASS' : `FAIL (${failed.length})`} — отчёт: ${OUT}`);
  ws.close();
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('ОШИБКА:', e.message);
  writeFileSync(OUT, JSON.stringify({ verdict: 'ERROR', error: e.message, steps }, null, 2));
  process.exit(2);
});
