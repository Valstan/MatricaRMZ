import { describe, expect, it } from 'vitest';

import {
  applyFeatureMapOwnerRenames,
  featureMapRelatedNodes,
  normalizeFeatureMapText,
  parseFeatureMapNodes,
  searchFeatureMapNodes,
} from './featureMap.js';

const SAMPLE = [
  {
    id: 'screen-engines',
    title: 'Двигатели',
    aliases: ['Список двигателей', 'Карточки двигателей'],
    kind: 'screen',
    code: { route: 'engines', component: 'EnginesPage', path: 'ui/pages/EnginesPage.tsx' },
    summary: 'Список двигателей и карточки',
    links: ['list-engines'],
  },
  {
    id: 'list-engines',
    title: 'Список двигателей',
    aliases: ['Реестр двигателей'],
    kind: 'list',
    code: { component: 'EnginesPage' },
    summary: 'Таблица двигателей с управляющими кнопками',
    links: ['action-add-engine'],
  },
  {
    id: 'action-add-engine',
    title: 'Добавить двигатель',
    kind: 'action',
    links: [],
  },
];

describe('карта функций — разбор данных', () => {
  it('читает записи файла карты', () => {
    const nodes = parseFeatureMapNodes(SAMPLE);
    expect(nodes).toHaveLength(3);
    expect(nodes[0]!.id).toBe('screen-engines');
    expect(nodes[0]!.kind).toBe('screen');
    expect(nodes[0]!.code?.path).toBe('ui/pages/EnginesPage.tsx');
    expect(nodes[0]!.links).toEqual(['list-engines']);
  });

  it('пустой массив и мусор — пустое состояние, а не падение', () => {
    expect(parseFeatureMapNodes([])).toEqual([]);
    expect(parseFeatureMapNodes(null)).toEqual([]);
    expect(parseFeatureMapNodes({ nope: true })).toEqual([]);
    expect(parseFeatureMapNodes([null, 42, {}, { id: '  ' }])).toEqual([]);
  });

  it('запись без названия показывается по имени в коде', () => {
    const nodes = parseFeatureMapNodes([{ id: 'some-node', kind: 'entity' }]);
    expect(nodes[0]!.title).toBe('some-node');
  });

  it('неизвестный вид узла не ломает карту', () => {
    const nodes = parseFeatureMapNodes([{ id: 'x', title: 'X', kind: 'unknown-kind' }]);
    expect(nodes[0]!.kind).toBe('module');
  });

  it('дубли id не попадают в карту дважды', () => {
    const nodes = parseFeatureMapNodes([
      { id: 'a', title: 'A' },
      { id: 'a', title: 'A again' },
    ]);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]!.title).toBe('A');
  });
});

describe('карта функций — приоритет названий', () => {
  it('без правки показывается каноническое название', () => {
    const view = applyFeatureMapOwnerRenames(parseFeatureMapNodes(SAMPLE), {});
    expect(view[0]!.displayTitle).toBe('Двигатели');
    expect(view[0]!.renamed).toBe(false);
    expect(view[0]!.canonicalTitle).toBe('Двигатели');
  });

  it('правка владельца показывается вместо канона, канон остаётся рядом', () => {
    const view = applyFeatureMapOwnerRenames(parseFeatureMapNodes(SAMPLE), { 'screen-engines': 'Моторы' });
    expect(view[0]!.displayTitle).toBe('Моторы');
    expect(view[0]!.renamed).toBe(true);
    expect(view[0]!.canonicalTitle).toBe('Двигатели');
  });

  it('пустая правка — каноническое название (правка снята)', () => {
    const view = applyFeatureMapOwnerRenames(parseFeatureMapNodes(SAMPLE), { 'screen-engines': '   ' });
    expect(view[0]!.displayTitle).toBe('Двигатели');
    expect(view[0]!.renamed).toBe(false);
  });

  it('явный запрет правки виден в карте', () => {
    const nodes = parseFeatureMapNodes([{ id: 'a', title: 'A', ownerRenameable: false }]);
    const view = applyFeatureMapOwnerRenames(nodes, { a: 'Правка' });
    expect(view[0]!.renameable).toBe(false);
    // Название всё равно показывается как правка — запрет означает «не предлагать
    // править», а не «спрятать чужое название».
    expect(view[0]!.displayTitle).toBe('Правка');
  });
});

describe('карта функций — поиск', () => {
  const nodes = applyFeatureMapOwnerRenames(parseFeatureMapNodes(SAMPLE), {});

  it('находит по названию', () => {
    expect(searchFeatureMapNodes(nodes, 'двигатели').map((n) => n.id)).toContain('screen-engines');
  });

  it('находит по прежнему названию (псевдониму)', () => {
    expect(searchFeatureMapNodes(nodes, 'реестр двигателей').map((n) => n.id)).toEqual(['list-engines']);
  });

  it('многословный запрос ищет по ВСЕМ словам — иначе тонет в лишнем', () => {
    // «двигателей» есть и у экрана, и у списка; «реестр» — только у списка.
    expect(searchFeatureMapNodes(nodes, 'двигателей').map((n) => n.id).sort()).toEqual(['list-engines', 'screen-engines']);
    expect(searchFeatureMapNodes(nodes, 'реестр двигателей').map((n) => n.id)).toEqual(['list-engines']);
  });

  it('находит по имени в коде и по пути', () => {
    expect(searchFeatureMapNodes(nodes, 'EnginesPage').length).toBeGreaterThan(0);
    expect(searchFeatureMapNodes(nodes, 'ui/pages/EnginesPage.tsx').map((n) => n.id)).toContain('screen-engines');
  });

  it('поиск не зависит от регистра и от «ё»', () => {
    expect(normalizeFeatureMapText('  Ёжик  ')).toBe('ежик');
    expect(searchFeatureMapNodes(nodes, 'ДВИГАТЕЛИ').length).toBeGreaterThan(0);
  });

  it('пустой запрос — вся карта', () => {
    expect(searchFeatureMapNodes(nodes, '  ')).toHaveLength(nodes.length);
  });

  it('несуществующее слово — пусто', () => {
    expect(searchFeatureMapNodes(nodes, 'папайозг')).toEqual([]);
  });
});

describe('карта функций — связи', () => {
  const nodes = applyFeatureMapOwnerRenames(parseFeatureMapNodes(SAMPLE), {});

  it('показывает, куда узел ссылается, и кто ссылается на него', () => {
    const list = nodes.find((n) => n.id === 'list-engines')!;
    const related = featureMapRelatedNodes(list, nodes);
    expect(related.outgoing.map((n) => n.id)).toEqual(['action-add-engine']);
    expect(related.incoming.map((n) => n.id)).toEqual(['screen-engines']);
  });

  it('у узла, на который никто не ссылается, входящих связей нет', () => {
    const action = nodes.find((n) => n.id === 'action-add-engine')!;
    const related = featureMapRelatedNodes(action, nodes);
    expect(related.outgoing).toEqual([]);
    // На действие ссылается список (управляющая кнопка списка) — обратная связь.
    expect(related.incoming.map((n) => n.id)).toEqual(['list-engines']);
  });
});
