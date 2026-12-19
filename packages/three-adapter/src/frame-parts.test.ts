/**
 * The frame's parts on a page that writes captures: the two-pass frame's draws counted by pass (with three's own
 * render-object path and the real pass rule), submit and acquire as spans, readbacks counted by owner.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { threadProfiler } from '@thirdlight/shared';

import { FrameParts, frameParts, installFrameParts, readbackOwner } from './frame-parts';
import { OccludeeRegistry } from './occludees';
import { AFTER_PYRAMID_KEY, TwoPassFrame } from './occlusion-passes';
import { wgslRenderer } from './test-wgsl';

/** A device whose buffers answer their maps when the test says (its queue and buffer making are the parts wrapped). */
function fakeDevice() {
  const pending: Array<() => void> = [];
  const later = (): Promise<void> => new Promise<void>((resolve) => pending.push(resolve));
  const device = {
    created: 0,
    createBuffer(descriptor: { usage: number }) {
      device.created += 1;
      return { usage: descriptor.usage, mapAsync: () => later() };
    },
    queue: { submitted: 0, submit(_b: unknown) { device.queue.submitted += 1; }, onSubmittedWorkDone: () => later() },
  };
  const context = { acquired: 0, getCurrentTexture() { context.acquired += 1; return {}; } };
  return { device, context, answerAll: async () => { for (const r of pending.splice(0)) r(); await Promise.resolve(); await Promise.resolve(); } };
}

const spanNames = (): string[] => threadProfiler.read(1).own[0]!.spans.map((s) => s.name);

