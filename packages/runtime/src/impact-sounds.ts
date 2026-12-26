/**
 * What the physics bodies sound like when they are knocked: each body's own
 * `impactSound`, played where it hit, louder the harder it was.
 *
 * A pile that comes down knocks hundreds of times a second, and a game has a
 * few dozen voices for everything it plays. Of the bodies with the same sound
 * only the one the listener hears loudest starts it, one out of earshot
 * starts none, and the next starts once this one had time to be heard, unless
 * it drowns it.
 */
import { AUDIO_SPATIAL_DEFAULTS, distanceGain } from './audio-mixer';
import type { AudioPlayOptions, ImpactEventRecord } from './types-behavior';

/** How long (s) a sound is left alone before the same one starts again: thuds closer together blur into one anyway. */
const SOUND_GAP_SECONDS = 1 / 15;
/** One this much louder starts at once. */
const DROWNS = 1.5;

export interface ImpactSoundHost {
  readonly hz: number;
  /** The sound of a body's knocks (null: it has none, or is no body). */
  soundOf(entityId: string): { readonly assetId: string; readonly volume: number; readonly fullSpeed: number; readonly range: number } | null;
  /** Where the cameras are, one for each picture on the screen (none: no view yet, everything is heard). */
  listeners(): readonly (readonly number[])[];
  play(assetId: string, options: AudioPlayOptions): void;
}

interface Thud {
  readonly at: readonly [number, number, number];
  readonly volume: number;
  readonly range: number;
  /** How loud it reaches the nearest listener. */
  readonly heard: number;
}

export class ImpactSounds {
  /** The step each sound started in last, and how loud it was heard. */
  private readonly started = new Map<string, { step: number; heard: number }>();

  constructor(private readonly host: ImpactSoundHost) {}

  /** A run starts over. */
  reset(): void {
    this.started.clear();
  }

  /** The knocks of a step. */
  play(step: number, impacts: readonly ImpactEventRecord[]): void {
    const loudest = new Map<string, Thud>();
    const listeners = this.host.listeners();
    for (const e of impacts) {
      const s = this.host.soundOf(e.entity);
      if (s === null) continue;
      const volume = s.volume * Math.min(1, e.speed / s.fullSpeed);
      const far = listeners.length === 0 ? 0 : Math.min(...listeners.map((l) => Math.hypot(e.point[0] - l[0]!, e.point[1] - l[1]!, e.point[2] - l[2]!)));
      const heard = volume * distanceGain({ ...AUDIO_SPATIAL_DEFAULTS, maxDistance: s.range }, far);
      if (heard > (loudest.get(s.assetId)?.heard ?? 0)) loudest.set(s.assetId, { at: e.point, volume, range: s.range, heard });
    }
    for (const [assetId, t] of loudest) {
      const last = this.started.get(assetId);
      if (last !== undefined && step - last.step < SOUND_GAP_SECONDS * this.host.hz && t.heard < last.heard * DROWNS) continue;
      this.started.set(assetId, { step, heard: t.heard });
      this.host.play(assetId, { volume: t.volume, position: t.at, maxDistance: t.range });
    }
  }
}
