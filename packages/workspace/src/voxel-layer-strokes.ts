/**
 * Hand edits of a layered world: a voxel stroke (`editVoxels`, any kind, the
 * water table's preview with it, and the kit test scene) lands on a sculpt
 * layer, never on the world grid, which only the compile writes.
 *
 * The stroke is applied by the same `applyEdit` to a view of the composite at
 * its layer: the layers under it and the layer itself, folded over the chunks
 * the stroke can touch, as the compile folds them. Every cell the stroke
 * changed in the view goes into the layer's stores: a cell left as something
 * into its cells store (its whole value: a paint or a smooth freezes the cell
 * whole), a cell left air into its dug store, each cleared from the other.
 * The layer's files and the manifest naming them are one staged write; then
 * the compile writes the world grid from the layer up, inside the command
 * when the change is small, else in batches after it.
 *
 * Its undo is two records under one step (the cells store's chunks and the
 * dug store's, as they were), the undo store as every stroke's; an undo or a
 * redo writes them back and compiles the same boxes again.
 *
 * A layer op (`addVoxelLayer`) is a step of the world too: its record holds
 * the stack before and after. A world that is no stack yet is made one first
 * (voxel-layer-adopt.ts); its undo takes the layer out again, never the stack.
 */
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BIOME_ID_MAX, canonicalGroupSeed, canonicalMaterialGroups, CellSet, MaterialGroupError, type MaterialGroup, type MaterialGroups, SPLINE_WRITER, chunkUndos, editBoxes, editChunks, EditCommandError, EditRefused, editLayerOf, isLayerKind, isManualLayerKind, LAYER_DUG_VALUE, LAYER_KIND_TABLE, parseRegionFileName, WORLD_CELL_MAX_Y, WORLD_CELL_MIN_Y, WORLD_GRID_ID, type CellBox, type ChunkCoord, type ChunkUndo, type VoxelEditCommand } from '@thirdlight/voxel';
import { compiledLayers, keyXZ, layerFileRegion, stackRegions, type StackSplines } from './voxel-layer-keys';
import { ChunkCodec, foldLayerView, LayerKindNotBuilt, type LayerBiomes } from './voxel-layer-column';
import type { LayerCompiler, LayerCompiled } from './voxel-layer-runner';
import { fillTableDug, tableGround, type WaterTableSpec } from './voxel-water-table';
import type { WaterWorld } from './voxel-water';
import { writeKitTestScene } from './voxel-kit-scene-write';
import { RegionWorld, type PreparedSave, type StagedFile, type StagedOutcome } from './voxel-world-files';
import { BIOME_LAYER_NAME, biomeLayerPlace, emptyBiomeSettings, GROUPS_LAYER_NAME, LAYER_NAME_MAX, layerFolder, PAINT_LAYER_DEPTH_M, topPlace, withBiomes, type VoxelLayer } from './voxel-world-layers';
import { layersOver } from './voxel-layer-over';
import { worldOptions } from './voxel-world-manifest';
import { changedRefusal } from './voxel-world-open';
import { ANSWERS_KEPT, NO_CELLS, refuse, type HistoryEntry, type LayerAside, type LayerStack, type OpenWorld, type VoxelCommandApplied, type VoxelCommandResult, type VoxelStepDirection, type VoxelWaterAnswer, type VoxelWorldError } from './voxel-world-answers';

/** A layer store's prepared saves, written with the world's staged write. */
export interface LayerStoreSave {
  readonly world: RegionWorld;
  readonly prepared: readonly PreparedSave[];
}

/** What a layered world's strokes ask of the voxel worlds. */
export interface LayerStrokeHost {
  readonly compiler: LayerCompiler;
  readonly residentBytes?: number;
  /** The world's staged write: its next manifest, with the layer stores' saves. */
  save(w: OpenWorld, layerFiles?: readonly StagedFile[], layerParts?: readonly LayerStoreSave[]): { ok: true; tags: Map<string, string | null> } | Exclude<StagedOutcome, { ok: true }>;
  /** The next stroke id of this process. */
  nextStroke(): number;
  /** The world as its water reads it (its placed structure grids). */
  waterWorld(w: OpenWorld): Promise<WaterWorld>;
  /** The world's water table (null: none). */
  waterTable(w: OpenWorld): WaterTableSpec | null;
  /** The far follow of compiled chunks, as after a stroke (`before`: the world's revision before the change). */
  farAfter(w: OpenWorld, before: number, chunks: ReadonlyArray<readonly [number, number, number]>, batch?: boolean): Promise<VoxelCommandApplied['far']>;
  /** The media side of the sea's chunks a compile moved: their box and the parts the sea feeds. */
  seaSide(w: OpenWorld, chunks: ReadonlyArray<readonly [number, number, number]>): VoxelWaterAnswer;
  /** Makes a world without layers a stack, inside its queue (the refusal, or nothing). */
  adopt(w: OpenWorld): Promise<{ ok: false; error: VoxelWorldError } | null>;
  /** The splines writing into the world now, in their objects' id order (the spline layer's source). */
  splines(w: OpenWorld): StackSplines;
  /** The project's biomes as a biome layer's fold reads them. */
  biomes(w: OpenWorld): LayerBiomes;
  /** A new place for a deleted layer's folder while its delete can be undone (null: the project has no folder). */
  aside(w: OpenWorld, layer: number): string | null;
}

/** A sculpt layer's two stores as this process holds them, with the listing they were opened from. */
interface HeldStores {
  listing: string;
  readonly cells: RegionWorld;
  readonly dug: RegionWorld;
}

/** What a layered change's answer is made of. */
export interface LayerChangeMade {
  readonly op: VoxelCommandApplied['op'];
  readonly requestId: string | null;
  /** The world's revision before the change's first write. */
  readonly before: number;
  readonly stroke: number;
  readonly cells: number;
  readonly box: CellBox;
  readonly boxes: readonly CellBox[];
  readonly compiled: { readonly compiled: LayerCompiled | null; readonly queued: number };
  /** The layer it landed on (absent: a layer op). */
  readonly layer?: number;
  /** When the change began, and when its layer was written (`performance.now()`). */
  readonly t0: number;
  readonly t1: number;
}

