/**
 * The colliders of the running game: what each loaded object adds to the
 * physics world (shapes resolved, placed where the object is in the world)
 * and which of them follow a moving object.
 *
 * A collider is static where its object stays. It becomes a kinematic body,
 * posed every step from its object's world transform, once the object or one
 * of its parents is moved by something other than physics — a script that
 * owns its transform, a timeline's transform track, its server (a networked
 * transform: rays and pointer picks find it where it is drawn, physics never
 * moves it), the machine of an online game that decides it, a mover (a mover's own
 * collider is the mover's; a collider on its child follows it here). This is
 * Unity's rule that a collider moves with its transform and a moving one
 * belongs on a kinematic body; Godot's AnimatableBody does the same. A mesh
 * collider has no inside and stays static (the port refuses moving meshes):
 * one log line says so.
 *
 * A loose body (`physicsBody`) is moved by physics (`loose-bodies.ts`), and
 * never follows its parents. A script that owns it, a timeline that writes
 * it and another machine that decides it still move it: it is a kinematic body
 * for as long, and pushes the others instead of being pushed. The colliders under it are part of it
 * (`body-shapes.ts`): when one comes, goes or is switched, the body is made
 * anew with the motion it has.
 *
 * A collider on or under somebody who can be bumped into (`characterBody`)
 * goes with them and holds no player: `character-bodies.ts` works out who
 * gives way.
 */
import { colliderCameraOf, colliderSeenThrough, physicsBodyOf, impactSoundOf, type ColliderAcousticContext, type ModelColliderTable, type ImpactSound } from '@thirdlight/project-model';

import { carrierKindOf, carrierOf, isSolid, partProblem, withParts, type CarrierKind } from './body-shapes';
import { colliderSpecs3D, shapeAabb3, staticColliderOf3D, type ColliderContext } from './collider-specs';
import type { ColliderShape3D, KinematicPose3D, PhysicsPlane, PhysicsPort3D, PhysicsVec3, StaticColliderSpec3D } from './ports';
import type { TransformState } from './types-simulation';
import { WorldPlace, worldTransformOf, type WorldTransform } from './world-transform';

/** Parent chains deeper than this are not followed (a cycle cannot hang a step). */
const MAX_CHAIN = 64;
/** m: a loose body that reaches no farther from its middle is kicked on by a character's feet (a ball, a can). */
const KICKED_REACH = 0.4;
const NONE: ReadonlySet<string> = new Set();

/** What the collider system reads from the runtime. */
export interface ColliderSystemHost {
  readonly physics3d?: PhysicsPort3D;
  /** The step's transforms (the runtime replaces the map on a restore). */
  curr(): ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | null | undefined;
  inactive(): ReadonlySet<string>;
  /** Every entity a module (a script) owns the transform of. */
  ownedIds(): Iterable<string>;
  /** An entity's components (its document), for one that came back. */
  componentsOf(id: string): Readonly<Record<string, unknown>> | undefined;
  /** One warning line in the game's log. */
  warn(message: string): void;
  /** A plane a script set on an object (null: freed; undefined: its collider's own). */
  planeOf?(id: string): PhysicsPlane | null | undefined;
  /** The objects another machine of an online game decides (absent: none). */
  away?(): ReadonlySet<string>;
}

/** Where a moving collider is now (world), and the box around it (relative to that point). */
export interface MovingColliderPose {
  readonly entityId: string;
  readonly position: readonly [number, number, number];
  readonly rotation: readonly number[];
  readonly aabb: { min: [number, number, number]; max: [number, number, number] } | null;
  /** The same pose as the physics port takes it. */
  readonly port: KinematicPose3D;
}

/** Why a collider batch did not go in. */
export type ColliderAddResult = { ok: true } | { ok: false; refused: string } | { ok: false; failed: string };

/** A collider that follows its object's movement: its shape, and its pose as last given out (the same object while the object stands still). */
interface Moving {
  readonly shape: ColliderShape3D;
  readonly place: WorldPlace;
  at: WorldTransform | undefined;
  pose: MovingColliderPose | null;
}

/** A collider spec's resolved shape (what its box is measured on). */
type Shaped = { shape: unknown };

