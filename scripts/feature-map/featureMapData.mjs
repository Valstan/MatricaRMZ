/**
 * КАРТА ФУНКЦИЙ: сбор данных по коду и сверка с каноническим справочником.
 *
 * Что делает этот модуль:
 *  - `deriveNodes(root)` — выводит из КОДА то, что обязано быть в карте:
 *    разделы (из `shared/src/domain/uiSections.ts`), их компоненты (из
 *    `App.tsx`), списки и их состояние (из `ui/listKitRegistry.ts`), штатные
 *    кнопки списка (по `ui/components/List*.tsx` и их использованию в страницах),
 *    кнопки меню (из `ui/shellV2/menuActions.ts`), синонимы (из
 *    `ui/services/uiSearchRegistry.ts`).
 *  - `checkFeatureMap(root)` — сверяет канонический `docs/feature-map/modules.json`
 *    с кодом и возвращает список расхождений (каждый — с человеческим текстом).
 *
 * Правило: карта НЕ выдумывает. Всё, что попадает в `deriveNodes`, взято из
 * файла; всё, чего в коде нет, в карте тоже нет.
 *
 * Путь вызова: `scripts/feature-map/check-feature-map.mjs` (CLI) и
 * `electron-app/src/main/services/featureMap.guard.test.ts` (сторож в гейте).
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export const MAP_PATH = 'docs/feature-map/modules.json';

const UI_SECTIONS = 'shared/src/domain/uiSections.ts';
const APP_TSX = 'electron-app/src/renderer/src/ui/App.tsx';
const LIST_KIT = 'electron-app/src/renderer/src/ui/listKitRegistry.ts';
const MENU_ACTIONS = 'electron-app/src/renderer/src/ui/shellV2/menuActions.ts';
const SEARCH_REGISTRY = 'electron-app/src/renderer/src/ui/services/uiSearchRegistry.ts';
const PAGES_DIR = 'electron-app/src/renderer/src/ui/pages';
/** Корень UI — ключи реестра списков записаны относительно него (`./pages/…`). */
const UI_DIR = 'electron-app/src/renderer/src/ui';

/**
 * Штатные кнопки блока списка («кит»): компоненты, которые реализуют одну и ту же
 * кнопку на разных списках. Их названия — общие, поэтому и узлы карты общие.
 */
export const KIT_COMPONENTS = {
  ListColumnHeaderCell: { title: 'Шапки колонок', path: 'electron-app/src/renderer/src/ui/components/ListColumnHeader.tsx' },
  ListColumnsToggle: { title: 'Колонки', path: 'electron-app/src/renderer/src/ui/components/ListColumnsToggle.tsx' },
  ListExportButtons: { title: 'Выгрузка', path: 'electron-app/src/renderer/src/ui/components/ListExportButtons.tsx' },
  ListPrintDialog: { title: 'Печать', path: 'electron-app/src/renderer/src/ui/components/ListPrintDialog.tsx' },
  ListCount: { title: 'Счётчик строк', path: 'electron-app/src/renderer/src/ui/components/ListCount.tsx' },
  ToolbarSearchField: { title: 'Поиск по списку', path: 'electron-app/src/renderer/src/ui/components/ToolbarSearchField.tsx' },
  KindQuickFilter: { title: 'Быстрый отбор по виду', path: 'electron-app/src/renderer/src/ui/components/KindQuickFilter.tsx' },
  FacetPanelToggle: { title: 'Панель отборов', path: 'electron-app/src/renderer/src/ui/components/FacetPanelToggle.tsx' },
  ColumnToggleButton: { title: 'Скрыть колонку', path: 'electron-app/src/renderer/src/ui/components/ColumnToggleButton.tsx' },
  SearchModeToggle: { title: 'Режим поиска', path: 'electron-app/src/renderer/src/ui/components/SearchModeToggle.tsx' },
  ListContextMenu: { title: 'Меню строки', path: 'electron-app/src/renderer/src/ui/components/ListContextMenu.tsx' },
  ListReorderHandle: { title: 'Перестановка строк', path: 'electron-app/src/renderer/src/ui/components/ListReorderHandle.tsx' },
  AiSectionButton: { title: 'ИИваныч в модуле', path: 'electron-app/src/renderer/src/ui/ai/AiSectionButton.tsx' },
  EngineQrScanButton: { title: 'Сканирование QR', path: 'electron-app/src/renderer/src/ui/components/EngineQrScanButton.tsx' },
  MailSendButton: { title: 'Отправить почтой', path: 'electron-app/src/renderer/src/ui/components/MailSendButton.tsx' },
  ScanModule: { title: 'Сканировать', path: 'electron-app/src/renderer/src/ui/components/ScanModule.tsx' },
  FavoriteStarButton: { title: 'В избранное', path: 'electron-app/src/renderer/src/ui/components/FavoriteStarButton.tsx' },
};

