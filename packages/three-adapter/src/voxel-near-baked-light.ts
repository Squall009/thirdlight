/**
 * The near field's baked light on the page (`@thirdlight/voxel` near-light.ts): the chunks of the bake of the look shown
 * read as the eye comes near them, for the light volume to take instead of tracing (voxel-light-volume-baked.ts), and
 * what of it still fits the world.
 *
 * - **Which bake.** The far field's ({@link FarBakedLight} hands it over with every change).
 * - **What fits.** A chunk's light is whole where the chunk and those round it are as they were baked: their solid cells
 *   have the baked key (`ChunkDrawWire.solidKey`), and nothing in them was edited since the page came. Elsewhere it is
 *   where a tracing starts from.
 */
import { NEAR_LIGHT_TILE_CHUNKS, nearLightFileName, nearLightGridKey, NearLightChunkReader, readNearLightTile, VOXEL_SIZE_M, NEAR_LIGHT_EDGE, type FarLightBake, type FarLightSource, type NearLightChunk } from '@thirdlight/voxel';

/** Metres round the light volume's window that chunks are held for (a chunk past it: read before the window comes to it). */
const MARGIN_M = 20;
/** Metres past those that what was read is let go. */
const SLACK_M = 32;
/** Chunks inflated at once. */
const INFLATE_AT_ONCE = 8;
/** Metres the eye moves before what is held is looked over again. */
const STEP_M = 8;

const CHUNK_M = NEAR_LIGHT_EDGE * VOXEL_SIZE_M;
const TILE_M = CHUNK_M * NEAR_LIGHT_TILE_CHUNKS;
/** The keys of a chunk of air and of one solid through: neither has light of its own in a bake. */
const AIR_KEY = nearLightGridKey(null);
const SOLID_KEY = nearLightGridKey(null, 1);

interface Tile {
  /** Null: being read. */
  chunks: ReadonlyMap<string, NearLightChunk> | null;
  bytes: number;
}

/** What a brick gets of a bake: its chunk's light, its index there, and whether it is all the light it needs. */
export interface NearBakedBrick {
  readonly chunk: NearLightChunkReader;
  readonly index: number;
  readonly whole: boolean;
}

const keyOf = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;

export class NearBakedLight {
  private source: FarLightSource | null = null;
  bake: FarLightBake | null = null;
  /** Moves on with each change of what {@link brick} answers. */
  epoch = 0;
  private readonly tiles = new Map<string, Tile>();
  /** Chunks inflated (null: being inflated). */
  private readonly chunks = new Map<string, { readonly reader: NearLightChunkReader; readonly key: number; readonly bytes: number } | null>();
  /** The keys of the chunks drawn in full detail, and the chunks edited since they came. */
  private readonly keys = new Map<string, number>();
  private readonly edits = new Set<string>();
  /** Chunks that came otherwise than they were baked, for the volume to look at. */
  private readonly strangers: Array<readonly [number, number, number]> = [];
  private names = new Set<string>();
  private wanted: string[] = [];
  private inflating = 0;
  private at: number[] | null = null;
  readonly stats = { tiles: 0, chunks: 0, failed: 0 };

  constructor(private readonly inflate: (b: Uint8Array) => Promise<Uint8Array>) {}

  /** The bake to read from now on (null, or one without near light: none). */
  take(source: FarLightSource | null, bake: FarLightBake | null): void {
    const next = bake?.near === undefined ? null : bake;
    if (source === this.source && next?.id === this.bake?.id) return;
    this.source = source;
    this.bake = next;
    this.tiles.clear();
    this.chunks.clear();
    this.names = new Set(next?.near?.map((f) => f.name));
    this.wanted = [];
    this.at = null;
    this.strangers.length = 0;
    this.stats.tiles = this.stats.chunks = 0;
    this.epoch++;
  }

  /** A chunk drawn in full detail came or was drawn anew with other cells (null: it is drawn so no more). */
  grid(cx: number, cy: number, cz: number, key: number | null): void {
    const k = keyOf(cx, cy, cz);
    const was = this.keys.get(k);
    if (key === null) this.keys.delete(k);
    else this.keys.set(k, key);
    if (was === (key ?? undefined)) return;
    this.epoch++;
    if (was === undefined && key !== null && this.bake !== null) this.strangers.push([cx, cy, cz]);
  }

