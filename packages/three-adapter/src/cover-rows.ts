/**
 * Ground cover from point sets as rows of the culled-instance table (WebGPU; the table: `occlusion-instances.ts`,
 * its copy sets: `copy-rows.ts`). One set per cover rule of a point source (a block layer, a model's upward faces,
 * architecture's floors): its places are the rule's point atlas's (`cover-points-gpu.ts`) points, block by block,
 * so a chunk's set arriving or leaving rewrites only its blocks. The table's compute pass picks every point as it
 * picks a stored copy: its level by the shared screen-size rule with hysteresis and a cross-fade, its thinning by
 * its threshold against the cover's share across the ground (`coverShareSteps`), its sphere against the frustum
 * (and the depth pyramid on that path); the draws are indirect, their arguments in the table's one buffer.
 *
 * A point's 16 bytes are expanded on the page into a copy's 16 floats as it arrives (place less the rule's sink,
 * threshold as the rank, turn, size): the draws then read copies exactly as stored copies' draws do (one program
 * per material and layout), and the pass reads two of the four vec4s a point. The expansion is
 * `coverPointAt` + `coverPointCopy`, the arithmetic the vertex stage of the WebGL 2 path runs.
 *
 * A set's places are the atlas's capacity: the table takes the set with its first chunk set (before, there is
 * nothing to draw), and again at the new size when the atlas grows. Free places are written as copies of no size
 * (never kept).
 *
 * The scene's table is offered by the path when it knows the scene the draws go in (the page's), else by the first
 * draw of the rule's other path (its rings), which offers the scene it draws in; once one is offered the table draws
 * the rule and the rings are dropped or never made. Where the scene has none (WebGL 2) the rings go on drawing.
 *
 * The draws' programs are built ahead of their first draw: once taken, they are handed to the page's program
 * warmer (`program-warmer.ts`), which shows them to a precompile before any frame draws them; draws whose program
 * another draw already built (the same material and layout: `programKeyOf`) ask for none.
 */
import * as THREE from 'three';
import { StorageBufferAttribute } from 'three/webgpu';
import { coverPointAt, coverPointCopy, INTERACTOR_DEFAULTS, type CoverPointSet, type ScatterRule } from '@thirdlight/project-model';

import { CULLED_COPIES_KEY, INSTANCE_CULLER_KEY } from './attribute-instancing';
import type { CopyRowsMesh, CopyRowsSource } from './copy-rows';
import { COPY_ROW_KEY, COPY_ROWS_ATTRIBUTE, installCopyRows, rowsPlacement, type CopyRowDraw } from './copy-rows-draw';
import { COPY_ROW_FLOATS, modelSphereOf } from './copy-rows-rule';
import { COVER_DRAW_KEY, installCoverPlacement, placeSourceRoot } from './cover-gpu';
import type { CoverPlan } from './cover-placement';
import { COVER_POINT_BLOCK, type CoverPointAtlas } from './cover-points-gpu';
import { disposeSharingGeometry } from './dispose';
import type { InstanceSetPlan } from './instancing';
import type { LodTuning } from './lod-switch';
import { programKeyOf, type WarmDraw } from './program-warmer';
import type { CopyCamera, CopyRowBinding, InstanceOcclusion } from './occlusion-instances';
import { maxScaleOf, STATIC_SHADOW_CAMERA_KEY, type CullView } from './view-cull';
import { vertexReachOf } from './vertex-reach';
import { levelNearestMetres, syncWindStill, windKeyOf } from './wind-reach';

const NO_STORAGE = new StorageBufferAttribute(new Uint32Array(4), 1);

/**
 * Point `i` of a chunk set as a copy's {@link COPY_ROW_FLOATS} floats at `o` of `out` (the source's frame): place
 * less the rule's sink and the point's threshold as its rank, its turn, its size thrice and no paint, its largest
 * scale; `set` null or `i` past its points: a copy of no size.
 */
