/**
 * The local lights at a point in the air: what fog's one term (fog-light.ts) adds beside the sun and the ambient. It
 * reads the clustered light grid lit surfaces read (`cluster-gpu.ts`), the records, lists and shadow atlas of the camera
 * whose frame it fogs, never a light list of its own.
 *
 * - **The cell.** The point moved into view space by the view matrix the lists were packed with and placed through
 *   their projection (`clusterCellAt`): a post pass's quad is not the camera that packed them, and the pack is the one
 *   the fogged frame's surfaces read.
 * - **Point and spot lights** by three's distance attenuation and a spot's cone, as a lit surface takes them
 *   (`lampAttenuated`, `spotCone`): the irradiance a surface facing the light would get, as the sun's is.
 * - **Area lights (rect and line) as their centre**: the colour (× intensity, the whole of it along the facing) × the
 *   cosine from its facing to the point (either side where it lights both) over the squared distance, by the surface
 *   cache's window over its reach; the distance not taken below a half-size (the half diagonal), where the formula
 *   would grow past what a surface that near the light receives. No LTC tables: fog has no normal for them.
 * - **Shadows.** A shadowed light's shadow by ONE compare in the shadow atlas at the point as it is (no normal offset:
 *   the record's depth bias alone): fog behind a wall from a shadowed lamp is unlit. An unshadowed lamp lights fog
 *   through walls, as it lights surfaces. No cookies (a pattern on the air would need the cookie atlas, the light tables'
 *   unit), no room test (a point of fog is in no room).
 * - **Layers.** Fog is in light layer 1: a lamp whose mask leaves it out lights no fog.
 *
 * A program's shape follows the clusters' `shadows` and `areas` flags alone (the atlas's compares, the area branch), a
 * post pass's not even those: it is not built again when lamps come, so it reads whatever they may be. No program
 * binds the light tables. {@link fogLampsOf} is the CPU twin of the read, over a pack's words.
 */
import { distanceAttenuation, smoothstep } from '@thirdlight/shared';
import * as TSLTyped from 'three/tsl';

import { areaReachWindow } from './cluster-area';
import { CLUSTER_RECT, CLUSTER_SPOT, CLUSTER_TWO_SIDED, type ClusterGrid } from './cluster-build';
import { clusterCellAt, clusterIndexAt, clusterLightTexel, clusterList, clusterNodes, type ClusterNodes } from './cluster-gpu';
import { cubeShadow, lampAttenuated, spotCone, spotShadow, type ClusteredLights } from './cluster-lights';
import { decodeClusterCell, decodeClusterCubeShadow, decodeClusterLight, decodeClusterList, decodeClusterShadow } from './cluster-pack';
import type { N } from './effects-tsl';

const TSL: N = TSLTyped;
const { If, Loop, abs, cross, dot, float, int, max, select, vec3, vec4 } = TSL;

/** The light layers fog is in (a mask): layer 1. A lamp lights fog only where its mask holds one of them. */
export const FOG_LIGHT_LAYERS = 1;

/** The clusters' nodes a fog program reads, kept on the lists of `light`'s renderer at each render (the camera drawn now). */
export function fogClusterNodes(light: ClusteredLights): ClusterNodes {
  const t = clusterNodes(light.gpu);
  // The view matrix's uniform syncs them all at each render, before the frame's bindings are read.
  t.view.onRenderUpdate(() => {
    t.sync(light.gpu);
  });
  return t;
}

const fogLampSeq = new WeakMap<object, number>();

/**
 * The local lights' irradiance (vec3) at world point `p`, read through `t` (the lists `light` keeps) in a program
 * built by `builder`: summed over the cell's list as fog takes them. `any`: whatever lamps come later too, not only
 * those the lights hold now.
 */
