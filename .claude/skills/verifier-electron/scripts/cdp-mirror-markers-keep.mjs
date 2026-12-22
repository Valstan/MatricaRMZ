/**
 * CDP e2e-смоук: складское зеркало карточки изделия не теряет признаки при сохранении позиции.
 *
 * Находка 21.12.2026 (см. `docs/pending/product-mirror-lost-markers.md`): карточка позиции
 * номенклатуры заворачивала прежнюю спеку в `raw` (плоские признаки зеркала прятались) и
 * не присылала `directory_kind`/`directory_ref_id`, а сервер трактовал отсутствие поля как
 * «обнулить» ⇒ зеркало теряло признаки, срез «Продукция на заводе» пустел, кнопки выгрузки
 * гасли.
 *
 * Сценарий (живой стенд lane1): «Склад → Остатки» → строка изделия → её складская позиция →
 * «Сохранить». Ожидание: признаки зеркала на месте, а спека — плоская.
 *
 * Usage: MATRICA_CDP_PORT=9228 node .claude/skills/verifier-electron/scripts/cdp-mirror-markers-keep.mjs
 */
import http from 'node:http';
import { readdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..');
const PORT = Number(process.env.MATRICA_CDP_PORT || 9222);
const PRODUCT_NAME = process.env.MIRROR_PRODUCT_NAME || 'SMOKE-PRODUCT-508106';
/** id карточки изделия — по нему и живёт складское зеркало (id зеркала = id карточки). */
const CARD_ID = process.env.MIRROR_CARD_ID || '8251a725-eed7-4164-afc9-a35a10dbd164';

async function loadWS() {
  const d = join(ROOT, 'node_modules', '.pnpm');
  for (const c of readdirSync(d).filter((x) => x.startsWith('ws@'))) {
    const e = join(d, c, 'node_modules', 'ws', 'wrapper.mjs');
    if (existsSync(e)) { const m = await import(pathToFileURL(e).href); return m.default ?? m.WebSocket ?? m; }
  }
  throw new Error('no ws module in store');
}
const gj = (p) => new Promise((res, rej) => {
  const r = http.get({ host: '127.0.0.1', port: PORT, path: p }, (x) => {
    let d = ''; x.on('data', (c) => (d += c)); x.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
  });
  r.on('error', rej);
});
const WebSocket = await loadWS();
const page = (await gj('/json/list')).find((x) => x.type === 'page' && /^https?:/.test(x.url || ''));
if (!page) throw new Error('renderer target not found');
const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
let msgId = 0; const pending = new Map();
ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params) => new Promise((res, rej) => {
  const id = ++msgId;
  const t = setTimeout(() => { pending.delete(id); rej(new Error(`CDP timeout: ${method}`)); }, 30000);
  pending.set(id, (m) => { clearTimeout(t); res(m); });
  ws.send(JSON.stringify({ id, method, params }));
});
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error('eval: ' + (r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text));
  return r.result?.result?.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(expr, label, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await ev(expr)) return true; await sleep(300); }
  throw new Error('timeout: ' + label);
}
let failed = 0;
const step = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
async function gateWait(expr, name, timeout = 20000) {
  try { await waitFor(expr, name, timeout); step(name, true); return true; }
  catch { step(name, false, `не дождались за ${timeout / 1000} с`); return false; }
}
async function trustedClick(rect) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
}
const rectOf = (nodeExpr) => `(() => { const n=${nodeExpr}; if(!n) return null; n.scrollIntoView({block:'center'}); const r=n.getBoundingClientRect(); return r.width>0 ? { x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2) } : null; })()`;
const txt = (e) => `(${e}.textContent||'').replace(/\\s+/g,' ').trim()`;
const PANE = `(document.querySelector('.v3-tab-pane[data-pane-active="1"]') ?? document)`;

