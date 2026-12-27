/**
 * The editor Scene view's voxel worlds, streamed off the page's thread: a
 * world named by a `voxelWorld` object in the open scenes is opened from
 * the backend's voxel route (its region files read by range), streamed
 * around where the view looks, decoded and derived in module workers this
 * worker starts, and each streamer task's chunk draws go to the page as one
 * transferred batch (the batcher Play's simulation uses), drawn there by the
 * same chunk views. Nothing collides: the editor has no bodies.
 *
 * Edits reach the files through the command route (the editor's, MCP's);
 * the editor feed's `voxelsChanged` comes here, and the chunks it names are
 * read again and swap in together. A revision missed (the feed is best
 * effort) or files changed behind the backend: the world is read again whole.
 * The far nodes over a change follow once the backend's far cache has it,
 * which an edit mode puts off until it is left: the page hears whether they
 * wait (`farView`) and can ask for them now (`farNow`).
 * A kit or piece seed change sets the streamer's piece table, which derives
 * again only the chunks whose pieces it changes, swapping in as one group.
 *
 * Streaming runs while there is work (the streamer's `settle`) and waits
 * for the next focus move or change once everything around the focus is
 * drawn, so an idle view costs nothing here.
 *
 * A world's structure grids stream beside it where the page says their
 * objects place them (scene-voxels-grids.ts); a change naming a grid's
 * chunks reads only those again. A pick walks every world and its grids,
 * each grid in its own frame (`walkWithGrids`), and with `far` the far
 * nodes drawn too (kept for the walk as they arrive, as Play's host keeps
 * them): what the world map's jump lands on.
 *
 * Each world's open regions are stitched here as a game's world host stitches them, its structure grids' stamps
 * included (scene-voxels-rooms.ts), and its batcher answers the rooms the page's see-through subjects stand in
 * (`roomFocus`), so the Scene view's See-through and Cut-away previews fade and cut a voxel room as Play does. The
 * View menu's voxel debug views (`views`: regions, the walk graph, roles) are built here from the same and sent to
 * the page as arrays (scene-voxels-overlays.ts).
 *
 * The world map (`map`): while its camera is set every world and grid lets
 * its near field go and reads no chunk, and each world's far field is
 * selected from the camera, so the whole world draws from its far nodes.
 * Cleared, they stream round the focus again.
 *
 * Ground cover grows on a world as in a game (`@thirdlight/voxel`
 * cover-stream.ts): the page hands over what the project's dressings grow
 * and the props to keep clear of; a column's cover is made in the world's
 * pool after its chunks are drawn and leaves with the draw batches. The
 * grids' stamps close the world's cells where they stand (nothing grows under
 * a floor), and each grid's floors grow their own cover in the grid's frame
 * (scene-voxels-grids.ts).
 */
import { readAgain, UNREACHABLE_WAIT_MS, UnreachableError } from '@thirdlight/shared';
import { ChunkCoverStream, ChunkDrawBatcher, chunksPerRegionSide, STAMP_CLASS, type CoverClearBoxes, type FlowField, chunkDrawBatchTransfer, chunkKey, FarWalkNodes, flowArrowsIn, residentFlowCells, streamerSurfaceSource, streamerWalkSource, VOXEL_SIZE_M, walkRay, walkWithGrids, worldPieceTable, worldStreamer, type ChunkCoord, type PlacedGrid, type PieceKitSource, type ReliefSettings, type VoxelStreamer, type WalkSource } from '@thirdlight/voxel';
import { RangeWorld, type FarView, type WorldChange } from './range-world';
import { SceneOverlays, type OverlayWorld } from './scene-voxels-overlays';
import { SceneRooms } from './scene-voxels-rooms';
import { SceneGridStream } from './scene-voxels-grids';
import { regionsExtent, sceneSurfaceRead, type SceneRoomsState, type SceneSurfaceRead, type SceneVoxelsIn, type SceneVoxelsOut } from './scene-voxels-wire';

