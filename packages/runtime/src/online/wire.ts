/**
 * The bytes of an online game's messages: a writer that grows and a reader
 * that never reads past its end.
 *
 * Whole numbers take as many bytes as they need (7 bits a byte), lengths are
 * kept in 1/512 m and turns in four bytes (the three smaller parts of the
 * quaternion, ten bits each), which is finer than a screen shows. Everything
 * is little endian. A reader throws `WireError` on bytes that are not a
 * message: the session closes the connection they came from.
 */
import { utf8Decode, utf8Encode } from '@thirdlight/shared';

/** Steps a metre in a position on the wire. */
export const WIRE_STEPS_PER_METRE = 512;
/** The furthest a position on the wire goes (m); a coordinate past it is written as this one. */
const FAR_M = 2 ** 40;
const TURN_MAX = Math.SQRT1_2;
const TURN_STEPS = 1023;

/** A length or coordinate (m) in whole steps of the wire. */
export function toSteps(metres: number): number {
  return Math.round(Math.max(-FAR_M, Math.min(FAR_M, metres)) * WIRE_STEPS_PER_METRE) || 0;
}

/** A rotation (a unit quaternion x, y, z, w) in 32 bits. */
export function packTurn(q: ArrayLike<number>): number {
  let big = 0;
  for (let i = 1; i < 4; i += 1) if (Math.abs(q[i]!) > Math.abs(q[big]!)) big = i;
  // q and -q are one turn: the part left out is the positive one.
  const sign = q[big]! < 0 ? -1 : 1;
  let packed = big;
  for (let i = 0; i < 4; i += 1) {
    if (i === big) continue;
    const part = Math.max(-TURN_MAX, Math.min(TURN_MAX, q[i]! * sign));
    packed = packed * 1024 + Math.round(((part + TURN_MAX) / (2 * TURN_MAX)) * TURN_STEPS);
  }
  return packed;
}

/** The rotation in `packTurn`'s 32 bits, into `out`. */
export function unpackTurn(packed: number, out: number[] | Float64Array): void {
  const big = Math.floor(packed / 2 ** 30);
  let rest = packed;
  let sum = 0;
  for (let i = 3; i >= 0; i -= 1) {
    if (i === big) continue;
    const v = ((rest % 1024) / TURN_STEPS) * 2 * TURN_MAX - TURN_MAX;
    rest = Math.floor(rest / 1024);
    out[i] = v;
    sum += v * v;
  }
  out[big] = Math.sqrt(Math.max(0, 1 - sum));
}

export class WireError extends Error {}

export class WireWriter {
  private bytes: Uint8Array;
  private view: DataView;
  private at = 0;

  constructor(capacity = 1024) {
    this.bytes = new Uint8Array(capacity);
    this.view = new DataView(this.bytes.buffer);
  }

  /** Bytes written so far. */
  get length(): number {
    return this.at;
  }

  /** Start over (the space is kept). */
  clear(): void {
    this.at = 0;
  }

  /** Cut back to an earlier `length`. */
  cut(length: number): void {
    if (length < this.at) this.at = length;
  }

  /** Change a byte already written. */
  put(at: number, v: number): void {
    if (at < this.at) this.bytes[at] = v;
  }

  /** The written bytes, copied. */
  take(): Uint8Array {
    return this.bytes.slice(0, this.at);
  }

  u8(v: number): void {
    this.room(1);
    this.bytes[this.at++] = v;
  }

  /** A whole number from 0 to 2^53 - 1. */
  uint(v: number): void {
    this.room(8);
    let rest = v;
    while (rest >= 128) {
      this.bytes[this.at++] = (rest % 128) | 128;
      rest = Math.floor(rest / 128);
    }
    this.bytes[this.at++] = rest;
  }

  /** A whole number of either sign (|v| up to 2^52). */
  int(v: number): void {
    this.uint(v < 0 ? -v * 2 - 1 : v * 2);
  }

  bool(v: boolean): void {
    this.u8(v ? 1 : 0);
  }

