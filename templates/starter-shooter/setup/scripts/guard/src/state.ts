/** What a guard keeps in mind, and what its files hand each other. */
import type { BehaviorContext, NavPlace } from '@thirdlight/runtime';

import type { Group, Vec3 } from '@lib/combat';

/** What it does just now; `mind` says what each of them is. */
export type Doing = 'asleep' | 'post' | 'wonder' | 'startled' | 'open' | 'run' | 'hide' | 'out' | 'side' | 'waits' | 'hunt' | 'back' | 'down';

/** Where it hides, where it looks out from (the same place, upright, or a step beside it), and whether it has to kneel there. */
export interface Cover { readonly at: Vec3; readonly look: Vec3; readonly low: boolean }

export interface State {
  begun: boolean;
  group: Group;
  health: number;
  /** From 1 (calm) to 0: hits and near misses take from it. The less, the longer it hides. */
  nerve: number;
  rounds: number;
  doing: Doing;
  /** When it began with that, and when that is over. */
  since: number;
  until: number;
  /** Where it stood at first, and the way it faced. */
  post: { readonly at: Vec3; readonly ahead: Vec3 } | null;

  cover: Cover | null;
  /** How often it came out here, and for how long the player has seen it hide. */
  outs: number;
  bare: number;
  /** The number of the question it asked the level (−1: none), the answer, and whether it has to look for cover further away. */
  search: number;
  places: readonly NavPlace[] | null;
  far: boolean;
  /** When it last saw the player itself, and until when it notices nobody. */
  sawAt: number;
  rests: number;
  /** Where it still has to look for the player. */
  corners: Vec3[];
  /** Where the player was when it last moved on, and when that was. */
  still: Vec3 | null;
  stillAt: number;
  fled: boolean;

  /** It kneels; it has the rifle at its shoulder; what it aims at. */
  low: boolean;
  aims: boolean;
  aimedAt: number;
  mark: Vec3 | null;
  /** Where it looks when it does not aim (null: ahead), and until when. */
  glance: Vec3 | null;
  glanceAt: number;
  /** When it may fire again, how many rounds of the burst are left, and how many bursts it fired in one go. */
  next: number;
  left: number;
  bursts: number;
  reloads: number;
  struck: number;
  jolted: number;
  walked: number;
  colour: string;
  /** When it hears of the alarm, and what noise it heard. */
  told: number;
  heard: { readonly at: Vec3; readonly shot: boolean } | null;
  said: string;
  saidAt: number;
}

/** What the scripts of a guard hand each other: itself, now. */
export interface Guard {
  readonly s: State;
  readonly ctx: BehaviorContext;
  readonly p: Record<string, any>;
  readonly now: number;
  readonly dt: number;
  /** Where its feet are. */
  readonly at: Vec3;
}

export function begins({ s, now }: Pick<Guard, 's' | 'now'>, doing: Doing, seconds = Infinity): void {
  s.doing = doing;
  s.since = now;
  s.until = now + seconds;
}
