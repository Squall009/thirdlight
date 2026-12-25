/**
 * Rule scatter's stored copies drawn — copies placed by scatter rules
 * (`project-model/scatter.ts`: trees, rocks; a voxel world's large plants,
 * `voxel-plants-draw.ts`) through the GPU renderer ground cover and the
 * instance brush draw with (`copies-gpu.ts`; ground cover, made near the
 * camera, is `cover-view.ts`'s).
 *
 * A source's copies arrive made, cell by cell (`setCells`), so the editor's
 * Scene view, Play and an export draw the same copies from the same data.
 *
 * Copies are drawn per rule in groups of cells {@link SCATTER_GROUP_METRES}
 * wide: one copies set per rule and group, each copy at its own level of
 * detail and thinned by distance on the GPU, blocks of copies culled on the
 * page. A cell that changes rebuilds only its group. A
 * set's arithmetic (its copies put in compact blocks) is made on a worker
 * (`scatter-worker.ts`); the page makes the set's textures and draws from it
 * and puts it in place of the old one, which stays drawn until then, so a
 * changed cell never blinks.
 *
 * Copies a game's scripts hide or remove are shrunk to nothing in place (the
 * set keeps their slot: only that copy's texels are written); a removed copy
 * is left out when its group's set is next made for another reason (a
 * cell of its group changed).
 */
import * as THREE from 'three';

import { frameArbiter, threadProfiler } from '@thirdlight/shared';
import { SCATTER_BLOB_DISTANCE, SCATTER_CHUNK_METERS_DEFAULT, INSTANCE_FLOATS, instanceDensityOf, scatterCellBytes, type ScatterCell, type ScatterCopies, type ScatterRule, type ModelLodSettings } from '@thirdlight/project-model';

import type { MeshWorkerPort } from './worker-port';
import { COVER_FADE_START } from './cover-placement';
import { buildGpuCopySet, type CopyBandEnd, type GpuCopySetHandle, type GpuCopySetOptions } from './copies-gpu';
import type { CopyChunking } from './copies-prepare';
import type { InstanceSetStats } from './instancing';
import { blobCopies, blobShadowTemplate } from './scatter-shadows';
import { answerScatterPrepare, type ScatterPrepareReply, type ScatterPrepareRequest } from './scatter-worker';
import type { ImpostorStore } from './impostor';
import type { CullView } from './view-cull';
import type { LodTuning } from './lod-switch';
import { STATIC_CASTER_KEY } from './shadow-casters';
import type { ModelInstance } from './visual';
import type { WarmDraw } from './program-warmer';
import { perfMark } from './perf-marks';
import { VIEW_OWNER_KEY } from './isolation-view';
import { SEE_THROUGH_KEY } from './see-through';

/** The width (m) of the squares a rule's copies are drawn together in: a few draws for a landscape, a bounded rebuild per edit. */
export const SCATTER_GROUP_METRES = 2048;

/** A step of a model's impostor bake (within the arbiter's `impostorBake` slice), nested in the copies' span: a share of a Play start. */
const IMPOSTOR_BAKE_SPAN = threadProfiler.span('impostor bakes', 'props');

/** The page query that leaves the scatter out (`?scatter=off`: a diagnostic comparison). */
export const SCATTER_URL_PARAM = 'scatter';

/**
 * How a source's copies draw past the detail ring (a voxel world's large plants, voxel-plants-draw.ts): each
 * model keeps its last level (its impostor, where its rule asks for one) where its own cull level would have left
 * it, and ends by its size (`end`; null: no end of its own).
 */
export interface ScatterBand {
  readonly end: CopyBandEnd | null;
}

/** A rule's copies in a cell, with each copy's presence word where some are on their way in or out (run time only). */
export type BandCopies = ScatterCopies & { readonly presence?: Float32Array };

/** What the view needs from its host. */
export interface ScatterViewDeps {
  /** A model instance to draw a rule's copies with (one per asset, piece and own switch points `lod`, kept by the host); null while it loads (`onReady` then). */
  template(assetId: string, piece: string | undefined, onReady: () => void, lod?: ModelLodSettings): ModelInstance | null;
  /** Dress a built set's meshes with the asset's materials; returns what takes them off again (before the set is dropped). */
  dress?(root: THREE.Object3D, assetId: string): (() => void) | null;
  /** A drawn group enters or leaves the scene (the render graph lists what it draws). */
  place(root: THREE.Object3D, shown: boolean): void;
  /** Copies that cast into the static shadow map appeared, moved or left. */
  shapeChanged?(): void;
  /** The project's LOD tuning (bias, hysteresis). */
  tuning?: LodTuning;
  /** Makes the worker sets are prepared on (null, or absent: on the page). */
  worker?: () => MeshWorkerPort | null;
  /** The models' impostors (a rule's `impostorSize`; absent: none, the copies keep their meshes). */
  impostors?: Pick<ImpostorStore, 'get' | 'update' | 'hold'>;
  /** Something was built (a frame should be drawn). */
  changed?(): void;
  /** Build a made set's programs ahead of their first draw, its levels no copy draws at yet too (absent: built when first drawn). */
  warm?(d: WarmDraw): void;
}

