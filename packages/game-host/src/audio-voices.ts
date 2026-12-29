/**
 * Who gets a voice when there are more sounds than voices: the loudest where
 * the game is heard from. A new sound takes the quietest one's voice when it
 * is clearly louder; sounds about as loud leave each other alone (a burst of
 * shots at one distance does not cut itself off).
 */
import type { AudioBusName } from '@thirdlight/runtime';

import type { AudioContextLike, GainNodeLike, PlaySource } from './audio';
import type { AskedSound, HeardSound } from './audio-acoustics';

/** A script's sound, by its handle. */
export interface HandleVoice extends HeardSound {
  readonly handle: number;
  readonly assetId: string;
  readonly bus: AudioBusName;
  readonly stinger: boolean;
  loop: boolean;
  pitch: number;
  /** The volume the simulation has now (applied as is when a pending voice starts). */
  volume: number;
  fadeIn: number;
  source: PlaySource | null;
  gain: GainNodeLike | null;
  readonly entityId: string | null;
  /** The offset from the entity, or the world position. */
  readonly offset: readonly [number, number, number] | null;
  /** Where it is now (positional). */
  world: [number, number, number] | null;
  stopping: boolean;
  /** When its play command arrived (the owner's clock, ms) and how late it may start. */
  readonly askedAt: number;
  readonly maxLateMs: number;
  /** How late it started (ms). */
  lateMs: number;
  /** The context time it started (null: not yet); a loop that lost its voice plays on from there. */
  since: number | null;
  /** How often it lost its voice (each turn holds the file by a name of its own). */
  turn: number;
  /** A loop that waits because louder sounds have every voice. */
  waitsForVoice: boolean;
}

/** The playing sounds with a place, as the world is asked about them. */
export function askedVoices(voices: Iterable<HandleVoice>): AskedSound[] {
  return [...voices].flatMap((v) => (v.gain === null || v.world === null ? [] : [{ sound: v, at: v.world, gain: v.volume, ...(v.entityId !== null ? { of: v.entityId } : {}) }]));
}

/** A sound takes another's voice once the other is this share as loud, or less. */
const CLEARLY = 0.8;
/** The fade a sound that loses (or takes over) a voice goes with: short, and no click. */
export const VOICE_SWAP_SECONDS = 0.03;

/** Whether `level` is enough louder than `than` to take its voice. */
export function clearlyLouder(level: number, than: number): boolean {
  return level > 0 && than <= level * CLEARLY;
}

/** The quietest of `voices` that a new sound as loud as `level` may take the voice of (undefined: none). */
export function voiceToTake<T>(voices: Iterable<T>, levelOf: (v: T) => number, level: number): T | undefined {
  let quietest: T | undefined;
  let least = Infinity;
  for (const v of voices) {
    const l = levelOf(v);
    if (l >= least) continue;
    least = l;
    quietest = v;
  }
  return quietest !== undefined && clearlyLouder(level, least) ? quietest : undefined;
}

/** A gain glides to `to` (a context without a clock, or no time to: at once). */
export function ramp(g: GainNodeLike, to: number, seconds: number, ctx: AudioContextLike): void {
  const t = ctx.currentTime;
  if (t === undefined || g.gain.linearRampToValueAtTime === undefined || seconds <= 0) {
    g.gain.value = to;
    return;
  }
  g.gain.cancelScheduledValues?.(t);
  g.gain.setValueAtTime?.(g.gain.value, t);
  g.gain.linearRampToValueAtTime(to, t + seconds);
}

/** A voice another sound took over: silent within a moment, then out of the graph. */
export function fadeAway(ctx: AudioContextLike | null, source: PlaySource, gain: GainNodeLike, unwire: () => void, letGo: () => void): void {
  const gone = (): void => {
    source.onended = null;
    gain.disconnect?.();
    unwire();
    letGo();
  };
  source.onended = gone;
  try {
    if (ctx?.currentTime === undefined) {
      source.stop();
      gone();
      return;
    }
    ramp(gain, 0, VOICE_SWAP_SECONDS, ctx);
    source.stop(ctx.currentTime + VOICE_SWAP_SECONDS);
  } catch {
    gone();
  }
}

/** A parameter follows `to` with a time constant (a context without a clock: at once). */
export function glide(p: { value: number; setTargetAtTime?(v: number, t: number, c: number): void }, to: number, seconds: number, ctx: AudioContextLike): void {
  const t = ctx.currentTime;
  if (t === undefined || p.setTargetAtTime === undefined || seconds <= 0) p.value = to;
  else p.setTargetAtTime(to, t, seconds);
}
