/**
 * A project's layered worlds as the backend serves them: a change of a
 * world's stack (its layer files and the stack's entries written in one
 * staged write, then compiled from the changed layer up), the Scene view's
 * camera the compile works nearest, the selected layer whose cache is kept,
 * and a settle that waits for the compile. The compile itself is the runner
 * (voxel-layer-runner.ts), the one writer of a layered world's grid.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { BiomeProbe, CellBox } from '@thirdlight/voxel';
import { sha256HexNative } from './digest';
import { adoptWorld, type LayerAdopted, type WorldMedia } from './voxel-layer-adopt';
import { LayerCompiler, type LayerCompiled, type LayerRunnerStats } from './voxel-layer-runner';
import { LAYER_TRASH_SEGMENTS } from './voxel-layer-files';
import { runLayerTaskHere, type FarCacheJobs } from './voxel-far-jobs';
import { LayerStrokes, type LayerStoreSave } from './voxel-layer-strokes';
import { LayerColumnStrokes } from './voxel-layer-column-strokes';
import type { StackSplines } from './voxel-layer-keys';
import { LayerSplines } from './voxel-layer-splines';
import type { WaterWorld } from './voxel-water';
import type { LayerMediaZones, MediaTailWrites } from './voxel-layer-media';
import type { WaterTableSpec } from './voxel-water-table';
import { layerBiomesOf, layerFolder, type VoxelLayer } from './voxel-world-layers';
import { changedRefusal, queued } from './voxel-world-open';
import type { StagedFile, StagedOutcome } from './voxel-world-files';
import { LAYER_COMPILE_OP, NO_CELLS, NO_STROKE, refuse, type OpenWorld, type VoxelCommandApplied, type VoxelCommandResult, type VoxelWaterAnswer, type VoxelWorldError, type VoxelWorldsOptions, worldKey } from './voxel-world-answers';

/** What the layers ask of the voxel worlds that own the open worlds. */
export interface LayerWorldsHost {
  readonly opts: VoxelWorldsOptions;
  readonly farJobs: FarCacheJobs;
  load(projectId: string, name: string): Promise<OpenWorld | { ok: false; error: VoxelWorldError }>;
  /** The files someone else changed since this process read them (empty: none), or why the world cannot be read. */
  refresh(w: OpenWorld): Promise<string[] | { ok: false; error: VoxelWorldError }>;
  /** The world's staged write: its grids' edited chunks, `layerFiles`, the layer stores' saves and the next manifest. */
  save(w: OpenWorld, layerFiles?: readonly StagedFile[], layerParts?: readonly LayerStoreSave[]): { ok: true; tags: Map<string, string | null> } | Exclude<StagedOutcome, { ok: true }>;
  /** The next stroke id of this process. */
  nextStroke(): number;
  /** The world as its water reads it (its placed structure grids). */
  waterWorld(w: OpenWorld): Promise<WaterWorld>;
  /** The world's water table as its scenes set it (null: none). */
  waterTable(w: OpenWorld): WaterTableSpec | null;
  /** The world's water and fog bodies as its scenes hold them now, and the world as the water reads it. */
  media(w: OpenWorld): Promise<WorldMedia>;
  /** The far follow of changed world chunks, as after a stroke (`before`: the world's revision before the change; `batch`: a compile batch's, gathered by the far follow's batch rule). */
  farAfter(w: OpenWorld, before: number, chunks: ReadonlyArray<readonly [number, number, number]>, batch?: boolean): Promise<VoxelCommandApplied['far']>;
  /** Builds the world's gathered far changes now (its compile settled). */
  farFlush(w: OpenWorld): void;
  /** The splines the project's scenes write into the world now, in their objects' id order (the spline layer's source). */
  splines(w: OpenWorld): StackSplines;
  /** The project's worlds this process has open now. */
  openOf(projectId: string): OpenWorld[];
  /** Where the world's bodies keep their media through a compile (null: none). */
  mediaZones(w: OpenWorld): LayerMediaZones | null;
  /** The media tail over the columns a compile moved, written into the world grid in memory (null: no body met). */
  tail(w: OpenWorld, box: CellBox): Promise<MediaTailWrites | null>;
  /** The chunks of the sea's rows in the chunk columns a write of `chunks` flipped against the sea's mask (none: no sea, or none flipped). */
  seaFlips(w: OpenWorld, chunks: ReadonlyArray<readonly [number, number, number]>): Array<readonly [number, number, number]>;
  /** The media side of those chunks: their box and the parts the sea feeds. */
  seaSide(w: OpenWorld, chunks: ReadonlyArray<readonly [number, number, number]>): VoxelWaterAnswer;
}

