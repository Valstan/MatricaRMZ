#!/usr/bin/env node
/**
 * CDP e2e-смоук: ПАРТИИ ДЕТАЛЕЙ (решение владельца 25.12.2026, PR #2592).
 *
 *  Партия = позиция договора: одна карточка, приходы копятся в ней, готовность —
 *  количеством по этапам. Проверяем живой путь оператора:
 *
 *  0. свежесть клиента: в живом клиенте есть мост partLots;
 *  1. приход 24 шт. новой партии (отдельная карточка) через мост;
 *  2. меню «Производство → Партии деталей», список показывает строку и колонки;
 *  3. поиск по номеру партии фильтрует список;
 *  4. клик по строке открывает карточку: «Поступило 24», «На заводе 24»;
 *  5. перевод 7 шт. incoming → ready, затем 7 шт. ready → shipped;
 *  6. карточка показывает «На заводе 17», «Отремонтировано 7», «Отгружено 7»;
 *  7. журнал движений показывает приход и переводы;
 *  8. возврат к списку; отчёт по договору открывается (если на стенде есть договоры).
 *
 * Запуск (стенд lane3: CDP 9225, renderer 5176, backend 3004):
 *   $env:MATRICA_CDP_PORT='9225'; $env:MATRICA_RENDERER_PORT='5176'; node .claude/skills/verifier-electron/scripts/cdp-part-lots-page.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
const RENDERER_PORT = process.env.MATRICA_RENDERER_PORT || '5173';
const OUT_DIR = process.env.MATRICA_CDP_OUT_DIR || '.verifier-electron';
const OUT = OUT_DIR + '/cdp-part-lots-report.json';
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
  steps.push(Object.assign({ ok, what }, extra !== undefined ? { extra } : {}));
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + what + (extra !== undefined ? ' — ' + JSON.stringify(extra) : ''));
}

async function targets() {
  const res = await fetch('http://127.0.0.1:' + PORT + '/json/list');
  const list = await res.json();
  return list.filter((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
}
async function appTarget() {
  const list = await targets();
  return (
    list.find((t) => String(t.url).includes('127.0.0.1:' + RENDERER_PORT)) ??
    list.find((t) => String(t.title).includes('Матрица')) ??
    list[0]
  );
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
    const timer = setTimeout(() => reject(new Error('timeout ' + method)), timeoutMs);
    function onMessage(raw) {
      const msg = JSON.parse(raw.toString());
      if (msg.id !== id) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      if (msg.error) reject(new Error(method + ': ' + msg.error.message));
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
    const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (sel, root) => [...(root ?? document).querySelectorAll(sel)].filter(visible);
  const byText = (label, root) => vis('button', root).find((b) => txt(b).includes(label));
  const byExact = (label, root) => vis('button', root).find((b) => txt(b) === label);
  const activePane = () => vis('.v3-tab-pane[data-pane-active="1"]')[0] ?? document;
  const call = async (fn, ms = 15000) => {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('bridge timeout ' + ms)), ms));
    return Promise.race([Promise.resolve().then(fn), timeout]);
  };
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = byText('За работу!') ?? byText('Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
  const lotRows = () => vis('[data-part-lot-row]').map((r) => ({
    id: r.getAttribute('data-part-lot-row') ?? '',
    text: txt(r),
  }));
  const factValue = (card, label) => {
    const spans = [...card.querySelectorAll('span')];
    const l = spans.find((s) => txt(s) === label + ':');
    return l ? txt(l.nextElementSibling) : null;
  };
`;
async function evaluate(ws, expression, timeoutMs = 30000) {
  const result = await send(
    ws,
    'Runtime.evaluate',
    { expression: '(async () => { ' + HELPERS + ' ' + expression + ' })()', awaitPromise: true, returnByValue: true },
    timeoutMs,
  );
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
  return result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = OUT_DIR + '/cdp-part-lots-' + name + '.png';
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log('      скриншот: ' + p);
  return p;
}

async function openSection(ws, group, item) {
  await evaluate(ws, 'await dismissModals(); return true;');
  return await evaluate(ws, `
    if (!document.querySelector('.v3-menu-overlay')) {
      const el = document.elementFromPoint(75, 17); const b = el && el.closest('button');
      if (!b) { const m = byText('МЕНЮ'); if (m) click(m); } else click(b);
      await wait(1000);
    }
    let ov = document.querySelector('.v3-menu-overlay');
    if (!ov) { await dismissModals(); const m = byText('МЕНЮ'); if (m) { click(m); await wait(1000); } }
    ov = document.querySelector('.v3-menu-overlay');
    if (!ov) return { ok: false, reason: 'меню не открылось' };
    const g = [...ov.querySelectorAll('button')].find((x) => txt(x).replace(/^▾|^▸/, '').replace(/\\d+$/, '').trim().startsWith(${JSON.stringify(group)}));
    if (!g) return { ok: false, reason: 'группа не найдена' };
    if (txt(g).startsWith('▸')) { g.click(); await wait(900); }
    const cands = [...ov.querySelectorAll('button')].filter((x) => x !== g);
    const want = ${JSON.stringify(item)};
    const it = cands.find((x) => txt(x) === want) ?? cands.find((x) => txt(x).endsWith(want));
    if (!it) return { ok: false, reason: 'пункт не найден: ' + want };
    it.click();
    for (let i = 0; i < 40 && document.querySelector('.v3-menu-overlay'); i++) await wait(250);
    return { ok: true };
  `, 60000);
}

async function main() {
  const target = await appTarget();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  await sleep(2500);

  const fresh = await evaluate(
    ws,
    `const api = window.matrica && window.matrica.partLots;
     const fns = api ? Object.keys(api).filter((k) => typeof api[k] === 'function') : [];
     return { ok: fns.includes('list') && fns.includes('get') && fns.includes('receipt') && fns.includes('move'), fns };`,
    15000,
  );
  note(fresh.ok, 'шаг 0: в живом клиенте есть мост partLots (list/get/receipt/move)', fresh);
  if (!fresh.ok) throw new Error('клиент поднят без моста partLots — пересобрать/перезапустить стенд');

  const login = await evaluate(
    ws,
    `try { await call(() => window.matrica.auth.logout({}), 8000); } catch (e) {}
     await wait(1200);
     for (const [u, p] of [['verify', 'verify123'], ['valstan', 'valstan-dev']]) {
       try {
         const r = await call(() => window.matrica.auth.login({ username: u, password: p }), 12000);
         if (r && r.ok) {
           const st = await call(() => window.matrica.auth.status(), 8000);
           if (st && st.loggedIn) return { ok: true, who: u, role: st.user?.role ?? null };
         }
       } catch (e) {}
     }
     return { ok: false, reason: 'логин не прошёл' };`,
    60000,
  );
  note(login.ok, 'вход в клиент', login);
  if (!login.ok) throw new Error('логин не прошёл: ' + login.reason);
  await sleep(1500);
  await evaluate(ws, 'location.reload(); true;');
  await sleep(6000);
  await evaluate(ws, 'await dismissModals(); return true;');

  const fixture = await evaluate(
    ws,
    `try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
     const noms = await call(() => window.matrica.warehouse.nomenclatureList({ search: 'TEST-PART', limit: 50 }), 20000);
     const nr = (noms && noms.ok ? noms.rows : []) ?? [];
     const nom = nr.find((n) => String(n.name ?? '').includes('TEST-PART')) ?? nr.find((n) => String(n.code ?? '').includes('TEST-PART')) ?? nr[0];
     if (!nom) return { ok: false, reason: 'на стенде нет номенклатуры TEST-PART' };
     const res = await call(() => window.matrica.partLots.receipt({
       nomenclatureId: String(nom.id),
       qty: 24,
       occurredAt: Date.now(),
       note: 'SMOKE-PARTLOTS-' + Date.now(),
       createNew: true,
     }), 30000);
     if (!res || !res.ok || !res.lot) return { ok: false, reason: 'приход не создан: ' + (res && res.error ? res.error : ''), detail: res };
     const lot = res.lot;
     return { ok: true, lotId: String(lot.id), lotNo: String(lot.lotNo), incoming: lot.balance.byState.incoming, received: lot.balance.received, nom: String(nom.name ?? nom.code ?? '') };`,
    60000,
  );
  note(fixture.ok, 'фикстура: приход 24 шт. новой партии через мост', fixture.ok ? { lotNo: fixture.lotNo, nom: fixture.nom } : fixture);
  if (!fixture.ok) throw new Error('фикстура: ' + fixture.reason);
  note(fixture.incoming === 24 && fixture.received === 24, 'баланс новой партии: поступило 24, ожидает 24', { incoming: fixture.incoming, received: fixture.received });

  const menuOpen = await openSection(ws, 'Производство', 'Партии деталей');
  note(Boolean(menuOpen && menuOpen.ok), 'меню: Производство → Партии деталей', menuOpen);
  const opened = await evaluate(
    ws,
    `for (let i = 0; i < 60; i++) {
       const h = [...document.querySelectorAll('h2')].filter(visible).find((x) => txt(x).includes('Партии деталей'));
       if (h) return { ok: true, heading: txt(h) };
       await wait(500);
     }
     return { ok: false, reason: 'раздел «Партии деталей» не открылся' };`,
    60000,
  );
  note(opened.ok, 'раздел «Партии деталей» открыт из меню (Производство)', opened);
  if (!opened.ok) throw new Error('навигация: ' + opened.reason);

  const listPre = await evaluate(
    ws,
    `const th = [...document.querySelectorAll('th')].map((x) => txt(x));
     const inp = [...document.querySelectorAll('input')].find((x) => /Поиск: номер партии/.test(x.placeholder || ''));
     if (!inp) return { ok: false, reason: 'поле поиска партий не найдено', th };
     setVal(inp, ${JSON.stringify(fixture.lotNo)});
     await wait(800);
     const rows = lotRows();
     return { ok: rows.length > 0, rows, th, headers: ['Партия','Деталь','Договор','План','Поступило','На заводе','Отремонтировано','Отгружено','Списано'].every((h) => th.includes(h)) };`,
    40000,
  );
  note(listPre.ok, 'список отфильтрован по номеру партии ' + fixture.lotNo, listPre.ok ? { rows: listPre.rows.length } : listPre);
  if (!listPre.ok) throw new Error('строка партии не найдена: ' + JSON.stringify(listPre));
  note(listPre.headers, 'в списке есть колонки партии (План/Поступило/На заводе/Отремонтировано/Отгружено/Списано)');
  const lotRow = listPre.rows.find((r) => r.id === fixture.lotId);
  note(Boolean(lotRow), 'в списке есть строка своей партии', lotRow ? { id: lotRow.id } : { rows: listPre.rows.map((r) => r.id) });
  note(Boolean(lotRow && lotRow.text.includes(fixture.lotNo)), 'строка показывает номер партии ' + fixture.lotNo);
  await shot(ws, '1-list');

  const card = await evaluate(
    ws,
    `const id = ${JSON.stringify(fixture.lotId)};
     const row = [...document.querySelectorAll('[data-part-lot-row]')].find((r) => r.getAttribute('data-part-lot-row') === id);
     if (!row) return { ok: false, reason: 'строка не найдена' };
     click(row);
     for (let i = 0; i < 40; i++) {
       const c = document.querySelector('[data-part-lot-card]');
       if (c) return {
         ok: true,
         text: txt(c),
         received: factValue(c, 'Поступило'),
         atPlant: factValue(c, 'На заводе'),
         repaired: factValue(c, 'Отремонтировано'),
         shipped: factValue(c, 'Отгружено'),
       };
       await wait(400);
     }
     return { ok: false, reason: 'карточка партии не открылась' };`,
    60000,
  );
  note(card.ok, 'клик по строке открывает карточку партии', card.ok ? { received: card.received, atPlant: card.atPlant } : card);
  if (!card.ok) throw new Error('карточка: ' + card.reason);
  note(card.received === '24' && card.atPlant === '24', 'карточка показывает «Поступило 24» и «На заводе 24»', { received: card.received, atPlant: card.atPlant });

  const move = await evaluate(
    ws,
    `const c = document.querySelector('[data-part-lot-card]');
     if (!c) return { ok: false, reason: 'карточки нет' };
     const selects = [...c.querySelectorAll('select')];
     if (selects.length < 2) return { ok: false, reason: 'нет селекторов этапов' };
     const qty = c.querySelector('input[placeholder="кол-во"]');
     const btn = [...c.querySelectorAll('button')].find((b) => txt(b) === 'Перевести');
     if (!qty || !btn) return { ok: false, reason: 'нет поля количества или кнопки «Перевести»' };
     setVal(selects[0], 'incoming');
     await wait(300);
     setVal(selects[1], 'ready');
     await wait(300);
     setVal(qty, '7');
     await wait(300);
     click(btn);
     return { ok: true };`,
    30000,
  );
  note(move.ok, 'перевод 7 шт. incoming → ready отправлен', move);
  if (!move.ok) throw new Error('перевод: ' + move.reason);
  await sleep(3000);
  const afterReady = await evaluate(
    ws,
    `const id = ${JSON.stringify(fixture.lotId)};
     const res = await call(() => window.matrica.partLots.get(id), 15000);
     if (!res || !res.ok) return { ok: false, reason: res && res.error ? res.error : 'нет ответа' };
     return { ok: true, ready: res.lot.balance.byState.ready, incoming: res.lot.balance.byState.incoming, atPlant: res.lot.balance.atPlant };`,
    30000,
  );
  note(afterReady.ok && afterReady.ready === 7 && afterReady.incoming === 17 && afterReady.atPlant === 24, 'после перевода: готово 7, ожидает 17, на заводе 24', afterReady);
  if (!afterReady.ok) throw new Error('проверка после перевода: ' + JSON.stringify(afterReady));

  const move2 = await evaluate(
    ws,
    `const c = document.querySelector('[data-part-lot-card]');
     if (!c) return { ok: false, reason: 'карточки нет' };
     const selects = [...c.querySelectorAll('select')];
     const qty = c.querySelector('input[placeholder="кол-во"]');
     const btn = [...c.querySelectorAll('button')].find((b) => txt(b) === 'Перевести');
     if (!qty || !btn) return { ok: false, reason: 'нет поля количества или кнопки' };
     setVal(selects[0], 'ready');
     await wait(300);
     setVal(selects[1], 'shipped');
     await wait(300);
     setVal(qty, '7');
     await wait(300);
     click(btn);
     return { ok: true };`,
    30000,
  );
  note(move2.ok, 'перевод 7 шт. ready → shipped отправлен', move2);
  if (!move2.ok) throw new Error('отгрузка: ' + move2.reason);
  await sleep(3000);

  const finalCard = await evaluate(
    ws,
    `const c = document.querySelector('[data-part-lot-card]');
     if (!c) return { ok: false, reason: 'карточки нет' };
     const moves = [...c.querySelectorAll('[data-part-lot-movement]')].map((m) => txt(m));
     return {
       ok: true,
       atPlant: factValue(c, 'На заводе'),
       repaired: factValue(c, 'Отремонтировано'),
       shipped: factValue(c, 'Отгружено'),
       moves,
       text: txt(c),
     };`,
    30000,
  );
  note(finalCard.ok, 'карточка обновилась после отгрузки', finalCard.ok ? { atPlant: finalCard.atPlant, shipped: finalCard.shipped } : finalCard);
  if (!finalCard.ok) throw new Error('карточка после отгрузки: ' + finalCard.reason);
  note(finalCard.atPlant === '17' && finalCard.repaired === '7' && finalCard.shipped === '7', 'итог: на заводе 17, отремонтировано 7, отгружено 7', { atPlant: finalCard.atPlant, repaired: finalCard.repaired, shipped: finalCard.shipped });
  note(finalCard.moves.length >= 3, 'журнал движений показывает приход и переводы', { moves: finalCard.moves.length });
  note(finalCard.moves.some((m) => m.includes('приход')), 'в журнале есть строка прихода');
  note(finalCard.moves.some((m) => m.includes('готово')), 'в журнале есть перевод в «готово»');
  await shot(ws, '2-card');

  const backToList = await evaluate(
    ws,
    `const b = [...document.querySelectorAll('button')].filter(visible).find((x) => txt(x).includes('К списку партий'));
     if (!b) return { ok: false, reason: 'кнопки возврата нет' };
     click(b);
     for (let i = 0; i < 20; i++) {
       if (lotRows().length > 0) return { ok: true };
       await wait(400);
     }
     return { ok: false, reason: 'список не вернулся' };`,
    30000,
  );
  note(backToList.ok, 'возврат к списку партий работает', backToList);

  const report = await evaluate(
    ws,
    `const sel = [...document.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === 'Договор отчёта');
     if (!sel) return { ok: false, reason: 'селектор договора отчёта не найден' };
     const options = [...sel.options].filter((o) => o.value);
     if (options.length === 0) return { ok: true, skipped: true };
     setVal(sel, options[0].value);
     await wait(300);
     const btn = [...document.querySelectorAll('button')].filter(visible).find((x) => txt(x) === 'Показать отчёт');
     if (!btn) return { ok: false, reason: 'кнопки «Показать отчёт» нет' };
     click(btn);
     for (let i = 0; i < 40; i++) {
       const t = document.querySelector('[data-part-lot-report]');
       if (t) return { ok: true, rows: t.querySelectorAll('tr').length, hasTotal: txt(t).includes('Итого'), text: txt(t).slice(0, 300) };
       await wait(400);
     }
     return { ok: false, reason: 'таблица отчёта не появилась' };`,
    60000,
  );
  note(report.ok, report.skipped ? 'отчёт по договору: на стенде нет договоров (пропущено)' : 'отчёт по договору открывается', report.ok ? { rows: report.rows, hasTotal: report.hasTotal } : report);
  if (report.ok && !report.skipped) {
    note(Boolean(report.hasTotal), 'в отчёте есть строка «Итого»');
    await shot(ws, '3-report');
  }

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(OUT, JSON.stringify({ verdict: failed.length === 0 ? 'PASS' : 'FAIL', steps }, null, 2));
  console.log((failed.length === 0 ? 'PASS' : 'FAIL (' + failed.length + ')') + ' — отчёт: ' + OUT);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.log('FAIL  прогон не состоялся: ' + (e?.message ?? e));
  writeFileSync(OUT, JSON.stringify({ verdict: 'FAIL', error: String(e?.message ?? e), steps }, null, 2));
  process.exit(1);
});
