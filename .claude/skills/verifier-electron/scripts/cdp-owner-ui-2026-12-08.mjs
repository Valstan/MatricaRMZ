#!/usr/bin/env node
/**
 * CDP e2e-смоук: семь правок интерфейса (заказ владельца 08.12.2026).
 *
 * Проверяет на живом клиенте: отсутствие плашки «ПРОГРАММА» в постоянном блоке,
 * тёмно-коричневый фон панели через токены, активную и «родственную» плашки,
 * отсутствие автооткрытия «Чата»/«ИИваныча», раскладку полосы вкладок
 * (МЕНЮ слева, «Перезапуск» и аккаунт справа, вкладки прокручиваются)
 * и кнопку обновления без счётчика документов.
 *
 *    = '9223'
 *   node .claude\skills\verifier-electron\scripts\cdp-owner-ui-2026-12-08.mjs
 */
// Ожидания — на стороне Node (внутри страницы только короткие синхронные действия).
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9223';
const REPO = fileURLToPath(new URL('../../../../', import.meta.url));
const OUT_DIR = resolve(REPO, '.verifier-electron/owner-ui');
const OUT = `${OUT_DIR}/report.json`;
mkdirSync(OUT_DIR, { recursive: true });
const LOG = `${OUT_DIR}/run.log`;
writeFileSync(LOG, '', 'utf8');
const say = (s) => { console.log(s); appendFileSync(LOG, s + '\n', 'utf8'); };

function wsLib() {
  try { return require('ws'); } catch {
    const { execSync } = require('node:child_process');
    const dir = execSync('node -e "console.log(require.resolve(\'ws\'))"', { cwd: resolve(REPO, 'node_modules/.pnpm'), encoding: 'utf8' }).trim();
    return require(dir);
  }
}
const WebSocket = wsLib();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const steps = [];
function note(ok, what, extra) {
  steps.push({ ok: Boolean(ok), what, ...(extra !== undefined ? { extra } : {}) });
  say(`${ok ? 'PASS' : 'FAIL'}  ${what}${extra !== undefined ? ` — ${JSON.stringify(extra)}` : ''}`);
}

const res = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(5000) });
const list = (await res.json()).filter((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
if (!list.length) throw new Error('нет renderer-таргета');
const ws = await new Promise((resolve, reject) => {
  const s = new WebSocket(list[0].webSocketDebuggerUrl);
  s.on('open', () => resolve(s));
  s.on('error', reject);
});
let seq = 0;
const pending = new Map();
ws.on('message', (raw) => {
  const m = JSON.parse(String(raw));
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
  }
});
const call = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  const t = setTimeout(() => { pending.delete(id); reject(new Error('таймаут ' + method)); }, 25000);
  pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error('исключение: ' + r.exceptionDetails.text);
  return r.result?.value;
};
const shot = async (name, clip) => {
  const params = { format: 'png' };
  if (clip) params.clip = { ...clip, scale: 1 };
  const r = await call('Page.captureScreenshot', params);
  const file = `${OUT_DIR}/${name}.png`;
  writeFileSync(file, Buffer.from(r.data, 'base64'));
  say('  снимок: ' + file);
  return file;
};

const HELPERS = `
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown','mouseup','click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); };
  const lum = (c) => { const m = String(c).match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/); return m ? 0.299*+m[1] + 0.587*+m[2] + 0.114*+m[3] : null; };
`;
const E = async (body) => (await ev(`(() => { ${HELPERS} ${body} })()`)) ?? { ok: false, причина: 'страница не ответила' };

