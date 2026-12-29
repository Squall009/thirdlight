/**
 * The looping emitters (audio sources) by key: which of them play.
 *
 * Every source the scene asks for is kept with its place and gain; at most
 * {@link AUDIO_LOOP_VOICES} of them have a voice. While there are more, the
 * loudest where the game is heard from play and the rest wait without one:
 * each frame a waiting source louder than the quietest playing one takes its
 * voice over, with a short fade both ways. One that waited plays on where it
 * would be by now, so a tune is not begun again each time somebody comes
 * near.
 */
import type { AudioContextLike, AudioNodeLike, AudioSpatialLike, GainNodeLike, PlaySource } from './audio';
import { clearlyLouder, fadeAway, ramp, VOICE_SWAP_SECONDS } from './audio-voices';
import { UNHEARD, type AudioSpace, type PlacedSound } from './audio-space';

/** Audio sources that play at once: more wait, the quietest where the game is heard from first. */
export const AUDIO_LOOP_VOICES = 16;

/** A looping emitter's place and how it fades (a panned one). */
export interface LoopPlace extends PlacedSound {
  position: [number, number, number];
  spatial: AudioSpatialLike;
}

interface LiveLoop {
  readonly assetId: string;
  readonly source: PlaySource;
  readonly gain: GainNodeLike;
  /** The gain it was last told (its node may still be fading there). */
  target: number;
}

interface WantedLoop {
  assetId: string;
  gain: number;
  place: LoopPlace | null;
  live: LiveLoop | null;
  /** How often it lost its voice (each turn holds the file by a name of its own: the old one still fades). */
  turn: number;
  /** The context time its first voice started (null: none yet). */
  since: number | null;
}

export interface LoopVoicesConfig {
  readonly space: AudioSpace;
  /** The context sounds play in now (null: none yet, or not unlocked). */
  readonly context: () => AudioContextLike | null;
  /** A new source for a loop's file, held for `holder` (null: not ready, or it cannot be read). */
  readonly sourceFor: (ctx: AudioContextLike, assetId: string, holder: string) => PlaySource | null;
  /** Where the loops go. */
  readonly out: (ctx: AudioContextLike) => AudioNodeLike;
  readonly letGo: (holder: string) => void;
  readonly onStart: () => void;
}

/** A playing loop, as observations list it. */
export interface PlayingLoop {
  readonly key: string;
  readonly assetId: string;
  readonly source: PlaySource;
  readonly gain: GainNodeLike;
  readonly place: LoopPlace | null;
}

export class LoopVoices {
  private readonly wanted = new Map<string, WantedLoop>();
  private live = 0;

  constructor(private readonly config: LoopVoicesConfig) {}

  /** A loop at a gain (null: it stops); `at` where it is, for one that is panned. */
  set(key: string, assetId: string | null, gain: number, at?: { readonly position: readonly number[]; readonly spatial: AudioSpatialLike }): void {
    const before = this.wanted.get(key);
    if (assetId === null) {
      if (before === undefined) return;
      this.silence(key, before, false);
      this.wanted.delete(key);
      return;
    }
    const g = Math.max(0, Math.min(1, Number.isFinite(gain) ? gain : 0));
    const w: WantedLoop = before ?? { assetId, gain: g, place: null, live: null, turn: 0, since: null };
    if (before === undefined) this.wanted.set(key, w);
    if (w.assetId !== assetId) {
      this.silence(key, w, false);
      w.assetId = assetId;
      w.since = null;
    }
    w.gain = g;
    if (at !== undefined) this.place(w, at.position, at.spatial);
    if (w.live !== null) {
      if (w.live.target !== g) w.live.gain.gain.value = g;
      w.live.target = g;
    } else if (this.live < AUDIO_LOOP_VOICES) this.start(key, w, 0);
  }

