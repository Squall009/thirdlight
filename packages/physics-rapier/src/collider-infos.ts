/**
 * What the port keeps of each collider in its world, by the collider's
 * handle, and what is among them: a step does not look for what its world has
 * none of. A collider that comes or goes is counted then, so nothing goes
 * through all of them: a large level has tens of thousands, and a world that
 * streams changes some many times a second.
 */

/** What of a collider's info is counted. */
export interface CountedCollider {
  /** A mover's (or a script-driven collider's) kinematic body. */
  readonly kinematic: boolean;
  /** Set: a stricter climb limit than a character's own (a block layer's maxSlope). */
  readonly climbCos?: number;
  /** A heightfield. */
  readonly field?: true;
  /** One-way, or one that yields: a character's sweep may leave it out (oneway3d.ts). */
  readonly oneWay?: object;
  readonly yields?: true;
}

export class ColliderInfos<I extends CountedCollider> extends Map<number, I> {
  private readonly held = { climbLimits: 0, fields: 0, movers: 0 };
  private leftOutChanged = false;

  override set(handle: number, info: I): this {
    const was = this.get(handle);
    if (was !== undefined) this.count(was, -1);
    this.count(info, 1);
    return super.set(handle, info);
  }

  override delete(handle: number): boolean {
    const was = this.get(handle);
    if (was !== undefined) this.count(was, -1);
    return super.delete(handle);
  }

  override clear(): void {
    for (const info of this.values()) this.count(info, -1);
    super.clear();
  }

  private count(info: I, by: 1 | -1): void {
    if (info.climbCos !== undefined) this.held.climbLimits += by;
    if (info.field === true) this.held.fields += by;
    if (info.kinematic) this.held.movers += by;
    if (info.oneWay !== undefined || info.yields === true) this.leftOutChanged = true;
  }

  /** Whether one with a climb limit of its own is among them; a heightfield; a mover. */
  get climbLimits(): boolean {
    return this.held.climbLimits > 0;
  }

  get fields(): boolean {
    return this.held.fields > 0;
  }

  get movers(): boolean {
    return this.held.movers > 0;
  }

  /** Whether one that a sweep may leave out came or went since this was last asked: those are listed again then. */
  takeLeftOutChanged(): boolean {
    const was = this.leftOutChanged;
    this.leftOutChanged = false;
    return was;
  }
}
