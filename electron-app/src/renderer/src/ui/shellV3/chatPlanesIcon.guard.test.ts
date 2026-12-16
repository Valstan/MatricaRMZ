import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Иконка постоянной плашки «ЧАТ» — три бумажных самолётика (владелец 10.12.2026).
//
// Прежняя иконка была эмодзи-гаечным ключом и ни о чём не говорила. Заказ был:
// свой вектор в духе Телеграма — три самолёта, на крыльях главного — эмблемы РМЗ.
//
// Сторож держит четыре вещи: иконка своя и векторная, все три самолёта на месте,
// эмблема РМЗ — на КАЖДОМ крыле главного и в цветах логотипа программы, иконка
// «ИИваныча» не тронута, а сама плашка по размеру и выравниванию осталась
// прежней (слот 26px — как строка эмодзи, — иначе подпись «ЧАТ» уехала бы
// относительно соседних плашек).
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
}

const SHELL = src('./V3TabShell.tsx');
const ICON = src('./ChatPlanesIcon.tsx');
const CSS = src('./shellV3.css');

describe('иконка плашки «ЧАТ»', () => {
  it('на плашке чата — своя иконка, а не эмодзи-ключ', () => {
    expect(SHELL).toContain("import { ChatPlanesIcon } from './ChatPlanesIcon.js';");
    expect(SHELL).toContain('<ChatPlanesIcon />');
    expect(SHELL, 'прежний эмодзи-ключ вернулся на плашку чата').not.toContain('🛠');
  });

  it('иконка ИИваныча не тронута', () => {
    expect(SHELL).toContain('<span className="v3-fav-card-icon" aria-hidden="true">🧠</span>');
    expect(SHELL).toContain('className="v3-fav-card v3-fav-card-ai"');
  });

  it('механика плашки не изменилась: чат открывается тем же действием', () => {
    expect(SHELL).toContain("props.onAction('chat')");
    expect(SHELL).toContain('data-fav-card="chat"');
    expect(SHELL).toContain('<span className="v3-fav-card-label">ЧАТ</span>');
  });

  it('в рисунке три самолёта, на главном — эмблема РМЗ на каждом крыле', () => {
    expect((ICON.match(/<PaperPlane /g) ?? []).length, 'ожидались три самолёта').toBe(3);
    // Эмблемы — по одной на каждом крыле главного (заказ владельца: «на его крыльях —
    // маленькие логотипы завода РМЗ»); на двух малых самолётах их быть не должно.
    expect((ICON.match(/<RmzMark /g) ?? []).length, 'эмблем на крыльях должно быть две').toBe(2);
    expect(ICON).toMatch(/<PaperPlane[^>]*marks\s*\/>/);
    expect(ICON).toMatch(/<RmzMark x=\{58\} y=\{31\} scale=\{0\.46\} \/>/);
    expect(ICON).toMatch(/<RmzMark x=\{71\.5\} y=\{51\.5\} scale=\{0\.38\} \/>/);
  });

  it('эмблема РМЗ — в цветах логотипа программы', () => {
    expect(ICON).toContain('width="24" height="36"');
    // Красный диск — цвет пикселя логотипа (logo_rmz.png), не произвольный.
    expect(ICON).toContain('fill="#E31E24"');
    expect(ICON).toContain('fill="#1B1B1B"');
    expect(ICON).toContain('r="7.45"');
  });

  it('размер и выравнивание прежние: слот как у эмодзи, рисунок не двигает подпись', () => {
    expect(CSS).toMatch(/\.v3-fav-card-planes\s*\{[^}]*width:\s*26px/);
    expect(CSS).toMatch(/\.v3-fav-card-planes\s*\{[^}]*height:\s*26px/);
    expect(CSS).toMatch(/\.v3-fav-card-planes\s*\{[^}]*flex:\s*0 0 auto/);
    expect(CSS).toMatch(/\.v3-fav-card-planes > svg\s*\{[^}]*width:\s*52px/);
    expect(CSS).toMatch(/\.v3-fav-card-planes > svg\s*\{[^}]*height:\s*52px/);
    // Рисунок позиционирован абсолютно от слота и поднят на 4px — иначе хвост
    // нижнего самолётика доходил бы до строки подписи «ЧАТ».
    expect(CSS).toMatch(/\.v3-fav-card-planes > svg\s*\{[^}]*position:\s*absolute/);
    expect(CSS).toMatch(/\.v3-fav-card-planes > svg\s*\{[^}]*translate\(-50%, calc\(-50% - 4px\)\)/);
  });

  it('иконка статична: наведение и нажатие её не сдвигают', () => {
    expect(ICON, 'в иконке появилась анимация').not.toMatch(/<animate|animateTransform/);
    expect(CSS, 'у иконки чата появилась анимация').not.toMatch(/\.v3-fav-card-planes[^}]*animation:/);
    expect(CSS, 'у иконки чата появился переход').not.toMatch(/\.v3-fav-card-planes[^}]*transition:/);
  });

  it('смоук иконки лежит в скилле стенда — живая приёмка не потеряна', () => {
    const smoke = readFileSync(
      fileURLToPath(new URL('../../../../../../.claude/skills/verifier-electron/scripts/cdp-chat-planes-icon.mjs', import.meta.url)),
      'utf8',
    );
    expect(smoke, 'в смоуке нет проверки «краска не залезает на подпись»').toContain('не залезает на подпись');
    expect(smoke, 'в смоуке нет проверки обеих тем').toContain("dataset.theme = 'dark'");
  });
});
