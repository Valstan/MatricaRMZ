#!/usr/bin/env node
/**
 * CDP e2e-смоук: РЕЕСТР ЗАЕЗДОВ ДВИГАТЕЛЯ (этап A плана
 * engine-visits-and-part-instances-2026-12, UI-список и карточка заезда).
 *
 *  1. в меню «Производство» есть раздел «Заезды»;
 *  2. список показывает заезды-карточки из реестра;
 *  3. после сохранения рекламации в списке появляется ОТДЕЛЬНАЯ карточка «по рекламации»
 *     (триггер → публикатор → pull → реплика);
 *  4. фильтр «По рекламации» оставляет только её;
 *  5. клик по строке открывает карточку заезда: реквизиты, рекламация, история, переходы
 *     к другим заездам двигателя и назад к списку;
 *  6. «Открыть карточку двигателя» ведёт в привычную карточку двигателя;
 *  7. фикстура убирается за собой (очередь рекламации очищается).
 *
 *   node .claude/skills/verifier-electron/scripts/cdp-engine-visits-page.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
const OUT_DIR = '.verifier-electron';
const OUT = OUT_DIR + '/cdp-engine-visits-report.json';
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
  const p = OUT_DIR + '/cdp-engine-visits-' + name + '.png';
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log('      скриншот: ' + p);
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
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = [...document.querySelectorAll('button')].filter(visible).find((x) => txt(x).startsWith('За работу!'));
      if (!b) break;
      click(b); await wait(300);
    }
  };
  const visitRows = () => [...document.querySelectorAll('[data-engine-visit-row]')].map((r) => ({
    id: r.getAttribute('data-engine-visit-row') ?? '',
    kind: r.getAttribute('data-visit-kind') ?? '',
    text: txt(r),
  }));
  const visitCardInfo = () => {
    const c = document.querySelector('[data-engine-visit-card]');
    if (!c) return null;
    return {
      id: c.getAttribute('data-engine-visit-card') ?? '',
      kind: c.getAttribute('data-visit-kind') ?? '',
      title: txt(c.querySelector('[data-engine-visit-title]')),
      text: txt(c).slice(0, 2000),
    };
  };
`;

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

  const opened = await evaluate(
    ws,
    `for (let i = 0; i < 30; i++) {
       const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('Заезды'));
       if (btn) { click(btn); break; }
       const grp = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('Производство') && txt(b).includes('▸'));
       if (grp) { click(grp); }
       await wait(700);
     }
     for (let i = 0; i < 40; i++) {
       const heading = [...document.querySelectorAll('h2')].filter(visible).find((h) => txt(h).includes('Заезды'));
       if (heading) return { ok: true };
       await wait(500);
     }
     return { ok: false, reason: 'раздел «Заезды» не открылся' };`,
    90000,
  );
  note(opened.ok, 'раздел «Заезды» открыт из меню', opened);
  if (!opened.ok) throw new Error('навигация: ' + opened.reason);

  const before = await evaluate(
    ws,
    `for (let i = 0; i < 20; i++) {
       const rows = visitRows();
       if (rows.length > 0) return { ok: true, rows };
       try { await call(() => window.matrica.sync.run(), 15000); } catch (e) {}
       await wait(1500);
     }
     return { ok: false, rows: [] };`,
    90000,
  );
  note(before.ok, 'в списке есть карточка(и) заездов (из реестра)', before.ok ? { count: before.rows.length, kinds: before.rows.map((r) => r.kind) } : before);
  if (!before.ok) throw new Error('в списке нет заездов: синк/реестр пуст');
  note(before.rows.some((r) => r.kind === 'main' || r.kind === 'repeat'), 'основной/повторный заезд — отдельная карточка в списке');
  await shot(ws, '1-list-before');

  const fixture = await evaluate(
    ws,
    `const engines = await call(() => window.matrica.engines.list(), 20000);
     const list = engines?.rows ?? engines ?? [];
     const engine = list.find((e) => String(e.engineNumber ?? '') === 'TEST-001')
       ?? list.find((e) => String(e.engineNumber ?? '').startsWith('TEST-'))
       ?? list.find((e) => String(e.engineNumber ?? '').trim())
       ?? list[0];
     if (!engine) return { ok: false, reason: 'на стенде нет двигателей' };
     const engineId = String(engine.id);
     const day = 24 * 3600 * 1000;
     const arrivalMs = Number(engine.arrivalDate ?? 0) > 0 ? Number(engine.arrivalDate) : 0;
     const acceptedAt = arrivalMs > 0 ? arrivalMs + 10 * day : Date.now() - 5 * day;
     const shippedAt = acceptedAt + 5 * day;
     const mainArrivalDate = arrivalMs > 0 ? arrivalMs : acceptedAt - 60 * day;
     const mainShippingDate = acceptedAt - 5 * day;
     const saved = await call(() => window.matrica.engineReclamations.save({
       engineId,
       rows: [{ queueNo: 1, acceptedAt, shippedAt,
                arrivalInvoice: 'НП-ЗАЕЗД-1', shipmentInvoice: 'НО-ЗАЕЗД-1',
                customerReason: 'Смоук: заезд по рекламации — отдельная карточка',
                actualDefect: 'Смоук: фактический дефект',
                defectNature: 'Трещина', actNumber: 'СМОУК-ВИЗИТ/1' }],
       mainArrivalDate,
       mainShippingDate,
       clear: false,
       knownIds: [],
     }), 30000);
     if (!saved || !saved.ok) return { ok: false, reason: 'рекламация не записана: ' + (saved?.error ?? '') };
     return { ok: true, engineId, engineNumber: String(engine.engineNumber ?? '') };`,
    120000,
  );
  note(fixture.ok, 'фикстура: заезд по рекламации сохранён', fixture);
  if (!fixture.ok) throw new Error('фикстура: ' + fixture.reason);

  const afterSync = await evaluate(
    ws,
    `for (let i = 0; i < 30; i++) {
       try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
       const res = await call(() => window.matrica.engineVisits.list(), 10000);
       const rows = res && res.ok ? res.rows : [];
       const mine = rows.filter((r) => r.engineId === ${JSON.stringify(fixture.engineId)});
       if (mine.length >= 2 && mine.some((r) => r.kind === 'reclamation')) {
         return { ok: true, rows: mine.map((r) => ({ id: r.id, kind: r.kind, seq: r.seq, arrivalInvoice: r.arrivalInvoice })) };
       }
       await wait(4000);
     }
     return { ok: false };`,
    240000,
  );
  note(afterSync.ok, 'рекламация доехала до реестра заездов (реплика)', afterSync.ok ? afterSync.rows : undefined);
  if (!afterSync.ok) throw new Error('заезд по рекламации не появился в реестре заездов');
  note(afterSync.rows.some((r) => r.seq === 2), 'заезд по рекламации получил свой seq = 2');

  const refreshed = await evaluate(
    ws,
    `const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Обновить');
     if (btn) { click(btn); }
     for (let i = 0; i < 20; i++) {
       const rows = visitRows();
       if (rows.filter((r) => r.kind === 'reclamation').length > 0) return { ok: true, rows };
       await wait(500);
     }
     return { ok: false, rows: visitRows() };`,
    60000,
  );
  note(refreshed.ok, 'в списке заездов — отдельная карточка «по рекламации»', refreshed.ok ? { count: refreshed.rows.length, kinds: refreshed.rows.map((r) => r.kind) } : refreshed);
  if (!refreshed.ok) throw new Error('карточка рекламационного заезда не появилась в списке');
  await shot(ws, '2-list-with-reclamation');

  const filtered = await evaluate(
    ws,
    `const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).startsWith('По рекламации ('));
     if (!btn) return { ok: false, reason: 'кнопка фильтра не найдена' };
     click(btn); await wait(600);
     const rows = visitRows();
     return { ok: rows.length > 0 && rows.every((r) => r.kind === 'reclamation'), rows };`,
    30000,
  );
  note(filtered.ok, 'фильтр «По рекламации» оставляет только рекламационные заезды', filtered.ok ? { count: filtered.rows.length } : filtered);

  const cardOpen = await evaluate(
    ws,
    `const row = [...document.querySelectorAll('[data-engine-visit-row]')].find((r) => r.getAttribute('data-visit-kind') === 'reclamation');
     if (!row) return { ok: false, reason: 'строка рекламации не найдена' };
     click(row);
     for (let i = 0; i < 20; i++) {
       const c = visitCardInfo();
       if (c) return { ok: true, card: c };
       await wait(500);
     }
     return { ok: false, reason: 'карточка заезда не открылась' };`,
    60000,
  );
  note(cardOpen.ok, 'клик по строке открывает карточку заезда', cardOpen.ok ? { kind: cardOpen.card.kind, title: cardOpen.card.title } : cardOpen);
  if (!cardOpen.ok) throw new Error('карточка заезда: ' + cardOpen.reason);
  note(cardOpen.card.kind === 'reclamation' && cardOpen.card.title.includes('Заезд 2'), 'карточка рекламационного заезда — своя (Заезд 2 · по рекламации)', { title: cardOpen.card.title });
  note(cardOpen.card.text.includes('НП-ЗАЕЗД-1') && cardOpen.card.text.includes('НО-ЗАЕЗД-1'), 'у заезда свои накладные');
  note(cardOpen.card.text.includes('Смоук: фактический дефект') && cardOpen.card.text.includes('СМОУК-ВИЗИТ/1'), 'в карточке видны подробности рекламации');
  await shot(ws, '3-visit-card-reclamation');

  const siblings = await evaluate(
    ws,
    `const b = [...document.querySelectorAll('button')].filter(visible).find((x) => txt(x).includes('Заезд 1 · '));
     if (!b) return { ok: false, reason: 'кнопки другого заезда двигателя не найдены' };
     click(b);
     for (let i = 0; i < 20; i++) {
       const c = visitCardInfo();
       if (c && c.kind !== 'reclamation') return { ok: true, card: c };
       await wait(400);
     }
     return { ok: false, reason: 'карточка другого заезда не открылась' };`,
    40000,
  );
  note(siblings.ok, 'из карточки есть переход к другому заезду этого двигателя', siblings.ok ? { kind: siblings.card.kind, title: siblings.card.title } : siblings);

  try {
    const clicked = await evaluate(
      ws,
      `const b = [...document.querySelectorAll('button')].filter(visible).find((x) => txt(x).includes('Открыть карточку двигателя'));
       if (!b) return { ok: false, reason: 'кнопки «Открыть карточку двигателя» нет' };
       click(b);
       return { ok: true };`,
      20000,
    );
    if (clicked && clicked.ok === false) note(false, clicked.reason);
  } catch (e) {
    /* клик уводит на другую вкладку — контекст выполнения может закрыться; ждём снаружи */
  }
  await sleep(2500);
  let backToEngine = { ok: false, reason: 'карточка двигателя не открылась' };
  for (let i = 0; i < 30; i++) {
    try {
      const res = await evaluate(ws, `return { ok: Boolean(document.querySelector('[data-card-tab="main"]')) };`, 15000);
      if (res && res.ok) { backToEngine = { ok: true }; break; }
    } catch (e) {
      /* контекст ещё переезжает — пробуем снова */
    }
    await sleep(700);
  }
  note(backToEngine.ok, '«Открыть карточку двигателя» ведёт в карточку двигателя', backToEngine);
  await shot(ws, '4-engine-card');

  const cleanup = await evaluate(
    ws,
    `const res = await call(() => window.matrica.engineReclamations.save({
       engineId: ${JSON.stringify(fixture.engineId)},
       rows: [],
       clear: true,
       knownIds: [],
     }), 30000);
     return { ok: Boolean(res && res.ok) };`,
    60000,
  );
  note(cleanup.ok, 'фикстура убрана (очередь рекламации очищена)', cleanup);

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