/** One copy to hide, show or remove: its source, the cell ("x,z") it lies in, its rule and candidate cell. */
export interface ScatterCopyChange {
  readonly entityId: string;
  readonly key: string;
  readonly rule: string;
  readonly cell: readonly [number, number];
  readonly state: 'shown' | 'hidden' | 'removed';
}

/** What the view holds (diagnostics). */
export interface StoredScatterDiagnostics {
  sources: number;
  cells: number;
  groups: number;
  sets: number;
  copies: number;
  /** Decoded copies' bytes. */
  bytes: number;
  /** Groups waiting to be built (their cells reading, their models loading, their sets being prepared or made). */
  pending: number;
  /** Sets being prepared (on the worker), and those prepared but not made yet (the frame's time spent). */
  preparing: number;
  prepared: number;
  /** Sets prepared so far, their mean and longest preparation (ms, on the worker), and whether a worker prepares them. */
  preparedSets: number;
  prepareMsMean: number;
  prepareMsMax: number;
  onWorker: boolean;
  /** The last frame's main-thread time making sets (ms) and the longest so far. */
  buildMs: number;
  buildMsMax: number;
  /** Copies scripts hid and removed (as the view follows them). */
  hidden: number;
  removed: number;
  instances: InstanceSetStats;
  /** The same by rule (a rule's blob discs under `<rule>~blob`). */
  byRule: Record<string, InstanceSetStats>;
}

/** Two sets' figures summed (level by level). */
function addStats(a: InstanceSetStats | undefined, b: InstanceSetStats): InstanceSetStats {
  if (a === undefined) return { ...b, byLevel: [...b.byLevel], ...(b.trianglesByLevel !== undefined ? { trianglesByLevel: [...b.trianglesByLevel] } : {}) };
  const sum = (x: readonly number[] | undefined, y: readonly number[] | undefined): number[] => Array.from({ length: Math.max(x?.length ?? 0, y?.length ?? 0) }, (_, i) => (x?.[i] ?? 0) + (y?.[i] ?? 0));
  return { copies: a.copies + b.copies, inView: a.inView + b.inView, byLevel: sum(a.byLevel, b.byLevel), culled: a.culled + b.culled, thinned: a.thinned + b.thinned, trianglesByLevel: sum(a.trianglesByLevel, b.trianglesByLevel) };
}

interface Cell {
  cell: ScatterCell | null;
  group: string;
}

interface RuleSet {
  readonly rule: string;
  readonly built: GpuCopySetHandle;
  readonly casts: boolean;
  readonly undress: (() => void) | null;
  /** Lets go of the model's impostor its far copies draw (null: none): the store frees an atlas no set holds. */
  readonly unhold: (() => void) | null;
  /** The blob discs of the rule's set (the same copies, in the same order). */
  readonly blob: boolean;
  /** Each copy's candidate cell (ix, iz pairs, the set's order): finds a copy by its address. */
  readonly addrs: Int32Array;
}

/** One rule's set of a group being prepared: its generation, the copies' cells, and the answers (main set, blobs) as they arrive. */
interface Build {
  readonly gen: number;
  readonly rule: ScatterRule;
  readonly template: ModelInstance;
  readonly count: number;
  readonly addrs: Int32Array;
  /** Each gathered copy's presence word (null: every copy simply there). */
  readonly presence: Float32Array | null;
  readonly jobs: number[];
  main: ScatterPrepareReply | null;
  blob: ScatterPrepareReply | null | 'none';
  /** Copies hidden, shown or removed after its copies were gathered: written into its sets once they are made. */
  readonly late: ScatterCopyChange[];
}

interface Group {
  readonly key: string;
  readonly root: THREE.Group;
  /** Rules whose sets are made again (once the group's cells are read and its models ready). */
  readonly dirty: Set<string>;
  /** Rules dropped from the source: their sets go at the next update. */
  stale: boolean;
  /** Per rule: the generation of its latest preparation, and the one under way. */
  readonly gens: Map<string, number>;
  readonly builds: Map<string, Build>;
  shown: boolean;
  sets: RuleSet[];
}

interface Source {
  readonly id: string;
  rules: readonly ScatterRule[];
  rulesKey: string;
  /** How its copies draw past the detail ring (null: as their rules and models say). */
  band: ScatterBand | null;
  origin: [number, number, number];
  hidden: boolean;
  readonly cells: Map<string, Cell>;
  readonly groups: Map<string, Group>;
  /** The world box of a cell key ("x,z"). */
  cellSize: number;
}