function readIfExists(root, rel) {
  const p = join(root, rel);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
}

function walkFiles(dir, filter) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walkFiles(p, filter));
    else if (filter(name)) out.push(p);
  }
  return out;
}

/** Тело объектного литерала после маркера. */
function objectBody(src, marker) {
  const at = src.indexOf(marker);
  if (at < 0) return '';
  const open = src.indexOf('{', at);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return '';
}

/**
 * Пары `ключ: 'значение'` из тела объектного литерала.
 * Ключ может быть в кавычках (`'key':`) или без (`key:`) — в реестре разделов
 * ключи без кавычек, в выгрузках из TypeScript — с кавычками.
 */
function parseStringMap(body) {
  const map = new Map();
  const re = /'?([a-zA-Z0-9_]+)'?\s*:\s*'([^']*)'/g;
  let m;
  while ((m = re.exec(body))) map.set(m[1], m[2]);
  return map;
}

/** Списки строк из тела: `key: ['a', 'b']`. */
function parseStringArrays(body) {
  const map = new Map();
  const re = /'?([a-zA-Z0-9_]+)'?\s*:\s*\[([^\]]*)\]/g;
  let m;
  while ((m = re.exec(body))) {
    map.set(m[1], [...m[2].matchAll(/'([^']*)'/g)].map((x) => x[1]));
  }
  return map;
}

/**
 * Разделы: технические ключи вкладок, русские названия, группы меню.
 * Источник — `shared/src/domain/uiSections.ts` (единственный канон разделов).
 */
export function deriveSections(root) {
  const src = readIfExists(root, UI_SECTIONS);
  if (!src) return { labels: new Map(), groups: new Map(), groupTabs: new Map(), parent: new Map(), tabGroup: new Map(), allTabs: [] };

  // Ищем ОБЪЯВЛЕНИЕ, а не первое вхождение имени: в комментариях реестра эти
  // имена тоже встречаются, и разбор по комментарию молча брал чужой объект.
  const labels = parseStringMap(objectBody(src, 'export const MENU_TAB_LABELS'));
  const groups = parseStringMap(objectBody(src, 'export const GROUP_LABELS'));
  const groupTabs = parseStringArrays(objectBody(src, 'export const DEFAULT_GROUP_TABS'));
  const parent = parseStringMap(objectBody(src, 'const PARENT_TAB'));

  const tabGroup = new Map();
  for (const [gid, tabs] of groupTabs) for (const t of tabs) tabGroup.set(t, gid);

  // Полный список ключей вкладок — объединение «таблица» и «карточки».
  const union = src.slice(src.indexOf('export type TabId'), src.indexOf('export type MenuTabId'));
  const allTabs = [...union.matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);

  return { labels, groups, groupTabs, parent, tabGroup, allTabs };
}

/**
 * Подписи карточек — словарь `appTabTitle` в `App.tsx`. Второй (карточный)
 * словарь подписей: для раздела канон в `uiSections.ts`, для карточки — здесь.
 */
export function deriveCardTitles(root) {
  const src = readIfExists(root, APP_TSX);
  const out = new Map();
  if (!src) return out;
  const at = src.indexOf('function appTabTitle');
  if (at < 0) return out;
  const end = src.indexOf('const MENU_LABELS', at);
  const body = src.slice(at, end > 0 ? end : at + 4000);
  for (const m of body.matchAll(/^\s{4}([a-z0-9_]+):\s*'([^']*)',$/gm)) out.set(m[1], m[2]);
  return out;
}

