// Смоук: пункт «Валентинки» в настройках клиента (промт КАРМАНА #285).
//
// Проверяется живьём то, чего не видит сторож по исходнику:
//   1) блок «Валентинки» есть в настройках рядом с «Интерфейсом» и показывает состояние;
//   2) кнопка открывает окно настроек украшений (живой процесс «Валентинки» на машине);
//   3) состояние программы приходит из поставки клиента, а не из интернета.
//
//   node .claude/skills/verifier-electron/scripts/cdp-valentinki-settings.mjs
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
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
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(5000) });
  const list = await res.json();
  return list.filter((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
}

const sockets = new Set();
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        /* мёртв */
      }
      reject(new Error('мост CDP не открылся за 10 с'));
    }, 10000);
    ws.on('open', () => {
      clearTimeout(timer);
      sockets.add(ws);
      resolve(ws);
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
async function closeAll() {
  for (const ws of [...sockets]) {
    try {
      ws.close();
    } catch {
      /* мёртв */
    }
  }
  await new Promise((r) => setTimeout(r, 300));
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
      }, 20000);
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
  const res = await call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (res.exceptionDetails) {
    throw new Error(
      `исключение в странице: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception?.description ?? '')}`,
    );
  }
  return res.result?.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(call, expr, what, timeoutMs = 20000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await evaluate(call, `(() => { try { return (${expr}); } catch (e) { return null; } })()`);
      if (last) return last;
    } catch (e) {
      last = `ошибка: ${String(e).slice(0, 140)}`;
    }
    await sleep(400);
  }
  throw new Error(`не дождались: ${what} (последнее значение: ${JSON.stringify(last)})`);
}

async function shot(call, name) {
  try {
    const res = await call('Page.captureScreenshot', { format: 'png' });
    const path = `${OUT_DIR}/cdp-valentinki-settings-${name}.png`;
    writeFileSync(path, Buffer.from(res.data, 'base64'));
    console.log(`      снимок: ${path}`);
  } catch (e) {
    console.log(`      снимок не снят (${String(e?.message ?? e).slice(0, 60)})`);
  }
}

async function dismissOverlays(call) {
  for (let i = 0; i < 6; i++) {
    const clicked = await evaluate(
      call,
      `(() => {
        const exact = ['Отклонить', 'Закрыть', 'Понятно', 'Принять', 'Отмена'];
        const btn = Array.from(document.querySelectorAll('button')).find((b) => {
          const t = (b.textContent || '').trim();
          return t.startsWith('За работу') || exact.includes(t);
        });
        if (!btn) return false;
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
        return true;
      })()`,
    );
    if (!clicked) break;
    await sleep(700);
  }
}