/** What a stroke wrote into the view: the chunks it changed, its cells, its boxes; the kit scene's labels. */
interface ViewEdit {
  readonly chunks: readonly ChunkCoord[];
  readonly boxes: readonly CellBox[];
  readonly scene?: VoxelCommandApplied['scene'];
}

const chunkKeyOf = (c: { readonly cx: number; readonly cy: number; readonly cz: number }): string => `${c.cx},${c.cy},${c.cz}`;

/** The box round several (NO_CELLS for none). */
function boxRound(boxes: readonly CellBox[]): CellBox {
  if (boxes.length === 0) return { ...NO_CELLS };
  return boxes.reduce((a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), minZ: Math.min(a.minZ, b.minZ), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY), maxZ: Math.max(a.maxZ, b.maxZ) }));
}

/** The layers' names a stroke cannot be compiled through yet (null: every layer that is on is folded). */
function notBuilt(layers: readonly VoxelLayer[]): string | null {
  return compiledLayers(layers).find((l) => l.on && !LAYER_KIND_TABLE[l.kind].folded)?.kind ?? null;
}

const notBuiltRefusal = (w: OpenWorld, kind: string): { ok: false; error: VoxelWorldError } => refuse('layer_not_built', 'conflict', `voxel world ${w.name}'s stack holds a ${kind} layer, which the compile does not evaluate yet: no stroke lands on it until it does`);

export class LayerStrokes {
  private readonly held = new WeakMap<OpenWorld, Map<number, HeldStores>>();

  constructor(private readonly host: LayerStrokeHost) {}

  /** A sculpt layer's stores, opened on demand (again when its listing moved under them). */
  private storesOf(w: OpenWorld, l: VoxelLayer): HeldStores {
    let byLayer = this.held.get(w);
    if (byLayer === undefined) this.held.set(w, (byLayer = new Map()));
    const listing = l.files.join('/');
    const had = byLayer.get(l.id);
    if (had !== undefined && had.listing === listing) return had;
    const dir = join(w.dir, layerFolder(l.id));
    const opts = worldOptions(w.manifest, WORLD_GRID_ID);
    const budget = this.host.residentBytes;
    const cells = RegionWorld.scan(dir, opts, l.files.filter((n) => parseRegionFileName(w.manifest.layout, n) !== null), budget);
    const dug = RegionWorld.scan(dir, { ...opts, prefix: 'd' }, l.files.filter((n) => parseRegionFileName(w.manifest.layout, n, 'd') !== null), budget);
    const made: HeldStores = { listing, cells, dug };
    byLayer.set(l.id, made);
    return made;
  }

  /**
   * A stroke into sculpt layer `l` of a layered world (in its queue, after the revision and freshness checks):
   * `edit` a voxel edit command, or the kit test scene's arguments.
   */
  async stroke(w: OpenWorld, l: VoxelLayer, edit: { readonly cmd: VoxelEditCommand } | { readonly kit: Record<string, unknown> }, op: 'editVoxels' | 'writeKitTestScene', requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    const stack = compiledLayers(w.manifest.layers ?? []);
    const kind = notBuilt(stack);
    if (kind !== null) return notBuiltRefusal(w, kind);
    const index = stack.findIndex((x) => x.id === l.id);
    // The view folds the layer itself on, so a stroke into a layer switched off edits what it holds.
    const below = [...stack.slice(0, index), { ...l, on: true } as VoxelLayer];
    const info = { worldId: w.manifest.worldId, edge: w.manifest.edge, layout: w.manifest.layout, footprint: w.manifest.footprint };
    const view = RegionWorld.scan(join(w.dir, layerFolder(l.id), '.view'), worldOptions(w.manifest, WORLD_GRID_ID), []);
    const was = new Map<string, Uint8Array | null>();
    const splines = below.some((x) => x.kind === 'spline' && x.on) ? this.host.splines(w).map((x) => x.definition) : [];
    const biomes = below.some((x) => x.kind === 'biome' && x.on) ? this.host.biomes(w) : {};
    const load = async (chunks: readonly ChunkCoord[]): Promise<void> => {
      const missing = chunks.filter((c) => !was.has(chunkKeyOf(c)));
      if (missing.length === 0) return;
      for (const [k, bytes] of foldLayerView(w.dir, info, below, missing, splines, biomes)) {
        was.set(k, bytes);
        const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
        if (bytes !== null) view.store.decodeChunk(cx, cy, cz, bytes);
      }
    };
    let made: ViewEdit;
    try {
      made = 'cmd' in edit ? await this.editView(w, view, edit.cmd, load) : await this.kitView(view, edit.kit, load);
    } catch (e) {
      if (e instanceof LayerKindNotBuilt) return notBuiltRefusal(w, e.kind);
      if (e instanceof EditCommandError) return refuse('invalid_args', 'validation', e.message, `/args/command${e.path}`);
      if (e instanceof EditRefused) return refuse(e.code, e.code === 'chunk_not_loaded' ? 'conflict' : 'validation', e.message);
      if (e instanceof RefusedHere) return e.answer;
      throw e;
    }
    const stores = this.storesOf(w, l);
    const into = await this.intoStores(stores, view, was, made.chunks);
    if (into.cells.length === 0 && into.dug.length === 0) return refuse('no_change', 'validation', 'the stroke changes no voxel');
    const before = w.manifest.revision;
    const saved = this.saveStores(w, l, stores);
    if (!saved.ok) {
      stores.cells.undo(into.cells);
      stores.dug.undo(into.dug);
      return saved.refusal;
    }
    const id = await w.undo.put(into.cells);
    const dugId = await w.undo.put(into.dug);
    const t1 = performance.now();
    const compiled = await this.host.compiler.follow(w, index, made.boxes);
    const box = boxRound(made.boxes);
    const parts = compiled.compiled?.parts ?? 0;
    const materialSwaps = compiled.compiled?.materialSwaps ?? [];
    const stroke = this.host.nextStroke();
    w.history.push({ stroke, id, cells: into.written, box, ...(made.boxes.length > 1 ? { boxes: made.boxes } : {}), parts, materialSwaps, layer: { id: l.id, dug: dugId } });
    // A new edit ends the redo of what was undone before it.
    for (const e of w.redo.splice(0)) await w.undo.drop(e.id);
    const answer = await this.answer(w, { op, requestId, before, stroke, cells: into.written, box, boxes: made.boxes, compiled, layer: l.id, t0, t1 });
    return this.remember(w, requestId, made.scene === undefined ? answer : { ...answer, scene: made.scene });
  }

