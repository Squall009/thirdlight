/** Small levels to walk in, for the tests of this package. */
import { mulberry32 } from '@thirdlight/shared';

import type { Point, Solid, SolidShape, Turn } from './solids';
import { WalkMap } from './walk-map';
import type { Gait } from './tile';
import type { Way, WayRequest } from './ways';

export const GROWN: Gait = { height: 1.8, step: 0.3, slope: Math.PI / 4 };
const LEVEL: Turn = { x: 0, y: 0, z: 0, w: 1 };

/** Turned round an axis by so many degrees. */
export const turned = (axis: 'x' | 'y' | 'z', degrees: number): Turn => {
  const s = Math.sin((degrees * Math.PI) / 360);
  return { x: axis === 'x' ? s : 0, y: axis === 'y' ? s : 0, z: axis === 'z' ? s : 0, w: Math.cos((degrees * Math.PI) / 360) };
};

export const body = (id: string, shape: SolidShape, position: Point, rotation: Turn = LEVEL): Solid => ({ id, shape, position, rotation });

/** A box from one corner to the other. */
export function box(id: string, from: readonly [number, number, number], to: readonly [number, number, number]): Solid {
  const mid = (i: 0 | 1 | 2): number => (from[i] + to[i]) / 2;
  const half = (i: 0 | 1 | 2): number => Math.abs(to[i] - from[i]) / 2;
  return body(id, { type: 'box', hx: half(0), hy: half(1), hz: half(2) }, { x: mid(0), y: mid(1), z: mid(2) });
}

/** Ground with its top at 0. */
export const ground = (half = 20): Solid => box('ground', [-half, -1, -half], [half, 0, half]);

/** `n` upright walls and crates, two metres tall, put down anywhere within `half` of the middle and turned any way. */
export function clutter(seed: number, n: number, half: number): Solid[] {
  const r = mulberry32(seed);
  return Array.from({ length: n }, (_, i) => body(`crate-${i}`, { type: 'box', hx: 0.03 + r() * 1.5, hy: 1, hz: 0.03 + r() * r() }, { x: (r() * 2 - 1) * half, y: 1, z: (r() * 2 - 1) * half }, turned('y', r() < 0.3 ? 0 : r() * 180)));
}

/** A level to ask ways of. */
export class Level {
  readonly ways = new Map<number, Way>();
  readonly map = new WalkMap((id, way) => this.ways.set(id, way));

  constructor(solids: readonly Solid[] = [], readonly gait: Gait = GROWN) {
    for (const s of solids) this.map.put(s);
  }

  /** The way from one point to another, `work` done a step until it is there. */
  way(from: Point, to: Point, more: Partial<WayRequest> = {}, work = 20_000): Way & { readonly steps: number } {
    const id = this.map.ask(this.map.floors(this.gait), { from, to, radius: 0.3, ...more });
    for (let steps = 1; steps < 20_000; steps += 1) {
      this.map.update(work);
      const way = this.ways.get(id);
      if (way !== undefined) return { ...way, steps };
    }
    throw new Error('no answer');
  }

  /** Everything asked for and everything that changed is read. */
  settle(): void {
    for (let i = 0; i < 400; i += 1) this.map.update(50_000);
  }
}

export const at = (x: number, z: number, y = 0): Point => ({ x, y, z });
