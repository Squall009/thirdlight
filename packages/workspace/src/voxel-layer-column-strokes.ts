/**
 * Column strokes of a layered world (`editLayer` v1): a brush drag over a
 * height or paint layer's own grid, a biome layer's map (which biome where:
 * the layer's own source, as a spline's points are a spline's), or a 2D
 * layer's mask, never over voxels. The
 * stroke's dabs cover columns (`dabCoverage`); each covered column's sample
 * changes as its op says (`applyColumnOp`, column-dabs.ts in the voxel
 * package); the tiles it changed are written into the layer's column grid
 * files (`TLVC`, one file a region) with the manifest naming them, one
 * staged write; then the compile writes the world grid from the layer up,
 * inside the command when small, else in batches after it.
 *
 * Its undo record is the tiles as they were (undo record kind 3), counted by
 * bytes like any record: a stroke has no chunk or column cap. An undo or a
 * redo writes the record's tiles back (keeping the tiles it replaces as the
 * other way's record) and compiles the same box again.
 *
 * A smooth reads the ground as it stands at its layer when it is made (the
 * layers under it and the layer itself folded over the columns it covers
 * and their ring), so it goes stale when that ground changes later.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  applyColumnOp,
  canonicalColumnTile,
  canonicalEditLayer,
  chunkGrid,
  chunksPerRegionSide,
  columnGridFileName,
  columnTileSide,
  dabCoverage,
  decodeColumnTile,
  EDIT_LAYER_OP_TARGET,
  EDIT_LAYER_SMOOTH_COLUMNS,
  EditCommandError,
  encodeColumnGrid,
  encodeColumnTile,
  isManualLayerKind,
  isTileUndo,
  LAYER_KIND_TABLE,
  WORLD_CELL_MAX_Y,
  WORLD_CELL_MIN_Y,
  type CellBox,
  type ColumnGridForm,
  type ColumnOpReads,
  type ColumnTile,
  type EditLayerCommand,
  type TileUndo,
} from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { sha256HexNative } from './digest';
import { compiledLayers, type StackSplines } from './voxel-layer-keys';
import { foldColumnHeights, type LayerBiomes } from './voxel-layer-column';
import { columnGridForm, readColumnGridFile } from './voxel-layer-files';
import type { LayerCompiler } from './voxel-layer-runner';
import type { LayerStrokes } from './voxel-layer-strokes';
import { zstdCompress, zstdDecompress, type StagedFile, type StagedOutcome } from './voxel-world-files';
import { layerFolder, type VoxelLayer } from './voxel-world-layers';
import { changedRefusal } from './voxel-world-open';
import { refuse, type HistoryEntry, type OpenWorld, type VoxelCommandResult, type VoxelStepDirection, type VoxelWorldError } from './voxel-world-answers';

/** What column strokes ask of the voxel worlds. */
export interface ColumnStrokeHost {
  readonly compiler: LayerCompiler;
  /** The answers and the remembered request ids of the world's layer changes. */
  readonly strokes: Pick<LayerStrokes, 'answer' | 'remember'>;
  /** The world's staged write: its next manifest, with the layer's grid files. */
  save(w: OpenWorld, layerFiles?: readonly StagedFile[]): { ok: true; tags: Map<string, string | null> } | Exclude<StagedOutcome, { ok: true }>;
  nextStroke(): number;
  /** The splines writing into the world now (a smooth reads the ground they make). */
  splines(w: OpenWorld): StackSplines;
  /** The project's biomes as a biome layer's fold reads them. */
  biomes(w: OpenWorld): LayerBiomes;
}

/** A refusal while a stroke is worked out (nothing written yet). */
type Refusal = { ok: false; error: VoxelWorldError };

