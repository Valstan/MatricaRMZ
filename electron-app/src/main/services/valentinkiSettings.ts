import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { ValentinkiSettings, ValentinkiWidgetAppearance } from '@matricarmz/shared';
import { DEFAULT_VALENTINKI_SETTINGS, VALENTINKI_FIREWORK_INTERVALS } from '@matricarmz/shared';

/** Настройки оформления — тип общий с рендером (`@matricarmz/shared`). */
export type { ValentinkiSettings };
/**
 * Внешний вид виджета «Календарь РМЗ» — тип общий с рендером: его читает и главный
 * процесс (разбор файла настроек), и сцена оверлея (рисование виджета).
 */
/** Интервалы запуска фейерверков — общий список с рендером. */
export { VALENTINKI_FIREWORK_INTERVALS };

/**
 * Настройки «Валентинок» — те, что оператор переключает прямо в «Матрице РМЗ».
 *
 * ГДЕ они живут: в файле **самой программы** — `%LOCALAPPDATA%\Валентинки\settings.ini`,
 * секциями `[app]` и `[festive]`. Клиент своего второго места настроек не заводит
 * (ADR-0004, п.3.1 и п.4): пишем в ЕЁ файл, ЕЁ секциями и ЕЁ ключами.
 *
 * ПОЧЕМУ ИМЕННО ТЕПЕРЬ клиент ими управляет (заказ владельца 07.12.2026): «все настройки
 * Валентинок должны быть в настройке аккаунта клиента Матрицы РМЗ, чтобы он прямо в
 * программе мог эти Валентинки настраивать». Отсюда правило: **свои ключи — пишем, чужие —
 * не трогаем**. Всё, чего клиент не знает (шрифт виджета, цвета этажей, режим ленты, кроме
 * дефолта владельца), остаётся у программы.
 *
 * Ключи и секции — те, что читает сама программа («Компик», `WinTweaks.cs`:
 * `GetBool("app", "widget", …)`, `GetString("festive", "neonmode", …)`) и утилиты оформления
 * (`FestiveSettings.cs`: `neon`, `fireworks`, `fwinterval`, `fwrandom`, `fwsame`, `fwsize`).
 * Утилиты перечитывают файл раз в секунду — значит, переключение в «Матрице РМЗ» действует
 * сразу, без перезапуска программы.
 */

/** Секция файла настроек, где живёт виджет «Календарь РМЗ». */
const SECTION_APP = 'app';
/** Секция файла настроек, где живёт праздничное оформление. */
const SECTION_FESTIVE = 'festive';
/** Секция файла настроек, где живёт внешний вид виджета «Календарь РМЗ». */
const SECTION_WIDGET = 'widget';
/** Вид виджета: 2 — три этажа (столбик), 1 — одна строка. */
const KEY_WIDGET_VARIANT = 'variant';

/** «Календарь РМЗ» (ключ программы `widget` в секции `[app]`). */
const KEY_WIDGET = 'widget';
/** Неоновые нитки по краям экрана. */
const KEY_NEON = 'neon';
/** Рисунок мигания неоновой ленты (дефолт владельца — «Автоматически»). */
const KEY_NEONMODE = 'neonmode';
/** Фейерверки — вкл/выкл. */
const KEY_FIREWORKS = 'fireworks';
/** Интервал между салютами, минут (в программе — список значений, у нас — число). */
const KEY_FWINTERVAL = 'fwinterval';
/** Размер взрыва («random» — случайный). */
const KEY_FWSIZE = 'fwsize';
/** «Рандомизировать всё»: тип, палитра, размер и яркость меняются от салюта к салюту. */
const KEY_FWRANDOM = 'fwrandom';
/** «Повторять один и тот же салют» — противоположно «рандомизировать всё». */
const KEY_FWSAME = 'fwsame';
/** Длительность салюта, секунд. */
const KEY_FWDURATION = 'fwduration';
/** Темп: взрывов в секунду. */
const KEY_FWTEMPO = 'fwtempo';
/** Палитра: 0 — тёплая, 1 — холодная, 2 — праздничная. */
const KEY_FWPALETTE = 'fwpalette';
/** Тип вспышки: 0 — кольцо, 1 — сфера, 2 — ива, 3 — осколки. */
const KEY_FWTYPE = 'fwtype';
/** Яркость салюта, в файле — проценты (40…150). */
const KEY_FWBRIGHTNESS = 'fwbrightness';

