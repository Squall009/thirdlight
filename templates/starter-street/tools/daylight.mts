/**
 * The light of the street through a day: as it is by itself (a clear day),
 * and the three looks its Day goes over to by the hour: dawn, dusk and night.
 * By night the light from above is the moon's.
 */
import { LOOK, type Command } from '../../starter-motion/tools/pieces.mts';

type Json = Record<string, unknown>;
const { sky, ...rest } = LOOK.args['environment'] as { sky: Json };
const GRADING = { contrast: 0.14, saturation: 0.16 };

/** What shines, how high it stands and where (degrees); what is over the roofs; and what comes from all sides. */
interface Look {
  readonly up: number;
  readonly from: number;
  readonly shines: readonly [color: string, intensity: number];
  readonly sky: Json;
  readonly shade: readonly [color: string, intensity: number];
  readonly haze: readonly [color: string, density: number];
  readonly exposure?: number;
  readonly saturation?: number;
}
function look(presetId: string, name: string, { up, from, shines, sky, shade, haze, exposure = 1, saturation = GRADING.saturation }: Look): Json {
  // Its light never comes in flatter than this: the whole street would lie in the shade of its houses.
  const [a, b] = [(from * Math.PI) / 180, (Math.max(up, 9) * Math.PI) / 180];
  const direction = [-Math.sin(a) * Math.cos(b), -Math.sin(b), -Math.cos(a) * Math.cos(b)].map((v) => Number(v.toFixed(3)));
  return {
    presetId, name, sky,
    fog: { mode: 'exp2', color: haze[0], density: haze[1] },
    post: { exposure, grading: { ...GRADING, saturation } },
    lights: [{ type: 'directional', color: shines[0], intensity: shines[1], direction }, { type: 'ambient', color: shade[0], intensity: shade[1] }],
  };
}
/** The sky by day with the sun low in it. */
const low = (up: number, from: number, more: Json): Json => ({ ...sky, sunFromLight: false, sunElevation: up, sunAzimuth: from, ...more });

export const DAYLIGHT: readonly Command[] = [
  {
    op: LOOK.op,
    args: { ...LOOK.args, environment: { ...rest, sky, fog: { mode: 'exp2', color: '#b9cbe0', density: 0.002 }, post: { antialias: 'smaa', grading: GRADING, bloom: { enabled: true, strength: 0.12, radius: 0.5, threshold: 1.4 } } } },
  },
  {
    op: LOOK.op,
    args: {
      environment: { presets: [
        look('dawn', 'Dawn', { up: 5, from: 70, shines: ['#ffb684', 2.6], sky: low(5, 70, { rayleigh: 2.4, turbidity: 6, environmentIntensity: 0.16 }), shade: ['#a9a6c8', 0.75], haze: ['#e2c3ae', 0.007], exposure: 1.1 }),
        look('dusk', 'Dusk', { up: 2.5, from: -70, shines: ['#ff9a5c', 2.1], sky: low(3, -70, { rayleigh: 2.6, turbidity: 7, environmentIntensity: 0.22 }), shade: ['#9a8fb8', 1.05], haze: ['#c99a88', 0.007], exposure: 1.12 }),
        look('night', 'Night', { up: 48, from: -125, shines: ['#8fa8e0', 0.34], sky: { mode: 'gradient', topColor: '#060b1c', horizonColor: '#24365f', bottomColor: '#0c111d', environmentIntensity: 0.7 }, shade: ['#5a6ca6', 0.4], haze: ['#141d33', 0.007], exposure: 1.1, saturation: 0.05 }),
      ] },
    },
  },
];
