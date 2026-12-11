/**
 * Networked copies a server asks for — `ctx.net.objects.spawn` / `despawn`.
 *
 * A spawn batch names a prefab (its root has a `netObject`), network ids, a
 * start position and facing each, and optionally each copy's property values.
 * The copies wait in a queue; at each step boundary the queue releases copies
 * while their cost fits the arbiter's `netSpawn` slice (at least one a step):
 * a copy costs `SPAWN_COST_MS` for each object in it, counted, not timed, so a
 * replay releases the same copies in the same steps. A copy comes in through
 * the spawn path `ctx.spawn` uses (ids handed out, the prefab expanded, the
 * copy added with its colliders, scripts and blocks), its root's network id
 * set to the one asked for.
 *
 * Despawned copies of a prefab with no script go to a pool of their space and
 * prefab: switched off (not drawn, no collider, nothing ticks) and out of the
 * table. A later spawn of that prefab in that space takes one from the pool:
 * placed, switched on, given its new id, its animators started again. A copy
 * with a script is destroyed instead (its script keeps state the engine cannot
 * start over). Despawning a whole space (a map change) destroys its copies,
 * its pools and its queue: the game's object count returns to what it was.
 *
 * Copies belong to no scene (a scene change keeps them; their server says when
 * they go) and to no save.
 *
 * No I/O, no three.js.
 */
import { NET_ID_MAX, type EntityV3, type PrefabDefinition } from '@thirdlight/project-model';
import { frameSliceMs } from '@thirdlight/shared';

import { yawRotation } from './net-motion';
import { MAX_LIVE_SPAWNED, parseSpawnOptions, SPAWN_COST_MS, type SpawnPlacement } from './spawn';

/**
 * Copies for `ctx.net.objects.spawn`, as arrays (typed or not): `n` copies of one prefab.
 *
 * - `prefab` — the prefab's id (its root has a `netObject`; the copies take its space and these ids);
 * - `ids` — n network ids;
 * - `positions` — 3n numbers, each copy's root position x, y, z (world metres);
 * - `yaws` — optional, n yaws (radians about +Y, 0 facing +Z), or `rotations` — optional, 4n quaternion numbers;
 *   neither: the prefab root's rotation;
 * - `properties` — optional, n objects (or null): each copy's root script's property values over the prefab's.
 */
export interface NetSpawnBatch {
  readonly prefab: string;
  readonly ids: ArrayLike<number>;
  readonly positions: ArrayLike<number>;
  readonly yaws?: ArrayLike<number>;
  readonly rotations?: ArrayLike<number>;
  readonly properties?: readonly (Readonly<Record<string, unknown>> | null | undefined)[];
}

/** What the queue and the pools read and do in the running game. */
export interface NetSpawnHost {
  readonly prefabs: ReadonlyMap<string, PrefabDefinition>;
  /** Spawned objects alive now (pooled ones count). */
  liveSpawned(): number;
  /** The object with a network id in a space now, or null. */
  find(space: string, netId: number): string | null;
  /** Hand out ids and expand a copy (the spawn path's). */
  expand(def: PrefabDefinition, placement: SpawnPlacement): EntityV3[];
  /** Add a copy at the boundary (the spawn path's); false: it was refused (said in diagnostics) or the run failed. */
  add(entities: readonly EntityV3[]): boolean;
  /** Destroy a spawned copy (and everything below it). */
  destroy(rootId: string): void;
  /** A copy's objects (root first; empty: not alive). */
  copyOf(rootId: string): readonly EntityV3[];
  /** Whether a spawned object is alive. */
  alive(id: string): boolean;
  /** Switch copies off or on (with their children). */
  switchActive(rootIds: readonly string[], active: boolean): void;
  /** Place a pooled copy's root (its step state, without a slide from where it was parked). */
  place(rootId: string, position: readonly number[], rotation: readonly number[]): void;
  /** A copy taken from its pool: its row in the table under its new id, its animators from their start. */
  revive(root: EntityV3, objects: readonly EntityV3[], space: string, netId: number): void;
  /** A copy leaves the table now (it is despawned at the next boundary). */
  release(rootId: string): void;
  /** Why values cannot be a copy's own for a behavior (null: they can). */
  valuesProblem(behaviorId: string, values: Readonly<Record<string, unknown>>): string | null;
  log(message: string): void;
}

interface Queued {
  readonly space: string;
  readonly netId: number;
  readonly def: PrefabDefinition;
  readonly placement: SpawnPlacement;
}

interface Copy {
  readonly space: string;
  readonly prefabId: string;
  /** Pooled when despawned (no script in it). */
  readonly poolable: boolean;
}

