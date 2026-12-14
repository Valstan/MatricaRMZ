#!/usr/bin/env node
// CDP e2e-смоук: подписи печатной формы ПП из базы сотрудников (заказ владельца 07.12.2026).
//
// Проверяем живьём на стенде правила модуля, а не «код есть»:
//   1) выбор сотрудника в блоке подписей сам подставляет должность и «И.О. Фамилия»;
//   2) ЧЕРНОВИК — подписи живые: смена должности в карточке меняет подпись сама;
//   3) УТВЕРЖДЁННАЯ — подписи зафиксированы снимком: та же правка карточки подпись не меняет;
//   4) в окне печати у утверждённой программы блок подписей только для чтения.
//
//   $env:MATRICA_CDP_PORT = '9223'; node .claude/skills/verifier-electron/scripts/cdp-pp-signature-employee-autofill.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9223';
const OUT_DIR = '.verifier-electron';
const OUT = `${OUT_DIR}/cdp-pp-signature-employee-autofill-report.json`;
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

async function appTarget() {
  const list = await targets();
  return list.find((t) => String(t.url).includes('5174')) ?? list[0] ?? null;
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        /* уже мёртв */
      }
      reject(new Error('мост CDP не открылся за 10 с'));
    }, 10000);
    ws.on('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

let msgId = 0;
const pending = new Map();
function send(ws, method, params = {}, timeoutMs = 30000) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`timeout ${method}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

function onMessage(raw) {
  let msg;
  try {
    msg = JSON.parse(raw.toString());
  } catch {
    return;
  }
  if (msg.id && pending.has(msg.id)) {
    const entry = pending.get(msg.id);
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) entry.reject(new Error(`${msg.error.message} (${entry.reject.name})`));
    else entry.resolve(msg.result);
  }
}

async function evaluate(ws, expression, timeoutMs = 30000) {
  const result = await send(
    ws,
    'Runtime.evaluate',
    { expression: `(async () => { ${HELPERS} ${expression} })()`, awaitPromise: true, returnByValue: true },
    timeoutMs,
  );
  if (result.exceptionDetails) {
    throw new Error(
      `page error: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`,
    );
  }
  return result.result?.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(ws, name) {
  try {
    const s = await send(ws, 'Page.captureScreenshot', { format: 'png' }, 15000);
    const p = `${OUT_DIR}/cdp-pp-signature-employee-autofill-${name}.png`;
    writeFileSync(p, Buffer.from(s.data, 'base64'));
    return p;
  } catch (e) {
    return `screenshot failed: ${e.message}`;
  }
}

const HELPERS = `
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const setVal = (el, v) => {
    const proto = el instanceof window.HTMLSelectElement ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const byText = (label) => [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes(label));
  /**
   * Дождаться кнопки. Одноразовая проверка не катит: кнопка «Новый план»
   * рисуется только при canEdit, а карта прав рендерера доезжает ПОСЛЕ входа
   * (грабля PC79) — на холодном клиенте кнопки ещё нет, а через пару
   * секунд она уже на экране. Поэтому ждём, а не ругаемся сразу.
   */
  const waitForText = async (label, ms = 40000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const b = byText(label);
      if (b) return b;
      await wait(500);
    }
    return null;
  };
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = byText('За работу!') ?? byText('Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
  const navToProgram = async () => {
    if (!document.querySelector('.v3-menu-overlay')) {
      const el = document.elementFromPoint(75, 17); const b = el && el.closest('button');
      if (!b) return { ok: false, reason: 'кнопка МЕНЮ не найдена' };
      b.click(); await wait(1000);
    }
    const ov = document.querySelector('.v3-menu-overlay');
    if (!ov) return { ok: false, reason: 'оверлей меню не открылся' };
    const groups = [...ov.querySelectorAll('button')];
    const g = groups.find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim().startsWith('Производство'));
    if (!g) return { ok: false, reason: 'группа «Производство» не найдена' };
    if (txt(g).startsWith('▸')) { g.click(); await wait(900); }
    const it = [...document.querySelectorAll('.v3-menu-overlay button')].find((x) => txt(x).includes('Производственная программа'));
    if (!it) return { ok: false, reason: 'пункт «Производственная программа» не найден' };
    it.click(); await wait(2500);
    return { ok: true };
  };
  /** Плитка программы в списке — по названию из реплики (название программы собирается само). */
  const openProgramById = async (id) => {
    const res = await window.matrica.productionProgram.list();
    const row = (res.ok ? res.rows : []).find((r) => r.id === id);
    const title = String(row?.title ?? '').trim();
    const tiles = [...document.querySelectorAll('[data-pp-tile="card"]')].filter(visible);
    const tile = tiles.find((t) => title && txt(t).includes(title));
    if (!tile) return { ok: false, reason: 'плитка программы не найдена', title, tiles: tiles.length };
    click(tile); await wait(2500);
    return { ok: true, title };
  };
  /** Строки блока подписей ПП — по полю «Должность» (только у них такое поле есть). */
  const sigRows = () => [...document.querySelectorAll('[data-list-row="true"]')].filter((r) => r.querySelector('input[placeholder^="Должность"]'));
  const sigState = () => sigRows().map((r) => ({
    caption: r.querySelector('input[placeholder^="Должность"]')?.value ?? '',
    employee: r.querySelector('input[placeholder*="Сотрудник"]')?.value ?? '',
    fio: r.querySelector('input[placeholder^="ФИО"]')?.value ?? '',
    hint: txt(r.querySelector('div[style*="min-height"]')),
  }));
  /** Панель печати — снимок подписей (окно печати читает программу, а не правит её). */
  const printPanelState = () => {
    const rows = [...document.querySelectorAll('[data-print-signature-row]')];
    const frame = document.querySelector('iframe[title="Предпросмотр печатной формы"]');
    let sheet = '';
    try { sheet = frame?.contentDocument?.body?.innerText ?? ''; } catch (e) { sheet = 'ERR ' + e.message; }
    return {
      rows: rows.map((r) => txt(r)),
      // В окне печати у строки есть ТОЛЬКО галочка «печатается» — править состав нельзя.
      editable: rows.some((r) =>
        [...r.querySelectorAll('input')].some((i) => i.type !== 'checkbox'),
      ),
      frozenNote: (() => {
        const nodes = [...document.querySelectorAll('span')].filter((s) => txt(s).includes('подписи зафиксированы'));
        return nodes.length ? txt(nodes[nodes.length - 1]) : '';
      })(),
      sheetHasName: sheet.includes('Тестов'),
      sheetHasPosition: sheet.includes('Мастер участка') || sheet.includes('Старший мастер участка'),
      sheetSnippet: sheet.slice(0, 400),
    };
  };
  /** Правка должности в карточке + доводка до сервера (иначе перезагрузка клиента откатит правку). */
  const setCardPosition = async (id, value) => {
    const r = await window.matrica.employees.setAttr(id, 'role', value);
    await wait(1200);
    try { await window.matrica.sync.run(); } catch (e) {}
    await wait(2500);
    return r;
  };
  /** Статус программы — селект в шапке (единственный с опцией «Утверждён»). */
  const setStatus = async (value) => {
    const sel = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'approved'));
    if (!sel) return { ok: false, reason: 'селект статуса не найден' };
    setVal(sel, value);
    await wait(1200);
    return { ok: true, value: sel.value };
  };
