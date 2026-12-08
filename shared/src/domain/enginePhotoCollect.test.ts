// Правила автосбора фотографий двигателей (промт КАРМАНА #279).
//
// Проверяем ровно то, на чём держится приёмка: номер из имени папки («0889» из
// «Э06АТ0889»), однозначность двигателя, границу «цифра к цифре», чужой номер
// внутри папки, отсутствие дублей при повторном проходе.

import { describe, expect, it } from 'vitest';

import {
  attachmentAlreadyInCard,
  ENGINE_PHOTO_COLLECT_IDLE_MS_DEFAULT,
  enginePhotoNumberTail,
  enginePhotoNumberTokens,
  enginePhotoOperatorActivityKindText,
  enginePhotoSkipReasonText,
  folderForeignEngineNumbers,
  folderNameContainsEngineNumber,
  isOperatorIdleSince,
  mergeEnginePhotoAttachments,
  resolveEnginePhotoCandidates,
  resolveEnginePhotoIdleMs,
} from './enginePhotoCollect.js';
import type { FileRef } from './fileStorage.js';

function file(id: string, name: string, sha256: string, size = 1024): FileRef {
  return { id, name, sha256, size, mime: 'image/jpeg', createdAt: 0 };
}

describe('номер из имени папки', () => {
  it('берёт хвост: «0889» из «Э06АТ0889»', () => {
    expect(enginePhotoNumberTokens('Э06АТ0889')).toEqual(['0889']);
    expect(enginePhotoNumberTail('Э06АТ0889')).toBe('0889');
  });

  it('короткие серии не считаются номером', () => {
    // «06» из «Э06АТ» — рано: такой хвост номером не ищется.
    expect(enginePhotoNumberTokens('Э06АТ0889')).not.toContain('06');
    expect(enginePhotoNumberTokens('Фото двигателя')).toEqual([]);
    expect(enginePhotoNumberTail('Фото двигателя')).toBeNull();
  });

  it('внутренний номер в хвосте («_41-26») не путается с номером двигателя', () => {
    expect(enginePhotoNumberTokens('Э06АТ0889_41-26')).toEqual(['0889']);
    expect(enginePhotoNumberTail('Э06АТ0889_41-26')).toBe('0889');
  });
});

describe('совпадение номера с именем папки', () => {
  it('номер входит в имя папки', () => {
    expect(folderNameContainsEngineNumber('Э06АТ0889', 'Э06АТ0889')).toBe(true);
    expect(folderNameContainsEngineNumber('Э06АТ0889_фото', 'Э06АТ0889')).toBe(true);
  });

  it('пробелы и регистр не мешают', () => {
    expect(folderNameContainsEngineNumber('э06ат 0889', 'Э06АТ0889')).toBe(true);
  });

  it('граница блоков: соседний номер — это другой двигатель', () => {
    expect(folderNameContainsEngineNumber('Э06АТ08891', 'Э06АТ0889')).toBe(false);
    expect(folderNameContainsEngineNumber('Э06АТ0889', 'Э06АТ08891')).toBe(false);
  });

  it('чужой номер в папке не подходит', () => {
    expect(folderNameContainsEngineNumber('Э06АТ0889', 'Э06АТ0890')).toBe(false);
  });
});

describe('определение двигателя по подсказкам', () => {
  it('один подошедший двигатель — находка однозначна', () => {
    const res = resolveEnginePhotoCandidates({
      folderName: 'Э06АТ0889',
      suggestions: [{ id: 'e1', engineNumber: 'Э06АТ0889' }],
    });
    expect(res.status).toBe('unique');
    expect(res.candidates).toEqual([{ engineId: 'e1', engineNumber: 'Э06АТ0889' }]);
  });

  it('несколько подошедших двигателей — спорно, угадывать нельзя', () => {
    const res = resolveEnginePhotoCandidates({
      // Папка с двумя номерами: оба номера в неё входят.
      folderName: 'Э06АТ0889-Э06АТ0890',
      suggestions: [
        { id: 'e1', engineNumber: 'Э06АТ0889' },
        { id: 'e2', engineNumber: 'Э06АТ0890' },
      ],
    });
    expect(res.status).toBe('ambiguous');
    expect(res.candidates).toHaveLength(2);
  });

  it('подсказка с номером, которого в папке нет, — не кандидат', () => {
    const res = resolveEnginePhotoCandidates({
      folderName: 'Э06АТ0889',
      suggestions: [
        { id: 'e1', engineNumber: 'Э06АТ0889' },
        { id: 'e2', engineNumber: 'Э06АТ0890' },
      ],
    });
    expect(res.status).toBe('unique');
    expect(res.candidates.map((c) => c.engineId)).toEqual(['e1']);
  });

  it('никто не подошёл — двигатель не найден', () => {
    const res = resolveEnginePhotoCandidates({
      folderName: 'Э06АТ0889',
      suggestions: [{ id: 'e2', engineNumber: 'Э06АТ0890' }],
    });
    expect(res.status).toBe('not_found');
    expect(res.candidates).toEqual([]);
  });
});

