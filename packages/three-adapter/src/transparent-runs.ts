/**
 * See-through things of one material, drawn together where nothing between them has to come between.
 *
 * What lies behind a see-through thing is drawn before it, so three draws them one by one, the farthest first, and the
 * batches and merged cells leave them alone. A street of broken windows is hundreds of panes of one material and as
 * many draws.
 *
 * Only what covers the same part of the screen has to keep its turn. So a picture's see-through draws are gone through
 * in three's order, the farthest first, and each joins the last **run** of its kind that it need not wait for: no draw
 * after that run covers any of its part of the screen. A run is one draw at the place of its first pane, and has its
 * panes in their order. The picture is the one of all those draws.
 *
 * What shows both its sides three draws twice, its back before its front. Here each such pane's triangles are listed
 * that way round, those that turn their back to the eye before the others, and one draw of both sides makes the same
 * picture: a run of them costs what a run of any other panes does, and one alone is a run too. (The list is written anew
 * where a triangle turned round, which few do from one picture to the next.) Where the material moves its vertices the
 * page does not know which way a triangle faces: such panes are drawn twice, a whole run's backs before its fronts, and
 * the panes of such a run do not cover one another either.
 *
 * The panes of a kind (its material, and what else one draw is lit and shaded by) are copied into one geometry in world
 * space, a **sheet**, as the merged cells' are (`static-merge.ts`); a run is a list of the triangles of its panes there,
 * one pane's after another's, written anew when its panes or their order change. A pane that moves or that a see-through subject may stand behind draws itself, and so does one that stands alone
 * in its run. A run one of whose panes a decal marks is drawn with the decals. The panes stay what they were to
 * everything else: they are in the scene, cast their shadows, are picked and seen by every other camera.
 *
 * Whatever is not known to stay within its box (a skinned mesh, a material that moves its vertices, copies the graphics
 * card culls) covers the whole screen here.
 *
 * Used by the picture drawn in two passes (`occlusion-passes.ts`), on WebGPU.
 */
import * as THREE from 'three';
import { OCCLUSION_MIN_TRIANGLES } from '@thirdlight/runtime';
import { pageFlagOn } from '@thirdlight/shared';

import { batchKeyParts, markGroupDraw, triangleCount, type BatchFollower, type BatchKeyParts } from './batching';
import { disposeSharingGeometry } from './dispose';
import { EFFECT_RUNS_URL_PARAM, EffectRuns } from './effect-runs';
import { STAND_INS_KEY } from './first-draws';
import { drawnAsTransparent } from './pass-draw-list';
import { DECAL_LAYERS_KEY, DECALS_REACH_KEY } from './projected-decals';
import { pageSearch } from './renderer-factory';
import { SEE_THROUGH_KEY } from './see-through';
import { makeMaterialVariant, syncMaterialVariant } from './material-variant';
import { layoutAttributes, mergeLayout, mergeRefusal, sameMatrix, sourceIndices, writeTriangles, writeVertices } from './static-merge';
import { SURFACE_READ } from './surface-cache-lookup';
import { SURFACE_SLOT_ATTRIBUTE } from './surface-cache-read';
import { PAINT_ATTRIBUTE } from './vertex-paint-draw';
import { DRAWN_WITHIN_KEY, vertexReachOf } from './vertex-reach';
import { meetsAny, type WorldBox } from './sphere-list';
import type { OwnDraws } from './voxel-ground-pool';
import type { OwnReason } from './voxel-relief-draw';

/** The page flag that draws every see-through thing by itself (`?transparentRuns=off`: a diagnostic comparison). */
export const TRANSPARENT_RUNS_URL_PARAM = 'transparentRuns';

/** How many pictures a pane stands still before it is copied (one that moves is copied anew only once it rests). */
export const REST_PICTURES = 20;
/** The most vertices copied for one picture (one pane is copied however many it has). */
const COPIED_A_PICTURE = 4096;
/** A sheet's least room. */
const MIN_VERTICES = 2048;
/** A run's least room, in indices. */
const MIN_RUN = 384;
/** What is drawn stays off the pixels just outside its box, seen as wide as this (clip space: a pixel of a wide screen, and what rounding adds). */
const EDGE = 1e-3;