  /** A voxel edit command applied to the view, the water table's preview with it: the chunks it changed. */
  private async editView(w: OpenWorld, view: RegionWorld, cmd: VoxelEditCommand, load: (chunks: readonly ChunkCoord[]) => Promise<void>): Promise<ViewEdit> {
    const grid = view.opts.grid;
    await load(editChunks(grid, cmd));
    const table = cmd.waterTable === true ? this.host.waterTable(w) : null;
    // The water table reads and fills the view: what it opens under the table seeps full into the layer with the stroke.
    const water: WaterWorld | null = table === null ? null : { ...(await this.host.waterWorld(w)), key: `${w.projectId}\u0000${w.name}\u0000layer-view`, world: view, rivers: () => new CellSet() };
    const boxes = editBoxes(grid, cmd);
    const ground = water === null || table === null ? null : tableGround(water, boxes, table);
    const out = view.edit(cmd);
    if (out.cells === 0) throw new RefusedHere(refuse('no_change', 'validation', 'the stroke changes no voxel'));
    const records: ChunkUndo[] = [...out.chunks];
    const seeped = water === null || table === null || ground === null || ground.length === 0 ? null : fillTableDug(water, ground, table);
    if (seeped !== null) records.push(...seeped.record);
    return { chunks: records.filter((u) => u.grid === WORLD_GRID_ID), boxes: seeped?.box != null ? [...boxes, seeped.box] : boxes };
  }

  /** The kit test scene written into the view: the chunks it changed. */
  private async kitView(view: RegionWorld, a: Record<string, unknown>, load: (chunks: readonly ChunkCoord[]) => Promise<void>): Promise<ViewEdit> {
    const made = await writeKitTestScene(view, a, load);
    if (!made.ok) throw new RefusedHere(made);
    return { chunks: made.record, boxes: [made.box], scene: made.scene };
  }

  /**
   * The view's changed cells written into the layer's stores (a cell left as something into its cells store, one
   * left air into its dug store, each cleared from the other): the two undo records, and the cells written.
   */
  private async intoStores(stores: HeldStores, view: RegionWorld, was: ReadonlyMap<string, Uint8Array | null>, chunks: readonly ChunkCoord[]): Promise<{ cells: ChunkUndo[]; dug: ChunkUndo[]; written: number }> {
    const seen = new Map(chunks.map((c) => [chunkKeyOf(c), { cx: c.cx, cy: c.cy, cz: c.cz }]));
    const list = [...seen.values()];
    await stores.cells.ensure(list);
    await stores.dug.ensure(list);
    const codec = new ChunkCodec(view.opts.grid);
    const n = view.opts.grid.cellsPerChunk;
    const before = new Uint32Array(n);
    const after = new Uint32Array(n);
    const cv = new Uint32Array(n);
    const dv = new Uint32Array(n);
    const cells: ChunkUndo[] = [];
    const dug: ChunkUndo[] = [];
    let written = 0;
    for (const [k, c] of seen) {
      codec.fromBytes(c.cx, c.cy, c.cz, was.get(k) ?? null, before);
      codec.fromStore(view.store, c.cx, c.cy, c.cz, after);
      codec.fromStore(stores.cells.store, c.cx, c.cy, c.cz, cv);
      codec.fromStore(stores.dug.store, c.cx, c.cy, c.cz, dv);
      let cellsMoved = false;
      let dugMoved = false;
      for (let i = 0; i < n; i++) {
        const a = after[i]!;
        if (a === before[i]) continue;
        written++;
        const dig = a !== 0 ? 0 : LAYER_DUG_VALUE;
        if (cv[i] !== a) {
          cv[i] = a;
          cellsMoved = true;
        }
        if (dv[i] !== dig) {
          dv[i] = dig;
          dugMoved = true;
        }
      }
      if (cellsMoved) {
        cells.push({ grid: WORLD_GRID_ID, ...c, before: { kind: 'image', bytes: stores.cells.store.encodeChunk(c.cx, c.cy, c.cz) } });
        codec.intoStore(stores.cells.store, c.cx, c.cy, c.cz, cv);
      }
      if (dugMoved) {
        dug.push({ grid: WORLD_GRID_ID, ...c, before: { kind: 'image', bytes: stores.dug.store.encodeChunk(c.cx, c.cy, c.cz) } });
        codec.intoStore(stores.dug.store, c.cx, c.cy, c.cz, dv);
      }
    }
    stores.cells.markEdited(cells);
    stores.dug.markEdited(dug);
    return { cells, dug, written };
  }

  /**
   * The layer's stores saved with the manifest naming its files, one staged write. Refused: the manifest is as it
   * was (the stores' chunks stay as memory holds them; the caller writes its records back).
   */
  private saveStores(w: OpenWorld, l: VoxelLayer, stores: HeldStores): { ok: true } | { ok: false; refusal: { ok: false; error: VoxelWorldError } } {
    const listed = (rw: RegionWorld, prepared: readonly PreparedSave[]): string[] => {
      const out = new Set(rw.listedRegions());
      for (const p of prepared) {
        if (p.bytes === null) out.delete(p.name);
        else out.add(p.name);
      }
      return [...out];
    };
    const pc = stores.cells.prepareSaves();
    const pd = stores.dug.prepareSaves();
    const files = [...listed(stores.cells, pc), ...listed(stores.dug, pd)].sort();
    const was = w.manifest;
    w.manifest = { ...was, layers: (was.layers ?? []).map((x) => (x.id === l.id ? ({ ...x, files } as VoxelLayer) : x)) };
    mkdirSync(join(w.dir, layerFolder(l.id)), { recursive: true });
    const out = this.host.save(w, [], [
      { world: stores.cells, prepared: pc },
      { world: stores.dug, prepared: pd },
    ]);
    if (!out.ok) {
      if (w.manifest.revision === was.revision) w.manifest = was;
      return { ok: false, refusal: out.kind === 'external' ? changedRefusal(w, out.changed) : refuse('write_failed', 'internal', `voxel world ${w.name}: ${out.why}`) };
    }
    stores.listing = files.join('/');
    stores.cells.trim();
    stores.dug.trim();
    return { ok: true };
  }

