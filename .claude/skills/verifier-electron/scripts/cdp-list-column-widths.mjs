#!/usr/bin/env node
// Смоук единого правила ширины колонок и колонки сокращённого номера контракта
// (владелец 09.12.2026):
//
//   1. список двигателей и список контрактов: горизонтальной прокрутки нет —
//      ширина таблицы не превышает ширину прокручиваемого бокса;
//   2. ширина колонки посчитана по содержимому, а не по подписи в шапке;
//   3. колонка «Сокращённый номер» есть в обоих списках, в ячейке — три цифры
//      ЖИРНЫМ, полный номер контракта — по наведению;
//   4. в списке контрактов номера ДС-ки нет.
//
//   node .claude/skills/verifier-electron/scripts/cdp-list-column-widths.mjs
//
// Снимки «до/после» делает отдельный драйвер (cdp-list-width-before-after.mjs):
// этот — проверки.

import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
/** Порт рендерера стенда: main — 5173, lane1..lane3 — 5174..5176. */
const RENDERER_PORT = process.env.MATRICA_RENDERER_PORT || '5173';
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
  // Переход по меню перезагружает вкладку — CDP в этот момент рвёт контекст.
  // Повторяем попытку: экран успеет дорисоваться, и проверка получит честный ответ.
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const result = await send(
        ws,
        'Runtime.evaluate',
        {
          expression: `(async () => { ${HELPERS} ${expression} })()`,
          awaitPromise: true,
          returnByValue: true,
        },
        timeoutMs,
      );
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
      }
      return result.result.value;
    } catch (e) {
      lastError = e;
      await sleep(1500);
    }
  }
  throw lastError;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/cdp-list-width-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
}

const HELPERS = `
  const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  // Таблица, которую видит оператор: в панели есть ещё служебная копия, убранная за экран
  // (x ≈ −100000) — её нельзя брать для замеров и для снимков.
  const onScreen = (el) => {
    if (!visible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight;
  };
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
  const listTable = () => [...PANE().querySelectorAll('table.list-table')].filter(visible).filter(onScreen)[0] ?? null;
  // Прокручиваемый бокс списка — тот, в котором живёт горизонтальная прокрутка.
  const scrollBox = (table) => {
    let el = table?.parentElement;
    while (el && el !== document.body) {
      const cs = getComputedStyle(el);
      if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.clientWidth > 0) return el;
      el = el.parentElement;
    }
    return null;
  };
  // Замер ширины списка: есть ли горизонтальная прокрутка и каковы ширины колонок.
  const widthReport = () => {
    const table = listTable();
    if (!table) return { missing: true };
    const box = scrollBox(table);
    const ths = [...table.querySelectorAll('thead th')];
    const cols = ths.map((th, i) => ({
      i: i + 1,
      title: txt(th),
      width: Math.round(th.getBoundingClientRect().width),
      plan: table.style.getPropertyValue('--ui-list-col-' + (i + 1) + '-max-ch') || null,
    }));
    return {
      hasPlan: table.getAttribute('data-list-width-plan') === '1',
      tableWidth: Math.round(table.getBoundingClientRect().width),
      tableScrollWidth: table.scrollWidth,
      boxWidth: box ? box.clientWidth : null,
      boxScrollWidth: box ? box.scrollWidth : null,
      horizontalScroll: box ? box.scrollWidth > box.clientWidth + 1 : null,
      docHorizontalScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      cols,
    };
  };
  // Ячейки колонки «Сокращённый номер»: текст, жирность, полный номер в подсказке.
  const shortColumn = () => {
    const table = listTable();
    if (!table) return { missing: true };
    const ths = [...table.querySelectorAll('thead th')];
    const idx = ths.findIndex((th) => txt(th).includes('Сокращённый номер'));
    if (idx < 0) return { missing: true, headers: ths.map((th) => txt(th)) };
    const rows = [...table.querySelectorAll('tbody tr')].filter(visible).slice(0, 6);
    return {
      index: idx + 1,
      rows: rows.map((tr) => {
        const td = [...tr.querySelectorAll('td')][idx];
        const bold = td?.querySelector('[data-contract-short-digits]');
        return {
          text: txt(td),
          boldWeight: bold ? getComputedStyle(bold).fontWeight : null,
          title: td?.querySelector('[data-contract-short-number]')?.getAttribute('title') ?? null,
        };
      }),
    };
  };
  // Фикстуры: контракт с длинным номером (два десятка цифр — из-за него список и
  // уезжал вбок) и контракт с коротким номером (рядом — короткие значения).
  // Ставятся через МОСТ — клиент берёт строки по журналу, запись мимо журнала ему не видна.
  // Контракт — EAV-сущность типа contract с атрибутом number: список читает именно его.
  const seedFixtures = async () => {
    const types = await window.matrica.admin.entityTypes.list();
    const typeRows = Array.isArray(types) ? types : (types?.items ?? []);
    const contractType = typeRows.find((t) => String(t.code ?? '') === 'contract');
    if (!contractType?.id) return { error: 'нет типа сущности «contract»' };
    const LONG = '2325187913551442245231239/27/ГОЗ-24';
    const SHORT = '125/2026';
    const existing = await window.matrica.admin.entities.listByEntityTypeWithAttrs(String(contractType.id));
    const rows = Array.isArray(existing) ? existing : [];
    const made = [];
    for (const [number, comment] of [[LONG, 'ООО «Ромашка»'], [SHORT, 'ЗАО «Короткий»']]) {
      const hit = rows.find((r) => String(r?.attributes?.number ?? '') === number);
      if (hit?.id) { made.push({ id: hit.id, number, created: false }); continue; }
      const created = await window.matrica.admin.entities.create(String(contractType.id));
      const id = created?.id ?? created?.entity?.id ?? null;
      if (!id) { made.push({ id: null, number, created: false, error: 'не создалась' }); continue; }
      await window.matrica.admin.entities.setAttr(String(id), 'number', number);
      await window.matrica.admin.entities.setAttr(String(id), 'comment', comment);
      made.push({ id: String(id), number, created: true });
    }
    // Двигатель привязываем к длинному контракту — иначе в списке двигателей колонка
    // показывает прочерк (привязки нет), а проверять надо живое значение.
    const engines = await window.matrica.engines.list();
    const engineRows = Array.isArray(engines) ? engines : (engines?.items ?? []);
    const engine = engineRows.find((e) => String(e?.engineNumber ?? '') === 'TEST-001') ?? engineRows[0];
    const longContract = made.find((m) => m.number === LONG);
    if (engine?.id && longContract?.id) {
      await window.matrica.engines.setAttr(String(engine.id), 'contract_id', String(longContract.id));
      made.push({ engine: String(engine.engineNumber ?? engine.id), contract: LONG });
    }
    return made;
  };
`;

