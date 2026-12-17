#!/usr/bin/env node
// Смоук индикации умного переноса данных двигателей (голосовое владельца
// 10.12.2026 10:02).
//
// Проверяем живьём на стенде то, что не ловят unit-тесты:
//   1) модуль переносит данные из книги и ПИШЕТ их в карточку двигателя;
//   2) первая строка индикации показывает количественную сводку (файлы,
//      строки, найдено, создано, добавлено полей) — и обновляется ПО ХОДУ
//      прохода, а не только после него;
//   3) вторая строка называет ПОСЛЕДНЕГО обработанного двигателя и перечень
//      добавленных в него полей;
//   4) текущее состояние отдаётся и по запросу (без события) — этого хватает
//      фоновому проходу, начавшемуся до открытия панели.
//
//   node .claude/skills/verifier-electron/scripts/cdp-engine-data-import-progress.mjs
import { createRequire } from 'node:module';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const requireFromApp = createRequire(new URL('../../../../electron-app/package.json', import.meta.url));
const ExcelJS = requireFromApp('exceljs');

const PORT = process.env.MATRICA_CDP_PORT || '9222';
const OUT_DIR = '.verifier-electron';
const FIXTURE_DIR = resolve(OUT_DIR, 'fixtures');
const OUT = `${OUT_DIR}/cdp-engine-data-import-progress-report.json`;
mkdirSync(FIXTURE_DIR, { recursive: true });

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
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  const list = await res.json();
  return list.filter((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
}
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
let msgId = 0;
function send(ws, method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 30000);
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
async function evaluate(ws, expression) {
  const result = await send(ws, 'Runtime.evaluate', {
    expression: `(async () => { ${HELPERS} ${expression} })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
  return result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = `${OUT_DIR}/cdp-engine-data-import-progress-${name}.png`;
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log(`      скриншот: ${p}`);
  return p;
}

const HELPERS = `
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const setVal = (el, v) => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = [...document.querySelectorAll('button')].filter(visible).find((x) => txt(x) === 'За работу!' || txt(x) === 'Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
`;

/**
 * Фикстура: книга Excel с номерами двигателей и НОВЫМИ полями карточки.
 *
 * Заголовки подобраны под правила модуля: «Номер двигателя» — ключ
 * сопоставления, «Дата отгрузки» → `status_customer_sent_date`,
 * «Номер накладной (отгрузка)» → `shipment_invoice`, «Вид двигателя» — вид
 * (нужен, чтобы завести карточку, которой нет).
 *
 * Два РАЗНЫХ двигателя: карточек у них нет, модуль их заводит сам и наполняет
 * из книги. Так проверяются обе строки индикации сразу: «создано карточки» и
 * «последний двигатель с перечнем добавленного».
 *
 * ⚠️ Номера двигателей — СВОИ НА КАЖДЫЙ ПРОГОН (16.12.2026). Профиль клиента
 * живёт по CDP-порту и переживает прогон: карточки прошлого прогона остаются в
 * его локальной БД, и повторный прогон по тем же номерам не находит, что
 * переносить («добавлено 0 записей», вторая строка пуста — падает не код, а
 * состояние стенда). Свежие номера ⇒ карточки заводятся заново каждый раз.
 */
function engineNumber() {
  return `Э06АТ${String(Math.floor(1000 + Math.random() * 9000))}`;
}

async function makeFixture() {
  const path = join(FIXTURE_DIR, 'отгрузка.xlsx');
  const numbers = [engineNumber(), engineNumber()];
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Отгрузка');
  ws.addRow(['Номер двигателя', 'Вид двигателя', 'Дата отгрузки', 'Номер накладной (отгрузка)']);
  ws.addRow([numbers[0], 'ГОЗ', '15.11.2026', 'Н-77']);
  ws.addRow([numbers[1], 'ГОЗ', '16.11.2026', 'Н-78']);
  await wb.xlsx.writeFile(path);
  return { path, numbers };
}

async function main() {
  const fixture = await makeFixture();
  const fixturePath = fixture.path;
  const engineNumbers = fixture.numbers;
  const before = statSync(fixturePath);

  const [target] = await targets();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');

  const login = await evaluate(
    ws,
    `// Оверлей «Что нового» перекрывает форму входа — гасим его ДО входа.
     await dismissModals(); await wait(600);
     const inputs = [...document.querySelectorAll('input')].filter(visible);
     const pwd = inputs.find((i) => i.type === 'password');
     const user = inputs.find((i) => i.type !== 'password');
     let viaForm = false;
     if (pwd && user) {
       setVal(user, 'verify'); await wait(300);
       setVal(pwd, 'verify123'); await wait(300);
       const btn = [...document.querySelectorAll('button')].find((b) => txt(b) === 'Войти');
       if (btn) { click(btn); await wait(4000); viaForm = true; }
     }
     let st = await window.matrica.auth.status();
     if (!st?.loggedIn) {
       // Форма из CDP срабатывает не всегда (реактивный контрол) — мост надёжнее.
       const res = await window.matrica.auth.login({ username: 'verify', password: 'verify123' });
       await wait(2000);
       st = await window.matrica.auth.status();
       return { ok: Boolean(st?.loggedIn), role: st?.user?.role ?? null, viaForm,
                error: res?.ok === true ? null : (res?.error ?? null) };
     }
     return { ok: true, role: st?.user?.role ?? null, viaForm };`,
  );
  note(login.ok, 'вход verify (форма/мост)', login);
  if (!login.ok) throw new Error(`логин не прошёл: ${login.error ?? 'неизвестно'}`);
  await sleep(1500);
  await evaluate(ws, `await dismissModals(); return true;`);

  // Источник добавляем через мост: файловый диалог из CDP не открыть.
  // ⚠️ Путь источника должен быть «выдан программе» (аудит F-D02): иначе MAIN
  // откажет («Путь не выдан программой») и в списке останется ЧУЖОЙ источник —
  // модуль прочитает его, и прогон развалится на посторонних цифрах. Поэтому
  // отказ — это СТОП, а не предупреждение: проверяем и результат set, и что
  // наша книга действительно в списке.
  const seeded = await evaluate(
    ws,
    `const res = await window.matrica.fileSearch.sources.set({ sources: [{
        id: 'fs_import_smoke', path: ${JSON.stringify(fixturePath)}, name: 'отгрузка.xlsx',
        kind: 'excel', addedAt: Date.now(), size: ${before.size}, modifiedAt: ${before.mtimeMs} }] });
     const list = await window.matrica.fileSearch.sources.get();
     const paths = (list?.sources ?? []).map((s) => String(s.path ?? ''));
     return { ok: res?.ok === true, error: res?.error ?? null,
              present: paths.some((p) => p.toLowerCase() === ${JSON.stringify(fixturePath.toLowerCase())}),
              paths };`,
  );
  note(seeded.ok && seeded.present, 'источник добавлен в список (мост)', seeded);
  if (!seeded.ok || !seeded.present) {
    throw new Error(
      `источник не зарегистрирован (${seeded.error ?? 'книги нет в списке'}) — прогон остановлен: иначе модуль прочитал бы чужой файл`,
    );
  }

  // Меню: Производство → Поиск по файлам.
  const nav = await evaluate(
    ws,
    `if (!document.querySelector('.v3-menu-overlay')) {
       const el = document.elementFromPoint(75, 17); const b = el && el.closest('button');
       if (!b) return { ok: false, reason: 'кнопка МЕНЮ не найдена' };
       b.click(); await wait(1000);
     }
     const ov = document.querySelector('.v3-menu-overlay');
     if (!ov) return { ok: false, reason: 'оверлей меню не открылся' };
     const groups = [...ov.querySelectorAll('button')];
     const g = groups.find((x) => txt(x).replace(/^▸|^▾/, '').replace(/\\d+$/, '').trim().startsWith('Производство'));
     if (!g) return { ok: false, reason: 'группа «Производство» не найдена', have: groups.map(txt).slice(0, 40) };
     if (txt(g).startsWith('▸')) { g.click(); await wait(900); }
     const it = [...ov.querySelectorAll('button')].find((x) => txt(x).includes('Поиск по файлам'));
     if (!it) return { ok: false, reason: 'пункт «Поиск по файлам» не найден', have: [...ov.querySelectorAll('button')].map(txt).slice(0, 40) };
     it.click(); await wait(2500);
     return { ok: true };`,
  );
  note(nav.ok, 'меню: Производство → Поиск по файлам', nav.ok ? undefined : nav);
  if (!nav.ok) throw new Error(`навигация: ${nav.reason}`);

  const panel = await evaluate(
    ws,
    `const body = document.body.innerText;
     return { module: body.includes('Умный перенос данных двигателей'),
              source: body.includes('отгрузка.xlsx') };`,
  );
  note(panel.module, 'панель умного переноса открылась', panel);
  note(panel.source, 'источник виден в модуле', panel);

  // ЛОВИМ СНИМКИ ПРОГРЕССА: подписка ДО запуска прохода. Так видно, что
  // индикация обновляется ПО ХОДУ (снимок с running=true приходит, пока
  // проход не закончился), а не только его итог.
  const hooked = await evaluate(
    ws,
    `window.__impSnapshots = [];
     window.__impOff = window.matrica.fileSearch.dataImport.onProgress((p) => {
       if (p) window.__impSnapshots.push({ running: p.running, records: p.recordsAdded,
         cards: p.cardsCreated, last: p.lastEngine?.engineNumber ?? null });
     });
     return { ok: true };`,
  );
  note(hooked.ok, 'подписка на живое обновление индикации', hooked);

  const shots = [];
  const run = await evaluate(
    ws,
    `const btn = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Перенести сейчас');
     if (!btn) return { ok: false, reason: 'кнопка «Перенести сейчас» не найдена' };
     click(btn);
     for (let i = 0; i < 60; i++) {
       await wait(500);
       const st = await window.matrica.fileSearch.dataImport.status();
       if (st?.ok && !st.running && i > 2) break;
     }
     await wait(1500);
     return { ok: true };`,
  );
  note(run.ok, 'проход переноса запущен и завершён', run.ok ? undefined : run);
  if (!run.ok) throw new Error(`проход: ${run.reason}`);

  // ПЕРВАЯ СТРОКА: количественная сводка.
  const stats = await evaluate(
    ws,
    `const el = document.querySelector('[data-data-import-stats]');
     return { present: Boolean(el), text: el ? txt(el) : null };`,
  );
  note(stats.present, 'первая строка индикации есть на экране', stats);
  note(
    Boolean(stats.text && stats.text.includes('найдено') && stats.text.includes('создано') && stats.text.includes('добавлено')),
    'первая строка — количественная сводка (найдено/создано/добавлено)',
    stats,
  );

  // ВТОРАЯ СТРОКА: последний обработанный двигатель и что в него добавили.
  const last = await evaluate(
    ws,
    `const el = document.querySelector('[data-data-import-last-engine]');
     return { present: Boolean(el), text: el ? txt(el) : null };`,
  );
  note(last.present, 'вторая строка индикации есть на экране', last);
  note(
    Boolean(last.text && last.text.includes(engineNumbers[1])),
    'вторая строка называет обработанный двигатель',
    last,
  );
  note(
    Boolean(last.text && (last.text.includes('Дата отгрузки') || last.text.includes('дата отгрузки'))),
    'вторая строка перечисляет добавленные поля',
    last,
  );
  shots.push(await shot(ws, 'indicator'));

  // ЖИВОЕ ОБНОВЛЕНИЕ: снимок с running=true пришёл ДО конца прохода.
  const live = await evaluate(
    ws,
    `const snaps = window.__impSnapshots || [];
     const during = snaps.filter((s) => s.running);
     return { total: snaps.length, during: during.length,
              withRecord: during.filter((s) => s.records > 0).length,
              sample: during.slice(-3) };`,
  );
  note(live.total > 0, 'индикация получила события прогресса', live);
  note(live.withRecord > 0, 'снимок с числом записей пришёл ПО ХОДУ прохода (running=true)', live);
  shots.push(await shot(ws, 'after-run'));

  // ФОНОВЫЙ СЛУЧАЙ: текущее состояние отдаётся и по запросу — без события.
  const snapshot = await evaluate(
    ws,
    `const res = await window.matrica.fileSearch.dataImport.progress();
     return { ok: res?.ok === true, running: res?.progress?.running ?? null,
              records: res?.progress?.recordsAdded ?? null,
              cards: res?.progress?.cardsCreated ?? null,
              last: res?.progress?.lastEngine?.engineNumber ?? null };`,
  );
  note(snapshot.ok && snapshot.records > 0, 'состояние хода отдаётся по запросу (фоновый проход)', snapshot);

  // ФАКТ ЗАПИСИ: карточки заведены и наполнены — читаем их из базы клиента.
  const card = await evaluate(
    ws,
    `const rows = await window.matrica.engines.list();
     const list = Array.isArray(rows) ? rows : (rows?.rows ?? []);
     const wanted = ${JSON.stringify(engineNumbers)};
     const found = list.filter((r) => wanted.includes(String(r.engineNumber ?? r.engine_number ?? '').trim()));
     const out = [];
     for (const row of found) {
       const details = await window.matrica.engines.get(String(row.id));
       const attrs = details?.attributes ?? details?.card?.attributes ?? {};
       out.push({ id: row.id, number: row.engineNumber ?? row.engine_number,
                  shipment: attrs.status_customer_sent_date ?? null,
                  invoice: attrs.shipment_invoice ?? null,
                  kind: attrs.engine_kind ?? null });
     }
     return { ok: found.length >= 2, count: found.length, cards: out };`,
  );
  note(card.ok, 'карточки двигателей доступны', card);
  note(
    card.ok && card.cards.every((c) => c.shipment != null),
    'в карточки записалась дата отгрузки',
    card,
  );
  note(
    card.ok && card.cards.every((c) => c.invoice != null),
    'в карточки записался номер накладной',
    card,
  );
  note(
    card.ok && card.cards.every((c) => c.kind === 'military'),
    'в карточки записался вид двигателя',
    card,
  );

  // Файл на диске не изменился — модуль только читает.
  const after = statSync(fixturePath);
  note(after.size === before.size && after.mtimeMs === before.mtimeMs, 'файл на диске не изменился (модуль только читает)', {
    sizeBefore: before.size,
    sizeAfter: after.size,
  });

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(OUT, JSON.stringify({ verdict: failed.length === 0 ? 'PASS' : 'FAIL', steps, screenshots: shots }, null, 2));
  console.log(`\n${failed.length === 0 ? 'PASS' : `FAIL (${failed.length})`} — отчёт: ${OUT}`);
  ws.close();
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('ОШИБКА:', e.message);
  writeFileSync(OUT, JSON.stringify({ verdict: 'ERROR', error: e.message, steps }, null, 2));
  process.exit(2);
});
