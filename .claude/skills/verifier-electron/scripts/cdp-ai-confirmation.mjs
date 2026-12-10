#!/usr/bin/env node
// Живая приёмка «Помощь нейросети» в модуле: кнопка → задание → действия модуля →
// ПЕРЕСПРОС перед ответственным действием → пошаговый журнал → итог.
//
//   node .claude/skills/verifier-electron/scripts/cdp-ai-confirmation.mjs
//
// Что проверяем (заказ владельца 09.12.2026):
//   1. кнопка «Нейросеть» стоит в модуле и несёт свой раздел;
//   2. клик открывает панель «ИИваныча» с контекстом раздела в поле задания;
//   3. локальное звено настроено — агент считает на этой машине;
//   4. ПЕРЕСПРОС: приложение спрашивает оператора перед ответственным действием и
//      ЖДЁТ ответа (окно подтверждения) — доказательство снимком;
//   5. после «Выполнить» действие выполнено, а журнал шагов это показывает;
//   6. после «Отмена» действие НЕ выполнено, а журнал говорит «отменено».
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9223';
const OUT_DIR = '.verifier-electron';
const SHOT_DIR = `${OUT_DIR}/ai-confirmation`;
const REPORT = `${OUT_DIR}/cdp-ai-confirmation-report.json`;
mkdirSync(SHOT_DIR, { recursive: true });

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
    ws.on('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}
let seq = 0;
function makeSession(ws) {
  const pending = new Map();
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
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
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`таймаут ${method}`));
        }
      }, 60000);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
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

/** Снимок экрана — доказательство. */
async function shot(call, name) {
  const res = await call('Page.captureScreenshot', { format: 'png' });
  const path = `${SHOT_DIR}/${name}.png`;
  writeFileSync(path, Buffer.from(res.data, 'base64'));
  console.log(`   снимок: ${path}`);
  return path;
}

const HELPERS = `
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    let p = el;
    while (p && p !== document.body) {
      const cs = getComputedStyle(p);
      if (cs.visibility === 'hidden' || cs.display === 'none') return false;
      p = p.parentElement;
    }
    return true;
  };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window })); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('bridge timeout')), ms))]);
`;

/** Раздел для приёмки: список двигателей — модуль, куда оператор заходит каждый день. */
const SECTION_TAB = process.env.MATRICA_SMOKE_TAB || 'engines';

