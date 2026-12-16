#!/usr/bin/env node
/**
 * CDP-снимки палитры каталога производственной программы (заказ владельца
 * 09.12.2026): «подсветка периодов слишком насыщенная — сделать бледной, чтобы
 * чёрный текст на ней был виден».
 *
 * Скрипт снимает ЖИВОЙ каталог и меряет заливку плашки и её текст: контраст
 * (WCAG 2.1) и сам цвет текста. Годится и для «до» (старая палитра), и для
 * «после» (бледная) — сравнивать надо по одному и тому же замеру.
 *
 *   MATRICA_CDP_PORT=9225 node scripts/cdp-pp-palette-shots.mjs --out palette-before
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9225';
const OUT_DIR = '.verifier-electron';
const TAG = (() => {
  const i = process.argv.indexOf('--out');
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : 'palette';
})();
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

async function appTarget() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  const list = await res.json();
  const pages = list.filter((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
  return pages.find((t) => String(t.url).includes('127.0.0.1:517')) ?? pages.find((t) => String(t.title).includes('Матрица')) ?? pages[0];
}
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
let msgId = 0;
function send(ws, method, params = {}, timeoutMs = 60000) {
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
async function evaluate(ws, expression, timeoutMs = 120000) {
  const r = await send(
    ws,
    'Runtime.evaluate',
    { expression: `(async () => { ${HELPERS} ${expression} })()`, awaitPromise: true, returnByValue: true },
    timeoutMs,
  );
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'evaluate failed');
  return r.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(ws, name, clip) {
  const params = { format: 'png' };
  if (clip) params.clip = { ...clip, scale: 1 };
  const s = await send(ws, 'Page.captureScreenshot', params);
  const p = `${OUT_DIR}/cdp-pp-palette-${TAG}-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`   скриншот: ${p}`);
  return p;
}

const HELPERS = `
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const call = async (fn, ms = 20000) => {
    const t = new Promise((_, rej) => setTimeout(() => rej(new Error('bridge timeout ' + ms)), ms));
    return Promise.race([Promise.resolve().then(fn), t]);
  };
  const byText = (label) => [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes(label));
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = byText('За работу!') ?? byText('Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
  const setNativeValue = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const loginByForm = async (username, password) => {
    const inputs = [...document.querySelectorAll('input')].filter(visible);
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
      if (st && st.loggedIn) return { ok: true, who: st.user?.username ?? username };
      await wait(500);
    }
    return { ok: false, reason: 'вход не состоялся' };
  };
  const menuButton = () => [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('МЕНЮ'));
  const openSection = async (itemText) => {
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
`;

/** Замер плиток каталога: заливка, цвет текста и контраст между ними. */
const MEASURE = `
  const toRgb = (c) => {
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
  const lightness = (c) => {
    const ch = [c.r, c.g, c.b].map((v) => v / 255);
    const max = Math.max(...ch), min = Math.min(...ch);
    return ((max + min) / 2) * 100;
  };
  const saturation = (c) => {
    const ch = [c.r, c.g, c.b].map((v) => v / 255);
    const max = Math.max(...ch), min = Math.min(...ch);
    const l = (max + min) / 2;
    return max === min ? 0 : ((max - min) / (1 - Math.abs(2 * l - 1))) * 100;
  };
  const tiles = [];
  for (const el of [...document.querySelectorAll('[data-pp-level]')].filter(visible)) {
    const tile = el.closest('[data-pp-tile]');
    if (!tile) continue;
    const bg = toRgb(getComputedStyle(tile).backgroundColor);
    const fg = toRgb(getComputedStyle(tile).color);
    if (!bg || !fg) continue;
    tiles.push({
      level: el.getAttribute('data-pp-level'),
      label: txt(el).slice(0, 30),
      bg: getComputedStyle(tile).backgroundColor,
      fg: getComputedStyle(tile).color,
      lightness: Math.round(lightness(bg) * 10) / 10,
      saturation: Math.round(saturation(bg) * 10) / 10,
      contrast: Math.round(contrast(bg, fg) * 100) / 100,
      darkText: lum(fg) < 0.2,
    });
  }
  const clip = (() => {
    const first = [...document.querySelectorAll('[data-pp-tile]')].filter(visible)[0];
    if (!first) return null;
    const host = first.closest('[data-pp-navigator], [data-pp-catalog], aside, .pp-navigator') ?? first.parentElement;
    const r = (host ?? first).getBoundingClientRect();
    return {
      x: Math.max(0, Math.round(r.x)),
      y: Math.max(0, Math.round(r.y)),
      width: Math.max(1, Math.min(Math.round(r.width), window.innerWidth - Math.max(0, Math.round(r.x)))),
      height: Math.max(1, Math.min(Math.round(r.height), window.innerHeight - Math.max(0, Math.round(r.y)))),
    };
  })();
  return {
    count: tiles.length,
    levels: [...new Set(tiles.map((t) => t.level))],
    distinctBg: new Set(tiles.map((t) => t.bg)).size,
    minContrast: tiles.length ? Math.min(...tiles.map((t) => t.contrast)) : 0,
    darkTextCount: tiles.filter((t) => t.darkText).length,
    lightnessRange: tiles.length ? [Math.min(...tiles.map((t) => t.lightness)), Math.max(...tiles.map((t) => t.lightness))] : [0, 0],
    saturationMax: tiles.length ? Math.max(...tiles.map((t) => t.saturation)) : 0,
    clip,
    tiles: tiles.slice(0, 12),
  };
`;

