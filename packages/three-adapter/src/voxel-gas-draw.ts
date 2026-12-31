/**
 * A view's gas (fog) near the eye: its chunks' gas parts (the voxel derive's
 * runs and per-cell densities, derived-gas.ts) fed into fog's density window
 * (fog-density-window.ts), which the march draws (fog-march.ts, a stage of
 * the post stack). The view hands the march its window, its frame and its
 * gases' looks from the surface's material table (`VoxelSurface.tableEntry`:
 * colour, density, lit share, glow and detail noise), so a record's change
 * reaches the fog with no part read again.
 *
 * - **No gas, nothing**: the window is made with the first gas part the view
 *   draws and let go when the last leaves; while there is none the march is
 *   not in the post stack.
 * - **The density overlay** (an editor's switch) is the march's: each pixel
 *   coloured by the densest gas its ray crosses.
 * - **Players far from each other** have a window each round their own eye
 *   (`picture-groups.ts`), fed the same parts; the march draws a picture with
 *   the one round its player.
 * - **Structure grids**: a grid's view keeps its chunks' gas and tells its
 *   world's view when it changes (`onChanged`); the world's window draws it
 *   inside the grid's box (fog-density-window.ts). A grid's view makes no
 *   window of its own.
 * - **The eye's run** (a diagnostic): the run of gas the camera stands in, as
 *   the chunks' parts give it, looked up when the march draws a frame.
 */
import * as THREE from 'three';
import { GAS_DENSITY_FULL, gasRunAt, VOXEL_SIZE_M, type ChunkGrid, type FloatingOrigin, type GasPart } from '@thirdlight/voxel';
import { FogDensityWindow, type FogWindowGrid, type FogWindowRenderer, type FogWindowShape } from './fog-density-window';
import { fogThinGas, type FogMarchSource, type FogSlotLook } from './fog-march';
import { PerGroup } from './picture-groups';
import type { VoxelSurface } from './voxel-surface';

/** How many chunks up or down a run is followed across chunk and section borders (far more than a detail ring is tall). */
const GAS_RUN_STEPS = 64;

const BOX_LO = new THREE.Vector3();
const BOX_HI = new THREE.Vector3();

/** The eye's gas: the run of its column it stands in (rows of the view's grid, a row past the last), its material and its cells' mean density (0 … 1). */
export interface GasEyeRun {
  readonly y0: number;
  readonly y1: number;
  readonly material: number;
  readonly density: number;
}

/** What a view's chunk draw holds of its gas: its gas part (what the window reads, the runs the eye is looked up in), and the draw's bytes. */
export interface GasHolder {
  gasPart: GasPart | null;
  readonly bytes: number;
}

/** What {@link VoxelGasDraws} needs of its view. */
export interface VoxelGasDrawsOptions {
  readonly surface: VoxelSurface;
  readonly grid: ChunkGrid;
  readonly origin: FloatingOrigin;
  /** The view's root: the window and the eye are placed in its frame. */
  readonly root: THREE.Object3D;
  /** Whether gas is drawn (false: a comparison of what drawing it costs). */
  readonly drawn: boolean;
  /** A drawn level-0 chunk's draw. */
  readonly find: (cx: number, cy: number, cz: number) => GasHolder | undefined;
  /** A structure grid's view: told when a chunk's gas arrived, changed or left (its world's window draws it); no window is made here. */
  readonly onChanged?: (cx: number, cy: number, cz: number) => void;
}

/** A view's gas: its density window, fed by its chunks' gas parts, and what the march reads of the view. */
export class VoxelGasDraws implements FogMarchSource {
  /** Chunks whose gas part was replaced alone (no other part of their draw changed). */
  sets = 0;
  /** The run the eye stood in at the march's last frame (null: not in gas). */
  eyeRun: GasEyeRun | null = null;
  /** Fog's density windows, one for each group of pictures near each other (null: no gas drawn yet, or none left). */
  private windows: PerGroup<FogDensityWindow> | null = null;
  /** Whether the march draws this view's gas as the density overlay. */
  overlay = false;
  /** Chunks whose gas arrived, changed or left before the window was made (it reads them when it is). */
  private readonly touched = new Map<string, readonly [number, number, number]>();
  /** The drawn chunks whose gas arrived or changed (those still holding it are the chunks holding gas). */
  private readonly held = new Map<string, readonly [number, number, number]>();
  /** The structure grids standing in this (world) view's world, and those whose gas, place or box changed before the window was made. */
  private grids: (() => readonly FogWindowGrid[]) | null = null;
  private readonly gridsTouched = new Set<number>();
  /** Bumped when any chunk's gas changes: the eye's run is looked up again. */
  private version = 0;
  private seen = { version: -1, x: NaN, y: NaN, z: NaN };
  private readonly at = new THREE.Vector3();