  /**
   * Takes back (`undo`) or applies again (`redo`) the newest layer step of a world (`from`'s last: a sculpt stroke
   * or a layer op), moving it to `to`. Refused `history_gone` when its layer is no longer in the stack.
   */
  async step(w: OpenWorld, op: VoxelStepDirection, from: HistoryEntry[], to: HistoryEntry[], requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    const top = from[from.length - 1]!;
    if (top.stack !== undefined) return this.stepStack(w, op, top, from, to, requestId, t0);
    const l = w.manifest.layers?.find((x) => x.id === top.layer!.id);
    if (l === undefined || l.kind !== 'sculpt') {
      from.pop();
      return refuse('history_gone', 'conflict', `voxel world ${w.name} has no layer ${top.layer!.id} any more: its stroke ${top.stroke} cannot be ${op === 'undo' ? 'undone' : 'redone'}`);
    }
    const stack = compiledLayers(w.manifest.layers!);
    const kind = notBuilt(stack);
    if (kind !== null) return notBuiltRefusal(w, kind);
    from.pop();
    let cellsRecord: ChunkUndo[];
    let dugRecord: ChunkUndo[];
    try {
      cellsRecord = chunkUndos(await w.undo.take(top.id));
      dugRecord = chunkUndos(await w.undo.take(top.layer!.dug));
    } catch (e) {
      return refuse('history_gone', 'conflict', `voxel world ${w.name}: the record of stroke ${top.stroke} is lost (${e instanceof Error ? e.message : String(e)}); it cannot be ${op === 'undo' ? 'undone' : 'redone'}`);
    }
    const stores = this.storesOf(w, l);
    await stores.cells.ensure(cellsRecord);
    await stores.dug.ensure(dugRecord);
    const inverse = (rw: RegionWorld, record: readonly ChunkUndo[]): ChunkUndo[] => record.map((u) => ({ grid: u.grid, cx: u.cx, cy: u.cy, cz: u.cz, before: { kind: 'image', bytes: rw.store.encodeChunk(u.cx, u.cy, u.cz) } }));
    const cellsBack = inverse(stores.cells, cellsRecord);
    const dugBack = inverse(stores.dug, dugRecord);
    stores.cells.undo(cellsRecord);
    stores.dug.undo(dugRecord);
    const before = w.manifest.revision;
    const saved = this.saveStores(w, l, stores);
    if (!saved.ok) {
      stores.cells.undo(cellsBack);
      stores.dug.undo(dugBack);
      from.push({ ...top, id: await w.undo.put(cellsRecord), layer: { id: l.id, dug: await w.undo.put(dugRecord) } });
      return saved.refusal;
    }
    to.push({ ...top, id: await w.undo.put(cellsBack), layer: { id: l.id, dug: await w.undo.put(dugBack) } });
    const t1 = performance.now();
    const boxes = top.boxes ?? [top.box];
    const compiled = await this.host.compiler.follow(w, stack.findIndex((x) => x.id === l.id), boxes);
    const answer = await this.answer(w, { op, requestId, before, stroke: top.stroke, cells: top.cells, box: top.box, boxes, compiled, layer: l.id, t0, t1 });
    return this.remember(w, requestId, answer);
  }

  /**
   * `addVoxelLayer` (in the world's queue, after its checks): a manual layer added to the stack, the world made a
   * stack first when it is none. No compiled cell changes (the layer holds nothing yet): the compiled keys are
   * written again over the new stack, so no region compiles.
   */
  async add(w: OpenWorld, a: Record<string, unknown>, requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    const kind = a.kind;
    if (!isLayerKind(kind)) return refuse('invalid_args', 'validation', 'kind is a layer kind (sculpt, height or paint)', '/args/kind');
    // A biome layer starts empty too: its map is painted by its own brush or filled by importBiomeMap.
    if (!isManualLayerKind(kind) && kind !== 'biome') return refuse('layer_not_manual', 'validation', `a ${kind} layer is made by its own command, from its sources; addVoxelLayer adds a manual layer (sculpt, height, paint) or an empty biome layer`, '/args/kind');
    if (!LAYER_KIND_TABLE[kind].folded) return refuse('layer_not_built', 'conflict', `a ${kind} layer is not built yet`, '/args/kind');
    const name = a.name ?? (kind === 'sculpt' ? 'Sculpt' : kind === 'height' ? 'Height' : kind === 'biome' ? BIOME_LAYER_NAME : 'Paint');
    if (typeof name !== 'string' || name.trim().length === 0 || name.length > LAYER_NAME_MAX || /\p{Cc}/u.test(name)) return refuse('invalid_args', 'validation', `name is 1 … ${LAYER_NAME_MAX} characters, not blank`, '/args/name');
    const below = a.below;
    if (below !== undefined && (typeof below !== 'number' || !Number.isInteger(below) || below < 0)) return refuse('invalid_args', 'validation', 'below is the id of the layer the new one goes under', '/args/below');
    if (below !== undefined && w.manifest.layers !== undefined && !w.manifest.layers.some((l) => l.id === below)) return refuse('layer_not_found', 'not_found', `the world has no layer ${below}`, '/args/below');
    if (below === 0) return refuse('invalid_args', 'validation', 'nothing goes under the base layer', '/args/below');
    if (overGroups(w.manifest.layers, below)) return refuse('invalid_args', 'validation', OVER_GROUPS, '/args/below');
    const revision = w.manifest.revision;
    if (w.manifest.layers === undefined) {
      const adopted = await this.host.adopt(w);
      if (adopted !== null) return adopted;
    }
    const layers = w.manifest.layers!;
    const id = w.manifest.nextLayer ?? layers.length;
    const at = below !== undefined ? layers.findIndex((l) => l.id === below) : kind === 'biome' ? biomeLayerPlace(layers) : topPlace(layers);
    const entry = { id, kind, name, on: true, files: [], settings: kind === 'paint' ? { depthM: PAINT_LAYER_DEPTH_M } : kind === 'biome' ? emptyBiomeSettings() : {} } as VoxelLayer;
    const next = [...layers.slice(0, at), entry, ...layers.slice(at)];
    const before: LayerStack = { layers, nextLayer: id };
    const after: LayerStack = { layers: next, nextLayer: id + 1 };
    const refused = this.writeStack(w, after);
    if (refused !== null) return refused;
    this.host.compiler.rekey(w);
    const stroke = this.host.nextStroke();
    w.history.push({ stroke, id: await w.undo.put([]), cells: 0, box: { ...NO_CELLS }, parts: 0, materialSwaps: [], stack: { before, after } });
    for (const e of w.redo.splice(0)) await w.undo.drop(e.id);
    const answer = await this.answer(w, { op: 'addVoxelLayer', requestId, before: revision, stroke, cells: 0, box: { ...NO_CELLS }, boxes: [], compiled: { compiled: null, queued: 0 }, layer: id, t0, t1: performance.now() });
    return this.remember(w, requestId, answer);
  }

