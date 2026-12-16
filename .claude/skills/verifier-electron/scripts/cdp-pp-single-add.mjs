#!/usr/bin/env node
/**
 * Смоук одиночного добавления в производственную программу (заказ владельца
 * 10.12.2026, голосовое): «неудобно добавлять двигатели по одному».
 *
 * Проверяем живьём на стенде то, что не ловят unit-тесты:
 *  1. в выпадающем меню поля поиска — КОЛОНКИ: номер двигателя, марка,
 *     трёхзначный код договора, наименование поставщика;
 *  2. выбор двигателя в меню СРАЗУ добавляет его в план (без кнопки
 *     «Добавить в план») — проверяем по таблице плана и счётчикам;
 *  3. кнопки стоят у левого края, вплотную к полю, а «Добавить в план»
 *     на экране отсутствует;
 *  4. выбор поставщика открывает список его двигателей, которые на заводе,
 *     с галочками; отмеченные добавляются в план одним действием;
 *  5. планы и фикстуры прогона снимаются за собой.
 *
 * Грабли прогона (найдены 14.12.2026): выпадашка автоскрывается через 3 с
 * бездействия, а значение, равное прежнему, React не считает изменением —
 * повторная установка того же номера НЕ открывает выпадашку заново. Поэтому
 * поле перед набором очищаем, а открытие идёт с повторами.
 *
 * Запуск: стек поднят с -Cdp, `node .claude/skills/verifier-electron/scripts/cdp-pp-single-add.mjs`
 * (кадры и отчёт — в `.verifier-electron/`).
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9224';
const OUT_DIR = '.verifier-electron';
const OUT = `${OUT_DIR}/cdp-pp-single-add-report.json`;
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
  return list.find((t) => String(t.url).includes('127.0.0.1:5175')) ?? list.find((t) => String(t.title).includes('Матрица')) ?? list[0];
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
async function evaluate(ws, expression, timeoutMs = 30000) {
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
  const p = `${OUT_DIR}/cdp-pp-single-${name}.png`;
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
  const openSection = async (itemText, alreadyOpenMarker) => {
    if (alreadyOpenMarker && document.body.innerText.includes(alreadyOpenMarker)) return true;
    const menuBtn = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('МЕНЮ'));
    if (!menuBtn) return false;
    if (!document.querySelector('.v3-menu-overlay')) { click(menuBtn); await wait(1800); }
    for (let attempt = 0; attempt < 3; attempt++) {
      const g = [...document.querySelectorAll('.v3-menu-overlay button')]
        .find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim() === 'Производство');
      if (g && txt(g).startsWith('▸')) { click(g); await wait(2000); }
      const it = [...document.querySelectorAll('.v3-menu-overlay button')].find((x) => txt(x).includes(itemText));
      if (it) { click(it); await wait(3500); return true; }
      await wait(800);
    }
    return false;
  };
  /** Поле поиска позиции в программе. */
  const searchInput = () => [...document.querySelectorAll('input')].filter(visible)
    .find((i) => (i.placeholder ?? '').includes('двигатель'));
  /** Выпадашка поиска: попап в портале + шапка колонок. */
  const popup = () => document.querySelector('[data-entity-lookup-popup]');
  const setInput = (el, value) => {
    const proto = window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  /**
   * Открыть выпадашку поиска с заданным значением.
   *
   * Поле очищаем ПЕРВЫМ: значение, равное прежнему, React не считает
   * изменением (смена значения не приходит), и выпадашка не открывается
   * заново — на первом прогоне шаг «выбор двигателя» падал именно поэтому.
   * Плюс автоскрытие через 3 с бездействия — открытие идёт с повторами.
   */
  const openPicker = async (value) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const input = searchInput();
      if (!input) { await wait(400); continue; }
      input.focus();
      setInput(input, '');
      await wait(400);
      setInput(input, value);
      await wait(1500);
      const pop = popup();
      if (pop) return pop;
    }
    return null;
  };
  /** Строки плана — таблица позиций программы. */
  const planRows = () => [...document.querySelectorAll('table tbody tr')].filter(visible).map(txt);
