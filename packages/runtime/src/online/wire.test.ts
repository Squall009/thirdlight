import { describe, expect, it } from 'vitest';
import { WireError, WireReader, WireWriter } from './wire';

const read = <T>(write: (w: WireWriter) => void, take: (r: WireReader) => T): T => {
  const w = new WireWriter(2);
  write(w);
  const r = new WireReader(w.take());
  const v = take(r);
  expect(r.done).toBe(true);
  return v;
};

describe('the bytes of an online message', () => {
  it('writes whole numbers in as many bytes as they need', () => {
    for (const [v, bytes] of [[0, 1], [127, 1], [128, 2], [16_383, 2], [16_384, 3], [2 ** 32, 5], [Number.MAX_SAFE_INTEGER, 8]] as const) {
      const w = new WireWriter(1);
      w.uint(v);
      expect(w.length).toBe(bytes);
      expect(new WireReader(w.take()).uint()).toBe(v);
    }
    for (const v of [0, 1, -1, 63, -64, 64, 1_000_000, -1_000_001]) expect(read((w) => w.int(v), (r) => r.int())).toBe(v);
  });

  it('keeps a place within a millimetre and a turn within a fifth of a degree', () => {
    const p = [12.3456, -0.0004, -1999.9];
    const out: number[] = [];
    read((w) => w.place(p), (r) => r.place(out));
    for (let i = 0; i < 3; i += 1) expect(Math.abs(out[i]! - p[i]!)).toBeLessThan(0.001);
    // Every part being the largest once, both signs, and a turn whose parts are equal.
    const turns = [[0, 0, 0, 1], [1, 0, 0, 0], [0, -1, 0, 0], [0, 0, 1, 0], [0.5, 0.5, 0.5, 0.5], [-0.5, 0.5, -0.5, 0.5], [0.1, -0.7, 0.2, -0.678], [0.3, 0.1, -0.9, 0.3]];
    for (const raw of turns) {
      const n = Math.hypot(...raw);
      const q = raw.map((v) => v / n);
      const back: number[] = [];
      read((w) => w.turn(q), (r) => r.turn(back));
      const dot = Math.abs(q.reduce((s, v, i) => s + v * back[i]!, 0));
      expect(2 * Math.acos(Math.min(1, dot))).toBeLessThan((0.2 * Math.PI) / 180);
    }
  });

  it('carries text, bytes, plain data and numbers with a fraction', () => {
    expect(read((w) => w.text('Zoë — 猫'), (r) => r.text())).toBe('Zoë — 猫');
    expect([...read((w) => w.blob(Uint8Array.of(1, 2, 3)), (r) => r.blob())]).toEqual([1, 2, 3]);
    expect(read((w) => w.json({ a: [1, null, 'x'] }), (r) => r.json())).toEqual({ a: [1, null, 'x'] });
    expect(read((w) => w.f64(1234.5678), (r) => r.f64())).toBe(1234.5678);
    expect(read((w) => w.f32(0.5), (r) => r.f32())).toBe(0.5);
    expect(read((w) => w.bool(true), (r) => r.bool())).toBe(true);
  });

  it('refuses bytes that are no message instead of reading past them', () => {
    expect(() => new WireReader(new Uint8Array(0)).u8()).toThrow(WireError);
    expect(() => new WireReader(Uint8Array.of(200)).uint()).toThrow(WireError);
    expect(() => new WireReader(new Uint8Array(9).fill(255)).uint()).toThrow(WireError);
    expect(() => new WireReader(Uint8Array.of(5, 1, 2)).blob()).toThrow(WireError);
    expect(() => new WireReader(Uint8Array.of(9)).count(8)).toThrow(WireError);
    const nan = new WireWriter();
    nan.f64(Number.NaN);
    expect(() => new WireReader(nan.take()).f64()).toThrow(WireError);
    const text = new WireWriter();
    text.text('{not json');
    expect(() => new WireReader(text.take()).json()).toThrow(WireError);
  });

  it('starts over and cuts back without giving its space away', () => {
    const w = new WireWriter(4);
    w.text('hello');
    const mark = w.length;
    w.uint(5);
    w.cut(mark);
    expect(new WireReader(w.take()).text()).toBe('hello');
    w.clear();
    expect(w.length).toBe(0);
  });
});