export function writeCoverPointRow(set: CoverPointSet | null, i: number, rule: Pick<ScatterRule, 'align' | 'yaw' | 'scale' | 'sink' | 'hang'>, out: Float32Array, o: number): void {
  if (set === null || i >= set.count) {
    out.fill(0, o, o + COPY_ROW_FLOATS);
    out[o + 7] = 1;
    out[o + 15] = 1;
    return;
  }
  const p = coverPointAt(set, i);
  const c = coverPointCopy(p, rule);
  out[o] = p.x;
  out[o + 1] = p.y - (rule.sink ?? 0);
  out[o + 2] = p.z;
  out[o + 3] = p.threshold;
  out.set(c.rotation, o + 4);
  out[o + 8] = c.scale;
  out[o + 9] = c.scale;
  out[o + 10] = c.scale;
  out[o + 11] = 0;
  out[o + 12] = c.scale;
  out[o + 13] = 0;
  out[o + 14] = 0;
  out[o + 15] = 1;
}

/** One draw: a mesh of the rule's model at its level, reading its copies from the table. */
interface RowDraw {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.InstancedBufferGeometry;
  readonly binding: CopyRowBinding;
  readonly row: CopyRowDraw;
  readonly part: InstanceSetPlan['parts'][number];
  /** What its mark past the wind's reach was last worked out from (`windKeyOf`; '': not yet). */
  windKey: string;
}

export interface CoverRowsOptions {
  readonly name: string;
  readonly rule: ScatterRule;
  readonly plan: CoverPlan;
  readonly model: InstanceSetPlan;
  readonly atlas: CoverPointAtlas;
  readonly tuning: LodTuning;
  readonly origin: readonly number[];
  /** The source's turn about up (radians; absent: none): its points are in its turned frame. */
  readonly yaw?: number;
  dress?(root: THREE.Object3D, assetId: string): (() => void) | null;
  place(root: THREE.Object3D, shown: boolean): void;
  /** The table let the set go (its renderer went): the rule draws without it again. */
  released(): void;
  /** Build the draws' programs ahead of their first draw (program-warmer.ts; absent: built when first drawn). */
  warm?(d: WarmDraw): void;
  /** The programs built so far by what three keys them by, shared by the path's rules (`programKeyOf`). */
  readonly built?: Set<string>;
}

/** What one rule's point-set rows report. */
export interface CoverRowsDiagnostics {
  /** Taken by the table; points its places hold (the atlas's capacity) and points held in chunk sets. */
  readonly active: boolean;
  readonly places: number;
  readonly draws: number;
  /** Times the table took the set (its first set, then each growth of the atlas). */
  readonly takes: number;
}

/** One cover rule of a point source as rows of the scene's culled-instance table (see the module's header). */
export class CoverRows {
  readonly root = new THREE.Group();
  private readonly draws: RowDraw[] = [];
  private table: InstanceOcclusion | null = null;
  /** The scene's table as a draw of the rule's other path last found it (null: none found yet). */
  private host: InstanceOcclusion | null = null;
  private source: CopyRowsSource | null = null;
  private placed = false;
  private hidden = false;
  private view: CullView | null = null;
  private undress: (() => void) | null = null;
  private disposed = false;
  /** Shown for a precompile (its programs built ahead), whatever the view says. */
  private warming = false;
  private takes = 0;
  /** The model's sphere its points' copies are tested with (scale 1, most detailed level). */
  private readonly sphere: ReturnType<typeof modelSphereOf>;

  constructor(private readonly o: CoverRowsOptions) {
    installCoverPlacement();
    installCopyRows();
    this.root.name = `cover-rows:${o.name}`;
    this.root.matrixAutoUpdate = false;
    const box = new THREE.Box3();
    const b = new THREE.Box3();
    for (const part of o.model.parts) {
      if (part.level !== 0) continue;
      const g = part.mesh.geometry;
      if (g.boundingBox === null) g.computeBoundingBox();
      box.union(b.copy(g.boundingBox!).applyMatrix4(part.local));
    }
    this.sphere = modelSphereOf(box);
    for (const part of o.model.parts) this.makeDraw(part);
    this.setOrigin(o.origin, o.yaw ?? 0);
    this.undress = o.dress?.(this.root, o.rule.asset.assetId) ?? null;
  }

