import type { ValentinkiSettings, ValentinkiState } from '../ipc/types.js';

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
  return typeof (raw as { running?: unknown }).running === 'boolean';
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
 * Настройки оформления по умолчанию — **на случай ответа без них** (планшет, старая сборка).
 *
 * Это дефолты **самой программы** «Валентинки» (`ValentinkiDefaults.cs`, `FireworkModes.cs`):
 * «Календарь РМЗ» и неоновые нитки включены, фейерверки включены, интервал 15 минут,
 * «рандомизировать всё» выключено.
 *
 * Единственный источник: главный процесс тоже берёт эти значения отсюда (было два одинаковых
 * набора — в `shared` и в `valentinkiSettings.ts`; правка одного разъехала бы их).
 */
export const DEFAULT_VALENTINKI_SETTINGS: ValentinkiSettings = {
  calendarWidget: true,
  neonEdges: true,
  fireworks: true,
  fireworksIntervalMinutes: 15,
  fireworksRandom: false,
  fireworksRepeatSame: false,
  // Рисунок неона по умолчанию — «Волны» (`FestiveModes.DefaultName`).
  neonMode: 'waves',
  // Фейерверки — умолчания программы (`FireworkModes.cs`): салют 15 секунд, темп
  // «празднично» (3 взрыва в секунду), размер обычный, палитра тёплая, вспышка-сфера,
  // яркость 100 %.
  fireworksDurationSeconds: 15,
  fireworksTempo: 3,
  fireworksSize: 1,
  fireworksPalette: 0,
  fireworksType: 1,
  fireworksBrightness: 1,
};

/**
 * Одна строка о состоянии оформления — для обоих мест, где она показывается.
 *
 * Раньше текст был написан дважды (в настройках аккаунта и в окне обслуживания), причём
 * формулировки разошлись: в одном месте «поставьте его кнопкой ниже», в другом — «поставьте
 * её отдельной кнопкой». Оператору это читалось как два разных предмета, а предмет один.
 *
 * Формулировка одна и годится обоим: состояние у оформления одно — нативный оверлей.
 */
export function valentinkiStateText(state: ValentinkiState | null): string {
  if (!state) return 'Состояние оформления неизвестно.';
  // Планшет: канала нет, мост отвечает отказом — обещать оформление там нельзя, её не будет.
  if (state.unavailable) return state.unavailableReason || 'На этом устройстве оформление недоступно.';
  // Решение по отдельной программе не принято — натив выключен, и это надо сказать прямо:
  // оператор видит, что оформления сейчас нет, и знает, что делать дальше.
  if (state.legacyChoice === '' && state.legacyInstalled) {
    return 'На машине стоит отдельная программа «Валентинки» — выберите: «Заменить нативным оформлением» или «Оставить отдельную программу».';
  }
  // Отдельную программу оставили: оформление ведёт она, натив выключен.
  if (state.legacyChoice === 'keep') {
    return 'Оформление ведёт отдельная программа «Валентинки» — нативное оформление выключено.';
  }
  if (state.running && state.visible) return 'Оформление работает.';
  if (state.running) return 'Оформление запущено, но сейчас скрыто.';
  return 'Оформление выключено.';
}

/** Честное состояние «здесь украшать нечего». */
export function unavailableValentinkiState(reason: string): ValentinkiState {
  return {
    running: false,
    visible: false,
    reason: 'выключено',
    legacyInstalled: false,
    legacyRunning: false,
    legacyChoice: '',
    unavailable: true,
    unavailableReason: reason,
    settings: { ...DEFAULT_VALENTINKI_SETTINGS },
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
    const legacyChoice = raw.legacyChoice;
    return {
      ...raw,
      running: raw.running === true,
      visible: raw.visible === true,
      reason: typeof raw.reason === 'string' ? raw.reason : '',
      legacyInstalled: raw.legacyInstalled === true,
      legacyRunning: raw.legacyRunning === true,
      // Решение по отдельной программе приходит одним из двух значений; пустое — значит
      // «ещё не принято» (и натив выключен).
      legacyChoice: legacyChoice === 'replace' || legacyChoice === 'keep' ? legacyChoice : '',
      unavailable: raw.unavailable === true,
      unavailableReason: typeof raw.unavailableReason === 'string' ? raw.unavailableReason : '',
      // Настройки могут не прийти (старая сборка, отказ моста) — тогда показываем честные
      // умолчания, а не «undefined» в интерфейсе.
      settings: { ...DEFAULT_VALENTINKI_SETTINGS, ...settings },
    };
  }
  if (isRefusal(raw)) {
    return unavailableValentinkiState(valentinkiRefusalReason(raw.error));
  }
  return unavailableValentinkiState('клиент не ответил, что с праздничным оформлением');
}