  constructor(private readonly opts: VoxelGasDrawsOptions) {}

  /** The density window round the first picture's eye (null: no gas drawn yet, or none left). */
  get window(): FogDensityWindow | null {
    return this.windows?.first ?? null;
  }

  /** The one round the eye of the picture `camera` sees. */
  windowOf(camera: THREE.Camera): FogDensityWindow | null {
    return this.windows?.of(camera) ?? null;
  }

  /** The view's root (the window's frame). */
  get root(): THREE.Object3D {
    return this.opts.root;
  }

  /** Shows or hides the density overlay (an editor's switch); nothing is compiled or rebuilt. */
  setOverlay(on: boolean): void {
    this.overlay = on;
  }

  /** The floating origin in metres. */
  originM(): readonly [number, number, number] {
    const o = this.opts.origin.origin;
    return [o.x * VOXEL_SIZE_M, o.y * VOXEL_SIZE_M, o.z * VOXEL_SIZE_M];
  }

  /** A gas material's look from the surface's material table. */
  gasLook(material: number): FogSlotLook {
    const e = this.opts.surface.tableEntry(material);
    return { colour: [e.gas[0], e.gas[1], e.gas[2]], perMetre: e.gas[3], lit: e.gasLight[0], glow: e.gasLight[1], noiseMetres: e.gasLight[2], regrowSeconds: e.gasLight[3] };
  }

  /** What a chunk's draw keeps of a gas part (null: gas not drawn, or none). */
  kept(part: GasPart | null | undefined): GasPart | null {
    return this.opts.drawn && part != null && part.runCount > 0 ? part : null;
  }

  /** A drawn level-0 chunk's gas arrived, changed or left: the density window reads its part again (a grid's view: its world's is told). */
  changed(cx: number, cy: number, cz: number): void {
    if (!this.opts.drawn) return;
    this.version++;
    const key = `${cx},${cy},${cz}`;
    // Read when asked ({@link gasChunks}): a chunk leaving may still be found until its draw is gone.
    this.held.set(key, [cx, cy, cz]);
    if (this.opts.onChanged !== undefined) return this.opts.onChanged(cx, cy, cz);
    if (this.windows !== null) for (const w of this.windows.all) w.touch(cx, cy, cz);
    else this.touched.set(key, [cx, cy, cz]);
  }

  /** A drawn chunk's gas part (null: none). */
  part(cx: number, cy: number, cz: number): GasPart | null {
    return this.opts.find(cx, cy, cz)?.gasPart ?? null;
  }

  /** The drawn chunks holding gas (those whose gas left are let go here). */
  *gasChunks(): IterableIterator<readonly [number, number, number]> {
    for (const [key, c] of this.held) {
      if (this.part(c[0], c[1], c[2]) !== null) yield c;
      else this.held.delete(key);
    }
  }

  /** The structure grids standing in this world view's world (what its window draws inside their boxes). */
  setGrids(grids: () => readonly FogWindowGrid[]): void {
    this.grids = grids;
  }

  /** A structure grid's gas arrived, changed or left, or its place or box changed: its box's texels are read again. */
  gridChanged(id: number): void {
    if (this.windows !== null) for (const w of this.windows.all) w.touchGrid(id);
    else this.gridsTouched.add(id);
  }

  /**
   * The density windows' frame: made (in `shape`) once a chunk the view draws holds gas, made again when the tier's
   * shape changes, moved with the eyes (the cameras of the frame's pictures, the first's first), fed the chunks touched
   * within the `fogWindow` slice (`now`: the page's clock; absent: all of them), and let go when no chunk holds gas.
   */
  windowFrame(renderer: FogWindowRenderer | null, cameras: readonly THREE.Camera[], shape: FogWindowShape, now?: () => number): void {
    if (this.opts.onChanged !== undefined) return;
    if (this.window !== null && !this.window.fits(shape)) {
      for (const c of this.window.known()) this.touched.set(`${c[0]},${c[1]},${c[2]}`, c);
      this.dispose();
    }
    if (this.windows === null) {
      let gas = false;
      for (const c of this.touched.values()) gas ||= (this.opts.find(c[0], c[1], c[2])?.gasPart ?? null) !== null;
      const grids = this.grids?.() ?? [];
      gas ||= grids.some((g) => g.gasChunks()[Symbol.iterator]().next().done !== true);
      if (!gas) {
        this.touched.clear();
        this.gridsTouched.clear();
        return;
      }
      const listed = this.grids;
      const make = (): FogDensityWindow =>
        new FogDensityWindow(shape, {
          chunkEdge: this.opts.grid.edge,
          part: (cx, cy, cz) => this.part(cx, cy, cz),
          thin: (material) => fogThinGas(shape.windowCellM, this.gasLook(material)),
          ...(listed !== null ? { grids: listed } : {}),
        });
      const first = make();
      this.windows = new PerGroup(first, make, (w) => w.dispose());
      for (const c of this.touched.values()) first.touch(c[0], c[1], c[2]);
      // Every grid's box is read: its texels hold its gas (or none), never the world's.
      for (const g of grids) first.touchGrid(g.id);
      this.touched.clear();
      this.gridsTouched.clear();
    }
    if (renderer === null) return;
    const { windows } = this;
    const { size, texelM } = windows.first;
    windows.follow(cameras, (size[0] * texelM) / 2, size[0] / size[1], (window, from) => window.startFrom(renderer, from));
    const o = this.opts.origin.origin;
    windows.each((window, { middle }) => {
      const p = this.opts.root.worldToLocal(this.at.copy(middle));
      window.frame(renderer, [p.x / VOXEL_SIZE_M + o.x, p.y / VOXEL_SIZE_M + o.y, p.z / VOXEL_SIZE_M + o.z], [o.x, o.y, o.z], now);
    });
    if (windows.first.empty) this.dispose();
  }

