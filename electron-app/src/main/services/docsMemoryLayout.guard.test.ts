import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Сторож раскладки памяти (brain D-097, ADR-0013, план docs/plans/_archive/memory-index-plus-chunks-2026-09.md):
 * реестр грабель и реестр открытых задач живут индексом + файлом на запись. Потолок индекса держит форма,
 * а не память агента: упёрлись — сокращаем формулировки, а не поднимаем потолок.
 */

const DOCS = resolve(__dirname, '../../../..', 'docs');
const INDEX_PATH = resolve(DOCS, 'GOTCHAS.md');
const CHUNKS_DIR = resolve(DOCS, 'gotchas');
/**
 * Потолки служебных файлов памяти подняты 02.12.2026 по мандату brain от 30.11 (D-265):
 * решение владельца — «у нас в принципе пока безлимит по токенам» ⇒ ×2 к прежним 50 КБ.
 * Потолок по-прежнему держит форму, а не память агента: упёрлись — сокращай формулировки.
 */
const GOTCHAS_INDEX_LIMIT_BYTES = 100 * 1024;
const PENDING_INDEX_LIMIT_BYTES = 100 * 1024;
/**
 * Потолок тела записи (файла пункта) — оставлен прежним (50 КБ): мандат называл индексы.
 * Тело читают по найденной ссылке, в контекст оно целиком не попадает.
 */
const PENDING_CHUNK_LIMIT_BYTES = 50 * 1024;

/**
 * Размер индекса меряем по содержимому, а не по байтам на диске: переводы строк —
 * артефакт платформы (Windows CRLF, Linux LF), и из-за них один и тот же индекс
 * проходил гейт в CI и падал на машине разработчика. Считаем то, что уедет в git.
 */
/**
 * Чтение с кэшем: каждый файл читается с диска ровно один раз за прогон.
 *
 * Раскладка памяти — это сотни файлов записей (грабли, пункты, части профилей),
 * и раньше один и тот же файл читался по два-три раза разными проверками. Повторное
 * чтение съедало общий ресурс машины (диск и антивирус) — на монорепо-прогоне
 * (промт КАРМАНА #278) это выносило сторож за его бюджет времени.
 */
const fileCache = new Map<string, string>();
function readCached(path: string): string {
  const hit = fileCache.get(path);
  if (hit !== undefined) return hit;
  const text = readFileSync(path, 'utf-8');
  fileCache.set(path, text);
  return text;
}

function contentBytes(path: string): number {
  return Buffer.from(readCached(path).replace(/\r\n/g, '\n'), 'utf8').length;
}

const PENDING_INDEX_PATH = resolve(DOCS, 'PENDING_FOLLOWUPS.md');
const PENDING_CHUNKS_DIR = resolve(DOCS, 'pending');
const CALENDAR_HEADING = 'Календарь ротаций и дедлайнов';

const COMPLETED_PATH = resolve(DOCS, 'COMPLETED.md');
const COMPLETED_ARCHIVE_PATH = resolve(DOCS, '_archive', 'COMPLETED-2026H1.md');
// Потолок снижен 08.11.2026 после переработки формы: раньше индекс упирался в 300 КБ
// (307 186 байт при потолке 307 200) — строки выросли в абзацы (медиана 1 259 байт).
// Теперь форма короткая (итог до 240 знаков) + ротация по возрасту в архив 3.x.
// 02.12.2026 потолок поднят обратно до 300 КБ по мандату brain от 30.11 (D-265) — ×2 к 150 КБ.
const COMPLETED_LIMIT_BYTES = 300 * 1024;
// Форма строки: тезис + релиз/PR + короткий итог. Сторож ловит возврат абзацев.
const COMPLETED_ROW_MAX_BYTES = 900;
const GENERATION_3X_FROM = '2026-08-15';

/**
 * Handoff — стикер о нитке, а не журнал (мандат brain от 30.11, D-265).
 *
 * Потолка у handoff не было: файл рос как хотел (297 КБ к 02.12.2026) и читался
 * на старте каждой сессии. Теперь два числа: жёсткий потолок 64 КБ — сетка от
 * «файл стал журналом», а не бюджет; рабочий размер стикера ≤16 КБ. Всё, что не
 * влезает, живёт в своём доме (PENDING_FOLLOWUPS, GOTCHAS, письмо, git log),
 * а в handoff остаётся ссылка.
 */
const HANDOFF_PATH = resolve(DOCS, 'SESSION_HANDOFF.md');
const HANDOFF_LIMIT_BYTES = 64 * 1024;
const HANDOFF_STICKER_LIMIT_BYTES = 16 * 1024;