export function fogLampsNode(builder: N, light: ClusteredLights, t: ClusterNodes, p: N, any = false): N {
  const shadows = any || light.shadows;
  const areas = any || light.areas;
  const keyed = builder !== null && typeof builder === 'object';
  const n = keyed ? (fogLampSeq.get(builder) ?? 0) : 0;
  if (keyed) fogLampSeq.set(builder, n + 1);
  const tag = n === 0 ? 'tlFogLamps' : `tlFogLamps_${n}`;
  const loopName = n === 0 ? 'fogLamp' : `fogLamp_${n}`;
  const sum = vec3(0).toVar(tag);
  const at3 = t.view.mul(vec4(p, 1)).xyz.toVar(`${tag}View`);
  const cell = clusterCellAt(t, at3).toVar(`${tag}Cell`);
  If(cell.greaterThanEqual(0), () => {
    const { at, count } = clusterList(t, cell, `${tag}List`);
    Loop({ start: int(0), end: count, type: 'int', condition: '<', name: loopName }, (vars: Record<string, N>) => {
      const index = clusterIndexAt(t, at.add(vars[loopName]!)).toVar();
      const r0 = clusterLightTexel(t, index, 0);
      const toLight = r0.xyz.sub(at3).toVar();
      const distance = toLight.length().toVar();
      If(distance.lessThan(r0.w), () => {
        const r1 = clusterLightTexel(t, index, 1).toVar();
        const r2 = clusterLightTexel(t, index, 2).toVar();
        const r3 = clusterLightTexel(t, index, 3).toVar();
        const field = int(r1.w).toVar();
        const kind = field.bitAnd(3);
        If(int(r2.w).bitAnd(FOG_LIGHT_LAYERS).notEqual(0), () => {
          const pointOrSpot = (): void => {
            const direction = toLight.div(distance.max(1e-6)).toVar();
            const colour = lampAttenuated(r0, r1, field, distance).toVar();
            If(kind.equal(CLUSTER_SPOT), () => {
              colour.mulAssign(spotCone(r2, r3, direction));
              if (shadows)
                If(r3.w.greaterThanEqual(0).and(colour.x.add(colour.y).add(colour.z).greaterThan(0)), () => {
                  colour.mulAssign(spotShadow(builder, t, int(r3.w), at3, distance, 'point'));
                });
            }).Else(() => {
              if (shadows)
                If(r3.w.greaterThanEqual(0), () => {
                  colour.mulAssign(cubeShadow(builder, t, int(r3.w), at3, distance, 'point'));
                });
            });
            sum.addAssign(colour);
          };
          if (!areas) If(kind.lessThan(CLUSTER_RECT), pointOrSpot);
          else
            If(kind.lessThan(CLUSTER_RECT), pointOrSpot).Else(() => {
              const colour = fogAreaLamp(r1.xyz, r2.xyz, r3.xyz, field, toLight, distance, r0.w).toVar();
              if (shadows)
                If(r3.w.greaterThanEqual(0), () => {
                  colour.mulAssign(cubeShadow(builder, t, int(r3.w), at3, distance, 'point'));
                });
              sum.addAssign(colour);
            });
        });
      });
    });
  });
  return sum;
}

/** An area light's irradiance at a point (`toLight` from it to the centre, `distance` its length): the centre rule, on nodes. */
function fogAreaLamp(colour: N, u: N, v: N, field: N, toLight: N, distance: N, reach: N): N {
  const facing = cross(u, v);
  const cosine = dot(facing, toLight.negate()).div(max(facing.length().mul(distance), 1e-8));
  const twoSided = field.bitAnd(CLUSTER_TWO_SIDED).notEqual(0);
  const lit = select(twoSided, abs(cosine), max(cosine, float(0)));
  const d2 = max(distance.mul(distance), dot(u, u).add(dot(v, v)));
  return colour.mul(lit.mul(areaReachWindow(distance.mul(distance), reach.mul(reach))).div(d2));
}

/** A pack as the CPU twin reads it: the packed words, its grid, the first header's word, and the matrices it was packed with. */
export interface FogLampPack {
  readonly data: Uint32Array;
  readonly grid: ClusterGrid;
  readonly listWord: number;
  /** World to the packing camera's view, and its projection (column-major, as three's `elements`). */
  readonly view: ArrayLike<number>;
  readonly projection: ArrayLike<number>;
  /** The shadow atlas's stored depth (0 … 1) at a texture coordinate (from the top left) and its side in texels (absent: no atlas, every shadow lit). */
  readonly atlas?: { readonly side: number; depthAt(u: number, v: number): number };
}

const transform = (m: ArrayLike<number>, p: readonly number[], w: number): number[] => [0, 1, 2, 3].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]! * w);
const rowDot = (row: readonly number[], p: readonly number[]): number => row[0]! * p[0]! + row[1]! * p[1]! + row[2]! * p[2]! + row[3]! * p[3]!;

/** One compare at `uv` clamped a texel inside the tile from `corner` across `size`: 1 where `ref` is at or before the stored depth. */
function tap(pack: FogLampPack, uv: readonly number[], corner: readonly number[], size: number, ref: number): number {
  const a = pack.atlas!;
  const texel = 1 / a.side;
  const c = [0, 1].map((k) => Math.min(corner[k]! + size - texel, Math.max(corner[k]! + texel, uv[k]!)));
  return ref <= a.depthAt(c[0]!, c[1]!) ? 1 : 0;
}

