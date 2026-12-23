import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';

import { DEFAULT_REPAIR_STAGE_TEMPLATES, buildRepairHistoryMeta, parseRepairHistoryMeta } from '@matricarmz/shared';

import { ensureRepairStageRow, listRepairStageRows, loadEngineStageMarks, saveRepairStageRow, transferRepairStages } from './repairStageService.js';
import { getOperation } from './operationService.js';

// Строки единого списка этапов (шаг 2 плана): субординация дат, пометка
// возврата новым проходом, гейт дублей «тот же этап в тот же день».

const DDL = `
  CREATE TABLE entities (id text PRIMARY KEY, type_id text,
    created_at integer NOT NULL DEFAULT 0, updated_at integer NOT NULL DEFAULT 0,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE operations (id text PRIMARY KEY, engine_entity_id text NOT NULL, operation_type text NOT NULL,
    status text NOT NULL, note text, performed_at integer, performed_by text, meta_json text, visit_id text,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE attribute_defs (id text PRIMARY KEY, entity_type_id text NOT NULL, code text NOT NULL,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
  CREATE TABLE attribute_values (id text PRIMARY KEY, entity_id text NOT NULL,
    attribute_def_id text NOT NULL, value_json text,
    created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
    deleted_at integer, sync_status text NOT NULL DEFAULT 'synced');
`;

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(DDL);
  return { sqlite, db: drizzle(sqlite) as never };
}

// Полдень МСК: один день и соседние для гейта «тот же день».
const DAY1 = Date.UTC(2026, 8, 28, 9, 0, 0);
const DAY1_LATER = Date.UTC(2026, 8, 28, 15, 0, 0);
const DAY2 = Date.UTC(2026, 8, 29, 9, 0, 0);

async function seed(db: never, rows: Array<{ id: string; code: string; at: number }>) {
  for (const r of rows) {
    const res = await saveRepairStageRow(
      db,
      { id: r.id, engineId: 'eng-1', code: r.code, atMs: r.at },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res.ok).toBe(true);
  }
}

describe('автор строки (H1: автор навсегда)', () => {
  it('list отдаёт автора внесения; правка даты другим его не меняет', async () => {
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'sborka', at: DAY1 }]);
    expect((await listRepairStageRows(db, 'eng-1')).find((r) => r.id === 's1')?.by).toBe('tester');
    const res = await saveRepairStageRow(
      db,
      { id: 's1', engineId: 'eng-1', code: 'sborka', atMs: DAY2 },
      'petrov',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res.ok).toBe(true);
    expect((await listRepairStageRows(db, 'eng-1')).find((r) => r.id === 's1')?.by).toBe('tester');
  });
});

describe('снимок цеха переживает правку (13.10.2026)', () => {
  const metaOf = async (db: never, id: string) =>
    parseRepairHistoryMeta(String((await getOperation(db, id))?.metaJson ?? 'null'));
  it('правка даты без имени не роняет снимок того же цеха; смена цеха без имени — роняет', async () => {
    const { db } = makeDb();
    const first = await saveRepairStageRow(
      db,
      { id: 's1', engineId: 'eng-1', code: 'sborka', atMs: DAY1, workshopId: 'w1', workshopName: 'Цех № 1' },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(first.ok).toBe(true);
    const second = await saveRepairStageRow(
      db,
      { id: 's1', engineId: 'eng-1', code: 'sborka', atMs: DAY2, workshopId: 'w1' },
      'petrov',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(second.ok).toBe(true);
    expect((await metaOf(db, 's1'))?.workshopId).toBe('w1');
    expect((await metaOf(db, 's1'))?.workshopName).toBe('Цех № 1');
    const third = await saveRepairStageRow(
      db,
      { id: 's1', engineId: 'eng-1', code: 'sborka', atMs: DAY2, workshopId: 'w2' },
      'petrov',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(third.ok).toBe(true);
    expect((await metaOf(db, 's1'))?.workshopId).toBe('w2');
    expect((await metaOf(db, 's1'))?.workshopName).toBeUndefined();
  });
});

describe('субординация дат', () => {  it('ОТК раньше сборки — отказ с названием нижележащего этапа', async () => {
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'sborka', at: DAY1 }]);
    const res = await saveRepairStageRow(
      db,
      // Днём раньше по Москве: внутри одних суток время не различаем.
      { id: 's2', engineId: 'eng-1', code: 'otk', atMs: DAY1 - 86_400_000 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res.ok).toBe(false);
    if (!res.ok && !res.duplicate) expect(res.error).toContain('Сборка');
  });

  it('ОТК позже сборки — можно', async () => {
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'sborka', at: DAY1 }]);
    const res = await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'otk', atMs: DAY2 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res).toMatchObject({ ok: true, backward: false, pass: 1 });
  });

  it('неизвестный код — отказ', async () => {
    const { db } = makeDb();
    const res = await saveRepairStageRow(
      db,
      { id: 's1', engineId: 'eng-1', code: 'val', atMs: DAY1 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res.ok).toBe(false);
  });
});

