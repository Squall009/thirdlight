/**
 * What a town sounds like: a door that creaks, a lamp that catches fire, and
 * somebody who cries out. Each is a source of sound (jerks of a hinge, the
 * breath of a flame, a voice) through what rings with it (a door, a glass, a
 * throat).
 */
import { RATE, soundFile } from '../../../templates/starter-street/tools/sounds.mts';

type Signal = (t: number) => number;

/** Noise that is the same every time. */
function noise(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) / 2147483647) * 2 - 1;
}
/** What rings at `hz`, over a band so wide, with what it is given. */
function rings(hz: number, band: number): (v: number) => number {
  const r = Math.exp((-Math.PI * band) / RATE);
  const [a, b] = [2 * r * Math.cos((2 * Math.PI * hz) / RATE), -r * r];
  let [one, two] = [0, 0];
  return (v) => {
    const out = (1 - r) * v + a * one + b * two;
    [two, one] = [one, out];
    return out;
  };
}
/** Straight from one value to the next, by time. */
const curve = (points: readonly (readonly [t: number, value: number])[]): Signal => (t) => {
  const i = points.findIndex(([at]) => at > t);
  if (i <= 0) return points[i === 0 ? 0 : points.length - 1]![1];
  const [[t0, a], [t1, b]] = [points[i - 1]!, points[i]!];
  return a + ((b - a) * (t - t0)) / (t1 - t0);
};
const recorded = (seconds: number, at: Signal): Uint8Array => soundFile(new Float64Array(Math.round(seconds * RATE)).map((_, i) => at(i / RATE) * Math.min(1, (seconds - i / RATE) / 0.02)));

/** The latch, and then the hinge: it sticks and gives way, more often the faster the door goes. */
export function door(): Uint8Array {
  const grain = noise(3);
  const body = [rings(410, 90), rings(930, 130), rings(1720, 220)];
  const latch = [rings(1450, 260), rings(260, 120)];
  const [pace, loud] = [curve([[0.07, 34], [0.3, 62], [0.6, 40]]), curve([[0, 0], [0.07, 0], [0.12, 1], [0.35, 0.8], [0.6, 0]])];
  let turn = 0;
  return recorded(0.66, (t) => {
    turn += pace(t) / RATE;
    const jerk = turn >= 1 ? 1 + 0.4 * grain() : 0;
    turn %= 1;
    const click = (t < 0.004 || (t > 0.035 && t < 0.038) ? grain() : 0) * 3;
    return body.reduce((sum, ring, k) => sum + ring(jerk * 30) * [1, 0.7, 0.35][k]!, 0) * loud(t) + latch.reduce((sum, ring) => sum + ring(click), 0) * 1.4;
  });
}

/** A soft breath as the gas catches, and the glass with it. */
export function lampLit(): Uint8Array {
  const breath = noise(11);
  const [low, high] = [rings(240, 260), rings(900, 700)];
  const loud = curve([[0, 0], [0.03, 1], [0.12, 0.7], [0.5, 0]]);
  return recorded(0.52, (t) => {
    const v = breath();
    return (low(v) * 2.4 + high(v) * 0.6) * loud(t) + 0.03 * Math.sin(2 * Math.PI * 2100 * t) * Math.exp(-t / 0.06);
  });
}

/** "Ah!", short, high and out of breath. */
export function cry(): Uint8Array {
  const breath = noise(7);
  const throat = [rings(880, 110), rings(1420, 130), rings(2850, 220), rings(3900, 320)];
  const [pitch, loud] = [curve([[0, 330], [0.07, 470], [0.2, 455], [0.42, 300]]), curve([[0, 0], [0.03, 1], [0.2, 0.85], [0.42, 0]])];
  let turn = 0;
  return recorded(0.44, (t) => {
    turn = (turn + (pitch(t) * (1 + 0.012 * Math.sin(2 * Math.PI * 27 * t))) / RATE) % 1;
    // The cords open slowly and shut at once.
    const cords = turn < 0.6 ? Math.sin((Math.PI * turn) / 1.2) ** 2 : Math.max(0, 1 - (turn - 0.6) / 0.08);
    const source = cords - 0.4 + 0.16 * breath();
    return throat.reduce((sum, ring, k) => sum + ring(source) * [1, 0.8, 0.45, 0.2][k]!, 0) * loud(t);
  });
}
