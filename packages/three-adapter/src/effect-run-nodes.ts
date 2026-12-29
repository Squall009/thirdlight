/**
 * The one program that draws the pictures of any number of effect systems (`effect-runs.ts`).
 *
 * The systems differ in how their pictures stand, in what they show, in whether light shades them and in how they are
 * laid over what is behind them. All of that is in a system's row: the vertices take their steps by it and hand on what
 * the pixels need. All of a picture's pixels have the same row, so what one does not need is not worked out for it: a
 * flame reads no lamp and no shadow.
 *
 * Every blend is written as one: the colour times what of it is laid on, over the picture less the alpha. What adds
 * light has an alpha of 0 there, which also leaves the target's own alpha as it was.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { alongAxes, cameraAxes, facing, frameAtRate, frameOverLife, framePart, softShare, turnedCorner, type BillboardShape } from './effect-billboard-nodes';
import { storedParticle } from './effects-share';
import type { N } from './effects-tsl';
import { GraphBank } from './graph-share';
import { OWN_PREVIOUS_POSITION_KEY } from './motion-vectors';
import { VOLUME_PARTICLE_CENTRE_KEY, VOLUME_READ_KIND_KEY } from './voxel-light-volume-layout';

const TSL: N = TSLTyped;
const { dot, float, If, select, uint, varying, vec2, vec3, vec4 } = TSL;

/** Systems the table holds, and blocks of particles the list does: one past them draws itself. */
export const RUN_ROWS = 1024;
export const LIST_BLOCKS = 8192;
/** Particles a block. */
export const BLOCK = 16;
/** A row: three of its origin matrix's rows, its axis and soft distance, its flipbook and flags, where its particles and their order begin and how many there are. */
const ROW_VEC4S = 6;
export const ROW_WORDS = ROW_VEC4S * 4;
/** Textures a kind reads: WebGPU promises sixteen a stage, and what lights and fogs a particle in a town reads four. */
export const RUN_TEXTURES = 6;

/** The bits of a row's flags; from `texture` on, the number of the one it shows (0: none). */
export const RUN_FLAG = { lit: 1, additive: 2, premultiplied: 4, velocity: 8, axis: 16, overLife: 32, atRate: 64, ordered: 128, soft: 256, texture: 512 } as const;

/** How a draw of `shape` is drawn with others (null: it is not). */
export function effectFlags(shape: BillboardShape): number | null {
  const { blend, base, baseOpacity } = shape;
  if (base !== null || baseOpacity !== null || (blend !== 'alpha' && blend !== 'premultiplied' && blend !== 'additive')) return null;
  const F = RUN_FLAG;
  return (shape.lit ? F.lit : 0) | (blend === 'additive' ? F.additive : blend === 'premultiplied' ? F.premultiplied : 0) | (shape.orient === 'velocity' ? F.velocity : shape.orient === 'axis' ? F.axis : 0) | (shape.flipbook === 'none' ? 0 : shape.flipbook === 'overLife' ? F.overLife : F.atRate);
}

/** What the page writes for the program. */
export interface RunBuffers {
  readonly rows: THREE.StorageBufferAttribute;
  /** A block's row, and above 16 bits which of the row's blocks it is. */
  readonly list: THREE.StorageBufferAttribute;
}

export interface RunNodes {
  readonly position: N;
  readonly normal: N;
  readonly color: N;
  readonly opacity: N;
  readonly centre: N;
  readonly flags: N;
  readonly bank: GraphBank;
  /** What its places for textures hold while they are empty. */
  readonly empty: readonly THREE.Texture[];
}

const has = (flags: N, bit: number): N => flags.bitAnd(uint(bit)).notEqual(uint(0));

