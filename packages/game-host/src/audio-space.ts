/**
 * Where the game's sounds are: the audio context's listener, and the panners
 * round it.
 *
 * There is one pair of speakers, however many players look at the screen, so
 * a sound comes out of it once. Where each player has a picture of their own,
 * a sound with a place is heard by the view it is nearest to, as loud and
 * from the side it has there. The context's one listener stands where the
 * first view looks from; what another view hears is put round it the way it
 * lies round that view.
 */
import { distanceGain, listenerPlace, listenerRelative, type SoundEar } from '@thirdlight/runtime';

import type { AudioContextLike, AudioObservation, AudioParamLike, AudioSpatialLike, AudioVoiceInfo, PannerNodeLike } from './audio';

/**
 * The panning model of every positional sound. Equal-power:
 * the same on every browser (HRTF's impulse responses differ per browser),
 * cheap enough for every voice at once, and right on speakers as well as
 * headphones.
 */
export const AUDIO_PANNING_MODEL = 'equalpower';

/** A view the game is heard from (`view`: the player's whose it is, as the simulation names it). */
export interface ListeningView {
  readonly view: string;
  readonly position: readonly number[];
  readonly rotation: readonly number[];
}

/** A sound with a place: its panner (null: it does not play, or the browser has none) and which of the views hears it. */
export interface PlacedSound {
  panner: PannerNodeLike | null;
  by: number;
}

/** A sound nobody heard yet. */
export const UNHEARD = -1;

/** Another view takes a sound over once it is nearer by this share of the distance: of two players side by side, one keeps it. */
const TAKES_OVER = 0.9;

export const r4 = (x: number): number => Math.round(x * 10000) / 10000;

function set(p: AudioParamLike | undefined, v: number): boolean {
  if (p === undefined) return false;
  p.value = v;
  return true;
}

export class AudioSpace {
  private views: readonly ListeningView[] = [];

  /** The views as they are now, the first player's first (none: they stay as they were). */
  listen(views: readonly ListeningView[], ctx: AudioContextLike | null): void {
    if (views.length > 0) this.views = views.map((v) => ({ view: v.view, position: [...v.position], rotation: [...v.rotation] }));
    const first = this.views[0];
    const l = ctx?.listener;
    if (views.length === 0 || first === undefined || l === undefined) return;
    const [px = 0, py = 0, pz = 0] = first.position;
    const [x = 0, y = 0, z = 0, w = 1] = first.rotation;
    // Forward = q·(0, 0, −1), up = q·(0, 1, 0) (a camera looks down −Z).
    const fx = -(2 * (x * z + w * y));
    const fy = -(2 * (y * z - w * x));
    const fz = -(1 - 2 * (x * x + y * y));
    const ux = 2 * (x * y - w * z);
    const uy = 1 - 2 * (x * x + z * z);
    const uz = 2 * (y * z + w * x);
    const placed = set(l.positionX, px) && set(l.positionY, py) && set(l.positionZ, pz);
    if (!placed) l.setPosition?.(px, py, pz);
    const turned = set(l.forwardX, fx) && set(l.forwardY, fy) && set(l.forwardZ, fz) && set(l.upX, ux) && set(l.upY, uy) && set(l.upZ, uz);
    if (!turned) l.setOrientation?.(fx, fy, fz, ux, uy, uz);
  }

  /** A sound's panner, made where it sounds (null: this browser has none). */
  pannerFor(s: PlacedSound, ctx: AudioContextLike, spatial: AudioSpatialLike, at: readonly number[]): PannerNodeLike | null {
    s.panner = ctx.createPanner?.() ?? null;
    if (s.panner === null) return null;
    s.panner.panningModel = AUDIO_PANNING_MODEL;
    this.fade(s.panner, spatial);
    this.put(s, at);
    return s.panner;
  }

  /** How a panner's sound fades with distance. */
  fade(p: PannerNodeLike, spatial: AudioSpatialLike): void {
    p.distanceModel = spatial.distanceModel;
    p.refDistance = spatial.refDistance;
    p.maxDistance = spatial.maxDistance;
    p.rolloffFactor = spatial.rolloff;
  }

