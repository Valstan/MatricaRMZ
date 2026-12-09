import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { ValentinkiSettings } from '@matricarmz/shared';
import { VALENTINKI_FIREWORK_INTERVALS } from '@matricarmz/shared';

/** Настройки оформления — тип общий с рендером (`@matricarmz/shared`). */
export type { ValentinkiSettings };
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
};

/**
 * Дефолты **самой программы** —fallback, когда файла настроек ещё нет.
 *
 * Их не надо дублировать: они уже внутри программы. Значения взяты из её кода
 * (`ValentinkiDefaults.cs`: `DateWidget=true`, `FestiveNeon=true`, `FestiveFireworks=true`;
 * `FireworkModes.cs`: `DefaultInterval="15"`, «рандомизировать всё» выключено).
 */
export const VALENTINKI_PROGRAM_DEFAULTS: ValentinkiSettings = {
  calendarWidget: true,
  neonEdges: true,
  fireworks: true,
  fireworksIntervalMinutes: 15,
  fireworksRandom: false,
  fireworksRepeatSame: false,
};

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
  const d = VALENTINKI_PROGRAM_DEFAULTS;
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
  };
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
 * Правило выбора (важно: файл настроек пишет сама программа, и в нём есть ВСЕ её ключи —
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
 * Режим неоновой ленты — исключение: это **наш** ключ, и мы его ставим (он отличается от
 * дефолта программы — «Волны» вместо «Автоматически (смена раз в минуту)»).
 */
export function valentinkiDefaultEntries(text: string, opts: { neonMode: string }): ValentinkiEntry[] {
  const entries: ValentinkiEntry[] = [
    { section: SECTION_FESTIVE, key: KEY_NEONMODE, value: opts.neonMode },
  ];
  const d = VALENTINKI_DEFAULT_SETTINGS;
  const p = VALENTINKI_PROGRAM_DEFAULTS;
  const candidates: Array<ValentinkiEntry & { programDefault: string }> = [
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
    if (!existsSync(path)) return { ...VALENTINKI_PROGRAM_DEFAULTS };
    return parseValentinkiSettings(readFileSync(path).toString('latin1'));
  } catch {
    return { ...VALENTINKI_PROGRAM_DEFAULTS };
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
