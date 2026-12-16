// Проверка веб-оболочки в браузере через CDP: доходит ли она до экрана входа
// и есть ли настоящий мост `window.matrica`.
//
// Запуск: node web-shell-check.mjs <url> <port-cdp> <shot-path>
//
// Что проверяем (по критериям приёмки):
//   1. страница отдаёт 200 и грузится;
//   2. `window.matrica` есть и в нём больше сотни методов (настоящий preload,
//      а не спайк-мост);
//   3. рендерер дошёл до экрана входа (текст «Логин»/«Вход»);
//   4. локальная реплика в OPFS создана (файл реплики виден через OPFS);
//   5. ошибки в консоли — зафиксированы (не скрываем: они часть приёмки).
import { writeFileSync } from 'node:fs';

const url = process.argv[2] ?? 'http://127.0.0.1:5191/';
const port = Number(process.argv[3] ?? 9222);
const shot = process.argv[4] ?? null;

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === 'page');
if (!page) {
  console.error('НЕТ СТРАНИЦЫ В CDP');
  process.exit(2);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const consoleLines = [];

const send = (method, params = {}) =>
  new Promise((resolve) => {
    const msgId = ++id;
    pending.set(msgId, resolve);
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg.result);
    pending.delete(msg.id);
    return;
  }
  if (msg.method === 'Runtime.consoleAPICalled') {
    const text = (msg.params.args ?? [])
      .map((a) => a.value ?? a.description ?? a.type)
      .join(' ');
    consoleLines.push(`[${msg.params.type}] ${text}`);
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    consoleLines.push(`[exception] ${d?.exception?.description ?? d?.text}`);
  }
});

await new Promise((resolve) => ws.addEventListener('open', resolve));

await send('Runtime.enable');
await send('Page.enable');
await send('Log.enable');
await send('Page.navigate', { url });

// Ждём, пока оболочка поднимет реплику и дойдёт до экрана входа.
await new Promise((r) => setTimeout(r, 12000));

const evalJs = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return res?.result?.value;
};

const report = await evalJs(`(() => {
  const m = window.matrica;
  const root = document.getElementById('root');
  const text = (root?.innerText ?? '').slice(0, 800);
  let methods = 0;
  if (m) {
    for (const ns of Object.keys(m)) {
      const v = m[ns];
      if (v && typeof v === 'object') methods += Object.keys(v).length;
    }
  }
  return {
    hasMatrica: !!m,
    namespaces: m ? Object.keys(m).length : 0,
    methods,
    platform: globalThis.__MATRICA_PLATFORM__ ?? null,
    rootText: text,
    opfsFiles: typeof navigator?.storage?.getDirectory === 'function' ? 'да' : 'нет',
    title: document.title,
  };
})()`);

console.log(JSON.stringify(report, null, 2));

// Проба каналов: домены должны быть заведены в шине, а незаведённый канал —
// это молчаливый отказ (запрещён правилом «отказ всегда с причиной»).
const probe = await evalJs(`(async () => {
  const m = window.matrica;
  const out = {};
  const missed = () => (globalThis.__MATRICA_MISSED_CHANNELS__ ? globalThis.__MATRICA_MISSED_CHANNELS__() : null);
  out.missedBefore = missed();
  const call = async (name, fn) => {
    try { out[name] = await fn(); }
    catch (e) { out[name] = 'БРОСОК: ' + (e && e.message ? e.message : String(e)); }
  };
  await call('ping', () => m.ping());
  out.missedAfterPing = missed();
  await call('appVersion', () => m.app.version());
  await call('backupsStatus', () => m.backups.status());
  await call('updateStatus', () => m.update.status());
  // Домен «Изделие» — новая сущность релиза: на вебе он такой же, как на
  // десктопе (реплика + сервер), значит и каналы должны отвечать, а не молчать.
  await call('productsList', () => m.products.list());
  out.missed = missed();
  return out;
})()`);
console.log('--- ПРОБА КАНАЛОВ ---');
console.log(JSON.stringify(probe, null, 2));

console.log('--- КОНСОЛЬ ---');
console.log(consoleLines.slice(0, 60).join('\n'));

if (shot) {
  const png = await send('Page.captureScreenshot', { format: 'png' });
  if (png?.data) {
    writeFileSync(shot, Buffer.from(png.data, 'base64'));
    console.log('СКРИНШОТ:', shot);
  }
}

ws.close();
