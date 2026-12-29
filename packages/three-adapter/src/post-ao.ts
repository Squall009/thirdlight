/**
 * Ambient occlusion on the indirect light only.
 *
 * Screen-space AO (three's SSAO or GTAO node) needs the frame's depth and
 * normals, so it is known only after the scene is drawn. Multiplying the
 * finished picture by it (what the post stack did before) also dims the sun
 * and lamps, which real occlusion of sky and bounce light never does: a
 * sunlit wall's foot went grey. Here every lit material instead takes the
 * occlusion into its indirect light: the lighting models multiply the
 * ambient, sky, probe and reflection terms by the lighting context's
 * `ambientOcclusion`, never the direct ones.
 *
 * How the occlusion reaches every lit material: as the last frame's
 * history, reprojected (`screen-history.ts`), in a `ScreenSpaceOcclusion`
 * light of the scene (one per environment renderer, there while its stack
 * draws AO), whose light node multiplies the context's `ambientOcclusion` by
 * it — what three's `AONode` does for a material's AO map. A moving object's
 * own creases lag one frame behind it, which a half-resolution, blurred AO
 * hides.
 *
 * A look without it may be drawn by a stack that has it (`environment-post.ts`):
 * it is not computed then and mixed in by nothing, and the lit programs stay
 * the ones they are. Its history goes on where others read it too.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { ao as gtao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import { ssao } from 'three/examples/jsm/tsl/display/SSAONode.js';

import { displayedInPart, drawsInPart, type PictureRooms, type ScenePicture } from './picture-part';
import { aoFarFromUrl, OcclusionNode, seesFar } from './post-gtao';
import { pageSearch } from './renderer-factory';
import { buildScreenHistory, scenePassViewZ, ScreenHistoryLight, screenHistoryAt, takesScreenHistory } from './screen-history';
import { targetsOf } from './seen-part';

/** TSL nodes are loosely typed here (three's node typings are generic-heavy). */
type N = any;
const TSL: N = TSLTyped;
const { float, mix, renderGroup, uniform } = TSL;

/** Resolution of the ambient-occlusion pass relative to the scene pass: occlusion is low-frequency, half resolution is a quarter of the cost. */
export const AO_RESOLUTION_SCALE = 0.5;
/**
 * three's SSAO strength (its `intensity`) that makes it darken a crease about
 * as much as GTAO does at the same radius (measured on the environment
 * harness's contact shadows: at 1 it is about a fifth of GTAO's darkening).
 */
export const SSAO_STRENGTH = 3;

export type AoKind = 'ssao' | 'gtao';

/**
 * The occlusion as a light of the scene (only its node knows it). `host`:
 * the reflections' light when they draw too: the occlusion's row (and the
 * contact shadows it carries) is then the reflections' history's first
 * layer, so a lit program binds one texture for all three.
 */
export class ScreenSpaceOcclusion extends ScreenHistoryLight {
  readonly isScreenSpaceOcclusion = true;
  readonly intensity: N = uniform(1).setGroup(renderGroup);

  constructor(host: ScreenHistoryLight | null = null) {
    super('ambient occlusion', 1, host);
  }
}

/** The occlusion light's node: multiplies the lighting context's ambient occlusion (opaque materials and mesh decals only). */
class ScreenSpaceOcclusionNode extends (THREE.LightingNode as unknown as new () => { [k: string]: unknown }) {
  static get type(): string {
    return 'ScreenSpaceOcclusionNode';
  }

  constructor(readonly light: ScreenSpaceOcclusion) {
    super();
  }

  setup(builder: N): void {
    if (!takesScreenHistory(builder)) return;
    const l = this.light;
    builder.context.ambientOcclusion.mulAssign(mix(float(1), screenHistoryAt(l), l.intensity));
  }
}

/** Teach a renderer the occlusion light. */
export function registerScreenSpaceOcclusion(): void {
  ScreenSpaceOcclusion.registerNode(ScreenSpaceOcclusionNode as never);
}

/** A look's occlusion: how far (metres) surfaces darken each other, and how much of it is mixed in (1: as computed). */
export interface OcclusionNumbers {
  readonly radius: number;
  readonly intensity: number;
}

