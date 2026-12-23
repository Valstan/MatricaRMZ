#!/usr/bin/env node
/**
 * CDP e2e-смоук: ЭКЗЕМПЛЯРЫ ДЕТАЛЕЙ (этап B плана
 * engine-visits-and-part-instances-2026-12, шаг B2: приход со склада и UI).
 *
 *  1. в меню «Склад» есть раздел «Экземпляры деталей»;
 *  2. список показывает реестр; по серийному номеру находится экземпляр;
 *  3. поиск по несуществующему номеру оставляет пустой список;
 *  4. клик по строке открывает карточку экземпляра: статус, место, журнал событий;
 *  5. при фикстуре — приход номерной детали складским документом в ремфонд
 *     (документ → приход → синк → реплика → строка реестра) и событие в журнале;
 *  6. у проведённого документа в строках видна колонка «Серийные номера»;
 *  7. возврат к списку экземпляров работает.
 *
 * Фикстура: один номерной экземпляр TEST-PART «SMOKE-B2-0001» в ремфонде
 * (создаётся один раз; при повторном прогоне документ не плодится).
 *
 *   node .claude/skills/verifier-electron/scripts/cdp-part-instances-page.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
const OUT_DIR = '.verifier-electron';
const OUT = OUT_DIR + '/cdp-part-instances-report.json';
const SERIAL = 'SMOKE-B2-0001';
const DOC_PREFIX = 'WH-SMOKE-B2-';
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
  return list.find((t) => String(t.url).includes('127.0.0.1:5173')) ?? list.find((t) => String(t.title).includes('Матрица')) ?? list[0];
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
  const instanceRows = () => vis('[data-part-instance-row]').map((r) => ({
    id: r.getAttribute('data-part-instance-row') ?? '',
    serial: r.getAttribute('data-part-instance-serial') ?? '',
    text: txt(r),
  }));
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
  const p = OUT_DIR + '/cdp-part-instances-' + name + '.png';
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

  const login = await evaluate(
    ws,
    `try { await call(() => window.matrica.auth.logout(), 8000); } catch (e) {}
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
    `const serial = ${JSON.stringify(SERIAL)};
     const pref = ${JSON.stringify(DOC_PREFIX)};
     try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
     const before = await call(() => window.matrica.partInstances.list({ query: serial }), 15000);
     const existed = (before && before.ok ? before.rows : []).filter((r) => String(r.serialNumber) === serial);
     if (existed.length > 0) {
       const docs = await call(() => window.matrica.warehouse.documentsList({ search: pref, limit: 20 }), 20000);
       const doc = (docs && docs.ok ? docs.rows : []).find((d) => String(d.docNo ?? '').startsWith(pref)) ?? null;
       return { ok: true, existed: true, docNo: doc ? String(doc.docNo) : null, docId: doc ? String(doc.id) : null, row: existed[0] };
     }
     const noms = await call(() => window.matrica.warehouse.nomenclatureList({ search: 'TEST-PART', limit: 50 }), 20000);
     const nr = (noms && noms.ok ? noms.rows : noms) ?? [];
     const nom = nr.find((n) => String(n.name ?? '').includes('TEST-PART')) ?? nr.find((n) => String(n.code ?? '').includes('TEST-PART')) ?? nr.find((n) => String(n.name ?? '').trim());
     if (!nom) return { ok: false, reason: 'на стенде нет номенклатуры TEST-PART' };
     const docNo = pref + String(Date.now()).slice(-8);
     const created = await call(() => window.matrica.warehouse.documentCreate({
       docType: 'stock_receipt',
       docNo,
       docDate: Date.now(),
       header: { warehouseId: 'repair_fund', reason: null, counterpartyId: null },
       lines: [{
         nomenclatureId: String(nom.id),
         qty: 1,
         price: 0,
         payloadJson: JSON.stringify({ serialNumbers: [serial] }),
       }],
     }), 30000);
     if (!created || !created.ok || !created.id || created.queued) return { ok: false, reason: 'документ не создан', detail: created };
     const posted = await call(() => window.matrica.warehouse.documentPost(String(created.id)), 30000);
     if (!posted || !posted.ok) return { ok: false, reason: 'документ не проведён: ' + (posted && posted.error ? posted.error : ''), docNo, docId: String(created.id) };
     return { ok: true, existed: false, docNo, docId: String(created.id), nom: String(nom.name ?? nom.code ?? ''), serial };`,
    180000,
  );
  note(fixture.ok, 'фикстура: номерной экземпляр есть/заведён приходом в ремфонд', fixture.ok ? { existed: fixture.existed, docNo: fixture.docNo, nom: fixture.nom } : fixture);
  if (!fixture.ok) throw new Error('фикстура: ' + fixture.reason);

  const synced = await evaluate(
    ws,
    `const serial = ${JSON.stringify(SERIAL)};
     for (let i = 0; i < 30; i++) {
       try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
       const res = await call(() => window.matrica.partInstances.list({ query: serial }), 15000);
       const rows = res && res.ok ? res.rows : [];
       const row = rows.find((r) => String(r.serialNumber) === serial);
       if (row) return { ok: true, row: { id: row.id, status: row.status, location: row.location, partLabel: row.partLabel, nomenclatureName: row.nomenclatureName } };
       await wait(3000);
     }
     return { ok: false };`,
    180000,
  );
  note(synced.ok, 'экземпляр доехал до локальной реплики (синк)', synced.ok ? synced.row : synced);
  if (!synced.ok) throw new Error('экземпляр не появился в реплике');
  note(synced.row.status === 'in_fund' && synced.row.location === 'repair_fund', 'статус/место — в ремфонде', { status: synced.row.status, location: synced.row.location });

  const menuOpen = await openSection(ws, 'Склад', 'Экземпляры деталей');
  note(Boolean(menuOpen && menuOpen.ok), 'меню: Склад → Экземпляры деталей', menuOpen);
  const opened = await evaluate(
    ws,
    `for (let i = 0; i < 60; i++) {
       const h = [...document.querySelectorAll('h2')].filter(visible).find((x) => txt(x).includes('Экземпляры деталей'));
       if (h) return { ok: true, heading: txt(h) };
       await wait(500);
     }
     return { ok: false, reason: 'раздел «Экземпляры деталей» не открылся' };`,
    60000,
  );
  note(opened.ok, 'раздел «Экземпляры деталей» открыт из меню (Склад)', opened);
  if (!opened.ok) throw new Error('навигация: ' + opened.reason);

  const initial = await evaluate(
    ws,
    `for (let i = 0; i < 40; i++) {
       const rows = instanceRows();
       if (rows.length > 0) return { ok: true, rows };
       await wait(500);
     }
     return { ok: false, rows: [] };`,
    40000,
  );
  note(initial.ok, 'список экземпляров показывает строки реестра', initial.ok ? { count: initial.rows.length } : initial);
  if (!initial.ok) throw new Error('в списке нет экземпляров');
  const fixtureRow = initial.rows.find((r) => r.serial === SERIAL);
  note(Boolean(fixtureRow), 'в списке есть номерной экземпляр ' + SERIAL, fixtureRow ? { id: fixtureRow.id } : { serials: initial.rows.slice(0, 5).map((r) => r.serial) });
  if (!fixtureRow) throw new Error('строка экземпляра ' + SERIAL + ' не найдена в списке');
  note(fixtureRow.text.includes('в ремфонде') && fixtureRow.text.includes('Ремонтный фонд'), 'строка показывает статус и место (в ремфонде / Ремонтный фонд)', fixtureRow.text.slice(0, 300));
  await shot(ws, '1-list');

  const emptySearch = await evaluate(
    ws,
    `const inp = document.querySelector('[data-part-instance-search] input');
     if (!inp) return { ok: false, reason: 'поле поиска не найдено' };
     setVal(inp, 'zzz-нет-такого-номера-b2');
     await wait(600);
     const rows = instanceRows();
     return { ok: rows.length === 0, rows: rows.length };`,
    30000,
  );
  note(emptySearch.ok, 'поиск по несуществующему номеру оставляет список пустым', emptySearch);

  const found = await evaluate(
    ws,
    `const serial = ${JSON.stringify(SERIAL)};
     const inp = document.querySelector('[data-part-instance-search] input');
     if (!inp) return { ok: false, reason: 'поле поиска не найдено' };
     setVal(inp, serial);
     await wait(700);
     const rows = instanceRows();
     return { ok: rows.length > 0 && rows.every((r) => r.serial === serial), rows };`,
    30000,
  );
  note(found.ok, 'глобальный поиск по серийному номеру находит экземпляр (без указания детали)', found.ok ? { count: found.rows.length } : found);
  if (!found.ok) throw new Error('поиск по серийному номеру не нашёл экземпляр');

  const card = await evaluate(
    ws,
    `const serial = ${JSON.stringify(SERIAL)};
     const row = [...document.querySelectorAll('[data-part-instance-row]')].find((r) => r.getAttribute('data-part-instance-serial') === serial);
     if (!row) return { ok: false, reason: 'строка не найдена' };
     click(row);
     for (let i = 0; i < 40; i++) {
       const c = document.querySelector('[data-part-instance-card]');
       if (c) {
         const events = [...c.querySelectorAll('[data-part-instance-event]')].map((e) => ({ type: e.getAttribute('data-event-type') ?? '', text: txt(e) }));
         return { ok: true, title: txt(c.querySelector('[data-part-instance-title]')), text: txt(c), events };
       }
       await wait(400);
     }
     return { ok: false, reason: 'карточка экземпляра не открылась' };`,
    60000,
  );
  note(card.ok, 'клик по строке открывает карточку экземпляра', card.ok ? { title: card.title, events: card.events.length } : card);
  if (!card.ok) throw new Error('карточка: ' + card.reason);
  note(card.title.includes(SERIAL), 'карточка открыта для своего экземпляра', card.title);
  note(card.text.includes('в ремфонде') && card.text.includes('Ремонтный фонд'), 'в карточке видны статус «в ремфонде» и место «Ремонтный фонд»');
  note(card.events.length > 0, 'журнал экземпляра показывает события', { events: card.events.map((e) => e.type) });
  note(card.events.some((e) => e.type === 'receipt' || e.text.includes('приход')), 'в журнале есть событие прихода');
  if (fixture.docNo) note(card.events.some((e) => e.text.includes(fixture.docNo)), 'событие прихода помнит документ ' + fixture.docNo);
  await shot(ws, '2-card');

  const backToList = await evaluate(
    ws,
    `const b = [...document.querySelectorAll('button')].filter(visible).find((x) => txt(x).includes('К списку экземпляров'));
     if (!b) return { ok: false, reason: 'кнопки возврата нет' };
     click(b);
     for (let i = 0; i < 20; i++) {
       if (instanceRows().length > 0) return { ok: true };
       await wait(400);
     }
     return { ok: false, reason: 'список не вернулся' };`,
    30000,
  );
  note(backToList.ok, 'возврат к списку экземпляров работает', backToList);

  if (fixture.docNo) {
    const docsOpen = await openSection(ws, 'Склад', 'Документы');
    note(Boolean(docsOpen && docsOpen.ok), 'меню: Склад → Документы', docsOpen);
    const docSearch = await evaluate(
      ws,
      `const docNo = ${JSON.stringify(fixture.docNo)};
       const pane = activePane();
       let search = null;
       for (let i = 0; i < 40; i++) {
         search = [...pane.querySelectorAll('input')].find((x) => /Поиск по номеру/.test(x.placeholder || ''));
         if (search) break;
         await wait(400);
       }
       if (!search) return { ok: false, reason: 'поле поиска документов не найдено' };
       setVal(search, docNo);
       await wait(1200);
       let row = null;
       for (let i = 0; i < 40; i++) {
         row = [...pane.querySelectorAll('tr')].find((r) => txt(r).includes(docNo));
         if (row) break;
         await wait(400);
       }
       if (!row) return { ok: false, reason: 'документ не найден в списке' };
       return { ok: true, row: txt(row).slice(0, 200) };`,
      60000,
    );
    note(docSearch.ok, 'список документов отобран по номеру', docSearch);
    if (docSearch.ok) {
      try {
        await evaluate(
          ws,
          `const docNo = ${JSON.stringify(fixture.docNo)};
           const row = [...document.querySelectorAll('tr')].find((r) => txt(r).includes(docNo));
           if (row) click(row);
           return true;`,
          15000,
        );
      } catch (e) {
        /* клик может перезагрузить страницу (Vite optimize) — ждём снаружи */
      }
      await sleep(2500);
      let docUi = { ok: false, reason: 'колонка «Серийные номера» не найдена в карточке документа' };
      for (let i = 0; i < 45; i++) {
        try {
          const res = await evaluate(
            ws,
            `const th = [...document.querySelectorAll('th')].find((x) => txt(x).includes('Серийные номера'));
             if (!th) return { ok: false };
             const vals = [...document.querySelectorAll('input')].map((x) => String(x.value ?? ''));
             return { ok: vals.includes(${JSON.stringify(SERIAL)}), hasHeader: true, hasSerialInput: vals.includes(${JSON.stringify(SERIAL)}), title: txt(th) };`,
            15000,
          );
          if (res && res.hasHeader) { docUi = res; break; }
        } catch (e) {
          /* страница переезжает — пробуем снова */
        }
        await sleep(700);
      }
      note(docUi.ok, 'у проведённого документа видна колонка «Серийные номера» с номером строки', docUi);
      await shot(ws, '3-document-serials');
    }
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
