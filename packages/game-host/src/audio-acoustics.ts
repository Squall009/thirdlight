/**
 * What the world does to each sound that plays: walls between it and the
 * listener make it quieter and duller, the place the listener is in echoes
 * it.
 *
 *   gain → [low-pass → loss] → panner → bus
 *                                  └→ its share → the echo (audio-echo.ts)
 *
 * What the walls and the place do is the simulation's to say (it has the
 * world): a script's sound comes with it as it starts, and while sounds play
 * it is asked about a few of them a frame, in turn, one question at a time.
 * An answer moves a sound's filter over a moment: nothing clicks as somebody
 * passes a doorway.
 */
import type { AudioBusName, HearAnswer, HearAsk, RoomEcho } from '@thirdlight/runtime';

import type { AudioContextLike, AudioNodeLike, AudioSpatialLike, GainNodeLike } from './audio';
import { MUFFLE_OPEN_HZ, MUFFLE_Q, type BiquadFilterLike } from './audio-buses';
import { EchoRooms, type EchoContext } from './audio-echo';
import { r4, type AudioSpace, type PlacedSound } from './audio-space';
import { glide } from './audio-voices';

/** Sounds asked about per question: at 60 frames a second each of 32 is asked about some four times a second, each of eight every fourth frame. */
export const ASKED_AT_ONCE = 2;
/** While nothing sounds only the place is asked about, every so many frames: a shot's echo has to be right as it goes off. */
const IDLE_FRAMES = 3;
/** dB a sound nothing of which should come through is quieter: what is left is felt more than heard. */
const LOSS_DB = 16;
/** The cutoff of such a sound (Hz). */
const CLOSED_HZ = 300;
/** s: how fast a sound follows what comes between (time constant). */
const FOLLOW = 0.06;
/** A change of a share this small is none: nothing is moved for it. */
const SAME = 0.005;
/** A sound quieter than this is not asked about. */
const HEARD = 0.001;

/** How loud a sound `muffled` so much is still (its gain) and up to which note (Hz). */
export function muffledSettings(muffled: number): { readonly gain: number; readonly frequency: number } {
  const m = Math.max(0, Math.min(1, muffled));
  return { gain: 10 ** ((-LOSS_DB * m) / 20), frequency: MUFFLE_OPEN_HZ * (CLOSED_HZ / MUFFLE_OPEN_HZ) ** m };
}

/** A sound's part of the graph past its gain. */
interface SoundWay {
  readonly filter: BiquadFilterLike | null;
  readonly loss: GainNodeLike | null;
  readonly send: GainNodeLike | null;
  readonly bus: AudioBusName;
  /** The view whose place echoes it now. */
  by: number;
}

/** A sound as the world has it. */
export interface HeardSound extends PlacedSound {
  way: SoundWay | null;
  /** How it fades with distance (null: it has no place). */
  spatial: AudioSpatialLike | null;
  /** Always this muffled (undefined: by what is in between). */
  muffle?: number | undefined;
  /** How much of it echoes (undefined: 1 with a place, else 0). */
  echo?: number | undefined;
  /** How muffled it is (null: not known yet). */
  muffled: number | null;
}

/** A playing sound to ask about: where it is, how loud, and which object it comes from. */
export interface AskedSound {
  readonly sound: HeardSound;
  readonly at: readonly number[];
  readonly gain: number;
  readonly of?: string;
}

export type Hear = (ask: HearAsk) => HearAnswer | null | Promise<HearAnswer | null>;

export class Acoustics {
  private echo: EchoRooms | null = null;
  private waiting = false;
  /** The world muffles and echoes here (null: not asked yet). */
  private on: boolean | null = null;
  private idle = 0;
  private readonly asked = new Set<HeardSound>();

  constructor(
    private readonly space: AudioSpace,
    /** Where echoes go, and a bus's volume. */
    private readonly mix: { readonly echoOut: () => AudioNodeLike; readonly busGain: (bus: AudioBusName) => number },
  ) {}

  /** Put a sound's gain into the graph, at `at` (null: it has no place), and on to `bus`. */
  wire(ctx: AudioContextLike & { createBiquadFilter?(): BiquadFilterLike }, s: HeardSound, gain: GainNodeLike, busName: AudioBusName, bus: AudioNodeLike, at: readonly number[] | null): void {
    let out: AudioNodeLike = gain;
    let filter: BiquadFilterLike | null = null;
    let loss: GainNodeLike | null = null;
    const placed = s.spatial !== null && at !== null;
    // What is not known yet is behind a wall until the answer comes: better a moment too quiet than a fire through a wall.
    if (s.muffle !== undefined) s.muffled = s.muffle;
    const m = s.muffled ?? (this.on === false ? 0 : 1);
    if (placed && (m > 0 || this.on !== false) && s.muffle !== 0) {
      filter = ctx.createBiquadFilter?.() ?? null;
      if (filter !== null) {
        const set = muffledSettings(m);
        filter.type = 'lowpass';
        filter.frequency.value = set.frequency;
        filter.Q.value = MUFFLE_Q;
        loss = ctx.createGain();
        loss.gain.value = set.gain;
        out.connect(filter);
        filter.connect(loss);
        out = loss;
      }
    }
    if (placed) {
      const panner = this.space.pannerFor(s, ctx, s.spatial!, at);
      if (panner !== null) {
        out.connect(panner);
        out = panner;
      }
    }
    out.connect(bus);
    const by = Math.max(0, s.by);
    let send: GainNodeLike | null = null;
    const share = s.echo ?? (placed ? 1 : 0);
    const input = share > 0 && this.on !== false ? this.rooms(ctx).input(by, busName) : null;
    if (input !== null) {
      send = ctx.createGain();
      send.gain.value = share;
      out.connect(send);
      send.connect(input);
    }
    s.way = { filter, loss, send, bus: busName, by };
  }