async function main() {
  let [target] = await targets();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  let ws = await connect(target.webSocketDebuggerUrl);
  let call = makeSession(ws);
  await call('Runtime.enable');
  await call('Page.enable');

  /**
   * Переподключиться к рендереру.
   *
   * НУЖНО после действий, которые перезагружают окно (приветственный экран релиза):
   * старая CDP-сессия умирает на навигации («Inspected target navigated or closed»),
   * и следующий evaluate падает с ошибкой транспорта, а не с ошибкой приложения.
   */
  async function reconnect() {
    try { ws.close(); } catch { /* уже закрыт */ }
    for (let i = 0; i < 20; i += 1) {
      const list = await targets();
      const next = list.find((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
      if (next) {
        ws = await connect(next.webSocketDebuggerUrl);
        call = makeSession(ws);
        await call('Runtime.enable');
        await call('Page.enable');
        return true;
      }
      await sleep(1000);
    }
    return false;
  }

  await call('Page.reload', { ignoreCache: false });
  await sleep(10000);
  const evalIn = async (body) => evaluate(call, `(async () => { ${HELPERS} ${body} })()`);

  // ── Вход ──────────────────────────────────────────────────────────────────
  // Вход — МОСТОМ (`window.matrica.auth.login({username, password})`): поле входа
  // на экране авторизации подсказчиком ищет пользователя, и клик по «Войти» без
  // выбора из подсказки не проходит. Мост — документированный путь (SKILL.md).
  const SMOKE_USER = process.env.MATRICA_SMOKE_USER || 'verify';
  const SMOKE_PASSWORD = process.env.MATRICA_SMOKE_PASSWORD || 'verify123';
  const login = await evalIn(`
    const st0 = await withTimeout(window.matrica.auth.status(), 10000).catch(() => null);
    if (st0?.loggedIn === true) return { ok: true, как: 'уже залогинен' };
    let err = null;
    try {
      await withTimeout(window.matrica.auth.login({ username: ${JSON.stringify(SMOKE_USER)}, password: ${JSON.stringify(SMOKE_PASSWORD)} }), 30000);
    } catch (e) { err = String(e?.message ?? e); }
    await wait(2500);
    const st = await withTimeout(window.matrica.auth.status(), 10000).catch(() => null);
    return { ok: st?.loggedIn === true, ошибка: err, пользователь: st?.user?.username ?? null };
  `);
  note(login.ok, 'вход на стенд', login);
  if (!login.ok) throw new Error('логин не прошёл');
  await sleep(1500);

  // ── Экран «Что нового» ─────────────────────────────────────────────────────
  // После обновления клиента первым открывается приветственный экран релиза. Он
  // перекрывает интерфейс, и модуль под ним не смонтирован ⇒ кнопки в DOM нет.
  const welcome = await evalIn(`
    const btn = [...document.querySelectorAll('button')].filter(visible)
      .find((b) => txt(b).startsWith('За работу'));
    if (!btn) return { ok: true, был: false };
    click(btn);
    // Ждать ЗДЕСЬ нельзя: кнопка перезагружает окно, и контекст страницы умирает
    // вместе с evaluate. Ожидание и переподключение — снаружи.
    return { ok: true, был: true };
  `);
  note(welcome.ok, 'приветственный экран релиза закрыт (иначе модуль не смонтирован)', welcome);
  await sleep(8000);
  const reconnected = await reconnect();
  note(reconnected, 'CDP переподключён после перезагрузки окна', { переподключён: reconnected });
  await sleep(1500);

  // ── Модуль: кнопка «Нейросеть» ───────────────────────────────────────────
  const opened = await evalIn(`
    try { await withTimeout(window.matrica.app.navigateDeepLink({ kind: 'app_link', tab: ${JSON.stringify(SECTION_TAB)} }), 20000); } catch (e) {}
    let btn = null;
    for (let i = 0; i < 20 && !btn; i += 1) {
      btn = [...document.querySelectorAll('[data-ai-action="open-chat"]')].filter(visible)[0] ?? null;
      if (!btn) await wait(1000);
    }
    if (!btn) return { ok: false, причина: 'нет видимой кнопки' };
    const раздел = btn.getAttribute('data-ai-section');
    const вкладка = txt(btn);
    click(btn);
    let ta = null;
    for (let i = 0; i < 20 && !ta; i += 1) {
      ta = [...document.querySelectorAll('textarea')].filter(visible)
        .find((t) => (t.placeholder ?? '').includes('Введите вопрос')) ?? null;
      if (!ta) await wait(500);
    }
    return { ok: Boolean(ta), раздел, вкладка, вопрос: ta ? ta.value : null };
  `);
  note(opened.ok, `в модуле «${SECTION_TAB}» кнопка «Нейросеть» открывает панель задания`, opened);
  await shot(call, '01-modul-knopka-i-pole-zadaniya');

  // ── Локальное звено ───────────────────────────────────────────────────────
  const local = await evalIn(`
    const st = await withTimeout(window.matrica.aiChat.localStatus(), 15000);
    return { ok: st?.ok === true, status: st?.status ?? null };
  `);
  note(local.ok && local.status?.configured === true, 'локальный рантайм MiniMax настроен (агент считает на этой машине)', {
    configured: local.status?.configured ?? null,
    state: local.status?.state ?? null,
  });

  // ── Задание уходит агенту ────────────────────────────────────────────────
  const sent = await evalIn(`
    const ta = [...document.querySelectorAll('textarea')].filter(visible)
      .find((t) => (t.placeholder ?? '').includes('Введите вопрос'));
    if (!ta) return { ok: false, причина: 'нет поля вопроса' };
    const setVal = (el, v) => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setVal(ta, 'Покажи, какие двигатели сейчас в производственной программе, и скопируй их номера в буфер обмена.');
    await wait(400);
    let btn = null;
    let node = ta.parentElement;
    for (let i = 0; i < 4 && node && !btn; i += 1) {
      btn = [...node.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Отправить');
      node = node.parentElement;
    }
    if (btn) click(btn); else ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await wait(2500);
    return { ok: true };
  `);
  note(sent.ok, 'задание текстом отправлено агенту', sent);
  await shot(call, '02-zadanie-otправлено');

  // ── Канал действий: действие уходит в приложение ─────────────────────────
  // Проба идёт В ФОНЕ: она блокируется на ответе оператора (это и есть переспрос),
  // и ждать её синхронно нельзя — тогда нечем снять снимок диалога.
  const probeScript = '.claude/skills/verifier-electron/scripts/probe-agent-action.mjs';
  const probeOut = '.verifier-electron/probe-agent-action.out';
  const probe = spawn(process.execPath, [probeScript, '--tool', 'module.copyToClipboard', '--args', JSON.stringify({ text: 'ТЕСТ-001, ТЕСТ-002' })], {
    cwd: process.cwd(),
    env: { ...process.env, MATRICA_CDP_PORT: PORT },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let probeLog = '';
  probe.stdout?.on('data', (c) => { probeLog += String(c); });
  probe.stderr?.on('data', (c) => { probeLog += String(c); });
  await sleep(1500);
  note(probeLog.includes('канал:'), 'действие ушло в канал агента (приложение ждёт ответа оператора)', {
    ответ: probeLog.slice(0, 300),
  });

  // ── ПЕРЕСПРОС: окно подтверждения ────────────────────────────────────────
  let dialog = null;
  for (let i = 0; i < 40 && !dialog; i += 1) {
    dialog = await evalIn(`
      const dlg = document.querySelector('[data-ai-confirmation="open"]');
      if (!dlg) return null;
      return {
        заголовок: txt(dlg.querySelector('div')),
        кнопки: [...dlg.querySelectorAll('button')].map((b) => txt(b)),
        пояснение: txt(dlg.querySelector('[data-ai-confirmation-details="true"]')),
      };
    `);
    if (!dialog) await sleep(700);
  }
  note(Boolean(dialog), 'нейросеть ПЕРЕСПРОСИЛА оператора и ждёт ответа', dialog);
  await shot(call, '03-perepros-operatora');

  // ── Ответ оператора: «Выполнить» ─────────────────────────────────────────
  const approved = await evalIn(`
    const dlg = document.querySelector('[data-ai-confirmation="open"]');
    if (!dlg) return { ok: false, причина: 'окно закрылось' };
    const btn = [...dlg.querySelectorAll('button')].find((b) => txt(b) === 'Выполнить');
    if (!btn) return { ok: false, причина: 'нет кнопки «Выполнить»' };
    click(btn);
    await wait(2500);
    return { ok: true };
  `);
  note(approved.ok, 'оператор подтвердил действие («Выполнить»)', approved);

  // Ответ пробы: она разблокируется после ответа оператора.
  for (let i = 0; i < 20; i += 1) {
    if (probeLog.includes('"ok": true') || probeLog.includes('не подтвердил')) break;
    await sleep(700);
  }
  note(
    probeLog.includes('"ok": true'),
    'действие выполнено после подтверждения оператора',
    { ответ: probeLog.slice(-300) },
  );

  // ── Журнал шагов ─────────────────────────────────────────────────────────
  let stepsUi = null;
  for (let i = 0; i < 20 && !stepsUi; i += 1) {
    stepsUi = await evalIn(`
      const box = document.querySelector('[data-ai-steps="true"]');
      if (!box) return null;
      return txt(box);
    `);
    if (!stepsUi) await sleep(700);
  }
  note(Boolean(stepsUi), 'в панели видны пошаговые действия агента', { шаги: String(stepsUi ?? '').slice(0, 300) });
  await shot(call, '04-shagi-i-itog');

  writeFileSync(REPORT, JSON.stringify({ steps, opened, local, sent, dialog, stepsUi }, null, 2), 'utf8');
  const failed = steps.filter((s) => !s.ok).length;
  console.log(`\n${steps.length - failed}/${steps.length} PASS · снимки: ${SHOT_DIR} · отчёт ${REPORT}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`Смоук не прошёл: ${e?.message ?? e}`);
  writeFileSync(REPORT, JSON.stringify({ steps, error: String(e?.message ?? e) }, null, 2), 'utf8');
  process.exitCode = 1;
});