describe('возврат назад', () => {
  it('сборка после обкатки — ok с пометкой и вторым проходом', async () => {
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'obkatka', at: DAY1 }]);
    const res = await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY2 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res).toMatchObject({ ok: true, backward: true, pass: 2 });
    const rows = await listRepairStageRows(db, 'eng-1');
    expect(rows.find((r) => r.id === 's2')?.pass).toBe(2);
    expect(rows.find((r) => r.id === 's1')?.pass).toBe(1);
  });

  it('поздно внесённая сборка с ранней датой — не возврат (баг 09.10.2026)', async () => {
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'shipped', at: DAY2 }]);
    const res = await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY1 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res).toMatchObject({ ok: true, backward: false, pass: 1 });
  });

  it('этап того же дня, внесённый после верхнего, — не возврат (слово владельца 22.10.2026)', async () => {
    // Порядок внутри суток канонический (по рангу): внесение в обратной очередности
    // не должно ронять «Возврат, проход № 2» на пустом месте.
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'sborka', at: DAY1 }]);
    const res = await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'ukladka', atMs: DAY1_LATER },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res).toMatchObject({ ok: true, backward: false, pass: 1 });
  });

  it('этап строго более позднего дня ниже по линейке — возврат (настоящий)', async () => {
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'obkatka', at: DAY1 }]);
    const res = await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY2 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res).toMatchObject({ ok: true, backward: true, pass: 2 });
  });

  it('правка примечания проход не разжалует', async () => {
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'obkatka', at: DAY1 }]);
    await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY2 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    const res = await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY2, note: 'перебрали' },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res).toMatchObject({ ok: true, pass: 2 });
  });
});

describe('гейт дублей', () => {
  it('тот же этап в тот же день — вопрос с nextPass 2, подтверждение пишет проход', async () => {
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'sborka', at: DAY1 }]);
    const dup = await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY1_LATER },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(dup.ok).toBe(false);
    if (!dup.ok && dup.duplicate) {
      expect(dup.duplicate.nextPass).toBe(2);
      expect(dup.error).toContain('Сборка');
    } else {
      throw new Error('ожидался гейт дублей');
    }
    const confirmed = await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY1_LATER, repeatPass: 2 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(confirmed).toMatchObject({ ok: true, pass: 2 });
  });
  it('галочка «Возврат»: флаг и причина без гейта, снятие чистит флаг', async () => {
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'sborka', at: DAY1 }]);

    const marked = await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY1_LATER, repeat: true, repeatReason: 'ОТК вернул' },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(marked).toMatchObject({ ok: true, pass: 2 });
    const markedMeta = parseRepairHistoryMeta(String((await getOperation(db, 's2'))?.metaJson ?? 'null'));
    expect(markedMeta?.repeat).toMatchObject({ pass: 2, reason: 'ОТК вернул' });

    const cleared = await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY1_LATER, repeat: false },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(cleared).toMatchObject({ ok: true, pass: 1 });
    const clearedMeta = parseRepairHistoryMeta(String((await getOperation(db, 's2'))?.metaJson ?? 'null'));
    expect(clearedMeta?.repeat).toBeUndefined();
  });

  it('снятие раннего возврата перенумеровывает следующие проходы', async () => {
    const { db } = makeDb();
    await seed(db, [{ id: 's1', code: 'sborka', at: DAY1 }]);
    await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY1_LATER, repeat: true },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    const third = await saveRepairStageRow(
      db,
      { id: 's3', engineId: 'eng-1', code: 'sborka', atMs: DAY1_LATER + 60 * 60 * 1000, repeat: true },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(third).toMatchObject({ ok: true, pass: 3 });
    expect((await listRepairStageRows(db, 'eng-1')).find((r) => r.id === 's3')?.pass).toBe(3);

    await saveRepairStageRow(
      db,
      { id: 's2', engineId: 'eng-1', code: 'sborka', atMs: DAY1_LATER, repeat: false },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );

    const rows = await listRepairStageRows(db, 'eng-1');
    expect(rows.find((r) => r.id === 's2')?.pass).toBe(1);
    expect(rows.find((r) => r.id === 's3')?.pass).toBe(2);
  });
});