/**
 * Вкладка → React-компонент. Источник — `App.tsx` (единственное место, где
 * вкладка выбирает содержимое).
 *
 * Разбор по вхождениям `t === 'id'`, а НЕ одним жадным regex: одна большая
 * ветка JSX съедала бы текст следующих вкладок, и часть разделов оставалась бы
 * «без компонента» (так и случилось с «Номера РМЗ»).
 */
export function deriveTabComponents(root) {
  const src = readIfExists(root, APP_TSX);
  const map = new Map();
  if (!src) return map;

  /** Граница ветки: следующий `t === '…'`, не связанный через `||`. */
  const branchEnd = (from) => {
    const re = /t === '[a-z0-9_]+'/g;
    re.lastIndex = from;
    let m;
    while ((m = re.exec(src))) {
      const before = src.slice(Math.max(0, m.index - 4), m.index).trimEnd();
      if (before.endsWith('||')) continue; // продолжение объединённого условия
      return m.index;
    }
    return src.length;
  };

  /** Ветка раздела: `{t === 'x' && … <Компонент> …}`. */
  const re = /t === '([a-z0-9_]+)'/g;
  const placeholder = new Set();
  let m;
  while ((m = re.exec(src))) {
    const id = m[1];
    if (map.has(id) || placeholder.has(id)) continue;
    const end = branchEnd(m.index + m[0].length);
    const window = src.slice(m.index, end);
    // Компонент открывается после `&&`, `?`, `:` или `(`: `<Компонент`.
    const comp = /(?:&&|\?|:|\()\s*\(?\s*<([A-Z][A-Za-z0-9]*)\b/.exec(window);
    if (comp) {
      map.set(id, comp[1]);
      continue;
    }
    // Ветка-заглушка (`<div>`) — своего экрана у раздела нет.
    if (/&&\s*\(?\s*<[a-z]/.test(window)) placeholder.add(id);
  }

  // Карточки рендерятся в switch: `case 'engine': return (<EngineDetailsPage …>)`.
  const caseRe = /case '([a-z0-9_]+)':/g;
  let c;
  while ((c = caseRe.exec(src))) {
    const id = c[1];
    if (map.has(id) || placeholder.has(id)) continue;
    const window = src.slice(c.index, c.index + 900);
    const comp = /return\s*\(?\s*<([A-Z][A-Za-z0-9]*)\b/.exec(window);
    if (comp) map.set(id, comp[1]);
  }

  return map;
}

/**
 * Компонент → путь к файлу страницы.
 * Учитывает ленивые страницы: `lazyPage('./pages/AdminPage.tsx', 'MasterdataPage')` —
 * компонент `MasterdataPage` живёт в файле `AdminPage.tsx`.
 */
export function deriveComponentPaths(root) {
  const dir = join(root, PAGES_DIR);
  const map = new Map();
  for (const file of walkFiles(dir, (n) => n.endsWith('.tsx') && !n.includes('.test.'))) {
    const name = relative(root, file).replace(/\\/g, '/').split('/').pop().replace(/\.tsx$/, '');
    if (!map.has(name)) map.set(name, relative(root, file).replace(/\\/g, '/'));
  }
  const appSrc = readIfExists(root, APP_TSX);
  if (appSrc) {
    const re = /lazyPage\(\s*'\.\/([^']+)'\s*,\s*'([A-Za-z0-9_]+)'\s*\)/g;
    let m;
    while ((m = re.exec(appSrc))) {
      const path = `electron-app/src/renderer/src/ui/${m[1].replace(/^\.\//, '')}`;
      if (!map.has(m[2])) map.set(m[2], path);
    }
  }
  return map;
}

/**
 * Обёртки страниц: `PartsPage`/`ToolsPage`/`ServicesPage` рисуют общий справочник
 * `NomenclatureDirectoryPage`. Кнопки и вид списка берутся с ТЕРМИНАЛЬНОЙ страницы —
 * иначе раздел «Детали» выглядел бы экраном без списка.
 */
export function deriveEffectivePages(root) {
  const dir = join(root, PAGES_DIR);
  const wrapper = new Map();
  for (const file of walkFiles(dir, (n) => n.endsWith('.tsx') && !n.includes('.test.'))) {
    const src = readFileSync(file, 'utf8');
    const self = file.replace(/\\/g, '/').split('/').pop().replace(/\.tsx$/, '');
    const re = /<([A-Z][A-Za-z0-9]*Page)\b/g;
    let m;
    while ((m = re.exec(src))) {
      if (m[1] === self) continue;
      if (!wrapper.has(self)) wrapper.set(self, m[1]);
    }
  }
  const effective = new Map();
  for (const file of walkFiles(dir, (n) => n.endsWith('.tsx') && !n.includes('.test.'))) {
    const self = file.replace(/\\/g, '/').split('/').pop().replace(/\.tsx$/, '');
    let cur = self;
    let hops = 0;
    while (wrapper.has(cur) && hops < 5) {
      cur = wrapper.get(cur);
      hops += 1;
    }
    effective.set(self, cur);
  }
  return effective;
}

/** Реестр списков: страница, вид (список/отчёт/карточка), состояние (кит/в объёме/вне). */
export function deriveListKit(root) {
  const src = readIfExists(root, LIST_KIT);
  const out = [];
  if (!src) return out;
  const re = /\{\s*file:\s*'\.\/([^']+)'[\s\S]{0,240}?\}/g;
  let m;
  while ((m = re.exec(src))) {
    const kind = /kind:\s*'([^']+)'/.exec(m[0])?.[1] ?? null;
    const status = /status:\s*'([^']+)'/.exec(m[0])?.[1] ?? null;
    if (!kind || !status) continue;
    out.push({ file: `./${m[1]}`, kind, status });
  }
  return out;
}