/** Where a draw is on the screen, and how far: the farther, the larger `z` (three's own number for its order). */
interface Turn {
  object: THREE.Object3D;
  /** Its copy among those it may be drawn with (null: it has none). */
  pane: Pane | null;
  /** It may join others of its kind (null: it draws itself). */
  kin: Kin | null;
  /** Not one of the list: it is drawn by what was handed on whole. */
  other: boolean;
  z: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What draws those of one kind together. */
interface Kin {
  /** Its back sides are drawn before its front ones, by two draws. */
  readonly twoSided: boolean;
  /** One by itself is drawn by it too. */
  readonly alone: boolean;
  /** The next run of the picture: what is drawn at `place`, `ahead`: the way the picture looks; `ties`: how many places at the very same distance come after it. */
  draw(place: Together, ahead: THREE.Vector3, ties: number): THREE.Mesh;
}

/** What is drawn at one place in the order. */
interface Together {
  kin: Kin | null;
  /** A decal marks one of them. */
  marked: boolean;
  readonly turns: Turn[];
  /** It covers this much of the screen, all of it together. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A see-through mesh, and its copy among those it may be drawn with. */
interface Pane {
  readonly of: TransparentRuns;
  readonly mesh: THREE.Mesh;
  /** What it was when it was last looked at (null: look at it). */
  material: THREE.Material | null;
  version: number;
  geometry: THREE.BufferGeometry;
  sheet: Sheet | null;
  /** Its copy is there, as it stands. */
  copied: boolean;
  /** A decal marks it in this picture. */
  marked: boolean;
  /** The picture it was first seen in where it stands. */
  since: number;
  readonly matrix: Float64Array;
  flipped: boolean;
  /** It has a place in the sheet. */
  seated: boolean;
  /** Which copy of it this is: no two copies, of whichever pane, have the same number. */
  stamp: number;
  vStart: number;
  vCount: number;
  iStart: number;
  iCount: number;
  /** Whether it has to be a draw of its own, as {@link OwnDraws} said when that stood at `asked` (null: not since it was copied), and the sphere round its copy (x, y, z, radius). */
  why: OwnReason;
  asked: number | null;
  readonly sphere: Float64Array;
  /** Which way its triangles face, where that decides their order (null: it does not). */
  sides: Sides | null;
}

/** The triangles of a copy, and which of them the list has as turning their back to the eye. */
interface Sides {
  /** Each one's plane: its normal, on the side its front is seen from, and that times a corner of it. */
  readonly planes: Float64Array;
  readonly backs: Uint8Array;
  /** Their corners in the geometry's own order. */
  readonly corners: Uint32Array;
}

type Indirect = THREE.BufferGeometry & { indirect?: unknown };

/** One draw of panes: their triangles, in the panes' order. */
interface Run {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly index: THREE.BufferAttribute;
  /** The copies its list has, in their order. */
  readonly stamps: number[];
  readonly drawn: THREE.Mesh[];
}

/** The runs that are drawn alike, and how many of them the picture being arranged has. */
interface Runs {
  readonly made: Run[];
  used: number;
}

const hasTwoSides = (m: THREE.Material): boolean => m.side === THREE.DoubleSide && !m.forceSinglePass;

/** Whether the page knows which way the triangles of what wears `m` face. */
const staysPut = (m: THREE.Material): boolean => ((m as { positionNode?: unknown }).positionNode ?? null) === null && ((m as { displacementMap?: unknown }).displacementMap ?? null) === null;

/** What a see-through mesh must share with another to be drawn with it, as a key. */
function kindKey(mesh: THREE.Mesh, p: BatchKeyParts): string {
  return [p.material.uuid, p.receiveShadow, p.lightLayers, p.localLights, p.room, p.decalLayers, p.surfaceRead, mesh.geometry.getAttribute(PAINT_ATTRIBUTE) !== undefined, mergeLayout(mesh.geometry)].join('|');
}

/** The parts a see-through mesh is drawn with others by (null: it draws itself, whatever it does). */
function partsOf(mesh: THREE.Mesh): BatchKeyParts | null {
  if (mesh.isMesh !== true || (mesh as THREE.SkinnedMesh).isSkinnedMesh === true || mesh.renderOrder !== 0) return null;
  const p = batchKeyParts(mesh, true);
  if (p === null || !p.material.transparent || mergeRefusal(mesh) !== null) return null;
  // What shows the picture behind it is drawn apart, and what the depth tests ask for by itself has to be a draw.
  const m = p.material as THREE.Material & { transmission?: number; transmissionNode?: unknown; backdropNode?: unknown };
  if ((m.transmission ?? 0) > 0 || (m.transmissionNode ?? null) !== null || (m.backdropNode ?? null) !== null) return null;
  return triangleCount(mesh.geometry) < OCCLUSION_MIN_TRIANGLES ? p : null;
}

/** The panes of one kind in one geometry, and the runs drawn from it. */
class Sheet implements Kin {
  readonly panes = new Set<Pane>();
  readonly twoSided: boolean;
  readonly alone: boolean;
  /** What its runs wear: its panes' material, or that drawn once for both its sides. */
  private readonly worn: THREE.Material;
  private readonly plain: Runs = { made: [], used: 0 };
  private readonly marked: Runs = { made: [], used: 0 };
  private attributes: Map<string, THREE.BufferAttribute> = new Map();
  /** The triangles of each copy: what the runs' lists are put together from. */
  private triangles = new Uint32Array(0);
  private room = { vertices: 0, indices: 0 };
  private taken = { vertices: 0, indices: 0 };
  private call = -1;

  constructor(
    readonly key: string,
    private readonly parts: BatchKeyParts,
    private readonly gone: (s: Sheet) => void,
  ) {
    this.alone = hasTwoSides(parts.material) && staysPut(parts.material);
    this.twoSided = hasTwoSides(parts.material) && !this.alone;
    this.worn = this.alone ? makeMaterialVariant(parts.material, { forceSinglePass: true }, '') : parts.material;
    parts.material.addEventListener('dispose', this.end);
  }

  /** Its material was disposed: its draws go by that same event, which is still being told. */
  private readonly end = (): void => {
    this.gone(this);
    queueMicrotask(() => this.dispose());
  };