describe('читатель', () => {
  it('цех отметки ложится в meta id и снимком имени', async () => {
    const { sqlite, db } = makeDb();
    const res = await saveRepairStageRow(
      db,
      { id: 's1', engineId: 'eng-1', code: 'sborka', atMs: DAY1, workshopId: 'w-1', workshopName: 'Цех 1' },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res.ok).toBe(true);
    const raw = (sqlite.prepare('SELECT meta_json AS m FROM operations WHERE id = ?').get('s1') as { m: string }).m;
    const meta = parseRepairHistoryMeta(raw);
    expect(meta?.workshopId).toBe('w-1');
    expect(meta?.workshopName).toBe('Цех 1');
  });

  it('возвращает строки двигателя с проходом и примечанием', async () => {
    const { db } = makeDb();
    await seed(db, [
      { id: 's1', code: 'arrival', at: DAY1 },
      { id: 's2', code: 'sborka', at: DAY2 },
    ]);
    const rows = await listRepairStageRows(db, 'eng-1');
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.code === 'sborka')).toMatchObject({ name: 'Сборка', pass: 1 });
    expect(await listRepairStageRows(db, 'eng-2')).toEqual([]);
  });
});

// Снятие метки «утиль»: этап «Укладка вала» и выше. Порог берётся от кода `ukladka`
// в том же справочнике, а не жёстким числом 40 — иначе перенумерация линейки
// в «Карте этапов» (drag&drop переписывает приоритеты 10, 20, 30…) разъезжала бы
// с этапом. Фаза (45) порог проходит ⇒ метка снимается и на ней.
describe('снятие метки «утиль»', () => {
  function seedScrapFlag(sqlite: Database.Database, engineId: string): void {
    sqlite.exec(`INSERT INTO attribute_defs (id, entity_type_id, code) VALUES ('d1', 'engine', 'is_scrap');`);
    sqlite
      .prepare(
        `INSERT INTO attribute_values (id, entity_id, attribute_def_id, value_json, created_at, updated_at)
          VALUES (?, ?, 'd1', 'true', 1, 1)`,
      )
      .run('v1', engineId);
  }

  function scrapFlagValue(sqlite: Database.Database, engineId: string): unknown {
    const row = sqlite
      .prepare(
        `SELECT av.value_json AS v FROM attribute_values av JOIN attribute_defs ad ON ad.id = av.attribute_def_id
          WHERE av.entity_id = ? AND ad.code = 'is_scrap'`,
      )
      .get(engineId) as { v: unknown } | undefined;
    return row?.v;
  }

  it('этап ниже укладки метку не снимает', async () => {
    const { sqlite, db } = makeDb();
    seedScrapFlag(sqlite, 'eng-1');
    await saveRepairStageRow(
      db,
      { id: 's1', engineId: 'eng-1', code: 'parts_repair', atMs: DAY1 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(scrapFlagValue(sqlite, 'eng-1')).toBe('true');
  });

  it('укладка метку снимает', async () => {
    const { sqlite, db } = makeDb();
    seedScrapFlag(sqlite, 'eng-1');
    await saveRepairStageRow(
      db,
      { id: 's1', engineId: 'eng-1', code: 'ukladka', atMs: DAY1 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(scrapFlagValue(sqlite, 'eng-1')).toBe('"0"');
  });

  it('фаза снимает метку — она выше укладки по линейке', async () => {
    const { sqlite, db } = makeDb();
    seedScrapFlag(sqlite, 'eng-1');
    await saveRepairStageRow(
      db,
      { id: 's1', engineId: 'eng-1', code: 'faza', atMs: DAY1 },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(scrapFlagValue(sqlite, 'eng-1')).toBe('"0"');
  });
});

// Шаг 8 плана unified-repair-stages: авто-простановка этапов (наследник
// авто-переходов статусов). Идемпотентна, гейты записи — те же, что у ручного
// ввода (субординация дат, пометка возврата).
describe('ensureRepairStageRow', () => {
  function liveCount(sqlite: Database.Database): number {
    return (sqlite.prepare(`SELECT count(*) AS n FROM operations WHERE deleted_at IS NULL`).get() as { n: number }).n;
  }

  it('отмечает отсутствующий этап датой вызова', async () => {
    const { db } = makeDb();
    const r = await ensureRepairStageRow(db, 'eng-1', 'sborka', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    expect(r).toMatchObject({ ok: true, marked: true, pass: 1 });
    expect(typeof (r as { rowId: string }).rowId).toBe('string');
    const rows = await listRepairStageRows(db, 'eng-1');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ code: 'sborka', at: DAY1, pass: 1 });
  });

  it('повтор по тому же коду — уже отмечено, дубля нет', async () => {
    const { sqlite, db } = makeDb();
    const first = await ensureRepairStageRow(db, 'eng-1', 'sborka', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    const second = await ensureRepairStageRow(db, 'eng-1', 'sborka', DAY2, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    expect(second).toMatchObject({ ok: true, marked: false, rowId: (first as { rowId: string }).rowId });
    expect(liveCount(sqlite)).toBe(1);
  });

  it('неизвестный код и пустой двигатель — честный отказ', async () => {
    const { sqlite, db } = makeDb();
    expect(await ensureRepairStageRow(db, 'eng-1', 'nope', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES)).toMatchObject({ ok: false });
    expect(await ensureRepairStageRow(db, '', 'sborka', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES)).toMatchObject({ ok: false });
    expect(liveCount(sqlite)).toBe(0);
  });

  it('наследует субординацию дат ручного ввода', async () => {
    const { sqlite, db } = makeDb();
    await ensureRepairStageRow(db, 'eng-1', 'sborka', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    // Днём раньше по Москве: внутри одних суток время не различаем.
    const r = await ensureRepairStageRow(db, 'eng-1', 'otk', DAY1 - 86_400_000, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    expect(r.ok).toBe(false);
    expect(liveCount(sqlite)).toBe(1);
  });

  it('возврат помечается новым проходом сам', async () => {
    const { db } = makeDb();
    await ensureRepairStageRow(db, 'eng-1', 'sborka', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    const r = await ensureRepairStageRow(db, 'eng-1', 'arrival', DAY2, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    expect(r).toMatchObject({ ok: true, marked: true, pass: 2 });
  });

  it('новые этапы линейки известны реестру (входной контроль и ремонт деталей, 14.10.2026)', async () => {
    const { db } = makeDb();
    const incoming = await ensureRepairStageRow(db, 'eng-1', 'incoming_otk', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    expect(incoming).toMatchObject({ ok: true, marked: true, pass: 1 });
    const parts = await ensureRepairStageRow(db, 'eng-1', 'parts_repair', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    expect(parts).toMatchObject({ ok: true, marked: true, pass: 1 });
  });

  it('фаза известна реестру (слово владельца 24.11.2026) — между укладкой и сборкой', async () => {
    const { db } = makeDb();
    const faza = await ensureRepairStageRow(db, 'eng-1', 'faza', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    expect(faza).toMatchObject({ ok: true, marked: true, pass: 1 });
    const rows = await listRepairStageRows(db, 'eng-1');
    expect(rows[0]).toMatchObject({ code: 'faza', name: 'Фаза', pass: 1 });
  });

  it('фаза отмечается по обычной схеме: дата + цех (снимком имени)', async () => {
    // Схема «Фазы» — обычная, стандартная: этап, дата выполнения и цех,
    // произведёвший фазу. Цех оператор выбирает руками, как у всех этапов.
    const { db } = makeDb();
    const res = await saveRepairStageRow(
      db,
      { id: 's1', engineId: 'eng-1', code: 'faza', atMs: DAY1, workshopId: 'w-1', workshopName: 'Цех 1' },
      'tester',
      DEFAULT_REPAIR_STAGE_TEMPLATES,
    );
    expect(res).toMatchObject({ ok: true });
    const rows = await listRepairStageRows(db, 'eng-1');
    expect(rows[0]).toMatchObject({ code: 'faza', name: 'Фаза', at: DAY1, pass: 1 });
    const raw = (await getOperation(db, 's1'))?.metaJson ?? 'null';
    const meta = parseRepairHistoryMeta(raw);
    expect(meta?.stage).toMatchObject({ code: 'faza', name: 'Фаза' });
    expect(meta?.workshopId).toBe('w-1');
    expect(meta?.workshopName).toBe('Цех 1');
  });

  it('фаза встаёт между укладкой и сборкой по субординации дат', async () => {
    const { db } = makeDb();
    // Укладка позже фазы — субординация нарушена, фаза не проходит.
    await ensureRepairStageRow(db, 'eng-1', 'ukladka', DAY2, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    const early = await ensureRepairStageRow(db, 'eng-1', 'faza', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    expect(early).toMatchObject({ ok: false });
    // Сборка раньше фазы — тоже отказ.
    const sborka = await ensureRepairStageRow(db, 'eng-1', 'sborka', DAY1, 'ivanov', DEFAULT_REPAIR_STAGE_TEMPLATES);
    expect(sborka).toMatchObject({ ok: false });
  });
});

// Шаг 8/2: место и утиль пачкой для читателей поверх EAV-снапшотов (отчёты).
describe('loadEngineStageMarks', () => {
  function stageRow(sqlite: Database.Database, id: string, engineId: string, code: string, at: number | null, pass = 1) {
    const meta = buildRepairHistoryMeta({
      action: code,
      ...(at !== null ? { at } : {}),
      entryType: 'stage',
      stage: { code, name: code },
      ...(pass >= 2 ? { repeat: { pass } } : {}),
    });
    sqlite
      .prepare(
        `INSERT INTO operations (id,engine_entity_id,operation_type,status,meta_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
      )
      .run(id, engineId, 'repair_history_entry', 'done', JSON.stringify(meta), 1, 1);
  }

  it('последнее датированное место, при равной дате — старший проход; утиль виден и без даты', async () => {
    const { sqlite, db } = makeDb();
    stageRow(sqlite, 's1', 'eng-1', 'sborka', DAY1);
    stageRow(sqlite, 's2', 'eng-1', 'arrival', DAY2, 2);
    stageRow(sqlite, 's3', 'eng-1', 'arrival', DAY2, 3);
    stageRow(sqlite, 's4', 'eng-1', 'scrap_branch', null);
    stageRow(sqlite, 's5', 'eng-2', 'otk', DAY1);
    const marks = await loadEngineStageMarks(db, ['eng-1', 'eng-2', 'eng-3']);
    expect(marks.get('eng-1')).toEqual({ lastStageCode: 'arrival', lastStageAt: DAY2, hasScrapBranch: true });
    expect(marks.get('eng-2')).toEqual({ lastStageCode: 'otk', lastStageAt: DAY1, hasScrapBranch: false });
    expect(marks.has('eng-3')).toBe(false);
  });

  it('не stage-строки и пустой список — мимо', async () => {
    const { sqlite, db } = makeDb();
    sqlite
      .prepare(
        `INSERT INTO operations (id,engine_entity_id,operation_type,status,meta_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
      )
      .run('m1', 'eng-1', 'repair_history_entry', 'done', JSON.stringify({ kind: 'repair_history', action: 'Своё' }), 1, 1);
    expect((await loadEngineStageMarks(db, ['eng-1'])).has('eng-1')).toBe(false);
    expect((await loadEngineStageMarks(db, [])).size).toBe(0);
  });
});

describe('метки этапов учитывают выведенные из акта (унификация актов, 10.10.2026)', () => {
  const dateAnswer = (ms: number) => ({ kind: 'date', value: ms });
  function seedAct(sqlite: any, id: string, answers: Record<string, unknown>, updatedAt: number) {
    sqlite
      .prepare(
        `INSERT INTO operations (id,engine_entity_id,operation_type,status,performed_at,performed_by,meta_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        'eng-1',
        'engine_inventory',
        'done',
        updatedAt,
        'ivanov',
        JSON.stringify({ kind: 'repair_checklist', answers }),
        updatedAt,
        updatedAt,
      );
  }

  it('приёмка из акта становится последним этапом без записи', async () => {
    const { sqlite, db } = makeDb();
    seedAct(sqlite, 'act-1', { completeness_inspection_date: dateAnswer(DAY1) }, DAY1);
    const marks = await loadEngineStageMarks(db, ['eng-1']);
    expect(marks.get('eng-1')).toMatchObject({ lastStageCode: 'arrival', lastStageAt: DAY1 });
  });

  it('более поздний хранимый этап побеждает выведенный', async () => {
    const { sqlite, db } = makeDb();
    seedAct(sqlite, 'act-1', { completeness_inspection_date: dateAnswer(DAY1) }, DAY1);
    await seed(db, [{ id: 's1', code: 'obkatka', at: DAY2 }]);
    const marks = await loadEngineStageMarks(db, ['eng-1']);
    expect(marks.get('eng-1')).toMatchObject({ lastStageCode: 'obkatka', lastStageAt: DAY2 });
  });
});

describe('transferRepairStages — перенос этапов при перебивке номера (программа, п.4)', () => {
  const T0 = Date.UTC(2026, 8, 20, 9, 0, 0);
  const T1 = Date.UTC(2026, 8, 21, 9, 0, 0);
  const T2 = Date.UTC(2026, 8, 22, 9, 0, 0);

  async function seedSource(db: never) {
    for (const [id, code, at] of [
      ['a-arr', 'arrival', T0],
      ['a-ukl', 'ukladka', T1],
      ['a-sbo', 'sborka', T2],
      ['a-scr', 'scrap_branch', T2],
    ] as Array<[string, string, number]>) {
      const r = await saveRepairStageRow(
        db,
        { id, engineId: 'eng-src', code, atMs: at },
        'ivanov',
        DEFAULT_REPAIR_STAGE_TEMPLATES,
      );
      expect(r.ok).toBe(true);
    }
  }

  function seedEngines(sqlite: any) {
    sqlite.prepare(`INSERT INTO entities (id,type_id) VALUES ('eng-src','et'),('eng-dst','et')`).run();
  }

  function codes(rows: Array<{ code: string }>) {
    return rows.map((r) => r.code).sort();
  }

  it('срез от укладки двигается, раннее и ветка остаются, маркеры в обеих историях', async () => {
    const { sqlite, db } = makeDb();
    seedEngines(sqlite);
    await seedSource(db);
    const r = await transferRepairStages(
      db,
      { sourceEngineId: 'eng-src', targetEngineId: 'eng-dst', sourceLabel: 'ДВ-1', targetLabel: 'ДВ-2' },
      'petrov',
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.moved.map((m) => m.code).sort()).toEqual(['sborka', 'ukladka']);
    expect(codes(await listRepairStageRows(db, 'eng-src'))).toEqual(['arrival', 'scrap_branch']);
    const dst = await listRepairStageRows(db, 'eng-dst');
    expect(codes(dst)).toEqual(['sborka', 'ukladka']);
    expect(dst.find((x) => x.code === 'sborka')?.at).toBe(T2);
    expect(dst.find((x) => x.code === 'ukladka')?.note).toContain('перенесено с ДВ-1');
    expect(dst.find((x) => x.code === 'ukladka')?.by).toBe('ivanov');
    const markers = sqlite
      .prepare(`SELECT engine_entity_id AS e, meta_json AS m FROM operations WHERE meta_json LIKE '%"entryType":"transfer"%' AND deleted_at IS NULL`)
      .all() as Array<{ e: string; m: string }>;
    expect(markers.map((x) => x.e).sort()).toEqual(['eng-dst', 'eng-src']);
    expect(markers.some((x) => String(x.m).includes('ДВ-2'))).toBe(true);
    expect(markers.some((x) => String(x.m).includes('ДВ-1'))).toBe(true);
  });

  it('без среза, себе и в никуда — честные отказы', async () => {
    const { sqlite, db } = makeDb();
    seedEngines(sqlite);
    const noSlice = await transferRepairStages(
      db,
      { sourceEngineId: 'eng-src', targetEngineId: 'eng-dst', sourceLabel: 'ДВ-1', targetLabel: 'ДВ-2' },
      'petrov',
    );
    expect(noSlice.ok).toBe(false);
    const self = await transferRepairStages(
      db,
      { sourceEngineId: 'eng-src', targetEngineId: 'eng-src', sourceLabel: 'ДВ-1', targetLabel: 'ДВ-1' },
      'petrov',
    );
    expect(self.ok).toBe(false);
    const nowhere = await transferRepairStages(
      db,
      { sourceEngineId: 'eng-src', targetEngineId: 'eng-nope', sourceLabel: 'ДВ-1', targetLabel: '?' },
      'petrov',
    );
    expect(nowhere.ok).toBe(false);
  });
});