export class ColliderSystem {
  /** The collider-bearing objects of the world (no controller): their components. */
  private readonly components = new Map<string, Readonly<Record<string, unknown>>>();
  /** Objects with a mover (their children's colliders follow them). */
  private readonly movers = new Set<string>();
  /** Colliders posed every step from their world transform. */
  private readonly moving = new Map<string, Moving>();
  /** Their ids in order (null: one came or went). */
  private movingIds: readonly string[] | null = null;
  /** Objects with a networked transform (their server moves them). */
  private readonly netMoved = new Set<string>();
  /** Objects that can be bumped into, and the colliders on and under them. */
  private readonly people = new Set<string>();
  private readonly theirs = new Set<string>();
  /** Objects a timeline moved. */
  private readonly timelineMoved = new Set<string>();
  /** Colliders already reported as unable to follow what moves them. */
  private readonly warned = new Set<string>();
  /** What each object is to the colliders under it (absent: nothing). */
  private readonly kinds = new Map<string, CarrierKind>();
  /** Colliders that are part of a loose body, and each body's parts. */
  private readonly bodyOf = new Map<string, string>();
  private readonly partsOf = new Map<string, Set<string>>();
  /** Loose bodies whose parts changed. */
  private readonly reshaped = new Set<string>();
  /** Loose bodies a timeline wrote since the last boundary, and those it holds in this step. */
  private written = new Set<string>();
  private held: ReadonlySet<string> = NONE;
  /** Those who lie or are carried, whom nobody bumps into, and the colliders that are out of the world because of it. */
  private readonly lying = new Set<string>();
  private readonly laid = new Set<string>();
  /** The loose bodies nothing but physics moves, by id (null: to be listed again). */
  private looseNow: readonly string[] | null = null;
  private readonly reaches = new Map<string, number>();
  /** The moving set must be brought up to date before the next step. */
  private dirty = true;
  readonly ctx: ColliderContext;

  private readonly parentOf = (id: string): string | null | undefined => this.host.parentOf(id);

  constructor(private readonly host: ColliderSystemHost, modelColliders?: ModelColliderTable) {
    this.ctx = {
      ...(modelColliders !== undefined ? { modelColliders } : {}),
      outside: { transform: (id) => host.curr().get(id), parentOf: (id) => host.parentOf(id), kindOf: (id) => this.kinds.get(id) ?? null },
      planeOf: (id) => host.planeOf?.(id),
    };
  }

  /**
   * Whether a script may own this object's transform although it has a
   * collider: neither the controller's (the character is the
   * controller's) nor a mover's (which moves it itself).
   */
  static drivable(components: unknown): boolean {
    if (typeof components !== 'object' || components === null) return false;
    const c = components as Record<string, unknown>;
    return c['collider'] !== undefined && c['controller'] === undefined && c['mover'] === undefined;
  }

  /** Whether an attached object is a collider a script may drive. */
  drivableId(id: string): boolean {
    return ColliderSystem.drivable(this.components.get(id));
  }

  /** Add the colliders of entities about to be attached (a scene, a spawned copy) to the world, if there is one. */
  add(entities: readonly { id: string; parentId?: string | null; components?: unknown }[], what: string): ColliderAddResult {
    const port = this.host.physics3d;
    if (port === undefined) return { ok: true };
    const specs = colliderSpecs3D(entities, this.ctx);
    if (specs.length === 0) return { ok: true };
    if (typeof port.addStaticColliders !== 'function') return { ok: false, refused: 'the physics port cannot add colliders' };
    try {
      port.addStaticColliders(specs);
    } catch (e) {
      return { ok: false, failed: `adding the colliders of ${what} failed: ${e instanceof Error ? e.message : String(e)}` };
    }
    return { ok: true };
  }

  /** Attached objects: their colliders and movers are known from now on. */
  track(entities: readonly { id: string; components?: unknown }[]): void {
    if (this.host.physics3d === undefined) return;
    const arrived = new Set<string>();
    for (const e of entities) {
      const c = (e.components ?? {}) as Readonly<Record<string, unknown>>;
      if (c['collider'] !== undefined && c['controller'] === undefined) this.components.set(e.id, c);
      if (c['mover'] !== undefined) this.movers.add(e.id);
      if (c['netTransform'] !== undefined) this.netMoved.add(e.id);
      if (c['characterBody'] !== undefined) this.people.add(e.id);
      const kind = carrierKindOf(c);
      if (kind !== null) this.kinds.set(e.id, kind);
      if (kind === 'body') this.looseNow = null;
      arrived.add(e.id);
    }
    for (const e of entities) {
      if (!this.components.has(e.id)) continue;
      this.trackPart(e.id, arrived);
      if (this.people.size > 0 && this.upward(e.id, (x) => this.people.has(x))) this.theirs.add(e.id);
    }
    this.dirty = true;
  }

