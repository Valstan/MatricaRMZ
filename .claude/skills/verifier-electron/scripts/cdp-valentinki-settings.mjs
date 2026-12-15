// Смоук: пункт «Валентинки» в настройках клиента (промт КАРМАНА #285).
//
// Проверяется живьём то, чего не видит сторож по исходнику:
//   1) блок «Валентинки» есть в настройках рядом с «Интерфейсом» и показывает состояние;
//   2) кнопка открывает окно настроек украшений (живой процесс «Валентинки» на машине);
//   3) состояние программы приходит из поставки клиента, а не из интернета.
//
// Правка 15.12.2026 (нитка «Открыть настройки «Валентинок»»): кнопка настроек НЕ запускает
// установщик — ни при каких состояниях машины; установка запускается только отдельной явной
// кнопкой. Поэтому смоук смотрит ещё и на процессы установщика (tasklist) и на текст в окне:
// «открыли окно» и «увели в установку» — разные вещи, и по скриншоту их не отличить.
//
// Обе ветки честного ответа равноправны:
//   * программа на месте  → «Окно «Валентинок» открыто.» + живой процесс;
//   * программы нет (Defender снял файлы — живой факт 15.12.2026) → «не установлены»
//     и отдельная кнопка «Установить оформление».
// Установщик не запускается ни в одной из них.
//
//   node .claude/skills/verifier-electron/scripts/cdp-valentinki-settings.mjs
import { execFile } from 'node:child_process';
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
    // Модальный JS-диалог блокирует страницу целиком (даже Runtime.enable не отвечает).
    // Его снимает браузерная сторона — мимо зависшего рендерера.
    if (msg.method === 'Page.javascriptDialogOpening') {
      ws.send(JSON.stringify({ id: ++seq, method: 'Page.handleJavaScriptDialog', params: { accept: true } }));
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

/**
 * Процессы установщика «Валентинок» на этой машине.
 *
 * Смотрим весь список задач и ищем подстроку в имени образа: имя установщика ASCII
 * («Valentinki-Setup.exe»), поэтому проверка не зависит от языка системы.
 */
function installerProcesses() {
  return new Promise((resolve) => {
    execFile('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
      if (err) {
        resolve([]);
        return;
      }
      const rows = String(stdout).split(/\r?\n/).filter((l) => /Valentinki-Setup/i.test(l));
      resolve(rows.map((l) => (l.split(',')[0] || '').replace(/^"|"$/g, '').trim()).filter(Boolean));
    });
  });
}

/**
 * Следить за появлением установщика, пока идёт клик.
 *
 * Пустой список — установщик не запускался. Это главный признак, который отличает
 * «открыли окно настроек» от «увели в установку»: по тексту окна разницы не видно.
 */
async function watchInstaller(ms = 15000) {
  const seen = new Set();
  const started = Date.now();
  while (Date.now() - started < ms) {
    for (const name of await installerProcesses()) seen.add(name);
    await sleep(500);
  }
  return [...seen];
}

/** Клик по кнопке с точным текстом. */
const CLICK_BTN = (label) => `(() => {
  const btn = Array.from(document.querySelectorAll('button')).find(
    (b) => (b.textContent || '').trim() === ${JSON.stringify(label)},
  );
  if (!btn) return false;
  btn.scrollIntoView({ block: 'center' });
  for (const t of ['mousedown', 'mouseup', 'click']) {
    btn.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }));
  }
  return true;
})()`;

/** Текст блока «Валентинки» в настройках. */
const BLOCK_TEXT = `(() => {
  const h = Array.from(document.querySelectorAll('h3')).find((e) => (e.textContent || '').trim() === 'Валентинки');
  if (!h) return null;
  return (h.closest('div')?.innerText || '').replace(/\\n{2,}/g, '\\n');
})()`;

/** Следы установки в окне — их быть не должно: установка только по явной кнопке. */
const INSTALL_TRACES = /Установка идёт|Распаковываю поставку|Устанавливаю программу|Устанавливаю праздничное|Останавливаю праздничное|Сношу прежнюю установку/;