const index = readFileSync(INDEX_PATH, 'utf8');
const rows = index
  .split(/\r?\n/)
  .map((line) => line.match(/^\| \[(M\d+)\]\(gotchas\/(M\d+)\.md\) \| .+ \|$/))
  .filter((m): m is RegExpMatchArray => m !== null);
const chunkFiles = existsSync(CHUNKS_DIR)
  ? readdirSync(CHUNKS_DIR).filter((f) => /^M\d+\.md$/.test(f))
  : [];

/**
 * Содержимое файлов записей читается ОДИН раз, на этапе импорта файла.
 *
 * Файлов записей — сотни, и раньше каждая проверка читала их сама по себе, внутри
 * своего бюджета времени. На монорепо-прогоне (промт КАРМАНА #278) это выносило
 * сторож за таймаут на ровном месте: общий ресурс машины делили четыре набора
 * тестов разом. Проверки (что именно не так с заголовком) не изменились.
 */
const chunkContents = new Map(chunkFiles.map((f) => [f, readCached(resolve(CHUNKS_DIR, f))]));

describe('раскладка docs: индекс грабель + файл на запись', () => {
  it('индекс не толще потолка', () => {
    expect(contentBytes(INDEX_PATH)).toBeLessThanOrEqual(GOTCHAS_INDEX_LIMIT_BYTES);
  });

  it('в каждой строке индекса номер совпадает со ссылкой', () => {
    const broken = rows.filter((m) => m[1] !== m[2]);
    expect(broken.map((m) => m[0])).toEqual([]);
  });

  it('за каждой строкой индекса стоит файл записи', () => {
    const missing = rows.filter((m) => !existsSync(resolve(CHUNKS_DIR, `${m[2]}.md`)));
    expect(missing.map((m) => m[1])).toEqual([]);
  });

  it('каждый файл записи попал в индекс', () => {
    const ids = new Set(rows.map((m) => m[2]));
    const orphans = chunkFiles.filter((f) => !ids.has(f.replace(/\.md$/, '')));
    expect(orphans).toEqual([]);
  });

  it('файл записи начинается со своего номера', () => {
    const wrong = chunkFiles.filter((f) => {
      const id = f.replace(/\.md$/, '');
      return !(chunkContents.get(f) ?? '').startsWith(`# ${id} `);
    });
    expect(wrong).toEqual([]);
  });

  it('номер не занят дважды', () => {
    expect(rows).toHaveLength(new Set(rows.map((m) => m[2])).size);
  });
});

