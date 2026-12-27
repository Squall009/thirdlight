/**
 * What the street's things sound like when they are knocked, worked out from
 * numbers: a hollow thing rings in a few tones that die away one after the
 * other (deeper and longer the bigger it is), under a short crack of noise.
 */

/** Samples a second: the highest tone here is well under half of it. */
export const RATE = 22050;
/** s: a sound starts from silence over this time, so that it does not click. */
const ATTACK = 0.0015;

interface Knock {
  readonly seconds: number;
  /** Hz, s until it has fallen to a third, and how loud it is beside the others. */
  readonly tones: readonly (readonly [hz: number, dies: number, loud: number])[];
  /** The noise in it: how loud, how quickly it dies away (s), and above which tone it is dull (Hz). */
  readonly noise: readonly [loud: number, dies: number, below: number];
  /** How much deeper it is once it has rung out than at first (a ball gives; 0: it does not). */
  readonly falls?: number;
}

/** A knock as a sound file. */
function wav({ seconds, tones, noise, falls = 0 }: Knock): Uint8Array {
  const n = Math.round(seconds * RATE);
  const samples = new Float64Array(n);
  const [loud, dies, below] = noise;
  const pass = 1 - Math.exp((-2 * Math.PI * below) / RATE);
  let seed = 1;
  let dull = 0;
  const phase = tones.map(() => 0);
  for (let i = 0; i < n; i += 1) {
    const t = i / RATE;
    seed = (seed * 48271) % 2147483647;
    dull += pass * ((seed / 2147483647) * 2 - 1 - dull);
    let v = loud * dull * Math.exp(-t / dies);
    tones.forEach(([hz, ring, level], k) => {
      phase[k]! += (2 * Math.PI * hz * (1 - falls * (1 - Math.exp(-t / ring)))) / RATE;
      v += level * Math.sin(phase[k]!) * Math.exp(-t / ring);
    });
    // Silence at both ends.
    samples[i] = v * Math.min(1, t / ATTACK) * Math.min(1, (seconds - t) / 0.02);
  }
  return soundFile(samples);
}

/** A sound file: 16 bits, one channel, as loud as it gets. */
export function soundFile(samples: Float64Array): Uint8Array {
  const n = samples.length;
  const peak = samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const file = new DataView(new ArrayBuffer(44 + 2 * n));
  const text = (at: number, s: string): void => [...s].forEach((c, i) => file.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  file.setUint32(4, 36 + 2 * n, true);
  text(8, 'WAVEfmt ');
  file.setUint32(16, 16, true);
  file.setUint16(20, 1, true);
  file.setUint16(22, 1, true);
  file.setUint32(24, RATE, true);
  file.setUint32(28, 2 * RATE, true);
  file.setUint16(32, 2, true);
  file.setUint16(34, 16, true);
  text(36, 'data');
  file.setUint32(40, 2 * n, true);
  samples.forEach((v, i) => file.setInt16(44 + 2 * i, Math.round((v / peak) * 0.85 * 32767), true));
  return new Uint8Array(file.buffer);
}

/** Boards: short and dry. */
export const crateKnock = (): Uint8Array => wav({ seconds: 0.32, tones: [[185, 0.05, 1], [312, 0.04, 0.75], [470, 0.028, 0.55], [815, 0.016, 0.4], [1290, 0.009, 0.25]], noise: [1.6, 0.007, 2600] });
/** A hollow cask: deep, and it goes on for a moment. */
export const barrelKnock = (): Uint8Array => wav({ seconds: 0.6, tones: [[92, 0.13, 1], [158, 0.1, 0.8], [247, 0.07, 0.5], [421, 0.04, 0.35], [760, 0.02, 0.2]], noise: [1.2, 0.009, 1800] });
/** Leather full of air. */
export const ballKnock = (): Uint8Array => wav({ seconds: 0.24, tones: [[168, 0.045, 1], [341, 0.022, 0.35], [610, 0.01, 0.2]], noise: [0.5, 0.005, 1500], falls: 0.3 });
/** Two people: cloth, and hardly a tone. */
export const thump = (): Uint8Array => wav({ seconds: 0.26, tones: [[78, 0.035, 1], [126, 0.022, 0.5]], noise: [3, 0.03, 420], falls: 0.25 });
/** A firecracker: a crack that hurts, and the houses that throw it back. */
export function bang(): Uint8Array {
  const n = Math.round(1.1 * RATE);
  const [samples, crack] = [new Float64Array(n), new Float64Array(n)];
  let [seed, dull] = [5, 0];
  for (let i = 0; i < n; i += 1) {
    const t = i / RATE;
    seed = (seed * 48271) % 2147483647;
    const noise = (seed / 2147483647) * 2 - 1;
    dull += (0.55 * Math.exp(-t / 0.05) + 0.03) * (noise - dull);
    crack[i] = (dull * (Math.exp(-t / 0.018) + 0.22 * Math.exp(-t / 0.12)) + 0.8 * Math.sin(2 * Math.PI * (70 + 60 * Math.exp(-t / 0.03)) * t) * Math.exp(-t / 0.05)) * Math.min(1, t / 0.0006);
  }
  // Each house front sends it back later, and duller.
  for (const [late, loud] of [[0, 1], [0.043, 0.34], [0.071, 0.27], [0.118, 0.2], [0.176, 0.15], [0.262, 0.1], [0.39, 0.06]] as const) {
    const from = Math.round(late * RATE);
    let back = 0;
    for (let i = from; i < n; i += 1) {
      back += (late === 0 ? 1 : 0.3) * (crack[i - from]! - back);
      samples[i]! += loud * back;
    }
  }
  return soundFile(samples.map((v, i) => v * Math.min(1, (n - i) / (0.05 * RATE))));
}
