/**
 * The far field's baked light: for each sample of a kept far node's bricks (far-bricks.ts) the light its surface gets
 * from everything but the sun itself (sky, bounce, lamps' bounce, glowing materials) and the share of the sun it sees, one
 * bake a look of the scene (a locked time of day). Traced by far-light-trace.ts, stored beside the far cache, read by
 * the far shade in place of its flat ambient and its marched sun shadow.
 *
 * - **A sample** is four bytes: red, green and blue as the fourth root of the light's share of the bake's `max`
 *   (irradiance), so a dark street and the wall by a lamp both keep steps the eye does not see, then the sun's share.
 *   Samples off the surface take their neighbours' light ({@link spreadFarLight}): a filtered read meets no black.
 * - **A tile** (`TLFL`) holds the nodes of {@link FAR_LIGHT_TILE_NODES}² node columns of one level: a table, then each
 *   node's brick table and its samples a channel at a time, deflated alone (a page inflates only the nodes it draws, off its main thread).
 * - **A key** a node ({@link farLightKey}: its bricks' own bytes) says which bricks its light was made for. A node
 *   built again since has another, and is drawn without the bake until it is baked again.
 */
import { DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE } from './distance-brick-format';
import { NEAR_LAMP_WORDS, NEAR_LIGHT_FILE_RE } from './near-light';
import type { FarBricks } from './far-bricks';
import type { MipNode } from './voxel-mips';

/** Node columns a side one light tile holds. */
export const FAR_LIGHT_TILE_NODES = 4;
/** The tile layout's version. */
export const FAR_LIGHT_VERSION = 1;
/** Bytes a sample's light takes. */
export const FAR_LIGHT_BYTES = 4;
/** The bakes' manifest, in their folder. */
export const FAR_LIGHT_MANIFEST = 'light.json';
/** The folder an export's far files name them in (shipped-world.ts). */
export const FAR_LIGHT_FOLDER = 'light/';
/** A light file's name: its bake's id, its level and its tile. */
export const FAR_LIGHT_FILE_RE = /^([0-9a-f]{8})\.l(\d{1,2})\.(-?\d{1,7})\.(-?\d{1,7})\.light$/;

const MAGIC = 0x4c464c54; // 'TLFL'
const HEAD = 12;
const ENTRY = 28;

/** One bake: the look it was made for, what the page needs to read it, and its files. */
export interface FarLightBake {
  /** Eight hex digits; its files' names begin with it. */
  readonly id: string;
  /** The scene it was baked for, and the environment preset ('' : the scene's own look). */
  readonly sceneId: string;
  readonly presetId: string;
  /** The unit direction to the sun it was baked with (null: no sun). */
  readonly sun: readonly [number, number, number] | null;
  /** The irradiance a full byte stands for. */
  readonly max: number;
  readonly createdAt: string;
  /** The world revision it was made from. */
  readonly revision: number;
  readonly millis: number;
  readonly files: ReadonlyArray<{ readonly name: string; readonly nodes: number; readonly bytes: number }>;
  /** The near field's light (near-light.ts), a file a square of the world (absent: the bake holds the far field's alone). */
  readonly near?: ReadonlyArray<{ readonly name: string; readonly nodes: number; readonly bytes: number }>;
  /** The lamps whose bounce the near light holds ({@link nearLightLamps}): one that is off, or shines otherwise, is lit live. */
  readonly nearLamps?: readonly number[];
}

/** The names of every file a bake is of. */
export function farLightFiles(b: Pick<FarLightBake, 'files' | 'near'>): string[] {
  return [...b.files, ...(b.near ?? [])].map((f) => f.name);
}

/** A world's light bakes. */
export interface FarLightManifest {
  readonly version: number;
  readonly worldId: string;
  readonly bakes: readonly FarLightBake[];
}

/** Where a page reads a world's light from: the backend's route, or a build's files. */
export interface FarLightSource {
  /** The bakes there are now (null: none). */
  manifest(): Promise<FarLightManifest | null>;
  /** A tile file's bytes (null: gone, a newer bake took its place). */
  file(name: string): Promise<Uint8Array | null>;
}

/** The tile a node's light lies in. */
export function farLightTile(n: MipNode): { level: number; tx: number; tz: number } {
  return { level: n.level, tx: Math.floor(n.nx / FAR_LIGHT_TILE_NODES), tz: Math.floor(n.nz / FAR_LIGHT_TILE_NODES) };
}

/** A tile's file name in a bake. */
export function farLightFileName(bakeId: string, t: { readonly level: number; readonly tx: number; readonly tz: number }): string {
  return `${bakeId}.l${t.level}.${t.tx}.${t.tz}.light`;
}

