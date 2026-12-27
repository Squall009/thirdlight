/**
 * The light of the street through a day: as it is by itself (a clear day),
 * and the three looks its Day goes over to by the hour: dawn, dusk and night.
 * By night the light from above is the moon's.
 */
import { LOOK, type Command } from '../../starter-motion/tools/pieces.mts';

type Json = Record<string, unknown>;
const { sky, ...rest } = LOOK.args['environment'] as { sky: Json };
const GRADING = { contrast: 0.14, saturation: 0.16 };

/** One look: how high the sun is and from where (degrees), what it and the sky give, and the haze. */
const look = (presetId: string, name: string, { up, from, sun, moon = sun, shade, above, haze, exposure, grading = {} }: {
  up: number; from: number; sun: readonly [color: string, intensity: number]; moon?: readonly [color: string, intensity: number, direction?: readonly number[]]; shade: readonly [color: string, intensity: number]; above: Json; haze: readonly [color: string, density: number]; exposure: number; grading?: Json;
}): Json => {
  const [a, b] = [(from * Math.PI) / 180, (Math.max(up, 9) * Math.PI) / 180];
  const direction = [-Math.sin(a) * Math.cos(b), -Math.sin(b), -Math.cos(a) * Math.cos(b)].map((v) => Number(v.toFixed(3)));
  return {
    presetId, name,
    sky: { ...sky, sunFromLight: false, sunElevation: up, sunAzimuth: from, ...above },
    fog: { mode: 'exp2', color: haze[0], density: haze[1] },
    post: { exposure, grading: { ...GRADING, ...grading } },
    lights: [{ type: 'directional', color: moon[0], intensity: moon[1], direction: moon[2] ?? direction }, { type: 'ambient', color: shade[0], intensity: shade[1] }],
  };
};

export const DAYLIGHT: readonly Command[] = [
  {
    op: LOOK.op,
    args: { ...LOOK.args, environment: { ...rest, sky, fog: { mode: 'exp2', color: '#b9cbe0', density: 0.002 }, post: { antialias: 'smaa', grading: GRADING, bloom: { enabled: true, strength: 0.12, radius: 0.5, threshold: 1.4 } } } },
  },
  {
    op: LOOK.op,
    args: {
      environment: { presets: [
        look('dawn', 'Dawn', { up: 5, from: 70, sun: ['#ffb27a', 1.5], shade: ['#8f9cc4', 0.42], above: { rayleigh: 2.4, turbidity: 6, environmentIntensity: 0.1 }, haze: ['#d9b9a6', 0.006], exposure: 1 }),
        look('dusk', 'Dusk', { up: 2.5, from: -70, sun: ['#ff9256', 1.15], shade: ['#7f86b4', 0.4], above: { rayleigh: 2.6, turbidity: 7, environmentIntensity: 0.09 }, haze: ['#b98d86', 0.005], exposure: 1 }),
        look('night', 'Night', { up: -8, from: -60, sun: ['#8fa8e0', 0.3], moon: ['#8fa8e0', 0.32, [0.45, -0.75, -0.3]], shade: ['#5a6ca6', 0.2], above: { rayleigh: 0.6, turbidity: 2, intensity: 0.12, environmentIntensity: 0.02 }, haze: ['#141b2e', 0.007], exposure: 1.1, grading: { saturation: 0.05 } }),
      ] },
    },
  },
];
