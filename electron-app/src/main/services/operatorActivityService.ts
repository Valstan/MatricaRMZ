// Детектор активности оператора в самой программе (сигналы приложения).
//
// ЗАЧЕМ. Автозакачка фотографий двигателей грузит машину: когда оператор работает
// за машиной, программа затыкается. Пока оператор в «Матрице РМЗ», закачка должна
// встать, а после пяти минут тишины — пойти сама (правка владельца 07.12.2026).
//
// ЧЕГО НЕ ДЕЛАЕМ. Ни «нагрузка на процесс», ни «двигается мышь»: и то и другое
// ловит и фоновая работа — закачка посчитала бы себя активной и встала навсегда.
// Берём только события САМОЙ программы:
//   * keyboard  — оператор набирает (буквы, цифры, Enter);
//   * pointer   — оператор жмёт кнопки и поля (клик);
//   * wheel     — оператор листает;
//   * focus     — окно программы снова стало активным (оператор вернулся);
//   * navigation — программа перешла на другую страницу.
//
// МЫШЬ. Движение мыши (`mouseMove`) активностью НЕ считается: иначе программа
// «работает», когда оператор просто шевелит мышью.
//
// ОДИН ИСТОЧНИК ПРАВДЫ. Порог простоя по умолчанию — тот же, что у автозакачки
// (5 минут), и берётся он из общего домена, а не из копии числа тут.

import { app, type WebContents } from 'electron';

import {
  ENGINE_PHOTO_COLLECT_IDLE_MS_DEFAULT,
  type EnginePhotoOperatorActivityKind,
} from '@matricarmz/shared';

/** Вид активности оператора — что именно было видно в программе. */
export type OperatorActivityKind = EnginePhotoOperatorActivityKind;

/** Снимок состояния детектора. */
export type OperatorActivitySnapshot = {
  /** Когда была последняя активность (unix-мс). `0` — активности не было ни разу. */
  lastActivityAt: number;
  /** Чем была последняя активность. */
  lastActivityKind: OperatorActivityKind | null;
  /** Порог простоя: столько тишины считается «оператор отошёл» (мс). */
  idleMs: number;
};

/** Ответ ожидания простоя: оператор отошёл. */
export type OperatorIdleWaitResult = {
  /** Сколько простоя было в момент, когда признали оператора отошедшим (мс). */
  idleMs: number;
  /** Когда это случилось (unix-мс). */
  at: number;
  /** Сколько пришлось ждать (мс). */
  waitedMs: number;
};

/**
 * Тип ввода Electron → вид активности оператора.
 *
 * `mouseMove` и всё прочее — НЕ активность: движение мыши отдельно отмечено
 * заказчиком как непригодный сигнал.
 */
export function operatorActivityKindForInput(inputType: string): OperatorActivityKind | null {
  switch (inputType) {
    case 'keyDown':
    case 'rawKeyDown':
    case 'char':
      return 'keyboard';
    case 'mouseDown':
    case 'mouseUp':
      return 'pointer';
    case 'mouseWheel':
      return 'wheel';
    default:
      return null;
  }
}

/** Спать, не удерживая процесс. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Детектор активности оператора.
 *
 * Держит «когда оператор последний раз что-то делал в программе» и умеет ждать
 * простоя: `waitUntilIdle` возвращается, когда тишина продержалась дольше порога.
 */
export class OperatorActivityTracker {
  private readonly nowFn: () => number;
  private readonly startedAt: number;
  private idleMsValue: number;
  private lastAt = 0;
  private lastKind: OperatorActivityKind | null = null;

  constructor(options: { now?: () => number; idleMs?: number } = {}) {
    this.nowFn = options.now ?? (() => Date.now());
    this.startedAt = this.nowFn();
    this.idleMsValue = options.idleMs ?? ENGINE_PHOTO_COLLECT_IDLE_MS_DEFAULT;
  }

  /** Порог простоя: столько тишины считается «оператор отошёл» (мс). */
  get idleMs(): number {
    return this.idleMsValue;
  }

