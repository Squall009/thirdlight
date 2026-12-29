/**
 * The near field's baked light: what the light volume (the pages' store of soft light round the eye, 0.5 m cells in
 * bricks of 4³) would come to hold if it could trace as long as it liked, one bake a look (far-light.ts names the
 * looks and their files). A page puts it in the volume's bricks instead of tracing them; what changed since is traced.
 *
 * - **A chunk** (32³ cells) holds the bricks the volume keeps: an open cell in it, and a solid one in it or in a brick
 *   across one of its faces. A face of an open cell with a solid cell behind it (what a wall or a floor reads) has a
 *   value of its own: a byte, the fourth root of its luminance's share of the bake's `max`. A brick has a colour a
 *   direction (three bytes, the same root): the hue of its faces that way, and the whole value of the cells with
 *   nothing behind them there (an edge's, a slope's).
 * - **A key** a chunk ({@link nearLightKey}: its solid cells): a chunk changed since reads no baked light.
 * - **A tile** (`TLNL`) is a square of the world {@link NEAR_LIGHT_TILE_CHUNKS} chunks a side: a table, then each
 *   chunk deflated alone.
 */
import { decodeFarLight, encodeFarLight } from './far-light';

/** Chunks a side one tile holds, and a chunk's cells and bricks a side. */
export const NEAR_LIGHT_TILE_CHUNKS = 8;
export const NEAR_LIGHT_EDGE = 32;
const BRICK = 4;
const SIDE = NEAR_LIGHT_EDGE / BRICK;
const CELLS = BRICK ** 3;
const FACES = 6;
/** The tile layout's version. */
export const NEAR_LIGHT_VERSION = 1;

const MAGIC = 0x4c4e4c54; // 'TLNL'
const HEAD = 12;
const ENTRY = 28;