  /** Take a sound's part out of the graph, now or when the returned call is made (after its fade). */
  unwire(s: HeardSound): () => void {
    const { way, panner } = s;
    s.way = null;
    s.panner = null;
    return () => {
      way?.filter?.disconnect?.();
      way?.loss?.disconnect?.();
      way?.send?.disconnect?.();
      panner?.disconnect?.();
    };
  }

  /** Once per frame, after the sounds were placed: who hears each, and the next question (`used`: the game plays sounds with a place). */
  frame(ctx: AudioContextLike | null, playing: readonly AskedSound[], hear: Hear | null, used: boolean): void {
    if (ctx === null) return;
    for (const { sound: s } of playing) this.follow(ctx, s);
    if (this.on === true) this.echo?.build();
    if (this.waiting || this.on === false) return;
    if (hear === null) return this.answered(ctx, playing.map((p) => p.sound), null);
    const open = playing.filter((p) => p.sound.way?.filter != null && p.sound.muffle === undefined && p.gain * (p.sound.spatial === null ? 1 : this.space.gainAt(p.sound.spatial, p.at)) > HEARD);
    if (open.length === 0 && (!used || (this.idle = (this.idle + 1) % IDLE_FRAMES) !== 0)) return;
    // Those not known first, then whose turn it is.
    let next = [...open.filter((p) => p.sound.muffled === null), ...open.filter((p) => p.sound.muffled !== null && !this.asked.has(p.sound))];
    if (next.length < Math.min(ASKED_AT_ONCE, open.length)) {
      this.asked.clear();
      next = [...next, ...open.filter((p) => !next.includes(p))];
    }
    const batch = next.slice(0, ASKED_AT_ONCE);
    const ears = this.space.ears();
    if (ears.length === 0) return;
    for (const p of batch) this.asked.add(p.sound);
    const answer = hear({ ears, sounds: batch.map((p) => ({ at: [p.at[0]!, p.at[1]!, p.at[2]!] as const, ear: Math.max(0, p.sound.by), ...(p.of !== undefined ? { of: p.of } : {}) })) });
    const told = (a: HearAnswer | null): void => this.answered(ctx, batch.map((p) => p.sound), a);
    if (!(answer instanceof Promise)) return told(answer);
    this.waiting = true;
    void answer.then(
      (a) => {
        this.waiting = false;
        told(a);
      },
      () => {
        this.waiting = false;
      },
    );
  }

  /** A bus's volume changed over `seconds`. */
  busChanged(bus: AudioBusName, seconds: number): void {
    this.echo?.setBus(bus, seconds);
  }

  /** The echo of the place the first view is in, for the audio observation (absent: not known). */
  observe(): { readonly room?: RoomEcho } {
    const room = this.echo?.roomOf(0) ?? null;
    return room === null ? {} : { room: { seconds: r4(room.seconds), level: r4(room.level), enclosed: r4(room.enclosed), hard: r4(room.hard) } };
  }

  private rooms(ctx: AudioContextLike): EchoRooms {
    return (this.echo ??= new EchoRooms(ctx as EchoContext, this.mix.echoOut(), this.mix.busGain));
  }

  /** Another view hears a sound: that one's place echoes it. */
  private follow(ctx: AudioContextLike, s: HeardSound): void {
    const { way } = s;
    const by = Math.max(0, s.by);
    if (way?.send == null || way.by === by) return;
    way.by = by;
    way.send.disconnect?.();
    const input = this.rooms(ctx).input(by, way.bus);
    if (input !== null) way.send.connect(input);
  }

  private answered(ctx: AudioContextLike, sounds: readonly HeardSound[], a: HearAnswer | null): void {
    this.on = a !== null;
    for (const [i, s] of sounds.entries()) {
      const muffled = a?.muffled[i] ?? 0;
      const same = s.muffled !== null && Math.abs(s.muffled - muffled) < SAME;
      s.muffled = muffled;
      if (same || s.way?.filter == null || s.way.loss === null) continue;
      const set = muffledSettings(muffled);
      glide(s.way.filter.frequency, set.frequency, FOLLOW, ctx);
      glide(s.way.loss.gain, set.gain, FOLLOW, ctx);
    }
    if (a !== null) for (const [by, room] of a.rooms.entries()) this.rooms(ctx).setRoom(by, room);
  }
}
