#!/usr/bin/env node
// Смоук окна прогресса передачи файлов: развёрнутое окно и свёрнутая полоса
// (жалоба владельца 15.12.2026).
//
// ЧТО ПРОВЕРЯЕМ (живым клиентом, а не чтением кода):
//  1) передача БЕЗ привязки к вкладке (такой была фоновая автозакачка фото
//     двигателей: она начинается в главном процессе и своей вкладки не имеет)
//     видна ТОЛЬКО в разделе «Поиск по файлам» — в других вкладках её нет вовсе;
//  2) на окне есть кнопка «Свернуть»;
//  3) после сворачивания внизу окна программы появляется узкая полоса: общий
//     прогресс по всем файлам и цифра «сколько файлов качается сейчас»;
//  4) полоса НИЧЕГО не перекрывает (она занимает свою высоту, а не лежит
//     накладкой), не перехватывает фокус;
//  5) на полосе есть кнопка «Развернуть» — окно возвращается.
//
// Триггер — настоящая загрузка файла: файл кладём в скрытый input[type=file]
// (путь выдаёт preload через webUtils), путь «выдаём» программе мостом dropped —
// и стартуем загрузку через files.upload.
//
// ПОЧЕМУ ПРИВЯЗКУ СНИМАЕМ ВРУЧНУЮ. `window.matrica.files.setProgressScope(null)`
// говорит главному процессу «активной вкладки нет» — ровно то состояние, в
// котором оказывалась фоновая автозачка фото (она не привязана к вкладке
// оператора). Дальше загрузка получает scope = null — и проверка показывает,
// ЧЕМ ОТЛИЧАЕТСЯ поведение привязанной и непривязанной передачи.
//
// РАЗМЕР ФИКСТУРЫ — 9 МБ: клиент по файлам крупнее 10 МБ идёт на Яндекс-диск,
// а на стенде его нет («YANDEX_DISK_BASE_PATH не настроен»). 9 МБ идут обычным
// путём и дают активную фазу передачи, которую видно и по счётчику, и по полосе.
//
//   MATRICA_CDP_PORT=9225 node .claude/skills/verifier-electron/scripts/cdp-file-progress-window.mjs
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);

const PORT = process.env.MATRICA_CDP_PORT || '9222';
const OUT_DIR = '.verifier-electron';
const FIXTURE_DIR = resolve(OUT_DIR, 'fixtures');
const OUT = `${OUT_DIR}/cdp-file-progress-window-report.json`;
mkdirSync(FIXTURE_DIR, { recursive: true });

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

let ws = null;