const groupKeyOf = (src: Source, key: string): string => {
  const [x, z] = key.split(',').map(Number) as [number, number];
  const per = Math.max(1, Math.floor(SCATTER_GROUP_METRES / src.cellSize));
  return `${Math.floor(x / per)},${Math.floor(z / per)}`;
};

/** A copy's state key within a source: its rule and candidate cell. */
const stateKey = (rule: string, ix: number, iz: number): string => `${rule}\u0000${ix},${iz}`;

export class StoredScatter {
  private readonly sources = new Map<string, Source>();
  /** Copies a game's scripts hid or removed, per source (kept while a source comes and goes). */
  private readonly states = new Map<string, Map<string, 'hidden' | 'removed'>>();
  private port: MeshWorkerPort | null | undefined = undefined;
  private serial = 0;
  /** Jobs out → their group and build. */
  private readonly jobs = new Map<number, { src: Source; g: Group; rule: string; gen: number; kind: 'main' | 'blob' }>();
  /** Builds whose answers are all in, in arrival order. */
  private ready: { src: Source; g: Group; rule: string; gen: number }[] = [];
  private buildMs = 0;
  private buildMsMax = 0;
  private preparedSets = 0;
  private prepareMs = 0;
  private prepareMsMax = 0;
  private disposed = false;

  /** The copies draws' programs built so far, by what three keys them by (program-warmer.ts). */
  private readonly programsBuilt = new Set<string>();

  constructor(private readonly deps: ScatterViewDeps) {}

  /**
   * A source whose copies arrive made (a voxel world's large plants, voxel-plants-draw.ts): its rules, the side of
   * its square cells (m, keyed "x,z" from the world origin) and the cells that changed, each one's copies by rule
   * (null: none there; {@link BandCopies} with presence words), and how they draw past the detail ring (`band`; a
   * change makes every group again). Only the groups holding a changed cell are made again.
   */
  setCells(id: string, rules: readonly ScatterRule[], cellSize: number, cells: Iterable<readonly [string, ScatterCell | null]>, band: ScatterBand | null = null): void {
    const src = this.source(id, rules, [0, 0, 0], cellSize, band);
    if (src === null) return;
    for (const [key, cell] of cells) {
      const c = this.cellOf(src, key);
      if (c.cell === cell) continue;
      c.cell = cell;
      this.touch(src, c);
    }
  }

  setOrigin(id: string, origin: readonly number[]): void {
    const src = this.sources.get(id);
    if (src === undefined) return;
    const at: [number, number, number] = [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0];
    if (at.every((v, i) => v === src.origin[i])) return;
    src.origin = at;
    for (const g of src.groups.values()) {
      this.show(g, false);
      g.root.position.set(...at);
      g.root.updateMatrixWorld(true);
      this.show(g, !src.hidden);
    }
    if (this.casts(src)) this.deps.shapeChanged?.();
  }

  setHidden(id: string, hidden: boolean): void {
    const src = this.sources.get(id);
    if (src === undefined || src.hidden === hidden) return;
    src.hidden = hidden;
    for (const g of src.groups.values()) this.show(g, !hidden && g.sets.length > 0);
    if (this.casts(src)) this.deps.shapeChanged?.();
  }

  remove(id: string): void {
    const src = this.sources.get(id);
    if (src === undefined) return;
    for (const g of src.groups.values()) this.dropGroup(g);
    if (this.casts(src)) this.deps.shapeChanged?.();
    this.sources.delete(id);
  }

  ids(): string[] {
    return [...this.sources.keys()];
  }

  /**
   * Copies a game's scripts hid, showed or removed: a hidden copy shrinks to
   * nothing in its set (shown: back at its place), a removed one (or one
   * back from removal, a new run) has its group's set made again.
   */
  setCopyStates(changes: readonly ScatterCopyChange[]): void {
    const now: ScatterCopyChange[] = [];
    for (const c of changes) {
      let states = this.states.get(c.entityId);
      if (states === undefined) this.states.set(c.entityId, (states = new Map()));
      const k = stateKey(c.rule, c.cell[0], c.cell[1]);
      const was = states.get(k) ?? 'shown';
      if (c.state === 'shown') states.delete(k);
      else states.set(k, c.state);
      const src = this.sources.get(c.entityId);
      if (src === undefined || was === c.state) continue;
      const cell = src.cells.get(c.key);
      if (cell === undefined) continue;
      const g = src.groups.get(cell.group);
      if (g === undefined) continue;
      // Back from removal (a new run): the drawn set left it out, so it is made again with it.
      if (was === 'removed') {
        this.markDirty(g, c.rule);
        continue;
      }
      // A set being prepared or made from copies gathered before this change: written into it once it is made.
      g.builds.get(c.rule)?.late.push(c);
      now.push(c);
    }
    if (this.writeStates(now)) this.deps.shapeChanged?.();
    if (changes.length > 0) this.deps.changed?.();
  }

