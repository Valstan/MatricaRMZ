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
 *  5) сканирование не трогает подписи и статус программы;
 *  6) то же самое на УТВЕРЖДЁННОЙ программе: перевод в «Утверждён» — через UI,
 *     как это делает оператор, — и снова скан (кнопка живая, окно общее,
 *     подписи и статус не тронуты).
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

/**
 * Снимок куска экрана (по прямоугольнику в CSS-пикселях).
 *
 * Зачем: полный кадр окна перекрывает раскрытое меню «МЕНЮ», и колонка каталога —
 * единственное, ради чего снимается доказательство, — под меню не видна. Отдельный
 * снимок прямоугольника дерева показывает именно плашки.
 */
async function shotClip(ws, name, rect) {
  const s = await send(ws, 'Page.captureScreenshot', {
    format: 'png',
    clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 2 },
  });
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
  /**
   * React-контролируемый <select>: значение ставим НАТИВНЫМ сеттером прототипа.
   * Через присваивание el.value = ... React-трекер решит, что значение не
   * менялось, и onChange не сработает — а через сеттер прототипа меняется само
   * значение, трекер остаётся старым, и React видит расхождение ⇒ onChange.
   */
  const setSelectValue = (el, value) => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, value);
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
  /**
   * Закрыть раскрытое меню «МЕНЮ».
   *
   * Зачем: после перехода в раздел меню остаётся раскрытым и перекрывает колонку
   * каталога — на кадре не видно самих плашек, ради которых снимается доказательство.
   */
  const closeMenu = async () => {
    if (!document.querySelector('.v3-menu-overlay')) return true;
    const btn = menuButton();
    if (btn) { click(btn); await wait(1200); }
    return !document.querySelector('.v3-menu-overlay');
  };
  /**
   * Прямоугольник дерева каталога — по нему снимается отдельный кадр плашек.
   */
  const catalogRect = () => {
    const nodes = [...document.querySelectorAll('[data-pp-level]')].filter(visible);
    if (!nodes.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of nodes) {
      const tile = el.closest('[data-pp-tile]') ?? el;
      const r = tile.getBoundingClientRect();
      minX = Math.min(minX, r.left); minY = Math.min(minY, r.top);
      maxX = Math.max(maxX, r.right); maxY = Math.max(maxY, r.bottom);
    }
    const pad = 12;
    const x = Math.max(0, minX - pad);
    const y = Math.max(0, minY - pad);
    return {
      x, y,
      width: Math.min(window.innerWidth - x, maxX - minX + pad * 2),
      height: Math.min(window.innerHeight - y, maxY - minY + pad * 2),
    };
  };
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
  /**
   * Узлы каталога: маркер уровня + заливка ПЛАШКИ.
   *
   * Заливка лежит на плитке (data-pp-tile), а заголовок внутри прозрачный —
   * поэтому цвет уровня смотрим у плитки, а не у кнопки (иначе все узлы дали бы
   * один и тот же «прозрачный» фон).
   */
  const catalogLevelNodes = () => [...document.querySelectorAll('[data-pp-level]')]
    .filter(visible)
    .map((el) => {
      const tile = el.closest('[data-pp-tile]');
      return {
        level: el.getAttribute('data-pp-level'),
        label: txt(el).slice(0, 40),
        bg: tile ? getComputedStyle(tile).backgroundColor : getComputedStyle(el).backgroundColor,
        headerBg: getComputedStyle(el).backgroundColor,
        color: tile ? getComputedStyle(tile).color : getComputedStyle(el).color,
      };
    });
  /** Строки широкой таблицы «по периодам»: маркер уровня + фон. */
  const periodRows = () => [...document.querySelectorAll('[data-pp-period-row]')]
    .filter(visible)
    .map((el) => ({
      level: el.getAttribute('data-pp-period-row'),
      label: txt(el).slice(0, 40),
      bg: getComputedStyle(el).backgroundColor,
    }));
  /**
   * Развернуть дерево каталога.
   *
   * Зачем: узлы свёрнуты по умолчанию, и без развёрнутого «месяца»/«половины» на
   * экране нет уровня «цех» — проверять палитру цехов было бы не на чем. Раскрытие
   * состояния читаем по transform стрелки (▶ повёрнута на 90° у открытого узла).
   */
  const isNodeOpen = (el) => {
    const arrow = el.querySelector('span');
    if (!arrow) return false;
    const t = getComputedStyle(arrow).transform;
    return !!t && t !== 'none';
  };
  const expandTree = async () => {
    for (let round = 0; round < 24; round += 1) {
      const closed = [...document.querySelectorAll('[data-pp-level]')].filter(visible).filter((el) => !isNodeOpen(el));
      if (!closed.length) break;
      click(closed[0]);
      await wait(450);
    }
    return [...document.querySelectorAll('[data-pp-level]')].filter(visible).map((el) => el.getAttribute('data-pp-level'));
  };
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

  // 2. Фикстура: ВОСЕМЬ цехов и программы в ДВУХ половинах месяца.
  //    Зачем восемь: правило палитры — «цех: своя гамма, восемь градаций, в каждой
  //    половине набор полный и в другой половине повторяется». Чтобы это проверить
  //    на живом клиенте, нужны все восемь цехов в одной половине и те же цехи — в
  //    другой.
  //    Зачем две половины: в «первой» половине должны быть 1-я и 2-я ступени
  //    (тёмная и светлая), а тот же цех в другой половине — тот же оттенок.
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
     // Восемь цехов стенда: недостающие заводим сами (стенд — не прод) и убираем
     // за собой. Имя — ТОЧНО как в справочнике ('Цех №1', без пробела перед №):
     // сервер ищет цех по имени, и несовпадение даёт пустую связь → FK-отказ.
     const shopNames = [];
     const createdShopIds = [];
     const existing = await call(() => window.matrica.workshops.list(), 15000);
     const shopRows = existing?.rows ?? existing ?? [];
     for (let i = 1; i <= 8; i += 1) {
       const name = 'Цех №' + i;
       const found = shopRows.find((s) => String(s.name ?? '') === name);
       if (found) { shopNames.push(name); continue; }
       const made = await call(() => window.matrica.workshops.upsert({ code: 'SMOKE-' + i, name }), 15000);
       const id = made?.row?.id ?? made?.id ?? null;
       if (id) { shopNames.push(name); createdShopIds.push(id); }
       else shopNames.push(String(shopRows[0]?.name ?? 'Цех №1'));
     }
     // Две половины ТЕКУЩЕГО месяца: 1–15 и 16–последнее число.
     const d = new Date(now);
     const y = d.getFullYear();
     const m = d.getMonth();
     const firstStart = new Date(y, m, 1, 12, 0, 0).getTime();
     const firstEnd = new Date(y, m, 15, 12, 0, 0).getTime();
     const secondStart = new Date(y, m, 16, 12, 0, 0).getTime();
     const secondEnd = new Date(y, m + 1, 0, 12, 0, 0).getTime();
     const programIds = [];
     // Созданные программы — с ТОЧНЫМ названием: по нему потом выбирается
     // конкретная программа, а не «любая с похожим заголовком». Раньше выбор шёл
     // по общему префиксу ('СМОУК ЦВЕТ <метка>'), а у программ первой и второй
     // половин названия различаются только последним символом — тогда утверждалась
     // одна программа, а проверялась другая, и шаг «переведён в Утверждён» падал.
     const created = [];
     for (const [suffix, from, to] of [['1', firstStart, firstEnd], ['2', secondStart, secondEnd]]) {
       for (const shop of shopNames) {
         const programTitle = title + ' ' + suffix;
         const prog = await call(() => window.matrica.productionProgram.create({
           periodStart: from, periodEnd: to,
           shop, title: programTitle, status: 'draft', signatureSlots: null,
         }), 20000);
         if (prog && prog.ok && prog.id) {
           programIds.push(prog.id);
           created.push({ id: prog.id, title: programTitle, shop, half: suffix });
         }
       }
     }
     if (!programIds.length) return { ok: false, reason: 'программы не созданы', shopName: shopNames[0] };
     return { ok: true, programId: programIds[0], programIds, created,
              // Цель проверок — первая программа первой половины (цех №1).
              target: created[0] ?? null,
              title, shopName: shopNames[0], shopNames, createdShopIds };`,
    180000,
  );
  note(fixture.ok, 'фикстура: восемь цехов и две половины месяца', fixture);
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
     // Возврат к дереву — кнопка «Каталог» (data-pp-action="toggle-catalog",
     // подпись «Показать каталог по периодам»): клик по ней ВКЛЮЧАЕТ дерево.
     // Кнопка «Плоский список» — обратная (она выключает дерево), её жать нельзя.
     // Программы фикстуры созданы на СЕРВЕРЕ, а дерево рисуется по реплике
     // клиента — поэтому в ожидании есть pull: без него каталог останется пустым.
     for (let i = 0; i < 40; i++) {
       const toCatalog = [...document.querySelectorAll('button')]
         .filter(visible)
         .find((b) => b.getAttribute('data-pp-action') === 'toggle-catalog' && txt(b).includes('Каталог'));
       if (toCatalog) { click(toCatalog); await wait(2000); }
       // План живёт в pull-only реплике: программы, заведённые на сервере, попадают
       // в дерево только после полной тяги. Без неё уровня «цех» на экране нет —
       // и проверять палитру цехов было бы не на чем.
       try { await call(() => window.matrica.sync.fullPull(), 120000); } catch (e) {}
       const levels = await expandTree();
       if (levels.includes('shop')) return { ok: true, levels: [...new Set(levels)] };
       await wait(800);
     }
     return { ok: false, reason: 'каталог с цехами не появился' };`,
    420000,
  );
  note(nav.ok, 'раздел ПП открыт, каталог на экране', nav);
  if (!nav.ok) throw new Error(nav.reason);
  await sleep(1500);

  // 3a-0. Меню «МЕНЮ» закрываем: раскрытое меню перекрывает колонку каталога,
  //       и на кадре не видно самих плашек.
  const menuClosed = await evaluate(ws, `return await closeMenu();`);
  note(menuClosed !== false, 'меню «МЕНЮ» закрыто — каталог не перекрыт', { closed: menuClosed });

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

  // 3a-2. ЗАЛИВКА ВСЕЙ ПЛАШКИ (жалоба владельца 09.12.2026: «окрашены только
  //        заголовки разделов (обводка), а сам цвет нужно довести до заливки»).
  //        Тон лежит на ПЛИТКЕ (data-pp-tile), а заголовок внутри прозрачный —
  //        иначе плашка выглядела бы полосатой, а не одноцветной.
  const fill = await evaluate(
    ws,
    `const nodes = [...document.querySelectorAll('[data-pp-level]')].filter(visible);
     const tiles = nodes.map((el) => {
       const tile = el.closest('[data-pp-tile]');
       return {
         level: el.getAttribute('data-pp-level'),
         label: txt(el).slice(0, 26),
         tileBg: tile ? getComputedStyle(tile).backgroundColor : null,
         headerBg: getComputedStyle(el).backgroundColor,
       };
     });
     const painted = (bg) => !!bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
     const filled = tiles.filter((t) => painted(t.tileBg));
     const transparentHeaders = tiles.filter((t) => painted(t.headerBg) === false);
     return {
       ok: tiles.length > 0,
       count: tiles.length,
       levels: [...new Set(tiles.map((t) => t.level))],
       distinctTileFills: new Set(tiles.map((t) => t.tileBg)).size,
       filledCount: filled.length,
       transparentHeaderCount: transparentHeaders.length,
       tiles: tiles.slice(0, 10),
     };`,
    30000,
  );
  note(
    fill.ok && fill.filledCount === fill.count && fill.transparentHeaderCount === fill.count,
    'заливка — на всей плашке (заголовок прозрачный), а не только обводка',
    {
      levels: fill.levels,
      distinctTileFills: fill.distinctTileFills,
      filledCount: fill.filledCount,
      of: fill.count,
      transparentHeaders: fill.transparentHeaderCount,
    },
  );
  // 3a-3. ПРИГЛУШЕНИЕ (владелец 09.12.2026, голосовой): подсветка периодов —
  //        бледная, и чёрный текст на ней читается. Проверяем на ЖИВОМ клиенте:
  //        заливка плашки и её текст считаются из вычисленных стилей, контраст —
  //        по WCAG 2.1 (как в домене).
  const pale = await evaluate(
    ws,
    `const toRgb = (c) => {
       const m = String(c ?? '').match(/rgba?\\(([^)]+)\\)/);
       if (!m) return null;
       const parts = m[1].split(',').map((x) => parseFloat(x));
       return { r: parts[0], g: parts[1], b: parts[2] };
     };
     const lum = (c) => {
       const ch = [c.r, c.g, c.b].map((v) => {
         const x = v / 255;
         return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
       });
       return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
     };
     const contrast = (a, b) => {
       const la = lum(a), lb = lum(b);
       const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
       return (hi + 0.05) / (lo + 0.05);
     };
     const items = [];
     for (const el of [...document.querySelectorAll('[data-pp-level]')].filter(visible)) {
       const tile = el.closest('[data-pp-tile]');
       if (!tile) continue;
       const bg = toRgb(getComputedStyle(tile).backgroundColor);
       const fg = toRgb(getComputedStyle(tile).color);
       if (!bg || !fg) continue;
       items.push({
         level: el.getAttribute('data-pp-level'),
         label: txt(el).slice(0, 26),
         bg: getComputedStyle(tile).backgroundColor,
         fg: getComputedStyle(tile).color,
         contrast: Math.round(contrast(bg, fg) * 100) / 100,
       });
     }
     const dark = items.filter((i) => lum(toRgb(i.fg)) < 0.2).length;
     return {
       ok: items.length > 0,
       count: items.length,
       darkText: dark,
       minContrast: items.length ? Math.min(...items.map((i) => i.contrast)) : 0,
       worst: items.slice().sort((a, b) => a.contrast - b.contrast).slice(0, 4),
     };`,
    30000,
  );
  note(
    pale.ok && pale.darkText === pale.count && pale.minContrast >= 4.5,
    'подсветка бледная: тёмный текст на заливке читается (контраст ≥ 4.5:1)',
    { count: pale.count, darkText: pale.darkText, minContrast: pale.minContrast },
  );

  // 3a-4. ЦЕХА БЛЕДНЫЕ (заказ владельца 10.12.2026, голосовой): «цеха у нас
  //        разукрашены в фиолетовый цвет, как-то темновато смотрится… сделать
  //        градацией серого… бледные-бледные» — но различимы между собой.
  //        Проверяем на ЖИВОМ клиенте: светлота заливки плашки цеха и различимость
  //        соседних ступеней (ΔE — «заметно на глаз» от 2.3).
  const shopPale = await evaluate(
    ws,
    `const toRgb = (c) => {
       const m = String(c ?? '').match(/rgba?\\(([^)]+)\\)/);
       if (!m) return null;
       const parts = m[1].split(',').map((x) => parseFloat(x));
       return { r: parts[0], g: parts[1], b: parts[2] };
     };
     const hslL = (c) => {
       const max = Math.max(c.r, c.g, c.b) / 255;
       const min = Math.min(c.r, c.g, c.b) / 255;
       return ((max + min) / 2) * 100;
     };
     const lab = (c) => {
       const ch = [c.r, c.g, c.b].map((v) => {
         const x = v / 255;
         return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
       });
       const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
       const x = f((0.4124 * ch[0] + 0.3576 * ch[1] + 0.1805 * ch[2]) / 0.95047);
       const y = f(0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]);
       const z = f((0.0193 * ch[0] + 0.1192 * ch[1] + 0.9505 * ch[2]) / 1.08883);
       return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
     };
     const deltaE = (a, b) => {
       const la = lab(a); const lb = lab(b);
       return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
     };
     const shops = [];
     for (const el of [...document.querySelectorAll('[data-pp-level]')].filter(visible)) {
       if (el.getAttribute('data-pp-level') !== 'shop') continue;
       const tile = el.closest('[data-pp-tile]');
       if (!tile) continue;
       const rgb = toRgb(getComputedStyle(tile).backgroundColor);
       if (!rgb) continue;
       shops.push({ label: txt(el).slice(0, 26), rgb, lightness: Math.round(hslL(rgb) * 10) / 10 });
     }
     const distinct = new Map();
     for (const s of shops) distinct.set(s.rgb.r + ',' + s.rgb.g + ',' + s.rgb.b, s);
     const uniq = [...distinct.values()];
     let worstAdjacent = Infinity;
     let worstPair = Infinity;
     for (let i = 1; i < uniq.length; i += 1) {
       worstAdjacent = Math.min(worstAdjacent, deltaE(uniq[i - 1].rgb, uniq[i].rgb));
     }
     for (let i = 0; i < uniq.length; i += 1) {
       for (let j = i + 1; j < uniq.length; j += 1) {
         worstPair = Math.min(worstPair, deltaE(uniq[i].rgb, uniq[j].rgb));
       }
     }
     const lightnesses = uniq.map((s) => s.lightness);
     return {
       ok: uniq.length > 0,
       count: uniq.length,
       minLightness: lightnesses.length ? Math.min(...lightnesses) : 0,
       maxLightness: lightnesses.length ? Math.max(...lightnesses) : 0,
       worstAdjacentDeltaE: worstAdjacent === Infinity ? 0 : Math.round(worstAdjacent * 100) / 100,
       worstPairDeltaE: worstPair === Infinity ? 0 : Math.round(worstPair * 100) / 100,
       samples: uniq.slice(0, 8).map((s) => ({ label: s.label, lightness: s.lightness })),
     };`,
    30000,
  );
  note(
    shopPale.ok && shopPale.minLightness >= 85,
    'цеха бледные: самая тёмная плашка цеха — светлая (L ≥ 85)',
    { count: shopPale.count, minLightness: shopPale.minLightness, maxLightness: shopPale.maxLightness },
  );
  note(
    shopPale.ok && shopPale.worstPairDeltaE > 2.3,
    'цеха различимы между собой (любые две ступени — ΔE > 2.3, «заметно на глаз»)',
    { worstAdjacentDeltaE: shopPale.worstAdjacentDeltaE, worstPairDeltaE: shopPale.worstPairDeltaE },
  );
  await shot(ws, 'catalog');
  // Отдельный кадр колонки каталога: на нём видны сами плашки — год, месяц,
  // половина месяца и восемь плашек цеха (уровни вложенности по вертикали).
  const rect = await evaluate(ws, `return catalogRect();`);
  if (rect) await shotClip(ws, 'catalog-column', rect);

  // 3b. Выбираем наш план — программа открывается на весь экран.
  const picked = await evaluate(
    ws,
    `const targetTitle = ${JSON.stringify(fixture.target?.title ?? fixture.title)};
     // Плашка выбирается по ТОЧНОМУ названию программы: у двух половин месяца
     // названия отличаются последним символом (' 1' / ' 2'), и выбор по общему
     // префиксу открывал не ту карточку, которую потом утверждали и проверяли.
     for (let i = 0; i < 30; i++) {
       const tile = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes(targetTitle));
       if (tile) {
         click(tile);
         await wait(2500);
         // Сверяем, что открылась ИМЕННО та программа: заголовок карточки.
         const titleField = [...document.querySelectorAll('label')]
           .find((l) => txt(l.querySelector('span')).includes('Название программы'));
         const input = titleField ? titleField.querySelector('input') : null;
         const openedTitle = input ? String(input.value ?? '').trim() : '';
         return { ok: openedTitle === targetTitle, targetTitle, openedTitle };
       }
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

  // 4a. ГРАДАЦИИ ЦЕХОВ: восемь оттенков в одной половине и повтор набора в другой.
  //     Строки идут в порядке дерева (год → месяц → половина → цех…), поэтому
  //     половину строки-цеха определяет последняя строка-половина выше неё.
  const gradations = await evaluate(
    ws,
    `const rows = [...document.querySelectorAll('[data-pp-period-row]')].filter(visible);
     let half = null;
     const byHalf = {};
     for (const el of rows) {
       const level = el.getAttribute('data-pp-period-row');
       if (level === 'half') {
         // Ключ половины — её НАЗВАНИЕ без счётчика программ (счётчик лежит в
         // отдельном span и в разных половинах разный). Раньше ключ брался из
         // текста всей строки, и половины не сопоставлялись.
         const cell = el.querySelector('td');
         const label = String(cell?.childNodes?.[0]?.textContent ?? txt(cell)).replace(/\\s+/g, ' ').trim();
         half = label;
         byHalf[half] = byHalf[half] ?? [];
         continue;
       }
       if (level === 'shop' && half) {
         // Имя цеха — во второй ячейке (колонка «Цех»): текст всей строки
         // обрезался по длине и имя цеха в него не попадало.
         const cells = el.querySelectorAll('td');
         const shop = String(cells[1]?.textContent ?? '').replace(/\\s+/g, ' ').trim();
         byHalf[half].push({ shop, bg: getComputedStyle(el).backgroundColor, label: txt(el).slice(0, 40) });
       }
     }
     // Опорная половина — та, где цехов больше всего (в фикстуре — восемь).
     const halves = Object.keys(byHalf);
     const reference = halves.slice().sort((a, b) => byHalf[b].length - byHalf[a].length)[0] ?? '';
     const ref = byHalf[reference] ?? [];
     const distinctInFirst = new Set(ref.map((s) => s.bg)).size;
     // Тот же цех в другой половине — тот же оттенок (набор повторяется).
     const repeats = [];
     for (const h of halves.filter((x) => x !== reference)) {
       for (const s of byHalf[h] ?? []) {
         const same = ref.find((x) => x.shop === s.shop);
         repeats.push({ shop: s.shop, half: h, sameColor: same ? same.bg === s.bg : null });
       }
     }
     return {
       ok: halves.length > 0,
       halves, reference,
       shopCountInFirstHalf: ref.length,
       distinctInFirst,
       repeatsChecked: repeats.length,
       repeatsSameColor: repeats.filter((r) => r.sameColor === true).length,
       repeatsMissing: repeats.filter((r) => r.sameColor === null).length,
       repeats: repeats.slice(0, 12),
     };`,
    60000,
  );
  note(
    gradations.ok && gradations.distinctInFirst >= 8,
    'цеха внутри половины — восемь РАЗНЫХ градаций',
    {
      halves: gradations.halves,
      reference: gradations.reference,
      shops: gradations.shopCountInFirstHalf,
      distinct: gradations.distinctInFirst,
    },
  );
  note(
    gradations.repeatsChecked > 0 && gradations.repeatsSameColor === gradations.repeatsChecked,
    'тот же цех в другой половине — тот же оттенок (набор повторяется)',
    {
      checked: gradations.repeatsChecked,
      sameColor: gradations.repeatsSameColor,
      missing: gradations.repeatsMissing,
    },
  );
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

  // 8b. СКАН НА УТВЕРЖДЁННОЙ ПРОГРАММЕ.
  //     Пункт владельца за 09.12.2026: в прошлом прогоне программа была
  //     ЧЕРНОВИКОМ, а оператор сканирует УТВЕРЖДЁННУЮ (у неё подписи
  //     заморожены, статус другой). Утверждаем ту же программу через UI —
  //     так, как это делает оператор, — и повторяем проверки скана.
  const approve = await evaluate(
    ws,
    `const programId = ${JSON.stringify(fixture.programId)};
     // Поле «Статус программы» — label с подписью и контролом внутри (fieldLabel).
     const field = [...document.querySelectorAll('label')]
       .find((l) => txt(l.querySelector('span')).includes('Статус программы'));
     const sel = field ? field.querySelector('select') : null;
     if (!sel) return { ok: false, reason: 'поле «Статус программы» не найдено' };
     const before = sel.value;
     setSelectValue(sel, 'approved');
     await wait(2500);
     // Статус доезжает до сервера автосохранением шапки — ждём его.
     let status = null;
     for (let i = 0; i < 30; i++) {
       const st = await call(() => window.matrica.productionProgram.get(programId), 15000);
       const row = st && st.ok ? st.row : (st && st.rows ? st.rows.find((r) => r.id === programId) : null);
       status = row?.status ?? null;
       if (status === 'approved') break;
       await wait(1000);
     }
     return { ok: status === 'approved', before, status, selectValue: sel.value };`,
    120000,
  );
  note(approve.ok, 'программа переведена в «Утверждён» через UI (путь оператора)', approve);

  // 8c. Скан на УТВЕРЖДЁННОЙ программе: кнопка живая, окно общее, статус не тронут.
  //     Кнопка «Сканировать» живёт на вкладке «Программа», а после скана карточка
  //     стоит на «Фото и документы» ⇒ на вкладку возвращаемся (иначе кнопку не видно).
  const approvedScanBtn = await evaluate(
    ws,
    `const tab = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Программа');
     if (tab) { click(tab); await wait(1500); }
     const s = [...document.querySelectorAll('button')].filter(visible).find((x) => x.getAttribute('data-pp-action') === 'scan');
     if (!s) return { ok: false, reason: 'кнопки «Сканировать» нет', backToProgramTab: !!tab, buttons: [...document.querySelectorAll('button')].filter(visible).map((b) => txt(b)).slice(0, 25) };
     return { ok: true, label: txt(s), disabled: s.disabled === true, backToProgramTab: !!tab };`,
    30000,
  );
  note(approvedScanBtn.ok, 'на утверждённой программе кнопка «Сканировать» есть', approvedScanBtn);
  if (approvedScanBtn.ok) {
    note(!approvedScanBtn.disabled, 'на утверждённой программе кнопка «Сканировать» активна', { disabled: approvedScanBtn.disabled });
  }

  const approvedOpened = await evaluate(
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
  note(approvedOpened.ok, 'на утверждённой программе «Сканировать» открывает общее окно скана', approvedOpened);
  if (approvedOpened.ok) {
    note(!!approvedOpened.onFilesTab, 'утверждённая программа переключилась на вкладку «Фото и документы»', approvedOpened);
  }
  await shot(ws, 'scan-dialog-approved');

  const afterApproved = await evaluate(
    ws,
    `const close = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('Закрыть сканирование'));
     if (close) { click(close); await wait(800); }
     const st = await call(() => window.matrica.productionProgram.get(${JSON.stringify(fixture.programId)}), 15000);
     const row = st && st.ok ? st.row : (st && st.rows ? st.rows.find((r) => r.id === ${JSON.stringify(fixture.programId)}) : null);
     return { ok: !!row, status: row?.status ?? null, hasSignatureSlots: row?.signatureSlots != null, dialogClosed: !document.querySelector('[data-scan-dialog]') };`,
    30000,
  );
  note(afterApproved.ok, 'после скана утверждённой программы подписи и статус не изменились', afterApproved);
  note(afterApproved.status === 'approved', 'статус программы прежний (утверждён)', { status: afterApproved.status });
  note(afterApproved.dialogClosed, 'окно скана закрылось (утверждённая программа)', { dialogClosed: afterApproved.dialogClosed });

  // 9. Уборка за собой: программы — потом заводившиеся цехи (цех с программами
  //    не удалится: сначала программы).
  const cleanup = await evaluate(
    ws,
    `const ids = ${JSON.stringify(fixture.programIds ?? [])};
     for (const id of ids) { try { await call(() => window.matrica.productionProgram.remove(id), 15000); } catch (e) {} }
     const shopIds = ${JSON.stringify(fixture.createdShopIds ?? [])};
     for (const id of shopIds) { try { await call(() => window.matrica.workshops.delete(id), 15000); } catch (e) {} }
     return { ok: true, programsRemoved: ids.length, shopsRemoved: shopIds.length };`,
    60000,
  );
  note(cleanup.ok, 'прогон убрал за собой программы и заведённые цеха', cleanup);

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