function apiJson(method, url, body, token) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body));
    const u = new URL(url);
    const req = require('node:http').request(
      { method, hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search,
        headers: { 'Content-Type': 'application/json', ...(payload ? { 'Content-Length': payload.length } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) } },
      (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(d) }); } catch { resolve({ status: res.statusCode, json: null, text: d }); } }); },
    );
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('http timeout')));
    if (payload) req.write(payload);
    req.end();
  });
}
const API = process.env.MATRICA_API_URL || 'http://127.0.0.1:3004';
async function putFileOnServer() {
  const login = await apiJson('POST', API + '/auth/login', { username: 'verify', password: 'verify123' });
  const token = login.json?.token ?? login.json?.accessToken ?? null;
  if (!token) throw new Error('вход в backend не удался: ' + JSON.stringify(login.json).slice(0, 200));
  // 12 МБ: скачивание идёт потоком, счётчик байт настоящий.
  const payload = Buffer.alloc(12 * 1024 * 1024, 'П').toString('base64');
  const up = await apiJson('POST', API + '/files/upload', { name: 'progress-smoke.bin', mime: 'application/octet-stream', dataBase64: payload }, token);
  const fileId = up.json?.file?.id ?? null;
  if (!fileId) throw new Error('файл на сервер не положен: ' + JSON.stringify(up.json).slice(0, 200));
  return fileId;
}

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
    const sock = new WebSocket(url);
    sock.on('open', () => resolve(sock));
    sock.on('error', reject);
  });
}
let msgId = 0;
function send(method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 60000);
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
async function evalOnce(expression) {
  const result = await send('Runtime.evaluate', {
    expression: `(async () => { ${HELPERS} ${expression} })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
  return result.result.value;
}

/**
 * Рендерер перезагружается (вход в программу, смена сессии) — тогда таргет CDP
 * закрывается и следующая оценка падает «Inspected target navigated or closed».
 * Лечение: переподключиться к живому таргету и повторить оценку один раз.
 */
async function evaluate(expression) {
  try {
    return await evalOnce(expression);
  } catch (e) {
    if (!String(e?.message ?? '').includes('navigated or closed')) throw e;
    const [fresh] = await targets();
    if (!fresh) throw e;
    ws = await connect(fresh.webSocketDebuggerUrl);
    await send('Runtime.enable');
    await send('Page.enable');
    await send('DOM.enable');
    return await evalOnce(expression);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(name) {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/cdp-file-progress-window-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
}

const HELPERS = `
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
  const shown = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    for (let n = el; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.visibility === 'hidden' || s.display === 'none') return false;
    }
    return true;
  };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = [...document.querySelectorAll('button')].filter(shown).find((x) => txt(x) === 'За работу!' || txt(x) === 'Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
  // МЕНЮ: открыть раздел программы по названию.
  const openSection = async (title) => {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      let ov = document.querySelector('.v3-menu-overlay');
      if (!ov) {
        const strip = document.querySelector('.v3-tab-strip-left');
        const btn = strip ? [...strip.querySelectorAll('button')].find((b) => txt(b).includes('МЕНЮ')) : null;
        if (!btn) return { ok: false, reason: 'кнопка МЕНЮ не найдена',
                          have: strip ? [...strip.querySelectorAll('button')].map(txt) : [] };
        click(btn); await wait(1000);
        ov = document.querySelector('.v3-menu-overlay');
        if (!ov) { await wait(500); continue; }
      }
      const groups = [...ov.querySelectorAll('button')];
      const g = groups.find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim().startsWith('Производство'));
      if (g && txt(g).startsWith('▸')) { click(g); await wait(900); ov = document.querySelector('.v3-menu-overlay'); }
      const it = [...ov.querySelectorAll('button')].find((x) => txt(x).includes(title));
      if (!it) return { ok: false, reason: 'пункт не найден: ' + title,
                        have: [...ov.querySelectorAll('button')].map(txt).slice(0, 40) };
      click(it); await wait(2500);
      return { ok: true };
    }
    return { ok: false, reason: 'оверлей меню не открылся' };
  };