  /**
   * Hidden, shown and removed copies written in place into the drawn sets
   * (a hidden or removed copy shrunk to nothing, a shown one back at its
   * place); returns whether a set
   * that casts into the static shadow map changed.
   */
  private writeStates(changes: readonly ScatterCopyChange[]): boolean {
    /** Per set, its copies to write again: index → transform. */
    const writes = new Map<RuleSet, { index: number; transform: number[] }[]>();
    for (const c of changes) {
      const src = this.sources.get(c.entityId);
      const cell = src?.cells.get(c.key);
      const g = cell !== undefined ? src!.groups.get(cell.group) : undefined;
      if (src === undefined || cell === undefined || g === undefined) continue;
      const original = this.copyOf(cell, c.rule, c.cell[0], c.cell[1]);
      if (original === null) continue;
      const gone = c.state !== 'shown';
      const rule = src.rules.find((r) => r.id === c.rule);
      for (const set of g.sets) {
        if (set.rule !== c.rule) continue;
        const index = indexOfAddress(set.addrs, c.cell[0], c.cell[1]);
        if (index < 0) continue;
        const t = Array.from(original);
        if (gone) t[7] = t[8] = t[9] = 0;
        else if (set.blob && rule?.blobShadow !== undefined) t.splice(0, INSTANCE_FLOATS, ...blobCopies(original, 1, rule.blobShadow));
        let w = writes.get(set);
        if (w === undefined) writes.set(set, (w = []));
        w.push({ index, transform: t });
      }
    }
    let casts = false;
    for (const [set, list] of writes) {
      set.built.setCopies(list);
      casts ||= set.casts;
    }
    return casts;
  }

  /**
   * Prepare the sets of the groups that changed (on the worker) and make
   * those prepared within the frame's time. Call once a frame. Returns
   * whether anything was built.
   */
  update(view: CullView | null = null): boolean {
    if (this.disposed) return false;
    const start = performance.now();
    // A step of a model's impostor bake (before the frame's draw: it draws with the page's renderer); the atlases of
    // models no rule asks an impostor of any more, and no set draws, are let go first.
    threadProfiler.begin(IMPOSTOR_BAKE_SPAN);
    let built = this.deps.impostors?.update((assetId, piece) => this.wantsImpostor(assetId, piece)) ?? false;
    threadProfiler.end(IMPOSTOR_BAKE_SPAN);
    let casts = false;
    for (const src of this.sources.values()) {
      for (const g of src.groups.values()) {
        if (g.stale) {
          // Sets of rules no longer listed go now.
          g.stale = false;
          const ids = new Set(src.rules.map((r) => r.id));
          if (g.sets.some((x) => !ids.has(x.rule))) {
            casts ||= this.replaceRule(src, g, (rule) => !ids.has(rule), null);
            built = true;
          }
          for (const r of [...g.builds.keys()]) if (!ids.has(r)) g.builds.delete(r);
        }
        if (g.dirty.size === 0 || !this.groupReady(src)) continue;
        const rules = [...g.dirty];
        g.dirty.clear();
        for (const id of rules) {
          const rule = src.rules.find((r) => r.id === id);
          if (rule !== undefined) this.prepare(src, g, rule);
        }
      }
    }
    // Make what is prepared, oldest first, within the frame's time for it (at least one set, where it has any).
    const slice = this.ready.length > 0 ? frameArbiter.grant('scatterBuild') : 0;
    if (slice > 0) {
      const from = performance.now();
      let made = false;
      while (this.ready.length > 0 && !(made && performance.now() - from >= slice)) {
        const r = this.ready.shift()!;
        const done = this.make(r.src, r.g, r.rule, r.gen);
        if (done === null) continue;
        casts ||= done;
        made = true;
      }
      built ||= made;
      frameArbiter.took('scatterBuild', performance.now() - from);
    }
    this.buildMs = performance.now() - start;
    if (built) {
      this.buildMsMax = Math.max(this.buildMsMax, this.buildMs);
      if (casts) this.deps.shapeChanged?.();
      this.deps.changed?.();
    }
    // Answers still to come or to make: another frame.
    if (this.jobs.size > 0 || this.ready.length > 0) this.deps.changed?.();
    return built;
  }

