/**
 * Test-only: a post stack on a renderer that draws nothing: what a frame of it would draw, and into what.
 * NOT part of the public surface — imported only by .test.ts files.
 */
import * as THREE from 'three/webgpu';

import { buildPostPipeline, type PostPipeline, type PostPlan, type ScreenStageLights } from './environment-nodes';
import { ScreenSpaceOcclusion } from './post-ao';
import { ContactShadowsLight } from './post-contact-shadows';
import { ReflectionsLight } from './post-reflections';
import { drawnBeforeOf, wgslRenderer } from './test-wgsl';

type N = any;

/** Every effect the high tier draws at once. */
export const EVERY_EFFECT: PostPlan = {
  ao: { kind: 'gtao', radius: 0.5, intensity: 1 },
  contactShadows: true,
  reflections: { quality: 'high', traced: false },
  fogVolumes: true,
  dof: { focus: 5, aperture: 0.01, maxBlur: 0.01 },
  bloom: { strength: 0.5, radius: 0.4, threshold: 1 },
  grading: { brightness: 0, contrast: 0, saturation: 0, tint: '#ffffff', lift: 0, gamma: 1, gain: 1, vignette: 0, vignetteOffset: 1 },
  aa: 'taau',
  displayBackground: null,
  samples: 0,
  upscale: { filter: 'bilinear', scale: 1, most: 1 },
};

/** What a pass of a frame was drawn into, how large, and the box it was cut to (null: to none). */
export interface DrawnPass {
  readonly target: THREE.RenderTarget;
  readonly width: number;
  readonly height: number;
  readonly box: number[] | null;
}

export interface DrawnStack {
  readonly pipeline: PostPipeline;
  /** The passes of the last frame. */
  readonly passes: DrawnPass[];
  frame(): void;
}

/**
 * A stack on such a renderer: a frame runs the nodes that would draw a pass, before the quad that reads it, as three
 * does. `lights`: those of the screen it feeds; `lit`: called where the scene is drawn.
 */
export function drawnStack(
  plan: PostPlan,
  camera = new THREE.PerspectiveCamera(),
  lights: ScreenStageLights = { aoLight: new ScreenSpaceOcclusion(null), contactLight: new ContactShadowsLight(), reflectionsLight: new ReflectionsLight() },
  lit: () => void = () => undefined,
): DrawnStack {
  const scene = new THREE.Scene();
  const r = wgslRenderer() as N;
  r.setSize(1280, 720, false);
  const before = new Map<unknown, readonly unknown[]>();
  let seen = new Set<unknown>();
  const passes: DrawnPass[] = [];
  r.render = (object: THREE.Object3D) => {
    if (object === scene) lit();
    const target = r.getRenderTarget() as THREE.RenderTarget | null;
    if (target !== null) passes.push({ target, width: target.width, height: target.height, box: target.scissorTest ? target.scissor.toArray() : null });
    const material = (object as THREE.Mesh).material;
    if (material === undefined) return;
    let nodes = before.get(material);
    if (nodes === undefined) before.set(material, (nodes = drawnBeforeOf(r, new THREE.Scene(), object as THREE.Mesh)));
    for (const n of nodes as N[]) {
      if (seen.has(n)) continue;
      seen.add(n);
      n.updateBefore({ renderer: r, frameId: 0 });
    }
  };
  r.copyTextureToTexture = r.initRenderTarget = r.compute = () => undefined;
  r.getArrayBufferAsync = () => new Promise(() => undefined);
  const pipeline = buildPostPipeline(r, scene, camera, plan, lights);
  return {
    pipeline,
    passes,
    frame() {
      seen = new Set();
      passes.length = 0;
      pipeline.render();
    },
  };
}