/** Кнопки меню (не разделы, а действия в панели). */
export function deriveMenuActions(root) {
  const src = readIfExists(root, MENU_ACTIONS);
  const out = [];
  if (!src) return out;
  const re = /\{\s*id:\s*'([a-z_]+)',\s*label:\s*'([^']*)',\s*icon:\s*'([^']*)',\s*group:\s*'([a-z_]+)'\s*\}/g;
  let m;
  while ((m = re.exec(src))) out.push({ id: m[1], label: m[2], icon: m[3], group: m[4] });
  return out;
}

/** Синонимы из реестра глобального поиска — это уже готовый словарь «как ещё это зовут». */
export function deriveSynonyms(root) {
  const src = readIfExists(root, SEARCH_REGISTRY);
  const map = new Map();
  if (!src) return map;
  const re = /\['([^']+)',\s*'([^']+)',\s*'([a-z0-9_]+)'(?:\s*,\s*\[([^\]]*)\])?\]/g;
  let m;
  while ((m = re.exec(src))) {
    const tabId = m[3];
    const syn = [...(m[4] ?? '').matchAll(/'([^']*)'/g)].map((x) => x[1]);
    if (!map.has(tabId)) map.set(tabId, new Set());
    for (const s of syn) map.get(tabId).add(s);
  }
  return map;
}

/** Штатные кнопки (кит), реально отрисованные на каждой странице. */
export function derivePageKit(root) {
  const dir = join(root, PAGES_DIR);
  const map = new Map();
  for (const file of walkFiles(dir, (n) => n.endsWith('.tsx') && !n.includes('.test.'))) {
    const src = readFileSync(file, 'utf8');
    const used = Object.keys(KIT_COMPONENTS).filter((k) => new RegExp(`<${k}\\b`).test(src));
    if (used.length) map.set(relative(root, file).replace(/\\/g, '/'), used);
  }
  return map;
}

/**
 * Собирает карту, выведенную из кода: узел «ожидаемые данные» для сверки.
 */