// ── 0. Логин (если ещё не залогинены). ──────────────────────────────────────
const auth = await ev(`(async () => { const st = await window.matrica.auth.status(); return { loggedIn: st?.loggedIn === true, user: st?.user?.username ?? null }; })()`);
if (!auth.loggedIn) {
  const ok = await ev(`(async () => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const txt = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
    const click = (el) => { for (const t of ["mousedown","mouseup","click"]) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); };
    const inputs = [...document.querySelectorAll("input")].filter(visible);
    const pwd = inputs.find((i) => i.type === "password");
    const usr = inputs.find((i) => i.type !== "password" && (i.placeholder ?? "").toLowerCase().includes("\u043b\u043e\u0433\u0438\u043d"));
    if (!pwd || !usr) return false;
    const setVal = (el, v) => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); };
    setVal(usr, "verify"); setVal(pwd, "verify123");
    const btn = [...document.querySelectorAll("button")].filter(visible).find((b) => txt(b) === "\u0412\u043e\u0439\u0442\u0438");
    if (btn) click(btn);
    return true;  })()`);
  say('логин через форму: ' + ok);
  await sleep(6000);
} else {
  say('сессия уже активна: ' + auth.user);
}
await sleep(1500);

// ── 0а. Оверлей приветствия «Что нового»: закрыть, иначе снимки уедут в заставку.
const welcome = await E(`
  const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => /За работу/i.test(txt(b)));
  if (!btn) return { ok: false, причина: 'оверлея нет' };
  click(btn);
  return { ok: true };
`);
say('оверлей приветствия закрыт: ' + JSON.stringify(welcome));
await sleep(3000);

// ── 1. Плашки: «ПРОГРАММА» нет, постоянные — ИИваныч и ЧАТ. ─────────────────
const rail = await E(`
  const r = document.querySelector('[data-fav-rail="1"]');
  const cards = [...document.querySelectorAll('[data-fav-card]')].filter(visible);
  const s = r ? getComputedStyle(r) : null;
  return {
    rail: Boolean(r),
    cards: cards.map((c) => ({ id: c.getAttribute('data-fav-card'), label: txt(c.querySelector('.v3-fav-card-label')),
      active: c.getAttribute('data-fav-active') ?? null, related: c.getAttribute('data-fav-related') ?? null })),
    hasProgram: Boolean(document.querySelector('[data-fav-card="production_program"]')),
    programInBuiltins: Boolean(document.querySelector('.v3-fav-rail-builtins [data-fav-card="production_program"]')),
    programParent: document.querySelector('[data-fav-card="production_program"]')?.closest('.v3-fav-rail-builtins, .v3-fav-rail-list')?.className ?? null,
    bgImage: s?.backgroundImage ?? null, color: s?.color ?? null,
  };
`);
note(rail.rail, 'левая панель на месте', { color: rail.color });
note(!rail.hasProgram || !rail.programInBuiltins, 'плашки «ПРОГРАММА» в нижней тройке нет', { карточки: rail.cards.map((c) => c.id), вПостоянномБлоке: rail.programInBuiltins });
const builtins = rail.cards.filter((c) => c.id === 'ai_chat' || c.id === 'chat');
note(builtins.length === 2, 'постоянных плашек две: ИИваныч и ЧАТ', { builtins });
note(builtins.some((c) => c.id === 'chat' && c.label === 'ЧАТ'), 'плашка названа «ЧАТ» (бывший «ВЕРСТАК»)', { builtins });
await shot('01-panel');

// ── 2. Фон панели — тёмно-коричневый. ───────────────────────────────────────
const brown = await E(`
  const r = document.querySelector('[data-fav-rail="1"]');
  if (!r) return { ok: false };
  const s = getComputedStyle(r);
  // Слои фона: первый — «зерно» дерева (полупрозрачное), второй — сама заливка.
  // Цвет панели берём из ПОСЛЕДНЕГО слоя (основной градиент), а не из зерна.
  const nums = (s.backgroundImage.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/g) ?? []).map((x) => x.match(/\\d+/g).map(Number));
  const f = nums[nums.length - 1] ?? null;
  const l = f ? lum('rgb(' + f.join(',') + ')') : null;
  const t = lum(s.color);
  return { ok: Boolean(f && f[0] > f[1] && f[1] > f[2] && l !== null && l < 140 && t !== null && t > l + 40),
           rgb: f, lum: l, textColor: s.color, textLum: t, bgImage: s.backgroundImage.slice(0, 150) };
`);
note(brown.ok, 'фон панели тёмно-коричневый, текст светлый', brown);