`;

/**
 * Должности-фикстуры: карточка сотрудника меняется на глазах, подпись должна
 * ехать за ней (черновик) или остаться на снимке (утверждённая).
 */
const POS_1 = 'Мастер участка';
const POS_2 = 'Старший мастер участка';
const POS_3 = 'Ведущий инженер';

async function main() {
  const target = await appTarget();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  const ws = await connect(target.webSocketDebuggerUrl);
  ws.on('message', (raw) => onMessage(raw));
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  await send(ws, 'Page.reload', { ignoreCache: true });
  await sleep(5000);

  // 1. Вход СУПЕРАДМИНОМ (ему доступно ведение плана).
  //
  // ⚠️ Раньше смоук принимал «уже залогинен» — кем угодно. Сессия клиента
  // переживает прогон, и после захода за `verify` (admin) кнопки «Новый план»
  // на экране нет: у admin нет права `production_program.edit`. Теперь вход
  // строгий — роль superadmin, иначе вход заново мостом `auth.login` (форма
  // после logout не появляется, `Page.reload` роняет клиент — грабли скилла).
  const login = await evaluate(
    ws,
    `const st = await window.matrica.auth.status();
     const isSuper = st?.loggedIn && st?.user?.role === 'superadmin';
     if (isSuper) return { ok: true, already: true, who: st?.user?.username ?? null, role: st?.user?.role ?? null };
     if (st?.loggedIn) {
       const r = await window.matrica.auth.login({ username: 'valstan', password: 'valstan-dev' });
       const s2 = await window.matrica.auth.status();
       return { ok: Boolean(s2?.loggedIn) && s2?.user?.role === 'superadmin', relogin: true, who: s2?.user?.username ?? null, role: s2?.user?.role ?? null, error: r?.error ?? null };
     }
     const inputs = [...document.querySelectorAll('input')].filter(visible);
     const pwd = inputs.find((i) => i.type === 'password');
     const user = inputs.find((i) => i.type !== 'password');
     if (!pwd || !user) return { ok: false, reason: 'форма входа не найдена' };
     setVal(user, 'valstan'); await wait(300);
     setVal(pwd, 'valstan-dev'); await wait(300);
     const btn = [...document.querySelectorAll('button')].find((b) => txt(b) === 'Войти');
     if (!btn) return { ok: false, reason: 'кнопки «Войти» нет' };
     click(btn); await wait(4500);
     const s2 = await window.matrica.auth.status();
     return { ok: Boolean(s2?.loggedIn) && s2?.user?.role === 'superadmin', who: s2?.user?.username ?? null, role: s2?.user?.role ?? null };`,
  );
  note(login.ok, 'вход суперадмином', login);
  if (!login.ok) throw new Error('логин не прошёл');
  // ⚠️ После мостового входа карта прав РЕНДЕРЕРА не освежается: сессия уже
  // суперадмин, а кнопка «Новый план» (нужна права production_program.edit)
  // ещё не появилась — проверено на стенде. Лечится перезагрузкой страницы.
  if (login.relogin) {
    await send(ws, 'Page.reload', { ignoreCache: true });
    await sleep(6000);
  }
  await sleep(1500);
  await evaluate(ws, `await dismissModals(); return true;`);

  // 2. Чистим прошлые прогоны: планы и карточку-фикстуру.
  const cleanup = await evaluate(
    ws,
    `const res = await window.matrica.productionProgram.list();
     let removed = 0;
     if (res.ok) for (const p of res.rows) { const r = await window.matrica.productionProgram.remove(p.id); if (r.ok) removed += 1; }
     const emps = await window.matrica.employees.list();
     let empRemoved = 0;
     for (const e of (emps ?? [])) {
       if (String(e.fullName ?? '').includes('Смоук')) {
         const r = await window.matrica.employees.delete(e.id);
         if (r?.ok) empRemoved += 1;
       }
     }
     return { removed, empRemoved };`,
  );
  note(true, 'прошлые прогоны убраны (планы и карточка-фикстура)', cleanup);
  await evaluate(ws, `try { await window.matrica.sync.run(); } catch (e) {} return true;`);
  await sleep(4000);

  // 3. Фикстура: сотрудник с раздельными полями и должностью.
  const emp = await evaluate(
    ws,
    `const c = await window.matrica.employees.create();
     if (!c?.ok && !c?.id) return { ok: false, error: c?.error ?? 'create failed' };
     const id = c.id;
     // Уникальное отчество на прогон: подсказка выбора сотрудника ищет точное
     // совпадение подписи — с одинаковыми именами она неоднозначна (выбралась бы
     // чужая карточка с тем же именем, и правка должности ушла бы не туда).
     const token = 'Тест' + Math.random().toString(36).slice(2, 6).toUpperCase();
     await window.matrica.employees.setAttr(id, 'full_name', 'Тестов Смоук ' + token);
     await window.matrica.employees.setAttr(id, 'last_name', 'Тестов');
     await window.matrica.employees.setAttr(id, 'first_name', 'Смоук');
     await window.matrica.employees.setAttr(id, 'middle_name', token);
     await window.matrica.employees.setAttr(id, 'role', ${JSON.stringify(POS_1)});
     const list = await window.matrica.employees.list();
     const me = (list ?? []).find((e) => e.id === id);
     return { ok: true, id, fullName: me?.fullName ?? null, position: me?.position ?? null, token,
              label: [me?.fullName, me?.position].filter(Boolean).join(' · ') };`,
  );
  note(emp.ok && emp.position === POS_1, 'фикстура: сотрудник с должностью в карточке', emp);
  if (!emp.ok) throw new Error('фикстура не создана');
  const empId = emp.id;
  // Уникальный кусок имени — по нему ищем карточку в подсказке (полная подпись
  // может совпасть с чужой карточкой-остатком от прошлых прогонов).
  const empToken = emp.token ?? '';

  // Фикстура должна попасть в список сотрудников СТРАНИЦЫ: подсказка выбора
  // берёт сотрудников из списка, который страница читает при монтировании.
  // Поэтому после создания карточки — доводка до сервера и перезагрузка клиента.
  await evaluate(ws, `try { await window.matrica.sync.run(); } catch (e) {} return true;`);
  await sleep(4000);
  await send(ws, 'Page.reload', { ignoreCache: true });
  await sleep(7000);
  await evaluate(ws, `await dismissModals(); return true;`);

  // 4. Экран ПП.
  const nav = await evaluate(ws, `return await navToProgram();`);
  note(nav.ok, 'меню: Производство → Производственная программа', nav.ok ? undefined : nav);
  if (!nav.ok) throw new Error(`навигация: ${nav.reason}`);

  // 5. Новая программа (кнопка в UI).
  const created = await evaluate(
    ws,
    `const before = (await window.matrica.productionProgram.list()).rows.map((r) => r.id);
     const b = byText('Новый план') ?? document.querySelector('[data-pp-action="new-program"]');
     if (!b) return { ok: false, reason: 'кнопки «Новый план» нет' };
     click(b); await wait(3000);
     for (let i = 0; i < 40; i++) {
       const res = await window.matrica.productionProgram.list();
       const fresh = res.ok ? res.rows.filter((r) => !before.includes(r.id)) : [];
       if (fresh.length) return { ok: true, id: String(fresh[0].id), title: fresh[0].title ?? null };
       try { await window.matrica.sync.run(); } catch (e) {}
       await wait(4000);
     }
     return { ok: false, reason: 'программа не доехала в реплику клиента' };`,
    200000,
  );
  note(created.ok, 'программа создана и доехала в реплику клиента', created);
  if (!created.ok) throw new Error('программа не создана');
  const programId = created.id;

  // 6. Название программы собирается само (из цеха) и не правится руками —
  //    опознаём программу по id, а не по названию. Открываем её карточку.
  const opened = await evaluate(
    ws,
    `const r = await openProgramById(${JSON.stringify(programId)});
     if (!r.ok) return r;
     await wait(1500);
     return { ok: true, title: r.title, sections: [...document.querySelectorAll('.ui-section-title')].map((x) => txt(x)) };`,
  );
  note(opened.ok, 'карточка программы открыта', opened.ok ? undefined : opened);
  if (!opened.ok) throw new Error(`карточка не открыта: ${opened.reason}`);
  await sleep(1000);

  // 7. Добавляем строку подписи и выбираем сотрудника — как оператор: набором подсказки.
  const picked = await evaluate(
    ws,
    `const add = byText('+ Добавить подпись');
     if (!add) return { ok: false, reason: 'кнопки «+ Добавить подпись» нет' };
     click(add); await wait(800);
     const rows = sigRows();
     if (!rows.length) return { ok: false, reason: 'строки подписей нет' };
     const row = rows[rows.length - 1];
     const empInput = row.querySelector('input[placeholder*="Сотрудник"]');
     if (!empInput) return { ok: false, reason: 'поле выбора сотрудника не найдено' };
     // Набираем УНИКАЛЬНЫЙ кусок имени: подсказка ранжирует по совпадению, и
     // наша карточка всплывает наверх (полная подпись может совпасть с остатком
     // от прошлых прогонов — имена у карточек-фикстур повторяются).
     empInput.focus();
     setVal(empInput, ${JSON.stringify(empToken)});
     await wait(1200);
     const opts = [...document.querySelectorAll('[data-entity-lookup-popup] [data-idx]')];
     const opt = opts.find((o) => txt(o).includes(${JSON.stringify(empToken)}));
     if (!opt) {
       const pop = document.querySelector('[data-entity-lookup-popup]');
       return { ok: false, reason: 'подсказка выбора сотрудника не открылась', opts: opts.length, popup: pop ? txt(pop).slice(0, 200) : 'нет окна подсказок' };
     }
     opt.click();
     await wait(1500);
     return { ok: true, state: sigState() };`,
  );
  note(picked.ok, 'подпись добавлена, сотрудник выбран из базы', picked.ok ? undefined : picked);
  if (!picked.ok) throw new Error(`выбор сотрудника не удался: ${picked.reason}`);

  const st1 = picked.state[picked.state.length - 1] ?? {};
  note(
    st1.caption === POS_1,
    'должность подставилась из карточки сама',
    { caption: st1.caption, expected: POS_1 },
  );
  note(
    st1.fio === 'С.Т. Тестов',
    'расшифровка «И.О. Фамилия» подставилась сама',
    { fio: st1.fio, expected: 'С.Т. Тестов' },
  );
  note(
    (st1.hint ?? '').includes('На печати') && (st1.hint ?? '').includes(POS_1),
    'строка показывает, что уйдёт на печать',
    { hint: st1.hint },
  );
  await shot(ws, '01-picked');

  // 8. Смена должности в карточке → черновик должен поехать сам.
  await evaluate(
    ws,
    `return await setCardPosition(${JSON.stringify(empId)}, ${JSON.stringify(POS_2)});`,
  );
  await sleep(1500);
  await send(ws, 'Page.reload', { ignoreCache: true });
  await sleep(6000);
  await evaluate(ws, `await dismissModals(); return true;`);
  const nav2 = await evaluate(ws, `return await navToProgram();`);
  if (!nav2.ok) throw new Error(`навигация после перезагрузки: ${nav2.reason}`);
  const reopened = await evaluate(
    ws,
    `const r = await openProgramById(${JSON.stringify(programId)});
     if (!r.ok) return r;
     await wait(1200);
     const st = sigState();
     const row = st.find((s) => s.fio.includes('Тестов')) ?? st[st.length - 1] ?? {};
     const list = await window.matrica.employees.list();
     const me = (list ?? []).find((e) => e.id === ${JSON.stringify(empId)});
     return { ok: true, row, title: r.title, cardPosition: me?.position ?? null };`,
  );
  note(reopened.ok, 'программа открыта после перезагрузки страницы', reopened.ok ? undefined : reopened);
  const liveRow = reopened.row ?? {};
  note(
    (liveRow.hint ?? '').includes(POS_2),
    'ЧЕРНОВИК живой: смена должности в карточке обновила подпись сама',
    { hint: liveRow.hint, expected: POS_2, cardPosition: reopened.cardPosition },
  );
  await shot(ws, '02-draft-live');

  // 9. Утверждение → подписи замораживаются снимком.
  const approved = await evaluate(
    ws,
    `const r = await setStatus('approved');
     if (!r.ok) return r;
     for (let i = 0; i < 30; i++) {
       try { await window.matrica.sync.run(); } catch (e) {}
       await wait(3000);
     }
     const res = await window.matrica.productionProgram.get(${JSON.stringify(programId)});
     const row = res?.row ?? res ?? null;
     let slots = null;
     try { slots = JSON.parse(row?.signatureSlots ?? 'null'); } catch (e) {}
     return { ok: true, status: row?.status ?? null, slots };`,
    180000,
  );
  note(approved.ok && approved.status === 'approved', 'программа переведена в «Утверждён»', {
    status: approved.status,
  });
  note(
    Array.isArray(approved.slots) &&
      approved.slots.some((s) => String(s.caption ?? '').includes(POS_2) && String(s.fullName ?? '').includes('Тестов')),
    'при утверждении подпись зафиксирована снимком (должность и ФИО в документе)',
    { slots: approved.slots },
  );
  await shot(ws, '03-approved');

  // 10. Ещё одна правка карточки — утверждённая подпись не должна поехать.
  await evaluate(
    ws,
    `return await setCardPosition(${JSON.stringify(empId)}, ${JSON.stringify(POS_3)});`,
  );
  await sleep(1500);
  await send(ws, 'Page.reload', { ignoreCache: true });
  await sleep(6000);
  await evaluate(ws, `await dismissModals(); return true;`);
  const nav3 = await evaluate(ws, `return await navToProgram();`);
  if (!nav3.ok) throw new Error(`навигация после перезагрузки: ${nav3.reason}`);
  const reopened2 = await evaluate(
    ws,
    `const r = await openProgramById(${JSON.stringify(programId)});
     if (!r.ok) return r;
     await wait(1500);
     const st = sigState();
     const row = st.find((s) => s.fio.includes('Тестов')) ?? st[st.length - 1] ?? {};
     const banner = (() => {
       const n = [...document.querySelectorAll('span')].filter((s) => txt(s).includes('подписи зафиксированы'));
       return n.length ? txt(n[n.length - 1]) : '';
     })();
     const list = await window.matrica.employees.list();
     const me = (list ?? []).find((e) => e.id === ${JSON.stringify(empId)});
     return { ok: true, row, banner, cardPosition: me?.position ?? null };`,
  );
  const frozenRow = reopened2.row ?? {};
  // В строке две части: «Зафиксировано: <должность> · <ФИО>» (снимок) и
  // «В карточке: <должность>» (текущая карточка). Проверяем СНИМОК — он не
  // должен ехать за карточкой; карточка, наоборот, показывает новое значение.
  const frozenPart = String(frozenRow.hint ?? '').split('· В карточке:')[0].trim();
  note(
    (frozenRow.hint ?? '').includes('Зафиксировано'),
    'УТВЕРЖДЁННАЯ: блок помечен как зафиксированный',
    { hint: frozenRow.hint, banner: reopened2.banner },
  );
  note(
    frozenPart.includes(POS_2) && !frozenPart.includes(POS_3),
    'УТВЕРЖДЁННАЯ: подпись не переобновилась после правки карточки',
    { frozenPart, expected: POS_2, notExpected: POS_3, cardNow: reopened2.cardPosition },
  );
  await shot(ws, '04-frozen');

  // 11. Окно печати: снимок на листе и блок только для чтения.
  const printed = await evaluate(
    ws,
    `const b = document.querySelector('[data-pp-action="print"]');
     if (!b) return { ok: false, reason: 'кнопки печати нет' };
     click(b); await wait(3500);
     const st = printPanelState();
     return { ok: true, st };`,
  );
  note(printed.ok, 'окно печати открылось', printed.ok ? undefined : printed);
  const panel = printed.st ?? {};
  note(
    panel.editable === false,
    'в окне печати блок подписей только для чтения',
    { editable: panel.editable },
  );
  note(
    (panel.frozenNote ?? '').includes('зафиксированы'),
    'окно печати сообщает: подписи зафиксированы',
    { frozenNote: panel.frozenNote },
  );
  note(
    panel.sheetHasName === true && panel.sheetHasPosition === true,
    'на листе — расшифровка и должность из снимка',
    { sheetHasName: panel.sheetHasName, sheetHasPosition: panel.sheetHasPosition },
  );
  note(
    !(panel.sheetSnippet ?? '').includes(POS_3),
    'на листе нет новой должности из карточки (подпись заморожена)',
    { sheetSnippet: panel.sheetSnippet?.slice(0, 200) },
  );
  await shot(ws, '05-print-window');

  // 12. Уборка: программа и карточка-фикстура.
  const cleanup2 = await evaluate(
    ws,
    `let removed = 0;
     const r = await window.matrica.productionProgram.remove(${JSON.stringify(programId)});
     if (r?.ok) removed += 1;
     let empRemoved = 0;
     const d = await window.matrica.employees.delete(${JSON.stringify(empId)});
     if (d?.ok) empRemoved += 1;
     return { removed, empRemoved };`,
  );
  note(true, 'фикстуры убраны (программа и карточка)', cleanup2);

  const failed = steps.filter((s) => !s.ok).length;
  writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), steps, failed }, null, 2));
  console.log(`\n=== ${steps.length - failed}/${steps.length} PASS · отчёт: ${OUT}`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error('СМОУК УПАЛ:', e.message);
  writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), steps, error: e.message }, null, 2));
  process.exitCode = 1;
});
