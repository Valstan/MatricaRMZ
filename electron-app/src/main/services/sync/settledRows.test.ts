/**
 * Строка, которую сервер РАЗОБРАЛ, не должна ходить по кругу «pending → отвергнута
 * → pending» (промт КАРМАНА #1033, машина PC76, 03.12.2026).
 *
 * Что было на живой машине (факты с прода, read-only):
 *  - 03.12.2026, 11:18:59 — тревога «очередь отправки на сервер застряла»: 2 строки
 *    (`entities: 1`, `operations: 1`), самая старая ждёт 17 минут;
 *  - в 11:19:00 — через СЕКУНДУ после тревоги — сервер записал push этой машины:
 *    значит, дело было НЕ в связи, а «Ошибка синка: offline» в отчёте была устаревшей;
 *  - сервер отвергал ровно эти строки как устаревшие (`lww_rejected` — серверная
 *    копия новее), снова и снова, до 14:26 того же дня;
 *  - курсор pull'а машины отставал от журнала на 5 892 054 записи ⇒ серверная копия
 *    строки не могла приехать долго, а самолечение клиента («отправлено, но не
 *    подтверждено») возвращало строку в очередь через 30 минут — и она уходила в
 *    push снова.
 *
 * ⇒ Очередь не уменьшалась никогда, счётчик застрявших строк не обнулялся, а
 * тревога поднималась снова и снова. Рядом висел второй ряд — строка `operations`,
 * ждущая родителя по зависимости `engine_entity`, — и висел он ровно потому же.
 *
 * Что проверяет этот файл:
 *  1. строку, которую сервер разобрал, самолечение в очередь НЕ возвращает;
 *  2. память об этом — долговечная (переживает перезапуск программы);
 *  3. строку, которую сервер ПРИНЯЛ, память отпускает (её должен уметь вытащить
 *     самолечение — no-op без номера журнала).
 */
import { describe, expect, it } from 'vitest';

import { SyncTableName } from '@matricarmz/shared';

import {
  SETTLED_ROWS_CAP,
  mergeSettledRows,
  parseSettledRows,
  pickRowsToRequeue,
  removeSettledRows,
  serializeSettledRows,
  settledIdsForTable,
} from './settledRows.js';

const ENTITY = '11111111-1111-1111-1111-111111111111';
const OPERATION = '22222222-2222-2222-2222-222222222222';

describe('строка, разобранная сервером, не ходит по кругу (промт КАРМАНА #1033)', () => {
  it('отвергнутая строка не возвращается в очередь самолечением', () => {
    // Строка, которую сервер отверг как устаревшую (серверная копия новее).
    const settled = new Set([ENTITY]);

    // Самолечение нашло её: `synced`, без номера журнала, старше грейса.
    const candidates = [ENTITY, OPERATION];

    const toRequeue = pickRowsToRequeue(candidates, settled);

    // Отвергнутая — не возвращается (она ждёт pull'а), а незатронутая — возвращается.
    expect(toRequeue).toEqual([OPERATION]);
    expect(toRequeue).not.toContain(ENTITY);
  });

  it('память переживает перезапуск программы: список читается обратно из базы', () => {
    const { rows, added } = mergeSettledRows([], [{ table: SyncTableName.Entities, id: ENTITY }], 1_000);

    expect(added).toHaveLength(1);

    // Клиент перезапустили: список лежит в базе и читается заново.
    const restored = parseSettledRows(serializeSettledRows(rows));

    expect(restored).toHaveLength(1);
    expect(restored[0]?.id).toBe(ENTITY);
    expect(restored[0]?.table).toBe(SyncTableName.Entities);
    // И после перезапуска строка не возвращается в очередь.
    expect(pickRowsToRequeue([ENTITY], settledIdsForTable(restored, SyncTableName.Entities))).toEqual([]);
  });

  it('память не мешает применить строку заново: сервер принял — память отпускает', () => {
    const { rows } = mergeSettledRows([], [{ table: SyncTableName.Entities, id: ENTITY }], 1_000);

    // Тот же id сервер принял (например, оператор переписал строку, и она ушла).
    const { rows: after, removed } = removeSettledRows(rows, [{ table: SyncTableName.Entities, id: ENTITY }]);

    expect(removed).toBe(1);
    expect(after).toHaveLength(0);
    // Теперь самолечение снова может её вытащить (no-op без номера журнала).
    expect(pickRowsToRequeue([ENTITY], settledIdsForTable(after, SyncTableName.Entities))).toEqual([ENTITY]);
  });

  it('пара «сущность + операция» уходит одной записью отказа, а не двумя кругами', () => {
    // Ровно та форма, что была на PC76: одна строка `entities` и одна `operations`.
    const { rows } = mergeSettledRows(
      [],
      [
        { table: SyncTableName.Entities, id: ENTITY },
        { table: SyncTableName.Operations, id: OPERATION },
      ],
      2_000,
    );

    expect(settledIdsForTable(rows, SyncTableName.Entities).has(ENTITY)).toBe(true);
    expect(settledIdsForTable(rows, SyncTableName.Operations).has(OPERATION)).toBe(true);
    expect(pickRowsToRequeue([ENTITY], settledIdsForTable(rows, SyncTableName.Entities))).toEqual([]);
    expect(pickRowsToRequeue([OPERATION], settledIdsForTable(rows, SyncTableName.Operations))).toEqual([]);
  });

  it('список ограничен потолком и не вытесняет старые записи', () => {
    const many = Array.from({ length: SETTLED_ROWS_CAP + 10 }, (_, i) => ({
      table: SyncTableName.Entities,
      id: `id-${i}`,
    }));

    const { rows, overflow } = mergeSettledRows([], many, 1_000);

    expect(rows.length).toBe(SETTLED_ROWS_CAP);
    expect(overflow).toBe(10);
    // Старые записи не вытесняются новыми — вытеснение вернуло бы их в круг.
    expect(rows.some((r) => r.id === 'id-0')).toBe(true);
  });

  it('битая запись в списке не ломает чтение', () => {
    const rows = parseSettledRows(JSON.stringify([{ table: 'не таблица', id: 'x', since: 1 }, { nope: true }]));

    expect(rows).toEqual([]);
  });
});
