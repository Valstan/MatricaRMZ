#!/usr/bin/env node
/**
 * CDP-снимки и проверки панели фильтров списка двигателей (заказ владельца
 * 09.12.2026):
 *
 *   A) плашки фильтров: перетаскиваются ли мышью (захват → перенос → отпускание),
 *      уходит ли плашка под кнопку «Ещё», и сохраняется ли порядок в состоянии
 *      клиента (localStorage) — всё это проверяется на ЖИВОМ клиенте;
 *   B) ступень «На заводе» (бывшая «Где двигатель»): сколько двигателей на
 *      заводе по ИСТОРИИ этапов, и есть ли в панели кнопка «Сейчас на заводе».
 *
 *   MATRICA_CDP_PORT=9227 node scripts/cdp-engines-facet-shots.mjs --out facet-after
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9227';
const OUT_DIR = '.verifier-electron';
const TAG = (() => {
  const i = process.argv.indexOf('--out');
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : 'facet';
})();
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

async function appTarget() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  const list = await res.json();
  const pages = list.filter((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
  return pages.find((t) => String(t.url).includes('127.0.0.1:517')) ?? pages.find((t) => String(t.title).includes('Матрица')) ?? pages[0];
}
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
let msgId = 0;
function send(ws, method, params = {}, timeoutMs = 60000) {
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
async function evaluate(ws, expression, timeoutMs = 120000) {
  const r = await send(
    ws,
    'Runtime.evaluate',
    { expression: `(async () => { ${HELPERS} ${expression} })()`, awaitPromise: true, returnByValue: true },
    timeoutMs,
  );
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'evaluate failed');
  return r.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/cdp-engines-facet-${TAG}-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
}

const HELPERS = `
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const call = async (fn, ms = 20000) => {
    const t = new Promise((_, rej) => setTimeout(() => rej(new Error('bridge timeout ' + ms)), ms));
    return Promise.race([Promise.resolve().then(fn), t]);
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
      if (st && st.loggedIn) return { ok: true, who: st.user?.username ?? username };
      await wait(500);
    }
    return { ok: false, reason: 'вход не состоялся' };
  };
  const menuButton = () => [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('МЕНЮ'));
  const openSection = async (itemText) => {
    // 1) Меню «🧱 МЕНЮ» — надёжный путь (пункт под группой «Производство»).
    const menuBtn = menuButton();
    if (menuBtn) {
      for (let attempt = 0; attempt < 4; attempt++) {
        if (!document.querySelector('.v3-menu-overlay')) { click(menuBtn); await wait(2500); }
        const overlay = document.querySelector('.v3-menu-overlay');
        if (!overlay) { await wait(1200); continue; }
        const g = [...overlay.querySelectorAll('button')]
          .find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim() === 'Производство');
        if (g && txt(g).startsWith('▸')) { click(g); await wait(2200); }
        const it = [...document.querySelectorAll('.v3-menu-overlay button')].find((x) => txt(x).includes(itemText));
        if (it) { click(it); await wait(3000); return true; }
        await wait(1200);
      }
    }
    // 2) Вкладка сверху — запасной путь.
    const tab = [...document.querySelectorAll('button, [role="tab"]')]
      .filter(visible)
      .filter((b) => !b.closest('.v3-menu-overlay'))
      .find((b) => txt(b).replace(/[★☆✕]/g, '').trim() === itemText);
    if (tab) { click(tab); await wait(3000); return true; }
    return false;
  };
  /** Настоящий HTML5-перенос: DragEvent с DataTransfer — так, как это делает браузер. */
  const dragOnto = (src, dst) => {
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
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
    `const st = await call(() => window.matrica.auth.status(), 15000);
     if (st && st.loggedIn) return { ok: true, who: 'уже вошёл' };
     for (const [u, p] of [['valstan', 'valstan-dev'], ['verify', 'verify123']]) {
       const r = await loginByForm(u, p);
       if (r && r.ok) return r;
     }
     return { ok: false, reason: 'вход не прошёл' };`,
    120000,
  );
  note(login.ok, 'вход в клиент', { who: login.who });
  if (!login.ok) throw new Error(login.reason);
  await sleep(2500);
  await evaluate(ws, `await dismissModals(); return true;`);
  // Чистая страница: разделы и меню могли остаться от прошлого прогона.
  await send(ws, 'Page.reload', { ignoreCache: false });
  await sleep(8000);

  const opened = await evaluate(
    ws,
    `// Раздел уже открыт — по кнопке «Фильтры» узнаём, а не по надписи в меню.
     if (document.querySelector('[data-facet-toggle]')) return true;
     return await openSection('Двигатели');`,
    90000,
  ).catch(() => false);
  note(opened === true, 'раздел «Двигатели» открыт');
  await sleep(4000);

  // Панель фильтров: открыть её кнопкой «Фильтры».
  const panel = await evaluate(
    ws,
    `const toggle = document.querySelector('[data-facet-toggle]');
     if (!toggle) return { ok: false, reason: 'нет кнопки «Фильтры»' };
     if (!document.querySelector('[data-facet-panel-bar]')) { click(toggle); await wait(1200); }
     return { ok: !!document.querySelector('[data-facet-panel-bar]') };`,
    30000,
  );
  note(panel.ok, 'панель фильтров открыта', panel);
  await sleep(1200);

  // Чистый старт: прошлый прогон мог оставить выбранные значения (состояние списка
  // живёт в sessionStorage) и спрятанные плашки (раскладка — в localStorage) — иначе
  // счётчики и ряд плашек считались бы по чужому отбору.
  const cleared = await evaluate(
    ws,
    `for (let i = localStorage.length - 1; i >= 0; i--) {
       const k = localStorage.key(i);
       if (k && k.includes('facetchips')) localStorage.removeItem(k);
     }
     return { cleared: true };`,
    15000,
  ).catch(() => ({ cleared: false }));
  note(cleared.cleared === true, 'сохранённая раскладка плашек сброшена перед замером', cleared);
  const reset = await evaluate(
    ws,
    `const btn = document.querySelector('[data-facet-reset]');
     if (!btn) return { ok: false, reason: 'кнопки сброса нет' };
     if (btn.disabled) return { ok: true, idle: true };
     click(btn);
     await wait(1200);
     return { ok: true, cleared: true };`,
    20000,
  ).catch(() => ({ ok: false }));
  note(reset.ok === true, 'отбор сброшен перед замером', reset);
  await sleep(1200);

  // B) Ступень «На заводе»: подпись, варианты и их счётчики.
  const step = await evaluate(
    ws,
    `const field = document.querySelector('[data-facet-field="presence"]');
     if (!field) return { ok: false, reason: 'ступени «На заводе» нет' };
     const label = txt(field);
     // Открываем список вариантов ступени.
     click(field); await wait(900);
     const menu = document.querySelector('[data-facet-menu="presence"]');
     const opts = menu
       ? [...menu.querySelectorAll('[data-facet-value]')].map((b) => {
           const t = txt(b);
           const m = t.match(/(\\d+)\\s*$/);
           return { value: b.getAttribute('data-facet-value'), text: t, count: m ? Number(m[1]) : null };
         })
       : [];
     // Кнопка режима «Сейчас на заводе» — в шапке ступени «Этапы и место», а шапка
     // рисуется, только когда список ступени ОТКРЫТ. Открываем её и смотрим там.
     const stageField = document.querySelector('[data-facet-field="stage"]');
     if (stageField) { click(stageField); await wait(900); }
     const stageHeader = document.querySelector('[data-facet-step-header="stage"]');
     const modeButton = stageHeader ? txt(stageHeader) : '';
     return {
       ok: true,
       label,
       opts,
       modeButton,
       modeTogglePresent: !!document.querySelector('[data-facet-at-plant-toggle]'),
       atPlantTogglePresent: !!document.querySelector('[data-at-plant-mode]'),
     };`,
    30000,
  );
  note(step.ok, 'ступень «Где/На заводе» найдена', { label: step.label, opts: step.opts });
  note(
    !step.modeTogglePresent,
    'кнопки «Сейчас на заводе» в панели фильтров нет',
    { modeButton: step.modeButton },
  );
  await shot(ws, 'panel');

  // A) Перетаскивание плашек. Ряд плашек появляется, только когда выбраны значения
  //    фильтров — сначала выбираем несколько (это же копит счётчик частоты).
  //    Каждый клик — отдельным коротким вызовом: тяжёлый пересчёт списка не должен
  //    утаскивать весь замер.
  const picked = [];
  for (const id of ['brand', 'kind', 'arrivalYear', 'customer', 'contract']) {
    const res = await evaluate(
      ws,
      `const count = () => document.querySelectorAll('[data-facet-chip-row] [data-panel-item]').length;
       const before = count();
       const field = document.querySelector('[data-facet-field="${id}"]');
       if (!field) return { ok: false, before, after: before };
       click(field);
       await wait(800);
       const menu = document.querySelector('[data-facet-menu="${id}"]');
       const opt = menu ? menu.querySelector('[data-facet-value]') : null;
       if (!opt) return { ok: false, before, after: before };
       click(opt);
       await wait(900);
       let after = count();
       if (after <= before) {
         // значение уже было выбрано — клик снял его; кликаем ещё раз (возврат)
         click(opt);
         await wait(900);
         after = count();
       }
       return { ok: after > before, before, after };`,
      25000,
    ).catch(() => ({ ok: false }));
    if (res.ok) picked.push(id);
    await sleep(700);
    if (picked.length >= 2) break;
  }
  const hasChips = await evaluate(
    ws,
    `return { row: !!document.querySelector('[data-facet-chip-row]'), chips: [...document.querySelectorAll('[data-panel-item]')].map((e) => e.getAttribute('data-panel-item')) };`,
    20000,
  ).catch(() => ({ row: false, chips: [] }));
  note(picked.length > 0 && hasChips.row, 'значения фильтров выбраны — ряд плашек на экране', {
    picked,
    chips: hasChips.chips?.slice(0, 6),
  });
  await shot(ws, 'chips');

  const drag = await evaluate(
    ws,
    `const row = document.querySelector('[data-facet-chip-row]');
     if (!row) return { ok: false, reason: 'ряда плашек нет' };
     const chips = () => [...row.querySelectorAll('[data-panel-item]')].map((el) => el.getAttribute('data-panel-item'));
     // Мало плашек — добираем: раскладка могла спрятать часть прошлым прогоном.
     for (const id of ['arrivalYear', 'customer', 'contract', 'brand', 'kind']) {
       if (chips().length >= 2) break;
       const field = document.querySelector('[data-facet-field="' + id + '"]');
       if (!field) continue;
       click(field);
       await wait(700);
       const menu = document.querySelector('[data-facet-menu="' + id + '"]');
       const opt = menu ? menu.querySelector('[data-facet-value]') : null;
       if (!opt) continue;
       click(opt);
       await wait(700);
     }
     const before = chips();
     if (before.length < 2) return { ok: false, reason: 'плашек меньше двух', before };
     const items = [...row.querySelectorAll('[data-panel-item]')];
     const src = items[0];
     const dst = items[1];
     dragOnto(src, dst);
     await wait(900);
     const after = chips();
     const stored = (() => {
       for (let i = 0; i < localStorage.length; i++) {
         const k = localStorage.key(i);
         if (k && k.includes('facetchips')) return { key: k, value: localStorage.getItem(k) };
       }
       return null;
     })();
     // Бросок на кнопку «Ещё» РЯДА ПЛАШЕК (не тулбара!): у тулбара своя кнопка с тем же
     // маркером — и она держит другой ряд, поэтому бросок в неё ничего не делает.
     const spoiler = row.querySelector('[data-panel-spoiler]') ?? document.querySelector('[data-panel-spoiler]');
     const spoilerInRow = !!(row.querySelector('[data-panel-spoiler]'));
     const readStored = () => {
       for (let i = 0; i < localStorage.length; i++) {
         const k = localStorage.key(i);
         if (k && k.includes('facetchips')) {
           try { return { key: k, entry: JSON.parse(localStorage.getItem(k)) }; } catch (e) { return { key: k, entry: null }; }
         }
       }
       return null;
     };
     let hiddenAfter = null;
     if (spoiler) {
       const chip = [...row.querySelectorAll('[data-panel-item]')][0];
       const id = chip?.getAttribute('data-panel-item');
       dragOnto(chip, spoiler);
       await wait(1200);
       const now = chips();
       const st = readStored();
       hiddenAfter = {
         dropped: id,
         storedHidden: st?.entry?.hidden ?? null,
         storedOrder: st?.entry?.order ?? null,
         stillVisible: now.includes(id),
         visibleNow: now.length,
         spoilerLabel: txt(spoiler).slice(0, 20),
       };
     }
     return {
       ok: true,
       before,
       after,
       orderChanged: before.join('|') !== after.join('|'),
       stored,
       spoilerPresent: !!spoiler,
       hiddenAfter,
     };`,
    60000,
  );
  note(drag.ok, 'ряд плашек доступен', { before: drag.before });
  note(drag.orderChanged === true, 'плашка переносится мышью (порядок в ряду изменился)', {
    before: drag.before?.slice(0, 4),
    after: drag.after?.slice(0, 4),
  });
  note(!!drag.stored, 'порядок сохранён в состоянии клиента (localStorage)', {
    key: drag.stored?.key,
    order: (() => {
      try {
        return JSON.parse(drag.stored?.value ?? '{}')?.order?.slice?.(0, 4);
      } catch {
        return null;
      }
    })(),
  });
  note(
    drag.hiddenAfter ? drag.hiddenAfter.stillVisible === false : false,
    'броск на «Ещё» убирает плашку в свёрнутый набор',
    drag.hiddenAfter,
  );
  await shot(ws, 'chips-after-drag');

  const report = { at: new Date().toISOString(), port: PORT, tag: TAG, steps, step, drag };
  writeFileSync(`${OUT_DIR}/cdp-engines-facet-${TAG}-report.json`, JSON.stringify(report, null, 2));
  console.log(`\nотчёт: ${OUT_DIR}/cdp-engines-facet-${TAG}-report.json`);
  try {
    ws.close();
  } catch {
    /* закрыт */
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('ОШИБКА:', e.message);
  writeFileSync(`${OUT_DIR}/cdp-engines-facet-${TAG}-report.json`, JSON.stringify({ at: new Date().toISOString(), port: PORT, tag: TAG, steps, error: String(e.message) }, null, 2));
  process.exit(1);
});
