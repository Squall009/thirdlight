/** What a guard keeps in mind, and what its files hand each other. */
import type { BehaviorContext, NavPlace } from '@thirdlight/runtime';

import type { Group, Vec3 } from '@lib/guards';

/** What it does just now; `mind` says what each of them is. */
export type Doing = 'asleep' | 'post' | 'along' | 'wonder' | 'startled' | 'open' | 'run' | 'hide' | 'out' | 'side' | 'waits' | 'hunt' | 'back' | 'down' | 'rises';
/** It knows of nothing. */
export const calm = (doing: Doing): boolean => doing === 'post' || doing === 'along' || doing === 'back';

/** Where it hides, where it looks out from (the same place, upright, or a step beside it), and whether it has to kneel there. */
export interface Cover { readonly at: Vec3; readonly look: Vec3; readonly low: boolean }

export interface State {
  begun: boolean;
  group: Group;
  /** Where its feet are from the middle of its object, and that it is on the players' side: as it was put there, read once. */
  feet: Vec3 | null;
  beside: boolean;
  /** From 1 (calm) to 0: hits and near misses take from it. The less, the longer it hides. */
  nerve: number;
  rounds: number;
  doing: Doing;
  /** When it began with that, and when that is over. */
  since: number;
  until: number;
  /** Where it stood at first, and the way it faced. */
  post: { readonly at: Vec3; readonly ahead: Vec3 } | null;
  /** The character of the player it goes along with, and that it lets everything be until it has caught up with them. */
  leader: string | null;
  late: boolean;

  cover: Cover | null;
  /** How often it came out here, and for how long a foe has seen it hide. */
  outs: number;
  bare: number;
  /** The number of the question it asked the level (−1: none), the answer, and whether it has to look for cover further away. */
  search: number;
  places: readonly NavPlace[] | null;
  far: boolean;
  /** When it last saw a foe itself, and until when it notices nobody (at first: until the level can be seen). */
  sawAt: number;
  rests: number;
  /** Where it still has to look for a foe. */
  corners: Vec3[];
  /** Where its foe was when they last moved on, and when that was. */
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
  /** When it last struck with the rifle, and at whom. */
  struck: number;
  strikes: string;
  jolted: number;
  walked: number;
  colour: string;
  /** When it hears of the alarm, and what noise it heard. */
  told: number;
  heard: { readonly at: Vec3; readonly shot: boolean } | null;
  said: string;
  saidAt: number;
}

export const newState = (group: Group, rounds: number): State => ({
  begun: false, group, feet: null, beside: false, nerve: 1, rounds, doing: 'post', since: 0, until: Infinity, post: null, leader: null, late: false,
  cover: null, outs: 0, bare: 0, search: -1, places: null, far: false, sawAt: -10, rests: Infinity, corners: [], still: null, stillAt: 0, fled: false,
  low: false, aims: false, aimedAt: 0, mark: null, glance: null, glanceAt: 0, next: 0, left: 0, bursts: 0, reloads: 0, struck: -10, strikes: '', jolted: -10, walked: 0, colour: '',
  told: Infinity, heard: null, said: '', saidAt: 0,
});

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