interface Streamed {
  readonly name: string;
  world: RangeWorld | null;
  streamer: VoxelStreamer | null;
  batcher: ChunkDrawBatcher | null;
  /** The world's ground cover: made in its pool once its chunks are drawn, sent with its batches. */
  cover: ChunkCoverStream | null;
  readonly resident: Map<number, ChunkCoord>;
  /** Changes that arrived while the world opened. */
  readonly early: WorldChange[];
  /** Its relief as last told (null: as it was opened): it opens with it, and so does each of its grids. */
  relief: ReliefSettings | null;
  /** Kits that arrived while the world opened (it opens with these). */
  kits: Extract<SceneVoxelsIn, { t: 'kits' }> | null;
  closed: boolean;
  /** Wakes the streaming loop (a focus move, a change). */
  kick: (() => void) | null;
  /** The open message (what a grid streams with too) and the kits it derives with now. */
  open: Extract<SceneVoxelsIn, { t: 'open' }> | null;
  pieces: { readonly kits: readonly PieceKitSource[]; readonly seed: number };
  /** Where the page places the world's grids (by id), and those streamed (a grid opening is a promise until it is). */
  places: Map<number, PlacedGrid>;
  readonly grids: Map<number, SceneGridStream | Promise<SceneGridStream | null>>;
  /** The world's cells as a pick walks them (made with the streamer), its far nodes drawn (null: no far field). */
  walk: WalkSource | null;
  far: FarWalkNodes | null;
  /** The world's open regions and their grids' stamps (null until it opens). */
  rooms: SceneRooms | null;
  settled: boolean;
}

const scope = self as unknown as { postMessage(m: SceneVoxelsOut, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<SceneVoxelsIn>) => void) | null };
const post = (m: SceneVoxelsOut, transfer: Transferable[] = []): void => scope.postMessage(m, transfer);
const worlds = new Map<string, Streamed>();
/** What grows on the project's voxel ground and the props it keeps clear of, as the page last told (every world's). */
const growing: { table: unknown; clear: CoverClearBoxes | null } = { table: null, clear: null };
/** The flow records every world's liquid reads (the open scenes' flow guides, the liquids' speed scales; null: none yet). */
let flowNow: FlowField | null = null;
/** The view's focus in cells (where it looks). */
let focus: { x: number; y: number; z: number; m: readonly [number, number, number] } | null = null;
/** The world map's camera in cells (null: no map). */
let mapEye: readonly [number, number, number] | null = null;
/** Where the page's see-through subjects stand, as last told (a world opened later answers it too). */
let roomFocus: { readonly n: number; readonly cells: readonly number[] } | null = null;
const overlays = new SceneOverlays((m, transfer) => post(m, transfer), () => focus);

/** A world as its debug views read it (null: not open yet). */
function overlayWorld(w: Streamed): OverlayWorld | null {
  if (w.streamer === null || w.rooms === null || w.open === null) return null;
  return { name: w.name, streamer: w.streamer, rooms: w.rooms, ring: w.open.ring, grids: () => [...w.grids.values()].filter((g): g is SceneGridStream => g instanceof SceneGridStream).map((g) => ({ streamer: g.streamer, extent: g.extent, frame: g.frame })) };
}

/** The grids a world streams now, as its regions read their stamps. */
function roomGrids(w: Streamed): void {
  w.rooms?.setGrids([...w.grids.values()].filter((g): g is SceneGridStream => g instanceof SceneGridStream).map((g) => ({ gridId: g.gridId, streamer: g.streamer, extent: g.extent, frame: g.frame })));
}

/** What a world's open regions cost so far, beside its streamer's derives (their kept samples' mean times their count). */
function roomsState(w: Streamed): SceneRoomsState | null {
  const r = w.rooms;
  if (r === null || w.streamer === null) return null;
  const d = w.streamer.deriveUs;
  const kept = d.sorted();
  const mean = kept.length === 0 ? 0 : kept.reduce((a, b) => a + b, 0) / kept.length;
  const st = r.stitch.stats();
  const ms = (v: number): number => Math.round(v * 100) / 100;
  return { stitchMs: ms(r.cost.stitchMs), chunks: r.cost.chunks, stampMs: ms(r.cost.stampMs), slices: r.cost.slices, derives: d.count, deriveMs: ms((mean * d.count) / 1000), regions: st.regions, enclosed: st.enclosed };
}

function kick(w: Streamed): void {
  const k = w.kick;
  w.kick = null;
  k?.();
}