export interface AmbientOcclusionStage {
  /** The node that runs the AO and history passes each frame (built into the pipeline's output). */
  readonly passes: N;
  /** The node that computes the occlusion: the stack leaves its passes out while a look has none. */
  readonly computed: N;
  /** What they draw into. */
  readonly targets: readonly THREE.RenderTarget[];
  /** The scene pass's resolution scale (the AO follows it at its own share). */
  setScale(sceneScale: number): void;
  /** Other numbers (uniforms: nothing is built). Null: the look has no occlusion, and this one rests. */
  setNumbers(numbers: OcclusionNumbers | null): void;
  /** Before a frame is drawn with `camera`: the light reads the last frame's history, seen from the last frame's camera. */
  beforeFrame(camera: THREE.Camera): void;
  /** After a frame is drawn with `camera`: its occlusion is the next frame's history. */
  afterFrame(camera: THREE.Camera): void;
  dispose(): void;
}

/**
 * The AO of a scene pass drawn with an MRT holding `normal` (view-space
 * normals), fed to `light`.
 */
export function buildAmbientOcclusion(renderer: THREE.WebGPURenderer, kind: AoKind, scenePass: ScenePicture, camera: THREE.Camera, light: ScreenSpaceOcclusion, numbers: OcclusionNumbers, carried: N | null = null, rooms: PictureRooms | null = null): AmbientOcclusionStage {
  const depth: N = scenePass.getTextureNode('depth');
  const normal: N = scenePass.getTextureNode('normal');
  // GTAO's far points are read from a small copy of the depth where they can be (post-gtao.ts).
  const own = kind === 'gtao' && seesFar(camera) && drawsInPart(renderer) && aoFarFromUrl(pageSearch()) ? new OcclusionNode(scenePass, camera, rooms) : null;
  const node: N = own !== null ? TSL.nodeObject(own) : kind === 'gtao' ? gtao(depth, normal, camera) : ssao(depth, normal, camera);
  /** The numbers drawn with (null: at rest), and whether the last frame computed the occlusion the history holds. */
  let drawn: OcclusionNumbers | null = null;
  let computed = false;
  const setNumbers = (n: OcclusionNumbers | null): void => {
    drawn = n;
    if (n !== null) node.radius.value = n.radius;
  };
  setNumbers(numbers);
  // SSAO's obscurance is much fainter than GTAO's for the same crease: scaled so the two kinds darken alike.
  if (kind === 'ssao') node.intensity.value = SSAO_STRENGTH;
  node.resolutionScale = AO_RESOLUTION_SCALE;
  // The history: this frame's occlusion and view depth (and the contact shadows it carries), kept for the next frame's
  // scene pass (which overwrites the depth).
  const room = rooms?.at(AO_RESOLUTION_SCALE) ?? null;
  const inPart = room !== null && kind === 'gtao';
  const occluded: N = inPart ? displayedInPart(node, room) : node.getTextureNode();
  const history = buildScreenHistory(renderer, light, occluded.r, scenePassViewZ(scenePass), AO_RESOLUTION_SCALE, carried, room);
  // The contact shadows it carries and the reflections whose row it draws go on without the occlusion.
  const shared = carried !== null || light.host !== null;
  return {
    passes: history.passes,
    computed: node,
    targets: [...targetsOf(node), history.target],
    setScale(sceneScale) {
      // The cheaper kind blurs between two targets of its own, which it reads whole: under a scale that steps they
      // stay at the largest one's size.
      node.resolutionScale = AO_RESOLUTION_SCALE * (inPart ? sceneScale : (rooms?.most ?? sceneScale));
      own?.setSceneScale(sceneScale);
      history.setShare(AO_RESOLUTION_SCALE * sceneScale);
    },
    setNumbers,
    beforeFrame(cam) {
      light.intensity.value = drawn !== null && computed ? drawn.intensity : 0;
      history.beforeFrame(cam, drawn !== null || shared);
    },
    afterFrame(cam) {
      history.afterFrame(cam);
      computed = drawn !== null;
    },
    dispose() {
      node.dispose();
      history.dispose();
    },
  };
}