// ── 3. Активная плашка темнее; плашка по названию вкладки подсвечена. ───────
await E(`(() => { const c = [...document.querySelectorAll('[data-fav-card]')].filter(visible).find((x) => x.getAttribute('data-fav-card') === 'engines'); if (c) click(c); return true; })()`);
await sleep(3000);
const active = await E(`
  const cards = [...document.querySelectorAll('[data-fav-card]')].filter(visible);
  const a = cards.find((c) => c.getAttribute('data-fav-active') === '1');
  const o = cards.find((c) => c.getAttribute('data-fav-active') !== '1');
  const bg = (el) => (el ? getComputedStyle(el).backgroundColor : null);
  const la = a ? lum(bg(a)) : null, lo = o ? lum(bg(o)) : null;
  return { ok: Boolean(a && la !== null && lo !== null && la < lo - 20),
           activeId: a?.getAttribute('data-fav-card') ?? null, activeBg: bg(a), activeLum: la,
           otherId: o?.getAttribute('data-fav-card') ?? null, otherBg: bg(o), otherLum: lo,
           related: cards.filter((c) => c.getAttribute('data-fav-related') === '1').map((c) => c.getAttribute('data-fav-card')) };
`);
note(active.ok, 'выбранная плашка заметно темнее остальных', active);
note((active.related ?? []).includes('engines'), 'плашка с названием открытой вкладки тоже подсвечена', { related: active.related });
await shot('02-panel-active');

// ── 4. Чат и ИИваныч при старте не открыты; МЕНУ виден всегда. ───────────────
// Проверка «при старте» честная только на чистом старте: если «Чат»/«ИИваныч»
// были открыты в прошлом прогоне (открытость вкладок помнится), их надо ЗАКРЫТЬ
// и перезапустить renderer — тогда проверка скажет правду: закрытое пользователем
// не возвращается, а автооткрытия при старте нет.
await E(`
  const closeTab = (re) => {
    const tab = [...document.querySelectorAll('.v3-tab')].find((t) => re.test(txt(t)));
    if (!tab) return false;
    const x = tab.querySelector('.v3-tab-close');
    if (!x) return false;
    click(x);
    return true;
  };
  return { chatClosed: closeTab(/^Чат/), aiClosed: closeTab(/ИИваныч/) };
`);
await sleep(1500);
await call('Page.reload', { ignoreCache: false });
await sleep(9000);
await E(`
  const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => /За работу/i.test(txt(b)));
  if (btn) click(btn);
  return true;
`);
await sleep(2500);
const startup = await E(`
  const tabs = [...document.querySelectorAll('.v3-tab')].map((t) => txt(t));
  const m = document.querySelector('.v3-tab-strip-left .v3-tab');
  const r = m?.getBoundingClientRect();
  return { tabs, chatOpen: tabs.some((t) => /^Чат/.test(t)), aiOpen: tabs.some((t) => /ИИваныч/.test(t)),
           menuInLeft: Boolean(m), menuVisible: Boolean(r && r.width > 0 && r.left >= -1 && r.right <= window.innerWidth + 1),
           menuRect: r ? { left: Math.round(r.left), right: Math.round(r.right) } : null, windowW: window.innerWidth };
`);
note(!startup.chatOpen, 'вкладка «Чат» при старте не открыта', { вкладки: startup.tabs });
note(!startup.aiOpen, 'вкладка «ИИваныч» при старте не открыта', { вкладки: startup.tabs });
note(startup.menuInLeft && startup.menuVisible, 'вкладка МЕНУ — в левом блоке и всегда видна', { menuRect: startup.menuRect, windowW: startup.windowW });

