/**
 * The echo of the places the game is heard from: four rooms the audio graph
 * rings with, and how much of each a listener's place gets.
 *
 * A room is an impulse response in a convolver (made here, no file): a
 * small, a middle and a large one, and a street, whose few far walls answer
 * one by one. A place between two of them gets some of both, so an echo
 * grows and shrinks as the listener walks and nothing is ever switched. The
 * rooms are shared by every sound; each view has its own mix into them.
 *
 *   a sound → its share → (view, bus) → low-pass → rooms' shares → 4 convolvers → out
 *
 * The low-pass is the walls': tiles answer brightly, wood and snow dully.
 */
import type { AudioBusName, RoomEcho } from '@thirdlight/runtime';

import type { AudioContextLike, AudioNodeLike, GainNodeLike } from './audio';
import { MUFFLE_Q, type BiquadFilterLike } from './audio-buses';
import { glide } from './audio-voices';

/** What the echo needs of a context beside the owner's nodes. */
export interface EchoContext extends AudioContextLike {
  readonly sampleRate?: number;
  createBiquadFilter?(): BiquadFilterLike;
  createConvolver?(): AudioNodeLike & { buffer: unknown; normalize?: boolean };
  createBuffer?(channels: number, length: number, sampleRate: number): { getChannelData(channel: number): Float32Array };
}

/** The rooms, small to large (seconds until each is gone), and the street last. */
const ROOMS = [
  { seconds: 0.4, first: 0.004, dull: 0.25 },
  { seconds: 1.2, first: 0.011, dull: 0.35 },
  { seconds: 3.2, first: 0.028, dull: 0.45 },
] as const;
const STREET = { seconds: 1.4, first: 0.055, dull: 0.7 } as const;
export const ECHO_ROOMS = ROOMS.length + 1;

/** How enclosed a place is where it begins to sound like a room, and where it wholly does. */
const ROOM_FROM = 0.66;
const ROOM_AT = 0.82;
/** A street's answers are few: this much louder each. */
const STREET_LOUDER = 1.6;
/** The cutoffs (Hz) of the softest and the hardest walls' echoes. */
const SOFT_HZ = 1200;
const HARD_HZ = 16000;
/** s: how fast an echo follows the listener from one place into the next (time constant). */
const FOLLOW = 0.15;

/** Up to which note (Hz) walls this hard answer. */
export function echoTone(hard: number): number {
  return SOFT_HZ * (HARD_HZ / SOFT_HZ) ** Math.max(0, Math.min(1, hard));
}

/** How much of each room (the street last) a place gets: the shares' powers add up to its level's. */
export function echoShares(room: RoomEcho): readonly number[] {
  const x = Math.max(0, Math.min(1, (room.enclosed - ROOM_FROM) / (ROOM_AT - ROOM_FROM)));
  const inside = x * x * (3 - 2 * x);
  const out = [0, 0, 0, room.level * Math.sqrt(1 - inside) * STREET_LOUDER];
  const within = room.level * Math.sqrt(inside);
  // Between two rooms by the ratio of their lengths, as one hears it.
  const s = Math.max(ROOMS[0].seconds, Math.min(ROOMS[2].seconds, room.seconds));
  const k = s < ROOMS[1].seconds ? 0 : 1;
  const between = Math.log(s / ROOMS[k]!.seconds) / Math.log(ROOMS[k + 1]!.seconds / ROOMS[k]!.seconds);
  out[k] = within * Math.sqrt(1 - between);
  out[k + 1] = within * Math.sqrt(between);
  return out;
}

/**
 * One channel of a room's impulse response: its first walls one by one, then
 * noise that dies away (60 dB in `seconds`), the high notes first. It holds
 * as much energy as the sound itself, whatever its length: a place's level
 * alone says how loud its echo is. The same in every play.
 */
export function impulse(which: number, channel: number, rate: number): Float32Array {
  const street = which >= ROOMS.length;
  const { seconds, first, dull } = street ? STREET : ROOMS[which]!;
  const out = new Float32Array(Math.ceil(seconds * rate));
  let seed = 0x9e3779b9 ^ ((which * 2 + channel + 1) * 0x01000193);
  const random = (): number => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 0x80000000 - 1;
  };
  const falls = Math.log(1000) / seconds;
  const starts = Math.floor(first * rate);
  // The diffuse part of a street is what little comes back from everywhere.
  const diffuse = street ? 0.12 : 0.5;
  let low = 0;
  for (let i = starts; i < out.length; i += 1) {
    const t = i / rate;
    const fades = Math.exp(-falls * t);
    // A low-pass that closes as time goes on: air and walls take the high notes first.
    const keep = dull + (1 - dull) * 0.6 * Math.min(1, t / seconds);
    low += (random() - low) * (1 - keep);
    out[i] = low * fades * diffuse;
  }
  const walls = street ? 7 : 9;
  for (let w = 0; w < walls; w += 1) {
    const t = first * (1 + w * (street ? 0.62 : 0.8) + (random() + 1) * 0.3);
    const at = Math.floor(t * rate);
    // A few samples wide: a wall is no mirror.
    for (let k = 0; k < 24 && at + k < out.length; k += 1) out[at + k]! += Math.exp(-falls * t) * (1 - k / 24) * (w % 2 === channel ? 0.5 : 0.35) * (random() > 0 ? 1 : -1);
  }
  const loud = Math.sqrt(out.reduce((sum, v) => sum + v * v, 0));
  for (let i = starts; i < out.length; i += 1) out[i]! /= loud;
  return out;
}