  /** A chunk was edited: what was baked for it and round it is where its light starts from, no more. */
  edited(cx: number, cy: number, cz: number): void {
    const k = keyOf(cx, cy, cz);
    if (this.edits.has(k)) return;
    this.edits.add(k);
    this.epoch++;
  }

  /** The chunks that came since the last call and are not as they were baked. */
  strange(): Array<readonly [number, number, number]> {
    return this.strangers.splice(0).filter(([cx, cy, cz]) => this.fits(cx, cy, cz) === false);
  }

  get bytes(): number {
    let n = 0;
    for (const t of this.tiles.values()) n += t.bytes;
    for (const c of this.chunks.values()) n += c?.bytes ?? 0;
    return n;
  }

  /** Once a frame: the light round the eyes (x, y, z each) within `reach` metres (across, up) read, what lies past let go. */
  frame(eyes: ArrayLike<number>, reach: readonly [number, number]): void {
    if (this.bake === null || this.source === null || eyes.length === 0) return;
    if (this.at === null || this.at.length !== eyes.length || this.at.some((v, i) => Math.abs(v - eyes[i]!) >= STEP_M)) {
      this.at = Array.from(eyes);
      this.look(reach);
    }
    while (this.inflating < INFLATE_AT_ONCE && this.wanted.length > 0) this.read(this.wanted.shift()!);
  }

  /** Metres from the nearest eye to a box (the most along any axis over what is reached there; under 0: within reach). */
  private past(lo: readonly number[], size: readonly number[], reach: readonly [number, number]): number {
    let least = Infinity;
    for (let e = 0; e + 2 < this.at!.length; e += 3) {
      let most = -Infinity;
      for (let a = 0; a < 3; a++) {
        const p = this.at![e + a]!;
        most = Math.max(most, Math.max(lo[a]! - p, p - lo[a]! - size[a]!) - reach[a === 1 ? 1 : 0]);
      }
      least = Math.min(least, most);
    }
    return least;
  }

  private look(reach: readonly [number, number]): void {
    const r: [number, number] = [reach[0] + MARGIN_M, reach[1] + MARGIN_M];
    const tall = [TILE_M, Infinity, TILE_M];
    const tilePast = (tx: number, tz: number): number => this.past([tx * TILE_M, -Infinity, tz * TILE_M], tall, r);
    for (const name of this.tiles.keys()) {
      const [, , tx, tz] = name.split('.');
      if (tilePast(Number(tx), Number(tz)) > SLACK_M) this.tiles.delete(name);
    }
    for (let e = 0; e + 2 < this.at!.length; e += 3) {
      const [lo, hi] = [-r[0], r[0]].map((d) => [Math.floor((this.at![e]! + d) / TILE_M), Math.floor((this.at![e + 2]! + d) / TILE_M)]) as [number[], number[]];
      for (let tx = lo[0]!; tx <= hi[0]!; tx++) for (let tz = lo[1]!; tz <= hi[1]!; tz++) this.tile(nearLightFileName(this.bake!.id, tx, tz));
    }
    const chunkPast = (k: string): number => {
      const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
      return this.past([cx * CHUNK_M, cy * CHUNK_M, cz * CHUNK_M], [CHUNK_M, CHUNK_M, CHUNK_M], r);
    };
    for (const k of this.chunks.keys()) if (chunkPast(k) > SLACK_M) this.chunks.delete(k);
    const found: Array<[number, string]> = [];
    for (const t of this.tiles.values()) for (const k of t.chunks?.keys() ?? []) {
      if (this.chunks.has(k)) continue;
      const d = chunkPast(k);
      if (d <= 0) found.push([d, k]);
    }
    this.wanted = found.sort((a, b) => a[0] - b[0]).map(([, k]) => k);
    this.stats.tiles = this.tiles.size;
  }