  diagnostics(): StoredScatterDiagnostics {
    let cells = 0;
    let groups = 0;
    let sets = 0;
    let copies = 0;
    let bytes = 0;
    let pending = 0;
    const byLevel: number[] = [];
    const byRule: Record<string, InstanceSetStats> = {};
    let inView = 0;
    let culled = 0;
    let thinned = 0;
    for (const src of this.sources.values()) {
      for (const c of src.cells.values()) {
        if (c.cell !== null) cells += 1;
        bytes += scatterCellBytes(c.cell);
      }
      for (const g of src.groups.values()) {
        groups += 1;
        if (g.dirty.size > 0 || g.builds.size > 0) pending += 1;
        for (const s of g.sets) {
          sets += 1;
          const st = s.built.stats();
          copies += st.copies;
          inView += st.inView;
          culled += st.culled;
          thinned += st.thinned;
          st.byLevel.forEach((v, l) => (byLevel[l] = (byLevel[l] ?? 0) + v));
          const k = s.blob ? `${s.rule}~blob` : s.rule;
          byRule[k] = addStats(byRule[k], st);
        }
      }
    }
    let hidden = 0;
    let removed = 0;
    for (const m of this.states.values()) for (const s of m.values()) if (s === 'hidden') hidden += 1;
    else removed += 1;
    const r2 = (v: number): number => Math.round(v * 100) / 100;
    return {
      sources: this.sources.size,
      cells,
      groups,
      sets,
      copies,
      bytes,
      pending,
      preparing: this.jobs.size,
      prepared: this.ready.length,
      preparedSets: this.preparedSets,
      prepareMsMean: this.preparedSets > 0 ? r2(this.prepareMs / this.preparedSets) : 0,
      prepareMsMax: r2(this.prepareMsMax),
      onWorker: this.port !== null && this.port !== undefined,
      buildMs: r2(this.buildMs),
      buildMsMax: r2(this.buildMsMax),
      hidden,
      removed,
      instances: { copies, inView, byLevel, culled, thinned },
      byRule,
    };
  }