  private makeDraw(part: InstanceSetPlan['parts'][number]): void {
    const source = part.mesh.geometry;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.name = source.name;
    for (const [n, a] of Object.entries(source.attributes)) geometry.setAttribute(n, a);
    if (source.index !== null) geometry.setIndex(source.index);
    for (const gr of source.groups) geometry.addGroup(gr.start, gr.count, gr.materialIndex);
    geometry.setDrawRange(source.drawRange.start, source.drawRange.count);
    // Its own program (the marker keys it) reads the table's pools.
    geometry.setAttribute(COPY_ROWS_ATTRIBUTE, source.getAttribute('position'));
    geometry.instanceCount = 0;
    const mesh = new THREE.Mesh(geometry, part.mesh.material);
    mesh.name = `${this.root.name}:${part.mesh.name}`;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = this.o.rule.castShadow === true;
    mesh.receiveShadow = true;
    mesh.visible = false;
    // Ground cover is not picked by rays (as its other draws).
    mesh.raycast = () => undefined;
    const binding: CopyRowBinding = { mode: 0, list: 0, row: null };
    const pools = { matrices: NO_STORAGE, slots: NO_STORAGE, lists: NO_STORAGE, visible: NO_STORAGE, counts: NO_STORAGE, draws: NO_STORAGE, rangeToRow: NO_STORAGE };
    const self = this;
    const row: CopyRowDraw = {
      binding,
      local: part.local.clone(),
      bend: this.o.rule.bendAway ?? INTERACTOR_DEFAULTS.ruleBend,
      shrinkReach: this.o.plan.thinning.reach,
      get mergedPath() {
        return self.table?.mergedPath;
      },
      pools: () => {
        const t = this.table;
        if (t === null || binding.row === null) return null;
        pools.matrices = binding.row.matrices;
        pools.slots = binding.row.slots;
        pools.lists = binding.row.lists;
        const extra = t.copyBuffers();
        pools.visible = extra.state;
        pools.counts = extra.counts;
        pools.draws = extra.draws;
        pools.rangeToRow = extra.rangeToRow;
        return pools;
      },
    };
    mesh.userData[COVER_DRAW_KEY] = rowsPlacement;
    mesh.userData[COPY_ROW_KEY] = row;
    mesh.onBeforeRender = (_r, _scene, camera) => {
      this.syncWind(entry);
      if (this.table === null || binding.row === null) {
        geometry.indirect = null;
        geometry.instanceCount = 0;
        return;
      }
      this.table.drawCopies(binding.row, geometry, this.cameraKind(camera), binding);
    };
    this.root.add(mesh);
    const entry: RowDraw = { mesh, geometry, binding, row, part, windKey: '' };
    this.draws.push(entry);
  }

  /**
   * Mark a level's draw whose every vertex is drawn past its foliage's wind reach (`wind-reach.ts`), worked out again
   * when its materials, the project's LOD tuning or the world scale changed. Each point's copy takes a scale within
   * the rule's range, and each picks its own level.
   */
  private syncWind(d: RowDraw): void {
    const ws = maxScaleOf(this.root.matrixWorld.elements);
    const key = windKeyOf(d.mesh, this.o.tuning.revision, ws);
    if (d.windKey === key) return;
    d.windKey = key;
    const switchAt = d.part.lod >= 0 ? (this.o.model.groups[d.part.lod]?.distances[d.part.level] ?? 0) : 0;
    const [lo, hi] = this.o.rule.scale ?? [1, 1];
    // The model's reach from its origin: its sphere's centre's distance from it and its radius.
    const reach = Math.hypot(this.sphere.centre[0]!, this.sphere.centre[1]!, this.sphere.centre[2]!) + this.sphere.radius;
    if (syncWindStill(d.mesh, levelNearestMetres({ switchAt, smallestScale: lo * ws, largestScale: hi * ws, modelReach: reach, slack: 0 }, this.o.tuning.bias, this.o.tuning.hysteresis)) && d.binding.row !== null) {
      this.table?.copySets.relocateRowPool?.(d.binding.row);
    }
  }

