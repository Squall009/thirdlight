/** Small levels to walk in, for the tests of this package. */
import { mulberry32 } from '@thirdlight/shared';

import type { Places, PlacesRequest } from './places';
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

/** Whether nothing of these boxes, none of which is turned, is between two points. */
export const clearOf = (solids: readonly Solid[]) => (a: Point, b: Point): boolean =>
  solids.every(({ shape, position }) => {
    if (shape.type !== 'box') return true;
    let [from, to] = [0, 1];
    for (const [k, half] of [['x', shape.hx], ['y', shape.hy], ['z', shape.hz]] as const) {
      const d = b[k] - a[k];
      const at = a[k] - position[k];
      if (d === 0) {
        if (Math.abs(at) > half) return true;
        continue;
      }
      const [near, far] = [(-half - at) / d, (half - at) / d];
      from = Math.max(from, Math.min(near, far));
      to = Math.min(to, Math.max(near, far));
    }
    return from >= to;
  });

/** `n` upright walls and crates, two metres tall, put down anywhere within `half` of the middle and turned any way. */
export function clutter(seed: number, n: number, half: number): Solid[] {
  const r = mulberry32(seed);
  return Array.from({ length: n }, (_, i) => body(`crate-${i}`, { type: 'box', hx: 0.03 + r() * 1.5, hy: 1, hz: 0.03 + r() * r() }, { x: (r() * 2 - 1) * half, y: 1, z: (r() * 2 - 1) * half }, turned('y', r() < 0.3 ? 0 : r() * 180)));
}

/** A level to ask ways of. */
export class Level {
  readonly ways = new Map<number, Way>();
  readonly map = new WalkMap();

  constructor(solids: readonly Solid[] = [], readonly gait: Gait = GROWN) {
    for (const s of solids) this.map.put(s);
  }

  /** Asks for a way, which is in `ways` once it was found. */
  ask(request: WayRequest, gait = this.gait): number {
    const id = this.map.ask(this.map.floors(gait), request, (way) => void this.ways.set(id, way));
    return id;
  }

  /** The way from one point to another, `work` done a step until it is there. */
  way(from: Point, to: Point, more: Partial<WayRequest> = {}, work = 20_000): Way & { readonly steps: number } {
    const id = this.ask({ from, to, radius: 0.3, ...more });
    for (let steps = 1; steps < 20_000; steps += 1) {
      this.map.update(work);
      const way = this.ways.get(id);
      if (way !== undefined) return { ...way, steps };
    }
    throw new Error('no answer');
  }

  /** The places somebody 0.6 m wide finds from where they stand, `work` done a step until they are there. */
  places(request: Omit<PlacesRequest, 'radius'>, work = 20_000): Places & { readonly steps: number } {
    let found: Places | null = null;
    this.map.askPlaces(this.map.floors(this.gait), { radius: 0.3, ...request }, (p) => void (found = p));
    for (let steps = 1; steps < 20_000; steps += 1) {
      this.map.update(work);
      if (found !== null) return { ...(found as Places), steps };
    }
    throw new Error('no answer');
  }

  /** Everything asked for and everything that changed is read. */
  settle(): void {
    for (let i = 0; i < 400; i += 1) this.map.update(50_000);
  }
}

export const at = (x: number, z: number, y = 0): Point => ({ x, y, z });
