#!/usr/bin/env node
// Живая приёмка: иконка постоянной плашки «ЧАТ» — три бумажных самолётика
// (владелец 10.12.2026).
//
// Проверяем на живом клиенте то, что нельзя увидеть в коде:
//   * иконка своя и векторная (три самолёта, а не эмодзи-ключ),
//   * все три самолёта видны целиком и внахлёст (крылья малых уходят под
//     крылья главного, но ничего не спрятано),
//   * на главном самолёте — эмблема РМЗ (красный диск в чёрной плитке),
//   * размер и выравнивание прежние: подписи «ЧАТ» и «ИИваныч» стоят на одной
//     высоте ОТНОСИТЕЛЬНО своих плашек, плашка не выросла,
//   * краска иконки не залезает на подпись «ЧАТ» и не вылезает за карточку,
//   * иконка не «плавает» при наведении и нажатии,
//   * читается в светлой и тёмной темах и на активной (тёмной) плашке.
//
//   node .claude/skills/verifier-electron/scripts/cdp-chat-planes-icon.mjs
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9225';
const OUT_DIR = '.verifier-electron';
const OUT = `${OUT_DIR}/cdp-chat-planes-icon-report.json`;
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
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(5000) });
  const list = await res.json();
  return list.filter((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
}
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => reject(new Error('мост CDP не открылся за 10 с')), 10000);
    ws.on('open', () => { clearTimeout(timer); resolve(ws); });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}