/** A change of a world's stack: its layer files (null: the file goes), the stack's entries (absent: as they are), and the boxes it changed from layer `from` (its place in the stack) up. */
export interface LayerChange {
  readonly layers?: readonly VoxelLayer[];
  readonly nextLayer?: number;
  readonly files?: ReadonlyArray<{ readonly layer: number; readonly name: string; readonly bytes: Uint8Array | null }>;
  readonly from: number;
  readonly boxes: readonly CellBox[];
}

/** A world's stack as the editor's Layers panel reads it, and how far its compile is. */
export interface LayerStackView {
  readonly ok: true;
  readonly world: string;
  /** Bottom to top (null: the world is no stack yet, its region files its only layer). */
  readonly layers: readonly VoxelLayer[] | null;
  /** Chunk columns waiting or in flight, the regions they lie in, and those within the ring round the camera. */
  readonly pending: { readonly columns: number; readonly regions: number; readonly ring: number };
}

/** What a world's biome layer does at one column (the Rules rail's probe): the biome resources its ids name, and the fold's choice read back. */
export interface BiomeProbeView {
  readonly ok: true;
  readonly world: string;
  /** The biome layer read (null: the world has no biome layer on). */
  readonly layer: number | null;
  readonly x: number;
  readonly z: number;
  /** The biome resource the column's own sample names, and the one the border blend gave the column (null: none). */
  readonly own: string | null;
  readonly biome: string | null;
  readonly probe: BiomeProbe | null;
}

/** A compile's answer: what it wrote now, and the columns left queued for the runner. */
export type LayerCompileAnswer = VoxelCommandApplied & { readonly layers: { readonly queued: number } };

export class VoxelWorldLayers {
  /** The compile of layered worlds: the one writer of their world grids. */
  readonly compiler: LayerCompiler;
  /** Strokes into sculpt layers and layer ops (voxel-layer-strokes.ts). */
  readonly strokes: LayerStrokes;
  /** Column strokes into height and paint layers and their masks (voxel-layer-column-strokes.ts). */
  readonly columns: LayerColumnStrokes;
  /** The splines' changes of layered worlds (voxel-layer-splines.ts). */
  readonly splines: LayerSplines;

  /** This process's folder for deleted layers (its undo line is its own), and the projects whose older folders went. */
  private readonly token = randomBytes(8).toString('hex');
  private readonly swept = new Set<string>();
  private asideNext = 1;

