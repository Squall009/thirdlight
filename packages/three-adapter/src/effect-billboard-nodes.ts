/**
 * The nodes of particles that are pictures: where the corners of each stand, which part of its texture it shows and
 * what colour that comes to. One system's own draw is written from its shape (`billboardNodes`); a draw of many systems
 * (`effect-run-nodes.ts`) takes the same steps and chooses among them by what each particle's system says.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import { drawValue, type EffectDrawNodes, type ParticleData } from './effects-share';
import type { N } from './effects-tsl';
import { frameDepth } from './frame-copy';
import { GraphBank } from './graph-share';
import { motionFrameSeconds, needsPreviousPlace } from './motion-vectors';

const TSL: N = TSLTyped;
const { float, vec2, vec3, vec4, select, varying } = TSL;

/**
 * A particle's vertex, `place`d round its `center` (world space); under
 * motion vectors its last place is round the centre a frame back along its
 * velocity (its turn and size as now; `before` asks for the shape it had).
 * Blended particles write no motion (`motion-vectors.ts`), so this serves
 * opaque ones.
 */
export function withParticleMotion(center: N, velocity: N, place: (c: N, before: boolean) => N): N {
  return TSL.Fn((builder: unknown) => {
    if (needsPreviousPlace(builder)) TSL.positionPrevious.assign(place(center.sub(velocity.mul(motionFrameSeconds)), true));
    return place(center, false);
  })();
}

export interface CameraAxes {
  readonly right: N;
  readonly up: N;
  readonly forward: N;
}

/** Camera axes in world space from the view matrix rows. */
export function cameraAxes(): CameraAxes {
  const V = TSL.cameraViewMatrix;
  const right = vec3(V.element(0).x, V.element(1).x, V.element(2).x);
  const up = vec3(V.element(0).y, V.element(1).y, V.element(2).y);
  const back = vec3(V.element(0).z, V.element(1).z, V.element(2).z);
  return { right, up, forward: back.negate() };
}

/** The nodes a particle material multiplies in (a project material's own), or null. */
export interface ShadingBase {
  readonly base: N | null;
  readonly baseOpacity: N | null;
}

/** A picture's axes that stands along `dir` (world space) and turns round it to the camera (`cam`: how it stands where that says nothing). */
export function alongAxes(dir: N, cam: CameraAxes): { right: N; up: N } {
  const lenDir = TSL.length(dir);
  const upA = dir.div(TSL.max(lenDir, 1e-12));
  const r = TSL.cross(upA, cam.forward);
  const lenR = TSL.length(r);
  const ok = lenDir.greaterThan(1e-6).and(lenR.greaterThan(1e-9));
  return { right: select(ok, r.div(TSL.max(lenR, 1e-12)), cam.right), up: select(ok, upA, cam.up) };
}

/** The `corner` of a particle's picture (0.5 about its middle), turned and sized as the particle is. */
export function turnedCorner(corner: N, d: ParticleData): N {
  const rot = d.sizeRot.z.mul(Math.PI / 180);
  const c = TSL.cos(rot);
  const s = TSL.sin(rot);
  return vec2(corner.x.mul(c).sub(corner.y.mul(s)), corner.x.mul(s).add(corner.y.mul(c))).mul(d.sizeRot.x);
}

/** A picture's normal in view space (one for all its corners: handed on to its pixels). */
export const facing = (axes: { readonly right: N; readonly up: N }): N => TSL.normalize(TSL.cameraViewMatrix.mul(vec4(varying(TSL.cross(axes.right, axes.up)), 0)).xyz);

/** The frame of a flipbook (`book`: columns, rows, frames a second) that is as far along as the particle's life. */
export function frameOverLife(d: ParticleData, book: N): N {
  const frames = book.x.mul(book.y);
  const age = d.posAge.w;
  const life = d.velLife.w;
  return TSL.min(frames.sub(1), TSL.floor(TSL.clamp(select(life.greaterThan(0), age.div(life), float(1)), 0, 1).mul(frames)));
}