  /** Copy `p` as it stands now. */
  copy(p: Pane): void {
    p.flipped = p.mesh.matrixWorld.determinant() < 0;
    p.copied = true;
    if (!p.seated) {
      p.vCount = p.geometry.getAttribute('position').count;
      p.iCount = sourceIndices(p.geometry).count;
      const { room, taken } = this;
      if (taken.vertices + p.vCount > room.vertices || taken.indices + p.iCount > room.indices) {
        this.make(p);
        return;
      }
      this.seat(p);
    }
    this.write(p);
    for (const a of this.attributes.values()) mark(a, p.vStart * a.itemSize, p.vCount * a.itemSize);
  }

  leave(p: Pane): void {
    this.panes.delete(p);
    p.sheet = null;
    p.seated = p.copied = false;
    if (this.panes.size > 0) return;
    this.gone(this);
    this.dispose();
  }

  /** Another picture is arranged, in render call `call` (-1: not known): none of its runs is made yet. */
  begin(call: number): void {
    this.plain.used = this.marked.used = 0;
    this.call = call;
  }

  draw({ turns, marked }: Together, ahead: THREE.Vector3, ties: number): THREE.Mesh {
    const runs = marked ? this.marked : this.plain;
    if (this.alone) {
      if (this.plain.used + this.marked.used === 0) syncMaterialVariant(this.worn, this.call);
      for (let i = 0; i < turns.length; i += 1) this.turnTo(turns[i]!.pane!);
    }
    const r = this.list(runs, turns, marked);
    runs.used += 1;
    r.drawn.length = 0;
    for (let i = 0; i < turns.length; i += 1) r.drawn.push(turns[i]!.object as THREE.Mesh);
    // three sorts it by its sphere's centre: where its first pane's is. (At the same distance the older object goes
    // first, and a run is newer than its panes: it stands a hair farther than what comes after it there.)
    const first = r.drawn[0]!;
    const { center } = r.geometry.boundingSphere!;
    center.copy(first.geometry.boundingSphere!.center).applyMatrix4(first.matrixWorld);
    if (ties > 0) center.addScaledVector(ahead, ties * TIE);
    return r.mesh;
  }

  dispose(): void {
    this.parts.material.removeEventListener('dispose', this.end);
    this.letGo();
    if (this.worn !== this.parts.material) this.worn.dispatchEvent({ type: 'dispose' } as never);
  }

  /** The triangles of `p` that turn their back to the eye come before the others from now on, each kind in the geometry's order. */
  private turnTo(p: Pane): void {
    const { planes, backs, corners } = p.sides!;
    const { x, y, z, w } = _from;
    let turned = false;
    for (let t = 0; t < backs.length; t += 1) {
      const k = t * 4;
      const back = planes[k]! * x + planes[k + 1]! * y + planes[k + 2]! * z - planes[k + 3]! * w > 0 ? 0 : 1;
      if (backs[t] === back) continue;
      backs[t] = back;
      turned = true;
    }
    if (!turned) return;
    let at = p.iStart;
    for (let back = 1; back >= 0; back -= 1) {
      for (let t = 0; t < backs.length; t += 1) {
        if (backs[t] !== back) continue;
        for (let k = 0; k < 3; k += 1) this.triangles[at++] = corners[t * 3 + k]!;
      }
    }
    p.stamp = nextStamp;
    nextStamp += 1;
  }

  /** The next run, with the triangles of `turns`: they are written where it has others, or another order. */
  private list(runs: Runs, turns: readonly Turn[], marked: boolean): Run {
    let count = 0;
    for (let i = 0; i < turns.length; i += 1) count += turns[i]!.pane!.iCount;
    let r = runs.made[runs.used];
    if (r === undefined || r.index.count < count) {
      const old = r;
      r = runs.made[runs.used] = this.makeRun(marked, Math.max(MIN_RUN, 2 * count));
      if (old !== undefined) this.letRunGo(old, true);
    }
    const { stamps, index } = r;
    let same = 0;
    let at = 0;
    while (same < turns.length && stamps[same] === turns[same]!.pane!.stamp) at += turns[same++]!.pane!.iCount;
    r.geometry.setDrawRange(0, count);
    stamps.length = turns.length;
    if (same === turns.length) return r;
    const from = at;
    const to = index.array as Uint32Array;
    for (let i = same; i < turns.length; i += 1) {
      const { stamp, iStart, iCount } = turns[i]!.pane!;
      stamps[i] = stamp;
      for (let k = 0; k < iCount; k += 1) to[at + k] = this.triangles[iStart + k]!;
      at += iCount;
    }
    mark(index, from, at - from);
    return r;
  }

  private seat(p: Pane): void {
    const { taken } = this;
    p.vStart = taken.vertices;
    p.iStart = taken.indices;
    p.seated = true;
    taken.vertices += p.vCount;
    taken.indices += p.iCount;
  }

  private write(p: Pane): void {
    writeVertices(this.attributes, p);
    writeTriangles(this.triangles, p);
    if (this.alone) p.sides = sidesOf(this.triangles.slice(p.iStart, p.iStart + p.iCount), this.attributes.get('position')!.array);
    p.stamp = nextStamp;
    nextStamp += 1;
  }

