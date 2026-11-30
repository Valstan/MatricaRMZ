#!/usr/bin/env node
// Проверка ряда команд отбора в панели фильтров (промт КАРМАНА #266, владелец 30.11.2026).
//
// Заказ владельца: «▲ Сбросить фильтры / Вид контракта / Заказчик / Марка в контракте /
// Исполнение / Горящие двигатели / Срок исполнения / ГОЗ / Наименование ГОЗ / Файлы /
// Доп. соглашения / Двигатели на заводе / Сумма / Дата заключения / Дата исполнения /
// Дата изменения — эти команды должны быть в одной строке, ну когда в ширину открытого окна
// нек входит то переносится на вторую строку».
//
// Что проверяется живьём (в DOM, а не по исходнику):
//   * в широком окне все команды панели лежат в ОДНОЙ строке;
//   * в узком окне ряд переносится на вторую строку — ТОЛЬКО по нехватке ширины;
//   * ни одна команда не пропала, не наезжает на соседнюю и не обрезана.
//
// Ширина окна меняется через Emulation.setDeviceMetricsOverride (вьюпорт рендерера).
// Раздел — «Контракты»: там пятнадцать ступеней отбора.
//
//   node .claude/skills/verifier-electron/scripts/cdp-facet-row.mjs --tag after

import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
const TAG = (() => {
  const i = process.argv.indexOf('--tag');
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : 'check';
})();
const OUT_DIR = '.verifier-electron';
mkdirSync(OUT_DIR, { recursive: true });

