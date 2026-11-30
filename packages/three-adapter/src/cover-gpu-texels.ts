/**
 * Ground cover placed from a terrain's own texels: one draw's vertex stage
 * (`coverDrawPlacement`) takes its instance index apart into a patch (a
 * texel of the ring's patch list: its first candidate cell and its tile's
 * texture layer) and a candidate cell, and computes the copy's place, turn
 * and size, and whether it is kept, from the cell's hashes, the terrain's
 * height, normal, hole and layer texels (the same page textures the terrain
 * draws with) and the view's eye. The draws, their lists and the masks are
 * `cover-gpu.ts`'s.
 */
import { NOISE_HASH_LANES, NOISE_HASH_Y_LANE } from '@thirdlight/shared';
import type * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import type { NodeBuilder } from 'three/webgpu';
import { INTERACTOR_DEFAULTS, type RuleRange, type ScatterRule } from '@thirdlight/project-model';

import { COVER_LANES, COVER_MIN_NORMAL_Y, type CoverPlan, type CoverRing } from './cover-placement';
import { copyTurnNode, DROPPED_Y, PATCH_ROW, rotateNode, shareNode, textureNodeOf, type CoverPlacement, type TextureInput } from './cover-gpu';
import type { N } from './effects-tsl';
import { needsPreviousPlace } from './motion-vectors';
import { ROOT_COLOUR_KEY, setCopyBend, setCopyRoot, setCopySurface } from './node-materials';
import { stepOf, terrainMacroFlip, terrainPartLayerNode } from './terrain-material';
import type { TerrainCoverSurface } from './terrain-view';

/** TSL untyped: three's typings lag the node API used here. */
const TSL: N = TSLTyped;
const { Fn, If, abs, acos, clamp, dot, float, floor, instanceIndex, int, ivec2, length, max, min, normalLocal, normalize, positionLocal, positionPrevious, select, smoothstep, sqrt, texture, textureLoad, uint, uniform, vec2, vec3, vec4 } = TSL;

/** Added to a cell index before it is made unsigned (a float holds it exactly): cell indices stay within ± this. */
export const CELL_OFFSET = 8388608;
/** The lattice hash lanes (shared `NOISE_HASH_LANES`): x, z, seed, then the two mixing rounds. */
const [HX, HZ, HS, HM1, HM2] = NOISE_HASH_LANES as readonly [number, number, number, number, number];

/** The integer hash of `coverRandom` (cover-placement.ts) in the vertex stage: `seed` a uint, `ix`/`iz` uint cell indices. */
function randomNode(seed: N, ix: N, iz: N, lane: number): N {
  let h = seed.bitXor(ix.mul(uint(HX))).bitXor(iz.mul(uint(HZ))).bitXor(uint(Math.imul(lane + 1, HS) >>> 0));
  h = h.bitXor(h.shiftRight(uint(16))).mul(uint(HM1));
  h = h.bitXor(h.shiftRight(uint(13))).mul(uint(HM2));
  h = h.bitXor(h.shiftRight(uint(16)));
  return float(h.shiftRight(uint(8))).div(16777216);
}

/** A whole float (|v| < CELL_OFFSET) as the uint holding its two's complement (as `v | 0` is on the CPU). */
const asUint = (v: N): N => uint(int(v.add(CELL_OFFSET))).sub(uint(CELL_OFFSET));

/** The noise hash of the surface rules (`ruleNoise`), its top 24 bits. */
const NOISE_H = [HX, NOISE_HASH_Y_LANE, HZ, HS, HM1, HM2] as const;
function noiseHash(ix: N, iy: N, iz: N, seed: number): N {
  let h = ix.mul(uint(NOISE_H[0])).bitXor(iy.mul(uint(NOISE_H[1]))).bitXor(iz.mul(uint(NOISE_H[2]))).bitXor(uint(Math.imul(seed | 0, NOISE_H[3]) >>> 0));
  h = h.bitXor(h.shiftRight(uint(15))).mul(uint(NOISE_H[4]));
  h = h.bitXor(h.shiftRight(uint(13))).mul(uint(NOISE_H[5]));
  h = h.bitXor(h.shiftRight(uint(16)));
  return float(h.shiftRight(uint(8))).div(16777216);
}

