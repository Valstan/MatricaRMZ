import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Повторное нажатие во время открытого диалога (промт КАРМАНА #494): `promptText`
// перезаписывал текущий промпт, НЕ завершая прежний. Два клика по «Добавить позицию»
// подряд оставляли первый вызов ждать навсегда — без ошибки и без сообщения оператору.
// Поведение живёт в React-компоненте, а тестовая среда здесь node (без DOM), поэтому
// сторож смотрит на исходный текст: правило должно быть видно в коде, а не «вроде».

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const CONTEXT = src('./ConfirmContext.tsx');

describe('диалоги не оставляют прежний запрос висеть', () => {
  it('все три вида диалога (подтверждение, выбор, ввод строки) идут через слот', () => {
    expect(CONTEXT).toContain("from './confirmRequestSlot.js'");
    expect(CONTEXT).toContain('createSingleFlightSlot<ConfirmRequest, boolean>(false)');
    expect(CONTEXT).toContain('createSingleFlightSlot<PickChoiceRequest, string | null>(null)');
    expect(CONTEXT).toContain('createSingleFlightSlot<PromptTextRequest, string | null>(null)');
  });

  it('новый запрос завершает прежний отменой, а не подменяет его молча', () => {
    // Прежний код клал запрос в ref и забывал прежний промис:
    //   promptRequestRef.current = next;
    expect(CONTEXT).not.toContain('promptRequestRef.current = next');
    expect(CONTEXT).not.toContain('requestRef.current = next');
    expect(CONTEXT).not.toContain('choiceRequestRef.current = next');
    // Теперь прежний запрос завершается отменой — общим слотом.
    expect(CONTEXT).toContain('promptSlot.begin(next, resolve)');
    expect(CONTEXT).toContain('confirmSlot.begin(next, resolve)');
    expect(CONTEXT).toContain('choiceSlot.begin(next, resolve)');
  });

  it('слот завершает запрос при закрытии диалога', () => {
    expect(CONTEXT).toContain('promptSlot.settle(result)');
    expect(CONTEXT).toContain('confirmSlot.settle(result)');
    expect(CONTEXT).toContain('choiceSlot.settle(result)');
  });
});