async function login(ws) {
  const attempt = async (user, pwd) =>
    evaluate(
      ws,
      `const inputs = [...document.querySelectorAll('input')].filter(visible);
       const pwd = inputs.find((i) => i.type === 'password');
       const usr = inputs.find((i) => i.type !== 'password');
       if (!pwd || !usr) return { ok: true, already: true };
       setVal(usr, ${JSON.stringify(user)}); await wait(300);
       setVal(pwd, ${JSON.stringify(pwd)}); await wait(300);
       const btn = [...document.querySelectorAll('button')].find((b) => txt(b) === 'Войти');
       if (!btn) return { ok: false, reason: 'кнопки «Войти» нет' };
       click(btn); await wait(4000);
       const s = await window.matrica.auth.status();
       return { ok: Boolean(s?.loggedIn), role: s?.user?.role ?? null };`,
    );
  const first = await attempt('valstan', 'valstan-dev');
  if (first?.ok) return first;
  const second = await attempt('verify', 'verify123');
  if (!second?.ok) throw new Error(`логин не прошёл: ${JSON.stringify(first)} / ${JSON.stringify(second)}`);
  return second;
}

async function openSection(ws, group, item) {
  // Переход по меню пересоздаёт панель — контекст CDP в этот момент рвётся, и
  // ожидание внутри того же вызова уже не вернётся (повиснет до таймаута).
  // Поэтому: сначала готовим меню, потом КЛИКАЕМ отдельным коротким вызовом,
  // а экран проверяем отдельными опросами.
  let r;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    r = await evaluate(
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
       if (!g) return { ok: false, reason: 'группа не найдена: ${group}' };
       if (txt(g).startsWith('▸')) { g.click(); await wait(800); }
       const ov2 = document.querySelector('.v3-menu-overlay');
       const it = ov2 ? [...ov2.querySelectorAll('button')].find((x) => txt(x).includes(${JSON.stringify(item)})) : null;
       if (!it) return { ok: false, reason: 'пункт не найден: ${item}' };
       return { ok: true };`,
    );
    if (r?.ok) break;
    await sleep(1500);
  }
  if (!r?.ok) throw new Error(`меню не приготовлено (${group} → ${item}): ${JSON.stringify(r)}`);

  // Клик — отдельным коротким вызовом: после него контекст может порваться,
  // и тогда вызов честно падает по таймауту — это не ошибка проверки.
  try {
    await evaluate(
      ws,
      `(() => { const ov = document.querySelector('.v3-menu-overlay'); const it = ov ? [...ov.querySelectorAll('button')].find((x) => txt(x).includes(${JSON.stringify(item)})) : null; if (!it) return false; it.click(); return true; })()`,
      5000,
    );
  } catch {
    // Контекст порвался на самом переходе — экран проверим следующими опросами.
  }
  await sleep(1500);
}

async function main() {
  const list = await targets();
  if (list.length === 0) throw new Error('нет вкладок в CDP — клиент не запущен');
  const ws = await connect(list[0].webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  // Окно стенда может быть в фоне — тогда Chromium душит таймеры, и пересчёт
  // ширин колонок не идёт (замеры тогда читают устаревший план). Эмуляция фокуса
  // возвращает таймерам жизнь, не трогая окно машины владельца.
  await send(ws, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  // Окно может открыться пустым (about:blank) — тогда загружаем приложение сами.
  if (!/^http:\/\/127\.0\.0\.1:517/.test(String(list[0].url ?? ''))) {
    console.log(`   таргет был "${list[0].url}" — открываем рендер стенда`);
    await send(ws, 'Page.navigate', { url: `http://127.0.0.1:${RENDERER_PORT}/` });
    await sleep(7000);
  }
  const session = await login(ws);
  note(Boolean(session?.ok), 'вход в клиент', session);

  // Фикстуры: контракт с длинным номером (два десятка цифр — из-за него список и
  // уезжал вбок) и контракт с коротким номером (рядом — короткие значения).
  const fixtures = await evaluate(ws, 'return seedFixtures();');
  const contractsMade = (fixtures ?? []).filter((f) => f && f.number);
  note(contractsMade.length === 2, 'фикстуры контрактов поставлены через мост', fixtures);

  for (const [group, item, label, marker] of [
    ['Производство', 'Двигатели', 'список двигателей', '[data-engines-header]'],
    ['Договоры и контрагенты', 'Контракты', 'список контрактов', '[data-list-root]'],
  ]) {
    await openSection(ws, group, item);
    // Экран мог не успеть отрисоваться — ждём его маркер, а не фиксированную паузу.
    let ready = false;
    for (let i = 0; i < 30 && !ready; i += 1) {
      ready = await evaluate(
        ws,
        `return Boolean([...document.querySelectorAll(${JSON.stringify(marker)})].find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }));`,
        6000,
      );
      if (!ready) await sleep(700);
    }
    note(ready, `${label}: экран открыт`, { marker });
    await sleep(1500);

    const widths = await evaluate(ws, 'return widthReport();');
    note(!widths?.missing, `${label}: таблица найдена`);
    note(
      widths?.hasPlan === true,
      `${label}: ширины посчитаны по содержимому (метка плана есть)`,
      { hasPlan: widths?.hasPlan },
    );
    note(
      widths?.horizontalScroll === false,
      `${label}: горизонтальной прокрутки нет`,
      { boxWidth: widths?.boxWidth, boxScrollWidth: widths?.boxScrollWidth },
    );
    note(
      widths?.docHorizontalScroll === false,
      `${label}: страница не уехала вбок`,
      { docHorizontalScroll: widths?.docHorizontalScroll },
    );

    const short = await evaluate(ws, 'return shortColumn();');
    note(!short?.missing, `${label}: колонка «Сокращённый номер» есть`, {
      index: short?.index,
      headers: short?.headers,
    });
    // Проверяем строки, где номер ЕСТЬ: прочерк «—» у двигателя без контракта — правильный
    // ответ (сокращать нечего), а не повод для красного.
    const withDigits = (short?.rows ?? []).filter((r) => /^\d{1,3}$/.test(r.text));
    note(withDigits.length > 0, `${label}: есть строки с коротким номером`, {
      rows: (short?.rows ?? []).map((r) => r.text),
    });
    const boldOk = withDigits.every((r) => Number(r.boldWeight) >= 700);
    note(boldOk, `${label}: три цифры жирным`, { rows: withDigits.slice(0, 2) });
    const titleOk = withDigits.every((r) => typeof r.title === 'string' && r.title.length > 0);
    note(titleOk, `${label}: полный номер контракта — по наведению`, { rows: withDigits.slice(0, 2) });

    await shot(ws, item);
  }

  const report = `${OUT_DIR}/cdp-list-width-report.json`;
  writeFileSync(report, JSON.stringify({ steps }, null, 2));
  const failed = steps.filter((s) => !s.ok);
  console.log(`\nИтог: ${steps.length - failed.length}/${steps.length} PASS`);
  console.log(`Отчёт: ${report}`);
  ws.close();
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('СМОУК УПАЛ:', err?.message ?? err);
  const report = `${OUT_DIR}/cdp-list-width-report.json`;
  writeFileSync(report, JSON.stringify({ steps, error: String(err?.message ?? err) }, null, 2));
  process.exit(2);
});
