#!/usr/bin/env node
// Снимки «до/после» для единого правила ширины колонок (владелец 09.12.2026).
//
// «ДО» — список с ПРАВИЛОМ ОТКЛЮЧЁННЫМ в рантайме (метка data-list-width-plan снята
// с таблиц, капы колонок возвращаются к общим) — так виден ровно тот выезд за край,
// о котором жаловался владелец.
//
// «ПОСЛЕ» — то же окно с включённым правилом: горизонтальной прокрутки нет.
//
//   node .claude/skills/verifier-electron/scripts/cdp-list-width-before-after.mjs
//
// Снимки кладутся в .verifier-electron/ (игнорируется Git).

import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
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
      await sleep(2000);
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
  // В панели есть служебная копия таблицы, убранная за экран (x ≈ −100000): берём ту,
  // которую видит оператор.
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
  const listTables = () => [...PANE().querySelectorAll('table.list-table')].filter(visible).filter(onScreen);
  const listTable = () => listTables()[0] ?? null;
  const scrollBox = (table) => {
    let el = table?.parentElement;
    while (el && el !== document.body) {
      const cs = getComputedStyle(el);
      if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.clientWidth > 0) return el;
      el = el.parentElement;
    }
    return null;
  };
  // Замер: ширина таблицы против ширины прокручиваемого бокса. На экране может
  // быть несколько таблиц (список + его дубль) — берём самую широкую.
  const measure = () => {
    const tables = listTables();
    if (!tables.length) return { missing: true };
    const box = scrollBox(tables[0]);
    return {
      hasPlan: tables.every((t) => t.getAttribute('data-list-width-plan') === '1'),
      tables: tables.length,
      tableWidth: Math.max(...tables.map((t) => Math.round(t.getBoundingClientRect().width))),
      boxWidth: box ? box.clientWidth : null,
      boxScrollWidth: box ? box.scrollWidth : null,
      horizontalScroll: box ? box.scrollWidth > box.clientWidth + 1 : null,
    };
  };
  // Включить/выключить правило ширины в рантайме — для снимков «до/после».
  //
  // «ДО» — метка снята И переменные капов убраны: это ровно прежнее поведение
  // десктопа (плана не было вовсе, клетки брали общий кап 30ch) — отсюда и выезд вбок.
  //
  // «ПОСЛЕ» — метка возвращена, а пересчёт заказывает сам хук (он слушает resize).
  // Поэтому после включения шлём resize и ждём, пока хук пересчитает план.
  const setPlan = (on) => {
    const tables = listTables();
    if (!tables.length) return { ok: false };
    // Пока снят план, хук не должен вернуть капы: иначе «до» живёт меньше
    // секунды и снимок нечестный. Поэтому на время «до» перехватываем запись
    // переменных ширины — план перестаёт применяться, и список остаётся «старым».
    const styleProto = window.CSSStyleDeclaration ? window.CSSStyleDeclaration.prototype : null;
    if (on) {
      if (styleProto && window.__origSetProperty) {
        styleProto.setProperty = window.__origSetProperty;
        delete window.__origSetProperty;
      }
    } else if (styleProto && !window.__origSetProperty) {
      window.__origSetProperty = styleProto.setProperty;
      styleProto.setProperty = function (name, value, priority) {
        if (typeof name === 'string' && name.indexOf('--ui-list-col-') === 0) return;
        return window.__origSetProperty.call(this, name, value, priority);
      };
    }
    for (const table of tables) {
      if (on) {
        table.setAttribute('data-list-width-plan', '1');
        continue;
      }
      table.removeAttribute('data-list-width-plan');
      for (let i = 1; i <= 20; i++) {
        table.style.removeProperty('--ui-list-col-' + i + '-max-ch');
        table.style.removeProperty('--ui-list-col-' + i + '-max-px');
      }
    }
    if (on) window.dispatchEvent(new Event('resize'));
    return { ok: true, tables: tables.length };
  };
  // Снимок области списка (крупно) — чтобы было видно ширины колонок.
  const shotList = () => {
    const table = listTable();
    if (!table) return null;
    const r = table.getBoundingClientRect();
    return { x: Math.max(0, r.x - 4), y: Math.max(0, r.y - 4), width: Math.min(r.width + 8, window.innerWidth), height: Math.min(r.height + 8, window.innerHeight), scale: 1 };
  };
  // Крупный снимок колонки «Сокращённый номер»: три цифры жирным, полный номер — по наведению.
  const shotShortColumn = () => {
    const table = listTable();
    if (!table) return null;
    // Перед клипом возвращаем страницу и список в начало: после съёмки широкой таблицы
    // окно оставалось прокрученным по горизонтали, и клип попадал в левую панель.
    window.scrollTo(0, 0);
    const box = scrollBox(table);
    if (box) box.scrollLeft = 0;
    const ths = [...table.querySelectorAll('thead th')];
    const idx = ths.findIndex((h) => txt(h).includes('Сокращённый номер'));
    if (idx < 0) return null;
    const r = ths[idx].getBoundingClientRect();
    const rows = [...table.querySelectorAll('tbody tr')].filter(visible).slice(0, 4);
    const last = rows[rows.length - 1];
    const bottom = last ? last.getBoundingClientRect().bottom : r.bottom;
    const x = Math.max(0, r.x - 6);
    const y = Math.max(0, r.y - 6);
    return {
      x,
      y,
      width: Math.min(r.width + 12, window.innerWidth - x),
      height: Math.min(bottom - r.y + 12, window.innerHeight - y),
      scale: 2,
    };
  };
  // Фикстуры: контракт с длинным номером и контракт с коротким — из-за длинного номера
  // список и уезжал вбок. Ставятся через МОСТ (клиент берёт строки по журналу).
  const seedFixtures = async () => {
    const types = await window.matrica.admin.entityTypes.list();
    const typeRows = Array.isArray(types) ? types : (types?.items ?? []);
    const contractType = typeRows.find((t) => String(t.code ?? '') === 'contract');
    if (!contractType?.id) return { error: 'нет типа сущности contract' };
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
  // ожидание внутри того же вызова уже не вернётся. Поэтому: сначала готовим меню,
  // потом КЛИКАЕМ отдельным коротким вызовом, экран проверяем отдельными опросами.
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

async function shotClip(ws, name, clip) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
  const p = `${OUT_DIR}/cdp-list-width-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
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
  if (!/^http:\/\/127\.0\.0\.1:517/.test(String(list[0].url ?? ''))) {
    console.log(`   таргет был "${list[0].url}" — открываем рендер стенда`);
    await send(ws, 'Page.navigate', { url: `http://127.0.0.1:${RENDERER_PORT}/` });
    await sleep(7000);
  }
  const session = await login(ws);
  note(Boolean(session?.ok), 'вход в клиент', session);

  // Фикстуры: длинный контракт (из-за него список уезжал вбок) и короткий.
  const fixtures = await evaluate(ws, 'return seedFixtures();');
  const contractsMade = (fixtures ?? []).filter((f) => f && f.number);
  note(contractsMade.length === 2, 'фикстуры контрактов поставлены через мост', fixtures);

  // Узкое окно: на широком (1796 px) список и без правила влезает, а разница «до/после»
  // не видна. Жалоба владельца — про окно программы на рабочем месте: там окно уже.
  const NARROW = { width: 1100, height: 820, deviceScaleFactor: 1, mobile: false };
  await send(ws, 'Emulation.setDeviceMetricsOverride', NARROW);
  await sleep(1200);
  note(true, 'окно сужено до 1100 px — типовой размер окна программы', NARROW);

  const sections = [
    ['Производство', 'Двигатели', 'engines', '[data-engines-header]'],
    ['Договоры и контрагенты', 'Контракты', 'contracts', '[data-list-root]'],
  ];

  const before = {};
  const after = {};

  for (const [group, item, key, marker] of sections) {
    await openSection(ws, group, item);
    // Экран мог не успеть отрисоваться — ждём его маркер.
    let ready = false;
    for (let i = 0; i < 30 && !ready; i += 1) {
      ready = await evaluate(
        ws,
        `return Boolean([...document.querySelectorAll(${JSON.stringify(marker)})].find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }));`,
      );
      if (!ready) await sleep(700);
    }
    note(ready, `${key}: экран открыт`, { marker });
    await sleep(2000);

    // «ДО»: правило выключено в рантайме — ширины возвращаются к общим капам.
    await evaluate(ws, 'return setPlan(false);');
    await sleep(900);
    const mBefore = await evaluate(ws, 'return measure();');
    before[key] = mBefore;
    // Снимок окна — ПЕРВЫМ: съёмка с клипом шире окна пересобирает поверхность
    // и возвращает правило, и «до» в кадре уже не было бы честным.
    await shot(ws, `${key}-before-window`);
    const clip = await evaluate(ws, 'return shotList();');
    await shotClip(ws, `${key}-before`, clip);
    // Проверяем, что «до» ещё держится — иначе снимок нечестный.
    const mBeforeStill = await evaluate(ws, 'return measure();');
    note(
      (mBeforeStill?.tableWidth ?? 0) > (mBeforeStill?.boxWidth ?? 0),
      `${key}: состояние «до» держится на момент снимков`,
      { tableWidth: mBeforeStill?.tableWidth, boxWidth: mBeforeStill?.boxWidth },
    );

    // «ПОСЛЕ»: правило включено — горизонтальной прокрутки нет.
    // Пересчёт заказывает сам хук (он слушает resize): ждём его тихий пересчёт.
    await evaluate(ws, 'return setPlan(true);');
    await sleep(2500);
    const mAfter = await evaluate(ws, 'return measure();');
    after[key] = mAfter;
    const clip2 = await evaluate(ws, 'return shotList();');
    await shotClip(ws, `${key}-after`, clip2);
    await shot(ws, `${key}-after-window`);
    // Колонка сокращённого номера — крупно: три цифры жирным, полный номер по наведению.
    const clipShort = await evaluate(ws, 'return shotShortColumn();');
    if (clipShort) await shotClip(ws, `${key}-short-number`, clipShort);

    note(
      mAfter?.horizontalScroll === false && (mAfter?.tableWidth ?? 0) <= (mAfter?.boxWidth ?? 0),
      `${key}: с новым правилом список помещается в окно`,
      { before: mBefore, after: mAfter },
    );
    // Без правила таблица шире окна: либо уезжает вбок, либо обрезается по краю —
    // ровно то, на что жаловался владелец.
    note(
      (mBefore?.tableWidth ?? 0) > (mBefore?.boxWidth ?? 0),
      `${key}: без правила список не помещается в окно`,
      { beforeWidth: mBefore?.tableWidth, boxWidth: mBefore?.boxWidth },
    );
    note(
      (mAfter?.tableWidth ?? 0) <= (mBefore?.tableWidth ?? 0),
      `${key}: с правилом таблица не шире, чем без него`,
      { beforeWidth: mBefore?.tableWidth, afterWidth: mAfter?.tableWidth },
    );
  }

  const report = `${OUT_DIR}/cdp-list-width-before-after.json`;
  writeFileSync(report, JSON.stringify({ steps, before, after }, null, 2));
  const failed = steps.filter((s) => !s.ok);
  console.log(`\nИтог: ${steps.length - failed.length}/${steps.length} PASS`);
  console.log(`Отчёт: ${report}`);
  ws.close();
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('СМОУК УПАЛ:', err?.message ?? err);
  const report = `${OUT_DIR}/cdp-list-width-before-after.json`;
  writeFileSync(report, JSON.stringify({ steps, error: String(err?.message ?? err) }, null, 2));
  process.exit(2);
});
