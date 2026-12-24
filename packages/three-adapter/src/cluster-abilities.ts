/**
 * What the clustered light's programs can do, from the lights there are.
 *
 * The one light the lamps are drawn by (`cluster-lights.ts`) is part of every lit program, and so is what it can do:
 * its code for area lights, shadows, cookies, layers and the lights the surface cache does not hold is built only while
 * some light needs it. So a lamp of a new kind changes every lit program there is, and the last one of its kind going
 * changes them back. The frames go on with the programs they have while the others are built (`lighting-turns.ts`),
 * which is work all the same, so an ability is dropped only once nothing needed it for a while, and one that came back
 * is kept longer each time.
 *
 * Until a turn is over some of what is drawn has the ability and some has not. What only the ability can draw is kept
 * out meanwhile ({@link ClusterAbilities.shown}), or it would come up one object after another.
 */
import type { LightingTurns } from './lighting-turns';

/** What the programs hold: the clustered light at all (`light`), and what its loop can do. */
export const CLUSTER_ABILITIES = ['light', 'layered', 'areas', 'uncached', 'shadows', 'cookies'] as const;
export type ClusterAbility = (typeof CLUSTER_ABILITIES)[number];
export type ClusterNeeds = Record<ClusterAbility, boolean>;

/** How long (ms) an ability nothing needs is kept; doubled each time it is needed again after it was dropped. */
export const ABILITY_KEPT_MS = 20_000;

/** The scene's turns as the abilities read them. */
export type TurnsLike = Pick<LightingTurns, 'stamp' | 'over'>;

/** A stage without turns: its programs are built where they are first drawn. */
export const NO_TURNS: TurnsLike = { stamp: 0, over: () => true };

const none = (): ClusterNeeds => ({ light: false, layered: false, areas: false, uncached: false, shadows: false, cookies: false });

export class ClusterAbilities {
  /** What the programs built from now on can do. */
  readonly asked: ClusterNeeds = none();
  /** What every program on the screen can do. */
  readonly shown: ClusterNeeds = none();
  private readonly since: Record<ClusterAbility, { stamp: number; neededAt: number; keptMs: number; dropped: boolean }>;

  constructor(private readonly turns: TurnsLike) {
    const entry = (): { stamp: number; neededAt: number; keptMs: number; dropped: boolean } => ({ stamp: 0, neededAt: 0, keptMs: ABILITY_KEPT_MS, dropped: false });
    this.since = { light: entry(), layered: entry(), areas: entry(), uncached: entry(), shadows: entry(), cookies: entry() };
  }

  /** The lights need `need` at `now` (each frame, before they are listed). Whether the programs are to be others ({@link asked} changed). */
  follow(need: Readonly<ClusterNeeds>, now: number): boolean {
    // With nothing on the screen the next picture has all its programs: exactly what is needed.
    const whole = this.turns.over(Number.POSITIVE_INFINITY);
    let changed = false;
    for (const a of CLUSTER_ABILITIES) {
      const s = this.since[a];
      if (need[a]) {
        s.neededAt = now;
        if (!this.asked[a]) {
          if (s.dropped) s.keptMs *= 2;
          s.dropped = false;
          s.stamp = this.turns.stamp;
          this.asked[a] = changed = true;
        }
      } else if (this.asked[a] && (whole || now - s.neededAt >= s.keptMs)) {
        s.dropped = !whole;
        this.asked[a] = false;
        changed = true;
      }
      this.shown[a] = this.asked[a] && (whole || this.turns.over(s.stamp));
    }
    return changed;
  }

  /** Something asked for is not on the whole screen yet: its lights are still to come. */
  get coming(): boolean {
    return CLUSTER_ABILITIES.some((a) => this.asked[a] && !this.shown[a]);
  }
}
