// Оркестратор стенда: гоняет кандидатов по фазам write → reload → read и печатает
// результат по трём критериям совета.
//
// Мигратор — НАСТОЯЩИЙ (`android-app/src/db/migrate.ts` → цепочка drizzle +
// parity-доводка, ровно тем же кодом, что строит клиентскую схему на
// планшете), БД — НАСТОЯЩИЙ интерфейс `AsyncSqlite`. Копий нет.
import { migrateSqliteAsync } from '@repo/android-app/src/db/migrate.js';

import { createDriver } from './drivers.js';
import { fillReplica } from './scale.js';
import { PARK } from './park-facts.js';
import type { AsyncSqlite, BenchState, DriverId, DriverResult } from './types.js';

const STATE_KEY = 'bench-web-driver-state';

const out = document.getElementById('out') as HTMLPreElement;
const phaseEl = document.getElementById('phase') as HTMLParagraphElement;

function setPhase(text: string): void {
  phaseEl.textContent = 'фаза: ' + text;
}

function print(text: string): void {
  out.textContent = text;
}

function loadState(): BenchState | null {
  try {
    const raw = sessionStorage.getItem(STATE_KEY);
    return raw ? (JSON.parse(raw) as BenchState) : null;
  } catch {
    return null;
  }
}

function saveState(state: BenchState): void {
  sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
}

async function countTables(sqlite: AsyncSqlite): Promise<number> {
  const row = await sqlite.get<{ c: number }>(`SELECT count(*) AS c FROM sqlite_master WHERE type='table'`);
  return Number(row?.c ?? 0);
}

async function countPending(sqlite: AsyncSqlite): Promise<number> {
  const row = await sqlite.get<{ c: number }>(
    `SELECT count(*) AS c FROM operations WHERE sync_status = 'pending'`,
  );
  return Number(row?.c ?? 0);
}

async function countInventory(sqlite: AsyncSqlite): Promise<number> {
  const row = await sqlite.get<{ c: number }>(`SELECT count(*) AS c FROM erp_engine_inventory_lines`);
  return Number(row?.c ?? 0);
}

type Written = {
  tables: number;
  pending: number;
  inventory: number;
  bytes: number;
  migrateMs: number;
  insertMs: number;
  persistMs: number;
  sampleQueryMs: number;
};

async function runWrite(driverId: DriverId, state: BenchState): Promise<DriverResult> {
  const driver = await createDriver(driverId, state.runId, { journal: state.journal });
  const result: DriverResult = {
    id: driverId,
    label: driver.label,
    storageNote: driver.storageNote,
    error: null,
    persistReload: false,
    pendingQueue: false,
    migrate60: false,
    timings: {},
    counts: {},
    bytes: 0,
    journalMode: '—',
    notes: [],
  };
  const sqlite = await driver.open();
  try {
    const mode = await sqlite.get<{ journal_mode?: string }>(`PRAGMA journal_mode`);
    result.journalMode = String(mode?.journal_mode ?? '—');
  } catch {
    result.journalMode = 'не ответил';
  }

  const t0 = performance.now();
  await migrateSqliteAsync(sqlite);
  result.timings.migrateMs = Math.round(performance.now() - t0);
  const migrations = await sqlite.get<{ c: number }>(
    `SELECT count(*) AS c FROM "__drizzle_migrations"`,
  );
  result.counts.migrationsApplied = Number(migrations?.c ?? 0);

  const tables = await countTables(sqlite);
  result.counts.tables = tables;
  result.migrate60 = tables >= PARK.clientTables;

  const scale = await fillReplica(sqlite, state.scaleRows, state.pendingRows);
  result.timings.insertMs = scale.insertMs;
  result.counts.inventoryRows = await countInventory(sqlite);
  result.counts.pendingRows = await countPending(sqlite);

  const tq = performance.now();
  await sqlite.get(`SELECT count(*) AS c FROM erp_engine_inventory_lines WHERE part_id IS NOT NULL`);
  result.timings.sampleQueryMs = Math.round(performance.now() - tq);

  const tp = performance.now();
  await driver.persist();
  result.timings.persistMs = Math.round(performance.now() - tp);

  result.bytes = await driver.size();

  const written: Written = {
    tables,
    pending: result.counts.pendingRows,
    inventory: result.counts.inventoryRows,
    bytes: result.bytes,
    migrateMs: result.timings.migrateMs,
    insertMs: result.timings.insertMs,
    persistMs: result.timings.persistMs,
    sampleQueryMs: result.timings.sampleQueryMs,
  };
  state.written[driverId] = written;
  await sqlite.close();
  return result;
}

async function runRead(driverId: DriverId, state: BenchState): Promise<DriverResult> {
  const driver = await createDriver(driverId, state.runId, { journal: state.journal });
  const written = state.written[driverId] as Written | undefined;
  const result: DriverResult = {
    id: driverId,
    label: driver.label,
    storageNote: driver.storageNote,
    error: null,
    persistReload: false,
    pendingQueue: false,
    migrate60: false,
    timings: {},
    counts: {},
    bytes: 0,
    journalMode: '—',
    notes: [],
  };
  const writeError = state.writeErrors?.[driverId];
  if (writeError) {
    result.error = writeError;
    result.notes.push('падение случилось в фазе write');
    return result;
  }
  if (!written) {
    result.error = 'нет данных фазы write';
    return result;
  }

  const t0 = performance.now();
  const sqlite = await driver.open();
  result.timings.openMs = Math.round(performance.now() - t0);
  // Тайминги фазы write показываем вместе с открытием фазы read.
  result.timings = {
    migrateMs: written.migrateMs,
    insertMs: written.insertMs,
    persistMs: written.persistMs,
    sampleQueryMs: written.sampleQueryMs,
    openMs: result.timings.openMs,
  };

  const tables = await countTables(sqlite);
  const pending = await countPending(sqlite);
  const inventory = await countInventory(sqlite);
  result.counts.tables = tables;
  result.counts.pendingRows = pending;
  result.counts.inventoryRows = inventory;
  result.bytes = await driver.size();

  result.migrate60 = tables >= PARK.clientTables;
  result.persistReload = tables >= written.tables && inventory === written.inventory;
  result.pendingQueue = pending === written.pending;
  if (!result.pendingQueue) {
    result.notes.push(
      `pending-очередь: было ${written.pending}, стало ${pending} — ${pending < written.pending ? 'ЧАСТЬ ПОТЕРЯНА' : 'изменилось'}`,
    );
  }
  if (!result.persistReload) {
    result.notes.push(
      `после перезагрузки: таблиц ${written.tables} → ${tables}, строк ${written.inventory} → ${inventory}`,
    );
  }
  await sqlite.close();
  return result;
}

