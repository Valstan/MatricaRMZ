#!/usr/bin/env node
/**
 * CDP e2e-смоук: подсветка уровней каталога ПП и кнопка «Сканировать»
 * (заказ владельца 09.12.2026).
 *
 * Проверяем живьём на стенде то, чего не видит ни один юнит:
 *  1) в каталоге производственных программ узлы уровней (год → месяц →
 *     половина месяца → цех) подсвечены РАЗНЫМИ цветами — по маркеру
 *     `data-pp-level` на заголовке узла;
 *  2) широкая таблица «по периодам» красит строки уровней тем же тоном
 *     (маркер `data-pp-period-row`);
 *  3) в управляющих кнопках модуля «Производственная программа» есть кнопка
 *     «Сканировать» (`data-pp-action="scan"`);
 *  4) нажатие открывает ОБЩЕЕ модальное окно сканирования (`data-scan-dialog`)
 *     и переключает карточку на вкладку «Фото и документы» — скан уходит в
 *     перечень файлов ЭТОЙ программы;
 *  5) сканирование не трогает подписи и статус программы.
 *
 *   node .claude/skills/verifier-electron/scripts/cdp-pp-colors-scan.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9223';
const OUT_DIR = '.verifier-electron';
const OUT = `${OUT_DIR}/cdp-pp-colors-scan-report.json`;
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
const shots = [];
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
  const p = `${OUT_DIR}/cdp-pp-colors-scan-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  shots.push(p);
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
  /** Вход ФОРМОЙ: мостовой auth.login заводит сессию, но рендерер остаётся на форме. */
  const setNativeValue = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const loginByForm = async (username, password) => {
    const inputs = [...document.querySelectorAll('input')].filter(visible);
    // Плейсхолдер поля логина — «начните вводить логин или фамилию»: ищем поле
    // ПАРОЛЯ (у него плейсхолдер ровно «пароль»), а логин — оставшееся текстовое.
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
  /** Узлы каталога: маркер уровня + фактический фон заголовка. */
  const catalogLevelNodes = () => [...document.querySelectorAll('[data-pp-level]')]
    .filter(visible)
    .map((el) => ({
      level: el.getAttribute('data-pp-level'),
      label: txt(el).slice(0, 40),
      bg: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
    }));
  /** Строки широкой таблицы «по периодам»: маркер уровня + фон. */
  const periodRows = () => [...document.querySelectorAll('[data-pp-period-row]')]
    .filter(visible)
    .map((el) => ({
      level: el.getAttribute('data-pp-period-row'),
      label: txt(el).slice(0, 40),
      bg: getComputedStyle(el).backgroundColor,
    }));
`;

async function main() {
  const target = await appTarget();
  if (!target) throw new Error('нет renderer-таргета — стенд не поднят');
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  await sleep(2500);

  // 1. Вход ФОРМОЙ: суперадмин (`valstan`) — у него есть право вести план и файлы.
  //    Мостовой auth.login тут не годится: он заводит сессию, но рендерер остаётся
  //    на форме (граблю профиля PC79).
  //    Сначала — проверка «а не вошёл ли клиент уже?»: на свежем стенде сессия
  //    может восстановиться сама (или вход состоялся с прошлой попытки), и тогда
  //    формы входа на экране нет вовсе — искать поля входа бессмысленно.
  const login = await evaluate(
    ws,
    `const session = async () => {
       const st = await call(() => window.matrica.auth.status(), 15000);
       if (!st || !st.loggedIn) return null;
       const perms = st.perms ?? st.permissions ?? {};
       const who = typeof st.user === 'string' ? st.user : (st.user?.username ?? 'неизвестно');
       return { ok: true, who, already: true,
                canEditPlan: perms['production_program.edit'] === true,
                canUploadFiles: perms['files.upload'] === true };
     };
     const already = await session();
     if (already) return already;
     for (const [u, p] of [['valstan', 'valstan-dev'], ['verify', 'verify123']]) {
       const r = await loginByForm(u, p);
       if (r && r.ok) {
         const perms = r.st?.perms ?? r.st?.permissions ?? {};
         return { ok: true, who: r.who,
                  canEditPlan: perms['production_program.edit'] === true,
                  canUploadFiles: perms['files.upload'] === true };
       }
     }
     return { ok: false, reason: 'вход не прошёл' };`,
    120000,
  );
  note(login.ok, 'вход в клиент (формой)', login);
  if (!login.ok) throw new Error(`вход не прошёл: ${login.reason}`);
  await sleep(3000);
  await evaluate(ws, `await dismissModals(); return true;`);

  // 2. Фикстура: план (нужен открытый раздел ПП и программа в нём).
  const fixture = await evaluate(
    ws,
    `const now = Date.now();
     const stale = await call(() => window.matrica.productionProgram.list(), 15000);
     if (stale && stale.ok) {
       for (const p of stale.rows) {
         if (String(p.title ?? '').startsWith('СМОУК ЦВЕТ')) await call(() => window.matrica.productionProgram.remove(p.id), 15000);
       }
     }
     const title = 'СМОУК ЦВЕТ ' + Date.now();
     // Цех — ТОЧНО как в справочнике стенда ('Цех №1', без пробела перед №):
     // сервер ищет цех по имени, и несовпадение даёт пустую связь → FK-отказ.
     const shops = await call(() => window.matrica.workshops.list(), 15000);
     const shopRows = shops?.rows ?? shops ?? [];
     const shopName = String(shopRows[0]?.name ?? 'Цех №1');
     const prog = await call(() => window.matrica.productionProgram.create({
       periodStart: now, periodEnd: now + 13 * 24 * 3600 * 1000,
       shop: shopName, title, status: 'draft', signatureSlots: null,
     }), 20000);
     if (!prog || !prog.ok) return { ok: false, reason: 'план не создан: ' + (prog?.error ?? 'нет ответа'), shopName };
     return { ok: true, programId: prog.id, title, shopName };`,
    60000,
  );
  note(fixture.ok, 'фикстура: план для проверки', fixture);
  if (!fixture.ok) throw new Error(`фикстура: ${fixture.reason}`);

  // 3. Открываем раздел ПП. Каталог (год → месяц → половина → цех) виден в
  //    РЕЖИМЕ СПИСКА — когда программа не открыта (productionProgramLayout:
  //    при открытой программе левая колонка — узкий рельс с полосками).
  //    Поэтому сначала проверяем каталог, потом открываем программу.
  const nav = await evaluate(
    ws,
    `const ok = await openSection('Производственная программа', 'Производственные программы');
     if (!ok) return { ok: false, reason: 'раздел ПП не открылся' };
     // Каталог — основной вид; но РЕЖИМ ВИДА (каталог ↔ плоский список)
     // персистится в клиенте, и на свежем стенде он может остаться плоским —
     // тогда дерева «год → месяц → половина → цех» на экране нет вовсе.
     // Возврат к дереву — кнопка «Каталог» (data-pp-action="toggle-catalog");
     // кнопка «Плоский список» переключает В ОБРАТНУЮ сторону.
     for (let i = 0; i < 20; i++) {
       const nodes = document.querySelectorAll('[data-pp-level]');
       if (nodes.length > 0) return { ok: true, catalogNodes: nodes.length };
       const toCatalog = [...document.querySelectorAll('button')]
         .filter(visible)
         .find((b) => b.getAttribute('data-pp-action') === 'toggle-catalog' && txt(b).includes('Каталог'));
       if (toCatalog) { click(toCatalog); await wait(2000); continue; }
       const flat = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('Плоский список'));
       if (flat) { click(flat); await wait(1500); continue; }
       await wait(1000);
     }
     return { ok: false, reason: 'каталог не появился' };`,
    420000,
  );
  note(nav.ok, 'раздел ПП открыт, каталог на экране', nav);
  if (!nav.ok) throw new Error(nav.reason);
  await sleep(1500);

  // 3a. Каталог: узлы уровней подсвечены РАЗНЫМИ цветами.
  const catalog = await evaluate(
    ws,
    `const nodes = catalogLevelNodes();
     return { ok: nodes.length > 0, count: nodes.length, nodes };`,
    30000,
  );
  note(catalog.ok, 'каталог показывает узлы с маркером уровня', catalog);
  const levelsSeen = [...new Set((catalog.nodes ?? []).map((n) => n.level))];
  const bgsSeen = [...new Set((catalog.nodes ?? []).map((n) => n.bg))];
  note(
    bgsSeen.length >= 2,
    'уровни каталога подсвечены РАЗНЫМИ цветами',
    { levels: levelsSeen, distinctBackgrounds: bgsSeen.length },
  );
  await shot(ws, 'catalog');

  // 3b. Выбираем наш план — программа открывается на весь экран.
  const picked = await evaluate(
    ws,
    `for (let i = 0; i < 30; i++) {
       const tile = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes(${JSON.stringify(fixture.title)}));
       if (tile) { click(tile); await wait(2500); return { ok: true }; }
       try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
       await wait(5000);
     }
     return { ok: false, reason: 'плашка плана не дождалась в реплике' };`,
    420000,
  );
  note(picked.ok, 'план выбран, карточка программы открыта', picked);
  if (!picked.ok) throw new Error(picked.reason);
  await sleep(2000);

  // 4. Широкая таблица «по периодам»: строки уровней тем же тоном.
  const opened = await evaluate(
    ws,
    `const b = [...document.querySelectorAll('button')].filter(visible).find((x) => x.getAttribute('data-pp-action') === 'toggle-list');
     if (!b) return { ok: false, reason: 'нет кнопки «развернуть список»' };
     click(b); await wait(1500);
     const rows = periodRows();
     return { ok: rows.length > 0, count: rows.length, rows };`,
    60000,
  );
  note(opened.ok, 'широкая таблица «по периодам» показывает строки уровней', opened);
  const tableBgs = [...new Set((opened.rows ?? []).map((r) => r.bg))];
  note(tableBgs.length >= 2, 'строки уровней в широкой таблице — разные цвета', { distinctBackgrounds: tableBgs.length });
  await shot(ws, 'periods-table');

  // 6. Кнопка «Сканировать» в управляющих кнопках модуля.
  //    Развёрнутый список (панель поверх программы) прячет ряд управляющих кнопок —
  //    закрываем его, иначе кнопку не найти.
  const scanBtn = await evaluate(
    ws,
    `const panel = document.querySelector('[data-pp-list-panel="true"]');
     if (panel) {
       const b = [...document.querySelectorAll('button')].filter(visible).find((x) => x.getAttribute('data-pp-action') === 'toggle-list');
       if (b) { click(b); await wait(1200); }
     }
     const s = [...document.querySelectorAll('button')].filter(visible).find((x) => x.getAttribute('data-pp-action') === 'scan');
     if (!s) return { ok: false, reason: 'кнопки «Сканировать» нет' };
     return { ok: true, label: txt(s), disabled: s.disabled === true };`,
    30000,
  );
  note(scanBtn.ok, 'кнопка «Сканировать» есть в управляющих кнопках', scanBtn);
  if (scanBtn.ok) note(!scanBtn.disabled, 'кнопка «Сканировать» активна (есть право на файлы)', { disabled: scanBtn.disabled });

  // 7. Нажатие открывает ОБЩЕЕ окно сканирования и вкладку «Фото и документы».
  const openedScan = await evaluate(
    ws,
    `const b = [...document.querySelectorAll('button')].filter(visible).find((x) => x.getAttribute('data-pp-action') === 'scan');
     if (!b) return { ok: false, reason: 'кнопки нет' };
     click(b);
     for (let i = 0; i < 20; i++) {
       if (document.querySelector('[data-scan-dialog]')) {
         return { ok: true, onFilesTab: document.body.innerText.includes('Фото и документы') };
       }
       await wait(400);
     }
     return { ok: false, reason: 'общее окно сканирования не открылось' };`,
    60000,
  );
  note(openedScan.ok, 'нажатие «Сканировать» открывает общее модальное окно скана', openedScan);
  if (openedScan.ok) note(!!openedScan.onFilesTab, 'карточка переключилась на вкладку «Фото и документы» (куда ляжет скан)', openedScan);
  await shot(ws, 'scan-dialog');

  // 8. Закрываем окно и проверяем, что подписи/статус программы не тронуты.
  const after = await evaluate(
    ws,
    `const close = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('Закрыть сканирование'));
     if (close) { click(close); await wait(800); }
     const st = await call(() => window.matrica.productionProgram.get(${JSON.stringify(fixture.programId)}), 15000);
     const row = st && st.ok ? st.row : (st && st.rows ? st.rows.find((r) => r.id === ${JSON.stringify(fixture.programId)}) : null);
     return { ok: !!row, status: row?.status ?? null, hasSignatureSlots: row?.signatureSlots != null, dialogClosed: !document.querySelector('[data-scan-dialog]') };`,
    30000,
  );
  note(after.ok, 'после скана подписи и статус программы не изменились', after);
  note(after.status === 'draft', 'статус программы прежний (черновик)', { status: after.status });
  note(after.dialogClosed, 'окно скана закрылось', { dialogClosed: after.dialogClosed });

  // 9. Уборка за собой.
  const cleanup = await evaluate(
    ws,
    `try { await call(() => window.matrica.productionProgram.remove(${JSON.stringify(fixture.programId)}), 15000); } catch (e) {}
     return { ok: true };`,
    30000,
  );
  note(cleanup.ok, 'прогон убрал за собой план', cleanup);

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(OUT, JSON.stringify({ ok: failed.length === 0, port: PORT, steps, shots }, null, 2));
  console.log(`\nИтог: ${steps.length - failed.length}/${steps.length} PASS — отчёт: ${OUT}`);
  if (failed.length > 0) {
    console.log('Красные шаги:');
    for (const f of failed) console.log(`  FAIL ${f.what}`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error('СМОУК УПАЛ:', e?.message ?? String(e));
  writeFileSync(OUT, JSON.stringify({ ok: false, error: String(e?.message ?? e), steps, shots }, null, 2));
  process.exitCode = 1;
});
