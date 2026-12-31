/**
 * The projected decals of a scene adapter: each loaded decal entity in
 * `projected` mode and each decal a script spawned (`ctx.decals.spawn`), its
 * world box, and its material's images and factors, kept as the table and
 * the world-grid index the receiving materials read (decal-index.ts,
 * projected-decals.ts), attached to the scene only while a decal can mark
 * something.
 *
 * Images come from the decal material as the material library built it: in
 * Play and the export a layer of the build's decal pages (every set's pages
 * in one texture array), in a view without pages (the editor's Scene view)
 * the material's own textures, which `decal-view-pages.ts` draws into an
 * array of its own. A decal whose albedo image has not arrived marks nothing
 * yet (as a mesh decal draws nothing then). A decal naming an array other
 * than the one bound (a build whose pages were split past what one array
 * takes) is not drawn and counted (`unplaced`).
 *
 * Of the level's decals that fade out with the distance only those are in the
 * table that an eye is near enough to see anything of (decal-looks.ts): what
 * a map of kilometres has elsewhere is neither listed nor sent, and an object
 * only those reach is drawn as one without decals.
 *
 * Changes are applied in place: a decal that moved (its entity, or the
 * object a spawned decal sticks to), one added or removed, one an eye came
 * near to or left behind, one whose image arrived and a spawned one fading
 * rewrite their own table row and the index cells they left and entered, only
 * that is sent, and the objects they can reach are found again only near
 * them; a still frame looks at a share of the decals, nothing more. The table
 * and the index are built whole when the materials are edited, when images
 * are not on the page array the others are on (and with this view's own
 * pages, which are laid out for all at once), when more change than are drawn
 * (an eye that jumps), and when the index's layout cannot take a change
 * (decal-index.ts).
 *
 * Spawned decals are presentation: they never reach the simulation. Past the
 * transient budget (project-model `DECAL_TRANSIENT_BUDGET`) the oldest fade
 * out over `DECAL_TRANSIENT_FADE_SECONDS`, as one does at the end of its
 * lifetime or when a script removes it; a run restart clears them. A decal a
 * spawn sticks to an object with follows the object and goes with it.
 */
import * as THREE from 'three/webgpu';
import { DECAL_CELL_BUDGET, DECAL_DEFAULTS, DECAL_FADE, DECAL_LAYERS_ALL, DECAL_TRANSIENT_BUDGET, DECAL_TRANSIENT_FADE_SECONDS, decalEdgeFade, decalLayersOf, decalNormalFade } from '@thirdlight/project-model';
import { emptied } from '@thirdlight/shared';

import { type DecalImagePlace, DecalImagePlaces } from './decal-image-places';
import { DecalGrid, DECAL_ROW_TEXELS, DECAL_TEXTURE_WIDTH, decalIndexTexelsMost, packDecalOpacity, packDecalRow, type DecalRow } from './decal-index';
import { elsewhere, LevelDecals, type LevelDecal, WornMaterials } from './decal-looks';
import { decalReach, type DecalReach, type DecalReachSummary } from './decal-reach';
import { DirtyRanges } from './dirty-ranges';
import type { EyePlaces } from './eye-places';
import { decalSourceOf, type DecalSource } from './material-library';
import { attachProjectedDecals, DECAL_LAYER_TEST_BIT, DECAL_PAGE_BITS, decalDataBuffer, decalsEverywhere, ProjectedDecals } from './projected-decals';

/** The decal component as the renderer reads it (project-model `DecalComponent`). */
export interface ProjectedDecalLike {
  readonly size: readonly number[];
  readonly mode?: string;
  readonly material: string;
  readonly opacity?: Readonly<Partial<Record<'albedo' | 'normal' | 'roughness' | 'metalness' | 'occlusion' | 'emission', number>>>;
  readonly normalFade?: number;
  readonly edgeFade?: readonly number[];
  readonly fadeDistance?: number;
  readonly sortOrder?: number;
  readonly layers?: number;
}

/** A script's decal request (runtime `DecalRequest`). */
export interface DecalRequestLike {
  readonly op: 'spawn' | 'remove' | 'clear';
  readonly handle: number;
  readonly entityId: string | null;
  readonly decal: ProjectedDecalLike | null;
  readonly position: readonly number[];
  readonly rotation: readonly number[];
  readonly lifetime: number;
}

