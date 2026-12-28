/**
 * What the pass that splits faces (voxel-relief-pass.ts) and the program that draws them (voxel-relief-program.ts) read
 * alike: a patch record as shader nodes, how a drawn lattice is packed, the frames surfaces stand in and where the eye
 * is in each, and the heights of a face's material.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { RELIEF_PATCH_BITS as BITS, VOXEL_SIZE_M, type ReliefSettings, reliefFade } from '@thirdlight/voxel';

import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { MOST_VIEWS } from './view-cull';
import { GROUND_FRAMES } from './voxel-ground-rows';
import { RELIEF_MAX_LEVEL, RELIEF_UNITS, reliefTurned, type ReliefEye, type ReliefOps, type ReliefStep } from './voxel-relief-shape';
import type { VoxelSurfaceShader } from './voxel-surface';
import { layerHasHeight } from './voxel-surface-sets';

const TSL: N = TSLTyped;
const { If, float, ivec3, select, uint, vec3 } = TSL;

/** The carving's arithmetic on shader nodes (used inside a function: it writes variables). */
export const TSL_RELIEF_OPS: ReliefOps<N, N> = {
  ...TSL_SCALAR_OPS,
  hold: (a) => a.toVar(),
  when: (c, make, or) => {
    const out = or.map((v) => v.toVar());
    If(c, () => {
      make().forEach((v, i) => out[i].assign(v));
    });
    return out;
  },
};

/** Bits of a drawn lattice's first word that name its patch; its surface's row is above them. */
export const LATTICE_PATCH_BITS = 20;
/** Its second word: the face's level, its edges' levels, then which of the face's lattices it is along both axes. */
const LEVEL_BITS = 3;
const SUB_AT = LEVEL_BITS * 5;
const SUB_BITS = 2;

/** The bits `from` … `from + n − 1` of a word. */
const bits = (word: N, from: number, n: number): N => word.shiftRight(uint(from)).bitAnd(uint(2 ** n - 1));

/** A drawn lattice as its two words. */
export function packLattice(patch: N, row: N, level: N, edges: readonly N[], subI: N, subJ: N): N {
  let word = uint(level);
  edges.forEach((e, k) => {
    word = word.bitOr(uint(e).shiftLeft(uint(LEVEL_BITS * (k + 1))));
  });
  return TSL.uvec2(patch.bitOr(row.shiftLeft(uint(LATTICE_PATCH_BITS))), word.bitOr(subI.shiftLeft(uint(SUB_AT))).bitOr(subJ.shiftLeft(uint(SUB_AT + SUB_BITS))));
}

/** The words of {@link packLattice} apart. */
export function unpackLattice(words: N): { patch: N; row: N; level: N; edges: [N, N, N, N]; subI: N; subJ: N } {
  const at = (k: number): N => bits(words.y, LEVEL_BITS * k, LEVEL_BITS).toVar();
  return { patch: bits(words.x, 0, LATTICE_PATCH_BITS), row: words.x.shiftRight(uint(LATTICE_PATCH_BITS)).toVar(), level: at(0), edges: [at(1), at(2), at(3), at(4)], subI: bits(words.y, SUB_AT, SUB_BITS), subJ: bits(words.y, SUB_AT + SUB_BITS, SUB_BITS) };
}

/** A level's stretch in lattice units and its inverse, both exact. */
export function levelStep(level: N): ReliefStep<N> {
  return {
    units: float(uint(1).shiftLeft(uint(RELIEF_MAX_LEVEL).sub(level))).toVar(),
    per: float(uint(1).shiftLeft(level)).mul(1 / RELIEF_UNITS).toVar(),
  };
}

const axisVector = (k: N): N => vec3(select(k.equal(uint(0)), float(1), float(0)), select(k.equal(uint(1)), float(1), float(0)), select(k.equal(uint(2)), float(1), float(0)));

/** The way a face looks (axis · 2, + 1 toward +) as a vector. */
const lookVector = (look: N): N => axisVector(look.shiftRight(uint(1))).mul(select(look.bitAnd(uint(1)).equal(uint(1)), float(1), float(-1)));

/** A patch record (voxel `relief-patches.ts`) taken apart. */
export interface FaceNodes {
  /** The way it looks: axis · 2, + 1 toward +; as a vector. */
  readonly look: N;
  readonly normal: N;
  /** Its in-plane axes as vectors, and their numbers. */
  readonly across: readonly [N, N];
  readonly axes: readonly [N, N];
  /** Its cell (whole cells from the chunk's corner) and its low corner (metres from there). */
  readonly cell: N;
  readonly corner: N;
  readonly still: N;
  /** 1 where it shows its own cell's material alone. */
  readonly owned: N;
  readonly crack: N;
  /** Its edges' and its corners' kinds, as {@link ReliefPoint} takes them. */
  readonly edges: [N, N, N, N];
  readonly corners: [N, N, N, N];
}

