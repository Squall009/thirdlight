/**
 * Sending somebody to a place, as scripts see it (`ctx.walker`): objects with
 * a `walker` component. What it stands on: `walkers.ts`.
 */
import type { NavAvoid } from './nav-api';

/**
 * `idle`: nobody sent it anywhere (or it was told to stop). `walking`: it is
 * on its way, or its way is being looked for. `arrived`: it is where it was
 * sent. `blocked`: it does not get there, stands as near as it got, and tries
 * again now and then.
 */
export type WalkStatus = 'idle' | 'walking' | 'arrived' | 'blocked';
export const WALK_STATUSES: readonly WalkStatus[] = ['idle', 'walking', 'arrived', 'blocked'];

/** What a walker does (`ctx.walker.get`). */
export interface WalkerState {
  readonly status: WalkStatus;
  /** m/s: how fast it walks now. */
  readonly speed: number;
  /** m: how far it still is along its way (null: it is on none, or its way is being looked for). */
  readonly left: number | null;
  /** Where it was sent last (null: nowhere). */
  readonly to: readonly [number, number, number] | null;
}

/** A walker got where it was sent, or finds no way there (in `ctx.events`, seen in the step after). */
export interface WalkEventRecord {
  readonly type: 'arrived' | 'blocked';
  /** The walker. */
  readonly entity: string;
  readonly stepIndex: number;
}

/**
 * Walkers: objects that go to places by themselves (the `walker` component).
 * One is sent somewhere once; it finds the way round walls, through doors and
 * up stairs, goes round those who stand and walk there, and looks for another
 * way when a door shuts before it. Every call answers false for an object
 * that is none.
 */
export interface BehaviorWalker {
  /**
   * Sends a walker to a point (world metres; the floor under it, down to 2 m, is meant). `speed` (m/s): its own when
   * absent. `within` (m, default 0.1): this near is near enough. When it is there `ctx.events` has `arrived`, when
   * there is no way there `blocked`.
   *
   * Sent again to a place that moves (who it follows), it changes its way as it goes: a script may do so every step.
   * A patrol of its own stops; `ctx.patrol.setActive(entityId, true)` takes it up again.
   * @graphNode Walk to
   */
  go(entityId: string, to: readonly [number, number, number], speed?: number, within?: number): boolean;
  /**
   * A walker stops where it is, and its patrol too.
   * @graphNode Stop walking
   */
  stop(entityId: string): boolean;
  /**
   * A walker faces a point (world metres), standing or walking, until it is told to face something else: call it every
   * step for something that moves. Without a point it faces where it goes again, and stays as it is while it stands.
   * @graphNode Face a point
   */
  face(entityId: string, at?: readonly [number, number, number] | null): boolean;
  /**
   * Ground a walker rather goes round from its next way on (at most 8 rounds, as for `ctx.nav.findPath`; an empty list:
   * none): where a fight is, or in front of who is on guard.
   * @graphNode skip a round is an object, which a graph input cannot take yet
   */
  avoid(entityId: string, rounds: readonly NavAvoid[]): boolean;
  /**
   * What a walker does now (null: the object is none).
   * @graphNode Walker state
   * @graphPure
   */
  get(entityId: string): WalkerState | null;
}
