/** What somebody keeps in mind, and what the files of this script hand each other. */
import type { BehaviorContext } from '@thirdlight/runtime';

import type { Part, Place, Spot, Vec3 } from '@lib/town';

/** What they do just now. `day`, `fear` and `help` say what each of them is. */
export type Doing =
  | 'starts' | 'asks' | 'goes' | 'turns' | 'does' | 'rises' | 'idles' | 'knocks' | 'enters' | 'inside' | 'leaves'
  | 'startled' | 'flees' | 'cowers' | 'hides' | 'peeks' | 'aside'
  | 'helps' | 'warns';

export interface State {
  doing: Doing;
  /** When that began, and when it is over (seconds of the game). */
  since: number;
  until: number;
  /** They think every so many steps, not all in the same one. */
  every: number;
  turn: number;
  /** The object with the script Day, as soon as it has answered. */
  town: string;

  /** Their day, how much later than it says they are at everything (hours), and the part of it that is on. */
  readonly day: readonly Part[];
  late: number;
  part: Part | null;
  /** What they are about, in a word of their day; the place they have for it, what one does there, their spot, and who serves at it. */
  what: string;
  act: string;
  place: Place | null;
  spot: Spot | null;
  serves: string;
  /** Who is there, whoever has the turn first, and since when that one has it. */
  there: readonly string[];
  turned: number;
  /** When they have had enough of it. */
  enough: number;
  /** They are put there and do not walk. */
  atOnce: boolean;
  /** The door they are behind, or on their way through ('': none), and whether there is room behind it. */
  door: string;
  room: boolean;
  /** They go home to hide. */
  hides: boolean;
  /** Where they last were a little further on, since when they have not left it, and when they last asked to be let through there. */
  wasAt: Vec3 | null;
  stuck: number;
  asked: number;
  /** When they did there what they came for (−1: not yet). */
  did: number;

  /** What they look at (an object, or a point), and until when; when they next look elsewhere. */
  looks: string | Vec3 | null;
  looksUntil: number;
  glances: number;
  /** When they next greet a player, and tell them what they are about. */
  greets: number;
  tells: number;
  /** How often a player ran into them lately, who, and when; when they are going to complain. */
  bumps: number;
  bumpedBy: string;
  bumpedAt: number;
  complains: number;
  /** Until when they keep an eye on somebody. */
  wary: number;
  waryOf: string;

  /** From 0 (runs from everything) to 1. */
  nerve: number;
  /** Where the danger is and whose doing, and when they dare to come out. */
  danger: Vec3 | null;
  whose: string;
  calm: number;
  /** The number of the question they asked the level (−1: none). */
  search: number;

  /** Where they were called to. */
  trouble: Vec3 | null;
  pushes: boolean;
}

/** Somebody, now. */
export interface Person {
  readonly s: State;
  readonly ctx: BehaviorContext;
  readonly p: Record<string, any>;
  readonly me: string;
  readonly now: number;
  /** Where their feet are, and how high their middle is over them. */
  readonly at: Vec3;
  readonly middle: number;
}

export function begins({ s, now }: Pick<Person, 's' | 'now'>, doing: Doing, seconds = Infinity): void {
  s.doing = doing;
  s.since = now;
  s.until = now + seconds;
}
export const over = ({ s, now }: Person): boolean => now >= s.until;
export const lasts = ({ s, now }: Person): number => now - s.since;

/** Tells the script Day something; before it has ever answered everybody hears it. */
export const toDay = ({ s, ctx }: Person, name: string, value: string | boolean = true): void => void ctx.messages.send(name, value, s.town === '' ? undefined : s.town);
