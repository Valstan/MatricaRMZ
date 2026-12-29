import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_VALENTINKI_SETTINGS } from '@matricarmz/shared';

import {
  VALENTINKI_DEFAULT_SETTINGS,
  VALENTINKI_WIDGET_DEFAULTS,
  hasValentinkiEntry,
  normalizeWidgetColor,
  parseValentinkiSettings,
  parseValentinkiWidgetAppearance,
  setValentinkiSettings,
  valentinkiDefaultEntries,
  valentinkiSettingsEntries,
  valentinkiWidgetVariantEntries,
  writeValentinkiSettingsFile,
  widgetFloorColor,
} from './valentinkiSettings.js';

/**
 * Настройки «Валентинок» — файл самой программы (заказ владельца 07.12.2026).
 *
 * Проверяются две вещи, которые легко разъехаться:
 *  * чтение — значения читаются из СЕКЦИЙ и КЛЮЧЕЙ программы (`[app] widget`, `[festive] neon`);
 *  * запись — пишем только свои ключи, чужие строки файла остаются байт в байт.
 *
 * Формат файла взят с живой машины (PC79, 07.12.2026): секции `[app] [widget] [festive] [meta]`,
 * строки `ключ=значение`, переводы строк LF, BOM нет.
 */

const REAL_FILE = [
  '[app]',
  'focus=1',
  'widget=1',
  'autostart=1',
  'legacyCleaned=1',
  '',
  '[widget]',
  'font=Segoe UI',
  'size=25',
  'variant=2',
  'width=200',
  '',
  '[festive]',
  'mode=on',
  'border=0',
  'neon=0',
  'neonmode=auto',
  'fireworks=1',
  'fwinterval=15',
  'fwduration=30',
  'fwtempo=3',
  'fwsize=random',
  'fwpalette=festive',
  'fwtype=sphere',
  'fwbrightness=150',
  'fwrandom=1',
  'fwsame=0',
  '',
  '[meta]',
  'schema=6',
  '',
].join('\n');

describe('настройки «Валентинок»: чтение файла программы', () => {
  it('читаются из своих секций и ключей', () => {
    const settings = parseValentinkiSettings(REAL_FILE);
    expect(settings.calendarWidget).toBe(true);
    expect(settings.neonEdges).toBe(false);
    expect(settings.fireworks).toBe(true);
    expect(settings.fireworksIntervalMinutes).toBe(15);
    expect(settings.fireworksRandom).toBe(true);
    expect(settings.fireworksRepeatSame).toBe(false);
  });

  it('нет файла — дефолты самой программы, а не наши', () => {
    const settings = parseValentinkiSettings('');
    expect(settings).toEqual(DEFAULT_VALENTINKI_SETTINGS);
    // У программы интервал по умолчанию 15 минут, а не полчаса — и «рандом» выключен.
    expect(DEFAULT_VALENTINKI_SETTINGS.fireworksIntervalMinutes).toBe(15);
    expect(DEFAULT_VALENTINKI_SETTINGS.fireworksRandom).toBe(false);
  });

  it('«выключено» в интервале читается как ноль', () => {
    const settings = parseValentinkiSettings('[festive]\nfwinterval=off\n');
    expect(settings.fireworksIntervalMinutes).toBe(0);
  });

  it('настройки салюта читаются из файла как значения, а не как номера в списке', () => {
    // `fwduration=30` — это тридцать секунд, а не третий вариант из четырёх;
    // `fwtempo=1` — один взрыв в секунду, а не первый пункт списка.
    const text = [
      '[festive]',
      'fireworks=1',
      'fwduration=30',
      'fwtempo=1',
      'fwsize=large',
      'fwpalette=cool',
      'fwtype=willow',
      'fwbrightness=150',
      '',
    ].join('\n');
    const settings = parseValentinkiSettings(text);
    expect(settings.fireworksDurationSeconds).toBe(30);
    expect(settings.fireworksTempo).toBe(1);
    expect(settings.fireworksSize).toBe(2);
    expect(settings.fireworksPalette).toBe(1);
    expect(settings.fireworksType).toBe(2);
    expect(settings.fireworksBrightness).toBe(1.5);
  });

  it('незнакомые значения салюта берут умолчание программы', () => {
    const text =
      '[festive]\nfwduration=7\nfwtempo=9\nfwsize=огромный\nfwpalette=серая\nfwtype=шар\nfwbrightness=900\n';
    const settings = parseValentinkiSettings(text);
    expect(settings.fireworksDurationSeconds).toBe(DEFAULT_VALENTINKI_SETTINGS.fireworksDurationSeconds);
    expect(settings.fireworksTempo).toBe(DEFAULT_VALENTINKI_SETTINGS.fireworksTempo);
    expect(settings.fireworksSize).toBe(DEFAULT_VALENTINKI_SETTINGS.fireworksSize);
    expect(settings.fireworksPalette).toBe(DEFAULT_VALENTINKI_SETTINGS.fireworksPalette);
    expect(settings.fireworksType).toBe(DEFAULT_VALENTINKI_SETTINGS.fireworksType);
    expect(settings.fireworksBrightness).toBe(DEFAULT_VALENTINKI_SETTINGS.fireworksBrightness);
  });

  it('рисунок неона читается из файла', () => {
    expect(parseValentinkiSettings('[festive]\nneonmode=theater\n').neonMode).toBe('theater');
    // Нет ключа — умолчание программы.
    expect(parseValentinkiSettings('[festive]\nneon=1\n').neonMode).toBe(DEFAULT_VALENTINKI_SETTINGS.neonMode);
  });
});

