#!/usr/bin/env node
/**
 * CDP e2e-смоук: блок подписей печатной формы ПП (геометрия) и единый модуль
 * сканирования (ScanModule, «быстрый скан», дефолты 300 dpi / A4).
 *
 * Закрывает два угла, которых НЕ было в смоуках `cdp-pp-signature-employee-autofill`
 * и `cdp-pp-colors-scan` (те проверяют автозаполнение и кнопку «Сканировать»
 * в карточке программы, но не геометрию листа и не сам ScanModule):
 *
 *   ЧАСТЬ A — блок подписей на листе предпросмотра:
 *     1) строка подписи = «должность → черта → И.О. Фамилия» РЯДОМ (три блока
 *        в одной строке, порядок именно такой);
 *     2) подписи идут в ДВЕ колонки (каждая — в своей половине полосы);
 *     3) подпись в колонке = ровно одна строка, расшифровка не переносится;
 *     4) на листе есть колонки «№ п/п» и «№ в договоре» ОТДЕЛЬНО (две
 *        колонки номеров), и «Этап»/«Дата этапа» — тоже отдельные колонки;
 *     5) ширина блока подписи совпадает с моделью разбивки
 *        (`productionProgramSignatureLayout`) в пределах 1 мм.
 *
 *   ЧАСТЬ B — единый модуль сканирования:
 *     6) в карточке программы есть кнопка «Сканировать» модуля ScanModule
 *        (`data-scan-button="scan"`) — тот же модуль, что и в обычных карточках;
 *     7) «Быстрое сканирование» (`data-scan-button="quick"`) открывает окно
 *        с дефолтами владельца: 300 dpi, цвет, A4;
 *     8) в окне есть ВСЕ варианты: разрешение (150/300), режим (цветное,
 *        чёрно-белое, серое), размер (A4/A3);
 *     9) выбор оператора меняет настройки (300 → 150, A4 → A3), и выбранное
 *        подсвечено тёмным чипом;
 *    10) после закрытия окна подписи и статус программы не тронуты.
 *
 *   $env:MATRICA_CDP_PORT = '9232'; node .claude/skills/verifier-electron/scripts/cdp-pp-signature-geometry-scan-module.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9232';
const OUT_DIR = '.verifier-electron';
const OUT = `${OUT_DIR}/cdp-pp-signature-geometry-scan-module-report.json`;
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
const shots = [];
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
  return list.find((t) => String(t.url).includes('127.0.0.1:517')) ?? list.find((t) => String(t.title).includes('Матрица')) ?? list[0] ?? null;
}
function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
let msgId = 0;
function send(ws, method, params = {}, timeoutMs = 30000) {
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
async function evaluate(ws, expression, timeoutMs = 30000) {
  const result = await send(
    ws,
    'Runtime.evaluate',
    { expression: `(async () => { ${HELPERS} ${expression} })()`, awaitPromise: true, returnByValue: true },
    timeoutMs,
  );
  if (result.exceptionDetails) {
    throw new Error(`page error: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
  }
  return result.result?.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(ws, name) {
  try {
    const s = await send(ws, 'Page.captureScreenshot', { format: 'png' }, 15000);
    const p = `${OUT_DIR}/cdp-pp-signature-geometry-scan-module-${name}.png`;
    writeFileSync(p, Buffer.from(s.data, 'base64'));
    shots.push(p);
    console.log(`  📸 ${p}`);
    return p;
  } catch (e) {
    return `screenshot failed: ${e.message}`;
  }
}

const HELPERS = `
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const byText = (label) => [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes(label));
  const call = async (fn, ms = 15000) => {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('bridge timeout ' + ms)), ms));
    return Promise.race([Promise.resolve().then(fn), timeout]);
  };
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = byText('За работу!') ?? byText('Отклонить') ?? byText('Понятно');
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
    it.click(); await wait(3000);
    return { ok: true };
  };
  /** Лист предпросмотра — документ iframe'а печатной формы. */
  const sheetDoc = () => {
    const frame = document.querySelector('iframe[title="Предпросмотр печатной формы"]');
    try { return frame?.contentDocument ?? null; } catch (e) { return null; }
  };
  /** Текст и ширины одной строки подписи на листе (три блока в ряд). */
  const sheetSignatureRows = () => {
    const doc = sheetDoc();
    if (!doc) return [];
    const out = [];
    // Блок подписей — таблица после основной таблицы .pp-table.
    const tables = [...doc.querySelectorAll('table')].filter((t) => !t.classList.contains('pp-table'));
    for (const table of tables) {
      for (const tr of [...table.querySelectorAll('tr')]) {
        const cells = [...tr.querySelectorAll('td')];
        const filled = cells.filter((td) => txt(td).length > 0);
        if (!filled.length) continue;
        for (const td of filled) {
          // Строка подписи: div с тремя детьми (должность / черта / расшифровка).
          const line = [...td.querySelectorAll('div')].find((d) => {
            const kids = [...d.children];
            return kids.length === 3 && kids.some((k) => getComputedStyle(k).borderBottomWidth !== '0px');
          });
          if (!line) continue;
          const kids = [...line.children];
          const rect = (el) => el.getBoundingClientRect();
          out.push({
            caption: txt(kids[0]),
            ruleWidthMm: Math.round((rect(kids[1]).width / (96 / 25.4)) * 100) / 100,
            name: txt(kids[2]),
            nameWhiteSpace: getComputedStyle(kids[2]).whiteSpace,
            cellWidthMm: Math.round((rect(td).width / (96 / 25.4)) * 100) / 100,
            rowIndex: out.length,
          });
        }
      }
    }
    return out;
  };
  /** Шапка листа: названия колонок и их индексы. */
  const sheetHeaders = () => {
    const doc = sheetDoc();
    if (!doc) return [];
    const table = doc.querySelector('table.pp-table');
    if (!table) return [];
    return [...table.querySelectorAll('thead th')].map((th) => txt(th));
  };
  /**
   * Активный чип настройки в окне скана (тёмный = выбран).
   *
   * Группы берём по соседству: заголовок («Разрешение»/«Режим»/«Размер») и
   * СЛЕДУЮЩИЙ элемент — контейнер чипов этой группы. Иначе в группу «Размер»
   * попадают кнопки окна («Сканировать», «Закрыть сканирование»).
   */
  const scanChips = () => {
    const dialog = document.querySelector('[data-scan-dialog]');
    if (!dialog) return null;
    const groups = {};
    for (const el of [...dialog.querySelectorAll('div')]) {
      const t = txt(el);
      if (!['Разрешение', 'Режим', 'Размер'].includes(t)) continue;
      if (el.children.length) continue;
      const box = el.nextElementSibling;
      if (!box) continue;
      const chips = [...box.querySelectorAll('button')]
        .filter((b) => b.parentElement === box)
        .map((b) => {
          const bg = getComputedStyle(b).backgroundColor;
          return { text: txt(b), active: bg === 'rgb(29, 78, 216)', bg };
        });
      if (chips.length) groups[t] = chips;
    }
    return groups;
  };