  private tile(name: string): void {
    if (this.tiles.has(name) || !this.names.has(name)) return;
    const t: Tile = { chunks: null, bytes: 0 };
    this.tiles.set(name, t);
    this.source!.file(name).then(
      (b) => {
        if (this.tiles.get(name) !== t) return;
        t.chunks = b === null ? new Map() : readNearLightTile(b);
        t.bytes = b?.length ?? 0;
        this.at = null;
        this.epoch++;
      },
      (e: unknown) => this.failed(e),
    ).catch((e: unknown) => this.failed(e));
  }

  /** What could not be read is lit live. */
  private failed(e: unknown): void {
    if (this.stats.failed++ === 0) console.warn('near light: a tile could not be read', e);
  }

  private read(k: string): void {
    const [cx, , cz] = k.split(',').map(Number) as [number, number, number];
    const c = this.tiles.get(this.nameAt(cx, cz))?.chunks?.get(k);
    if (c === undefined || this.chunks.has(k)) return;
    const { id, max } = this.bake!;
    this.chunks.set(k, null);
    this.inflating++;
    this.inflate(c.packed)
      .then((b) => {
        if (this.bake?.id !== id || !this.chunks.has(k)) return;
        this.chunks.set(k, { reader: new NearLightChunkReader(b, max), key: c.key, bytes: b.length });
        this.stats.chunks++;
        this.epoch++;
      })
      .catch((e: unknown) => this.failed(e))
      .finally(() => this.inflating--);
  }

  private nameAt(cx: number, cz: number): string {
    return nearLightFileName(this.bake!.id, Math.floor(cx / NEAR_LIGHT_TILE_CHUNKS), Math.floor(cz / NEAR_LIGHT_TILE_CHUNKS));
  }

  /** Whether a chunk is as it was baked (null: it is not drawn in full detail, or its square of the bake is not read). */
  private fits(cx: number, cy: number, cz: number): boolean | null {
    const k = keyOf(cx, cy, cz);
    if (this.edits.has(k)) return false;
    const now = this.keys.get(k);
    if (now === undefined) return null;
    const name = this.nameAt(cx, cz);
    const t = this.tiles.get(name);
    if (this.names.has(name) && (t === undefined || t.chunks === null)) return null;
    const baked = t?.chunks?.get(k)?.key;
    return baked === undefined ? now === AIR_KEY || now === SOLID_KEY : baked === now;
  }

  /** What the bake has for a level-0 brick of the volume (null: nothing, or not read yet). */
  brick(bx: number, by: number, bz: number): NearBakedBrick | null {
    if (this.bake === null) return null;
    const [cx, cy, cz] = [bx >> 3, by >> 3, bz >> 3];
    const c = this.chunks.get(keyOf(cx, cy, cz)) ?? null;
    if (c === null) return null;
    const index = (((bx & 7) << 3) | (bz & 7)) << 3 | (by & 7);
    if (!c.reader.has(index)) return null;
    return { chunk: c.reader, index, whole: this.whole(cx, cy, cz, c.key) };
  }

  /** By chunk: whether its light is whole, as of {@link epoch}. */
  private readonly wholes = new Map<string, boolean>();
  private wholesAt = -1;

  private whole(cx: number, cy: number, cz: number, key: number): boolean {
    if (this.wholesAt !== this.epoch) {
      this.wholes.clear();
      this.wholesAt = this.epoch;
    }
    const k = keyOf(cx, cy, cz);
    let w = this.wholes.get(k);
    if (w === undefined) {
      // A chunk of air is never drawn: one not known here is one, where its light was asked for (a chunk to come moves the epoch on).
      w = !this.edits.has(k) && (this.keys.get(k) ?? AIR_KEY) === key;
      for (let dx = -1; w && dx <= 1; dx++) for (let dy = -1; w && dy <= 1; dy++) for (let dz = -1; w && dz <= 1; dz++) w = this.fits(cx + dx, cy + dy, cz + dz) !== false;
      this.wholes.set(k, w);
    }
    return w;
  }

  /** The view let go of its chunks (what was edited stays known). */
  clear(): void {
    this.take(this.source, null);
    this.keys.clear();
  }
}