/** One layer grid's files (its channels' or its mask's) as an edit reads and rewrites them, a region at a time. */
class GridEdit {
  private readonly side: number;
  private readonly regions = new Map<string, { rx: number; rz: number; tiles: Map<number, ColumnTile>; expect: string | null; touched: boolean }>();
  /** The tiles as they were before the edit first changed them. */
  readonly before: TileUndo[] = [];
  private readonly seen = new Set<string>();
  readonly form: ColumnGridForm;
  /** Samples a tile has on a side (a biome grid's are 1 m, two columns). */
  private readonly tileSide: number;

  constructor(
    private readonly w: OpenWorld,
    private readonly l: VoxelLayer,
    readonly file: 'c' | 'm',
  ) {
    this.side = chunksPerRegionSide(chunkGrid(w.manifest.edge), w.manifest.footprint);
    this.form = columnGridForm(l, file);
    this.tileSide = columnTileSide(w.manifest.edge, this.form);
  }

  private region(cx: number, cz: number): { rx: number; rz: number; tiles: Map<number, ColumnTile>; expect: string | null; touched: boolean } {
    const rx = Math.floor(cx / this.side);
    const rz = Math.floor(cz / this.side);
    const key = `${rx},${rz}`;
    let r = this.regions.get(key);
    if (r !== undefined) return r;
    const name = columnGridFileName(this.file, rx, rz);
    const path = join(this.w.dir, layerFolder(this.l.id), name);
    const tiles = new Map<number, ColumnTile>();
    const grid = readColumnGridFile(this.w.dir, this.w.manifest, this.l.id, name);
    if (grid !== null) for (const t of grid.tiles()) tiles.set(t.tz * this.side + t.tx, grid.tile(t.tx, t.tz, zstdDecompress)!);
    r = { rx, rz, tiles, expect: existsSync(path) ? sha256HexNative(readFileSync(path)) : null, touched: false };
    this.regions.set(key, r);
    return r;
  }

  /** The tile of chunk column (cx, cz) (null: absent, the layer passes there). */
  tile(cx: number, cz: number): ColumnTile | null {
    const r = this.region(cx, cz);
    return r.tiles.get((cz - r.rz * this.side) * this.side + (cx - r.rx * this.side)) ?? null;
  }

  /** Sets a tile (canonical: null where it is all defaults); its earlier state goes into {@link before} once. */
  set(cx: number, cz: number, tile: ColumnTile | null): void {
    const r = this.region(cx, cz);
    const i = (cz - r.rz * this.side) * this.side + (cx - r.rx * this.side);
    const key = `${cx},${cz}`;
    if (!this.seen.has(key)) {
      this.seen.add(key);
      this.before.push({ layer: this.l.id, file: this.file, tx: cx, tz: cz, before: encodeColumnTile(this.form, this.tileSide, r.tiles.get(i) ?? null) });
    }
    const t = canonicalColumnTile(this.form, this.tileSide, tile);
    if (t === null) r.tiles.delete(i);
    else r.tiles.set(i, t);
    r.touched = true;
  }

  /** The changed regions' files: staged (written), removed (no tile left), and the layer's listing for this grid after. */
  finish(listed: readonly string[]): { staged: StagedFile[]; removed: string[]; files: string[] } {
    const m = this.w.manifest;
    const dir = join(this.w.dir, layerFolder(this.l.id));
    const files = new Set(listed);
    const staged: StagedFile[] = [];
    const removed: string[] = [];
    for (const r of this.regions.values()) {
      if (!r.touched) continue;
      const name = columnGridFileName(this.file, r.rx, r.rz);
      const tiles = [...r.tiles].map(([i, tile]) => ({ tx: i % this.side, tz: Math.floor(i / this.side), tile }));
      const bytes = encodeColumnGrid({ worldId: hexToBytes(m.worldId), layerId: this.l.id, rx: r.rx, rz: r.rz, edge: m.edge, footprint: m.footprint, form: this.form }, tiles, zstdCompress);
      if (bytes === null) {
        files.delete(name);
        if (r.expect !== null) removed.push(name);
      } else {
        files.add(name);
        staged.push({ dir, name, bytes, expect: r.expect });
      }
    }
    return { staged, removed, files: [...files].sort() };
  }
}

