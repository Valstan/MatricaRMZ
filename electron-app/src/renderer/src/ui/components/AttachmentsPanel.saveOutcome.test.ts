import { describe, expect, it } from 'vitest';

import {
  attachmentWriteOutcome,
  desktopOutcomeTexts,
  fileOutcomeTexts,
  obsoleteOutcomeTexts,
  type AttachmentChangeResult,
  type AttachmentWriteMode,
} from './AttachmentsPanel.js';

// Промт КАРМАНА #485 — панель вложений радовалась «Успешно» раньше, чем файл сохранён.
//
// Что было: панель говорила «Успешно» с числом прикреплённых файлов одинаково во всех
// случаях, хотя пути записи разные: у двигателя вложение уходит в базу сразу, а у
// контрагента, сотрудника и инструмента список живёт в памяти открытой карточки и
// пишется снимком при закрытии. Оператор с правой `files.upload`, но без права
// редактирования сотрудника видел кнопки добавления, получал «Успешно» — и терял
// вложение при закрытии карточки.
//
// Здесь — контракт честного ответа: четыре состояния вместо одного «Успешно».
// Сторож по исходникам (гейт карточки, объявленный путь записи, набор операций) —
// в соседнем `AttachmentsPanel.guard.test.ts`.

/** Все ветки ответа карточки, которые панель обязана различать. */
const RESULT_BRANCHES: Array<{ name: string; result: AttachmentChangeResult | void }> = [
  { name: 'карточка промолчала (void)', result: undefined },
  { name: 'отказ с причиной', result: { ok: false, error: 'нет права редактирования карточки' } },
  { name: 'правка ушла на утверждение', result: { ok: true, queued: true } },
  { name: 'запись состоялась сейчас', result: { ok: true, persisted: true } },
  { name: 'запись будет при закрытии', result: { ok: true, persisted: false } },
  { name: 'карточка подтвердила без пути', result: { ok: true } },
];

const WRITE_MODES: Array<{ name: string; mode: AttachmentWriteMode | undefined }> = [
  { name: 'путь не объявлен', mode: undefined },
  { name: 'путь «сразу в базу»', mode: 'immediate' },
  { name: 'путь «при закрытии карточки»', mode: 'onClose' },
];

describe('панель вложений говорит правду о том, что произошло (промт КАРМАНА #485)', () => {
  it('(б) запись, состоявшаяся сейчас, и запись «при закрытии» — разные слова', () => {
    const saved = attachmentWriteOutcome({
      result: { ok: true, persisted: true },
      writeMode: 'immediate',
      texts: fileOutcomeTexts(2),
    });
    const later = attachmentWriteOutcome({
      result: { ok: true, persisted: false },
      writeMode: 'onClose',
      texts: fileOutcomeTexts(2),
    });
    expect(saved.message).toContain('сохранено');
    expect(saved.message).not.toContain('сохранятся при закрытии');
    expect(later.message).toContain('сохранятся при закрытии карточки');
    expect(later.message).not.toContain('Успешно');
    expect(saved.persisted).toBe(true);
    expect(later.persisted).toBe(false);
  });

  it('(б) объявленный карточкой путь записи решает, когда карточка путь не назвала', () => {
    // Карточка, которая пишет при закрытии, ОБЯЗАНА это объявить — иначе панель
    // сказала бы «сохранено», а записи не было бы.
    const onClose = attachmentWriteOutcome({
      result: { ok: true },
      writeMode: 'onClose',
      texts: fileOutcomeTexts(1),
    });
    expect(onClose.message).toContain('сохранятся при закрытии карточки');
    expect(onClose.message).not.toContain('Успешно');

    const immediate = attachmentWriteOutcome({
      result: { ok: true },
      writeMode: 'immediate',
      texts: fileOutcomeTexts(1),
    });
    expect(immediate.message).toContain('Успешно');
    expect(immediate.message).toContain('сохранено');
  });

  it('(в) ветка «на утверждение» сохраняет прежнюю формулировку', () => {
    const queued = attachmentWriteOutcome({
      result: { ok: true, queued: true },
      writeMode: 'onClose',
      texts: fileOutcomeTexts(3),
    });
    expect(queued.message).toBe('Успешно: отправлено на утверждение (см. «Изменения»)');
  });

  it('(в) формулировка «на утверждение» прежняя и у ветки с Верстака', () => {
    const queued = attachmentWriteOutcome({
      result: { ok: true, queued: true },
      writeMode: 'onClose',
      texts: desktopOutcomeTexts(2),
    });
    expect(queued.message).toBe('Успешно: Отправлено на утверждение: 2 (см. «Изменения»)');
  });

  it('(г) при отказе панель называет причину, а не «Успешно»', () => {
    const refused = attachmentWriteOutcome({
      result: { ok: false, error: 'нет права редактирования карточки — вложение не сохранится' },
      writeMode: 'onClose',
      texts: fileOutcomeTexts(1),
    });
    expect(refused.message).toContain('нет права редактирования карточки');
    expect(refused.message).toContain('Не сохранено');
    expect(refused.message).not.toContain('Успешно');
    expect(refused.tone).toBe('error');
  });

  it('(д) ни одна ветка не обещает «Успешно», когда запись не состоялась', () => {
    for (const branch of RESULT_BRANCHES) {
      for (const mode of WRITE_MODES) {
        const outcome = attachmentWriteOutcome({
          result: branch.result,
          writeMode: mode.mode,
          texts: fileOutcomeTexts(1),
        });
        const записьСостоялась = outcome.persisted === true;
        if (записьСостоялась) {
          expect(outcome.message, `${branch.name} / ${mode.name}`).toContain('Успешно');
          continue;
        }
        // Ветка «на утверждение» — исключение из правила: её формулировку промт
        // заморозил, и «Успешно» там означает «отправлено на утверждение», а не
        // «сохранено». Проверяем, что она не обещает сохранения файла на карточке.
        if (branch.result && 'queued' in branch.result && branch.result.queued) {
          expect(outcome.message, `${branch.name} / ${mode.name}`).toContain('на утверждение');
          expect(outcome.message, `${branch.name} / ${mode.name}`).not.toContain('сохранено');
          expect(outcome.message, `${branch.name} / ${mode.name}`).not.toContain('прикреплено файлов');
          continue;
        }
        expect(outcome.message, `${branch.name} / ${mode.name}`).not.toContain('Успешно');
      }
    }
  });

  it('(д) карточка молчит — панель не обещает «сохранено»', () => {
    const silent = attachmentWriteOutcome({ result: undefined, texts: fileOutcomeTexts(4) });
    expect(silent.message).not.toContain('Успешно');
    expect(silent.persisted).toBeNull();
    expect(silent.message).toContain('Файлы прикреплены: 4');
  });

  it('(д) пометка «устаревшая версия» — тот же честный контракт', () => {
    const onClose = attachmentWriteOutcome({
      result: { ok: true, persisted: false },
      writeMode: 'onClose',
      texts: obsoleteOutcomeTexts(true),
    });
    expect(onClose.message).toContain('сохранится при закрытии карточки');
    expect(onClose.message).not.toContain('Успешно');

    const saved = attachmentWriteOutcome({
      result: { ok: true, persisted: true },
      writeMode: 'immediate',
      texts: obsoleteOutcomeTexts(true),
    });
    expect(saved.message).toBe('Файл помечен как «Устаревшая версия»');
  });
});
