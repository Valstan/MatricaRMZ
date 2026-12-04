#!/usr/bin/env node
// Рекордер обучающих роликов по интерфейсу «Матрицы РМЗ».
//
// Что делает:
//   1) подключается к живому клиенту Electron по Chrome DevTools Protocol
//      (порт берётся из MATRICA_CDP_PORT, по умолчанию 9225 — стенд lane3);
//   2) включает Page.startScreencast — идёт НАСТОЯЩИЙ кадр интерфейса, пока
//      мы кликаем настоящей мышью (Input.dispatchMouseEvent), так что в ролик
//      попадают hover-эффекты, переходы и анимации React;
//   3) выполняет сценарий шагов из episodes/<episode>.steps.json и пишет
//      таймлайн (кадры + события: субтитры, зоны камеры, клики, курсор).
//
// Запуск (из корня репо):
//   node scripts/training-video/record.mjs --episode ep01
//
// Выход: .verifier-electron/training-video/<episode>/{frames/*.jpg,timeline.json}
//
// Смысл разделения: сценарий (что показываем и что говорим) и ролик (как это
// выглядит) собираются из ОДНОГО файла шагов — текст на экране и реальные
// надписи интерфейса не расходятся.

import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const PORT = (process.env.MATRICA_CDP_PORT || '9225').trim();
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..');
const OUT_ROOT = join(REPO_ROOT, '.verifier-electron', 'training-video');

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const EPISODE = argOf('episode', 'ep01');

function log(...a) {
  console.log('[record]', ...a);
}

// ---------------------------------------------------------------------------
// ws (pnpm держит его только в node_modules/.pnpm)
// ---------------------------------------------------------------------------
async function loadWebSocket() {
  const pnpmDir = join(REPO_ROOT, 'node_modules', '.pnpm');
  let candidates = [];
  try {
    candidates = readdirSync(pnpmDir).filter((d) => d.startsWith('ws@'));
  } catch {
    /* ignore */
  }
  for (const c of candidates) {
    const entry = join(pnpmDir, c, 'node_modules', 'ws', 'wrapper.mjs');
    if (existsSync(entry)) {
      const mod = await import(pathToFileURL(entry).href);
      return mod.default ?? mod.WebSocket ?? mod;
    }
  }
  throw new Error(`ws не найден в ${pnpmDir}`);
}

// ---------------------------------------------------------------------------
// CDP
// ---------------------------------------------------------------------------
function httpGetJson(pathname) {
  return new Promise((resolvePromise, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port: Number(PORT), path: pathname, headers: { Host: `127.0.0.1:${PORT}` } },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolvePromise(JSON.parse(data));
          } catch (e) {
            reject(new Error(`bad JSON from ${pathname}: ${e}`));
          }
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('http timeout')));
  });
}

function pickRendererTarget(list) {
  const pages = list.filter(
    (t) =>
      t.type === 'page' &&
      t.webSocketDebuggerUrl &&
      !String(t.url || '').startsWith('devtools://') &&
      String(t.url || '') !== 'about:blank' &&
      String(t.url || '') !== '',
  );
  const prefer = pages.find((t) => /^https?:\/\//.test(t.url) || /^file:/.test(t.url));
  return prefer || pages[0] || null;
}

async function discoverTarget() {
  const deadline = Date.now() + 60_000;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const list = await httpGetJson('/json/list');
      const t = pickRendererTarget(list);
      if (t) return t;
      lastErr = new Error(`нет page-таргета (вижу ${list.length})`);
    } catch (e) {
      lastErr = e;
    }
    await sleep(1000);
  }
  throw new Error(`не нашёл renderer на :${PORT} — ${lastErr}`);
}