/** Why a value is not a light manifest of this version (null: it is). */
export function farLightManifestProblem(v: unknown): string | null {
  const m = v as Partial<FarLightManifest> | null;
  if (typeof m !== 'object' || m === null) return 'not an object';
  if (m.version !== FAR_LIGHT_VERSION) return `version ${String(m.version)}, expected ${FAR_LIGHT_VERSION}`;
  if (typeof m.worldId !== 'string' || !Array.isArray(m.bakes)) return 'no worldId or bakes';
  for (const b of m.bakes as unknown[]) {
    const x = b as Partial<FarLightBake> | null;
    if (typeof x !== 'object' || x === null || typeof x.id !== 'string' || !/^[0-9a-f]{8}$/.test(x.id)) return 'a bake without an id';
    if (typeof x.sceneId !== 'string' || typeof x.presetId !== 'string' || typeof x.max !== 'number' || !(x.max > 0)) return `bake ${x.id}: no look or range`;
    if (x.sun !== null && !(Array.isArray(x.sun) && x.sun.length === 3 && x.sun.every((c) => Number.isFinite(c)))) return `bake ${x.id}: no sun`;
    if (!Array.isArray(x.files) || !x.files.every((f: unknown) => FAR_LIGHT_FILE_RE.exec((f as { name?: string } | null)?.name ?? '')?.[1] === x.id)) return `bake ${x.id}: a file not its own`;
    if (x.near !== undefined && !(Array.isArray(x.near) && x.near.every((f: unknown) => NEAR_LIGHT_FILE_RE.exec((f as { name?: string } | null)?.name ?? '')?.[1] === x.id))) return `bake ${x.id}: a near file not its own`;
    if (x.nearLamps !== undefined && !(Array.isArray(x.nearLamps) && x.nearLamps.length % NEAR_LAMP_WORDS === 0 && x.nearLamps.every((v) => Number.isFinite(v)))) return `bake ${x.id}: its near light's lamps`;
  }
  return null;
}

/** A light value (irradiance) as its byte. */
export function encodeFarLight(v: number, max: number): number {
  return v <= 0 ? 0 : Math.min(255, Math.round(255 * Math.sqrt(Math.sqrt(v / max))));
}

/** A light byte (0–255) back to irradiance. */
export function decodeFarLight(byte: number, max: number): number {
  const t = (byte / 255) ** 2;
  return t * t * max;
}

/** What a node's light was made for: FNV-1a over its brick table and samples. */
export function farLightKey(b: FarBricks): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < b.bricks.length; i++) h = Math.imul(h ^ (b.bricks[i]! & 0xffff), 0x01000193);
  for (let i = 0; i < b.samples.length; i++) h = Math.imul(h ^ b.samples[i]!, 0x01000193);
  return h >>> 0;
}

/**
 * Gives a brick's samples without light (`has` 0) the mean of their lit neighbours', ring by ring from the lit ones
 * (`light`: {@link FAR_LIGHT_BYTES} bytes a sample from `at`, `has` a byte a sample from `at / 4`). A brick with none
 * lit is left as it is: false.
 */
export function spreadFarLight(light: Uint8Array, has: Uint8Array, block: number): boolean {
  const S = DISTANCE_BRICK_SIDE;
  const N = DISTANCE_BRICK_SAMPLES;
  const base = block * N;
  let front: number[] = [];
  for (let s = 0; s < N; s++) if (has[base + s] !== 0) front.push(s);
  if (front.length === 0) return false;
  const sum = new Float32Array(N * 4);
  const count = new Uint8Array(N);
  while (front.length > 0) {
    const next: number[] = [];
    for (const s of front) {
      const x = s % S;
      const y = Math.floor(s / S) % S;
      const z = Math.floor(s / (S * S));
      for (let k = 0; k < 6; k++) {
        const up = (k & 1) === 1;
        const axis = k >> 1;
        const p = axis === 0 ? x : axis === 1 ? y : z;
        if (up ? p === S - 1 : p === 0) continue;
        const t = s + (up ? 1 : -1) * (axis === 0 ? 1 : axis === 1 ? S : S * S);
        if (has[base + t] !== 0) continue;
        if (count[t] === 0) next.push(t);
        count[t]!++;
        for (let c = 0; c < 4; c++) sum[t * 4 + c]! += light[(base + s) * 4 + c]!;
      }
    }
    for (const t of next) {
      for (let c = 0; c < 4; c++) light[(base + t) * 4 + c] = Math.round(sum[t * 4 + c]! / count[t]!);
      has[base + t] = 1;
    }
    front = next;
  }
  return true;
}

/** A node's light as a tile stores it. */
export interface FarLightNode {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly key: number;
  /** The node's brick table (as `FarBricks.bricks`): what a finer node reads its light by, holding no bricks of this one. */
  readonly bricks: ArrayLike<number>;
  /** {@link FAR_LIGHT_BYTES} bytes a sample, in the bricks' sample order. */
  readonly light: Uint8Array;
}

