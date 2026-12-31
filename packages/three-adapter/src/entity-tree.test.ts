import { describe, expect, it } from 'vitest';

import { EntityTree } from './entity-tree';

function setup() {
  const parents = new Map<string, string | null>();
  const nodes = new Map<string, string>();
  let asked = 0;
  const tree = new EntityTree<string>({ has: (id) => parents.has(id), node: (id) => ((asked += 1), nodes.get(id)) });
  const put = (id: string, parent: string | null, shows = true): void => {
    tree.move(id, parents.get(id) ?? null, parent);
    parents.set(id, parent);
    if (shows) nodes.set(id, `node of ${id}`);
  };
  const take = (id: string): void => {
    tree.move(id, parents.get(id) ?? null, null);
    parents.delete(id);
    nodes.delete(id);
  };
  let revision = 0;
  return { tree, put, take, asked: () => asked, nodes: (id: string, again = true) => tree.nodesFrom(id, (revision += again ? 1 : 0)) };
}

describe('EntityTree', () => {
  it('goes down from an entity to all that hang below it, itself first, whatever they came as', () => {
    const s = setup();
    s.put('leaf', 'branch');
    s.put('branch', 'root', false);
    s.put('root', null);
    s.put('other', null);
    expect(s.nodes('root')).toEqual(['node of root', 'node of leaf']);
    expect(s.nodes('branch')).toEqual(['node of leaf']);
    expect([...s.tree.below(['root', 'other'])].sort()).toEqual(['branch', 'leaf', 'other', 'root']);
    s.put('leaf', 'other');
    expect([s.nodes('root'), s.nodes('other')]).toEqual([['node of root'], ['node of other', 'node of leaf']]);
    s.put('leaf', null);
    expect(s.nodes('other')).toEqual(['node of other']);
  });

  it('has the children of one that left hang under it again when it comes back, and none below it until then', () => {
    const s = setup();
    s.put('root', null);
    s.put('leaf', 'root');
    s.take('root');
    expect([s.nodes('root'), s.nodes('leaf')]).toEqual([[], ['node of leaf']]);
    s.put('root', null);
    expect(s.nodes('root')).toEqual(['node of root', 'node of leaf']);
    s.take('leaf');
    expect(s.nodes('root')).toEqual(['node of root']);
  });

  it('ends where a cycle of parents closes', () => {
    const s = setup();
    s.put('a', 'c');
    s.put('b', 'a');
    s.put('c', 'b');
    expect([...s.nodes('a')].sort()).toEqual(['node of a', 'node of b', 'node of c']);
  });

  it('looks the nodes up once for each entity asked for until something came or went', () => {
    const s = setup();
    s.put('root', null);
    s.put('leaf', 'root');
    const first = s.nodes('root');
    const asked = s.asked();
    expect(s.nodes('root', false)).toBe(first);
    expect(s.asked()).toBe(asked);
    expect(s.nodes('leaf', false)).toEqual(['node of leaf']);
    s.put('late', 'root');
    expect(s.nodes('root')).toEqual(['node of root', 'node of late', 'node of leaf']);
  });
});
