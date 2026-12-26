/**
 * The game's sounds, made of noise, falling tones and the ringing of small
 * bodies: nothing recorded. A sound is a list of parts laid over each other;
 * the same input gives the same bytes.
 */
import { random } from './pictures.mts';

const RATE = 32_000;
const TURN = Math.PI * 2;

/** A part of a sound: its value at `t` seconds after it began. */
type Part = (t: number) => number;
interface Laid { readonly at: number; readonly loud: number; readonly part: Part }

const fall = (t: number, seconds: number): number => (t < 0 ? 0 : Math.exp(-t / seconds));
/** Up over `up` seconds, then away. */
const swell = (t: number, up: number, seconds: number): number => (t < 0 ? 0 : t < up ? t / up : Math.exp(-(t - up) / seconds));
const hump = (t: number, middle: number, wide: number): number => Math.exp(-(((t - middle) / wide) ** 2));

let seed = 1;
/** Noise through a filter that lets the band about `centre` hertz pass; the centre may move with the time. */
function noise(centre: number | ((t: number) => number), wide: number, loud: Part): Part {
  const next = random((seed += 1));
  let [low, band] = [0, 0];
  return (t) => {
    const f = 2 * Math.sin((Math.PI * Math.min(RATE / 6.5, typeof centre === 'number' ? centre : centre(t))) / RATE);
    // Two rounds a sample keep the filter steady near its top.
    const x = next() * 2 - 1;
    for (let i = 0; i < 2; i += 1) {
      low += f * 0.5 * band;
      band += f * 0.5 * (x - low - wide * band);
    }
    return band * loud(t);
  };
}
/** A tone whose pitch falls from `from` to `to` hertz. */
function tone(from: number, to: number, seconds: number, loud: Part): Part {
  let phase = 0;
  return (t) => {
    phase += (to + (from - to) * Math.exp(-t / seconds)) / RATE;
    return Math.sin(phase * TURN) * loud(t);
  };
}
/** Something small and hard is struck: it rings at its own pitches, the higher ones for less long. */
const ring = (pitches: readonly number[], seconds: number, bright = 1): Part => (t) => pitches.reduce((sum, f, i) => sum + Math.sin(f * TURN * t + i) * fall(t, (seconds * pitches[0]!) / (pitches[0]! + (f - pitches[0]!) * 0.6)) * bright ** i, 0) / Math.sqrt(pitches.length);
/** Grit: many tiny knocks, `often` a second, thinning out. */
function grit(centre: number, often: number, loud: Part): Part {
  const next = random((seed += 1));
  let left = 0;
  const through = noise(centre, 0.7, () => 1);
  return (t) => {
    if (next() < (often * loud(t)) / RATE) left = 0.6 + next();
    left *= 0.985;
    return through(t) * left;
  };
}

const at = (time: number, loud: number, part: Part): Laid => ({ at: time, loud, part });
/** Lays parts over each other; `hard` presses the peaks together, as anything loud is. `echoes`: what comes back from walls. */
function sound(seconds: number, parts: readonly Laid[], more: { readonly peak?: number; readonly hard?: number; readonly echoes?: readonly (readonly [seconds: number, share: number])[] } = {}): Uint8Array {
  const n = Math.round(seconds * RATE);
  const dry = new Float64Array(n);
  for (const p of parts) {
    const from = Math.round(p.at * RATE);
    for (let i = from; i < n; i += 1) dry[i]! += p.part((i - from) / RATE) * p.loud;
  }
  const hard = more.hard ?? 1;
  const wet = Float64Array.from(dry, (v) => Math.tanh(v * hard));
  for (const [late, share] of more.echoes ?? []) {
    // What comes back has lost its highs.
    const by = Math.round(late * RATE);
    let dull = 0;
    for (let i = by; i < n; i += 1) {
      dull += (dry[i - by]! * share - dull) * 0.22;
      wet[i]! += dull;
    }
  }
  // Nothing below hearing, a peak as asked, and no step or knock at the end.
  let [slow, most] = [0, 0];
  for (let i = 0; i < n; i += 1) {
    slow += (wet[i]! - slow) * 0.004;
    wet[i]! -= slow;
    most = Math.max(most, Math.abs(wet[i]!));
  }
  const out = Math.min(0.09, seconds * 0.3) * RATE;
  const end = (i: number): number => { const k = Math.min(1, (n - 1 - i) / out); return k * k * (3 - 2 * k); };
  const bytes = new Uint8Array(44 + n * 2);
  const view = new DataView(bytes.buffer);
  const word = (o: number, text: string): void => [...text].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  word(0, 'RIFF'); view.setUint32(4, 36 + n * 2, true); word(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); word(36, 'data'); view.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i += 1) view.setInt16(44 + i * 2, Math.round((wet[i]! / most) * (more.peak ?? 0.9) * end(i) * 32_767), true);
  return bytes;
}