/** What a world holds and whether it and its grids are settled (tests and the status read it). */
function postState(w: Streamed): void {
  if (w.closed || w.world === null || w.streamer === null) return;
  const grids: Record<string, { resident: number; settled: boolean }> = {};
  for (const g of w.grids.values()) if (g instanceof SceneGridStream) grids[g.name] = { resident: g.streamer.metrics().resident, settled: g.settled };
  const world = w.world;
  const extent = regionsExtent(world.files.keys(), world.manifest.layout, chunksPerRegionSide(world.grid, world.manifest.footprint) * world.grid.edge);
  const rooms = roomsState(w);
  post({ t: 'state', world: w.name, revision: world.revision, resident: w.resident.size, settled: w.settled && (w.cover?.settled ?? true), bytes: w.streamer.metrics().bytes.total, ...(w.grids.size > 0 ? { grids } : {}), extent, ...(w.far !== null ? { farWalk: { nodes: w.far.count, bytes: w.far.bytes } } : {}), ...(rooms !== null ? { rooms } : {}) });
}

async function stream(w: Streamed, streamer: VoxelStreamer): Promise<void> {
  while (!w.closed) {
    try {
      await streamer.settle();
    } catch (e) {
      post({ t: 'problem', world: w.name, message: e instanceof Error ? e.message : String(e) });
    }
    if (w.closed) return;
    w.settled = true;
    postState(w);
    const ow = overlayWorld(w);
    if (ow !== null) overlays.poke(ow);
    await new Promise<void>((ok) => (w.kick = ok));
    w.settled = false;
  }
}

/** Opens grid `id` of `w` where it is placed (null: the world lists no files for it yet; a change naming them opens it). */
async function openGrid(w: Streamed, place: PlacedGrid): Promise<SceneGridStream | null> {
  const world = w.world!;
  const opened = await world.openGrid(place.gridId);
  if (opened === null || opened.extent === null || w.closed || w.places.get(place.gridId) === undefined) return null;
  const g = new SceneGridStream(world, w.name, w.places.get(place.gridId)!, opened.source, opened.extent, w.open!, { tracker: w.streamer!.tracker, pieces: worldPieceTable(w.pieces.kits, w.pieces.seed) }, (batch) => post({ t: 'batch', batch }, chunkDrawBatchTransfer(batch)), () => postState(w), growing);
  if (w.relief !== null) g.setRelief(w.relief);
  if (focus !== null) g.focus(focus.m[0], focus.m[1], focus.m[2]);
  if (mapEye !== null) g.map(mapEye);
  return g;
}

/** The grids the page places are streamed, those it no longer places closed; `again`: these are opened again whatever they were. */
function syncGrids(w: Streamed, again: ReadonlySet<number> = new Set()): void {
  if (w.world === null || w.streamer === null) return;
  for (const [id, g] of [...w.grids]) {
    if (w.places.has(id) && !again.has(id)) continue;
    w.grids.delete(id);
    void Promise.resolve(g).then((s) => s?.close());
  }
  for (const [id, place] of w.places) {
    const had = w.grids.get(id);
    if (had instanceof SceneGridStream) {
      had.place(place);
      if (focus !== null) had.focus(focus.m[0], focus.m[1], focus.m[2]);
      continue;
    }
    if (had !== undefined) continue;
    const p = readAgain(() => openGrid(w, place), () => (w.closed ? null : UNREACHABLE_WAIT_MS)).catch((e: unknown) => {
      post({ t: 'problem', world: w.name, message: `its structure grid ${id} could not be opened: ${e instanceof Error ? e.message : String(e)}` });
      return null;
    });
    w.grids.set(id, p);
    void p.then((g) => {
      if (w.grids.get(id) !== p) return void g?.close();
      if (g === null) w.grids.delete(id);
      else w.grids.set(id, g);
      roomGrids(w);
      postState(w);
    });
  }
  roomGrids(w);
  postState(w);
}

/** A change the backend applied: the next revision is read in place; a gap (a change missed) reads the world again. */
async function change(w: Streamed, c: WorldChange): Promise<void> {
  const r = await w.world!.follow(w.streamer!, c, () => w.resident.values());
  if (r.kind === 'old') return;
  if (r.kind === 'applied') {
    // A grid's chunks are read again in place; one the change reaches past (a taller house) or not open yet opens again.
    const again = new Set<number>();
    for (const { grid, chunks } of c.grids ?? []) {
      const g = w.grids.get(grid);
      if (g instanceof SceneGridStream && g.covers(chunks)) g.changed(chunks, c.parts, c.materialSwaps);
      else again.add(grid);
    }
    if (again.size > 0) syncGrids(w, again);
  } else {
    if (r.problem !== null) post({ t: 'problem', world: w.name, message: r.problem });
    syncGrids(w, new Set(w.grids.keys()));
  }
  kick(w);
}

