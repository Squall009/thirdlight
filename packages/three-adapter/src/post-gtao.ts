/**
 * Three's ambient occlusion (`GTAONode`) with its far depth reads from a small copy of the depth.
 *
 * It walks 36 points round every pixel, out to the look's radius: a metre is hundreds of pixels on a wall close by, on
 * lines turned at random from pixel to pixel. So neighbours read far apart in a depth picture of 30 MB, the graphics
 * card's caches hold none of it, and the pass costs what its misses cost. Here a point farther than {@link FAR_PX}
 * pixels away is read from a copy a sixteenth the size ({@link FAR_STRIDE}: one pixel of every 4 × 4, as it is: no mean,
 * which would put surfaces where none are), and a near one from the depth itself, so creases and contacts are what they
 * were. A point's place is that of the pixel its depth was read from, so a floor seen flat does not shade itself.
 *
 * All else (directions, steps, noise, falloff, the integral) is three's, its place from a view depth and not through the
 * whole inverse matrix. Perspective cameras only: any other is drawn as three draws it. `?aoFar=off` compares.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import GTAONode from 'three/examples/jsm/tsl/display/GTAONode.js';

import { drawnTexture } from './drawn-texture';
import type { N } from './effects-tsl';
import { drawInPart, partTexture, type PictureRooms, type ScenePicture } from './picture-part';


const TSL: N = TSLTyped;
const { Fn, If, Loop, PI, abs, acos, clamp, cos, cross, dot, float, floor, getScreenPositionFromClip, int, interleavedGradientNoise, isBackgroundDepth, ivec2, logarithmicDepthToViewZ, mat3, max, min, mix, normalize, perspectiveDepthToViewZ, pow, rand, screenCoordinate, sin, uv, vec2, vec3, vec4 } = TSL;

/** The small copy holds one pixel of every so many, each way. */
export const FAR_STRIDE = 4;
/** Points farther than this (pixels of the scene's picture) are read from it. */
export const FAR_PX = 24;

/** The page flag that draws the occlusion as three does (`?aoFar=off`: what the small copy saves, by comparison). */
export const AO_FAR_URL_PARAM = 'aoFar';

/** Whether a page's query string has far points read from the small copy (anything but `off`). */
export function aoFarFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(AO_FAR_URL_PARAM) !== 'off';
}

const Base = GTAONode as unknown as new (depth: N, normal: N, camera: THREE.Camera) => { [k: string]: N; setup(builder: N): N; dispose(): void };

/** The occlusion of `scene`'s picture (see the file's head). */
export class OcclusionNode extends Base {
  static get type(): string {
    return 'OcclusionNode';
  }

  /** The view depth of one pixel of every {@link FAR_STRIDE}², drawn before the occlusion. */
  private readonly farDrawn: N;
  private readonly far: N;

  constructor(
    private readonly scene: ScenePicture,
    camera: THREE.PerspectiveCamera,
    rooms: PictureRooms | null,
  ) {
    super(scene.getTextureNode('depth'), scene.getTextureNode('normal'), camera);
    const depth: N = this['depthNode'];
    const picked = Fn((_: unknown, builder: N) => {
      const at = min(ivec2(screenCoordinate.xy).mul(FAR_STRIDE), ivec2(depth.size(int(0))).sub(1));
      return vec4(this.viewZ(builder, depth.load(at).x), 0, 0, 1);
    })();
    this.farDrawn = drawnTexture(picked, { type: THREE.FloatType, format: THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, resolutionScale: 1 / FAR_STRIDE });
    const target = this.farDrawn.renderTarget as THREE.RenderTarget;
    this.far = rooms === null ? this.farDrawn : partTexture(target.texture, drawInPart(target, rooms.at(1 / FAR_STRIDE)), this.farDrawn);
  }

  /** The share of the screen's size the scene's picture is drawn at. */
  setSceneScale(scale: number): void {
    this.farDrawn.setResolutionScale(scale / FAR_STRIDE);
  }

  /** What the occlusion draws into beside its own target. */
  get farTarget(): THREE.RenderTarget {
    return this.farDrawn.renderTarget as THREE.RenderTarget;
  }

  /** A depth's distance along the view (negative ahead), as `scenePassViewZ` gives a pixel's own. */
  private viewZ(builder: N, depth: N): N {
    const { _cameraNear: near, _cameraFar: far } = this.scene;
    return builder.renderer.logarithmicDepthBuffer === true ? logarithmicDepthToViewZ(depth, near, far) : perspectiveDepthToViewZ(depth, near, far);
  }

  override setup(builder: N): N {
    const out = super.setup(builder);
    this['_ao'] = Fn(() => this.occlusion(builder));
    this['_material'].fragmentNode = this['_ao']();
    return out;
  }