/** Интервалы, которые понимает программа (`FireworkModes.IntervalNames`) — список общий. */

/**
 * Состав по умолчанию — заказ владельца 07.12.2026:
 * «По умолчанию при обновлении программы должен быть включён виджет календарь РМЗ, и неоновые
 * нитки по краям экрана, и фейерверки рандомные… один раз в полчаса… с разными настройками».
 *
 * Накладывается ОДИН раз — при первой постановке (метка `defaultsApplied`). Выключенное
 * оператором после этого не включается заново (заказ владельца 04.12.2026).
 */
export const VALENTINKI_DEFAULT_SETTINGS: ValentinkiSettings = {
  calendarWidget: true,
  neonEdges: true,
  fireworks: true,
  fireworksIntervalMinutes: 30,
  fireworksRandom: true,
  fireworksRepeatSame: false,
  // Рисунок неоновой ленты по умолчанию у владельца — «Автоматически (смена раз в минуту)»:
  // рисунок виден глазом, а не «переливается хаотично» (запись владельца 04.12.2026).
  neonMode: 'auto',
  // Остальные настройки салюта — программные: клиент их читает (чтобы натив рисовал так
  // же, как программа), но не переключает — переключателей в «Матрице РМЗ» для них нет.
  fireworksDurationSeconds: 15,
  fireworksTempo: 3,
  fireworksSize: 1,
  fireworksPalette: 0,
  fireworksType: 1,
  fireworksBrightness: 1,
};

/**
 * Дефолты **самой программы** —fallback, когда файла настроек ещё нет.
 *
 * Их не надо дублировать: они уже внутри программы. Значения взяты из её кода
 * (`ValentinkiDefaults.cs`: `DateWidget=true`, `FestiveNeon=true`, `FestiveFireworks=true`;
 * `FireworkModes.cs`: `DefaultInterval="15"`, «рандомизировать всё» выключено).
 *
 * Набор **один на проект**: `DEFAULT_VALENTINKI_SETTINGS` в
 * `shared/src/domain/valentinkiState.ts` (его же берёт рендер). Раньше здесь был свой
 * такой же список — правка одного из двух разъезжала главный процесс и рендер.
 */
const PROGRAM_DEFAULTS = DEFAULT_VALENTINKI_SETTINGS;

/** Одна запись в файл настроек: секция, ключ, значение. */
export type ValentinkiEntry = { section: string; key: string; value: string };

/** Значение «выключено» для булевых ключей программы. */
function boolValue(value: boolean): string {
  return value ? '1' : '0';
}

/** Разобрать булево значение программы (`1`/`0`/`true`/`false`). */
function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const v = value.trim().toLowerCase();
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  return fallback;
}