async function closeAllTabs() {
  for (let i = 0; i < 10 && (await ev(`document.querySelectorAll('.v3-tab-close').length`)); i++) {
    await ev(`(() => { const t=document.querySelector('.v3-tab-close'); if(!t) return false; t.click(); return true; })()`);
    await sleep(400);
    await ev(`(() => { for (const t of ['Не сохранять','Закрыть без сохранения','Выйти без сохранения','Да']) { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t); if (b) { b.click(); return true; } } return false; })()`);
    await sleep(400);
  }
}
async function openSection(group, section) {
  if (!(await ev(`!!document.querySelector('.v3-menu-overlay')`))) {
    await ev(`(() => { const el=document.elementFromPoint(75,17); const b=el && el.closest('button'); if (b) b.click(); return !!b; })()`);
    await sleep(1200);
  }
  await ev(`(() => { const ov=document.querySelector('.v3-menu-overlay'); if(!ov) return false; const b=[...ov.querySelectorAll('button')].find(x=>${txt('x')}.includes(${JSON.stringify(group)})); if (b && ${txt('b')}.startsWith('▸')) b.click(); return !!b; })()`);
  await sleep(800);
  const ok = await ev(`(() => { const ov=document.querySelector('.v3-menu-overlay'); if(!ov) return false; const b=[...ov.querySelectorAll('button')].find(x=>${txt('x')}.endsWith(${JSON.stringify(section)})); if (b) b.click(); return !!b; })()`);
  await sleep(1500);
  return ok;
}
async function clickVisible(nodeExpr) {
  const rect = await ev(rectOf(nodeExpr));
  if (rect) await trustedClick(rect);
  return !!rect;
}

// ── 0. Логин и чистые вкладки.
if (!(await ev(`window.matrica.auth.status().then(s => !!s.loggedIn)`))) {
  await waitFor(`[...document.querySelectorAll('input')].some(i => i.type === 'password')`, 'login form');
  await ev(`(() => {
    const inputs = [...document.querySelectorAll('input')];
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    const login = inputs.find(i => i.type === 'text'), pass = inputs.find(i => i.type === 'password');
    set.call(login, 'verify'); login.dispatchEvent(new Event('input', { bubbles: true }));
    set.call(pass, 'verify123'); pass.dispatchEvent(new Event('input', { bubbles: true }));
    [...document.querySelectorAll('button')].find(b => b.textContent.includes('Войти')).click();
    return true;
  })()`);
  await waitFor(`window.matrica.auth.status().then(s => !!s.loggedIn)`, 'logged in');
}
await sleep(1500);
await ev(`(() => { for (const t of ['За работу!','Позже']) { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t); if (b) b.click(); } return true; })()`);
await waitFor(`!!document.querySelector('.v3-tab-strip')`, 'v3 shell');
await closeAllTabs();

// ── 1. Состояние зеркала на СЕРВЕРЕ ДО сохранения (по id — путь REST).
const before = await ev(`(async () => {
  const l = await window.matrica.warehouse.nomenclatureList({ id: ${JSON.stringify(CARD_ID)}, limit: 5 }).catch(() => null);
  const row = (l?.rows ?? [])[0];
  if (!row) return null;
  return { id: String(row.id), name: String(row.name ?? ''), directoryKind: String(row.directoryKind ?? ''), directoryRefId: String(row.directoryRefId ?? ''), specJson: String(row.specJson ?? ''), updatedAt: Number(row.updatedAt ?? 0) };
})()`);
step('зеркало прочитано с сервера', !!before, before ? `id=${before.id.slice(0, 8)} directoryKind="${before.directoryKind}" spec=${before.specJson.slice(0, 70)}` : '');
// Если спека легла вложенной (как после старой правки) — сохранение обязано её развернуть.
// Это НЕ критерий: на здоровой стенде спека плоская, и тогда разворачивать нечего.
// Подготовка (вложенная форма) — отдельным шагом прогона, перед этим смоуком.
console.log(`   спека перед сохранением: ${before?.specJson?.includes('"raw"') ? 'вложенная (разворачиваем)' : 'плоская (проверяем сохранность)'}`);

