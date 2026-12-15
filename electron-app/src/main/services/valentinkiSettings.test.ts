import { describe, expect, it } from 'vitest';

import {
  VALENTINKI_DEFAULT_SETTINGS,
  VALENTINKI_PROGRAM_DEFAULTS,
  hasValentinkiEntry,
  parseValentinkiSettings,
  setValentinkiSettings,
  valentinkiDefaultEntries,
  valentinkiSettingsEntries,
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
    expect(settings).toEqual(VALENTINKI_PROGRAM_DEFAULTS);
    // У программы интервал по умолчанию 15 минут, а не полчаса — и «рандом» выключен.
    expect(VALENTINKI_PROGRAM_DEFAULTS.fireworksIntervalMinutes).toBe(15);
    expect(VALENTINKI_PROGRAM_DEFAULTS.fireworksRandom).toBe(false);
  });

  it('«выключено» в интервале читается как ноль', () => {
    const settings = parseValentinkiSettings('[festive]\nfwinterval=off\n');
    expect(settings.fireworksIntervalMinutes).toBe(0);
  });
});

describe('настройки «Валентинок»: запись в файл программы', () => {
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
