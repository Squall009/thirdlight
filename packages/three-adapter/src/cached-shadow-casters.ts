/**
 * What one map of the key light's shadow takes of the scene's casters (`cached-shadow-pass.ts` draws it).
 *
 * The static map holds what stands: the static casters, and of what may move whatever has not for a while. The dynamic
 * map is drawn with all others that can shade something a view reads of it, and with what the static map is still
 * without. Of a batch each map takes the members that are its own.
 */
import * as THREE from 'three/webgpu';

import { LOD_OWNER_KEY } from './lod-switch';
import { passCastersOf, type CastersOfPass, type CastersOver, type CastersTaken, type KnownSlots, type MemberTest } from './pass-casters';
import { casterMeetsRegion, casterSphereOf, castsWithin, isStaticCaster, type HeldState } from './shadow-casters';
import type { ViewFootprint } from './shadow-view-footprint';

/** What is drawn over what is in the static map: these casters, and of what only stands for now all meshes of a thing with levels of detail one of them is of (a map holds such a thing or it does not). */
export interface AddedCasters {
  readonly casters: ReadonlySet<THREE.Object3D>;
  readonly things: ReadonlySet<unknown>;
}

export function isAdded({ casters, things }: AddedCasters, o: THREE.Object3D): boolean {
  if (casters.has(o)) return true;
  const thing: unknown = o.userData[LOD_OWNER_KEY];
  return thing !== undefined && things.has(thing);
}

const anywhere = (): boolean => true;

export class MapCasters implements CastersOver, CastersTaken {
  /** The casters the light's shadow caster mask lets in (null: every caster). */
  allows: ((o: THREE.Object3D) => boolean) | null = null;
  /**
   * Whether the static map reaches a caster (its pass shows the hidden ones it reaches; the dynamic pass leaves out a
   * static one it does not, which casts nowhere in either map). Null: every caster.
   */
  reach: ((o: THREE.Object3D) => boolean) | null = null;
  /**
   * Whether a caster that is not marked static stands for now (null: nobody knows of any). The static map takes those
   * that do like static ones, of a batch the members that do; the dynamic pass leaves them out once it has them.
   */
  stands: ((o: THREE.Object3D) => boolean) | null = null;
  /** The dynamic map: what the views that read it read of it (a moving caster that can shade none of that is left out); null: all of it. */
  views: readonly ViewFootprint[] | null = null;
  /**
   * The dynamic map: whether the static one holds a caster. A static one it does not (it turned static since the map
   * was drawn) is drawn here meanwhile, and `missed` asks for the static map again.
   */
  held: ((o: THREE.Object3D) => boolean) | null = null;
  /** What of the static map says that it holds others now (null: not known, all are asked each time). */
  holding: HeldState | null = null;
  /** What is known of the static map of the members of the batch asked about now (null: nothing). */
  known: KnownSlots | null = null;
  /** The dynamic map: static casters already found outside the static one's reach (null: they are not remembered). */
  outside: Set<THREE.Object3D> | null = null;
  missed = false;
  /** The dynamic map: static casters drawn because the static map lacks them (waiting for its next drawing); and those with what stands for now. */
  waiting = 0;
  readonly lacking: THREE.Object3D[] = [];
  /** What the draw at hand takes of what stands for now. */
  readonly standing: THREE.Object3D[] = [];
  /** The static map: what alone is drawn over it (null: all that stands). */
  adding: AddedCasters | null = null;
  private moves = false;
  private readonly sphere = new THREE.Sphere();

  /** `ofStatic`: the map is the static one. */
  constructor(private readonly ofStatic: boolean) {}

  /** A new drawing of the map. */
  begin(): void {
    this.waiting = this.lacking.length = 0;
  }

  /** What the map takes of `object`: all of it (null), of a batch the members a test says, or nothing of it. */
  of(object: THREE.Object3D, isStatic: boolean, cast: CastersOfPass | null): MemberTest | null | 'nothing' {
    const { ofStatic } = this;
    this.standing.length = 0;
    let takes: boolean;
    if (!isStatic && this.stands !== null) {
      if (cast !== null && cast.eachMember !== undefined) return ofStatic ? this.takesStanding : this.takesMoving;
      takes = ofStatic ? this.isReached(object) && this.takesStanding(object) : this.shadesView(object) && this.takesMoving(object);
    } else if (isStatic === ofStatic) takes = ofStatic ? this.isReached(object) : this.shadesView(object);
    else {
      takes = isStatic && this.held !== null && !this.isElsewhere(object);
      if (takes) {
        this.missed = true;
        this.waiting += 1;
        this.lacking.push(object);
      }
    }
    return takes ? null : 'nothing';
  }

  /**
   * The casters three looks at for the dynamic map. A city's static ones are left out before it does, a few of its
   * hundreds a frame aside: each is in the static map or lies beyond it. One that is not is for {@link of} to judge (the
   * map it is missing from is told). What may move and is in the static map for now is left out as well.
   */
  readonly walked = (o: THREE.Object3D, lacked = false): boolean => {
    if (isStaticCaster(o)) return !this.isElsewhere(o);
    const cast = this.stands === null ? null : passCastersOf(o);
    // (What stands is most of what may move, and in the static map: that is asked first, it costs less than where it is.)
    if (cast?.eachMember === undefined) return (lacked || this.stands === null || this.held?.(o) !== true) && this.shadesView(o);
    // A batch whose members in view are all in the static map draws nothing here; most have all of them there, and stay so.
    if (this.holdsEach(o)) return false;
    this.moves = false;
    cast.eachMember(this.meetsView, this.seeMoving);
    return this.moves;
  };