async function open(m: Extract<SceneVoxelsIn, { t: 'open' }>): Promise<void> {
  const w: Streamed = { name: m.world, world: null, streamer: null, batcher: null, cover: null, resident: new Map(), early: [], relief: null, kits: null, closed: false, kick: null, open: m, pieces: { kits: m.kits, seed: m.pieceSeed }, places: new Map(), grids: new Map(), walk: null, far: null, rooms: null, settled: false };
  worlds.set(m.world, w);
  let world: RangeWorld;
  const read = (): Promise<RangeWorld> =>
    RangeWorld.open({ url: m.url, headers: m.headers, workerUrl: m.workerUrl, workerName: `thirdlight-voxels ${m.world}` }).catch((e: unknown) => {
      if (e instanceof UnreachableError) post({ t: 'problem', world: m.world, message: `cannot be read just now (${e.message}); it is asked for again until it comes` });
      throw e;
    });
  try {
    world = await readAgain(read, () => (w.closed ? null : UNREACHABLE_WAIT_MS));
  } catch (e) {
    post({ t: 'problem', world: m.world, message: `could not be opened: ${e instanceof Error ? e.message : String(e)}` });
    return;
  }
  if (w.closed) {
    world.pool.close();
    return;
  }
  // The project's kits and piece seed: the table the page draws the pieces from too.
  const kits = w.kits ?? m;
  w.pieces = { kits: kits.kits, seed: kits.pieceSeed };
  const streamer = worldStreamer({ grid: world.grid, source: world.source, pool: world.pool, pieces: worldPieceTable(kits.kits, kits.pieceSeed), far: world.far }, m);
  w.world = world;
  world.streamedBy(streamer);
  const farView = (view: FarView): void => {
    if (!w.closed) post({ t: 'farView', world: w.name, view });
  };
  world.onFarView = farView;
  // Nothing waits in a world just read (the page may still show what waited in the reader before it).
  farView('current');
  w.streamer = streamer;
  if (flowNow !== null) streamer.flow.set(flowNow);
  // The far nodes drawn, kept for the walk before the batches hand their buffers to the page.
  const far = streamer.far === null ? null : new FarWalkNodes(world.grid.edge, true);
  if (far !== null) streamer.far!.on((e) => far.apply(e));
  w.far = far;
  w.walk = streamerWalkSource(streamer, far);
  streamer.on((e) => {
    if (e.type === 'loaded') w.resident.set(chunkKey(world.grid, e.cx, e.cy, e.cz), { cx: e.cx, cy: e.cy, cz: e.cz });
    else if (e.type === 'unloaded') w.resident.delete(chunkKey(world.grid, e.cx, e.cy, e.cz));
    if (e.type === 'unloaded' || (e.type === 'chunk' && !e.shaderOnly)) overlays.touched(w.name);
  });
  // Its open regions, as a game's host stitches them; the debug views follow each slice.
  const rooms = new SceneRooms(streamer, () => {
    const ow = overlayWorld(w);
    if (ow !== null) overlays.poke(ow);
  });
  w.rooms = rooms;
  rooms.setWalk(overlays.views.walk);
  if (w.relief !== null) streamer.relief?.set(w.relief);
  // Its ground cover grows as in a game: a job a chunk column in the world's pool after the column's chunks are drawn.
  // The batches answer the rooms the page's see-through subjects stand in from the regions (no sky heights: nothing here lights).
  const batcher = new ChunkDrawBatcher(m.world, streamer, m.sectionEdge, (batch) => post({ t: 'batch', batch }, chunkDrawBatchTransfer(batch)), { cover: { drawn: (cx, cy, cz, parts) => w.cover?.drawn(cx, cy, cz, parts), removed: (cx, cy, cz) => w.cover?.removed(cx, cy, cz) }, rooms: rooms.stitch });
  w.batcher = batcher;
  if (roomFocus !== null) batcher.setFocus(roomFocus.n, roomFocus.cells);
  // A structure's stamp closes the world's cells where it stands: nothing grows under its floor (the floor grows its own).
  const built = (cx: number, cy: number, cz: number): Uint8Array | null => {
    const classes = rooms.channel.rooms(cx, cy, cz);
    return classes === null ? null : classes.map((c) => (c === STAMP_CLASS.stop ? 1 : 0));
  };
  w.cover = new ChunkCoverStream({ stream: streamer, pool: world.pool, send: (c) => batcher.cover(c), idle: () => postState(w), built });
  rooms.channel.listen((cx, _cy, cz, classes) => {
    if (classes) w.cover?.builtChanged(cx, cz);
  });
  w.cover.setTable(growing.table);
  w.cover.setClear(growing.clear);
  if (focus !== null) streamer.setFocus(focus.x, focus.y, focus.z);
  if (mapEye !== null) streamer.setMap(mapEye);
  void stream(w, streamer);
  world.placeGrids(streamer, w.places.values());
  syncGrids(w);
  for (const c of w.early.splice(0)) await change(w, c);
}

