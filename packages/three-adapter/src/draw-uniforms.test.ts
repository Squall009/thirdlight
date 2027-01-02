import { describe, expect, it } from 'vitest';
import { NodeFrame, NodeUpdateType } from 'three/webgpu';
import { runShared, sendOwnUniforms, sendSharedUniforms, sharedNodeOf, uniformsOf } from './draw-uniforms';
import type { AimedFrame } from './node-inputs';

function node(type: string, answer?: boolean) {
  const n = {
    runs: 0,
    of: undefined as object | undefined,
    getUpdateType: () => type,
    updateReference: () => n.of ?? n,
    update: () => {
      n.runs += 1;
      return answer;
    },
  };
  return n;
}

const frameOf = (): AimedFrame & { renderId: number; frameId: number } => {
  const f = new NodeFrame() as unknown as AimedFrame & { renderId: number; frameId: number };
  f.renderId = 1;
  f.frameId = 1;
  return f;
};

describe('what draws share is worked out', () => {
  it('once a render or once a frame, as three does', () => {
    const [render, frame] = [node(NodeUpdateType.RENDER), node(NodeUpdateType.FRAME)];
    const f = frameOf();
    const run = (): void => runShared([sharedNodeOf(render), sharedNodeOf(frame)], f);
    run();
    run();
    expect([render.runs, frame.runs]).toEqual([1, 1]);
    f.renderId = 2;
    run();
    run();
    expect([render.runs, frame.runs]).toEqual([2, 1]);
    f.frameId = 2;
    f.renderId = 3;
    run();
    expect([render.runs, frame.runs]).toEqual([3, 2]);
  });

  it('again after a render within this one had it worked out for its own camera', () => {
    const n = node(NodeUpdateType.RENDER);
    const f = frameOf();
    runShared([sharedNodeOf(n)], f);
    // (three itself runs it there, for a draw that is not kept.)
    f.renderId = 2;
    f.updateNode(n);
    f.renderId = 1;
    runShared([sharedNodeOf(n)], f);
    expect(n.runs).toBe(3);
  });

  it('each time where it hangs on the object, on what it refers to, or was not done', () => {
    const [object, unfinished, elsewhere] = [node(NodeUpdateType.OBJECT), node(NodeUpdateType.RENDER, false), node(NodeUpdateType.OBJECT)];
    elsewhere.of = {};
    const f = frameOf();
    for (let i = 0; i < 3; i += 1) runShared([object, unfinished, elsewhere].map(sharedNodeOf), f);
    expect([object.runs, unfinished.runs, elsewhere.runs]).toEqual([3, 3, 3]);
  });

  it('for each renderer by itself', () => {
    const n = node(NodeUpdateType.RENDER);
    const [a, b] = [frameOf(), frameOf()];
    runShared([sharedNodeOf(n)], a);
    runShared([sharedNodeOf(n)], b);
    runShared([sharedNodeOf(n)], a);
    expect(n.runs).toBeGreaterThanOrEqual(2);
  });
});

describe('the uniforms of a kept draw', () => {
  const binding = (shared: boolean, changed: boolean) => ({ isNodeUniformsGroup: true, groupNode: { shared }, updateRanges: [1], cleared: 0, update: () => changed, clearUpdateRanges() { this.cleared += 1; } });

  it('are sent where they changed: its own at once, the shared ones when three says they are due', () => {
    const [own, still, shared, done] = [binding(false, true), binding(false, false), binding(true, true), binding(true, true)];
    const u = uniformsOf([{ bindings: [shared, { isSampledTexture: true }, done] }, { bindings: [own, still] }]);
    const sent: object[] = [];
    const r = { backend: { updateBinding: (b: object) => void sent.push(b) }, _nodes: { updateGroup: (b: object) => b !== done } };
    sendOwnUniforms(u, r);
    expect(sent).toEqual([own]);
    expect([own.cleared, still.cleared]).toEqual([1, 1]);
    sendSharedUniforms(u, r);
    expect(sent).toEqual([own, shared]);
    expect([shared.cleared, done.cleared]).toEqual([1, 0]);
  });

  it('are compared by three itself where one of them is of a kind only it knows', () => {
    const asked = { ...binding(true, true), uniforms: [{ isNumberUniform: true, offset: 0, nodeUniform: { node: { value: 1 } } }, { offset: 4, nodeUniform: { node: { value: {} } } }], values: [1] };
    const sent: object[] = [];
    sendSharedUniforms(uniformsOf([{ bindings: [asked] }]), { backend: { updateBinding: (b: object) => void sent.push(b) }, _nodes: { updateGroup: () => true } });
    expect(sent).toEqual([asked]);
  });

  it('are held once for all draws of a program', () => {
    const b = binding(true, false);
    expect(uniformsOf([{ bindings: [b] }]).shared[0]).toBe(uniformsOf([{ bindings: [b] }]).shared[0]);
  });
});