describe('настройки «Валентинок»: запись в файл программы', () => {
  it('writeValentinkiSettingsFile пишет целевой ключ и не трогает остальные строки', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'valentinki-settings-'));
    try {
      const path = join(dir, 'settings.ini');
      writeFileSync(path, REAL_FILE, 'utf8');
      const result = await writeValentinkiSettingsFile(path, { neonEdges: true, fireworksDurationSeconds: 5 });
      expect(result.ok).toBe(true);
      const written = readFileSync(path, 'utf8');
      expect(written).toContain('neon=1');
      expect(written).toContain('fwduration=5');
      expect(written).toContain('font=Segoe UI');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('тумблер пишет свой ключ в свою секцию', () => {
    const text = setValentinkiSettings(REAL_FILE, { neonEdges: true });
    expect(text).toContain('neon=1');
    // Ключ в своей секции, а не в чужой: `widget` — в `[app]`.
    expect(text).toContain('[app]');
    expect(text).toContain('widget=1');
  });

  it('прежнее значение заменяется, а не дублируется', () => {
    const text = setValentinkiSettings(REAL_FILE, { fireworks: false });
    expect(text).toContain('fireworks=0');
    expect(text.match(/^fireworks=/gm)?.length).toBe(1);
  });

  it('остальные строки файла не меняются', () => {
    const text = setValentinkiSettings(REAL_FILE, { calendarWidget: false });
    expect(text).toContain('font=Segoe UI');
    expect(text).toContain('variant=2');
    expect(text).toContain('schema=6');
    expect(text).toContain('fwpalette=festive');
    expect(text).toContain('focus=1');
  });

  it('секции нет — она дописывается', () => {
    const text = setValentinkiSettings('[app]\nwidget=1\n', { fireworks: true });
    expect(text).toContain('[festive]');
    expect(text).toContain('fireworks=1');
  });

  it('интервал пишется числом, «выключено» — словом off', () => {
    expect(setValentinkiSettings(REAL_FILE, { fireworksIntervalMinutes: 30 })).toContain('fwinterval=30');
    expect(setValentinkiSettings(REAL_FILE, { fireworksIntervalMinutes: 0 })).toContain('fwinterval=off');
  });

  it('длительность салюта пишется секундами; недопустимое значение не трогает файл', () => {
    expect(setValentinkiSettings(REAL_FILE, { fireworksDurationSeconds: 5 })).toContain('fwduration=5');
    expect(setValentinkiSettings(REAL_FILE, { fireworksDurationSeconds: 7 })).toContain('fwduration=30');
  });

  it('«рандомизировать всё» тянет за собой случайный размер взрыва', () => {
    const text = setValentinkiSettings(REAL_FILE, { fireworksRandom: true });
    expect(text).toContain('fwrandom=1');
    expect(text).toContain('fwsize=random');
  });
});