  /** The occlusion at a pixel (1: none): three's `_ao`, its points read as the file's head says. */
  private occlusion(builder: N): N {
    const depth: N = this['depthNode'];
    const inverse: N = this['_cameraProjectionMatrixInverse'];
    const projection: N = this['_cameraProjectionMatrix'];
    const here = uv();
    // The nearest of the four pixels round it (at half size it lies on their corner).
    const four = depth.gather().sample(here);
    const near = builder.renderer.reversedDepthBuffer === true ? max(max(four.x, four.y), max(four.z, four.w)) : min(min(four.x, four.y), min(four.z, four.w));
    const own = near.toConst();
    isBackgroundDepth(own).discard();

    const pixels = vec2(depth.size(int(0))).toConst();
    const last = ivec2(pixels).sub(1).toConst();
    const farLast = ivec2(this.far.size(int(0))).sub(1).toConst();
    const centre = ivec2(floor(here.mul(pixels))).toConst();
    // Where a place on the screen (0 … 1) at view depth `z` is, by a perspective's inverse: a ray by its depth.
    const slope = vec2(inverse.element(0).x, inverse.element(1).y).toConst();
    const shift = inverse.element(3).xy.toConst();
    const viewAt = (at: N, z: N): N => vec3(vec2(at.x.mul(2).sub(1), at.y.mul(-2).add(1)).mul(slope).add(shift), -1).mul(z.negate());

    const position = viewAt(here, this.viewZ(builder, own)).toConst();
    const normal = this['normalNode'].sample(here).rgb.normalize().toConst();
    const radius = this['radius'];
    const perRadius = radius.reciprocal().toConst();
    const toEye = normalize(position.negate()).toConst();
    const clip = projection.mul(vec4(position, 1)).toConst();

    const noiseAt = vec2(here.x, here.y.oneMinus()).mul(this['_resolution'].div(vec2(this['_noiseNode'].size(int(0)))));
    const random = this['_noiseNode'].sample(noiseAt).xyz.mul(2).sub(1);
    const tangent = vec3(random.xy, 0).normalize().toConst();
    const turned = mat3(tangent, vec3(tangent.y.negate(), tangent.x, 0), vec3(0, 0, 1)).toConst();

    const samples = this['samples'].value as number;
    const directions = samples < 30 ? 3 : 5;
    const steps = Math.ceil(samples / directions);
    const jitter = interleavedGradientNoise(screenCoordinate.add(this['_temporalOffset'])).add(rand(here.add(this['_temporalDirection'].mul(0.02)).mul(2).sub(1))).toConst();

    const sum = float(0).toVar();
    Loop({ start: int(0), end: int(directions), type: 'int', condition: '<' }, ({ i }: { i: N }) => {
      const angle = float(i).div(directions).mul(PI).add(this['_temporalDirection']).toConst();
      const along = turned.mul(vec3(cos(angle), sin(angle), 0)).toConst();
      const clipAlong = projection.mul(vec4(along, 0)).mul(radius).toConst();
      const across = normalize(cross(along, toEye)).toConst();
      const sideways = cross(across, toEye).toConst();
      const flat = normal.sub(across.mul(dot(normal, across))).toConst();
      const flatLength = flat.length().toConst();
      const inSlice = flat.div(max(flatLength, 1e-4)).toConst();
      const nSin = dot(inSlice, sideways).toConst();
      const nCos = clamp(dot(inSlice, toEye), 0, 1).toConst();
      const angleN = nSin.greaterThanEqual(0).select(float(1), float(-1)).mul(acos(nCos)).toConst();
      const start = dot(toEye, cross(inSlice, across)).toConst();
      const horizons = vec2(start, start.negate()).toVar();

      Loop({ end: int(steps), type: 'int', name: 'j', condition: '<' }, ({ j }: { j: N }) => {
        const t = float(j).add(1).add(jitter).div(steps).toConst();
        const offset = clipAlong.mul(t.mul(t)).toConst();
        for (const [side, to] of [['x', clip.add(offset)], ['y', clip.sub(offset)]] as const) {
          const at = getScreenPositionFromClip(to).toConst();
          const inside = at.x.greaterThan(0).and(at.x.lessThan(1)).and(at.y.greaterThan(0)).and(at.y.lessThan(1));
          If(inside, () => {
            const pixel = ivec2(floor(at.mul(pixels))).toVar();
            const away = abs(pixel.sub(centre)).toConst();
            const z = float(0).toVar();
            If(max(away.x, away.y).greaterThan(int(FAR_PX)), () => {
              const cell = min(pixel.div(FAR_STRIDE), farLast).toConst();
              z.assign(this.far.load(cell).x);
              pixel.assign(cell.mul(FAR_STRIDE));
            }).Else(() => {
              z.assign(this.viewZ(builder, depth.load(min(pixel, last)).x));
            });
            const delta = viewAt(vec2(pixel).add(0.5).div(pixels), z).sub(position).toConst();
            const length = delta.length().toConst();
            const share = min(length.mul(perRadius), 1).toConst();
            const horizon = horizons[side];
            If(max(away.x, away.y).greaterThan(int(0)).and(abs(delta.z).lessThan(this['thickness'])), () => {
              horizon.assign(mix(max(horizon, dot(toEye, delta).div(max(length, 1e-4))), horizon, share.mul(share)));
            });
          });
        }
      });

      const ahead = acos(horizons.y).mul(2).toConst();
      const behind = acos(horizons.x).mul(-2).toConst();
      const part = (h: N): N => cos(h.sub(angleN)).negate().add(nCos).add(h.mul(nSin));
      sum.addAssign(flatLength.mul(part(ahead).add(part(behind)).mul(0.25)));
    });
    return pow(clamp(sum.div(directions), 0, 1), this['scale']);
  }

  override dispose(): void {
    super.dispose();
    this.farDrawn.dispose();
  }
}

/** Whether `camera`'s occlusion can be drawn so. */
export const seesFar = (camera: THREE.Camera): camera is THREE.PerspectiveCamera => camera instanceof THREE.PerspectiveCamera;
