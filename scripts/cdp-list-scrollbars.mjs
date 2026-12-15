#!/usr/bin/env node
/**
 * CDP-замер: полосы прокрутки в списках (заказ владельца 09.12.2026).
 *
 * Вопрос владельца: «после правки ширин колонок горизонтальная прокрутка ушла, а
 * вертикальная осталась — я ожидал, что её тоже не будет». Ответ должен быть
 * ФАКТОМ, а не мнением: сколько в списке полос прокрутки, какие это боксы, что
 * ими прокручивается и нужен ли этот скролл по существу.
 *
 * Скрипт НИЧЕГО не меняет: только меряет и снимает. Отвечает на вопросы:
 *   1) какие элементы страницы прокручиваются (вертикально и горизонтально);
 *   2) ширина полосы прокрутки (занимает ли она место в макете);
 *   3) сколько строк списка в боксе и сколько он показывает — есть ли смысл в
 *      вертикальной полосе (длинный список) или это пустой бокс;
 *   4) есть ли ещё горизонтальная прокрутка (после PR #2416 её быть не должно).
 *
 *   node scripts/cdp-list-scrollbars.mjs            # стенд lane3 (CDP 9225)
 *   MATRICA_CDP_PORT=9223 node scripts/cdp-list-scrollbars.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9225';
const OUT_DIR = '.verifier-electron';
const OUT = `${OUT_DIR}/cdp-list-scrollbars-report.json`;
mkdirSync(OUT_DIR, { recursive: true });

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
async function appTarget() {
  const list = await targets();
  return list.find((t) => String(t.url).includes('127.0.0.1:517')) ?? list.find((t) => String(t.title).includes('Матрица')) ?? list[0];
}
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
let msgId = 0;
function send(ws, method, params = {}, timeoutMs = 30000) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), timeoutMs);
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
async function evaluate(ws, expression, timeoutMs = 60000) {
  const result = await send(
    ws,
    'Runtime.evaluate',
    { expression: `(async () => { ${HELPERS} ${expression} })()`, awaitPromise: true, returnByValue: true },
    timeoutMs,
  );
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
  return result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/cdp-list-scrollbars-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
}

const HELPERS = `
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const call = async (fn, ms = 15000) => {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('bridge timeout ' + ms)), ms));
    return Promise.race([Promise.resolve().then(fn), timeout]);
  };
  const byText = (label) => [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes(label));
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = byText('За работу!') ?? byText('Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
  const setNativeValue = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const loginByForm = async (username, password) => {
    const inputs = [...document.querySelectorAll('input')].filter(visible);
    const pass = inputs.find((i) => i.type === 'password');
    const login = inputs.find((i) => i !== pass && i.type !== 'password');
    if (!login || !pass) return { ok: false, reason: 'поля формы входа не найдены' };
    setNativeValue(login, username);
    setNativeValue(pass, password);
    await wait(200);
    const btn = byText('Войти');
    if (!btn) return { ok: false, reason: 'кнопка «Войти» не найдена' };
    click(btn);
    for (let i = 0; i < 60; i++) {
      const st = await call(() => window.matrica.auth.status(), 8000);
      if (st && st.loggedIn) return { ok: true, who: st.user?.username ?? username, st };
      await wait(500);
    }
    return { ok: false, reason: 'вход не состоялся' };
  };
  const menuButton = () => [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('МЕНЮ'));
  const openSection = async (itemText, alreadyOpenMarker) => {
    if (alreadyOpenMarker && document.body.innerText.includes(alreadyOpenMarker)) return true;
    const menuBtn = menuButton();
    if (!menuBtn) return false;
    if (!document.querySelector('.v3-menu-overlay')) { click(menuBtn); await wait(1800); }
    for (let attempt = 0; attempt < 3; attempt++) {
      const g = [...document.querySelectorAll('.v3-menu-overlay button')]
        .find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim() === 'Производство');
      if (g && txt(g).startsWith('▸')) { click(g); await wait(2000); }
      const it = [...document.querySelectorAll('.v3-menu-overlay button')].find((x) => txt(x).includes(itemText));
      if (it) { click(it); await wait(3000); return true; }
      await wait(800);
    }
    return false;
  };
`;

/** Меряет все прокручиваемые боксы страницы. */
const MEASURE = `
  const rows = [];
  for (const el of document.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    const vCapable = cs.overflowY === 'auto' || cs.overflowY === 'scroll';
    const hCapable = cs.overflowX === 'auto' || cs.overflowX === 'scroll';
    const vScroll = vCapable && el.scrollHeight > el.clientHeight + 1;
    const hScroll = hCapable && el.scrollWidth > el.clientWidth + 1;
    if (!vScroll && !hScroll) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const border = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
    const tableRows = el.querySelectorAll('tr').length;
    rows.push({
      tag: el.tagName.toLowerCase(),
      cls: String(el.className ?? '').slice(0, 80),
      marks: [...el.attributes].filter((a) => a.name.startsWith('data-')).map((a) => a.name + '=' + a.value).join(' ').slice(0, 160),
      vScroll, hScroll,
      clientH: el.clientHeight, scrollH: el.scrollHeight,
      clientW: el.clientWidth, scrollW: el.scrollWidth,
      barPx: Math.round(el.offsetWidth - el.clientWidth - border),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      tableRows,
      text: txt(el).slice(0, 80),
    });
  }
  const listTable = document.querySelector('table.list-table');
  const tableInfo = listTable
    ? {
        width: Math.round(listTable.getBoundingClientRect().width),
        scrollWidth: listTable.scrollWidth,
        clientWidth: listTable.clientWidth,
        rows: listTable.querySelectorAll('tr').length,
        visibleRows: [...listTable.querySelectorAll('tr')].filter(visible).length,
      }
    : null;
  return {
    boxes: rows,
    table: tableInfo,
    viewport: { w: window.innerWidth, h: window.innerHeight },
    documentScroll: {
      scrollHeight: document.documentElement.scrollHeight,
      clientHeight: document.documentElement.clientHeight,
    },
  };
`;

