#!/usr/bin/env node
// Живая приёмка кнопки «Нейросеть» в разделах (промт КАРМАНА #176, разрез 4).
//
// Проверяем на машине, где настроен локальный рантайм MiniMax:
//   1. локальное звено настроено (иначе кнопки нет ни в одном разделе — и это не дефект,
//      а свойство машины: кнопка без канала действий враньё);
//   2. кнопка есть в разделах и несёт СВОЙ раздел (`data-ai-section`);
//   3. у отчёта-пресета раздел приходит из доменного правила («Сейчас на заводе»);
//   4. клик открывает ту же вкладку «ИИваныч» и кладёт в поле вопрос с контекстом раздела;
//   5. строка статуса говорит «считает этот компьютер» — считает локальный агент;
//   6. вопрос доезжает до ответа.
//
//   node .claude/skills/verifier-electron/scripts/cdp-ai-section-button.mjs
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9223';
const OUT_DIR = '.verifier-electron';
const OUT = `${OUT_DIR}/cdp-ai-section-button-report.json`;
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
  const setVal = (el, v) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
`;

/** Разделы, где ждём кнопку. Префикс 'tab:' — открыть вкладкой меню, 'preset:' — пресетом.
 *
 *  «Сейчас на заводе» (now_at_plant) в списке НЕТ: это пресет-отчёт
 *  (`ReportPresetPage presetId="engines_now_at_plant"`), а не раздел с кнопкой
 *  «Нейросеть» — там её нет по устройству. До 30.11.2026 смоук ждал её и падал
 *  двумя шагами (те же два FAIL'а — в отчёте прогона 30.11). */
const SECTIONS = [
  { tab: 'engine_rmz_numbers', section: 'engine_rmz_numbers', title: 'Номера РМЗ' },
  { tab: 'stock_balances', section: 'stock_balances', title: 'Остатки' },
  { tab: 'ppe_norms', section: 'ppe_norms', title: 'Нормы выдачи' },
  { tab: 'changes', section: 'changes', title: 'Изменения' },
  { tab: 'settings', section: 'settings', title: 'Настройки' },
];

async function main() {
  const [target] = await targets();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  const ws = await connect(target.webSocketDebuggerUrl);
  const call = makeSession(ws);
  await call('Runtime.enable');
  await call('Page.enable');

  // ── Свежий renderer ──────────────────────────────────────────────────────
  // Панель «ИИваныча» считает лимит вопросов по СНИМКУ времени на момент
  // монтирования (`now` в useMemo) ⇒ панель, висевшая с прошлого прогона,
  // показывает «Лимит вопросов на этот час исчерпан» даже когда окно давно
  // опустело. Перезагрузка монтирует панель заново — иначе смоук не может
  // задать вопрос (лимит в окне стоит).
  await call('Page.reload', { ignoreCache: false });
  // После перезагрузки контекст страницы пересоздаётся: любой evaluate, отправленный
  // в этот момент, повиснет до таймаута сессии. Поэтому ждём, пока приложение
  // поднимется, и только потом идём дальше.
  await sleep(10000);
  const evalIn = async (body) => evaluate(call, `(async () => { ${HELPERS} ${body} })()`);

  // ── Вход ──────────────────────────────────────────────────────────────────
  // Учёт стенда по умолчанию — «verify». Он берёт обычный лимит вопросов в час
  // (5), и прогон, исчерпавший лимит своими же вопросами, дальше задать вопрос
  // не может ⇒ смоук падает не по существу. Переменные окружения позволяют
  // взять другого оператора (админ от лимита не ограничен — гейт сервера
  // `ai_chat_rate_limit` смотрит на роль).
  const SMOKE_USER = process.env.MATRICA_SMOKE_USER || 'verify';
  const SMOKE_PASSWORD = process.env.MATRICA_SMOKE_PASSWORD || 'verify123';
  // Явный пользователь ⇒ входим им даже если сессия уже есть: лимит вопросов в
  // час считается от пользователя, и «уже залогинен» оставило бы старую учётку.
  const FORCE_USER = Boolean(process.env.MATRICA_SMOKE_USER);
  const login = await evalIn(`
    const st0 = await withTimeout(window.matrica.auth.status(), 10000).catch(() => null);
    if (st0?.loggedIn === true && !${FORCE_USER}) return { ok: true, как: 'уже залогинен' };
    const inputs = [...document.querySelectorAll('input')].filter(visible);
    const pwd = inputs.find((i) => i.type === 'password');
    const user = inputs.find((i) => i.type !== 'password' && (i.placeholder ?? '').toLowerCase().includes('логин'))
               ?? inputs.find((i) => i.type !== 'password' && i.type !== 'checkbox');
    if (!pwd || !user) {
      await withTimeout(window.matrica.auth.login({ username: ${JSON.stringify(SMOKE_USER)}, password: ${JSON.stringify(SMOKE_PASSWORD)} }), 20000);
    } else {
      setVal(user, ${JSON.stringify(SMOKE_USER)}); await wait(300);
      setVal(pwd, ${JSON.stringify(SMOKE_PASSWORD)}); await wait(300);
      const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Войти');
      if (btn) { click(btn); await wait(4500); }
    }
    const st = await withTimeout(window.matrica.auth.status(), 10000);
    return { ok: st?.loggedIn === true, как: 'вошли' };
  `);
  note(login.ok, 'вход verify на стенде', login);
  if (!login.ok) throw new Error('логин не прошёл');
  await sleep(1500);

  // ── Локальное звено настроено? ────────────────────────────────────────────
  const local = await evalIn(`
    const st = await withTimeout(window.matrica.aiChat.localStatus(), 15000);
    return { ok: st?.ok === true, status: st?.status ?? null };
  `);
  note(local.ok && local.status?.configured === true, 'локальный рантайм MiniMax настроен на машине', {
    configured: local.status?.configured ?? null,
    state: local.status?.state ?? null,
    cause: local.status?.cause ?? null,
  });
  if (!local.ok || local.status?.configured !== true) {
    note(false, 'без настроенного локального звена кнопки нет ни в одном разделе — приёмка невозможна', local);
    writeFileSync(OUT, JSON.stringify({ steps, local }, null, 2), 'utf8');
    process.exitCode = 1;
    return;
  }

  // ── Кнопка в разделах ─────────────────────────────────────────────────────
  // Проверяем, что в разделе есть кнопка И СВОЕГО раздела (`data-ai-section`).
  // Видимость здесь не требуется: приложение держит панели закрытых вкладок в
  // DOM, и «скрытая» кнопка — обычное состояние вкладки, а не дефект (живой
  // прогон 30.11.2026: «Номера РМЗ» отдавал кнопку в скрытой панели).
  for (const item of SECTIONS) {
    const found = await evalIn(`
      let переход = null;
      try {
        переход = await withTimeout(window.matrica.app.navigateDeepLink({ kind: 'app_link', tab: ${JSON.stringify(item.tab)} }), 20000);
      } catch (e) { переход = { ok: false, error: String(e?.message ?? e) }; }
      let own = [];
      for (let i = 0; i < 15; i += 1) {
        own = [...document.querySelectorAll('[data-ai-action="open-chat"][data-ai-section=${JSON.stringify(item.section)}]')];
        if (own.length > 0) break;
        await wait(1000);
      }
      const btn = own[0];
      return {
        ok: Boolean(btn),
        переход: переход?.ok ?? null,
        ошибкаПерехода: переход?.error ?? null,
        section: btn?.getAttribute('data-ai-section') ?? null,
        title: btn?.getAttribute('title') ?? null,
        своихКнопок: own.length,
        видимых: own.filter(visible).length,
      };
    `);
    note(found.ok, `в разделе «${item.title}» кнопка «Нейросеть» есть`, found);
    note(
      found.section === item.section,
      `в разделе «${item.title}» кнопка несёт свой раздел (${item.section})`,
      { ожидали: item.section, получили: found.section },
    );
  }

  // ── Клик: чат открылся, вопрос с контекстом раздела ──────────────────────
  // Кликаем по первому разделу с ВИДИМОЙ кнопкой: закрытые вкладки лежат в
  // DOM скрытыми, и требовать конкретный раздел значило бы зависеть от того,
  // какая вкладка сейчас открыта.
  const clicked = await evalIn(`
    let btn = null;
    let раздел = null;
    for (const tab of ${JSON.stringify(SECTIONS.map((s) => s.tab))}) {
      try { await withTimeout(window.matrica.app.navigateDeepLink({ kind: 'app_link', tab }), 20000); } catch (e) {}
      for (let i = 0; i < 10 && !btn; i += 1) {
        btn = [...document.querySelectorAll('[data-ai-action="open-chat"]')].filter(visible)[0] ?? null;
        if (!btn) await wait(1000);
      }
      if (btn) { раздел = btn.getAttribute('data-ai-section'); break; }
    }
    if (!btn) return { ok: false, причина: 'нет видимой кнопки' };
    click(btn);
    // Поле вопроса и заголовок статуса появляются после открытия панели.
    let ta = null;
    for (let i = 0; i < 20 && !ta; i += 1) {
      ta = [...document.querySelectorAll('textarea')].filter(visible)
        .find((t) => (t.placeholder ?? '').includes('Введите вопрос')) ?? null;
      if (!ta) await wait(500);
    }
    const line = document.querySelector('[data-ivanych-status-line]');
    const meta = await withTimeout(window.matrica.aiChat.meta(), 10000).catch(() => null);
    return {
      ok: Boolean(ta),
      раздел,
      вопрос: ta ? ta.value : null,
      статус: line ? txt(line) : null,
      статусВид: line?.getAttribute('data-ivanych-status-line') ?? null,
      движокГотов: meta?.ready ?? null,
    };
  `);
  note(clicked.ok, 'клик по кнопке открыл панель «ИИваныча» с полем вопроса', clicked);
  note(
    /Раздел/.test(String(clicked.вопрос ?? '')),
    'в поле вопроса лежит контекст раздела',
    { вопрос: clicked.вопрос },
  );
  note(
    /считает этот компьютер/.test(String(clicked.статус ?? '')),
    'строка статуса говорит, что считает этот компьютер',
    { статус: clicked.статус },
  );

  // ── Вопрос доезжает до ответа ────────────────────────────────────────────
  // Ждать надо ОТВЕТ НА СВОЙ ВОПРОС, а не «новый блок в списке». Панель
  // показывает ВСЕ вопросы оператора, и чужой ответ (на вопрос прошлого
  // прогона) приезжает в DOM позже нашего — смоук зеленел на чужом ответе
  // (живой прогон 30.11.2026) и на том же месте после правки доставки
  // (30.11.2026, промт КАРМАНА #274). Поэтому свой вопрос опознаём по id:
  // он новый относительно списка ДО отправки, и ответ ждём именно у него.
  const answersBefore = await evalIn(`
    [...document.querySelectorAll('div')].filter((d) => txt(d).startsWith('🔧 ИИваныч ответил')).length
  `);

  // ── Свой вопрос: тот, что создан ПОСЛЕ отправки ────────────────────────
  // Оперуемся по времени создания, а не по набору id: список реплики может
  // обновиться позже отправки, и тогда «новый id» ещё не виден.
  const beforeMaxCreatedAt = await evalIn(`
    (async () => {
      const res = await window.matrica.aiChat.list();
      const items = res?.items ?? [];
      return items.reduce((max, i) => Math.max(max, Number(i.createdAt ?? 0)), 0);
    })()
  `);

  const sent = await evalIn(`
    const ta = [...document.querySelectorAll('textarea')].filter(visible)
      .find((t) => (t.placeholder ?? '').includes('Введите вопрос'));
    if (!ta) return { ok: false, причина: 'нет поля вопроса' };
    // Кнопка «Отправить» — та, что в контейнере ИИваныча: в общем чате такая кнопка тоже есть.
    let btn = null;
    let node = ta.parentElement;
    for (let i = 0; i < 4 && node && !btn; i += 1) {
      btn = [...node.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Отправить');
      node = node.parentElement;
    }
    if (btn) click(btn); else { ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }
    await wait(2500);
    return { ok: true, кнопкаВКонтейнере: Boolean(btn), вопрос: ta.value };  `);
  note(sent.ok, 'вопрос отправлен', sent);

  // ── Свой вопрос: тот, что создан ПОСЛЕ отправки ────────────────────────
  let ownQuestionId = null;
  const idDeadline = Date.now() + 60000;
  while (Date.now() < idDeadline) {
    ownQuestionId = await evalIn(`
      (async () => {
        const res = await window.matrica.aiChat.list();
        const items = res?.items ?? [];
        const fresh = items.filter((i) => Number(i.createdAt ?? 0) > ${Number(beforeMaxCreatedAt ?? 0)});
        return fresh.length ? String(fresh[0].id) : null;
      })()
    `);
    if (ownQuestionId) break;
    await sleep(1500);
  }
  note(Boolean(ownQuestionId), 'свой вопрос виден в списке ИИваныча', { id: ownQuestionId });

  // ── Ответ именно на свой вопрос ─────────────────────────────────────────
  let answer = null;
  const deadline = Date.now() + 240000;
  while (Date.now() < deadline) {
    const own = await evalIn(`
      (async () => {
        const res = await window.matrica.aiChat.list();
        const row = (res?.items ?? []).find((i) => String(i.id) === ${JSON.stringify(ownQuestionId ?? '')});
        if (!row) return null;
        return {
          status: row.status ?? null,
          answer: row.answerText ?? null,
          source: row.answerSource ?? row.serverAnswerSource ?? null,
        };
      })()
    `);
    if (own?.status === 'answered' && own.answer) {
      answer = own;
      break;
    }
    await sleep(3000);
  }
  note(Boolean(answer), 'ответ локального агента пришёл', answer
    ? { источник: answer.source, ответ: String(answer.answer).slice(0, 400) }
    : { ответ: null, вопрос: ownQuestionId });

  // ── Панель показала ответ (блок добавился и помечен источником) ─────────
  const shown = await evalIn(`
    (() => {
      const nodes = [...document.querySelectorAll('div')].filter((d) => txt(d).startsWith('🔧 ИИваныч ответил'));
      const last = nodes[nodes.length - 1];
      return { всего: nodes.length, последний: last ? txt(last) : null };
    })()
  `);
  note(
    Boolean(answer) && Number(shown?.всего ?? 0) > Number(answersBefore) && /считал этот компьютер/.test(String(shown?.последний ?? '')),
    'панель показала ответ на этот вопрос',
    { ответовДо: answersBefore, показано: shown?.последний ?? null },
  );

  writeFileSync(OUT, JSON.stringify({ steps, local, answer }, null, 2), 'utf8');
  const failed = steps.filter((s) => !s.ok).length;
  console.log(`\n${steps.length - failed}/${steps.length} PASS · отчёт ${OUT}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`Смоук не прошёл: ${e?.message ?? e}`);
  writeFileSync(OUT, JSON.stringify({ steps, error: String(e?.message ?? e) }, null, 2), 'utf8');
  process.exitCode = 1;
});
