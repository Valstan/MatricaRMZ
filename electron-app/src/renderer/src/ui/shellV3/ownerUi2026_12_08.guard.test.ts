import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

// Семь правок интерфейса «Матрицы РМЗ» (владелец 08.12.2026, голосовое задание).
//
// Правки рвутся молча: интерфейс не компилируется от «плашка не того цвета»
// и от «вкладка открылась сама». Сторож держит ВОЛЮ владельца по каждому пункту:
//   1) плашка «ПРОГРАММА» убрана из нижней тройки постоянных плашек;
//   2) фон левой панели — тёмно-коричневый «морёное дерево» и задаётся ТОКЕНАМИ темы;
//   3) выбранная плашка заметно темнее остальных; плашка с названием открытой
//      вкладки тоже подсвечивается;
//   4) Чат и ИИваныч при старте не открываются; МЕНЮ видно всегда; открытость
//      вкладок запоминается (снимок сессии);
//   5) «Верстак» переименован в «Чат» (плашка и вкладка);
//   6) «Перезапуск» и «Валстан» — вправо и всегда видны, обычные вкладки
//      прокручиваются;
//   7) у кнопки синхронизации нет ни счётчика документов, ни сообщения о числе
//      обновлений — остаётся только стрелка.
function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('repo root with pnpm-workspace.yaml not found');
}

function rootSrc(rel: string): string {
  return readFileSync(join(repoRoot(), rel), 'utf8').replace(/\r\n/g, '\n');
}

const SHELL = src('./V3TabShell.tsx');
const CSS = src('./shellV3.css');
const GLOBAL_CSS = src('../global.css');
const APP = src('../App.tsx');
const TABS_MODEL = rootSrc('shared/src/domain/tabsModel.ts');

