// Сторож журнала миграций (промт КАРМАНА #1095).
//
// Штатный мигратор drizzle выбирает миграции по ОТМЕТКЕ ВРЕМЕНИ: применяет
// только те, у которых `when` новее `created_at` последней применённой на
// сервере. Отсюда класс аварий, который уже случался трижды:
//
//  - `0122` (05.11.2026) — файл миграции стёрся с бокса сборкой;
//  - `0134` (PR #1837) — файл миграции добавили ВНЕ журнала, `db:migrate` его
//    не видел;
//  - `0143` (03.12.2026, промт #1087) — файл лежал в ветке соседней нитки с
//    отметкой времени СТАРШЕ уже применённой `0144` ⇒ мигратор пропустил его
//    навсегда, `db:migrate` отработал с кодом 0, а на сервере не было колонок,
//    которые читает новый бэкенд.
//
// Сторож ловит форму, которую можно поймать в репозитории: миграция, добавленная
// с отметкой времени старше последней применённой, в журнале окажется НЕ
// последней ⇒ её применение на сервере невозможно. Правило: последняя запись
// журнала обязана быть самой новой по времени.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const drizzleDir = fileURLToPath(new URL('../../drizzle/', import.meta.url));

type JournalEntry = { idx: number; when: number; tag: string };

const journal = JSON.parse(readFileSync(join(drizzleDir, 'meta', '_journal.json'), 'utf8')) as {
  entries: JournalEntry[];
};
const files = readdirSync(drizzleDir)
  .filter((f) => f.endsWith('.sql'))
  .map((f) => f.replace(/\.sql$/, ''));

describe('журнал миграций drizzle', () => {
  it('каждый файл миграции числится в журнале (иначе db:migrate его не видит)', () => {
    const tags = new Set(journal.entries.map((e) => e.tag));
    const orphans = files.filter((f) => !tags.has(f));
    expect(orphans).toEqual([]);
  });

  it('каждая запись журнала имеет файл миграции', () => {
    const missing = journal.entries.filter((e) => !files.includes(e.tag)).map((e) => e.tag);
    expect(missing).toEqual([]);
  });

  it('теги не повторяются', () => {
    const tags = journal.entries.map((e) => e.tag);
    expect(new Set(tags).size).toBe(tags.length);
  });

  it('отметки времени растут по порядку записей', () => {
    const whens = journal.entries.map((e) => e.when);
    for (let i = 1; i < whens.length; i += 1) {
      expect(whens[i]).toBeGreaterThan(whens[i - 1] as number);
    }
  });

  it('последняя запись журнала — самая новая по времени (иначе её пропустит мигратор)', () => {
    // Ключевая проверка класса «0143»: миграция, добавленная с отметкой
    // старше последней, в журнале окажется не последней ⇒ на сервере её
    // применение невозможно (мигратор берёт только `when` новее последней
    // применённой).
    const whens = journal.entries.map((e) => e.when);
    const maxWhen = Math.max(...whens);
    const last = journal.entries[journal.entries.length - 1] as JournalEntry;
    expect(last.when).toBe(maxWhen);
  });

  it('idx записей идут подряд с нуля', () => {
    expect(journal.entries.map((e) => e.idx)).toEqual(journal.entries.map((_, i) => i));
  });
});
