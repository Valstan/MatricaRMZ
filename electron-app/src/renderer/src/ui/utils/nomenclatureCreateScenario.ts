import type { PromptTextOptions } from '../components/ConfirmContext.js';
import type { NomenclatureCreateConfig } from '../pages/nomenclatureDirectoryPresets.js';
import { subscribeLiveDataPulse, type LiveDataPulse } from '../services/liveDataService.js';

import {
  createNomenclatureLineFromPreset,
  type CreateNomenclatureLineFromPresetResult,
} from './createWarehouseNomenclatureFromDirectory.js';
import { promptNomenclatureArticle } from './promptNomenclatureArticle.js';

/**
 * ЕДИНЫЙ сценарий создания позиции номенклатуры (промт КАРМАНА #494).
 *
 * До этой правки один и тот же сценарий «спросить артикул → создать → перечитать →
 * открыть» был написан в шести местах (страница номенклатуры, справочник по видам,
 * карточка складского документа, карточка заявки на поставку, карточка инструмента,
 * карточка прочих справочников), и в шести местах он вёл себя по-разному: где-то с
 * `try/catch`, где-то без; где-то с индикатором «Создаём…», где-то без; в карточке
 * прочих справочников — цикл из четырёх попыток с принудительным прогоном синка.
 *
 * Здесь — одна реализация. Отличия мест (вид позиции, обработчик результата, свой
 * обработчик записи) передаются параметрами.
 *
 * ПРАВИЛА, которые сценарий держит (и которые раньше держались на честном слове):
 *
 *  1. **Ответ на запись не ждёт прогона синка вечно.** У ответа есть потолок
 *     (`NOMENCLATURE_WRITE_TIMEOUT_MS`); по его истечении оператор получает понятный
 *     текст («позиция записана, список обновится позже»), а интерфейс разблокирован.
 *  2. **Интерфейс разблокируется всегда.** Флаг «Создаём…» снимается в `finally` —
 *     в том числе когда перечитывание списка не удалось. Иначе кнопка «Добавить
 *     позицию» оставалась в состоянии «Создаём…» и вторая позиция была невозможна.
 *  3. **Создание и перечитывание списка — разные шаги.** Создание возвращает
 *     управление оператору сразу, а список догоняет запись сам (см.
 *     `catchUpNomenclatureList`): перечитывание идёт по импульсам синка, а не
 *     виснет в ожидании.
 *  4. **Ошибка доходит до оператора текстом**, а не молчанием.
 */

/** Потолок ожидания ответа на запись позиции, мс. */
export const NOMENCLATURE_WRITE_TIMEOUT_MS = 45_000;
/** Окно догоняющего перечитывания списка после записи, мс. */
export const NOMENCLATURE_LIST_CATCHUP_TIMEOUT_MS = 20_000;
/** Подстраховка догоняющего перечитывания, если импульса синка не было, мс. */
export const NOMENCLATURE_LIST_CATCHUP_FALLBACK_MS = 5_000;
/**
 * Потолок перечитываний в догоняющем цикле: список номенклатуры читается постранично,
 * и десяток полных перечитываний в фоне — уже работа, заметная оператору.
 */
export const NOMENCLATURE_LIST_CATCHUP_MAX_READS = 8;

/** Текст, который оператор видит, когда ответ на запись не дождались. */
export const NOMENCLATURE_WRITE_PENDING_MESSAGE = 'Позиция записана, список обновится позже.';

export type NomenclatureCreateOutcome =
  /** Позиция создана. */
  | { kind: 'created'; nomenclatureId: string; sourceId: string | null }
  /** Дубль: оператору открыта существующая карточка. */
  | { kind: 'duplicate'; nomenclatureId: string; message: string }
  /** Оператор отменил создание (диалог артикула закрыт без ответа). */
  | { kind: 'cancelled' }
  /** Запись не удалась — текст причины уже показан оператору. */
  | { kind: 'error'; message: string }
  /** Ответ не пришёл в потолок: запись ушла, список догонит позже. */
  | { kind: 'pending'; message: string };

/** Создание позиции: по умолчанию — каталог номенклатуры. */
export type NomenclatureCreateRunner = (args: {
  directoryKind: string;
  createConfig: NomenclatureCreateConfig;
  displayName: string;
  article: string;
}) => Promise<CreateNomenclatureLineFromPresetResult>;