  /** The built sets' chunk meshes (picking, tests). */
  meshes(): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    for (const src of this.sources.values()) for (const g of src.groups.values()) for (const s of g.sets) out.push(...s.built.drawMeshes);
    return out;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const id of [...this.sources.keys()]) this.remove(id);
    this.port?.terminate();
    this.port = null;
  }

  // ---- internals ------------------------------------------------------------------------

  /** The source of `id`, made or updated (its rules changed: every group is built again). Null: it has no rules and none was drawn. */
  private source(id: string, rules: readonly ScatterRule[], origin: readonly number[], cellSize: number, band: ScatterBand | null = null): Source | null {
    let src = this.sources.get(id);
    if (src === undefined && rules.length === 0) return null;
    // The band is part of how every set of the source is made: a change makes them again, as a rule's does.
    const key = JSON.stringify([rules, band]);
    if (src === undefined) {
      src = { id, rules, rulesKey: key, band, origin: [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0], hidden: false, cells: new Map(), groups: new Map(), cellSize };
      this.sources.set(id, src);
      return src;
    }
    if (key !== src.rulesKey || cellSize !== src.cellSize) {
      src.rules = rules;
      src.band = band;
      src.rulesKey = key;
      src.cellSize = cellSize;
      for (const g of src.groups.values()) {
        g.stale = true;
        for (const r of rules) this.markDirty(g, r.id);
      }
    }
    this.setOrigin(id, origin);
    return src;
  }

  private cellOf(src: Source, key: string): Cell {
    let c = src.cells.get(key);
    if (c === undefined) {
      c = { cell: null, group: groupKeyOf(src, key) };
      src.cells.set(key, c);
    }
    return c;
  }

  private markDirty(g: Group, rule: string): void {
    g.dirty.add(rule);
    // An answer for the copies before this change is not wanted.
    g.builds.delete(rule);
  }

  private touch(src: Source, c: Cell): void {
    let g = src.groups.get(c.group);
    if (g === undefined) {
      const root = new THREE.Group();
      root.name = `scatter:${src.id}:${c.group}`;
      root.userData[VIEW_OWNER_KEY] = src.id;
      root.position.set(...src.origin);
      root.updateMatrixWorld(true);
      g = { key: c.group, root, dirty: new Set(), stale: false, gens: new Map(), builds: new Map(), shown: false, sets: [] };
      src.groups.set(c.group, g);
    }
    g.stale = true;
    for (const r of src.rules) this.markDirty(g, r.id);
  }

  /** Whether a source's groups can be prepared: every rule's model ready. */
  private groupReady(src: Source): boolean {
    for (const r of src.rules) if (this.deps.template(r.asset.assetId, r.asset.piece, () => this.modelReady(src), r.lod) === null) return false;
    return true;
  }

  /** A model a rule waited for is ready: the source's groups are built (again) with it. */
  private modelReady(src: Source): void {
    for (const g of src.groups.values()) for (const r of src.rules) this.markDirty(g, r.id);
    this.deps.changed?.();
  }

  private casts(src: Source): boolean {
    return src.rules.some((r) => r.castShadow === true);
  }

  /** A rule's set options (the copies' with their impostor and near shadows and the source's band, and the blobs'). */
  private options(rule: ScatterRule, blob: boolean, impostor: THREE.Mesh | null = null, band: ScatterBand | null = null, presence: Float32Array | null = null): GpuCopySetOptions {
    const tuning = this.deps.tuning !== undefined ? { tuning: this.deps.tuning } : {};
    if (blob) return { densityDistance: { start: SCATTER_BLOB_DISTANCE * COVER_FADE_START, end: SCATTER_BLOB_DISTANCE, min: 0 }, ...tuning };
    const far = impostor !== null && rule.impostorSize !== undefined ? { impostor: { mesh: impostor, size: rule.impostorSize } } : {};
    // A rule that casts near the camera only: its copies there cast into the moving shadow map, the rest never.
    const near = rule.castShadow === true && rule.shadowDistance !== undefined ? { shadowDistance: rule.shadowDistance } : {};
    const bend = rule.bendAway !== undefined ? { bendAway: rule.bendAway } : {};
    const banded = band === null ? {} : { keepLastLevel: true, ...(band.end !== null ? { end: band.end } : {}) };
    const fading = presence !== null ? { presence } : {};
    return { density: instanceDensityOf(rule), lodPerCopy: rule.lodPerCopy ?? true, ...far, ...near, ...bend, ...banded, ...fading, ...tuning };
  }

  /** Gather a rule's copies in a group (hidden ones shrunk to nothing, removed ones left out) and send them to be prepared. */
  private prepare(src: Source, g: Group, rule: ScatterRule): void {
    const template = this.deps.template(rule.asset.assetId, rule.asset.piece, () => this.modelReady(src), rule.lod);
    if (template === null) {
      g.dirty.add(rule.id);
      return;
    }
    const states = statesOfRule(this.states.get(src.id), rule.id);
    const cells = [...src.cells.values()].filter((c) => c.group === g.key && c.cell !== null);
    let n = 0;
    for (const c of cells) n += (c.cell!.get(rule.id)?.cells.length ?? 0) / 2;
    const floats = new Float32Array(n * INSTANCE_FLOATS);
    const addrs = new Int32Array(n * 2);
    let presence: Float32Array | null = null;
    let k = 0;
    for (const c of cells) {
      const copies = c.cell!.get(rule.id);
      if (copies === undefined) continue;
      for (let i = 0; i < copies.cells.length / 2; i++) {
        const ix = copies.cells[i * 2]!;
        const iz = copies.cells[i * 2 + 1]!;
        const state = states?.get(ix)?.get(iz);
        if (state === 'removed') continue;
        floats.set(copies.copies.subarray(i * INSTANCE_FLOATS, (i + 1) * INSTANCE_FLOATS), k * INSTANCE_FLOATS);
        if (state === 'hidden') floats[k * INSTANCE_FLOATS + 7] = floats[k * INSTANCE_FLOATS + 8] = floats[k * INSTANCE_FLOATS + 9] = 0;
        addrs[k * 2] = ix;
        addrs[k * 2 + 1] = iz;
        const word = (copies as BandCopies).presence?.[i] ?? 0;
        if (word !== 0) (presence ??= new Float32Array(n))[k] = word;
        k += 1;
      }
    }
    const gen = (g.gens.get(rule.id) ?? 0) + 1;
    g.gens.set(rule.id, gen);
    const b: Build = { gen, rule, template, count: k, addrs: addrs.subarray(0, k * 2), presence, jobs: [], main: null, blob: rule.blobShadow !== undefined && k > 0 ? null : 'none', late: [] };
    g.builds.set(rule.id, b);
    if (k === 0) {
      // Nothing left: the old sets go when this "build" is made.
      this.ready.push({ src, g, rule: rule.id, gen });
      return;
    }
    const used = floats.subarray(0, k * INSTANCE_FLOATS);
    const blobs = rule.blobShadow !== undefined ? blobCopies(used, k, rule.blobShadow) : null;
    // Culled in pieces of the rule's chunk size (by place only: a dense group's blocks keep its draws whole).
    const chunking = { chunkSize: rule.chunkSize ?? SCATTER_CHUNK_METERS_DEFAULT, copiesPerChunk: Number.MAX_SAFE_INTEGER };
    this.send(src, g, rule.id, gen, 'main', used.slice(), k, chunking);
    if (blobs !== null) this.send(src, g, rule.id, gen, 'blob', blobs, k, chunking);
  }

  /** A set's copies to its preparer: the worker's, else the page's own (answered at once). */
  private send(src: Source, g: Group, rule: string, gen: number, kind: 'main' | 'blob', floats: Float32Array, count: number, chunking: CopyChunking): void {
    const job = ++this.serial;
    this.jobs.set(job, { src, g, rule, gen, kind });
    g.builds.get(rule)?.jobs.push(job);
    const req: ScatterPrepareRequest = { t: 'scatterPrepare', job, floats, count, chunking };
    const port = this.workerPort();
    if (port !== null) {
      port.post(req, [floats.buffer as ArrayBuffer]);
      return;
    }
    this.received(answerScatterPrepare(req));
  }

  private workerPort(): MeshWorkerPort | null {
    if (this.port === undefined) {
      this.port = this.deps.worker?.() ?? null;
      if (this.port !== null) {
        this.port.listen((raw) => {
          const r = raw as Partial<ScatterPrepareReply> | null;
          if (r?.t === 'scatterPrepared') this.received(r as ScatterPrepareReply);
        });
        this.port.onError((message) => {
          console.warn(`scatter worker: ${message}; sets are prepared on the page instead`);
          this.port?.terminate();
          this.port = null;
          // The answers it owed will not come: prepared again on the page.
          for (const j of this.jobs.values()) this.markDirty(j.g, j.rule);
          this.jobs.clear();
          this.deps.changed?.();
        });
      }
    }
    return this.port;
  }

  private received(r: ScatterPrepareReply): void {
    const j = this.jobs.get(r.job);
    if (j === undefined) return;
    this.jobs.delete(r.job);
    const b = j.g.builds.get(j.rule);
    if (this.disposed || b === undefined || b.gen !== j.gen || this.sources.get(j.src.id) !== j.src) return;
    if (!r.ok) {
      console.warn(`scatter ${j.src.id} ${j.rule}: ${r.message}`);
      j.g.builds.delete(j.rule);
      return;
    }
    this.preparedSets += 1;
    this.prepareMs += r.ms;
    this.prepareMsMax = Math.max(this.prepareMsMax, r.ms);
    if (j.kind === 'main') b.main = r;
    else b.blob = r;
    if (b.main !== null && b.blob !== null) this.ready.push({ src: j.src, g: j.g, rule: j.rule, gen: j.gen });
    this.deps.changed?.();
  }

  /**
   * Make a prepared rule set's draws and put them in place of its old ones (a
   * set with no copies left puts nothing in their place); returns whether
   * what casts into the static shadow map changed (null: the answer was not
   * wanted any more).
   */
  private make(src: Source, g: Group, rule: string, gen: number): boolean | null {
    const b = g.builds.get(rule);
    if (b === undefined || b.gen !== gen || this.sources.get(src.id) !== src || src.groups.get(g.key) !== g) return null;
    // The model changed while it was prepared (reloaded): prepared again.
    if (b.count > 0 && this.deps.template(b.rule.asset.assetId, b.rule.asset.piece, () => this.modelReady(src), b.rule.lod) !== b.template) {
      this.markDirty(g, rule);
      return null;
    }
    g.builds.delete(rule);
    if (b.count === 0 || b.main === null || !b.main.ok) return this.replaceRule(src, g, (r) => r === rule, null);
    const t0 = performance.now();
    const blob = b.blob !== null && b.blob !== 'none' && b.blob.ok ? b.blob : null;
    // Until the model's impostor is baked its far copies draw its meshes; the group is made again once it is.
    const impostor = this.impostorOf(src, b.rule);
    const main = buildGpuCopySet(b.template, b.main.floats, b.count, `scatter:${src.id}:${rule}`, { ...this.options(b.rule, false, impostor, src.band, b.presence), preparedCopies: b.main.prepared });
    const unhold = impostor !== null ? (this.deps.impostors?.hold(impostor) ?? null) : null;
    const blobs = blob !== null ? buildGpuCopySet(blobShadowTemplate(), blob.floats, b.count, `scatter-blob:${src.id}:${rule}`, { ...this.options(b.rule, true), preparedCopies: blob.prepared }) : null;
    let casts = this.replaceRule(src, g, (r) => r === rule, { b, main, blob: blobs, unhold });
    if (this.deps.warm !== undefined) for (const s of [main, blobs]) if (s !== null) this.deps.warm(s.warmDraw(this.programsBuilt));
    // Copies hidden, shown or removed since its copies were gathered.
    casts = this.writeStates(b.late) || casts;
    // What a set cost (the page's share, and the worker's), for measurements.
    const ms = Math.round((performance.now() - t0) * 100) / 100;
    perfMark('tl:scatter:made', { ms, frameMs: ms, frames: 1, swapMs: ms, prepareMs: Math.round(b.main.ms * 100) / 100, copies: b.count });
    return casts;
  }

  /** Drop the sets of the rules `goes` names and put the made sets in (null: none); returns whether what casts into the static shadow map changed. */
  private replaceRule(src: Source, g: Group, goes: (rule: string) => boolean, made: { b: Build; main: GpuCopySetHandle; blob: GpuCopySetHandle | null; unhold: (() => void) | null } | null): boolean {
    const castBefore = g.sets.some((x) => goes(x.rule) && x.casts);
    this.show(g, false);
    for (const x of g.sets) if (goes(x.rule)) this.dropSet(x);
    g.sets = g.sets.filter((x) => !goes(x.rule));
    let castAfter = false;
    if (made !== null) castAfter = this.addSets(g, made.b, made.main, made.blob, made.unhold);
    g.root.updateMatrixWorld(true);
    this.show(g, !src.hidden && g.sets.length > 0);
    return castBefore || castAfter;
  }

  /** A made rule's sets (the model's, and the blobs') into their group; returns whether they cast into the static shadow map. */
  private addSets(g: Group, b: Build, built: GpuCopySetHandle, blobs: GpuCopySetHandle | null, unhold: (() => void) | null): boolean {
    const rule = b.rule;
    // A rule that casts near the camera only casts from its near-shadow draws (the set's own), the rest never.
    const casts = rule.castShadow === true && rule.shadowDistance === undefined;
    for (const m of built.drawMeshes) {
      m.castShadow = casts;
      m.receiveShadow = true;
      if (casts) m.userData[STATIC_CASTER_KEY] = true;
      // A rule's copies fade round see-through subjects unless it opts out (see-through.ts).
      if ((rule as { seeThrough?: unknown }).seeThrough === false) m.userData[SEE_THROUGH_KEY] = false;
    }
    const undress = this.deps.dress?.(built.group, rule.asset.assetId) ?? null;
    g.root.add(built.group);
    g.sets.push({ rule: rule.id, built, casts, undress, unhold, blob: false, addrs: b.addrs });
    if (blobs !== null) {
      // A disc under each copy near the camera, thinning out by distance; it neither casts nor takes shadows.
      for (const m of blobs.meshes) {
        m.castShadow = false;
        m.receiveShadow = false;
      }
      g.root.add(blobs.group);
      g.sets.push({ rule: rule.id, built: blobs, casts: false, undress: null, unhold: null, blob: true, addrs: b.addrs });
    }
    return casts;
  }

  /** A copy's stored transform in a cell (by its rule and candidate cell), or null. */
  private copyOf(c: Cell, rule: string, ix: number, iz: number): Float32Array | null {
    const copies = c.cell?.get(rule);
    if (copies === undefined) return null;
    const i = indexOfAddress(copies.cells, ix, iz);
    return i < 0 ? null : copies.copies.subarray(i * INSTANCE_FLOATS, (i + 1) * INSTANCE_FLOATS);
  }

  private show(g: Group, on: boolean): void {
    if (g.shown === on) return;
    g.shown = on;
    this.deps.place(g.root, on);
  }

  private dropGroup(g: Group): void {
    this.show(g, false);
    for (const s of g.sets) this.dropSet(s);
    g.sets = [];
    g.builds.clear();
    g.dirty.clear();
  }

  /** A set's chunks go before its materials may (a material released with its last user takes the chunks' render objects). */
  private dropSet(s: RuleSet): void {
    s.built.dispose();
    s.undress?.();
    s.unhold?.();
  }

  /** The impostor quad a rule's far copies draw (null: it asks for none, or its model is not baked yet: told once it is). */
  private impostorOf(src: Source, rule: ScatterRule): THREE.Mesh | null {
    if (rule.impostorSize === undefined) return null;
    return this.deps.impostors?.get(rule.asset.assetId, rule.asset.piece, () => this.modelReady(src)) ?? null;
  }

  /** Whether some source's rule asks for the impostor of a model (its atlas is kept while one does). */
  private wantsImpostor(assetId: string, piece: string | undefined): boolean {
    for (const src of this.sources.values()) for (const r of src.rules) if (r.impostorSize !== undefined && r.asset.assetId === assetId && r.asset.piece === piece) return true;
    return false;
  }
}