  /** Make the geometry anew with room for `more` too: every copy is written into it, and what those gone left empty is not. */
  private make(more: Pane): void {
    this.letGo();
    const all = [...this.panes].filter((p) => p.seated || p === more);
    let vertices = 0;
    let indices = 0;
    for (const p of all) {
      vertices += p.vCount;
      indices += p.iCount;
    }
    this.room = { vertices: Math.max(MIN_VERTICES, 2 * vertices), indices: Math.max(3 * MIN_VERTICES, 2 * indices) };
    this.taken = { vertices: 0, indices: 0 };
    this.attributes = layoutAttributes(more.geometry, this.room.vertices, more.geometry.getAttribute(PAINT_ATTRIBUTE) !== undefined);
    // Static models read the surface cache by their objects' slots.
    if (this.parts.surfaceRead === SURFACE_READ.model) this.attributes.set(SURFACE_SLOT_ATTRIBUTE, new THREE.BufferAttribute(new Float32Array(this.room.vertices), 1));
    this.triangles = new Uint32Array(this.room.indices);
    for (const p of all) {
      this.seat(p);
      // (One that moved since stays where its copy was until it rests; it is not drawn from it.)
      this.write(p);
    }
  }

  private makeRun(marked: boolean, room: number): Run {
    const geometry = new THREE.BufferGeometry();
    const index = new THREE.BufferAttribute(new Uint32Array(room), 1).setUsage(THREE.DynamicDrawUsage);
    for (const [name, a] of this.attributes) geometry.setAttribute(name, a);
    geometry.setIndex(index);
    geometry.boundingSphere = new THREE.Sphere();
    const mesh = new THREE.Mesh(geometry, this.worn);
    mesh.name = 'tl-transparent-run';
    mesh.receiveShadow = this.parts.receiveShadow;
    // In world space, and in no scene: only the list of what the picture draws has it.
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = mesh.frustumCulled = false;
    mesh.raycast = () => undefined;
    markGroupDraw(mesh, this.parts);
    if (marked) mesh.userData[DECALS_REACH_KEY] = true;
    else mesh.userData[DECAL_LAYERS_KEY] = 0;
    // A pane that a subject may stand behind draws itself.
    mesh.userData[SEE_THROUGH_KEY] = false;
    const drawn: THREE.Mesh[] = [];
    mesh.userData[STAND_INS_KEY] = () => drawn;
    return { mesh, geometry, index, stamps: [], drawn };
  }

  /** The runs go, and the buffers they shared. */
  private letGo(): void {
    const runs = [...this.plain.made, ...this.marked.made];
    runs.forEach((r, i) => this.letRunGo(r, i < runs.length - 1));
    this.plain.made.length = this.marked.made.length = 0;
    this.plain.used = this.marked.used = 0;
  }

