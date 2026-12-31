/**
 * A game's voxel worlds as the simulation hands them to the page.
 *
 * A world runs with the simulation (the worker by default, else the page):
 * its streamer, overlay, derive workers and collision bodies are the
 * runtime's (`VoxelWorldHost`), opened through the ports the play gives
 * (Play: the backend's range route; an export: its content files). These
 * ports are wrapped so that every opened world's chunk draws leave the
 * simulation as batches, one a streamer task (`ChunkDrawBatcher`): a
 * worker posts each batch to the page in one transferred message, a page
 * simulation hands it straight to the page's draws. The page answers with
 * the drawn chunks' GPU bytes (`drawn`), counted in the world's budget and
 * read by a scene's readiness (the connection's `pageDrew`),
 * and with what its far draws were seen at (`farSeen`), for the far field's
 * selection. The batches carry the occupancy walk's blocks only while the
 * page has a reader of its GPU walk (`setWalkFeed`): packing them is the
 * simulation thread's work, and with nothing reading them it goes to the
 * derive jobs instead.
 *
 * Every world derives its detail pieces from the build's voxel kits (a
 * material no kit binds draws plain voxel faces): one piece table
 * for all of them, the one the page draws the pieces from. The project's
 * quality levels go with the ports: the level the page reports scales
 * every world's distances and sets its budget; the build's voxel materials
 * go with them too (`ctx.voxels.materialOf`), and what grows on them (the
 * build's dressings): each world's ground cover is made where it runs, a
 * job a chunk column in its pool after the column's chunks are drawn, and
 * leaves with its draw batches (`@thirdlight/voxel` cover-stream.ts). A
 * structure grid's floors grow their materials' cover the same way, a stream
 * of its own in the grid's frame (the page places its points with the grid);
 * the world's ground under a structure grows nothing (its stamp closes it).
 *
 * Structure grids: a world streams each of its structure grids beside its
 * world grid where the project's structure objects place them (the
 * connection's `placements`: Play's world route, an export's catalog), or
 * where a bench's `?voxelGrids=` switch places them (`grids`, by world,
 * over the objects' places for that world: it moves only the place, the
 * box staying the route's or catalog's), and their draws leave as batches
 * of their own (`gridDrawName`), each carrying where the grid stands and
 * its structure's box (the first sent before any chunk). A placement for a
 * grid the world does not list, or one the route gives no box, is left
 * out with a warning.
 *
 * Edits made while a play runs: the editor forwards each change of a world
 * the play streams (`PlayVoxelChange`) to the ports that opened it
 * (`FollowedVoxelPorts.changed`: Play's read the named chunks again, as the
 * Scene view does); the ports say which worlds they stream (`streams`), so
 * a change of any other world is never sent. An export's ports have none.
 */
import { voxelDamageLooks } from '@thirdlight/project-model/voxel-materials';
import type { QualityLevelConfig, VoxelCoverTable, VoxelMaterialSources, VoxelWorldConnection, VoxelWorldOpenOptions, VoxelWorldPorts } from '@thirdlight/runtime';
import { readAgain } from '@thirdlight/shared';
import { ChunkCoverStream, ChunkDrawBatcher, clearBoxesInFrame, GridFrame, STAMP_CLASS, GRID_STAMP_URL_PARAM, gridDrawName, gridPlacementProblem, parseGridPlacements, RELIEF_STEPS, setFineBricks, STRUCTURE_STAMP_RULES, VOXEL_GRIDS_URL_PARAM, VOXEL_DETAIL_URL_PARAM, VOXEL_RELIEF_URL_PARAM, type GridPlacement, type StructureStampRule, streamerWalkBlocks, streamerWalkSource, worldPieceTable, type ChunkDrawBatch, type CoverClearBoxes, type FarSeenWire, type PieceKitSource, type PieceTable, type VoxelStreamer } from '@thirdlight/voxel';

/**
 * A change of a voxel world applied by the backend while a play runs, as the editor forwards it (its feed's
 * `voxelsChanged`: the revision, the files and chunks it changed, the large-plant tiles; or only the world and the
 * revision when the play is to read the world again whole). The ports that opened the world read what it names.
 */