describe('настройки «Валентинок»: состав по умолчанию', () => {
  it('дефолт владельца: календарь РМЗ, неоновые нитки, случайные фейерверки раз в полчаса', () => {
    expect(VALENTINKI_DEFAULT_SETTINGS.calendarWidget).toBe(true);
    expect(VALENTINKI_DEFAULT_SETTINGS.neonEdges).toBe(true);
    expect(VALENTINKI_DEFAULT_SETTINGS.fireworks).toBe(true);
    expect(VALENTINKI_DEFAULT_SETTINGS.fireworksIntervalMinutes).toBe(30);
    expect(VALENTINKI_DEFAULT_SETTINGS.fireworksRandom).toBe(true);
    expect(VALENTINKI_DEFAULT_SETTINGS.fireworksRepeatSame).toBe(false);
  });

  it('дефолт пишет только недостающие ключи — выбор оператора не перебивается', () => {
    const text = '[app]\nwidget=0\n\n[festive]\nneon=0\n';
    const entries = valentinkiDefaultEntries(text, { neonMode: 'auto' });
    const keys = entries.map((e) => `${e.section}:${e.key}`);
    expect(keys).toContain('festive:neonmode');
    // Оператор выключил — его выбор: не трогаем (значение отличается от дефолта программы).
    expect(keys).not.toContain('app:widget');
    expect(keys).not.toContain('festive:neon');
    // Недостающие ключи фейерверков — дополняем.
    expect(keys).toContain('festive:fwinterval');
    expect(keys).toContain('festive:fwrandom');
  });

  it('значение, совпадающее с дефолтом программы, — это «никто не менял»: дефолт ставим', () => {
    // Программа пишет в файл ВСЕ свои ключи, и «ключ есть» ещё не значит «оператор выбрал».
    // Программа сама записала свой интервал 15 минут — по заказу владельца там должен быть
    // получасовой, и рандом — включён.
    const text = '[app]\nwidget=1\n\n[festive]\nneon=1\nfireworks=1\nfwinterval=15\nfwrandom=0\nfwsame=0\n';
    const entries = valentinkiDefaultEntries(text, { neonMode: 'auto' });
    const values = new Map(entries.map((e) => [`${e.section}:${e.key}`, e.value]));
    expect(values.get('festive:fwinterval')).toBe('30');
    expect(values.get('festive:fwrandom')).toBe('1');
  });

  it('выбранный оператором интервал не перебивается дефолтом', () => {
    const text = '[festive]\nfireworks=1\nfwinterval=60\n';
    const entries = valentinkiDefaultEntries(text, { neonMode: 'auto' });
    const keys = entries.map((e) => `${e.section}:${e.key}`);
    expect(keys).not.toContain('festive:fwinterval');
  });

  it('наличие ключа в файле проверяется по своей секции', () => {
    expect(hasValentinkiEntry(REAL_FILE, 'festive', 'neon')).toBe(true);
    expect(hasValentinkiEntry(REAL_FILE, 'app', 'neon')).toBe(false);
  });
});

describe('настройки «Валентинок»: что именно клиент пишет', () => {
  it('в наборе настроек только свои ключи — чужие не трогаем', () => {
    const entries = valentinkiSettingsEntries({
      calendarWidget: true,
      neonEdges: true,
      fireworks: true,
      fireworksIntervalMinutes: 30,
      fireworksRandom: true,
      fireworksRepeatSame: false,
    });
    const keys = entries.map((e) => `${e.section}:${e.key}`);
    expect(keys).toEqual(
      expect.arrayContaining([
        'app:widget',
        'festive:neon',
        'festive:fireworks',
        'festive:fwinterval',
        'festive:fwrandom',
        'festive:fwsame',
      ]),
    );
    // Ничего «лишнего»: шрифт, цвета этажей и режим ленты — не наши.
    expect(keys.some((k) => k.endsWith(':font') || k.endsWith(':fg1') || k.endsWith(':variant'))).toBe(false);
  });
});

/**
 * Внешний вид виджета «Календарь РМЗ» — секция `[widget]` того же файла программы.
 *
 * Нативный оверлей рисует те же три этажа теми же цветами, поэтому важно повторить
 * поведение виджета, а не «красиво по-своему»: умолчания — программные, невалидное
 * значение откатывается на общий цвет, а не на умолчание этажа.
 */