  /**
   * `setVoxelLayer` (in the world's queue, after its checks): a layer's name, or whether it is on. A layer switched on
   * or off that holds files (or the spline layer, over its splines' boxes) compiles its regions; the props row's switch
   * changes no compiled cell (the editor stops drawing the overlay; an export ships it all the same), nor does a name.
   * One undo step, as a layer op.
   */
  async set(w: OpenWorld, a: Record<string, unknown>, requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    const layers = w.manifest.layers;
    if (layers === undefined) return refuse('layer_not_found', 'not_found', `voxel world ${w.name} is no layer stack`, '/args/layer');
    const id = a.layer;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 0) return refuse('invalid_args', 'validation', 'layer is the id of a layer of the world', '/args/layer');
    const l = layers.find((x) => x.id === id);
    if (l === undefined) return refuse('layer_not_found', 'not_found', `the world has no layer ${id}`, '/args/layer');
    if (a.on !== undefined && typeof a.on !== 'boolean') return refuse('invalid_args', 'validation', 'on is true or false', '/args/on');
    if (a.name !== undefined && (typeof a.name !== 'string' || a.name.trim().length === 0 || a.name.length > LAYER_NAME_MAX || /\p{Cc}/u.test(a.name))) return refuse('invalid_args', 'validation', `name is 1 … ${LAYER_NAME_MAX} characters, not blank`, '/args/name');
    if (a.on === false && l.kind === 'base') return refuse('invalid_args', 'validation', 'the base layer is always on: the stack starts from it', '/args/on');
    const on = (a.on as boolean | undefined) ?? l.on;
    const name = (a.name as string | undefined) ?? l.name;
    let settings = l.settings;
    if (a.biomes !== undefined) {
      if (l.kind !== 'biome') return refuse('layer_wrong_kind', 'validation', `layer ${id} (${l.name}) is a ${l.kind} layer: biomes are listed in a biome layer`, '/args/biomes');
      if (!Array.isArray(a.biomes) || a.biomes.some((b) => typeof b !== 'string')) return refuse('invalid_args', 'validation', 'biomes is a list of biome resource ids', '/args/biomes');
      const known = this.host.biomes(w);
      const missing = (a.biomes as string[]).find((b) => !Object.hasOwn(known, b));
      if (missing !== undefined) return refuse('biome_not_found', 'not_found', `the project has no biome ${missing}`, '/args/biomes');
      settings = withBiomes(l.settings, a.biomes as string[]);
      if (settings.nextBiome > BIOME_ID_MAX + 1) return refuse('invalid_args', 'validation', `a biome layer names at most ${BIOME_ID_MAX} biomes over its life`, '/args/biomes');
    }
    if (on === l.on && name === l.name && settings === l.settings) return refuse('no_change', 'validation', `layer ${id} already is ${on ? 'on' : 'off'} and named ${name}${a.biomes !== undefined ? ', its table naming those biomes' : ''}`);
    if (on !== l.on && LAYER_KIND_TABLE[l.kind].folded === false && l.kind !== 'props') return refuse('layer_not_built', 'conflict', `a ${l.kind} layer is not built yet`, '/args/on');
    const nextLayer = w.manifest.nextLayer ?? layers.length;
    const before: LayerStack = { layers, nextLayer };
    const after: LayerStack = { layers: layers.map((x) => (x.id === id ? ({ ...x, on, name, settings } as VoxelLayer) : x)), nextLayer };
    const stroke = this.host.nextStroke();
    w.history.push({ stroke, id: await w.undo.put([]), cells: 0, box: { ...NO_CELLS }, parts: 0, materialSwaps: [], stack: { before, after } });
    for (const e of w.redo.splice(0)) await w.undo.drop(e.id);
    const out = await this.toStack(w, 'setVoxelLayer', after, requestId, stroke, t0);
    if (out.ok) return this.remember(w, requestId, { ...out, layers: { queued: out.layers?.queued ?? 0, layer: id } });
    // Not written: the step goes again.
    w.history.pop();
    return out;
  }

  /**
   * `setMaterialGroups` (in the world's queue, after its checks): the world's material groups set whole (an empty
   * list: none), their layer made under the props row the first time, a world that is no stack made one first. The
   * whole world compiles again, nearest the camera first; one undo step, as a layer op.
   */
  async setGroups(w: OpenWorld, a: Record<string, unknown>, requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    let groups: MaterialGroup[];
    let seed: number | undefined;
    try {
      groups = canonicalMaterialGroups(a.groups, '/groups');
      seed = a.seed === undefined ? undefined : canonicalGroupSeed(a.seed, '/seed');
    } catch (e) {
      if (!(e instanceof MaterialGroupError)) throw e;
      return refuse('invalid_args', 'validation', e.why, `/args${e.path}`);
    }
    const had = w.manifest.layers?.find((l) => l.kind === 'groups');
    const settings: MaterialGroups = { seed: seed ?? had?.settings.seed ?? 0, groups };
    if (had === undefined ? groups.length === 0 : JSON.stringify(had.settings) === JSON.stringify(settings)) return refuse('no_change', 'validation', had === undefined ? 'the world has no material groups' : 'the world already has these material groups');
    if (w.manifest.layers === undefined) {
      const adopted = await this.host.adopt(w);
      if (adopted !== null) return adopted;
    }
    const layers = w.manifest.layers!;
    const nextLayer = w.manifest.nextLayer ?? layers.length;
    const id = had?.id ?? nextLayer;
    const entry = { id, kind: 'groups', name: had?.name ?? GROUPS_LAYER_NAME, on: had?.on ?? true, files: [], settings } as VoxelLayer;
    const at = topPlace(layers);
    const after = had !== undefined ? layers.map((l) => (l.id === id ? entry : l)) : [...layers.slice(0, at), entry, ...layers.slice(at)];
    return this.stackStep(w, 'setMaterialGroups', layers, after, id, requestId, t0, undefined, Math.max(nextLayer, id + 1));
  }

  /** The layer an op names (`a.layer`), or its refusal. */
  private named(w: OpenWorld, a: Record<string, unknown>): { ok: true; layers: readonly VoxelLayer[]; l: VoxelLayer } | { ok: false; error: VoxelWorldError } {
    const layers = w.manifest.layers;
    if (layers === undefined) return refuse('layer_not_found', 'not_found', `voxel world ${w.name} is no layer stack`, '/args/layer');
    const id = a.layer;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 0) return refuse('invalid_args', 'validation', 'layer is the id of a layer of the world', '/args/layer');
    const l = layers.find((x) => x.id === id);
    if (l === undefined) return refuse('layer_not_found', 'not_found', `the world has no layer ${id}`, '/args/layer');
    return { ok: true, layers, l };
  }

  /** A layer op as one undo step: written and compiled to `after`, its step taken off again when that is refused. */
  private async stackStep(w: OpenWorld, op: 'moveVoxelLayer' | 'deleteVoxelLayer' | 'setMaterialGroups', layers: readonly VoxelLayer[], after: readonly VoxelLayer[], layer: number, requestId: string | null, t0: number, aside?: LayerAside, nextAfter?: number): Promise<VoxelCommandResult> {
    const nextLayer = w.manifest.nextLayer ?? layers.length;
    const before: LayerStack = { layers, nextLayer };
    const target: LayerStack = { layers: after, nextLayer: nextAfter ?? nextLayer };
    const stroke = this.host.nextStroke();
    w.history.push({ stroke, id: await w.undo.put([]), cells: 0, box: { ...NO_CELLS }, parts: 0, materialSwaps: [], stack: { before, after: target, ...(aside !== undefined ? { aside } : {}) } });
    for (const e of w.redo.splice(0)) await w.undo.drop(e.id);
    const out = await this.toStack(w, op, target, requestId, stroke, t0, aside === undefined ? undefined : { from: join(w.dir, layerFolder(aside.layer)), to: aside.path });
    if (out.ok) return this.remember(w, requestId, { ...out, layers: { queued: out.layers?.queued ?? 0, layer } });
    w.history.pop();
    return out;
  }

  /**
   * `moveVoxelLayer` (in the world's queue, after its checks): a layer moved under `below` (absent: under the props
   * row). The base stays at the bottom, the props row at the top; the regions the moved layer holds anything in
   * compile again (where it holds nothing its place changes no cell). One undo step, as a layer op.
   */
  async move(w: OpenWorld, a: Record<string, unknown>, requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    const n = this.named(w, a);
    if (!n.ok) return n;
    const { layers, l } = n;
    if (l.kind === 'base' || l.kind === 'props' || l.kind === 'groups') return refuse('invalid_args', 'validation', `the ${l.kind === 'base' ? 'base layer stays at the bottom' : l.kind === 'props' ? 'props row stays at the top' : 'material groups stay over every other layer'} of the stack`, '/args/layer');
    const below = a.below;
    if (below !== undefined && (typeof below !== 'number' || !Number.isInteger(below) || below < 0)) return refuse('invalid_args', 'validation', 'below is the id of the layer it goes under', '/args/below');
    if (below === l.id) return refuse('invalid_args', 'validation', 'a layer cannot go under itself', '/args/below');
    if (below !== undefined && !layers.some((x) => x.id === below)) return refuse('layer_not_found', 'not_found', `the world has no layer ${below}`, '/args/below');
    if (below === layers[0]?.id) return refuse('invalid_args', 'validation', 'nothing goes under the base layer', '/args/below');
    if (overGroups(layers, below)) return refuse('invalid_args', 'validation', OVER_GROUPS, '/args/below');
    const rest = layers.filter((x) => x.id !== l.id);
    const at = below !== undefined ? rest.findIndex((x) => x.id === below) : topPlace(rest);
    const after = [...rest.slice(0, at), l, ...rest.slice(at)];
    if (after.every((x, i) => x.id === layers[i]!.id)) return refuse('no_change', 'validation', `layer ${l.id} (${l.name}) already is there`);
    return this.stackStep(w, 'moveVoxelLayer', layers, after, l.id, requestId, t0);
  }

  /**
   * `deleteVoxelLayer` (in the world's queue, after its checks): a manual layer taken out of the stack, its folder
   * moved aside (the step's undo moves it back), its regions compiled again. The stack's only sculpt layer stays:
   * strokes naming no layer land on it.
   */
  async remove(w: OpenWorld, a: Record<string, unknown>, requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    const n = this.named(w, a);
    if (!n.ok) return n;
    const { layers, l } = n;
    if (!isManualLayerKind(l.kind)) return refuse('layer_not_manual', 'validation', `layer ${l.id} (${l.name}) is a ${l.kind} layer, made and changed through its own sources: only a manual layer (sculpt, height, paint, stamp) is deleted`, '/args/layer');
    const rest = layers.filter((x) => x.id !== l.id);
    if (l.kind === 'sculpt' && editLayerOf(rest) === null) return refuse('invalid_args', 'validation', `layer ${l.id} (${l.name}) is the stack's only sculpt layer, where strokes naming no layer land: add another sculpt layer first`, '/args/layer');
    const path = this.host.aside(w, l.id);
    if (path === null) return refuse('write_failed', 'internal', `voxel world ${w.name}: no project folder to keep the deleted layer in`);
    return this.stackStep(w, 'deleteVoxelLayer', layers, rest, l.id, requestId, t0, { layer: l.id, path });
  }

  /** The stack written as given (the layers' files as the world holds them now): a refusal, or null once written. */
  writeStack(w: OpenWorld, s: LayerStack): { ok: false; error: VoxelWorldError } | null {
    const now = new Map((w.manifest.layers ?? []).map((l) => [l.id, l]));
    const layers = s.layers.map((l) => {
      const held = now.get(l.id);
      return held === undefined ? l : ({ ...l, files: held.files, ...(held.mask !== undefined ? { mask: held.mask } : {}) } as VoxelLayer);
    });
    const was = w.manifest;
    w.manifest = { ...was, layers, nextLayer: Math.max(was.nextLayer ?? 1, s.nextLayer) };
    const out = this.host.save(w);
    if (out.ok) {
      // The revision moved and no compiled chunk with it: what the change compiles after this joins it.
      void this.host.farAfter(w, was.revision, [], true);
      return null;
    }
    if (w.manifest.revision === was.revision) w.manifest = was;
    return out.kind === 'external' ? changedRefusal(w, out.changed) : refuse('write_failed', 'internal', `voxel world ${w.name}: ${out.why}`);
  }

  /** A layer op taken back or applied again: the stack as it was before or after it; a layer that goes holding files is compiled out over its regions. */
  private async stepStack(w: OpenWorld, op: VoxelStepDirection, top: HistoryEntry, from: HistoryEntry[], to: HistoryEntry[], requestId: string | null, t0: number): Promise<VoxelCommandResult> {
    if (w.manifest.layers === undefined) {
      from.pop();
      return refuse('history_gone', 'conflict', `voxel world ${w.name} is no layer stack any more: its layer step ${top.stroke} cannot be ${op === 'undo' ? 'undone' : 'redone'}`);
    }
    const target = op === 'undo' ? top.stack!.before : top.stack!.after;
    const aside = top.stack!.aside;
    const folder = aside === undefined ? undefined : join(w.dir, layerFolder(aside.layer));
    from.pop();
    const out = await this.toStack(w, op, target, requestId, top.stroke, t0, aside === undefined ? undefined : op === 'undo' ? { from: aside.path, to: folder! } : { from: folder!, to: aside.path });
    if (!out.ok) {
      from.push(top);
      return out;
    }
    to.push(top);
    return this.remember(w, requestId, out);
  }

  /**
   * The stack set to `target` and compiled where it changes compiled cells: each layer that goes, comes back, moves,
   * or is switched on or off, compiled out (or in) over the regions it holds files in (the spline layer: over its
   * splines' boxes). `folder`: a deleted layer's folder moved aside (or back) with the stack written.
   */
  private async toStack(w: OpenWorld, op: VoxelCommandApplied['op'], target: LayerStack, requestId: string | null, stroke: number, t0: number, folder?: { readonly from: string; readonly to: string }): Promise<VoxelCommandApplied | { ok: false; error: VoxelWorldError }> {
    const now = w.manifest.layers!;
    const wanted = new Map(target.layers.map((l) => [l.id, l]));
    // Gone, switched or moved: what each changes of the compiled cells is where it holds anything.
    const reordered = new Set(reorderedLayers(now, target.layers));
    const held = new Set(now.map((l) => l.id));
    // A layer the target lists that the stack does not (a delete undone) comes back holding its files.
    const moved = [...now.filter((l) => l.kind !== 'props' && (!wanted.has(l.id) || wanted.get(l.id)!.on !== l.on || reordered.has(l.id) || regrouped(l, wanted.get(l.id)!))), ...target.layers.filter((l) => l.kind !== 'props' && !held.has(l.id))];
    const holding = moved.filter((l) => l.files.length > 0 || l.kind === 'spline' || l.kind === 'groups');
    const kind = holding.length === 0 ? null : notBuilt(target.layers);
    if (kind !== null) return notBuiltRefusal(w, kind);
    // The lowest place in either stack: the compile goes from the layer under it up.
    const places = (l: VoxelLayer): number[] => [compiledLayers(now), compiledLayers(target.layers)].map((st) => st.findIndex((x) => x.id === l.id)).filter((i) => i >= 0);
    const at = holding.length === 0 ? -1 : Math.min(...holding.flatMap(places));
    const boxes = holding.flatMap((l) => this.layerBoxes(w, l));
    // A deleted layer's folder goes aside (or comes back) with the stack that drops (or lists) it.
    const shift = folder !== undefined && existsSync(folder.from);
    if (shift) {
      mkdirSync(dirname(folder.to), { recursive: true });
      renameSync(folder.from, folder.to);
    }
    const before = w.manifest.revision;
    const refused = this.writeStack(w, target);
    if (refused !== null) {
      if (shift) renameSync(folder.to, folder.from);
      return refused;
    }
    const compiled = boxes.length === 0 ? null : await this.host.compiler.follow(w, Math.max(0, at - 1), boxes);
    if (compiled === null) this.host.compiler.rekey(w);
    return this.answer(w, { op, requestId, before, stroke, cells: 0, box: boxRound(boxes), boxes, compiled: compiled ?? { compiled: null, queued: 0 }, t0, t1: performance.now() });
  }

  /** What a layer's compiled cells lie in: its files' region columns, the spline layer's splines' boxes, or for the material groups the whole world. */
  private layerBoxes(w: OpenWorld, l: VoxelLayer): CellBox[] {
    if (l.kind === 'groups') return this.worldBoxes(w);
    if (l.kind !== 'spline') return this.filesBoxes(w, l);
    return this.host.splines(w).flatMap((x) => {
      const b = SPLINE_WRITER.box(x.definition);
      return b === null ? [] : [b];
    });
  }

  /** Every region column the world's stack or its compiled files cover. */
  private worldBoxes(w: OpenWorld): CellBox[] {
    const f = w.manifest.footprint;
    return [...stackRegions(w.manifest, w.manifest.layers ?? [], this.host.splines(w))].map((k) => {
      const [rx, rz] = keyXZ(k);
      return { minX: rx * f, minY: WORLD_CELL_MIN_Y, minZ: rz * f, maxX: rx * f + f - 1, maxY: WORLD_CELL_MAX_Y, maxZ: rz * f + f - 1 };
    });
  }

  /** The cells of the region columns a layer's files lie in (what its going changes; the dirty columns read x and z only). */
  private filesBoxes(w: OpenWorld, l: VoxelLayer): CellBox[] {
    const f = w.manifest.footprint;
    const out = new Map<string, CellBox>();
    for (const name of [...l.files, ...(l.mask?.files ?? [])]) {
      const at = layerFileRegion(w.manifest.layout, l, name);
      if (at === null) continue;
      const [rx, rz] = at;
      out.set(`${rx},${rz}`, { minX: rx * f, minY: WORLD_CELL_MIN_Y, minZ: rz * f, maxX: rx * f + f - 1, maxY: WORLD_CELL_MAX_Y, maxZ: rz * f + f - 1 });
    }
    return [...out.values()];
  }

  /** A layered change's answer: the compiled chunks it wrote now (followed by the far field), the columns left queued. */
  async answer(w: OpenWorld, m: LayerChangeMade): Promise<VoxelCommandApplied> {
    const { op, requestId, before, stroke, cells, box, boxes, layer } = m;
    const c = m.compiled.compiled;
    const chunks = c?.chunks ?? [];
    // A change that wrote no chunk moved the world's revision all the same (its columns queued, a layer renamed): the
    // far follow is told, none gathered, so the cache is behind by nothing it lacks and is not built whole for it.
    const far = await this.host.farAfter(w, before, chunks, chunks.length === 0);
    // A hand edit under a layer that writes where it landed may not show: the answer names those layers.
    const over = layer !== undefined && STROKE_OPS.has(op) ? layersOver(w.dir, w.manifest, layer, boxes.length > 0 ? boxes : [box], this.host.splines(w)) : [];
    return { ok: true, op, requestId, world: w.name, before, revision: w.manifest.revision, far, cells, chunks, ...(c !== null && c.sea.length > 0 ? { water: this.host.seaSide(w, c.sea) } : {}), box, ...(boxes.length > 1 ? { boxes } : {}), parts: c?.parts ?? 0, materialSwaps: c?.materialSwaps ?? [], files: c?.files ?? [], undoable: w.history.length, redoable: w.redo.length, stroke, duplicated: false, ms: { apply: m.t1 - m.t0, save: performance.now() - m.t1 }, layers: { queued: m.compiled.queued, ...(layer !== undefined ? { layer } : {}), ...(over.length > 0 ? { over } : {}) } };
  }

  remember(w: OpenWorld, requestId: string | null, answer: VoxelCommandApplied): VoxelCommandApplied {
    if (requestId !== null) {
      w.answers.set(requestId, answer);
      if (w.answers.size > ANSWERS_KEPT) w.answers.delete(w.answers.keys().next().value!);
    }
    return answer;
  }
}