  /** `r` goes; `others`: runs are left that share its vertices. */
  private letRunGo(r: Run, others: boolean): void {
    r.mesh.dispose();
    disposeSharingGeometry(r.geometry, others ? [r.index] : [...this.attributes.values(), r.index]);
  }
}

/** The planes of the triangles `corners` name in `positions`; none is listed yet. */
function sidesOf(corners: Uint32Array, positions: ArrayLike<number>): Sides {
  const n = corners.length / 3;
  const planes = new Float64Array(n * 4);
  for (let t = 0; t < n; t += 1) {
    const [a, b, c] = [corners[t * 3]!, corners[t * 3 + 1]!, corners[t * 3 + 2]!];
    _edge.fromArray(positions, b * 3).sub(_at.fromArray(positions, a * 3));
    _away.fromArray(positions, c * 3).sub(_at);
    _edge.cross(_away);
    planes.set([_edge.x, _edge.y, _edge.z, _edge.dot(_at)], t * 4);
  }
  return { planes, backs: new Uint8Array(n).fill(2), corners };
}

let nextStamp = 1;

function mark(a: THREE.BufferAttribute, start: number, count: number): void {
  a.addUpdateRange(start, count);
  a.needsUpdate = true;
}

/** How much farther than it is a run stands for each place at the very same distance that comes after it (metres). */
const TIE = 1e-7;

const _seen = new THREE.Matrix4();
const _clip = new THREE.Matrix4();
const _ahead = new THREE.Vector3();
/** Where the picture is seen from (`w` 1), or the way towards the eye where that is the same everywhere (0). */
const _from = new THREE.Vector4();
const _edge = new THREE.Vector3();
const _away = new THREE.Vector3();
const _at = new THREE.Vector3();

const farFirst = (a: Turn, b: Turn): number => b.z - a.z || a.object.id - b.object.id;

const covers = (a: Together | Turn, b: Turn): boolean => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;

function coversAny(t: Together, b: Turn): boolean {
  if (!covers(t, b)) return false;
  for (let i = 0; i < t.turns.length; i += 1) if (covers(t.turns[i]!, b)) return true;
  return false;
}

function everywhere(t: Turn): void {
  t.x0 = t.y0 = -Infinity;
  t.x1 = t.y1 = Infinity;
}

/** The part of the screen that the box `b` takes, `clip` leading from its space there, grown by `gx`, `gy` and `gz` on either side. */
function coverBox(t: Turn, b: THREE.Box3, clip: THREE.Matrix4, gx: number, gy: number, gz: number): void {
  const e = clip.elements;
  const { min, max } = b;
  const cx = (min.x + max.x) / 2, cy = (min.y + max.y) / 2, cz = (min.z + max.z) / 2;
  const hx = (max.x - min.x) / 2 + gx, hy = (max.y - min.y) / 2 + gy, hz = (max.z - min.z) / 2 + gz;
  const x = e[0]! * cx + e[4]! * cy + e[8]! * cz + e[12]!, xx = e[0]! * hx, xy = e[4]! * hy, xz = e[8]! * hz;
  const y = e[1]! * cx + e[5]! * cy + e[9]! * cz + e[13]!, yx = e[1]! * hx, yy = e[5]! * hy, yz = e[9]! * hz;
  const w = e[3]! * cx + e[7]! * cy + e[11]! * cz + e[15]!, wx = e[3]! * hx, wy = e[7]! * hy, wz = e[11]! * hz;
  // A corner beside or behind the eye: there is no telling where the rest of it is.
  if (!(w - Math.abs(wx) - Math.abs(wy) - Math.abs(wz) > 1e-4)) return everywhere(t);
  const xp = x + xx, xm = x - xx;
  const yp = y + yx, ym = y - yx;
  const wp = w + wx, wm = w - wx;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  let d = 1 / (wm - wy - wz), sx = (xm - xy - xz) * d, sy = (ym - yy - yz) * d;
  if (sx < x0) x0 = sx;
  if (sx > x1) x1 = sx;
  if (sy < y0) y0 = sy;
  if (sy > y1) y1 = sy;
  d = 1 / (wp - wy - wz); sx = (xp - xy - xz) * d; sy = (yp - yy - yz) * d;
  if (sx < x0) x0 = sx;
  if (sx > x1) x1 = sx;
  if (sy < y0) y0 = sy;
  if (sy > y1) y1 = sy;
  d = 1 / (wm + wy - wz); sx = (xm + xy - xz) * d; sy = (ym + yy - yz) * d;
  if (sx < x0) x0 = sx;
  if (sx > x1) x1 = sx;
  if (sy < y0) y0 = sy;
  if (sy > y1) y1 = sy;
  d = 1 / (wp + wy - wz); sx = (xp + xy - xz) * d; sy = (yp + yy - yz) * d;
  if (sx < x0) x0 = sx;
  if (sx > x1) x1 = sx;
  if (sy < y0) y0 = sy;
  if (sy > y1) y1 = sy;
  d = 1 / (wm - wy + wz); sx = (xm - xy + xz) * d; sy = (ym - yy + yz) * d;
  if (sx < x0) x0 = sx;
  if (sx > x1) x1 = sx;
  if (sy < y0) y0 = sy;
  if (sy > y1) y1 = sy;
  d = 1 / (wp - wy + wz); sx = (xp - xy + xz) * d; sy = (yp - yy + yz) * d;
  if (sx < x0) x0 = sx;
  if (sx > x1) x1 = sx;
  if (sy < y0) y0 = sy;
  if (sy > y1) y1 = sy;
  d = 1 / (wm + wy + wz); sx = (xm + xy + xz) * d; sy = (ym + yy + yz) * d;
  if (sx < x0) x0 = sx;
  if (sx > x1) x1 = sx;
  if (sy < y0) y0 = sy;
  if (sy > y1) y1 = sy;
  d = 1 / (wp + wy + wz); sx = (xp + xy + xz) * d; sy = (yp + yy + yz) * d;
  if (sx < x0) x0 = sx;
  if (sx > x1) x1 = sx;
  if (sy < y0) y0 = sy;
  if (sy > y1) y1 = sy;
  t.x0 = x0 - EDGE;
  t.y0 = y0 - EDGE;
  t.x1 = x1 + EDGE;
  t.y1 = y1 + EDGE;
}

/** A mesh with a direct slot for its pane (multi-instance fallback stays in the WeakMap). */
interface PaneCarrier extends THREE.Object3D {
  _tlPane?: Pane;
}

/** Rows 0, 1 and 3 of `a * b` (column-major): `coverBox` never reads row 2. */
function mulClip3(a: readonly number[], b: readonly number[], out: number[]): void {
  const a00 = a[0]!, a01 = a[4]!, a02 = a[8]!, a03 = a[12]!;
  const a10 = a[1]!, a11 = a[5]!, a12 = a[9]!, a13 = a[13]!;
  const a30 = a[3]!, a31 = a[7]!, a32 = a[11]!, a33 = a[15]!;
  if (b[3] === 0 && b[7] === 0 && b[11] === 0 && b[15] === 1) {
    let b0 = b[0]!, b1 = b[1]!, b2 = b[2]!;
    out[0] = a00 * b0 + a01 * b1 + a02 * b2;
    out[1] = a10 * b0 + a11 * b1 + a12 * b2;
    out[3] = a30 * b0 + a31 * b1 + a32 * b2;
    b0 = b[4]!; b1 = b[5]!; b2 = b[6]!;
    out[4] = a00 * b0 + a01 * b1 + a02 * b2;
    out[5] = a10 * b0 + a11 * b1 + a12 * b2;
    out[7] = a30 * b0 + a31 * b1 + a32 * b2;
    b0 = b[8]!; b1 = b[9]!; b2 = b[10]!;
    out[8] = a00 * b0 + a01 * b1 + a02 * b2;
    out[9] = a10 * b0 + a11 * b1 + a12 * b2;
    out[11] = a30 * b0 + a31 * b1 + a32 * b2;
    b0 = b[12]!; b1 = b[13]!; b2 = b[14]!;
    out[12] = a00 * b0 + a01 * b1 + a02 * b2 + a03;
    out[13] = a10 * b0 + a11 * b1 + a12 * b2 + a13;
    out[15] = a30 * b0 + a31 * b1 + a32 * b2 + a33;
    return;
  }
  for (let c = 0; c < 16; c += 4) {
    const b0 = b[c]!, b1 = b[c + 1]!, b2 = b[c + 2]!, b3 = b[c + 3]!;
    out[c] = a00 * b0 + a01 * b1 + a02 * b2 + a03 * b3;
    out[c + 1] = a10 * b0 + a11 * b1 + a12 * b2 + a13 * b3;
    out[c + 3] = a30 * b0 + a31 * b1 + a32 * b2 + a33 * b3;
  }
}

/** Put `t` where its object is on the screen. */
function look(t: Turn, reversed: boolean): void {
  const o = t.object as THREE.Mesh & { isSprite?: boolean; isInstancedMesh?: boolean };
  const world = o.matrixWorld;
  const we = world.elements;
  const { geometry } = o;
  let ax: number, ay: number, az: number;
  if (o.isSprite === true) {
    ax = we[12]!; ay = we[13]!; az = we[14]!;
  } else {
    if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
    const c = geometry.boundingSphere!.center;
    ax = we[0]! * c.x + we[4]! * c.y + we[8]! * c.z + we[12]!;
    ay = we[1]! * c.x + we[5]! * c.y + we[9]! * c.z + we[13]!;
    az = we[2]! * c.x + we[6]! * c.y + we[10]! * c.z + we[14]!;
  }
  const s = _seen.elements;
  const z = s[2]! * ax + s[6]! * ay + s[10]! * az + s[14]!;
  t.z = reversed ? -z : z;
  const within = o.userData[DRAWN_WITHIN_KEY] as THREE.Box3 | undefined;
  if (within !== undefined) return coverBox(t, within, _seen, 0, 0, 0);
  if (o.isMesh !== true || o.isInstancedMesh === true || !o.frustumCulled || (geometry as THREE.InstancedBufferGeometry).isInstancedBufferGeometry === true || ((geometry as Indirect).indirect ?? null) !== null) return everywhere(t);
  const reach = vertexReachOf(o);
  if (reach === null || t.pane === null && readsBehind(o)) return everywhere(t);
  if (geometry.boundingBox === null) geometry.computeBoundingBox();
  mulClip3(s, we, _clip.elements);
  if (reach === 0) return coverBox(t, geometry.boundingBox!, _clip, 0, 0, 0);
  const gx = reach / Math.sqrt(we[0]! * we[0]! + we[1]! * we[1]! + we[2]! * we[2]!);
  const gy = reach / Math.sqrt(we[4]! * we[4]! + we[5]! * we[5]! + we[6]! * we[6]!);
  const gz = reach / Math.sqrt(we[8]! * we[8]! + we[9]! * we[9]! + we[10]! * we[10]!);
  coverBox(t, geometry.boundingBox!, _clip, gx, gy, gz);
}

/** Whether what `o` shows is taken from round where it is drawn too (what it bends lies elsewhere on the screen). */
function readsBehind(o: THREE.Mesh): boolean {
  const m = o.material;
  return Array.isArray(m) || !m.transparent || (m as { transmission?: number }).transmission! > 0 || ((m as { backdropNode?: unknown }).backdropNode ?? null) !== null;
}

/** How many panes stand in the sheets, and the runs the last picture drew and the panes in them (diagnostics, tests). */
export interface TransparentRunCounts {
  readonly panes: number;
  readonly runs: number;
  readonly drawn: number;
}

export class TransparentRuns implements BatchFollower {
  private readonly panes = new WeakMap<THREE.Object3D, Pane>();
  private readonly sheets = new Map<string, Sheet>();
  private readonly sheetList: Sheet[] = [];
  /** Which panes have to be draws of their own now, and which a decal marks (null: nothing asks for any). */
  private own: OwnDraws | null = null;
  /** Who is asked in this picture (null: nobody), where that stands, where it stood in the last one, and where it may answer otherwise since (null: anywhere). */
  private asking: { own: OwnDraws | null; stamp: number | null; before: number | null; near: readonly WorldBox[] | null } = { own: null, stamp: null, before: null, near: null };
  private picture = 0;
  /** What is left to copy for this picture. */
  private left = 0;
  private count = { runs: 0, drawn: 0 };
  /** The turns and places of the last picture, filled again. */
  private readonly turns: Turn[] = [];
  private readonly places: Together[] = [];
  private readonly order: Turn[] = [];

