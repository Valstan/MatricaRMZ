import { describe, expect, it } from 'vitest';

import { createSingleFlightSlot } from './confirmRequestSlot.js';

// Повторное нажатие во время открытого диалога (промт КАРМАНА #494): прежний промис
// не резолвился — первый вызов оставался ждать навсегда, без ошибки и без сообщения.

type Req = { title: string };

describe('один ожидающий запрос на вид диалога', () => {
  it('повторный запрос завершает прежний отменой, а не оставляет его висеть', async () => {
    const slot = createSingleFlightSlot<Req, string | null>(null);
    const first = new Promise<string | null>((resolve) => slot.begin({ title: 'первый' }, resolve));
    const second = new Promise<string | null>((resolve) => slot.begin({ title: 'второй' }, resolve));
    await expect(first).resolves.toBeNull();
    // Второй запрос жив — его ещё можно закрыть ответом.
    expect(slot.pending()).toBe(true);
    slot.settle('3301-15-30');
    await expect(second).resolves.toBe('3301-15-30');
  });

  it('прежний запрос не трогает новый: отмена приходит после постановки нового', () => {
    const slot = createSingleFlightSlot<Req, string | null>(null);
    const seen: Array<string | null> = [];
    slot.begin({ title: 'первый' }, (value) => {
      seen.push(value);
      // В обработчике прежнего запроса новый уже должен стоять на месте.
      expect(slot.current()?.title).toBe('второй');
    });
    slot.begin({ title: 'второй' }, () => {});
    expect(seen).toEqual([null]);
    expect(slot.current()?.title).toBe('второй');
  });

  it('закрытие забирает запрос, снимает ожидание и резолвит ответ', () => {
    const slot = createSingleFlightSlot<Req, string | null>(null);
    const resolved: Array<string | null> = [];
    slot.begin({ title: 'артикул' }, (value) => {
      resolved.push(value);
    });
    expect(slot.pending()).toBe(true);
    slot.settle('3301-15-30');
    expect(resolved).toEqual(['3301-15-30']);
    expect(slot.pending()).toBe(false);
    // Повторное закрытие ничего не делает: запрос уже завершён.
    slot.settle('ещё раз');
    expect(resolved).toEqual(['3301-15-30']);
  });

  it('take отдаёт запрос вызывающему и снимает ожидание', () => {
    const slot = createSingleFlightSlot<Req, string | null>(null);
    slot.begin({ title: 'артикул' }, () => {});
    const taken = slot.take();
    expect(taken?.request.title).toBe('артикул');
    expect(slot.pending()).toBe(false);
    expect(slot.current()).toBeNull();
  });

  it('отмена вида диалога задаётся вызывающим (подтверждение — false, ввод строки — null)', async () => {
    const confirmSlot = createSingleFlightSlot<Req, boolean>(false);
    const first = new Promise<boolean>((resolve) => confirmSlot.begin({ title: 'ок?' }, resolve));
    confirmSlot.begin({ title: 'ок?' }, () => {});
    await expect(first).resolves.toBe(false);

    const promptSlot = createSingleFlightSlot<Req, string | null>(null);
    const asked = new Promise<string | null>((resolve) => promptSlot.begin({ title: 'артикул' }, resolve));
    promptSlot.begin({ title: 'артикул' }, () => {});
    await expect(asked).resolves.toBeNull();
  });
});