describe('в папке сразу несколько двигателей', () => {
  it('подпапка с чужим номером — повод на разбор', () => {
    expect(
      folderForeignEngineNumbers({ folderName: 'Э06АТ0889', childFolderNames: ['Э06АТ0890'] }),
    ).toEqual(['0890']);
  });

  it('подпапка с тем же номером — не «другой двигатель»', () => {
    expect(
      folderForeignEngineNumbers({ folderName: 'Э06АТ0889', childFolderNames: ['Э06АТ0889_фото'] }),
    ).toEqual([]);
  });
});

describe('идемпотентность вложений', () => {
  it('тот же файл дважды не попадает в список', () => {
    const merged = mergeEnginePhotoAttachments([file('f1', 'a.jpg', 'sha1')], [file('f1', 'a.jpg', 'sha1')]);
    expect(merged).toHaveLength(1);
  });

  it('тот же снимок под другим id (дедуп сервера) тоже отсекается', () => {
    const merged = mergeEnginePhotoAttachments([file('f1', 'a.jpg', 'sha1')], [file('f2', 'a.jpg', 'sha1')]);
    expect(merged).toHaveLength(1);
  });

  it('новый файл добавляется, прежние не теряются', () => {
    const merged = mergeEnginePhotoAttachments([file('f1', 'a.jpg', 'sha1')], [file('f2', 'b.jpg', 'sha2')]);
    expect(merged.map((f) => f.id)).toEqual(['f1', 'f2']);
  });

  it('файл, который уже лежит в карточке, узнаётся по имени и размеру', () => {
    const existing = [file('f1', 'Э06АТ0889_1.jpg', 'sha1', 2048)];
    expect(attachmentAlreadyInCard(existing, { name: 'Э06АТ0889_1.jpg', size: 2048 })).toBe(true);
    expect(attachmentAlreadyInCard(existing, { name: 'Э06АТ0889_2.jpg', size: 2048 })).toBe(false);
    expect(attachmentAlreadyInCard(existing, { name: 'Э06АТ0889_1.jpg', size: 4096 })).toBe(false);
  });
});

describe('тексты причин пропуска', () => {
  it('у каждой причины есть свой текст', () => {
    const texts = [
      enginePhotoSkipReasonText('multiple_engines'),
      enginePhotoSkipReasonText('engine_not_found'),
      enginePhotoSkipReasonText('not_engine_photo'),
      enginePhotoSkipReasonText('duplicate'),
      enginePhotoSkipReasonText('ai_undecided'),
    ];
    expect(new Set(texts).size).toBe(5);
  });
});

describe('порог простоя оператора', () => {
  it('по умолчанию — пять минут', () => {
    expect(ENGINE_PHOTO_COLLECT_IDLE_MS_DEFAULT).toBe(5 * 60_000);
    expect(resolveEnginePhotoIdleMs({}).idleMs).toBe(5 * 60_000);
    expect(resolveEnginePhotoIdleMs({}).source).toBe('default');
  });

  it('переменная окружения сильнее настройки машины', () => {
    const resolved = resolveEnginePhotoIdleMs({ envValue: '2', settingsValue: 9 });
    expect(resolved.idleMs).toBe(2 * 60_000);
    expect(resolved.source).toBe('env');
  });

  it('настройка машины — когда переменной окружения нет', () => {
    const resolved = resolveEnginePhotoIdleMs({ envValue: null, settingsValue: 9 });
    expect(resolved.idleMs).toBe(9 * 60_000);
    expect(resolved.source).toBe('settings');
  });

  it('ерунда в настройке не ломает умолчание', () => {
    expect(resolveEnginePhotoIdleMs({ envValue: 'не число', settingsValue: Number.NaN }).source).toBe('default');
    expect(resolveEnginePhotoIdleMs({ envValue: '0', settingsValue: -3 }).source).toBe('default');
  });

  it('порог зажат в разумные границы: не меньше минуты и не больше суток', () => {
    expect(resolveEnginePhotoIdleMs({ envValue: '0.001' }).idleMs).toBe(60_000);
    expect(resolveEnginePhotoIdleMs({ envValue: '100000' }).idleMs).toBe(24 * 60 * 60_000);
  });
});

describe('простой оператора', () => {
  const idleMs = 5 * 60_000;

  it('активности не было ни разу — оператор в программе не работал', () => {
    expect(isOperatorIdleSince({ lastActivityAt: 0, now: 1_000, idleMs })).toBe(true);
  });

  it('только что работал — простоя нет', () => {
    expect(isOperatorIdleSince({ lastActivityAt: 1_000, now: 1_000 + 60_000, idleMs })).toBe(false);
  });

  it('простоя ровно в порог — уже простой', () => {
    expect(isOperatorIdleSince({ lastActivityAt: 1_000, now: 1_000 + idleMs, idleMs })).toBe(true);
    expect(isOperatorIdleSince({ lastActivityAt: 1_000, now: 1_000 + idleMs - 1, idleMs })).toBe(false);
  });
});

describe('виды активности оператора', () => {
  it('у каждого вида свой текст — журнал читается человеком', () => {
    const texts = [
      enginePhotoOperatorActivityKindText('keyboard'),
      enginePhotoOperatorActivityKindText('pointer'),
      enginePhotoOperatorActivityKindText('wheel'),
      enginePhotoOperatorActivityKindText('focus'),
      enginePhotoOperatorActivityKindText('navigation'),
    ];
    expect(new Set(texts).size).toBe(5);
  });
});
