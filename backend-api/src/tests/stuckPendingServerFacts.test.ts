/**
 * Факты сервера о машине — для отчёта «очередь отправки на сервер застряла».
 *
 * Инцидент 03.12.2026, машина PC76 (промт КАРМАНА #1033): отчёт писал «Ошибка
 * синка: offline» — и playbook уводил владельца чинить связь. На деле сервер
 * отвергал те же строки как устаревшие, а машина была на связи (через секунду
 * после тревоги сервер записал её push).
 *
 * Проверяем разбор снимка пропусков: класс отказа переводится в причину из
 * закрытого набора, а та — в слова для человека. Одно место правды на обе стороны.
 */
import { describe, expect, it } from 'vitest';

import { describeSkippedRowsMetric, lastRefusalFromSnapshot } from '../services/stuckPendingServerFacts.js';

describe('факты сервера о машине (промт КАРМАНА #1033)', () => {
  it('класс отказа переводится в причину закрытого набора — словами', () => {
    expect(describeSkippedRowsMetric('conflict')).toBe('серверная копия строки новее');
    expect(describeSkippedRowsMetric('dependency')).toBe('не хватает зависимости');
    // Неизвестный класс молчит: показывать «неизвестно» нельзя — это выдумка.
    expect(describeSkippedRowsMetric('что-то ещё')).toBe('');
  });

  it('из снимка пропусков достаётся отказ: что отверг, где, сколько и когда', () => {
    // Ровно тот снимок, что был на PC76 03.12.2026.
    const payload = JSON.stringify({
      kind: 'sync_skipped_rows',
      at: 1796297221294,
      actor: 'sapegin',
      clientId: 'PC76-707884c0-9839-4880-a3de-cd683ef3aacc',
      metrics: [
        { kind: 'conflict', table: 'entity_types', dependency: null, count: 1 },
        { kind: 'conflict', table: 'entities', dependency: null, count: 1 },
        { kind: 'conflict', table: 'operations', dependency: null, count: 1 },
      ],
    });

    const refusal = lastRefusalFromSnapshot(payload);

    expect(refusal).not.toBeNull();
    expect(refusal?.reason).toBe('серверная копия строки новее');
    expect(refusal?.count).toBe(1);
    expect(refusal?.at).toBe(1796297221294);
    expect(['entity_types', 'entities', 'operations']).toContain(refusal?.table);
  });

  it('берётся отказ с наибольшим числом строк — он объясняет очередь', () => {
    const payload = JSON.stringify({
      kind: 'sync_skipped_rows',
      at: 1000,
      metrics: [
        { kind: 'conflict', table: 'entity_types', count: 1 },
        { kind: 'dependency', table: 'erp_engine_inventory_lines', dependency: 'operation', count: 129 },
      ],
    });

    const refusal = lastRefusalFromSnapshot(payload);

    expect(refusal?.table).toBe('erp_engine_inventory_lines');
    expect(refusal?.count).toBe(129);
    expect(refusal?.reason).toBe('не хватает зависимости');
  });

  it('чужая или битая запись не ломает разбор', () => {
    expect(lastRefusalFromSnapshot(null)).toBeNull();
    expect(lastRefusalFromSnapshot('не json')).toBeNull();
    expect(lastRefusalFromSnapshot(JSON.stringify({ kind: 'что-то другое' }))).toBeNull();
    expect(lastRefusalFromSnapshot(JSON.stringify({ kind: 'sync_skipped_rows', metrics: [] }))).toBeNull();
  });
});