export interface PlayVoxelChange {
  readonly world: string;
  readonly revision: number;
  readonly plantTiles?: ReadonlyArray<readonly [number, number]>;
  /** The change lists no chunks: what is held in its box is read again, and its plants with it. */
  readonly reread?: 'box';
  /** Only the world and its revision: the world is read again whole (its chunks, grids and plants). */
  readonly whole?: true;
}

/** Ports whose worlds follow the edits made while they stream (Play's; an export's have no `changed`). */
export interface FollowedVoxelPorts extends VoxelWorldPorts {
  /** A change of a world: the connections open on it read what it names (a world not open ignores it). */
  changed?(c: PlayVoxelChange): void;
}

/** Told the worlds a play's ports stream (opened or opening, sorted) whenever that changes. */
export type VoxelStreamsReport = (worlds: readonly string[]) => void;

export interface VoxelPresentation {
  /** The ports the runtime opens worlds through. */
  readonly ports: VoxelWorldPorts;
  /** A change of a world made while the play runs, handed to the ports that opened it. */
  changed(c: PlayVoxelChange): void;
  /** The page's GPU bytes of a world's drawn chunks (`[cx, cy, cz, bytes]` repeated), of its nodes and seams summed, and of the kit meshes and textures. */
  drawn(world: string, bytes: readonly number[], coarse: number, kits: number): void;
  /** A round of a world's far field visibility feedback from the page. */
  farSeen(world: string, seen: FarSeenWire): void;
  /**
   * Fine far bricks on or off for every world, open and to come: the page turns them off when it cannot build them
   * (WebGL 2), so the near field draws its levels 1–2 again instead of nothing past the detail ring.
   */
  setFine(on: boolean): void;
  /**
   * The page's walk feed for every world, open and to come (0: no reader of the page's GPU walk, no walk blocks; another
   * number: the page's feed of that number, which gets every block known, then the changes; ChunkDrawBatcher.setWalkFeed).
   */
  setWalkFeed(feed: number): void;
  /** Where the page's see-through subjects stand (world cells; `n` its number for them): every world answers their rooms (ChunkDrawBatcher.setFocus). */
  setFocus(n: number, cells: readonly number[]): void;
  /** The page lost its graphics device and every draw with it: every open world's draws are sent again (ChunkDrawBatcher.again). */
  again(): void;
}

/**
 * Wraps a play's world ports so each opened world sends its chunk draws through `send` and derives its pieces from
 * `kits` with the project's piece `seed`; `qualityLevels` the project's (absent: the engine's), `materials` the build's
 * voxel materials (absent: the ports'; what they turn into as they break is part of the pieces' table); `fineBricks` fine far bricks past the detail ring built in every world (the page's
 * bench switch; false: each world's own `fineBuild`, until {@link VoxelPresentation.setFine} says otherwise); `walkFeed`
 * the page's walk feed to start with ({@link VoxelPresentation.setWalkFeed}; 0: off); `stampedModels` the models whose
 * static objects the worlds hold as prop cells (absent: the ports'); `detailHeld` every world's level 0 held back as at
 * speed (the page's `?voxelDetail=held` bench switch); `propCellsLevel` every world's prop cells drawn from that level
 * up (the page's `?propCells=level0` bench switch; absent: each world's resolved level).
 */
