import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { buildPostPipeline, type PostPlan } from './environment-nodes';
import { wgslRenderer } from './test-wgsl';

/** The low tier's stack on a voxel town: the scene pass at 0.667 with its motion target, the colour sky laid under, the temporal upscale. */
const LOW: PostPlan = { ao: null, fogVolumes: false, dof: null, bloom: null, grading: null, aa: 'taau', displayBackground: 'color', samples: 0, upscale: { filter: 'bilinear', scale: 0.667 } };

/** What a frame's quads drew: each `renderer.render` call's object, and the nodes its fragment program reads. */
function recordingRenderer() {
  const r = wgslRenderer();
  const quads: { object: THREE.Object3D; nodes: Set<unknown> }[] = [];
  (r as unknown as { render(o: THREE.Object3D, c: THREE.Camera): void }).render = (object) => {
    const material = (object as THREE.Mesh).material as THREE.NodeMaterial & { fragmentNode: THREE.Node };
    const nodes = new Set<unknown>();
    material.fragmentNode.traverse((n: THREE.Node) => void nodes.add(n));
    quads.push({ object, nodes });
  };
  return { r, quads };
}

type Flags = { isPassNode?: boolean; isRTTNode?: boolean; isTAAUNode?: boolean; updateBeforeType?: string };
/** The nodes that draw a pass of their own each frame (three updates them before the quad: a scene pass, a copy into a target, the upscale's resolve). */
const drawing = (nodes: Set<unknown>): Flags[] => [...nodes].filter((n) => (n as Flags).updateBeforeType !== undefined && (n as Flags).updateBeforeType !== 'none') as Flags[];

describe('the post stack hidden for a measurement', () => {
  it('draws the scene pass the stack draws and one quad onto the canvas, with no stack pass and no extra copy', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const { r, quads } = recordingRenderer();
    const pipeline = buildPostPipeline(r, scene, camera, LOW);
    expect(pipeline.passes).toEqual(['render', 'output', 'taau']);

    pipeline.render();
    expect(quads).toHaveLength(1);
    const stack = quads[0]!;
    // The stack: its scene pass, the render-scale copy, the temporal upscale's resolve.
    const stackDraws = drawing(stack.nodes);
    const scenePass = stackDraws.find((n) => n.isPassNode === true);
    expect(scenePass).toBeDefined();
    expect(stackDraws.filter((n) => n.isPassNode === true)).toHaveLength(1);
    expect(stackDraws.filter((n) => n.isTAAUNode === true)).toHaveLength(1);
    expect(stackDraws.filter((n) => n.isRTTNode === true).length).toBeGreaterThan(0);

    pipeline.renderPlain();
    pipeline.renderPlain();
    // One quad a frame, as with the stack; the hidden frame's quad is not the stack's.
    expect(quads).toHaveLength(3);
    const [, plain, again] = quads;
    expect(plain!.object).not.toBe(stack.object);
    expect(again!.object).toBe(plain!.object);
    // It reads the stack's own scene pass (the same target, outputs and size: no scene program built again), and nothing else is drawn.
    expect(drawing(plain!.nodes)).toEqual([scenePass]);

    // Shown again: the stack's own quad, unchanged.
    pipeline.render();
    expect(quads[3]!.object).toBe(stack.object);
    pipeline.dispose();
  });

  it('without its motion target the scene pass draws colour and depth only, and the temporal upscale stays', () => {
    const outputs = (plan: PostPlan): string[] => {
      const { r, quads } = recordingRenderer();
      const pipeline = buildPostPipeline(r, new THREE.Scene(), new THREE.PerspectiveCamera(), plan);
      pipeline.render();
      const scenePass = drawing(quads[0]!.nodes).find((n) => n.isPassNode === true) as unknown as { getMRT(): { outputNodes: Record<string, unknown> } | null };
      const taau = drawing(quads[0]!.nodes).filter((n) => n.isTAAUNode === true).length;
      const names = [...Object.keys(scenePass.getMRT()?.outputNodes ?? { output: true }), `taau ${taau}`, ...pipeline.passes];
      pipeline.dispose();
      return names;
    };
    expect(outputs(LOW)).toEqual(['output', 'velocity', 'taau 1', 'render', 'output', 'taau']);
    expect(outputs({ ...LOW, motionTarget: false })).toEqual(['output', 'taau 1', 'render', 'output', 'taau']);
  });

  it('builds nothing for the hidden frame until a measurement draws one', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const { r, quads } = recordingRenderer();
    const pipeline = buildPostPipeline(r, scene, camera, { ...LOW, displayBackground: null });
    for (let i = 0; i < 3; i++) pipeline.render();
    expect(new Set(quads.map((q) => q.object)).size).toBe(1);
    pipeline.dispose();
  });
});