/** Интервал в минутах из значения программы (`"30"` или `"off"`). */
export function parseFireworkInterval(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const v = value.trim().toLowerCase();
  if (v === 'off' || v === '0' || v === '') return 0;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

/** Значение ключа интервала для файла программы. */
export function fireworkIntervalValue(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return 'off';
  return String(Math.round(minutes));
}

/**
 * Разобрать файл настроек программы в состояние для интерфейса.
 *
 * Значения, которых в файле нет, берутся из дефолтов программы — как она сама.
 */
export function parseValentinkiSettings(text: string): ValentinkiSettings {
  const values = parseValentinkiValues(text);
  const d = PROGRAM_DEFAULTS;
  return {
    calendarWidget: parseBool(values.get(`${SECTION_APP}:${KEY_WIDGET}`), d.calendarWidget),
    neonEdges: parseBool(values.get(`${SECTION_FESTIVE}:${KEY_NEON}`), d.neonEdges),
    fireworks: parseBool(values.get(`${SECTION_FESTIVE}:${KEY_FIREWORKS}`), d.fireworks),
    fireworksIntervalMinutes: parseFireworkInterval(
      values.get(`${SECTION_FESTIVE}:${KEY_FWINTERVAL}`),
      d.fireworksIntervalMinutes,
    ),
    fireworksRandom: parseBool(values.get(`${SECTION_FESTIVE}:${KEY_FWRANDOM}`), d.fireworksRandom),
    fireworksRepeatSame: parseBool(values.get(`${SECTION_FESTIVE}:${KEY_FWSAME}`), d.fireworksRepeatSame),
    // Рисунок неоновой ленты: имя режима из файла (как его пишет программа).
    neonMode: values.get(`${SECTION_FESTIVE}:${KEY_NEONMODE}`)?.trim() || d.neonMode,
    // Остальные настройки салюта — программные: клиент читает их, чтобы натив рисовал
    // так же, как программа. Списки значений — как у неё (`FireworkModes.cs`).
    fireworksDurationSeconds: parseDurationSeconds(
      values.get(`${SECTION_FESTIVE}:${KEY_FWDURATION}`),
      d.fireworksDurationSeconds,
    ),
    fireworksTempo: parseTempoValue(values.get(`${SECTION_FESTIVE}:${KEY_FWTEMPO}`), d.fireworksTempo),
    fireworksSize: parseChoiceIndex(
      values.get(`${SECTION_FESTIVE}:${KEY_FWSIZE}`),
      ['small', 'normal', 'large', 'random'],
      d.fireworksSize,
    ),
    fireworksPalette: parseChoiceIndex(
      values.get(`${SECTION_FESTIVE}:${KEY_FWPALETTE}`),
      ['warm', 'cool', 'festive'],
      d.fireworksPalette,
    ),
    fireworksType: parseChoiceIndex(
      values.get(`${SECTION_FESTIVE}:${KEY_FWTYPE}`),
      ['ring', 'sphere', 'willow', 'shards'],
      d.fireworksType,
    ),
    fireworksBrightness: parseBrightness(values.get(`${SECTION_FESTIVE}:${KEY_FWBRIGHTNESS}`), d.fireworksBrightness),
  };
}

/**
 * Номер пункта списка по значению из файла; неизвестное — умолчание программы.
 *
 * Списки — те, что понимает сама программа: незнакомое значение она молча заменяет
 * дефолтом, и мы делаем так же.
 */
function parseChoiceIndex(value: string | undefined, names: readonly string[], fallback: number): number {
  if (value === undefined) return fallback;
  const v = value.trim().toLowerCase();
  const index = names.indexOf(v);
  return index >= 0 ? index : fallback;
}

/** Яркость салюта: в файле — проценты (40…150), у нас — доля. */
function parseBrightness(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const percent = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(percent) || percent < 40 || percent > 150) return fallback;
  return percent / 100;
}

/**
 * Длительность салюта в секундах (`FireworkModes.DurationNames`).
 *
 * Это **значение**, а не номер пункта списка: `fwduration=30` — это тридцать секунд, а не
 * третий вариант из четырёх.
 */
function parseDurationSeconds(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const v = value.trim();
  if (!['5', '10', '15', '30'].includes(v)) return fallback;
  return Number.parseInt(v, 10);
}

/**
 * Темп салюта — взрывов в секунду (`FireworkModes.TempoNames`).
 *
 * Тоже значение, а не индекс: `fwtempo=1` — это один взрыв в секунду.
 */
function parseTempoValue(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const v = value.trim();
  if (!['1', '2', '3'].includes(v)) return fallback;
  return Number.parseInt(v, 10);
}

/** Ключи файла программы: `секция:ключ` → значение. */
function parseValentinkiValues(text: string): Map<string, string> {
  const values = new Map<string, string>();
  let section = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^\[.*\]$/.test(line)) {
      section = line.slice(1, -1).trim().toLowerCase();
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    values.set(`${section}:${key}`, line.slice(eq + 1).trim());
  }
  return values;
}

