import { describe, expect, it } from 'vitest';

import { BUFFER_GROW_AT, BUFFER_GROWTH, GrowingGpuBuffer, type GrowingBufferDevice } from './growing-gpu-buffer';
import { memoryDevice } from './memory-device-fixture';

const UNIT = 64 * 1024;
const WORDS = UNIT / 4;

/** Records of a value each, written into a growing buffer as a store with a page's copy does. */
function store(limits?: GrowingBufferDevice['limits']) {
  const d = memoryDevice(limits);
  const buf = new GrowingGpuBuffer(d.device, UNIT, 'test');
  const held: number[] = [];
  const put = (at: number, value: number): void => {
    held[at] = value;
    buf.reserve(held.length * UNIT);
    buf.write(at * UNIT, new Uint32Array(WORDS).fill(value), 0, WORDS);
  };
  const expectHeld = (): void => {
    const now = d.words(buf.buffer!);
    for (const [at, value] of held.entries()) expect([now[at * WORDS], now[at * WORDS + WORDS - 1]], `record ${at}`).toEqual([value, value]);
  };
  return { d, buf, held, put, expectHeld };
}

describe('a buffer that grows beside the frames', () => {
  it('begins the larger one while there is room, copies a budget a frame on the GPU and swaps when it is whole: nothing is sent again', () => {
    const { d, buf, held, put, expectHeld } = store();
    // Its first size: a megabyte, sixteen records.
    const records = 16;
    while (held.length < records * (1 - BUFFER_GROW_AT) - 1) put(held.length, held.length + 1);
    buf.frame(1);
    expect([buf.buffer!.size, d.made.length]).toEqual([records * UNIT, 1]);
    // An eighth free: the next one is made. Nothing was added since the last frame, so the budget alone counts.
    put(held.length, 99);
    const old = buf.buffer!;
    const sent = d.sentBytes;
    expect(buf.frame(3 * UNIT)).toBeGreaterThanOrEqual(3 * UNIT);
    expect([buf.buffer === old, buf.gpuBytes]).toEqual([true, records * UNIT * (1 + BUFFER_GROWTH)]);
    const copied: number[] = [];
    while (buf.buffer === old) copied.push(buf.frame(3 * UNIT) / UNIT);
    // The records in use, never more than the budget a frame.
    expect(Math.max(...copied)).toBeLessThanOrEqual(3);
    expect([buf.buffer!.size, buf.gpuBytes, buf.grown]).toEqual([records * UNIT * BUFFER_GROWTH, records * UNIT * BUFFER_GROWTH, 1]);
    expect(d.destroyed).toEqual([old]);
    expect(d.sentBytes).toBe(sent);
    expectHeld();
  });

  it('writes what changes meanwhile into both where the copy has passed, once where it has not', () => {
    const { d, buf, held, put, expectHeld } = store();
    while (held.length < 14) put(held.length, held.length + 1);
    buf.frame(1);
    // Two records are free: the frame above began the next buffer and copied what fourteen arrivals asked for.
    while (d.made.length < 3) {
      put(held.length, held.length + 1);
      buf.frame(1);
    }
    const before = buf.buffer!;
    for (let i = 0; i < 3; i++) buf.frame(1);
    expect(buf.buffer).toBe(before);
    const writes = d.writes;
    const all = held.length;
    for (let at = 0; at < all; at++) put(at, 1000 + at);
    const twice = d.writes - writes - all;
    expect(twice).toBeGreaterThan(0);
    expect(twice).toBeLessThan(all);
    expectHeld();
    while (buf.buffer === before) buf.frame(1);
    expectHeld();
  });

  it('keeps ahead of what is added, however small the budget; a burst past its end is copied at once and loses nothing', () => {
    const { d, buf, held, put, expectHeld } = store();
    let whole = 0;
    while (held.length < 300) {
      const grown = buf.grown;
      put(held.length, held.length + 1);
      if (buf.grown > grown) whole++;
      buf.frame(1);
    }
    expect(buf.grown).toBeGreaterThan(5);
    expect(whole).toBe(0);
    expectHeld();
    const from = held.length;
    held.length = from + 600;
    held.fill(0, from);
    const size = buf.buffer!.size;
    buf.reserve(held.length * UNIT);
    expect(buf.buffer!.size).toBeGreaterThan(size);
    expectHeld();
    expect(d.destroyed.length).toBe(d.made.length - 1);
  });

  it('grows no larger than the device binds', () => {
    const limits = { maxStorageBufferBindingSize: 20 * UNIT, maxBufferSize: 1000 * UNIT };
    const { d, buf, held, put, expectHeld } = store(limits);
    while (held.length < 20) {
      put(held.length, held.length + 1);
      buf.frame(UNIT);
    }
    for (let i = 0; i < 40; i++) buf.frame(UNIT);
    expect(d.made.map((b) => b.size / UNIT)).toEqual([16, 20]);
    expectHeld();
    buf.dispose();
    expect(d.destroyed.length).toBe(2);
  });
});
