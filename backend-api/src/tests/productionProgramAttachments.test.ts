import { describe, expect, it, vi } from 'vitest';

// Сервис программы тянет подключение к базе при импорте — заглушаем: тесты
// проверяют чистые правила слияния и схему двери, базы тут нет.
vi.mock('../database/db.js', () => ({ db: {} }));

import { programBody } from '../routes/productionProgram.js';
import { mergeProductionProgramAttachmentsJson } from '../services/productionProgramService.js';

/**
 * Фото и документы производственной программы (заказ владельца 04.12.2026).
 *
 * Три вещи, которые ломаются молча:
 *  1. zod отбрасывает неизвестные ключи — без `attachments` в схеме двери файл
 *     потерялся бы ещё на входе (класс M265);
 *  2. сервер принимает ДЕЛЬТУ, а не перечень: замена целиком затирала бы файл,
 *     приложенный на другой машине;
 *  3. снятие — явное по id: «файл исчез из списка» и «файл снят оператором» —
 *     разные вещи.
 */

const FILE_A = {
  id: 'file-a',
  name: 'ПП Цех 1 — скан.pdf',
  size: 120_000,
  mime: 'application/pdf',
  sha256: 'aaa',
  createdAt: 1_762_000_000_000,
};
const FILE_B = {
  id: 'file-b',
  name: 'Фото подписи.jpg',
  size: 80_000,
  mime: 'image/jpeg',
  sha256: 'bbb',
  createdAt: 1_762_000_001_000,
};

const BASE_BODY = {
  periodStart: 1_762_000_000_000,
  periodEnd: 1_762_700_000_000,
  shop: 'Цех № 1',
  title: 'ПП Цех 1 с 01.11 по 15.11.2026',
};

describe('дверь правки программы принимает перечень файлов', () => {
  it('поле «прикрепить» доезжает до сервиса (zod не отбрасывает ключ)', () => {
    const parsed = programBody.parse({ ...BASE_BODY, attachments: [FILE_A] });
    expect(parsed.attachments).toEqual([FILE_A]);
  });

  it('поле «снять» доезжает до сервиса', () => {
    const parsed = programBody.parse({ ...BASE_BODY, removeAttachmentIds: ['file-a'] });
    expect(parsed.removeAttachmentIds).toEqual(['file-a']);
  });

  it('перечень без полей правки не ломает дверь (обычная правка шапки)', () => {
    const parsed = programBody.parse({ ...BASE_BODY, title: 'ПП переименованная' });
    expect(parsed.attachments).toBeUndefined();
    expect(parsed.removeAttachmentIds).toBeUndefined();
  });

  it('файл без имени не принимается — иначе в перечень попадёт мусор', () => {
    const parsed = programBody.safeParse({ ...BASE_BODY, attachments: [{ id: 'file-a' }] });
    expect(parsed.success).toBe(false);
  });
});

describe('сервер сливает перечень файлов программы', () => {
  it('приложенный файл добавляется к прежнему перечню', () => {
    const merged = mergeProductionProgramAttachmentsJson({
      current: JSON.stringify([FILE_A]),
      added: [FILE_B],
      removedIds: [],
    });
    expect(JSON.parse(merged ?? '[]').map((f: { id: string }) => f.id)).toEqual(['file-a', 'file-b']);
  });

  it('чужой файл (с другой машины) при добавлении своего не затирается', () => {
    // Клиент знает только свой список; сервер — полный. Если бы клиент слал
    // перечень целиком, файл соседа пропал бы.
    const merged = mergeProductionProgramAttachmentsJson({
      current: JSON.stringify([FILE_A]),
      added: [FILE_B],
      removedIds: [],
    });
    expect(merged).toContain('file-a');
    expect(merged).toContain('file-b');
  });

  it('снятый файл уходит по id, остальные остаются', () => {
    const merged = mergeProductionProgramAttachmentsJson({
      current: JSON.stringify([FILE_A, FILE_B]),
      added: [],
      removedIds: ['file-a'],
    });
    expect(JSON.parse(merged ?? '[]').map((f: { id: string }) => f.id)).toEqual(['file-b']);
  });

  it('пустой перечень хранится как null (не «[]»)', () => {
    const merged = mergeProductionProgramAttachmentsJson({
      current: JSON.stringify([FILE_A]),
      added: [],
      removedIds: ['file-a'],
    });
    expect(merged).toBeNull();
  });

  it('правка шапки не трогает перечень файлов', () => {
    const current = JSON.stringify([FILE_A]);
    const merged = mergeProductionProgramAttachmentsJson({
      current,
      added: undefined,
      removedIds: undefined,
    });
    expect(merged).toBe(current);
  });
});
