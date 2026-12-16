#!/usr/bin/env node
// Смоук позиционирования контекстного меню плашки фильтра (владелец 09.12.2026).
//
// Дефект: меню ступени стояло ВНУТРИ плашки (`position: absolute`, `top: '100%'`),
// и у края окна уезжало вправо и вниз: нижние пункты («Отгрузка двигателя»,
// «Выходной контроль») обрезались краем экрана.
//
// Проверяем ЖИВЬЁМ, что меню целиком в окне по всем четырём сторонам:
//   • у правого края — сдвиг влево;
//   • у нижнего края — потолок высоты по окну и прокрутка внутри, а не обрезка;
//   • не помещается снизу — переворот вверх (якорем становится НИЗ меню);
//   • у левого края — не уходит левее запаса.
//
// Заодно проверяем, что другие контекстные меню клиента (меню строки списка,
// меню элемента ряда правой кнопкой, список спойлера) открываются как прежде и
// тоже не выходят за края окна.
//
//   node .claude/skills/verifier-electron/scripts/cdp-facet-chip-menu.mjs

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
  }
  return result.result.value;
}
async function waitFor(ws, expr, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(ws, `return Boolean(${expr});`)) return true;
    await sleep(300);
  }
  throw new Error(`waitFor: ${label}`);
}
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/cdp-facet-chip-menu-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
}

/** Настоящая мышь: курсор в центр элемента (hover, а не синтетический клик). */
async function hover(ws, box) {
  if (!box) return false;
  await send(ws, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, buttons: 0 });
  await sleep(250);
  await send(ws, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: Math.round(box.x + box.w / 2),
    y: Math.round(box.y + box.h / 2),
    buttons: 0,
  });
  await sleep(700);
  return true;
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
  const boxOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  // Прямоугольник всплывающего меню + рамка окна: главный вопрос смоука.
  const measureMenu = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      left: r.left, top: r.top, right: r.right, bottom: r.bottom,
      width: r.width, height: r.height,
      innerWidth: window.innerWidth, innerHeight: window.innerHeight,
      position: cs.position, overflowY: cs.overflowY, maxHeight: cs.maxHeight,
      scrollable: el.scrollHeight > el.clientHeight + 1,
      inBody: el.parentElement === document.body,
      text: txt(el).slice(0, 60),
    };
  };