function summary(state: BenchState): string {
  const lines: string[] = [];
  lines.push('=== РЕЗУЛЬТАТ ЗАМЕРА ДРАЙВЕРА БД (этап 2) ===');
  lines.push(
    `эталон парка: ${PARK.clientTables} таблиц, ${PARK.clientRows} строк, ${(PARK.clientPgBytes / 1024 / 1024).toFixed(0)} МБ в PostgreSQL`,
  );
  lines.push(
    `наполняем стенд: ${state.scaleRows} строк в ${PARK.biggestTable} + ${state.pendingRows} pending-строк`,
  );
  lines.push('');
  for (const r of state.results) {
    lines.push(`--- ${r.id}: ${r.label}`);
    if (r.error) {
      lines.push(`    ОШИБКА: ${r.error}`);
    } else {
      lines.push(
        `    1) переживает перезагрузку: ${r.persistReload ? 'ДА' : 'НЕТ'}   2) pending-очередь цела: ${r.pendingQueue ? 'ДА' : 'НЕТ'}   3) миграция ${PARK.clientTables} таблиц: ${r.migrate60 ? 'ДА' : 'НЕТ'}`,
      );
      lines.push(
        `    таблиц: ${r.counts.tables ?? '—'}   строк в ${PARK.biggestTable}: ${r.counts.inventoryRows ?? '—'}   pending: ${r.counts.pendingRows ?? '—'}   размер: ${r.bytes ? (r.bytes / 1024 / 1024).toFixed(1) + ' МБ' : 'не измерен'}`,
      );
      lines.push(
        `    миграция: ${r.timings.migrateMs ?? '—'} мс   наполнение: ${r.timings.insertMs ?? '—'} мс   сохранение: ${r.timings.persistMs ?? '—'} мс   выборка: ${r.timings.sampleQueryMs ?? '—'} мс   открытие: ${r.timings.openMs ?? '—'} мс`,
      );
      lines.push(`    хранилище: ${r.storageNote}`);
      lines.push(`    журнал: ${r.journalMode}`);
    }
    for (const n of r.notes) lines.push(`    ! ${n}`);
    lines.push('');
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const only = params.get('only');
  const scaleRows = Number(params.get('scale') ?? PARK.biggestRows);
  const pendingRows = Number(params.get('pending') ?? 5000);

  // Состояние прогона лежит в sessionStorage и обязано пережить перезагрузку
  // страницы (между фазами write → read). Новый прогон начинается сменой
  // идентификатора `run` в URL — тогда старое состояние не годится.
  const requestedRun = params.get('run');
  let state = loadState();
  if (state && requestedRun && state.runId !== requestedRun) {
    sessionStorage.removeItem(STATE_KEY);
    state = null;
  }
  if (!state) {
    state = {
      runId: params.get('run') ?? `r${Date.now().toString(36)}`,
      drivers: only ? [only as DriverId] : (['sqljs', 'jeep', 'wasm-opfs'] as DriverId[]),
      index: 0,
      phase: 'write',
      written: {},
      writeErrors: {},
      results: [],
      scaleRows,
      pendingRows,
      journal: params.get('journal') === 'memory' ? 'memory' : 'default',
    };
    saveState(state);
  }

  const driverId = state.drivers[state.index];
  setPhase(`${driverId} / ${state.phase} (run ${state.runId})`);

  let result: DriverResult;
  try {
    result = state.phase === 'write' ? await runWrite(driverId, state) : await runRead(driverId, state);
  } catch (err) {
    result = {
      id: driverId,
      label: driverId,
      storageNote: '',
      error: String((err as Error)?.message ?? err),
      persistReload: false,
      pendingQueue: false,
      migrate60: false,
      timings: {},
      counts: {},
      bytes: 0,
      notes: [],
    };
    // Причина падения в фазе write иначе теряется: фаза read идёт по
    // перезагрузке страницы и не знает, что было до неё.
    state.writeErrors[driverId] = result.error;
    saveState(state);
  }

  if (state.phase === 'write') {
    // Фазу write в отчёт не пишем — итог по кандидату собираем в фазе read.
    state.phase = 'read';
    saveState(state);
    print(`фаза write кандидата ${driverId} завершена, перезагружаю страницу…`);
    location.reload();
    return;
  }

  state.results.push(result);
  state.index += 1;
  if (state.index < state.drivers.length) {
    state.phase = 'write';
    saveState(state);
    print(`кандидат ${driverId} измерен, перехожу к следующему…`);
    location.reload();
    return;
  }

  sessionStorage.removeItem(STATE_KEY);
  print(summary(state));
  setPhase('готово');
  document.title = 'bench: готово';
}

void main();
