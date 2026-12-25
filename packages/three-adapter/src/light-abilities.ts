/**
 * What the lit programs can do, from the lights there are.
 *
 * Three builds every lit program for the lights of the scene. So the one light the lamps are drawn by
 * (`cluster-lights.ts`) is part of all of them, with its code for area lights, shadows, cookies and layers, and so are
 * the sun, its shadow and the ambient light (`shown-lights.ts`). Each is an ability, and in the programs only while
 * some light needs it: a light of a new kind changes every lit program there is, and the last one of its kind going
 * changes them back. The frames go on with the programs they have while the others are built (`lighting-turns.ts`),
 * which is work all the same, so an ability is dropped only once nothing needed it for a while, and one that came back
 * is kept longer each time. (The scene's fog, a part of every program that takes fog, has its kinds the same way:
 * `height-fog.ts`.)
 *
 * Until a turn is over some of what is drawn has the ability and some has not. What only the ability can draw is kept
 * out meanwhile ({@link LightAbilities.shown}), or it would come up one object after another.
 */
import type { LightingTurns } from './lighting-turns';

/** How long (ms) an ability nothing needs is kept; doubled each time it is needed again after it was dropped. */
export const ABILITY_KEPT_MS = 20_000;

/** The scene's turns as the abilities read them. */
export type TurnsLike = Pick<LightingTurns, 'stamp' | 'over' | 'retire'>;

/** A stage without turns: its programs are built where they are first drawn. */
export const NO_TURNS: TurnsLike = { stamp: 0, over: () => true, retire: (dispose) => dispose() };

const noneOf = <A extends string>(names: readonly A[]): Record<A, boolean> => Object.fromEntries(names.map((a) => [a, false])) as Record<A, boolean>;

/** The abilities `A` of some lights' programs. */
export class LightAbilities<A extends string> {
  /** What the programs built from now on can do. */
  readonly asked: Record<A, boolean>;
  /** What every program on the screen can do. */
  readonly shown: Record<A, boolean>;
  private readonly since: Map<A, { stamp: number; neededAt: number; keptMs: number; dropped: boolean }>;

  /** @param stays the abilities that cost the programs nothing worth a turn: kept while anything is on the screen. */
  constructor(
    private readonly names: readonly A[],
    private readonly turns: TurnsLike,
    private readonly stays: ReadonlySet<A> = new Set(),
  ) {
    this.asked = noneOf(names);
    this.shown = noneOf(names);
    this.since = new Map(names.map((a) => [a, { stamp: 0, neededAt: 0, keptMs: ABILITY_KEPT_MS, dropped: false }]));
  }

  /** The lights need `need` at `now` (each frame, before they are listed). Whether the programs are to be others ({@link asked} changed). */
  follow(need: Readonly<Record<A, boolean>>, now: number): boolean {
    // With nothing on the screen the next picture has all its programs: exactly what is needed.
    const whole = this.turns.over(Number.POSITIVE_INFINITY);
    let changed = false;
    for (const a of this.names) {
      const s = this.since.get(a)!;
      if (need[a]) {
        s.neededAt = now;
        if (!this.asked[a]) {
          if (s.dropped) s.keptMs *= 2;
          s.dropped = false;
          s.stamp = this.turns.stamp;
          this.asked[a] = changed = true;
        }
      } else if (this.asked[a] && (whole || (!this.stays.has(a) && now - s.neededAt >= s.keptMs))) {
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
    return this.names.some((a) => this.asked[a] && !this.shown[a]);
  }
}
