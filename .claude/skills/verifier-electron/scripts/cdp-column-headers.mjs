#!/usr/bin/env node
// Живая проверка шапок колонок по заказу владельца 10.12.2026 (голосовое 11:49 и 14:33):
//
//   1. отдельного ряда плашек колонок больше нет — управление живёт в шапках;
//   2. шапка нарисована как ячейка Excel (видимые границы) и тянется за боковую границу;
//   3. перетаскивание шапки левой кнопкой меняет порядок колонок;
//   4. крестик на шапке прячет колонку;
//   5. правая кнопка по шапке открывает меню ВСЕХ колонок с галочками; галочка
//      возвращает скрытую колонку (единственный путь возврата);
//   6. при малом числе колонок «номер по порядку» не раздувается на половину окна:
//      колонки прижаты влево, последняя забирает весь остаток ширины;
//   7. при перетаскивании границы колонки справа поровну забирают/отдают место,
//      за правый край экрана ничего не вылезает.
//
//   node .claude/skills/verifier-electron/scripts/cdp-column-headers.mjs

import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
const OUT_DIR = '.verifier-electron';
mkdirSync(OUT_DIR, { recursive: true });

function wsLib() {
  try {
    return require('ws');
  } catch {
    const { execSync } = require('node:child_process');
    const dir = execSync('node -e "console.log(require.resolve(\'ws\'))"', {
      cwd: 'node_modules/.pnpm',
      encoding: 'utf8',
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
/**
 * Рендерер перезагружается на логине и при смене раздела — таргет CDP после
 * этого прежний, и любой вызов падает с «Inspected target navigated or closed».
 * Поэтому соединение живёт в переменной: перед шагом мы переподключаемся
 * к текущему таргету сами.
 */
let currentWs = null;

async function connectToTarget() {
  const list = await targets();
  if (list.length === 0) throw new Error('renderer-таргет не найден');
  currentWs = await connect(list[0].webSocketDebuggerUrl);
  await send(currentWs, 'Runtime.enable');
  await send(currentWs, 'Page.enable');
  return currentWs;
}

async function evaluate(_ws, expression) {
  try {
    const result = await send(currentWs, 'Runtime.evaluate', {
      expression: `(async () => { ${HELPERS} ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
    }
    return result.result.value;
  } catch (error) {
    const text = String(error?.message ?? error);
    if (!text.includes('navigated or closed') && !text.includes('Target closed')) throw error;
    await connectToTarget();
    const result = await send(currentWs, 'Runtime.evaluate', {
      expression: `(async () => { ${HELPERS} ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
    }
    return result.result.value;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(ws, expr, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(ws, `return Boolean(${expr});`)) return true;
    await sleep(300);
  }
  throw new Error(`waitFor: ${label}`);
}
async function shot(_ws, name) {
  const s = await send(currentWs, 'Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/cdp-column-headers-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
}

/** Настоящая мышь: курсор в центр элемента (клик, а не синтетический вызов). */
async function clickAt(ws, box, button = 'left') {
  if (!box) return false;
  const x = Math.round(box.x + box.w / 2);
  const y = Math.round(box.y + box.h / 2);
  await send(currentWs, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
  await sleep(120);
  await send(currentWs, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button,
    buttons: button === 'left' ? 1 : 2,
    clickCount: 1,
  });
  await send(currentWs, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button,
    buttons: 0,
    clickCount: 1,
  });
  await sleep(600);
  return true;
}

const HELPERS = `
  const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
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
  const cellBox = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  /** Шапки колонок списка (только те, что рисует общий компонент). */
  const HEADERS = () => [...document.querySelectorAll('table.list-table thead th[data-list-col-header]')].filter(visible);
  const headerIds = () => HEADERS().map((h) => h.getAttribute('data-list-col-header'));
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
     const setVal = (el, v) => {
       Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v);
       el.dispatchEvent(new Event('input', { bubbles: true }));
     };
     setVal(user, 'verify'); await wait(200);
     setVal(inputs.find((i) => i.type === 'password'), 'verify123'); await wait(200);
     const b = byText('Войти'); if (!b) throw new Error('кнопка «Войти» не найдена');
     click(b); return true;`,
  );
  await waitFor(ws, `!document.querySelector('input[type="password"]')`, 'экран входа закрылся', 30000);
  await evaluate(ws, 'await dismissModals(); return true;');
  return 'форма входа';
}

async function openSection(ws, group, item) {
  const already = await evaluate(
    ws,
    `const tab = [...document.querySelectorAll('.v3-tab')].find((t) => txt(t.querySelector('.v3-tab-label') ?? t).includes(${JSON.stringify(item)}));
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
     const g = groups.find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim().startsWith(${JSON.stringify(group)}));
     if (!g) return { ok: false, reason: 'группа не найдена: ${group}', have: groups.map(txt).slice(0, 40) };
     if (txt(g).startsWith('▸')) { g.click(); await wait(800); }
     const it = [...ov.querySelectorAll('button')].find((x) => txt(x).includes(${JSON.stringify(item)}));
     if (!it) return { ok: false, reason: 'пункт не найден: ${item}' };
     it.click(); await wait(1500);
     return { ok: true };`,
  );
  if (!r?.ok) throw new Error(`меню: ${r?.reason}`);
  return 'через меню';
}

/**
 * Перетаскивание шапки. Настоящий drag-and-drop браузер сам не поднимает по CDP-мыши,
 * поэтому шаг собираем из настоящих DOM-событий Drag (dragstart → dragover → drop) —
 * проверяем поведение приложения (обработчики шапки), а не жест браузера.
 */
async function dragHeader(ws, fromId, toId, side = 'left') {
  const geom = await evaluate(
    ws,
    `const src = document.querySelector('th[data-list-col-header="${fromId}"]');
     const dst = document.querySelector('th[data-list-col-header="${toId}"]');
     if (!src || !dst) return null;
     const dt = new DataTransfer();
     dt.setData('text/plain', '${fromId}');
     src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
     const r = dst.getBoundingClientRect();
     const x = ${JSON.stringify(side)} === 'left' ? Math.round(r.left + 8) : Math.round(r.right - 8);
     const y = Math.round(r.top + r.height / 2);
     const init = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y };
     dst.dispatchEvent(new DragEvent('dragenter', init));
     dst.dispatchEvent(new DragEvent('dragover', init));
     const drop = new DragEvent('drop', init);
     dst.dispatchEvent(drop);
     src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
     return { x, y, started: true, dropped: true };`,
  );
  if (!geom) return { ok: false, reason: 'шапка не найдена' };
  await sleep(700);
  return { ok: true };
}

async function main() {
  const list = await targets();
  if (list.length === 0) throw new Error('renderer-таргет не найден — стек с -Cdp поднят?');
  await connectToTarget();
  // Ссылка на соединение для шагов, которым она нужна как аргумент; сама evaluate
  // работает с currentWs и переподключается сама.
  const ws = currentWs;

  console.log('== подготовка ==');
  await evaluate(
    ws,
    `if (!document.querySelector('.v3-menu-overlay-backdrop')) return 'оверлея не было';
     const ev = (type, key, code) => document.dispatchEvent(new KeyboardEvent(type, { key, code, keyCode: code, bubbles: true }));
     ev('keydown', 'Escape', 27); ev('keyup', 'Escape', 27);
     await wait(700);
     return document.querySelector('.v3-menu-overlay-backdrop') ? 'не закрылся' : 'закрыт';`,
  );

  console.log('== логин ==');
  note(true, `экран входа: ${await login(ws)}`);

  console.log('== двигатели: шапки колонок ==');
  note(true, `раздел: ${await openSection(ws, 'Производство', 'Двигатели')}`);
  await evaluate(ws, `await wait(1500); return true;`);
  // Список рисуется не сразу: план ширин и данные подгружаются отдельно.
  try {
    await waitFor(ws, `document.querySelectorAll('table.list-table thead th[data-list-col-header]').length > 3`, 'шапки колонок появились', 45000);
  } catch (error) {
    note(false, `шапки колонок не появились: ${error?.message ?? error}`);
  }

  // ── 1. Ряда плашек нет ─────────────────────────────────────────────────────────────
  const chips = await evaluate(
    ws,
    `return {
       chipsRow: !!document.querySelector('[data-list-column-chips]'),
       chips: document.querySelectorAll('[data-list-column-chip]').length,
       oldButton: [...document.querySelectorAll('button')].filter(visible).filter((b) => txt(b).includes('Колонки списка')).length,
     };`,
  );
  note(chips.chipsRow === false, 'отдельного ряда плашек колонок нет', chips);
  note(chips.oldButton === 0, 'кнопки «Колонки списка» в интерфейсе нет', chips);

  // ── 2. Шапки на месте, с видимыми границами ────────────────────────────────────────
  const heads = await evaluate(
    ws,
    `const hs = HEADERS();
     const table = hs[0]?.closest('table');
     const rows = hs.map((h) => {
       const cs = getComputedStyle(h);
       const r = h.getBoundingClientRect();
       return {
         id: h.getAttribute('data-list-col-header'),
         border: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor,
         borderWidth: parseFloat(cs.borderTopWidth) || 0,
         cursor: cs.cursor,
         left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width),
       };
     });
     const wrap = table?.parentElement;
     const wrapRect = wrap?.getBoundingClientRect();
     return {
       count: rows.length,
       rows,
       allBordered: rows.every((r) => r.borderWidth > 0),
       cursors: [...new Set(rows.map((r) => r.cursor))],
       tableRight: table ? Math.round(table.getBoundingClientRect().right) : null,
       wrapRight: wrapRect ? Math.round(wrapRect.right) : null,
       innerWidth,
     };`,
  );
  note(heads.count > 3, `шапок колонок на месте (${heads.count})`, { count: heads.count });
  note(heads.allBordered === true, 'у шапок видны границы ячейки (как в Excel)', { sample: heads.rows?.slice(0, 3) });
  note(
    (heads.cursors ?? []).every((c) => c === 'grab' || c === 'grabbing'),
    'над шапкой курсор перетаскивания',
    { cursors: heads.cursors },
  );
  await shot(ws, '1-headers');

  // ── 3. Колонки прижаты влево, последняя забирает остаток ───────────────────────────
  const layout = await evaluate(
    ws,
    `const hs = HEADERS();
     if (!hs.length) return { missing: true };
     const table = hs[0].closest('table');
     // Правая граница окна списка — clientWidth прокручиваемого контейнера: он уже
     // без полосы прокрутки, а getBoundingClientRect её включает.
     let node = table?.parentElement;
     let scroller = null;
     while (node) {
       const ox = getComputedStyle(node).overflowX;
       if (ox === 'auto' || ox === 'scroll') { scroller = node; break; }
       node = node.parentElement;
     }
     const edge = scroller ? Math.round(scroller.getBoundingClientRect().left + scroller.clientWidth) : Math.round(table?.getBoundingClientRect().right ?? 0);
     const rows = hs.map((h) => { const r = h.getBoundingClientRect(); return { id: h.getAttribute('data-list-col-header'), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }; });
     const last = rows[rows.length - 1];
     const first = rows[0];
     const numCol = rows.find((r) => r.id === 'rowNumber') ?? rows[0];
     return {
       rows,
       leftGap: first.left,
       lastRight: last.right,
       wrapRight: edge,
       numWidth: numCol.width,
       numShare: edge ? Math.round((numCol.width / edge) * 100) : null,
       gaps: rows.slice(1).map((r, i) => r.left - rows[i].right).filter((g) => g > 1),
     };`,
  );
  note((layout.gaps ?? []).length === 0, 'между колонками пустого места нет', { gaps: layout.gaps });
  note(
    layout.lastRight != null && layout.wrapRight != null && layout.lastRight >= layout.wrapRight - 2,
    'последняя колонка доходит до правого края окна (забирает остаток ширины)',
    { lastRight: layout.lastRight, wrapRight: layout.wrapRight },
  );
  note(
    layout.numShare == null || layout.numShare <= 25,
    'колонка «номер по порядку» не раздулась на половину окна',
    { numWidth: layout.numWidth, numShare: layout.numShare },
  );

  // ── 4. Перетаскивание шапки меняет порядок ────────────────────────────────────────
  const orderBefore = await evaluate(ws, `return headerIds();`);
  const movable = orderBefore.filter((id) => id !== 'rowNumber' && id !== 'groupNumber');
  if (movable.length < 2) {
    note(false, 'не хватает колонок для проверки перетаскивания', { orderBefore });
  } else {
    const fromId = movable[1];
    const toId = movable[0];
    const drag = await dragHeader(ws, fromId, toId, 'left');
    const orderAfter = await evaluate(ws, `return headerIds();`);
    note(
      orderAfter[0] === fromId && orderBefore[0] === toId,
      'перетаскивание шапки меняет порядок колонок',
      { fromId, toId, orderBefore: orderBefore.slice(0, 4), orderAfter: orderAfter.slice(0, 4) },
    );
    await shot(ws, '2-drag-reorder');
    // Возвращаем порядок как было — стенд живёт между прогонами.
    await dragHeader(ws, fromId, toId, 'right');
  }

  // ── 5. Крестик на шапке прячет колонку ─────────────────────────────────────────────
  const hideTarget = await evaluate(
    ws,
    `const hs = HEADERS();
     const h = hs.find((x) => x.querySelector('[data-list-col-hide]'));
     if (!h) return null;
     const btn = h.querySelector('[data-list-col-hide]');
     return { id: h.getAttribute('data-list-col-header'), box: cellBox(btn), count: hs.length };`,
  );
  if (!hideTarget) {
    note(false, 'крестик скрытия колонки в шапке не найден');
  } else {
    await clickAt(ws, hideTarget.box);
    const hidden = await evaluate(
      ws,
      `return { count: HEADERS().length, has: !!document.querySelector('th[data-list-col-header="${hideTarget.id}"]') };`,
    );
    note(hidden.has === false, 'крестик на шапке прячет колонку', { id: hideTarget.id, ...hidden });
    note(hidden.count === hideTarget.count - 1, 'колонка пропала из шапки списка', {
      before: hideTarget.count,
      after: hidden.count,
    });
    await shot(ws, '3-hidden');

    // ── 6. Правая кнопка: меню всех колонок с галочками ────────────────────────────
    const menu = await evaluate(
      ws,
      `const h = HEADERS()[1] ?? HEADERS()[0];
       if (!h) return { missing: true };
       const r = h.getBoundingClientRect();
       return { x: Math.round(r.left + 10), y: Math.round(r.top + 5) };`,
    );
    await send(currentWs, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: menu.x,
      y: menu.y,
      button: 'right',
      buttons: 2,
      clickCount: 1,
    });
    await send(currentWs, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: menu.x,
      y: menu.y,
      button: 'right',
      buttons: 0,
      clickCount: 1,
    });
    await sleep(700);
    const menuState = await evaluate(
      ws,
      `const m = document.querySelector('[data-list-col-menu]');
       if (!m) return { missing: true };
       const items = [...m.querySelectorAll('[data-list-col-menu-item]')].map((el) => ({
         id: el.getAttribute('data-list-col-menu-item'),
         state: el.getAttribute('data-list-col-menu-item-state'),
         checked: !!el.querySelector('input[type="checkbox"]')?.checked,
         text: txt(el),
       }));
       return { items, count: items.length, hiddenInMenu: items.filter((i) => i.state === 'off').map((i) => i.id), reset: !!m.querySelector('[data-list-col-menu-reset]') };`,
    );
    note(menuState.missing !== true, 'правый клик по шапке открыл меню колонок', { count: menuState.count });
    note(
      (menuState.hiddenInMenu ?? []).includes(hideTarget.id),
      'в меню есть и скрытая колонка (её можно вернуть)',
      { hiddenInMenu: menuState.hiddenInMenu },
    );
    note(menuState.reset === true, 'в меню есть возврат колонок по умолчанию', menuState);
    await shot(ws, '4-context-menu');

    // Возвращаем скрытую колонку галочкой — единственный путь возврата.
    const restored = await evaluate(
      ws,
      `const item = document.querySelector('[data-list-col-menu-item="${hideTarget.id}"] input[type="checkbox"]');
       if (!item) return { missing: true };
       item.click();
       await wait(700);
       return { checked: item.checked, has: !!document.querySelector('th[data-list-col-header="${hideTarget.id}"]') };`,
    );
    note(restored.has === true, 'галочка в меню вернула скрытую колонку', { id: hideTarget.id, ...restored });
    await evaluate(ws, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true;`);
    await sleep(400);

    // ── 7. Ширина: колонки справа забирают место, за край не вылезает ───────────────
    // Сначала сбрасываем ширину колонки в авто (двойной клик по ручке): иначе тяга
    // упрётся в минимум, который прошлый прогон уже выставил, и шаг ничего не покажет.
    const reset = await evaluate(
      ws,
      `const hs = HEADERS();
       const h = hs[1] ?? hs[0];
       const handle = h?.querySelector('[data-col-resize]');
       if (!handle) return null;
       const r = handle.getBoundingClientRect();
       return { x: Math.round(r.left + 2), y: Math.round(r.top + r.height / 2), id: h.getAttribute('data-list-col-header') };`,
    );
    if (reset) {
      await send(currentWs, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: reset.x, y: reset.y, button: 'left', buttons: 1, clickCount: 2 });
      await send(currentWs, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: reset.x, y: reset.y, button: 'left', buttons: 0, clickCount: 2 });
      await sleep(700);
    }
    const before = await evaluate(
      ws,
      `const hs = HEADERS();
       const table = hs[0].closest('table');
       const wrap = table?.parentElement?.parentElement ?? table?.parentElement;
       const h = hs[1] ?? hs[0];
       const handle = h.querySelector('[data-col-resize]');
       const r = h.getBoundingClientRect();
       return {
         ids: headerIds(),
         widths: hs.map((x) => Math.round(x.getBoundingClientRect().width)),
         handleBox: handle ? cellBox(handle) : null,
         edgeX: Math.round(r.right),
         tableRight: Math.round(table.getBoundingClientRect().right),
         wrapRight: wrap ? Math.round(wrap.getBoundingClientRect().right) : null,
         id: h.getAttribute('data-list-col-header'),
       };`,
    );
    if (!before.handleBox) {
      note(false, 'ручка ширины в шапке не найдена');
    } else {
      const box = before.handleBox;
      // Ручка ширины наезжает на соседнюю колонку (right:-5, ширина 10) — целимся
      // в её левую часть, иначе нажатие попадает в следующую шапку.
      const x0 = Math.round(box.x + 2);
      const y0 = Math.round(box.y + box.h / 2);
      await send(currentWs, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0, buttons: 0 });
      await send(currentWs, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 6; i += 1) {
        await send(currentWs, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: x0 - i * 12,
          y: y0,
          button: 'left',
          buttons: 1,
        });
        await sleep(60);
      }
      await send(currentWs, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: x0 - 72, y: y0, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(700);
      const after = await evaluate(
        ws,
        `const hs = HEADERS();
         const table = hs[0].closest('table');
         const wrap = table?.parentElement?.parentElement ?? table?.parentElement;
         return {
           widths: hs.map((x) => Math.round(x.getBoundingClientRect().width)),
           tableRight: Math.round(table.getBoundingClientRect().right),
           wrapRight: wrap ? Math.round(wrap.getBoundingClientRect().right) : null,
           overflow: Math.round(table.getBoundingClientRect().right) - Math.round(wrap.getBoundingClientRect().right),
         };`,
      );
      const idx = before.ids.indexOf(before.id);
      const widthBefore = before.widths[idx] ?? 0;
      const widthAfter = after.widths[idx] ?? 0;
      note(widthAfter < widthBefore, 'перетаскивание границы сужает колонку', {
        id: before.id,
        widthBefore,
        widthAfter,
      });
      const rightGrew = (after.widths ?? []).some(
        (w, i) => i > idx && w > ((before.widths ?? [])[i] ?? w) + 1,
      );
      note(rightGrew === true, 'колонки справа забрали освободившееся место', {
        before: before.widths,
        after: after.widths,
      });
      note(
        (after.overflow ?? 0) <= 2,
        'за правый край экрана ничего не вылезло',
        { tableRight: after.tableRight, wrapRight: after.wrapRight, overflow: after.overflow },
      );
      await shot(ws, '5-resize');
    }
  }

  const failed = steps.filter((s) => !s.ok);
  const report = { total: steps.length, failed: failed.length, steps };
  writeFileSync(`${OUT_DIR}/cdp-column-headers-report.json`, JSON.stringify(report, null, 2), 'utf8');
  console.log(`\nИТОГ: ${steps.length - failed.length}/${steps.length} PASS`);
  console.log(`отчёт: ${OUT_DIR}/cdp-column-headers-report.json`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('СБОЙ ПРОГОНА:', error?.message ?? error);
  console.error(error?.stack ?? '');
  process.exit(2);
});
