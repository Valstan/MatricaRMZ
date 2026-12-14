#!/usr/bin/env node
// Смоук раздела «Карта функций» (заказ владельца 10.12.2026).
//
// Проверяется живьём то, что не ловят unit-тесты: кнопка в меню есть и открывает
// экран, карта читается из файла данных, поиск находит раздел по ПРЕЖНЕМУ названию,
// связи видны, правка названия сохраняется и переживает перезапуск клиента.
//
// Две фазы (клиент между ними перезапускают):
//   node .claude/skills/verifier-electron/scripts/cdp-feature-map.mjs --phase=1
//   node .claude/skills/verifier-electron/scripts/cdp-feature-map.mjs --phase=2
//
// Фаза 1: открыть раздел, проверить карту, поиск, связи, ПЕРЕИМЕНОВАТЬ узел.
// Фаза 2: после перезапуска клиента — правка на месте, затем вернуть канон.

import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
const OUT_DIR = '.verifier-electron';
const PHASE = (process.argv.find((a) => a.startsWith('--phase=')) || '--phase=1').split('=')[1];
// Отчёт на фазу: обе фазы остаются на диске, даже если клиент перезапустили между ними.
const OUT = `${OUT_DIR}/cdp-feature-map-report-phase${PHASE}.json`;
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
  steps.push({ phase: PHASE, ok, what, ...(extra !== undefined ? { extra } : {}) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${PHASE}] ${what}${extra !== undefined ? ` — ${JSON.stringify(extra)}` : ''}`);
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
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
  return result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(ws, expr, label, timeout = 25000) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await evaluate(ws, `return (${expr});`);
    if (last) return last;
    await sleep(300);
  }
  throw new Error(`waitFor: ${label} (последнее значение: ${JSON.stringify(last)})`);
}
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/cdp-feature-map-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
}

const HELPERS = `
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const setVal = (el, v) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const byText = (label) => [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes(label));
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = byText('За работу!') ?? byText('Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
  const openMenu = async () => {
    if (!document.querySelector('.v3-menu-overlay')) {
      // Кнопка МЕНЮ стоит в полосе вкладок; по координатам она может оказаться не
      // на своём месте (свернутая левая панель, другое положение окна) — тогда
      // ищем её по подписи.
      const el = document.elementFromPoint(75, 17); const b = el && el.closest('button');
      if (b) { b.click(); await wait(900); }
      if (!document.querySelector('.v3-menu-overlay')) {
        const byLabel = [...document.querySelectorAll('button')].filter(visible).find((x) => txt(x).trim() === 'МЕНЮ');
        if (byLabel) { byLabel.click(); await wait(900); }
      }
    }
    return !!document.querySelector('.v3-menu-overlay');
  };
  // Раздел меню по группе и названию пункта: аккордеон разворачивает нужную группу.
  const openSection = async (groupLabel, itemLabel) => {
    if (!(await openMenu())) return 'меню не открылось';
    const header = [...document.querySelectorAll('.v2-section-header')].find((h) => txt(h).includes(groupLabel));
    if (!header) return 'нет группы ' + groupLabel;
    const section = header.closest('.v2-menu-section');
    if (section && section.getAttribute('data-collapsed') === '1') { click(header); await wait(700); }
    const btn = [...document.querySelectorAll('.v2-menu-btn')].filter(visible).find((b) => txt(b).includes(itemLabel));
    if (!btn) return 'нет пункта ' + itemLabel;
    click(btn);
    await wait(1500);
    return '';
  };
  const root = () => document.querySelector('[data-feature-map-root]');
  const nodeRow = (id) => document.querySelector('[data-feature-node="' + id + '"]');
  const detail = () => document.querySelector('[data-feature-detail]');
  const detailText = () => txt(detail());
  const searchInput = () => document.querySelector('[data-feature-search]');
  const toolbarText = () => txt(root());
`;

/** Логин формой (мост не переводит рендерер на экран входа — см. скилл). */
async function login(ws) {
  const hasPassword = await evaluate(ws, `
    const inp = [...document.querySelectorAll('input')].filter(visible);
    return inp.some((i) => i.type === 'password');
  `);
  if (!hasPassword) {
    note(true, 'сессия уже жива — логин не нужен');
    return;
  }
  const filled = await evaluate(ws, `
    await dismissModals();
    const inp = [...document.querySelectorAll('input')].filter(visible);
    const pass = inp.find((i) => i.type === 'password');
    const user = inp.find((i) => i.type !== 'password');
    if (!user || !pass) return { ok: false, why: 'нет полей входа' };
    setVal(user, 'verify');
    setVal(pass, 'verify123');
    await wait(400);
    const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('Войти'));
    if (!btn) return { ok: false, why: 'нет кнопки «Войти»' };
    const disabled = btn.disabled === true;
    if (!disabled) click(btn);
    return { ok: true, disabled, user: user.value, passLen: pass.value.length };
  `);
  note(filled?.ok === true && filled?.disabled !== true, 'форма входа заполнена', filled);
  try {
    await waitFor(
      ws,
      `!([...document.querySelectorAll('input')].filter(visible).some((i) => i.type === 'password'))`,
      'вход в программу',
      60000,
    );
    note(true, 'вошли как verify');
  } catch (e) {
    const diag = await evaluate(ws, `
      const inp = [...document.querySelectorAll('input')].filter(visible).map((i) => ({ type: i.type, value: i.value }));
      const buttons = [...document.querySelectorAll('button')].filter(visible).map((b) => txt(b)).filter(Boolean).slice(0, 20);
      const text = (document.body?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 400);
      return { inp, buttons, text };
    `);
    note(false, 'вход не завершился', { error: String(e?.message ?? e), ...diag });
  }
}

async function main() {
  const list = await targets();
  if (!list.length) throw new Error('нет цели CDP — клиент не запущен со стендом');
  const ws = await connect(list[0].webSocketDebuggerUrl);

  await evaluate(ws, `await dismissModals(); return true;`);
  // Клиент только что поднялся: окно открывается, база мигрирует, рендерер монтируется.
  // Пока интерфейс не отрисовался, кликать нечего — ждём кнопки.
  try {
    await waitFor(ws, `document.querySelectorAll('button').length > 0`, 'интерфейс отрисовался', 90000);
  } catch (e) {
    note(false, 'интерфейс не отрисовался', String(e?.message ?? e));
  }
  await login(ws);

  const err = await evaluate(ws, `return await openSection('Контроль и аналитика', 'Карта функций');`);
  note(!err, 'раздел «Карта функций» открылся из меню', err || undefined);
  if (err) {
    // Что на экране на самом деле — без этого отчёт говорит только «меню не открылось».
    const diag = await evaluate(ws, `
      const buttons = [...document.querySelectorAll('button')].filter(visible).map((b) => txt(b)).filter(Boolean).slice(0, 40);
      return { buttons, url: location.href, bodyLen: (document.body?.innerText ?? '').length };
    `);
    note(false, 'диагностика экрана', diag);
  }

  let hasRoot = false;
  try {
    hasRoot = await waitFor(ws, `!!root()`, 'экран карты');
  } catch (e) {
    note(false, 'экран карты отрисован', String(e?.message ?? e));
  }
  if (!hasRoot) {
    note(false, 'проверка прервана: экрана карты нет');
    const failed = steps.filter((s) => !s.ok);
    writeFileSync(OUT, JSON.stringify({ phase: PHASE, ok: false, steps, at: new Date().toISOString() }, null, 2), 'utf8');
    console.log(`\nотчёт: ${OUT}`);
    console.log(`ИТОГ: FAIL (${failed.length})`);
    process.exit(1);
  }
  note(Boolean(hasRoot), 'экран карты отрисован');

  const total = await evaluate(ws, `
    const m = /Узлов: (\\d+)/.exec(toolbarText());
    return m ? Number(m[1]) : -1;
  `);
  note(total > 0, 'карта прочитана из файла данных', { узлов: total });

  const kinds = await evaluate(ws, `
    const t = toolbarText();
    return ['Экраны', 'Модули', 'Списки', 'Действия', 'Сущности'].filter((k) => t.includes(k));
  `);
  note(Array.isArray(kinds) && kinds.length === 5, 'видны все виды узлов', kinds);

  if (PHASE === '1') {
    // Поиск по ПРЕЖНЕМУ названию (псевдониму) — то, ради чего карта и нужна.
    // «Карточки двигателей» — псевдоним только одного узла: ищем именно его.
    const found = await evaluate(ws, `
      const input = searchInput();
      if (!input) return null;
      setVal(input, 'Карточки двигателей');
      await wait(600);
      const m = /Найдено: (\\d+) из (\\d+)/.exec(toolbarText());
      const rows = [...document.querySelectorAll('[data-feature-node]')].map((b) => b.getAttribute('data-feature-node'));
      return { found: m ? Number(m[1]) : -1, of: m ? Number(m[2]) : -1, rows };
    `);
    note(found && found.found === 1 && found.rows.length === 1 && found.rows[0] === 'screen-engines',
      'поиск нашёл раздел по прежнему названию', found);

    // Связи: выбираем узел и смотрим связанные.
    const detailState = await evaluate(ws, `
      setVal(searchInput(), '');
      await wait(500);
      const row = nodeRow('screen-engines');
      if (!row) return null;
      click(row);
      await wait(600);
      const t = detailText();
      return {
        selected: detail()?.getAttribute('data-feature-detail') ?? '',
        hasRoute: t.includes('engines'),
        hasComponent: t.includes('EnginesPage'),
        hasPath: t.includes('EngineDetailsPage.tsx') || t.includes('EnginesPage.tsx'),
        hasSummary: t.includes('Список двигателей и их карточки'),
        hasLink: t.includes('Контракты') && t.includes('Список двигателей'),
        links: (t.match(/Ссылается на:|На него ссылаются:/g) ?? []).length,
      };
    `);
    note(detailState && detailState.selected === 'screen-engines', 'узел выбран', detailState);
    note(detailState && detailState.hasRoute && detailState.hasComponent && detailState.hasPath,
      'видны название в коде, маршрут, компонент и путь');
    note(detailState && detailState.hasSummary, 'видно назначение в одну строку');
    note(detailState && detailState.hasLink && detailState.links >= 1, 'видны связанные узлы');

    await shot(ws, 'phase1-map');

    // Переход по связи: клик по связанному узлу ведёт в него.
    const jumped = await evaluate(ws, `
      const btns = [...document.querySelectorAll('[data-feature-detail] button')];
      const link = btns.find((b) => txt(b).includes('Контракты'));
      if (!link) return null;
      click(link);
      await wait(600);
      return detail()?.getAttribute('data-feature-detail') ?? '';
    `);
    note(jumped === 'screen-contracts', 'переход по связи открыл связанный узел', jumped);

    // Правка названия.
    await evaluate(ws, `
      const row = nodeRow('screen-engines');
      if (row) { click(row); await wait(500); }
      const btn = [...document.querySelectorAll('[data-feature-detail] button')].find((b) => txt(b).includes('Переименовать'));
      if (!btn) return false;
      click(btn);
      await wait(500);
      const input = document.querySelector('[data-feature-rename-input]');
      if (!input) return false;
      setVal(input, 'Моторы');
      await wait(300);
      const save = [...document.querySelectorAll('[data-feature-detail] button')].find((b) => txt(b).includes('Сохранить'));
      if (!save) return false;
      click(save);
      await wait(1200);
      return true;
    `);
    const renamed = await evaluate(ws, `
      const t = detailText();
      return { shows: t.includes('Моторы'), badge: t.includes('изменено владельцем'), canonical: t.includes('Каноническое: «Двигатели»') };
    `);
    note(renamed.shows, 'правка названия показалась на экране', renamed);
    note(renamed.badge, 'видно, что название изменено владельцем');
    note(renamed.canonical, 'каноническое название видно рядом');

    // Хранилище: правило приоритета — правка в настройках клиента, канон не тронут.
    // Область правок — по логину ВОШЕДШЕГО пользователя (его id), как в экране.
    const stored = await evaluate(ws, `
      const st = await window.matrica.auth.status();
      const uid = st?.user?.id ?? '';
      const raw = await window.matrica.featureMap.list({ userId: uid });
      const node = (raw.nodes ?? []).find((n) => n.id === 'screen-engines');
      return { uid, node: node ? { displayTitle: node.displayTitle, canonicalTitle: node.canonicalTitle, renamed: node.renamed } : null };
    `);
    note(stored?.node && stored.node.displayTitle === 'Моторы' && stored.node.canonicalTitle === 'Двигатели',
      'приоритет названий: правка показывается, канон сохранён', stored);

    await shot(ws, 'phase1-renamed');
    note(true, 'фаза 1 завершена: правка сохранена, клиент перезапускаем и проверяем фазу 2');
  } else {
    // Фаза 2 — после перезапуска клиента: правка пережила перезапуск.
    const persisted = await evaluate(ws, `
      const row = nodeRow('screen-engines');
      if (row) { click(row); await wait(600); }
      const t = detailText();
      return { shows: t.includes('Моторы'), badge: t.includes('изменено владельцем'), canonical: t.includes('Каноническое: «Двигатели»') };
    `);
    note(persisted.shows, 'правка названия пережила перезапуск клиента', persisted);
    note(persisted.badge, 'после перезапуска видно, что название изменено владельцем');

    await shot(ws, 'phase2-persisted');

    // Возврат канонического названия.
    const restored = await evaluate(ws, `
      const btn = [...document.querySelectorAll('[data-feature-detail] button')].find((b) => txt(b).includes('Вернуть каноническое'));
      if (!btn) return { ok: false, why: 'нет кнопки возврата' };
      click(btn);
      await wait(1200);
      const t = detailText();
      return { ok: t.includes('Двигатели') && !t.includes('изменено владельцем'), text: t.slice(0, 200) };
    `);
    note(restored.ok, 'каноническое название возвращено', restored);

    await shot(ws, 'phase2-restored');
  }

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(OUT, JSON.stringify({ phase: PHASE, ok: failed.length === 0, steps, at: new Date().toISOString() }, null, 2), 'utf8');
  console.log(`\nотчёт: ${OUT}`);
  console.log(failed.length === 0 ? 'ИТОГ: PASS' : `ИТОГ: FAIL (${failed.length})`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('ОШИБКА ДРАЙВА:', e?.message ?? e);
  writeFileSync(OUT, JSON.stringify({ phase: PHASE, ok: false, error: String(e?.message ?? e), steps, at: new Date().toISOString() }, null, 2), 'utf8');
  process.exit(2);
});
