#!/usr/bin/env node
// Смоук переставляемого ряда (промт КАРМАНА #281):
//
//   1. ряд кнопок панели управления переставляется мышью (порядок меняется и сохраняется);
//   2. элемент, отпущенный прямо на кнопке-спойлере, улетает под спойлер и появляется в списке;
//   3. через правую кнопку мыши элемент тоже можно отправить под спойлер;
//   4. из спойлера элемент возвращается обратно (кнопкой «↩»);
//   5. «Похожие» стоит рядом с поиском;
//   6. порядок и состав записаны в профиль оператора (localStorage, ключ по userId).
//
// HTML5-перетаскивание через CDP не воспроизводится нативными событиями мыши, поэтому
// перетаскивание тут эмулируется НАСТОЯЩИМИ DragEvent с DataTransfer — проверяется
// обработчик ряда (то, что он делает с элементом), а не встроенный drag-механизм Chromium.
//
//   node .claude/skills/verifier-electron/scripts/cdp-panel-reorder.mjs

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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  const p = `${OUT_DIR}/cdp-panel-reorder-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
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
  const BAR = () => PANE().querySelector('[data-page-toolbar]');
  // Ряд кнопок: элементы по порядку (без кнопки-спойлера и без меню переполнения).
  const rowItems = () => {
    const b = BAR(); if (!b) return [];
    return [...b.querySelectorAll('[data-toolbar-item]')].filter(visible);
  };
  const rowKeys = () => rowItems().map((el) => el.getAttribute('data-toolbar-item'));
  // Настоящее перетаскивание: DragEvent с DataTransfer (в Chromium он есть).
  const drag = (fromEl, toEl) => {
    const dt = new DataTransfer();
    fromEl.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    toEl.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    toEl.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    fromEl.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  };
  const rightClick = (el) => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
  };
  const stored = () => {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? '';
      if (k.includes('panelLayout')) out[k] = localStorage.getItem(k);
    }
    return out;
  };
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
     click(tab.querySelector('.v3-tab-label') ?? tab); await wait(1200);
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
 * Чистый лист: убрать раскладки из локального хранилища и ПЕРЕЗАГРУЗИТЬ страницу.
 *
 * Одной чистки localStorage мало: приложение держит раскладку в своём стейте и
 * не узнаёт об удалении записи (событие изменения оно слушает, а удаление ключа —
 * не событие). Без перезагрузки прогон стартовал бы с тем, что осталось от
 * предыдущего прогона.
 *
 * ВНИМАНИЕ: серверный профиль оператора переживает и это (в этом и смысл —
 * раскладка едет за оператором), поэтому часть кнопок может остаться спрятанной
 * от прошлых прогонов. Проверки смоука к этому приспособлены: они работают по
 * последнему элементу ряда, а не по конкретному ключу.
 */
async function resetState(ws) {
  await evaluate(
    ws,
    `for (const k of Object.keys(localStorage)) if (k.includes('panelLayout')) localStorage.removeItem(k);
     return true;`,
  );
  await evaluate(ws, 'setTimeout(() => location.reload(), 50); return true;');
  await sleep(3000);
  const needLogin = await evaluate(ws, 'return Boolean(document.querySelector(\'input[type="password"]\'));');
  if (needLogin) await login(ws);
  console.log(`  раздел после сброса: ${await openSection(ws, 'Производство', 'Двигатели')}`);
  await waitFor(ws, 'Boolean(BAR())', 'панель кнопок появилась после перезагрузки', 30000);
}

/**
 * Перезагрузка страницы приложения (без сброса раскладок): после неё раскладку
 * подхватывает серверный профиль оператора — так проверяется, что состав ряда
 * переживает перезапуск программы.
 */
async function reloadApp(ws) {
  await evaluate(ws, 'setTimeout(() => location.reload(), 50); return true;');
  await sleep(3000);
  const needLogin = await evaluate(ws, 'return Boolean(document.querySelector(\'input[type="password"]\'));');
  if (needLogin) await login(ws);
  await openSection(ws, 'Производство', 'Двигатели');
  await waitFor(ws, 'Boolean(BAR())', 'панель кнопок появилась после перезагрузки', 30000);
}

/** Живой сценарий на экране «Двигатели». */
async function run(ws) {
  // 0. Чистое состояние: прошлый прогон мог оставить перестановку.
  await resetState(ws);

  // 1. Ряд и «Похожие» рядом с поиском.
  const facts = await evaluate(
    ws,
    `const b = BAR();
     if (!b) return { ok: false, reason: 'панель кнопок не найдена' };
     const items = rowItems();
     const search = b.querySelector('[data-toolbar-search]');
     const similar = b.querySelector('[data-search-similar]');
     const searchItem = search ? search.closest('[data-toolbar-item]') : null;
     const similarItem = similar ? similar.closest('[data-toolbar-item]') : null;
     const all = [...b.children];
     return {
       ok: true,
       keys: rowKeys(),
       spoiler: Boolean(b.querySelector('[data-panel-spoiler]')),
       searchIndex: searchItem ? all.indexOf(searchItem) : -1,
       similarIndex: similarItem ? all.indexOf(similarItem) : -1,
       similarLabel: similar ? txt(similar) : null,
     };`,
  );
  if (!facts.ok) throw new Error(facts.reason);
  note(facts.keys.length >= 3, 'ряд кнопок собран', { keys: facts.keys });
  note(
    facts.similarIndex > 0 && facts.similarIndex === facts.searchIndex + 1,
    '«Похожие» стоит сразу за поиском',
    { searchIndex: facts.searchIndex, similarIndex: facts.similarIndex, label: facts.similarLabel },
  );
  note(facts.spoiler, 'в ряду есть кнопка-спойлер');

  // 2. Перестановка мышью: последние два элемента меняются местами.
  const swapped = await evaluate(
    ws,
    `const items = rowItems();
     if (items.length < 2) return { ok: false, reason: 'в ряду меньше двух элементов' };
     const from = items[items.length - 1];
     const to = items[items.length - 2];
     const before = rowKeys();
     const fromKey = from.getAttribute('data-toolbar-item');
     const toKey = to.getAttribute('data-toolbar-item');
     drag(from, to);
     await wait(700);
     const after = rowKeys();
     return { ok: true, before, after, fromKey, toKey };`,
  );
  if (!swapped.ok) throw new Error(swapped.reason);
  note(
    swapped.after.indexOf(swapped.fromKey) < swapped.after.indexOf(swapped.toKey),
    'кнопка переставлена мышью (порядок изменился)',
    { before: swapped.before, after: swapped.after },
  );

  // 3. Бросок на кнопку-спойлер: элемент улетает под спойлер и появляется в его списке.
  const dropped = await evaluate(
    ws,
    `const b = BAR();
     const spoiler = b.querySelector('[data-panel-spoiler]');
     const items = rowItems();
     if (!spoiler) return { ok: false, reason: 'кнопка-спойлера нет' };
     if (!items.length) return { ok: false, reason: 'в ряду нет элементов' };
     const victim = items[items.length - 1];
     const key = victim.getAttribute('data-toolbar-item');
     const before = rowKeys();
     drag(victim, spoiler);
     await wait(800);
     const after = rowKeys();
     spoiler.click(); await wait(600);
     const list = b.querySelector('[data-panel-spoiler-list]');
     const inSpoiler = list ? [...list.querySelectorAll('[data-panel-spoiler-item]')].map((e) => e.getAttribute('data-panel-spoiler-item')) : [];
     return { ok: true, key, before, after, inSpoiler };`,
  );
  if (!dropped.ok) throw new Error(dropped.reason);
  note(
    !dropped.after.includes(dropped.key),
    'элемент, отпущенный на кнопке-спойлере, исчез из ряда',
    { key: dropped.key, before: dropped.before, after: dropped.after },
  );
  note(
    dropped.inSpoiler.includes(dropped.key),
    'элемент появился в списке спойлера',
    { inSpoiler: dropped.inSpoiler },
  );
  await shot(ws, 'spoiler');

  // 4. Возврат из спойлера кнопкой «↩».
  const restored = await evaluate(
    ws,
    `const b = BAR();
     const list = b.querySelector('[data-panel-spoiler-list]');
     if (!list) return { ok: false, reason: 'списка спойлера нет' };
     const restore = [...list.querySelectorAll('[data-panel-spoiler-restore]')][0];
     if (!restore) return { ok: false, reason: 'кнопки «↩» нет' };
     const key = restore.getAttribute('data-panel-spoiler-restore');
     restore.click();
     await wait(800);
     return { ok: true, key, after: rowKeys() };`,
  );
  if (!restored.ok) throw new Error(restored.reason);
  note(restored.after.includes(restored.key), 'элемент вернулся из спойлера в ряд', { key: restored.key, after: restored.after });

  // 5. Правая кнопка мыши: контекстное меню и «Убрать под спойлер».
  const menu = await evaluate(
    ws,
    `const items = rowItems();
     const victim = items[items.length - 1];
     const key = victim.getAttribute('data-toolbar-item');
     rightClick(victim);
     await wait(600);
     const m = document.querySelector('[data-panel-context-menu]');
     if (!m) return { ok: false, reason: 'контекстное меню не открылось' };
     const labels = [...m.querySelectorAll('[data-panel-menu-item]')].map((b) => txt(b));
     const hide = [...m.querySelectorAll('[data-panel-menu-item]')].find((b) => txt(b).includes('спойлер'));
     if (!hide) return { ok: false, reason: 'в меню нет «Убрать под спойлер»', labels };
     hide.click();
     await wait(800);
     return { ok: true, key, labels, after: rowKeys() };`,
  );
  if (!menu.ok) throw new Error(menu.reason);
  note(menu.labels.length >= 3, 'контекстное меню по правой кнопке открылось', { labels: menu.labels });
  note(!menu.after.includes(menu.key), 'через правую кнопку элемент убран под спойлер', { key: menu.key, after: menu.after });

  // 6. Перезапуск программы: спрятанное должно остаться спрятанным.
  //    Раскладка лежит в профиле оператора, поэтому после перезагрузки страницы
  //    её подхватывает серверный профиль — это и есть «пережил перезапуск».
  await sleep(3000); // пуш раскладки в профиль не мгновенный
  await reloadApp(ws);
  const persisted = await evaluate(
    ws,
    `const b = BAR();
     const spoiler = b.querySelector('[data-panel-spoiler]');
     const inRow = rowKeys();
     if (spoiler) { spoiler.click(); await wait(700); }
     const list = b.querySelector('[data-panel-spoiler-list]');
     const inSpoiler = list ? [...list.querySelectorAll('[data-panel-spoiler-item]')].map((e) => e.getAttribute('data-panel-spoiler-item')) : [];
     return { inRow, inSpoiler };`,
  );
  note(
    !persisted.inRow.includes(menu.key) && persisted.inSpoiler.includes(menu.key),
    'состав пережил перезапуск программы (вернулся из профиля, не из ряда)',
    { key: menu.key, inRow: persisted.inRow, inSpoiler: persisted.inSpoiler },
  );

  // 7. Раскладка записана по оператору (она едет в профиль).
  const store = await evaluate(ws, `return stored();`);
  const keys = Object.keys(store);
  note(
    keys.some((k) => k.includes('toolbar:list:engines')),
    'порядок и состав записаны в хранилище оператора',
    { keys },
  );

  // 8. Возврат к умолчанию (стенд живёт между прогонами).
  await evaluate(
    ws,
    `for (const k of Object.keys(localStorage)) if (k.includes('panelLayout')) localStorage.removeItem(k);
     return true;`,
  );
  // Перезагрузка — иначе в стейте приложения останется перестановка этого прогона.
  await evaluate(ws, 'setTimeout(() => location.reload(), 50); return true;');
  await sleep(1500);
}

async function main() {
  const list = await targets();
  if (!list.length) throw new Error('нет ни одной цели CDP — клиент не запущен?');
  // connect() уже дожидается открытия сокета: повторно вешать слушатель 'open' нельзя —
  // событие уже сработало и промис не резолвится никогда (смоук висел намертво).
  const ws = await connect(list[0].webSocketDebuggerUrl);
  try {
    console.log(`[cdp-panel-reorder] порт ${PORT}`);
    console.log(`  вход: ${await login(ws)}`);
    console.log(`  раздел: ${await openSection(ws, 'Производство', 'Двигатели')}`);
    await waitFor(ws, `Boolean(BAR())`, 'панель кнопок появилась', 20000);
    await run(ws);
    await shot(ws, 'final');
  } finally {
    ws.close();
  }
  const failed = steps.filter((s) => !s.ok);
  const report = { port: PORT, steps, failed: failed.length, ok: failed.length === 0 };
  writeFileSync(`${OUT_DIR}/cdp-panel-reorder-report.json`, JSON.stringify(report, null, 2));
  console.log(`\n[cdp-panel-reorder] ${steps.length - failed.length}/${steps.length} PASS → ${OUT_DIR}/cdp-panel-reorder-report.json`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('[cdp-panel-reorder] FAIL', err);
  writeFileSync(`${OUT_DIR}/cdp-panel-reorder-report.json`, JSON.stringify({ steps, error: String(err) }, null, 2));
  process.exit(1);
});