  /** Whether the table draws the rule (else its draws are hidden: the rule draws without it). */
  get active(): boolean {
    return this.table !== null;
  }

  /** The source stands at `origin`, turned by `yaw` about up (radians): the table reads its copies through the root. */
  setOrigin(origin: readonly number[], yaw = 0): void {
    placeSourceRoot(this.root, origin, yaw);
  }

  /** A draw of the rule's other path is drawn in `scene`: its culled-instance table (if it has one) takes the rule next frame (true: one was found). */
  offer(scene: THREE.Object3D): boolean {
    if (this.host !== null || this.disposed) return false;
    const host = scene.userData[INSTANCE_CULLER_KEY] as Partial<InstanceOcclusion> | undefined;
    if (typeof host?.adoptCopies !== 'function') return false;
    this.host = host as InstanceOcclusion;
    return true;
  }

  /**
   * Once a frame: taken by the scene's table once one was offered and the atlas holds a set (again at the atlas's
   * size when it grew), in the scene unless hidden. Returns whether the table draws the rule (a table was offered
   * and did not refuse it): the rule's rings are not drawn then.
   */
  update(view: CullView, hidden: boolean): boolean {
    if (this.disposed) return false;
    this.view = view;
    this.hidden = hidden;
    if (this.host !== null && this.o.atlas.used > 0 && (this.table === null || this.source === null || this.source.count !== this.places())) this.adopt(this.host);
    const placed = this.table !== null && !hidden;
    if (this.placed !== placed) {
      this.placed = placed;
      if (!this.warming) this.o.place(this.root, placed);
    }
    for (const d of this.draws) d.mesh.visible = placed;
    return this.host !== null;
  }

  private places(): number {
    return this.o.atlas.capacity * COVER_POINT_BLOCK;
  }

  /** The table takes the rule (again, at a new size); refused (culling of copies off): the rings draw it. */
  private adopt(table: InstanceOcclusion): void {
    const first = this.table === null;
    if (this.source !== null && this.table !== null) this.table.forgetCopies(this.source);
    const src = this.makeSource();
    if (!table.adoptCopies(src)) {
      this.unbind();
      this.host = null;
      return;
    }
    this.takes += 1;
    this.source = src;
    this.table = table;
    for (const d of this.draws) {
      d.binding.row = table.copySets.rowOf(src, d.mesh);
      d.mesh.userData[CULLED_COPIES_KEY] = d.binding.row;
    }
    // Bound to the table, the draws can be built: ahead of the first frame that draws them.
    if (first && this.o.warm !== undefined) this.o.warm(this.warmDraw(this.o.built ?? new Set()));
  }

  /** The draws held for a precompile: shown (in the scene, visible) until it has run, then as the view says. */
  private warmDraw(built: Set<string>): WarmDraw {
    let held: RowDraw[] = [];
    return {
      kind: 'cover',
      objects: () => held.map((d) => d.mesh),
      wanted: () => {
        // Marked past the wind's reach before the precompile sees them (the mark keys their programs).
        for (const d of this.draws) this.syncWind(d);
        held = this.draws.filter((d) => !built.has(programKeyOf(d.mesh)));
        return held.length > 0;
      },
      hold: () => {
        if (!this.warming && !this.placed) this.o.place(this.root, true);
        this.warming = true;
        for (const d of held) d.mesh.visible = true;
      },
      release: () => {
        for (const d of held) built.add(programKeyOf(d.mesh));
        held = [];
        this.warming = false;
        if (!this.placed) this.o.place(this.root, false);
        for (const d of this.draws) d.mesh.visible = this.placed;
      },
      // Taken again at a new size it stays the same draws; let go by the table, it is no longer held (`unbind`).
      alive: () => !this.disposed && this.table !== null,
    };
  }