async function main() {
  const list = await targets();
  if (!list.length) throw new Error('нет ни одной вкладки Electron в CDP');
  const ws = await connect(list[0].webSocketDebuggerUrl);
  const call = makeSession(ws);
  try {
    await call('Runtime.enable');
  } catch {
    // Рендерер мог остаться залипшим после прошлого прогона — навигация обрабатывается
    // браузерной стороной и оживляет его.
    console.log('рендерер не отвечает — будим навигацией');
    await call('Page.navigate', { url: list[0].url });
    await sleep(7000);
    await call('Runtime.enable');
  }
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
    /оформлени/i.test(String(block?.text ?? '')),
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

  // ── 3. Состояние программы: по факту, а не по установщику в поставке ─────
  const state = await evaluate(call, `window.matrica.clientOps.valentinki.status()`);
  const programPresent = state?.installed === true;
  note(
    typeof state?.installed === 'boolean' && state?.supplyAvailable === true,
    'состояние программы читается по факту (реестр + файл менеджера), поставка в клиенте есть',
    {
      installed: state?.installed,
      running: state?.running,
      exePath: state?.exePath ?? '',
      installedVersion: state?.installedVersion ?? '',
      supplyVersion: state?.supplyVersion ?? null,
    },
  );

  // ── 4. Кнопка открывает окно настроек и НЕ запускает установщик ─────────
  const clicked = await evaluate(call, CLICK_BTN('Открыть настройки «Валентинок»'));
  note(clicked === true, 'кнопка «Открыть настройки „Валентинок“» нажата');
  const installerSeen = await watchInstaller(15000);
  const after = await waitFor(
    call,
    `(() => {
      const t = document.body.innerText;
      const m = t.match(/Окно «Валентинок» открыто\\.|Оформление поставлено, окно открыто\\.|не установлены/);
      return m ? m[0] : null;
    })()`,
    'программа отчиталась: окно открыто (или честно сказала, что программы нет)',
    40000,
  );
  note(Boolean(after), 'клиент открыл окно «Валентинок» и отчитался об этом', { строка: after });
  note(
    installerSeen.length === 0,
    'установщик не запускался (в списке задач нет Valentinki-Setup)',
    { процессы: installerSeen },
  );
  const openText = String(await evaluate(call, BLOCK_TEXT));
  note(
    !INSTALL_TRACES.test(openText),
    'в окне нет следов установки (прогресс установки не показывался)',
    { строки: openText.split('\n').filter((l) => l.trim()).slice(0, 6) },
  );
  if (programPresent) {
    const running = await evaluate(call, `window.matrica.clientOps.valentinki.status()`);
    note(running?.running === true, 'процесс «Валентинок» на машине живой', { running: running?.running ?? null });
  } else {
    // Программы на машине нет (Defender снял файлы) — клиент обязан честно сказать об этом
    // и предложить ОТДЕЛЬНОЕ действие установки.
    const hasInstallBtn = await evaluate(
      call,
      `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === 'Установить оформление')`,
    );
    note(
      hasInstallBtn === true,
      'программы нет — клиент предложил отдельную кнопку «Установить оформление» (и не поставил сам)',
      { есть_кнопка_установки: hasInstallBtn },
    );
  }
  await shot(call, '02-after-click');

  // ── 5. Проверка обновлений: только проверка, установку не запускает ──────
  const checked = await evaluate(call, CLICK_BTN('Проверить обновления оформления'));
  note(checked === true, 'кнопка «Проверить обновления оформления» нажата');
  const installerSeenAfterCheck = await watchInstaller(12000);
  const checkText = String(await evaluate(call, BLOCK_TEXT));
  note(
    /Установлена актуальная версия|установлена актуальная версия/.test(checkText),
    'проверка обновлений печатает «Установлена актуальная версия»',
    { строки: checkText.split('\n').filter((l) => l.trim()).slice(-3) },
  );
  note(
    installerSeenAfterCheck.length === 0,
    'проверка обновлений установщик не запускала',
    { процессы: installerSeenAfterCheck },
  );
  note(!INSTALL_TRACES.test(checkText), 'в окне нет следов установки после проверки обновлений');
  await shot(call, '03-after-check');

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