class CDP {
  constructor(WebSocket, wsUrl) {
    this.WebSocket = WebSocket;
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
  }
  connect() {
    return new Promise((res, rej) => {
      this.ws = new this.WebSocket(this.wsUrl, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
      this.ws.on('open', res);
      this.ws.on('error', rej);
      this.ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: rs, reject: rj } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rj(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data ?? null)})`));
          else rs(msg.result);
          return;
        }
        if (msg.method) {
          const hs = this.handlers.get(msg.method) || [];
          for (const h of hs) {
            try {
              h(msg.params);
            } catch (e) {
              log('handler error', msg.method, e.message);
            }
          }
        }
      });
    });
  }
  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(handler);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error(`CDP timeout: ${method}`));
        }
      }, 30_000);
    });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Границы поиска элемента из шага: minX/maxX/minY/maxY — «рельс», «дерево», «шапка». */
function boundsOf(step) {
  const b = step || {};
  return {
    minX: b.minX ?? -1e9,
    maxX: b.maxX ?? 1e9,
    minY: b.minY ?? -1e9,
    maxY: b.maxY ?? 1e9,
  };
}

/**
 * Кандидаты элемента: у шага может быть список `candidates` — берётся первый,
 * который нашёлся. Это спасает, когда один и тот же пункт живёт в двух местах
 * (например, «Двигатели» в рельсе и «Двигатели» во вкладках).
 */
function candidateList(step) {
  if (Array.isArray(step.candidates) && step.candidates.length) return step.candidates;
  return [step];
}

async function findFirst(cdp, step) {
  for (const cand of candidateList(step)) {
    const el = await findElement(cdp, cand.text || '', cand.selector, boundsOf(cand));
    if (el) return el;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Поиск элементов в странице
// ---------------------------------------------------------------------------
const FIND_JS = `
(function(opts) {
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const B = __BOUNDS__;
  const inBox = (r) => r.x >= B.minX && r.x <= B.maxX && r.y >= B.minY && r.y <= B.maxY;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = window.getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) return false;
    return true;
  };
  const all = Array.from(document.querySelectorAll(opts.selector || 'button, a, input, [role="button"], div, span, td, li, label'));
  const hits = [];
  for (const el of all) {
    const text = norm(el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || '');
    const label = norm(el.getAttribute('aria-label') || el.getAttribute('data-testid') || '');
    const needle = norm(opts.text || '');
    const hit = needle
      ? (text.toLowerCase().includes(needle.toLowerCase()) || label.toLowerCase().includes(needle.toLowerCase()))
      : true;
    if (!hit) continue;
    if (!visible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (!inBox(rect)) continue;
    // мелкие вложенные дубли отбрасываем: берём самый глубокий подходящий узел
    hits.push({ el, text, label, rect, depth: (function depthOf(e){let d=0;while(e){d++;e=e.parentElement;}return d;})(el) });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => (b.depth - a.depth) || (a.rect.width * a.rect.height) - (b.rect.width * b.rect.height));
  const h = hits[0];
  const r = h.rect;
  return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2, text: h.text, label: h.label };
})(__OPTS__)
`;

async function findElement(cdp, text, selector, bounds = {}) {
  // bounds: {minX, maxX, minY, maxY} — отсекает элементы по области экрана,
  // чтобы «Двигатели» из рельса и «Двигатели» из дерева не путались.
  const { minX = -1e9, maxX = 1e9, minY = -1e9, maxY = 1e9 } = bounds || {};
  const bjson = JSON.stringify({ minX, maxX, minY, maxY });
  if (selector) {
    const js = `(() => {
      const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const needle = norm(${JSON.stringify(text || '')}).toLowerCase();
      const B = ${bjson};
      const inBox = (r) => r.x >= B.minX && r.x <= B.maxX && r.y >= B.minY && r.y <= B.maxY;
      const els = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      const hits = [];
      for (const el of els) {
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        const visible = r.width > 1 && r.height > 1 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0;
        if (!visible) continue;
        if (!inBox(r)) continue;
        const txt = norm(el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '');
        if (needle && !txt.toLowerCase().includes(needle)) continue;
        const depth = (function d(e){let n=0;while(e){n++;e=e.parentElement;}return n;})(el);
        hits.push({ x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width/2, cy: r.y + r.height/2, text: txt, depth });
      }
      if (!hits.length) return null;
      hits.sort((a,b) => (b.depth - a.depth) || (a.w*a.h) - (b.w*b.h));
      return hits[0];
    })()`;
    const res = await cdp.send('Runtime.evaluate', { expression: js, returnByValue: true });
    return res?.result?.value ?? null;
  }
  const js = FIND_JS.replace('__OPTS__', JSON.stringify({ text, selector: '' })).replace('__BOUNDS__', bjson);
  const res = await cdp.send('Runtime.evaluate', { expression: js, returnByValue: true, awaitPromise: true });
  if (res?.exceptionDetails) throw new Error(`find(${text}): ${res.exceptionDetails.text}`);
  return res?.result?.value ?? null;
}

// ---------------------------------------------------------------------------
// Сценарий
// ---------------------------------------------------------------------------
async function main() {
  const WebSocket = await loadWebSocket();
  const target = await discoverTarget();
  log(`таргет: ${target.url}`);

  const cdp = new CDP(WebSocket, target.webSocketDebuggerUrl);
  await cdp.connect();

  const stepsFile = join(HERE, 'episodes', `${EPISODE}.steps.json`);
  if (!existsSync(stepsFile)) throw new Error(`нет файла шагов: ${stepsFile}`);
  const episode = JSON.parse(readFileSync(stepsFile, 'utf8'));
  const W = episode.width || 1920;
  const H = episode.height || 1080;

  const outDir = join(OUT_ROOT, EPISODE);
  const framesDir = join(outDir, 'frames');
  if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });

  // Единая геометрия кадра: рисуем в 1920x1080 независимо от окна.
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: W,
    height: H,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');

  const frames = [];
  let frameSeq = 0;
  let t0 = Date.now();
  const nowMs = () => Date.now() - t0;

  cdp.on('Page.screencastFrame', async (p) => {
    try {
      const buf = Buffer.from(p.data, 'base64');
      const name = `f${String(frameSeq++).padStart(5, '0')}.jpg`;
      writeFileSync(join(framesDir, name), buf);
      // Время кадра — по нашим часам (те же, что у событий): отметки Chromium
      // из metadata.timestamp живут в другой шкале, смешивать их нельзя.
      frames.push({ file: name, t: nowMs(), w: W, h: H });
      await cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId });
    } catch (e) {
      log('кадр не сохранён:', e.message);
    }
  });

  // Скринкаст привязан к рендереру, а не к сессии: если прошлый рекордер
  // не закрыл его, новый старт молча не даёт кадров. Поэтому сначала глушим.
  try {
    await cdp.send('Page.stopScreencast');
  } catch {
    /* скринкаста и не было */
  }

  // Кадры берём опросом Page.captureScreenshot, а не через startScreencast:
  // скринкаст в этом клиенте после перезагрузки окна перестаёт отдавать кадры
  // (отдаёт один и замолкает), а опрос работает всегда.
  let capturing = true;
  const captureLoop = async () => {
    while (capturing) {
      const startedAt = Date.now();
      try {
        const res = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
        const name = `f${String(frameSeq++).padStart(5, '0')}.jpg`;
        writeFileSync(join(framesDir, name), Buffer.from(res.data, 'base64'));
        frames.push({ file: name, t: nowMs(), w: W, h: H });
      } catch (e) {
        log('кадр не снят:', e.message);
      }
      const spent = Date.now() - startedAt;
      await sleep(Math.max(0, 120 - spent));
    }
  };
  const captureTask = captureLoop();

  const timeline = [];
  const skipped = [];
  let cursor = { x: W / 2, y: H / 2 };

  const cue = (c) => {
    timeline.push({ t: nowMs(), ...c });
  };

  const mouseMove = async (x, y) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    cursor = { x, y };
  };

  const mouseClick = async (x, y) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    await sleep(140);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(70);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    cursor = { x, y };
  };

  const shot = async (name) => {
    const res = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 92 });
    const file = `shot-${name}.jpg`;
    writeFileSync(join(outDir, file), Buffer.from(res.data, 'base64'));
    cue({ kind: 'shot', file });
    log('снимок', file);
  };

  const dismissWelcome = async () => {
    // Окно «Что нового в программе» перекрывает экран — гасим кнопкой «За работу!».
    const btn = await findElement(cdp, 'За работу');
    if (btn && btn.w > 0) {
      await mouseClick(btn.cx, btn.cy);
      await sleep(900);
      log('окно приветствия закрыто');
      return true;
    }
    return false;
  };

  for (const [i, step] of episode.steps.entries()) {
    const doWhat = step.do;
    if (doWhat === 'wait') {
      await sleep(step.ms || 500);
      continue;
    }
    if (doWhat === 'shot') {
      await shot(step.name || `step${i}`);
      continue;
    }
    if (doWhat === 'dismiss-welcome') {
      await dismissWelcome();
      continue;
    }
    if (doWhat === 'eval') {
      const res = await cdp.send('Runtime.evaluate', { expression: step.js, returnByValue: true, awaitPromise: true });
      log('eval →', JSON.stringify(res?.result?.value ?? null).slice(0, 300));
      continue;
    }
    if (doWhat === 'move' || doWhat === 'click') {
      const target = await findFirst(cdp, step);
      if (!target) {
        log(`!! не нашёл «${step.text}» — шаг ${i} пропущен`);
        skipped.push(`клик ${step.text || step.selector}`);
        if (step.required) throw new Error(`не найден элемент «${step.text}»`);
        continue;
      }
      if (step.focus === true) {
        // камера наезжает на элемент на время объяснения
        cue({ kind: 'focus', rect: [target.x, target.y, target.w, target.h] });
        await sleep(step.hold || 3200);
        cue({ kind: 'focus', rect: null });
        await sleep(400);
      }
      if (step.subtitle) cue({ kind: 'subtitle', text: step.subtitle, hold: step.hold || 3200 });
      if (doWhat === 'move') {
        await mouseMove(target.cx, target.cy);
        await sleep(step.after || 500);
        cue({ kind: 'cursor', x: target.cx, y: target.cy });
        continue;
      }
      // клик: курсор идёт к элементу и жмёт
      await mouseMove(target.cx, target.cy);
      await sleep(step.approach || 650);
      cue({ kind: 'cursor', x: target.cx, y: target.cy });
      await mouseClick(target.cx, target.cy);
      cue({ kind: 'click', x: target.cx, y: target.cy });
      log('клик', step.text, '→', Math.round(target.cx), Math.round(target.cy));
      await sleep(step.after || 900);
      continue;
    }
    if (doWhat === 'focus') {
      // Отдельный шаг «показать элемент»: камера наезжает, субтитр объясняет,
      // камера возвращается на общий план. Действий в этот момент нет.
      const target = await findFirst(cdp, step);
      if (!target) {
        log(`!! не нашёл «${step.text || step.selector}» для наезда — шаг ${i} пропущен`);
        skipped.push(`наезд ${step.text || step.selector}`);
        if (step.required) throw new Error(`не найден элемент «${step.text || step.selector}»`);
        continue;
      }
      cue({ kind: 'focus', rect: [target.x, target.y, target.w, target.h] });
      if (step.subtitle) cue({ kind: 'subtitle', text: step.subtitle, hold: step.hold || 3200 });
      log('наезд на', step.text || step.selector, '→', Math.round(target.x), Math.round(target.y), Math.round(target.w), Math.round(target.h));
      await sleep(step.hold || 3200);
      cue({ kind: 'focus', rect: null });
      await sleep(450);
      continue;
    }
    if (doWhat === 'hook') {
      cue({ kind: 'hook', title: step.title || '', subtitle: step.subtitle || '', hold: step.hold || 4500 });
      await sleep(step.hold || 4500);
      continue;
    }
    if (doWhat === 'type') {
      const target = await findFirst(cdp, step);
      if (!target) {
        log(`!! не нашёл поле «${step.text || step.selector}» — шаг ${i} пропущен`);
        skipped.push(`ввод ${step.value}`);
        if (step.required) throw new Error(`не найдено поле «${step.text || step.selector}»`);
        continue;
      }
      await mouseMove(target.cx, target.cy);
      await mouseClick(target.cx, target.cy);
      cue({ kind: 'cursor', x: target.cx, y: target.cy });
      await sleep(250);
      if (step.clear) {
        // Ctrl+A → Delete: поле очищаем целиком, прежнее значение не остаётся.
        const base = { modifiers: 2 };
        await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
        await sleep(120);
        await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
        await sleep(200);
      }
      const delay = step.delay || 80;
      for (const ch of String(step.value ?? '')) {
        await cdp.send('Input.insertText', { text: ch });
        await sleep(delay);
      }
      if (step.escape) {
        // гасим всплывашку Chromium над полем ввода («Скопировать / Очистить»)
        await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await sleep(250);
      }
      cue({ kind: 'typed', value: String(step.value ?? '') });
      if (step.subtitle) cue({ kind: 'subtitle', text: step.subtitle, hold: step.hold || 3200 });
      log('ввод', step.value);
      await sleep(step.after || 400);
      continue;
    }
    if (doWhat === 'subtitle') {
      cue({ kind: 'subtitle', text: step.text, hold: step.hold || 3200 });
      await sleep(step.hold || 3200);
      continue;
    }
    if (doWhat === 'reveal') {
      cue({ kind: 'focus', rect: null });
      if (step.subtitle) cue({ kind: 'subtitle', text: step.subtitle, hold: step.hold || 3200 });
      await sleep(step.hold || 3200);
      continue;
    }
    if (doWhat === 'title') {
      cue({ kind: 'title', title: step.title, subtitle: step.subtitle || '', hold: step.hold || 3000 });
      await sleep(step.hold || 3000);
      continue;
    }
    if (doWhat === 'endcard') {
      cue({ kind: 'endcard', title: step.title, subtitle: step.subtitle || '', next: step.next || '' });
      await sleep(step.hold || 3000);
      continue;
    }
    log('!! неизвестный шаг', doWhat);
  }

  await sleep(400);
  capturing = false;
  await captureTask;
  writeFileSync(
    join(outDir, 'timeline.json'),
    JSON.stringify(
      { episode: EPISODE, title: episode.title || '', ticker: episode.ticker || '', width: W, height: H, frames, cues: timeline },
      null,
      2,
    ),
  );
  log(`готово: ${frames.length} кадров, ${timeline.length} событий → ${outDir}`);
  if (skipped.length) log(`ВНИМАНИЕ: пропущено шагов — ${skipped.length}: ${skipped.join(', ')}`);
  else log('все шаги выполнены');
}

main().catch((e) => {
  console.error('[record] ОШИБКА:', e.message);
  process.exit(1);
});
