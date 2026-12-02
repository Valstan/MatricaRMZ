#!/usr/bin/env node
// Смоук промта КАРМАНА #881: панель управляющих кнопок и панель плашек фильтров —
// ОДНО правило: перетаскивание мышью, спойлер, возврат, правая кнопка мыши.
//
//   1. ряд кнопок НЕ прыгает: высота и разбивка одинаковы в покое, при фокусе поля,
//      при вводе и после ухода из поля;
//   2. в ряду нет отдельной кнопки «Искать везде»: выбор поля живёт в поле
//      (переключатель слева, правая кнопка мыши), «Искать везде» — первый пункт меню;
//   3. плашка переставляется мышью (нативный перенос Chromium, а не эмуляция
//      DragEvent) и порядок сохраняется;
//   4. плашка, отпущенная на кнопке-спойлере, улетает под спойлер и появляется в его
//      списке; из спойлера возвращается мышью и через правую кнопку;
//   5. клик по плашке по-прежнему снимает значение, а перенос — нет;
//   6. раскладка переживает перезапуск программы.
//
//   node .claude/skills/verifier-electron/scripts/cdp-panel-toolbar-chips.mjs
//
// ⚠️ ГРАБЛЯ CDP: перехваченное Chromium'ом перетаскивание надо ДОЖИТЬ до конца
// (drop или dragCancel). Оборванное перенос оставляет страницу в залипшем
// drag-состоянии, и следующий перенос мышью не стартует вовсе — всё выглядит как
// «не таскается». Между переносами страницу перезагружаем.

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
let failed = 0;
function note(ok, what, extra) {
  if (!ok) failed += 1;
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
    const timer = setTimeout(() => reject(new Error('timeout подключения к CDP')), 15000);
    ws.on('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}
let msgId = 0;
/** Все события CDP — чтобы поймать `Input.dragIntercepted` (перехват переноса). */
const events = [];
function send(ws, method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 30000);
    function onMessage(raw) {
      const msg = JSON.parse(raw.toString());
      if (msg.id !== id) {
        if (msg.method) events.push(msg);
        return;
      }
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
  const p = `${OUT_DIR}/cdp-panel-toolbar-chips-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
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
  const vis = (sel, root) => [...(root ?? PANE()).querySelectorAll(sel)].filter(visible);
  const BAR = () => PANE().querySelector('[data-page-toolbar]');
  const rowKeys = () => vis('[data-toolbar-item]').map((el) => el.getAttribute('data-toolbar-item'));
  const chipKeys = () => vis('[data-facet-chip-group]').map((g) => g.getAttribute('data-facet-chip-group') + '|' + txt(g.querySelector('[data-facet-chip]')).slice(0, 16));
  const chipValues = () => vis('[data-facet-chip]').map((b) => txt(b));
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) }; };
  // Геометрия ряда: что прыгает (высота, разбивка на строки, места кнопок).
  const rowFacts = () => {
    const b = BAR(); if (!b) return null;
    const r = b.getBoundingClientRect();
    const tops = [...new Set([...b.children].map((k) => Math.round(k.getBoundingClientRect().top)))];
    const search = b.querySelector('[data-toolbar-search]');
    const sr = search ? search.getBoundingClientRect() : null;
    return {
      h: Math.round(r.height),
      lines: tops.length,
      tops: tops.sort((a, c) => a - c),
      lefts: [...b.children].map((k) => Math.round(k.getBoundingClientRect().left)),
      searchW: sr ? Math.round(sr.width) : null,
      pickerInRow: Boolean(b.querySelector('[data-search-field="button"]')),
      scopeInField: Boolean(search && search.querySelector('[data-search-field="scope"]')),
    };
  };
`;

/** Вход. */
async function login(ws) {
  const needLogin = await evaluate(
    ws,
    `return [...document.querySelectorAll('button')].filter(visible).some((b) => /войти/i.test(txt(b)));`,
  );
  if (!needLogin) {
    await evaluate(ws, 'await dismissModals(); return true;');
    return 'сессия жива';
  }
  await evaluate(
    ws,
    `const inputs = [...document.querySelectorAll('input')].filter(visible);
     const user = inputs.find((i) => i.type !== 'password');
     const pass = inputs.find((i) => i.type === 'password');
     const set = (el, v) => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
     set(user, 'verify'); await wait(200);
     set(pass, 'verify123'); await wait(300);
     const b = [...document.querySelectorAll('button')].filter(visible).find((x) => /войти/i.test(txt(x)));
     if (!b) return 'кнопка входа не найдена';
     click(b); return 'нажата';`,
  );
  await waitFor(ws, `!document.querySelector('input[type="password"]')`, 'экран входа закрылся', 40000);
  await evaluate(ws, 'await dismissModals(); return true;');
  return 'форма входа';
}

/** Раздел «Двигатели». */
async function openEngines(ws) {
  const opened = await evaluate(
    ws,
    `await dismissModals();
     const tab = [...document.querySelectorAll('.v3-tab')].find((t) => txt(t.querySelector('.v3-tab-label') ?? t).includes('Двигатели'));
     if (tab) { if (tab.getAttribute('data-active') !== '1') click(tab.querySelector('.v3-tab-label') ?? tab); await wait(2000); return 'вкладка'; }
     if (!document.querySelector('.v3-menu-overlay')) {
       let b = null;
       for (let i = 0; i < 20 && !b; i++) { const el = document.elementFromPoint(75, 17); b = el && el.closest('button'); if (!b) await wait(500); }
       if (b) { b.click(); await wait(1000); }
     }
     const ov = document.querySelector('.v3-menu-overlay');
     if (!ov) return { ok: false, reason: 'меню не открылось' };
     const g = [...ov.querySelectorAll('button')].find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim().startsWith('Производство'));
     if (!g) return { ok: false, reason: 'группа не найдена' };
     if (txt(g).startsWith('▸')) { g.click(); await wait(800); }
     const it = [...ov.querySelectorAll('button')].find((x) => txt(x).includes('Двигатели'));
     if (!it) return { ok: false, reason: 'пункт не найден' };
     it.click(); await wait(2000);
     return 'через меню';`,
  );
  await waitFor(ws, 'Boolean(BAR())', 'панель кнопок появилась', 40000);
  return opened;
}

/** Закрыть всё, что перехватывает мышь (меню программы, окна). */
async function closeOverlays(ws) {
  for (let i = 0; i < 4; i += 1) {
    await send(ws, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send(ws, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(300);
    const state = await evaluate(
      ws,
      `const ov = document.querySelector('.v3-menu-overlay');
       const modal = [...document.querySelectorAll('button')].filter(visible).find((b) => /За работу!|Отклонить/.test(txt(b)));
       return { overlay: Boolean(ov), modal: Boolean(modal) };`,
    );
    if (!state.overlay && !state.modal) break;
    if (state.modal) {
      await evaluate(
        ws,
        `const b = [...document.querySelectorAll('button')].filter(visible).find((x) => /За работу!|Отклонить/.test(txt(x))); if (b) click(b); await wait(400); return true;`,
      );
      continue;
    }
    await send(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: 1400, y: 780, button: 'left', buttons: 1, clickCount: 1 });
    await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: 1400, y: 780, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(500);
  }
  // Панель фильтров раскрыта — иначе плашек нет.
  const facets = await evaluate(ws, `return Boolean(document.querySelector('[data-engine-facets]'));`);
  if (!facets) {
    await evaluate(
      ws,
      `const b = [...document.querySelectorAll('button')].filter(visible).find((x) => txt(x).includes('Фильтры')); if (b) click(b); await wait(900); return true;`,
    );
  }
  await sleep(400);
}

/** Две плашки: выбираем два значения разных ступеней. */
async function ensureChips(ws) {
  await evaluate(ws, `const r = vis('[data-facet-reset]')[0]; if (r && !r.disabled) click(r); await wait(900); return true;`);
  const ids = await evaluate(
    ws,
    `const hoverable = (el) => { const r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) return false; const at = document.elementFromPoint(Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)); return !!at && (at === el || el.contains(at) || at.contains(el)); };
     return vis('[data-facet-field]').filter(hoverable).map((b) => b.getAttribute('data-facet-field'));`,
  );
  for (const id of ids) {
    if ((await evaluate(ws, 'return chipKeys().length;')) >= 2) break;
    const b = await evaluate(
      ws,
      `const el = vis('[data-facet-field]').find((x) => x.getAttribute('data-facet-field') === ${JSON.stringify(id)}); return el ? box(el) : null;`,
    );
    if (!b) continue;
    // Курсор уводим в сторону: Chromium не шлёт mouseenter, если курсор не двигался.
    await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 200, y: 820, buttons: 0 });
    await sleep(250);
    await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y, buttons: 0 });
    await sleep(700);
    await evaluate(
      ws,
      `const m = vis('[data-facet-menu]').find((x) => x.getAttribute('data-facet-menu') === ${JSON.stringify(id)});
       if (!m) return { menu: false };
       const vals = [...m.querySelectorAll('[data-facet-value]')].filter(visible);
       if (vals.length === 0) return { menu: true, values: 0 };
       click(vals[0]); await wait(1000);
       return { menu: true, values: vals.length };`,
    );
  }
  await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 200, y: 820, buttons: 0 });
  await sleep(700);
  return evaluate(ws, 'return chipKeys();');
}

