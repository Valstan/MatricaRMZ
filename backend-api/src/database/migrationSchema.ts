/**
 * Сверка схемы: что миграции создают — и что читает код.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * ЗАЧЕМ
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Инцидент 03.12.2026 (промт КАРМАНА #1095): миграция
 * `0143_production_program_nomenclature` на сервере не была применена, а новый
 * бэкенд читает её колонки списком (drizzle строит SELECT по всем колонкам
 * схемы) ⇒ любое чтение строк производственной программы падало с
 * `column "nomenclature_id" does not exist`. `db:migrate` отработал с кодом
 * выхода 0.
 *
 * Отсюда два следствия, и оба закрываются здесь:
 *
 *  1. **После накатки миграции надо убедиться, что её колонки на сервере
 *     есть.** Проверка идёт по `information_schema` — по тем колонкам, которые
 *     миграция обязана была создать. Это ровно «сверка схемы по каждой новой
 *     миграции», а не «мигратор отработал».
 *
 *  2. **В репозитории миграции обязаны покрывать схему.** Если колонка есть в
 *     drizzle-схеме сервера, но ни одна миграция её не создаёт — на сервере её
 *     не будет, и код будет читать её тем же SELECT'ом. Это проверяется гейтом
 *     (`migrationSchema.guard.test.ts`) — до выкатки, а не на проде.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * РАЗБОР DDL
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Разбор намеренно скромный: он знает формы, которыми пишутся миграции в
 * этом проекте (`CREATE TABLE`, `ALTER TABLE … ADD/DROP/RENAME COLUMN`,
 * `RENAME TO`, `DROP TABLE`) и не пытается быть полным SQL-парсером. Всё
 * остальное (индексы, триггеры, `INSERT`, функции) схему не меняет и разбора
 * не требует.
 *
 * Две тонкости, на которых разбор спотыкается, и обе закрыты здесь:
 *
 *  - **Комментарии.** В миграциях есть раздел «откат (вручную)» с DDL внутри
 *    `--`-комментария: `ALTER TABLE … DROP COLUMN IF EXISTS "engine_id";`.
 *    Без снятия комментариев разбор считал бы эти колонки удалёнными.
 *  - **Скобки в комментариях.** В комментариях встречаются непарные скобки
 *    (`-- Логин нормализован (normalizeLogin = trim+lower). …`), из-за чего
 *    разбор тела `CREATE TABLE` разъезжался. Поэтому комментарии снимаются
 *    ДО разбора.
 */

/** Ключевые слова, с которых начинается ограничение, а не колонка. */
const CONSTRAINT_KEYWORDS = new Set([
  'primary',
  'unique',
  'foreign',
  'check',
  'constraint',
  'exclude',
  'like',
  'period',
]);

/** Действие миграции над схемой — в порядке появления в файле. */
export type SchemaAction =
  | { kind: 'create'; table: string; column: string }
  | { kind: 'drop'; table: string; column: string }
  | { kind: 'dropTable'; table: string }
  | { kind: 'renameTable'; table: string; to: string };

/**
 * Снимает комментарии SQL: `--` до конца строки и блочные `slash-star … slash-star`.
 *
 * Строковые литералы (`'…'`) и долларовые блоки (`$$ … $$`) не трогаются:
 * внутри `DO $$ … $$` живёт условный DDL, который колонки всё же создаёт.
 */