const pendingIndex = readFileSync(PENDING_INDEX_PATH, 'utf8');
const pendingRows = [
  ...pendingIndex.matchAll(/^## \[(.+)\]\(pending\/([a-z0-9-]+)\.md\)$/gm),
  ...pendingIndex.matchAll(/^- \[(.+)\]\(pending\/([a-z0-9-]+)\.md\)$/gm),
].map((m) => ({ title: m[1], slug: m[2] }));
const pendingFiles = existsSync(PENDING_CHUNKS_DIR)
  ? readdirSync(PENDING_CHUNKS_DIR).filter((f) => /^[a-z0-9-]+\.md$/.test(f))
  : [];
/** Содержимое файлов пунктов — тоже один раз, на этапе импорта файла (см. выше). */
const pendingContents = new Map(
  pendingFiles.map((f) => [f, readCached(resolve(PENDING_CHUNKS_DIR, f))]),
);
const pendingH1 = (file: string) => (pendingContents.get(file) ?? '').split(/\r?\n/)[0] ?? '';

describe('раскладка docs: индекс открытых задач + файл на пункт', () => {
  it('индекс не толще потолка', () => {
    expect(contentBytes(PENDING_INDEX_PATH)).toBeLessThanOrEqual(PENDING_INDEX_LIMIT_BYTES);
  });

  it('за каждой ссылкой индекса стоит файл пункта', () => {
    const missing = pendingRows.filter((row) => !existsSync(resolve(PENDING_CHUNKS_DIR, `${row.slug}.md`)));
    expect(missing.map((row) => row.slug)).toEqual([]);
  });

  it('каждый файл пункта попал в индекс', () => {
    const slugs = new Set(pendingRows.map((row) => row.slug));
    expect(pendingFiles.filter((f) => !slugs.has(f.replace(/\.md$/, '')))).toEqual([]);
  });

  it('заголовок файла дословно совпадает с текстом ссылки', () => {
    const wrong = pendingRows
      .filter((row) => existsSync(resolve(PENDING_CHUNKS_DIR, `${row.slug}.md`)))
      .filter((row) => pendingH1(`${row.slug}.md`) !== `# ${row.title}`)
      .map((row) => row.slug);
    expect(wrong).toEqual([]);
  });

  it('файл пункта не толще потолка тела записи', () => {
    const fat = pendingFiles.filter(
      (f) => statSync(resolve(PENDING_CHUNKS_DIR, f)).size > PENDING_CHUNK_LIMIT_BYTES,
    );
    expect(fat).toEqual([]);
  });

  it('пункт не занят дважды', () => {
    expect(pendingRows).toHaveLength(new Set(pendingRows.map((row) => row.slug)).size);
  });

  it('календарь дат живёт только в индексе', () => {
    expect(pendingIndex).toContain(CALENDAR_HEADING);
    const copies = pendingFiles.filter((f) => pendingH1(f).includes(CALENDAR_HEADING));
    expect(copies).toEqual([]);
  });
});

const tableRows = (path: string) =>
  readCached(path)
    .split(/\r?\n/)
    .filter((line) => /^\|/.test(line))
    .filter((line) => !/^\|\s*✅?\s*\|\s*Нитка\s*\|/.test(line) && !/^\|\s*-{3,}/.test(line))
    .map((line) => {
      const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
      return { first: cells[0] ?? '', name: cells[1] ?? '', rel: cells[2] ?? '' };
    });

describe('раскладка docs: done-индекс и архив прошлых поколений', () => {
  it('живой done-индекс не толще потолка', () => {
    expect(contentBytes(COMPLETED_PATH)).toBeLessThanOrEqual(COMPLETED_LIMIT_BYTES);
  });

  it('шапка держит правило «одна строка» и ссылку на архив', () => {
    const head = readCached(COMPLETED_PATH).split(/\r?\n/).slice(0, 20).join('\n');
    expect(head).toContain('одна строка');
    expect(head).toContain('_archive/COMPLETED-2026H1.md');
  });

  it('в живом индексе нет записей старше поколения 3.x', () => {
    const offenders = tableRows(COMPLETED_PATH).filter((row) => {
      const calver = /v2026\.|v1\.\d/.test(row.rel);
      const tooOld = /^\d{4}-\d{2}-\d{2}$/.test(row.first) && row.first < GENERATION_3X_FROM;
      return calver || tooOld;
    });
    expect(offenders.map((row) => `${row.first} ${row.name.slice(0, 40)}`)).toEqual([]);
  });

  it('архив прошлых поколений существует и ссылается обратно на живой индекс', () => {
    expect(existsSync(COMPLETED_ARCHIVE_PATH)).toBe(true);
    expect(readCached(COMPLETED_ARCHIVE_PATH)).toContain('../COMPLETED.md');
  });

  it('в архиве нет записей поколения 3.x', () => {
    const offenders = tableRows(COMPLETED_ARCHIVE_PATH).filter((row) => /\bv3\.\d/.test(row.rel));
    expect(offenders.map((row) => row.name.slice(0, 40))).toEqual([]);
  });

  it('форма строки держится: итог короткий, абзацы не вернулись', () => {
    const long = readCached(COMPLETED_PATH)
      .split(/\r?\n/)
      .filter((line) => /^\| \d{4}-\d{2}-\d{2} \|/.test(line))
      .map((line) => ({ bytes: Buffer.byteLength(line, 'utf8'), line: line.slice(0, 120) }))
      .filter((row) => row.bytes > COMPLETED_ROW_MAX_BYTES);
    expect(long.map((row) => `${row.bytes} ${row.line}`)).toEqual([]);
  });

  it('ротация по возрасту: архив 3.x существует, граница из его шапки соблюдена', () => {
    const archivesDir = resolve(DOCS, '_archive');
    const archives = readdirSync(archivesDir)
      .filter((f) => /^COMPLETED-3x-\d{4}Q\d\.md$/.test(f))
      .sort();
    expect(archives.length).toBeGreaterThan(0);
    for (const name of archives) {
      const text = readCached(resolve(archivesDir, name));
      // Граница записана в шапке архива: «записи строго раньше <дата>».
      const boundary = text.match(/строго \*\*раньше\*\* (\d{4}-\d{2}-\d{2})/)?.[1];
      expect(boundary, `в шапке ${name} нет границы ротации`).toBeTruthy();
      const tooNew = tableRows(resolve(archivesDir, name)).filter(
        (row) => /^\d{4}-\d{2}-\d{2}$/.test(row.first) && row.first >= (boundary as string),
      );
      expect(tooNew.map((row) => `${row.first} ${row.name.slice(0, 40)}`), `в ${name} есть записи не старше границы`).toEqual([]);
    }
    // В живом индексе не должно остаться записей, которые уже ушли в последний архив.
    const latest = archives[archives.length - 1] as string;
    const latestText = readCached(resolve(archivesDir, latest));
    const boundary = latestText.match(/строго \*\*раньше\*\* (\d{4}-\d{2}-\d{2})/)?.[1] as string;
    const stale = tableRows(COMPLETED_PATH).filter(
      (row) => /^\d{4}-\d{2}-\d{2}$/.test(row.first) && row.first < boundary,
    );
    expect(stale.map((row) => `${row.first} ${row.name.slice(0, 40)}`), 'живой индекс держит то, что уже в архиве').toEqual([]);
  });
});

describe('раскладка docs: handoff — стикер о нитке, а не журнал', () => {
  it('handoff не толще жёсткого потолка 64 КБ', () => {
    expect(existsSync(HANDOFF_PATH)).toBe(true);
    expect(contentBytes(HANDOFF_PATH)).toBeLessThanOrEqual(HANDOFF_LIMIT_BYTES);
  });

  it('handoff — стикер: не толще 16 КБ (всё остальное живёт в своём доме)', () => {
    expect(contentBytes(HANDOFF_PATH)).toBeLessThanOrEqual(HANDOFF_STICKER_LIMIT_BYTES);
  });
});

/**
 * Профиль машины — тот же случай, что и реестры: он читается **на старте каждой сессии**,
 * поэтому профиль, выросший за 200 КБ, — это 60 КБ лишнего контекста каждый запуск.
 * Раскладка та же (ADR-0013): индекс + файл на запись, только части лежат по hostname
 * (`docs/machines/parts/<hostname>/`), чтобы машины не сталкивались между собой.
 *
 * Потолки касаются только профилей, у которых есть части: чужие машины правят свой
 * профиль сами, и не наш сторож диктует им потолок.
 */
const MACHINES_DIR = resolve(DOCS, 'machines');
const MACHINE_PARTS_ROOT = resolve(MACHINES_DIR, 'parts');
/** Потолок индекса профиля: он читается на старте каждой сессии. */
const MACHINE_PROFILE_INDEX_LIMIT_BYTES = 16 * 1024;
/** Потолок части: часть читают по надобности, но она тоже должна оставаться читаемой. */
const MACHINE_PROFILE_PART_LIMIT_BYTES = 40 * 1024;

const machineHosts = existsSync(MACHINE_PARTS_ROOT)
  ? readdirSync(MACHINE_PARTS_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  : [];

describe('профили машин: индекс + части по hostname', () => {
  it('часть профиля не толще потолка', () => {
    const tooFat: string[] = [];
    for (const host of machineHosts) {
      const dir = resolve(MACHINE_PARTS_ROOT, host);
      for (const name of readdirSync(dir)) {
        const bytes = contentBytes(resolve(dir, name));
        if (bytes > MACHINE_PROFILE_PART_LIMIT_BYTES) tooFat.push(`${host}/${name}: ${bytes}`);
      }
    }
    expect(tooFat).toEqual([]);
  });

  it('индекс профиля тонкий — его читает каждая сессия на этой машине', () => {
    const tooFat: string[] = [];
    for (const host of machineHosts) {
      const indexPath = resolve(MACHINES_DIR, `${host}.md`);
      if (!existsSync(indexPath)) continue;
      const bytes = contentBytes(indexPath);
      if (bytes > MACHINE_PROFILE_INDEX_LIMIT_BYTES) tooFat.push(`${host}.md: ${bytes}`);
    }
    expect(tooFat).toEqual([]);
  });

  it('индекс профиля ссылается на каждую часть — иначе часть не найдут', () => {
    const broken: string[] = [];
    for (const host of machineHosts) {
      const indexPath = resolve(MACHINES_DIR, `${host}.md`);
      if (!existsSync(indexPath)) continue;
      const indexText = readCached(indexPath);
      for (const name of readdirSync(resolve(MACHINE_PARTS_ROOT, host))) {
        if (!indexText.includes(`parts/${host}/${name}`)) broken.push(`${host}.md → ${name}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it('каждая часть упомянута в индексе — осиротевшая часть не читается', () => {
    const orphans: string[] = [];
    for (const host of machineHosts) {
      const indexPath = resolve(MACHINES_DIR, `${host}.md`);
      if (!existsSync(indexPath)) continue;
      const indexText = readCached(indexPath);
      for (const name of readdirSync(resolve(MACHINE_PARTS_ROOT, host))) {
        if (!indexText.includes(name)) orphans.push(`${host}/${name}`);
      }
    }
    expect(orphans).toEqual([]);
  });
});
