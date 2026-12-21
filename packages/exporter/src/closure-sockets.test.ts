import { describe, expect, it } from 'vitest';
import type { PrefabDefinition } from '@thirdlight/project-model';

import { scriptUsesSockets, usesSockets } from './content-closure';

const artifact = (code: string) => ({ bytes: new TextEncoder().encode(code) }) as Parameters<typeof usesSockets>[2][number];

describe('usesSockets', () => {
  it('detects real socket runtime API calls in compiled scripts', () => {
    expect(scriptUsesSockets("ctx.sockets.attach('a')")).toBe(true);
    expect(scriptUsesSockets("ctx?.sockets?.detach('a')")).toBe(true);
    expect(scriptUsesSockets('const s = ctx.sockets;')).toBe(true);
    expect(scriptUsesSockets('e.sockets.attach(t)')).toBe(true);
    expect(scriptUsesSockets('e.sockets?.nodePose(t)')).toBe(true);
    expect(scriptUsesSockets('sockets.attachedTo(id)')).toBe(true);
    expect(scriptUsesSockets('sockets.list()')).toBe(true);
  });

  it('ignores unrelated item or UI references to sockets', () => {
    expect(scriptUsesSockets('return{sockets:n,slots:o}')).toBe(false);
    expect(scriptUsesSockets('if(a.sockets>0)show()')).toBe(false);
    expect(scriptUsesSockets('" ("+b+" sockets)"')).toBe(false);
    expect(scriptUsesSockets('const sockets = 3;')).toBe(false);
    expect(scriptUsesSockets('item.sockets.length')).toBe(false);
  });

  it('checks scene entities, prefabs, and behavior artifacts together', () => {
    const emptyPrefab = { entities: [] } as unknown as PrefabDefinition;
    expect(usesSockets([{ entities: [] }], [emptyPrefab], [artifact('return{sockets:n,slots:o}')])).toBe(false);
    expect(usesSockets([{ entities: [{ components: { socketAttach: { target: 'a', node: 'hand' } } }] }], [], [])).toBe(true);
    expect(usesSockets([], [{ entities: [{ components: { animator: { lookAt: { target: 'x' } } } }] } as unknown as PrefabDefinition], [])).toBe(true);
    expect(usesSockets([], [], [artifact('ctx.sockets.detach("x")')])).toBe(true);
  });
});
