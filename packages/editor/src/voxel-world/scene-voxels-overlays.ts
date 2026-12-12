/**
 * The Scene view's voxel debug views as its worker makes them (the View menu's Voxels: Regions, Walk graph,
 * Roles, Barriers): each view on is built for each open world round where the view looks by the voxel world page's own
 * builders (debug-overlay-geometry.ts) and sent to the page as arrays, again when what it reads changed, the focus
 * moved to another chunk or the view was switched on, at most twice a second. Regions cover the world's near ring
 * (its load radius and height); the walk graph, the roles and the barriers cover the page's reach round the focus, as the voxel
 * world page draws them (each standing cell or each surface face over the whole ring would be millions of faces).
 * A structure grid's roles and barriers are its own cells, placed where its object stands. Nothing is stored or lit.
 */
import { VOXEL_SIZE_M, type ChunkBox, type GridFrame, type VoxelStreamer, type WorldRingMetres } from '@thirdlight/voxel';
import { barrierOverlayGeometry, OVERLAY_REBUILD_MS, PAGE_OVERLAY_REACH, regionOverlayGeometry, roleOverlayGeometry, walkOverlayGeometry, type OverlayCells, type OverlayReach } from './debug-overlay-geometry';
import type { SceneRooms } from './scene-voxels-rooms';
import { VOXEL_VIEW_KINDS, type SceneVoxelsOut, type VoxelViewKind, type VoxelViewsOn } from './scene-voxels-wire';

/** What a view reads of a world the worker streams. */
export interface OverlayWorld {
  readonly name: string;
  readonly streamer: VoxelStreamer;
  readonly rooms: SceneRooms;
  readonly ring: WorldRingMetres;
  /** The structure grids streamed now: their streamer, the chunks they hold and where they stand. */
  grids(): readonly { readonly streamer: VoxelStreamer; readonly extent: ChunkBox; readonly frame: GridFrame }[];
}

const NO_ORIGIN: OverlayCells = Object.freeze({ x: 0, y: 0, z: 0 });

/** The near ring's reach in chunks: the load radius across, the load height up and down. */
export function ringReach(ring: WorldRingMetres, chunkEdge: number): OverlayReach {
  const m = chunkEdge * VOXEL_SIZE_M;
  return { across: Math.ceil(ring.loadRadius / m), up: Math.ceil(ring.loadHeight / m) };
}

interface Built {
  /** What the view was built from (its source's version, the focus chunk): built again when it differs. */
  key: string;
  at: number;
}