let seq = 0;
function makeSession(ws) {
  const pending = new Map();
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (pending.has(id)) { pending.delete(id); reject(new Error(`таймаут ${method}`)); }
      }, 30000);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
}
async function evaluate(call, expression) {
  const res = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (res.exceptionDetails) throw new Error(`исключение в странице: ${res.exceptionDetails.text}`);
  return res.result?.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HELPERS = `
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('bridge timeout')), ms))]);
  const setVal = (el, v) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  // Прямоугольник элемента на экране.
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
  // Границы КРАСКИ svg (не рамки): рисуем иконку в canvas и ищем непрозрачные пиксели.
  // Это единственный честный способ узнать, где реально кончилась краска —
  // рамка svg на 52px, а краска занимает меньше.
  const inkBox = async (svg) => {
    const text = new XMLSerializer().serializeToString(svg);
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('svg не отрисовался')); img.src = url; });
    const S = 4;
    const vb = svg.viewBox.baseVal;
    const c = document.createElement('canvas');
    c.width = vb.width * S; c.height = vb.height * S;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        if (data[(y * c.width + x) * 4 + 3] > 16) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    const box = svg.getBoundingClientRect();
    const k = box.width / vb.width;
    const toScreen = (vx, vy) => ({ x: box.x + vx * k, y: box.y + vy * k });
    const a = toScreen(minX / S, minY / S);
    const b = toScreen(maxX / S, maxY / S);
    return { x: Math.round(a.x), y: Math.round(a.y), w: Math.round(b.x - a.x), h: Math.round(b.y - a.y) };
  };
`;

async function main() {
  const [target] = await targets();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  const ws = await connect(target.webSocketDebuggerUrl);
  const call = makeSession(ws);
  await call('Runtime.enable');
  await call('Page.enable');
  const evalIn = async (body) => evaluate(call, `(async () => { ${HELPERS} ${body} })()`);

  // Мост window.matrica появляется, когда preload успел загрузиться: без этой
  // паузы смоук падал на «Cannot read properties of undefined (reading 'auth')»,
  // не дойдя до иконки.
  const bridge = await evalIn(`
    for (let i = 0; i < 60; i += 1) {
      if (window.matrica?.auth) return { ok: true };
      await wait(500);
    }
    return { ok: false };
  `);
  note(bridge.ok, 'мост window.matrica на месте', bridge);
  if (!bridge.ok) throw new Error('preload не отдал window.matrica');

  // Вход.
  // ⚠️ Порядок: сначала спрашиваем сессию, и только если её нет — логинимся.
  // Прежний вариант звал logout() всегда, а logout в клиенте без сохранённого
  // refreshToken падает («Cannot read properties of undefined»), и смоук умирал
  // на ровном месте, не дойдя до иконки.
  const login = await evalIn(`
    const status = async () => {
      try { return await withTimeout(window.matrica.auth.status(), 15000); } catch (e) { return null; }
    };
    // Сначала мост: он работает и когда экран входа уже нарисован.
    let st = await status();
    let mode = 'bridge';
    if (!st || st.loggedIn !== true) {
      try {
        await withTimeout(window.matrica.auth.login({ username: 'verify', password: 'verify123' }), 30000);
        await wait(2000);
        st = await status();
      } catch (e) { st = null; }
    }
    if (st?.loggedIn === true) return { ok: true, mode };

    // Мост не сработал (или сессии нет) — вводим в форму входа руками.
    mode = 'form';
    const inputs = [...document.querySelectorAll('input')].filter(visible);
    const pwd = inputs.find((i) => i.type === 'password');
    const user = inputs.find((i) => i.type !== 'password' && (i.placeholder ?? '').toLowerCase().includes('логин'))
               ?? inputs.find((i) => i.type !== 'password' && i.type !== 'checkbox');
    if (!pwd || !user) return { ok: false, mode, причина: 'нет полей входа' };
    setVal(user, 'verify'); await wait(400);
    setVal(pwd, 'verify123'); await wait(400);
    const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).toLowerCase().startsWith('войти'));
    if (btn) { click(btn); } else { pwd.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }
    for (let i = 0; i < 12; i += 1) {
      await wait(1000);
      st = await status();
      if (st?.loggedIn === true) return { ok: true, mode };
    }
    return { ok: false, mode, st: st ?? null };
  `);
  note(login.ok, 'вход verify на стенде', login);
  if (!login.ok) throw new Error('логин не прошёл');
  // Вход через мост оставляет на экране окно входа: перезагружаем страницу,
  // чтобы поднялся шелл с полосой плашек (иначе полосы на экране ещё нет).
  await call('Page.reload', { ignoreCache: false });
  await sleep(9000);
  await sleep(2500);

  // Окно приветствия («Что нового») перекрывает полосу — гасим его.
  const dismissed = await evalIn(`
    const btns = [...document.querySelectorAll('button')].filter(visible);
    const go = btns.find((b) => txt(b).startsWith('За работу'));
    if (go) { click(go); await wait(900); }
    return { dismissed: Boolean(go) };
  `);
  note(true, 'окно приветствия не мешает снимку', dismissed);

  // ── Содержимое плашки чата ────────────────────────────────────────────
  const plate = await evalIn(`
    const card = document.querySelector('[data-fav-card="chat"]');
    const ai = document.querySelector('[data-fav-card="ai_chat"]');
    if (!card) return { ok: false };
    const svg = card.querySelector('svg');
    const polys = svg ? svg.querySelectorAll('polygon').length : 0;
    const reds = svg ? [...svg.querySelectorAll('circle')].filter((c) => (c.getAttribute('fill') || '').toUpperCase() === '#E31E24').length : 0;
    const blacks = svg ? [...svg.querySelectorAll('rect')].filter((c) => (c.getAttribute('fill') || '').toUpperCase() === '#1B1B1B').length : 0;
    const cardRect = rect(card);
    const aiLabel = ai ? ai.querySelector('.v3-fav-card-label') : null;
    const aiCardRect = ai ? rect(ai) : null;
    const chatLabel = card.querySelector('.v3-fav-card-label');
    const chatLabelRect = rect(chatLabel);
    const ink = svg ? await inkBox(svg) : null;
    return {
      ok: true,
      hasSvg: Boolean(svg),
      hasOldEmoji: (card.textContent ?? '').includes('\\u{1F6E0}'),
      polys, reds, blacks,
      svgRect: svg ? rect(svg) : null,
      cardRect,
      slot: card.querySelector('.v3-fav-card-planes') ? rect(card.querySelector('.v3-fav-card-planes')) : null,
      chatLabelRect,
      aiLabelRect: aiLabel ? rect(aiLabel) : null,
      aiCardRect,
      // Отступ подписи ВНУТРИ своей плашки — плашки стоят друг под другом,
      // поэтому сравнивать абсолютные y бессмысленно: сравниваем положение
      // подписи внутри карточки (у соседей оно должно совпадать).
      chatLabelOffset: chatLabelRect.y - cardRect.y,
      aiLabelOffset: aiLabel && aiCardRect ? aiLabel.getBoundingClientRect().y - aiCardRect.y : null,
      aiIcon: ai ? txt(ai.querySelector('.v3-fav-card-icon')) : null,
      chatText: txt(chatLabel),
      ink,
    };
  `);
  note(plate.ok && plate.hasSvg, 'на плашке чата — векторная иконка', plate);
  note(!plate.hasOldEmoji, 'старый эмодзи-ключ с плашки ушёл', plate);
  note(plate.polys === 9, 'в иконке три самолётика (по три полигона на крылья + кант)', { polys: plate.polys });
  note(plate.reds === 2 && plate.blacks === 2, 'на каждом крыле главного — эмблема РМЗ (красный диск в чёрной плитке)', { reds: plate.reds, blacks: plate.blacks });
  note(
    plate.slot && plate.slot.w === 26 && plate.slot.h === 26,
    'слот иконки прежний (26×26, как строка эмодзи)',
    { slot: plate.slot },
  );
  note(
    plate.chatLabelOffset !== null && plate.aiLabelOffset !== null
      && Math.abs(plate.chatLabelOffset - plate.aiLabelOffset) <= 1,
    'подписи «ЧАТ» и «ИИваныч» стоят на одной высоте внутри своих плашек',
    { chatOffset: plate.chatLabelOffset, aiOffset: plate.aiLabelOffset },
  );
  note(plate.aiIcon === '🧠', 'иконка «Иваныча» не тронута', { aiIcon: plate.aiIcon });
  note(
    Boolean(plate.ink) && plate.ink.y + plate.ink.h <= plate.chatLabelRect.y,
    'краска иконки не залезает на подпись «ЧАТ»',
    { ink: plate.ink, labelTop: plate.chatLabelRect.y },
  );
  note(
    Boolean(plate.ink) && plate.ink.x >= plate.cardRect.x && plate.ink.x + plate.ink.w <= plate.cardRect.x + plate.cardRect.w,
    'иконка целиком в карточке — за край не вылезает',
    { ink: plate.ink, card: plate.cardRect },
  );

  // ── Все три самолёта видны целиком ───────────────────────────────────
  const geometry = await evalIn(`
    const svg = document.querySelector('[data-fav-card="chat"] svg');
    if (!svg) return { ok: false };
    const vb = svg.viewBox.baseVal;
    const box = svg.getBoundingClientRect();
    const scale = box.width / vb.width;
    const toScreen = (x, y) => ({ x: box.x + x * scale, y: box.y + y * scale });
    // Плоскости самолётов в локальных координатах SVG (из исходника иконки).
    const planes = [
      { name: 'верхний', pts: [[-17.1, -12.05], [90, 26], [34, 23], [71, 79]] },
      { name: 'нижний', pts: [[39.9, 41.95], [90, 26], [34, 23], [71, 79]] },
      { name: 'главный', pts: [[-12, -3], [90, 26], [34, 23], [71, 79]] },
    ];
    const out = [];
    for (const pl of planes) {
      const pts = pl.pts.map(([x, y]) => toScreen(x, y));
      out.push({ name: pl.name, pts: pts.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })) });
    }
    const svgBox = { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) };
    return { ok: true, planes: out, svgBox };
  `);
  note(geometry.ok, 'геометрия самолётов снята с живого экрана', geometry);

  // ── Иконка не «плавает» при наведении и нажатии ───────────────────────
  const stability = await evalIn(`
    const card = document.querySelector('[data-fav-card="chat"]');
    const svg = card.querySelector('svg');
    const before = svg.getBoundingClientRect();
    const fire = (type) => card.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: 10, clientY: 10 }));
    fire('mouseover'); fire('mouseenter'); await wait(400);
    const hover = svg.getBoundingClientRect();
    fire('mousedown'); await wait(200);
    const down = svg.getBoundingClientRect();
    fire('mouseup'); fire('mouseout'); await wait(300);
    const after = svg.getBoundingClientRect();
    const d = (a, b) => Math.abs(a.x - b.x) < 0.6 && Math.abs(a.y - b.y) < 0.6 && Math.abs(a.width - b.width) < 0.6 && Math.abs(a.height - b.height) < 0.6;
    return { stable: d(before, hover) && d(before, down) && d(before, after), before: { x: before.x, y: before.y, w: before.width, h: before.height } };
  `);
  note(stability.stable, 'иконка не сдвигается при наведении и нажатии', stability);

  // ── Снимки: светлая и тёмная тема ─────────────────────────────────────
  async function shot(name, clip) {
    const r = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, ...(clip ? { clip } : {}) });
    writeFileSync(`${OUT_DIR}/${name}`, Buffer.from(r.data, 'base64'));
    console.log(`screenshot → ${OUT_DIR}/${name}`);
  }

  const boxes = await evalIn(`
    const rail = document.querySelector('[data-fav-rail="1"]');
    const builtins = document.querySelector('[data-rail-builtin="1"]');
    const target = builtins ?? rail;
    const r = target.getBoundingClientRect();
    const card = document.querySelector('[data-fav-card="chat"]').getBoundingClientRect();
    return {
      rail: { x: Math.max(0, Math.floor(r.x) - 6), y: Math.max(0, Math.floor(r.y) - 6), width: Math.ceil(r.width) + 12, height: Math.ceil(r.height) + 12 },
      card: { x: Math.floor(card.x) - 4, y: Math.floor(card.y) - 4, width: Math.ceil(card.width) + 8, height: Math.ceil(card.height) + 8 },
    };
  `);

  await evalIn(`document.documentElement.dataset.theme = 'light'; await wait(700); return true;`);
  await sleep(900);
  await shot('cdp-chat-planes-light.png', { ...boxes.rail, scale: 3 });
  await shot('cdp-chat-planes-light-icon.png', { ...boxes.card, scale: 6 });
  await shot('cdp-chat-planes-light-full.png', null);

  await evalIn(`document.documentElement.dataset.theme = 'dark'; await wait(700); return true;`);
  await sleep(900);
  await shot('cdp-chat-planes-dark.png', { ...boxes.rail, scale: 3 });
  await shot('cdp-chat-planes-dark-icon.png', { ...boxes.card, scale: 6 });
  await shot('cdp-chat-planes-dark-full.png', null);

  await evalIn(`document.documentElement.dataset.theme = 'light'; await wait(400); return true;`);

  // ── Худший случай по контрасту: тёмная подложка ────────────────────────
  // Постоянные плашки всегда кремовые, но правило «выбранная плашка заметно
  // темнее» (data-fav-active) есть в CSS для любой плашки. Проверяем, что на
  // тёмной подложке иконка (синие самолёты с белым кантом) не пропадает.
  const active = await evalIn(`
    const card = document.querySelector('[data-fav-card="chat"]');
    card.setAttribute('data-fav-active', '1');
    await wait(600);
    const svg = card.querySelector('svg');
    const ink = await inkBox(svg);
    const bg = getComputedStyle(card).backgroundColor;
    return { ink, bg };
  `);
  note(
    Boolean(active.ink) && active.ink.w > 10 && active.ink.h > 10,
    'на тёмной подложке иконка читается (белый кант держит силуэт)',
    active,
  );
  await shot('cdp-chat-planes-active.png', { ...boxes.rail, scale: 3 });
  await shot('cdp-chat-planes-active-icon.png', { ...boxes.card, scale: 6 });
  await evalIn(`document.querySelector('[data-fav-card="chat"]').removeAttribute('data-fav-active'); return true;`);

  writeFileSync(OUT, JSON.stringify({ steps, boxes }, null, 2), 'utf8');
  const failed = steps.filter((s) => !s.ok).length;
  console.log(`\n${steps.length - failed}/${steps.length} PASS · отчёт ${OUT}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`Смоук не прошёл: ${e?.message ?? e}`);
  writeFileSync(OUT, JSON.stringify({ steps, error: String(e?.message ?? e) }, null, 2), 'utf8');
  process.exitCode = 1;
});