interface EchoInput {
  readonly node: GainNodeLike;
  readonly tone: BiquadFilterLike | null;
  readonly shares: readonly GainNodeLike[];
}

export class EchoRooms {
  private readonly convolvers: (AudioNodeLike & { buffer: unknown; normalize?: boolean })[] = [];
  private readonly inputs = new Map<string, EchoInput>();
  private readonly rooms = new Map<number, RoomEcho>();
  private built = 0;

  constructor(
    private readonly ctx: EchoContext,
    private readonly out: AudioNodeLike,
    private readonly busGain: (bus: AudioBusName) => number,
  ) {
    if (ctx.createConvolver === undefined || ctx.createBuffer === undefined) return;
    for (let i = 0; i < ECHO_ROOMS; i += 1) {
      const c = ctx.createConvolver();
      // The rooms' responses are as loud as they are to be; browsers would each scale them their own way.
      c.normalize = false;
      c.connect(out);
      this.convolvers.push(c);
    }
  }

  /** Once per frame: one room is made a frame (each takes a few milliseconds), the street and the small one first. */
  build(): void {
    const which = [3, 0, 1, 2][this.built];
    const c = which === undefined ? undefined : this.convolvers[which];
    if (which === undefined || c === undefined) return;
    this.built += 1;
    const rate = this.ctx.sampleRate ?? 48000;
    const [left, right] = [impulse(which, 0, rate), impulse(which, 1, rate)];
    const buffer = this.ctx.createBuffer!(2, left.length, rate);
    buffer.getChannelData(0).set(left);
    buffer.getChannelData(1).set(right);
    c.buffer = buffer;
  }

  /** Where a sound on `bus` heard by view `by` goes for its echo (null: this browser has none). */
  input(by: number, bus: AudioBusName): GainNodeLike | null {
    if (this.convolvers.length === 0) return null;
    const key = `${by}/${bus}`;
    const had = this.inputs.get(key);
    if (had !== undefined) return had.node;
    const node = this.ctx.createGain();
    node.gain.value = this.busGain(bus);
    const room = this.rooms.get(by) ?? { seconds: 0, level: 0, enclosed: 0, hard: 0 };
    const now = echoShares(room);
    const tone = this.ctx.createBiquadFilter?.() ?? null;
    if (tone !== null) {
      tone.type = 'lowpass';
      tone.Q.value = MUFFLE_Q;
      tone.frequency.value = echoTone(room.hard);
      node.connect(tone);
    }
    const shares = this.convolvers.map((c, i) => {
      const g = this.ctx.createGain();
      g.gain.value = now[i]!;
      (tone ?? node).connect(g);
      g.connect(c);
      return g;
    });
    this.inputs.set(key, { node, tone, shares });
    return node;
  }

  /** The place view `by` is in now. */
  setRoom(by: number, room: RoomEcho): void {
    const shares = echoShares(room);
    const before = this.rooms.get(by);
    this.rooms.set(by, room);
    if (before !== undefined && Math.abs(before.hard - room.hard) < 0.01 && echoShares(before).every((v, i) => Math.abs(v - shares[i]!) < 1e-4)) return;
    for (const [key, { tone, shares: nodes }] of this.inputs) {
      if (!key.startsWith(`${by}/`)) continue;
      if (tone !== null) glide(tone.frequency, echoTone(room.hard), FOLLOW, this.ctx);
      for (const [i, g] of nodes.entries()) glide(g.gain, shares[i]!, FOLLOW, this.ctx);
    }
  }

  /** A bus's volume changed: its echo is as loud as its sounds. */
  setBus(bus: AudioBusName, seconds: number): void {
    for (const [key, { node }] of this.inputs) if (key.endsWith(`/${bus}`)) glide(node.gain, this.busGain(bus), seconds / 3, this.ctx);
  }

  roomOf(by: number): RoomEcho | null {
    return this.rooms.get(by) ?? null;
  }
}