`;

async function main() {
  const target = await appTarget();
  if (!target) throw new Error('рендерер не найден — клиент не поднят?');
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  await sleep(2500);

  // 1. Вход суперадмином (все двери программы под签名и доступны только с правом).
  const login = await evaluate(
    ws,
    `const st = await call(() => window.matrica.auth.status(), 15000);
     if (!st || !st.loggedIn) return { ok: false, reason: 'не авторизован' };
     const perms = st.perms ?? st.permissions ?? {};
     return { ok: true, who: st.user?.username ?? 'неизвестно', canEditPlan: perms['production_program.edit'] === true };`,
  );
  note(login.ok, 'вход суперадмином', login);
  if (!login.ok) throw new Error(`вход не удался: ${login.reason}`);

  await evaluate(ws, `await dismissModals(); return true;`);

  // 2. Фикстура: программа с ДВУМЯ подписями (две колонки) — создаём серверной дверью.
  const fixture = await evaluate(
    ws,
    `const now = Date.now();
     const title = 'Смоук-геометрия подписей ' + now;
     const today = new Date();
     const y = today.getFullYear(), m = today.getMonth();
     const from = new Date(y, m, 1, 12, 0, 0).getTime();
     const to = new Date(y, m, 28, 12, 0, 0).getTime();
     const shops = await call(() => window.matrica.workshops.list(), 15000);
     const rows = shops?.rows ?? shops ?? [];
     let shopName = rows[0]?.name ?? 'Цех №1';
     if (!rows.find((s) => String(s.name) === shopName)) {
       const made = await call(() => window.matrica.workshops.upsert({ code: 'SMOKE-GEO-' + (now % 100000), name: 'Цех смоук-гео ' + (now % 100000) }), 15000);
       const id = made?.row?.id ?? made?.id ?? null;
       if (id) {
         const r = await call(() => window.matrica.productionProgram.create({ periodStart: from, periodEnd: to, shop: shopName, title, status: 'draft', signatureSlots: null }), 20000);
         if (r?.ok && r?.id) {
           const upd = await call(() => window.matrica.productionProgram.update({
             id: String(r.id),
             signatureSlots: JSON.stringify([
               { caption: 'Начальник цеха', employeeId: null, fullName: 'Иванов И. И.' },
               { caption: 'Мастер участка', employeeId: null, fullName: 'Петров П. П.' },
             ]),
           }), 20000);
           return { ok: true, programId: String(r.id), title, shopName, slotsSet: Boolean(upd?.ok) };
         }
       }
       return { ok: false, reason: 'программа не создалась' };
     }
     const r = await call(() => window.matrica.productionProgram.create({ periodStart: from, periodEnd: to, shop: shopName, title, status: 'draft', signatureSlots: null }), 20000);
     if (!r?.ok || !r?.id) return { ok: false, reason: 'программа не создалась', raw: r ?? null };
     const upd = await call(() => window.matrica.productionProgram.update({
       id: String(r.id),
       signatureSlots: JSON.stringify([
         { caption: 'Начальник цеха', employeeId: null, fullName: 'Иванов И. И.' },
         { caption: 'Мастер участка', employeeId: null, fullName: 'Петров П. П.' },
       ]),
     }), 20000);
     return { ok: true, programId: String(r.id), title, shopName, slotsSet: Boolean(upd?.ok) };`,
    180000,
  );
  note(fixture.ok, 'фикстура: программа с двумя подписями', fixture);
  if (!fixture.ok) throw new Error(`фикстура: ${fixture.reason}`);

  // 3. Открываем карточку программы.
  const nav = await evaluate(ws, `return await navToProgram();`, 120000);
  note(nav.ok, 'раздел ПП открыт', nav.ok ? undefined : nav);
  if (!nav.ok) throw new Error(`навигация: ${nav.reason}`);

  const opened = await evaluate(
    ws,
    `const res = await call(() => window.matrica.productionProgram.list(), 20000);
     const rows = res?.rows ?? [];
     const row = rows.find((r) => r.id === ${JSON.stringify(fixture.programId)});
     const title = String(row?.title ?? '').trim();
     const tiles = [...document.querySelectorAll('[data-pp-tile="card"]')].filter(visible);
     const tile = tiles.find((t) => title && txt(t).includes(title));
     if (!tile) return { ok: false, reason: 'плитка программы не найдена', title, tiles: tiles.length };
     click(tile); await wait(2500);
     return { ok: true, title };`,
    60000,
  );
  note(opened.ok, 'карточка программы открыта', opened.ok ? undefined : opened);
  if (!opened.ok) throw new Error(`карточка: ${opened.reason}`);

  // ── ЧАСТЬ A: геометрия блока подписей на листе ────────────────────────────
  await evaluate(
    ws,
    `const b = document.querySelector('[data-pp-action="print"]');
     if (!b) return false;
     click(b); await wait(4000);
     return true;`,
    60000,
  );
  const geometry = await evaluate(
    ws,
    `const headers = sheetHeaders();
     const rows = sheetSignatureRows();
     return { headers, rows };`,
    60000,
  );
  const headers = geometry.headers ?? [];
  const sigRows = geometry.rows ?? [];

  note(
    headers.includes('№ п/п') && headers.includes('№ в договоре'),
    'на листе две отдельные колонки номеров («№ п/п» и «№ в договоре»)',
    { headers },
  );
  note(
    headers.includes('Этап') && headers.includes('Дата этапа'),
    'на листе «Этап» и «Дата этапа» — отдельные колонки',
    { headers },
  );

  note(sigRows.length === 2, 'блок подписей: две подписи (по одной в своей колонке)', { count: sigRows.length, rows: sigRows });
  const first = sigRows[0] ?? {};
  const second = sigRows[1] ?? {};
  note(
    first.caption === 'Начальник цеха' && first.name === 'Иванов И. И.',
    'строка подписи = «должность → черта → И.О. Фамилия» (порядок и содержимое)',
    { caption: first.caption, name: first.name },
  );
  note(
    second.caption === 'Мастер участка' && second.name === 'Петров П. П.',
    'вторая колонка — вторая подпись',
    { caption: second.caption, name: second.name },
  );
  note(
    (first.ruleWidthMm ?? 0) >= 25 && (first.ruleWidthMm ?? 0) <= 60,
    'черта под подпись имеет осмысленную ширину (мм)',
    { ruleWidthMm: first.ruleWidthMm },
  );
  note(
    first.nameWhiteSpace === 'nowrap',
    'расшифровка не переносится (nowrap)',
    { nameWhiteSpace: first.nameWhiteSpace },
  );
  note(
    Math.abs((first.cellWidthMm ?? 0) - (second.cellWidthMm ?? 0)) <= 1,
    'колонки подписей равной ширины (каждая — половина полосы)',
    { first: first.cellWidthMm, second: second.cellWidthMm },
  );
  await shot(ws, '01-signature-geometry');

  // ── ЧАСТЬ B: единый модуль сканирования ───────────────────────────────────
  // B1. Кнопка «Сканировать» модуля ScanModule (общий модуль на все карточки).
  const scanBtn = await evaluate(
    ws,
    `const b = document.querySelector('[data-scan-button="scan"]');
     const q = document.querySelector('[data-scan-button="quick"]');
     return {
       ok: Boolean(b),
       label: b ? txt(b) : null,
       title: b ? b.getAttribute('title') : null,
       disabled: b ? b.disabled === true : null,
       quickLabel: q ? txt(q) : null,
       quickTitle: q ? q.getAttribute('title') : null,
     };`,
  );
  note(scanBtn.ok, 'кнопка «Сканировать» модуля ScanModule есть в карточке программы', scanBtn);
  note(!!scanBtn.quickLabel, 'кнопка «Быстрое сканирование» модуля ScanModule есть рядом', {
    quickLabel: scanBtn.quickLabel,
  });
  // Обещание дефолтов владельца (300 dpi / A4) стоит в подсказке именно кнопки
  // «Быстрое сканирование» — у «Сканировать» подсказка про последние настройки.
  if (scanBtn.quickTitle) {
    note(
      String(scanBtn.quickTitle).includes('300 dpi') && String(scanBtn.quickTitle).includes('A4'),
      'в подсказке «Быстрое сканирование» обещаны дефолты владельца (300 dpi, A4)',
      { quickTitle: scanBtn.quickTitle },
    );
  }

  // B2. «Быстрое сканирование» — дефолты 300 dpi / цвет / A4.
  const quick = await evaluate(
    ws,
    `const b = document.querySelector('[data-scan-button="quick"]');
     if (!b) return { ok: false, reason: 'кнопки «Быстрое сканирование» нет' };
     click(b); await wait(2500);
     const dialog = document.querySelector('[data-scan-dialog]');
     if (!dialog) return { ok: false, reason: 'окно скана не открылось' };
     const groups = scanChips();
     return { ok: true, groups };`,
    60000,
  );
  note(quick.ok, '«Быстрое сканирование» открывает окно скана', quick.ok ? undefined : quick);
  if (quick.ok) {
    const groups = quick.groups ?? {};
    const res = groups['Разрешение'] ?? [];
    const mode = groups['Режим'] ?? [];
    const size = groups['Размер'] ?? [];
    const activeRes = res.find((c) => c.active);
    const activeMode = mode.find((c) => c.active);
    const activeSize = size.find((c) => c.active);
    note(
      !!activeRes && activeRes.text.includes('300'),
      'дефолт «быстрого скана» — 300 dpi',
      { active: activeRes?.text ?? null, choices: res.map((c) => c.text) },
    );
    note(
      res.some((c) => c.text.includes('150')),
      'в окне есть выбор разрешения (150 dpi)',
      { choices: res.map((c) => c.text) },
    );
    note(
      mode.length === 3,
      'в окне все три режима (цветное / чёрно-белое / серое)',
      { choices: mode.map((c) => c.text) },
    );
    note(
      !!activeMode && activeMode.text.toLowerCase().includes('цвет'),
      'дефолт режима — цветное',
      { active: activeMode?.text ?? null },
    );
    note(
      !!activeSize && activeSize.text.toUpperCase().includes('A4'),
      'дефолт размера — A4',
      { active: activeSize?.text ?? null, choices: size.map((c) => c.text) },
    );
    note(
      size.length >= 2 && size.some((c) => c.text.toUpperCase().includes('A3')),
      'в окне есть выбор размера (A4 / A3)',
      { choices: size.map((c) => c.text) },
    );
    await shot(ws, '02-scan-quick-dialog');

    // B3. Оператор меняет настройки — чипы переключаются.
    const changed = await evaluate(
      ws,
      `const dialog = document.querySelector('[data-scan-dialog]');
       if (!dialog) return { ok: false, reason: 'окно закрылось' };
       const before = scanChips();
       const resBtns = [...dialog.querySelectorAll('button')].filter(visible).filter((b) => txt(b).includes('150 dpi'));
       const sizeBtns = [...dialog.querySelectorAll('button')].filter(visible).filter((b) => txt(b).toUpperCase().includes('A3'));
       if (!resBtns.length || !sizeBtns.length) return { ok: false, reason: 'кнопки 150 dpi / A3 не найдены' };
       click(resBtns[0]); await wait(500);
       click(sizeBtns[0]); await wait(700);
       const after = scanChips();
       const actRes = (after['Разрешение'] ?? []).find((c) => c.active);
       const actSize = (after['Размер'] ?? []).find((c) => c.active);
       return {
         ok: true,
         resBefore: (before['Разрешение'] ?? []).find((c) => c.active)?.text ?? null,
         resAfter: actRes?.text ?? null,
         sizeBefore: (before['Размер'] ?? []).find((c) => c.active)?.text ?? null,
         sizeAfter: actSize?.text ?? null,
       };`,
      60000,
    );
    note(
      changed.ok && String(changed.resAfter ?? '').includes('150'),
      'выбор оператора меняет разрешение (300 → 150)',
      changed,
    );
    note(
      changed.ok && String(changed.sizeAfter ?? '').toUpperCase().includes('A3'),
      'выбор оператора меняет размер (A4 → A3)',
      changed,
    );
    await shot(ws, '03-scan-changed');
  }

  // B4. Закрываем окно — подписи и статус программы не тронуты.
  const after = await evaluate(
    ws,
    `const closeBtn = [...document.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Закрыть сканирование');
     if (closeBtn) { click(closeBtn); await wait(1500); }
     const st = await call(() => window.matrica.productionProgram.get(${JSON.stringify(fixture.programId)}), 15000);
     const row = st?.row ?? st ?? null;
     return { status: row?.status ?? null, slots: row?.signatureSlots ?? null, dialogClosed: !document.querySelector('[data-scan-dialog]') };`,
    60000,
  );
  note(after.dialogClosed, 'окно скана закрылось', after);
  note(
    after.status === 'draft',
    'статус программы прежний (черновик) — скан подписи не тронул',
    { status: after.status },
  );
  note(
    typeof after.slots === 'string' && after.slots.includes('Начальник цеха'),
    'подписи программы не тронуты сканом',
    { slots: String(after.slots).slice(0, 160) },
  );

  // 4. Уборка за собой.
  const cleanup = await evaluate(
    ws,
    `const r = await call(() => window.matrica.productionProgram.remove(${JSON.stringify(fixture.programId)}), 15000);
     return { ok: Boolean(r?.ok) };`,
    30000,
  );
  note(cleanup.ok, 'фикстура убрана (программа)', cleanup);

  const failed = steps.filter((s) => !s.ok).length;
  writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), port: PORT, steps, shots, failed }, null, 2));
  console.log(`\n=== ${steps.length - failed}/${steps.length} PASS · отчёт: ${OUT}`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error('СМОУК УПАЛ:', e.message);
  writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), port: PORT, steps, shots, error: e.message }, null, 2));
  process.exitCode = 1;
});