/** What the decals cost and hold (diagnostics `renderer.projectedDecals`). */
export interface DecalProjectorsObservation {
  /** Projected decals loaded (spawned ones included), and of them those drawn (their images here, their arrays bound, an eye near enough). */
  readonly decals: number;
  readonly drawn: number;
  /** Not drawn: every eye is too far away for anything of it to be seen (it fades out with the distance). */
  readonly far: number;
  /** Not drawn: an image on an array other than its set's. */
  readonly unplaced: number;
  /** The index: cells, entries, entries dropped over the overlap budget; whole builds and how long the last took (ms). */
  readonly cells: number;
  readonly entries: number;
  readonly dropped: number;
  readonly builds: number;
  readonly buildMs: number;
  /** Decals changed in place (moved, added, removed, fading) since the page loaded, and the main-thread time of the last frame with any (ms). */
  readonly updates: number;
  readonly updateMs: number;
  /** Decals scripts spawned that are alive, and of them fading out. */
  readonly spawned: number;
  readonly fading: number;
  /** The table and index texture's bytes, and the view pages' (a view without the build's pages). */
  readonly dataBytes: number;
  readonly viewPageBytes: number;
  /** Draws in the last frame that drew the scene that blended decals (every pass; the rest kept their own programs). */
  readonly receiverDraws: number;
  /** Decals that reach a receiver with something to mark, and those that do not (each named in `reach` with why). */
  readonly marking: number;
  readonly markingNothing: number;
  /** Each decal's receivers and, when it marks nothing, why: those marking nothing first, at most `DECAL_REACH_LIST_MAX`. */
  readonly reach: readonly DecalReach[];
}

/** `scene.userData[PROJECTED_DECALS_KEY]`: the scene's projected decals (a measurement reads their diagnostics). */
export const PROJECTED_DECALS_KEY = 'tlProjectedDecals';

export interface DecalProjectors {
  /** A decal entity's node and component (null: it has no projected decal). */
  set(entityId: string, node: THREE.Object3D, decal: ProjectedDecalLike | null): void;
  /** An entity gone: its decal, and the decals spawned on it. */
  remove(entityId: string): void;
  /** An entity is somewhere else: its decal is looked at in the next frame (what moves without a word is seen in its turn, `frame-turns.ts`). */
  moved(entityId: string): void;
  /** The materials changed: every decal takes its material again. */
  refresh(): void;
  /**
   * Before a frame: take scripts' requests (`objectOf` finds the object a
   * spawn sticks to), age the spawned decals (not while `paused`), apply what
   * changed, draw view pages, attach the decals to the scene or detach them.
   * `eyes`: where the frame is seen from: of the level's decals that fade out
   * with the distance those near enough count (absent: all do).
   */
  beforeFrame(renderer: THREE.Renderer, requests?: readonly DecalRequestLike[], objectOf?: (entityId: string) => THREE.Object3D | null, paused?: boolean, eyes?: EyePlaces): void;
  observe(): DecalProjectorsObservation;
  dispose(): void;
}

/** A decal a script spawned: where it sticks, its age and its fade. */
interface Spawn {
  readonly handle: number;
  /** The object it sticks to and its id (null: world space), and its box in that object's (or the world's) space. */
  readonly parent: THREE.Object3D | null;
  readonly parentId: string | null;
  readonly local: THREE.Matrix4;
  age: number;
  readonly lifetime: number;
  /** Seconds into its fade, and the fade's length (null: not fading). */
  fading: number | null;
  fadeLength: number;
}

interface Entry extends LevelDecal {
  readonly id: string;
  node: THREE.Object3D;
  decal: ProjectedDecalLike;
  material: THREE.Material | null;
  /** Its table row (−1: not in the table) and the opacity the row was written with. */
  row: number;
  alpha: number;
  /** Ties in sort order are drawn in the order decals came (a newer mark over an older one). */
  readonly seq: number;
  readonly spawn: Spawn | null;
}