describe('внешний вид виджета «Календарь РМЗ»', () => {
  it('пустой файл — умолчания программы', () => {
    expect(parseValentinkiWidgetAppearance('')).toEqual(VALENTINKI_WIDGET_DEFAULTS);
  });

  it('читает секцию [widget] и не путает её с одноимённым ключом [app]', () => {
    const text = '[app]\nwidget=1\n\n[widget]\nfont=Consolas\nsize=25\nvariant=2\nwidth=260\nbold=1\n';
    const a = parseValentinkiWidgetAppearance(text);
    expect(a.font).toBe('Consolas');
    expect(a.size).toBe(25);
    expect(a.width).toBe(260);
    expect(a.bold).toBe(true);
  });

  it('значения вне границ программы игнорируются', () => {
    const text = '[widget]\nwidth=9000\nsize=2\nvariant=7\n';
    const a = parseValentinkiWidgetAppearance(text);
    expect(a.width).toBe(VALENTINKI_WIDGET_DEFAULTS.width);
    expect(a.size).toBe(VALENTINKI_WIDGET_DEFAULTS.size);
    expect(a.variant).toBe(2);
  });

  it('цвета этажей берутся из файла, короткий hex разворачивается', () => {
    const text = '[widget]\nfg1=#abc\nfg2=ff0000\n';
    const a = parseValentinkiWidgetAppearance(text);
    expect(a.fg1).toBe('#AABBCC');
    expect(a.fg2).toBe('#FF0000');
    // Ключа нет — умолчание программы.
    expect(a.fg3).toBe(VALENTINKI_WIDGET_DEFAULTS.fg3);
  });

  it('не-hex цвет считается пустым: откат на общий цвет, потом на тему', () => {
    const text = '[widget]\nfg=red\nfg1=lavender\n';
    const a = parseValentinkiWidgetAppearance(text);
    expect(a.fg1).toBe('');
    expect(a.fg).toBe('');
    expect(widgetFloorColor(a, 1, '#202020')).toBe('#202020');
  });

  it('цвет этажа важнее общего цвета; отсутствующий ключ — умолчание этажа', () => {
    const text = '[widget]\nfg=#111111\nfg2=#FFFF00\n';
    const a = parseValentinkiWidgetAppearance(text);
    expect(widgetFloorColor(a, 2, '#202020')).toBe('#FFFF00');
    // Ключа fg3 в файле нет — виджет рисует умолчание этажа, а не общий цвет:
    // общий цвет вступает только когда значение этажа есть, но невалидно.
    expect(widgetFloorColor(a, 3, '#202020')).toBe(VALENTINKI_WIDGET_DEFAULTS.fg3);
  });

  it('normalizeWidgetColor понимает hex с решёткой и без, остальное отвергает', () => {
    expect(normalizeWidgetColor('#9BE8B4')).toBe('#9BE8B4');
    expect(normalizeWidgetColor('9be8b4')).toBe('#9BE8B4');
    expect(normalizeWidgetColor('#abc')).toBe('#AABBCC');
    expect(normalizeWidgetColor('red')).toBeNull();
    expect(normalizeWidgetColor('')).toBeNull();
    expect(normalizeWidgetColor(undefined)).toBeNull();
  });
});

describe('дефолт вида виджета — три этажа (решение владельца 29.12.2026)', () => {
  it('однострочный вид переводится на три этажа', () => {
    const entries = valentinkiWidgetVariantEntries('[widget]\nvariant=1\nfg=#111111\n');
    expect(entries).toEqual([{ section: 'widget', key: 'variant', value: '2' }]);
  });

  it('отсутствующий вид тоже становится трёхэтажным', () => {
    expect(valentinkiWidgetVariantEntries('[widget]\nfg=#111111\n')).toEqual([
      { section: 'widget', key: 'variant', value: '2' },
    ]);
  });

  it('уже трёхэтажный вид не трогаем', () => {
    expect(valentinkiWidgetVariantEntries('[widget]\nvariant=2\n')).toEqual([]);
  });
});