/**
 * Есть ли в файле ключ (в своей секции).
 *
 * Ответ важен для дефолтов: если ключ в файле есть, там либо выбор оператора (выключил —
 * значит выключено), либо значение самой программы. И то и другое переписывать нельзя.
 */
export function hasValentinkiEntry(text: string, section: string, key: string): boolean {
  return parseValentinkiValues(text).has(`${section.toLowerCase()}:${key.toLowerCase()}`);
}

/**
 * Записи дефолтов — для тех возможностей, которые **никто не менял**.
 *
 * Правило выбора (важно: файл настроек писала прежняя программа, и в нём есть ВСЕ её ключи —
 * то есть наличие ключа ещё не значит, что оператор что-то выбрал):
 *
 *  * ключа нет — пишем дефолт владельца;
 *  * значение совпадает с дефолтом **программы** — тоже пишем: значит, этого никто не
 *    менял (программа записала своё значение по умолчанию), и по заказу владельца там должен
 *    быть наш дефолт (календарь РМЗ, неоновые нитки, случайные фейерверки раз в полчаса);
 *  * значение отличается от дефолта программы — это **выбор оператора**: не трогаем
 *    (заказ владельца 04.12.2026: «если их пользователь выключил сам — принудительно включать
 *    не надо»).
 *
 * Режим неоновой ленты — по тому же правилу: дефолт программы «Волны», наш дефолт
 * «Автоматически (смена раз в минуту)». Раньше здесь было исключение («наш ключ — мы его
 * ставим»), и оно было верно только пока оформление рисовала прежняя программа: она сама
 * затирала чужой режим дефолтом. Нативный оверлей так не делает, поэтому и выбор оператора
 * («Заливка», «Комета») переживает переход на натив.
 */
export function valentinkiDefaultEntries(text: string, opts: { neonMode: string }): ValentinkiEntry[] {
  const entries: ValentinkiEntry[] = [];
  const d = VALENTINKI_DEFAULT_SETTINGS;
  const p = PROGRAM_DEFAULTS;
  const candidates: Array<ValentinkiEntry & { programDefault: string }> = [
    {
      section: SECTION_FESTIVE,
      key: KEY_NEONMODE,
      value: opts.neonMode,
      programDefault: p.neonMode,
    },
    {
      section: SECTION_APP,
      key: KEY_WIDGET,
      value: boolValue(d.calendarWidget),
      programDefault: boolValue(p.calendarWidget),
    },
    {
      section: SECTION_FESTIVE,
      key: KEY_NEON,
      value: boolValue(d.neonEdges),
      programDefault: boolValue(p.neonEdges),
    },
    {
      section: SECTION_FESTIVE,
      key: KEY_FIREWORKS,
      value: boolValue(d.fireworks),
      programDefault: boolValue(p.fireworks),
    },
    {
      section: SECTION_FESTIVE,
      key: KEY_FWINTERVAL,
      value: fireworkIntervalValue(d.fireworksIntervalMinutes),
      programDefault: fireworkIntervalValue(p.fireworksIntervalMinutes),
    },
    {
      section: SECTION_FESTIVE,
      key: KEY_FWRANDOM,
      value: boolValue(d.fireworksRandom),
      programDefault: boolValue(p.fireworksRandom),
    },
    {
      section: SECTION_FESTIVE,
      key: KEY_FWSAME,
      value: boolValue(d.fireworksRepeatSame),
      programDefault: boolValue(p.fireworksRepeatSame),
    },
    { section: SECTION_FESTIVE, key: KEY_FWSIZE, value: 'random', programDefault: 'normal' },
  ];
  const values = parseValentinkiValues(text);
  for (const candidate of candidates) {
    const current = values.get(`${candidate.section}:${candidate.key}`);
    if (current === undefined || current.trim().toLowerCase() === candidate.programDefault.toLowerCase()) {
      entries.push({ section: candidate.section, key: candidate.key, value: candidate.value });
    }
  }
  return entries;
}