export function presentVoxelWorlds(ports: FollowedVoxelPorts, send: (b: ChunkDrawBatch) => void, kits: readonly PieceKitSource[], seed: number, qualityLevels?: readonly QualityLevelConfig[], materials?: VoxelMaterialSources, fineBricks = false, walkFeed = 0, grids: ReadonlyMap<string, readonly GridPlacement[]> = new Map(), gridStamp?: StructureStampRule | null, cover?: VoxelCoverTable, stampedModels?: readonly string[], detailHeld = false, propCellsLevel?: number): VoxelPresentation {
  const batchers = new Map<string, ChunkDrawBatcher>();
  let walk = walkFeed;
  // The page's last focus: a world opened later answers it too.
  let focus: { readonly n: number; readonly cells: readonly number[] } | null = null;
  const streams = new Map<string, VoxelStreamer>();
  // The page's word over each world's own setting (undefined: the world's).
  let fine: boolean | undefined = fineBricks ? true : undefined;
  let table: PieceTable | null = null;
  const levels = qualityLevels ?? ports.qualityLevels;
  const mats = materials ?? ports.materials;
  // What grows on the worlds' ground (none: no cover is made, and no job is ever asked).
  const grows = cover ?? ports.cover;
  const growsAny = (grows?.dressings.length ?? 0) > 0;
  const stamped = stampedModels ?? ports.stampedModels;
  return {
    ports: {
      ...(stamped !== undefined ? { stampedModels: stamped } : {}),
      ...(levels !== undefined ? { qualityLevels: levels } : {}),
      ...(mats !== undefined ? { materials: mats } : {}),
      ...(grows !== undefined ? { cover: grows } : {}),
      open: async (world: string, options?: VoxelWorldOpenOptions): Promise<VoxelWorldConnection> => {
        const conn = await ports.open(world, options);
        // A world reopened while this connection still opened (a scene reload) has its own batcher under
        // the same name: this connection closes only the one it made.
        let mine: ChunkDrawBatcher | null = null;
        // The world's ground cover: made in its pool once its chunks are drawn, sent with its batches (cover-stream.ts).
        let growing: ChunkCoverStream | null = null;
        let clear: CoverClearBoxes | null = null;
        const gridBatchers: Array<[string, ChunkDrawBatcher]> = [];
        // Each structure grid's own cover (its floors grow by their materials as the ground does), in its own frame.
        const gridCovers: Array<{ readonly cover: ChunkCoverStream; readonly frame: GridFrame }> = [];
        // A bench's placement moves a grid the route or catalog places: its box is the route's (none there: left out).
        const routed = new Map((conn.placements ?? []).map((p) => [p.gridId, p]));
        const openGrid = async (gridId: number) => (await readAgain(async () => conn.openGrid?.(gridId))) ?? null;
        const placed = await Promise.all(
          (grids.get(world) ?? conn.placements ?? []).map(async (at) => {
            const box = routed.get(at.gridId)?.box;
            if (box === undefined) {
              console.warn(`[voxels] world ${world} places no structure grid ${at.gridId} with a box: its placement is left out`);
              return null;
            }
            const place = { gridId: at.gridId, position: at.position, yawRad: at.yawRad, box };
            const g = await openGrid(place.gridId);
            if (g === null) console.warn(`[voxels] world ${world} lists no structure grid ${place.gridId}: its placement is left out`);
            return g === null ? null : { place, source: g.source, extent: g.extent };
          }),
        ).catch((e: unknown) => {
          // Not opened after all: whoever asked opens the world again from the start.
          conn.pool.close();
          conn.close?.();
          throw e;
        });
        return {
          grid: conn.grid,
          worldId: conn.worldId,
          source: conn.source,
          pool: conn.pool,
          ...(conn.columns !== undefined ? { columns: conn.columns } : {}),
          ...(conn.budgetBytes !== undefined ? { budgetBytes: conn.budgetBytes } : {}),
          ...(conn.far !== undefined ? { far: conn.far } : {}),
          get fineBricks() {
            return fine;
          },
          ...(detailHeld ? { detailHeld: true } : {}),
          ...(propCellsLevel !== undefined ? { propCellsLevel } : {}),
          pieces: (table ??= worldPieceTable(kits, seed, voxelDamageLooks(mats ?? []))),
          grids: placed.filter((g) => g !== null),
          ...(gridStamp !== undefined ? { gridStamp } : {}),
          presentGrid: (place, stream, sectionEdge) => {
            conn.presentGrid?.(place, stream, sectionEdge);
            // A grid's draws: no walk blocks, sky heights or rooms (the world grid's alone feed the page's lighting).
            const name = gridDrawName(world, place.gridId);
            let gridCover: ChunkCoverStream | null = null;
            const b = new ChunkDrawBatcher(name, stream, sectionEdge, send, {
              place: { world, grid: place.gridId, position: place.position, yawRad: place.yawRad, box: place.box },
              ...(growsAny ? { cover: { drawn: (cx: number, cy: number, cz: number, parts: number) => gridCover?.drawn(cx, cy, cz, parts), removed: (cx: number, cy: number, cz: number) => gridCover?.removed(cx, cy, cz) } } : {}),
            });
            if (growsAny) {
              // A structure is placed once for the play (a moved structure object moves no grid while the game runs).
              const frame = new GridFrame(place);
              gridCover = new ChunkCoverStream({ stream, pool: conn.pool, send: (w) => b.cover(w) });
              gridCover.setTable(grows);
              if (clear !== null) gridCover.setClear(clearBoxesInFrame(clear, frame));
              gridCovers.push({ cover: gridCover, frame });
            }
            gridBatchers.push([name, b]);
            batchers.set(name, b);
          },
          // A grid's shut openings that stop light go with its own draws: the page casts the sun's shadow over them there.
          shutOpenings: (gridId, openings) => batchers.get(gridDrawName(world, gridId))?.setShut(openings),
          present: (stream, sectionEdge, regions, props) => {
            conn.present?.(stream, sectionEdge, regions, props);
            // The batches carry the walk's blocks for the page's GPU walk while it has a reader (levels 0 and up; the far
            // field stays the CPU's; the lit props in the light stop, each change of theirs a block's change) and the sky
            // heights the open regions found, for lighting on the page.
            // And the rooms the page's see-through subjects stand in, as the regions answer them.
            const batcher = new ChunkDrawBatcher(world, stream, sectionEdge, send, {
              walk: { source: streamerWalkSource(stream, null, { props: props ?? null }), blocks: () => streamerWalkBlocks(stream) },
              walkFeed: walk,
              ...(regions !== undefined ? { sky: regions, rooms: regions } : {}),
              ...(growsAny ? { cover: { drawn: (cx: number, cy: number, cz: number, parts: number) => growing?.drawn(cx, cy, cz, parts), removed: (cx: number, cy: number, cz: number) => growing?.removed(cx, cy, cz) } } : {}),
            });
            if (growsAny) {
              // A structure's stamp closes the world's cells where it stands: nothing grows under a house's floor.
              const built = props === undefined ? undefined : (cx: number, cy: number, cz: number): Uint8Array | null => {
                const classes = props.rooms(cx, cy, cz);
                return classes === null ? null : classes.map((c) => (c === STAMP_CLASS.stop ? 1 : 0));
              };
              growing = new ChunkCoverStream({ stream, pool: conn.pool, send: (w) => batcher.cover(w), ...(built !== undefined ? { built } : {}) });
              growing.setTable(grows);
              if (clear !== null) growing.setClear(clear);
            }
            if (focus !== null) batcher.setFocus(focus.n, focus.cells);
            // A structure stamp's change, or a shut door's, is one at the mip levels too (its stopping cells stop light there).
            const levels = stream.mips?.maxLevel ?? 0;
            props?.listen((cx, cy, cz, classes, mips) => {
              // A structure's stamp landed or left: the ground it closes grows nothing, the ground it bares grows again.
              if (classes) growing?.builtChanged(cx, cz);
              batcher.walkChanged(0, cx, cy, cz);
              if (classes || mips) for (let l = 1; l <= levels; l++) batcher.walkChanged(l, cx >> l, cy >> l, cz >> l);
            });
            mine = batcher;
            batchers.set(world, mine);
            streams.set(world, stream);
          },
          // What the page has drawn of the world grid's near field (its answers to the batches: `drawn`).
          pageDrew: (cx, cy, cz) => mine?.pageDrew(cx, cy, cz) ?? false,
          coverClear: (boxes) => {
            clear = boxes;
            growing?.setClear(boxes);
            for (const g of gridCovers) g.cover.setClear(clearBoxesInFrame(boxes, g.frame));
          },
          close: () => {
            growing?.close();
            growing = null;
            for (const g of gridCovers.splice(0)) g.cover.close();
            for (const [name, b] of gridBatchers.splice(0)) {
              b.close();
              if (batchers.get(name) === b) batchers.delete(name);
            }
            mine?.close();
            if (mine !== null && batchers.get(world) === mine) {
              batchers.delete(world);
              streams.delete(world);
            }
            mine = null;
            conn.close?.();
          },
        };
      },
    },
    changed: (c) => ports.changed?.(c),
    drawn: (world, bytes, coarse, kits) => batchers.get(world)?.drawn(bytes, coarse, kits),
    farSeen: (world, seen) => batchers.get(world)?.farSeen(seen),
    setFine: (on) => {
      if (on === fine) return;
      fine = on;
      for (const s of streams.values()) setFineBricks(s, on);
    },
    setWalkFeed: (feed) => {
      walk = feed;
      for (const b of batchers.values()) b.setWalkFeed(feed);
    },
    setFocus: (n, cells) => {
      focus = { n, cells: [...cells] };
      for (const b of batchers.values()) b.setFocus(n, cells);
    },
    again: () => {
      for (const b of batchers.values()) b.again();
    },
  };
}