async function main() {
  const target = await appTarget();
  if (!target) throw new Error('нет renderer-таргета — стенд не поднят');
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  await sleep(2500);

  const login = await evaluate(
    ws,
    `const st = await call(() => window.matrica.auth.status(), 15000);
     if (st && st.loggedIn) return { ok: true, who: 'уже вошёл' };
     for (const [u, p] of [['valstan', 'valstan-dev'], ['verify', 'verify123']]) {
       const r = await loginByForm(u, p);
       if (r && r.ok) return r;
     }
     return { ok: false, reason: 'вход не прошёл' };`,
    120000,
  );
  console.log(login.ok ? `PASS  вход (${login.who})` : `FAIL  вход: ${login.reason}`);
  if (!login.ok) throw new Error(login.reason);
  await sleep(2500);
  await evaluate(ws, `await dismissModals(); return true;`);
  // Чистая страница: правка исходников подхватывается только после перезагрузки.
  await send(ws, 'Page.reload', { ignoreCache: false });
  await sleep(8000);

  const opened = await evaluate(ws, `return await openSection('Производственная программа');`);
  console.log(opened ? 'PASS  раздел ПП открыт' : 'FAIL  раздел ПП не открылся');
  if (!opened) throw new Error('раздел ПП не открылся');

  // Фикстура: восемь цехов и две половины ТЕКУЩЕГО месяца — иначе каталог может
  // оказаться пустым (в стенде нет программ текущего периода).
  const fixture = await evaluate(
    ws,
    `const now = Date.now();
     const title = 'СМОУК ПАЛИТРА ' + Date.now();
     const shopNames = [];
     const createdShopIds = [];
     const existing = await call(() => window.matrica.workshops.list(), 15000);
     const shopRows = existing?.rows ?? existing ?? [];
     for (let i = 1; i <= 8; i++) {
       const name = 'Цех №' + i;
       const found = shopRows.find((s) => String(s.name ?? '') === name);
       if (found) { shopNames.push(name); continue; }
       const made = await call(() => window.matrica.workshops.upsert({ code: 'SMOKE-P' + i, name }), 15000);
       const id = made?.row?.id ?? made?.id ?? null;
       if (id) { shopNames.push(name); createdShopIds.push(id); }
       else shopNames.push(String(shopRows[0]?.name ?? 'Цех №1'));
     }
     const d = new Date(now);
     const y = d.getFullYear();
     const m = d.getMonth();
     const firstStart = new Date(y, m, 1, 12, 0, 0).getTime();
     const firstEnd = new Date(y, m, 15, 12, 0, 0).getTime();
     const secondStart = new Date(y, m, 16, 12, 0, 0).getTime();
     const secondEnd = new Date(y, m + 1, 0, 12, 0, 0).getTime();
     let made = 0;
     for (const [suffix, from, to] of [['1', firstStart, firstEnd], ['2', secondStart, secondEnd]]) {
       for (const shop of shopNames) {
         const prog = await call(() => window.matrica.productionProgram.create({
           periodStart: from, periodEnd: to, shop, title: title + ' ' + suffix, status: 'draft', signatureSlots: null,
         }), 20000);
         if (prog && prog.ok && prog.id) made += 1;
       }
     }
     return { ok: made > 0, made, title };`,
    240000,
  );
  console.log(fixture.ok ? `PASS  фикстура программ создана (${fixture.made})` : 'FAIL  фикстура не создана');
  if (!fixture.ok) throw new Error('фикстура программ не создана');

  // Каталог (год → месяц → половина → цех) может быть выключен в виде плоского
  // списка — включаем кнопкой «Каталог».
  const catalog = await evaluate(
    ws,
    `for (let i = 0; i < 40; i++) {
       if (document.querySelectorAll('[data-pp-level]').length > 0) return { ok: true, nodes: document.querySelectorAll('[data-pp-level]').length };
       const toCatalog = [...document.querySelectorAll('button')].filter(visible).find((b) => b.getAttribute('data-pp-action') === 'toggle-catalog' && txt(b).includes('Каталог'));
       if (toCatalog) { click(toCatalog); await wait(2000); continue; }
       try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
       await wait(1200);
     }
     return { ok: false, reason: 'каталог не появился' };`,
    240000,
  );
  console.log(catalog.ok ? `PASS  каталог на экране (узлов: ${catalog.nodes})` : `FAIL  ${catalog.reason}`);
  if (!catalog.ok) throw new Error(catalog.reason);
  await sleep(1500);

  // Раскрываем все уровни (год → месяц → половина → цех): в снимке нужны все четыре
  // вида подсветки, а не только верхний. Кликаем по одному узлу за вызов — иначе один
  // зависший клик утаскивает весь замер.
  for (let pass = 0; pass < 12; pass++) {
    const one = await evaluate(
      ws,
      `const nodes = [...document.querySelectorAll('[data-pp-level]')].filter(visible);
       const btn = nodes.map((el) => (el.tagName === 'BUTTON' ? el : el.closest('button'))).find((b) => b && b.getAttribute('aria-expanded') === 'false');
       if (!btn) return { clicked: false, levels: [...new Set(nodes.map((n) => n.getAttribute('data-pp-level')))] };
       const level = btn.getAttribute('data-pp-level');
       click(btn);
       return { clicked: true, level };`,
      20000,
    ).catch((e) => ({ clicked: false, error: String(e.message).slice(0, 80) }));
    if (!one.clicked) {
      console.log(`      раскрыто уровней: ${(one.levels ?? []).join(', ')}`);
      break;
    }
    await sleep(700);
  }
  await sleep(1200);

  const measured = await evaluate(ws, MEASURE);
  console.log('\n=== Палитра на живом клиенте ===');
  console.log(`плиток: ${measured.count}, уровней: ${measured.levels.join(', ')}, разных заливок: ${measured.distinctBg}`);
  console.log(`контраст текста: минимум ${measured.minContrast}:1 (тёмный текст на ${measured.darkTextCount} из ${measured.count})`);
  console.log(`светлота заливки: ${measured.lightnessRange[0]}..${measured.lightnessRange[1]}%, насыщенность до ${measured.saturationMax}%`);
  for (const t of measured.tiles) {
    console.log(`  ${String(t.level).padEnd(6)} ${t.label.padEnd(30)} ${t.bg.padEnd(20)} L=${String(t.lightness).padStart(5)} S=${String(t.saturation).padStart(5)} текст ${t.fg.padEnd(18)} контраст ${t.contrast}`);
  }

  const shots = [];
  shots.push(await shot(ws, 'catalog'));
  if (measured.clip) shots.push(await shot(ws, 'tiles', measured.clip));

  writeFileSync(
    `${OUT_DIR}/cdp-pp-palette-${TAG}-report.json`,
    JSON.stringify({ at: new Date().toISOString(), port: PORT, tag: TAG, measured, shots }, null, 2),
  );
  console.log(`\nотчёт: ${OUT_DIR}/cdp-pp-palette-${TAG}-report.json`);
  try {
    ws.close();
  } catch {
    /* закрыт */
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('ОШИБКА:', e.message);
  process.exit(1);
});