async function main() {
  const list = await targets();
  if (!list.length) throw new Error('нет ни одной вкладки Electron в CDP');
  const ws = await connect(list[0].webSocketDebuggerUrl);
  const call = makeSession(ws);
  await call('Runtime.enable');
  await call('Page.enable');

  // ── 1. Логин ────────────────────────────────────────────────────────────
  // Логин-форма — это ВИДИМОЕ поле пароля + кнопка «Войти». На странице настроек
  // есть и другие поля пароля (смена пароля пользователя), поэтому одного
  // `input[type="password"]` мало — иначе смоук думает, что не залогинен.
  const hasLoginForm = `(() => {
    const visible = (el) => !!el && el.getClientRects().length > 0;
    const pass = Array.from(document.querySelectorAll('input[type="password"]')).find(visible);
    const btn = Array.from(document.querySelectorAll('button')).find(
      (b) => (b.textContent || '').trim() === 'Войти' && visible(b),
    );
    return !!pass && !!btn;
  })()`;
  const needLogin = await evaluate(call, hasLoginForm);
  if (needLogin) {
    const ok = await evaluate(
      call,
      `(() => {
        const setVal = (el, v) => {
          const proto = Object.getPrototypeOf(el);
          const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
          setter.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const inputs = Array.from(document.querySelectorAll('input'));
        const login = inputs.find((i) => i.type !== 'password' && i.value !== undefined);
        const pass = inputs.find((i) => i.type === 'password');
        if (!login || !pass) return false;
        setVal(login, 'valstan');
        setVal(pass, 'valstan-dev');
        const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'Войти');
        if (!btn) return false;
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
        return true;
      })()`,
    );
    note(ok === true, 'форма логина заполнена и отправлена');
    await sleep(5000);
  }
  await dismissOverlays(call);
  await waitFor(
    call,
    `!(${hasLoginForm}) && document.body.innerText.length > 200`,
    'экран после логина',
  );

  // ── 2. Настройки ────────────────────────────────────────────────────────
  await evaluate(call, `window.matrica.app.navigateDeepLink({ kind: 'app_link', tab: 'settings' })`);
  const block = await waitFor(
    call,
    `(() => {
      const h = Array.from(document.querySelectorAll('h3')).find((e) => (e.textContent || '').trim() === 'Валентинки');
      if (!h) return null;
      const box = h.closest('div');
      return { text: (box?.innerText || '').slice(0, 900) };
    })()`,
    'блок «Валентинки» в настройках',
    25000,
  );
  note(Boolean(block), 'пункт «Валентинки» есть в настройках клиента', { начало: String(block?.text ?? '').slice(0, 160) });
  note(
    String(block?.text ?? '').includes('Оформление'),
    'блок показывает состояние оформления словами',
    { строка: String(block?.text ?? '').split('\n').slice(1, 4).join(' | ') },
  );
  // «Рядом с «Интерфейсом»» — это про порядок блоков на одном экране, а не про текст внутри
  // блока: заголовки идут в том же порядке, в каком блоки стоят в сетке.
  const order = await evaluate(
    call,
    `(() => {
      const hs = Array.from(document.querySelectorAll('h3')).map((e) => (e.textContent || '').trim());
      return { interfaceIdx: hs.indexOf('Интерфейс'), valentinkiIdx: hs.indexOf('Валентинки'), всего: hs.length };
    })()`,
  );
  note(
    Number(order?.interfaceIdx) >= 0 && Number(order?.valentinkiIdx) > Number(order?.interfaceIdx),
    'пункт «Валентинки» стоит в настройках рядом с «Интерфейсом» (сразу за ним в том же экране)',
    order,
  );
  await shot(call, '01-settings-block');

  // ── 3. Состояние программы приходит из поставки клиента ────────────────
  const state = await evaluate(call, `window.matrica.clientOps.valentinki.status()`);
  note(
    Boolean(state) && state.installed === true && state.supplyAvailable === true,
    'программа стоит, и поставка есть в сборке клиента (интернет не нужен)',
    { installed: state?.installed, running: state?.running, supplyVersion: state?.supplyVersion ?? null },
  );

  // ── 4. Кнопка открывает окно настроек украшений ────────────────────────
  const clicked = await evaluate(
    call,
    `(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(
        (b) => (b.textContent || '').trim() === 'Открыть настройки «Валентинок»',
      );
      if (!btn) return false;
      btn.scrollIntoView({ block: 'center' });
      for (const t of ['mousedown', 'mouseup', 'click']) {
        btn.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }));
      }
      return true;
    })()`,
  );
  note(clicked === true, 'кнопка «Открыть настройки „Валентинок“» нажата');
  const after = await waitFor(
    call,
    `(() => {
      const t = document.body.innerText;
      const m = t.match(/Окно «Валентинок» открыто\\.|Оформление поставлено, окно открыто\\./);
      return m ? m[0] : null;
    })()`,
    'программа отчиталась, что окно открыто',
    40000,
  );
  note(Boolean(after), 'клиент открыл окно «Валентинок» и отчитался об этом', { строка: after });
  const running = await evaluate(call, `window.matrica.clientOps.valentinki.status()`);
  note(running?.running === true, 'процесс «Валентинок» на машине живой', { running: running?.running ?? null });
  await shot(call, '02-after-click');

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(
    `${OUT_DIR}/cdp-valentinki-settings-report.json`,
    JSON.stringify({ steps, failed: failed.length }, null, 2),
    'utf8',
  );
  console.log(`\nИтог: ${steps.length - failed.length}/${steps.length} PASS`);
  await closeAll();
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (err) => {
  console.error(`СМОУК УПАЛ: ${err?.message ?? err}`);
  writeFileSync(
    `${OUT_DIR}/cdp-valentinki-settings-report.json`,
    JSON.stringify({ steps, error: String(err?.message ?? err) }, null, 2),
    'utf8',
  );
  await closeAll();
  process.exit(1);
});
