import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { erpProductionPrograms } from '../database/schema.js';

/**
 * Фото и документы производственной программы (заказ владельца 04.12.2026).
 *
 * Три класса дефектов, каждый из которых ломается ТИХО:
 *  1. миграция не в журнале drizzle — колонки на сервере нет, а программа
 *     работает (до первого обращения к колонке);
 *  2. колонка есть, а её нет в карте полей синка — зеркало её не везёт, и на
 *     чужом компьютере вкладка «Фото и документы» пустая (класс M265);
 *  3. у строгих таблиц (программа — не EAV-карточка) нет ветки в расчёте
 *     доступа к файлу — чужой оператор получает 403 на файл программы.
 */
const drizzleDir = fileURLToPath(new URL('../../drizzle/', import.meta.url));

describe('миграция файлов производственной программы (0145)', () => {
  const file = '0145_production_program_attachments.sql';
  const sql = readFileSync(join(drizzleDir, file), 'utf8').replace(/\r\n/g, '\n');

  it('файл миграции существует и добавляет колонку перечня файлов', () => {
    expect(readdirSync(drizzleDir)).toContain(file);
    expect(sql).toContain('ALTER TABLE erp_production_programs');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS attachments text');
  });

  it('миграция аддитивная: данных она не трогает (гейт #025 не срабатывает)', () => {
    expect(sql).not.toMatch(/UPDATE\s+erp_production_programs/i);
    expect(sql).not.toMatch(/DELETE\s+FROM/i);
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
  });

  it('числится в журнале drizzle (без записи миграция не применится)', () => {
    const journal = JSON.parse(readFileSync(join(drizzleDir, 'meta', '_journal.json'), 'utf8')) as {
      entries: Array<{ idx: number; tag: string; when: number }>;
    };
    const entry = journal.entries.find((e) => e.tag === '0145_production_program_attachments');
    expect(entry).toBeTruthy();
    // `when` строго больше предыдущей миграции: drizzle выбирает миграции по
    // времени, а не по имени файла (грабля M258).
    const previous = journal.entries.filter((e) => e.idx < (entry?.idx ?? 0)).at(-1);
    expect(entry?.when ?? 0).toBeGreaterThan(previous?.when ?? 0);
  });

  it('колонка есть в drizzle-схеме сервера и она nullable', () => {
    const config = getTableConfig(erpProductionPrograms);
    const column = config.columns.find((c) => c.name === 'attachments');
    expect(column).toBeTruthy();
    expect(column?.notNull).toBe(false);
  });
});

describe('доступ к файлу производственной программы', () => {
  const source = readFileSync(
    fileURLToPath(new URL('../services/fileAccessService.ts', import.meta.url)),
    'utf8',
  ).replace(/\r\n/g, '\n');

  it('у программы есть своя ветка доступа — файл читает тот, кто видит план', () => {
    // Программа — СТРОГАЯ таблица, а не EAV-карточка: без своей ветки файл
    // программы читался бы только тем, кто его загрузил.
    expect(source).toContain('erpProductionPrograms');
    expect(source).toContain('jsonContainsId(row.attachments, id)');
    expect(source).toMatch(/ProductionProgramView[\s\S]{0,400}erpProductionPrograms/);
  });

  it('право на чтение — право видеть сам план, а не право загружать файлы', () => {
    const branch = source.slice(source.indexOf('ProductionProgramView'));
    expect(branch).toContain('ProductionProgramView');
    expect(branch.slice(0, 600)).not.toContain('FilesUpload');
  });
});
