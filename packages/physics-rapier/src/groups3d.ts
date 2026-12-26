/**
 * Who meets whom in the physics world, as Rapier's sixteen interaction groups:
 * the upper 16 bits of such a number are the groups a collider is a member
 * of, the lower 16 those it meets.
 *
 * - **Collision layers.** Bit 0 is "default" (a collider without layers), bit
 *   1 + i the config's i-th named layer. A collider is a member of its layers
 *   and meets all of them, so contacts and the characters' sweeps know nothing
 *   of layers; a query finds what is in the layers it names. Unknown names add
 *   no bit.
 * - **The stand-ins** of people and animals (bystanders3d.ts) are met by loose
 *   bodies alone. The last group is theirs while no layer needs it. In a
 *   project with all fifteen names one does; the solver passes the others over
 *   instead, their contacts worked out for nothing, and a query has to be told
 *   of the stand-ins one by one.
 * - **The characters' capsules** are a group of the solver's alone, where layers
 *   have no numbers. It lets them through the loose bodies that carry them.
 */
import * as RAPIER from '@dimforge/rapier3d-compat';

const GROUPS = 16;
const ALL = 0xffff;
const STAND_INS = 0x8000;
const CAPSULES = 0x4000;

/** Members of `members` that meet everything (`standIns`), or everything but the stand-ins. */
const groupsOf = (members: number, standIns: boolean): number => (((members & ALL) << GROUPS) | (standIns ? ALL : ALL & ~STAND_INS)) >>> 0;

/** Groups for the solver, and for queries that look at every layer: everything but the stand-ins. */
export const ALL_BUT_STAND_INS = groupsOf(ALL, false);

/** A capsule's groups for the solver. */
export const CAPSULE_IN_SOLVER = groupsOf(CAPSULES, false);

/** These groups, meeting the members of `group` or not. */
const meeting = (groups: number, group: number, on: boolean): number => (on ? groups | group : groups & ~group) >>> 0;

export class CollisionGroups {
  private readonly bits: ReadonlyMap<string, number>;
  /** The stand-ins have a group of their own. */
  readonly standInsApart: boolean;

  /** `layers`: the project's named layers. */
  constructor(layers: readonly string[] = []) {
    this.bits = new Map(['default', ...layers].map((name, i) => [name, 1 << i]));
    this.standInsApart = layers.length + 1 < GROUPS;
  }

  private mask(layers: readonly string[]): number {
    return layers.reduce((mask, name) => mask | (this.bits.get(name) ?? 0), 0);
  }

  /** A collider in these layers (absent: "default"): a loose body meets the stand-ins, anything else does not. */
  of(layers: readonly string[] | undefined, loose = false): number {
    return groupsOf(layers === undefined ? 1 : this.mask(layers), loose || !this.standInsApart);
  }

  /** A query for what is in these layers (absent: in any): it does not find stand-ins that are told apart. */
  query(layers: readonly string[] | undefined): number | undefined {
    if (layers !== undefined) return ((ALL << GROUPS) | this.mask(layers)) >>> 0;
    return this.standInsApart ? ALL_BUT_STAND_INS : undefined;
  }

  /** `desc`, of a collider that is no loose body's, with what else keeps the stand-ins off it. */
  keepOff(desc: RAPIER.ColliderDesc): RAPIER.ColliderDesc {
    return this.standInsApart ? desc : desc.setSolverGroups(ALL_BUT_STAND_INS);
  }

  /** A loose body's collider meets the stand-ins from now on, or lets them through. */
  meets(c: RAPIER.Collider, on: boolean): void {
    if (this.standInsApart) c.setCollisionGroups(groupsOf(c.collisionGroups() >>> GROUPS, on));
    else c.setSolverGroups(meeting(c.solverGroups(), STAND_INS, on));
  }

  /** A loose body's collider carries a character from now on, or no longer. */
  carries(c: RAPIER.Collider, on: boolean): void {
    c.setSolverGroups(meeting(c.solverGroups(), CAPSULES, !on));
  }

  /** `desc`, of a stand-in's collider: it meets loose bodies. */
  standIn(desc: RAPIER.ColliderDesc): RAPIER.ColliderDesc {
    return desc.setCollisionGroups(this.standInsApart ? groupsOf(STAND_INS, false) : groupsOf(ALL, true)).setSolverGroups(groupsOf(STAND_INS, false));
  }
}