function wsLib() {
  try {
    return require('ws');
  } catch {
    const { execSync } = require('node:child_process');
    const dir = execSync('node -e "console.log(require.resolve(\'ws\'))"', {
      cwd: 'node_modules/.pnpm',
      encoding: 'utf-8',
    }).trim();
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
  if (result.exceptionDetails) {
    writeFileSync(`${OUT_DIR}/cdp-facet-row-last-expression.js`, `(async () => { ${HELPERS} ${expression} })()`);
    throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
  }
  return result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(ws, expr, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(ws, `return Boolean(${expr});`)) return true;
    await sleep(300);
  }
  throw new Error(`waitFor: ${label}`);
}
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/cdp-facet-row-${TAG}-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      снимок: ${p}`);
  return p;
}

const HELPERS = `
  const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const setVal = (el, v) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const byText = (label) => [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes(label));
  const PANE = () => document.querySelector('.v3-tab-pane[data-pane-active="1"]') ?? document;
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = byText('За работу!') ?? byText('Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
  const vis = (sel, root) => [...(root ?? PANE()).querySelectorAll(sel)].filter(visible);
`;

async function login(ws) {
  const needLogin = await evaluate(ws, `return Boolean(document.querySelector('input[type="password"]'));`);
  if (!needLogin) {
    await evaluate(ws, 'await dismissModals(); return true;');
    return 'сессия жива';
  }
  await evaluate(
    ws,
    `const inputs = [...document.querySelectorAll('input')].filter(visible);
     const user = inputs.find((i) => i.type !== 'password');
     setVal(user, 'verify'); await wait(200);
     setVal(inputs.find((i) => i.type === 'password'), 'verify123'); await wait(200);
     const b = byText('Войти'); if (!b) throw new Error('кнопка «Войти» не найдена');
     click(b); return true;`,
  );
  await waitFor(ws, `!document.querySelector('input[type="password"]')`, 'экран входа закрылся', 60000);
  await evaluate(ws, 'await dismissModals(); return true;');
  return 'форма входа';
}

/** Раздел «Контракты»: вкладка в группе «Договоры и контрагенты». */
async function openContracts(ws) {
  const already = await evaluate(
    ws,
    `const tab = [...document.querySelectorAll('.v3-tab')].find((t) => txt(t.querySelector('.v3-tab-label') ?? t).includes('Контракты'));
     if (!tab) return false;
     if (tab.getAttribute('data-active') === '1') return true;
     click(tab.querySelector('.v3-tab-label') ?? tab); await wait(1500);
     return true;`,
  );
  if (already) return 'вкладка уже была открыта';

  const r = await evaluate(
    ws,
    `await dismissModals();
     if (!document.querySelector('.v3-menu-overlay')) {
       let b = null;
       for (let i = 0; i < 20 && !b; i++) {
         const el = document.elementFromPoint(75, 17);
         b = el && el.closest('button');
         if (!b) await wait(500);
       }
       if (!b) return { ok: false, reason: 'кнопка МЕНЮ не найдена' };
       b.click(); await wait(1000);
     }
     const ov = document.querySelector('.v3-menu-overlay');
     if (!ov) return { ok: false, reason: 'оверлей меню не открылся' };
     const groups = [...ov.querySelectorAll('button')];
     const g = groups.find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim().startsWith('Договоры'));
     if (!g) return { ok: false, reason: 'группа не найдена', have: groups.map(txt).slice(0, 40) };
     if (txt(g).startsWith('▸')) { g.click(); await wait(800); }
     const it = [...ov.querySelectorAll('button')].find((x) => txt(x).includes('Контракты'));
     if (!it) return { ok: false, reason: 'пункт не найден' };
     it.click(); await wait(1800);
     return { ok: true };`,
  );
  if (!r?.ok) throw new Error(`меню: ${r?.reason}`);
  return 'через меню';
}

/** Панель фильтров открыта, отбор сброшен — иначе измерять нечего. */
async function preparePanel(ws) {
  return evaluate(
    ws,
    `let how = 'панель на виду';
     const pane = PANE();
     const fields = () => vis('[data-facet-field]', pane);
     const toggle = vis('[data-facet-toggle]', pane)[0] ?? null;
     if (fields().length === 0) {
       if (!toggle) return 'ступеней нет, а кнопки «Фильтры» тоже нет';
       click(toggle); await wait(1200);
       how += ', панель открыта кнопкой «Фильтры»';
     }
     const c = pane.querySelector('[data-facet-collapse]');
     if (c && c.getAttribute('aria-expanded') === 'false') { click(c); await wait(800); how += ', панель развёрнута'; }
     const r = vis('[data-facet-reset]', pane)[0];
     if (r && !r.disabled) { click(r); await wait(800); how += ', отбор сброшен'; }
     return how + ', ступеней: ' + fields().length;`,
  );
}

/**
 * Замер ряда команд при текущей ширине окна.
 *
 * Команды: [сворачивание] [«Сбросить фильтры»] [все ступени отбора].
 * Считаем, сколько строк они занимают (по верху прямоугольников), и проверяем,
 * что ни одна не наезжает на соседнюю и не обрезана.
 */
async function measure(ws) {
  return evaluate(
    ws,
    `const pane = PANE();
     const visIn = (sel) => [...pane.querySelectorAll(sel)].filter(visible);
     const cell = visIn('[data-facet-field]');
     const collapse = visIn('[data-facet-collapse]')[0] ?? null;
     const reset = visIn('[data-facet-reset]')[0] ?? null;
     const cmds = [];
     if (collapse) cmds.push({ kind: 'сворачивание', el: collapse, label: txt(collapse) });
     if (reset) cmds.push({ kind: 'сброс', el: reset, label: txt(reset) });
     for (const c of cell) cmds.push({ kind: 'ступень', el: c, label: txt(c) });
     const boxes = cmds.map((c) => {
       const r = c.el.getBoundingClientRect();
       return {
         kind: c.kind, label: c.label,
         left: Math.round(r.left), right: Math.round(r.right),
         top: Math.round(r.top), bottom: Math.round(r.bottom),
         w: Math.round(r.width), h: Math.round(r.height),
         clipped: c.el.scrollWidth > c.el.clientWidth + 1,
       };
     });
     // Строки: кластеры по верху с допуском 3 px (кнопки с рамкой на 2 px выше ячейки).
     const sorted = [...boxes].sort((a, b) => a.top - b.top || a.left - b.left);
     const lines = [];
     for (const b of sorted) {
       const line = lines.find((l) => Math.abs(l[0].top - b.top) <= 3);
       if (line) line.push(b);
       else lines.push([b]);
     }
     for (const l of lines) l.sort((a, b) => a.left - b.left);
     // Наложение соседей по строке: правый край предыдущего должен быть ≤ левого края следующего.
     let overlaps = 0;
     for (const line of lines) {
       for (let i = 1; i < line.length; i++) {
         if (line[i].left < line[i - 1].right - 0.5) overlaps++;
       }
     }
     const bar = pane.querySelector('[data-facet-panel-bar]');
     const body = pane.querySelector('[data-facet-panel-body]');
     const panel = pane.querySelector('[data-engine-facets]');
     return {
       innerWidth: window.innerWidth,
       commands: boxes.length,
       steps: cell.length,
       lines: lines.length,
       perLine: lines.map((l) => l.map((b) => b.label)),
       overlaps,
       clipped: boxes.filter((b) => b.clipped).map((b) => b.label),
       hasBar: Boolean(bar),
       hasBodyRow: Boolean(body),
       barChildren: bar ? [...bar.children].map((el) =>
         el.getAttribute('data-facet-collapse') != null ? 'сворачивание'
         : el.getAttribute('data-facet-reset') != null ? 'сброс'
         : el.getAttribute('data-facet-chip-row') != null ? 'плашки'
         : el.getAttribute('data-facet-column') != null ? 'ступень'
         : el.getAttribute('data-facet-chip-group') != null ? 'группа плашек'
         : 'прочее') : [],
       panelH: panel ? Math.round(panel.getBoundingClientRect().height) : null,
     };`,
  );
}

async function setViewport(ws, width, height) {
  await send(ws, 'Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await sleep(900);
}

/** Пятнадцать ступеней отбора договоров — как их назвал владелец 30.11.2026. */
const OWNER_STEPS = [
  'Вид контракта', 'Заказчик', 'Марка в контракте', 'Исполнение', 'Горящие двигатели',
  'Срок исполнения', 'ГОЗ', 'Наименование ГОЗ', 'Файлы', 'Доп. соглашения',
  'Двигатели на заводе', 'Сумма', 'Дата заключения', 'Дата исполнения', 'Дата изменения',
];

async function main() {
  const list = await targets();
  if (list.length === 0) throw new Error('renderer-таргет не найден — стек с -Cdp поднят?');
  const ws = await connect(list[0].webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');

  console.log('== подготовка ==');
  note(true, `экран входа: ${await login(ws)}`);
  note(true, `раздел: ${await openContracts(ws)}`);
  const prep = await preparePanel(ws);
  note(/ступеней: \d+/.test(prep ?? '') && !/ступеней нет/.test(prep ?? ''), `панель фильтров: ${prep}`);

  const results = {};

  // ── Широкое окно: все команды в одну строку ─────────────────────────────────────────
  await setViewport(ws, 1920, 1080);
  const wide = await measure(ws);
  results.wide = wide;
  console.log(`      широкое окно: ${wide.innerWidth}px, команд ${wide.commands}, строк ${wide.lines}`);
  await shot(ws, 'wide');

  // ── Узкое окно: перенос на вторую строку, ничего не пропало ──────────────────────────
  await setViewport(ws, 900, 900);
  const narrow = await measure(ws);
  results.narrow = narrow;
  console.log(`      узкое окно: ${narrow.innerWidth}px, команд ${narrow.commands}, строк ${narrow.lines}`);
  await shot(ws, 'narrow');

  await setViewport(ws, 1920, 1080);

  note(wide.commands === wide.steps + 2, 'в ряду есть и сворачивание, и сброс, и все ступени', {
    commands: wide.commands,
    steps: wide.steps,
  });
  note(wide.lines === 1, 'широкое окно: все команды в ОДНОЙ строке', {
    lines: wide.lines,
    perLine: wide.perLine,
  });
  note(narrow.lines >= 2, 'узкое окно: ряд перенёсся на вторую строку (только по нехватке ширины)', {
    lines: narrow.lines,
  });
  note(narrow.commands === narrow.steps + 2 && narrow.commands === wide.commands, 'ни одна команда не пропала', {
    wide: wide.commands,
    narrow: narrow.commands,
  });
  note(wide.overlaps === 0 && narrow.overlaps === 0, 'команды не наезжают друг на друга', {
    wide: wide.overlaps,
    narrow: narrow.overlaps,
  });
  note(wide.clipped.length === 0 && narrow.clipped.length === 0, 'ни одна команда не обрезана', {
    wide: wide.clipped,
    narrow: narrow.clipped,
  });
  const missing = OWNER_STEPS.filter(
    (label) => !wide.perLine.flat().some((l) => l.replace(/\s*\(\d+\)$/, '') === label),
  );
  note(missing.length === 0, 'все 15 ступеней владельца на месте', { missing });

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(
    `${OUT_DIR}/cdp-facet-row-${TAG}-report.json`,
    JSON.stringify({ tag: TAG, port: PORT, takenAt: new Date().toISOString(), steps, results, failed: failed.length }, null, 2),
  );
  console.log(`\n== итог: ${steps.length - failed.length}/${steps.length} PASS ==`);
  ws.close();
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(`FATAL: ${e.message}`);
  process.exit(2);
});
