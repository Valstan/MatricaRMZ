import { describe, expect, it } from 'vitest';

import {
  diffProductionProgramAttachments,
  mergeProductionProgramAttachments,
  parseProductionProgramAttachments,
  serializeProductionProgramAttachments,
} from './productionProgramAttachments.js';

/**
 * Фото и документы производственной программы (заказ владельца 04.12.2026).
 *
 * Правило одно для сервера и клиента: перечень — это JSON-текст со ссылками
 * `FileRef`, а правка приходит ДЕЛЬТОЙ (что приложили, что сняли). Замена
 * перечня целиком затирала бы файл, приложенный на другой машине: список
 * приезжает из реплики, а она отстаёт на минуту.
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

describe('перечень файлов программы: чтение и запись', () => {
  it('читает перечень из JSON-текста колонки', () => {
    const parsed = parseProductionProgramAttachments(JSON.stringify([FILE_A, FILE_B]));
    expect(parsed.map((f) => f.id)).toEqual(['file-a', 'file-b']);
  });

  it('пустая колонка — пустой перечень, а не ошибка', () => {
    expect(parseProductionProgramAttachments(null)).toEqual([]);
    expect(parseProductionProgramAttachments(undefined)).toEqual([]);
    expect(parseProductionProgramAttachments('')).toEqual([]);
  });

  it('битая строка не роняет программу — файл просто не показывается', () => {
    // Колонка приезжает из зеркала: битая строка у одного компьютера не должна
    // ронять программу у всех.
    expect(parseProductionProgramAttachments('{не json')).toEqual([]);
    expect(parseProductionProgramAttachments('{"id":"x"}')).toEqual([]);
  });

  it('мусорный элемент отбрасывается, а не тащится в перечень', () => {
    const parsed = parseProductionProgramAttachments(JSON.stringify([FILE_A, { name: 'без id' }, null]));
    expect(parsed.map((f) => f.id)).toEqual(['file-a']);
  });

  it('неполная ссылка не теряется — недостающие поля достраиваются', () => {
    // Перечень приезжает из зеркала и может быть записан не полным. Файл
    // существует, а `mime`/`sha256`/`createdAt` — диагностические поля: молча
    // выбросить ссылку хуже, чем показать файл с пустым хэшем.
    const parsed = parseProductionProgramAttachments(JSON.stringify([{ id: 'file-c', name: 'скан.pdf' }]));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ id: 'file-c', name: 'скан.pdf', mime: null, sha256: '', createdAt: 0 });
  });

  it('пустой перечень хранится как null, а не как «[]»', () => {
    expect(serializeProductionProgramAttachments([])).toBeNull();
    expect(serializeProductionProgramAttachments(null)).toBeNull();
  });

  it('перечень читается и пишется без потерь', () => {
    const json = serializeProductionProgramAttachments([FILE_A, FILE_B]);
    expect(parseProductionProgramAttachments(json).map((f) => f.id)).toEqual(['file-a', 'file-b']);
  });
});

describe('слияние перечня на сервере', () => {
  it('приложенный файл добавляется, чужой не теряется', () => {
    const merged = mergeProductionProgramAttachments([FILE_A], [FILE_B], []);
    expect(merged.map((f) => f.id)).toEqual(['file-a', 'file-b']);
  });

  it('тот же файл дважды не двоится', () => {
    const merged = mergeProductionProgramAttachments([FILE_A], [FILE_A], []);
    expect(merged.map((f) => f.id)).toEqual(['file-a']);
  });

  it('снятый файл уходит по id', () => {
    const merged = mergeProductionProgramAttachments([FILE_A, FILE_B], [], ['file-a']);
    expect(merged.map((f) => f.id)).toEqual(['file-b']);
  });

  it('снятие побеждает добавление того же файла (оператор снял — значит снял)', () => {
    const merged = mergeProductionProgramAttachments([FILE_A], [FILE_A], ['file-a']);
    expect(merged).toEqual([]);
  });

  it('файл, снятый на другой машине, у нас не возвращается', () => {
    // На сервере его уже нет — и у нас перечень должен быть без него.
    const merged = mergeProductionProgramAttachments([], [], ['file-a']);
    expect(merged).toEqual([]);
  });
});

describe('дельта «было → стало» (её клиент шлёт серверу)', () => {
  it('новый файл — в добавленные, снятый — в снятые', () => {
    const diff = diffProductionProgramAttachments([FILE_A], [FILE_B]);
    expect(diff.added.map((f) => f.id)).toEqual(['file-b']);
    expect(diff.removedIds).toEqual(['file-a']);
  });

  it('перечень не изменился — дельта пустая (правку не отправляем)', () => {
    const diff = diffProductionProgramAttachments([FILE_A], [FILE_A]);
    expect(diff.added).toEqual([]);
    expect(diff.removedIds).toEqual([]);
  });

  it('файл, приложенный на другой машине, в нашу дельту не попадает', () => {
    // Мы знаем только свой список; чужой файл сервер сольёт сам. Если бы мы
    // слали «весь перечень», чужой файл стёрся бы.
    const diff = diffProductionProgramAttachments([FILE_A], [FILE_A, FILE_B]);
    expect(diff.added.map((f) => f.id)).toEqual(['file-b']);
    expect(diff.removedIds).toEqual([]);
  });
});