/** The box of cells round the covered columns (all rows: the dirty columns read x and z only). */
function columnsBox(xs: readonly number[], zs: readonly number[]): CellBox {
  return { minX: Math.min(...xs), minY: WORLD_CELL_MIN_Y, minZ: Math.min(...zs), maxX: Math.max(...xs), maxY: WORLD_CELL_MAX_Y, maxZ: Math.max(...zs) };
}

export class LayerColumnStrokes {
  constructor(private readonly host: ColumnStrokeHost) {}

  /** Which layer a column stroke edits, or why it cannot. */
  private target(w: OpenWorld, cmd: EditLayerCommand): { layer: VoxelLayer; index: number } | Refusal {
    const layers = w.manifest.layers;
    if (layers === undefined) return refuse('layer_not_found', 'not_found', `voxel world ${w.name} is no layer stack: add a height or paint layer first (addVoxelLayer)`, '/args/command/layer');
    const l = layers.find((x) => x.id === cmd.layer);
    if (l === undefined) return refuse('layer_not_found', 'not_found', `the world has no layer ${cmd.layer}`, '/args/command/layer');
    const target = EDIT_LAYER_OP_TARGET[cmd.op];
    if (!(target.kinds as readonly string[]).includes(l.kind)) {
      if (!isManualLayerKind(l.kind)) return refuse('layer_not_manual', 'validation', `layer ${l.id} (${l.name}) is a ${l.kind} layer, which changes only through its own sources and settings: a ${cmd.op} lands on a ${target.kinds.join(' or ')} layer`, '/args/command/layer');
      return refuse('layer_wrong_kind', 'validation', `layer ${l.id} (${l.name}) is a ${l.kind} layer: a ${cmd.op} edits a ${target.kinds.join(' or ')} layer${l.kind === 'sculpt' ? ' (a voxel stroke, editVoxels, edits a sculpt layer)' : ''}`, '/args/command/layer');
    }
    const stack = compiledLayers(layers);
    const unbuilt = [l, ...stack].find((x) => (x === l || x.on) && !LAYER_KIND_TABLE[x.kind].folded);
    if (unbuilt !== undefined) return refuse('layer_not_built', 'conflict', `voxel world ${w.name}'s stack holds a ${unbuilt.kind} layer, which the compile does not evaluate yet: no stroke lands on it until it does`);
    return { layer: l, index: stack.findIndex((x) => x.id === l.id) };
  }