  /** Whether `is` holds for an object or one it is under. */
  private upward(id: string, is: (id: string) => boolean): boolean {
    let at: string | null | undefined = id;
    for (let depth = 0; at !== null && at !== undefined && depth < MAX_CHAIN; depth += 1) {
      if (is(at)) return true;
      at = this.host.parentOf(at);
    }
    return false;
  }

  /** An arrived collider under a loose body is part of it (a body that was here before is made anew with it). */
  private trackPart(id: string, arrived: ReadonlySet<string>): void {
    const body = carrierOf(id, (x) => this.host.parentOf(x), (x) => this.kinds.get(x) ?? null);
    if (body === null) return;
    this.bodyOf.set(id, body);
    const parts = this.partsOf.get(body);
    if (parts === undefined) this.partsOf.set(body, new Set([id]));
    else parts.add(id);
    if (!arrived.has(body)) this.reshaped.add(body);
    this.reaches.delete(body);
    const spec = staticColliderOf3D(id, this.components.get(id)!, false, undefined, this.ctx);
    const problem = spec === null ? null : partProblem(spec);
    if (problem !== null) this.warnOnce(id, `the collider of "${id}" is left out of the physics body "${body}" it is under: ${problem}`);
  }

  /** Detached objects (their bodies are removed with them). */
  forget(ids: ReadonlySet<string>): void {
    for (const id of ids) {
      const body = this.bodyOf.get(id);
      if (body !== undefined) {
        this.bodyOf.delete(id);
        this.partsOf.get(body)?.delete(id);
        if (!ids.has(body)) this.reshaped.add(body);
      }
      if (this.kinds.get(id) === 'body') this.looseNow = null;
      this.stands(id);
      for (const kept of [this.components, this.movers, this.netMoved, this.people, this.theirs, this.timelineMoved, this.kinds, this.partsOf, this.reshaped, this.written, this.reaches, this.lying, this.laid]) kept.delete(id);
    }
  }

  private warnOnce(id: string, message: string): void {
    if (this.warned.has(id)) return;
    this.warned.add(id);
    this.host.warn(message);
  }

  // ---- loose bodies --------------------------------------------------------------------------

  /** The loose bodies nothing but physics moves now, by id. */
  loose(): readonly string[] {
    if (this.looseNow === null) {
      const off = this.host.inactive();
      this.looseNow = [...this.kinds].filter(([id, kind]) => kind === 'body' && !this.moving.has(id) && !off.has(id)).map(([id]) => id).sort();
    }
    return this.looseNow;
  }

  /** How far a loose body reaches from its position, whichever way it lies (m). */
  reachOf(id: string): number {
    let r = this.reaches.get(id);
    if (r === undefined) {
      const spec = this.specOf(id, false);
      const box = spec === null ? null : shapeAabb3(spec.shape as ColliderShape3D, [0, 0, 0, 1]);
      r = box === null ? 0 : Math.hypot(...[0, 1, 2].map((k) => Math.max(-box.min[k]!, box.max[k]!)));
      this.reaches.set(id, r);
    }
    return r;
  }

  /** The loose bodies another machine moves. */
  led(): string[] {
    const away = this.host.away?.() ?? NONE;
    return away.size === 0 ? [] : [...away].filter((id) => this.kinds.get(id) === 'body');
  }

  /** The loose body another machine moves that a capsule touches, other than `but` (null: none), of several the one with its middle nearest. */
  ledBodyAt(radius: number, halfHeight: number, at: PhysicsVec3, but: string | null): string | null {
    const away = this.host.away?.() ?? NONE;
    if (away.size === 0) return null;
    const found = this.host.physics3d?.overlap?.({ type: 'capsule', radius, halfHeight }, at, undefined, { holds: true, accept: (id) => id !== but && this.kinds.get(id) === 'body' && away.has(id) }) ?? [];
    let nearest: string | null = null;
    let least = Infinity;
    for (const id of found) {
      const p = worldTransformOf(id, this.host.curr(), (x) => this.host.parentOf(x))?.position;
      const d = p === undefined ? Infinity : Math.hypot(p[0] - at.x, p[1] - at.y, p[2] - at.z);
      if (d < least) [nearest, least] = [id, d];
    }
    return nearest;
  }

  /** Whether a loose body lies as it was placed until something touches it. */
  startsAsleep(id: string): boolean {
    return physicsBodyOf(this.components.get(id)?.['physicsBody']).startAsleep;
  }

