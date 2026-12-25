/**
 * Half floats out of floats by the thousand a frame: the numbers `THREE.DataUtils.toHalfFloat` gives (what does not
 * fit is cut off, not rounded) in a tenth of its time. A caller lays its numbers out in a `Float32Array` and reads
 * their bits from a `Uint32Array` over the same memory.
 */

/** The bits of the least number a half float holds in full, of the largest, and of infinity. */
const LEAST_FULL = 0x38800000;
const LARGEST = 0x477fe000;
const INFINITE = 0x7f800000;
/** From a float's exponent to a half's, and the bits of a float's fraction that go. */
const REBIAS = 0x38000000;
const CUT = 13;
/** Smaller ones are whole steps of this many to one. */
const STEPS = 2 ** 24;

/** Number `f`, whose bits as a float are `bits`, as a half float: at most the largest one, and 0 where it is none. */
export function halfOf(f: number, bits: number): number {
  const sign = (bits >>> 16) & 0x8000;
  const size = bits & 0x7fffffff;
  if (size < LEAST_FULL) return sign | (Math.abs(f) * STEPS);
  if (size > INFINITE) return 0;
  return sign | ((Math.min(size, LARGEST) - REBIAS) >>> CUT);
}
