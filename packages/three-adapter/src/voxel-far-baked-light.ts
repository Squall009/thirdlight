/**
 * The far field's baked light on the page (`@thirdlight/voxel` far-light.ts): which bake fits the look shown now, its
 * tiles read as far nodes come and go, their samples put in the brick atlas's light store, and each drawn node's light
 * page telling its bricks where theirs lies. The shade (voxel-far-visibility.ts) takes it in place of the flat ambient
 * light and of the sun's marched shade, so it costs a pixel two reads and saves it the march.
 *
 * - **Which bake.** A scene has one a look: its own, and one an environment preset (a locked time of day). The bake of
 *   the look shown whole is taken while the sun stands where the bake had it ({@link SUN_MATCH_COS}); on the way from
 *   one look to another, or with a look no bake was made for, the far field is lit as without one. It fades out before
 *   the bakes change and in once the drawn nodes have theirs ({@link LIGHT_FADE_MS}).
 * - **Which node's.** A drawn node takes its own light, else its parent's or grandparent's (`farLightCode`): fine nodes
 *   (levels 0–1) have none of their own, and a node just split or merged is lit before its own is read. So the light of
 *   a drawn node and of the two above it is held.
 * - **Damage.** A drawn node whose bricks are not those the bake was made from (`farLightKey`) takes none.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, FAR_FINE_TOP_LEVEL, FAR_LIGHT_BYTES, farLightCode, farLightFileName, farLightKey, farLightOf, farLightTile, mipNodeKey, readFarLightTile, type FarBricks, type FarGlowPalette, type FarLightBake, type FarLightEntry, type FarLightManifest, type FarLightSource, type FarPalette, type MipNode } from '@thirdlight/voxel';

import { DEFAULT_VOXEL_BAKED_LIGHT, type VoxelBakedLightMode } from '@thirdlight/project-model';
import type { EnvironmentBlendView } from '@thirdlight/runtime';
import type { N } from './effects-tsl';
import type { FarBrickAtlas } from './voxel-far-bricks';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { NearBakedLight } from './voxel-near-baked-light';

const TSL: N = TSLTyped;
const { uniform } = TSL;

/** How near the sun shown stands to the bake's for the bake to be drawn (the cosine of 3 degrees). */
export const SUN_MATCH_COS = Math.cos((3 * Math.PI) / 180);
/** How long the baked light takes to come or go (ms). */
export const LIGHT_FADE_MS = 400;
/** The longest a bake waits for the drawn nodes' light before it is shown (ms). */
const SHOW_AFTER_MS = 3000;
/** Light nodes inflated at once. */
const INFLATE_AT_ONCE = 8;
/** Time a frame spends putting light on the GPU (ms); one node at least. */
const UPLOAD_MS = 1;
/** Tile bytes kept as read. */
const TILES_KEPT_BYTES = 32 * 1024 * 1024;
/** Levels over its own light's that a node may take its light from. */
const LEVELS_UP = 2;

/** The look shown now: the scene whose look it is (null: a page with no scene looks), its preset shown whole ('' none; null: on the way from one to another). */
export interface ShownLook {
  readonly sceneId: string | null;
  readonly presetId: string | null;
}

const shownLooks = new WeakMap<object, ShownLook>();

/** Keeps the look `scene` is drawn with. */
export function setShownLook(scene: object, look: ShownLook): void {
  shownLooks.set(scene, look);
}

/** The look `scene` is drawn with (null: not told). */
export function shownLookOf(scene: object): ShownLook | null {
  return shownLooks.get(scene) ?? null;
}

/** The parts of a look the baked light is made of: a script's change of any other (the air, the picture) leaves its bake fitting. */
const LIGHT_PARTS: ReadonlySet<string> = new Set(['sky', 'lights']);