  /** The box (world metres) of the density window round the eye of the picture `camera` sees (absent: the first's): what stands in it the march draws (null: none). */
  windowBox(camera?: THREE.Camera): { readonly lo: readonly [number, number, number]; readonly hi: readonly [number, number, number] } | null {
    const w = camera === undefined ? this.window : this.windowOf(camera);
    if (w === null) return null;
    const b = w.box.value as THREE.Vector4;
    const lo = this.opts.root.localToWorld(BOX_LO.set(b.x, b.y, b.z));
    const hi = this.opts.root.localToWorld(BOX_HI.set(b.x + w.size[0] * w.texelM, b.y + w.size[1] * w.texelM, b.z + w.size[2] * w.texelM));
    return { lo: [lo.x, lo.y, lo.z], hi: [hi.x, hi.y, hi.z] };
  }

  /** Gives a drawn chunk its new gas part (only its gas changed); its surfaces, pieces and liquid stay. Returns its draw's bytes (0: not drawn). */
  set(cx: number, cy: number, cz: number, part: GasPart | null | undefined): number {
    const m = this.opts.find(cx, cy, cz);
    if (m === undefined) return 0;
    this.sets++;
    m.gasPart = this.kept(part);
    this.changed(cx, cy, cz);
    return m.bytes;
  }

  /** The gas run holding cell (x, y, z) of the view's grid as its chunk's part gives it (rows of the grid), or null. */
  private cellRun(x: number, y: number, z: number): { y0: number; y1: number; material: number; sum: number } | null {
    const e = this.opts.grid.edge;
    const cx = Math.floor(x / e);
    const cy = Math.floor(y / e);
    const cz = Math.floor(z / e);
    const r = gasRunAt(this.opts.find(cx, cy, cz)?.gasPart, x - cx * e, y - cy * e, z - cz * e);
    return r === null ? null : { y0: r.y0 + cy * e, y1: r.y1 + cy * e, material: r.material, sum: r.sum };
  }

  /** The whole run of one gas holding cell (x, y, z): its chunk's run joined with those over and under it across section and chunk borders. */
  runAt(x: number, y: number, z: number): GasEyeRun | null {
    const first = this.cellRun(x, y, z);
    if (first === null) return null;
    let { y0, y1, sum } = first;
    for (let k = 0; k < GAS_RUN_STEPS; k++) {
      const up = this.cellRun(x, y1, z);
      if (up === null || up.material !== first.material) break;
      y1 = up.y1;
      sum += up.sum;
    }
    for (let k = 0; k < GAS_RUN_STEPS; k++) {
      const down = this.cellRun(x, y0 - 1, z);
      if (down === null || down.material !== first.material) break;
      y0 = down.y0;
      sum += down.sum;
    }
    return { y0, y1, material: first.material, density: sum / ((y1 - y0) * GAS_DENSITY_FULL) };
  }

  /** Before a frame the march draws: where the camera stands in the view's gas (a diagnostic). */
  frame(camera: THREE.Camera): void {
    const c = camera.matrixWorld.elements;
    const p = this.opts.root.worldToLocal(this.at.set(c[12]!, c[13]!, c[14]!));
    const o = this.opts.origin.origin;
    const cell = [Math.floor(p.x / VOXEL_SIZE_M + o.x), Math.floor(p.y / VOXEL_SIZE_M + o.y), Math.floor(p.z / VOXEL_SIZE_M + o.z)] as const;
    const s = this.seen;
    if (s.version !== this.version || s.x !== cell[0] || s.y !== cell[1] || s.z !== cell[2]) {
      this.seen = { version: this.version, x: cell[0], y: cell[1], z: cell[2] };
      this.eyeRun = this.runAt(...cell);
    }
  }

  dispose(): void {
    for (const w of this.windows?.all ?? []) w.dispose();
    this.windows = null;
  }
}