  /**
   * Whether all of `o` is in the static map: nothing of it is drawn here then ({@link walked}), until that map loses
   * something ({@link holding}) or `o` is not what it was.
   */
  readonly holdsWhole = (o: THREE.Object3D): boolean => {
    if (this.held === null) return false;
    if (isStaticCaster(o)) return this.held(o) || this.holdsEach(o);
    if (this.stands === null) return false;
    return passCastersOf(o)?.eachMember === undefined ? this.held(o) : this.holdsEach(o);
  };

  /** Whether the static map holds each member of the batch `o` by itself (it was not static, or is so since they were drawn). */
  private holdsEach(o: THREE.Object3D): boolean {
    if (this.stands === null || this.holding === null || this.held === null) return false;
    return passCastersOf(o)?.heldWhole?.(this.holding, this.held) === true;
  }

  private readonly seeMoving = (o: THREE.Object3D): void => {
    if (!this.moves && !this.holdsMember(o)) this.moves = true;
  };

  /** Whether the static map holds members of batches each for itself: it holds what stands for now. */
  get byMember(): boolean {
    return this.stands !== null && this.held !== null;
  }

  readonly holdsMember = (o: THREE.Object3D): boolean => this.held?.(o) === true;

  /** Whether three looks at `o` for a part of the static map: a static caster `meets` takes, one that stands for now, or a batch (its members are asked as it is drawn). */
  mayStand(o: THREE.Object3D, meets: (o: THREE.Object3D) => boolean): boolean {
    if (isStaticCaster(o)) return meets(o);
    if (this.stands === null) return false;
    return passCastersOf(o)?.eachMember !== undefined || (this.stands(o) && meets(o));
  }

  /** Whether some view reads the map within a sphere. */
  readonly meetsView = (sp: THREE.Sphere): boolean => {
    if (this.views === null) return true;
    for (const v of this.views) if (v.meetsSphere(sp)) return true;
    return false;
  };

  /** What the static map takes of the batch `o` each by itself while it is not static as a whole (null: it is no batch, or taken with all of it). */
  readonly membersOf = (o: THREE.Object3D): readonly THREE.Object3D[] | null => {
    const cast = this.stands === null ? null : passCastersOf(o);
    if (cast?.eachMember === undefined) return null;
    const members: THREE.Object3D[] = [];
    cast.eachMember(anywhere, (m) => void members.push(m));
    return members;
  };

  private isReached(o: THREE.Object3D): boolean {
    return this.reach === null || this.reach(o);
  }

  /** Whether the static caster `o` casts nowhere in the dynamic map: the static one holds it (or, of a batch, each member), or does not reach it (remembered while nothing changes). */
  private isElsewhere(o: THREE.Object3D): boolean {
    if (this.outside?.has(o) === true || this.held?.(o) === true || this.holdsEach(o)) return true;
    if (this.isReached(o)) return false;
    this.outside?.add(o);
    return true;
  }

  /**
   * Whether `o`, which its own draw or a batch that is not static casts for, is the static map's for now: it stands, and
   * its place is known (the map is drawn again there once it does not). A static member of such a batch always is: what
   * changes of it is reported as of any static caster.
   */
  private isStanding(o: THREE.Object3D): boolean {
    return isStaticCaster(o) || (this.stands!(o) && castsWithin(o, this.sphere) !== null);
  }

  /** The static map takes `o`, whose draw is not marked static. */
  private readonly takesStanding = (o: THREE.Object3D): boolean => {
    if (!this.isStanding(o) || (this.adding !== null && !isAdded(this.adding, o))) return false;
    this.standing.push(o);
    return true;
  };

  /** The dynamic map takes it: the static one has not got it. One that stands by now is asked for there. */
  private readonly takesMoving = (o: THREE.Object3D, slot = 0): boolean => {
    const { known } = this;
    if ((known === null || known.lackedAt[known.first + slot] !== known.gains) && this.held?.(o) === true) return false;
    if (this.isStanding(o) && this.isReached(o)) this.lacking.push(o);
    return true;
  };

  /** Whether a moving caster's shadow may fall where a view reads the map (its bounds not known: yes). */
  private shadesView(o: THREE.Object3D): boolean {
    if (this.views === null) return true;
    const { sphere } = this;
    const region = casterMeetsRegion(o, this.meetsView, sphere);
    if (region !== null) return region;
    if (casterSphereOf(o, sphere) !== null) return this.meetsView(sphere);
    // The sphere three's own frustum test of the draw takes.
    const m = o as THREE.SkinnedMesh;
    if (m.isMesh !== true || !m.frustumCulled) return true;
    let own = m.boundingSphere as THREE.Sphere | null | undefined;
    if (own === null) {
      m.computeBoundingSphere();
      own = m.boundingSphere;
    } else if (own === undefined) {
      if (m.geometry.boundingSphere === null) m.geometry.computeBoundingSphere();
      own = m.geometry.boundingSphere;
    }
    return this.meetsView(sphere.copy(own!).applyMatrix4(m.matrixWorld));
  }
}