  /** @param effects what draws the pictures of effects together (null: each system draws itself). */
  constructor(readonly effects: EffectRuns | null = null) {}

  /** From now on `own` tells which panes have to draw themselves, and which are drawn with the decals. */
  heed(own: OwnDraws): void {
    this.own = own;
  }

  regrouped(mesh: THREE.Mesh): void {
    let p = (mesh as PaneCarrier)._tlPane;
    if (p === undefined || p.of !== this) p = this.panes.get(mesh);
    if (p !== undefined) p.material = null;
  }

  dropped(mesh: THREE.Mesh): void {
    let p = (mesh as PaneCarrier)._tlPane;
    if (p === undefined || p.of !== this) p = this.panes.get(mesh);
    if (p === undefined) return;
    this.panes.delete(mesh);
    if ((mesh as PaneCarrier)._tlPane === p) (mesh as PaneCarrier)._tlPane = undefined;
    p.sheet?.leave(p);
  }

  /**
   * Put runs into `seen`, a picture's see-through draws as `camera` sees them (its matrices and theirs are up to
   * date), for the panes drawn by them. `whole`: what is drawn besides, with all below it. `call`: the render call
   * (`renderCallOf`; -1: not known).
   */
  arrange(seen: THREE.Object3D[], whole: readonly THREE.Object3D[], camera: THREE.Camera, call = -1): void {
    this.count.runs = this.count.drawn = 0;
    if (seen.length < 2 || (camera as THREE.ArrayCamera).isArrayCamera === true) return;
    this.picture += 1;
    this.left = COPIED_A_PICTURE;
    this.lookAtOwn();
    const reversed = (camera as { reversedDepth?: boolean }).reversedDepth === true;
    _seen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const { order } = this;
    order.length = 0;
    const { effects } = this;
    effects?.begin();
    let rest = 0;
    let panes = 0;
    for (let i = 0; i < seen.length; i += 1) {
      const o = seen[i]!;
      // What has an order of its own comes before all others or after them.
      if (o.renderOrder !== 0) {
        seen[rest] = o;
        rest += 1;
        continue;
      }
      const t = this.turn(o, false);
      t.pane = this.paneOf(o, camera);
      t.kin = t.pane?.sheet ?? effects?.kindOf(o) ?? null;
      if (t.kin !== null) panes += 1;
      look(t, reversed);
    }
    if (panes < 2) {
      for (let i = 0; i < order.length; i += 1) seen[rest + i] = order[i]!.object;
      return;
    }
    for (let i = 0; i < whole.length; i += 1) this.besides(whole[i]!, camera, reversed);
    order.sort(farFirst);
    const places = this.together();
    const { sheetList } = this;
    for (let i = 0; i < sheetList.length; i += 1) sheetList[i]!.begin(call);
    seen.length = rest;
    _ahead.setFromMatrixColumn(camera.matrixWorld, 2).normalize().negate();
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera === true) _from.set(-_ahead.x, -_ahead.y, -_ahead.z, 0);
    else _from.set(0, 0, 0, 1).applyMatrix4(camera.matrixWorld);
    let ties = 0;
    for (let i = places - 1; i >= 0; i -= 1) {
      const place = this.places[i]!;
      const { kin, turns } = place;
      ties = i + 1 < places && this.places[i + 1]!.turns[0]!.z === turns[0]!.z ? ties + 1 : 0;
      if (kin === null || (turns.length < 2 && !kin.alone)) {
        if (!turns[0]!.other) seen.push(turns[0]!.object);
        continue;
      }
      seen.push(kin.draw(place, _ahead, ties));
      this.count.runs += 1;
      this.count.drawn += turns.length;
    }
    effects?.end();
  }

