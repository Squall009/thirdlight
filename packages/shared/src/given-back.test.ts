import { describe, expect, it } from 'vitest';

import { giveBack } from './given-back';

describe('memory nobody needs any more', () => {
  it('is gone at once, for every view of it', () => {
    const buffer = new ArrayBuffer(64);
    const whole = new Uint8Array(buffer);
    const part = new Float32Array(buffer, 16, 4);
    giveBack(part);
    expect([buffer.byteLength, whole.length, part.length]).toEqual([0, 0, 0]);
    // (Given back twice it is as gone as before.)
    giveBack(buffer);
    expect(buffer.byteLength).toBe(0);
  });

  it('stays where threads share it, and where the browser cannot take it', () => {
    const shared = new Uint8Array(new SharedArrayBuffer(8));
    giveBack(shared);
    expect(shared.length).toBe(8);
    const old = new Uint8Array(8);
    Object.defineProperty(old.buffer, 'transfer', { value: undefined });
    giveBack(old);
    expect(old.length).toBe(8);
  });
});
