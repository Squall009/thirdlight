/** Values an animator sets at a few times, and the curves between them. */
import type { Vec3 } from '../../starter-motion/tools/math.mts';

/** A value over a clip's time (0–1). */
export type Track<T> = (at: number) => T;
export type Keys<T> = readonly (readonly [at: number, value: T])[];

/**
 * The slope at each key of the curve that never goes past its keys (Fritsch
 * and Carlson): between two equal values it stands still, so a hand that
 * holds holds. `around`: the last key is the first again.
 */
function slopes(at: readonly number[], v: readonly number[], around: boolean): number[] {
  const n = at.length;
  const rise = Array.from({ length: n - 1 }, (_, i) => (v[i + 1]! - v[i]!) / (at[i + 1]! - at[i]!));
  const mean = (a: number, wa: number, b: number, wb: number): number => (a * b <= 0 ? 0 : (wa + wb) / (wa / a + wb / b));
  return at.map((_, i) => {
    if (i > 0 && i < n - 1) return mean(rise[i - 1]!, at[i + 1]! - at[i]! + 2 * (at[i]! - at[i - 1]!), rise[i]!, 2 * (at[i + 1]! - at[i]!) + at[i]! - at[i - 1]!);
    if (around) return mean(rise[n - 2]!, at[1]! - at[0]!, rise[0]!, at[n - 1]! - at[n - 2]!);
    return i === 0 ? rise[0]! : rise[n - 2]!;
  });
}

function curve(at: readonly number[], v: readonly number[], around: boolean): Track<number> {
  if (at.length === 1) return () => v[0]!;
  const m = slopes(at, v, around);
  return (t) => {
    if (t <= at[0]!) return v[0]!;
    if (t >= at[at.length - 1]!) return v[v.length - 1]!;
    let i = 0;
    while (t > at[i + 1]!) i += 1;
    const w = at[i + 1]! - at[i]!;
    const u = (t - at[i]!) / w;
    const u2 = u * u;
    const u3 = u2 * u;
    return v[i]! * (2 * u3 - 3 * u2 + 1) + m[i]! * w * (u3 - 2 * u2 + u) + v[i + 1]! * (3 * u2 - 2 * u3) + m[i + 1]! * w * (u3 - u2);
  };
}

export function numbers(keys: Keys<number>, around = false): Track<number> {
  return curve(keys.map((k) => k[0]), keys.map((k) => k[1]), around);
}

export function places(keys: Keys<Vec3>, around = false): Track<Vec3> {
  const at = keys.map((k) => k[0]);
  const parts = [0, 1, 2].map((a) => curve(at, keys.map((k) => k[1][a]!), around));
  return (t) => [parts[0]!(t), parts[1]!(t), parts[2]!(t)];
}

/** The same value all the time. */
export const still = <T,>(value: T): Track<T> => () => value;
