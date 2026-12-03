import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Сторож зимней заставки окна приветствия (заказ владельца 03.12.2026).
 *
 * Владелец: «возьми это лого и сохрани в программе… логотип должен летать…
 * сделай снег более реалистичным, снежинки как будто из бумаги вырезанные…
 * сугробы настоящие… елочка искрилась гирляндами, и олени с санями и дедом
 * морозом пролетали быстро мимо сквозь метель».
 *
 * Проверяем СВОЙСТВА, а не вид: окно переделывают часто, а логотип обязан ехать
 * вместе с программой (иначе на машине снова пустая заглушка), снежинки — быть
 * вырезанными из бумаги, ёлка — с гирляндами, сани — лететь быстро, и всё это
 * обязано выключаться при `prefers-reduced-motion`.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = join(HERE, '..', '..', '..', '..');
const DECOR_TSX = join(HERE, 'components', 'ReleaseWelcomeDecor.tsx');
const GLOBAL_CSS = join(HERE, 'global.css');
const PACKAGE_JSON = join(APP_ROOT, 'package.json');
const LOGO_FILE = join(APP_ROOT, 'resources', 'welcome-logo.png');

const decor = readFileSync(DECOR_TSX, 'utf8');
const css = readFileSync(GLOBAL_CSS, 'utf8');
const pkg = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')) as {
  build?: { extraResources?: Array<{ from?: string; to?: string }> };
};

describe('заставка: логотип завода едет в программе', () => {
  it('файл логотипа лежит в ресурсах клиента', () => {
    expect(existsSync(LOGO_FILE), `нет файла ${LOGO_FILE}`).toBe(true);
    expect(statSync(LOGO_FILE).size, 'логотип пустой или обрезан').toBeGreaterThan(5_000);
  });

  it('сборка кладёт логотип рядом с программой', () => {
    const resources = pkg.build?.extraResources ?? [];
    const entry = resources.find((r) => r.from === 'resources/welcome-logo.png');
    expect(entry, 'логотип не попадает в сборку — на машине будет пустая заглушка').toBeTruthy();
    expect(entry?.to).toBe('welcome-logo.png');
  });

  it('главный процесс ищет логотип и в ресурсах, и рядом с программой', () => {
    const service = readFileSync(join(APP_ROOT, 'src', 'main', 'services', 'releaseWelcomeLogo.ts'), 'utf8');
    expect(service).toContain('resourcesPath');
    expect(service).toContain("'resources'");
  });
});

describe('заставка: зима настоящая', () => {
  it('снежинки вырезаны из бумаги (SVG с лучами), а не «пузыри» из градиента', () => {
    expect(decor).toContain('release-welcome-paperflake');
    expect(decor).toContain('paperFlakePath');
    // Старый вид — круглый градиент: его больше нет.
    expect(css).not.toMatch(/\.release-welcome-flake\s*\{[^}]*border-radius:\s*50%/);
  });

  it('сугробы настоящие — слоистые холмы, а не один радиальный градиент', () => {
    expect(decor).toContain('release-welcome-drift--back');
    expect(decor).toContain('release-welcome-drift--front');
  });

  it('ёлка стоит и гирлянды перемигиваются', () => {
    expect(decor).toContain('release-welcome-tree');
    expect(decor).toContain('release-welcome-garland-light');
    expect(css).toContain('releaseWelcomeGarlandTwinkle');
  });

  it('Дед Мороз с оленями и санями пролетает быстро', () => {
    expect(decor).toContain('release-welcome-sleigh');
    expect(css).toContain('releaseWelcomeSleighFly');
    // «Быстро» — полёт короче десяти секунд на проход.
    const dur = Number(/releaseWelcomeSleighFly\s+(\d+(?:\.\d+)?)s/.exec(css)?.[1] ?? '99');
    expect(dur, 'сани должны лететь быстро').toBeLessThan(10);
  });
});

describe('заставка: анимации выключаются по настройке системы', () => {
  it('новые элементы попали в блок reduced-motion', () => {
    const idx = css.indexOf('@media (prefers-reduced-motion: reduce)');
    expect(idx).toBeGreaterThan(-1);
    const block = css.slice(idx, idx + 2400);
    for (const selector of [
      '.release-welcome-paperflake',
      '.release-welcome-sleigh',
      '.release-welcome-garland-light',
      '.release-welcome-tree-star',
    ]) {
      expect(block, selector).toContain(selector);
    }
  });
});