/**
 * Дефолт вида виджета: три этажа (разноцветный), а не одна строка.
 *
 * Решение владельца 29.12.2026: у всех, у кого виджет ещё однострочный или вид
 * не задан, перевести на трёхэтажный вид. Миграция одноразовая (метка
 * `widgetVariantApplied` в маркере), поэтому сознательный выбор оператора
 * обратно в одну строку после неё не перебивается.
 */
export function valentinkiWidgetVariantEntries(text: string): ValentinkiEntry[] {
  const values = parseValentinkiValues(text);
  const current = values.get(`${SECTION_WIDGET}:${KEY_WIDGET_VARIANT}`)?.trim();
  if (current === '2') return [];
  return [{ section: SECTION_WIDGET, key: KEY_WIDGET_VARIANT, value: '2' }];
}

/**
 * Записи файла для набора настроек — только те ключи, которые в наборе есть.
 *
 * «Рандомизировать всё» тянет за собой размер взрыва (`fwsize=random`): «случайный размер»
 * и «выбранный руками» спорят друг с другом, и при включённом рандоме ручной выбор не действует
 * (см. `FireworksPlan.RandomizeInPlace` у соседа).
 */
export function valentinkiSettingsEntries(patch: Partial<ValentinkiSettings>): ValentinkiEntry[] {
  const entries: ValentinkiEntry[] = [];
  if (patch.calendarWidget !== undefined) {
    entries.push({ section: SECTION_APP, key: KEY_WIDGET, value: boolValue(patch.calendarWidget) });
  }
  if (patch.neonEdges !== undefined) {
    entries.push({ section: SECTION_FESTIVE, key: KEY_NEON, value: boolValue(patch.neonEdges) });
  }
  if (patch.fireworks !== undefined) {
    entries.push({ section: SECTION_FESTIVE, key: KEY_FIREWORKS, value: boolValue(patch.fireworks) });
  }
  if (patch.fireworksIntervalMinutes !== undefined) {
    entries.push({
      section: SECTION_FESTIVE,
      key: KEY_FWINTERVAL,
      value: fireworkIntervalValue(patch.fireworksIntervalMinutes),
    });
  }
  if (patch.fireworksDurationSeconds !== undefined) {
    const duration = Math.trunc(Number(patch.fireworksDurationSeconds));
    if ([5, 10, 15, 30].includes(duration)) {
      entries.push({ section: SECTION_FESTIVE, key: KEY_FWDURATION, value: String(duration) });
    }
  }
  if (patch.fireworksRandom !== undefined) {
    entries.push({ section: SECTION_FESTIVE, key: KEY_FWRANDOM, value: boolValue(patch.fireworksRandom) });
    // Рандом включён ⇒ размер взрыва тоже случайный; выключен ⇒ оставляем как есть.
    if (patch.fireworksRandom) {
      entries.push({ section: SECTION_FESTIVE, key: KEY_FWSIZE, value: 'random' });
    }
  }
  if (patch.fireworksRepeatSame !== undefined) {
    entries.push({ section: SECTION_FESTIVE, key: KEY_FWSAME, value: boolValue(patch.fireworksRepeatSame) });
  }
  return entries;
}

/**
 * Записать значения в текст файла настроек — секция за секцией, ключ за ключом.
 *
 * Правила (их проверяет тест, а не глаз):
 *  * ключ, который уже есть в своей секции, **заменяется** — не дублируется;
 *  * ключа нет — он вставляется сразу за заголовком секции;
 *  * секции нет — она дописывается в конец файла;
 *  * **остальные строки файла не меняются ни на байт**: это файл чужой программы, и в нём
 *    есть значения, которые выбрал оператор (шрифт, цвета, режим ленты).
 *
 * Файл читается и пишется как latin1 — байт в байт: кодировку файла мы не угадываем.
 */
