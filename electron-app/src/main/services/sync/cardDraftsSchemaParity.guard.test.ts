import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Сторож структуры `card_drafts`: клиент и сервер должны совпадать по полям.
 *
 * Заказ владельца (промт КАРМАНА #1080): «посмотреть синхронизацию и структуры базы
 * данных на сервере и на клиентах — клиент и сервер должны совпадать по полям и по
 * правилам примитива». Замер 03.12.2026 (прод, read-only): таблица на сервере —
 * 13 колонок в порядке `id, owner_user_id, card_type, card_id, kind, title,
 * payload_json, base_updated_at, created_at, updated_at, last_server_seq,
 * deleted_at, sync_status`; на клиенте — те же 13 в том же порядке.
 *
 * Проверка нужна, чтобы расхождение поймал гейт, а не владелец на проде: любое
 * новое поле в одной из схем (забыли в другой) ломает синхронизацию строки
 * тихо — как это было с общими черновиками.
 *
 * Типы uuid-колонок различаются намеренно (на клиенте SQLite ⇒ text, на сервере
 * PostgreSQL ⇒ uuid); их проверяет DTO-контракт `cardDraftRowSchema`
 * (`shared/src/sync/dto.ts`), а не этот сторож.
 */

const CLIENT_SCHEMA = fileURLToPath(new URL('../../database/schema.ts', import.meta.url));
const SERVER_SCHEMA = fileURLToPath(
  new URL('../../../../../backend-api/src/database/schema.ts', import.meta.url),
);

/** Имена колонок таблицы в схеме drizzle: `поле: тип('имя_колонки')`. */
function columnNames(schemaPath: string, tableConst: string): string[] {
  const source = readFileSync(schemaPath, 'utf8');
  const start = source.indexOf(`export const ${tableConst} = `);
  expect(start, `в ${schemaPath} нет таблицы ${tableConst}`).toBeGreaterThan(-1);
  const block = source.slice(start, source.indexOf('\n);', start));
  const names: string[] = [];
  // Индексы (`index('card_drafts_owner_kind_idx')`) — не колонки: их пропускаем.
  const re = /\w+:\s*(?!index\(|uniqueIndex\()\w+\(\s*'([a-z0-9_]+)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    if (!names.includes(m[1] as string)) names.push(m[1] as string);
  }
  return names;
}

describe('структура card_drafts: клиент и сервер совпадают по полям', () => {
  it('набор и порядок колонок у клиента и сервера одинаковы', () => {
    const client = columnNames(CLIENT_SCHEMA, 'cardDrafts');
    const server = columnNames(SERVER_SCHEMA, 'cardDrafts');
    expect(client.length).toBeGreaterThan(0);
    expect(server).toEqual(client);
  });

  it('состав полей прежний (замер 03.12.2026: 13 колонок)', () => {
    expect(columnNames(CLIENT_SCHEMA, 'cardDrafts')).toEqual([
      'id',
      'owner_user_id',
      'card_type',
      'card_id',
      'kind',
      'title',
      'payload_json',
      'base_updated_at',
      'created_at',
      'updated_at',
      'last_server_seq',
      'deleted_at',
      'sync_status',
    ]);
  });
});