  constructor(private readonly host: LayerWorldsHost) {
    const why = (out: Exclude<StagedOutcome, { ok: true }>): string => (out.kind === 'external' ? `changed on disk outside this backend: ${out.changed.join(', ')}` : out.why);
    this.compiler = new LayerCompiler(
      {
        queued: (w, fn, holder) => queued(w, fn, holder),
        save: (w) => {
          const out = host.save(w);
          return out.ok ? out : { ok: false, why: why(out) };
        },
        landed: async (w, c) => {
          const answer = await this.answer(w, c, { before: c.before, revision: c.revision, queued: 0, batch: true });
          // The compile's last batch: nothing more joins the far batch gathered.
          if (this.compiler.pending(w).columns === 0) host.farFlush(w);
          host.opts.onLayersCompiled?.(w.projectId, answer);
        },
        run: (task) => (host.farJobs.layers ?? runLayerTaskHere)(task),
        threads: host.farJobs.layerThreads ?? 1,
        projectDir: (projectId) => host.opts.projectDir(projectId),
        splines: (w) => host.splines(w),
        biomes: (w) => layerBiomesOf(host.opts.content?.(w.projectId)),
        mediaZones: (w) => host.mediaZones(w),
        tail: (w, box) => host.tail(w, box),
        seaFlips: (w, chunks) => host.seaFlips(w, chunks),
      },
      { ...(host.opts.layerCacheBudgetBytes !== undefined ? { cacheBudgetBytes: host.opts.layerCacheBudgetBytes } : {}) },
    );
    this.strokes = new LayerStrokes({
      compiler: this.compiler,
      ...(host.opts.residentBytes !== undefined ? { residentBytes: host.opts.residentBytes } : {}),
      save: (w, files, parts) => host.save(w, files, parts),
      nextStroke: () => host.nextStroke(),
      waterWorld: (w) => host.waterWorld(w),
      waterTable: (w) => host.waterTable(w),
      farAfter: (w, before, chunks, batch) => host.farAfter(w, before, chunks, batch),
      seaSide: (w, chunks) => host.seaSide(w, chunks),
      adopt: async (w) => {
        const out = await this.adoptHere(w);
        return out.ok ? null : out;
      },
      splines: (w) => host.splines(w),
      biomes: (w) => layerBiomesOf(host.opts.content?.(w.projectId)),
      aside: (w, layer) => this.asidePath(w, layer),
    });
    this.columns = new LayerColumnStrokes({ compiler: this.compiler, strokes: this.strokes, save: (w, files) => host.save(w, files), nextStroke: () => host.nextStroke(), splines: (w) => host.splines(w), biomes: (w) => layerBiomesOf(host.opts.content?.(w.projectId)) });
    this.splines = new LayerSplines({ compiler: this.compiler, strokes: this.strokes, nextStroke: () => host.nextStroke() });
  }

  /** A new place for a deleted layer's folder, in this process's trash folder (older processes' removed once). */
  private asidePath(w: OpenWorld, layer: number): string | null {
    const projectDir = this.host.opts.projectDir(w.projectId);
    if (projectDir === null) return null;
    const root = join(projectDir, ...LAYER_TRASH_SEGMENTS);
    if (!this.swept.has(projectDir)) {
      this.swept.add(projectDir);
      if (existsSync(root)) for (const d of readdirSync(root)) if (d !== this.token) rmSync(join(root, d), { recursive: true, force: true });
    }
    return join(root, this.token, `${this.asideNext++}-${w.name}-${layer}`);
  }

  /**
   * A compile's answer: the chunks it wrote between revisions `before` and `revision`, followed as a stroke's are (the
   * far follow; `batch`: a batch's, by the batch rule), and the columns left queued.
   */
  private async answer(w: OpenWorld, c: LayerCompiled | null, o: { readonly before: number; readonly revision: number; readonly queued: number; readonly batch: boolean }): Promise<LayerCompileAnswer> {
    const chunks = c?.chunks ?? [];
    // A change that wrote no chunk moved the world's revision all the same: the far follow is told, none gathered, so
    // the batches that follow build on the cache as it was, not find it stale.
    const far = await this.host.farAfter(w, o.before, chunks, o.batch || chunks.length === 0);
    return { ok: true, op: LAYER_COMPILE_OP, requestId: null, world: w.name, before: o.before, revision: o.revision, far, cells: c?.cells ?? 0, chunks, ...(c !== null && c.sea.length > 0 ? { water: this.host.seaSide(w, c.sea) } : {}), box: c?.box ?? NO_CELLS, parts: c?.parts ?? 0, materialSwaps: c?.materialSwaps ?? [], files: c?.files ?? [], undoable: w.history.length, redoable: w.redo.length, stroke: NO_STROKE, duplicated: false, ms: { apply: 0, save: 0 }, layers: { queued: o.queued } };
  }