// ---- shots -----------------------------------------------------------------------------------

interface Gun { readonly long: number; readonly from: number; readonly to: number; readonly body: number; readonly thump: readonly [number, number]; readonly tail: number }
/** A crack, the blast that darkens as it goes, a thump under it, and the yard's walls answering. */
const shot = (g: Gun): Uint8Array =>
  sound(g.long, [
    at(0, 1.5, noise(5200, 1.1, (t) => fall(t, 0.0022))),
    at(0.0006, 2.3, noise((t) => g.to + (g.from - g.to) * fall(t, g.body * 0.6), 0.9, (t) => swell(t, 0.0008, g.body))),
    at(0, 1.6, tone(g.thump[0], g.thump[1], 0.02, (t) => swell(t, 0.001, g.body * 1.3))),
    at(0.018, 0.1, ring([2150, 3480, 5230], 0.02)),
    at(0.012, g.tail, noise(780, 1.2, (t) => swell(t, 0.03, g.long * 0.3))),
  ], { hard: 2.6, peak: 0.95, echoes: [[0.071, 0.3], [0.118, 0.2], [0.187, 0.13], [0.263, 0.08]] });

// ---- things that knock, slide and break --------------------------------------------------------

const clack = (pitches: readonly number[], seconds: number, thud = 0): Part => {
  const [body, knock, low] = [ring(pitches, seconds, 0.85), noise(3600, 1, (t) => fall(t, 0.003)), tone(190, 120, 0.02, (t) => fall(t, 0.022))];
  return (t) => body(t) + knock(t) * 1.4 + low(t) * thud;
};
const scrape = (centre: number, seconds: number): Part => noise(centre, 0.8, (t) => hump(t, seconds * 0.55, seconds * 0.33));
const STEEL = [940, 1720, 2680, 3910, 5400];
const POLYMER = [430, 1090, 2260, 3850];
const metal = (pitches: readonly number[], seconds: number): Uint8Array => sound(seconds * 2.2, [at(0, 1, ring(pitches, seconds, 0.9)), at(0, 1.6, noise(4300, 1, (t) => fall(t, 0.004)))], { hard: 1.4, peak: 0.8 });
const wood = (pitches: readonly number[]): Uint8Array => sound(0.17, [at(0, 1.2, ring(pitches, 0.03, 0.8)), at(0, 1.5, noise(1900, 1, (t) => fall(t, 0.009))), at(0.012, 0.8, grit(3200, 500, (t) => fall(t, 0.035)))], { hard: 1.8, peak: 0.8 });
const stone = (centre: number): Uint8Array => sound(0.26, [at(0, 1.8, noise(centre, 1, (t) => fall(t, 0.007))), at(0, 0.7, ring([1250, 2300], 0.012)), at(0.012, 1.1, grit(centre * 1.1, 900, (t) => fall(t, 0.06)))], { hard: 1.8, peak: 0.8 });
/** The heel, then the ball of the foot, on gritty concrete. */
const step = (high: number, roll: number): Uint8Array =>
  sound(0.2, [
    at(0, 1.1, tone(105, 68, 0.02, (t) => swell(t, 0.004, 0.026))), at(0, 0.8, noise(high * 0.5, 1.2, (t) => swell(t, 0.003, 0.018))), at(0.004, 0.5, grit(high * 1.5, 1300, (t) => fall(t, 0.022))),
    at(roll, 0.5, noise(high * 0.7, 1.2, (t) => swell(t, 0.008, 0.02))), at(roll, 0.55, grit(high * 1.8, 1500, (t) => fall(t, 0.03))),
  ], { hard: 1.3, peak: 0.7 });