  /** A smooth's reads: the ground's height at the layer over the covered tiles and their ring, and its mean round a column. */
  private smoothReads(w: OpenWorld, l: VoxelLayer, index: number, tiles: ReadonlyArray<readonly [number, number]>): ColumnOpReads {
    const stack = compiledLayers(w.manifest.layers!);
    const upTo = [...stack.slice(0, index), { ...l, on: true } as VoxelLayer];
    const cols = new Map<string, readonly [number, number]>();
    for (const [cx, cz] of tiles) for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) cols.set(`${cx + dx},${cz + dz}`, [cx + dx, cz + dz]);
    const splines = upTo.some((x) => x.kind === 'spline' && x.on) ? this.host.splines(w).map((x) => x.definition) : [];
    const biomes = upTo.some((x) => x.kind === 'biome' && x.on) ? this.host.biomes(w) : {};
    const heights = foldColumnHeights(w.dir, { worldId: w.manifest.worldId, edge: w.manifest.edge, layout: w.manifest.layout, footprint: w.manifest.footprint }, upTo, [...cols.values()], splines, biomes);
    const e = w.manifest.edge;
    const at = (x: number, z: number): number => {
      const cx = Math.floor(x / e);
      const cz = Math.floor(z / e);
      return heights.get(`${cx},${cz}`)?.[(z - cz * e) * e + (x - cx * e)] ?? Number.NaN;
    };
    const r = EDIT_LAYER_SMOOTH_COLUMNS;
    return {
      smooth: (x, z) => {
        const h = at(x, z);
        if (Number.isNaN(h)) return null;
        let sum = 0;
        let n = 0;
        for (let dx = -r; dx <= r; dx++) {
          for (let dz = -r; dz <= r; dz++) {
            const v = at(x + dx, z + dz);
            if (Number.isNaN(v)) continue;
            sum += v;
            n++;
          }
        }
        return { h, mean: sum / n };
      },
    };
  }

  /** The layer entry with one of its grids' listings set (`m`: its mask's, switched on when the layer had none). */
  private withFiles(l: VoxelLayer, file: 'c' | 'm', files: readonly string[], maskOn?: boolean): VoxelLayer {
    if (file === 'c') return { ...l, files } as VoxelLayer;
    return { ...l, mask: { on: maskOn ?? l.mask?.on ?? true, files } } as VoxelLayer;
  }

  /** The layer's grid files and the manifest naming them, one staged write; the files left with no tile removed after. A refusal, or null once written. */
  private write(w: OpenWorld, next: VoxelLayer, staged: readonly StagedFile[], removed: readonly string[]): Refusal | null {
    const was = w.manifest;
    w.manifest = { ...was, layers: was.layers!.map((x) => (x.id === next.id ? next : x)) };
    const out = this.host.save(w, staged);
    if (!out.ok) {
      if (w.manifest.revision === was.revision) w.manifest = was;
      return out.kind === 'external' ? changedRefusal(w, out.changed) : refuse('write_failed', 'internal', `voxel world ${w.name}: ${out.why}`);
    }
    for (const name of removed) rmSync(join(w.dir, layerFolder(next.id), name), { force: true });
    return null;
  }

  /** `editLayer` (in the world's queue, after its checks): the stroke into the layer's grid, its undo step, the compile after it. */
  async stroke(w: OpenWorld, a: Record<string, unknown>, requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    let cmd: EditLayerCommand;
    try {
      cmd = canonicalEditLayer(a.command);
    } catch (e) {
      if (e instanceof EditCommandError) return refuse('invalid_args', 'validation', e.message, `/args/command${e.path}`);
      throw e;
    }
    if (cmd.world !== w.name) return refuse('invalid_args', 'validation', `command.world names ${cmd.world}, the command's world is ${w.name}`, '/args/command/world');
    const t = this.target(w, cmd);
    if ('ok' in t) return t;
    const { layer: l, index } = t;
    if (cmd.op === 'biome' && l.kind === 'biome' && !l.settings.biomes.some((b) => b.id === cmd.biome)) return refuse('biome_not_found', 'not_found', `layer ${l.id} (${l.name})'s table names no biome ${String(cmd.biome)}: add the biome to the layer first (setVoxelLayer {biomes})`, '/args/command/biome');
    const mask = EDIT_LAYER_OP_TARGET[cmd.op].mask;
    const file = mask ? 'm' : 'c';
    const e = w.manifest.edge;
    const cover = [...dabCoverage(cmd, e).values()].sort((p, q) => p.cx - q.cx || p.cz - q.cz);
    const grid = new GridEdit(w, l, file);
    let samples = 0;
    const xs: number[] = [];
    const zs: number[] = [];
    try {
      const reads = cmd.op === 'smooth' ? this.smoothReads(w, l, index, cover.map((c) => [c.cx, c.cz] as const)) : {};
      for (const c of cover) {
        const out = applyColumnOp(grid.form, e, grid.tile(c.cx, c.cz), c, cmd, reads);
        if (out.changed === 0) continue;
        samples += out.changed;
        grid.set(c.cx, c.cz, out.tile);
        xs.push(c.cx * e, c.cx * e + e - 1);
        zs.push(c.cz * e, c.cz * e + e - 1);
      }
    } catch (err) {
      return refuse('region_damaged', 'conflict', `voxel world ${w.name}: layer ${l.id}'s grid cannot be read (${err instanceof Error ? err.message : String(err)})`);
    }
    if (samples === 0) return refuse('no_change', 'validation', 'the stroke changes no sample of the layer');
    const maskMade = mask && l.mask === undefined;
    const { staged, removed, files } = grid.finish(mask ? (l.mask?.files ?? []) : l.files);
    const before = w.manifest.revision;
    const refused = this.write(w, this.withFiles(l, file, files), staged, removed);
    if (refused !== null) return refused;
    const id = await w.undo.put(grid.before);
    const box = columnsBox(xs, zs);
    const stroke = this.host.nextStroke();
    w.history.push({ stroke, id, cells: 0, box, parts: 0, materialSwaps: [], columns: { layer: l.id, maskMade } });
    // A new edit ends the redo of what was undone before it.
    for (const x of w.redo.splice(0)) await w.undo.drop(x.id);
    const t1 = performance.now();
    // A mask switched on changes every region's key, not only the stroke's: the rest are keyed again.
    const compiled = await this.host.compiler.follow(w, index, [box]);
    if (maskMade) this.host.compiler.rekey(w);
    const answer = await this.host.strokes.answer(w, { op: 'editLayer', requestId, before, stroke, cells: compiled.compiled?.cells ?? 0, box, boxes: [box], compiled, layer: l.id, t0, t1 });
    return this.host.strokes.remember(w, requestId, { ...answer, layers: { ...answer.layers!, samples } });
  }

  /** Takes back (`undo`) or applies again (`redo`) the newest column stroke of a world (`from`'s last), moving it to `to`. */
  async step(w: OpenWorld, op: VoxelStepDirection, from: HistoryEntry[], to: HistoryEntry[], requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    const top = from[from.length - 1]!;
    const cols = top.columns!;
    const stack = compiledLayers(w.manifest.layers ?? []);
    const l = stack.find((x) => x.id === cols.layer);
    const gone = (why: string): Refusal => refuse('history_gone', 'conflict', `voxel world ${w.name}: column stroke ${top.stroke} cannot be ${op === 'undo' ? 'undone' : 'redone'} (${why})`);
    if (l === undefined) {
      from.pop();
      return gone(`the world has no layer ${cols.layer} any more`);
    }
    from.pop();
    let record: TileUndo[];
    try {
      record = (await w.undo.take(top.id)).filter(isTileUndo);
    } catch (e) {
      return gone(`its record is lost: ${e instanceof Error ? e.message : String(e)}`);
    }
    const file = record[0]?.file ?? 'c';
    const grid = new GridEdit(w, l, file);
    try {
      for (const u of record) grid.set(u.tx, u.tz, decodeColumnTile(grid.form, u.before));
    } catch (e) {
      from.push({ ...top, id: await w.undo.put(record) });
      return refuse('region_damaged', 'conflict', `voxel world ${w.name}: layer ${l.id}'s grid cannot be read (${e instanceof Error ? e.message : String(e)})`);
    }
    const { staged, removed, files } = grid.finish(file === 'm' ? (l.mask?.files ?? []) : l.files);
    // A mask the stroke switched on goes with its undo once no file of it is left, and comes back with its redo.
    let next = this.withFiles(l, file, files);
    if (file === 'm' && cols.maskMade && op === 'undo' && files.length === 0) {
      const { mask: _off, ...rest } = next;
      next = rest as VoxelLayer;
    }
    const before = w.manifest.revision;
    const refused = this.write(w, next, staged, removed);
    if (refused !== null) {
      from.push({ ...top, id: await w.undo.put(record) });
      return refused;
    }
    to.push({ ...top, id: await w.undo.put(grid.before) });
    const t1 = performance.now();
    const boxes = top.boxes ?? [top.box];
    const compiled = await this.host.compiler.follow(w, stack.findIndex((x) => x.id === l.id), boxes);
    if (cols.maskMade) this.host.compiler.rekey(w);
    const answer = await this.host.strokes.answer(w, { op, requestId, before, stroke: top.stroke, cells: compiled.compiled?.cells ?? 0, box: top.box, boxes, compiled, layer: l.id, t0, t1 });
    return this.host.strokes.remember(w, requestId, answer);
  }
}