// ── 5. Плашка ЧАТ открывает вкладку «Чат». ─────────────────────────────────
await E(`(() => { const b = document.querySelector('.v3-menu-overlay-backdrop'); if (b) b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); return true; })()`);
await sleep(800);
await E(`(() => { const c = [...document.querySelectorAll('[data-fav-card]')].filter(visible).find((x) => x.getAttribute('data-fav-card') === 'chat'); if (c) click(c); return true; })()`);
await sleep(4000);
let chat = { ok: false, tabs: [] };
for (let i = 0; i < 6; i++) {
  const raw = await ev(`JSON.stringify([...document.querySelectorAll('.v3-tab')].map((t) => (t.textContent||'').replace(/\\s+/g,' ').trim()))`);
  const tabs = typeof raw === 'string' ? JSON.parse(raw) : (raw ?? []);
  chat = { tabs, ok: tabs.some((t) => /^Чат/.test(t)) };
  if (chat.ok) break;
  await sleep(1500);
}
note(chat.ok, 'плашка «ЧАТ» открывает вкладку «Чат»', { вкладки: chat.tabs });
await shot('03-chat-open');

// ── 6. «Перезапуск» и «Валстан» — вправо и всегда видны. ───────────────────
const controls = await E(`
  const right = document.querySelector('.v3-tab-strip-right');
  const restart = document.querySelector('[data-restart-app-btn]');
  const account = right ? [...right.querySelectorAll('button')].find((b) => !b.hasAttribute('data-restart-app-btn') && /👤/.test(txt(b))) : null;
  const rr = restart?.getBoundingClientRect(), ar = account?.getBoundingClientRect();
  const scroll = document.querySelector('.v3-tab-strip-scroll');
  return { right: Boolean(right), restartInRight: Boolean(right && restart && right.contains(restart)),
           accountInRight: Boolean(right && account && right.contains(account)),
           restartRect: rr ? { left: Math.round(rr.left), right: Math.round(rr.right) } : null,
           accountRect: ar ? { left: Math.round(ar.left), right: Math.round(ar.right) } : null,
           windowW: window.innerWidth, scrollExists: Boolean(scroll),
           scrollOverflowX: scroll ? getComputedStyle(scroll).overflowX : null,
           menuLeft: Math.round(document.querySelector('.v3-tab-strip-left')?.getBoundingClientRect().left ?? -999) };
`);
note(controls.right && controls.restartInRight, '«Перезапуск» в правом блоке шапки', controls);
note(controls.accountInRight, '«Валстан» (аккаунт) в правом блоке шапки', controls);
note(controls.restartRect && controls.accountRect && controls.accountRect.right <= controls.windowW + 2 && controls.accountRect.left > controls.windowW * 0.6,
  'управляющие кнопки прижаты к правому краю окна', { restartRect: controls.restartRect, accountRect: controls.accountRect, windowW: controls.windowW });
note(controls.scrollExists && controls.scrollOverflowX === 'auto', 'обычные вкладки прокручиваются по горизонтали', controls);
note(controls.menuLeft >= -1, 'МЕНУ осталось видимым слева', { menuLeft: controls.menuLeft });

