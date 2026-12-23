#!/usr/bin/env node
/**
 * CDP e2e-смоук: СБОРКА ЗАЕЗДА (этап C плана engine-visits-and-part-instances-2026-12).
 *
 * Номерной экземпляр SMOKE-B2-0001 (TEST-PART, в ремфонде):
 *  1. в карточке заезда есть раздел «Сборка»;
 *  2. резерв по серийному номеру (глобальный поиск) → строка зарезервирована;
 *  3. установка → строка установлена, экземпляр/остаток переведены в сборку;
 *  4. повторная установка той же строки отклоняется сервером;
 *  5. снятие → строка снята, экземпляр вернулся в ремфонд;
 *  6. количественная деталь (TEST-PART): резерв по номенклатуре → установка → снятие.
 *
 *   node .claude/skills/verifier-electron/scripts/cdp-assembly-lines.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
const OUT_DIR = '.verifier-electron';
const OUT = OUT_DIR + '/cdp-assembly-lines-report.json';
const SERIAL = 'SMOKE-B2-0001';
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
  steps.push(Object.assign({ ok, what }, extra !== undefined ? { extra } : {}));
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + what + (extra !== undefined ? ' — ' + JSON.stringify(extra) : ''));
}

async function appTarget() {
  const res = await fetch('http://127.0.0.1:' + PORT + '/json/list');
  const list = await res.json();
  return list.find((t) => t.type === 'page' && String(t.url).includes('127.0.0.1:5173')) ?? list.find((t) => String(t.title).includes('Матрица')) ?? list[0];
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
    const timer = setTimeout(() => reject(new Error('timeout ' + method)), timeoutMs);
    function onMessage(raw) {
      const msg = JSON.parse(raw.toString());
      if (msg.id !== id) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      if (msg.error) reject(new Error(method + ': ' + msg.error.message));
      else resolve(msg.result);
    }
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const HELPERS = `
  const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const click = (el) => { for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true })); };
  const setVal = (el, v) => {
    const proto = el.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (sel, root) => [...(root ?? document).querySelectorAll(sel)].filter(visible);
  const byText = (label, root) => vis('button', root).find((b) => txt(b).includes(label));
  const call = async (fn, ms = 15000) => {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('bridge timeout ' + ms)), ms));
    return Promise.race([Promise.resolve().then(fn), timeout]);
  };
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = byText('За работу!') ?? byText('Отклонить');
      if (!b) break;
      click(b); await wait(300);
    }
  };
  const assemblyRows = () => vis('[data-assembly-line]').map((r) => ({
    id: r.getAttribute('data-assembly-line') ?? '',
    status: r.getAttribute('data-assembly-status') ?? '',
    instance: r.getAttribute('data-assembly-instance') ?? '',
    serial: r.getAttribute('data-assembly-serial') ?? '',
    text: txt(r),
  }));
  const rowById = (id) => document.querySelector('[data-assembly-line="' + id + '"]');
`;
async function evaluate(ws, expression, timeoutMs = 30000) {
  const result = await send(
    ws,
    'Runtime.evaluate',
    { expression: '(async () => { ' + HELPERS + ' ' + expression + ' })()', awaitPromise: true, returnByValue: true },
    timeoutMs,
  );
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed');
  return result.result.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(ws, name) {
  const s = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const p = OUT_DIR + '/cdp-assembly-lines-' + name + '.png';
  writeFileSync(p, Buffer.from(s.data, 'base64'));
  console.log('      скриншот: ' + p);
  return p;
}

async function openSection(ws, group, item) {
  await evaluate(ws, 'await dismissModals(); return true;');
  return await evaluate(ws, `
    if (!document.querySelector('.v3-menu-overlay')) {
      const el = document.elementFromPoint(75, 17); const b = el && el.closest('button');
      if (b) click(b); else { const m = byText('МЕНЮ'); if (m) click(m); }
      await wait(1000);
    }
    let ov = document.querySelector('.v3-menu-overlay');
    if (!ov) { await dismissModals(); const m = byText('МЕНЮ'); if (m) { click(m); await wait(1000); } }
    ov = document.querySelector('.v3-menu-overlay');
    if (!ov) return { ok: false, reason: 'меню не открылось' };
    const g = [...ov.querySelectorAll('button')].find((x) => txt(x).replace(/^▾|^▸/, '').replace(/\\d+$/, '').trim().startsWith(${JSON.stringify(group)}));
    if (!g) return { ok: false, reason: 'группа не найдена' };
    if (txt(g).startsWith('▸')) { g.click(); await wait(900); }
    const cands = [...ov.querySelectorAll('button')].filter((x) => x !== g);
    const want = ${JSON.stringify(item)};
    const it = cands.find((x) => txt(x) === want) ?? cands.find((x) => txt(x).endsWith(want));
    if (!it) return { ok: false, reason: 'пункт не найден: ' + want };
    it.click();
    for (let i = 0; i < 40 && document.querySelector('.v3-menu-overlay'); i++) await wait(250);
    return { ok: true };
  `, 60000);
}

async function main() {
  const target = await appTarget();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  await sleep(2500);

  const login = await evaluate(
    ws,
    `try { await call(() => window.matrica.auth.logout(), 8000); } catch (e) {}
     await wait(1200);
     for (const [u, p] of [['verify', 'verify123'], ['valstan', 'valstan-dev']]) {
       try {
         const r = await call(() => window.matrica.auth.login({ username: u, password: p }), 12000);
         if (r && r.ok) {
           const st = await call(() => window.matrica.auth.status(), 8000);
           if (st && st.loggedIn) return { ok: true, who: u, role: st.user?.role ?? null };
         }
       } catch (e) {}
     }
     return { ok: false, reason: 'логин не прошёл' };`,
    60000,
  );
  note(login.ok, 'вход в клиент', login);
  if (!login.ok) throw new Error('логин не прошёл: ' + login.reason);
  await sleep(1500);
  await evaluate(ws, 'location.reload(); true;');
  await sleep(6000);
  await evaluate(ws, 'await dismissModals(); return true;');

  const preflight = await evaluate(
    ws,
    `const engines = await call(() => window.matrica.engines.list(), 20000);
     const list = engines?.rows ?? engines ?? [];
     const engine = list.find((e) => String(e.engineNumber ?? '') === 'TEST-001') ?? list.find((e) => String(e.engineNumber ?? '').trim()) ?? list[0];
     if (!engine) return { ok: false, reason: 'на стенде нет двигателей' };
     const engineId = String(engine.id);
     const visits = await call(() => window.matrica.engineVisits.list(engineId), 15000);
     const visitsRows = visits?.ok ? visits.rows : [];
     const visit = visitsRows.find((v) => v.kind === 'main') ?? visitsRows[0];
     if (!visit) return { ok: false, reason: 'у TEST-001 нет заезда' };
     const instRes = await call(() => window.matrica.partInstances.list({ query: ${JSON.stringify(SERIAL)} }), 15000);
     const inst = (instRes?.ok ? instRes.rows : []).find((r) => r.serialNumber === ${JSON.stringify(SERIAL)});
     if (!inst) return { ok: false, reason: 'нет экземпляра ${SERIAL}' };
     const al = await call(() => window.matrica.assemblyLines.list({ engineId }), 15000);
     const active = (al?.ok ? al.rows : []).filter((l) => l.partInstanceId === inst.id && (l.status === 'reserved' || l.status === 'installed'));
     for (const line of active) {
       if (line.status === 'reserved') await call(() => window.matrica.assemblyLines.cancel(line.id), 15000);
       else await call(() => window.matrica.assemblyLines.uninstall({ lineId: line.id, target: 'in_fund' }), 15000);
     }
     for (let i = 0; i < 12; i++) {
       try { await call(() => window.matrica.sync.run(), 15000); } catch (e) {}
       const again = await call(() => window.matrica.partInstances.list({ query: ${JSON.stringify(SERIAL)} }), 15000);
       const row = (again?.ok ? again.rows : []).find((r) => r.serialNumber === ${JSON.stringify(SERIAL)});
       if (row && row.status === 'in_fund') break;
       await wait(1200);
     }
     return { ok: true, engineId, engineNumber: String(engine.engineNumber ?? ''), visitId: String(visit.id), visitSeq: visit.seq, instanceId: String(inst.id) };`,
    180000,
  );
  note(preflight.ok, 'preflight: TEST-001, основной заезд, экземпляр ' + SERIAL, preflight.ok ? preflight : preflight);
  if (!preflight.ok) throw new Error('preflight: ' + preflight.reason);

  const stockBefore = await evaluate(
    ws,
    `try { await call(() => window.matrica.sync.run(), 15000); } catch (e) {}
     const res = await call(() => window.matrica.warehouse.stockList({ search: 'TEST-PART' }), 15000);
     const rows = res?.ok ? res.rows : [];
     const by = (code) => rows.find((r) => r.warehouseId === code) ?? null;
     const rf = by('repair_fund'); const asm = by('assembly_in_progress');
     return { ok: Boolean(rf), repairQty: Number(rf?.qty ?? 0), repairReserved: Number(rf?.reservedQty ?? 0), assemblyQty: Number(asm?.qty ?? 0) };`,
    60000,
  );
  note(stockBefore.ok, 'остаток TEST-PART до сборки: ремфонд/сборка', stockBefore);
  if (!stockBefore.ok) throw new Error('нет остатка TEST-PART в ремфонде');
  note(stockBefore.repairQty - stockBefore.repairReserved > 0, 'в ремфонде есть доступный остаток под резерв');

  const menu = await openSection(ws, 'Производство', 'Заезды');
  note(Boolean(menu && menu.ok), 'меню: Производство → Заезды', menu);
  if (!menu.ok) throw new Error('навигация: ' + menu.reason);
  const openedVisit = await evaluate(
    ws,
    `const engineId = ${JSON.stringify(preflight.engineId)};
     for (let i = 0; i < 60; i++) {
       const row = [...document.querySelectorAll('[data-engine-visit-row]')].find((r) => txt(r).includes('TEST-001') && r.getAttribute('data-visit-kind') === 'main');
       if (row) { click(row); break; }
       await wait(500);
     }
     for (let i = 0; i < 60; i++) {
       const card = document.querySelector('[data-engine-visit-card]');
       const section = document.querySelector('[data-assembly-section]');
       if (card && section) return { ok: true, card: card.getAttribute('data-engine-visit-card') };
       await wait(400);
     }
     return { ok: false, reason: 'карточка заезда с разделом «Сборка» не открылась' };`,
    90000,
  );
  note(openedVisit.ok, 'карточка заезда TEST-001 открыта, раздел «Сборка» виден', openedVisit);
  if (!openedVisit.ok) throw new Error(openedVisit.reason);

  const reserveUi = await evaluate(
    ws,
    `const inp = document.querySelector('[data-assembly-serial-input]');
     if (!inp) return { ok: false, reason: 'нет поля серийного номера' };
     setVal(inp, ${JSON.stringify(SERIAL)});
     const btn = [...document.querySelectorAll('[data-assembly-section] button')].filter(visible).find((b) => txt(b).includes('Зарезервировать по номеру'));
     if (!btn) return { ok: false, reason: 'нет кнопки резерва по номеру' };
     click(btn);
     for (let i = 0; i < 60; i++) {
       const row = [...document.querySelectorAll('[data-assembly-line]')].find((r) => r.getAttribute('data-assembly-serial') === ${JSON.stringify(SERIAL)} && r.getAttribute('data-assembly-status') === 'reserved');
       if (row) return { ok: true, id: row.getAttribute('data-assembly-line'), text: txt(row) };
       await wait(400);
     }
     return { ok: false, reason: 'строка резерва не появилась', section: txt(document.querySelector('[data-assembly-section]')).slice(0, 500) };`,
    60000,
  );
  note(reserveUi.ok, 'резерв по серийному номеру создал строку «зарезервирована»', reserveUi);
  if (!reserveUi.ok) throw new Error(reserveUi.reason);
  const reserveSync = await evaluate(
    ws,
    `const serial = ${JSON.stringify(SERIAL)};
     for (let i = 0; i < 20; i++) {
       try { await call(() => window.matrica.sync.run(), 15000); } catch (e) {}
       const res = await call(() => window.matrica.partInstances.list({ query: serial }), 15000);
       const row = (res?.ok ? res.rows : []).find((r) => r.serialNumber === serial);
       if (row && row.status === 'reserved') return { ok: true, status: row.status };
       await wait(1500);
     }
     return { ok: false };`,
    90000,
  );
  note(reserveSync.ok, 'экземпляр в реплике перешёл в статус «зарезервирована»', reserveSync);
  await shot(ws, '1-reserved');

  const installUi = await evaluate(
    ws,
    `const id = ${JSON.stringify(reserveUi.id)};
     const row = document.querySelector('[data-assembly-line="' + id + '"]');
     if (!row) return { ok: false, reason: 'строка резерва не найдена' };
     const btn = [...row.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Установить');
     if (!btn) return { ok: false, reason: 'нет кнопки «Установить»' };
     click(btn);
     for (let i = 0; i < 60; i++) {
       const cur = document.querySelector('[data-assembly-line="' + id + '"]');
       if (cur && cur.getAttribute('data-assembly-status') === 'installed') return { ok: true };
       await wait(400);
     }
     return { ok: false, reason: 'строка не перешла в installed' };`,
    60000,
  );
  note(installUi.ok, 'установка переводит строку в «установлена»', installUi);
  if (!installUi.ok) throw new Error(installUi.reason);

  const doubleInstall = await evaluate(
    ws,
    `const res = await call(() => window.matrica.assemblyLines.install(${JSON.stringify(reserveUi.id)}), 15000);
     return { ok: Boolean(res && !res.ok), error: res && res.ok ? '' : String(res?.error ?? '') };`,
    30000,
  );
  note(doubleInstall.ok, 'повторная установка той же строки отклонена сервером', doubleInstall);

  const afterInstallSync = await evaluate(
    ws,
    `const serial = ${JSON.stringify(SERIAL)};
     for (let i = 0; i < 60; i++) {
       try { await call(() => window.matrica.sync.run(), 15000); } catch (e) {}
       const res = await call(() => window.matrica.partInstances.list({ query: serial }), 15000);
       const row = (res?.ok ? res.rows : []).find((r) => r.serialNumber === serial);
       if (row && row.status === 'installed') return { ok: true, status: row.status, location: row.location };
       await wait(1500);
     }
     return { ok: false };`,
    180000,
  );
  note(afterInstallSync.ok, 'экземпляр в реплике перешёл в статус «установлена» (в сборке)', afterInstallSync);
  const stockAfterInstall = await evaluate(
    ws,
    `try { await call(() => window.matrica.sync.run(), 15000); } catch (e) {}
     const res = await call(() => window.matrica.warehouse.stockList({ search: 'TEST-PART' }), 15000);
     const rows = res?.ok ? res.rows : [];
     const by = (code) => rows.find((r) => r.warehouseId === code) ?? null;
     const rf = by('repair_fund'); const asm = by('assembly_in_progress');
     return { ok: true, repairQty: Number(rf?.qty ?? 0), repairReserved: Number(rf?.reservedQty ?? 0), assemblyQty: Number(asm?.qty ?? 0) };`,
    60000,
  );
  note(stockAfterInstall.ok && stockAfterInstall.repairQty === stockBefore.repairQty - 1 && stockAfterInstall.repairReserved === 0 && stockAfterInstall.assemblyQty === stockBefore.assemblyQty + 1, 'остатки после установки: ремфонд −1, «в сборке» +1, резерв закрыт', stockAfterInstall);
  await shot(ws, '2-installed');

  const uninstallUi = await evaluate(
    ws,
    `const id = ${JSON.stringify(reserveUi.id)};
     const row = document.querySelector('[data-assembly-line="' + id + '"]');
     if (!row) return { ok: false, reason: 'строка установки не найдена' };
     const btn = [...row.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Снять');
     if (!btn) return { ok: false, reason: 'нет кнопки «Снять»' };
     click(btn);
     for (let i = 0; i < 60; i++) {
       const cur = document.querySelector('[data-assembly-line="' + id + '"]');
       if (cur && cur.getAttribute('data-assembly-status') === 'removed') return { ok: true };
       await wait(400);
     }
     return { ok: false, reason: 'строка не перешла в removed' };`,
    60000,
  );
  note(uninstallUi.ok, 'снятие переводит строку в «снята»', uninstallUi);
  if (!uninstallUi.ok) throw new Error(uninstallUi.reason);

  const afterUninstallSync = await evaluate(
    ws,
    `const serial = ${JSON.stringify(SERIAL)};
     for (let i = 0; i < 60; i++) {
       try { await call(() => window.matrica.sync.run(), 15000); } catch (e) {}
       const res = await call(() => window.matrica.partInstances.list({ query: serial }), 15000);
       const row = (res?.ok ? res.rows : []).find((r) => r.serialNumber === serial);
       if (row && row.status === 'in_fund' && row.location === 'repair_fund') return { ok: true, status: row.status, location: row.location };
       await wait(1500);
     }
     return { ok: false };`,
    90000,
  );
  note(afterUninstallSync.ok, 'экземпляр вернулся в ремфонд (in_fund)', afterUninstallSync);

  const stockAfterUninstall = await evaluate(
    ws,
    `try { await call(() => window.matrica.sync.run(), 15000); } catch (e) {}
     const res = await call(() => window.matrica.warehouse.stockList({ search: 'TEST-PART' }), 15000);
     const rows = res?.ok ? res.rows : [];
     const by = (code) => rows.find((r) => r.warehouseId === code) ?? null;
     const rf = by('repair_fund'); const asm = by('assembly_in_progress');
     return { ok: true, repairQty: Number(rf?.qty ?? 0), repairReserved: Number(rf?.reservedQty ?? 0), assemblyQty: Number(asm?.qty ?? 0) };`,
    60000,
  );
  note(stockAfterUninstall.ok && stockAfterUninstall.repairQty === stockBefore.repairQty && stockAfterUninstall.repairReserved === stockBefore.repairReserved && stockAfterUninstall.assemblyQty === stockBefore.assemblyQty, 'остатки после снятия вернулись к исходным', stockAfterUninstall);
  await shot(ws, '3-removed');

  const quantReserve = await evaluate(
    ws,
    `const section = document.querySelector('[data-assembly-section]');
     const inp = [...section.querySelectorAll('input')].find((i) => /Номенклатура/.test(i.placeholder || ''));
     if (!inp) return { ok: false, reason: 'нет поля номенклатуры' };
     setVal(inp, 'TEST-PART');
     const findBtn = [...section.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('Найти деталь'));
     if (!findBtn) return { ok: false, reason: 'нет кнопки «Найти деталь»' };
     click(findBtn);
     let match = null;
     for (let i = 0; i < 40; i++) {
       match = [...section.querySelectorAll('button')].filter(visible).find((b) => txt(b).includes('TEST-PART') && !txt(b).includes('Зарезервировать') && !txt(b).includes('Найти'));
       if (match) break;
       await wait(300);
     }
     if (!match) return { ok: false, reason: 'результат поиска номенклатуры не появился' };
     click(match);
     for (let i = 0; i < 60; i++) {
       const row = [...document.querySelectorAll('[data-assembly-line]')].find((r) => r.getAttribute('data-assembly-status') === 'reserved' && !r.getAttribute('data-assembly-instance'));
       if (row) return { ok: true, id: row.getAttribute('data-assembly-line'), text: txt(row) };
       await wait(400);
     }
     return { ok: false, reason: 'количественная строка резерва не появилась' };`,
    90000,
  );
  note(quantReserve.ok, 'количественная деталь TEST-PART зарезервирована', quantReserve);
  if (!quantReserve.ok) throw new Error(quantReserve.reason);

  const quantInstall = await evaluate(
    ws,
    `const id = ${JSON.stringify(quantReserve.id)};
     const row = document.querySelector('[data-assembly-line="' + id + '"]');
     const btn = row && [...row.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Установить');
     if (!btn) return { ok: false, reason: 'нет кнопки установки количественной строки' };
     click(btn);
     for (let i = 0; i < 60; i++) {
       const cur = document.querySelector('[data-assembly-line="' + id + '"]');
       if (cur && cur.getAttribute('data-assembly-status') === 'installed') return { ok: true };
       await wait(400);
     }
     return { ok: false, reason: 'количественная строка не установилась' };`,
    60000,
  );
  note(quantInstall.ok, 'количественная строка установлена', quantInstall);
  const quantUninstall = await evaluate(
    ws,
    `const id = ${JSON.stringify(quantReserve.id)};
     const row = document.querySelector('[data-assembly-line="' + id + '"]');
     const btn = row && [...row.querySelectorAll('button')].filter(visible).find((b) => txt(b) === 'Снять');
     if (!btn) return { ok: false, reason: 'нет кнопки снятия количественной строки' };
     click(btn);
     for (let i = 0; i < 60; i++) {
       const cur = document.querySelector('[data-assembly-line="' + id + '"]');
       if (cur && cur.getAttribute('data-assembly-status') === 'removed') return { ok: true };
       await wait(400);
     }
     return { ok: false, reason: 'количественная строка не снялась' };`,
    60000,
  );
  note(quantUninstall.ok, 'количественная строка снята', quantUninstall);

  const failed = steps.filter((s) => !s.ok);
  writeFileSync(OUT, JSON.stringify({ verdict: failed.length === 0 ? 'PASS' : 'FAIL', steps }, null, 2));
  console.log((failed.length === 0 ? 'PASS' : 'FAIL (' + failed.length + ')') + ' — отчёт: ' + OUT);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.log('FAIL  прогон не состоялся: ' + (e?.message ?? e));
  writeFileSync(OUT, JSON.stringify({ verdict: 'FAIL', error: String(e?.message ?? e), steps }, null, 2));
  process.exit(1);
});