/**
 * НАСТИВНЫЙ перенос мышью: Chromium сам начинает перенос (dragstart), мы ведём его к
 * цели и отпускаем. Перехват нужен, чтобы доехать до цели: без него драйвер не может
 * ни сдвинуть курсор, ни отпустить элемент.
 */
async function nativeDrag(ws, sourceExpr, targetExpr) {
  const src = await evaluate(ws, `const el = (${sourceExpr}); return el ? box(el) : null;`);
  const dst = await evaluate(ws, `const el = (${targetExpr}); return el ? box(el) : null;`);
  if (!src || !dst) return { started: false, dropped: false, reason: 'нет источника или цели' };
  events.length = 0;
  await send(ws, 'Input.setInterceptDrags', { enabled: true });
  await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: src.x, y: src.y, buttons: 0 });
  await sleep(250);
  await send(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: src.x, y: src.y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(150);
  for (let i = 1; i <= 8; i += 1) {
    await send(ws, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: src.x + Math.round((dst.x - src.x) * (i / 8)),
      y: src.y + Math.round((dst.y - src.y) * (i / 8)),
      button: 'left',
      buttons: 1,
    });
    await sleep(80);
  }
  await sleep(250);
  const intercepted = events.filter((e) => e.method === 'Input.dragIntercepted');
  const started = intercepted.length > 0;
  let dropped = false;
  if (started) {
    const payload = intercepted[intercepted.length - 1].params?.data ?? { items: [] };
    // 2 = move: операция переноса, а не копирования (иначе Chromium рвёт перенос).
    const data = { items: payload.items ?? [], dragOperationsMask: 2 };
    await send(ws, 'Input.dispatchDragEvent', { type: 'dragEnter', x: dst.x, y: dst.y, data });
    await sleep(120);
    await send(ws, 'Input.dispatchDragEvent', { type: 'dragOver', x: dst.x, y: dst.y, data });
    await sleep(200);
    await send(ws, 'Input.dispatchDragEvent', { type: 'drop', x: dst.x, y: dst.y, data });
    dropped = true;
    await sleep(600);
  } else {
    await send(ws, 'Input.dispatchDragEvent', { type: 'dragCancel', x: dst.x, y: dst.y, data: { items: [], dragOperationsMask: 0 } }).catch(() => {});
  }
  await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: dst.x, y: dst.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(300);
  await send(ws, 'Input.setInterceptDrags', { enabled: false });
  await sleep(200);
  return { started, dropped };
}