  /**
   * A change of a layered world's stack, in its queue: the layer files given written with the stack's entries in one
   * staged write (the world's next revision), then the change's boxes compiled: inside this call when small, else
   * queued (the answer's `layers.queued`). A crash between the two leaves the compiled keys behind the stack: the
   * next open compiles those regions again.
   */
  async change(projectId: string, world: string, change: LayerChange): Promise<VoxelCommandResult> {
    const w = await this.host.load(projectId, world);
    if ('ok' in w) return w;
    return queued(w, async () => {
      const fresh = await this.host.refresh(w);
      if (!Array.isArray(fresh)) return fresh;
      if (fresh.length > 0) return changedRefusal(w, fresh);
      if (w.manifest.layers === undefined && change.layers === undefined) return refuse('layer_not_found', 'conflict', `voxel world ${w.name} is not a layer stack`);
      const files = change.files ?? [];
      const before = w.manifest.revision;
      if (files.length > 0 || change.layers !== undefined) {
        const was = w.manifest;
        if (change.layers !== undefined) w.manifest = { ...w.manifest, layers: change.layers, nextLayer: change.nextLayer ?? w.manifest.nextLayer ?? 1 };
        const staged = files.flatMap((f) => {
          if (f.bytes === null) return [];
          const dir = join(w.dir, layerFolder(f.layer));
          mkdirSync(dir, { recursive: true });
          let expect: string | null = null;
          try {
            expect = sha256HexNative(readFileSync(join(dir, f.name)));
          } catch {
            expect = null;
          }
          return [{ dir, name: f.name, bytes: f.bytes, expect }];
        });
        const saved = this.host.save(w, staged);
        if (!saved.ok) {
          // The manifest not written: the stack is as it was.
          if (w.manifest.revision === was.revision) w.manifest = was;
          return refuse('write_failed', 'internal', `voxel world ${w.name}: ${saved.kind === 'external' ? `changed on disk: ${saved.changed.join(', ')}` : saved.why}`);
        }
        for (const f of files) if (f.bytes === null) rmSync(join(w.dir, layerFolder(f.layer), f.name), { force: true });
      }
      const out = await this.compiler.change(w, change.from, change.boxes);
      return this.answer(w, out.compiled, { before, revision: w.manifest.revision, queued: out.queued, batch: false });
    });
  }

  /**
   * Makes a world without layers a stack (the first layer op on it): its region files the base and the compiled result
   * at once, what its splines and bodies wrote taken out of the base. Cells changed by hand over a spline are answered
   * as misfits and go to Problems.
   */
  async adopt(projectId: string, world: string): Promise<LayerAdopted | { ok: false; error: VoxelWorldError }> {
    const w = await this.host.load(projectId, world);
    if ('ok' in w) return w;
    return queued(w, async () => {
      const fresh = await this.host.refresh(w);
      if (!Array.isArray(fresh)) return fresh;
      if (fresh.length > 0) return changedRefusal(w, fresh);
      return this.adoptHere(w);
    });
  }

  /** {@link adopt} inside the world's queue, after its checks. */
  private async adoptHere(w: OpenWorld): Promise<LayerAdopted | { ok: false; error: VoxelWorldError }> {
    const before = w.manifest.revision;
    const out = await adoptWorld(w, { media: (x) => this.host.media(x), save: (x) => this.host.save(x), splines: (x) => this.host.splines(x) });
    if (!out.ok) return out;
    this.compiler.stop(worldKey(w));
    this.compiler.opened(w);
    // The world moved on a revision and no cell of it changed: its far cache does too.
    void this.host.farAfter(w, before, [], true);
    if (out.misfits.length > 0) this.host.opts.onLayerMisfits?.(w.projectId, w.name, out.misfits);
    return out;
  }

  /**
   * Biome resources of a project changed (made, edited, deleted, or a step of one): in its open layered worlds the
   * region columns that read one of them (found from their biome grids' headers) are queued, inside each world's
   * queue. Returns the region columns queued.
   */
  async biomesChanged(projectId: string, biomeIds: readonly string[]): Promise<number> {
    let n = 0;
    for (const w of this.host.openOf(projectId)) n += await queued(w, () => Promise.resolve(this.compiler.biomesChanged(w, biomeIds)));
    return n;
  }