function spotShadowOf(pack: FogLampPack, record: number, pv: readonly number[]): number {
  const s = decodeClusterShadow(pack.data, record);
  const c = s.rows.map((r) => rowDot(r, [...pv, 1]));
  const w = Math.max(c[3]!, 1e-6);
  const uv = [c[0]! / w, c[1]! / w];
  const ref = c[2]! / w + s.bias;
  const [x, y, size] = s.rect;
  const inTile = uv[0]! >= x && uv[1]! >= y && uv[0]! <= x + size && uv[1]! <= y + size;
  if (!(inTile && c[3]! > 0 && ref <= 1)) return 1;
  return 1 + (tap(pack, uv, [x, y], size, ref) - 1) * s.intensity;
}

function cubeShadowOf(pack: FogLampPack, record: number, pv: readonly number[]): number {
  const s = decodeClusterCubeShadow(pack.data, record);
  const l = s.rows.map((r) => rowDot(r, [...pv, 1]));
  const a = l.map(Math.abs);
  const onX = a[0]! >= a[1]! && a[0]! >= a[2]!;
  const onY = !onX && a[1]! > a[0]! && a[1]! >= a[2]!;
  const face = onX ? (l[0]! > 0 ? 0 : 1) : onY ? (l[1]! > 0 ? 2 : 3) : l[2]! > 0 ? 4 : 5;
  const d = Math.max(onX ? a[0]! : onY ? a[1]! : a[2]!, 1e-6);
  const sx = onX ? l[2]! * (l[0]! > 0 ? -1 : 1) : onY ? l[0]! : l[0]! * (l[2]! > 0 ? 1 : -1);
  const sy = onX ? -l[1]! : onY ? l[2]! * (l[1]! > 0 ? 1 : -1) : -l[1]!;
  const corner = s.faces[face];
  if (corner === null || corner === undefined || d < s.near || d > s.far) return 1;
  const uv = [corner[0] + ((sx / d) * 0.5 + 0.5) * s.size, corner[1] + ((sy / d) * -0.5 + 0.5) * s.size];
  const ref = s.depth[0] + s.depth[1] / d + s.bias;
  return 1 + (tap(pack, uv, corner, s.size, ref) - 1) * s.intensity;
}

/** The local lights' irradiance at world point `p` from `pack` (the CPU twin of {@link fogLampsNode}; a plain depth buffer). */
export function fogLampsOf(pack: FogLampPack, p: readonly number[]): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  const pv = transform(pack.view, p, 1).slice(0, 3);
  const clip = transform(pack.projection, pv, 1);
  const cell = decodeClusterCell(pack.grid, (clip[0]! / clip[3]!) * 0.5 + 0.5, (clip[1]! / clip[3]!) * 0.5 + 0.5, -pv[2]!);
  if (cell < 0) return out;
  const clusters = pack.grid.tilesX * pack.grid.tilesY * pack.grid.slices;
  for (const index of decodeClusterList(pack.data, pack.listWord, clusters, cell)) {
    const l = decodeClusterLight(pack.data, index);
    const toLight = [0, 1, 2].map((k) => l.position[k]! - pv[k]!);
    const distance = Math.hypot(...toLight);
    if (!(distance < l.reach) || (l.mask & FOG_LIGHT_LAYERS) === 0) continue;
    let k: number;
    if (l.kind < CLUSTER_RECT) {
      k = distanceAttenuation(distance, l.unbounded ? 0 : l.reach, l.decay);
      if (l.kind === CLUSTER_SPOT) {
        const dir = toLight.map((v) => v / Math.max(distance, 1e-6));
        k *= smoothstep(l.cosOuter!, l.cosInner!, -(dir[0]! * l.axis![0] + dir[1]! * l.axis![1] + dir[2]! * l.axis![2]));
        if (l.shadow >= 0 && k > 0 && pack.atlas !== undefined) k *= spotShadowOf(pack, l.shadow, pv);
      } else if (l.shadow >= 0 && pack.atlas !== undefined) k *= cubeShadowOf(pack, l.shadow, pv);
    } else {
      const u = l.u!;
      const v = l.v!;
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const cosine = -(n[0]! * toLight[0]! + n[1]! * toLight[1]! + n[2]! * toLight[2]!) / Math.max(Math.hypot(...n) * distance, 1e-8);
      const lit = l.twoSided ? Math.abs(cosine) : Math.max(cosine, 0);
      const d2 = distance * distance;
      const window = Math.min(1, Math.max(0, 1 - (d2 / (l.reach * l.reach)) ** 2)) ** 2;
      k = (lit * window) / Math.max(d2, u[0] ** 2 + u[1] ** 2 + u[2] ** 2 + v[0] ** 2 + v[1] ** 2 + v[2] ** 2);
      if (l.shadow >= 0 && pack.atlas !== undefined) k *= cubeShadowOf(pack, l.shadow, pv);
    }
    for (let c = 0; c < 3; c++) out[c] = out[c]! + l.color[c]! * k;
  }
  return out;
}