/** `ruleNoise` in the vertex stage (value noise, smoothstep between lattice points). */
function noiseNode(p: N, seed: number): N {
  const i = floor(p).toVar();
  const f = p.sub(i);
  const s = f.mul(f).mul(vec3(3).sub(f.mul(2))).toVar();
  const ix = asUint(i.x).toVar();
  const iy = asUint(i.y).toVar();
  const iz = asUint(i.z).toVar();
  const one = uint(1);
  const lerp = (a: N, b: N, t: N): N => a.add(b.sub(a).mul(t));
  const plane = (yy: N): N => lerp(lerp(noiseHash(ix, yy, iz, seed), noiseHash(ix.add(one), yy, iz, seed), s.x), lerp(noiseHash(ix, yy, iz.add(one), seed), noiseHash(ix.add(one), yy, iz.add(one), seed), s.x), s.z);
  return lerp(plane(iy), plane(iy.add(one)), s.y);
}

/** `ruleRangeAt` in the vertex stage (the range's numbers compiled in). */
function rangeNode(r: RuleRange, v: N): N {
  const fade = r.fade ?? 0;
  let k: N = float(1);
  if (r.min !== undefined) k = k.mul(select(v.lessThan(r.min), fade > 0 ? smoothstep(0, 1, float(1).sub(float(r.min).sub(v).div(fade))) : float(0), float(1)));
  if (r.max !== undefined) k = k.mul(select(v.greaterThan(r.max), fade > 0 ? smoothstep(0, 1, float(1).sub(v.sub(r.max).div(fade))) : float(0), float(1)));
  return k;
}

/** What one draw's vertex stage reads. */
export interface CoverDrawInputs {
  readonly ring: CoverRing;
  readonly plan: CoverPlan;
  readonly rule: ScatterRule;
  readonly seed: number;
  readonly surface: TerrainCoverSurface;
  readonly page: TerrainCoverSurface['pages'][number];
  readonly patches: TextureInput;
  /** The terrain's mask texture (a layer per rule and tile; null: none, nothing read) and its side (texels). */
  readonly masks: TextureInput | null;
  readonly maskSide: number;
  /** The view's eye in the terrain's frame (x, z), shared by the source's draws. */
  readonly eye: N;
  /** The model mesh's place in the model (its node's matrix). */
  readonly local: THREE.Matrix4;
}