async function main() {
  const target = await appTarget();
  if (!target) throw new Error('нет renderer-таргета — стенд не поднят');
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  await sleep(2500);

  const login = await evaluate(
    ws,
    `const session = async () => {
       const st = await call(() => window.matrica.auth.status(), 15000);
       if (!st || !st.loggedIn) return null;
       return { ok: true, who: typeof st.user === 'string' ? st.user : (st.user?.username ?? 'неизвестно'), already: true };
     };
     const already = await session();
     if (already) return already;
     for (const [u, p] of [['valstan', 'valstan-dev'], ['verify', 'verify123']]) {
       const r = await loginByForm(u, p);
       if (r && r.ok) return r;
     }
     return { ok: false, reason: 'вход не прошёл' };`,
    120000,
  );
  note(login.ok, 'вход в клиент (формой)', { who: login.who });
  if (!login.ok) throw new Error(`вход не прошёл: ${login.reason}`);
  await sleep(2500);
  await evaluate(ws, `await dismissModals(); return true;`);

  // Маркер «Двигатели» встречается и в меню (закреплённый пункт), поэтому ранний выход
  // по нему ошибочен: открываем меню и кликаем пункт руками.
  const opened = await evaluate(ws, `return await openSection('Двигатели');`);
  note(opened === true, 'раздел «Двигатели» открыт');
  await sleep(5000);

  // Догоняем реплику: список читает данные из неё, а не с сервера напрямую. После
  // синка страницу перезагружаем — иначе список покажет снимок на момент открытия.
  const synced = await evaluate(
    ws,
    `for (let i = 0; i < 3; i++) {
       try { await call(() => window.matrica.sync.run(), 30000); } catch (e) {}
       await wait(1500);
     }
     const r = await call(() => window.matrica.engines.list(), 30000);
     const rows = r?.items ?? r?.rows ?? r ?? [];
     return { ok: Array.isArray(rows), count: rows.length };`,
    120000,
  );
  note(synced.ok === true, 'реплика догнана', synced);
  await send(ws, 'Page.reload', { ignoreCache: false });
  await sleep(9000);
  const reopened = await evaluate(ws, `return await openSection('Двигатели');`);
  note(reopened === true, 'раздел «Двигатели» открыт после перезагрузки');
  await sleep(6000);

  const measured = await evaluate(ws, MEASURE);
  const vertical = measured.boxes.filter((b) => b.vScroll);
  const horizontal = measured.boxes.filter((b) => b.hScroll);

  console.log('\n=== Прокручиваемые боксы страницы ===');
  for (const b of measured.boxes) {
    console.log(
      [
        b.tag.padEnd(8),
        (b.marks || b.cls).slice(0, 60).padEnd(60),
        `v=${b.vScroll ? 'ДА' : 'нет'}`.padEnd(9),
        `h=${b.hScroll ? 'ДА' : 'нет'}`.padEnd(9),
        `высота ${b.clientH}/${b.scrollH}`.padEnd(20),
        `ширина ${b.clientW}/${b.scrollW}`.padEnd(20),
        `полоса ${b.barPx}px`.padEnd(12),
        `строк ${b.tableRows}`,
      ].join(' '),
    );
  }
  console.log('\n=== Итог ===');
  console.log(`боксов с ВЕРТИКАЛЬНОЙ прокруткой: ${vertical.length}`);
  console.log(`боксов с ГОРИЗОНТАЛЬНОЙ прокруткой: ${horizontal.length}`);
  console.log(`таблица: ${JSON.stringify(measured.table)}`);
  console.log(`окно: ${JSON.stringify(measured.viewport)}, документ: ${JSON.stringify(measured.documentScroll)}`);

  const shots = [];
  shots.push(await shot(ws, 'list'));
  const scroller = await evaluate(ws, `
    const el = [...document.querySelectorAll('*')].find((e) => {
      const cs = getComputedStyle(e);
      return (cs.overflowY === 'auto' || cs.overflowY === 'scroll') && e.scrollHeight > e.clientHeight + 1 && e.clientHeight > 200;
    });
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const x = Math.max(0, Math.round(r.x));
    const y = Math.max(0, Math.round(r.y));
    return {
      x,
      y,
      w: Math.max(1, Math.min(Math.round(r.width), window.innerWidth - x)),
      h: Math.max(1, Math.min(Math.round(r.height), window.innerHeight - y)),
    };
  `);
  if (scroller) {
    // У клипа CDP поля называются width/height (не w/h) — иначе «Invalid parameters».
    const s = await send(ws, 'Page.captureScreenshot', {
      format: 'png',
      clip: { x: scroller.x, y: scroller.y, width: scroller.w, height: scroller.h, scale: 1 },
    });
    const p = `${OUT_DIR}/cdp-list-scrollbars-scroller.png`;
    writeFileSync(p, Buffer.from(s.data, 'base64'));
    console.log(`      скриншот бокса прокрутки: ${p}`);
    shots.push(p);
  }

  const report = { at: new Date().toISOString(), port: PORT, steps, measured, shots };
  writeFileSync(OUT, JSON.stringify(report, null, 2));
  console.log(`\nотчёт: ${OUT}`);
  // WebSocket держит цикл событий живым — закрываем и выходим, иначе скрипт «висит».
  try {
    ws.close();
  } catch {
    /* уже закрыт */
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('ОШИБКА:', e.message);
  writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), port: PORT, steps, error: String(e.message) }, null, 2));
  process.exit(1);
});