/** The frame of a flipbook run at its rate since the particle was born. */
export const frameAtRate = (d: ParticleData, book: N): N => TSL.mod(TSL.floor(TSL.max(d.posAge.w, 0).mul(book.z)), book.x.mul(book.y));

/** The place `down` in a picture, in the part of the texture `frame` is (left to right, top to bottom). */
export function framePart(down: N, book: N, frame: N): N {
  const [cols, rows] = [book.x, book.y];
  return vec2(TSL.mod(frame, cols).div(cols), TSL.mod(TSL.floor(frame.div(cols)), rows).div(rows)).add(down.div(vec2(cols, rows)));
}

/** How much of a pixel is there before what is behind it, fading over `softness` metres. */
export function softShare(softness: N): N {
  const sceneZ = TSL.perspectiveDepthToViewZ(frameDepth().x, TSL.cameraNear, TSL.cameraFar);
  return TSL.clamp(TSL.positionView.z.sub(sceneZ).div(softness), 0, 1);
}

/** What a billboard's shader is written from. */
export interface BillboardShape extends ShadingBase {
  readonly local: boolean;
  readonly orient: string;
  /** `none`, `overLife` or `fps`. */
  readonly flipbook: string;
  readonly blend: string;
  readonly soft: boolean;
  /** Shaded by light: it needs a normal. */
  readonly lit: boolean;
  /** The buffers its particles are read from (`readParticles`). */
  readonly from: string;
}

/** A billboard's nodes: everything one draw has of its own is read from the drawn object. */
export function billboardNodes(o: BillboardShape, d: ParticleData, texture: THREE.Texture): EffectDrawNodes {
  const M = drawValue(new THREE.Matrix4(), (v) => v.origin);
  const center = o.local ? M.mul(vec4(d.posAge.xyz, 1)).xyz : d.posAge.xyz;
  const velW = o.local ? M.mul(vec4(d.velLife.xyz, 0)).xyz : d.velLife.xyz;
  const cam = cameraAxes();
  let axes: { readonly right: N; readonly up: N } = cam;
  if (o.orient === 'velocity' || o.orient === 'axis') {
    const axis = drawValue(new THREE.Vector3(0, 1, 0), (v) => v.axis);
    axes = alongAxes(o.orient === 'velocity' ? velW : o.local ? M.mul(vec4(axis, 0)).xyz : axis, cam);
  }
  const { right, up } = axes;
  const q = turnedCorner(TSL.positionGeometry.xy, d);
  const position = withParticleMotion(center, velW, (at) => at.add(right.mul(q.x)).add(up.mul(q.y)));
  const normal = o.lit ? facing(axes) : null;
  // A texture's first row is its picture's top (images and compressed files alike, none is flipped at the upload), and a plane's v runs up.
  const down = vec2(TSL.uv().x, float(1).sub(TSL.uv().y));
  // Flipbook frame (over the life or at a frame rate) → the UV rectangle (frames left→right, top→bottom).
  let uvNode: N = down;
  if (o.flipbook !== 'none') {
    const book = drawValue(new THREE.Vector3(1, 1, 0), (v) => v.flipbook);
    uvNode = framePart(down, book, o.flipbook === 'overLife' ? frameOverLife(d, book) : frameAtRate(d, book));
  }
  const vColor = varying(d.color);
  const bank = new GraphBank();
  const texel = bank.node(texture).sample(varying(uvNode));
  const rgb = vColor.xyz.mul(texel.xyz);
  const alpha = vColor.w.mul(texel.w);
  const tinted = o.base !== null ? vec4(o.base).xyz.mul(rgb) : rgb;
  let opacity: N = alpha;
  if (o.baseOpacity !== null) opacity = opacity.mul(o.baseOpacity);
  // Soft particles (WebGPU): fade where the quad meets the scene, over the soft distance.
  if (o.soft) {
    const softness = drawValue(0.25, (v) => v.soft);
    opacity = opacity.mul(softShare(softness));
  }
  return { position, normal, color: vec4(o.blend === 'multiply' ? tinted.mul(alpha) : tinted, 1), opacity, centre: center, bank };
}

