/**
 * Whom somebody has noticed, as scripts see it (`ctx.senses`): objects with a
 * `senses` component. What it stands on: `senses.ts`.
 */

/** What somebody knows of somebody else. */
export interface SensedOther {
  /** Who it is. */
  readonly other: string;
  /** Whether it sees them now. */
  readonly seen: boolean;
  /**
   * How sure it is that they are there (0 to 1). At 1 it has noticed them. Less is a glimpse, or something it heard:
   * enough to look that way, or to go and see.
   */
  readonly sure: number;
  /** Where their feet are (world metres): now, as long as it sees them, else where it saw or heard them last. */
  readonly at: readonly [number, number, number];
  /** m: how tall they were when it saw them last (0: it never has). */
  readonly height: number;
  /** The point of them that shows best, or was the last that did (world metres): the head of somebody behind a low wall. */
  readonly point: readonly [number, number, number];
  /** m/s: how fast they went when it saw them last. */
  readonly velocity: readonly [number, number, number];
  /** s: how long ago it saw or heard them last, or was told of them (0: it sees them). */
  readonly since: number;
  /** How it came to know where they are. */
  readonly by: 'sight' | 'hearing' | 'told';
  /** How much of them shows (0 to 1). */
  readonly share: number;
}

/** Somebody noticed somebody, lost sight of them, or forgot them (in `ctx.events`, seen in the step after). */
export interface NoticeEventRecord {
  readonly type: 'noticed' | 'lost' | 'forgotten';
  /** Who noticed, lost or forgot. */
  readonly entity: string;
  /** Whom. */
  readonly other: string;
  /** Where their feet are as far as it knows (world metres). */
  readonly at: readonly [number, number, number];
  readonly stepIndex: number;
}

/** Somebody heard a noise (in `ctx.events`, seen in the step after). */
export interface HeardEventRecord {
  readonly type: 'heard';
  /** Who heard it. */
  readonly entity: string;
  /** Who made it ('': nobody in particular). */
  readonly other: string;
  /** Where it came from (world metres). */
  readonly at: readonly [number, number, number];
  /** What it was, as whoever made it called it. */
  readonly name: string;
  readonly stepIndex: number;
}

/**
 * Those who notice others by themselves (the `senses` component): whom they
 * see and how sure they are, what they hear, and where they saw or heard
 * somebody last. `ctx.events` has `noticed` when one comes to see somebody
 * and is sure of it, `lost` when they are out of sight, `forgotten` when one
 * has not seen or heard them for as long as one remembers, and `heard` for a
 * noise. What they do then is up to your scripts.
 *
 * Whoever looks out does so ten times a second. Every call answers false or
 * null for an object without the component.
 */
export interface BehaviorSenses {
  /**
   * Whom somebody has on their mind most (null: nobody): the nearest of those it sees and has noticed, else whom it
   * noticed and saw or heard last, else whom it is surest of.
   * @graphNode Whom somebody has noticed
   * @graphPure
   */
  best(entityId: string): SensedOther | null;
  /**
   * What somebody knows of one other (null: nothing).
   * @graphNode What somebody knows of another
   * @graphPure
   */
  of(entityId: string, other: string): SensedOther | null;
  /**
   * All it knows of, in the order `best` goes by.
   * @graphNode skip a list of objects, which a graph output cannot take yet
   */
  all(entityId: string): readonly SensedOther[];
  /**
   * Somebody or something makes a noise at a point (world metres), which carries `reach` metres: who has the component
   * and is nearer hears it, one with sharp ears from further away. Walls take half of that, unless one sees where it
   * comes from. `name` says what it was (at most 64 characters), `from` who made it: whoever looks out for them knows
   * then where they are, without being sure.
   * @graphNode Make a noise
   */
  noise(at: readonly [number, number, number], reach: number, name?: string, from?: string): boolean;
  /**
   * Somebody is told of somebody: where they are (their place now when `at` is absent), and how sure that is (0 to 1,
   * default 1). A guard who has noticed somebody tells the others.
   * @graphNode Tell of somebody
   */
  tell(entityId: string, other: string, at?: readonly [number, number, number] | null, sure?: number): boolean;
  /**
   * Somebody forgets somebody, or everybody. No event tells of it.
   * @graphNode Forget somebody
   */
  forget(entityId: string, other?: string): boolean;
  /**
   * Somebody looks at a point (world metres), as far as they turn their head (75° to each side), until they are told to
   * look at another one; without a point they look where they face again. Their model does not turn its head by itself:
   * an animator's look-at does.
   * @graphNode Look at a point
   */
  look(entityId: string, at?: readonly [number, number, number] | null): boolean;
  /**
   * Any object, with the component or not, is so tall just now (m; without a height as tall as its body again): who
   * crouches or lies shows less of themselves, and sees from lower down. A player's height is known by itself.
   * @graphNode Be as tall as
   */
  crouch(entityId: string, height?: number | null): boolean;
  /**
   * How easily any object is noticed (0 to 10, 1 at first): in the dark or in a bush less, in a bright light more. At 0
   * nobody sees it.
   * @graphNode Be easy to notice
   */
  visible(entityId: string, ease: number): boolean;
}