  /** Once per frame, after the listener moved: the loudest have the voices. */
  choose(): void {
    if (this.wanted.size <= AUDIO_LOOP_VOICES) return;
    const ranked = [...this.wanted].map(([key, w]) => ({ key, w, level: this.levelOf(w) }));
    const waiting = ranked.filter((r) => r.w.live === null && r.level > 0).sort((a, b) => b.level - a.level);
    const playing = ranked.filter((r) => r.w.live !== null).sort((a, b) => a.level - b.level);
    for (const next of waiting) {
      if (this.live < AUDIO_LOOP_VOICES) {
        this.start(next.key, next.w, VOICE_SWAP_SECONDS);
        continue;
      }
      const quietest = playing[0];
      if (quietest === undefined || !clearlyLouder(next.level, quietest.level)) return;
      // The new one first: while its file is not ready the old one plays on.
      if (!this.start(next.key, next.w, VOICE_SWAP_SECONDS)) continue;
      playing.shift();
      this.silence(quietest.key, quietest.w, true);
    }
  }

  playing(): PlayingLoop[] {
    return [...this.wanted].flatMap(([key, w]) => (w.live === null ? [] : [{ key, assetId: w.assetId, source: w.live.source, gain: w.live.gain, place: w.place }]));
  }

  get playingCount(): number {
    return this.live;
  }

  /** The loops asked for that have no voice (their file is not ready, or louder ones have them all). */
  get waitingCount(): number {
    return this.wanted.size - this.live;
  }

  /** Whether a panned loop is asked for. */
  get placed(): boolean {
    for (const w of this.wanted.values()) if (w.place !== null) return true;
    return false;
  }

  stopAll(): void {
    for (const key of [...this.wanted.keys()]) this.set(key, null, 0);
  }

  private levelOf(w: WantedLoop): number {
    return w.gain * (w.place === null ? 1 : this.config.space.gainAt(w.place.spatial, w.place.position));
  }

  private place(w: WantedLoop, position: readonly number[], spatial: AudioSpatialLike): void {
    const at: [number, number, number] = [position[0] ?? 0, position[1] ?? 0, position[2] ?? 0];
    if (w.place === null) {
      w.place = { panner: null, by: UNHEARD, position: at, spatial };
      return;
    }
    w.place.position = at;
    w.place.spatial = spatial;
    this.config.space.put(w.place, at);
    if (w.place.panner !== null) this.config.space.fade(w.place.panner, spatial);
  }

  private start(key: string, w: WantedLoop, fade: number): boolean {
    const ctx = this.config.context();
    if (ctx === null) return false;
    const source = this.config.sourceFor(ctx, w.assetId, `loop:${key}/${w.turn}`);
    if (source === null) return false;
    source.loop = true;
    const gain = ctx.createGain();
    source.node.connect(gain);
    if (fade > 0) {
      gain.gain.value = 0;
      ramp(gain, w.gain, fade, ctx);
    } else gain.gain.value = w.gain;
    const panner = w.place === null ? null : this.config.space.pannerFor(w.place, ctx, w.place.spatial, w.place.position);
    if (panner !== null) gain.connect(panner);
    (panner ?? gain).connect(this.config.out(ctx));
    const now = ctx.currentTime ?? 0;
    source.start(w.since === null ? 0 : now - w.since);
    w.since ??= now;
    w.live = { assetId: w.assetId, source, gain, target: w.gain };
    this.live += 1;
    this.config.onStart();
    return true;
  }

  private silence(key: string, w: WantedLoop, swapped: boolean): void {
    const { live, place } = w;
    const panner = place?.panner ?? null;
    const holder = `loop:${key}/${w.turn}`;
    if (live === null) {
      this.config.letGo(holder);
      return;
    }
    w.turn += 1;
    w.live = null;
    if (place !== null) place.panner = null;
    this.live -= 1;
    const letGo = (): void => this.config.letGo(holder);
    if (swapped) {
      fadeAway(this.config.context(), live.source, live.gain, panner, letGo);
      return;
    }
    try {
      live.source.stop();
    } catch {
      // already stopped
    }
    live.gain.disconnect?.();
    panner?.disconnect?.();
    letGo();
  }
}