export function faceOf(patch: N): FaceNodes {
  const [a, b] = [patch.x, patch.y];
  const look = bits(a, BITS.direction, 3).toVar();
  const axis = look.shiftRight(uint(1)).toVar();
  const up = look.bitAnd(uint(1)).toVar();
  const axes = [axis.add(uint(2)).sub(up).mod(uint(3)).toVar(), axis.add(uint(1)).add(up).mod(uint(3)).toVar()] as const;
  const cell = vec3(float(bits(a, 0, BITS.cell)), float(bits(a, BITS.cell, BITS.cell)), float(bits(a, 2 * BITS.cell, BITS.cell))).toVar();
  const normal = lookVector(look).toVar();
  const edge = (k: number): N => float(bits(b, k * BITS.edge, BITS.edge)).toVar();
  const corner = (k: number): N => float(bits(b, BITS.corners + k * BITS.corner, BITS.corner)).toVar();
  return {
    look,
    normal,
    across: [axisVector(axes[0]).toVar(), axisVector(axes[1]).toVar()],
    axes,
    cell,
    corner: cell.add(TSL.max(normal, 0)).mul(VOXEL_SIZE_M).toVar(),
    still: bits(a, BITS.still, 1).equal(uint(1)).toVar(),
    owned: bits(a, BITS.owned, 1),
    crack: bits(b, BITS.crack, 8),
    edges: [edge(0), edge(1), edge(2), edge(3)],
    corners: [corner(0), corner(1), corner(2), corner(3)],
  };
}

/** How deep a cell's material may lie below a face of it that looks `look` (metres; 0: its set has no heights here). */
export function cellDepth(s: VoxelSurfaceShader, slot: N, cell: N, look: N): N {
  const at = ivec3(cell).add(s.layout.border);
  const texel = s.grid.load(ivec3(slot.xyz).add(ivec3(at.y, at.z, at.x)));
  const { mat } = s.decode(select(slot.w.greaterThanEqual(0), slot.w, s.entryOf(texel)));
  const m = mat.toVar();
  const id = TSL.mod(m, s.matMask).toVar();
  const layers = s.look(id, 3).toVar();
  // The set of a face: a construction's floor looking up, its ceiling looking down, the wall's otherwise.
  const built = m.greaterThanEqual(s.matMask);
  const layer = select(built.and(look.equal(uint(3))), layers.y, select(built.and(look.equal(uint(2))), layers.z, layers.x)).toVar();
  return select(layerHasHeight(layer), s.look(id, 2).y, float(0));
}

/** A frame of reference as uniforms: the eye in it and the cosine of its turn, its place and the sine; its place and its turn when it was last drawn. */
const FRAME_VEC4S = 4;
const EYE_AND_COS = 0;
const PLACE_AND_SIN = 1;
const WAS_AND_COS = 2;
const WAS_SIN = 3;

/** The eye's place in a frame is given in steps this fine (metres): a face's corner then has the very same offset to it whichever chunk says where it is. */
export const EYE_STEP_M = 1 / 64;
const stepped = (metres: number): number => Math.round(metres / EYE_STEP_M) * EYE_STEP_M;

/** Where a frame stands below what the carved faces hang below: its place (metres), and its turn about up as a cosine and a sine. */
export interface FrameStand {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly cos: number;
  readonly sin: number;
}

/** A frame as nodes. */
export interface FrameNodes {
  /** The eye in it, and its turn. */
  readonly eye: N;
  readonly cos: N;
  readonly sin: N;
  /** A direction in it, and a place, as they are below what the faces hang below; the place as it was when last drawn. */
  turned(v: N): N;
  placed(p: N): N;
  placedBefore(p: N): N;
}

export function turnedBy(v: N, cos: N, sin: N): N {
  const [x, z] = reliefTurned(TSL_RELIEF_OPS, v.x, v.z, cos, sin);
  return vec3(x, v.y, z);
}

