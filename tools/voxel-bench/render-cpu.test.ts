/**
 * The render-CPU capture's counting on a renderer shaped as three r187's (its pass, projection, render list, draw,
 * refresh, node and binding members), driven by hand frame by frame: what each pass is credited with, a nested pass's
 * time and counts kept out of its parent's, and the renderer exactly as it was once the capture ends.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readRenderCpu, startRenderCpu, summarizeRenderCpu } from './render-cpu';

class FakePipeline {
  project(o: { children: unknown[] }): void {
    for (const c of o.children) this.project(c as { children: unknown[] });
  }
  pushRenderItem(): void {}
}

class FakeRenderer {
  target: { texture: { name: string }; width: number; height: number; depthTexture: null } | null = null;
  readonly drawingPipeline = new FakePipeline();
  readonly _nodes = { needsRefresh: (o: { full: boolean }) => (o.full ? 2 : 0), nodeFrame: { updateNode: () => undefined } };
  readonly backend = { updateBinding: () => undefined, device: { queue: { writeBuffer: () => undefined } } };
  getRenderTarget() {
    return this.target;
  }
  /** A pass: walks the scene, lists its meshes and draws them; a mesh with `shadow` draws the shadow pass inside its own. */
  _renderScene(scene: { name: string; children: Array<{ type?: string; geometry?: object; children: unknown[]; full: boolean; shadow?: boolean }> }, camera: { name: string }): void {
    this.drawingPipeline.project(scene);
    for (const _ of scene.children) this.drawingPipeline.pushRenderItem();
    for (const o of scene.children) this._renderObjectDirect(o);
  }
  _renderObjectDirect(o: { full: boolean; shadow?: boolean }): void {
    if (this._nodes.needsRefresh(o) === 2) {
      this._nodes.nodeFrame.updateNode();
      this._nodes.nodeFrame.updateNode();
      this.backend.updateBinding();
    }
    if (o.shadow === true) {
      const was = this.target;
      this.target = { texture: { name: 'shadow' }, width: 1024, height: 1024, depthTexture: null };
      this._renderScene({ name: 'casters', children: [{ children: [], full: false }] }, { name: 'sun' });
      this.target = was;
    }
    this.backend.device.queue.writeBuffer();
  }
}

const frames: Array<() => void> = [];
const g = globalThis as unknown as { requestAnimationFrame?: (f: () => void) => void; __tlVoxelPlay?: unknown; __tlRenderCpu?: unknown };

afterEach(() => {
  delete g.requestAnimationFrame;
  delete g.__tlVoxelPlay;
  delete g.__tlRenderCpu;
  frames.length = 0;
});

describe('the render-CPU capture', () => {
  it('credits each pass with its own walk, list, draws, refreshes, node updates and writes; a nested pass apart', () => {
    g.requestAnimationFrame = (f) => void frames.push(f);
    const r = new FakeRenderer();
    const ownNodeUpdate = r._nodes.nodeFrame.updateNode;
    g.__tlVoxelPlay = { renderer: () => r };
    expect(startRenderCpu(2)).toBe(true);
    const scene = { name: 'world', children: [{ type: 'Mesh', geometry: { indirect: {} }, children: [{ children: [] }], full: true }, { type: 'Mesh', children: [], full: false, shadow: true }] };
    const tick = (): void => frames.shift()!();
    r._renderScene(scene, { name: 'eye' });
    tick();
    tick(); // a frame that drew nothing
    r._renderScene(scene, { name: 'eye' });
    r.backend.device.queue.writeBuffer(); // outside any pass
    tick();
    const s = readRenderCpu()!;
    expect(s.capturing).toBe(false);
    expect(s.idle).toBe(1);
    const sum = summarizeRenderCpu(s.frames);
    expect(sum.frames).toBe(2);
    const world = sum.passes.find((p) => p.key === 'world → canvas (eye)')!;
    const shadow = sum.passes.find((p) => p.key === 'casters → shadow 1024x1024 (sun)')!;
    // The world: 4 objects walked (scene, two meshes, one child), 2 listed and drawn, one full refresh (2 node updates, 1 binding), 2 buffer writes.
    expect([world.calls, world.walked, world.items, world.drawn, world.refreshFull, world.refreshNone, world.nodeUpdates, world.uniformWrites, world.bufferWrites]).toEqual([1, 4, 2, 2, 1, 1, 2, 1, 2]);
    expect([shadow.calls, shadow.walked, shadow.items, shadow.drawn, shadow.refreshNone, shadow.bufferWrites]).toEqual([1, 2, 1, 1, 1, 1]);
    // Draws by kind: the full refresh credited to the draw that had it; the shadow pass drawn inside a draw kept out of its ms.
    expect(world.kinds.map(([k, drawn, full, , indirect]) => [k, drawn, full, indirect])).toEqual([['Mesh ?', 2, 1, 1]]);
    expect(world.walkedHidden).toBe(0);
    expect(world.selfMs).toBeGreaterThanOrEqual(0);
    expect(sum.outside.bufferWrites).toBe(0.5);
    // The capture over: no wrapper left on the instance or its parts, own members as they were.
    expect(Object.prototype.hasOwnProperty.call(r, '_renderScene')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(r.drawingPipeline, 'project')).toBe(false);
    expect(r._nodes.nodeFrame.updateNode).toBe(ownNodeUpdate);
  });

  it('tags an instance set row draw and counts the set draws the walk met', () => {
    g.requestAnimationFrame = (f) => void frames.push(f);
    const r = new FakeRenderer();
    g.__tlVoxelPlay = { renderer: () => r };
    expect(startRenderCpu(1)).toBe(true);
    const row = { type: 'Mesh', children: [], full: false, userData: { __tlCopyRow: {}, tlInstanceSet: true } };
    const hidden = { type: 'Mesh', children: [], full: false, visible: false, userData: { tlInstanceSet: true } };
    r._renderScene({ name: 'world', children: [row, { type: 'SkinnedMesh', children: [], full: false }] }, { name: 'eye' });
    r.drawingPipeline.project(hidden as never);
    frames.shift()!();
    const world = summarizeRenderCpu(readRenderCpu()!.frames).passes[0]!;
    expect(world.walkedSets).toBe(1);
    expect(world.kinds.map(([k, drawn]) => [k, drawn]).sort()).toEqual([['SkinnedMesh ?', 1], ['set Mesh ?', 1]]);
  });

  it('answers false on a page without a renderer', () => {
    g.requestAnimationFrame = (f) => void frames.push(f);
    g.__tlVoxelPlay = { renderer: () => null };
    expect(startRenderCpu(1)).toBe(false);
    expect(readRenderCpu()).toBeNull();
  });
});