export type NomenclatureCreateScenarioArgs = {
  /** Диалог ввода строки (артикула) — из ConfirmContext. Нужен, только если спрашиваем артикул. */
  promptText?: (opts: PromptTextOptions) => Promise<string | null>;
  /** Вид позиции ('part', 'tool', 'good', …). */
  directoryKind: string;
  createConfig: NomenclatureCreateConfig;
  /** Название создаваемой позиции (и текст вопроса об артикуле). */
  displayName: string;
  /** Свой обработчик записи (карточка документа, карточка инструмента, …). */
  create?: NomenclatureCreateRunner;
  /** Спрашивать ли артикул у оператора (по умолчанию — да). */
  askArticle?: boolean;
  /** Готовый артикул, когда вопрос не задаётся. */
  article?: string;
  /** Перечитывание списка: догоняет запись. */
  refresh?: () => Promise<void> | void;
  /** Признак, что позиция видна в списке (для ранней остановки догоняющего чтения). */
  isVisible?: (nomenclatureId: string) => boolean;
  /** Открыть карточку позиции. */
  onOpen?: (id: string) => Promise<void> | void;
  /** Статус оператору (текст в строке состояния). */
  onStatus?: (text: string) => void;
  /** Индикатор «Создаём…»: включается на всё время сценария. */
  onBusy?: (busy: boolean) => void;
  /** Действие места по итогу (специфика экрана). */
  onResult?: (outcome: NomenclatureCreateOutcome) => void | Promise<void>;
  /** Потолок ожидания ответа на запись (тестам — подставляется). */
  writeTimeoutMs?: number;
  /** Окно догоняющего перечитывания (тестам — подставляется). */
  listCatchUpTimeoutMs?: number;
  /** Источник импульсов синка (тестам — подставляется). */
  pulseSource?: PulseSource;
};

export type PulseSource = {
  subscribe: (listener: (pulse: LiveDataPulse) => void) => () => void;
};

const defaultPulseSource: PulseSource = {
  subscribe: (listener) => subscribeLiveDataPulse(listener),
};

export type DeadlineResult<T> =
  | { status: 'done'; value: T }
  | { status: 'timeout' }
  | { status: 'failed'; error: string };

/**
 * Потолок ожидания: промис, который не ответил за `timeoutMs`, отпускает вызывающего.
 * Ошибка промиса не вылетает наружу — она становится результатом.
 */