/** The most voxel workers busy at once at play that the page's query names (`?voxelHelpers=N`, `all`: every one; undefined: as the machine's threads say). A bench's switch. */
export function voxelHelpersFromUrl(search: string): number | undefined {
  const text = new URLSearchParams(search).get('voxelHelpers');
  if (text === 'all') return Infinity;
  return text !== null && /^[1-9]\d?$/.test(text) ? Number(text) : undefined;
}

/** Whether the page's query holds level 0 back (`?voxelDetail=held`). */
export function voxelDetailHeldFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(VOXEL_DETAIL_URL_PARAM) === 'held';
}

/** `levels`, each with the relief the page's query names (`?voxelRelief=`), or as they are where it names none there is. */
export function voxelReliefFromUrl(levels: readonly QualityLevelConfig[], search: string): readonly QualityLevelConfig[] {
  const text = new URLSearchParams(search).get(VOXEL_RELIEF_URL_PARAM);
  const n = text === null ? undefined : RELIEF_STEPS.find((s) => String(s) === text);
  return n === undefined ? levels : levels.map((l) => ({ ...l, voxelRelief: n }));
}

/**
 * The structure grids' placements a page's query names (`?voxelGrids=`, parseGridPlacements' text: a bench's
 * switch), by world; none when absent. A malformed one is refused whole, with a warning.
 */