describe('1. плашка «ПРОГРАММА» убрана из нижней тройки', () => {
  it('в постоянном блоке плашек её нет', () => {
    const builtins = SHELL.slice(SHELL.indexOf('className="v3-fav-rail-builtins"'));
    expect(builtins.slice(0, 3000), 'плашка ПРОГРАММА вернулась в постоянный блок').not.toContain('production_program');
  });

  it('постоянных плашек ровно две: ИИваныч и Чат', () => {
    const builtins = SHELL.slice(SHELL.indexOf('className="v3-fav-rail-builtins"'));
    const block = builtins.slice(0, builtins.indexOf('</div>\n          {/* Свернуть меню руками'));
    const cards = block.match(/data-fav-card="/g) ?? [];
    expect(cards.length, 'постоянных плашек должно быть две — ИИваныч и Чат').toBe(2);
    expect(block).toContain('data-fav-card="ai_chat"');
    expect(block).toContain('data-fav-card="chat"');
  });

  it('раздел ПП остаётся доступным через МЕНЮ', () => {
    expect(APP, 'раздел ПП не отрисован страницей').toContain("t === 'production_program'");
    expect(APP, 'страница ПП не подключена').toContain('<ProductionProgramPage');
  });
});

describe('2. фон левой панели — тёмно-коричневое дерево через токены темы', () => {
  it('панель берёт цвет из токенов, а не из своего хардкода', () => {
    const railRule = CSS.slice(CSS.indexOf('.v3-fav-rail {'), CSS.indexOf('}', CSS.indexOf('.v3-fav-rail {')));
    expect(railRule, 'фон панели не из токенов темы').toContain('var(--rail-bg-from');
    expect(railRule, 'фон панели не из токенов темы').toContain('var(--rail-bg-to');
    expect(railRule, 'у панели нет своего оттенка дерева').not.toMatch(/background:\s*var\(--surface/);
  });

  it('токены дерева объявлены во всех трёх темах', () => {
    for (const block of [":root {", ":root[data-theme='dark'] {", ":root[data-theme='warm'] {"]) {
      const at = GLOBAL_CSS.indexOf(block);
      expect(at, `тема ${block} не найдена`).toBeGreaterThan(-1);
      const section = GLOBAL_CSS.slice(at, GLOBAL_CSS.indexOf('}', at));
      expect(section, `в теме ${block} нет токенов панели`).toContain('--rail-bg-from');
      expect(section, `в теме ${block} нет токенов панели`).toContain('--rail-bg-to');
      expect(section, `в теме ${block} нет цвета текста панели`).toContain('--rail-text');
    }
  });

  it('оттенок панели — коричневый (тёмный, тёплый), а не серый', () => {
    const at = GLOBAL_CSS.indexOf('--rail-bg-from:');
    const hex = GLOBAL_CSS.slice(at + '--rail-bg-from:'.length, at + 40).match(/#[0-9a-f]{6}/i)?.[0] ?? '';
    expect(hex, 'цвет панели не задан шестнадцатеричным').toMatch(/^#[0-9a-f]{6}$/i);
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    expect(r, 'коричневый: красного больше зелёного').toBeGreaterThan(g);
    expect(g, 'коричневый: зелёного больше синего').toBeGreaterThan(b);
    expect(r, 'панель тёмная').toBeLessThan(160);
  });
});

describe('3. активная плашка темнее остальных; плашка по названию вкладки подсвечивается', () => {
  it('у выбранной плашки — тёмная заливка и тёплая рамка', () => {
    expect(CSS).toMatch(/\.v3-fav-card\[data-fav-active='1'\]\s*\{[^}]*background-color:\s*var\(--rail-card-active-bg/);
    expect(CSS).toMatch(/\.v3-fav-card\[data-fav-active='1'\]\s*\{[^}]*border-color:\s*var\(--rail-card-active-border/);
  });

  it('активная заливка темнее фона панели', () => {
    const at = GLOBAL_CSS.indexOf('--rail-card-active-bg:');
    const hex = GLOBAL_CSS.slice(at + '--rail-card-active-bg:'.length, at + 40).match(/#[0-9a-f]{6}/i)?.[0] ?? '';
    expect(hex, 'цвет активной плашки не задан').toMatch(/^#[0-9a-f]{6}$/i);
    const lum = (h: string) => {
      const r = parseInt(h.slice(1, 3), 16);
      const g = parseInt(h.slice(3, 5), 16);
      const b = parseInt(h.slice(5, 7), 16);
      return 0.299 * r + 0.587 * g + 0.114 * b;
    };
    const bgAt = GLOBAL_CSS.indexOf('--rail-bg-from:');
    const bg = GLOBAL_CSS.slice(bgAt + '--rail-bg-from:'.length, bgAt + 40).match(/#[0-9a-f]{6}/i)?.[0] ?? '';
    expect(lum(hex), 'активная плашка должна быть заметно темнее фона панели').toBeLessThan(lum(bg) - 25);
  });

  it('плашка, совпадающая по названию с открытой вкладкой, тоже подсвечивается', () => {
    expect(SHELL, 'шелл не умеет искать плашку по названию открытой вкладки').toContain('data-fav-related');
    expect(SHELL, 'сравнение названий не сделано').toContain('openTabNames');
    expect(CSS, 'у подсвеченной по названию плашки нет своего вида').toMatch(/\.v3-fav-card\[data-fav-related='1'\]\s*\{/);
  });
});

describe('4. Чат и ИИваныч при старте не открываются; открытость вкладок запоминается', () => {
  it('вкладки не «сеются» при входе', () => {
    expect(APP, 'Чат снова открывается сам при входе').not.toContain('chatTabSeededRef');
    expect(APP, 'ИИваныч снова открывается сам при входе').not.toContain('aiTabSeededRef');
    expect(APP, 'ожидающему пользователю чат снова навязывается').not.toContain('pendingChatAutoOpened');
  });

  it('право на чат по-прежнему решает: нет права — вкладка закрыта', () => {
    expect(APP, 'без права чат остаётся открытым').toContain("dispatchTabs({ type: 'CLOSE', id: 'chat' })");
    expect(APP, 'без права ИИваныч остаётся открытым').toContain("dispatchTabs({ type: 'CLOSE', id: 'ai_chat' })");
  });

  it('состав вкладок запоминается в снимке сессии — закрытый Чат не вернётся', () => {
    expect(TABS_MODEL, 'снимок полосы не помнит про чат и ИИваныча').toMatch(/case 'list':[\s\S]*?default:\s*out\.push\(\{ kind: t\.kind \}\)/);
    expect(APP, 'состав полосы не уходит в снимок сессии').toContain('sessionTabs(tabsState)');
    expect(APP, 'восстановление сессии не восстанавливает состав вкладок').toContain("type: 'RESTORE_SESSION'");
  });
});

describe('5. «Верстак» переименован в «Чат»', () => {
  it('подпись вкладки-синглтона — Чат', () => {
    expect(APP, 'подпись вкладки чата всё ещё «Верстак»').toContain("chat: 'Чат',");
    expect(APP, 'подпись вкладки чата всё ещё «Верстак»').not.toContain("chat: 'Верстак',");
  });

  it('плашка называется ЧАТ', () => {
    expect(SHELL).toContain('<span className="v3-fav-card-label">ЧАТ</span>');
    expect(SHELL).not.toContain('v3-fav-card-label">ВЕРСТАК<');
  });
});

describe('6. «Перезапуск» и «Валстан» — вправо и всегда видны', () => {
  it('управляющие кнопки живут в отдельном блоке справа от прокручиваемых вкладок', () => {
    expect(SHELL, 'нет блока управления справа').toContain('className="v3-tab-strip-right"');
    expect(SHELL, 'нет прокручиваемого блока вкладок').toContain('className="v3-tab-strip-scroll"');
    expect(SHELL, 'МЕНЮ не вынесен в свой блок слева').toContain('className="v3-tab-strip-left"');
    expect(SHELL, 'МЕНУ надо рисовать слева').toContain('menuTab ? renderTab(menuTab) : null');
    expect(SHELL, 'обычные вкладки надо рисовать в прокрутке').toContain('restTabs.map((tab) => renderTab(tab))');
  });

  it('полоса не прокручивается целиком — прокручивается только середина', () => {
    const stripRule = CSS.slice(CSS.indexOf('.v3-tab-strip {'), CSS.indexOf('}', CSS.indexOf('.v3-tab-strip {')));
    expect(stripRule, 'полоса снова прокручивается целиком').toContain('overflow: hidden');
    const scrollRule = CSS.slice(CSS.indexOf('.v3-tab-strip-scroll {'), CSS.indexOf('}', CSS.indexOf('.v3-tab-strip-scroll {')));
    expect(scrollRule, 'блок вкладок не прокручивается').toContain('overflow-x: auto');
  });

  it('управляющие кнопки не уезжают за край (жёсткая ширина, без сжатия)', () => {
    const rightRule = CSS.slice(CSS.indexOf('.v3-tab-strip-right {'), CSS.indexOf('}', CSS.indexOf('.v3-tab-strip-right {')));
    expect(rightRule, 'блок управления сжимается').not.toContain('flex: 1 1 auto');
    expect(rightRule).toContain('flex: 0 0 auto');
  });

  it('на планшете и Android кнопки тоже есть (канал перезапуска подключён)', () => {
    expect(APP, 'перезапуск на планшете выключается платформой').not.toContain(
      'isAndroidPlatform() ? undefined : () => void restartApp()',
    );
    expect(APP, 'перезапуск на планшете работает — прятать кнопку нельзя').toContain('() => void restartApp()');
  });
});

describe('7. у кнопки обновления нет счётчика и сообщения о числе обновлений', () => {
  it('в шелле нет ни процента, ни текста «обновилось N док.»', () => {
    expect(SHELL, 'у кнопки синхронизации снова появился процент').not.toContain('v3-sync-pct');
    expect(SHELL, 'у кнопки синхронизации снова появилось сообщение о числе обновлений').not.toContain('v3-sync-done-text');
    expect(CSS, 'правила счётчиков в CSS больше нет').not.toContain('.v3-sync-pct');
    expect(CSS, 'правила сообщения в CSS больше нет').not.toContain('.v3-sync-done-text');
  });

  it('стрелка осталась и крутится', () => {
    expect(SHELL).toContain('className="v3-sync-glyph"');
    expect(CSS).toMatch(/\.v3-sync-spinning\s+\.v3-sync-glyph\s*\{[^}]*animation:\s*v3-sync-spin/);
  });

  it('приложение не собирает сообщение о числе обновлённых документов', () => {
    expect(APP, 'сообщение «Обновилось N док.» вернулось').not.toContain('Обновилось');
  });
});
