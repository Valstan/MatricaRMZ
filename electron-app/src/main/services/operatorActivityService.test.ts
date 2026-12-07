// Детектор активности оператора в самой программе.
//
// Проверяем ровно то, на чём держится приёмка:
//   1. движение мыши активностью НЕ считается (заказчик отделил его от «работы»);
//   2. ввод и фокус окна — считаются;
//   3. простой считается от последней активности, а не от «сейчас»;
//   4. ожидание простоя возвращается, когда тишина длиннее порога, и отодвигается,
//      если оператор вернулся.

const { appMock } = vi.hoisted(() => {
  const handlers = new Map<string, Array<(...args: any[]) => void>>();
  return {
    appMock: {
      handlers,
      on(channel: string, handler: (...args: any[]) => void) {
        const list = handlers.get(channel) ?? [];
        list.push(handler);
        handlers.set(channel, list);
      },
      off(channel: string, handler: (...args: any[]) => void) {
        const list = handlers.get(channel) ?? [];
        handlers.set(
          channel,
          list.filter((item) => item !== handler),
        );
      },
      emit(channel: string, ...args: any[]) {
        for (const handler of handlers.get(channel) ?? []) handler(...args);
      },
      reset() {
        handlers.clear();
      },
    },
  };
});

vi.mock('electron', () => ({ app: appMock }));

import { describe, expect, it, beforeEach, vi } from 'vitest';

import {
  OperatorActivityTracker,
  operatorActivityKindForInput,
} from './operatorActivityService.js';

beforeEach(() => {
  appMock.reset();
});

describe('вид активности по типу ввода', () => {
  it('набор текста — это работа оператора', () => {
    expect(operatorActivityKindForInput('keyDown')).toBe('keyboard');
    expect(operatorActivityKindForInput('rawKeyDown')).toBe('keyboard');
    expect(operatorActivityKindForInput('char')).toBe('keyboard');
  });

  it('щелчок и прокрутка — работа оператора', () => {
    expect(operatorActivityKindForInput('mouseDown')).toBe('pointer');
    expect(operatorActivityKindForInput('mouseUp')).toBe('pointer');
    expect(operatorActivityKindForInput('mouseWheel')).toBe('wheel');
  });

  it('движение мыши активностью НЕ считается', () => {
    // Заказчик отделил его от «работы»: иначе закачка сама себя считала бы
    // активной и встала навсегда.
    expect(operatorActivityKindForInput('mouseMove')).toBeNull();
    expect(operatorActivityKindForInput('keyUp')).toBeNull();
    expect(operatorActivityKindForInput('')).toBeNull();
  });
});

describe('простой оператора', () => {
  it('простой считается от последней активности', () => {
    const tracker = new OperatorActivityTracker({ now: () => 1_000, idleMs: 300 });
    expect(tracker.idleFor(1_000)).toBe(0);
    tracker.mark('keyboard', 1_000);
    expect(tracker.idleFor(1_000 + 100)).toBe(100);
    expect(tracker.isIdle(1_000 + 100)).toBe(false);
    expect(tracker.isIdle(1_000 + 300)).toBe(true);
  });

  it('активности не было ни разу — простой с запуска программы', () => {
    const tracker = new OperatorActivityTracker({ now: () => 1_000, idleMs: 300 });
    expect(tracker.idleFor(1_000 + 10_000)).toBe(10_000);
    expect(tracker.isIdle(1_000 + 10_000)).toBe(true);
  });

  it('порог меняется — владелец настроил', () => {
    const tracker = new OperatorActivityTracker({ now: () => 1_000, idleMs: 300 });
    tracker.setIdleMs(60_000);
    expect(tracker.idleMs).toBe(60_000);
    expect(tracker.isIdle(1_000 + 60_000)).toBe(true);
    expect(tracker.isIdle(1_000 + 59_000)).toBe(false);
  });
});

describe('ожидание простоя', () => {
  it('возвращается, когда тишина длиннее порога', async () => {
    const tracker = new OperatorActivityTracker({ idleMs: 40 });
    tracker.mark('keyboard');
    const result = await tracker.waitUntilIdle();
    expect(result.idleMs).toBeGreaterThanOrEqual(40);
    expect(tracker.isIdle()).toBe(true);
  });

  it('оператор вернулся — ожидание отодвигается', async () => {
    const tracker = new OperatorActivityTracker({ idleMs: 120 });
    tracker.mark('keyboard');
    const wait = tracker.waitUntilIdle();
    let settled = false;
    void wait.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Оператор вернулся к работе — тишина сбилась.
    tracker.mark('pointer');
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(settled).toBe(false);
    const result = await wait;
    expect(result.idleMs).toBeGreaterThanOrEqual(120);
  });
});

describe('подписка на окна программы', () => {
  it('ввод в окне — активность оператора', async () => {
    const { installOperatorActivityWatch } = await import('./operatorActivityService.js');
    const tracker = new OperatorActivityTracker({ idleMs: 300 });
    const dispose = installOperatorActivityWatch(tracker);

    const listeners = new Map<string, (...args: any[]) => void>();
    appMock.emit('web-contents-created', {}, {
      on: (channel: string, handler: (...args: any[]) => void) => listeners.set(channel, handler),
    });

    listeners.get('before-input-event')?.({}, { type: 'keyDown' });
    expect(tracker.snapshot().lastActivityKind).toBe('keyboard');
    expect(tracker.snapshot().lastActivityAt).toBeGreaterThan(0);

    dispose();
  });

  it('фокус окна при запуске программы активностью НЕ считается', async () => {
    const { installOperatorActivityWatch } = await import('./operatorActivityService.js');
    const tracker = new OperatorActivityTracker({ idleMs: 300 });
    const dispose = installOperatorActivityWatch(tracker);

    appMock.emit('browser-window-focus', {});
    expect(tracker.snapshot().lastActivityAt).toBe(0);

    dispose();
  });

  it('оператор вернулся к программе — это активность', async () => {
    const { installOperatorActivityWatch } = await import('./operatorActivityService.js');
    const tracker = new OperatorActivityTracker({ idleMs: 300 });
    const dispose = installOperatorActivityWatch(tracker);

    appMock.emit('browser-window-blur', {});
    appMock.emit('browser-window-focus', {});
    expect(tracker.snapshot().lastActivityKind).toBe('focus');

    dispose();
  });
});