const poolKey = (space: string, prefabId: string): string => `${space}\u0000${prefabId}`;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export class NetSpawns {
  private queue: Queued[] = [];
  /** space → network ids waiting in the queue. */
  private readonly queued = new Map<string, Set<number>>();
  /** Live copies a server asked for (in the table or pooled), by root id. */
  private readonly copies = new Map<string, Copy>();
  /** (space, prefab) → pooled roots. */
  private readonly pools = new Map<string, string[]>();
  private pooledCount = 0;
  /** Despawned since the last boundary: parked or destroyed there. */
  private leaving: string[] = [];
  /** Spaces despawned whole since the last boundary: their copies and pools are destroyed there. */
  private readonly dropping = new Set<string>();

  constructor(private readonly host: NetSpawnHost) {}

  /** Copies waiting in the queue, and copies in the pools. */
  counts(): { readonly queued: number; readonly pooled: number } {
    return { queued: this.queue.length, pooled: this.pooledCount };
  }

  /** `ctx.net.objects.spawn`: queue the batch's copies; returns how many were queued. */
  spawn(space: string, b: NetSpawnBatch, batchMax: number): number {
    const log = (m: string): number => (this.host.log(`ctx.net.objects.spawn: ${m}`), 0);
    if (typeof space !== 'string' || b === null || typeof b !== 'object') return log('takes a space and a batch { prefab, ids, positions, yaws? | rotations?, properties? }');
    const def = typeof b.prefab === 'string' ? this.host.prefabs.get(b.prefab) : undefined;
    if (def === undefined) return log(`no prefab "${String(b.prefab).slice(0, 64)}" in this game`);
    if ((def.entities[0]!.components as { netObject?: unknown }).netObject === undefined) return log(`prefab "${def.prefabId}" has no netObject on its root (a networked copy takes its space and id there)`);
    const n = b.ids?.length;
    if (!Number.isInteger(n) || n > batchMax) return log(`a batch carries at most ${batchMax} copies, its ids an array of numbers`);
    const short = (a: ArrayLike<unknown> | undefined, per: number): boolean => a === undefined || a === null || a.length < n * per;
    if (short(b.positions, 3) || (b.yaws !== undefined && short(b.yaws, 1)) || (b.rotations !== undefined && short(b.rotations, 4)) || (b.properties !== undefined && (!Array.isArray(b.properties) || b.properties.length < n))) {
      return log('a batch of n is { prefab, ids (n), positions (3n), yaws? (n) or rotations? (4n), properties? (n) }');
    }
    let said = false;
    const skip = (m: string): void => {
      if (!said) this.host.log(`ctx.net.objects.spawn("${space.slice(0, 40)}", "${def.prefabId}"): ${m} (skipped)`);
      said = true;
    };
    let ids = this.queued.get(space);
    let taken = 0;
    for (let i = 0; i < n; i++) {
      const netId = b.ids[i]!;
      if (!Number.isInteger(netId) || netId < 0 || netId > NET_ID_MAX) {
        skip(`network id ${String(netId)} is not an unsigned 32-bit integer`);
        continue;
      }
      if (ids?.has(netId) === true || this.host.find(space, netId) !== null) {
        skip(`network id ${netId} is already an object of the space`);
        continue;
      }
      const props = b.properties?.[i] ?? undefined;
      const parsed = parseSpawnOptions(def, { position: [b.positions[3 * i], b.positions[3 * i + 1], b.positions[3 * i + 2]], ...(props !== undefined ? { properties: props } : {}) });
      if (!parsed.ok) {
        skip(parsed.message);
        continue;
      }
      const placement = parsed.placement;
      if (placement.properties !== undefined) {
        const problem = this.host.valuesProblem(def.entities[0]!.components.behavior!.behaviorId, placement.properties);
        if (problem !== null) {
          skip(`properties: ${problem}`);
          continue;
        }
      }
      // A networked copy turns about any axis its server says (the side view's rotate-about-Z rule is a scene's).
      if (b.yaws !== undefined) {
        if (!finite(b.yaws[i])) {
          skip('a yaw is a number');
          continue;
        }
        yawRotation(b.yaws[i]!, placement.rotation);
      } else if (b.rotations !== undefined) {
        const q = [0, 1, 2, 3].map((k) => b.rotations![4 * i + k]);
        const len = q.every(finite) ? Math.hypot(...(q as number[])) : 0;
        if (!(len > 1e-6)) {
          skip('a rotation is a non-zero quaternion');
          continue;
        }
        for (let k = 0; k < 4; k++) placement.rotation[k] = (q[k] as number) / len;
      }
      if (ids === undefined) this.queued.set(space, (ids = new Set()));
      ids.add(netId);
      this.queue.push({ space, netId, def, placement });
      taken += 1;
    }
    return taken;
  }

  /**
   * `ctx.net.objects.despawn`: the copies with these ids (none given: every copy of the space, its pools and its
   * queue) leave the table now and the game at the next boundary. Returns how many copies (queued ones included).
   */
  despawn(space: string, netIds?: ArrayLike<number>): number {
    if (typeof space !== 'string') return 0;
    if (netIds === undefined) return this.despawnSpace(space);
    let n = 0;
    let said = false;
    const queued = this.queued.get(space);
    for (let i = 0; i < (netIds?.length ?? 0); i++) {
      const netId = netIds[i]!;
      if (queued?.delete(netId) === true) {
        this.queue = this.queue.filter((q) => q.space !== space || q.netId !== netId);
        n += 1;
        continue;
      }
      const root = Number.isInteger(netId) ? this.host.find(space, netId) : null;
      if (root === null || !this.copies.has(root)) {
        if (!said) this.host.log(`ctx.net.objects.despawn("${space.slice(0, 40)}"): network id ${String(netId)} is no copy ctx.net.objects.spawn made in that space (skipped)`);
        said = true;
        continue;
      }
      this.host.release(root);
      this.leaving.push(root);
      n += 1;
    }
    return n;
  }

  private despawnSpace(space: string): number {
    const queued = this.queue.filter((q) => q.space === space).length;
    this.queue = this.queue.filter((q) => q.space !== space);
    this.queued.delete(space);
    this.dropping.add(space);
    let n = queued;
    for (const [root, c] of this.copies) {
      if (c.space !== space) continue;
      this.host.release(root);
      this.leaving.push(root);
      n += 1;
    }
    return n;
  }

  /**
   * The step boundary (after the scripts' spawns): despawned copies are parked
   * or destroyed, a space despawned whole lets its pools go, then the queue
   * releases what the slice pays for. False after a fail-stop.
   */
  boundary(): boolean {
    this.park();
    const budget = frameSliceMs('netSpawn');
    let spent = 0;
    const revived: string[] = [];
    let i = 0;
    for (; i < this.queue.length; i++) {
      const q = this.queue[i]!;
      const cost = SPAWN_COST_MS * q.def.entities.length;
      // A copy that fits to the rounding of the sum (twenty 0.1 ms copies are a 2 ms slice) is paid for.
      if (spent > 0 && spent + cost > budget + 1e-9) break;
      spent += cost;
      this.queued.get(q.space)?.delete(q.netId);
      const pool = this.pools.get(poolKey(q.space, q.def.prefabId));
      const reuse = pool?.pop();
      if (reuse !== undefined) {
        this.pooledCount -= 1;
        this.host.place(reuse, q.placement.position, q.placement.rotation);
        revived.push(reuse);
        const objects = this.host.copyOf(reuse);
        this.host.revive(objects[0]!, objects, q.space, q.netId);
        continue;
      }
      if (this.host.liveSpawned() + q.def.entities.length > MAX_LIVE_SPAWNED) {
        this.host.log(`ctx.net.objects.spawn: "${q.def.prefabId}" id ${q.netId} not added: at most ${MAX_LIVE_SPAWNED} spawned objects alive (despawn some)`);
        continue;
      }
      const entities = this.host.expand(q.def, q.placement);
      const root = entities[0]!;
      // The copy's root carries the id its server gave it.
      (root.components as unknown as Record<string, unknown>)['netObject'] = { space: q.space, netId: q.netId };
      if (!this.host.add(entities)) {
        this.queue = this.queue.slice(i + 1);
        return false;
      }
      if (this.host.alive(root.id)) this.copies.set(root.id, { space: q.space, prefabId: q.def.prefabId, poolable: entities.every((e) => (e.components as { behavior?: unknown }).behavior === undefined) });
    }
    this.queue = i === this.queue.length ? [] : this.queue.slice(i);
    if (revived.length > 0) this.host.switchActive(revived, true);
    return true;
  }

  /** Despawned copies go to their pool (switched off) or are destroyed; a space despawned whole lets its pools go. */
  private park(): void {
    if (this.leaving.length === 0 && this.dropping.size === 0) return;
    const leaving = this.leaving;
    this.leaving = [];
    const parked: string[] = [];
    for (const root of leaving) {
      const c = this.copies.get(root);
      if (c === undefined) continue;
      if (!c.poolable || this.dropping.has(c.space)) {
        this.copies.delete(root);
        this.host.destroy(root);
        continue;
      }
      const key = poolKey(c.space, c.prefabId);
      let pool = this.pools.get(key);
      if (pool === undefined) this.pools.set(key, (pool = []));
      pool.push(root);
      this.pooledCount += 1;
      parked.push(root);
    }
    if (parked.length > 0) this.host.switchActive(parked, false);
    for (const space of this.dropping) this.dropPools(space);
    this.dropping.clear();
  }

  private dropPools(space: string): void {
    for (const [key, roots] of [...this.pools]) {
      if (!key.startsWith(`${space}\u0000`)) continue;
      this.pools.delete(key);
      this.pooledCount -= roots.length;
      for (const root of roots) {
        this.copies.delete(root);
        this.host.destroy(root);
      }
    }
  }

  /** Spawned objects left the game (destroyed, or a new run): they are no copies any more. */
  removed(ids: ReadonlySet<string>): void {
    if (this.copies.size === 0) return;
    for (const id of ids) {
      if (!this.copies.delete(id)) continue;
      for (const [key, roots] of this.pools) {
        const at = roots.indexOf(id);
        if (at < 0) continue;
        roots.splice(at, 1);
        this.pooledCount -= 1;
        if (roots.length === 0) this.pools.delete(key);
      }
    }
  }

  /** A new run: nothing queued, nothing leaving (the copies went with the spawned objects). */
  reset(): void {
    this.queue = [];
    this.queued.clear();
    this.leaving = [];
    this.dropping.clear();
  }
}
