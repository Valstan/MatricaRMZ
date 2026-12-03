import { beforeEach, describe, expect, it } from 'vitest';

import {
  classifyDbConnectivityFailure,
  classifyDbConnectivityMeta,
  listPendingDbConnectivityFailures,
  noteDbConnectivityFailure,
  resetDbConnectivityFailures,
} from '../services/dbConnectivityNotice.js';

/**
 * Обрыв связи с PostgreSQL vs дефект запроса.
 *
 * Промт КАРМАНА #915: 03.12.2026 база на секунду перестала отвечать, и под
 * обрыв попали два фоновых воркера. Разбор по промту требовал одного
 * ответа на оба события — а разные тексты ошибок («Failed query: …» и
 * «Connection terminated due to connection timeout») выглядят как разные
 * поломки.
 *
 * Классификатор обязан отличать обрыв связи от ошибки запроса: ошибка
 * запроса — это дефект кода, её надо видеть и чинить, а не сворачивать в
 * «БД была недоступна».
 */
describe('распознавание обрыва связи с PostgreSQL', () => {
  beforeEach(() => {
    resetDbConnectivityFailures();
  });

  it('обрыв pg-pool («Connection terminated due to connection timeout») опознан', () => {
    const failure = classifyDbConnectivityFailure(
      new Error('Connection terminated due to connection timeout'),
    );
    expect(failure?.kind).toBe('connect_timeout');
    expect(failure?.detail).toContain('Connection terminated due to connection timeout');
  });

  it('причина на нижнем уровне цепочки cause тоже опознана', () => {
    const failure = classifyDbConnectivityFailure(
      new Error('Failed query: select 1', {
        cause: new Error('Connection terminated due to connection timeout', {
          cause: new Error('read ECONNRESET'),
        }),
      }),
    );
    expect(failure?.kind).toBe('connect_timeout');
  });

  it('исчерпание пула опознано отдельно от таймаута соединения', () => {
    expect(classifyDbConnectivityFailure(new Error('timeout exceeded when trying to connect'))?.kind).toBe('pool_timeout');
  });

  it('SQLSTATE 08xxx — это связь, а не запрос', () => {
    expect(classifyDbConnectivityFailure(Object.assign(new Error('connection failure'), { code: '08006' }))?.kind).toBe(
      'connection_lost',
    );
    expect(classifyDbConnectivityFailure(Object.assign(new Error('too many'), { code: '53300' }))?.kind).toBe(
      'too_many_connections',
    );
  });

  it('ошибка запроса обрывом НЕ считается — дефект кода должен остаться видимым', () => {
    expect(classifyDbConnectivityFailure(new Error('column "contract_id" does not exist'))).toBeNull();
    expect(classifyDbConnectivityFailure(new Error('invalid input syntax for type uuid'))).toBeNull();
    expect(
      classifyDbConnectivityFailure(
        Object.assign(new Error('duplicate key value violates unique constraint "users_pkey"'), { code: '23505' }),
      ),
    ).toBeNull();
  });

  it('по метаданным строки лога обрыв опознаётся по причине, а не по тексту запроса', () => {
    const failure = classifyDbConnectivityMeta({
      error: 'Error: Failed query: select "id" from "entity_types" where ("entity_types"."code" = $1) limit $2\nparams: employee,1',
      cause: 'Error: Connection terminated due to connection timeout',
    });
    expect(failure?.kind).toBe('connect_timeout');
  });

  it('без причины в метаданных обрыва нет — даже если текст ошибки про запрос', () => {
    expect(classifyDbConnectivityMeta({ error: 'Error: Failed query: select 1' })).toBeNull();
    expect(classifyDbConnectivityMeta(undefined)).toBeNull();
  });

  it('SQLSTATE в метаданных опознаётся как обрыв', () => {
    expect(classifyDbConnectivityMeta({ error: 'Error: Failed query', code: '08006' })?.kind).toBe('connection_lost');
  });

  it('счётчик копит отказы по подсистемам и видам обрыва', () => {
    const failure = { kind: 'connect_timeout' as const, explain: 'x', detail: 'y' };
    noteDbConnectivityFailure('users mirror publish failed', failure);
    noteDbConnectivityFailure('users mirror publish failed', failure);
    noteDbConnectivityFailure('ai chat direct worker tick failed', failure);

    const pending = listPendingDbConnectivityFailures();
    expect(pending).toHaveLength(2);
    expect(pending.find((item) => item.scope === 'users mirror publish failed')?.count).toBe(2);
    expect(pending.reduce((sum, item) => sum + item.count, 0)).toBe(3);
  });
});