export class SceneOverlays {
  private on: VoxelViewsOn = { regions: false, walk: false, roles: false, barriers: false };
  /** Per world and view, what was last sent. */
  private readonly built = new Map<string, Map<VoxelViewKind, Built>>();
  /** Per world, chunks arrived, changed or left (what the roles read). */
  private readonly activity = new Map<string, number>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly post: (m: SceneVoxelsOut, transfer: Transferable[]) => void,
    /** Where the view looks now (cells; null: not told yet). */
    private readonly focus: () => OverlayCells | null,
  ) {}

  get views(): Readonly<VoxelViewsOn> {
    return this.on;
  }

  /** The views switched: one switched off is cleared on the page at once (an empty overlay); one on is built. */
  set(views: VoxelViewsOn, worlds: Iterable<OverlayWorld>): void {
    const was = this.on;
    this.on = { ...views };
    for (const w of worlds) {
      w.rooms.setWalk(views.walk);
      for (const k of VOXEL_VIEW_KINDS) {
        if (was[k] && !views[k]) {
          this.built.get(w.name)?.delete(k);
          this.post({ t: 'overlay', world: w.name, kind: k, positions: new Float32Array(0), colours: new Float32Array(0), counts: {} }, []);
        }
      }
      this.poke(w);
    }
  }

  /** Chunks of `world` arrived, changed or left: the roles read them again when due. */
  touched(world: string): void {
    this.activity.set(world, (this.activity.get(world) ?? 0) + 1);
  }

  /** Builds what is due for `w` round where the view looks now, or once the rebuild interval has passed. */
  poke(w: OverlayWorld): void {
    const focus = this.focus();
    if (focus === null || !VOXEL_VIEW_KINDS.some((k) => this.on[k])) return;
    const now = performance.now();
    const built = this.built.get(w.name) ?? new Map<VoxelViewKind, Built>();
    this.built.set(w.name, built);
    let wait = Infinity;
    for (const k of VOXEL_VIEW_KINDS) {
      if (!this.on[k]) continue;
      const key = this.keyOf(w, k, focus);
      const b = built.get(k);
      if (b !== undefined && b.key === key) continue;
      const since = b === undefined ? Infinity : now - b.at;
      if (since < OVERLAY_REBUILD_MS) {
        wait = Math.min(wait, OVERLAY_REBUILD_MS - since);
        continue;
      }
      built.set(k, { key, at: now });
      this.build(w, k, focus);
    }
    if (wait !== Infinity && !this.timers.has(w.name)) this.timers.set(w.name, setTimeout(() => {
      this.timers.delete(w.name);
      this.poke(w);
    }, wait));
  }

  /** A world closed: what it built is forgotten. */
  forget(world: string): void {
    this.built.delete(world);
    this.activity.delete(world);
    const t = this.timers.get(world);
    if (t !== undefined) clearTimeout(t);
    this.timers.delete(world);
  }

  private keyOf(w: OverlayWorld, k: VoxelViewKind, f: OverlayCells): string {
    const s = w.streamer.grid.shift;
    const chunk = `${f.x >> s},${f.y >> s},${f.z >> s}`;
    const source = k === 'regions' ? w.rooms.stitch.changes : k === 'walk' ? (w.rooms.walk?.version ?? -1) : (this.activity.get(w.name) ?? 0);
    return `${source}|${chunk}`;
  }

  private build(w: OverlayWorld, k: VoxelViewKind, focus: OverlayCells): void {
    const grid = w.streamer.grid;
    if (k === 'regions') {
      const g = regionOverlayGeometry(w.rooms.stitch, grid, focus, ringReach(w.ring, grid.edge), NO_ORIGIN);
      this.send(w.name, k, g.positions, g.colours, undefined, g.counts);
    } else if (k === 'walk') {
      const walk = w.rooms.walk;
      if (walk === null) return;
      const g = walkOverlayGeometry(walk, grid, focus, PAGE_OVERLAY_REACH, NO_ORIGIN);
      this.send(w.name, k, g.positions, g.colours, g.lines, g.counts);
    } else {
      const s = grid.shift;
      const r = PAGE_OVERLAY_REACH;
      const c = [focus.x >> s, focus.y >> s, focus.z >> s] as const;
      const read = (st: VoxelStreamer) => ({ grid: st.grid, chunk: (cx: number, cy: number, cz: number, out: Parameters<VoxelStreamer['overlay']['exportChunk']>[3]) => st.isResident(cx, cy, cz) && st.overlay.exportChunk(cx, cy, cz, out) });
      const build = k === 'roles' ? roleOverlayGeometry : barrierOverlayGeometry;
      const parts = [build(read(w.streamer), [c[0] - r.across, c[1] - r.up, c[2] - r.across], [c[0] + r.across, c[1] + r.up, c[2] + r.across], NO_ORIGIN)];
      // A grid's own cells, each vertex placed into the world where its object stands.
      for (const g of w.grids()) parts.push(build(read(g.streamer), g.extent.min, g.extent.max, NO_ORIGIN, undefined, (p) => p.splice(0, 3, ...g.frame.toWorld(p[0]!, p[1]!, p[2]!))));
      const counts: Record<string, number> = {};
      for (const p of parts) for (const [name, n] of Object.entries(p.counts)) counts[name] = (counts[name] ?? 0) + n;
      this.send(w.name, k, joined(parts.map((p) => p.positions)), joined(parts.map((p) => p.colours)), undefined, counts);
    }
  }

  private send(world: string, kind: VoxelViewKind, positions: Float32Array, colours: Float32Array, lines: Float32Array | undefined, counts: Readonly<Record<string, number>>): void {
    this.post({ t: 'overlay', world, kind, positions, colours, ...(lines !== undefined ? { lines } : {}), counts }, [positions.buffer, colours.buffer, ...(lines !== undefined ? [lines.buffer] : [])]);
  }
}

function joined(parts: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