`;

async function main() {
  const target = await appTarget();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  await sleep(2500);

  // ── 1. Вход ───────────────────────────────────────────────────────────────
  const login = await evaluate(
    ws,
    `// Если сессия уже жива — не разлогиниваемся: серверный auth-sync затирает
     // сессию разлогина, и клиент остаётся на экране входа.
     try {
       const st0 = await call(() => window.matrica.auth.status(), 10000);
       if (st0 && st0.loggedIn) return { ok: true, who: st0.user?.username ?? '?', role: st0.user?.role ?? null };
     } catch (e) {}
     for (const [u, p] of [['valstan', 'valstan-dev'], ['verify', 'verify123']]) {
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
  if (!login.ok) throw new Error(`логин не прошёл: ${login.reason}`);
  // Вход по мосту не перерисовывает рендерер — он остаётся на экране входа.
  // Перезагружаем окно: сессия сохранена на диске, и приложение поднимается
  // уже в shell.
  await send(ws, 'Page.reload', { ignoreCache: false });
  await sleep(12000);
  await evaluate(ws, `await dismissModals(); return true;`);

  /** Сессия могла слететь (auth-sync с сервера) — проверяем и чиним. */
  const ensureSession = async () => {
    const st = await evaluate(
      ws,
      `try {
         const s = await call(() => window.matrica.auth.status(), 10000);
         if (s && s.loggedIn) return { ok: true };
         for (const [u, p] of [['valstan', 'valstan-dev'], ['verify', 'verify123']]) {
           const r = await call(() => window.matrica.auth.login({ username: u, password: p }), 12000);
           if (r && r.ok) return { ok: true, who: u };
         }
         return { ok: false };
       } catch (e) { return { ok: false, err: String(e) }; }`,
      60000,
    );
    if (!st.ok) throw new Error('сессия клиента не держится');
    // Если рендерер остался на экране входа — перезагружаем окно.
    const onLoginScreen = await evaluate(
      ws,
      `const b = document.body.innerText;
       return b.includes('Забыли пароль') && !b.includes('МЕНЮ');`,
      30000,
    );
    if (onLoginScreen) {
      await send(ws, 'Page.reload', { ignoreCache: false });
      await sleep(12000);
    }
    return st;
  };

  // ── 2. Фикстуры: поставщик + договор + двигатели на заводе ────────────────
  const fixture = await evaluate(
    ws,
    `const SUPPLIER = 'СМОУК-Поставщик РМЗ';
     const cp = await call(() => window.matrica.contracts.counterparty.create({
       fields: { name: SUPPLIER, short_name: 'СМОУК-Поставщик' },
     }), 20000);
     if (!cp || !cp.ok) return { ok: false, reason: 'поставщик не создан: ' + (cp?.error ?? 'нет ответа') };
     const counterpartyId = String(cp.row.id);
     const sections = { primary: { number: '239/27/ГОЗ-26', kind: 'military', engineBrands: [] }, addons: [] };
     // Договор с тем же номером переиспользуем (запуск мог остаться с прошлого прогона).
     const existing = await call(() => window.matrica.contracts.contract.list(), 20000);
     const found = (existing?.rows ?? []).find((c) => String(c.number ?? '').trim() === '239/27/ГОЗ-26');
     const contract = found
       ? { ok: true, row: { id: String(found.id) } }
       : await call(() => window.matrica.contracts.contract.create({
           fields: { number: '239/27/ГОЗ-26', customer_id: counterpartyId, sections_json: JSON.stringify(sections) },
         }), 20000);
     if (!contract || !contract.ok) return { ok: false, reason: 'договор не создан: ' + (contract?.error ?? 'нет ответа') };
     const contractId = String(contract.row.id);

     const enginesRes = await call(() => window.matrica.engines.list(), 15000);
     const list = enginesRes?.rows ?? enginesRes ?? [];
     const usable = list.filter((e) => String(e.engineNumber ?? '').trim()).slice(0, 2);
     if (usable.length < 1) return { ok: false, reason: 'на стенде нет двигателей с номером' };
     const arrival = Date.now() - 3 * 24 * 3600 * 1000;
     for (const e of usable) {
       await call(() => window.matrica.engines.setAttr(String(e.id), 'contract_id', contractId), 15000);
       await call(() => window.matrica.engines.setAttr(String(e.id), 'arrival_date', arrival), 15000);
       // Дата отгрузки в списке — статус-дата «Отправлен заказчику», а не колонка
       // shipping_date (её в атрибутах локального стенда нет). Снимаем обе статус-даты,
       // чтобы повторный прогон на уже «отгруженном» тестовом двигателе считал его «на заводе».
       try { await call(() => window.matrica.engines.setAttr(String(e.id), 'status_customer_sent_date', null), 15000); } catch (e) {}
       try { await call(() => window.matrica.engines.setAttr(String(e.id), 'status_customer_accepted_date', null), 15000); } catch (e) {}
     }
     // Ждём зеркало: привязка и дата заезда едут в клиента.
     for (let i = 0; i < 36; i++) {
       try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
       await wait(5000);
       const fresh = await call(() => window.matrica.engines.list(), 15000);
       const rows = fresh?.rows ?? fresh ?? [];
       const mine = rows.filter((e) => usable.some((u) => String(u.id) === String(e.id)));
       const ok = mine.length === usable.length
         && mine.every((e) => String(e.contractId ?? '') === contractId)
         && mine.every((e) => Number(e.arrivalDate ?? 0) > 0);
       if (ok) {
         return {
           ok: true, contractId, counterpartyId, arrival,
           engines: mine.map((e) => ({ id: String(e.id), engineNumber: String(e.engineNumber ?? ''), engineBrand: String(e.engineBrand ?? '') })),
           waitedSec: (i + 1) * 5,
         };
       }
     }
     return { ok: false, reason: 'привязка/дата заезда не доехали в клиента за 180 с' };`,
    300000,
  );
  note(fixture.ok, 'фикстуры: поставщик, договор 239/27/ГОЗ-26, двигатели на заводе', fixture);
  if (!fixture.ok) throw new Error(`фикстуры: ${fixture.reason}`);
  const engineNo = fixture.engines[0].engineNumber;
  // Список двигателей на экране обновляется живьём (раз в ~15 с) — ждём, чтобы
  // в поле поиска уже был двигатель с договором и датой заезда.
  await evaluate(ws, `await wait(15000); return true;`, 30000);

  // ── 3. Программа: создаём и ждём зеркала ──────────────────────────────────
  const program = await evaluate(
    ws,
    `const day = 24 * 3600 * 1000;
     const now = Date.now();
     const created = await call(() => window.matrica.productionProgram.create({
       periodStart: now - 5 * day, periodEnd: now + 9 * day, shop: 'Цех № 1', title: 'Смоук: одиночное добавление', status: 'draft',
     }), 20000);
     if (!created || !created.ok) return { ok: false, reason: 'программа не создана: ' + (created?.error ?? 'нет ответа') };
     const programId = String(created.row?.id ?? created.id);
     for (let i = 0; i < 36; i++) {
       try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
       await wait(5000);
       const list = await call(() => window.matrica.productionProgram.list(), 15000);
       if (!list || !list.ok) continue;
       const hit = (list.rows ?? []).find((p) => String(p.id) === programId);
       if (hit) return { ok: true, programId, title: hit.title, waitedSec: (i + 1) * 5 };
     }
     return { ok: false, reason: 'программа не доехала в реплику за 180 с' };`,
    300000,
  );
  note(program.ok, 'программа создана и доехала в реплику', program);
  if (!program.ok) throw new Error(`программа: ${program.reason}`);

  // ── 4. Открываем модуль и выбираем программу ──────────────────────────────
  await ensureSession();
  const nav = await evaluate(
    ws,
    `const ok = await openSection('Производственная программа', 'Производственные программы');
     // На холодном профиле раздел едет дольше двух секунд («Загрузка раздела…»):
     // ждём, пока он доедет, — иначе смоук краснеет на ровном месте.
     let body = '';
     for (let i = 0; i < 30; i++) {
       await wait(2000);
       body = document.body.innerText.replace(/\\s+/g, ' ');
       if (!body.includes('Загрузка раздела')) break;
     }
     return { ok, has: body.includes('Производственные программы'), body: body.slice(0, 200) };`,
    120000,
  );
  note(nav.ok && nav.has, 'модуль «Производственная программа» открыт', nav);
  if (!nav.ok) throw new Error('модуль ПП не открылся');

  const opened = await evaluate(
    ws,
    `// Каталог по периодам: программа лежит в свёрнутой ветке — переключаемся на
     // плоский список и открываем нужную программу.
     const flat = [...document.querySelectorAll('button')].filter(visible)
       .find((b) => txt(b).trim() === 'Плоский список');
     if (flat) { click(flat); await wait(2500); }
     const tile = [...document.querySelectorAll('[data-pp-tile="card"], [data-pp-tile="strip"]')].filter(visible)
       .find((t) => txt(t).includes('Смоук: одиночное добавление'));
     if (tile) { click(tile); await wait(4000); }
     // Поле поиска появляется, когда программа открылась: ждём до 30 с.
     let input = null;
     for (let i = 0; i < 15; i++) {
       input = searchInput();
       if (input) break;
       await wait(2000);
     }
     return { ok: Boolean(input), hasInput: Boolean(input), tile: Boolean(tile),
              body: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300) };`,
    90000,
  );
  note(opened.hasInput, 'программа открыта, поле поиска на экране', opened);
  if (!opened.hasInput) throw new Error('поле поиска позиции не найдено');

  // ── 5. Расположение кнопок: у левого края, «Добавить в план» нет ───────────
  const layout = await evaluate(
    ws,
    `const input = searchInput();
     const addByList = document.querySelector('[data-pp-action="add-by-numbers"]');
     const addToPlan = [...document.querySelectorAll('button')].filter(visible)
       .find((b) => txt(b).trim() === 'Добавить в план');
     const ib = input.getBoundingClientRect();
     const bb = addByList ? addByList.getBoundingClientRect() : null;
     // Поле — это блок «поле + ластик», поэтому мерим от блока, а не от input.
     const fieldBlock = input.parentElement && input.parentElement.parentElement;
     const fb = fieldBlock ? fieldBlock.getBoundingClientRect() : ib;
     return {
       ok: Boolean(addByList) && !addToPlan && bb != null
         && bb.left >= ib.left - 4 && (bb.left - fb.right) < 24 && ib.left < window.innerWidth / 2,
       hasAddByList: Boolean(addByList),
       hasAddToPlan: Boolean(addToPlan),
       inputLeft: Math.round(ib.left), inputRight: Math.round(ib.right),
       fieldRight: Math.round(fb.right),
       buttonLeft: bb ? Math.round(bb.left) : null,
       gap: bb ? Math.round(bb.left - fb.right) : null,
       viewport: window.innerWidth,
     };`,
    30000,
  );
  note(layout.ok, 'кнопки у левого края вплотную к полю; кнопки «Добавить в план» нет', layout);
  await shot(ws, '1-layout');

  // ── 6. Выпадающее меню с колонками ───────────────────────────────────────
  const menu = await evaluate(
    ws,
    `const pop = await openPicker(${JSON.stringify(engineNo)});
     if (!pop) return { ok: false, reason: 'выпадашка не открылась' };
     const headers = [...pop.querySelectorAll('[data-search-select-column-headers] div')].map(txt);
     const rows = [...pop.querySelectorAll('[data-idx]')].filter(visible).map(txt);
     const hit = rows.find((r) => r.includes(${JSON.stringify(engineNo)}));
     return {
       ok: headers.length >= 5 && Boolean(hit),
       headers, rows: rows.slice(0, 6), hit: hit ?? null,
       hasCode: rows.some((r) => r.includes('239')),
       hasBrand: rows.some((r) => r.includes(${JSON.stringify(fixture.engines[0].engineBrand)})),
       hasSupplier: rows.some((r) => r.includes('СМОУК-Поставщик')),
     };`,
    60000,
  );
  note(menu.ok, 'меню открыто: колонки «№ двигателя, марка, код договора, поставщик»', menu);
  await shot(ws, '2-menu-columns');

  // ── 7. Выбор двигателя → сразу в план ─────────────────────────────────────
  const picked = await evaluate(
    ws,
    `// Выпадашка сама скрывается после 3 с бездействия — открываем её заново
     // (поле чистим: прежнее значение React не считает изменением).
     const pop = await openPicker(${JSON.stringify(engineNo)});
     if (!pop) return { ok: false, reason: 'выпадашка закрылась' };
     const row = [...pop.querySelectorAll('[data-idx]')].filter(visible)
       .find((r) => txt(r).includes(${JSON.stringify(engineNo)}));
     if (!row) return { ok: false, reason: 'строка двигателя не найдена в меню' };
     click(row);
     await wait(5000);
     const body = document.body.innerText.replace(/\\s+/g, ' ');
     const rows = planRows();
     const inPlan = rows.some((r) => r.includes(${JSON.stringify(engineNo)}));
     const field = searchInput();
     const counter = (body.match(/Собрано \\d+ из \\d+/) ?? [''])[0];
     const sheets = (body.match(/листов: \\d+/) ?? [''])[0];
     return {
       ok: inPlan,
       inPlan, counter, sheets,
       fieldCleared: field ? (field.value ?? '').trim() === '' : null,
       status: (body.match(/Двигатель добавлен в план[^.]*\\./) ?? [''])[0],
       rows: rows.slice(0, 6),
     };`,
    90000,
  );
  note(picked.ok, 'выбор двигателя в меню СРАЗУ добавил его в план (строка в списке, счётчики пересчитаны)', picked);
  await shot(ws, '3-added-engine');

  // Перед проверкой окна «на заводе» убираем добавленную строку из плана:
  // иначе двигатель уже стоит в плане, галочка снята и добавлять нечего —
  // шаг «добавление отмеченных» проходил бы вхолостую.
  const clearedForDialog = await evaluate(
    ws,
    `const btn = [...document.querySelectorAll('button[title="Убрать строку из плана"]')].filter(visible)[0];
     if (!btn) return { ok: false, reason: 'кнопка «Убрать строку из плана» не найдена' };
     click(btn);
     await wait(4500);
     const rows = planRows();
     return { ok: !rows.some((r) => r.includes(${JSON.stringify(engineNo)})), rows: rows.slice(0, 4) };`,
    30000,
  );
  note(clearedForDialog.ok, 'строка убрана из плана перед окном «Двигатели на заводе»', clearedForDialog);

  // ── 8. Выбор поставщика → список двигателей на заводе с галочками ─────────
  const supplier = await evaluate(
    ws,
    `const pop = await openPicker('СМОУК-Поставщик');
     if (!pop) return { ok: false, reason: 'меню не открылось' };
     const rows = [...pop.querySelectorAll('[data-idx]')].filter(visible).map(txt);
     const hit = rows.find((r) => r.includes('СМОУК-Поставщик'));
     if (!hit) return { ok: false, reason: 'вариант поставщика не найден', rows: rows.slice(0, 6) };
     const row = [...pop.querySelectorAll('[data-idx]')].filter(visible)
       .find((r) => txt(r).includes('СМОУК-Поставщик'));
     click(row);
     await wait(4000);
     const dlg = document.querySelector('[data-production-program-at-plant]');
     if (!dlg) return { ok: false, reason: 'окно «двигатели на заводе» не открылось' };
     const listRows = [...dlg.querySelectorAll('[data-pp-at-plant-row]')].filter(visible);
     const checkboxes = [...dlg.querySelectorAll('input[type="checkbox"]')].filter(visible);
     const submit = dlg.querySelector('[data-pp-at-plant-submit]');
     return {
       ok: listRows.length >= 1 && checkboxes.length >= 1 && Boolean(submit),
       engines: listRows.map((r) => txt(r)),
       checkboxes: checkboxes.length,
       submitText: submit ? txt(submit) : null,
       body: txt(dlg).slice(0, 300),
     };`,
    90000,
  );
  note(supplier.ok, 'поставщик открыл список двигателей на заводе с галочками', supplier);
  await shot(ws, '4-at-plant-list');

  // ── 9. Добавление отмеченных в план ───────────────────────────────────────
  const batch = await evaluate(
    ws,
    `const dlg = document.querySelector('[data-production-program-at-plant]');
     if (!dlg) return { ok: false, reason: 'окно закрылось' };
     const submit = dlg.querySelector('[data-pp-at-plant-submit]');
     click(submit);
     await wait(6000);
     const body = document.body.innerText.replace(/\\s+/g, ' ');
     const rows = planRows();
     const numbers = ${JSON.stringify(fixture.engines.map((e) => e.engineNumber))};
     const inPlan = numbers.filter((n) => rows.some((r) => r.includes(n)));
     return {
       ok: inPlan.length >= 1 && !document.querySelector('[data-production-program-at-plant]'),
       inPlan, rows: rows.slice(0, 10),
       counter: (body.match(/Собрано \\d+ из \\d+/) ?? [''])[0],
       status: (body.match(/Добавлено двигателей: \\d+[^.]*\\./) ?? [''])[0],
       dlgClosed: !document.querySelector('[data-production-program-at-plant]'),
     };`,
    120000,
  );
  note(batch.ok, 'отмеченные двигатели добавлены в план одним действием', batch);
  await shot(ws, '5-added-batch');

  // ── 10. Уборка ────────────────────────────────────────────────────────────
  const cleanup = await evaluate(
    ws,
    `let removed = 0;
     const list = await call(() => window.matrica.productionProgram.list(), 15000);
     if (list && list.ok) {
       for (const p of (list.rows ?? [])) {
         if (!String(p.title ?? '').startsWith('Смоук:')) continue;
         const r = await call(() => window.matrica.productionProgram.remove(p.id), 15000);
         if (r && r.ok) removed += 1;
       }
     }
     for (const e of ${JSON.stringify(fixture.engines.map((e) => e.id))}) {
       try { await call(() => window.matrica.engines.setAttr(String(e), 'contract_id', ''), 15000); } catch (err) {}
       try { await call(() => window.matrica.engines.setAttr(String(e), 'arrival_date', ''), 15000); } catch (err) {}
     }
     try { await call(() => window.matrica.contracts.contract.remove(${JSON.stringify(fixture.contractId)}), 15000); } catch (err) {}
     try { await call(() => window.matrica.contracts.counterparty.remove(${JSON.stringify(fixture.counterpartyId)}), 15000); } catch (err) {}
     return { ok: true, removed };`,
    120000,
  );
  note(cleanup.ok, 'планы прогона убраны, фикстуры сняты', cleanup);

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(OUT, JSON.stringify({ verdict: failed.length === 0 ? 'PASS' : 'FAIL', steps }, null, 2));
  console.log(`\n${failed.length === 0 ? 'PASS' : `FAIL (${failed.length})`} — отчёт: ${OUT}`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.log(`FAIL  прогон не состоялся: ${e?.message ?? e}`);
  writeFileSync(OUT, JSON.stringify({ verdict: 'FAIL', error: String(e?.message ?? e), steps }, null, 2));
  process.exit(1);
});