`;

/** Всё ли меню в окне — по всем четырём сторонам, с запасом от края. */
function insideWindow(m, margin = 8) {
  return (
    m.left >= margin - 0.5 &&
    m.top >= margin - 0.5 &&
    m.right <= m.innerWidth - margin + 0.5 &&
    m.bottom <= m.innerHeight - margin + 0.5
  );
}

/**
 * Чистый выход: сессия прошлого прогона могла остаться за другим пользователем,
 * а мостовая смена прав без перезагрузки рендерер не подхватывает.
 */
async function forceLogout(ws) {
  const had = await evaluate(
    ws,
    `try { await window.matrica?.auth?.logout?.({}); return true; } catch (e) { return false; }`,
  );
  if (!had) return 'мост недоступен';
  await send(ws, 'Page.reload', { ignoreCache: true });
  await sleep(3000);
  // После перезагрузки приложение ещё грузится: ждём, пока появится либо форма
  // входа, либо готовая оболочка — иначе «форма входа не найдена» будет ложью.
  await waitFor(
    ws,
    `document.querySelector('input[type="password"]') || document.querySelector('.v3-tab')`,
    'приложение не прогрузилось после перезагрузки',
    45000,
  );
  const atLogin = await evaluate(ws, `return Boolean(document.querySelector('input[type="password"]'));`);
  return atLogin ? 'на экране входа' : 'сессия жива (вход не потребовался)';
}

async function login(ws) {
  await waitFor(
    ws,
    `document.querySelector('input[type="password"]') || document.querySelector('.v3-tab')`,
    'приложение не прогрузилось',
    45000,
  );
  const needLogin = await evaluate(ws, `return Boolean(document.querySelector('input[type="password"]'));`);
  if (!needLogin) {
    await evaluate(ws, 'await dismissModals(); return true;');
    return 'сессия жива';
  }
  // `verify` — админ с ограничением по разделам (TEST-DEPT): экран двигателей он не
  // видит («Недостаточно прав для просмотра двигателей»). Для списка двигателей нужен
  // суперадмин — разделы за ним не гейтятся.
  const creds = [
    ['valstan', 'valstan-dev'],
    ['verify', 'verify123'],
  ];
  for (const [user, pass] of creds) {
    await evaluate(
      ws,
      `const inputs = [...document.querySelectorAll('input')].filter(visible);
       const u = inputs.find((i) => i.type !== 'password');
       const p = inputs.find((i) => i.type === 'password');
       if (!u || !p) return false;
       setVal(u, ${JSON.stringify(user)}); await wait(200);
       setVal(p, ${JSON.stringify(pass)}); await wait(200);
       const b = byText('Войти'); if (!b) return false;
       click(b); await wait(1200);
       return true;`,
    );
    const left = await evaluate(ws, `return Boolean(document.querySelector('input[type="password"]'));`);
    if (!left) {
      await waitFor(ws, `!document.querySelector('input[type="password"]')`, 'экран входа закрылся', 30000);
      await evaluate(ws, 'await dismissModals(); return true;');
      return `форма входа (${user})`;
    }
  }
  throw new Error('вход не удался ни под одним пользователем');
}

async function openSection(ws, group, item) {
  const already = await evaluate(
    ws,
    `const tab = [...document.querySelectorAll('.v3-tab')].find((t) => txt(t.querySelector('.v3-tab-label') ?? t).includes(${JSON.stringify(item)}));
     if (!tab) return false;
     if (tab.getAttribute('data-active') === '1') return true;
     click(tab.querySelector('.v3-tab-label') ?? tab); await wait(1200);
     return true;`,
  );
  if (already) return 'вкладка уже была открыта';

  // Оболочка должна прогрузиться: после перезагрузки клиент какое-то время
  // пересобирает вкладки, и кнопки «МЕНЮ» ещё нет.
  await waitFor(ws, `document.querySelector('.v3-tab')`, 'оболочка приложения не загрузилась', 40000);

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
     if (!g) return { ok: false, reason: 'группа не найдена' };
     if (txt(g).startsWith('▸')) { g.click(); await wait(800); }
     const it = [...ov.querySelectorAll('button')].find((x) => txt(x).includes(${JSON.stringify(item)}));
     if (!it) return { ok: false, reason: 'пункт не найдена' };
     it.click(); await wait(1500);
     return { ok: true };`,
  );
  if (!r?.ok) throw new Error(`меню: ${r?.reason}`);
  return 'через меню';
}

/** Панель фильтров на виду и в чистом состоянии. */
async function openPanel(ws) {
  return evaluate(
    ws,
    `let how = 'панель на виду';
     const toggle = vis('[data-facet-toggle]')[0] ?? null;
     if (!document.querySelector('[data-engine-facets]')) {
       if (!toggle) return 'панели нет, а кнопки «Фильтры» тоже нет';
       click(toggle); await wait(900);
       how += ', панель открыта кнопкой «Фильтры»';
     }
     const c = document.querySelector('[data-facet-collapse]');
     if (c && c.getAttribute('aria-expanded') === 'false') { click(c); await wait(800); how += ', панель развёрнута'; }
     if (vis('[data-facet-field]').length === 0) return how + ', но ступени не отрисованы';
     const r = vis('[data-facet-reset]')[0];
     if (r && !r.disabled) { click(r); await wait(800); how += ', отбор сброшен'; }
     return how;`,
  );
}

/**
 * Закрыть оверлей МЕНЮ, если он остался висеть.
 *
 * Оверлей (`.v3-menu-overlay-backdrop`) перекрывает всю рабочую область и ПЕРЕХВАТЫВАЕТ
 * наведение: elementFromPoint в центре ячейки ступени возвращает его подложку, а не
 * ячейку — меню не открывается, и смоук падает на «плашек нет». Это известная грабля
 * стенда (см. `cdp-facet-panel.mjs`).
 */