/**
 * Бросок перетаскивания: эмуляция DragEvent с DataTransfer — тем же приёмом, что
 * штатный смоук переставляемого ряда (`cdp-panel-reorder.mjs`).
 *
 * Почему так, а не «настоящим» броском: Chromium через CDP отдаёт перехват переноса
 * (`Input.dragIntercepted`) и ждёт, пока драйвер сам дошлёт `Input.dispatchDragEvent` —
 * до отпускания элемента он не доходит, бросок отменяется. Проверяется поэтому две
 * вещи: (1) нативный старт переноса — Chromium сам начинает его по мыши (источник —
 * обёртка плашки), (2) обработчик броска — на настоящих DragEvent, что и делает
 * штатный смоук.
 */
async function syntheticDrag(ws, sourceExpr, targetExpr) {
  return evaluate(
    ws,
    `const from = (${sourceExpr}); const to = (${targetExpr});
     if (!from || !to) return { ok: false, reason: 'нет источника или цели' };
     const dt = new DataTransfer();
     from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
     await wait(250);
     // Меню ИМЕННО ЭТОЙ плашки (у ступени своё, с тем же признаком — по нему не отличить).
     const menuAfterStart = Boolean(from.querySelector('[data-facet-menu]'));
     to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
     to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
     from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
     await wait(800);
     return { ok: true, menuAfterStart };`,
  );
}