  counts(): TransparentRunCounts {
    let panes = 0;
    for (const s of this.sheets.values()) for (const p of s.panes) if (p.copied) panes += 1;
    return { panes, ...this.count };
  }

  dispose(): void {
    for (const s of [...this.sheets.values()]) for (const p of [...s.panes]) this.dropped(p.mesh);
    this.turns.length = this.places.length = this.order.length = 0;
    this.effects?.dispose();
  }

  /** The see-through draws below what is handed on whole take their turns too. */
  private besides(w: THREE.Object3D, camera: THREE.Camera, reversed: boolean): void {
    if (w.children.length === 0 && (w as THREE.Mesh).material === undefined) return;
    this.besidesWalk(w, camera.layers.mask, reversed);
  }

  private besidesWalk(o: THREE.Object3D, mask: number, reversed: boolean): void {
    if (!o.visible) return;
    const { material } = o as THREE.Mesh;
    if (material !== undefined && (o.layers.mask & mask) !== 0 && (Array.isArray(material) ? material.some(drawnAsTransparent) : drawnAsTransparent(material))) {
      const t = this.turn(o, true);
      look(t, reversed);
      // (Its group may have an order of its own: it may be drawn anywhere among them.)
      everywhere(t);
    }
    const ch = o.children;
    for (let i = 0; i < ch.length; i += 1) this.besidesWalk(ch[i]!, mask, reversed);
  }

  private turn(object: THREE.Object3D, other: boolean): Turn {
    const { order, turns } = this;
    const t = (turns[order.length] ??= { object, pane: null, kin: null, other, z: 0, x0: 0, y0: 0, x1: 0, y1: 0 });
    t.object = object;
    t.pane = null;
    t.kin = null;
    t.other = other;
    order.push(t);
    return t;
  }

  /** Each turn's place, in order: the last of its kind it need not wait for, or a new one after all. Returns how many places there are. */
  private together(): number {
    const { order, places } = this;
    let n = 0;
    for (let i = 0; i < order.length; i += 1) {
      const t = order[i]!;
      const { kin } = t;
      let into: Together | null = null;
      if (kin !== null) {
        for (let k = n - 1; k >= 0; k -= 1) {
          const at = places[k]!;
          const same = at.kin === kin;
          if (same && !kin.twoSided) into = at;
          else if (coversAny(at, t)) break;
          else if (same) into = at;
          if (into !== null) break;
        }
      }
      if (into === null) {
        into = places[n] ??= { kin, marked: false, turns: [], x0: 0, y0: 0, x1: 0, y1: 0 };
        n += 1;
        into.kin = kin;
        into.marked = false;
        into.turns.length = 0;
        into.x0 = into.y0 = Infinity;
        into.x1 = into.y1 = -Infinity;
      }
      into.turns.push(t);
      if (t.pane?.marked === true) into.marked = true;
      if (t.x0 < into.x0) into.x0 = t.x0;
      if (t.y0 < into.y0) into.y0 = t.y0;
      if (t.x1 > into.x1) into.x1 = t.x1;
      if (t.y1 > into.y1) into.y1 = t.y1;
    }
    return n;
  }

