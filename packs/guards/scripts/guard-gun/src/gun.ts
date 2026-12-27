/** What a gun keeps in mind, and what its files hand each other. */
import type { BehaviorContext, BehaviorPlayer } from '@thirdlight/runtime';

import { playersOf, tagged } from '@lib/guards';

export interface State {
  /** The character it belongs to, and the object below it (or itself) whose model holds it and moves. */
  who: string | null;
  body: string;
  rounds: number;
  /** When it can fire again, and until when it is being loaded (0: it is not). */
  next: number;
  loads: number;
  /** Until when the player keeps it up after a shot. */
  raised: number;
  /** Metres walked since the last step that was heard. */
  walked: number;
  /** When the player was last hit, and how much of that is still felt (0–1). */
  hurtAt: number;
  pain: number;
  /** When they are back on their feet (0: they are on them), and where they began. */
  over: number;
  start: readonly [number, number, number] | null;
  /** What the screen was told. */
  readonly told: Map<string, unknown>;
}
export const newState = (rounds: number): State => ({ who: null, body: '', rounds, next: 0, loads: 0, raised: 0, walked: 0, hurtAt: -100, pain: 0, over: 0, start: null, told: new Map() });

/** The gun, now, and whose it is. */
export interface Gun {
  readonly s: State;
  readonly ctx: BehaviorContext;
  readonly p: Record<string, any>;
  readonly player: BehaviorPlayer;
  readonly who: string;
  readonly now: number;
  readonly dt: number;
}

export const sounds = ({ ctx, who }: Gun, id: string, volume: number): number => ctx.audio.play(id, { entityId: who, volume, pitch: ctx.random.range(0.96, 1.04), refDistance: 6, maxDistance: 90 });
/** What the player's animator plays over how they stand and go, where it has such a thing. */
export const plays = ({ ctx, s }: Gun, clip: string): void => void ctx.animator(s.body)?.play(clip, 0.04, 1);
/** Its bullets do nothing to other players and to those on their side. */
export const friend = (ctx: BehaviorContext, id: string): boolean => playersOf(ctx).includes(id) || tagged(ctx, id, 'ally');