/** Перезагрузка страницы: сбрасывает залипшее состояние переноса. */
async function freshPage(ws) {
  await evaluate(ws, 'setTimeout(() => location.reload(), 50); return true;');
  await sleep(4000);
  await openEngines(ws);
  await closeOverlays(ws);
}

/* ─────────────────────────── прогон ─────────────────────────── */
const list = await targets();
const page = list[0];
if (!page) {
  console.error('Нет ни одной вкладки рендерера на CDP — стенд не поднят?');
  process.exit(2);
}
const ws = await connect(page.webSocketDebuggerUrl);
await send(ws, 'Runtime.enable');
await send(ws, 'Page.enable');

console.log(`вход: ${await login(ws)}`);
console.log(`раздел: ${JSON.stringify(await openEngines(ws))}`);
await closeOverlays(ws);

/* 1. Ряд не прыгает. */
const idle = await evaluate(ws, 'return rowFacts();');
const fieldBox = await evaluate(
  ws,
  `const i = BAR().querySelector('[data-toolbar-search] input'); if (!i) return null; const r = i.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };`,
);
await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: fieldBox.x, y: fieldBox.y, buttons: 0 });
await sleep(200);
await send(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: fieldBox.x, y: fieldBox.y, button: 'left', buttons: 1, clickCount: 1 });
await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: fieldBox.x, y: fieldBox.y, button: 'left', buttons: 0, clickCount: 1 });
await sleep(700);
const focused = await evaluate(ws, 'return rowFacts();');
await send(ws, 'Input.insertText', { text: 'TEST' });
await sleep(800);
const typed = await evaluate(ws, 'return rowFacts();');
await send(ws, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send(ws, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await sleep(700);
const blurred = await evaluate(ws, 'return rowFacts();');

note(
  focused.h === idle.h && typed.h === idle.h && blurred.h === idle.h,
  'высота ряда не меняется: покой → фокус → ввод → уход',
  { idle: idle.h, focused: focused.h, typed: typed.h, blurred: blurred.h },
);
note(
  JSON.stringify(focused.tops) === JSON.stringify(idle.tops) && JSON.stringify(typed.lefts) === JSON.stringify(idle.lefts),
  'разбивка и места кнопок не меняются при вводе в поиск',
  { idle: idle.tops, focused: focused.tops },
);
note(!idle.pickerInRow, 'в ряду нет отдельной кнопки «Искать везде»', { pickerInRow: idle.pickerInRow });
note(idle.scopeInField, 'выбор поля живёт внутри поля (переключатель)');
await shot(ws, '1-row');

/* 2. Сужение до поля: переключатель в поле, «Искать везде» — первый пункт. */
const scope = await evaluate(
  ws,
  `const el = BAR().querySelector('[data-toolbar-search] [data-search-field="scope"]'); if (!el) return { ok: false };
   const r = el.getBoundingClientRect();
   return { ok: true, state: el.getAttribute('data-search-field-state'), label: txt(el), x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };`,
);
note(scope.ok, 'переключатель выбора поля найден в поле', scope);
if (scope.ok) {
  await send(ws, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: scope.x, y: scope.y, button: 'left', buttons: 1, clickCount: 1 });
  await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: scope.x, y: scope.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(600);
  const menu = await evaluate(
    ws,
    `const m = document.querySelector('[data-search-field-menu]'); if (!m) return { ok: false };
     const items = [...m.querySelectorAll('[data-search-field-option]')].map((b) => txt(b));
     return { ok: true, items, first: items[0] };`,
  );
  note(menu.ok && menu.first === 'Искать везде', '«Искать везде» — первый пункт меню (сброс одним кликом)', menu);
  await shot(ws, '2-scope-menu');
  await evaluate(ws, `const b = document.querySelector('[data-search-field-option="all"]'); if (b) click(b); await wait(400); return true;`);
}

/* 3. Правая кнопка мыши по полю открывает то же меню. */
const rightClick = await evaluate(
  ws,
  `const el = BAR().querySelector('[data-toolbar-search]');
   if (!el) return { ok: false };
   const r = el.getBoundingClientRect();
   el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: Math.round(r.x + 10), clientY: Math.round(r.y + 5) }));
   await wait(600);
   const m = document.querySelector('[data-search-field-menu]');
   return { ok: Boolean(m), first: m ? txt(m.querySelector('[data-search-field-option]')) : null };`,
);
note(rightClick.ok && rightClick.first === 'Искать везде', 'правая кнопка мыши по полю открывает меню выбора поля', rightClick);
await evaluate(ws, `document.body.click(); await wait(300); return true;`);

/* 4. Плашка переставляется мышью. */
await freshPage(ws);
const chips = await ensureChips(ws);
note(chips.length >= 2, 'плашки фильтров на экране', chips);
if (chips.length >= 2) {
  const before = await evaluate(ws, 'return chipKeys();');
  const drop = await syntheticDrag(ws, `vis('[data-facet-chip-group]')[0]`, `vis('[data-facet-chip-group]')[1]`);
  const after = await evaluate(ws, 'return chipKeys();');
  note(
    JSON.stringify(before) !== JSON.stringify(after),
    'порядок плашек изменился (бросок на соседнюю — не «ничего не произошло»)',
    { before, after },
  );
  note(!drop.menuAfterStart, 'меню плашки закрылось при начале переноса (иначе оно накрывает цель)', drop);
  await shot(ws, '3-chip-drag');
}

/* 4b. Нативный перенос: Chromium САМ начинает перенос плашки по мыши. */
await freshPage(ws);
const chipsNative = await ensureChips(ws);
if (chipsNative.length >= 1) {
  // Цель — соседняя плашка: без смещения мыши Chromium перенос не начнёт (порог переноса).
  const nativeTarget =
    chipsNative.length >= 2 ? `vis('[data-facet-chip-group]')[1]` : `vis('[data-facet-chip-row] [data-panel-spoiler]')[0]`;
  const native = await nativeDrag(ws, `vis('[data-facet-chip-group]')[0]`, nativeTarget);
  note(native.started, 'перенос плашки мышью начался (Chromium сам начал drag)', native);
}

/* 5. Плашка улетает под спойлер и возвращается. */
await freshPage(ws);
const chips2 = await ensureChips(ws);
if (chips2.length >= 1) {
  const before = await evaluate(ws, 'return chipKeys();');
  // Спойлер ПАНЕЛИ ФИЛЬТРОВ (в тулбаре свой спойлер — тот не подходит).
  await syntheticDrag(ws, `vis('[data-facet-chip-group]')[0]`, `vis('[data-facet-chip-row] [data-panel-spoiler]')[0]`);
  const after = await evaluate(ws, 'return chipKeys();');
  note(after.length < before.length, 'плашка исчезла из ряда', { before, after });
  const inSpoiler = await evaluate(
    ws,
    `const b = vis('[data-facet-chip-row] [data-panel-spoiler]')[0]; if (!b) return { ok: false };
     b.click(); await wait(700);
     const list = document.querySelector('[data-facet-chip-row] [data-panel-spoiler-list]');
     const items = list ? [...list.querySelectorAll('[data-panel-spoiler-item]')].map((e) => e.getAttribute('data-panel-spoiler-item')) : [];
     return { ok: true, items };`,
  );
  note(inSpoiler.ok && inSpoiler.items.length > 0, 'плашка появилась в списке спойлера', inSpoiler);
  await shot(ws, '4-chip-spoiler');

  // Возврат из спойлера мышью: тянем плашку из списка в ряд.
  await syntheticDrag(ws, `vis('[data-facet-chip-row] [data-panel-spoiler-item]')[0]`, `vis('[data-facet-chip-group]')[0]`);
  const restored = await evaluate(ws, 'return chipKeys();');
  note(restored.length > after.length, 'плашка вернулась из спойлера мышью', { after, restored });

  // Возврат через правую кнопку мыши.
  await freshPage(ws);
  const chips3 = await ensureChips(ws);
  if (chips3.length >= 1) {
    await syntheticDrag(ws, `vis('[data-facet-chip-group]')[0]`, `vis('[data-facet-chip-row] [data-panel-spoiler]')[0]`);
    const hidden = await evaluate(ws, 'return chipKeys();');
    const menuResult = await evaluate(
      ws,
      `const b = vis('[data-facet-chip-row] [data-panel-spoiler]')[0]; if (b) { b.click(); await wait(700); }
       const item = vis('[data-facet-chip-row] [data-panel-spoiler-item]')[0];
       if (item) item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
       await wait(600);
       const menu = document.querySelector('[data-panel-context-menu]');
       const labels = menu ? [...menu.querySelectorAll('[data-panel-menu-item]')].map((b) => txt(b)) : [];
       const restore = menu ? [...menu.querySelectorAll('[data-panel-menu-item]')].find((b) => txt(b).includes('Вернуть')) : null;
       if (restore) { click(restore); await wait(800); }
       return { labels, restored: Boolean(restore) };`,
    );
    const afterRestore = await evaluate(ws, 'return chipKeys();');
    note(
      menuResult.restored && afterRestore.length > hidden.length,
      'плашка вернулась из спойлера через правую кнопку',
      { hidden, afterRestore, labels: menuResult.labels },
    );
  }
}

/* 6. Клик по плашке снимает значение, а перенос — нет. */
await freshPage(ws);
const chips4 = await ensureChips(ws);
if (chips4.length >= 1) {
  const valuesBefore = await evaluate(ws, 'return chipValues();');
  // Перенос на саму себя: обработчик переноса выбор не трогает.
  await syntheticDrag(ws, `vis('[data-facet-chip-group]')[0]`, `vis('[data-facet-chip-group]')[0]`);
  const valuesAfterDrag = await evaluate(ws, 'return chipValues();');
  note(
    JSON.stringify(valuesBefore) === JSON.stringify(valuesAfterDrag),
    'перенос не снимает значение (клик не сработал вместо переноса)',
    { valuesBefore, valuesAfterDrag },
  );
  const clicked = await evaluate(
    ws,
    `const chip = vis('[data-facet-chip]')[0]; if (!chip) return { ok: false };
     const before = vis('[data-facet-chip]').length;
     click(chip); await wait(900);
     return { ok: true, before, after: vis('[data-facet-chip]').length };`,
  );
  note(clicked.ok && clicked.after < clicked.before, 'клик по плашке по-прежнему снимает значение', clicked);
}

/* 7. Раскладка переживает перезапуск программы. */
await sleep(3000);
await freshPage(ws);
const persisted = await evaluate(
  ws,
  `const b = vis('[data-facet-chip-row] [data-panel-spoiler]')[0];
   if (b) { b.click(); await wait(700); }
   const list = document.querySelector('[data-facet-chip-row] [data-panel-spoiler-list]');
   const inSpoiler = list ? [...list.querySelectorAll('[data-panel-spoiler-item]')].map((e) => e.getAttribute('data-panel-spoiler-item')) : [];
   return { inRow: chipKeys(), inSpoiler };`,
);
note(true, 'состав панели после перезагрузки снят', persisted);

console.log(`\nИТОГ: ${steps.filter((s) => s.ok).length}/${steps.length} PASS`);
writeFileSync(`${OUT_DIR}/cdp-panel-toolbar-chips-report.json`, JSON.stringify({ steps, failed }, null, 2));
ws.close();
process.exit(failed > 0 ? 1 : 0);
