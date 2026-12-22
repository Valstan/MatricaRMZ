import { describe, expect, it } from 'vitest';

import { headerDropTarget } from './listColumnHeaderState.js';

const cells = [
  { id: 'a', left: 0, width: 100 },
  { id: 'b', left: 100, width: 100 },
  { id: 'c', left: 200, width: 100 },
];

describe('headerDropTarget — куда встанет колонка при перетаскивании шапки', () => {
  it('левая половина чужой шапки — before, правая — after', () => {
    expect(headerDropTarget(20, cells, 'c')).toEqual({ id: 'a', position: 'before' });
    expect(headerDropTarget(80, cells, 'c')).toEqual({ id: 'a', position: 'after' });
    expect(headerDropTarget(120, cells, 'a')).toEqual({ id: 'b', position: 'before' });
    expect(headerDropTarget(180, cells, 'a')).toEqual({ id: 'b', position: 'after' });
  });

  it('своя колонка целью не считается — бросок на себя порядок не меняет', () => {
    expect(headerDropTarget(20, cells, 'a')).toBeNull();
    expect(headerDropTarget(120, cells, 'b')).toBeNull();
  });

  it('вне шапок цели нет', () => {
    expect(headerDropTarget(-5, cells, 'a')).toBeNull();
    expect(headerDropTarget(400, cells, 'a')).toBeNull();
  });
});