/** The nodes that draw the particles in `state`, read in the order `order` has where a system is sorted. */
export function runNodes(buffers: RunBuffers, state: N, order: N | null, soft: boolean): RunNodes {
  const rows = TSL.storage(buffers.rows, 'uvec4', RUN_ROWS * ROW_VEC4S).toReadOnly();
  const list = TSL.storage(buffers.list, 'uint', LIST_BLOCKS).toReadOnly();
  const quad = TSL.vertexIndex.shiftRight(uint(2)).toVar();
  const entry = list.element(quad.shiftRight(uint(Math.log2(BLOCK)))).toVar();
  const at = entry.bitAnd(uint(0xffff)).mul(uint(ROW_VEC4S)).toVar();
  const row = (k: number): N => rows.element(at.add(uint(k))).toVar();
  const floats = (k: number): N => TSL.uintBitsToFloat(row(k)).toVar();
  const place = entry.shiftRight(uint(16)).mul(uint(BLOCK)).add(quad.bitAnd(uint(BLOCK - 1))).toVar();
  const M = [floats(0), floats(1), floats(2)];
  const axis = floats(3);
  const book = row(4);
  const own = row(5);
  const flags = book.w;
  const sorted = order === null ? place : select(has(flags, RUN_FLAG.ordered), order.element(own.y.add(place)), place);
  const d = storedParticle(state, own.x.add(sorted), place.lessThan(own.z));

  const moved = (v: N): N => vec3(dot(M[0], v), dot(M[1], v), dot(M[2], v));
  const centre = moved(vec4(d.posAge.xyz, 1)).toVar();
  const cam = cameraAxes();
  const along = alongAxes(select(has(flags, RUN_FLAG.velocity), moved(vec4(d.velLife.xyz, 0)), moved(vec4(axis.xyz, 0))), cam);
  const turns = has(flags, RUN_FLAG.velocity | RUN_FLAG.axis);
  const axes = { right: select(turns, along.right, cam.right).toVar(), up: select(turns, along.up, cam.up).toVar() };
  // The corners in the order a plane's are: its top row first.
  const across = float(TSL.vertexIndex.bitAnd(uint(1)));
  const down = float(TSL.vertexIndex.shiftRight(uint(1)).bitAnd(uint(1)));
  const q = turnedCorner(vec2(across.sub(0.5), float(0.5).sub(down)), d).toVar();

  const pages = TSL.uintBitsToFloat(book.xyz).toVar();
  const frame = select(has(flags, RUN_FLAG.overLife), frameOverLife(d, pages), frameAtRate(d, pages));
  const uv = select(has(flags, RUN_FLAG.overLife | RUN_FLAG.atRate), framePart(vec2(across, down), pages, frame), vec2(across, down));

  const seen = varying(flags).setInterpolation('flat');
  const colour = varying(d.color);
  const { texel, bank, empty } = texelOf(varying(uv), seen.shiftRight(uint(Math.log2(RUN_FLAG.texture))));
  let opacity: N = colour.w.mul(texel.w);
  if (soft) opacity = opacity.mul(select(has(seen, RUN_FLAG.soft), softShare(varying(axis.w)), float(1)));
  return {
    position: centre.add(axes.right.mul(q.x)).add(axes.up.mul(q.y)),
    normal: facing(axes),
    color: vec4(colour.xyz.mul(texel.xyz), 1),
    opacity,
    centre,
    flags: seen,
    bank,
    empty,
  };
}

/** The texel at `uv` of the texture with the number `which` (0: white). */
function texelOf(uv: N, which: N): { texel: N; bank: GraphBank; empty: readonly THREE.Texture[] } {
  const bank = new GraphBank();
  const empty = Array.from({ length: RUN_TEXTURES }, () => {
    const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    t.magFilter = t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  });
  const slots = empty.map((t) => bank.node(t));
  const texel = TSL.Fn(() => {
    const at = uv.toVar();
    const [dx, dy] = [TSL.dFdx(at).toVar(), TSL.dFdy(at).toVar()];
    const out = vec4(1).toVar();
    // (Only the one it shows is read; how fine a level is worked out before the choice, where all pixels do.)
    slots.forEach((slot, i) => If(which.equal(uint(i + 1)), () => void out.assign(slot.sample(at).grad(dx, dy))));
    return out;
  })().toVar();
  return { texel, bank, empty };
}

/** The material of a run: lit as particles are where a pixel's row says so, its own colour elsewhere. */
export class EffectRunMaterial extends THREE.MeshStandardNodeMaterial {
  static override get type(): string {
    return 'EffectRunMaterial';
  }

  /** (A node of the material: programs are told apart by them.) */
  readonly flagsNode: N;

  constructor(readonly nodes: RunNodes) {
    super();
    this.roughness = 1;
    this.metalness = 0;
    const own = this as unknown as { positionNode: N; normalNode: N; colorNode: N; opacityNode: N };
    own.positionNode = nodes.position;
    own.normalNode = nodes.normal;
    own.colorNode = nodes.color;
    own.opacityNode = nodes.opacity;
    this.flagsNode = nodes.flags;
    this.userData[OWN_PREVIOUS_POSITION_KEY] = true;
    this.userData[VOLUME_READ_KIND_KEY] = 'particle';
    this.userData[VOLUME_PARTICLE_CENTRE_KEY] = nodes.centre;
    this.transparent = true;
    this.depthWrite = false;
    this.side = THREE.DoubleSide;
    this.forceSinglePass = true;
    this.premultipliedAlpha = true;
    this.blending = THREE.CustomBlending;
    this.blendSrc = THREE.OneFactor;
    this.blendDst = THREE.OneMinusSrcAlphaFactor;
  }

  override setupLighting(builder: THREE.NodeBuilder): N {
    const out = vec3(TSL.diffuseColor.rgb).toVar();
    If(has(this.flagsNode, RUN_FLAG.lit), () => void out.assign(super.setupLighting(builder)));
    return out;
  }

  /** (The last step, after what lies between it and the eye.) */
  setupPremultipliedAlpha(_builder: THREE.NodeBuilder, output: N): N {
    const seen = vec4(output).toVar();
    const share = select(has(this.flagsNode, RUN_FLAG.premultiplied), float(1), seen.a);
    return vec4(seen.rgb.mul(share), select(has(this.flagsNode, RUN_FLAG.additive), float(0), seen.a));
  }
}