  private unbind(): void {
    if (this.warming && !this.placed) this.o.place(this.root, false);
    this.warming = false;
    this.table = null;
    this.source = null;
    for (const d of this.draws) {
      d.binding.row = null;
      d.geometry.indirect = null;
      d.mesh.visible = false;
      delete d.mesh.userData[CULLED_COPIES_KEY];
    }
  }

  /** What the table reads of the rule (copy-rows.ts): its places are the atlas's points. */
  private makeSource(): CopyRowsSource {
    const self = this;
    const o = this.o;
    const atlas = o.atlas;
    const count = this.places();
    const groups = o.model.groups.map((g) => ({ distances: g.distances, culls: g.culls }));
    const meshes: CopyRowsMesh[] = this.draws.map((d) => ({
      mesh: d.mesh,
      group: d.part.lod,
      level: d.part.lod >= 0 ? d.part.level : 0,
      near: false,
      staticAll: false,
      local: d.row.local,
      bend: d.row.bend,
      ...(d.row.shrinkReach !== undefined ? { shrinkReach: d.row.shrinkReach } : {}),
    }));
    const src: CopyRowsSource = {
      name: o.name,
      count,
      groups,
      meshes,
      get copiesVersion() {
        return atlas.version;
      },
      writeCopies: (target, at, since) => {
        const blocks = Math.min(atlas.capacity, count / COVER_POINT_BLOCK);
        const ranges: number[] = [];
        for (let b = 0; b < blocks; b += 1) {
          if (since !== undefined && atlas.versions[b]! <= since) continue;
          const e = atlas.owners[b] ?? null;
          const first = atlas.firsts[b]!;
          for (let k = 0; k < COVER_POINT_BLOCK; k += 1) writeCoverPointRow(e?.set ?? null, first + k, o.rule, target, (at + b * COVER_POINT_BLOCK + k) * COPY_ROW_FLOATS);
          const start = b * COVER_POINT_BLOCK;
          if (ranges.length > 0 && ranges[ranges.length - 1] === start) ranges[ranges.length - 1] = start + COVER_POINT_BLOCK;
          else ranges.push(start, start + COVER_POINT_BLOCK);
        }
        return since === undefined ? null : ranges;
      },
      get world() {
        return self.root.matrixWorld;
      },
      modelReach: this.sphere.radius,
      modelCentre: this.sphere.centre,
      density: null,
      cover: o.plan.thinning,
      nearReach: null,
      blockLevels: () => null,
      changes: 0,
      tuning: o.tuning,
      vertexReach: () => {
        let r = 0;
        for (const d of self.draws) {
          const v = vertexReachOf(d.mesh);
          if (v === null) return null;
          r = Math.max(r, v);
        }
        return r;
      },
      shown: () => !self.disposed && self.placed && !self.hidden && atlas.entries.size > 0,
      released: () => {
        if (self.source !== src) return;
        // The table went (its renderer did): the rings draw the rule until a draw offers a scene with a table again.
        self.unbind();
        self.host = null;
        o.released();
      },
    };
    return src;
  }

  /** Which kind of camera a pass draws a row with: a cached static shadow map's, the view's, another's. */
  private cameraKind(camera: THREE.Camera): CopyCamera {
    if (camera.userData[STATIC_SHADOW_CAMERA_KEY] === true) return 'static';
    return this.view !== null && this.view.is(camera) ? 'view' : 'other';
  }

  meshes(): THREE.Mesh[] {
    return this.table === null ? [] : this.draws.map((d) => d.mesh);
  }

  diagnostics(): CoverRowsDiagnostics {
    return { active: this.table !== null, places: this.source?.count ?? 0, draws: this.table === null ? 0 : this.draws.length, takes: this.takes };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.table !== null && this.source !== null) this.table.forgetCopies(this.source);
    this.unbind();
    if (this.placed) this.o.place(this.root, false);
    this.placed = false;
    this.undress?.();
    for (const d of this.draws) {
      d.mesh.removeFromParent();
      // The render objects go with the draw: its material may outlive it, and would keep them.
      d.mesh.dispose();
      disposeSharingGeometry(d.geometry, []);
    }
    this.draws.length = 0;
  }
}