export function setValentinkiEntries(text: string, entries: ValentinkiEntry[]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);

  for (const entry of entries) {
    const value = `${entry.key}=${entry.value}`;
    const sectionIdx = lines.findIndex((l) => l.trim().toLowerCase() === `[${entry.section.toLowerCase()}]`);
    if (sectionIdx < 0) {
      while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') lines.pop();
      lines.push(`[${entry.section}]`, value, '');
      continue;
    }
    let sectionEnd = lines.length;
    for (let i = sectionIdx + 1; i < lines.length; i += 1) {
      if (/^\s*\[.*\]\s*$/.test(lines[i] ?? '')) {
        sectionEnd = i;
        break;
      }
    }
    let replaced = false;
    for (let i = sectionIdx + 1; i < sectionEnd; i += 1) {
      if (new RegExp(`^\\s*${entry.key}\\s*=`, 'i').test(lines[i] ?? '')) {
        lines[i] = value;
        replaced = true;
        break;
      }
    }
    if (!replaced) lines.splice(sectionIdx + 1, 0, value);
  }

  return lines.join(eol);
}

/**
 * Набор настроек в текст файла программы.
 *
 * Чистая функция (текст → текст), поэтому её и проверяют тестом.
 */
export function setValentinkiSettings(text: string, patch: Partial<ValentinkiSettings>): string {
  return setValentinkiEntries(text, valentinkiSettingsEntries(patch));
}

/** Прочитать настройки из файла программы (нет файла — дефолты программы). */
export function readValentinkiSettingsFile(path: string): ValentinkiSettings {
  try {
    if (!existsSync(path)) return { ...PROGRAM_DEFAULTS };
    return parseValentinkiSettings(readFileSync(path).toString('latin1'));
  } catch {
    return { ...PROGRAM_DEFAULTS };
  }
}

/**
 * Записать настройки в файл программы и вернуть итоговое состояние.
 *
 * Пишем файл самой программы (её секциями и её ключами) — своего места настроек у клиента
 * по-прежнему нет. Ошибка записи — не «тишина»: её видно оператору.
 */
export async function writeValentinkiSettingsFile(
  path: string,
  patch: Partial<ValentinkiSettings>,
): Promise<{ ok: true; settings: ValentinkiSettings } | { ok: false; error: string }> {
  try {
    const current = existsSync(path) ? readFileSync(path).toString('latin1') : '';
    const updated = setValentinkiSettings(current, patch);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(updated, 'latin1'));
    return { ok: true, settings: parseValentinkiSettings(updated) };
  } catch (e) {
    return { ok: false, error: `не удалось сохранить настройки оформления: ${String(e)}` };
  }
}

/* ───────────────────────── Внешний вид виджета «Календарь РМЗ» ───────────────────────── */

/**
 * Внешний вид виджета — секция `[widget]` того же файла программы.
 *
 * Зачем клиент его читает: нативный оверлей рисует те же три этажа теми же цветами, что и
 * виджет программы («Валентинки», `DateWidget.cs`), а настройки по-прежнему лежат в ЕЁ
 * файле — второго места настроек клиент не заводит.
 *
 * Ключи и умолчания — из кода программы (`DateWidget.cs:146-179`, `ValentinkiDefaults.cs:56-72`).
 * Имена цветов (`ColorTranslator.FromHtml`) в нативе не понимаем: только hex с `#` или без.
 *
 * Сам тип — в `shared/src/ipc/types.ts`: его читает и главный процесс, и сцена оверлея.
 */

/** Умолчания программы для виджета. */
export const VALENTINKI_WIDGET_DEFAULTS: ValentinkiWidgetAppearance = {
  font: 'Segoe UI',
  variant: 2,
  width: 200,
  size: 13,
  bold: false,
  fg: '#F0F0F0',
  fg1: '#9BE8B4',
  fg2: '#FFFF00',
  fg3: '#FF9AA2',
};

/** Границы значений, которые понимает виджет программы. */
const WIDGET_WIDTH_MIN = 140;
const WIDGET_WIDTH_MAX = 700;
const WIDGET_SIZE_MIN = 7;
const WIDGET_SIZE_MAX = 40;