const bell = (f: number, seconds: number): Part => (t) => (Math.sin(f * TURN * t) + 0.35 * Math.sin(f * 2.01 * TURN * t) * fall(t, seconds * 0.4) + 0.12 * Math.sin(f * 3.9 * TURN * t) * fall(t, seconds * 0.12)) * swell(t, 0.004, seconds);
/**
 * A machine speaks: a buzz of many overtones, of which a mouth lets two bands through, switched on and off like a radio.
 * Each syllable: when, for how long, how high it is, and the two bands (hertz).
 */
type Syllable = readonly [at: number, seconds: number, pitch: number, low: number, high: number];
const speaks = (...syllables: readonly Syllable[]): Laid[] => syllables.map(([time, seconds, pitch, low, high]) => {
  const tones = Array.from({ length: Math.floor(3400 / pitch) }, (_, i) => {
    const f = pitch * (i + 1);
    return { f, loud: (Math.exp(-(((f - low) / 210) ** 2)) + 0.6 * Math.exp(-(((f - high) / 330) ** 2)) + 0.02) };
  });
  return at(time, 1, (t) => {
    if (t > seconds + 0.03) return 0;
    const bent = t * (1 - 0.05 * (t / seconds));
    return tones.reduce((sum, { f, loud }) => sum + loud * Math.sin(f * TURN * bent), 0) * Math.min(1, t / 0.008) * (t < seconds ? 1 : fall(t - seconds, 0.008));
  });
});
const radio = (seconds: number, ...syllables: readonly Syllable[]): Uint8Array => sound(seconds, [
  at(0, 0.5, noise(2100, 0.8, (t) => (t < 0.03 ? 1 : 0.1))), ...speaks(...syllables), at(seconds - 0.05, 0.6, noise(2300, 0.8, (t) => fall(t, 0.018))),
], { hard: 1.6, peak: 0.6 });
const snap = (pitch: number): Part => {
  const [body, crack] = [ring([pitch, pitch * 2.1, pitch * 3.6], 0.018, 0.9), noise(2600, 0.9, (t) => fall(t, 0.008))];
  return (t) => body(t) + crack(t) * 2;
};

