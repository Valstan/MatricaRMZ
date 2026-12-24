#!/usr/bin/env node
/**
 * CDP e2e-смоук T9: автоподстановка марки двигателя в наименование продукции.
 *
 * Проверяется живьём на карточке продукции (общий рендерер: десктоп и веб-админка):
 *   1. пустое «Наименование изделия» заполняется выбранной маркой двигателя;
 *   2. своё (ручное) наименование не затирается сменой марки;
 *   3. стёртое в ноль поле снова считается пустым и заполняется при выборе марки;
 *   4. автозначение прежней марки при смене марки заменяется новой;
 *   5. сохранение с пустым наименованием при заполненной марке заблокировано
 *      понятным сообщением оператору.
 *
 *   node .claude/skills/verifier-electron/scripts/cdp-product-name-autofill.mjs
 *
 * Окружение:
 *   MATRICA_CDP_PORT   — порт CDP (по умолчанию 9222; веб-админка — свой порт)
 *   MATRICA_CDP_MATCH  — подстрока URL цели (например, 127.0.0.1:5173 или 127.0.0.1:5188)
 *   SMOKE_MODE         — desktop | web (для имени отчёта)
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
const MATCH = process.env.MATRICA_CDP_MATCH || '';
const MODE = process.env.SMOKE_MODE || 'desktop';
const OUT_DIR = '.verifier-electron';
const OUT = `${OUT_DIR}/cdp-product-name-autofill-${MODE}-report.json`;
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
    const timer = setTimeout(() => reject(new Error('мост CDP не открылся')), 10000);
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
  const res = await call('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  if (res.exceptionDetails) {
    const detail = res.exceptionDetails.exception?.description ?? res.exceptionDetails.text;
    throw new Error(`исключение в странице: ${String(detail).slice(0, 300)}`);
  }
  return res.result?.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function bridge(call, expression, timeoutMs = 20000) {
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('таймаут моста')), timeoutMs));
  return Promise.race([evaluate(call, expression), timeout]);
}

async function waitFor(call, expr, what, timeoutMs = 20000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try {
      last = await evaluate(call, `(() => { try { return (${expr}); } catch (e) { return null; } })()`);
      if (last) return last;
    } catch (e) {
      last = `ошибка: ${String(e).slice(0, 120)}`;
    }
    await sleep(350);
  }
  throw new Error(`не дождались: ${what} (последнее значение: ${JSON.stringify(last)})`);
}

async function shot(call, name) {
  try {
    const res = await call('Page.captureScreenshot', { format: 'png' });
    const path = `${OUT_DIR}/cdp-product-name-${MODE}-${name}.png`;
    writeFileSync(path, Buffer.from(res.data, 'base64'));
    console.log(`      снимок: ${path}`);
  } catch (e) {
    console.log(`      снимок не снят (${String(e?.message ?? e).slice(0, 60)})`);
  }
}

/** Закрыть модальные оверлеи (приветствие, черновики). */
async function dismissOverlays(call) {
  for (let i = 0; i < 8; i++) {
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

async function clickButton(call, text, title) {
  return evaluate(
    call,
    `(() => {
      const wanted = ${JSON.stringify(text)};
      const title = ${JSON.stringify(title ?? null)};
      const btn = Array.from(document.querySelectorAll('button')).find((b) => {
        if (title && (b.getAttribute('title') || '') === title) return true;
        return (b.textContent || '').replace(/\\u200f/g, '').trim() === wanted;
      });
      if (!btn) return false;
      btn.scrollIntoView({ block: 'center' });
      for (const type of ['mousedown', 'mouseup', 'click']) {
        btn.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      }
      return true;
    })()`,
  );
}

/** Закрыть карточку; если всплыл save-guard — отказаться от сохранения. */
async function closeCard(call) {
  await clickButton(call, 'Закрыть карточку');
  await sleep(1000);
  const discarded = await evaluate(
    call,
    `(() => {
      const b = Array.from(document.querySelectorAll('button')).find((x) =>
        ((x.textContent ?? '') + '').trim().startsWith('Не сохранять'),
      );
      if (!b) return false;
      b.click();
      return true;
    })()`,
  );
  if (discarded) await sleep(1200);
  return discarded;
}

async function openTab(call, label, group) {
  return evaluate(
    call,
    `(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const txt = (el) => (el.textContent || '').replace(/\\u200f/g, '').trim();
      const clean = (s) => s.replace(/^[▫▸▾\\uFE0F\\s]+/, '').replace(/^[^\\p{L}\\p{N}]+/u, '').replace(/\\d+$/, '').trim().toLowerCase();
      const click = (el) => {
        el.scrollIntoView({ block: 'center' });
        for (const type of ['mousedown', 'mouseup', 'click']) {
          el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
        }
      };
      let ov = document.querySelector('.v3-menu-overlay');
      if (!ov) {
        let b = document.elementFromPoint(75, 17)?.closest('button');
        if (!b || !/МЕНЮ/i.test(txt(b))) {
          b = Array.from(document.querySelectorAll('button')).filter(visible).find((x) => /МЕНЮ/i.test(txt(x)));
        }
        if (b) { click(b); await wait(1200); }
        ov = document.querySelector('.v3-menu-overlay');
      }
      const scope = ov ?? document;
      const g = Array.from(scope.querySelectorAll('button')).find((x) => clean(txt(x)) === ${JSON.stringify(group.toLowerCase())});
      if (!g) return { ok: false, reason: 'группа не найдена' };
      if (txt(g).startsWith('▸')) { click(g); await wait(1200); }
      const scope2 = document.querySelector('.v3-menu-overlay') ?? scope;
      const cands = Array.from(scope2.querySelectorAll('button')).filter((x) => x !== g);
      const want = ${JSON.stringify(label.toLowerCase())};
      const inGroup = cands.filter((x) => (g.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
      const pool = inGroup.length ? inGroup : cands;
      const it = pool.find((x) => clean(txt(x)) === want) ?? pool.find((x) => clean(txt(x)).startsWith(want));
      if (!it) return { ok: false, reason: 'пункт не найден' };
      click(it);
      await wait(1800);
      if (document.querySelector('.v3-menu-overlay')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await wait(600);
      }
      return { ok: true };
    })()`,
  );
}

const BRAND_LABEL = 'Марка двигателя';
const NAME_LABEL = 'Наименование изделия';
const NUMBER_LABEL = 'Номер двигателя';
const NAME_REQUIRED = 'У карточки изделия должно быть наименование';

async function readField(call, label) {
  return evaluate(
    call,
    `(() => {
      const row = Array.from(document.querySelectorAll('.card-row')).find(
        (r) => ((r.firstElementChild?.textContent ?? '') + '').trim() === ${JSON.stringify(label)},
      );
      const input = row ? row.querySelector('input') : null;
      return input ? String(input.value) : null;
    })()`,
  );
}

async function setField(call, label, value) {
  return evaluate(
    call,
    `(() => {
      const row = Array.from(document.querySelectorAll('.card-row')).find(
        (r) => ((r.firstElementChild?.textContent ?? '') + '').trim() === ${JSON.stringify(label)},
      );
      const input = row ? row.querySelector('input') : null;
      if (!input) return { ok: false, reason: 'нет поля' };
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      return { ok: true };
    })()`,
  );
}

async function selectBrand(call, label) {
  const typed = await setField(call, BRAND_LABEL, label);
  if (!typed?.ok) return { ok: false, reason: typed?.reason ?? 'нет поля марки' };
  await sleep(700);
  let last = null;
  for (let i = 0; i < 25; i++) {
    const r = await evaluate(
      call,
      `(() => {
        const opts = Array.from(document.querySelectorAll('[data-idx]')).filter((el) => {
          const b = el.getBoundingClientRect();
          return b.width > 0 && b.height > 0;
        });
        const hit = opts.find((el) => ((el.textContent ?? '') + '').includes(${JSON.stringify(label)}));
        if (!hit) return { ok: false, count: opts.length };
        hit.click();
        return { ok: true, text: ((hit.textContent ?? '') + '').trim().slice(0, 120) };
      })()`,
    );
    last = r;
    if (r?.ok) return r;
    await sleep(300);
  }
  return { ok: false, reason: 'вариант не найден', last };
}

async function loginAsSuper(call) {
  const wantUser = 'valstan';
  let status = await bridge(
    call,
    `(async () => { const s = await window.matrica.auth.status(); return { loggedIn: !!s?.loggedIn, user: String(s?.user?.username ?? '') }; })()`,
  ).catch((e) => ({ loggedIn: false, user: '', error: String(e?.message ?? e) }));
  if (status?.loggedIn && status.user !== wantUser) {
    await bridge(call, `(async () => { try { await window.matrica.auth.logout({}); } catch (e) {} return true; })()`).catch(() => null);
    await sleep(1200);
    status = { loggedIn: false, user: '' };
  }
  if (!status?.loggedIn) {
    await call('Page.reload', { ignoreCache: true });
    await sleep(7000);
    await dismissOverlays(call);
    const needLogin = await evaluate(call, `!!document.querySelector('input[type="password"]')`);
    if (needLogin) {
      const ok = await evaluate(
        call,
        `(() => {
          const setVal = (el, v) => {
            const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
            setter.call(el, v);
            el.dispatchEvent(new Event('input', { bubbles: true }));
          };
          const inputs = Array.from(document.querySelectorAll('input'));
          const login = inputs.find((i) => i.type !== 'password' && i.type !== 'checkbox' && i.type !== 'hidden');
          const pass = inputs.find((i) => i.type === 'password');
          if (!login || !pass) return false;
          setVal(login, ${JSON.stringify(wantUser)});
          setVal(pass, 'valstan-dev');
          const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'Войти');
          if (!btn) return false;
          btn.click();
          return true;
        })()`,
      );
      if (ok) await sleep(6000);
    }
    status = await bridge(
      call,
      `(async () => { const s = await window.matrica.auth.status(); return { loggedIn: !!s?.loggedIn, user: String(s?.user?.username ?? '') }; })()`,
    ).catch((e) => ({ loggedIn: false, user: '', error: String(e?.message ?? e) }));
  }
  return { ok: status?.loggedIn === true && status?.user === wantUser, ...status };
}

async function main() {
  const list = await targets();
  const t = (MATCH && list.find((p) => String(p.url).includes(MATCH))) || list[0];
  if (!t) throw new Error('нет renderer-таргета — окно не открылось');
  console.log(`режим: ${MODE}; target: ${t.url}`);
  const ws = await connect(t.webSocketDebuggerUrl);
  const call = makeSession(ws);
  await call('Runtime.enable');
  await call('Page.enable');
  await sleep(1500);

  const login = await loginAsSuper(call);
  note(login.ok, 'вход в клиент', login);
  if (!login.ok) throw new Error(`логин не прошёл: ${JSON.stringify(login)}`);
  await dismissOverlays(call);

  const opened = await openTab(call, 'Продукция', 'Производство');
  note(opened?.ok === true, 'открыт раздел «Продукция»', opened);
  if (!opened?.ok) throw new Error(`раздел «Продукция» не открылся: ${JSON.stringify(opened)}`);

  // Вторая марка — фикстура. Создаём её до открытия карточки (карточка читает
  // справочник марок при монтировании), поэтому в списке вариантов она есть.
  const brandB = `СМОК-МАРКА-${Date.now().toString().slice(-5)}`;
  const createdB = await bridge(
    call,
    `(async () => {
      const types = await window.matrica.admin.entityTypes.list();
      const rows = Array.isArray(types) ? types : (types?.rows ?? types?.items ?? []);
      const t = (rows ?? []).find((x) => String(x.code ?? '') === 'engine_brand');
      if (!t) return { ok: false, reason: 'нет типа engine_brand' };
      const created = await window.matrica.admin.entities.create(String(t.id));
      const id = String(created?.id ?? '');
      if (!id) return { ok: false, reason: 'сущность не создана' };
      const set = await window.matrica.admin.entities.setAttr(id, 'name', ${JSON.stringify(brandB)});
      let sync = null;
      try { sync = await window.matrica.sync.run(); } catch (e) {}
      return { ok: set?.ok === true, id, syncOk: sync?.ok === true };
    })()`,
    40000,
  );
  note(createdB?.ok === true, `создана вторая марка «${brandB}» (фикстура)`, createdB?.ok ? undefined : createdB);
  await sleep(1200);

  const created = await clickButton(call, '+Двигатель', 'Добавить двигатель');
  note(created === true, 'нажата «+Двигатель»');
  if (!created) throw new Error('нет кнопки «+Двигатель»');
  await waitFor(call, `!!document.querySelector('[data-product-type]')`, 'поле «Вид продукции»', 25000);

  const smokeNumber = `СМОК-Т9-${Date.now().toString().slice(-6)}`;
  const numSet = await setField(call, NUMBER_LABEL, smokeNumber);
  note(numSet?.ok === true, 'карточке задан номер для поиска', { number: smokeNumber });

  const typeClicked = await evaluate(
    call,
    `(() => {
      const b = document.querySelector('[data-product-type-option="product"]');
      if (!b) return false;
      b.click();
      return true;
    })()`,
  );
  note(typeClicked === true, 'выбран вид продукции «Изделие»');
  if (!typeClicked) throw new Error('нет кнопки вида «Изделие»');
  await sleep(600);

  const initial = await readField(call, NAME_LABEL);
  note(initial === '', 'у нового изделия поле «Наименование изделия» пустое', { value: initial });

  const brandA = 'TEST-BRAND';
  const selA1 = await selectBrand(call, brandA);
  note(selA1.ok, `выбрана марка «${brandA}» (пустое поле)`, selA1.ok ? undefined : selA1);
  await sleep(600);
  const afterA1 = await readField(call, NAME_LABEL);
  note(afterA1 === brandA, 'пустое наименование заполнилось маркой', { value: afterA1 });
  await shot(call, '1-autofilled');

  // Смена марки на вторую (фикстура создана до открытия карточки).
  const selB = await selectBrand(call, brandB);
  note(selB.ok, `смена марки на «${brandB}» при автозначении`, selB.ok ? undefined : selB);
  await sleep(700);
  const afterChange = await readField(call, NAME_LABEL);
  note(afterChange === brandB, 'автозначение прежней марки заменено новой маркой', { value: afterChange });

  // Своё наименование не затирается сменой марки (возвращаемся на TEST-BRAND).
  const ownName = `СМОК-Т9-СВОЁ-${Date.now().toString().slice(-4)}`;
  await setField(call, NAME_LABEL, ownName);
  await sleep(400);
  const selA2 = await selectBrand(call, brandA);
  note(selA2.ok, `смена марки на «${brandA}» при своём наименовании`, selA2.ok ? undefined : selA2);
  await sleep(600);
  const afterOwn = await readField(call, NAME_LABEL);
  note(afterOwn === ownName, 'своё наименование не затёрто сменой марки', { value: afterOwn });

  // Стёртое в ноль поле снова считается пустым; выбираем другую марку (текущая —
  // TEST-BRAND), чтобы путь ввода новой марки был тот же, что у оператора.
  await setField(call, NAME_LABEL, '');
  await sleep(400);
  const selB2 = await selectBrand(call, brandB);
  note(selB2.ok, `выбор марки «${brandB}» при стёртом поле`, selB2.ok ? undefined : selB2);
  await sleep(600);
  const afterClear = await readField(call, NAME_LABEL);
  note(afterClear === brandB, 'стёртое в ноль поле снова заполняется маркой', { value: afterClear });

  // Сначала сохраняем карточку с валидным именем — фиксируем committed-состояние.
  await setField(call, NAME_LABEL, ownName);
  await sleep(400);
  const save2 = await clickButton(call, 'Сохранить', 'Сохранить изменения');
  note(save2 === true, 'нажато «Сохранить» с наименованием');
  const saved = await waitFor(call, `document.body.innerText.includes('Сохранено')`, 'итог сохранения', 25000).catch(() => false);
  note(saved === true, 'карточка сохранилась');
  await shot(call, '2-saved');

  await bridge(call, `(async () => { try { await window.matrica.sync.run(); } catch (e) {} return true; })()`, 40000).catch(() => null);
  const verify = await bridge(
    call,
    `(async () => {
      for (let i = 0; i < 10; i++) {
        const list = await window.matrica.engines.list();
        const rows = Array.isArray(list) ? list : (list?.engines ?? list?.rows ?? []);
        const hit = (rows ?? []).find((e) => String(e.engineNumber ?? '') === ${JSON.stringify(smokeNumber)});
        if (hit) {
          const c = await window.matrica.engines.card.get(String(hit.id));
          const name = String(c?.attributes?.product_name ?? c?.row?.product_name ?? '');
          const ptype = String(c?.attributes?.product_type ?? c?.row?.product_type ?? '');
          const brandId = String(c?.attributes?.engine_brand_id ?? c?.row?.engine_brand_id ?? '');
          return { ok: true, id: String(hit.id), name, ptype, brandId, rowBrand: c?.row?.engine_brand ?? '' };
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      return { ok: false, reason: 'карточка не найдена в списке' };
    })()`,
    60000,
  );
  note(
    verify?.ok === true && verify.name === ownName && verify.ptype === 'product',
    'сохранённое наименование и вид лежат в карточке',
    verify,
  );
  await shot(call, '3-card');

  // Имя сохранено; теперь стираем его и пробуем сохранить — гейт должен отбить.
  await setField(call, NAME_LABEL, '');
  await sleep(400);
  const saveBtns = await evaluate(
    call,
    `(() =>
      Array.from(document.querySelectorAll('button'))
        .filter((b) => (b.getAttribute('title') || '') === 'Сохранить изменения')
        .map((b) => ({
          disabled: b.disabled,
          visible: b.getBoundingClientRect().width > 0,
          inBar: !!b.closest('.card-action-bar'),
          text: (b.textContent || '').trim().slice(0, 40),
        })))()`,
  );
  const save1 = await clickButton(call, 'Сохранить', 'Сохранить изменения');
  note(save1 === true, 'нажато «Сохранить» с пустым наименованием', saveBtns);
  const blocked = await waitFor(call, `document.body.innerText.includes(${JSON.stringify(NAME_REQUIRED)})`, 'отказ по пустому наименованию', 12000).catch(
    () => false,
  );
  await sleep(1200);
  const saveStatusText = await evaluate(
    call,
    `(() => {
      const text = document.body.innerText ?? '';
      const i = text.indexOf('Ошибка');
      const j = text.indexOf('Сохранено');
      const k = text.indexOf('У карточки изделия');
      const statuses = Array.from(document.querySelectorAll('div'))
        .filter((d) => d.children.length === 0)
        .map((d) => ((d.textContent ?? '') + '').trim())
        .filter((t) => t.startsWith('Ошибка') || t === 'Сохранено' || t.startsWith('Сохраняю'))
        .slice(0, 6);
      return {
        err: i >= 0 ? text.slice(i, i + 140) : null,
        saved: j >= 0 ? text.slice(j, j + 60) : null,
        req: k >= 0 ? text.slice(k, k + 140) : null,
        statuses,
      };
    })()`,
  ).catch(() => null);
  const afterBlocked = await bridge(
    call,
    `(async () => {
      const list = await window.matrica.engines.list();
      const rows = Array.isArray(list) ? list : (list?.engines ?? list?.rows ?? []);
      const hit = (rows ?? []).find((e) => String(e.engineNumber ?? '') === ${JSON.stringify(smokeNumber)});
      if (!hit) return { found: false };
      const c = await window.matrica.engines.card.get(String(hit.id));
      return {
        found: true,
        name: c?.row?.product_name ?? null,
        ptype: c?.row?.product_type ?? null,
        brand: c?.row?.engine_brand ?? null,
      };
    })()`,
    20000,
  ).catch(() => null);
  note(blocked === true, 'сохранение с пустым наименованием заблокировано', { saveStatusText, afterBlocked });
  note(afterBlocked?.name === ownName, 'пустое имя не записалось в карточку', afterBlocked);
  await shot(call, '4-blocked');

  await closeCard(call);
  const cleanup = await bridge(
    call,
    `(async () => {
      const out = { card: null, brands: [] };
      if (${JSON.stringify(verify?.id ?? '')}) {
        const r = await window.matrica.engines.delete(${JSON.stringify(verify?.id ?? '')}, 'смоук T9: автоподстановка марки');
        out.card = { ok: r?.ok === true, error: String(r?.error ?? '') };
      }
      const ids = new Set();
      try {
        const types = await window.matrica.admin.entityTypes.list();
        const rows = Array.isArray(types) ? types : (types?.rows ?? types?.items ?? []);
        const t = (rows ?? []).find((x) => String(x.code ?? '') === 'engine_brand');
        if (t) {
          const list = await window.matrica.admin.entities.listByEntityTypeWithAttrs(String(t.id));
          const brands = Array.isArray(list) ? list : (list?.rows ?? list?.items ?? []);
          for (const b of brands ?? []) {
            const name = String(b?.attributes?.name ?? b?.name ?? '');
            if (name.startsWith('СМОК-МАРКА-')) ids.add(String(b.id));
          }
        }
      } catch (e) {}
      for (const id of ids) {
        if (!id) continue;
        try {
          const r = await window.matrica.admin.entities.detachLinksAndDelete(id);
          out.brands.push({ id, ok: r?.ok === true, error: String(r?.error ?? '') });
        } catch (e) {
          out.brands.push({ id, ok: false, error: String(e) });
        }
      }
      try { await window.matrica.sync.run(); } catch (e) {}
      return out;
    })()`,
    60000,
  );
  note(cleanup?.card?.ok === true, 'карточка-фикстура убрана', cleanup?.card);
  note((cleanup?.brands ?? []).length === 0 || cleanup.brands.every((b) => b.ok), 'созданные смоуком марки убраны', cleanup?.brands);

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(OUT, JSON.stringify({ mode: MODE, verdict: failed.length === 0 ? 'PASS' : 'FAIL', steps }, null, 2));
  console.log(`\nИтог: ${steps.length - failed.length}/${steps.length} PASS — ${OUT}`);
  return failed.length === 0 ? 0 : 1;
}

main()
  .then((code) => closeAll().then(() => process.exit(code)))
  .catch(async (e) => {
    console.error(`Смоук упал: ${String(e?.message ?? e)}`);
    await closeAll();
    process.exit(1);
  });