const OVER_GROUPS = 'the material groups stay over every layer but the props row: name the material groups layer, or a layer under it';

/** Whether a place under layer `below` would lie over the material groups (under the props row of a stack that has groups). */
function overGroups(layers: readonly VoxelLayer[] | undefined, below: unknown): boolean {
  return layers !== undefined && layers.some((l) => l.kind === 'groups') && layers.find((l) => l.id === below)?.kind === 'props';
}

/** Whether a material groups layer's settings differ (a change of them moves cells anywhere in the world). */
const regrouped = (a: VoxelLayer, b: VoxelLayer): boolean => a.kind === 'groups' && JSON.stringify(a.settings) !== JSON.stringify(b.settings);

/** The ops whose answers name the layers over the stroke (a hand edit, not its undo or a layer op). */
const STROKE_OPS: ReadonlySet<string> = new Set(['editVoxels', 'editLayer', 'writeKitTestScene']);

/**
 * The layers kept in both stacks whose place among the others changed: the one layer moved when one move explains
 * the change (its place changes cells only where it holds anything), else every layer whose place changed.
 */
export function reorderedLayers(now: readonly VoxelLayer[], next: readonly VoxelLayer[]): number[] {
  const kept = new Set(next.map((l) => l.id));
  const a = now.map((l) => l.id).filter((id) => kept.has(id));
  const inA = new Set(a);
  const b = next.map((l) => l.id).filter((id) => inA.has(id));
  if (a.every((id, i) => id === b[i])) return [];
  const without = (xs: readonly number[], id: number): number[] => xs.filter((x) => x !== id);
  const one = a.find((id) => {
    const x = without(a, id);
    const y = without(b, id);
    return x.every((v, i) => v === y[i]);
  });
  return one !== undefined ? [one] : a.filter((id, i) => b[i] !== id);
}

/** A refusal found while the view is edited (nothing of the layer is written yet). */
class RefusedHere extends Error {
  constructor(readonly answer: { ok: false; error: VoxelWorldError }) {
    super(answer.error.message);
  }
}