/** A tile's bytes (`deflate`: raw deflate). */
export function encodeFarLightTile(level: number, nodes: readonly FarLightNode[], deflate: (b: Uint8Array) => Uint8Array): Uint8Array {
  const packed = nodes.map((n) => {
    const samples = n.light.length / FAR_LIGHT_BYTES;
    const places = n.bricks.length;
    const planes = new Uint8Array(places + n.light.length);
    for (let i = 0; i < places; i++) planes[i] = n.bricks[i]! + 1;
    for (let i = 0; i < samples; i++) for (let c = 0; c < FAR_LIGHT_BYTES; c++) planes[places + c * samples + i] = n.light[i * FAR_LIGHT_BYTES + c]!;
    return deflate(planes);
  });
  let at = HEAD + ENTRY * nodes.length;
  const out = new Uint8Array(at + packed.reduce((s, p) => s + p.length, 0));
  const v = new DataView(out.buffer);
  v.setUint32(0, MAGIC, true);
  out[4] = FAR_LIGHT_VERSION;
  out[5] = level;
  v.setUint32(8, nodes.length, true);
  nodes.forEach((n, i) => {
    const o = HEAD + i * ENTRY;
    v.setInt32(o, n.nx, true);
    v.setInt32(o + 4, n.ny, true);
    v.setInt32(o + 8, n.nz, true);
    v.setUint32(o + 12, n.key, true);
    v.setUint32(o + 16, n.bricks.length + n.light.length, true);
    v.setUint32(o + 20, at, true);
    v.setUint32(o + 24, packed[i]!.length, true);
    out.set(packed[i]!, at);
    at += packed[i]!.length;
  });
  return out;
}

/** A node's entry in a tile. */
export interface FarLightEntry {
  readonly key: number;
  /** Its bytes once inflated ({@link farLightOf} reads them). */
  readonly bytes: number;
  /** Its deflated bytes (a view of the tile's). */
  readonly packed: Uint8Array;
}

/** A tile's nodes by `nx,ny,nz`; throws on other bytes. */
export function readFarLightTile(bytes: Uint8Array): { readonly level: number; readonly nodes: ReadonlyMap<string, FarLightEntry> } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < HEAD || v.getUint32(0, true) !== MAGIC) throw new RangeError('far light: not a light tile');
  if (bytes[4] !== FAR_LIGHT_VERSION) throw new RangeError(`far light: version ${bytes[4]!}, expected ${FAR_LIGHT_VERSION}`);
  const n = v.getUint32(8, true);
  if (HEAD + n * ENTRY > bytes.length) throw new RangeError('far light: cut short');
  const nodes = new Map<string, FarLightEntry>();
  for (let i = 0; i < n; i++) {
    const o = HEAD + i * ENTRY;
    const at = v.getUint32(o + 20, true);
    const len = v.getUint32(o + 24, true);
    if (at + len > bytes.length) throw new RangeError('far light: cut short');
    nodes.set(`${v.getInt32(o, true)},${v.getInt32(o + 4, true)},${v.getInt32(o + 8, true)}`, { key: v.getUint32(o + 12, true), bytes: v.getUint32(o + 16, true), packed: bytes.subarray(at, at + len) });
  }
  return { level: bytes[5]!, nodes };
}

/**
 * A node's light from its entry's inflated bytes: `bricks`, by place in the node (x + y · side + z · side²) one more
 * than the brick's number (0: none there), and `light`, four bytes a sample (stored a channel at a time).
 */
export function farLightOf(bytes: Uint8Array): { readonly bricks: Uint8Array; readonly light: Uint8Array } {
  const places = bytes.length % (DISTANCE_BRICK_SAMPLES * FAR_LIGHT_BYTES);
  const planes = bytes.subarray(places);
  const samples = planes.length / FAR_LIGHT_BYTES;
  const light = new Uint8Array(planes.length);
  for (let i = 0; i < samples; i++) for (let c = 0; c < FAR_LIGHT_BYTES; c++) light[i * FAR_LIGHT_BYTES + c] = planes[c * samples + i]!;
  return { bricks: bytes.slice(0, places), light };
}

/**
 * How a finer node's bricks read an ancestor's light, a byte a brick (0: none): 1 the brick's own light; else 2 + the
 * eighth of the light's brick it covers for a node one level finer (x + 2y + 4z), or 10 + the sixty-fourth
 * (x + 4y + 16z) for one two levels finer. {@link farLightPlace} undoes it.
 */
export function farLightCode(levelsFiner: 0 | 1 | 2, bx: number, by: number, bz: number): number {
  if (levelsFiner === 0) return 1;
  const s = 1 << levelsFiner;
  const m = s - 1;
  return (levelsFiner === 1 ? 2 : 10) + (bx & m) + s * ((by & m) + s * (bz & m));
}

/** A code's corner in the light's brick (in shares of the brick) and the share of it a brick covers (null: no light). */
export function farLightPlace(code: number): { at: [number, number, number]; share: number } | null {
  if (code === 0) return null;
  if (code === 1) return { at: [0, 0, 0], share: 1 };
  const s = code < 10 ? 2 : 4;
  const c = code - (code < 10 ? 2 : 10);
  return { at: [(c % s) / s, (Math.floor(c / s) % s) / s, Math.floor(c / (s * s)) / s], share: 1 / s };
}