/** The preset a view shows whole ('': the look as it is), one a script changed only the air or the picture of included; null: none. */
export function shownPresetOf(view: Pick<EnvironmentBlendView, 'weights' | 'overrides'>): string | null {
  const key = view.weights.find(([, w]) => w > 0.999)?.[0];
  if (key === undefined) return null;
  const o = view.overrides[key];
  if (o === undefined) return key;
  return Object.keys(o.patch).some((k) => LIGHT_PARTS.has(k)) ? null : (o.preset ?? '');
}

/** The bake made for the look shown, with the sun shown (null: none). */
export function bakeFor(m: FarLightManifest | null, look: ShownLook | null, sun: readonly number[] | null): FarLightBake | null {
  if (m === null || look?.presetId === null) return null;
  const preset = look?.presetId ?? '';
  const b = m.bakes.find((x) => x.presetId === preset && (look === null || look.sceneId === null || x.sceneId === look.sceneId));
  if (b === undefined || (b.sun === null) !== (sun === null)) return null;
  if (b.sun !== null && b.sun[0] * sun![0]! + b.sun[1] * sun![1]! + b.sun[2] * sun![2]! < SUN_MATCH_COS) return null;
  return b;
}

/** What the shade reads of it. */
export class FarLightUniforms {
  /** How much of the light is the bake's (0: none, the shade reads nothing of it). */
  readonly strength: N = uniform(0);
  /** The irradiance a full byte stands for. */
  readonly max: N = uniform(1);
  /** The sun's radiance where it casts no shadow (black: it does, and its shadow node takes the baked share). */
  readonly openSun: N = uniform(new THREE.Vector3());
  /** The unit direction to the sun. */
  readonly sunDir: N = uniform(new THREE.Vector3(0, 1, 0));
}

export interface FarBakedLightHost {
  atlas(): FarBrickAtlas | null;
  renderer(): VoxelGridRenderer;
  /** A drawn node's page (undefined: it has none). */
  page(key: string): THREE.Vector3 | undefined;
  /** Every material's far colour and glow as of now (null: they could not be drawn): what a bake sends light back by. */
  colours(): Promise<{ readonly palette: FarPalette; readonly glow: FarGlowPalette } | null>;
}

/** A light node held: nodes wanting it, and its bricks once read. */
interface LightNode {
  readonly n: MipNode;
  readonly users: Set<string>;
  state: 'waiting' | 'reading' | 'ready' | 'none';
  key: number;
  /** By place in the node: one more than its brick's place in {@link at} (0 none). */
  bricks: Uint8Array | null;
  at: Array<THREE.Vector3 | null>;
}

interface Drawn {
  readonly n: MipNode;
  readonly bricks: FarBricks;
  readonly wants: readonly string[];
  /** Its bricks' key (a node with light of its own; made when first asked). */
  key: number | null;
}