export async function withDeadline<T>(work: Promise<T>, timeoutMs: number): Promise<DeadlineResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ status: 'timeout' }>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'timeout' }), Math.max(0, Math.trunc(Number(timeoutMs) || 0)));
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    return await Promise.race([
      work.then(
        (value) => ({ status: 'done' as const, value }),
        (error: unknown) => ({ status: 'failed' as const, error: String(error) }),
      ),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Догоняющее перечитывание списка: позиция появляется в списке сама, без ожидания
 * оператора. Источники сигнала — импульс «синк закончился» (реплика обновилась) и
 * подстраховка по времени. Возвращает true, если позиция стала видна.
 */
export async function catchUpNomenclatureList(args: {
  refresh: () => Promise<void> | void;
  nomenclatureId?: string | null;
  isVisible?: (nomenclatureId: string) => boolean;
  timeoutMs?: number;
  fallbackIntervalMs?: number;
  maxReads?: number;
  pulseSource?: PulseSource;
}): Promise<boolean> {
  const timeoutMs = args.timeoutMs ?? NOMENCLATURE_LIST_CATCHUP_TIMEOUT_MS;
  const fallbackIntervalMs = args.fallbackIntervalMs ?? NOMENCLATURE_LIST_CATCHUP_FALLBACK_MS;
  const maxReads = Math.max(1, args.maxReads ?? NOMENCLATURE_LIST_CATCHUP_MAX_READS);
  const deadline = Date.now() + timeoutMs;
  let finished = false;
  let visible = false;
  let reads = 0;

  const attempt = async (): Promise<void> => {
    if (finished) return;
    if (reads >= maxReads) {
      finished = true;
      return;
    }
    reads += 1;
    try {
      await args.refresh();
    } catch {
      // Список не перечитался — попробуем ещё: это фоновая работа, ошибка здесь
      // operator'у ничего не должна ломать.
    }
    if (args.nomenclatureId && args.isVisible?.(args.nomenclatureId)) {
      visible = true;
      finished = true;
    }
  };

  const source = args.pulseSource ?? defaultPulseSource;
  const unsubscribe = source.subscribe(() => {
    void attempt();
  });
  const timer = setInterval(() => {
    void attempt();
  }, Math.max(250, fallbackIntervalMs));
  try {
    await attempt();
    while (!finished && Date.now() < deadline) {
      await sleep(200);
    }
  } finally {
    finished = true;
    unsubscribe();
    clearInterval(timer);
  }
  return visible;
}

/**
 * Создание позиции номенклатуры — единый сценарий для всех шести мест.
 * Возвращает итог; текст ошибки/ожидания оператору уже показан через `onStatus`.
 */
export async function runNomenclatureCreateScenario(
  args: NomenclatureCreateScenarioArgs,
): Promise<NomenclatureCreateOutcome> {
  const {
    promptText,
    directoryKind,
    createConfig,
    displayName,
    create = createNomenclatureLineFromPreset,
    askArticle = true,
    refresh,
    isVisible,
    onOpen,
    onStatus,
    onBusy,
    onResult,
    writeTimeoutMs = NOMENCLATURE_WRITE_TIMEOUT_MS,
    listCatchUpTimeoutMs = NOMENCLATURE_LIST_CATCHUP_TIMEOUT_MS,
    pulseSource,
  } = args;

  const finish = async (outcome: NomenclatureCreateOutcome): Promise<NomenclatureCreateOutcome> => {
    await onResult?.(outcome);
    return outcome;
  };

  // Индикатор «Создаём…» поднимаем ДО вопроса об артикуле: повторное нажатие
  // во время открытого диалога не должно запускать второе создание.
  onBusy?.(true);
  try {
    let article = String(args.article ?? '').trim();
    if (askArticle) {
      if (!promptText) {
        const message = 'Диалог ввода артикула недоступен';
        onStatus?.(`Ошибка: ${message}`);
        return await finish({ kind: 'error', message });
      }
      const asked = await promptNomenclatureArticle(promptText, displayName);
      if (asked === null) return await finish({ kind: 'cancelled' });
      article = asked.trim();
    }

    onStatus?.(`Создание новой позиции (${displayName})...`);
    const written = await withDeadline(
      create({ directoryKind, createConfig, displayName, article }),
      writeTimeoutMs,
    );

    if (written.status === 'timeout') {
      // Ответа нет — значит, подтверждения записи тоже нет. Оператору нужен текст,
      // а интерфейс — разблокированным: список догонит запись сам.
      onStatus?.(NOMENCLATURE_WRITE_PENDING_MESSAGE);
      if (refresh) {
        void catchUpNomenclatureList({
          refresh,
          ...(isVisible ? { isVisible } : {}),
          timeoutMs: listCatchUpTimeoutMs,
          ...(pulseSource ? { pulseSource } : {}),
        });
      }
      return await finish({ kind: 'pending', message: NOMENCLATURE_WRITE_PENDING_MESSAGE });
    }

    if (written.status === 'failed') {
      onStatus?.(`Ошибка: ${written.error}`);
      return await finish({ kind: 'error', message: written.error });
    }

    const result = written.value;
    if (!result.ok) {
      if ('duplicateNomenclatureId' in result) {
        if (refresh) await refresh();
        await onOpen?.(result.duplicateNomenclatureId);
        onStatus?.(
          `Позиция уже существовала, открыта существующая карточка (${result.duplicateNomenclatureId.slice(0, 8)}...).`,
        );
        return await finish({
          kind: 'duplicate',
          nomenclatureId: result.duplicateNomenclatureId,
          message: result.message,
        });
      }
      onStatus?.(`Ошибка: ${result.error}`);
      return await finish({ kind: 'error', message: result.error });
    }

    // Запись удалась: управление оператору — сразу. Список догоняет запись сам,
    // оператор не смотрит на «Создаём…» в ожидании перечитывания.
    onStatus?.('');
    await onOpen?.(result.nomenclatureId);
    if (refresh) {
      void catchUpNomenclatureList({
        refresh,
        nomenclatureId: result.nomenclatureId,
        ...(isVisible ? { isVisible } : {}),
        timeoutMs: listCatchUpTimeoutMs,
        ...(pulseSource ? { pulseSource } : {}),
      });
    }
    return await finish({
      kind: 'created',
      nomenclatureId: result.nomenclatureId,
      sourceId: result.sourceId ?? null,
    });
  } catch (e) {
    const message = String(e);
    onStatus?.(`Ошибка: ${message}`);
    return await finish({ kind: 'error', message });
  } finally {
    // Флаг снимается ВСЕГДА: иначе после неудачи кнопка остаётся в «Создаём…»,
    // и вторую позицию не создать без перезапуска программы.
    onBusy?.(false);
  }
}
