/**
 * Trig that gives the same bits in every browser, for decals' clipping and
 * the parameters it keys on. `Math.sin`, `cos`, `atan2`, `hypot`, `pow`, …
 * are only approximately specified and differ between engines, so this trig
 * is the polynomials below, built from + − × ÷ and `Math.sqrt`, which IEEE
 * 754 fixes to the bit (and JavaScript never fuses into FMA). The same
 * parameters then make the same bytes on the page, in a worker and in
 * another browser, so saves, replays and cache keys hold.
 *
 * Pure.
 */

const TWO_PI_HI = 6.283185307179586;
const TWO_PI_LO = 2.4492935982947064e-16;
const HALF_PI = 1.5707963267948966;
const HALF_PI_LO = 6.123233995736766e-17;

/** sin and cos of a small angle (|x| ≤ π/4) by their Taylor series (error under 1e-16 there). */
function kernel(x: number, out: [number, number]): void {
  const x2 = x * x;
  out[0] = x * (1 + x2 * (-1 / 6 + x2 * (1 / 120 + x2 * (-1 / 5040 + x2 * (1 / 362880 + x2 * (-1 / 39916800 + x2 * (1 / 6227020800 + x2 * (-1 / 1307674368000))))))));
  out[1] = 1 + x2 * (-1 / 2 + x2 * (1 / 24 + x2 * (-1 / 720 + x2 * (1 / 40320 + x2 * (-1 / 3628800 + x2 * (1 / 479001600 + x2 * (-1 / 87178291200 + x2 * (1 / 20922789888000))))))));
}

const scratch: [number, number] = [0, 0];

/** [sin, cos] of `radians` (bit-identical everywhere). */
export function detSinCos(radians: number, out: [number, number] = [0, 0]): [number, number] {
  const k = Math.round(radians / TWO_PI_HI);
  let r = radians - k * TWO_PI_HI - k * TWO_PI_LO;
  const q = Math.round(r / HALF_PI);
  r = r - q * HALF_PI - q * HALF_PI_LO;
  kernel(r, scratch);
  const s = scratch[0];
  const c = scratch[1];
  switch (((q % 4) + 4) % 4) {
    case 0:
      out[0] = s;
      out[1] = c;
      break;
    case 1:
      out[0] = c;
      out[1] = -s;
      break;
    case 2:
      out[0] = -s;
      out[1] = -c;
      break;
    default:
      out[0] = -c;
      out[1] = s;
  }
  return out;
}

/** Degrees to radians. */
export const DEG = Math.PI / 180;