export function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  let inString: string | null = null;
  let inDollar = false;
  while (i < sql.length) {
    const ch = sql[i] as string;
    const next = sql[i + 1];
    if (inString) {
      out += ch;
      if (ch === inString) inString = null;
      i += 1;
      continue;
    }
    if (inDollar) {
      out += ch;
      if (ch === '$' && next === '$') {
        out += next;
        i += 2;
        inDollar = false;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      inString = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '$' && next === '$') {
      inDollar = true;
      out += '$$';
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Делит SQL на выражения по `;` верхнего уровня (скобки и строки не рвут). */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  let depth = 0;
  let inString: string | null = null;
  let inDollar = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i] as string;
    const next = sql[i + 1];
    if (inString) {
      current += ch;
      if (ch === inString) inString = null;
      continue;
    }
    if (inDollar) {
      current += ch;
      if (ch === '$' && next === '$') {
        current += next;
        i += 1;
        inDollar = false;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      inString = ch;
      current += ch;
      continue;
    }
    if (ch === '$' && next === '$') {
      inDollar = true;
      current += '$$';
      i += 1;
      continue;
    }
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ';' && depth <= 0) {
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out.map((s) => s.trim()).filter(Boolean);
}

function unquote(name: string): string {
  const trimmed = name.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) return trimmed.slice(1, -1);
  return trimmed;
}

const IDENT = '("?[a-z_][a-z0-9_]*"?)';

/** Колонки из тела `CREATE TABLE` — по разделителям верхнего уровня. */
function columnsOfCreateBody(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  let inString: string | null = null;
  const parts: string[] = [];
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] as string;
    if (inString) {
      current += ch;
      if (ch === inString) inString = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      inString = ch;
      current += ch;
      continue;
    }
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  for (const part of parts) {
    const item = part.trim();
    if (!item) continue;
    const first = (item.split(/[\s(]+/)[0] ?? '').trim();
    const name = unquote(first);
    if (!name || !/^[a-z_][a-z0-9_]*$/i.test(name)) continue;
    const lower = name.toLowerCase();
    if (CONSTRAINT_KEYWORDS.has(lower)) continue;
    // `key ("col")` — ограничение; `key text` — колонка (в проекте есть такая).
    if (lower === 'key' && !/^key\s*\(/i.test(item)) {
      out.push(name);
      continue;
    }
    if (lower === 'key') continue;
    out.push(name);
  }
  return out;
}

/** Разбор одного выражения: какие действия над схемой оно делает. */
export function parseSchemaStatement(statement: string): SchemaAction[] {
  const actions: SchemaAction[] = [];
  const sql = statement.trim();
  if (!sql) return actions;

  const createRe = new RegExp(`^create\\s+(?:temp\\s+|temporary\\s+|unlogged\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?${IDENT}\\s*\\(`, 'i');
  const create = createRe.exec(sql);
  if (create) {
    const table = unquote(create[1] as string);
    const open = sql.indexOf('(', create.index + create[0].length - 1);
    let depth = 0;
    let end = -1;
    for (let i = open; i < sql.length; i += 1) {
      const ch = sql[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end > 0) {
      for (const column of columnsOfCreateBody(sql.slice(open + 1, end))) {
        actions.push({ kind: 'create', table, column });
      }
    }
    return actions;
  }

  const dropTableRe = new RegExp(`^drop\\s+table\\s+(?:if\\s+exists\\s+)?${IDENT}`, 'i');
  const dropTable = dropTableRe.exec(sql);
  if (dropTable) {
    actions.push({ kind: 'dropTable', table: unquote(dropTable[1] as string) });
    return actions;
  }

  const alterRe = new RegExp(`^alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?${IDENT}\\s+(.*)$`, 'is');
  const alter = alterRe.exec(sql);
  if (!alter) return actions;
  const table = unquote(alter[1] as string);
  const action = alter[2] ?? '';

  // В одном ALTER может быть несколько пунктов через запятую:
  // `ADD COLUMN "a" text, ADD COLUMN "b" bigint`.
  const addRe = new RegExp(`add\\s+column\\s+(?:if\\s+not\\s+exists\\s+)?${IDENT}`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = addRe.exec(action)) !== null) {
    actions.push({ kind: 'create', table, column: unquote(m[1] as string) });
  }

  const dropColRe = new RegExp(`drop\\s+column\\s+(?:if\\s+exists\\s+)?${IDENT}`, 'gi');
  while ((m = dropColRe.exec(action)) !== null) {
    actions.push({ kind: 'drop', table, column: unquote(m[1] as string) });
  }

  const renameColRe = new RegExp(`rename\\s+column\\s+${IDENT}\\s+to\\s+${IDENT}`, 'gi');
  while ((m = renameColRe.exec(action)) !== null) {
    actions.push({ kind: 'drop', table, column: unquote(m[1] as string) });
    actions.push({ kind: 'create', table, column: unquote(m[2] as string) });
  }

  const renameTableRe = new RegExp(`rename\\s+to\\s+${IDENT}`, 'i');
  const renameTable = renameTableRe.exec(action);
  if (renameTable) {
    // Переименование таблицы меняет имя у всех её колонок — действие
    // «переименовать таблицу» отдаём отдельным видом, чтобы вызывающий код
    // перенёс набор колонок целиком.
    actions.push({ kind: 'renameTable', table, to: unquote(renameTable[1] as string) });
  }

  return actions;
}

/** Разбирает файл миграции: какие действия над схемой он делает и в каком порядке. */
export function parseMigrationSchema(sql: string): SchemaAction[] {
  const clean = stripSqlComments(sql);
  const actions: SchemaAction[] = [];
  for (const statement of splitStatements(clean)) {
    actions.push(...parseSchemaStatement(statement));
  }
  return actions;
}

/**
 * Итог по корпусу миграций: какие колонки каждой таблицы появятся в базе.
 *
 * Порядок миграций важен: `ADD COLUMN` после `DROP COLUMN` той же колонки
 * оставляет её в схеме, а наоборот — убирает.
 */
export function collectSchemaFromMigrations(files: { tag: string; sql: string }[]): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const file of files) {
    for (const action of parseMigrationSchema(file.sql)) {
      if (action.kind === 'dropTable') {
        result.delete(action.table);
        continue;
      }
      if (action.kind === 'renameTable') {
        const from = result.get(action.table);
        if (from) {
          result.set(action.to, new Set(from));
          result.delete(action.table);
        }
        continue;
      }
      const set = result.get(action.table) ?? new Set<string>();
      if (action.kind === 'create') set.add(action.column);
      else set.delete(action.column);
      result.set(action.table, set);
    }
  }
  return result;
}

/**
 * Колонки, которые миграция обязана была создать, — по одной таблице.
 *
 * Это то, что проверяется на живой базе после накатки: если миграция
 * «применилась», но колонки нет — миграция не сделала то, что должна была.
 */
export function columnsCreatedBy(sql: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const action of parseMigrationSchema(sql)) {
    if (action.kind !== 'create') continue;
    const set = out.get(action.table) ?? new Set<string>();
    set.add(action.column);
    out.set(action.table, set);
  }
  return out;
}

/** Чего не хватает: колонки схемы, которых нет в базе. */
export type SchemaGap = {
  table: string;
  column: string;
};

/**
 * Сверяет ожидаемые колонки с тем, что есть в базе.
 *
 * `actual` — карта «таблица → колонки», прочитанная из `information_schema`.
 */
export function findSchemaGaps(
  expected: Iterable<{ table: string; column: string }>,
  actual: Map<string, Set<string>>,
): SchemaGap[] {
  const gaps: SchemaGap[] = [];
  for (const item of expected) {
    const cols = actual.get(item.table);
    if (!cols || !cols.has(item.column)) gaps.push({ table: item.table, column: item.column });
  }
  return gaps;
}