`;

async function main() {
  const fileId = await putFileOnServer();
  console.log(`      файл на сервере: ${fileId}`);

  const [target] = await targets();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  ws = await connect(target.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await send('Page.enable');
  await send('DOM.enable');

  const login = await evaluate(
    `const inputs = [...document.querySelectorAll('input')].filter(shown);
     const pwd = inputs.find((i) => i.type === 'password');
     const user = inputs.find((i) => i.type !== 'password');
     if (!pwd || !user) return { ok: true, already: true };
     const setVal = (el, v) => {
       Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v);
       el.dispatchEvent(new Event('input', { bubbles: true }));
     };
     setVal(user, 'verify'); await wait(300);
     setVal(pwd, 'verify123'); await wait(300);
     const btn = [...document.querySelectorAll('button')].find((b) => txt(b) === 'Войти');
     if (!btn) return { ok: false, reason: 'кнопки «Войти» нет' };
     click(btn); await wait(4000);
     const st = await window.matrica.auth.status();
     return { ok: Boolean(st?.loggedIn), role: st?.user?.role ?? null };`,
  );
  note(login.ok, 'вход verify формой', login);
  if (!login.ok) throw new Error('логин не прошёл');
  await sleep(1500);
  await evaluate(`await dismissModals(); return true;`);
  await evaluate(
    `for (let i = 0; i < 60; i++) { if (document.querySelector('.v3-tab-strip')) break; await wait(500); }
     return Boolean(document.querySelector('.v3-tab-strip'));`,
  );

  const nav = await evaluate(`return await openSection('Поиск по файлам');`);
  note(nav.ok, 'меню: Производство → Поиск по файлам', nav.ok ? undefined : nav);
  if (!nav.ok) throw new Error(`навигация: ${nav.reason}`);

  await evaluate(
    `let inp = document.querySelector('#smoke-file-input');
     if (!inp) { inp = document.createElement('input'); inp.type = 'file'; inp.id = 'smoke-file-input';
       inp.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
       document.body.appendChild(inp); }
     return true;`,
  );

  /** Начать настоящее СКАЧИВАНИЕ файла с сервера (поток, честный счётчик байт). */
  const startDownload = async () => {
    return evaluate(
      `window.__dl = window.matrica.files.download({ fileId: ${JSON.stringify(fileId)}, transferId: crypto.randomUUID() })
         .then((r) => { window.__dlResult = r; return r; })
         .catch((e) => { window.__dlResult = { ok: false, error: String(e) }; });
       return { ok: true };`,
    );
  };

  // ── 0. Передача БЕЗ привязки к вкладке ──────────────────────────────────
  // Так выглядела фоновая автозакачка фото двигателей: главный процесс начал
  // передачу, «своей» вкладки у неё нет.
  const unbound = await evaluate(`await window.matrica.files.setProgressScope(null); return { ok: true };`);
  note(unbound.ok, 'привязка передачи снята (как у фоновой автозакачки фото)', unbound);

  const started = await startDownload();
  note(started.ok, 'скачивание файла запущено', started);
  if (!started.ok) throw new Error(`скачивание не запустилось: ${started.reason}`);

  // ── 1. Окно прогресса — в разделе «Поиск по файлам» ──────────────────────
  // Опрос ВНУТРИ страницы: пока идёт передача, окно может появиться и уйти —
  // ждать его через CDP-раундtrip значило бы промахнуться.
  const panel = await evaluate(
    `let seen = null;
     for (let i = 0; i < 200; i += 1) {
       const el = document.querySelector('[data-file-progress-panel]');
       if (el && shown(el)) {
         const pane = el.closest('.v3-tab-pane');
         const active = document.querySelector('.v3-tab-pane[data-pane-active="1"]');
         const rows = [...el.querySelectorAll('[data-file-progress-row]')].map((r) => txt(r));
         seen = { ok: true, inActivePane: pane === active, rows: rows.length, firstRow: rows[0] ?? null,
                  hasCollapse: Boolean(el.querySelector('[data-file-progress-collapse]')),
                  activeText: txt(active).slice(0, 60) };
         break;
       }
       await wait(50);
     }
     return seen ?? { ok: false, reason: 'окно не появилось' };`,
  );
  note(panel?.ok === true, 'окно прогресса появилось', panel);
  note(panel?.inActivePane === true, 'окно прогресса — в панели активной вкладки', panel);
  note(panel?.hasCollapse === true, 'на окне есть кнопка «Свернуть»', panel);
  const shots = [];
  if (panel?.ok) shots.push(await shot('window'));

  // ── 2. Свернуть: узкая полоса внизу окна программы ───────────────────────
  // Всё в одной оценке: полосу надо поймать, пока передача идёт, — тогда
  // счётчик показывает НЕ ноль, а реальное число одновременных загрузок.
  const collapsed = await evaluate(
    `// Старт и опрос — В ОДНОЙ оценке: между CDP-раундtrip'ами передача
     // успевает закончиться, и счётчик показал бы ноль вместо живого числа.
     window.__dl = window.matrica.files.download({ fileId: ${JSON.stringify(fileId)}, transferId: crypto.randomUUID() })
       .then((r) => { window.__dlResult = r; return r; })
       .catch((e) => { window.__dlResult = { ok: false, error: String(e) }; });
     // 1) ждём ОКНО (любая строка): активная фаза на локальном стенде
     //    заканчивается быстрее, чем React успевает её отрисовать, — а окно
     //    живёт ещё 4 секунды после завершения передачи.
     let panel = null;
     for (let i = 0; i < 600; i += 1) {
       panel = document.querySelector('[data-file-progress-panel]');
       if (panel && shown(panel)) break;
       await wait(10);
     }
     const activeRow = Boolean(panel);
     // 2) сворачиваем окно
     const btn = panel ? panel.querySelector('[data-file-progress-collapse]') : null;
     if (!btn) return { ok: false, reason: 'кнопки «Свернуть» нет', activeRow };
     click(btn);
     // 3) ждём полосу со счётчиком одновременных загрузок
     let bar = null;
     for (let i = 0; i < 600; i += 1) {
       bar = document.querySelector('[data-file-progress-bar]');
       if (bar && bar.querySelector('[data-file-progress-active-count]')) break;
       await wait(10);
     }
     if (!bar) return { ok: false, reason: 'полоса не появилась', activeRow };
     const br = rect(bar);
     const body = document.querySelector('.v3-tab-body');
     const bodyRect = body ? rect(body) : null;
     const countEl = bar.querySelector('[data-file-progress-active-count]');
     const shell = bar.parentElement;
     const cs = getComputedStyle(bar);
     return { ok: true, activeRow,
              panelGone: !document.querySelector('[data-file-progress-panel]'),
              bar: br, body: bodyRect,
              count: countEl ? Number(countEl.getAttribute('data-file-progress-active-count')) : null,
              countText: countEl ? txt(countEl) : null,
              hasExpand: Boolean(bar.querySelector('[data-file-progress-expand]')),
              hasTrack: Boolean(bar.querySelector('.v3-file-progress-bar-track')),
              position: cs.position,
              inShell: shell ? shell.className : null,
              overlaps: bodyRect ? br.y < bodyRect.bottom - 2 : null,
              focusInBar: Boolean(bar.contains(document.activeElement)),
              activeEl: document.activeElement ? document.activeElement.tagName : null };`,
  );
  note(collapsed.ok, 'кнопка «Свернуть» отработала', collapsed);
  note(collapsed.panelGone === true, 'развёрнутое окно скрыто', collapsed);
  note(collapsed.hasExpand === true, 'на полосе есть кнопка «Развернуть»', collapsed);
  note(collapsed.hasTrack === true, 'на полосе есть дорожка общего прогресса', collapsed);
  note(
    collapsed.count != null && Number.isFinite(collapsed.count) && collapsed.count >= 0,
    'на полосе — цифра одновременных загрузок',
    collapsed,
  );
  note(collapsed.overlaps === false, 'полоса не перекрывает содержимое вкладки (своя высота)', collapsed);
  note(collapsed.position === 'static', 'полоса — элемент колонки, а не накладка', collapsed);
  note(collapsed.focusInBar === false, 'полоса не забирает фокус', collapsed);
  note(collapsed.bar?.h <= 40, 'полоса узкая (высота не больше 40 px)', collapsed);
  if (collapsed.ok) shots.push(await shot('collapsed'));

  // ── 3. Развернуть обратно ────────────────────────────────────────────────
  const expanded = await evaluate(
    `const btn = document.querySelector('[data-file-progress-expand]');
     if (!btn) return { ok: false, reason: 'кнопки «Развернуть» нет' };
     click(btn); await wait(600);
     const el = document.querySelector('[data-file-progress-panel]');
     return { ok: Boolean(el), shown: el ? shown(el) : false,
              barGone: !document.querySelector('[data-file-progress-bar]') };`,
  );
  note(expanded.ok && expanded.shown === true, 'кнопка «Развернуть» вернула окно', expanded);
  note(expanded.barGone === true, 'свёрнутая полоса исчезла', expanded);

  // ── 4. В другой вкладке окна нет вовсе ───────────────────────────────────
  await startDownload();
  const other = await evaluate(`return await openSection('Двигатели');`);
  note(other.ok, 'переключились на «Список двигателей»', other.ok ? undefined : other);
  const otherState = await evaluate(
    `for (let i = 0; i < 40; i++) {
       const active = document.querySelector('.v3-tab-pane[data-pane-active="1"]');
       if (active && txt(active).length > 120) break;
       await wait(500);
     }
     const panels = [...document.querySelectorAll('[data-file-progress-panel]')];
     const visible = panels.filter(shown);
     const active = document.querySelector('.v3-tab-pane[data-pane-active="1"]');
     // Окно в ПАНЕЛИ активной вкладки — это и есть «окно поверх другой вкладки».
     const inActivePane = active ? active.querySelectorAll('[data-file-progress-panel]').length : -1;
     return { ok: true, panels: panels.length, visiblePanels: visible.length, inActivePane,
              activeIsEngines: Boolean(active && (txt(active).includes('Двигатели') || txt(active).includes('Двигатель'))),
              activeText: txt(active).slice(0, 120) };`,
  );
  note(otherState.activeIsEngines === true, 'активна именно вкладка «Список двигателей»', otherState);
  note(otherState.visiblePanels === 0, 'в чужой вкладке окно прогресса НЕ видно', otherState);
  note(otherState.inActivePane === 0, 'в панели чужой вкладки окно прогресса не отрисовано вовсе', otherState);
  shots.push(await shot('other-tab'));

  // ── 5. Обратно в «Поиск по файлам» — окно снова там ───────────────────────
  const back = await evaluate(`return await openSection('Поиск по файлам');`);
  note(back.ok, 'вернулись в «Поиск по файлам»', back.ok ? undefined : back);
  const backPanel = await evaluate(
    `// 1) ждём, пока активной станет именно вкладка «Поиск по файлам»
     let activeOk = false;
     for (let i = 0; i < 60; i += 1) {
       const a = document.querySelector('.v3-tab-pane[data-pane-active="1"]');
       if (a && txt(a).includes('Файлы для поиска')) { activeOk = true; break; }
       await wait(250);
     }
     // 2) стартуем передачу — внутри этой же оценки
     window.__dl = window.matrica.files.download({ fileId: ${JSON.stringify(fileId)}, transferId: crypto.randomUUID() })
       .then((r) => { window.__dlResult = r; return r; })
       .catch((e) => { window.__dlResult = { ok: false, error: String(e) }; });
     // 3) ловим окно в АКТИВНОЙ панели
     let seen = null;
     for (let i = 0; i < 600; i += 1) {
       const el = document.querySelector('[data-file-progress-panel]');
       const a = document.querySelector('.v3-tab-pane[data-pane-active="1"]');
       if (el && a && el.closest('.v3-tab-pane') === a) { seen = { ok: true, inActivePane: true, activeOk }; break; }
       await wait(10);
     }
     return seen ?? { ok: false, activeOk, reason: 'окно не появилось' };`,
  );
  note(backPanel?.ok === true && backPanel?.inActivePane === true, 'в «Поиске по файлам» окно снова видно (в активной панели)', backPanel);
  shots.push(await shot('back-in-search'));

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(OUT, JSON.stringify({ verdict: failed.length === 0 ? 'PASS' : 'FAIL', steps, screenshots: shots }, null, 2));
  console.log(`\n${failed.length === 0 ? 'PASS' : `FAIL (${failed.length})`} — отчёт: ${OUT}`);
  ws.close();
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('ОШИБКА:', e.message);
  writeFileSync(OUT, JSON.stringify({ verdict: 'ERROR', error: e.message, steps }, null, 2));
  process.exit(2);
});