  /**
   * What a world's biome layer (`layer`, else its topmost one switched on) does at world column (x, z): the biome the
   * column takes, the rule that won and why the earlier ones did not, read on the composite below the layer by a fold
   * job (on the far threads when the backend has them). Reads only.
   */
  async probe(projectId: string, world: string, x: number, z: number, layer?: number): Promise<BiomeProbeView | { ok: false; error: VoxelWorldError }> {
    const w = await this.host.load(projectId, world);
    if ('ok' in w) return w;
    return queued(w, async (): Promise<BiomeProbeView | { ok: false; error: VoxelWorldError }> => {
      const fresh = await this.host.refresh(w);
      if (!Array.isArray(fresh)) return fresh;
      const layers = w.manifest.layers ?? [];
      const l = layer !== undefined ? layers.find((x2) => x2.id === layer) : [...layers].reverse().find((x2) => x2.kind === 'biome' && x2.on);
      if (layer !== undefined && l === undefined) return refuse('layer_not_found', 'not_found', `the world has no layer ${layer}`, '/layer');
      if (l === undefined) return { ok: true, world: w.name, layer: null, x, z, own: null, biome: null, probe: null };
      if (l.kind !== 'biome') return refuse('layer_wrong_kind', 'validation', `layer ${l.id} (${l.name}) is a ${l.kind} layer: the probe reads a biome layer`, '/layer');
      const biomes = layerBiomesOf(this.host.opts.content?.(w.projectId));
      const splines = layers.some((x2) => x2.kind === 'spline' && x2.on) ? this.host.splines(w).map((s) => s.definition) : [];
      const m = w.manifest;
      const r = await (this.host.farJobs.layers ?? runLayerTaskHere)({ kind: 'probe', worldDir: w.dir, world: { worldId: m.worldId, edge: m.edge, layout: m.layout, footprint: m.footprint }, layers, layer: l.id, x, z, splines, biomes });
      if (r.kind !== 'probe') throw new Error('a probe job answered another kind');
      const named = (id: number): string | null => l.settings.biomes.find((b) => b.id === id)?.biome ?? null;
      return { ok: true, world: w.name, layer: l.id, x, z, own: named(r.probe.own), biome: named(r.probe.id), probe: r.probe };
    });
  }

  /** The Scene view's camera over a world (world cells [x, z]; null: none): its layers compile nearest it first. */
  async focus(projectId: string, world: string, at: readonly [number, number] | null): Promise<void> {
    const w = await this.host.load(projectId, world);
    if (!('ok' in w)) this.compiler.focus(w, at);
  }

  /** The layer selected in a world (its cache below kept; null: none). */
  async select(projectId: string, world: string, layer: number | null): Promise<void> {
    const w = await this.host.load(projectId, world);
    if (!('ok' in w)) await queued(w, () => Promise.resolve(this.compiler.select(w, layer)));
  }

  /**
   * Resolves once the ring round the compile's focus (the Scene view's camera) is compiled with its media tail: what
   * a Play reads first. Answers what is still compiling elsewhere (null: no such world; nothing for a world without
   * layers).
   */
  async startRingReady(projectId: string, world: string): Promise<{ columns: number; regions: number } | null> {
    const w = await this.host.load(projectId, world);
    if ('ok' in w) return null;
    if (w.manifest.layers === undefined) return { columns: 0, regions: 0 };
    await queued(w, () => Promise.resolve());
    return this.compiler.ringSettled(w);
  }

  /** A world's stack and its compile's progress, as the Layers panel shows them (or why the world cannot be read). */
  async stack(projectId: string, world: string): Promise<LayerStackView | { ok: false; error: VoxelWorldError }> {
    const w = await this.host.load(projectId, world);
    if ('ok' in w) return w;
    return queued(w, async () => {
      const fresh = await this.host.refresh(w);
      if (!Array.isArray(fresh)) return fresh;
      return { ok: true, world: w.name, layers: w.manifest.layers ?? null, pending: { ...this.compiler.pending(w), ring: this.compiler.ringPendingOf(w) } };
    });
  }

  /** A world's columns waiting or in flight and the regions they lie in, now (null: no such world). */
  async pending(projectId: string, world: string): Promise<{ columns: number; regions: number } | null> {
    const w = await this.host.load(projectId, world);
    if ('ok' in w) return null;
    return this.compiler.pending(w);
  }

  /** Resolves once a world's compile has written every queued column and its keys; its counts (null: no such world). */
  async settled(projectId: string, world: string): Promise<{ stats: LayerRunnerStats | null; pending: { columns: number; regions: number } } | null> {
    const w = await this.host.load(projectId, world);
    if ('ok' in w) return null;
    await queued(w, () => Promise.resolve());
    await this.compiler.settled(w);
    return { stats: this.compiler.stats(w), pending: this.compiler.pending(w) };
  }
}