export function gridPlacementsFromUrl(search: string): Map<string, GridPlacement[]> {
  const text = new URLSearchParams(search).get(VOXEL_GRIDS_URL_PARAM);
  if (text === null) return new Map();
  try {
    return parseGridPlacements(text);
  } catch (e) {
    console.warn(`[voxels] ?${VOXEL_GRIDS_URL_PARAM}= refused: ${e instanceof Error ? e.message : String(e)}`);
    return new Map();
  }
}

/**
 * How a page's query says structure grids are stamped into their worlds (`?gridStamp=`: a rule of
 * {@link STRUCTURE_STAMP_RULES}, or `off`; a bench's comparison): undefined when absent or not one of them (the
 * world's default).
 */
export function gridStampFromUrl(search: string): StructureStampRule | null | undefined {
  const v = new URLSearchParams(search).get(GRID_STAMP_URL_PARAM);
  if (v === 'off') return null;
  return (STRUCTURE_STAMP_RULES as readonly string[]).includes(v ?? '') ? (v as StructureStampRule) : undefined;
}

/** Placements as the page posts them to its simulation worker (checked again there). */
export function gridPlacementsOf(list: unknown): Map<string, GridPlacement[]> {
  const out = new Map<string, GridPlacement[]>();
  if (!Array.isArray(list)) return out;
  for (const e of list as Array<{ world?: unknown; places?: unknown }>) {
    if (typeof e?.world !== 'string' || !Array.isArray(e.places)) continue;
    const ok = (e.places as unknown[]).filter((p): p is GridPlacement => gridPlacementProblem(p) === null);
    if (ok.length > 0) out.set(e.world, ok);
  }
  return out;
}