  /** `o` as a pane whose copy may be drawn in its place in this picture (null: it draws itself). */
  private paneOf(o: THREE.Object3D, camera: THREE.Camera): Pane | null {
    let p = (o as PaneCarrier)._tlPane;
    if (p === undefined || p.of !== this) {
      p = this.panes.get(o);
      if (p === undefined) {
        const mesh = o as THREE.Mesh;
        p = { of: this, mesh, material: null, version: 0, geometry: mesh.geometry, sheet: null, copied: false, marked: false, since: this.picture, matrix: new Float64Array(16), flipped: false, seated: false, stamp: 0, vStart: 0, vCount: 0, iStart: 0, iCount: 0, why: null, asked: null, sphere: new Float64Array(4), sides: null };
        this.panes.set(o, p);
        if ((o as PaneCarrier)._tlPane === undefined) (o as PaneCarrier)._tlPane = p;
      }
    }
    const { mesh } = p;
    if (p.material !== mesh.material || p.version !== p.material.version || p.geometry !== mesh.geometry) this.lookAt(p);
    const { sheet } = p;
    if (sheet === null || mesh.layers.mask !== 1) return null;
    if (!sameMatrix(p.matrix, mesh.matrixWorld.elements)) {
      p.matrix.set(mesh.matrixWorld.elements);
      p.since = this.picture;
      p.copied = false;
      p.asked = null;
      return null;
    }
    if (!p.copied) {
      if (this.picture - p.since < REST_PICTURES || this.left <= 0) return null;
      sheet.copy(p);
      this.left -= p.vCount;
    }
    const why = this.reasonFor(p, camera);
    p.marked = why === 'marks';
    return why === 'whole' ? null : p;
  }

  private lookAtOwn(): void {
    const own = this.own?.any() === true ? this.own : null;
    const a = this.asking;
    const before = a.stamp;
    const stamp = own?.stamp() ?? null;
    a.own = own;
    a.stamp = stamp;
    a.before = before;
    a.near = own !== null && stamp !== null && before !== null && stamp !== before ? own.changedSince(before) : null;
  }

  /** What {@link OwnDraws} says of `p` where it was copied: as in the picture before, unless something changed near it. (Decals move in most pictures, and most panes lie nowhere near them.) */
  private reasonFor(p: Pane, camera: THREE.Camera): OwnReason {
    const { own, stamp, before, near } = this.asking;
    if (own === null) return null;
    const { sphere } = p;
    if (stamp === null || p.asked === null || (p.asked !== stamp && (p.asked !== before || near === null || meetsAny(sphere[0]!, sphere[1]!, sphere[2]!, sphere[3]!, near)))) p.why = own.of(p.mesh, camera);
    p.asked = stamp;
    return p.why;
  }

  /** What kind of pane it is now, if any. */
  private lookAt(p: Pane): void {
    const { mesh } = p;
    const material = mesh.material as THREE.Material;
    const parts = partsOf(mesh);
    const key = parts === null ? null : kindKey(mesh, parts);
    if (p.sheet !== null && (p.sheet.key !== key || p.geometry !== mesh.geometry)) p.sheet.leave(p);
    p.material = material;
    p.version = material.version;
    p.geometry = mesh.geometry;
    p.asked = null;
    if (key === null || p.sheet !== null) return;
    let s = this.sheets.get(key);
    if (s === undefined) {
      s = new Sheet(key, parts!, (gone) => this.forget(gone));
      this.sheets.set(key, s);
      this.sheetList.push(s);
    }
    s.panes.add(p);
    p.sheet = s;
  }

  private forget(s: Sheet): void {
    if (this.sheets.get(s.key) === s) this.sheets.delete(s.key);
    const idx = this.sheetList.indexOf(s);
    if (idx >= 0) {
      const last = this.sheetList.pop()!;
      if (idx < this.sheetList.length) this.sheetList[idx] = last;
    }
    for (const p of s.panes) {
      p.sheet = null;
      p.material = null;
      p.seated = p.copied = false;
    }
    s.panes.clear();
  }
}

const drawnIn = new WeakMap<THREE.Object3D, TransparentRuns>();

/** The runs `scene`'s pictures draw their see-through things in (null: each draws itself). */
export function transparentRunsOf(scene: THREE.Object3D): TransparentRuns | null {
  return drawnIn.get(scene) ?? null;
}

/** Have `scene`'s pictures draw their see-through things in runs (null: the page says not to). */
export function drawTransparentInRuns(scene: THREE.Object3D): TransparentRuns | null {
  if (!pageFlagOn(pageSearch(), TRANSPARENT_RUNS_URL_PARAM)) return null;
  const runs = new TransparentRuns(pageFlagOn(pageSearch(), EFFECT_RUNS_URL_PARAM) ? new EffectRuns() : null);
  drawnIn.set(scene, runs);
  return runs;
}