function close(name: string): void {
  const w = worlds.get(name);
  if (w === undefined) return;
  worlds.delete(name);
  w.closed = true;
  for (const g of w.grids.values()) void Promise.resolve(g).then((s) => s?.close());
  w.grids.clear();
  w.cover?.close();
  w.batcher?.close();
  w.rooms?.close();
  overlays.forget(name);
  w.world?.pool.close();
  kick(w);
}

/** The nearest stop of a ray through every world and its grids (each grid in its own frame). */
function pick(m: Extract<SceneVoxelsIn, { t: 'pick' }>): Extract<SceneVoxelsOut, { t: 'picked' }>['hit'] {
  const ray = walkRay([m.origin[0], m.origin[1], m.origin[2]], [m.dir[0], m.dir[1], m.dir[2]]);
  if (ray === null) return null;
  let best: Extract<SceneVoxelsOut, { t: 'picked' }>['hit'] = null;
  for (const w of worlds.values()) {
    if (w.walk === null) continue;
    const grids = [...w.grids.values()].filter((g): g is SceneGridStream => g instanceof SceneGridStream).map((g) => g.walk());
    // The light stop meets a prop's undrawn cells where whole (a trunk, a rock), which the solid stop passes.
    const h = walkWithGrids(w.walk, grids, ray, best?.t ?? m.maxM, { far: m.far === true, ...(m.props === true ? { stop: 'light' as const } : {}) });
    if (h !== null && (best === null || h.t < best.t)) best = { world: w.name, grid: h.gridId, t: h.t, cell: h.hit.cell, normal: h.hit.normal, record: h.hit.record };
  }
  return best;
}

/** The surface under a cell of a world's own lattice, from the cells the streamer holds (null: the world is not open here). */
function surface(m: Extract<SceneVoxelsIn, { t: 'surface' }>): SceneSurfaceRead | null {
  const streamer = worlds.get(m.world)?.streamer ?? null;
  return streamer === null ? null : sceneSurfaceRead(streamerSurfaceSource(streamer, null, m.cell[1]), m.cell);
}

/** Arrows a column apart, two metres: dense enough to read a river's turns, few enough to read at a glance. */
const FLOW_ARROW_STRIDE_CELLS = 4;
/** Rows over and under the point read for a surface: a fall's foot and its lip both in reach. */
const FLOW_ARROW_ROWS = 32;

/** The flow over a world's liquid surfaces round a point, from the cells the streamer holds (null: the world is not open here). */
function flowArrows(m: Extract<SceneVoxelsIn, { t: 'flowArrows' }>): number[] | null {
  const streamer = worlds.get(m.world)?.streamer ?? null;
  if (streamer === null) return null;
  const c = (v: number): number => Math.floor(v / VOXEL_SIZE_M);
  const r = Math.max(1, Math.ceil(m.radiusM / VOXEL_SIZE_M));
  const [x, y, z] = m.at.map(c) as [number, number, number];
  return flowArrowsIn(residentFlowCells(streamer), flowNow, { minX: x - r, maxX: x + r, minY: y - FLOW_ARROW_ROWS, maxY: y + FLOW_ARROW_ROWS, minZ: z - r, maxZ: z + r }, FLOW_ARROW_STRIDE_CELLS);
}