  u32(v: number): void {
    this.room(4);
    this.view.setUint32(this.at, v, true);
    this.at += 4;
  }

  f32(v: number): void {
    this.room(4);
    this.view.setFloat32(this.at, v, true);
    this.at += 4;
  }

  f64(v: number): void {
    this.room(8);
    this.view.setFloat64(this.at, v, true);
    this.at += 8;
  }

  text(v: string): void {
    this.blob(utf8Encode(v));
  }

  /** Bytes with their length before them. */
  blob(v: Uint8Array): void {
    this.uint(v.byteLength);
    this.raw(v);
  }

  raw(v: Uint8Array): void {
    this.room(v.byteLength);
    this.bytes.set(v, this.at);
    this.at += v.byteLength;
  }

  /** Plain data as JSON text. */
  json(v: unknown): void {
    this.text(JSON.stringify(v));
  }

  /** A place (m), to the wire's step. */
  place(p: ArrayLike<number>): void {
    for (let i = 0; i < 3; i += 1) this.int(toSteps(p[i]!));
  }

  /** A rotation (a unit quaternion x, y, z, w). */
  turn(q: ArrayLike<number>): void {
    this.u32(packTurn(q));
  }

  private room(n: number): void {
    const need = this.at + n;
    if (need <= this.bytes.byteLength) return;
    let size = this.bytes.byteLength * 2;
    while (size < need) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.bytes.subarray(0, this.at));
    this.bytes = next;
    this.view = new DataView(next.buffer);
  }
}

export class WireReader {
  private readonly view: DataView;
  private at = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** Whether every byte was read. */
  get done(): boolean {
    return this.at >= this.bytes.byteLength;
  }

  u8(): number {
    this.need(1);
    return this.bytes[this.at++]!;
  }

  uint(): number {
    let v = 0;
    let unit = 1;
    for (let i = 0; i < 8; i += 1) {
      const b = this.u8();
      v += (b & 127) * unit;
      if (b < 128) {
        if (v > Number.MAX_SAFE_INTEGER) break;
        return v;
      }
      unit *= 128;
    }
    throw new WireError('a number is too long');
  }

  /** A whole number no larger than `max` (a count, an index). */
  count(max: number): number {
    const v = this.uint();
    if (v > max) throw new WireError(`${v} is over ${max}`);
    return v;
  }

  int(): number {
    const v = this.uint();
    return v % 2 === 1 ? -(v + 1) / 2 : v / 2;
  }

  bool(): boolean {
    return this.u8() !== 0;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.at, true);
    this.at += 4;
    return v;
  }

  f32(): number {
    this.need(4);
    const v = this.view.getFloat32(this.at, true);
    this.at += 4;
    return this.finite(v);
  }

  f64(): number {
    this.need(8);
    const v = this.view.getFloat64(this.at, true);
    this.at += 8;
    return this.finite(v);
  }

  /** Text of at most `max` bytes. */
  text(max = this.bytes.byteLength): string {
    return utf8Decode(this.blob(max));
  }

  /** Bytes with their length before them (a view on the message; at most `max` of them). */
  blob(max = this.bytes.byteLength): Uint8Array {
    const n = this.count(max);
    this.need(n);
    const v = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return v;
  }

  json(max?: number): unknown {
    try {
      return JSON.parse(this.text(max));
    } catch (e) {
      if (e instanceof WireError) throw e;
      throw new WireError('text that should be JSON is not');
    }
  }

  place(out: number[]): void {
    for (let i = 0; i < 3; i += 1) out[i] = this.int() / WIRE_STEPS_PER_METRE;
  }

  turn(out: number[]): void {
    unpackTurn(this.u32(), out);
  }

  private finite(v: number): number {
    if (!Number.isFinite(v)) throw new WireError('a number is not finite');
    return v;
  }

  private need(n: number): void {
    if (this.at + n > this.bytes.byteLength) throw new WireError('the message ends early');
  }
}
