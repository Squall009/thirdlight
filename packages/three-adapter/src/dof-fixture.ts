/** The depth of field's passes on a small picture of grey levels: `post-dof.ts`'s loops on numbers, over the same arithmetic (`dof-gather.ts`). */
import { CPU_SCALAR_OPS as O } from '@thirdlight/shared';

import {
  DOF_BEFORE,
  DOF_BEFORE_TAPS,
  DOF_FAR_AWAY,
  DOF_PHASES,
  DOF_SEEN,
  dofBefore,
  dofCircle,
  dofLayers,
  dofOwn,
  dofShown,
  dofSource,
  dofTap,
  dofTaps,
  dofTileSide,
  dofUnder,
  type DofLens,
  type DofSum,
} from './dof-gather';
import { GOLDEN_ANGLE } from './surface-probes';

/** A pixel of the picture: its grey, how far away it is (m), and whether it always stays sharp. */
export interface GreyPixel {
  readonly grey: number;
  readonly at: number;
  readonly keeps?: boolean;
}

interface Source {
  readonly rgb: number;
  readonly at: number;
  readonly circle: number;
  readonly part: number;
}
const NONE: DofSum<number> = { rgb: 0, share: 0 };
const plus = (s: DofSum<number>, rgb: number, share: number): DofSum<number> => ({ rgb: s.rgb + rgb * share, share: s.share + share });
const clamp = (v: number, most: number): number => Math.min(most, Math.max(0, v));

/** The picture `at` draws, `width` × `height` pixels, in focus as `lens` has it. */
export function dofPicture(width: number, height: number, at: (x: number, y: number) => GreyPixel, lens: DofLens<number>): number[][] {
  const pixel = (x: number, y: number): { rgb: number; alpha: number; at: number; keeps: boolean } => {
    const p = at(Math.min(x, width - 1), Math.min(y, height - 1));
    return { rgb: p.grey, alpha: 1, at: p.at, keeps: p.keeps === true };
  };
  const [w, h] = [Math.ceil(width / 2), Math.ceil(height / 2)];
  const grid = <T>(of: (x: number, y: number) => T): T[][] => Array.from({ length: h }, (_, y) => Array.from({ length: w }, (__, x) => of(x, y)));
  const source = grid((x, y): Source => {
    const s = dofSource(O, [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dy]) => pixel(2 * x + dx!, 2 * y + dy!)), lens);
    return { ...s, circle: dofCircle(O, s.at, lens) };
  });
  const read = (x: number, y: number): Source => source[clamp(y, h - 1)]![clamp(x, w - 1)]!;
  const side = dofTileSide(lens.radius);
  /** How far near things blur about a texel, how far anything does, and where the nearest that is blurred is: its tile's and those beside it. */
  const reachAt = (x: number, y: number): { near: number; any: number; nearest: number } => {
    const most = { near: 0, any: 0, nearest: DOF_FAR_AWAY };
    const [left, top] = [(Math.floor(x / side) - 1) * side, (Math.floor(y / side) - 1) * side];
    for (let j = Math.max(0, top); j < Math.min(h, top + 3 * side); j++)
      for (let i = Math.max(0, left); i < Math.min(w, left + 3 * side); i++) {
        const { circle, at: away } = source[j]![i]!;
        most.near = Math.max(most.near, -circle);
        most.any = Math.max(most.any, Math.abs(circle));
        if (Math.abs(circle) >= DOF_SEEN.from) most.nearest = Math.min(most.nearest, away);
      }
    return most;
  };
  const spiral = (i: number, phase: number, phases: number, taps: number, far: number): [number, number, number] => {
    const m = i * phases + phase;
    const away = Math.sqrt((m + 0.5) / (phases * taps)) * far;
    return [away, away * Math.cos(m * GOLDEN_ANGLE), away * Math.sin(m * GOLDEN_ANGLE)];
  };
  const layers = grid((x, y) => {
    const here = read(x, y);
    const about = reachAt(x, y);
    const far = Math.max(Math.abs(here.circle), about.near);
    const own = dofOwn(O, here, about);
    let sums = { near: plus(NONE, here.rgb, own.near), far: plus(NONE, here.rgb, own.far), of: own.of };
    if (far < DOF_SEEN.from) return dofLayers(O, here, sums.near, sums.far, sums.of);
    const taps = dofTaps(O, far);
    for (let i = 0; i < taps; i++) {
      const [away, dx, dy] = spiral(i, (x % 3) + 3 * (y % 3), DOF_PHASES, taps, far);
      const tap = read(Math.floor(x + 0.5 + dx), Math.floor(y + 0.5 + dy));
      const gives = dofTap(O, here, tap, away, about);
      sums = { near: plus(sums.near, tap.rgb, gives.near), far: plus(sums.far, tap.rgb, gives.far), of: sums.of + gives.of };
    }
    return dofLayers(O, here, sums.near, sums.far, sums.of);
  });
  const evened = grid((x, y) => {
    const even = (of: (l: (typeof layers)[number][number]) => DofSum<number>, share: number): DofSum<number> => {
      let sum = NONE;
      let weight = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const k = dx === 0 && dy === 0 ? 1 : share;
          const l = of(layers[clamp(y + dy, h - 1)]![clamp(x + dx, w - 1)]!);
          sum = { rgb: sum.rgb + l.rgb * k, share: sum.share + l.share * k };
          weight += k;
        }
      return { rgb: sum.rgb / weight, share: sum.share / weight };
    };
    const own = Math.abs(read(x, y).circle);
    return { near: even((l) => l.near, clamp(reachAt(x, y).near - 0.5, 1)), far: even((l) => l.far, clamp(own - 0.5, 1)) };
  });
  /** A layer between its texels, where the frame's pixel is. */
  const between = (of: (l: (typeof evened)[number][number]) => DofSum<number>, x: number, y: number): DofSum<number> => {
    const [u, v] = [(x + 0.5) / 2 - 0.5, (y + 0.5) / 2 - 0.5];
    let sum = NONE;
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const k = Math.abs(1 - i - (u - Math.floor(u))) * Math.abs(1 - j - (v - Math.floor(v)));
      const l = of(evened[clamp(Math.floor(v) + j, h - 1)]![clamp(Math.floor(u) + i, w - 1)]!);
      sum = { rgb: sum.rgb + l.rgb * k, share: sum.share + l.share * k };
    }
    return sum;
  };
  return Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (__, x) => {
      const p = pixel(x, y);
      const about = reachAt(x / 2, y / 2);
      if (about.any < DOF_SEEN.from || (p.keeps && about.nearest >= p.at - DOF_BEFORE.from)) return p.rgb;
      if (!p.keeps) return dofShown(O, p, between((l) => l.near, x, y), between((l) => l.far, x, y), lens).rgb;
      const far = Math.max(about.near, dofCircle(O, p.at, lens));
      let [sum, of] = [NONE, 0];
      for (let i = 0; i < DOF_BEFORE_TAPS; i++) {
        const [away, dx, dy] = spiral(i, 0, 1, DOF_BEFORE_TAPS, far);
        const tap = read(Math.floor((x + 0.5) / 2 + dx), Math.floor((y + 0.5) / 2 + dy));
        const gives = dofBefore(O, p.at, tap, away, far);
        [sum, of] = [plus(sum, tap.rgb, gives.share), of + gives.of];
      }
      return dofUnder(O, p, sum, of).rgb;
    }),
  );
}
