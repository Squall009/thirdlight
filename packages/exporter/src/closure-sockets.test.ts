import { describe, expect, it } from 'vitest';
import type { AnimatorController, PrefabDefinition } from '@thirdlight/project-model';

import { scriptUsesSockets, usesSockets } from './content-closure';

const artifact = (code: string) => ({ bytes: new TextEncoder().encode(code) }) as Parameters<typeof usesSockets>[2][number];

describe('usesSockets', () => {
  it('detects real socket runtime API calls in compiled scripts', () => {
    expect(scriptUsesSockets("ctx.sockets.attach('a')")).toBe(true);
    expect(scriptUsesSockets("ctx?.sockets?.detach('a')")).toBe(true);
    expect(scriptUsesSockets('const s = ctx.sockets;')).toBe(true);
    expect(scriptUsesSockets('const s = c.sockets; s.attach()')).toBe(true);
    expect(scriptUsesSockets('e.sockets.attach(t)')).toBe(true);
    expect(scriptUsesSockets('e.sockets?.nodePose(t)')).toBe(true);
    expect(scriptUsesSockets('sockets.attachedTo(id)')).toBe(true);
    expect(scriptUsesSockets('sockets.list()')).toBe(true);
    expect(scriptUsesSockets('ctx["sockets"]')).toBe(true);
    expect(scriptUsesSockets("t['sockets'].attach(e)")).toBe(true);
    expect(scriptUsesSockets('helper(c.sockets)')).toBe(true);
    expect(scriptUsesSockets('if (c.sockets !== undefined) foo(c.sockets)')).toBe(true);
  });

  it('detects minified and nested destructuring of sockets', () => {
    expect(scriptUsesSockets('const{sockets:o}=t;o.attach(e)')).toBe(true);
    expect(scriptUsesSockets('let{a,sockets:o}=t;')).toBe(true);
    expect(scriptUsesSockets('({sockets:o}=t)')).toBe(true);
    expect(scriptUsesSockets('function f({sockets:o}){o.nodePose(e)}')).toBe(true);
    expect(scriptUsesSockets('const f=({sockets:o})=>o.list()')).toBe(true);
    expect(scriptUsesSockets('const f=(a,{sockets:o})=>{o.attach(e)}')).toBe(true);
    expect(scriptUsesSockets('const{ctx:{sockets:o}}=x')).toBe(true);
    expect(scriptUsesSockets('for(const{sockets:o}of list)o.list()')).toBe(true);
    expect(scriptUsesSockets('update({sockets:o}){o.detach(1)}')).toBe(true);
  });

  it('ignores unrelated item or UI references to sockets', () => {
    expect(scriptUsesSockets('return{sockets:n,slots:o}')).toBe(false);
    expect(scriptUsesSockets('if(a.sockets>0)show()')).toBe(false);
    expect(scriptUsesSockets('`Sockets: ${a.sockets}`')).toBe(false);
    expect(scriptUsesSockets('" ("+b+" sockets)"')).toBe(false);
    expect(scriptUsesSockets('const sockets = 3;')).toBe(false);
    expect(scriptUsesSockets('item.sockets.length')).toBe(false);
    expect(scriptUsesSockets('foo({sockets:n,slots:o});')).toBe(false);
  });

  it('checks scene entities, prefabs, behavior artifacts and animators together', () => {
    const emptyPrefab = { entities: [] } as unknown as PrefabDefinition;
    expect(usesSockets([{ entities: [] }], [emptyPrefab], [artifact('return{sockets:n,slots:o}')])).toBe(false);
    expect(usesSockets([{ entities: [{ components: { socketAttach: { target: 'a', node: 'hand' } } }] }], [], [])).toBe(true);
    expect(usesSockets([], [{ entities: [{ components: { animator: { lookAt: { target: 'x' } } } }] } as unknown as PrefabDefinition], [])).toBe(true);
    expect(usesSockets([], [], [artifact('ctx.sockets.detach("x")')])).toBe(true);
    const moves = (kind: string): AnimatorController => ({ states: [{ motion: { kind } }] }) as unknown as AnimatorController;
    expect(usesSockets([], [], [], [moves('clip'), moves('blend1d')])).toBe(false);
    expect(usesSockets([], [], [], [moves('clip'), moves('match')])).toBe(true);
  });
});