/** The placement of one draw's copies (built anew in each of its node builds). */
export function coverDrawPlacement(d: CoverDrawInputs): CoverPlacement {
  const local = uniform(d.local);
  return {
    place: Fn((builder: NodeBuilder) => {
      const { ring, rule, surface: s, page } = d;
      const per = uint(ring.perPatch);
      const idx = uint(instanceIndex);
      const p = idx.div(per);
      const k = idx.sub(p.mul(per));
      const texel = textureNodeOf(d.patches).load(ivec2(int(p.mod(uint(PATCH_ROW))), int(p.div(uint(PATCH_ROW))))).toVar();
      const side = uint(ring.side);
      const cz = k.div(side);
      const cx = k.sub(cz.mul(side));
      const gx = texel.x.add(float(cx)).toVar();
      const gz = texel.y.add(float(cz)).toVar();
      const layer = int(texel.z.add(0.5));
      const seed = uint(d.seed >>> 0);
      const ux = asUint(gx).toVar();
      const uz = asUint(gz).toVar();
      const rnd = (lane: number): N => randomNode(seed, ux, uz, ring.lanes + lane);
      const cell = ring.patch / ring.side;
      const x = gx.add(rnd(COVER_LANES.jx)).mul(cell).toVar();
      const z = gz.add(rnd(COVER_LANES.jz)).mul(cell).toVar();
      // Every vertex of a copy repeats its placement, so a candidate the distance alone thins (its conditions only
      // lower its odds) leaves before any texel is read: a branch the whole copy takes together.
      const dist = length(vec2(x, z).sub(d.eye)).toVar();
      const share = shareNode(d.plan.thinning, dist).mul(ring.odds).toVar();
      const keep = rnd(COVER_LANES.keep).toVar();
      const maybe = dist.greaterThanEqual(ring.inner).and(dist.lessThan(ring.outer)).and(keep.lessThan(share));
      // The mesh's own vertex, read here: three gives a shared node its value where it is first read, so a first
      // read inside the branch would hand later stages (the foliage's wind) the unplaced vertex.
      const vertex = positionLocal.toVar();
      const vertexNormal = normalLocal.toVar();
      const pos = vec3(x, DROPPED_Y, z).toVar();
      const nrm = vec3(0, 1, 0).toVar();
      const at = vec3(x, DROPPED_Y, z).toVar();
      setCopyRoot(builder, at);
      setCopyBend(builder, float(rule.bendAway ?? INTERACTOR_DEFAULTS.ruleBend));
      // The ground's colour under the copy, for a material that blends its base toward it (`rootColour`): the
      // terrain's baked albedo (its layers as drawn, from above), A 0 until the tile is baked.
      const wantsGround = (builder as unknown as { material?: THREE.Material | null }).material?.userData[ROOT_COLOUR_KEY] === true;
      const albedo = wantsGround ? (s.albedo?.(page) ?? null) : null;
      const ground = vec4(0).toVar();
      if (albedo !== null) setCopySurface(builder, ground);
      If(maybe, () => {
        // The tile under the patch (patches never straddle one): its min corner, then the cell under the point.
        const T = s.tileSize;
        const tileX = floor(texel.x.mul(cell).add(ring.patch / 2).div(T)).mul(T);
        const tileZ = floor(texel.y.mul(cell).add(ring.patch / 2).div(T)).mul(T);
        const n = s.samples - 1;
        const u = clamp(x.sub(tileX).div(s.spacing), 0, n).toVar();
        const v = clamp(z.sub(tileZ).div(s.spacing), 0, n).toVar();
        const ix = int(min(floor(u), float(n - 1))).toVar();
        const iz = int(min(floor(v), float(n - 1))).toVar();
        const fx = u.sub(float(ix)).toVar();
        const fz = v.sub(float(iz)).toVar();
        const h = (dx: number, dz: number): N => textureLoad(page.heights, ivec2(ix.add(dx), iz.add(dz))).depth(layer).toVar();
        const t00 = h(0, 0);
        const t10 = h(1, 0);
        const t01 = h(0, 1);
        const t11 = h(1, 1);
        const s00 = stepOf(t00);
        const s10 = stepOf(t10);
        const s01 = stepOf(t01);
        const s11 = stepOf(t11);
        // As the colliders' triangles (terrainCellStep).
        const lower = s00.add(s10.sub(s00).mul(fx)).add(s01.sub(s00).mul(fz));
        const upper = s11.add(s01.sub(s11).mul(float(1).sub(fx))).add(s10.sub(s11).mul(float(1).sub(fz)));
        const groundY = float(s.low).add(select(fx.add(fz).lessThanEqual(1), lower, upper).mul(s.step)).toVar();
        const bil = (a: N, b: N, c: N, e: N): N => a.add(b.sub(a).mul(fx)).add(c.add(e.sub(c).mul(fx)).sub(a.add(b.sub(a).mul(fx))).mul(fz));
        const nxz = bil(t00.ba, t10.ba, t01.ba, t11.ba).mul(2).sub(1);
        const normal = normalize(vec3(nxz.x, sqrt(max(float(1).sub(dot(nxz, nxz)), 0.0001)), nxz.y)).toVar();
        const slope = acos(min(normal.y, 1)).mul(180 / Math.PI);
        const hole = textureLoad(page.layers, ivec2(ix, iz)).depth(terrainPartLayerNode('layers', layer)).a.greaterThanEqual(0.5);
        const near = ivec2(int(min(floor(u.add(0.5)), float(n))), int(min(floor(v.add(0.5)), float(n))));
        const wts = textureLoad(page.layers, near).depth(terrainPartLayerNode('layers', layer)).toVar();
        const ids = floor(textureLoad(page.layers, near).depth(terrainPartLayerNode('indices', layer)).mul(255).add(0.5)).toVar();
        const weights = vec4(wts.r, wts.g, wts.b, max(float(1).sub(wts.r).sub(wts.g).sub(wts.b), 0));
        const shareOf = (l: number): N => dot(weights, vec4(select(abs(ids.x.sub(l)).lessThan(0.5), float(1), float(0)), select(abs(ids.y.sub(l)).lessThan(0.5), float(1), float(0)), select(abs(ids.z.sub(l)).lessThan(0.5), float(1), float(0)), select(abs(ids.w.sub(l)).lessThan(0.5), float(1), float(0))));
        // The rule's conditions (the world height and noise read world metres).
        const wy = groundY.add(s.origin[1] ?? 0);
        let f: N = float(1);
        if (rule.height !== undefined) f = f.mul(rangeNode(rule.height, wy));
        if (rule.slope !== undefined) f = f.mul(rangeNode(rule.slope, slope));
        if (rule.noise !== undefined) {
          const k = rule.noise.scale;
          const at = vec3(x.add(s.origin[0] ?? 0), wy, z.add(s.origin[2] ?? 0)).div(k);
          f = f.mul(rangeNode(rule.noise, noiseNode(at, rule.noise.seed ?? 0)));
        }
        for (const l of rule.layers ?? []) f = f.mul(rangeNode(l, shareOf(l.layer)));
        if (d.masks !== null) {
          // The rule's mask over the tile, where it has one (the patch names its layer).
          const ms = d.maskSide;
          const mt = (n * s.spacing) / ms;
          const mi = int(clamp(floor(x.sub(tileX).div(mt)), 0, ms - 1));
          const mj = int(clamp(floor(z.sub(tileZ).div(mt)), 0, ms - 1));
          // Read only where the patch names a layer: a copy's vertices all take the same way.
          const masked = float(1).toVar();
          const masks = textureNodeOf(d.masks);
          If(texel.w.greaterThanEqual(0), () => {
            masked.assign(masks.load(ivec2(mi, mj)).depth(int(texel.w.add(0.5))).r);
          });
          f = f.mul(masked);
        }
        const odds = f.mul(share).toVar();
        let kept: N = hole.not().and(normal.y.greaterThan(COVER_MIN_NORMAL_Y)).and(keep.lessThan(odds));
        if (ring.spacing > 0) {
          // `coverGivesWay`: a neighbour within the spacing, kept on the same odds, with the higher priority wins the place.
          const mine = rnd(COVER_LANES.priority).toVar();
          const gap = ring.spacing * ring.spacing;
          let gives: N = float(0).greaterThan(1);
          for (let dz = -1; dz <= 1; dz++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dz === 0) continue;
              const nux = ux.add(uint(dx >>> 0));
              const nuz = uz.add(uint(dz >>> 0));
              const nr = (lane: number): N => randomNode(seed, nux, nuz, ring.lanes + lane);
              const px = gx.add(dx).add(nr(COVER_LANES.jx)).mul(cell);
              const pz = gz.add(dz).add(nr(COVER_LANES.jz)).mul(cell);
              const near = px.sub(x).mul(px.sub(x)).add(pz.sub(z).mul(pz.sub(z))).lessThan(gap);
              const theirs = nr(COVER_LANES.priority);
              const wins = dz * 3 + dx < 0 ? theirs.greaterThanEqual(mine) : theirs.greaterThan(mine);
              gives = gives.or(near.and(nr(COVER_LANES.keep).lessThan(odds)).and(wins));
            }
          }
          kept = kept.and(gives.not());
        }
        // Its turn and size (copyRotation: a turn about up, then a lean toward the normal by `align`).
        const sc = rule.scale ?? [1, 1];
        const size = float(sc[0]).add(rnd(COVER_LANES.scale).mul(sc[1] - sc[0]));
        const quat = copyTurnNode(normal, rnd(COVER_LANES.yaw).mul(((rule.yaw ?? 360) * Math.PI) / 360), rule.align ?? 0).toVar();
        const placed = local.mul(vec4(vertex, 1)).xyz.mul(size);
        at.assign(vec3(x, groundY.sub(rule.sink ?? 0), z));
        if (albedo !== null) {
          // Baked rows run from +z on WebGL 2 (terrainMacroFlip); an unbaked texel's alpha (the sky's share) is 0.
          const tv = v.div(n);
          const a = TSL.texture(albedo, vec2(u.div(n), tv.add(float(1).sub(tv.mul(2)).mul(terrainMacroFlip)))).depth(layer).level(0);
          ground.assign(vec4(a.rgb, select(a.a.greaterThan(0.002), float(1), float(0))));
        }
        pos.assign(select(kept, rotateNode(quat, placed).add(at), pos));
        nrm.assign(rotateNode(quat, normalize(local.mul(vec4(vertexNormal, 0)).xyz)));
      });
      positionLocal.assign(pos);
      // Motion vectors: a copy stands still (its last place is this one).
      if (needsPreviousPlace(builder)) positionPrevious.assign(pos);
      normalLocal.assign(nrm);
    }, 'void') as unknown as () => void,
  };
}