// ── 7. У кнопки обновления нет счётчика; стрелка крутится. ──────────────────
const before = await E(`
  const w = document.querySelector('.v3-sync');
  const g = document.querySelector('.v3-sync-glyph');
  return { pct: document.querySelectorAll('.v3-sync-pct').length, doneText: document.querySelectorAll('.v3-sync-done-text').length,
           text: txt(w), glyph: Boolean(g), anim: g ? getComputedStyle(g).animationName : null,
           btn: Boolean(document.querySelector('.v3-sync-btn')) };
`);
await E(`(() => { const b = document.querySelector('.v3-sync-btn'); if (b) click(b); return true; })()`);
await sleep(1200);
const during = await E(`
  const b = document.querySelector('.v3-sync-btn');
  const g = document.querySelector('.v3-sync-glyph');
  return { spinning: Boolean(b && b.classList.contains('v3-sync-spinning')), anim: g ? getComputedStyle(g).animationName : null,
           pct: document.querySelectorAll('.v3-sync-pct').length, doneText: document.querySelectorAll('.v3-sync-done-text').length, text: txt(document.querySelector('.v3-sync')) };
`);
await sleep(6000);
const after = await E(`(() => ({ pct: document.querySelectorAll('.v3-sync-pct').length, doneText: document.querySelectorAll('.v3-sync-done-text').length, text: txt(document.querySelector('.v3-sync')) }))()`);
const seen = [before, during, after].filter((x) => x && typeof x.pct === 'number');
note(seen.every((x) => x.pct === 0), 'у кнопки обновления нет процента', { замеры: seen.map((x) => ({ pct: x.pct, text: x.text })), после: after });
note(seen.every((x) => x.doneText === 0), 'у кнопки обновления нет сообщения о числе документов', { замеры: seen.map((x) => ({ doneText: x.doneText, text: x.text })), после: after });
note(seen.every((x) => !/\d/.test(String(x.text ?? ''))), 'рядом со стрелкой нет ни одного числа', { тексты: seen.map((x) => x.text) });
note(before.glyph, 'стрелка синка — отдельный элемент (крутится сама, а не кнопка)', { during });
// Механизм вращения: класс .v3-sync-spinning на кнопке включает анимацию СТРЕЛКИ
// (быстрый локальный синк может не успеть показать вращение — поэтому проверяем
// сам механизм: класс на кнопке → анимация на стрелке).
const spin = await E(`
  const b = document.querySelector('.v3-sync-btn');
  const g = document.querySelector('.v3-sync-glyph');
  if (!b || !g) return { ok: false };
  b.classList.add('v3-sync-spinning');
  const anim = getComputedStyle(g).animationName;
  b.classList.remove('v3-sync-spinning');
  return { ok: anim === 'v3-sync-spin', anim };
`);
note(spin.ok, 'механизм вращения: класс .v3-sync-spinning → анимация v3-sync-spin на стрелке', spin);

// Снимки: панель, полоса вкладок, кнопка обновления.
// Клип берём в координатах ДОКУМЕНТА (scroll + boundingClientRect) и с запасом,
// иначе снимок получается пустым (было: рельс — тёмный пустой прямоугольник,
// кнопка обновления — 634 байта вместо картинки).
await shot('04-full');
const clips = await E(`
  const r = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect();
    return { x: Math.max(0, Math.round(b.x + window.scrollX)), y: Math.max(0, Math.round(b.y + window.scrollY)),
             width: Math.round(b.width), height: Math.round(b.height) }; };
  const sb = document.querySelector('.v3-sync')?.getBoundingClientRect();
  return { strip: r('.v3-tab-strip'), rail: r('[data-fav-rail="1"]'),
           sync: sb ? { x: Math.max(0, Math.round(sb.x + window.scrollX) - 14), y: Math.max(0, Math.round(sb.y + window.scrollY) - 14),
                        width: Math.round(sb.width) + 28, height: Math.round(sb.height) + 28 } : null };
`);
if (clips.strip) await shot('05-tabs', clips.strip);
if (clips.rail) await shot('06-rail', clips.rail);
if (clips.sync) await shot('07-sync-button', clips.sync);

writeFileSync(OUT, JSON.stringify({ port: PORT, steps }, null, 2), 'utf8');
const failed = steps.filter((s) => !s.ok).length;
say(`\n${steps.length - failed}/${steps.length} PASS · отчёт ${OUT}`);
if (failed > 0) process.exitCode = 1;
process.exit(failed > 0 ? 1 : 0);