// ── 2. «Склад → Остатки»: строка изделия → её складская позиция.
if (!(await openSection('Склад', 'Остатки'))) step('пункт «Остатки» найден', false);
const SEARCH = `[...${PANE}.querySelectorAll('input')].find(i => (i.placeholder||'').startsWith('Поиск по складу'))`;
if (!(await gateWait(`!!${SEARCH}`, 'список остатков открыт'))) { ws.close(); process.exit(1); }
await ev(`(() => { const i=${SEARCH}; const set=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set; set.call(i, ${JSON.stringify(PRODUCT_NAME)}); i.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
await sleep(1200);
const ROW = `[...${PANE}.querySelectorAll('tbody tr')].find(tr => ${txt('tr')}.includes(${JSON.stringify(PRODUCT_NAME)}))`;
if (!(await gateWait(`!!${ROW}`, 'строка изделия в остатках', 30000))) { ws.close(); process.exit(1); }
step('строка изделия найдена в остатках', true, (await ev(`${txt(ROW)}`)).slice(0, 90));

// Панель карточки — та, где есть «Наименование» (не панель списка, открытая рядом).
const CARD = `([...document.querySelectorAll('.v3-tab-pane')].find(p => (p.textContent||'').includes('Наименование')) ?? document)`;
// Кнопка позиции в строке — открывает карточку позиции номенклатуры.
const POS_BTN = `${ROW}.querySelector('button')`;
const TAB_CARD = `[...document.querySelectorAll('.v3-tab-strip button')].some(b=>/Карточка номенклатуры/.test(b.textContent))`;
const NAME_FILLED = `(() => { const p=${CARD}; return [...p.querySelectorAll('input')].some(i => i.type !== 'checkbox' && String(i.value||'').trim().length > 0); })()`;
// Карточка позиции грузится по сети; на перезапущенном клиенте первый открываемый раз она
// может не доехать (секции грузятся параллельно, статус остаётся «Загрузка...»).
// Тогда закрываем вкладку и открываем заново.
let opened = false;
let nameInCard = '';
for (let attempt = 1; attempt <= 3; attempt++) {
  await ev(`(() => { const b=${POS_BTN}; if(!b) return false; b.click(); return true; })()`);
  if (!(await gateWait(TAB_CARD, `вкладка «Карточка номенклатуры» открыта (попытка ${attempt})`, 20000))) break;
  opened = true;
  const filled = await gateWait(NAME_FILLED, `карточка позиции загрузила поля (попытка ${attempt})`, 20000);
  if (filled) {
    nameInCard = await ev(`(() => {
      const p = ${CARD};
      const text = [...p.querySelectorAll('input')].filter(i => i.type !== 'checkbox').map(i => String(i.value || '').trim()).filter(Boolean)[0] || '';
      return text.slice(0, 60);
    })()`);
    break;
  }
  console.log(`   попытка ${attempt}: карточка не догрузилась — переоткрываем`);
  await closeAllTabs();
  await sleep(800);
}
step('карточка складской позиции открыта', opened, '');
step('в карточке позиции есть наименование', !!nameInCard, nameInCard);
if (!nameInCard) { ws.close(); process.exit(1); }

// ── 3. Сохранить позицию — как оператор (кнопка в панели карточки).
const SAVE = `[...${CARD}.querySelectorAll('button')].find(b => ${txt('b')} === 'Сохранить')`;
if (!(await gateWait(`!!${SAVE}`, 'кнопка «Сохранить» есть', 20000))) { ws.close(); process.exit(1); }
await clickVisible(SAVE);
await ev(`(() => { const b=[...${CARD}.querySelectorAll('button')].find(x => (x.textContent||'').trim() === 'Сохранить'); if(!b) return false; b.click(); return true; })()`);
// Критерий — сам сервер: строка обновилась (updatedAt) и признаки целы.
const saved = await gateWait(`(async () => {
  const l = await window.matrica.warehouse.nomenclatureList({ id: ${JSON.stringify(CARD_ID)}, limit: 5 }).catch(() => null);
  const row = (l?.rows ?? [])[0];
  if (!row) return false;
  return Number(row.updatedAt ?? 0) > Number(${JSON.stringify(String(before?.updatedAt ?? 0))});
})()`, 'сервер принял запись позиции (updatedAt вырос)', 30000);
const status = await ev(`(() => { const t=document.body.textContent||''; const m=t.match(/(Сохранено|Ошибка[^\\\\n]{0,120})/); return m ? m[1] : ''; })()`);
// Критерий — сервер: он принял запись позиции. Текст подсказки — справочный (он может
// не попасть в body: подсказка живёт во всплывающем слое).
step('позиция сохранена', saved, status || 'запись принята сервером (updatedAt вырос)');

// ── 4. Состояние зеркала на СЕРВЕРЕ ПОСЛЕ сохранения.
await sleep(800);
const after = await ev(`(async () => {
  const l = await window.matrica.warehouse.nomenclatureList({ id: ${JSON.stringify(CARD_ID)}, limit: 5 }).catch(() => null);
  const row = (l?.rows ?? [])[0];
  if (!row) return null;
  return { directoryKind: String(row.directoryKind ?? ''), directoryRefId: String(row.directoryRefId ?? ''), specJson: String(row.specJson ?? '') };
})()`);
step('признаки зеркала на месте после сохранения', !!after && after.directoryKind === 'product' && after.directoryRefId === CARD_ID, after ? `directoryKind="${after.directoryKind}" directoryRefId="${after.directoryRefId}"` : 'строки нет');
step('спека зеркала плоская (без обёртки raw)', !!after && !after.specJson.includes('"raw"'), after ? after.specJson.slice(0, 90) : '');

console.log(failed ? `\n${failed} проверок упало` : '\nвсе проверки зелёные');
ws.close();
process.exit(failed ? 1 : 0);
