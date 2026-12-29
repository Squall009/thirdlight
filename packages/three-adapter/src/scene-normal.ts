/**
 * The scene pass's normal target under blended draws.
 *
 * What reads the normals (ambient occlusion, reflections) reads the depth beside them, and the two have to be of one
 * surface. A puff of smoke, dust or a pane of glass writes no depth, but three puts a draw's outputs beside its colour
 * over what is there, blended or not: the whole square a puff is drawn on, the empty part of it too, took the wall
 * behind it for a surface that faces the camera, and it was shaded darker in a square that went with the puff.
 *
 * So a blended draw that leaves the depth as it was leaves the normal too: it writes the value its blend keeps a target
 * with ({@link keepValueOf}), and its pipeline blends that target. A decal lies on its surface and writes how rough that
 * is now (a wet mark reflects), and what writes its own depth goes with that: those write over the target, as opaque draws do.
 *
 * three has one blend a target for all draws (`MRTNode.getBlendMode`), asked for while it makes a draw's pipeline, so
 * the backend's step that makes one says whose it is.
 */
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import type { N } from './effects-tsl';
import { decalDrawOf } from './mesh-decals';
import { blendsOver, keepValueOf } from './motion-vectors';

/** The name of the scene pass's normal target. */
export const NORMAL_TARGET = 'normal';

/** Whether a draw of `m` leaves the normals behind it as they are. */
export function keepsNormal(m: THREE.Material): boolean {
  return blendsOver(m) && !m.depthWrite && decalDrawOf(m) === null;
}

type MakesPipelines = { readonly isWebGPUBackend?: boolean; createRenderPipeline(draw: { readonly material: THREE.Material }, promises: unknown): unknown };

const told = new WeakSet<object>();
/** The material of the draw whose pipeline is being made (null: none is). */
let making: THREE.Material | null = null;

/** Have `renderer` say whose pipeline it makes; whether it does (WebGPU). */
function tellsWhose(renderer: object): boolean {
  const { backend } = renderer as { readonly backend?: MakesPipelines };
  if (backend?.isWebGPUBackend !== true) return false;
  if (told.has(backend)) return true;
  told.add(backend);
  const make = backend.createRenderPipeline;
  backend.createRenderPipeline = function makeOf(this: MakesPipelines, draw, promises) {
    const before = making;
    making = draw.material;
    try {
      return make.call(this, draw, promises);
    } finally {
      making = before;
    }
  };
  return true;
}

/** The normal target's value for the draw being built: `written`, or what its blend keeps the target with. */
class SceneNormalNode extends (THREE.Node as unknown as new (type?: string) => { [k: string]: unknown }) {
  static get type(): string {
    return 'SceneNormalNode';
  }

  constructor(private readonly written: N) {
    super('vec4');
  }

  setup(builder: N): N {
    const m = builder.material as THREE.Material | null;
    return m !== null && keepsNormal(m) ? TSL.vec4(keepValueOf(m)) : TSL.vec4(this.written);
  }
}

/** The scene pass's MRT entry for the normals: `written` by every draw but those that keep what is there. */
export function sceneNormalOutput(renderer: object, written: N): N {
  return tellsWhose(renderer) ? TSL.nodeObject(new SceneNormalNode(written) as never) : written;
}

/** Have the pipelines made for `outputs` (an MRT node with {@link sceneNormalOutput}) blend the normals where their draw keeps them. */
export function blendKeptNormals(outputs: N): void {
  const over = new THREE.BlendMode(THREE.NoBlending);
  const kept = new THREE.BlendMode(THREE.MaterialBlending);
  const blendOf = outputs.getBlendMode.bind(outputs) as (name: string) => THREE.BlendMode;
  outputs.getBlendMode = (name: string): THREE.BlendMode => (name !== NORMAL_TARGET ? blendOf(name) : making !== null && keepsNormal(making) ? kept : over);
}