/** The view the faces are split and carved for, read by the pass and the program: of several pictures the one {@link show} named last. */
export class ReliefViewNodes {
  /**
   * The frames surfaces stand in, by number: a world's own (0: what the faces hang below, neither moved nor turned) and
   * those of structure grids. What is worked out in a frame's own metres is exact, however the frame is turned.
   */
  private readonly frames = TSL.uniformArray(Array.from({ length: GROUND_FRAMES * FRAME_VEC4S }, (_, k) => new THREE.Vector4(0, 0, 0, k % FRAME_VEC4S === EYE_AND_COS || k % FRAME_VEC4S === WAS_AND_COS ? 1 : 0)), 'vec4');
  /** The frames in use. */
  private used = 1;
  private readonly pixelPerMetre = TSL.uniform(0);
  private readonly pixelM = TSL.uniform(0);
  private readonly points = TSL.uniform(4);
  private readonly start = TSL.uniform(0);
  private readonly end = TSL.uniform(0);
  /** How deep the deepest material lies (metres). */
  readonly deepest = TSL.uniform(0);
  readonly split: ReliefEye<N> = { pixelPerMetre: this.pixelPerMetre, pixelM: this.pixelM, points: this.points, end: this.end };
  /** What is each picture's own, by its number among those of the frame: its eye in every frame, and its pixels. */
  private readonly pictures = Array.from({ length: MOST_VIEWS }, () => ({ eyes: new Float64Array(GROUND_FRAMES * 3), pixelPerMetre: 0, pixelM: 0 }));

  /** Frame number `i` (a node). */
  frame(i: N): FrameNodes {
    const at = (k: number): N => this.frames.element(i.mul(uint(FRAME_VEC4S)).add(uint(k)));
    const eye = at(EYE_AND_COS).toVar();
    const place = at(PLACE_AND_SIN).toVar();
    const turned = (v: N): N => turnedBy(v, eye.w, place.w);
    return {
      eye: eye.xyz,
      cos: eye.w,
      sin: place.w,
      turned,
      placed: (p) => turned(p).add(place.xyz),
      placedBefore: (p) => {
        const was = at(WAS_AND_COS).toVar();
        return turnedBy(p, was.w, at(WAS_SIN).x).add(was.xyz);
      },
    };
  }

  /** How much of the carving shows `away` metres from the eye, before it is eased. */
  fade(away: N): N {
    return this.end.sub(away).div(this.end.sub(this.start));
  }

  /** How finely, how far and how deep every picture is carved this frame: a point every `pixels` pixels. */
  set(settings: ReliefSettings, pixels: number, deepestM: number): void {
    this.points.value = pixels;
    const { start, end } = reliefFade(settings.radius);
    this.start.value = start * VOXEL_SIZE_M;
    this.end.value = end * VOXEL_SIZE_M;
    this.deepest.value = deepestM;
  }

  /** Where the structure grids stand whose frames are numbered from 1 on, and where each was when it was last drawn. */
  stand(grids: ReadonlyArray<{ readonly now: FrameStand; readonly was: FrameStand }>): void {
    const t = this.frames.array as THREE.Vector4[];
    this.used = 1 + grids.length;
    grids.forEach(({ now, was }, k) => {
      const at = (k + 1) * FRAME_VEC4S;
      t[at + EYE_AND_COS]!.w = now.cos;
      t[at + PLACE_AND_SIN]!.set(now.x, now.y, now.z, now.sin);
      t[at + WAS_AND_COS]!.set(was.x, was.y, was.z, was.cos);
      t[at + WAS_SIN]!.x = was.sin;
    });
  }

  /** What picture `k` is drawn through this time: its camera, and its height in pixels. */
  look(k: number, camera: THREE.Camera, lines: number): void {
    const p = this.pictures[k]!;
    // The picture is 2 high in clip space: a metre at distance w is `e[5] · lines / (2 w)` pixels (w: 1 without perspective).
    const e = camera.projectionMatrix.elements;
    const pixel = 2 / Math.max(1e-6, Math.abs(e[5]!) * Math.max(1, lines));
    const perspective = e[11] !== 0;
    p.pixelPerMetre = perspective ? pixel : 0;
    p.pixelM = perspective ? 0 : pixel;
  }

  /** Picture `k`'s eye in frame `i` (metres). */
  seat(k: number, i: number, eye: THREE.Vector3): void {
    const { eyes } = this.pictures[k]!;
    eyes[i * 3] = stepped(eye.x);
    eyes[i * 3 + 1] = stepped(eye.y);
    eyes[i * 3 + 2] = stepped(eye.z);
  }

  /** What is split or drawn next is picture `k`'s. */
  show(k: number): void {
    const p = this.pictures[k]!;
    const t = this.frames.array as THREE.Vector4[];
    for (let i = 0; i < this.used; i++) {
      const at = t[i * FRAME_VEC4S + EYE_AND_COS]!;
      at.set(p.eyes[i * 3]!, p.eyes[i * 3 + 1]!, p.eyes[i * 3 + 2]!, at.w);
    }
    this.pixelPerMetre.value = p.pixelPerMetre;
    this.pixelM.value = p.pixelM;
  }

  /** Picture `k`'s eye in frame 0. */
  eyeOf(k: number, out: THREE.Vector3): THREE.Vector3 {
    return out.fromArray(this.pictures[k]!.eyes);
  }
}
