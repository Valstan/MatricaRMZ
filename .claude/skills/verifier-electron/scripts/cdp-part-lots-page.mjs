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
 *  8. возврат к списку;
 *  9. связка со складскими документами (T13): договор с позицией → приход по договору
 *     (`stock_receipt` с contractId) наполняет партию (план 24), перевод 7 шт. в «готово»,
 *     отгрузка `stock_writeoff` с договором переводит 7 шт. в «отгружено»; повторное
 *     проведение идемпотентно; отчёт по договору включает вторую позицию без прихода
 *     (итог плана 39);
 * 10. после перезагрузки — карточка партии по договору в UI (журнал помнит номера
 *     прихода и отгрузки) и отчёт по своему договору: TEST-PART (план 24, поступило 24,
 *     отгружено 7), итог плана 39.
 * 11. недоговорное списание брака (T13, решение владельца 25.12): в карточке
 *     складского списания выбираются партия и этап (поля «Партия (учёт)» /
 *     «Этап партии»), документ проводится, партия уменьшается на выбранном этапе
 *     и растёт «Списано»; журнал помнит номер документа.
 * 12. номерные экземпляры внутри партии (решение владельца 25.12): приход по
 *     договору с серийными номерами автоматически ставит экземплярам `lot_id`;
 *     карточка партии показывает экземпляры, в карточке экземпляра партию можно
 *     сменить вручную.
 * 13. этап 3: отчёт «Партии деталей по договору» есть в общем каталоге отчётов
 *     (Контроль и аналитика → Отчёты), фильтр «Договор», строится по позициям,
 *     показывает план/поступило/отгружено и итог, у отчёта есть кнопка «Печать».
 *
 *  Свежий стенд: тип contract может не иметь EAV-атрибутов секций — смоук заводит их
 *  через админский мост, как это делает карточка договора при первом открытии.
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
     return { ok: true, lotId: String(lot.id), lotNo: String(lot.lotNo), incoming: lot.balance.byState.incoming, received: lot.balance.received, nom: String(nom.name ?? nom.code ?? ''), nomId: String(nom.id) };`,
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
    `const pane = activePane();
     const th = [...pane.querySelectorAll('th')].map((x) => txt(x));
     // Вкладка могла быть восстановлена из прошлой сессии со старым списком — жмём «Обновить»,
     // как это делает оператор.
     const refresh = [...pane.querySelectorAll('button')].filter(visible).find((x) => txt(x) === 'Обновить');
     if (refresh) { click(refresh); await wait(900); }
     const inp = [...pane.querySelectorAll('input')].find((x) => /Поиск: номер партии/.test(x.placeholder || ''));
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

  // Связка партии со складскими документами (T13): договор → приход по договору →
  // перевод в «готово» → отгрузка списанием по договору. Проверяем через мост, затем
  // смотрим карточку и отчёт глазами UI после перезагрузки (договор создан после
  // монтирования страницы, поэтому список договоров надо перечитать).
  const stockLink = await evaluate(
    ws,
    `// Свежий стенд: у типа contract может не быть EAV-атрибутов секций (их заводит
     // карточка договора при первом открытии). Без них агентский след договора
     // отклоняется, и зеркало затирает sections_json. Заводим заранее, как карточка.
     const types = await call(() => window.matrica.admin.entityTypes.list(), 15000);
     const contractType = (Array.isArray(types) ? types : []).find((t) => String(t.code ?? '') === 'contract');
     if (!contractType) return { ok: false, reason: 'тип contract не найден на стенде' };
     const defs = await call(() => window.matrica.admin.attributeDefs.listByEntityType(String(contractType.id)), 15000);
     const defCodes = new Set((Array.isArray(defs) ? defs : []).map((d) => String(d.code ?? '')));
     let ensuredDefs = false;
     for (const [code, name, sortOrder] of [
       ['contract_sections', 'Секции контракта', 5],
       ['contract_execution_parts', 'Детали исполнения контракта', 6],
     ]) {
       if (defCodes.has(code)) continue;
       const r = await call(() => window.matrica.admin.attributeDefs.upsert({
         entityTypeId: String(contractType.id), code, name, dataType: 'json', isRequired: false, sortOrder, metaJson: null,
       }), 15000);
       if (!r || !r.ok) return { ok: false, reason: 'не удалось завести атрибут ' + code + ': ' + (r && r.error ? r.error : '') };
       ensuredDefs = true;
     }
     if (ensuredDefs) {
       try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
       await wait(1500);
     }
     const nomId = ${JSON.stringify(fixture.nomId)};
     const contractNo = 'SMOKE-LOT-STOCK-' + String(Date.now()).slice(-8);
     const sections = {
       primary: {
         number: contractNo,
         parts: [
           { partId: nomId, qty: 24, unitPrice: 0 },
           { partId: '22222222-2222-4222-8222-222222222222', qty: 15, unitPrice: 0 },
         ],
         engineBrands: [],
       },
       addons: [],
     };
     const created = await call(() => window.matrica.contracts.contract.create({
       fields: {
         number: contractNo,
         internal_number: contractNo,
         sections_json: JSON.stringify(sections),
         execution_parts_json: '[]',
       },
     }), 30000);
     if (!created || !created.ok || !created.row) return { ok: false, reason: 'договор не создан: ' + (created && created.error ? created.error : '') };
     const contractId = String(created.row.id);
     const mkDoc = async (docType, qty, suffix) => {
       const docNo = 'SMK-' + contractNo.slice(-12) + '-' + suffix;
       const doc = await call(() => window.matrica.warehouse.documentCreate({
         docType,
         docNo,
         docDate: Date.now(),
         header: { warehouseId: 'default', contractId, reason: null },
         lines: [{ qty, nomenclatureId: nomId, warehouseId: 'default', price: 0 }],
       }), 30000);
       if (!doc || !doc.ok || !doc.id) return { ok: false, reason: 'документ ' + docNo + ' не создан: ' + (doc && doc.error ? doc.error : ''), docNo };
       const posted = await call(() => window.matrica.warehouse.documentPost(String(doc.id)), 30000);
       return { ok: Boolean(posted && posted.ok), docId: String(doc.id), docNo, error: posted && !posted.ok ? posted.error : '' };
     };
     const r1 = await mkDoc('stock_receipt', 24, 'RECEIPT');
     if (!r1.ok) return { ok: false, reason: 'приход по договору не проведён: ' + r1.error, contractNo, r1 };
     const listed = await call(() => window.matrica.partLots.list({ contractId }), 15000);
     const lot = (listed && listed.ok ? listed.rows : []).find((l) => l.nomenclatureId === nomId);
     if (!lot) return { ok: false, reason: 'партия по договору не заведена приходом', contractNo };
     const mv = await call(() => window.matrica.partLots.move({ lotId: lot.id, fromState: 'incoming', toState: 'ready', qty: 7 }), 15000);
     if (!mv || !mv.ok) return { ok: false, reason: 'перевод в готово не прошёл: ' + (mv && mv.error ? mv.error : ''), lotId: lot.id };
     const r2 = await mkDoc('stock_writeoff', 7, 'SHIP');
     if (!r2.ok) return { ok: false, reason: 'отгрузка по договору не проведена: ' + r2.error, lotId: lot.id };
     const repost = await call(() => window.matrica.warehouse.documentPost(String(r2.docId)), 30000);
     const rep = await call(() => window.matrica.partLots.contractReport(contractId), 15000);
     const card = await call(() => window.matrica.partLots.get(String(lot.id)), 15000);
     if (!card || !card.ok) return { ok: false, reason: 'карточка партии не прочитана', lotId: lot.id };
     return {
       ok: true,
       contractId, contractNo, lotId: String(lot.id), lotNo: String(lot.lotNo),
       plannedQty: card.lot.plannedQty, received: card.lot.balance.received, atPlant: card.lot.balance.atPlant,
       ready: card.lot.balance.byState.ready, shipped: card.lot.balance.shipped,
       repostOk: Boolean(repost && repost.ok),
       receiptNo: r1.docNo, shipmentNo: r2.docNo,
       docRefs: card.movements.map((m) => String(m.documentRef || '')),
       reportRows: rep && rep.ok ? rep.rows.length : -1,
       reportPlan: rep && rep.ok ? rep.total.plan : -1,
       reportShipped: rep && rep.ok ? rep.total.shipped : -1,
     };`,
    180000,
  );
  note(stockLink.ok, 'связка T13: договор → приход по договору → перевод в готово → отгрузка по договору', stockLink.ok ? { contractNo: stockLink.contractNo, lotNo: stockLink.lotNo } : stockLink);
  if (!stockLink.ok) throw new Error('связка T13: ' + stockLink.reason);
  note(
    stockLink.plannedQty === 24 && stockLink.received === 24 && stockLink.atPlant === 17 &&
    stockLink.ready === 0 && stockLink.shipped === 7,
    'партия по договору: план 24, поступило 24, на заводе 17, отгружено 7',
    { plannedQty: stockLink.plannedQty, received: stockLink.received, atPlant: stockLink.atPlant, shipped: stockLink.shipped },
  );
  note(stockLink.repostOk, 'повторное проведение документа отгрузки идемпотентно');
  note(
    stockLink.docRefs.includes(stockLink.receiptNo) && stockLink.docRefs.includes(stockLink.shipmentNo),
    'журнал партии помнит номера прихода и отгрузки',
    { receiptNo: stockLink.receiptNo, shipmentNo: stockLink.shipmentNo },
  );
  note(
    stockLink.reportRows === 2 && stockLink.reportPlan === 39 && stockLink.reportShipped === 7,
    'отчёт по договору: две позиции (план 39 — вторая без прихода) и отгружено 7',
    { reportRows: stockLink.reportRows, reportPlan: stockLink.reportPlan, reportShipped: stockLink.reportShipped },
  );

  // Перезагрузка: страница читает список договоров один раз при монтировании.
  await evaluate(ws, 'location.reload(); true;');
  await sleep(6000);
  await evaluate(ws, 'await dismissModals(); return true;');
  const menuAgain = await openSection(ws, 'Производство', 'Партии деталей');
  note(Boolean(menuAgain && menuAgain.ok), 'меню после перезагрузки: Производство → Партии деталей', menuAgain);

  const linkedCard = await evaluate(
    ws,
    `const lotNo = ${JSON.stringify(stockLink.lotNo)};
     const pane = activePane();
     const inp = [...pane.querySelectorAll('input')].find((x) => /Поиск: номер партии/.test(x.placeholder || ''));
     if (!inp) return { ok: false, reason: 'поле поиска не найдено' };
     setVal(inp, lotNo);
     await wait(800);
     const row = [...pane.querySelectorAll('[data-part-lot-row]')].find((r) => txt(r).includes(lotNo));
     if (!row) return { ok: false, reason: 'строка партии ' + lotNo + ' не найдена' };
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
  note(linkedCard.ok, 'карточка партии по договору открывается из списка', linkedCard.ok ? { received: linkedCard.received, atPlant: linkedCard.atPlant } : linkedCard);
  if (!linkedCard.ok) throw new Error('карточка партии по договору: ' + linkedCard.reason);
  note(
    linkedCard.received === '24' && linkedCard.atPlant === '17' && linkedCard.repaired === '7' && linkedCard.shipped === '7',
    'карточка: поступило 24, на заводе 17, отремонтировано 7, отгружено 7',
    { received: linkedCard.received, atPlant: linkedCard.atPlant, repaired: linkedCard.repaired, shipped: linkedCard.shipped },
  );
  note(
    linkedCard.text.includes(stockLink.receiptNo) && linkedCard.text.includes(stockLink.shipmentNo),
    'в журнале карточки видны номера прихода и отгрузки',
  );
  await shot(ws, '3-contract-lot-card');

  const backToReport = await evaluate(
    ws,
    `const b = [...document.querySelectorAll('button')].filter(visible).find((x) => txt(x).includes('К списку партий'));
     if (b) click(b);
     for (let i = 0; i < 20; i++) {
       if (lotRows().length > 0) break;
       await wait(400);
     }
     return { ok: true };`,
    30000,
  );
  note(backToReport.ok, 'возврат к списку перед отчётом');

  const report = await evaluate(
    ws,
    `const contractNo = ${JSON.stringify(stockLink.contractNo)};
     const pane = activePane();
     const sel = [...pane.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === 'Договор отчёта');
     if (!sel) return { ok: false, reason: 'селектор договора отчёта не найден' };
     const opt = [...sel.options].find((o) => txt(o).includes(contractNo));
     if (!opt) return { ok: false, reason: 'в списке договоров нет ' + contractNo, options: [...sel.options].map((o) => txt(o)).slice(0, 10) };
     setVal(sel, opt.value);
     await wait(300);
     const btn = [...pane.querySelectorAll('button')].filter(visible).find((x) => txt(x) === 'Показать отчёт');
     if (!btn) return { ok: false, reason: 'кнопки «Показать отчёт» нет' };
     click(btn);
     for (let i = 0; i < 40; i++) {
       const t = pane.querySelector('[data-part-lot-report]');
       if (t) {
         const rows = [...t.querySelectorAll('tbody tr')].map((r) => [...r.querySelectorAll('td')].map((td) => txt(td)));
         const part = rows.find((r) => String(r[0] ?? '').includes('TEST-PART'));
         const total = rows.find((r) => String(r[0] ?? '').includes('Итого'));
         return { ok: true, rows, part, total, hasTotal: txt(t).includes('Итого'), text: txt(t).slice(0, 400) };
       }
       await wait(400);
     }
     return { ok: false, reason: 'таблица отчёта не появилась' };`,
    60000,
  );
  note(report.ok, 'отчёт по своему договору открывается в UI', report.ok ? { rows: report.rows.length } : report);
  if (report.ok) {
    note(Boolean(report.hasTotal), 'в отчёте есть строка «Итого»');
    note(
      Boolean(report.part) && report.part[1] === '24' && report.part[2] === '24' && report.part[6] === '7',
      'в отчёте позиция TEST-PART: план 24, поступило 24, отгружено 7',
      report.part,
    );
    note(Boolean(report.total) && report.total[1] === '39', 'итог отчёта: план 39 (позиция без прихода учтена)', report.total);
    await shot(ws, '4-contract-report');
  }

  // Этап 3: отчёт «Партии деталей по договору» в ОБЩЕМ каталоге отчётов и печать.
  const catalogMenu = await openSection(ws, 'Контроль и аналитика', 'Отчёты');
  note(Boolean(catalogMenu && catalogMenu.ok), 'меню: Контроль и аналитика → Отчёты', catalogMenu);
  const catalogOpen = await evaluate(
    ws,
    `for (let i = 0; i < 60; i++) {
       const inp = [...document.querySelectorAll('input')].find((x) => /Поиск по названию и описанию/.test(x.placeholder || ''));
       if (inp) return { ok: true };
       await wait(500);
     }
     return { ok: false, reason: 'каталог отчётов не открылся' };`,
    60000,
  );
  note(catalogOpen.ok, 'каталог отчётов открыт', catalogOpen);
  if (!catalogOpen.ok) throw new Error('каталог отчётов: ' + catalogOpen.reason);

  const catalogPreset = await evaluate(
    ws,
    `const inp = [...document.querySelectorAll('input')].find((x) => /Поиск по названию и описанию/.test(x.placeholder || ''));
     if (!inp) return { ok: false, reason: 'нет поиска по шаблонам' };
     setVal(inp, 'Партии деталей по договору');
     await wait(900);
     const card = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('Партии деталей по договору'));
     if (!card) return { ok: false, reason: 'пресет не найден в каталоге' };
     click(card);
     for (let i = 0; i < 60; i++) {
       const title = [...document.querySelectorAll('*')].find((e) => txt(e) === 'Фильтры и настройки: Партии деталей по договору');
       if (title) return { ok: true, title: txt(title) };
       await wait(500);
     }
     return { ok: false, reason: 'страница отчёта не открылась' };`,
    90000,
  );
  note(catalogPreset.ok, 'в каталоге найден и открыт шаблон «Партии деталей по договору»', catalogPreset);
  if (!catalogPreset.ok) throw new Error('каталог: ' + catalogPreset.reason);

  const catalogReport = await evaluate(
    ws,
    `const contractNo = ${JSON.stringify(stockLink.contractNo)};
     const inp = [...document.querySelectorAll('input')].find((x) => /Начните вводить для поиска/.test(x.placeholder || ''));
     if (!inp) return { ok: false, reason: 'нет фильтра «Договор»' };
     inp.focus(); click(inp); await wait(300);
     setVal(inp, contractNo);
     await wait(1200);
     const row = [...document.querySelectorAll('[data-idx]')].find((e) => txt(e).includes(contractNo));
     if (!row) {
       return { ok: false, reason: 'в списке договоров нет ' + contractNo, popup: txt(document.querySelector('[data-entity-lookup-popup]')).slice(0, 300) };
     }
     click(row);
     await wait(700);
     const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Сформировать отчёт');
     if (!btn) return { ok: false, reason: 'нет кнопки «Сформировать отчёт»' };
     click(btn);
     for (let i = 0; i < 80; i++) {
       const root = document.querySelector('.report-preview-root');
       if (root && root.querySelector('table')) {
         const rows = [...root.querySelectorAll('table tbody tr')].map((r) => [...r.querySelectorAll('td')].map((td) => txt(td)));
         return {
           ok: true,
           text: txt(root),
           rows,
           hasPrint: [...document.querySelectorAll('button')].filter(visible).some((b) => txt(b) === 'Печать'),
         };
       }
       await wait(400);
     }
     return { ok: false, reason: 'отчёт не построился' };`,
    120000,
  );
  note(catalogReport.ok, 'отчёт по договору строится из общего каталога', catalogReport.ok ? { rows: catalogReport.rows.length } : catalogReport);
  if (!catalogReport.ok) throw new Error('отчёт в каталоге: ' + catalogReport.reason);
  // Общая таблица отчётов добавляет слева колонку номера строки: [№, деталь, код, план,
  // поступило, в работе, готово, отремонтировано, отгружено, списано].
  const catPart = catalogReport.rows.find((r) => String(r[1] ?? '').includes('TEST-PART'));
  note(
    Boolean(catPart) && catPart[3] === '24' && catPart[4] === '24' && catPart[8] === '7',
    'в отчёте из каталога позиция TEST-PART: план 24, поступило 24, отгружено 7',
    catPart,
  );
  note(
    Boolean(catalogReport.text && catalogReport.text.includes('План, шт.: 39')),
    'итог отчёта из каталога: план 39',
  );
  note(Boolean(catalogReport.text && catalogReport.text.includes(stockLink.contractNo)), 'в отчёте указан номер договора', { contractNo: stockLink.contractNo });
  note(Boolean(catalogReport.hasPrint), 'у отчёта из каталога есть кнопка «Печать»');
  await shot(ws, '4b-catalog-report');

  // T13, часть 2: недоговорное списание брака — партия и этап выбираются в строке
  // складского документа. Сначала готовим отдельную партию через мост, затем
  // проходим живой путь оператора: документ → поле партии/этапа → сохранить → провести.
  const scrapSetup = await evaluate(
    ws,
    `const nomId = ${JSON.stringify(fixture.nomId)};
     const res = await call(() => window.matrica.partLots.receipt({
       nomenclatureId: nomId,
       qty: 10,
       occurredAt: Date.now(),
       note: 'SMOKE-LOT-SCRAP-' + Date.now(),
       createNew: true,
     }), 30000);
     if (!res || !res.ok || !res.lot) return { ok: false, reason: 'партия для списания не создана: ' + (res && res.error ? res.error : '') };
     const lotId = String(res.lot.id);
     const mv = await call(() => window.matrica.partLots.move({ lotId, fromState: 'incoming', toState: 'in_repair', qty: 4 }), 15000);
     if (!mv || !mv.ok) return { ok: false, reason: 'перевод партии в ремонт не прошёл: ' + (mv && mv.error ? mv.error : ''), lotId };
     const docNo = 'SMK-LOT-SCRAP-' + String(Date.now()).slice(-8);
     const draft = await call(() => window.matrica.warehouse.documentCreate({
       docType: 'stock_writeoff',
       docNo,
       docDate: Date.now(),
       header: { warehouseId: 'default', reason: null },
       lines: [{ qty: 3, nomenclatureId: nomId, warehouseId: 'default', price: 0, note: 'SMOKE-LOT-SCRAP' }],
     }), 30000);
     if (!draft || !draft.ok || !draft.id) return { ok: false, reason: 'черновик списания не создан: ' + (draft && draft.error ? draft.error : '') };
     return { ok: true, lotId, lotNo: String(res.lot.lotNo), docId: String(draft.id), docNo };`,
    90000,
  );
  note(scrapSetup.ok, 'фикстура: партия 10 шт. (4 в ремонте) и недоговорное списание на 3 шт.', scrapSetup.ok ? { lotNo: scrapSetup.lotNo, docNo: scrapSetup.docNo } : scrapSetup);
  if (!scrapSetup.ok) throw new Error('фикстура списания: ' + scrapSetup.reason);

  const docsMenu = await openSection(ws, 'Склад', 'Документы');
  note(Boolean(docsMenu && docsMenu.ok), 'меню: Склад → Документы', docsMenu);
  const docSearch = await evaluate(
    ws,
    `const want = ${JSON.stringify(scrapSetup.docNo)};
     for (let i = 0; i < 80; i++) {
       const inp = vis('input').find((x) => /Поиск по номеру/.test(x.placeholder || ''));
       if (inp) {
         setVal(inp, want);
         for (let j = 0; j < 40; j++) {
           const tr = vis('tr').find((r) => txt(r).includes(want));
           if (tr) {
             click(tr);
             for (let k = 0; k < 80; k++) {
               const lotSel = vis('[data-part-lot-id]', activePane())[0];
               if (lotSel) {
                 const th = [...activePane().querySelectorAll('th')].map((x) => txt(x));
                 const stateSel = vis('[data-part-lot-state]', activePane())[0];
                 return {
                   ok: true,
                   headers: th.includes('Партия (учёт)') && th.includes('Этап партии'),
                   lotOptions: [...lotSel.options].map((o) => txt(o)),
                   stageOptions: stateSel ? [...stateSel.options].map((o) => txt(o)) : [],
                 };
               }
               await wait(400);
             }
             return { ok: false, reason: 'карточка документа не открылась или в строке нет полей партии' };
           }
           await wait(300);
         }
         return { ok: false, reason: 'строка документа ' + want + ' не найдена' };
       }
       await wait(400);
     }
     return { ok: false, reason: 'список документов не открылся' };`,
    90000,
  );
  note(docSearch.ok, 'карточка недоговорного списания открыта в UI', docSearch.ok ? { headers: docSearch.headers } : docSearch);
  if (!docSearch.ok) throw new Error('карточка списания: ' + docSearch.reason);
  note(docSearch.headers, 'у строки списания есть колонки «Партия (учёт)» и «Этап партии»');

  const scrapUi = await evaluate(
    ws,
    `const lotId = ${JSON.stringify(scrapSetup.lotId)};
     const lotSel = vis('[data-part-lot-id]', activePane())[0];
     const stateSel = vis('[data-part-lot-state]', activePane())[0];
     if (!lotSel || !stateSel) return { ok: false, reason: 'поля партии/этапа не найдены' };
     if (![...lotSel.options].some((o) => o.value === lotId)) {
       return { ok: false, reason: 'в списке партий нет SMOKE-партии', options: [...lotSel.options].map((o) => txt(o)).slice(0, 8) };
     }
     setVal(lotSel, lotId);
     await wait(500);
     const stateSel2 = vis('[data-part-lot-state]', activePane())[0];
     if (!stateSel2) return { ok: false, reason: 'поле этапа пропало после выбора партии' };
     setVal(stateSel2, 'in_repair');
     await wait(500);
     const save = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Сохранить');
     if (!save) return { ok: false, reason: 'кнопки «Сохранить» нет' };
     click(save);
     await wait(2200);
     const lotAfterSave = vis('[data-part-lot-id]', activePane())[0];
     const stateAfterSave = vis('[data-part-lot-state]', activePane())[0];
     if (!lotAfterSave || !stateAfterSave) return { ok: false, reason: 'после сохранения полей партии нет' };
     if (lotAfterSave.value !== lotId || stateAfterSave.value !== 'in_repair') {
       return { ok: false, reason: 'выбранные партия/этап не сохранились', lotValue: lotAfterSave.value, stateValue: stateAfterSave.value };
     }
     const post = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Провести');
     if (!post) return { ok: false, reason: 'кнопки «Провести» нет' };
     click(post);
     await wait(2800);
     return { ok: true, lotValue: lotAfterSave.value, stateValue: stateAfterSave.value };`,
    90000,
  );
  note(scrapUi.ok, 'в строке выбраны партия и этап, документ сохранён и проведён', scrapUi);
  if (!scrapUi.ok) throw new Error('списание брака в UI: ' + scrapUi.reason);

  const scrapResult = await evaluate(
    ws,
    `const lotId = ${JSON.stringify(scrapSetup.lotId)};
     const docId = ${JSON.stringify(scrapSetup.docId)};
     const card = await call(() => window.matrica.partLots.get(lotId), 15000);
     if (!card || !card.ok) return { ok: false, reason: 'карточка партии не прочитана' };
     const doc = await call(() => window.matrica.warehouse.documentGet(docId), 15000);
     const line = (doc && doc.ok ? doc.document.lines : [])[0];
     let payload = null;
     try { payload = line && line.payloadJson ? JSON.parse(line.payloadJson) : null; } catch (e) {}
     return {
       ok: true,
       incoming: card.lot.balance.byState.incoming,
       inRepair: card.lot.balance.byState.in_repair,
       scrapped: card.lot.balance.scrapped,
       atPlant: card.lot.balance.atPlant,
       docRefs: card.movements.map((m) => String(m.documentRef || '')),
       status: doc && doc.ok ? doc.document.header.status : null,
       payloadLot: payload ? payload.partLotId : null,
       payloadState: payload ? payload.partLotFromState : null,
     };`,
    60000,
  );
  note(
    scrapResult.ok && scrapResult.incoming === 6 && scrapResult.inRepair === 1 && scrapResult.scrapped === 3 && scrapResult.atPlant === 7,
    'списание брака: было 4 в ремонте → 1 в ремонте и 3 списано, на заводе 7',
    scrapResult,
  );
  note(scrapResult.status === 'posted', 'документ списания проведён', { status: scrapResult.status });
  note(
    scrapResult.payloadLot === scrapSetup.lotId && scrapResult.payloadState === 'in_repair',
    'строка документа сохранила партию и этап',
    { lot: scrapResult.payloadLot, state: scrapResult.payloadState },
  );
  note(scrapResult.docRefs.includes(scrapSetup.docNo), 'журнал партии помнит номер акта списания', { docNo: scrapSetup.docNo });
  await shot(ws, '5-scrap-writeoff');

  // T13, часть 3: номерные экземпляры внутри партии. Приход по договору с
  // серийными номерами привязывает их к партии позиции; затем проверяем карточку
  // партии и ручную смену партии в карточке экземпляра.
  const serialSetup = await evaluate(
    ws,
    `const suffix = String(Date.now()).slice(-8);
     const serials = ['SMK-SN-' + suffix + '-1', 'SMK-SN-' + suffix + '-2'];
     const docNo = 'SMK-LOT-SERIAL-' + suffix;
     const doc = await call(() => window.matrica.warehouse.documentCreate({
       docType: 'stock_receipt',
       docNo,
       docDate: Date.now(),
       header: { warehouseId: 'repair_fund', contractId: ${JSON.stringify(stockLink.contractId)}, reason: null },
       lines: [{
         qty: 2,
         nomenclatureId: ${JSON.stringify(fixture.nomId)},
         warehouseId: 'repair_fund',
         price: 0,
         payloadJson: JSON.stringify({ serialNumbers: serials }),
       }],
     }), 30000);
     if (!doc || !doc.ok || !doc.id) return { ok: false, reason: 'документ с серийными номерами не создан: ' + (doc && doc.error ? doc.error : '') };
     const posted = await call(() => window.matrica.warehouse.documentPost(String(doc.id)), 30000);
     if (!posted || !posted.ok) return { ok: false, reason: 'документ с серийными номерами не проведён: ' + (posted && posted.error ? posted.error : '') };
     return { ok: true, serials, docId: String(doc.id), docNo };`,
    90000,
  );
  note(serialSetup.ok, 'приход по договору с серийными номерами проведён', serialSetup.ok ? { docNo: serialSetup.docNo, serials: serialSetup.serials } : serialSetup);
  if (!serialSetup.ok) throw new Error('серийный приход: ' + serialSetup.reason);

  const serialLinked = await evaluate(
    ws,
    `const lotId = ${JSON.stringify(stockLink.lotId)};
     const serials = ${JSON.stringify(serialSetup.serials)};
     let last = { ok: false, rows: [] };
     for (let i = 0; i < 18; i++) {
       try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
       const res = await call(() => window.matrica.partInstances.list({ lotId }), 15000);
       const rows = res && res.ok ? res.rows : [];
       last = { ok: Boolean(res && res.ok), rows: rows.map((r) => ({ serial: r.serialNumber, lotId: r.lotId })) };
       if (serials.every((sn) => rows.some((r) => r.serialNumber === sn && r.lotId === lotId))) {
         return { ok: true, rows: last.rows };
       }
       await wait(5000);
     }
     return { ok: false, reason: 'экземпляры не приехали в реплику с lot_id', last };`,
    180000,
  );
  note(serialLinked.ok, 'автопривязка: экземпляры прихода по договору получили lot_id партии', serialLinked.ok ? { rows: serialLinked.rows } : serialLinked);
  if (!serialLinked.ok) throw new Error('автопривязка экземпляров: ' + serialLinked.reason);

  const lotMenuAgain = await openSection(ws, 'Производство', 'Партии деталей');
  note(Boolean(lotMenuAgain && lotMenuAgain.ok), 'меню: Производство → Партии деталей (к экземплярам партии)', lotMenuAgain);
  const lotInstancesUi = await evaluate(
    ws,
    `const lotNo = ${JSON.stringify(stockLink.lotNo)};
     const serials = ${JSON.stringify(serialSetup.serials)};
     const pane = activePane();
     const inp = [...pane.querySelectorAll('input')].find((x) => /Поиск: номер партии/.test(x.placeholder || ''));
     if (!inp) return { ok: false, reason: 'поле поиска партий не найдено' };
     setVal(inp, lotNo);
     await wait(900);
     const row = [...pane.querySelectorAll('[data-part-lot-row]')].find((r) => txt(r).includes(lotNo));
     if (!row) return { ok: false, reason: 'строка партии ' + lotNo + ' не найдена' };
     click(row);
     for (let i = 0; i < 60; i++) {
       const card = document.querySelector('[data-part-lot-card]');
       if (card) {
         const inst = [...card.querySelectorAll('[data-part-lot-instance]')].map((el) => txt(el));
         if (serials.every((sn) => inst.some((text) => text.includes(sn)))) {
           return { ok: true, instances: inst };
         }
       }
       await wait(500);
     }
     return { ok: false, reason: 'в карточке партии нет обоих серийных номеров' };`,
    90000,
  );
  note(lotInstancesUi.ok, 'карточка партии показывает привязанные экземпляры', lotInstancesUi.ok ? { count: lotInstancesUi.instances.length } : lotInstancesUi);
  if (!lotInstancesUi.ok) throw new Error('экземпляры в карточке партии: ' + lotInstancesUi.reason);

  const instancesMenu = await openSection(ws, 'Склад', 'Экземпляры деталей');
  note(Boolean(instancesMenu && instancesMenu.ok), 'меню: Склад → Экземпляры деталей', instancesMenu);
  const manualLink = await evaluate(
    ws,
    `const serial = ${JSON.stringify(serialSetup.serials[0])};
     const currentLot = ${JSON.stringify(stockLink.lotId)};
     const nextLot = ${JSON.stringify(scrapSetup.lotId)};
     const pane = activePane();
     const inp = [...pane.querySelectorAll('input')].find((x) => /Серийный номер/.test(x.placeholder || ''));
     if (!inp) return { ok: false, reason: 'поле поиска экземпляров не найдено' };
     setVal(inp, serial);
     await wait(700);
     const row = [...pane.querySelectorAll('[data-part-instance-row]')].find((r) => r.getAttribute('data-part-instance-serial') === serial);
     if (!row) return { ok: false, reason: 'строка экземпляра ' + serial + ' не найдена' };
     click(row);
     for (let i = 0; i < 50; i++) {
       const sel = document.querySelector('[data-part-instance-lot]');
       if (sel) {
         if (sel.value !== currentLot) return { ok: false, reason: 'автопривязка в карточке не видна', value: sel.value, currentLot };
         const opt = [...sel.options].find((o) => o.value === nextLot);
         if (!opt) return { ok: false, reason: 'в списке партий экземпляра нет второй партии', options: [...sel.options].map((o) => txt(o)).slice(0, 8) };
         setVal(sel, nextLot);
         await wait(1200);
         const sel2 = document.querySelector('[data-part-instance-lot]');
         const saved = [...document.querySelectorAll('span')].some((s) => txt(s).includes('Сохранено'));
         return { ok: Boolean(sel2 && sel2.value === nextLot && saved), value: sel2 ? sel2.value : null, saved };
       }
       await wait(400);
     }
     return { ok: false, reason: 'карточка экземпляра не открылась' };`,
    90000,
  );
  note(manualLink.ok, 'в карточке экземпляра видна автопривязка и работает ручная смена партии', manualLink);
  if (!manualLink.ok) throw new Error('ручная привязка экземпляра: ' + manualLink.reason);
  await shot(ws, '6-instance-lot-link');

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
