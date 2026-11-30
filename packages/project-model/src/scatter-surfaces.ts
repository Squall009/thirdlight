/**
 * The source scatter rules read on a terrain (`scatter.ts`): its tiles as a
 * {@link ScatterSurface} in world metres.
 *
 * The ground and normal are the terrain's surface (`TerrainField`, the
 * colliders' triangles), the layer shares those its nearest sample shows
 * (baked rules under hand paint), the cavity the mean height `radius` away
 * less the point's (as the material rules' bake measures it).
 *
 * Pure.
 */
import type { ScatterGround, ScatterSurface } from './scatter';
import type { TerrainField } from './terrain-field';

/** A terrain as scatter reads it (only its loaded tiles have ground). */
export function terrainScatterSurface(field: TerrainField, excluded?: ScatterSurface['excluded'], cleared?: ScatterSurface['cleared']): ScatterSurface {
  let layers: number[] = [];
  let weights: number[] = [];
  const g: ScatterGround = {
    x: 0,
    y: 0,
    z: 0,
    slope: 0,
    wall: false,
    nx: 0,
    ny: 1,
    nz: 0,
    cavity(radius: number): number {
      let sum = 0;
      let n = 0;
      for (const [dx, dz] of [[-radius, 0], [radius, 0], [0, -radius], [0, radius]] as const) {
        const h = field.heightAt(g.x + dx, g.z + dz);
        if (h === null) continue;
        sum += h;
        n += 1;
      }
      return n === 0 ? 0 : sum / n - g.y;
    },
    layer(l: number): number {
      for (let i = 0; i < layers.length; i++) if (layers[i] === l) return weights[i]! / 255;
      return 0;
    },
  };
  return {
    at(x: number, z: number): ScatterGround | null {
      const s = field.sample(x, z);
      if (s === null) return null;
      g.x = x;
      g.y = s.height;
      g.z = z;
      g.slope = s.slope;
      [g.nx, g.ny, g.nz] = s.normal;
      layers = s.layers;
      weights = s.weights;
      return g;
    },
    ...(excluded !== undefined ? { excluded } : {}),
    ...(cleared !== undefined ? { cleared } : {}),
  };
}
