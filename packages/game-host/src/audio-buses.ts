/**
 * The audio owner's mixer graph: the buses (master, music, sfx, ui,
 * voice), the music duck, and the listener's first filter: a low-pass on the
 * sfx and voice buses that muffles them while the listener is in a fluid
 * (music and the menu sounds are not heard from where the camera is).
 *
 *   music tracks → duck → music ─┐
 *   sfx voices → sfx → low-pass ─┤
 *   voice lines → voice → low-pass ┼→ master → destination
 *   ui sounds → ui ──────────────┘
 *
 * The filter's settings are a decision of the listener's state alone
 * ({@link muffleSettings}): out of every fluid it passes everything (its
 * cutoff at the top of hearing); in one, its cutoff falls with the fluid's
 * `underwater.muffle` on a log scale. A context without filters (an old
 * browser's, a test's) plays unfiltered.
 */
import type { AudioContextLike, AudioNodeLike, GainNodeLike } from './audio';

/** The cutoff that passes everything (Hz): the top of hearing. */
export const MUFFLE_OPEN_HZ = 20000;
/** The cutoff at a muffle of 1 (Hz): a voice heard through a wall of water, its words gone. */
export const MUFFLE_CLOSED_HZ = 250;
/** The filter's resonance: Butterworth's (flat to the cutoff, no peak). */
export const MUFFLE_Q = Math.SQRT1_2;
/** How quickly the cutoff follows the listener in and out of a fluid (seconds, the time constant): no click at the surface. */
export const MUFFLE_SECONDS = 0.05;

/** A Web Audio BiquadFilterNode as the owner drives it. */
export interface BiquadFilterLike extends AudioNodeLike {
  type: string;
  readonly frequency: { value: number; setTargetAtTime?(v: number, t: number, c: number): void };
  readonly Q: { value: number };
}

/** The filter's settings for the listener: `muffle` its fluid's (0 … 1), null out of every fluid. */
export function muffleSettings(muffle: number | null): { readonly frequency: number; readonly q: number; readonly muffled: boolean } {
  if (muffle === null || !(muffle > 0)) return { frequency: MUFFLE_OPEN_HZ, q: MUFFLE_Q, muffled: false };
  const m = Math.min(1, muffle);
  return { frequency: MUFFLE_OPEN_HZ * (MUFFLE_CLOSED_HZ / MUFFLE_OPEN_HZ) ** m, q: MUFFLE_Q, muffled: true };
}

/** The buses' starting gains and the music duck's level. */
export interface BusGains {
  readonly master: number;
  readonly music: number;
  readonly sfx: number;
  readonly ui: number;
  readonly voice: number;
  readonly duck: number;
}

/** The mixer graph made in a context: its buses, the music duck, and the listener's muffle (set as the listener moves). */
export interface MixerGraph {
  readonly buses: Record<'master' | 'music' | 'sfx' | 'ui' | 'voice', GainNodeLike>;
  readonly duck: GainNodeLike;
  /** The low-passes on the sfx and voice buses (empty: the context makes no filter). */
  readonly filters: readonly BiquadFilterLike[];
  /** The listener's fluid's muffle from now on (null: in none), gliding over {@link MUFFLE_SECONDS}. */
  setMuffle(muffle: number | null): void;
}

/** Makes the mixer graph in `ctx` with `gains`, the listener's muffle starting at `muffle`. */
export function makeMixerGraph(ctx: AudioContextLike & { createBiquadFilter?(): BiquadFilterLike }, gains: BusGains, muffle: number | null): MixerGraph {
  const master = ctx.createGain();
  const music = ctx.createGain();
  const sfx = ctx.createGain();
  const ui = ctx.createGain();
  const voice = ctx.createGain();
  master.gain.value = gains.master;
  music.gain.value = gains.music;
  sfx.gain.value = gains.sfx;
  ui.gain.value = gains.ui;
  voice.gain.value = gains.voice;
  const filters: BiquadFilterLike[] = [];
  const start = muffleSettings(muffle);
  for (const bus of [sfx, voice]) {
    const f = ctx.createBiquadFilter?.();
    if (f === undefined) {
      bus.connect(master);
      continue;
    }
    f.type = 'lowpass';
    f.frequency.value = start.frequency;
    f.Q.value = start.q;
    bus.connect(f);
    f.connect(master);
    filters.push(f);
  }
  music.connect(master);
  ui.connect(master);
  master.connect(ctx.destination);
  const duck = ctx.createGain();
  duck.gain.value = gains.duck;
  duck.connect(music);
  return {
    buses: { master, music, sfx, ui, voice },
    duck,
    filters,
    setMuffle(m) {
      const s = muffleSettings(m);
      const t = ctx.currentTime;
      for (const f of filters) {
        if (t !== undefined && f.frequency.setTargetAtTime !== undefined) f.frequency.setTargetAtTime(s.frequency, t, MUFFLE_SECONDS);
        else f.frequency.value = s.frequency;
        f.Q.value = s.q;
      }
    },
  };
}