/**
 * Привести цвет к `#RRGGBB`.
 *
 * Понимаем `#rgb`, `#rrggbb` и те же значения без решётки. Имена цветов и прочее
 * возвращаем как `null` — вызывающий код тогда откатится на резервный цвет.
 */
export function normalizeWidgetColor(value: string | undefined | null): string | null {
  if (value === undefined || value === null) return null;
  const raw = value.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return `#${raw.toUpperCase()}`;
  return null;
}

/** Целое число из значения ключа в границах; вне границ — `null`. */
function parseBoundedInt(value: string | undefined, min: number, max: number): number | null {
  if (value === undefined) return null;
  const n = Number.parseInt(value.trim(), 10);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

/**
 * Разобрать секцию `[widget]` в внешний вид виджета.
 *
 * Чего в файле нет — берём умолчание программы. Что есть, но не проходит валидацию
 * (нечисло, число вне границ, не-hex цвет) — считаем **пустым**: виджет в этом случае
 * откатывается на общий цвет `fg`, а если и он невалиден — на цвет темы
 * (`DateWidget.cs:733-750`). Поэтому цвет этажа здесь может прийти пустой строкой.
 */
export function parseValentinkiWidgetAppearance(text: string): ValentinkiWidgetAppearance {
  const values = parseValentinkiValues(text);
  const d = VALENTINKI_WIDGET_DEFAULTS;
  const get = (key: string) => values.get(`${SECTION_WIDGET}:${key}`);
  const variant = parseBoundedInt(get('variant'), 1, 2);
  const width = parseBoundedInt(get('width'), WIDGET_WIDTH_MIN, WIDGET_WIDTH_MAX);
  const size = parseBoundedInt(get('size'), WIDGET_SIZE_MIN, WIDGET_SIZE_MAX);
  const font = get('font')?.trim();
  /**
   * Цвет: ключа нет — умолчание программы; ключ есть, но не hex — пустая строка
   * (откат на `fg` сделает `widgetFloorColor`).
   */
  const color = (key: string, fallback: string): string => {
    const raw = get(key);
    if (raw === undefined) return fallback;
    return normalizeWidgetColor(raw) ?? '';
  };
  return {
    font: font ? font : d.font,
    variant: variant === 1 ? 1 : 2,
    width: width ?? d.width,
    size: size ?? d.size,
    bold: parseBool(get('bold'), d.bold),
    fg: color('fg', d.fg),
    fg1: color('fg1', d.fg1),
    fg2: color('fg2', d.fg2),
    fg3: color('fg3', d.fg3),
  };
}

/**
 * Цвет этажа: цвет этажа → общий `fg` → цвет темы.
 *
 * Тему передаёт вызывающий: в тёмной — светлый текст, в светлой — тёмный
 * (`DateWidget.cs:733-750`).
 */
export function widgetFloorColor(
  appearance: ValentinkiWidgetAppearance,
  floor: 1 | 2 | 3,
  themeColor: string,
): string {
  const own = normalizeWidgetColor(appearance[`fg${floor}` as const]);
  if (own) return own;
  const general = normalizeWidgetColor(appearance.fg);
  if (general) return general;
  return themeColor;
}

/**
 * Прочитать внешний вид виджета из файла программы (нет файла — умолчания программы).
 *
 * Файл читается как UTF-8: имена шрифтов и комментарии в нём могут быть кириллическими
 * (сам виджет читает его тоже как UTF-8). Для записи настроек клиент по-прежнему
 * пользуется latin1-чтением — там важно не менять ни байта.
 */
export function readValentinkiWidgetAppearance(path: string): ValentinkiWidgetAppearance {
  try {
    if (!existsSync(path)) return { ...VALENTINKI_WIDGET_DEFAULTS };
    return parseValentinkiWidgetAppearance(readFileSync(path, 'utf8'));
  } catch {
    return { ...VALENTINKI_WIDGET_DEFAULTS };
  }
}
