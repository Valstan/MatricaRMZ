#!/usr/bin/env node
/**
 * CDP-смоук этапа D: отчёты по сборке и истории экземпляров.
 *
 * Проверяет: каталог содержит 4 новых отчёта; превью «Из чего собран двигатель»,
 * «Детали, ушедшие на двигатели за период» и «Движение и история детали» отдают строки;
 * «Резервы ремфонда» видят активный резерв (создаём и снимаем его здесь же).
 *
 *   node .claude/skills/verifier-electron/scripts/cdp-assembly-reports.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PORT = process.env.MATRICA_CDP_PORT || '9222';
const RENDERER_PORT = process.env.MATRICA_RENDERER_PORT || '5173';
const OUT_DIR = '.verifier-electron';
const OUT = OUT_DIR + '/cdp-assembly-reports-report.json';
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
  return list.find((t) => t.type === 'page' && String(t.url).includes('127.0.0.1:' + RENDERER_PORT)) ?? list.find((t) => String(t.title).includes('Матрица')) ?? list[0];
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
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const call = async (fn, ms = 15000) => {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('bridge timeout ' + ms)), ms));
    return Promise.race([Promise.resolve().then(fn), timeout]);
  };
  const dismissModals = async () => {
    for (let i = 0; i < 8; i++) {
      const b = [...document.querySelectorAll('button')].filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).find((x) => (x.textContent ?? '').includes('За работу!'));
      if (!b) break;
      b.click(); await wait(300);
    }
  };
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

async function main() {
  const target = await appTarget();
  if (!target) throw new Error('нет renderer-таргета — окно не открылось');
  const ws = await connect(target.webSocketDebuggerUrl);
  await send(ws, 'Runtime.enable');
  await send(ws, 'Page.enable');
  await new Promise((r) => setTimeout(r, 2500));
  const login = await evaluate(
    ws,
    `try { await call(() => window.matrica.auth.logout(), 8000); } catch (e) {}
     await wait(1000);
     for (const [u, p] of [['verify', 'verify123'], ['valstan', 'valstan-dev']]) {
       try {
         const r = await call(() => window.matrica.auth.login({ username: u, password: p }), 12000);
         if (r && r.ok) { const st = await call(() => window.matrica.auth.status(), 8000); if (st && st.loggedIn) return { ok: true, who: u }; }
       } catch (e) {}
     }
     return { ok: false };`,
    60000,
  );
  note(login.ok, 'вход в клиент', login);
  if (!login.ok) throw new Error('логин не прошёл');
  await new Promise((r) => setTimeout(r, 1200));
  await evaluate(ws, 'location.reload(); true;');
  await new Promise((r) => setTimeout(r, 6000));
  await evaluate(ws, 'await dismissModals(); return true;');

  const catalog = await evaluate(
    ws,
    `try { const res = await call(() => window.matrica.reports.presetList(), 20000); if (!res || !res.ok) return { ok: false, error: res && res.error }; return { ok: true, ids: (res.presets || []).map((p) => String(p.id)) }; } catch (e) { return { ok: false, error: String(e) }; }`,
    60000,
  );
  const wanted = ['assembly_composition', 'assembly_consumed_period', 'part_instance_history', 'repair_fund_reserves'];
  note(catalog.ok && wanted.every((id) => catalog.ids?.includes(id)), 'каталог отчётов содержит 4 новых отчёта', catalog.ok ? { total: catalog.ids?.length ?? 0, found: wanted.filter((id) => catalog.ids?.includes(id)) } : catalog);
  if (!catalog.ok) throw new Error('presetList: ' + catalog.error);

  const sync = await evaluate(
    ws,
    `const serial = ${JSON.stringify(SERIAL)};
     for (let i = 0; i < 30; i++) {
       try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
       const inst = await call(() => window.matrica.partInstances.list({ query: serial }), 15000);
       const row = (inst?.ok ? inst.rows : []).find((r) => r.serialNumber === serial);
       if (row) {
         const ev = await call(() => window.matrica.partInstances.events(row.id), 15000);
         if (ev?.ok && (ev.rows || []).length > 0) return { ok: true, instanceId: String(row.id), status: row.status, events: ev.rows.length };
       }
       await wait(2000);
     }
     return { ok: false };`,
    240000,
  );
  note(sync.ok, 'экземпляр и его журнал доехали до локальной реплики', sync.ok ? sync : sync);
  if (!sync.ok) throw new Error('нет экземпляра/журнала в реплике');

  const installCycle = await evaluate(
    ws,
    `for (let i = 0; i < 20; i++) {
       const engines = await call(() => window.matrica.engines.list(), 20000);
       const list = engines?.rows ?? engines ?? [];
       const engine = list.find((e) => String(e.engineNumber ?? '') === 'TEST-001') ?? list[0];
       if (engine) {
         const visits = await call(() => window.matrica.engineVisits.list(String(engine.id)), 15000);
         const visit = (visits?.ok ? visits.rows : []).find((v) => v.kind === 'main') ?? (visits?.ok ? visits.rows : [])[0];
         if (visit) {
           const r = await call(() => window.matrica.assemblyLines.reserve({ visitId: String(visit.id), partInstanceId: ${JSON.stringify(sync.instanceId)}, qty: 1 }), 20000);
           if (!r || !r.ok) return { ok: false, error: r && r.error };
           const inst = await call(() => window.matrica.assemblyLines.install(String(r.id)), 20000);
           if (!inst || !inst.ok) return { ok: false, error: inst && inst.error };
           const un = await call(() => window.matrica.assemblyLines.uninstall({ lineId: String(r.id), target: 'in_fund' }), 20000);
           if (!un || !un.ok) return { ok: false, error: un && un.error };
           return { ok: true, lineId: String(r.id), visitId: String(visit.id) };
         }
       }
       await wait(1500);
     }
     return { ok: false, error: 'нет основного заезда TEST-001' };`,
    180000,
  );
  note(installCycle.ok, 'создана установка с отметкой installedAt (цикл резерв → установка → снятие)', installCycle);
  if (!installCycle.ok) throw new Error('installCycle: ' + installCycle.error);

  const compose = await evaluate(
    ws,
    `const res = await call(() => window.matrica.reports.presetPreview({ presetId: 'assembly_composition' }), 30000);
     return res && res.ok ? { ok: true, presetId: res.presetId, rows: res.rows || [], title: res.title, columns: (res.columns || []).map((c) => String(c.key)), footerNotes: res.footerNotes || [] } : { ok: false, error: res && res.error };`,
    60000,
  );
  note(compose.ok && compose.rows.some((r) => r.serialNumber === SERIAL), 'отчёт «Из чего собран двигатель» видит строки сборки SMOKE-B2-0001', compose.ok ? { title: compose.title, rows: compose.rows.length } : compose);
  if (!compose.ok) throw new Error('assembly_composition: ' + compose.error);
  note(
    compose.columns.includes('priceRub') && compose.columns.includes('amountRub') && typeof compose.rows.find((r) => r.serialNumber === SERIAL)?.priceRub === 'number',
    'в отчёте «Из чего собран двигатель» есть цена и сумма по фактической цене прихода',
    { columns: compose.columns.filter((c) => c.includes('price') || c.includes('amount')), footer: compose.footerNotes },
  );

  const consumed = await evaluate(
    ws,
    `const res = await call(() => window.matrica.reports.presetPreview({ presetId: 'assembly_consumed_period' }), 30000);
     return res && res.ok ? { ok: true, rows: res.rows || [], title: res.title, columns: (res.columns || []).map((c) => String(c.key)) } : { ok: false, error: res && res.error };`,
    60000,
  );
  note(consumed.ok && consumed.rows.some((r) => r.serialNumber === SERIAL), 'отчёт «Детали, ушедшие на двигатели за период» видит установку SMOKE-B2-0001', consumed.ok ? { title: consumed.title, rows: consumed.rows.length } : consumed);
  if (!consumed.ok) throw new Error('assembly_consumed_period: ' + consumed.error);
  note(
    consumed.columns.includes('priceRub') && consumed.columns.includes('amountRub'),
    'в отчёте «Детали, ушедшие на двигатели за период» есть цена и сумма',
    { columns: consumed.columns.filter((c) => c.includes('price') || c.includes('amount')) },
  );

  const history = await evaluate(
    ws,
    `let last = { ok: false, rows: [], title: '', columns: [] };
     for (let i = 0; i < 30; i++) {
       try { await call(() => window.matrica.sync.run(), 20000); } catch (e) {}
       const res = await call(() => window.matrica.reports.presetPreview({ presetId: 'part_instance_history' }), 30000);
       if (res && res.ok) {
         last = { ok: true, rows: res.rows || [], title: res.title, columns: (res.columns || []).map((c) => String(c.key)) };
         if (last.rows.some((r) => String(r.eventLabel ?? '').includes('установка'))) break;
       } else {
         last = { ok: false, error: res && res.error, rows: [], title: '', columns: [] };
       }
       await wait(3000);
     }
     return last;`,
    180000,
  );
  note(history.ok && history.rows.some((r) => r.serialNumber === SERIAL), 'отчёт «Движение и история детали» видит журнал SMOKE-B2-0001', history.ok ? { title: history.title, rows: history.rows.length } : history);
  if (!history.ok) throw new Error('part_instance_history: ' + history.error);
  note(history.rows.some((r) => String(r.eventLabel ?? '').includes('установка')), 'в истории есть событие установки', history.rows.slice(0, 6).map((r) => r.eventLabel));
  note(
    history.columns.includes('priceRub') && history.columns.includes('amountRub') && history.rows.some((r) => ['приход', 'установка'].includes(String(r.eventLabel ?? '')) && typeof r.priceRub === 'number'),
    'в истории детали цена/сумма есть у прихода или установки',
    { columns: history.columns.filter((c) => c.includes('price') || c.includes('amount')) },
  );

  const reserve = await evaluate(
    ws,
    `for (let i = 0; i < 20; i++) {
       const engines = await call(() => window.matrica.engines.list(), 20000);
       const list = engines?.rows ?? engines ?? [];
       const engine = list.find((e) => String(e.engineNumber ?? '') === 'TEST-001') ?? list[0];
       if (engine) {
         const visits = await call(() => window.matrica.engineVisits.list(String(engine.id)), 15000);
         const visit = (visits?.ok ? visits.rows : []).find((v) => v.kind === 'main') ?? (visits?.ok ? visits.rows : [])[0];
         if (visit) {
           const res = await call(() => window.matrica.assemblyLines.reserve({ visitId: String(visit.id), partInstanceId: ${JSON.stringify(sync.instanceId)}, qty: 1 }), 20000);
           if (res && res.ok) return { ok: true, lineId: String(res.id), visitId: String(visit.id) };
           return { ok: false, error: res && res.error };
         }
       }
       await call(() => window.matrica.sync.run(), 15000).catch(() => {});
       await wait(1500);
     }
     return { ok: false, error: 'нет основного заезда TEST-001' };`,
    120000,
  );
  note(reserve.ok, 'активный резерв для отчёта создан', reserve);
  if (!reserve.ok) throw new Error('reserve: ' + reserve.error);
  const reserves = await evaluate(
    ws,
    `const res = await call(() => window.matrica.reports.presetPreview({ presetId: 'repair_fund_reserves' }), 30000);
     return res && res.ok ? { ok: true, rows: res.rows || [], title: res.title, columns: (res.columns || []).map((c) => String(c.key)) } : { ok: false, error: res && res.error };`,
    60000,
  );
  note(reserves.ok && reserves.rows.some((r) => r.serialNumber === SERIAL), 'отчёт «Резервы ремфонда» видит активный резерв SMOKE-B2-0001', reserves.ok ? { title: reserves.title, rows: reserves.rows.length } : reserves);
  if (!reserves.ok) throw new Error('repair_fund_reserves: ' + reserves.error);
  note(
    reserves.columns.includes('priceRub') && reserves.columns.includes('amountRub'),
    'в отчёте «Резервы ремфонда» есть цена и сумма',
    { columns: reserves.columns.filter((c) => c.includes('price') || c.includes('amount')) },
  );
  const cleanup = await evaluate(
    ws,
    `const res = await call(() => window.matrica.assemblyLines.cancel(${JSON.stringify(reserve.lineId)}), 20000);
     return { ok: Boolean(res && res.ok), error: res && res.ok ? '' : String(res?.error ?? '') };`,
    30000,
  );
  note(cleanup.ok, 'резерв снят (фикстура убрана)', cleanup);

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