const RAD = Math.PI / 180;
/** Table rows there is room for at least: what an eye comes near to on its way through a level goes in without a build. */
const ROWS_MIN = 1024;
/** From so many decals changed at once, and more than are drawn, all are built: a place an eye jumps to holds none of those there were. */
const WHOLE_FROM = 64;
/** Two parts of the data this many floats (4 KiB) apart or less are sent as one: the bytes between cost less than another write. */
const SENT_APART = 1024;
/** The lines the decals' data has at least (1 MiB: a level whose decals stream in seldom outgrows it). */
const LINES_MIN = 64;
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const pow2 = (n: number): number => 2 ** Math.ceil(Math.log2(Math.max(1, n)));

/**
 * A buffer for `lines`, empty: `data` where they fit. Made again only when it must grow (three sizes a buffer once): every
 * draw that reads the decals is bound to it, and binding them all anew is a slow frame. So a new one has room for twice
 * `most`, the lines as many decals may come to take: the same ones take several times as many once they are laid out in
 * finer cells.
 */
function roomFor(data: THREE.StorageBufferAttribute, lines: number, most: number): THREE.StorageBufferAttribute {
  const used = lines * DECAL_TEXTURE_WIDTH * 4;
  if (data.array.length < used) return decalDataBuffer(new Float32Array(Math.max(LINES_MIN, 2 * pow2(most)) * DECAL_TEXTURE_WIDTH * 4));
  data.array.fill(0, 0, used);
  return data;
}

/** Have the first `lines` of `data` sent: those in use. */
function sendLines(data: THREE.StorageBufferAttribute, lines: number): void {
  data.clearUpdateRanges();
  data.addUpdateRange(0, lines * DECAL_TEXTURE_WIDTH * 4);
  data.needsUpdate = true;
}
/** The longest frame step a spawned decal ages by (a tab in the background comes back without its marks gone at once). */
const AGE_STEP_MAX = 0.25;

/** A material colour's linear components (three keeps colours linear). */
const rgb = (c: unknown): [number, number, number] => {
  const col = c as THREE.Color | undefined;
  return col?.isColor === true ? [col.r, col.g, col.b] : [1, 1, 1];
};

/** How much `e` changes each channel. */
const opacityOf = (e: Entry, s: DecalSource, place: DecalImagePlace): DecalRow['opacity'] => {
  const op = e.decal.opacity ?? {};
  const m = e.material as (THREE.Material & { emissive?: THREE.Color; emissiveIntensity?: number }) | null;
  const hasAlbedo = place.layers[0] >= 0 || s.params['color'] !== undefined;
  // The ORM set may carry only an emissive mask: roughness, metalness and occlusion then come from values or not at all.
  const hasOrm = place.layers[2] >= 0;
  const hasOrmImage = hasOrm && s.ormImage;
  return [
    // A channel the decal has no image (or set value) for is left alone: a stain does not flatten the normal map or
    // the ORM under it, and a wet patch (roughness only) or a crack (normal only) does not paint its tint.
    hasAlbedo ? num(op.albedo, 1) : 0,
    place.layers[1] >= 0 ? num(op.normal, 1) : 0,
    hasOrmImage || s.params['roughness'] !== undefined ? num(op.roughness, 1) : 0,
    hasOrmImage || s.params['metalness'] !== undefined ? num(op.metalness, 1) : 0,
    hasOrmImage ? num(op.occlusion, 1) : 0,
    hasOrm && num(m?.emissiveIntensity, 0) > 0 && Math.max(...rgb(m?.emissive)) > 0 ? num(op.emission, 1) : 0,
  ];
};
/** Its material's opacity, less what it has faded: a spawned decal that fades out fades its whole mark, every channel goes with this one. */
const opacityNow = (e: Entry): number => num(e.material?.opacity, 1) * e.alpha;
const layersOf = (e: Entry): number => decalLayersOf(e.decal.layers) || DECAL_LAYERS_ALL;

/** The channels and page sets `e` reads, and its layer test (decal programs build only what some decal uses). */
const usesOf = (e: Entry, s: DecalSource, place: DecalImagePlace): number => {
  let u = 0;
  opacityOf(e, s, place).forEach((v, k) => (u |= v > 0 ? 1 << k : 0));
  if (layersOf(e) !== DECAL_LAYERS_ALL) u |= DECAL_LAYER_TEST_BIT;
  if (place.layers[0] >= 0) u |= DECAL_PAGE_BITS.albedo;
  if (place.layers[1] >= 0) u |= DECAL_PAGE_BITS.normal;
  if (place.layers[2] >= 0) u |= DECAL_PAGE_BITS.orm;
  return u;
};

