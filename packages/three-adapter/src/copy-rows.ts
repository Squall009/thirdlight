/**
 * Stored copies as rows of the culled-instance table (`occlusion-instances.ts`): what the table keeps of each
 * set of copies the GPU draws (`copies-gpu.ts` on WebGPU), and the frame's selection data the copies' compute
 * pass reads (`copy-rows-select.ts`; the rule: `copy-rows-rule.ts`).
 *
 * - **A set** keeps its copies once in the table's pools (a place per copy, its floats written only when a
 *   copy changes) and its per-copy state (level, fade) beside them, a place per copy and LOD group.
 * - **A list** (an output) is what one or more draws draw: a level of a LOD group, the meshes outside every
 *   group, or the near-shadow draws. Each has a range of its own in the pools for its order (the copies the
 *   pass appended: those in view from the front, the rest from the back), its visibility and its two passes'
 *   lists, as any culled draw has.
 * - **A row** is one draw (a mesh of a list): the list's first mesh compacts the list on the pyramid's path
 *   and writes the arguments of the meshes that share it; near-shadow rows are drawn by shadow cameras only.
 *
 * Sets are listed every frame some pass draws them, whatever the occlusion path: on WebGPU every stored copy of
 * a listed set is picked in compute, and the pyramid's tests only come on top. A set in the scene that no pass
 * needs (none of its blocks seen, none casting) keeps its places unlisted.
 *
 * - **A share** (`CopyRowsShare`): sets of one model with nothing of their own draw through one row per mesh and
 *   level. Each keeps its own places, state and selection; their selections append to the share's lists, a set's
 *   copies at its own range of slots there (`ShareSlots`). The share's draws read one frame: each set's copies are
 *   written again, composed with its world, into the share's places (`writeComposedCopies`), with their spheres and
 *   state (the selection writes those). A share's lists hold its sets' counts summed, grown, never refitted a set.
 */