/** The faces' ways (+X, −X, +Y, −Y, +Z, −Z), as the volume's. */
export const NEAR_LIGHT_NORMALS: readonly (readonly [number, number, number])[] = Object.freeze([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const);

/** A tile's file name in a bake. */
export function nearLightFileName(bakeId: string, tx: number, tz: number): string {
  return `${bakeId}.n.${tx}.${tz}.light`;
}
/** A near light file's name: its bake's id and its tile. */
export const NEAR_LIGHT_FILE_RE = /^([0-9a-f]{8})\.n\.(-?\d{1,7})\.(-?\d{1,7})\.light$/;

/** Whether a cell (of the chunk, one past its sides allowed) is solid to light. */
export type NearSolid = (x: number, y: number, z: number) => boolean;

/** What a chunk's light was made for: FNV-1a over its solid cells (x, then z, then y fastest), 32 a word. */
export function nearLightKey(solid: NearSolid): number {
  let h = 0x811c9dc5;
  for (let x = 0; x < NEAR_LIGHT_EDGE; x++) for (let z = 0; z < NEAR_LIGHT_EDGE; z++) {
    let w = 0;
    for (let y = 0; y < NEAR_LIGHT_EDGE; y++) if (solid(x, y, z)) w |= 1 << y;
    h = Math.imul(h ^ (w & 0xffff), 0x01000193);
    h = Math.imul(h ^ (w >>> 16), 0x01000193);
  }
  return h >>> 0;
}

/** A brick to light: its index in the chunk (x · 64 + z · 8 + y) and, a cell (x + 4y + 16z), which faces have a solid cell behind them (a bit each; 0 for a solid cell). */
export interface NearBrick {
  readonly index: number;
  readonly backed: Uint8Array;
  /** A bit a cell that is open. */
  readonly open: readonly [number, number];
}

/** A cell's place in its brick. */
const cellOf = (x: number, y: number, z: number): number => x + BRICK * (y + BRICK * z);

/** The bricks of a chunk the volume keeps, with the faces that have values of their own. */
export function nearLightBricks(solid: NearSolid): NearBrick[] {
  // The solid cells with a brick round them (a brick across a face decides whether an open one is kept).
  const n = SIDE + 2;
  const some = new Uint8Array(n ** 3);
  const all = new Uint8Array(n ** 3).fill(1);
  const at = (x: number, y: number, z: number): number => ((x + 1) * n + z + 1) * n + y + 1;
  for (let bx = -1; bx <= SIDE; bx++) for (let bz = -1; bz <= SIDE; bz++) for (let by = -1; by <= SIDE; by++) {
    // An edge's or a corner's brick is across no face.
    if ((bx < 0 || bx === SIDE ? 1 : 0) + (by < 0 || by === SIDE ? 1 : 0) + (bz < 0 || bz === SIDE ? 1 : 0) > 1) continue;
    const i = at(bx, by, bz);
    for (let c = 0; c < CELLS; c++) {
      if (solid(bx * BRICK + (c & 3), by * BRICK + ((c >> 2) & 3), bz * BRICK + (c >> 4))) some[i] = 1;
      else all[i] = 0;
    }
  }
  const out: NearBrick[] = [];
  for (let bx = 0; bx < SIDE; bx++) for (let bz = 0; bz < SIDE; bz++) for (let by = 0; by < SIDE; by++) {
    const i = at(bx, by, bz);
    if (all[i] === 1) continue;
    if (some[i] === 0 && some[i + 1] === 0 && some[i - 1] === 0 && some[i + n] === 0 && some[i - n] === 0 && some[i + n * n] === 0 && some[i - n * n] === 0) continue;
    const backed = new Uint8Array(CELLS);
    const open: [number, number] = [0, 0];
    for (let z = 0; z < BRICK; z++) for (let y = 0; y < BRICK; y++) for (let x = 0; x < BRICK; x++) {
      const [cx, cy, cz] = [bx * BRICK + x, by * BRICK + y, bz * BRICK + z];
      if (solid(cx, cy, cz)) continue;
      const c = cellOf(x, y, z);
      open[c >> 5]! |= 1 << (c & 31);
      NEAR_LIGHT_NORMALS.forEach(([nx, ny, nz], f) => {
        if (solid(cx - nx, cy - ny, cz - nz)) backed[c]! |= 1 << f;
      });
    }
    out.push({ index: (bx * SIDE + bz) * SIDE + by, backed, open });
  }
  return out;
}

const luminance = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** A chunk's bricks lit: per brick, its index, its backed faces, and per cell and face (cell · 6 + face) an RGB irradiance; `ways`: RGB a direction, for the cells without a value of their own that way. */
export interface NearLitBrick {
  readonly index: number;
  readonly backed: Uint8Array;
  readonly light: Float32Array;
  readonly ways: Float32Array;
}

/** A chunk's light as a tile stores it, before it is deflated. */
export function packNearLight(bricks: readonly NearLitBrick[], max: number): Uint8Array {
  const n = bricks.length;
  let values = 0;
  for (const b of bricks) for (const m of b.backed) for (let f = 0; f < FACES; f++) values += (m >> f) & 1;
  const out = new Uint8Array(2 + n * (2 + CELLS + FACES * 3) + values);
  out[0] = n & 255;
  out[1] = n >> 8;
  const [at, masks, ways] = [2, 2 + 2 * n, 2 + (2 + CELLS) * n];
  let v = ways + FACES * 3 * n;
  bricks.forEach((b, i) => {
    out[at + i] = b.index & 255;
    out[at + n + i] = b.index >> 8;
    // A cell of every brick after another, a colour of every direction after another: what is alike lies together.
    for (let c = 0; c < CELLS; c++) out[masks + c * n + i] = b.backed[c]!;
    for (let k = 0; k < FACES * 3; k++) out[ways + k * n + i] = encodeFarLight(b.ways[k]!, max);
  });
  for (let f = 0; f < FACES; f++) for (const b of bricks) for (let c = 0; c < CELLS; c++) {
    if (((b.backed[c]! >> f) & 1) === 0) continue;
    const o = (c * FACES + f) * 3;
    out[v++] = encodeFarLight(luminance(b.light[o]!, b.light[o + 1]!, b.light[o + 2]!), max);
  }
  return out;
}

/** Reads a chunk's packed light: calls `each` with each brick's index and its light, RGB irradiance a cell and face (cell · 6 + face; reused between calls). A solid cell's are its brick's directions' as an open one's. */
export function readNearLight(bytes: Uint8Array, max: number, each: (index: number, light: Float32Array) => void): void {
  if (bytes.length < 2) throw new RangeError('near light: cut short');
  const n = bytes[0]! | (bytes[1]! << 8);
  const [at, masks, ways] = [2, 2 + 2 * n, 2 + (2 + CELLS) * n];
  const first = ways + FACES * 3 * n;
  if (n > SIDE ** 3 || bytes.length < first) throw new RangeError('near light: cut short');
  // Where each brick's values of each direction begin.
  const starts = new Uint32Array(n * FACES);
  let v = first;
  for (let f = 0; f < FACES; f++) for (let i = 0; i < n; i++) {
    starts[i * FACES + f] = v;
    for (let c = 0; c < CELLS; c++) v += (bytes[masks + c * n + i]! >> f) & 1;
  }
  if (v !== bytes.length) throw new RangeError('near light: another length than its bricks say');
  const light = new Float32Array(CELLS * FACES * 3);
  for (let i = 0; i < n; i++) {
    for (let f = 0; f < FACES; f++) {
      const rgb = [0, 1, 2].map((k) => decodeFarLight(bytes[ways + (f * 3 + k) * n + i]!, max));
      const whole = luminance(rgb[0]!, rgb[1]!, rgb[2]!);
      let p = starts[i * FACES + f]!;
      for (let c = 0; c < CELLS; c++) {
        const o = (c * FACES + f) * 3;
        let s = 1;
        let grey = 0;
        if (((bytes[masks + c * n + i]! >> f) & 1) === 1) {
          const own = decodeFarLight(bytes[p++]!, max);
          if (whole > 0) s = own / whole;
          else grey = own;
        }
        for (let k = 0; k < 3; k++) light[o + k] = rgb[k]! * s + grey;
      }
    }
    each(bytes[at + i]! | (bytes[at + n + i]! << 8), light);
  }
}

/** A chunk in a tile. */
export interface NearLightChunk {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly key: number;
  /** Its bytes once inflated ({@link readNearLight} reads them), and deflated. */
  readonly bytes: number;
  readonly packed: Uint8Array;
}

/** A tile's bytes. */
export function encodeNearLightTile(chunks: readonly NearLightChunk[]): Uint8Array {
  let at = HEAD + ENTRY * chunks.length;
  const out = new Uint8Array(at + chunks.reduce((s, c) => s + c.packed.length, 0));
  const v = new DataView(out.buffer);
  v.setUint32(0, MAGIC, true);
  out[4] = NEAR_LIGHT_VERSION;
  v.setUint32(8, chunks.length, true);
  chunks.forEach((c, i) => {
    const o = HEAD + i * ENTRY;
    v.setInt32(o, c.cx, true);
    v.setInt32(o + 4, c.cy, true);
    v.setInt32(o + 8, c.cz, true);
    v.setUint32(o + 12, c.key, true);
    v.setUint32(o + 16, c.bytes, true);
    v.setUint32(o + 20, at, true);
    v.setUint32(o + 24, c.packed.length, true);
    out.set(c.packed, at);
    at += c.packed.length;
  });
  return out;
}

/** A tile's chunks by `cx,cy,cz`; throws on other bytes. */
export function readNearLightTile(bytes: Uint8Array): Map<string, NearLightChunk> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEAD || v.getUint32(0, true) !== MAGIC) throw new RangeError('near light: not a light tile');
  if (bytes[4] !== NEAR_LIGHT_VERSION) throw new RangeError(`near light: version ${bytes[4]!}, expected ${NEAR_LIGHT_VERSION}`);
  const n = v.getUint32(8, true);
  if (HEAD + n * ENTRY > bytes.length) throw new RangeError('near light: cut short');
  const out = new Map<string, NearLightChunk>();
  for (let i = 0; i < n; i++) {
    const o = HEAD + i * ENTRY;
    const [cx, cy, cz] = [v.getInt32(o, true), v.getInt32(o + 4, true), v.getInt32(o + 8, true)];
    const at = v.getUint32(o + 20, true);
    const len = v.getUint32(o + 24, true);
    if (at + len > bytes.length) throw new RangeError('near light: cut short');
    out.set(`${cx},${cy},${cz}`, { cx, cy, cz, key: v.getUint32(o + 12, true), bytes: v.getUint32(o + 16, true), packed: bytes.subarray(at, at + len) });
  }
  return out;
}