async function closeMenuOverlay(ws) {
  const had = await evaluate(ws, `return Boolean(document.querySelector('.v3-menu-overlay-backdrop'));`);
  if (!had) return 'оверлея не было';
  await send(ws, 'Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await send(ws, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await sleep(800);
  const left = await evaluate(ws, `return Boolean(document.querySelector('.v3-menu-overlay-backdrop'));`);
  return left ? 'не закрылся' : 'закрыт';
}

/**
 * Набрать плашек: выбрать значения в ступенях, чтобы ряд плашек заполнился и
 * последняя плашка оказалась у правого края окна.
 */
async function fillChips(ws) {
  const picked = [];
  const fields = await evaluate(ws, `return vis('[data-facet-field]').map((b) => b.getAttribute('data-facet-field'));`);
  for (const field of fields) {
    if (picked.length >= 10) break;
    // Открываем меню ступени НАВЕДЕНИЕМ (как это делает оператор).
    const cellBox = await evaluate(
      ws,
      `const b = vis('[data-facet-field]').find((x) => x.getAttribute('data-facet-field') === ${JSON.stringify(field)});
       return b ? boxOf(b) : null;`,
    );
    if (!cellBox) continue;
    await hover(ws, cellBox);
    const values = await evaluate(
      ws,
      `const menu = document.querySelector('[data-facet-menu]');
       if (!menu) return [];
       return [...menu.querySelectorAll('[data-facet-value]')].filter(visible).map((b) => b.getAttribute('data-facet-value'));`,
    );
    if (!values.length) {
      await hover(ws, { x: 2, y: 2, w: 1, h: 1 });
      continue;
    }
    // Кликаем значения — плашки появляются в ряду панели.
    const wanted = values.slice(0, 3);
    for (const v of wanted) {
      if (picked.length >= 10) break;
      await evaluate(
        ws,
        `const b = [...document.querySelectorAll('[data-facet-value]')].find((x) => x.getAttribute('data-facet-value') === ${JSON.stringify(v)});
         if (b) click(b); await wait(250); return true;`,
      );
      picked.push(v);
    }
    await hover(ws, { x: 2, y: 2, w: 1, h: 1 });
    await sleep(300);
  }
  return picked;
}

/** Прямоугольник плашки (или null). */
async function chipBox(ws, which = 'rightmost') {
  return evaluate(
    ws,
    `const chips = vis('[data-facet-chip]');
     if (!chips.length) return null;
     const list = chips.map((el) => ({ el, r: el.getBoundingClientRect(), label: txt(el) }));
     list.sort((a, b) => (${JSON.stringify(which)} === 'rightmost' ? b.r.right - a.r.right : a.r.left - b.r.left));
     const pick = list[0];
     return { ...boxOf(pick.el), label: pick.label, right: pick.r.right, left: pick.r.left, count: chips.length };`,
  );
}

/** Размер окна Electron (через CDP Browser-домен — он живёт на browser-эндпоинте). */
async function browserWs() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/version`);
  const info = await res.json();
  if (!info.webSocketDebuggerUrl) throw new Error('browser-эндпоинт CDP не отдан');
  return connect(info.webSocketDebuggerUrl);
}

/**
 * Размер окна: сначала настоящее окно (Browser-домен), при отказе — эмуляция
 * вьюпорта (тогда меняются и `innerWidth`/`innerHeight` рендерера).
 */
async function makeResizer(ws, targetId) {
  let bws = null;
  let windowId = null;
  let original = null;
  try {
    bws = await browserWs();
    const info = await send(bws, 'Browser.getWindowForTarget', { targetId });
    windowId = info.windowId;
    original = info.bounds;
  } catch (e) {
    console.log(`      (Browser-домен недоступен: ${e.message} — берём эмуляцию вьюпорта)`);
  }
  return {
    async set(width, height) {
      if (windowId) {
        await send(bws, 'Browser.setWindowBounds', { windowId, bounds: { width, height } });
      } else {
        await send(ws, 'Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: false,
        });
      }
      await sleep(1200);
    },
    async restore() {
      if (windowId && original) {
        await send(bws, 'Browser.setWindowBounds', {
          windowId,
          bounds: { width: original.width, height: original.height },
        });
      } else {
        await send(ws, 'Emulation.clearDeviceMetricsOverride', {});
      }
      await sleep(600);
    },
  };
}

/** Меню открыто по наведению на плашку? */
async function openChipMenu(ws, box) {
  await hover(ws, box);
  await waitFor(ws, `document.querySelector('[data-facet-menu]')`, 'меню ступени не открылось', 8000);
  return evaluate(ws, `return measureMenu('[data-facet-menu]');`);
}

async function main() {
  const list = await targets();
  if (list.length === 0) throw new Error('renderer-таргет не найден — стенд с -Cdp поднят?');
  const target = list[0];
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');

  console.log('== подготовка ==');
  note(true, `выход: ${await forceLogout(ws)}`);
  note(true, `логин: ${await login(ws)}`);

  console.log('== двигатели: панель фильтров ==');
  note(true, `раздел: ${await openSection(ws, 'Производство', 'Двигатели')}`);
  note(true, `оверлей МЕНЮ: ${await closeMenuOverlay(ws)}`);
  // Раздел грузится асинхронно («Загрузка раздела…»): ждём панель фильтров или её кнопку.
  await waitFor(
    ws,
    `document.querySelector('[data-engine-facets]') || document.querySelector('[data-facet-toggle]')`,
    'панель фильтров (или её кнопка) не появилась',
    40000,
  ).catch((e) => note(false, `панель фильтров: ${e.message}`));
  const opened = await openPanel(ws);
  note(/панель на виду/.test(opened ?? ''), `панель фильтров: ${opened}`);

  console.log('== набор плашек ==');
  const picked = await fillChips(ws);
  note(picked.length > 0, `выбрано значений (плашек в ряду): ${picked.length}`, picked.slice(0, 5));
  await shot(ws, '1-panel');

  const chip = await chipBox(ws, 'rightmost');
  if (!chip) throw new Error('плашки в ряду панели не появились');
  note(true, `плашка у правого края: «${chip.label}», плашек всего: ${chip.count}`, chip);

  // ── 1. Меню у правого края окна: сдвиг влево ────────────────────────────────────────
  console.log('== меню у правого края ==');
  const rightChip = await chipBox(ws, 'rightmost');
  let m = await openChipMenu(ws, rightChip);
  note(m != null, 'меню ступени открылось по наведению на плашку', { text: m?.text });
  note(m?.position === 'fixed', 'меню стоит в системе окна (position: fixed)', { position: m?.position });
  note(m?.inBody === true, 'меню вынесено в портал (body) — над всеми слоями интерфейса');
  note(
    m != null && m.right <= m.innerWidth - 8 + 0.5,
    'меню не выходит за ПРАВЫЙ край окна',
    m && { right: Math.round(m.right), innerWidth: m.innerWidth },
  );
  note(m != null && m.bottom <= m.innerHeight - 8 + 0.5, 'меню не выходит за НИЖНИЙ край окна', m && { bottom: Math.round(m.bottom), innerHeight: m.innerHeight });
  note(m != null && m.left >= 7.5, 'меню не уходит левее запаса', m && { left: Math.round(m.left) });
  await shot(ws, '2-menu-right-edge');

  // ── 2. Узкое окно: ряд плашек переносится, плашка у правого края ────────────────────
  console.log('== узкое окно ==');
  const resizer = await makeResizer(ws, target.id);
  await resizer.set(760, 900);
  const narrowChip = await chipBox(ws, 'rightmost');
  note(narrowChip != null, 'плашка найдена в узком окне', narrowChip);
  const mNarrow = await openChipMenu(ws, narrowChip);
  note(
    mNarrow != null && insideWindow(mNarrow),
    'меню целиком в окне (узкое): по всем четырём сторонам',
    mNarrow && {
      left: Math.round(mNarrow.left),
      right: Math.round(mNarrow.right),
      top: Math.round(mNarrow.top),
      bottom: Math.round(mNarrow.bottom),
      innerWidth: mNarrow.innerWidth,
      innerHeight: mNarrow.innerHeight,
    },
  );
  await shot(ws, '3-menu-narrow-window');

  // ── 3. Низкое окно: снизу не помещается — потолок высоты и прокрутка ─────────────────
  console.log('== низкое окно ==');
  await resizer.set(1100, 300);
  // Панель фильтров прижата к ВЕРХУ окна: якорь меню оказывается у верхнего края, и
  // места снизу остаётся меньше, чем меню занимает, — но больше, чем сверху.
  // Тогда меню остаётся снизу и получает потолок высоты: лишнее прокручивается внутри.
  await evaluate(
    ws,
    `const panel = document.querySelector('[data-engine-facets]');
     if (!panel) return false;
     panel.style.position = 'fixed';
     panel.style.top = '0px';
     panel.style.left = '0px';
     panel.style.right = '0px';
     panel.style.zIndex = '5';
     await wait(700);
     return true;`,
  );
  const lowChip = await openChipMenu(ws, await chipBox(ws, 'leftmost'));
  // Меню ПЛАШКИ короткое (несколько пунктов) — для проверки прокрутки берём меню
  // СТУПЕНИ «Этапы и место»: в нём десяток этапов, и в низком окне оно не помещается.
  const lowField = await evaluate(
    ws,
    `const b = vis('[data-facet-field]').find((x) => x.getAttribute('data-facet-field') === 'stage') ?? vis('[data-facet-field]')[0];
     return b ? boxOf(b) : null;`,
  );
  const mLow = await openChipMenu(ws, lowField ?? lowChip);
  note(
    mLow != null && insideWindow(mLow),
    'меню целиком в окне (низкое): по всем четырём сторонам',
    mLow && {
      left: Math.round(mLow.left),
      right: Math.round(mLow.right),
      top: Math.round(mLow.top),
      bottom: Math.round(mLow.bottom),
      innerHeight: mLow.innerHeight,
      maxHeight: mLow.maxHeight,
      scrollable: mLow.scrollable,
      overflowY: mLow.overflowY,
    },
  );
  note(
    mLow != null && mLow.bottom <= mLow.innerHeight - 8 + 0.5,
    'низ меню — не за нижним краем окна',
    mLow && { bottom: Math.round(mLow.bottom), innerHeight: mLow.innerHeight },
  );
  note(
    mLow != null && mLow.scrollable && mLow.overflowY === 'auto',
    'не помещается по высоте — меню ПРОКРУЧИВАЕТСЯ внутри, а не обрезается краем окна',
    mLow && { scrollable: mLow.scrollable, overflowY: mLow.overflowY, maxHeight: mLow.maxHeight },
  );
  await shot(ws, '4-menu-low-window');
  await evaluate(
    ws,
    `const panel = document.querySelector('[data-engine-facets]');
     if (panel) { panel.style.position = ''; panel.style.top = ''; panel.style.left = ''; panel.style.right = ''; panel.style.zIndex = ''; }
     await wait(500); return true;`,
  );

  // ── 4. Переворот вверх: якорь внизу окна ────────────────────────────────────────────
  console.log('== переворот вверх ==');
  const flip = await evaluate(
    ws,
    `// Меню открывается по наведению на плашку; чтобы якорь оказался у НИЖНЕГО края
     // окна, поднимаем саму плашку вниз: панель фильтров прижата к низу.
     const chip = vis('[data-facet-chip]')[0];
     if (!chip) return { ok: false, reason: 'плашки нет' };
     const panel = document.querySelector('[data-engine-facets]');
     if (!panel) return { ok: false, reason: 'панели нет' };
     panel.style.position = 'fixed';
     panel.style.left = '0px';
     panel.style.right = '0px';
     panel.style.bottom = '0px';
     panel.style.zIndex = '5';
     await wait(600);
     const b = vis('[data-facet-chip]')[0];
     return { ok: true, box: boxOf(b), innerHeight: window.innerHeight };`,
  );
  if (flip?.ok) {
    const mFlip = await openChipMenu(ws, flip.box);
    note(
      mFlip != null && insideWindow(mFlip),
      'меню целиком в окне (якорь у нижнего края): по всем четырём сторонам',
      mFlip && {
        top: Math.round(mFlip.top),
        bottom: Math.round(mFlip.bottom),
        innerHeight: mFlip.innerHeight,
        flippedUp: mFlip.bottom <= (flip.box?.y ?? 0) + 1,
      },
    );
    note(
      mFlip != null && mFlip.bottom <= (flip.box?.y ?? 0) + 1,
      'меню перевернулось ВВЕРХ: его низ — на якоре, а не под ним',
      mFlip && { bottom: Math.round(mFlip.bottom), anchorTop: Math.round(flip.box?.y ?? 0) },
    );
    await shot(ws, '5-menu-flipped-up');
    await evaluate(
      ws,
      `const panel = document.querySelector('[data-engine-facets]');
       if (panel) { panel.style.position = ''; panel.style.left = ''; panel.style.right = ''; panel.style.bottom = ''; panel.style.zIndex = ''; }
       await wait(400); return true;`,
    );
  } else {
    note(false, `переворот вверх: ${flip?.reason ?? 'не удалось'}`);
  }

  // ── 5. Другие контекстные меню клиента открываются как прежде ──────────────────────
  console.log('== другие контекстные меню ==');
  await resizer.set(1280, 900);

  // 5a. Меню элемента ряда (правая кнопка мыши по плашке).
  const chipForMenu = await chipBox(ws, 'rightmost');
  await evaluate(
    ws,
    `const b = [...document.querySelectorAll('[data-facet-chip]')].find((x) => visible(x));
     if (!b) return false;
     const r = b.getBoundingClientRect();
     b.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 5, clientY: r.top + 5 }));
     await wait(700); return true;`,
  );
  const mPanel = await evaluate(ws, `return measureMenu('[data-panel-context-menu]');`);
  note(mPanel != null, 'меню элемента ряда (правая кнопка) открылось', mPanel && { text: mPanel.text });
  note(mPanel != null && insideWindow(mPanel), 'меню элемента ряда целиком в окне', mPanel && { left: Math.round(mPanel.left), right: Math.round(mPanel.right), top: Math.round(mPanel.top), bottom: Math.round(mPanel.bottom) });
  await shot(ws, '6-panel-item-menu');
  await evaluate(ws, `await dismissModals(); document.body.click(); await wait(300); return true;`);

  // 5b. Меню строки списка (правая кнопка мыши по строке двигателей).
  // Отбор сбрасываем: после сбора плашек список пуст, и строк нет.
  await evaluate(
    ws,
    `const r = vis('[data-facet-reset]')[0];
     if (r && !r.disabled) { click(r); await wait(1500); }
     return true;`,
  );
  await waitFor(
    ws,
    `[...document.querySelectorAll('table tbody tr')].some((tr) => { const b = tr.getBoundingClientRect(); return b.width > 0 && b.height > 0 && !tr.querySelector('td[colspan]'); })`,
    'строки списка не появились',
    25000,
  ).catch(() => {});
  const rowMenu = await evaluate(
    ws,
    `const rows = [...document.querySelectorAll('table tbody tr')].filter((tr) => {
       const b = tr.getBoundingClientRect();
       return b.width > 0 && b.height > 0 && !tr.querySelector('td[colspan]');
     });
     if (!rows.length) return { ok: false, reason: 'строк нет' };
     const tr = rows[0];
     const r = tr.getBoundingClientRect();
     tr.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 20, clientY: r.top + 10, cancelable: true }));
     await wait(800);
     return { ok: true };`,
  );
  if (rowMenu?.ok) {
    const mRow = await evaluate(ws, `return measureMenu('[data-list-context-menu]');`);
    note(mRow != null, 'меню строки списка открылось', mRow && { text: mRow.text });
    note(mRow != null && insideWindow(mRow), 'меню строки списка целиком в окне', mRow && { left: Math.round(mRow.left), right: Math.round(mRow.right), top: Math.round(mRow.top), bottom: Math.round(mRow.bottom) });
    await shot(ws, '7-row-menu');
    await evaluate(ws, `document.body.click(); await wait(300); return true;`);
  } else {
    note(false, `меню строки списка: ${rowMenu?.reason ?? 'не открылось'}`);
  }

  // 5c. Меню «⋯» тулбара («Ещё кнопки») — меню, которое и до правки считало место
  // общим хуком: проверяем, что оно открывается как прежде и тоже целиком в окне.
  const overflow = await evaluate(
    ws,
    `const b = vis('[data-toolbar-overflow]')[0] ?? null;
     if (!b) return { ok: false, reason: 'кнопки «⋯» нет' };
     click(b); await wait(900);
     return { ok: true };`,
  );
  if (overflow?.ok) {
    const mOverflow = await evaluate(ws, `return measureMenu('[data-toolbar-overflow-menu]');`);
    note(mOverflow != null, 'меню «⋯» тулбара открылось', mOverflow && { text: mOverflow.text });
    note(
      mOverflow != null && insideWindow(mOverflow),
      'меню «⋯» тулбара целиком в окне',
      mOverflow && { left: Math.round(mOverflow.left), right: Math.round(mOverflow.right), top: Math.round(mOverflow.top), bottom: Math.round(mOverflow.bottom) },
    );
    await shot(ws, '8-toolbar-overflow');
    await evaluate(ws, `document.body.click(); await wait(300); return true;`);
  } else {
    note(true, `меню «⋯» тулбара: ${overflow?.reason ?? 'не открылось'} — на этом экране проверка не применима`);
  }

  // 5d. Список спойлера ряда — всплывающее меню в портале (если спойлер на экране есть).
  const spoiler = await evaluate(
    ws,
    `const b = vis('[data-panel-spoiler]')[0] ?? null;
     if (!b) return { ok: false, reason: 'кнопки спойлера на этом экране нет' };
     click(b); await wait(1000);
     return { ok: true };`,
  );
  if (spoiler?.ok) {
    const mSpoiler = await evaluate(ws, `return measureMenu('[data-panel-spoiler-list]');`);
    if (mSpoiler == null) {
      // Кнопка спойлера есть всегда (она же цель для броска), а список показывается,
      // только когда есть что спрятать. Пустой спойлер — список не рисуется: так и надо.
      note(true, 'список спойлера: спрятанных элементов нет — список не показывается (так и задумано)');
    } else {
      note(true, 'список спойлера открылся', { text: mSpoiler.text });
      note(mSpoiler != null && insideWindow(mSpoiler), 'список спойлера целиком в окне', { left: Math.round(mSpoiler.left), right: Math.round(mSpoiler.right), top: Math.round(mSpoiler.top), bottom: Math.round(mSpoiler.bottom) });
      await shot(ws, '9-spoiler-list');
    }
    await evaluate(ws, `document.body.click(); await wait(300); return true;`);
  } else {
    note(true, `список спойлера: ${spoiler?.reason ?? 'не открылся'} — проверка не применима на этом экране`);
  }

  // ── 6. Окно возвращаем как было ────────────────────────────────────────────────────
  await resizer.restore();

  const failed = steps.filter((s) => !s.ok);
  console.log('');
  console.log(`ИТОГ: ${steps.length - failed.length}/${steps.length} PASS`);
  if (failed.length) {
    console.log('ПРОВАЛЕНО:');
    for (const f of failed) console.log(`  - ${f.what}`);
  }
  writeFileSync(
    `${OUT_DIR}/cdp-facet-chip-menu-report.json`,
    JSON.stringify({ port: PORT, steps, failed: failed.length }, null, 2),
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error('СМОУК УПАЛ:', e?.message ?? e);
  writeFileSync(`${OUT_DIR}/cdp-facet-chip-menu-report.json`, JSON.stringify({ error: String(e?.message ?? e), steps }, null, 2));
  process.exit(2);
});