  /** Сменить порог простоя (владелец настроил — детектор должен знать). */
  setIdleMs(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.idleMsValue = Math.round(ms);
  }

  /** Отметить активность оператора. */
  mark(kind: OperatorActivityKind, at?: number): void {
    this.lastAt = at ?? this.nowFn();
    this.lastKind = kind;
  }

  /** Снимок состояния. */
  snapshot(): OperatorActivitySnapshot {
    return {
      lastActivityAt: this.lastAt,
      lastActivityKind: this.lastKind,
      idleMs: this.idleMsValue,
    };
  }

  /**
   * Сколько тишины накопилось (мс).
   *
   * Активности не было ни разу — простой считаем от запуска программы: оператор
   * в программе пока не работал.
   */
  idleFor(now?: number): number {
    const at = now ?? this.nowFn();
    const from = this.lastAt > 0 ? this.lastAt : this.startedAt;
    return Math.max(0, at - from);
  }

  /** Оператор отошёл (тишина длиннее порога)? */
  isIdle(now?: number): boolean {
    return this.idleFor(now) >= this.idleMsValue;
  }

  /**
   * Ждать простоя оператора.
   *
   * Возвращается, когда тишина продержалась дольше порога. Если порог сменили
   * или часы program's ушли, ждать пересчитывается — ожидание не «залипает».
   */
  async waitUntilIdle(
    options: { signal?: AbortSignal; maxWaitMs?: number } = {},
  ): Promise<OperatorIdleWaitResult> {
    const startedAt = this.nowFn();
    for (;;) {
      const now = this.nowFn();
      if (this.isIdle(now)) {
        return { idleMs: this.idleFor(now), at: now, waitedMs: now - startedAt };
      }
      if (options.signal?.aborted) throw new Error('ожидание простоя оператора прервано');
      if (options.maxWaitMs != null && now - startedAt >= options.maxWaitMs) {
        throw new Error('ожидание простоя оператора дольше отведённого');
      }
      // Спим до ожидаемого момента простоя, но не дольше минуты: вдруг порог
      // сменили или часы ушли.
      const from = this.lastAt > 0 ? this.lastAt : this.startedAt;
      const remaining = from + this.idleMsValue - now;
      await sleep(Math.min(Math.max(50, remaining), 60_000));
    }
  }
}

/**
 * Детектор на эту машину — один на программу.
 *
 * Читает его тот, кому надо знать «оператор сейчас в программе или нет»:
 * автозакачка фотографий двигателей.
 */
export const operatorActivity = new OperatorActivityTracker();

/**
 * Подключить детектор к окнам программы.
 *
 * `before-input-event` ловит ввод оператора в окне программы; `browser-window-focus`
 * — что оператор вернулся к программе. Фокус при САМОМ запуске программы
 * активностью не считается (иначе первый проход закачки сдвинулся бы на порог
 * простоя): фокус ловим только после того, как окно уже теряло фокус.
 */
export function installOperatorActivityWatch(tracker: OperatorActivityTracker = operatorActivity): () => void {
  let wasBlurred = false;

  const onWindowBlur = () => {
    wasBlurred = true;
  };
  const onWindowFocus = () => {
    if (!wasBlurred) return;
    wasBlurred = false;
    tracker.mark('focus');
  };

  const onWebContentsCreated = (_event: unknown, contents: WebContents) => {
    contents.on('before-input-event', (_e, input) => {
      // `input.type` — это тип ввода Chromium: «keyDown», «rawKeyDown», «char»,
      // «mouseDown», «mouseUp», «mouseMove», «mouseWheel».
      const kind = operatorActivityKindForInput(String(input?.type ?? ''));
      if (kind) tracker.mark(kind);
    });
    contents.on('did-navigate-in-page', () => tracker.mark('navigation'));
  };

  app.on('browser-window-blur', onWindowBlur);
  app.on('browser-window-focus', onWindowFocus);
  app.on('web-contents-created', onWebContentsCreated);

  return () => {
    app.off('browser-window-blur', onWindowBlur);
    app.off('browser-window-focus', onWindowFocus);
    app.off('web-contents-created', onWebContentsCreated);
  };
}