/**
 * A rule's hidden and removed copies by candidate cell (ix, then iz), from a
 * source's states (null: none): a dense group's tens of thousands of copies
 * are looked up by number, not by a key string each.
 */
function statesOfRule(states: ReadonlyMap<string, 'hidden' | 'removed'> | undefined, rule: string): Map<number, Map<number, 'hidden' | 'removed'>> | null {
  if (states === undefined || states.size === 0) return null;
  const prefix = stateKey(rule, 0, 0).slice(0, rule.length + 1);
  let out: Map<number, Map<number, 'hidden' | 'removed'>> | null = null;
  for (const [k, st] of states) {
    if (!k.startsWith(prefix)) continue;
    const comma = k.indexOf(',', prefix.length);
    const ix = Number(k.slice(prefix.length, comma));
    const iz = Number(k.slice(comma + 1));
    out ??= new Map();
    let row = out.get(ix);
    if (row === undefined) out.set(ix, (row = new Map()));
    row.set(iz, st);
  }
  return out;
}

/** The index of candidate cell (ix, iz) in a list of cell pairs (-1: not there). */
function indexOfAddress(cells: Int32Array, ix: number, iz: number): number {
  for (let i = 0; i < cells.length; i += 2) if (cells[i] === ix && cells[i + 1] === iz) return i / 2;
  return -1;
}