describe('frame parts', () => {
  it('counts readbacks by owner, in flight and answered; wraps only read buffers; submit and acquire are spans', async () => {
    const parts = new FrameParts();
    const { device, context, answerAll } = fakeDevice();
    parts.installDevice(device);
    parts.installContext(context);
    // A second install of the same device wraps nothing twice.
    parts.installDevice(device);
    const read = device.createBuffer({ usage: 0x0001 | 0x0008 }) as { mapAsync: () => Promise<void> };
    const write = device.createBuffer({ usage: 0x0002 | 0x0004 }) as { mapAsync: () => Promise<void> };
    threadProfiler.beginFrame();
    void parts.withOwner('occlusion', () => read.mapAsync());
    void parts.withOwner('occlusion', () => read.mapAsync());
    void parts.withOwner('headroom', () => device.queue.onSubmittedWorkDone());
    void read.mapAsync();
    void write.mapAsync();
    device.queue.submit([]);
    context.getCurrentTexture();
    threadProfiler.endFrame();
    expect(spanNames()).toEqual(['queue submit', 'canvas texture acquire']);
    expect(device.queue.submitted).toBe(1);
    expect(context.acquired).toBe(1);
    let d = parts.diagnostics();
    expect(d.readbacks.occlusion).toMatchObject({ started: 2, inFlight: 2, mostInFlight: 2, done: 0 });
    expect(d.readbacks.headroom).toMatchObject({ started: 1, inFlight: 1 });
    // A map no owner named is "other"; a buffer made without MAP_READ is not a readback.
    expect(d.readbacks.other).toMatchObject({ started: 1 });
    expect(d.readbacks.timestamps.started).toBe(0);
    expect([d.submits, d.acquires]).toEqual([1, 1]);
    await answerAll();
    d = parts.diagnostics();
    expect(d.readbacks.occlusion).toMatchObject({ started: 2, inFlight: 0, done: 2, mostInFlight: 2 });
    expect(d.readbacks.headroom).toMatchObject({ done: 1, inFlight: 0 });
  });

  it('installs on a WebGPU renderer\'s device and canvas only; a page that measures nothing names no owner', () => {
    const { device, context } = fakeDevice();
    const before = frameParts.on;
    expect(installFrameParts({ backend: { isWebGPUBackend: false, device } })).toBe(false);
    expect(frameParts.on).toBe(before);
    // Without an install, an owner is only the call.
    if (!frameParts.on) expect(readbackOwner('exposure', () => 7)).toBe(7);
    expect(installFrameParts({ backend: { isWebGPUBackend: true, device }, domElement: { getContext: (k: string) => (k === 'webgpu' ? context : null) } })).toBe(true);
    expect(frameParts.on).toBe(true);
    void readbackOwner('exposure', () => (device.createBuffer({ usage: 1 }) as { mapAsync: () => Promise<void> }).mapAsync());
    expect(frameParts.diagnostics().readbacks.exposure.started).toBeGreaterThanOrEqual(1);
    threadProfiler.beginFrame();
    context.getCurrentTexture();
    threadProfiler.endFrame();
    expect(frameParts.diagnostics().acquires).toBeGreaterThanOrEqual(1);
  });

  it('the two-pass frame counts each pass\'s lists and draws; draws counted equal three\'s renderObject calls, and no span is a draw', () => {
    const renderer = wgslRenderer();
    let objectCalls = 0;
    const r = renderer as unknown as { renderObject: (...a: unknown[]) => void; getRenderObjectFunction(): ((...a: unknown[]) => void) | null };
    r.renderObject = () => {
      objectCalls += 1;
    };
    const scene = new THREE.Scene();
    const opaque = new THREE.MeshStandardMaterial();
    const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 });
    const box = new THREE.BoxGeometry();
    const meshes = [new THREE.Mesh(box, opaque), new THREE.Mesh(box, opaque), new THREE.Mesh(box, opaque), new THREE.Mesh(box, glass), new THREE.Mesh(box, glass)];
    const after = new THREE.Mesh(box, opaque);
    after.userData[AFTER_PYRAMID_KEY] = true;
    meshes.push(after);
    for (const m of meshes) scene.add(m);
    const camera = new THREE.PerspectiveCamera();
    // Three's walk: every visible mesh through the render-object function the pass set.
    const render = (s: THREE.Object3D, c: THREE.Camera): void => {
      const fn = r.getRenderObjectFunction()!;
      s.traverseVisible((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh === true) fn(m, s, c, m.geometry, m.material, null, null, null, null);
      });
    };
    const frame = new TwoPassFrame(renderer, new OccludeeRegistry());
    frameParts.on = true;
    const base = frameParts.diagnostics().passes;
    threadProfiler.beginFrame();
    for (let i = 0; i < 3; i += 1) frame.draw(render, scene, camera, { depthTexture: null } as unknown as THREE.RenderTarget);
    threadProfiler.endFrame();
    const p = frameParts.diagnostics().passes;
    const delta = (k: 'first' | 'second', f: string): number => (p[k] as unknown as Record<string, number>)[f]! - (base[k] as unknown as Record<string, number>)[f]!;
    // Each pass is handed the whole lists: 4 opaque, 2 transparent, three frames.
    expect([delta('first', 'listedOpaque'), delta('first', 'listedTransparent'), delta('first', 'renders')]).toEqual([12, 6, 3]);
    expect([delta('second', 'listedOpaque'), delta('second', 'listedTransparent')]).toEqual([12, 6]);
    // The first pass draws the three occluding opaque draws; the second the transparent ones and the one after the pyramid.
    expect(delta('first', 'drawn')).toBe(9);
    expect(delta('second', 'drawn')).toBe(9);
    expect(delta('first', 'drawn') + delta('second', 'drawn')).toBe(objectCalls);
    expect(delta('first', 'objectsMs')).toBeGreaterThanOrEqual(0);
    // Spans: the pass spans a frame, none a draw.
    const names = spanNames();
    expect(names.filter((n) => n === 'two-pass first render')).toHaveLength(3);
    expect(names.filter((n) => n === 'two-pass second render')).toHaveLength(3);
    expect(names.filter((n) => n.startsWith('two-pass'))).toHaveLength(9);
    expect(names).toHaveLength(9);
    frame.dispose();
  });

  it('recordTimed matches timed and subtracts nested shadow time', () => {
    const before = frameParts.diagnostics().passes.first.objectsMs;
    const nestedStart = frameParts.nestedMsNow();
    frameParts.nested(1.5);
    frameParts.recordTimed(1, 4.0, nestedStart);
    const after = frameParts.diagnostics().passes.first.objectsMs;
    expect(after - before).toBeCloseTo(2.5, 3);
  });
});
