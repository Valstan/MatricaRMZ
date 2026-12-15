import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// СТОРОЖ кнопки «ИИваныч» (заказ владельца 10.12.2026): имя, подсказка и
// оформление — общие, а не «у каждой страницы своё».
//
// Пять правил, каждое — про конкретный способ разъехаться:
//
//  1. Кнопка называется «ИИваныч» (две большие И) и подсказывает «Спроси у
//     Иваныча»: переименование живёт в ОДНОЙ общей кнопке, а не в 83 страницах.
//  2. Старого имени «Нейросеть» в общей кнопке не осталось.
//  3. Оформление — общий вариант «ai» общей кнопки и общие токены темы:
//     розовый сплошной, без окантовки. Править по одной странице нельзя.
//  4. Токены розового объявлены во всех трёх темах, и гаммы (сохранённые
//     пользователем) их НЕ переопределяют: кнопка должна выделяться при любой
//     палитре.
//  5. Контраст подписи на розовом — не ниже 4.5:1 (WCAG AA) в каждой теме:
//     иначе в тёмной палитре текст пропадёт.

const here = dirname(fileURLToPath(import.meta.url));
const UI = join(here, '../../../renderer/src/ui');

function src(rel: string): string {
  return readFileSync(join(UI, rel), 'utf8').replace(/\r\n/g, '\n');
}

const BUTTON = src('ai/AiSectionButton.tsx');
const BUTTON_UI = src('components/Button.tsx');
const CSS = src('global.css');
const PP_PAGE = src('pages/ProductionProgramPage.tsx');

/** Блок темы в CSS: от маркера до первой закрывающей скобки. */
function themeBlock(marker: string): string {
  const at = CSS.indexOf(marker);
  expect(at, `тема ${marker} не найдена`).toBeGreaterThan(-1);
  return CSS.slice(at, CSS.indexOf('}', at));
}

/** Значение токена в блоке темы (шестнадцатеричный цвет). */
function token(block: string, name: string): string {
  const at = block.indexOf(`${name}:`);
  expect(at, `в блоке темы нет токена ${name}`).toBeGreaterThan(-1);
  const hex = block.slice(at, at + 60).match(/#[0-9a-f]{6}/i)?.[0];
  expect(hex, `токен ${name} задан не шестнадцатеричным цветом`).toBeTruthy();
  return hex!;
}

function luminance(hex: string): number {
  const channelOf = (offset: number): number => {
    const raw = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return raw <= 0.03928 ? raw / 12.92 : ((raw + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channelOf(1) + 0.7152 * channelOf(3) + 0.0722 * channelOf(5);
}

/** Контраст по WCAG 2.x: (L1 + 0.05) / (L2 + 0.05). */
function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

describe('кнопка «ИИваныч» — имя, подсказка и оформление', () => {
  it('подпись — «ИИваныч», подсказка — «Спроси у Иваныча»', () => {
    expect(BUTTON, 'подпись кнопки не «ИИваныч»').toContain("props.label ?? 'ИИваныч'");
    expect(BUTTON, 'подсказка кнопки не «Спроси у Иваныча»').toContain(
      "props.title ?? 'Спроси у Иваныча'",
    );
    // Две большие И — как владелец и просил.
    expect(BUTTON, 'в имени кнопки не две большие И').toContain('ИИваныч');
  });

  it('старого имени «Нейросеть» в общей кнопке не осталось', () => {
    expect(BUTTON, 'в общей кнопке осталось «Нейросеть»').not.toContain('Нейросеть');
  });

  it('оформление общее: розовый вариант «ai» и токены темы', () => {
    expect(BUTTON, 'кнопка не берёт общий розовый вариант').toContain("props.variant ?? 'ai'");
    expect(BUTTON_UI, 'в общей кнопке нет варианта «ai»').toContain("'primary' | 'ghost' | 'outline' | 'ai'");
    expect(BUTTON_UI, 'вариант «ai» не берёт розовый токен').toContain('var(--ai-button-bg)');
    expect(BUTTON_UI, 'вариант «ai» не убирает окантовку').toContain("border: 'none'");
  });

  it('розовый объявлен во всех трёх темах, и гаммы его не трогают', () => {
    for (const marker of [':root {', ":root[data-theme='dark'] {", ":root[data-theme='warm'] {"]) {
      const block = themeBlock(marker);
      expect(block, `в теме ${marker} нет розового токена`).toContain('--ai-button-bg');
      expect(block, `в теме ${marker} нет цвета подписи`).toContain('--ai-button-text');
    }
    // Гаммы (сохранённые пользователем) правят акценты программы — розовый
    // кнопки они не переопределяют, иначе кнопка слилась бы с палитрой.
    const palettes = [...CSS.matchAll(/:root\[data-palette='([^']+)'\]\s*\{([^}]*)\}/g)];
    expect(palettes.length, 'гаммы не найдены').toBeGreaterThan(0);
    for (const [, name, body] of palettes) {
      expect(body, `гамма «${name}» переопределяет розовый кнопки`).not.toContain('--ai-button-');
    }
  });

  it('подпись читается на розовом: контраст не ниже 4.5:1 в каждой теме', () => {
    for (const marker of [':root {', ":root[data-theme='dark'] {", ":root[data-theme='warm'] {"]) {
      const block = themeBlock(marker);
      const ratio = contrast(token(block, '--ai-button-bg'), token(block, '--ai-button-text'));
      expect(ratio, `в теме ${marker} контраст подписи на розовом ниже 4.5:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('в производственной программе кнопка есть рядом с «Новый план»', () => {
    expect(PP_PAGE, 'в ПП нет кнопки агента в ряду действий').toContain(
      'section="production_program"',
    );
    // Ряд действий: «Новый план» и общая кнопка — в одном ряду, ряд переносится
    // (узкий экран не режет кнопки, а переносит).
    expect(PP_PAGE, 'ряду действий ПП не хватает переноса на узком экране').toContain(
      'flexWrap: \'wrap\'',
    );
  });
});