  /** What a loose body sounds like when it is knocked (null: nothing, or it is none). */
  soundOf(id: string): ImpactSound | null {
    return this.kinds.get(id) === 'body' ? impactSoundOf(this.components.get(id)?.['physicsBody']) : null;
  }

  /** Whether a follow camera looks past an object's collider when it comes in between: people, animals and loose objects, unless the collider says how it is with it. */
  lookedPast(id: string): boolean {
    const own = colliderCameraOf(this.components.get(id)?.['collider']);
    return own === null ? this.kinds.get(id) === 'body' || this.theirs.has(id) : own === 'pass';
  }

  /** An object's `collider` as its scene has it (undefined: none). */
  colliderOf(id: string): unknown {
    return this.components.get(id)?.['collider'];
  }

  /** An object's collider together with how it moves and its world scale, for sound muffling and echo. */
  soundColliderOf(id: string): { readonly collider: unknown; readonly context: ColliderAcousticContext } {
    const collider = this.components.get(id)?.['collider'];
    const moving = this.moving.has(id) || this.movers.has(id) || this.kinds.get(id) === 'body' || this.netMoved.has(id) || this.timelineMoved.has(id);
    const character = this.theirs.has(id);
    const world = worldTransformOf(id, this.host.curr(), this.parentOf);
    const isModel = typeof collider === 'object' && collider !== null && (collider as { shape?: { type?: unknown } }).shape?.type === 'model';
    let size: [number, number, number] | undefined;
    if (isModel && world !== undefined) {
      const box = this.boxOf(id, world.rotation);
      if (box !== null) size = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
    }
    return {
      collider,
      context: {
        moving,
        character,
        ...(world !== undefined ? { scale: world.scale } : {}),
        ...(size !== undefined ? { size } : {}),
      },
    };
  }

  /** Whether one sees through an object's collider: it says so (glass, a fence). */
  seenThrough(id: string): boolean {
    return colliderSeenThrough(this.components.get(id)?.['collider']);
  }

  /** The box round an object's collider when the object is turned as `rotation` says, relative to its position (null: it has no shape). */
  boxOf(id: string, rotation: readonly number[]): { min: [number, number, number]; max: [number, number, number] } | null {
    const spec = this.specOf(id, false);
    return spec === null ? null : shapeAabb3(spec.shape as ColliderShape3D, rotation);
  }

  /** Whether what moves is in no player's way: somebody who goes aside, or a loose body so small that they kick it on (the machine that moves it does; here nobody is stopped by it or climbs on it). */
  private givesWay(id: string): boolean {
    return this.theirs.has(id) || (this.kinds.get(id) === 'body' && this.host.away?.().has(id) === true && this.reachOf(id) < KICKED_REACH);
  }

  /** What the port makes of a tracked collider where its object is now (a loose body with its parts). */
  private specOf(id: string, kinematic: boolean): StaticColliderSpec3D | null {
    const at = (x: string): ReturnType<typeof worldTransformOf> => worldTransformOf(x, this.host.curr(), (y) => this.host.parentOf(y));
    const own = staticColliderOf3D(id, this.components.get(id) ?? {}, kinematic, at(id), this.ctx);
    if (own !== null && (kinematic ? this.givesWay(id) : this.theirs.has(id))) own.yields = true;
    const parts = this.partsOf.get(id);
    if (own === null || parts === undefined) return own;
    const off = this.host.inactive();
    const specs = [...parts].filter((p) => !off.has(p)).sort().map((p) => staticColliderOf3D(p, this.components.get(p) ?? {}, false, at(p), this.ctx));
    return withParts(own, specs.filter((s): s is StaticColliderSpec3D => s !== null && partProblem(s) === null));
  }

  /** A run starts: no timeline holds a body any more, and each collider is what it is in the step to come before the world is made anew, so the first run and every later one build the same world. */
  startRun(): string | null {
    this.written.clear();
    this.lying.clear();
    if (this.laid.size > 0) this.dirty = true;
    return this.needsSync ? this.sync() : null;
  }

  /**
   * Somebody who can be bumped into lies on the ground or is carried, or stands again: from the next step on their
   * colliders, which stand upright whatever they do, are out of the world, or back in it where they are then.
   */
  lies(id: string, down: boolean): void {
    if (down) this.lying.add(id);
    else this.lying.delete(id);
    this.dirty = true;
  }