export function createDecalProjectors(o: {
  readonly scene: THREE.Scene;
  /** The library's projected-decal hold (`MaterialLibrary.projectedDecal`). */
  readonly materialOf: (holder: string, materialId: string | null) => THREE.Material | null;
  /** Hold the page arrays of a spawned decal's material (null: let go); entities hold theirs through the adapter. */
  readonly holdPages?: (holder: string, materialId: string | null) => void;
  /** Problems for the author: `decal_overlap` when a cell first has more decals than the overlap budget. */
  readonly onProblem?: (code: string, message: string) => void;
  readonly onChange?: () => void;
  /** The clock spawned decals age by (ms; absent: the page's). */
  readonly now?: () => number;
}): DecalProjectors {
  const now = o.now ?? (() => performance.now());
  const everywhere = decalsEverywhere();
  const entries = new Map<string, Entry>();
  /** Spawned decals not fading, oldest first (the budget fades them in this order), and every spawned decal alive. */
  const spawnOrder: Entry[] = [];
  const spawns = new Set<Entry>();
  let decals: ProjectedDecals | null = null;
  let dirty = true;
  const grid = new DecalGrid(DECAL_CELL_BUDGET);
  /** What of the decals' data was written since it was last sent. */
  const written = new DirtyRanges(SENT_APART);
  /** The table's rows (capacity), lines, the rows free for new decals, the next never used. */
  let rowCap = 0;
  let tableLines = 0;
  const freeRows: number[] = [];
  let nextRow = 0;
  const places = new DecalImagePlaces();
  let uses = 0;
  let drawn = 0;
  let builds = 0;
  let buildMs = 0;
  let updates = 0;
  let updateMs = 0;
  let receiverDraws = 0;
  let seq = 0;
  let lastNow: number | null = null;
  let overlapReported = false;
  const level = new LevelDecals<Entry>();
  const worn = new WornMaterials<Entry>();
  /** Entries whose row is to be written again this frame (moved, fading, new, near or no longer); a row let go since the last upload. */
  let touched = new Set<Entry>();
  let pending = false;
  const holder = (id: string): string => `projected:${id}`;
  const m4 = new THREE.Matrix4();
  const inv = new THREE.Matrix4();
  const corner = new THREE.Vector3();

  /** The source a decal draws from now (null: none yet, or its albedo image on its way). */
  const liveSource = (e: Entry): DecalSource | null => {
    const s = decalSourceOf(e.material);
    return s === null || (s.images.albedo === null && s.images.albedoComing) ? null : s;
  };

  /** `e` wears `material` from now on (null: it goes). */
  const wear = (e: Entry, material: THREE.Material | null): void => {
    const gone = worn.take(e);
    if (gone !== null) places.forget(gone);
    e.material = material;
    worn.put(e);
  };

  const rowOf = (e: Entry, s: DecalSource, place: DecalImagePlace): DecalRow => {
    const d = e.decal;
    const size = [Math.max(1e-6, num(d.size[0], 1)), Math.max(1e-6, num(d.size[1], 1)), Math.max(1e-6, num(d.size[2], 1))];
    m4.copy(e.node.matrixWorld);
    inv.copy(m4).invert();
    const el = inv.elements;
    const worldToBox: number[] = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) worldToBox.push(el[c * 4 + r]! / size[r]!);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < 8; k++) {
      corner.set(((k & 1) - 0.5) * size[0]!, (((k >> 1) & 1) - 0.5) * size[1]!, (((k >> 2) & 1) - 0.5) * size[2]!).applyMatrix4(m4);
      min[0] = Math.min(min[0], corner.x);
      min[1] = Math.min(min[1], corner.y);
      min[2] = Math.min(min[2], corner.z);
      max[0] = Math.max(max[0], corner.x);
      max[1] = Math.max(max[1], corner.y);
      max[2] = Math.max(max[2], corner.z);
    }
    const fade = decalNormalFade(d.normalFade);
    const m = e.material as (THREE.Material & { color?: THREE.Color; emissive?: THREE.Color; emissiveIntensity?: number; roughness?: number; metalness?: number; normalScale?: THREE.Vector2 }) | null;
    const glow = rgb(m?.emissive);
    const gi = num(m?.emissiveIntensity, 0);
    const scale = Math.abs(num(m?.normalScale?.x, 1));
    return {
      worldToBox,
      min,
      max,
      rect: place.rect,
      layers: [place.layers[0], place.layers[1], place.layers[2]],
      footprint: place.footprint,
      opacity: opacityOf(e, s, place),
      // At the largest angle every facing is marked, back faces too (as the clipper keeps them): below any cosine.
      normalFadeCos: fade.all ? [-3, -2] : [Math.cos(fade.degrees * RAD), Math.cos(fade.degrees * DECAL_FADE.fullMarkShare * RAD)],
      edgeFade: decalEdgeFade(d.edgeFade),
      fadeDistance: Math.max(0, num(d.fadeDistance, 0)),
      layerMask: layersOf(e),
      tint: [...rgb(m?.color), opacityNow(e)],
      emissive: [glow[0] * gi, glow[1] * gi, glow[2] * gi],
      aoIntensity: num(s.params['aoIntensity'], 1),
      roughness: num(m?.roughness, 1),
      metalness: num(m?.metalness, 0),
      normalScale: [scale, scale],
      sortOrder: Math.round(num(d.sortOrder, DECAL_DEFAULTS.sortOrder)),
    };
  };

  /** Have `e`'s row sent. */
  const wroteRow = (e: Entry): void => written.add(e.row * DECAL_ROW_TEXELS * 4, (e.row + 1) * DECAL_ROW_TEXELS * 4);

  /** Write `e`'s row (its place known) into the data and the index; false: a whole build is needed. */
  const writeRow = (e: Entry, s: DecalSource, place: DecalImagePlace): boolean => {
    if (decals === null) return false;
    const r = rowOf(e, s, place);
    packDecalRow(decals.data.array as Float32Array, e.row, r);
    wroteRow(e);
    if (!grid.set(e.row, r, e.seq)) return false;
    decals.setBox(e.row, r);
    return true;
  };

  const releaseRow = (e: Entry): void => {
    if (e.row < 0) return;
    if (decals !== null && !dirty) {
      // A removal can leave the cells sized for decals that are gone: then the grid is built again.
      if (!grid.set(e.row, undefined)) dirty = true;
      decals.setBox(e.row, undefined);
      pending = true;
    }
    freeRows.push(e.row);
    e.row = -1;
    drawn -= 1;
  };

  /** Copy what the index wrote into the data's index lines; have what was written sent. */
  const flush = (): void => {
    if (decals === null) return;
    const out = decals.data.array as Float32Array;
    const at = tableLines * DECAL_TEXTURE_WIDTH * 4;
    const { data } = grid;
    for (const [from, to] of grid.takeWritten()) {
      for (let i = from * 4; i < to * 4; i += 1) out[at + i] = data[i]!;
      written.add(at + from * 4, at + to * 4);
    }
    written.flush(decals.data);
    decals.invCell.w = grid.probes;
    decals.layout.y = places.side;
    decals.setPages(places.pages);
    decals.setUses(uses);
  };

  /**
   * The decals on the scene while one is drawn. The same decals come back
   * after a time without any (a lull between shots): their variants' programs
   * are keyed by them, so nothing is built again.
   */
  let attached = false;
  const attach = (on: boolean): void => {
    if (decals === null || on === attached) return;
    attached = on;
    attachProjectedDecals(o.scene, on ? decals : null);
  };

  const rebuild = (renderer: THREE.Renderer): void => {
    const t0 = performance.now();
    const live: { e: Entry; s: DecalSource }[] = [];
    for (const e of entries.values()) {
      e.row = -1;
      const s = liveSource(e);
      if (s !== null) live.push({ e, s });
    }
    freeRows.length = 0;
    places.layOut(renderer, new Set(live.map(({ s }) => s)));
    uses = 0;
    const placed = live.filter(({ e, s }) => {
      const place = places.of(s) ?? null;
      // What those too far away to be drawn use counts too: programs are made for all a level's decals change, not
      // again each time an eye comes near one that changes more.
      if (place !== null) uses |= usesOf(e, s, place);
      return place !== null && e.near;
    });
    drawn = placed.length;
    if (placed.length === 0) {
      attach(false);
      grid.build([]);
      rowCap = 0;
      nextRow = 0;
    } else {
      decals ??= new ProjectedDecals();
      attach(true);
      // Rows for every decal and as many again (spawns and new decals go in without a build).
      rowCap = Math.max(ROWS_MIN, pow2(placed.length * 2));
      const rows: DecalRow[] = [];
      placed.forEach(({ e, s }, i) => {
        e.row = i;
        rows.push(rowOf(e, s, places.of(s)!));
      });
      nextRow = placed.length;
      grid.build(rows, placed.map(({ e }) => e.seq));
      grid.takeWritten();
      written.clear();
      tableLines = Math.ceil((rowCap * DECAL_ROW_TEXELS) / DECAL_TEXTURE_WIDTH);
      const lines = tableLines + grid.height;
      const tex = roomFor(decals.data, lines, tableLines + Math.ceil(decalIndexTexelsMost(placed.length) / DECAL_TEXTURE_WIDTH));
      const data = tex.array as Float32Array;
      rows.forEach((r, i) => packDecalRow(data, i, r));
      data.set(grid.data, tableLines * DECAL_TEXTURE_WIDTH * 4);
      sendLines(tex, lines);
      if (tex !== decals.data) {
        const old = decals.data;
        decals.setData(tex);
        old.dispose();
      }
      decals.setPages(places.pages);
      decals.setBoxes(rows);
      decals.setUses(uses);
      decals.origin.set(grid.origin[0], grid.origin[1], grid.origin[2], grid.mask);
      decals.invCell.set(1 / grid.cell[0], 1 / grid.cell[1], 1 / grid.cell[2], grid.probes);
      decals.layout.set(tableLines * DECAL_TEXTURE_WIDTH, places.side, 0, 0);
    }
    touched = emptied(touched);
    pending = false;
    builds += 1;
    buildMs = performance.now() - t0;
  };

  /** Apply the decals touched since the last frame in place; false: a whole build is needed. */
  const applyTouched = (): boolean => {
    if (touched.size > Math.max(WHOLE_FROM, drawn)) return false;
    for (const e of touched) {
      if (!entries.has(e.id)) continue;
      const s = liveSource(e);
      const place = s === null ? null : places.take(s);
      // Images the build's pages do not hold beside the others': all are placed again.
      if (place === undefined) return false;
      // (Channels only ever join until the next build: a decal that comes and goes does not make programs again each time.)
      if (s !== null && place !== null) uses |= usesOf(e, s, place);
      if (s === null || place === null || !e.near) {
        releaseRow(e);
        continue;
      }
      if (e.row < 0) {
        const row = freeRows.pop() ?? (nextRow < rowCap ? nextRow++ : -1);
        if (row < 0) return false;
        e.row = row;
        drawn += 1;
      }
      if (!writeRow(e, s, place)) return false;
    }
    // A removal above asked for a build.
    return !dirty;
  };

  /** Take a spawned or entity decal out at once (no fade). */
  const drop = (e: Entry): void => {
    if (!entries.delete(e.id)) return;
    level.remove(e);
    wear(e, null);
    releaseRow(e);
    touched.delete(e);
    o.materialOf(holder(e.id), null);
    if (e.spawn !== null) {
      o.holdPages?.(holder(e.id), null);
      spawns.delete(e);
      const at = spawnOrder.indexOf(e);
      if (at >= 0) spawnOrder.splice(at, 1);
    }
  };

  const startFade = (e: Entry, length: number): void => {
    const s = e.spawn;
    if (s === null || s.fading !== null) return;
    s.fading = 0;
    s.fadeLength = Math.max(1e-3, length);
    const at = spawnOrder.indexOf(e);
    if (at >= 0) spawnOrder.splice(at, 1);
  };

  const spawn = (req: DecalRequestLike, objectOf: ((id: string) => THREE.Object3D | null) | undefined): void => {
    if (req.decal === null || (req.decal.mode !== undefined && req.decal.mode !== 'projected')) return;
    const parent = req.entityId === null ? null : (objectOf?.(req.entityId) ?? null);
    // On an object that is not here (unloaded, never loaded): nothing to stick to.
    if (req.entityId !== null && parent === null) return;
    const id = `#${req.handle}`;
    const p = req.position;
    const q = req.rotation;
    const local = new THREE.Matrix4().compose(new THREE.Vector3(num(p[0], 0), num(p[1], 0), num(p[2], 0)), new THREE.Quaternion(num(q[0], 0), num(q[1], 0), num(q[2], 0), num(q[3], 1)).normalize(), new THREE.Vector3(1, 1, 1));
    const node = new THREE.Object3D();
    node.matrixAutoUpdate = false;
    node.matrixWorldAutoUpdate = false;
    const e: Entry = {
      id,
      node,
      decal: req.decal,
      material: o.materialOf(holder(id), req.decal.material),
      seen: new Float64Array(16).fill(NaN),
      row: -1,
      alpha: 1,
      seq: seq++,
      restless: 0,
      at: -1,
      near: true,
      spawn: { handle: req.handle, parent, parentId: req.entityId, local, age: 0, lifetime: Math.max(0, num(req.lifetime, 0)), fading: null, fadeLength: DECAL_TRANSIENT_FADE_SECONDS },
    };
    // In world space it stays where it was left: placed once (one on an object follows it as the frames age it).
    if (parent === null) node.matrixWorld.copy(local);
    o.holdPages?.(holder(id), req.decal.material);
    entries.set(id, e);
    worn.put(e);
    spawns.add(e);
    spawnOrder.push(e);
    touched.add(e);
    // Past the budget the oldest give way, fading out.
    while (spawnOrder.length > DECAL_TRANSIENT_BUDGET) startFade(spawnOrder[0]!, DECAL_TRANSIENT_FADE_SECONDS);
  };

  const request = (req: DecalRequestLike, objectOf: ((id: string) => THREE.Object3D | null) | undefined): void => {
    if (req.op === 'spawn') spawn(req, objectOf);
    else if (req.op === 'clear') {
      for (const e of spawns) drop(e);
    } else {
      for (const e of spawns) {
        const s = e.spawn!;
        if (req.handle > 0 ? s.handle === req.handle : s.parentId === req.entityId) startFade(e, DECAL_TRANSIENT_FADE_SECONDS);
      }
    }
  };

  /** Age the spawned decals by `dt` seconds: their lifetimes, their fades, the objects they stick to. */
  const age = (dt: number, objectOf: ((id: string) => THREE.Object3D | null) | undefined): void => {
    for (const e of spawns) {
      const s = e.spawn!;
      // The object it sticks to left the scene: it goes with it.
      if (s.parentId !== null && objectOf !== undefined && objectOf(s.parentId) !== s.parent) {
        drop(e);
        continue;
      }
      s.age += dt;
      if (s.lifetime > 0 && s.fading === null && s.age >= s.lifetime - Math.min(DECAL_TRANSIENT_FADE_SECONDS, s.lifetime)) startFade(e, Math.min(DECAL_TRANSIENT_FADE_SECONDS, s.lifetime));
      if (s.fading !== null) {
        s.fading += dt;
        const alpha = Math.max(0, 1 - s.fading / s.fadeLength);
        if (alpha <= 0) {
          drop(e);
          continue;
        }
        if (alpha !== e.alpha) {
          e.alpha = alpha;
          // It stays where it is: a firefight's marks fade by the dozen.
          if (e.row >= 0 && decals !== null) {
            packDecalOpacity(decals.data.array as Float32Array, e.row, opacityNow(e));
            wroteRow(e);
            pending = true;
          }
        }
      }
      if (s.parent !== null) {
        s.parent.updateWorldMatrix(true, false);
        e.node.matrixWorld.multiplyMatrices(s.parent.matrixWorld, s.local);
        if (elsewhere(e)) touched.add(e);
      }
    }
  };

  /** Every decal's receivers and why one marks nothing (decal-reach.ts): read on demand. */
  const reachOfEntries = (): DecalReachSummary =>
    decalReach(o.scene, decals?.pages ?? null, decals?.lastDrawnObjects ?? null, [...entries.values()].map((e) => {
      const s = liveSource(e);
      const place = s === null ? undefined : places.of(s);
      const box = e.row >= 0 ? decals?.boxAt(e.row) : undefined;
      return { id: e.id, handle: e.spawn?.handle ?? null, on: e.spawn?.parentId ?? null, arrived: s !== null && place !== undefined, near: e.near, box, row: s !== null && place !== undefined && place !== null && box !== undefined ? rowOf(e, s, place) : null };
    }));

  const api: DecalProjectors = {
    set(entityId, node, decal) {
      if (decal === null || (decal.mode !== undefined && decal.mode !== 'projected')) {
        api.remove(entityId);
        return;
      }
      const known = entries.get(entityId);
      if (known !== undefined && known.node === node && known.decal === decal) return;
      const material = o.materialOf(holder(entityId), decal.material);
      if (known !== undefined) {
        // The same decal changed (a field, its node): its row is written again in place.
        known.node = node;
        known.decal = decal;
        wear(known, material);
        level.put(known);
        touched.add(known);
      } else {
        const e: Entry = { id: entityId, node, decal, material, seen: new Float64Array(16), row: -1, alpha: 1, seq: seq++, spawn: null, restless: 0, at: -1, near: false };
        entries.set(entityId, e);
        worn.put(e);
        level.put(e);
        touched.add(e);
      }
      o.onChange?.();
    },
    moved(entityId) {
      const e = entries.get(entityId);
      if (e !== undefined) level.stir(e);
    },
    remove(entityId) {
      const e = entries.get(entityId);
      // The decals spawned on it go with it.
      for (const s of spawns) if (s.spawn!.parentId === entityId) drop(s);
      if (e === undefined) return;
      drop(e);
      o.onChange?.();
    },
    refresh() {
      for (const [id, e] of entries) wear(e, o.materialOf(holder(id), e.decal.material));
      dirty = true;
    },
    beforeFrame(renderer, requests, objectOf, paused, eyes) {
      const t0 = performance.now();
      const clock = now();
      if (decals !== null) {
        receiverDraws = decals.takeDraws();
      }
      for (const r of requests ?? []) request(r, objectOf);
      const dt = lastNow === null || paused === true ? 0 : Math.min(AGE_STEP_MAX, (clock - lastNow) / 1000);
      lastNow = clock;
      if (spawns.size > 0) age(dt, objectOf);
      if (entries.size === 0 && decals === null) return;
      level.look(everywhere ? undefined : eyes, touched);
      // An image of theirs arrived or changed, or this view's pages went with a lost device.
      worn.look(touched, (source) => places.forget(source));
      if (places.lostOn(renderer)) dirty = true;
      if (!dirty && touched.size === 0 && !pending) return;
      if (!dirty && applyTouched()) {
        flush();
        attach(drawn > 0);
        touched = emptied(touched);
        pending = false;
        updates += 1;
        updateMs = performance.now() - t0;
        // On WebGL 2 the frame that writes rows in place draws without them (three r186: a decal placed or previewed
        // in the Scene view showed only once something else drew a frame), and a view drawn on demand may draw no
        // other: one more frame is asked for.
        o.onChange?.();
      } else {
        dirty = false;
        rebuild(renderer);
      }
      if (!overlapReported && grid.dropped > 0) {
        overlapReported = true;
        o.onProblem?.('decal_overlap', `${grid.droppedDecals} projected decal(s) left out where more than ${DECAL_CELL_BUDGET} overlap (the overlap budget): the lowest sort orders are not drawn there; spread them out or raise the sort order of the ones that matter`);
      }
    },
    observe() {
      const dataBytes = decals === null ? 0 : decals.data.array.byteLength;
      const spawned = spawns.size;
      const fading = spawned - spawnOrder.length;
      let far = 0;
      let unplaced = 0;
      for (const e of entries.values()) {
        const s = liveSource(e);
        if (s !== null && places.of(s) === null) unplaced += 1;
        else if (!e.near) far += 1;
      }
      return { decals: entries.size, drawn, far, unplaced, cells: grid.cellCount, entries: grid.entries, dropped: grid.dropped, builds, buildMs, updates, updateMs, spawned, fading, dataBytes, viewPageBytes: places.bytes(), receiverDraws, ...reachOfEntries() };
    },
    dispose() {
      for (const e of [...entries.values()]) drop(e);
      entries.clear();
      attach(false);
      decals?.dispose();
      decals = null;
      places.dispose();
      delete o.scene.userData[PROJECTED_DECALS_KEY];
    },
  };
  o.scene.userData[PROJECTED_DECALS_KEY] = { diagnostics: () => api.observe() };
  return api;
}