export function deriveNodes(root) {
  const sections = deriveSections(root);
  const components = deriveTabComponents(root);
  const cardTitles = deriveCardTitles(root);
  const paths = deriveComponentPaths(root);
  const listKit = deriveListKit(root);
  const menuActions = deriveMenuActions(root);
  const synonyms = deriveSynonyms(root);
  const pageKit = derivePageKit(root);
  const effectivePages = deriveEffectivePages(root);

  const kitByFile = new Map(listKit.map((e) => [e.file.replace(/^\.\//, ''), e]));

  /**
   * Кнопки и вид списка берутся с ТЕРМИНАЛЬНОЙ страницы (обёртка «Детали» →
   * общий справочник), а `code.path` остаётся файлом самого раздела.
   */
  const kitOf = (component) => {
    if (!component) return { kit: [], status: null, registryKind: null };
    const effective = effectivePages.get(component) ?? component;
    const path = paths.get(effective) ?? null;
    const entry = path ? kitByFile.get(path.replace(`${UI_DIR}/`, '')) ?? null : null;
    return {
      kit: path ? pageKit.get(path) ?? [] : [],
      status: entry?.status ?? null,
      registryKind: entry?.kind ?? null,
    };
  };

  const nodes = new Map();
  const add = (node) => nodes.set(node.id, node);

  for (const [gid, label] of sections.groups) {
    add({
      id: `menu.${gid}`,
      title: label,
      kind: 'module',
      code: { route: gid },
      summary: `Группа меню «${label}»: разделы, объединённые одним смыслом.`,
      links: (sections.groupTabs.get(gid) ?? []).map((t) => `tab.${t}`),
      ownerRenameable: true,
      inMenu: true,
    });
  }

  for (const [tabId, label] of sections.labels) {
    const component = components.get(tabId) ?? null;
    const path = component ? paths.get(component) ?? null : null;
    const group = sections.tabGroup.get(tabId) ?? null;
    const { kit, status: kitStatus, registryKind } = kitOf(component);
    // Раздел-список: реестр списков решает (карточка — не список), а если страницы
    // в реестре нет — по штатному счётчику строк или плашкам колонок.
    const isList = registryKind ? registryKind !== 'card' : kit.includes('ListCount') || kit.includes('ListColumnHeaderCell');
    add({
      id: `tab.${tabId}`,
      title: label,
      aliases: [...(synonyms.get(tabId) ?? [])],
      kind: isList ? 'list' : 'screen',
      code: { route: tabId, component: component ?? undefined, path: path ?? undefined },
      summary: '',
      links: group ? [`menu.${group}`] : [],
      ownerRenameable: true,
      inMenu: group !== null,
      isCard: false,
      _group: group ?? undefined,
      _kit: kit,
      _kitStatus: kitStatus,
      _cardTitle: null,
    });
  }

  // Карточки (детальные вкладки): ключ есть в типе TabId, но не в реестре разделов.
  for (const tabId of sections.allTabs ?? []) {
    if (sections.labels.has(tabId)) continue;
    const component = components.get(tabId) ?? null;
    const path = component ? paths.get(component) ?? null : null;
    const parent = sections.parent.get(tabId) ?? null;
    const title = cardTitles.get(tabId) ?? (parent ? sections.labels.get(parent) ?? tabId : tabId);
    const { kit, status: kitStatus, registryKind } = kitOf(component);
    add({
      id: `tab.${tabId}`,
      title,
      aliases: [],
      kind: registryKind
        ? registryKind !== 'card'
          ? 'list'
          : 'screen'
        : kit.includes('ListCount') || kit.includes('ListColumnHeaderCell')
          ? 'list'
          : 'screen',
      code: { route: tabId, component: component ?? undefined, path: path ?? undefined },
      summary: '',
      links: parent ? [`tab.${parent}`] : [],
      ownerRenameable: true,
      inMenu: false,
      isCard: true,
      _group: null,
      _kit: kit,
      _kitStatus: kitStatus,
      _cardTitle: cardTitles.get(tabId) ?? null,
    });
  }

  for (const a of menuActions) {
    add({
      id: `act.menu.${a.id}`,
      title: a.label,
      kind: 'action',
      code: { component: 'ACTION_BUTTONS', path: MENU_ACTIONS },
      summary: '',
      links: [],
      ownerRenameable: true,
      _menuAction: a,
    });
  }

  return { nodes, sections, components, cardTitles, paths, listKit, menuActions, synonyms, pageKit };
}

/** Загружает канонический справочник. */
export function loadMap(root) {
  const p = join(root, MAP_PATH);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    return { __parseError: String(e) };
  }
}

/**
 * Сверяет канонический справочник с кодом.
 * Возвращает `{ ok, issues: [{ code, text, hint }] }`.
 */
export function checkFeatureMap(root) {
  const issues = [];
  const push = (code, text, hint) => issues.push({ code, text, hint });

  const derived = deriveNodes(root);
  const map = loadMap(root);

  if (!map) {
    push('map-missing', `Карта не найдена: ${MAP_PATH}`, 'Создай файл: node scripts/feature-map/build-feature-map.mjs');
    return { ok: false, issues, derived };
  }
  if (map.__parseError) {
    push('map-broken', `Карта не читается: ${map.__parseError}`, 'Проверь JSON');
    return { ok: false, issues, derived };
  }
  if (!Array.isArray(map)) {
    push('map-not-array', 'Карта должна быть массивом записей', 'Формат: массив объектов');
    return { ok: false, issues, derived };
  }

  const byId = new Map();
  for (const node of map) {
    if (!node || typeof node !== 'object') {
      push('node-not-object', 'Запись карты — не объект', '');
      continue;
    }
    if (!node.id) {
      push('node-no-id', `Запись без id: ${JSON.stringify(node).slice(0, 80)}`, '');
      continue;
    }
    if (byId.has(node.id)) push('node-duplicate-id', `Дублирующийся id: ${node.id}`, 'id уникальны');
    byId.set(node.id, node);
  }

  // 1. Разделы: каждый раздел кода должен быть в карте, и наоборот.
  for (const [id, node] of derived.nodes) {
    if (!id.startsWith('tab.') && !id.startsWith('menu.')) continue;
    const mine = byId.get(id);
    if (!mine) {
      push(
        'section-missing',
        `В коде есть раздел «${node.title}» (${id}), а в карте его нет`,
        `Добавь запись раздела (${node.kind}) в ${MAP_PATH}`,
      );
      continue;
    }
    if (mine.kind !== node.kind) {
      push('section-kind-changed', `Раздел «${node.title}»: в коде ${node.kind}, в карте ${mine.kind}`, 'Приведи kind в карте к коду');
    }
    if ((mine.code?.route ?? null) !== (node.code?.route ?? null)) {
      push('section-route-changed', `Раздел «${node.title}»: маршрут в коде «${node.code?.route}», в карте «${mine.code?.route}»`, 'Обнови code.route');
    }
    if ((mine.code?.component ?? null) !== (node.code?.component ?? null)) {
      push('section-component-changed', `Раздел «${node.title}»: компонент в коде «${node.code?.component ?? '—'}», в карте «${mine.code?.component ?? '—'}»`, 'Обнови code.component');
    }
    if ((mine.code?.path ?? null) !== (node.code?.path ?? null)) {
      push('section-path-changed', `Раздел «${node.title}»: файл в коде «${node.code?.path ?? '—'}», в карте «${mine.code?.path ?? '—'}»`, 'Обнови code.path');
    }
    // Название раздела обязано совпадать с реестром разделов: одно название — одна сущность.
    // Для карточек канон — словарь карточных подписей (appTabTitle), он проверяется отдельно.
    if (!node.isCard && mine.title !== node.title) {
      push('section-title-changed', `Раздел «${id}»: в реестре «${node.title}», в карте «${mine.title}»`, 'Канон — реестр разделов; другие варианты — в aliases');
    }
    // Подпись карточки — второй словарь подписей (appTabTitle).
    if (node.isCard && node._cardTitle && mine.title !== node._cardTitle) {
      push('card-title-changed', `Карточка «${id}»: в коде «${node._cardTitle}», в карте «${mine.title}»`, 'Приведи title к словарю appTabTitle');
    }
    if (node._kitStatus && mine.status !== node._kitStatus) {
      push('list-status-changed', `Список «${node.title}»: в коде состояние «${node._kitStatus}», в карте «${mine.status ?? '—'}»`, 'Обнови status');
    }
    // Покрытие штатных кнопок: кнопка кита на странице должна быть в карте,
    // и наоборот — кнопка кита не должна висеть на странице, где её нет.
    // Учитываются ТОЛЬКО штатные кнопки (kit): уникальные кнопки страниц
    // проверяются отдельно — по надписи в файле страницы.
    const covered = new Set(
      map
        .filter((n) => n.kind === 'action' && n.code?.component && KIT_COMPONENTS[n.code.component] && (n.links ?? []).includes(id))
        .map((n) => n.code.component),
    );
    for (const comp of node._kit ?? []) {
      if (!covered.has(comp)) {
        push(
          'control-button-missing',
          `На «${node.title}» есть штатная кнопка «${KIT_COMPONENTS[comp]?.title ?? comp}» (${comp}), а в карте её нет`,
          `Добавь узел действия с code.component = "${comp}" и ссылкой на ${id}`,
        );
      }
    }
    for (const comp of covered) {
      if (comp && !(node._kit ?? []).includes(comp)) {
        push(
          'control-button-stale',
          `В карте у «${node.title}» указана штатная кнопка «${KIT_COMPONENTS[comp]?.title ?? comp}» (${comp}), а на странице её нет`,
          `Убери ссылку на ${id} у узла с code.component = "${comp}"`,
        );
      }
    }
  }

  // 2. Узлы карты, которых нет в коде.
  for (const [id, node] of byId) {
    if (id.startsWith('tab.') && !derived.nodes.has(id)) {
      push('section-removed', `В карте есть раздел «${node.title}» (${id}), а в коде его нет`, 'Убери запись или восстанови раздел');
    }
    if (id.startsWith('menu.') && !derived.nodes.has(id)) {
      push('group-removed', `В карте есть группа меню «${node.title}» (${id}), а в коде её нет`, 'Убери запись');
    }
    if (id.startsWith('act.menu.') && !derived.nodes.has(id)) {
      push('menu-action-removed', `В карте есть кнопка меню «${node.title}» (${id}), а в коде её нет`, 'Убери запись');
    }
    const p = node.code?.path;
    if (p && !existsSync(join(root, p))) {
      push('path-missing', `Файл «${p}» из карты не найден на диске (узел «${node.title}»)`, 'Обнови code.path');
    }
    if (!node.summary || !String(node.summary).trim()) {
      push('summary-missing', `У узла «${node.title || node.id}» нет назначения (summary)`, 'Заполни summary в одну строку');
    }
    for (const link of node.links ?? []) {
      if (!byId.has(link)) {
        push('link-broken', `Узел «${node.title || node.id}» ссылается на несуществующий узел «${link}»`, 'Убери или добавь узел');
      }
    }
    if (Array.isArray(node.aliases) && node.aliases.includes(node.title)) {
      push('alias-duplicates-title', `У узла «${node.id}» псевдоним совпадает с каноническим названием`, 'Убери псевдоним');
    }
    if (!('ownerRenameable' in node)) {
      push('owner-renameable-missing', `У узла «${node.id}» нет поля ownerRenameable`, 'Проставь true/false');
    }
  }

  // 3. Штатные кнопки: узел-действие с code.component из кита должен указывать
  //    на общий компонент (он один на все списки).
  for (const node of byId.values()) {
    const comp = node.code?.component;
    if (node.id.startsWith('act.list.') && comp && KIT_COMPONENTS[comp] && node.kind === 'action') {
      const expected = KIT_COMPONENTS[comp].path;
      if (node.code?.path && node.code.path !== expected) {
        push('control-component-path', `Кнопка «${node.title}»: файл «${node.code.path}» ≠ общий компонент «${expected}»`, 'Укажи общий компонент — он один на все списки');
      }
    }
  }

  // 4. Уникальные кнопки страниц: надпись должна остаться в файле страницы.
  for (const node of byId.values()) {
    if (node.kind !== 'action' || !node.code?.path) continue;
    const file = join(root, node.code.path);
    if (!existsSync(file)) continue;
    if (node.id.startsWith('act.list.')) continue;
    const src = readFileSync(file, 'utf8');
    const needle = node.code?.label ?? node.title;
    if (!needle) continue;
    if (!src.includes(needle)) {
      push(
        'page-button-renamed',
        `Кнопка «${node.title}» (${node.id}) в файле ${node.code.path} не найдена — надпись поменяли или кнопку убрали`,
        'Обнови узел в карте или верни кнопку',
      );
    }
  }

  return { ok: issues.length === 0, issues, derived };
}

/** Форматирует отчёт для человека и для CI. */
export function formatIssues(issues) {
  if (!issues.length) return 'Карта функций в порядке: расхождений с кодом нет.';
  const lines = [`Расхождений карты функций с кодом: ${issues.length}.`];
  for (const i of issues) {
    lines.push(`  • [${i.code}] ${i.text}`);
    if (i.hint) lines.push(`      → ${i.hint}`);
  }
  return lines.join('\n');
}