import * as THREE from 'three';
import { grownCapacity } from '@thirdlight/shared';
import * as TSLTyped from 'three/tsl';
import { ReadbackBuffer, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';

import type { CulledCopies, CulledDepth } from './attribute-instancing';
import { COPY_LEVEL_FADE_S, COPY_ROW_FLOATS, COPY_STATE_LEVELS, copyFadeStep, type CopyDrawEnd } from './copy-rows-rule';
import { copySelectKernels, NO_OUTPUT, SELECT_COVER, SELECT_DISPATCH_ROW, SELECT_THINS, SELECT_CULLS, SELECT_WORKGROUP, SELECTION_F32, SELECTION_U32, type SelectTableLayout } from './copy-rows-select';
import type { CoverThinning } from './cover-placement';
import { releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import type { LodTuning } from './lod-switch';
import { ShareSlots, writeComposedCopies } from './copy-rows-share';
import { maxScaleOf, type CullView } from './view-cull';

const TSL: N = TSLTyped;

/** Frames between read-backs of the lists' counts (diagnostics and the frame probe's count). */
const READBACK_FRAMES = 30;
/** Seconds a frame's fade may run at most (a page that drew nothing for a while finishes its fades, no more). */
const MAX_FADE_DT_S = 0.25;
/** Places a share's lists start with (grown by doubling as sets join). */
const SHARE_LEAST = 64;
/** Milliseconds past the last change (and a fade's time) before a still view's pick is no longer run. */
const STILL_MARGIN_MS = 250;
/** A sphere radius no frustum or pyramid test leaves out (vertices with no known bound). */
const UNBOUNDED_REACH_M = 1e9;

/** One draw of a set as the table reads it. */
export interface CopyRowsMesh {
  readonly mesh: THREE.Mesh;
  /** Its LOD group and level (group -1: drawn at every level but the cull). */
  readonly group: number;
  readonly level: number;
  /** A shadow-only draw of the copies near the eye (most detailed level). */
  readonly near: boolean;
  /** A cached static shadow map draws every copy through it. */
  readonly staticAll: boolean;
}

/** A set of stored copies the table draws (copies-gpu.ts's, on WebGPU). */
export interface CopyRowsSource {
  /** What the set is, for a refusal's message (a cover's `<source>:<rule>`; absent: "a copy set"). */
  readonly name?: string;
  readonly count: number;
  readonly groups: readonly { readonly distances: readonly number[]; readonly culls: boolean }[];
  readonly meshes: readonly CopyRowsMesh[];
  /** Changes whenever a copy does (its floats are written again). */
  readonly copiesVersion: number;
  /**
   * The copies' {@link COPY_ROW_FLOATS} floats into `target` from copy `at`: every copy, or (with `since`, the
   * version last written) only those changed since, returned as [start, end) pairs of copies; null: every copy
   * was written.
   */
  writeCopies(target: Float32Array, at: number, since?: number): readonly number[] | null;
  /** Ground cover: what the set's places are (a set of point sets) and how it thins across the ground; absent: stored copies. */
  readonly cover?: CoverThinning | null;
  /**
   * The model's shared rows it draws through (absent or null: rows of its own), read when the table takes it. Its
   * groups and level outputs are the share's; its world must stay rigid with one scale while it shares (the copies
   * are written composed with it; a set whose world is not leaves the share and is taken again without it).
   */
  readonly share?: CopyRowsShare | null;
  /** The set's world matrix (the copies' places are in its frame). */
  readonly world: THREE.Matrix4;
  /** The model's sphere at scale 1 (`modelSphereOf`): its radius, and its centre in model space. */
  readonly modelReach: number;
  readonly modelCentre: readonly [number, number, number];
  /** The falloff by distance (level units at scale 1), null: none. */
  readonly density: { readonly from: number; readonly to: number; readonly min: number } | null;
  /** The near-shadow draws' reach (m; null: none). */
  readonly nearReach: number | null;
  /** Where its copies end by its model's size (absent or null: no end; the copies' own cull level stands). */
  readonly end?: CopyDrawEnd | null;
  /**
   * Where each block of copies draws one level (the set's copies do not pick their own): its blocks' levels per
   * group, block-major (`[block × groups + group]`, -1: none picked yet), picked on the page with the hysteresis;
   * each copy's block index rides in its floats. Null: each copy picks its own level.
   */
  blockLevels(): Int16Array | null;
  readonly tuning: LodTuning;
  /** How far the draws' vertices move past their copies' spheres now (m; null: no known bound). */
  vertexReach(): number | null;
  /** Some draw of it is in the scene and shown. */
  shown(): boolean;
  /**
   * Some draw of it is needed by a pass this frame (absent: whenever shown). A set shown but not drawn keeps its places
   * and is not listed: no selection, no parameters, no rows until a pass needs it again.
   */
  drawn?(): boolean;
  /** The table let go of it (disposed): its draws draw as they would without one. */
  released(): void;
}

/** The draws several sets of one model share (one row per mesh and level), in one frame. */
export interface CopyRowsShare {
  readonly name?: string;
  readonly groups: CopyRowsSource['groups'];
  readonly meshes: readonly CopyRowsMesh[];
  /** The share's draws' world matrix: its sets' copies are written composed into this frame. */
  readonly world: THREE.Matrix4;
}

/** One list of a set or a share: the draws of one level of one group, the ungrouped draws, or the near-shadow draws. */
interface Output {
  readonly key: string;
  /** A ground cover set's (counted apart from stored copies). */
  readonly cover: boolean;
  /** Its places (a share's: its capacity, grown as sets join). */
  cap: number;
  base: number;
  /** This frame's index (its counts' place), -1 when not listed. */
  index: number;
  readonly rows: CopyRow[];
  /** Copies in view and copies listed, from the last read-back. */
  front: number;
  back: number;
}

/** Per group (at least one): its level outputs, the ungrouped output (group 0) and its near output. */
type Selections = { readonly group: number; readonly levels: (Output | null)[]; readonly ungrouped: Output | null; readonly near: Output | null }[];

/** A set's entry. */
interface CopySet {
  readonly src: CopyRowsSource;
  /** Its copies' first place, and its places (copies × groups, for the state). */
  copies: number;
  readonly places: number;
  copied: number;
  /** Its own outputs (none when it draws through a share). */
  readonly outputs: Output[];
  readonly selections: Selections;
  listed: boolean;
  /** Its places did not fit within the pools' limit (retried each frame it is shown). */
  refused: boolean;
  /** The share it draws through (null: its own rows), its first slot in the share's lists, and what of its copies was last written there (version; NaN: nothing, or written again). */
  share: ShareEntry | null;
  shareAt: number;
  composed: number;
  readonly composedWorld: Float64Array;
}

/** A share's entry: its lists and rows, its places (copies × groups, as a set's), its sets. */
interface ShareEntry {
  readonly share: CopyRowsShare;
  readonly outputs: Output[];
  readonly selections: Selections;
  readonly slots: ShareSlots;
  readonly members: Set<CopySet>;
  /** Copies its lists and places hold (its members' summed at least). */
  capacity: number;
  /** Its places' first (-1: none now). */
  places: number;
  /** The frame its lists were last listed in. */
  listedIn: number;
}

/** One row of the table that draws a set's list (a mesh). */
export interface CopyRow extends CulledCopies {
  readonly copy: true;
  readonly whole?: undefined;
  readonly mesh: THREE.Mesh;
  readonly output: Output;
  /** The list's first row compacts it and writes the arguments of the others (its sharers). */
  owner: boolean;
  sharers: number;
  /** Drawn by shadow cameras only (a near-shadow draw). */
  readonly otherOnly: boolean;
  readonly staticAll: boolean;
  /** The set's copies' first place (its spheres, its floats). */
  copies: number;
  /** Its state's first place (the group's). */
  stateAt: number;
  /** The level it draws (-1: no fade: ungrouped or near). */
  readonly level: number;
  row: number;
  firstPass: boolean;
  fresh: boolean;
  list: number;
  depth: CulledDepth | null;
  /** Triangles one copy draws (diagnostics). */
  readonly triangles: number;
}

/** One read-back of the lists' counts, summed ({@link CopyRowsDiagnostics} says what each is). */
export interface CopyCountsRead {
  readonly inView: number;
  readonly listed: number;
  readonly triangles: number;
  readonly levels: ReadonlyArray<{ readonly inView: number; readonly triangles: number }>;
  readonly coverInView: number;
  readonly coverTriangles: number;
}

/**
 * The lists' counts as the diagnostics sum them: each list's copies in view (`front`) and those only shadow cameras
 * hold (`back`), times its rows' triangles. Ground cover apart; a near-shadow list is counted as listed, never in view.
 */
export function tallyCopyCounts(outputs: ReadonlyArray<{ readonly key: string; readonly cover: boolean; readonly front: number; readonly back: number; readonly rows: ReadonlyArray<{ readonly level: number; readonly triangles: number }> }>): CopyCountsRead {
  let inView = 0;
  let listed = 0;
  let triangles = 0;
  let coverInView = 0;
  let coverTriangles = 0;
  const levels: Array<{ inView: number; triangles: number }> = [];
  for (const o of outputs) {
    let tris = 0;
    for (const r of o.rows) tris += o.front * r.triangles;
    if (o.cover) {
      coverInView += o.front;
      coverTriangles += tris;
      continue;
    }
    if (!o.key.startsWith('near')) {
      inView += o.front;
      triangles += tris;
      const level = Math.max(0, o.rows[0]?.level ?? 0);
      while (levels.length <= level) levels.push({ inView: 0, triangles: 0 });
      levels[level]!.inView += o.front;
      levels[level]!.triangles += tris;
    }
    listed += o.front + o.back;
  }
  return { inView, listed, triangles, levels, coverInView, coverTriangles };
}

/** The pools and the allocator the table lends its copy sets. */
export interface CopyRowsHost {
  /** A range of `n` places (-1: the pools cannot grow to it within the device's binding limit). */
  alloc(n: number): number;
  /** A set's places were refused (`places` in all): it is not drawn while they do not fit. */
  refused?(src: CopyRowsSource, places: number): void;
  /** A set's level group has more levels (`levels`) than a copy's state holds: only its first ones are drawn. */
  tooManyLevels?(src: CopyRowsSource, levels: number): void;
  release(base: number, n: number): void;
  readonly matrices: StorageBufferAttribute;
  readonly spheres: StorageBufferAttribute;
  readonly visible: StorageBufferAttribute;
  readonly slots: StorageBufferAttribute;
  readonly lists: StorageBufferAttribute;
  /** A range of the matrices written (uploaded with the frame's pools). */
  dirtyMatrices(start: number, end: number): void;
  /** A range of the GPU-only state zeroed (a place newly given). */
  zeroVisible(start: number, end: number): void;
}

/** What a kind of set reports: sets, their places, the last frame's rows and lists, and (from the last read-back) the copies the view's lists held and their triangles. */
export interface CopyRowsKindDiagnostics {
  readonly sets: number;
  readonly copies: number;
  readonly rows: number;
  readonly lists: number;
  readonly inView: number;
  readonly triangles: number;
}

/** What the copy sets report (diagnostics and the profiler's counters); the stored copies' sets, ground cover's in `cover`. */
export interface CopyRowsDiagnostics {
  readonly sets: number;
  readonly copies: number;
  /** Rows and lists in the last frame's table. */
  readonly rows: number;
  readonly lists: number;
  /** Stored copies' sets drawn through their model's shared rows, and the shares (models) they draw through. */
  readonly shared: number;
  readonly models: number;
  /** From the last read-back: copies the view's lists held (in view) and all lists held (shadow cameras too). */
  readonly inView: number;
  readonly listed: number;
  /** Triangles the view's lists hold (before the pyramid's tests). */
  readonly triangles: number;
  /** The view's stored copies and their triangles by the level they draw (index: the level; ungrouped and models without levels: 0). */
  readonly levels: ReadonlyArray<{ readonly inView: number; readonly triangles: number }>;
  /** Ground cover's point sets as rows (their places are points, held or free). */
  readonly cover: CopyRowsKindDiagnostics;
  /** GPU memory of the selection data and the counters (the copies' places are the pools'). */
  readonly bytes: number;
  /** Selections run (frames) since made, and frames that kept the last one (nothing changed). */
  readonly runs: number;
  readonly skipped: number;
}


/** The selection passes' uniform nodes (see `SelectView`). */
function selectUniforms(): { eye: N; planes: N; fadeStep: N; now: N; rowCount: N; chunkCount: N; headersAt: N; outsAt: N; outputCount: N } {
  return {
    eye: TSL.uniform(new THREE.Vector3()),
    planes: TSL.uniformArray(Array.from({ length: 6 }, () => new THREE.Vector4())),
    fadeStep: TSL.uniform(0, 'uint'),
    now: TSL.uniform(0),
    rowCount: TSL.uniform(0, 'uint'),
    chunkCount: TSL.uniform(0, 'uint'),
    headersAt: TSL.uniform(0, 'uint'),
    outsAt: TSL.uniform(0, 'uint'),
    outputCount: TSL.uniform(0, 'uint'),
  };
}

/** The copy sets of one table. */
export class CopyRowsTable {
  private readonly sets = new Map<CopyRowsSource, CopySet>();
  private readonly shares = new Map<CopyRowsShare, ShareEntry>();
  /** Frames listed (a share's lists are listed once a frame, with the first of its sets listed). */
  private listings = 0;
  private readonly frameSets: CopySet[] = [];
  private readonly frameOutputs: Output[] = [];
  private data: StorageBufferAttribute;
  private floats: StorageBufferAttribute;
  private tally: StorageBufferAttribute;
  private counts: StorageBufferAttribute;
  /** Their generation: a kernel is built again when a buffer is made anew. */
  private generation = 0;
  private kernels: { select: N; outputs: N; rows: N } | null = null;
  private kernelKey = '';
  /** The passes' uniforms (made with each build of the passes, set every run). */
  private uniforms = selectUniforms();
  /** Where the selection data's headers and lists start this frame. */
  private readonly layoutAt = { headers: 0, outs: 0 };
  /** The selection data's length as last uploaded (-1: none yet). */
  private dataSize = -1;
  /** Something a pick reads changed this frame (the data, the parameters, the copies), and when it last did. */
  private changed = true;
  private lastChange = 0;
  private lastSig = '';
  private rowsSig = 0;
  /** Frames whose pick was not run (nothing changed since the last one). */
  private skipped = 0;
  private lastRun = Number.NaN;
  /** This frame's selection ran (the rows' lists and arguments are this frame's). */
  ran = false;
  private runs = 0;
  private frames = 0;
  private reading = false;
  /** A pick ran since the counts were last read. */
  private unread = false;
  private readback: ReadbackBuffer | null = null;
  private read: CopyCountsRead = tallyCopyCounts([]);

  constructor(
    private readonly renderer: WebGPURenderer,
    private readonly host: CopyRowsHost,
    private readonly layout: SelectTableLayout,
    /** Asked for another frame (a host drawing on demand): a set taken, or a pick whose fades are still running. */
    private readonly onChange?: () => void,
  ) {
    this.data = this.make('uint', 64, 'data');
    this.floats = this.make('float', 64, 'floats');
    this.tally = this.make('uint', 16, 'tally');
    this.counts = this.make('uint', 16, 'counts');
  }

  /** A set's draws become table rows, its own or its share's (false: it cannot: nothing to draw). */
  adopt(src: CopyRowsSource): boolean {
    if (this.sets.has(src)) return true;
    if (src.count <= 0 || src.meshes.length === 0) return false;
    const groups = Math.max(1, src.groups.length);
    // A copy's state keeps its level in a few bits: a longer chain (an authored `_LOD<n>` one) draws its first levels,
    // its last kept level standing in for the rest, and the author is told.
    const longest = Math.max(0, ...src.groups.map((gr) => gr.distances.length));
    if (longest > COPY_STATE_LEVELS) this.host.tooManyLevels?.(src, longest);
    const share = src.share ?? null;
    const entry = share === null ? null : this.shareOf(share);
    const own = entry === null ? this.makeOutputs(src.groups, src.meshes, src.count, src.cover !== undefined) : null;
    const set: CopySet = { src, copies: -1, places: src.count * groups, copied: Number.NaN, outputs: own?.outputs ?? [], selections: entry?.selections ?? own!.selections, listed: false, refused: false, share: entry, shareAt: -1, composed: Number.NaN, composedWorld: new Float64Array(16) };
    if (entry !== null) this.join(entry, set);
    this.sets.set(src, set);
    // Its rows are listed from the next frame on: a host drawing on demand draws one more.
    this.onChange?.();
    return true;
  }

  /** The lists and rows of a set's (or a share's) draws, `cap` places each. */
  private makeOutputs(srcGroups: CopyRowsSource['groups'], meshes: readonly CopyRowsMesh[], cap: number, cover: boolean): { outputs: Output[]; selections: Selections } {
    const outputs: Output[] = [];
    const selections: Selections = [];
    const groups = Math.max(1, srcGroups.length);
    const outputOf = (key: string): Output => {
      let o = outputs.find((x) => x.key === key);
      if (o === undefined) outputs.push((o = { key, cover, cap, base: -1, index: -1, rows: [], front: 0, back: 0 }));
      return o;
    };
    for (let g = 0; g < groups; g += 1) selections.push({ group: g, levels: Array.from({ length: Math.min(COPY_STATE_LEVELS, srcGroups[g]?.distances.length ?? 1) }, () => null), ungrouped: null, near: null });
    const self = this;
    for (const m of meshes) {
      // A model without levels draws its meshes as the one level of a group of one.
      const group = srcGroups.length === 0 ? 0 : m.group;
      if (!m.near && group >= 0 && m.level >= COPY_STATE_LEVELS) continue;
      const sel = selections[Math.max(0, group)]!;
      const key = m.near ? `near:${Math.max(0, group)}` : group < 0 ? 'ungrouped' : `${group}:${m.level}`;
      const out = outputOf(key);
      if (m.near) (sel as { near: Output | null }).near = out;
      else if (group < 0) (sel as { ungrouped: Output | null }).ungrouped = out;
      else sel.levels[m.level] = out;
      const g = m.mesh.geometry;
      const index = g.index;
      const tris = (index !== null ? index.count : (g.getAttribute('position')?.count ?? 0)) / 3;
      const row: CopyRow = {
        copy: true,
        mesh: m.mesh,
        output: out,
        owner: false,
        sharers: 0,
        otherOnly: m.near,
        staticAll: m.staticAll,
        copies: -1,
        stateAt: -1,
        level: m.near || group < 0 ? -1 : m.level,
        row: -1,
        firstPass: false,
        fresh: true,
        list: 0,
        depth: null,
        triangles: Math.floor(tris),
        get base() {
          return out.base;
        },
        get cap() {
          return out.cap;
        },
        get matrices() {
          return self.host.matrices;
        },
        get slots() {
          return self.host.slots;
        },
        get lists() {
          return self.host.lists;
        },
      };
      out.rows.push(row);
    }
    for (const o of outputs) o.rows.forEach((r, i) => (r.owner = i === 0));
    return { outputs, selections };
  }

  /** The entry of `share` (made with its lists and rows at its first set). */
  private shareOf(share: CopyRowsShare): ShareEntry {
    let e = this.shares.get(share);
    if (e === undefined) {
      const made = this.makeOutputs(share.groups, share.meshes, 0, false);
      e = { share, outputs: made.outputs, selections: made.selections, slots: new ShareSlots(), members: new Set(), capacity: 0, places: -1, listedIn: -1 };
      this.shares.set(share, e);
    }
    return e;
  }

  /** `set` takes a range of the share's slots (the share grows to them when the frame's rows are next listed). */
  private join(e: ShareEntry, set: CopySet): void {
    set.shareAt = e.slots.take(set.src.count);
    e.members.add(set);
  }

  /**
   * A share whose sets' slots passed its capacity: its lists and places made anew, grown (before the frame's rows are
   * listed, so no draw of the frame reads places given back).
   */
  private growShares(): void {
    for (const e of this.shares.values()) {
      const need = e.slots.end;
      if (need <= e.capacity) continue;
      this.unplaceShare(e);
      e.capacity = grownCapacity(e.capacity, need, SHARE_LEAST);
      for (const o of e.outputs) o.cap = e.capacity;
    }
  }

  /** `set` leaves its share: its slots given back, its copies there cleared; the last one out takes the share's places with it. */
  private leave(set: CopySet): void {
    const e = set.share;
    if (e === null) return;
    this.clearComposed(set);
    e.slots.give(set.shareAt);
    e.members.delete(set);
    set.share = null;
    set.shareAt = -1;
    if (e.members.size > 0) return;
    this.unplaceShare(e);
    this.shares.delete(e.share);
  }

  /** The share's places and lists given back (made again when one of its sets is next placed). */
  private unplaceShare(e: ShareEntry): void {
    if (e.places >= 0) this.host.release(e.places, e.capacity * e.selections.length);
    e.places = -1;
    for (const o of e.outputs) {
      if (o.base >= 0) this.host.release(o.base, o.cap);
      o.base = -1;
      o.index = -1;
      for (const r of o.rows) r.row = -1;
    }
    for (const m of e.members) m.composed = Number.NaN;
  }

  /** A set's copies in its share's places zeroed (drawn as nothing by a draw of every place, a cached static shadow map's). */
  private clearComposed(set: CopySet): void {
    const e = set.share;
    if (e === null || e.places < 0 || Number.isNaN(set.composed)) return;
    const from = (e.places + set.shareAt) * COPY_ROW_FLOATS;
    const to = from + set.src.count * COPY_ROW_FLOATS;
    (this.host.matrices.array as Float32Array).fill(0, from, to);
    this.host.dirtyMatrices(from, to);
    set.composed = Number.NaN;
  }

  /** A set's rows go (its places given back). */
  forget(src: CopyRowsSource): void {
    const set = this.sets.get(src);
    if (set === undefined) return;
    this.sets.delete(src);
    this.unplace(set);
    this.leave(set);
  }

  /** The row that draws `mesh` of `share` (null: none, or no set of it is taken). */
  sharedRowOf(share: CopyRowsShare, mesh: THREE.Mesh): CopyRow | null {
    const e = this.shares.get(share);
    if (e === undefined) return null;
    for (const o of e.outputs) for (const r of o.rows) if (r.mesh === mesh) return r;
    return null;
  }

  /** Copies in view of `share`'s view lists, all its sets' (from the last read-back; diagnostics). */
  inViewOfShare(share: CopyRowsShare): number {
    let n = 0;
    for (const o of this.shares.get(share)?.outputs ?? []) if (!o.key.startsWith('near')) n += o.front;
    return n;
  }

  /** The row that draws `mesh` of `src` (null: none). */
  rowOf(src: CopyRowsSource, mesh: THREE.Mesh): CopyRow | null {
    const set = this.sets.get(src);
    if (set === undefined) return null;
    for (const o of set.outputs) for (const r of o.rows) if (r.mesh === mesh) return r;
    return null;
  }

  /** Copies in view of `src`'s view lists (from the last read-back; diagnostics; a set drawn through a share: 0, its share counts them). */
  inViewOf(src: CopyRowsSource): number {
    const set = this.sets.get(src);
    let n = 0;
    for (const o of set?.outputs ?? []) if (!o.key.startsWith('near')) n += o.front;
    return n;
  }

  get size(): number {
    return this.sets.size;
  }

  /**
   * The frame's rows (appended to `rows`, list by list, the list's first row first): every set shown in the
   * scene is placed (its copies written when they changed) and its lists listed. Returns whether a set's places
   * moved the pools (the table then copies them again).
   */
  list(rows: unknown[], firstPass: (o: THREE.Object3D) => boolean): void {
    this.rowsSig = 0;
    this.frameSets.length = 0;
    this.frameOutputs.length = 0;
    this.listings += 1;
    this.growShares();
    for (const e of this.shares.values()) {
      for (const o of e.outputs) {
        o.index = -1;
        for (const r of o.rows) r.row = -1;
      }
    }
    for (const set of this.sets.values()) {
      set.listed = set.src.shown();
      for (const o of set.outputs) {
        o.index = -1;
        for (const r of o.rows) r.row = -1;
      }
      if (!set.listed) {
        this.unplace(set);
        continue;
      }
      if (set.src.drawn?.() === false) {
        set.listed = false;
        continue;
      }
      if (!this.place(set)) {
        set.listed = false;
        continue;
      }
      this.frameSets.push(set);
      const e = set.share;
      if (e !== null && e.listedIn === this.listings) continue;
      if (e !== null) e.listedIn = this.listings;
      const copies = e !== null ? e.places : set.copies;
      for (const o of e?.outputs ?? set.outputs) {
        o.index = this.frameOutputs.length;
        this.frameOutputs.push(o);
        o.rows.forEach((r, i) => {
          r.copies = copies;
          r.owner = i === 0;
          r.sharers = i === 0 && !r.otherOnly ? o.rows.length - 1 : 0;
          r.firstPass = firstPass(r.mesh);
          r.row = rows.length;
          this.rowsSig = (Math.imul(this.rowsSig, 33) + r.row + 1) >>> 0;
          rows.push(r);
        });
      }
    }
  }

  /**
   * A set's places in the pools (its copies, its lists), its copies written when they changed. False: they do not
   * fit within the pools' limit (what it took is given back; the host is told; it is not drawn this frame).
   */
  private place(set: CopySet): boolean {
    const h = this.host;
    if (set.copies < 0) {
      const at = h.alloc(set.places);
      if (at < 0) return this.refuse(set);
      set.copies = at;
      h.zeroVisible(set.copies, set.copies + set.places);
      set.copied = Number.NaN;
    }
    const e = set.share;
    if (e !== null && e.places < 0) {
      const at = h.alloc(e.capacity * e.selections.length);
      if (at < 0) {
        this.unplace(set);
        return this.refuse(set);
      }
      e.places = at;
      h.zeroVisible(at, at + e.capacity * e.selections.length);
      // Slots no set holds draw as nothing where every place is drawn (a cached static shadow map).
      (h.matrices.array as Float32Array).fill(0, at * COPY_ROW_FLOATS, (at + e.capacity) * COPY_ROW_FLOATS);
      h.dirtyMatrices(at * COPY_ROW_FLOATS, (at + e.capacity) * COPY_ROW_FLOATS);
      for (const m of e.members) m.composed = Number.NaN;
    }
    for (const o of e?.outputs ?? set.outputs) {
      if (o.base >= 0) continue;
      const at = h.alloc(o.cap);
      if (at < 0) {
        this.unplace(set);
        return this.refuse(set);
      }
      o.base = at;
      for (const r of o.rows) r.fresh = true;
    }
    set.refused = false;
    const stateOf = (i: number): number => (e !== null ? e.places + i * e.capacity : set.copies + i * set.src.count);
    for (const [i, sel] of set.selections.entries()) for (const r of [...sel.levels, sel.ungrouped, sel.near]) if (r !== null) for (const row of r.rows) row.stateAt = stateOf(i);
    return true;
  }

  private refuse(set: CopySet): false {
    const e = set.share;
    if (!set.refused) this.host.refused?.(set.src, set.places + (e !== null ? e.capacity * e.selections.length : 0) + (e?.outputs ?? set.outputs).reduce((n, o) => n + o.cap, 0));
    set.refused = true;
    return false;
  }

  /** The sets whose places did not fit within the pools' limit (not drawn), by name. */
  refusedSets(): string[] {
    const out: string[] = [];
    for (const set of this.sets.values()) if (set.refused) out.push(set.src.name ?? 'a copy set');
    return out;
  }

  /** The pools grew (made anew): every set's copies are written again, every list starts fresh. */
  regrown(): void {
    for (const set of this.sets.values()) {
      set.copied = Number.NaN;
      for (const o of set.outputs) for (const r of o.rows) r.fresh = true;
      if (set.copies >= 0) this.host.zeroVisible(set.copies, set.copies + set.places);
    }
    for (const e of this.shares.values()) {
      for (const o of e.outputs) for (const r of o.rows) r.fresh = true;
      if (e.places >= 0) this.host.zeroVisible(e.places, e.places + e.capacity * e.selections.length);
      for (const m of e.members) m.composed = Number.NaN;
    }
  }

  /** Write the listed sets' copies where they changed (after any growth of the pools this frame). */
  writeCopies(): void {
    const m = this.host.matrices.array as Float32Array;
    for (const set of this.frameSets) {
      if (set.copied === set.src.copiesVersion) continue;
      const ranges = set.src.writeCopies(m, set.copies, Number.isNaN(set.copied) ? undefined : set.copied);
      if (ranges === null) this.host.dirtyMatrices(set.copies * COPY_ROW_FLOATS, (set.copies + set.src.count) * COPY_ROW_FLOATS);
      else for (let i = 0; i + 1 < ranges.length; i += 2) this.host.dirtyMatrices((set.copies + ranges[i]!) * COPY_ROW_FLOATS, (set.copies + ranges[i + 1]!) * COPY_ROW_FLOATS);
      set.copied = set.src.copiesVersion;
      this.changed = true;
    }
    for (const set of this.frameSets) this.writeComposed(set);
  }

  /** A shared set's copies composed with its world into its share's places, when they, its world or the places changed. */
  private writeComposed(set: CopySet): void {
    const e = set.share;
    if (e === null || e.places < 0) return;
    const w = set.src.world.elements;
    let same = set.composed === set.src.copiesVersion;
    for (let k = 0; k < 16 && same; k += 1) if (set.composedWorld[k] !== w[k]) same = false;
    if (same) return;
    const m = this.host.matrices.array as Float32Array;
    const to = e.places + set.shareAt;
    // A world no longer rigid with one scale draws nothing here until its set is taken again without the share.
    if (!writeComposedCopies(m, set.copies, set.src.count, set.src.world, e.share.world, m, to, set.shareAt)) m.fill(0, to * COPY_ROW_FLOATS, (to + set.src.count) * COPY_ROW_FLOATS);
    this.host.dirtyMatrices(to * COPY_ROW_FLOATS, (to + set.src.count) * COPY_ROW_FLOATS);
    set.composed = set.src.copiesVersion;
    set.composedWorld.set(w);
    this.changed = true;
  }

  private unplace(set: CopySet): void {
    if (set.copies >= 0) this.host.release(set.copies, set.places);
    set.copies = -1;
    // Its copies in its share's places go with its own (it is not drawn until placed again).
    this.clearComposed(set);
    for (const o of set.outputs) {
      if (o.base >= 0) this.host.release(o.base, o.cap);
      o.base = -1;
      o.index = -1;
      for (const r of o.rows) r.row = -1;
    }
  }

  /**
   * After the table is written: the selection data for this frame's sets (written when what is listed changed),
   * their parameters, and the three dispatches. `view` is the frame's view (its eye and frustum).
   */
  run(view: CullView, rowCount: number, buffers: { table: StorageBufferAttribute; args: StorageBufferAttribute }, tableGeneration: number, tableUploaded = false): void {
    this.ran = false;
    if (this.frameSets.length === 0 || view.camera === null) {
      this.changed = true;
      return;
    }
    const now = performance.now();
    const chunks = this.writeData();
    this.writeFloats(view);
    const sig = `${view.stamp}|${rowCount}|${this.rowsSig}|${tableGeneration}|${this.generation}`;
    if (sig !== this.lastSig || tableUploaded) this.changed = true;
    this.lastSig = sig;
    if (this.changed) this.lastChange = now;
    this.changed = false;
    // Nothing a pick reads changed (a still view, the same copies, rows and parameters) and every fade is done: the
    // lists and arguments the last pass wrote still hold.
    if (this.runs > 0 && now - this.lastChange > COPY_LEVEL_FADE_S * 1000 + STILL_MARGIN_MS) {
      this.ran = true;
      this.skipped += 1;
      // The counts of the last pick, read once it holds still.
      if (this.unread && !this.reading) {
        this.unread = false;
        queueMicrotask(() => this.readBack());
      }
      return;
    }
    const dt = Number.isFinite(this.lastRun) ? Math.min(MAX_FADE_DT_S, (now - this.lastRun) / 1000) : 0;
    this.lastRun = now;
    // Until the picks hold still (fades run their course), a host drawing on demand keeps drawing.
    this.onChange?.();
    this.ensureCounters(this.frameOutputs.length * 2);
    const h = this.host;
    const key = `${this.generation}|${tableGeneration}|${h.matrices.id}|${h.slots.id}|${h.visible.id}|${h.spheres.id}`;
    if (this.kernels === null || key !== this.kernelKey) {
      this.dropKernels();
      this.uniforms = selectUniforms();
      this.kernels = copySelectKernels({ matrices: h.matrices, spheres: h.spheres, visible: h.visible, slots: h.slots, data: this.data, floats: this.floats, tally: this.tally, counts: this.counts, table: buffers.table, args: buffers.args }, this.uniforms, this.layout);
      this.kernelKey = key;
    }
    const u = this.uniforms;
    u.eye.value.set(view.eye[0]!, view.eye[1]!, view.eye[2]!);
    const planes = view.planes;
    (u.planes.array as THREE.Vector4[]).forEach((p, i) => p.set(planes[i * 4]!, planes[i * 4 + 1]!, planes[i * 4 + 2]!, planes[i * 4 + 3]!));
    u.fadeStep.value = copyFadeStep(dt);
    // The clock the copies' presence words were written by (voxel-plants-draw.ts reads the same one).
    u.now.value = now / 1000;
    u.rowCount.value = rowCount;
    u.chunkCount.value = chunks;
    u.headersAt.value = this.layoutAt.headers;
    u.outsAt.value = this.layoutAt.outs;
    u.outputCount.value = this.frameOutputs.length;
    const k = this.kernels;
    k.select.dispatchSize = [Math.min(chunks, SELECT_DISPATCH_ROW), Math.ceil(chunks / SELECT_DISPATCH_ROW), 1];
    k.outputs.dispatchSize = [Math.max(1, Math.ceil((this.frameOutputs.length * 2) / SELECT_WORKGROUP)), 1, 1];
    k.rows.dispatchSize = [Math.max(1, Math.ceil(rowCount / SELECT_WORKGROUP)), 1, 1];
    void this.renderer.compute([k.select, k.outputs, k.rows]);
    this.ran = true;
    this.runs += 1;
    this.frames += 1;
    this.unread = true;
    if (!this.reading && this.frames % READBACK_FRAMES === 0) {
      this.unread = false;
      queueMicrotask(() => this.readBack());
    }
  }

  /** The chunks, the selections' headers, their level outputs and the outputs' lists; returns the chunk count. */
  private writeData(): number {
    let chunks = 0;
    let selections = 0;
    let levelCount = 0;
    let blockCount = 0;
    for (const set of this.frameSets) {
      chunks += set.selections.length * Math.ceil(set.src.count / SELECT_WORKGROUP);
      selections += set.selections.length;
      for (const sel of set.selections) levelCount += sel.levels.length;
      blockCount += set.src.blockLevels()?.length ?? 0;
    }
    const headersAt = chunks * 2;
    const levelsAt = headersAt + selections * SELECTION_U32;
    const outsAt = levelsAt + levelCount;
    const blocksAt = outsAt + this.frameOutputs.length * 2;
    const need = blocksAt + blockCount;
    if (need > this.data.count) {
      releaseStorage(this.renderer, [this.data]);
      this.data = this.make('uint', grownCapacity(this.data.count, need, 16), 'data');
      this.generation += 1;
      this.dataSize = -1;
    }
    // Written in place, compared as it goes: uploaded only when what is listed changed.
    const d = this.data.array as Uint32Array;
    let at = 0;
    let changed = need !== this.dataSize;
    const put = (v: number): void => {
      if (d[at] !== v) {
        d[at] = v;
        changed = true;
      }
      at += 1;
    };
    let si = 0;
    for (const set of this.frameSets) for (let g = 0; g < set.selections.length; g += 1, si += 1) for (let c = 0; c < set.src.count; c += SELECT_WORKGROUP) { put(si); put(c); }
    let li = levelsAt;
    let fi = 0;
    let bi = blocksAt;
    for (const set of this.frameSets) {
      const thins = set.src.density !== null;
      const byBlock = set.src.blockLevels();
      const e = set.share;
      for (const [g, sel] of set.selections.entries()) {
        const flags = (set.src.groups[g]?.culls === true ? SELECT_CULLS : 0) | (set.src.cover !== undefined && set.src.cover !== null ? SELECT_COVER : thins ? SELECT_THINS : 0);
        for (const v of [set.copies, set.src.count, set.copies + g * set.src.count, sel.levels.length, flags, fi, li, sel.ungrouped?.index ?? NO_OUTPUT, sel.near?.index ?? NO_OUTPUT, byBlock === null ? NO_OUTPUT : bi + g]) put(v);
        // Its copies in its share's lists: their spheres and state written again in the share's places, their slots past its range's start.
        put(e === null ? NO_OUTPUT : e.places + set.shareAt);
        put(e === null ? NO_OUTPUT : e.places + g * e.capacity + set.shareAt);
        put(e === null ? 0 : set.shareAt);
        li += sel.levels.length;
        fi += SELECTION_F32 + sel.levels.length;
      }
      if (byBlock !== null) bi += byBlock.length;
    }
    for (const set of this.frameSets) for (const sel of set.selections) for (const o of sel.levels) put(o?.index ?? NO_OUTPUT);
    for (const o of this.frameOutputs) { put(o.base); put(o.cap); }
    // Each block's level, block-major: a selection reads `[its start + block × groups]` (its start: the set's + its group).
    for (const set of this.frameSets) for (const l of set.src.blockLevels() ?? []) put(Math.max(0, l));
    if (changed) {
      this.data.addUpdateRange(0, need);
      this.data.needsUpdate = true;
      this.dataSize = need;
      this.changed = true;
    }
    this.layoutAt.headers = headersAt;
    this.layoutAt.outs = outsAt;
    return chunks;
  }

  /** Each selection's parameters (written where they changed: the world, the zoom, the wind's reach). */
  private writeFloats(view: CullView): void {
    let need = 0;
    for (const set of this.frameSets) for (const sel of set.selections) need += SELECTION_F32 + sel.levels.length;
    if (need > this.floats.count) {
      releaseStorage(this.renderer, [this.floats]);
      this.floats = this.make('float', grownCapacity(this.floats.count, need, 16), 'floats');
      this.generation += 1;
    }
    const f = this.floats.array as Float32Array;
    let at = 0;
    let changed = false;
    const put = (v: number): void => {
      const x = Math.fround(v);
      if (f[at] !== x) {
        f[at] = x;
        changed = true;
      }
      at += 1;
    };
    for (const set of this.frameSets) {
      const src = set.src;
      const w = src.world.elements;
      const ws = maxScaleOf(w);
      const toDistance = 1 / (view.zoom * src.tuning.bias);
      const reach = src.vertexReach();
      const d = src.density;
      for (const [g, sel] of set.selections.entries()) {
        for (let i = 0; i < 16; i += 1) put(w[i]!);
        put(ws);
        put(toDistance);
        put(src.tuning.hysteresis);
        put(src.modelReach);
        // The vertices' reach (the wind's sway) is written when it grows, or falls to under half: a sphere kept larger
        // never leaves out a copy, and a sway that breathes does not make a still view pick again every frame.
        const r = reach ?? UNBOUNDED_REACH_M;
        if (r > f[at]! || r < f[at]! * 0.5) put(r);
        else at += 1;
        put(src.nearReach ?? -1);
        // A cover set's thinning takes the falloff's place (its full share's reach, its end, its least share; metres).
        const c = src.cover ?? null;
        put(c?.full ?? d?.from ?? 0);
        put(c?.reach ?? d?.to ?? 0);
        put(c?.min ?? d?.min ?? 1);
        for (const k of src.modelCentre) put(k);
        const end = src.end ?? null;
        put(end?.perScale ?? 0);
        put(end?.min ?? 0);
        put(end?.max ?? 0);
        put(end?.share ?? 0);
        put(end?.fadeS ?? COPY_LEVEL_FADE_S);
        const dist = src.groups[g]?.distances ?? [0];
        for (let k = 0; k < sel.levels.length; k += 1) put(dist[k] ?? 0);
      }
    }
    if (changed) {
      this.floats.addUpdateRange(0, at);
      this.floats.needsUpdate = true;
      this.changed = true;
    }
  }

  private ensureCounters(n: number): void {
    if (n <= this.tally.count) return;
    releaseStorage(this.renderer, [this.tally, this.counts]);
    const size = grownCapacity(this.tally.count, n, 16);
    this.tally = this.make('uint', size, 'tally');
    this.counts = this.make('uint', size, 'counts');
    this.dropReadback();
    this.generation += 1;
  }

  /** The counts the draws read (the front count of an output, for a shadow camera's place → order). */
  get countsBuffer(): StorageBufferAttribute {
    return this.counts;
  }

  diagnostics(): CopyRowsDiagnostics {
    const n = { sets: 0, copies: 0, rows: 0, lists: 0 };
    const c = { sets: 0, copies: 0, rows: 0, lists: 0 };
    let shared = 0;
    for (const set of this.sets.values()) {
      const k = set.src.cover !== undefined ? c : n;
      k.sets += 1;
      k.copies += set.src.count;
      if (set.share !== null) shared += 1;
    }
    for (const o of this.frameOutputs) {
      const k = o.cover ? c : n;
      k.rows += o.rows.length;
      k.lists += 1;
    }
    const bytes = (this.data.count + this.floats.count + this.tally.count + this.counts.count) * 4 + (this.readback?.maxByteLength ?? 0);
    const r = this.read;
    return { ...n, shared, models: this.shares.size, inView: r.inView, listed: r.listed, triangles: r.triangles, levels: r.levels, cover: { ...c, inView: r.coverInView, triangles: r.coverTriangles }, bytes, runs: this.runs, skipped: this.skipped };
  }

  /** The lists' counts, read back now and then (one read at a time). */
  private readBack(): void {
    const outputs = [...this.frameOutputs];
    if (outputs.length === 0) return;
    const bytes = outputs.length * 2 * 4;
    this.readback ??= new ReadbackBuffer(this.counts.count * 4);
    const target = this.readback;
    this.reading = true;
    void this.renderer
      .getArrayBufferAsync(this.counts as never, target as never, 0, bytes)
      .then(() => {
        if (target.buffer === null) return;
        const a = new Uint32Array(target.buffer, 0, outputs.length * 2);
        outputs.forEach((o, i) => {
          o.front = a[i * 2]!;
          o.back = a[i * 2 + 1]!;
        });
        this.read = tallyCopyCounts(outputs);
      })
      .catch(() => undefined)
      .finally(() => {
        this.reading = false;
        try {
          target.release();
          if (target !== this.readback) target.dispose();
        } catch {
          // The renderer was disposed while the read was in flight: nothing is left to free.
        }
      });
  }

  private dropReadback(): void {
    const r = this.readback;
    this.readback = null;
    if (r !== null && !this.reading) r.dispose();
  }

  private dropKernels(): void {
    const k = this.kernels;
    this.kernels = null;
    if (k === null) return;
    for (const n of [k.select, k.outputs, k.rows]) (n as { dispose?: () => void }).dispose?.();
  }

  private make(type: 'uint' | 'float', n: number, name: string): StorageBufferAttribute {
    const a = new StorageBufferAttribute(type === 'uint' ? new Uint32Array(n) : new Float32Array(n), 1);
    a.name = `tl-copy-rows-${name}`;
    return a;
  }

  /** Every set let go (each draws as without the table from now on). */
  clear(): void {
    for (const set of [...this.sets.values()]) {
      this.sets.delete(set.src);
      this.unplace(set);
      this.leave(set);
      set.src.released();
    }
  }

  dispose(): void {
    this.clear();
    this.dropKernels();
    releaseStorage(this.renderer, [this.data, this.floats, this.tally, this.counts]);
    this.dropReadback();
  }
}