  /** Takes the colliders of those who lie out of the world and puts back those of who stands again. Returns an error message, or null. */
  private layDown(port: PhysicsPort3D, off: ReadonlySet<string>): string | null {
    if (this.lying.size === 0 && this.laid.size === 0) return null;
    const lies = (id: string): boolean => this.upward(id, (x) => this.lying.has(x));
    // What is loose falls and lies by itself, whoever carried it.
    const stiff = (id: string): boolean => this.kinds.get(id) !== 'body' && !this.bodyOf.has(id);
    const leaving = [...this.theirs].filter((id) => !this.laid.has(id) && !off.has(id) && stiff(id) && lies(id)).sort();
    const coming = [...this.laid].filter((id) => !lies(id)).sort();
    for (const id of leaving) {
      this.stands(id);
      this.laid.add(id);
    }
    for (const id of coming) this.laid.delete(id);
    try {
      if (leaving.length > 0) port.removeStaticColliders?.(leaving);
      const specs = coming.filter((id) => !off.has(id)).map((id) => this.specOf(id, false)).filter((x): x is StaticColliderSpec3D => x !== null);
      if (specs.length > 0) port.addStaticColliders?.(specs);
    } catch (e) {
      return `switching the colliders of ${[...leaving, ...coming].slice(0, 4).join(', ')} failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    return null;
  }

  /** A module's owners changed, or objects came back: check which colliders move at the next boundary. */
  markDirty(): void {
    this.dirty = true;
  }

  /** Whether the moving set must be brought up to date before the next step. */
  get needsSync(): boolean {
    return this.dirty || this.reshaped.size > 0 || this.written.size > 0 || this.held.size > 0;
  }

  /** A timeline wrote an object's transform (its colliders, and its children's, follow it from the next step). */
  timelineMove(id: string): void {
    if (this.host.physics3d === undefined) return;
    if (this.kinds.get(id) === 'body') this.written.add(id);
    if (this.timelineMoved.has(id)) return;
    this.timelineMoved.add(id);
    this.dirty = true;
  }

  /** Whether `id` or a parent of it is moved by a script, a timeline, its server, another machine, a push or a mover (its own mover does not count); a loose body: itself, by a script, another machine or while a timeline writes it. */
  private followsMovement(id: string, owned: ReadonlySet<string>, away: ReadonlySet<string>): boolean {
    if (this.kinds.get(id) === 'body') return owned.has(id) || this.held.has(id) || away.has(id);
    return this.theirs.has(id) || this.upward(id, (at) => owned.has(at) || this.timelineMoved.has(at) || this.netMoved.has(at) || away.has(at) || (at !== id && this.movers.has(at)));
  }

  /**
   * Bring the moving colliders up to date (at a step boundary): a collider
   * whose object (or a parent) is now moved and that is still a fixed body
   * is re-added as a kinematic one where it is; so is a loose body that is
   * held now, and one let go is loose again. A loose body whose parts changed
   * is made anew. Returns an error message for the runtime's fail-stop, or null.
   */
  sync(): string | null {
    this.dirty = false;
    const port = this.host.physics3d;
    if (port === undefined) return null;
    this.held = this.written.size > 0 ? this.written : NONE;
    this.written = new Set();
    const owned = new Set(this.host.ownedIds());
    const off = this.host.inactive();
    const failed = this.layDown(port, off);
    if (failed !== null) return failed;
    const away = this.host.away?.() ?? NONE;
    const add: StaticColliderSpec3D[] = [];
    for (const id of [...this.components.keys()].sort()) {
      if (off.has(id) || this.laid.has(id) || this.components.get(id)!['mover'] !== undefined) continue;
      const body = this.bodyOf.get(id);
      if (body !== undefined) {
        if (owned.has(id) || this.timelineMoved.has(id)) this.warnOnce(id, `the collider of "${id}" is part of the physics body "${body}" and stays where it was on it: give "${id}" a physics body of its own to move it by itself`);
        continue;
      }
      const loose = this.kinds.get(id) === 'body';
      if (this.moving.has(id) && !loose) continue;
      const moves = this.followsMovement(id, owned, away);
      if (loose ? moves === this.moving.has(id) && !this.reshaped.has(id) : !moves) continue;
      const spec = this.specOf(id, moves);
      if (spec === null) continue;
      if (moves && !isSolid(spec.shape)) {
        this.warnOnce(id, `the mesh collider of "${id}" stays where it was: a mesh collider is static level geometry (a moving one uses box, sphere, capsule or convex)`);
        continue;
      }
      if (loose && owned.has(id)) this.warnOnce(id, `the physics body "${id}" is moved by the script that owns its transform: it pushes other things and nothing pushes it (a script that lets physics move it pushes it with ctx.body instead)`);
      add.push(spec);
    }
    this.reshaped.clear();
    if (add.length === 0) return null;
    this.looseNow = null;
    if (typeof port.addStaticColliders !== 'function' || typeof port.removeStaticColliders !== 'function' || typeof port.setKinematicPoses !== 'function') return 'the physics port cannot pose moving colliders';
    try {
      // A body made anew goes on as it was moving.
      const motion = add.map((sp) => (sp.dynamic !== undefined ? port.bodies?.state(sp.entityId) : undefined));
      port.removeStaticColliders(add.map((sp) => sp.entityId));
      port.addStaticColliders(add);
      add.forEach((sp, i) => motion[i] !== undefined && port.bodies?.restore(sp.entityId, { ...motion[i], asleep: false }));
    } catch (e) {
      return `making the moving colliders kinematic failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    for (const sp of add) {
      if (sp.kinematic === true) this.moving.set(sp.entityId, { shape: (sp as Shaped).shape as ColliderShape3D, place: new WorldPlace(sp.entityId), at: undefined, pose: null });
      else this.moving.delete(sp.entityId);
      this.movingIds = null;
      this.reaches.delete(sp.entityId);
    }
    return null;
  }

  /** A collider follows nothing any more. */
  private stands(id: string): void {
    if (this.moving.delete(id)) this.movingIds = null;
  }

  /**
   * Where the moving colliders are now (their committed world transforms), in id order, with the box each pushes the
   * player out of (null: it pushes nobody). One that stands where it stood is answered with the pose given before: of
   * hundreds of doors a step finds one or two on the move.
   */
  poses(): MovingColliderPose[] {
    if (this.moving.size === 0) return [];
    const curr = this.host.curr();
    const out: MovingColliderPose[] = [];
    for (const id of (this.movingIds ??= [...this.moving.keys()].sort())) {
      const m = this.moving.get(id)!;
      const w = m.place.now(curr, this.parentOf);
      if (w === undefined) continue;
      const pushes = !this.givesWay(id);
      if (m.pose === null || w !== m.at || pushes !== (m.pose.aabb !== null)) {
        const [x, y, z] = w.position;
        const [qx, qy, qz, qw] = w.rotation;
        m.at = w;
        m.pose = { entityId: id, position: w.position, rotation: w.rotation, aabb: pushes ? shapeAabb3(m.shape, w.rotation) : null, port: { entityId: id, position: { x, y, z }, rotation: { x: qx, y: qy, z: qz, w: qw } } };
      }
      out.push(m.pose);
    }
    return out;
  }

  /**
   * Objects were switched off or on (with their children): their colliders
   * leave the world, or come back where they are now (a moving one becomes
   * kinematic again at the next boundary). Returns an error message, or null.
   */
  activeChanged(leaving: readonly string[], coming: readonly string[]): string | null {
    this.looseNow = null;
    // A part goes and comes with its body; alone, it changes the body's shape.
    const alone = (ids: readonly string[]): string[] => {
      const all = new Set(ids);
      return ids.filter((id) => {
        // Who lies has none in the world, and gets none by coming back.
        if (this.laid.has(id)) return false;
        const body = this.bodyOf.get(id);
        if (body !== undefined && !all.has(body)) this.reshaped.add(body);
        return body === undefined;
      });
    };
    const off = alone(leaving);
    const on = alone(coming);
    try {
      if (off.length > 0) {
        this.host.physics3d?.removeStaticColliders?.(off);
        for (const id of off) this.stands(id);
      }
      if (on.length === 0) return null;
      const curr = this.host.curr();
      const worldOf = (id: string): ReturnType<typeof worldTransformOf> => worldTransformOf(id, curr, (x) => this.host.parentOf(x));
      if (this.host.physics3d !== undefined) {
        const specs = on.map((id) => (this.kinds.get(id) === 'body' ? this.specOf(id, false) : staticColliderOf3D(id, this.host.componentsOf(id) ?? {}, false, worldOf(id), this.ctx))).filter((x): x is StaticColliderSpec3D => x !== null);
        if (specs.length > 0) this.host.physics3d.addStaticColliders?.(specs);
        this.dirty = true;
      }
    } catch (e) {
      return `switching the colliders of ${[...leaving, ...coming].slice(0, 4).join(', ')} failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    return null;
  }

  /** Whether an object has a collider the system knows. */
  has(id: string): boolean {
    return this.components.has(id);
  }
}
