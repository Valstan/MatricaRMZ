import type { ValentinkiReleaseInfo, ValentinkiSettings, ValentinkiState } from '../ipc/types.js';

/**
 * Состояние «Валентинок» — приведение ответа канала к честному виду.
 *
 * Зачем отдельный модуль: renderer у десктопа и у планшета ОДИН (промт КАРМАНА #142),
 * а канал `clientOps:valentinki:status` на планшете не заведён — мост отвечает отказом
 * `{ ok: false, error: «канал не заведён на планшете: … — <причина>» }`. Без приведения
 * рендерер читал бы у такого ответа `installed === undefined` и обещал оператору
 * «поставится из поставки клиента» — а на планшете этого не бывает никогда.
 *
 * Правило простое: ответ с признаком состояния — состояние и есть; отказ — честное
 * «недоступно» с причиной из текста отказа.
 */

/** Ответ моста об отказе: `{ ok: false, error }`. */
type Refusal = { ok: false; error: string };

function isRefusal(raw: unknown): raw is Refusal {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as { ok?: unknown; error?: unknown };
  return r.ok === false && typeof r.error === 'string';
}

function isState(raw: unknown): raw is ValentinkiState {
  if (!raw || typeof raw !== 'object') return false;
  return typeof (raw as { installed?: unknown }).installed === 'boolean';
}

/**
 * Причина из текста отказа моста: «канал не заведён на планшете: <канал> — <причина>».
 * Причина — хвост после тире; если тира нет, берём текст как есть.
 */
export function valentinkiRefusalReason(error: string): string {
  const text = error.trim();
  const dash = text.lastIndexOf('—');
  if (dash >= 0 && dash + 1 < text.length) return text.slice(dash + 1).trim();
  const ascii = text.lastIndexOf('-');
  if (ascii >= 0 && ascii + 1 < text.length) return text.slice(ascii + 1).trim();
  return text;
}

/**
 * Интервалы запуска фейерверков, которые понимает программа «Валентинки».
 *
 * Список из её кода (`FireworkModes.IntervalNames`): 15, 30, 60, 90, 120 минут. Значение
 * «выключено» — это 0 в настройках клиента («off» в файле программы).
 */
export const VALENTINKI_FIREWORK_INTERVALS = [15, 30, 60, 90, 120] as const;

/**
 * Настройки оформления по умолчанию — на случай ответа без них (планшет, старая сборка).
 *
 * Значения — дефолты программы «Валентинки» (`ValentinkiDefaults.cs`, `FireworkModes.cs`):
 * «Календарь РМЗ» и неоновые нитки включены, фейерверки включены, интервал 15 минут,
 * «рандомизировать всё» выключено.
 */
export const DEFAULT_VALENTINKI_SETTINGS: ValentinkiSettings = {
  calendarWidget: true,
  neonEdges: true,
  fireworks: true,
  fireworksIntervalMinutes: 15,
  fireworksRandom: false,
  fireworksRepeatSame: false,
};

/** Что известно о релизах «Валентинок», когда проверка не делалась. */
export const EMPTY_VALENTINKI_RELEASE: ValentinkiReleaseInfo = {
  publishedVersion: '',
  updateAvailable: false,
  checkedAt: '',
  error: '',
};

/** Честное состояние «здесь украшать нечего». */
export function unavailableValentinkiState(reason: string): ValentinkiState {
  return {
    installed: false,
    running: false,
    exePath: '',
    installDir: '',
    supplyAvailable: false,
    supplyVersion: '',
    installedVersion: '',
    autoNeonSupported: false,
    unavailable: true,
    unavailableReason: reason,
    settings: { ...DEFAULT_VALENTINKI_SETTINGS },
    release: { ...EMPTY_VALENTINKI_RELEASE },
  };
}

/**
 * Привести ответ канала к состоянию.
 *
 * - Ответ-состояние — возвращаем как есть (с честным `unavailable: false`).
 * - Отказ моста (планшет) — честное «недоступно» с причиной.
 * - Мусор вместо ответа — «недоступно» с внятной причиной, а не «состояние неизвестно».
 */
export function normalizeValentinkiState(raw: unknown): ValentinkiState {
  if (isState(raw)) {
    const settings = (raw as { settings?: Partial<ValentinkiSettings> }).settings ?? {};
    const release = (raw as { release?: Partial<ValentinkiReleaseInfo> }).release ?? {};
    return {
      ...raw,
      autoNeonSupported: raw.autoNeonSupported === true,
      unavailable: raw.unavailable === true,
      unavailableReason: typeof raw.unavailableReason === 'string' ? raw.unavailableReason : '',
      // Настройки и сведения о релизах могут не прийти (старая сборка, отказ моста) —
      // тогда показываем честные умолчания, а не «undefined» в интерфейсе.
      settings: { ...DEFAULT_VALENTINKI_SETTINGS, ...settings },
      release: { ...EMPTY_VALENTINKI_RELEASE, ...release },
    };
  }
  if (isRefusal(raw)) {
    return unavailableValentinkiState(valentinkiRefusalReason(raw.error));
  }
  return unavailableValentinkiState('клиент не ответил, что с праздничным оформлением');
}