/** Every sound by its asset's id. */
export function sounds(): Record<string, { readonly name: string; readonly wav: Uint8Array }> {
  seed = 1;
  return {
    'rifle-shot': { name: 'Rifle shot', wav: shot({ long: 0.72, from: 5200, to: 520, body: 0.055, thump: [190, 58], tail: 0.34 }) },
    'pistol-shot': { name: 'Pistol shot', wav: shot({ long: 0.55, from: 4600, to: 760, body: 0.038, thump: [260, 84], tail: 0.24 }) },
    'sentry-shot': { name: 'Training gun shot', wav: sound(0.32, [at(0, 1.6, noise((t) => 700 + 2600 * fall(t, 0.02), 0.9, (t) => swell(t, 0.001, 0.03))), at(0, 1.2, tone(230, 120, 0.02, (t) => fall(t, 0.035))), at(0.028, 0.35, clack(STEEL, 0.02))], { hard: 2, peak: 0.85, echoes: [[0.083, 0.22], [0.151, 0.12]] }) },
    'magazine-out': { name: 'Magazine out', wav: sound(0.2, [at(0, 0.6, clack([1500, 2700, 4300], 0.01)), at(0.02, 0.7, scrape(2400, 0.13))], { peak: 0.6 }) },
    'magazine-in': { name: 'Magazine in', wav: sound(0.22, [at(0, 0.5, scrape(2000, 0.07)), at(0.062, 1.2, clack(POLYMER, 0.022, 1.3)), at(0.085, 0.5, clack(STEEL, 0.008))], { peak: 0.75 }) },
    bolt: { name: 'Bolt', wav: sound(0.27, [at(0, 0.7, clack(STEEL, 0.016, 0.6)), at(0.015, 0.45, scrape(3000, 0.085)), at(0.1, 1.3, clack([780, 1540, 2450, 3700], 0.028, 1.2))], { peak: 0.8 }) },
    slide: { name: 'Slide', wav: sound(0.2, [at(0, 0.5, scrape(3400, 0.05)), at(0.045, 1.2, clack([1120, 2080, 3300, 4700], 0.02, 0.8))], { peak: 0.75 }) },
    draw: { name: 'Weapon out', wav: sound(0.34, [at(0, 0.8, noise(1500, 1.2, (t) => hump(t, 0.09, 0.05) + 0.7 * hump(t, 0.2, 0.045))), at(0.24, 0.35, clack(POLYMER, 0.014, 0.8))], { peak: 0.5 }) },
    dry: { name: 'Empty chamber', wav: sound(0.07, [at(0, 1, clack([1900, 3200, 5100], 0.007))], { peak: 0.5 }) },
    swoosh: { name: 'Swing', wav: sound(0.34, [at(0, 1, noise((t) => 420 + 1500 * hump(t, 0.13, 0.07), 0.5, (t) => hump(t, 0.13, 0.062)))], { peak: 0.6 }) },
    'strike-blade': { name: 'Blade strikes', wav: sound(0.24, [at(0, 1.1, noise((t) => 4600 * fall(t, 0.05) + 900, 0.7, (t) => swell(t, 0.004, 0.03))), at(0.004, 1.4, tone(150, 80, 0.02, (t) => fall(t, 0.04))), at(0.006, 0.7, noise(700, 1.2, (t) => fall(t, 0.03)))], { hard: 1.6, peak: 0.8 }) },
    'strike-blunt': { name: 'Butt strikes', wav: sound(0.26, [at(0, 1.6, tone(135, 66, 0.03, (t) => swell(t, 0.002, 0.05))), at(0, 0.9, clack(POLYMER, 0.018)), at(0, 1, noise(620, 1.2, (t) => fall(t, 0.028)))], { hard: 1.7, peak: 0.85 }) },
    'hit-metal-1': { name: 'Hit: metal 1', wav: metal([810, 1470, 2290, 3260, 4480, 6050], 0.2) },
    'hit-metal-2': { name: 'Hit: metal 2', wav: metal([1040, 1890, 2710, 3940, 5320], 0.15) },
    'hit-wood-1': { name: 'Hit: wood 1', wav: wood([245, 520, 890, 1370]) },
    'hit-wood-2': { name: 'Hit: wood 2', wav: wood([310, 640, 1030, 1690]) },
    'hit-stone-1': { name: 'Hit: stone 1', wav: stone(3300) },
    'hit-stone-2': { name: 'Hit: stone 2', wav: stone(2600) },
    'hit-soft': { name: 'Hit: cloth', wav: sound(0.18, [at(0, 1.5, noise(480, 1.3, (t) => swell(t, 0.002, 0.026))), at(0, 0.9, tone(120, 75, 0.02, (t) => fall(t, 0.035))), at(0.006, 0.4, grit(2600, 700, (t) => fall(t, 0.04)))], { hard: 1.5, peak: 0.7 }) },
    'step-1': { name: 'Step 1', wav: step(1150, 0.062) },
    'step-2': { name: 'Step 2', wav: step(1000, 0.071) },
    'step-3': { name: 'Step 3', wav: step(1280, 0.057) },
    'step-4': { name: 'Step 4', wav: step(1080, 0.066) },
    mark: { name: 'A hit counts', wav: sound(0.09, [at(0, 1, (t) => (Math.sin(2350 * TURN * t) + 0.6 * Math.sin(3525 * TURN * t)) * swell(t, 0.001, 0.014))], { peak: 0.5 }) },
    hurt: { name: 'Hurt', wav: sound(0.36, [at(0, 1.6, tone(120, 52, 0.03, (t) => swell(t, 0.003, 0.07))), at(0, 0.9, noise(520, 1.2, (t) => swell(t, 0.002, 0.03))), at(0.05, 0.35, noise((t) => 900 - 1200 * t, 0.6, (t) => hump(t, 0.09, 0.06)))], { hard: 1.5, peak: 0.75 }) },
    'target-falls': { name: 'Target falls', wav: sound(0.85, [at(0, 1, ring([312, 688, 1175, 1740, 2610, 3480], 0.24, 0.92)), at(0, 1.4, noise(1500, 1.1, (t) => fall(t, 0.01))), at(0, 1.2, tone(125, 70, 0.02, (t) => fall(t, 0.05))), at(0.13, 0.32, ring([330, 705, 1190, 1790], 0.14, 0.9))], { hard: 1.5, peak: 0.85, echoes: [[0.093, 0.14]] }) },
    'target-rises': { name: 'Target rises', wav: sound(0.46, [...Array.from({ length: 7 }, (_, i) => at(0.03 + i * 0.041, 0.4, clack([1700 + i * 90, 2900 + i * 120, 4600], 0.006))), at(0, 0.35, noise((t) => 500 + 900 * t, 0.5, (t) => hump(t, 0.17, 0.12))), at(0.335, 1.1, clack([520, 1150, 2050, 3300], 0.05, 1))], { peak: 0.7 }) },
    'sentry-alert': { name: 'Training gun sees you', wav: sound(0.3, [at(0, 1, (t) => Math.tanh(2 * Math.sin(932 * TURN * t)) * Math.min(1, t / 0.004) * (t < 0.1 ? 1 : fall(t - 0.1, 0.012))), at(0.13, 1, (t) => Math.tanh(2 * Math.sin(1398 * TURN * t)) * Math.min(1, t / 0.004) * (t < 0.1 ? 1 : fall(t - 0.1, 0.014)))], { peak: 0.45 }) },
    'sentry-down': { name: 'Training gun stops', wav: sound(0.95, [at(0, 0.8, tone(1150, 90, 0.2, (t) => swell(t, 0.01, 0.26))), at(0, 0.4, tone(1730, 135, 0.2, (t) => swell(t, 0.01, 0.2))), at(0, 1.1, noise(3800, 1, (t) => fall(t, 0.012))), at(0.42, 1.2, clack(STEEL.map((f) => f * 0.6), 0.05, 1.2))], { peak: 0.7 }) },
    'board-breaks': { name: 'Board breaks', wav: sound(0.5, [[0, 340, 1.4], [0.011, 520, 1], [0.031, 410, 1.1], [0.052, 690, 0.7], [0.084, 460, 0.6], [0.131, 780, 0.35]].map(([time, pitch, loud]) => at(time!, loud!, snap(pitch!))).concat([at(0, 1.7, tone(130, 62, 0.03, (t) => fall(t, 0.06))), at(0.02, 0.9, grit(2800, 1100, (t) => fall(t, 0.11)))]), { hard: 1.9, peak: 0.9 }) },
    refill: { name: 'Ammunition taken', wav: sound(0.62, [at(0, 0.6, clack(STEEL.map((f) => f * 0.7), 0.05, 1)), at(0.12, 0.5, noise(1700, 1.2, (t) => hump(t, 0.09, 0.05))), at(0.21, 0.6, clack(POLYMER, 0.02, 0.9)), at(0.33, 0.7, clack(POLYMER.map((f) => f * 1.12), 0.02, 0.9)), at(0.46, 0.7, clack(STEEL, 0.03, 0.8))], { peak: 0.6 }) },
    gate: { name: 'Gate', wav: sound(2.1, [at(0, 0.8, clack(STEEL.map((f) => f * 0.5), 0.06, 1.4)), at(0.08, 1.5, noise(240, 0.9, (t) => (0.7 + 0.3 * Math.sin(17 * TURN * t)) * Math.min(1, t / 0.15) * (t < 1.7 ? 1 : fall(t - 1.7, 0.04)))), at(0.08, 0.16, noise((t) => 1500 + 160 * Math.sin(5 * TURN * t), 0.12, (t) => Math.min(1, t / 0.2) * (t < 1.7 ? 1 : fall(t - 1.7, 0.03)))), at(1.84, 1.5, clack(STEEL.map((f) => f * 0.42), 0.08, 1.8))], { hard: 1.2, peak: 0.75 }) },
    done: { name: 'Course done', wav: sound(1.5, [at(0, 0.8, bell(659.3, 0.3)), at(0.14, 0.8, bell(880, 0.32)), at(0.28, 1, bell(1108.7, 0.42))], { peak: 0.6 }) },
    // Behind the others: each noise has its own seed, in the order they are made.
    'guard-up': { name: 'Guard switched on', wav: sound(0.75, [at(0, 0.7, tone(90, 420, 0.25, (t) => swell(t, 0.3, 0.12))), at(0.05, 0.3, noise((t) => 300 + 2600 * t, 0.3, (t) => hump(t, 0.28, 0.14))), at(0.44, 0.8, bell(880, 0.05)), at(0.53, 0.8, bell(1320, 0.07))], { peak: 0.5 }) },
    'guard-alarm': { name: 'Guard has found you', wav: radio(0.52, [0.04, 0.11, 168, 560, 1750], [0.18, 0.09, 190, 720, 1200], [0.3, 0.15, 214, 480, 2050]) },
    'guard-word-1': { name: 'Guard says something 1', wav: radio(0.62, [0.04, 0.08, 148, 420, 1350], [0.14, 0.1, 160, 690, 1150], [0.28, 0.07, 150, 380, 1900], [0.38, 0.15, 132, 600, 1050]) },
    'guard-word-2': { name: 'Guard says something 2', wav: radio(0.55, [0.04, 0.12, 156, 640, 1250], [0.2, 0.06, 170, 350, 2100], [0.29, 0.17, 138, 520, 1600]) },
    'guard-word-3': { name: 'Guard says something 3', wav: radio(0.7, [0.04, 0.07, 142, 380, 1700], [0.13, 0.07, 152, 560, 1300], [0.22, 0.12, 164, 710, 1150], [0.38, 0.06, 146, 420, 1950], [0.47, 0.14, 128, 540, 980]) },
    'guard-hit': { name: 'Guard is hit', wav: sound(0.4, [at(0, 1, ring([520, 1130, 1870, 2790], 0.09, 0.9)), at(0, 1.3, noise(2600, 1, (t) => fall(t, 0.008))), ...speaks([0.03, 0.09, 240, 760, 1500], [0.13, 0.1, 176, 520, 1100])], { hard: 1.7, peak: 0.75 }) },
    'guard-down': { name: 'Guard shuts down', wav: sound(1.5, [at(0, 1, ring([430, 960, 1640, 2480], 0.12, 0.9)), at(0, 1.2, noise(3000, 1, (t) => fall(t, 0.01))), ...speaks([0.05, 0.16, 190, 640, 1300]), at(0.12, 0.7, tone(620, 48, 0.32, (t) => swell(t, 0.02, 0.36))), at(0.12, 0.35, tone(930, 72, 0.3, (t) => swell(t, 0.02, 0.28))), at(0.5, 1.6, clack(STEEL.map((f) => f * 0.42), 0.06, 2.2)), at(0.72, 1.1, clack(STEEL.map((f) => f * 0.55), 0.05, 1.4)), at(0.78, 0.5, grit(1500, 700, (t) => fall(t, 0.09)))], { hard: 1.4, peak: 0.8 }) },
  };
}
