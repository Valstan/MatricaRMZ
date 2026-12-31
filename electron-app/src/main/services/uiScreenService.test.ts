import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { describe, expect, it } from 'vitest';

import { deleteUiScreen, getUiScreen, listUiScreens, saveUiScreen } from './uiScreenService.js';

function makeDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec(`
    CREATE TABLE ui_screens (
      id text PRIMARY KEY NOT NULL, name text NOT NULL, section_id text NOT NULL,
      spec_json text NOT NULL DEFAULT '{}', created_by text NOT NULL DEFAULT '',
      created_at integer NOT NULL, updated_at integer NOT NULL, last_server_seq integer,
      deleted_at integer, sync_status text NOT NULL DEFAULT 'synced'
    );
  `);
  return { sqlite, db: drizzle(sqlite) };
}

describe('uiScreenService (strict ui_screens, B5d)', () => {
  it('создаёт строку pending и читает её из реплики', async () => {
    const { sqlite, db } = makeDb();
    const saved = await saveUiScreen(db, {
      name: 'Мониторинг',
      sectionId: 'production',
      specJson: '{"blocks":[]}',
      createdBy: 'operator',
    });
    expect(saved.ok).toBe(true);
    const list = await listUiScreens(db);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'Мониторинг', sectionId: 'production', createdBy: 'operator' });
    const raw = sqlite.prepare('SELECT sync_status AS s, created_by AS c FROM ui_screens WHERE id = ?').get((saved as any).id) as any;
    expect(raw).toEqual({ s: 'pending', c: 'operator' });
  });

  it('правит существующую строку, сохраняя created_by и created_at', async () => {
    const { sqlite, db } = makeDb();
    const saved = await saveUiScreen(db, { name: 'Старый', sectionId: 'production', specJson: '{}', createdBy: 'author' });
    const id = (saved as any).id;
    sqlite.prepare("UPDATE ui_screens SET sync_status='synced' WHERE id = ?").run(id);
    const before = sqlite.prepare('SELECT created_at AS c, created_by AS b FROM ui_screens WHERE id = ?').get(id) as any;
    await new Promise((r) => setTimeout(r, 2));
    const updated = await saveUiScreen(db, { id, name: 'Новый', sectionId: 'supply', specJson: '{"v":2}', createdBy: 'someone-else' });
    expect(updated.ok).toBe(true);
    const raw = sqlite.prepare('SELECT name, section_id AS s, spec_json AS j, created_by AS b, created_at AS c, sync_status AS st FROM ui_screens WHERE id = ?').get(id) as any;
    expect(raw.name).toBe('Новый');
    expect(raw.s).toBe('supply');
    expect(raw.j).toBe('{"v":2}');
    expect(raw.b).toBe('author');
    expect(raw.c).toBe(before.c);
    expect(raw.st).toBe('pending');
  });

  it('удаление мягкое: строка скрыта из list/get и уезжает pending', async () => {
    const { sqlite, db } = makeDb();
    const saved = await saveUiScreen(db, { name: 'Экран', sectionId: 'production', specJson: '{}', createdBy: 'a' });
    const id = (saved as any).id;
    await deleteUiScreen(db, id);
    expect(await listUiScreens(db)).toEqual([]);
    expect(await getUiScreen(db, id)).toBeNull();
    const raw = sqlite.prepare('SELECT deleted_at AS d, sync_status AS s FROM ui_screens WHERE id = ?').get(id) as any;
    expect(raw.d).toBeGreaterThan(0);
    expect(raw.s).toBe('pending');
  });

  it('update несуществующего экрана возвращает ошибку', async () => {
    const { db } = makeDb();
    const r = await saveUiScreen(db, { id: '00000000-0000-4000-8000-000000000001', name: 'X', sectionId: 'production', specJson: '{}', createdBy: 'a' });
    expect(r).toEqual({ ok: false, error: 'Экран не найден' });
  });
});