scope.onmessage = (e) => {
  const m = e.data;
  switch (m.t) {
    case 'open':
      close(m.world);
      void open(m);
      break;
    case 'close':
      close(m.world);
      break;
    case 'focus': {
      const f = { x: Math.floor(m.x / VOXEL_SIZE_M), y: Math.floor(m.y / VOXEL_SIZE_M), z: Math.floor(m.z / VOXEL_SIZE_M), m: [m.x, m.y, m.z] as const };
      focus = f;
      for (const w of worlds.values()) {
        if (w.streamer === null) continue;
        w.streamer.setFocus(f.x, f.y, f.z);
        for (const g of w.grids.values()) if (g instanceof SceneGridStream) g.focus(m.x, m.y, m.z);
        kick(w);
        const ow = overlayWorld(w);
        if (ow !== null) overlays.poke(ow);
      }
      break;
    }
    case 'roomFocus':
      roomFocus = { n: m.n, cells: [...m.cells] };
      for (const w of worlds.values()) w.batcher?.setFocus(m.n, m.cells);
      break;
    case 'views':
      overlays.set(m.views, [...worlds.values()].map(overlayWorld).filter((o): o is OverlayWorld => o !== null));
      break;
    case 'map': {
      mapEye = m.eye === null ? null : [m.eye[0] / VOXEL_SIZE_M, m.eye[1] / VOXEL_SIZE_M, m.eye[2] / VOXEL_SIZE_M];
      for (const w of worlds.values()) {
        if (w.streamer === null) continue;
        w.streamer.setMap(mapEye);
        for (const g of w.grids.values()) if (g instanceof SceneGridStream) g.map(mapEye);
        kick(w);
      }
      break;
    }
    case 'cover':
      if (m.table !== undefined) growing.table = m.table;
      if (m.clear !== undefined) growing.clear = m.clear;
      for (const w of worlds.values()) {
        if (m.table !== undefined) w.cover?.setTable(growing.table);
        if (m.clear !== undefined) w.cover?.setClear(growing.clear);
        for (const g of w.grids.values()) {
          if (!(g instanceof SceneGridStream)) continue;
          if (m.table !== undefined) g.setTable(growing.table);
          if (m.clear !== undefined) g.setClear(growing.clear);
        }
      }
      break;
    case 'flow':
      flowNow = m.field;
      for (const w of worlds.values()) {
        if (w.streamer === null) continue;
        if (w.streamer.flow.set(flowNow).group !== 0) kick(w);
      }
      break;
    case 'grids': {
      const w = worlds.get(m.world);
      if (w === undefined) break;
      w.places = new Map(m.places.map((p) => [p.gridId, p]));
      if (w.world !== null && w.streamer !== null) w.world.placeGrids(w.streamer, m.places);
      syncGrids(w);
      break;
    }
    case 'pick':
      post({ t: 'picked', id: m.id, hit: pick(m) });
      break;
    case 'surface':
      post({ t: 'surface', id: m.id, read: surface(m) });
      break;
    case 'flowArrows':
      post({ t: 'flowArrows', id: m.id, arrows: flowArrows(m) });
      break;
    case 'changed': {
      const w = worlds.get(m.world);
      if (w === undefined) break;
      if (w.streamer === null) w.early.push(m.change);
      else void change(w, m.change);
      break;
    }
    case 'farNow':
      void worlds.get(m.world)?.world?.farCurrent();
      break;
    case 'relief': {
      const w = worlds.get(m.world);
      if (w === undefined) break;
      w.relief = m.relief;
      w.streamer?.relief?.set(m.relief);
      for (const g of w.grids.values()) if (g instanceof SceneGridStream) g.setRelief(m.relief);
      kick(w);
      break;
    }
    case 'drawn': {
      const w = worlds.get(m.world);
      if (w !== undefined) w.batcher?.drawn(m.bytes, m.coarse, m.kits);
      // A grid's draws report under its draw name.
      else for (const v of worlds.values()) for (const g of v.grids.values()) if (g instanceof SceneGridStream && g.name === m.world) g.batcher.drawn(m.bytes, m.coarse, m.kits);
      break;
    }
    case 'kits': {
      const w = worlds.get(m.world);
      if (w === undefined) break;
      if (w.streamer === null) {
        w.kits = m;
        post({ t: 'kits', world: m.world, group: 0 });
        break;
      }
      const { group } = w.streamer.pieces.set(worldPieceTable(m.kits, m.pieceSeed));
      w.pieces = { kits: m.kits, seed: m.pieceSeed };
      for (const g of w.grids.values()) if (g instanceof SceneGridStream) g.setPieces(worldPieceTable(m.kits, m.pieceSeed));
      post({ t: 'kits', world: m.world, group });
      kick(w);
      break;
    }
  }
};