  /** The sound is at `at` in the world (told in every frame: who hears it changes as the players move). */
  put(s: PlacedSound, at: readonly number[]): void {
    s.by = this.nearest(at, s.by);
    const p = s.panner;
    if (p === null) return;
    const [x, y, z] = this.round(at, s.by);
    if (!(set(p.positionX, x) && set(p.positionY, y) && set(p.positionZ, z))) p.setPosition?.(x, y, z);
  }

  /** The views the game is heard from, as the simulation is asked about them. */
  ears(): SoundEar[] {
    return this.views.map((v) => ({ view: v.view, at: [v.position[0] ?? 0, v.position[1] ?? 0, v.position[2] ?? 0] }));
  }

  /** How loud a sound at `at` is where it is heard best, by its distance (1 before there is a view). */
  gainAt(spatial: AudioSpatialLike, at: readonly number[]): number {
    if (this.views.length === 0) return 1;
    return distanceGain(spatial, Math.min(...this.views.map(({ position: p }) => Math.hypot(at[0]! - p[0]!, at[1]! - p[1]!, at[2]! - p[2]!))));
  }

  /** What an observation says of a sound's place: the pan and the distance gain its panner gives it (computed from the graph's parameters). */
  infoOf(s: PlacedSound, spatial: AudioSpatialLike, at: readonly [number, number, number]): Pick<AudioVoiceInfo, 'pan' | 'distanceGain' | 'distance' | 'position' | 'heardBy'> {
    const p = s.panner;
    const how: AudioSpatialLike = p === null ? spatial : { distanceModel: p.distanceModel as AudioSpatialLike['distanceModel'], refDistance: p.refDistance, maxDistance: p.maxDistance, rolloff: p.rolloffFactor };
    const there = p?.positionX === undefined || p.positionY === undefined || p.positionZ === undefined ? this.round(at, s.by) : [p.positionX.value, p.positionY.value, p.positionZ.value];
    const first = this.views[0];
    const rel = listenerRelative(first?.position ?? [0, 0, 0], first?.rotation ?? [0, 0, 0, 1], there);
    const by = this.views.length > 1 ? this.views[s.by]?.view : undefined;
    return { pan: r4(rel.pan), distanceGain: r4(distanceGain(how, rel.distance)), distance: r4(rel.distance), position: [r4(at[0]), r4(at[1]), r4(at[2])], ...(by !== undefined ? { heardBy: by } : {}) };
  }

  /** The views the game is heard from, as an observation has them (`listeners`: all of them, where there are several). */
  observe(): Pick<AudioObservation, 'listener' | 'listeners'> {
    const all = this.views.map((v) => ({
      view: v.view,
      position: [r4(v.position[0] ?? 0), r4(v.position[1] ?? 0), r4(v.position[2] ?? 0)] as const,
      rotation: [r4(v.rotation[0] ?? 0), r4(v.rotation[1] ?? 0), r4(v.rotation[2] ?? 0), r4(v.rotation[3] ?? 1)] as const,
    }));
    const [first] = all;
    return { listener: first === undefined ? null : { position: first.position, rotation: first.rotation }, ...(all.length > 1 ? { listeners: all } : {}) };
  }

  /** Which view hears a sound: the nearest, or who heard it last while that is about as near. */
  private nearest(at: readonly number[], last: number): number {
    if (this.views.length < 2) return 0;
    const far = this.views.map(({ position: p }) => Math.hypot(at[0]! - p[0]!, at[1]! - p[1]!, at[2]! - p[2]!));
    const near = far.indexOf(Math.min(...far));
    const before = far[last];
    return before !== undefined && before * TAKES_OVER <= far[near]! ? last : near;
  }

  /** A place as the context's listener has it, for the view that hears it. */
  private round(at: readonly number[], by: number): readonly [number, number, number] {
    const [first] = this.views;
    const who = this.views[by];
    if (first === undefined || who === undefined || who === first) return [at[0]!, at[1]!, at[2]!];
    return listenerPlace(first.position, first.rotation, listenerRelative(who.position, who.rotation, at).local);
  }
}