/** Raw deflate undone off the page's thread. */
async function inflated(b: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

export class FarBakedLight {
  private source: FarLightSource | null = null;
  /** The near field's light of the same bake, for the light volume. */
  readonly near: NearBakedLight;
  private manifest: FarLightManifest | null = null;
  /** The bake whose light is held, and the one to be shown. */
  private bake: FarLightBake | null = null;
  private wanted: FarLightBake | null = null;
  private readonly drawn = new Map<string, Drawn>();
  private readonly lights = new Map<string, LightNode>();
  /** Light nodes to read, and those read and not on the GPU yet. */
  private queue: string[] = [];
  private readonly landed: Array<{ key: string; bakeId: string; got: { readonly bricks: Uint8Array; readonly light: Uint8Array } }> = [];
  private readonly dirty = new Set<string>();
  private reading = 0;
  private readonly tiles = new Map<string, { bytes: number; nodes: Promise<ReadonlyMap<string, FarLightEntry> | null> }>();
  private tileBytes = 0;
  private lastMs = 0;
  private waitedMs = 0;
  /** Counts for the diagnostics. */
  readonly stats = { nodes: 0, bricks: 0, stale: 0, tilesRead: 0, failed: 0 };

  constructor(
    private readonly host: FarBakedLightHost,
    readonly uniforms: FarLightUniforms,
    private readonly inflate: (b: Uint8Array) => Promise<Uint8Array> = inflated,
  ) {
    this.near = new NearBakedLight(inflate);
  }

  /** The far colours a bake of it is told (`FarBakedLightHost.colours`). */
  colours(): ReturnType<FarBakedLightHost['colours']> {
    return this.host.colours();
  }

  /** Where the world's light is read (null: nowhere). */
  setSource(source: FarLightSource | null): void {
    this.source = source;
    this.manifest = null;
    if (source !== null) void this.again();
  }

  /** The world's bakes read again (one was made or taken away). */
  async again(): Promise<void> {
    const from = this.source;
    const m = (await from?.manifest().catch(() => null)) ?? null;
    if (from === this.source) this.manifest = m;
  }

  /** The bake drawn now (null: none), and how much of it. */
  get state(): { readonly bake: string | null; readonly strength: number; readonly waiting: number; readonly nodes: number; readonly bricks: number; readonly stale: number; readonly tilesRead: number; readonly failed: number; readonly bakes: number } {
    return { bake: this.bake?.id ?? null, strength: this.uniforms.strength.value as number, waiting: this.waiting, bakes: this.manifest?.bakes.length ?? 0, ...this.stats };
  }

  private get waiting(): number {
    return this.queue.length + this.reading + this.landed.length;
  }

  /** A brick node drawn. */
  add(key: string, n: MipNode, bricks: FarBricks): void {
    this.remove(key);
    const wants: string[] = [];
    for (let up = Math.max(0, FAR_FINE_TOP_LEVEL + 1 - n.level); up <= LEVELS_UP; up++) wants.push(mipNodeKey({ level: n.level + up, nx: n.nx >> up, ny: n.ny >> up, nz: n.nz >> up }));
    this.drawn.set(key, { n, bricks, wants, key: null });
    if (this.bake !== null) this.want(key);
  }

  /** A brick node taken away (none of that key: nothing). */
  remove(key: string): void {
    const d = this.drawn.get(key);
    if (d === undefined) return;
    this.drawn.delete(key);
    this.dirty.delete(key);
    for (const k of d.wants) {
      const l = this.lights.get(k);
      if (l === undefined || !l.users.delete(key) || l.users.size > 0) continue;
      this.release(l);
      this.lights.delete(k);
    }
  }

  private want(key: string): void {
    const d = this.drawn.get(key)!;
    for (const [i, k] of d.wants.entries()) {
      let l = this.lights.get(k);
      if (l === undefined) {
        const up = d.wants.length === LEVELS_UP + 1 ? i : i + (LEVELS_UP + 1 - d.wants.length);
        l = { n: { level: d.n.level + up, nx: d.n.nx >> up, ny: d.n.ny >> up, nz: d.n.nz >> up }, users: new Set(), state: 'waiting', key: 0, bricks: null, at: [] };
        this.lights.set(k, l);
        this.queue.push(k);
      }
      l.users.add(key);
    }
    this.dirty.add(key);
  }

  private release(l: LightNode): void {
    const atlas = this.host.atlas();
    if (l.bricks !== null) this.stats.nodes--;
    for (const r of l.at) if (r !== null) {
      atlas?.removeLight(r);
      this.stats.bricks--;
    }
    l.at = [];
    l.bricks = null;
  }

  private letGo(): void {
    for (const l of this.lights.values()) this.release(l);
    this.lights.clear();
    this.queue = [];
    this.landed.length = 0;
    this.dirty.clear();
  }

  /** Once a frame (`mode`: how much of it the quality level draws): the bake of the look shown followed, its light read and put on the GPU. True: another frame is wanted (a view drawing on demand). */
  frame(look: ShownLook | null, sun: { readonly dir: readonly number[]; readonly colour: readonly number[]; readonly casts: boolean } | null, nowMs = performance.now(), mode: VoxelBakedLightMode = DEFAULT_VOXEL_BAKED_LIGHT): boolean {
    const dt = Math.min(100, Math.max(0, nowMs - this.lastMs));
    this.lastMs = nowMs;
    if (this.source === null && this.bake === null) return false;
    const u = this.uniforms;
    this.wanted = mode === 'off' ? null : bakeFor(this.manifest, look, sun?.dir ?? null);
    this.near.take(this.source, mode === 'near' ? this.wanted : null);
    let strength = u.strength.value as number;
    const step = dt / LIGHT_FADE_MS;
    if (this.wanted?.id !== this.bake?.id) {
      strength = Math.max(0, strength - step);
      if (strength === 0) this.take(this.wanted);
    } else if (this.bake !== null) {
      this.work();
      this.waitedMs += dt;
      if (strength > 0 || this.waiting === 0 || this.waitedMs > SHOW_AFTER_MS) strength = Math.min(1, strength + step);
    }
    u.strength.value = strength;
    (u.sunDir.value as THREE.Vector3).set(sun?.dir[0] ?? 0, sun?.dir[1] ?? 1, sun?.dir[2] ?? 0);
    if (sun === null || sun.casts) (u.openSun.value as THREE.Vector3).set(0, 0, 0);
    else (u.openSun.value as THREE.Vector3).set(sun.colour[0]!, sun.colour[1]!, sun.colour[2]!);
    return this.wanted?.id !== this.bake?.id || (this.bake !== null && (strength < 1 || this.waiting > 0));
  }

  /** Another bake (null: none): what the one before held goes, every drawn node's light is asked for. */
  private take(bake: FarLightBake | null): void {
    this.letGo();
    this.tiles.clear();
    this.tileBytes = 0;
    this.bake = bake;
    this.waitedMs = 0;
    this.stats.stale = 0;
    if (bake === null) return;
    this.uniforms.max.value = bake.max;
    for (const key of this.drawn.keys()) this.want(key);
  }

  private work(): void {
    while (this.queue.length > 0 && this.reading < INFLATE_AT_ONCE) {
      const l = this.lights.get(this.queue.shift()!);
      if (l?.state === 'waiting') void this.read(l);
    }
    const t0 = performance.now();
    while (this.landed.length > 0) {
      this.land(this.landed.shift()!);
      if (performance.now() - t0 > UPLOAD_MS) break;
    }
    for (const key of this.dirty) this.write(key);
    this.dirty.clear();
  }

  private async read(l: LightNode): Promise<void> {
    const bake = this.bake!;
    const key = mipNodeKey(l.n);
    l.state = 'reading';
    this.reading++;
    try {
      const t = farLightTile(l.n);
      const name = farLightFileName(bake.id, t);
      const e = bake.files.some((f) => f.name === name) ? (await this.tile(name))?.get(`${l.n.nx},${l.n.ny},${l.n.nz}`) : undefined;
      const got = e === undefined ? null : farLightOf(await this.inflate(e.packed));
      if (this.lights.get(key) !== l) return;
      if (got === null) {
        l.state = 'none';
        for (const u of l.users) this.dirty.add(u);
      } else {
        l.key = e!.key;
        this.landed.push({ key, bakeId: bake.id, got });
      }
    } catch (e) {
      l.state = 'none';
      if (this.stats.failed++ === 0) console.warn('far light: a tile could not be read', e);
    } finally {
      this.reading--;
    }
  }

  private tile(name: string): Promise<ReadonlyMap<string, FarLightEntry> | null> {
    const had = this.tiles.get(name);
    if (had !== undefined) {
      // Again the newest: the oldest go first.
      this.tiles.delete(name);
      this.tiles.set(name, had);
      return had.nodes;
    }
    this.stats.tilesRead++;
    const entry = { bytes: 0, nodes: Promise.resolve<ReadonlyMap<string, FarLightEntry> | null>(null) };
    entry.nodes = this.source!.file(name).then((b) => {
      if (b === null) return null;
      if (this.tiles.get(name) === entry) {
        entry.bytes = b.length;
        this.tileBytes += b.length;
        for (const [k, t] of this.tiles) {
          if (this.tileBytes <= TILES_KEPT_BYTES || t === entry) break;
          this.tiles.delete(k);
          this.tileBytes -= t.bytes;
        }
      }
      return readFarLightTile(b).nodes;
    });
    // One that could not be read is asked for again by the next node that wants it.
    entry.nodes.catch(() => {
      if (this.tiles.get(name) === entry) this.tiles.delete(name);
    });
    this.tiles.set(name, entry);
    return entry.nodes;
  }

  /** A light node's bricks on the GPU; every drawn node using it has its page written again. */
  private land(a: (typeof this.landed)[number]): void {
    const l = this.lights.get(a.key);
    const atlas = this.host.atlas();
    if (l === undefined || atlas === null || a.bakeId !== this.bake?.id || l.state !== 'reading') return;
    const size = DISTANCE_BRICK_SAMPLES * FAR_LIGHT_BYTES;
    l.state = 'ready';
    l.bricks = a.got.bricks;
    this.stats.nodes++;
    for (let o = 0; o < a.got.light.length; o += size) {
      const brick = a.got.light.subarray(o, o + size);
      const lit = brick.some((v) => v !== 0);
      l.at.push(lit ? atlas.addLight(this.host.renderer(), brick) : null);
      if (lit) this.stats.bricks++;
    }
    for (const u of l.users) this.dirty.add(u);
  }

  /** A drawn node's light page: each of its bricks' light, its own first. */
  private write(key: string): void {
    const d = this.drawn.get(key);
    const page = this.host.page(key);
    const atlas = this.host.atlas();
    if (d === undefined || page === undefined || atlas === null) return;
    const side = d.bricks.side;
    const table = new Uint8Array(side ** 3 * 4);
    const from: Array<{ l: LightNode; up: number }> = [];
    for (const k of d.wants) {
      const l = this.lights.get(k);
      const up = l === undefined ? 0 : l.n.level - d.n.level;
      const read = l?.state === 'ready' || l?.state === 'none';
      if (l === undefined || !read) continue;
      if (up === 0 && (l.state === 'none' || l.key !== (d.key ??= farLightKey(d.bricks)))) {
        // Its bricks are not those that were baked: drawn as without a bake.
        this.stats.stale++;
        from.length = 0;
        break;
      }
      if (l.state === 'ready') from.push({ l, up });
    }
    if (from.length > 0) for (let i = 0; i < side ** 3; i++) {
      if (d.bricks.bricks[i]! < 0) continue;
      const at = [i % side, Math.floor(i / side) % side, Math.floor(i / (side * side))];
      for (const { l, up } of from) {
        // The brick's place among the light node's own bricks, `up` levels coarser.
        const w = [d.n.nx, d.n.ny, d.n.nz].map((n, a) => (n - ((n >> up) << up)) * side + at[a]!);
        const place = (w[0]! >> up) + side * ((w[1]! >> up) + side * (w[2]! >> up));
        const r = l.at[l.bricks![place]! - 1];
        if (r === undefined || r === null) continue;
        const o = i * 4;
        table.set([r.x / DISTANCE_BRICK_SIDE, r.y / DISTANCE_BRICK_SIDE, r.z / DISTANCE_BRICK_SIDE, farLightCode(up as 0 | 1 | 2, w[0]!, w[1]!, w[2]!)], o);
        break;
      }
    }
    atlas.writeLightPage(this.host.renderer(), page, table);
  }

  /** The view let go of its nodes and atlas (the source stays: a view made again reads it again). */
  clear(): void {
    this.letGo();
    this.drawn.clear();
    this.tiles.clear();
    this.tileBytes = 0;
    this.bake = null;
    this.near.clear();
    this.uniforms.strength.value = 0;
    this.stats.nodes = this.stats.bricks = 0;
  }
}
