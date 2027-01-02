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

  it('directly updates float, int, uint, vector, color, mat3, and mat4 uniforms and skips unchanged ones', () => {
    const makeGroup = (shared: boolean) => {
      const buffer = new Float32Array(48);
      const values: unknown[] = new Array(48).fill(undefined);
      const updateRanges: object[] = [];
      const uFloat = { isNumberUniform: true, offset: 0, getType: () => 'float', nodeUniform: { node: { value: 1.5 } } };
      const uInt = { isNumberUniform: true, offset: 1, getType: () => 'int', nodeUniform: { node: { value: -7 } } };
      const uUint = { isNumberUniform: true, offset: 2, getType: () => 'uint', nodeUniform: { node: { value: 42 } } };
      const uVec2 = { isVector2Uniform: true, offset: 4, getType: () => 'vec2', nodeUniform: { node: { value: { x: 1, y: 2 } } } };
      const uVec3 = { isVector3Uniform: true, offset: 8, getType: () => 'vec3', nodeUniform: { node: { value: { x: 3, y: 4, z: 5 } } } };
      const uVec4 = { isVector4Uniform: true, offset: 12, getType: () => 'vec4', nodeUniform: { node: { value: { x: 6, y: 7, z: 8, w: 9 } } } };
      const uColor = { isColorUniform: true, offset: 16, getType: () => 'color', nodeUniform: { node: { value: { r: 0.25, g: 0.5, b: 0.75 } } } };
      const uMat3 = { isMatrix3Uniform: true, offset: 20, getType: () => 'mat3', nodeUniform: { node: { value: { elements: [1, 2, 3, 4, 5, 6, 7, 8, 9] } } } };
      const uMat4 = { isMatrix4Uniform: true, offset: 32, getType: () => 'mat4', nodeUniform: { node: { value: { elements: Array.from({ length: 16 }, (_, i) => i + 1) } } } };
      const uniforms = [uFloat, uInt, uUint, uVec2, uVec3, uVec4, uColor, uMat3, uMat4];
      const group = {
        isNodeUniformsGroup: true,
        groupNode: { shared },
        uniforms,
        values,
        buffer,
        updateRanges,
        addUniformUpdateRange(u: object) { updateRanges.push(u); },
        updateByType() { throw new Error('should not fall back to updateByType'); },
        update() { throw new Error('should not fall back to binding.update'); },
        clearUpdateRanges() { updateRanges.length = 0; },
      };
      return { group, buffer, updateRanges, uFloat, uInt, uUint, uVec2, uVec3, uVec4, uColor, uMat3, uMat4 };
    };

    for (const shared of [true, false]) {
      const g = makeGroup(shared);
      const u = uniformsOf([{ bindings: [g.group] }]);
      const sent: object[] = [];
      const r = { backend: { updateBinding: (b: object) => void sent.push(b) }, _nodes: { updateGroup: () => true } };
      const sendIt = (): void => {
        if (shared) sendSharedUniforms(u, r);
        else sendOwnUniforms(u, r);
      };

      sendIt();
      expect(sent).toEqual([g.group]);
      expect(g.buffer[0]).toBe(1.5);
      expect(new Int32Array(g.buffer.buffer)[1]).toBe(-7);
      expect(new Uint32Array(g.buffer.buffer)[2]).toBe(42);
      expect([...g.buffer.subarray(4, 6)]).toEqual([1, 2]);
      expect([...g.buffer.subarray(8, 11)]).toEqual([3, 4, 5]);
      expect([...g.buffer.subarray(12, 16)]).toEqual([6, 7, 8, 9]);
      expect([...g.buffer.subarray(16, 19)]).toEqual([0.25, 0.5, 0.75]);
      expect([g.buffer[20], g.buffer[21], g.buffer[22], g.buffer[24], g.buffer[25], g.buffer[26], g.buffer[28], g.buffer[29], g.buffer[30]]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect([...g.buffer.subarray(32, 48)]).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));

      // No changes: nothing sent.
      sent.length = 0;
      sendIt();
      expect(sent).toEqual([]);

      // Change one element in mat4 and one int.
      g.uInt.nodeUniform.node.value = -99;
      g.uMat4.nodeUniform.node.value.elements[15] = 200;
      sendIt();
      expect(sent).toEqual([g.group]);
      expect(new Int32Array(g.buffer.buffer)[1]).toBe(-99);
      expect(g.buffer[47]).toBe(200);
    }
  });

  it('skips redundant updateGroup calls when shared groupNode.version is unchanged, and re-runs on version bump or object updateType', () => {
    const versioned = { isNodeUniformsGroup: true, groupNode: { shared: true, updateType: 'render', version: 1 }, updateRanges: [1], cleared: 0, update: () => true, clearUpdateRanges() { this.cleared += 1; } };
    const perObject = { isNodeUniformsGroup: true, groupNode: { shared: true, updateType: 'object', version: 1 }, updateRanges: [1], cleared: 0, update: () => true, clearUpdateRanges() { this.cleared += 1; } };
    const u = uniformsOf([{ bindings: [versioned, perObject] }]);
    let askedVersioned = 0;
    let askedObject = 0;
    const sent: object[] = [];
    const r = {
      backend: { updateBinding: (b: object) => void sent.push(b) },
      _nodes: {
        updateGroup: (b: object) => {
          if (b === versioned) askedVersioned += 1;
          else askedObject += 1;
          return true;
        },
      },
    };
    sendSharedUniforms(u, r);
    sendSharedUniforms(u, r);
    expect([askedVersioned, askedObject]).toEqual([1, 2]);
    versioned.groupNode.version = 2;
    sendSharedUniforms(u, r);
    expect([askedVersioned, askedObject]).toEqual([2, 3]);
  });
});
