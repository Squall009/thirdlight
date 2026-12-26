/**
 * The far water's program: the near fluid's look (fluid-shader.ts) on a voxel
 * world's far water, whose faces are level rectangles with the bed's depth
 * at their corners (voxel-far-liquid.ts). The waves, the detail pattern, the
 * colours by depth, the shore's foam and the seeing-through are the near
 * water's own functions at a pixel, so the two sides of the hand-over
 * (fluid-band.ts) are one picture.
 *
 * - **What the near water has and this does not.** Its vertices do not move:
 *   the waves are looked for along the view ray at each pixel (fluid-filter.ts
 *   `raisedView`), which is what the near water comes to before it goes. No
 *   flow is stored for it, so a river's pattern stands still but for the
 *   drift; ripples lie round the eye only.
 * - **Its waves** are the near ones at the hand-over, and stray from their
 *   even set with the distance (fluid-far-waves.ts), or a hillside's view
 *   of a sea would show them crossing in rows.
 * - **Depth.** Over ground the near field draws, what the water covers is in
 *   the scene's depth at the camera's own measure and is read there, as near:
 *   the waterline and the shallows are the same on both sides. Over the far
 *   field's ground, which writes a depth of its own (far-depth.ts), it is the
 *   stored bed's, along the view ray.
 * - **The shore** is not stored: how shallow the water is over how steeply
 *   its bed falls is about how far off its waterline lies. The fall is the
 *   scene's own from one pixel to the next where its depth is read, never
 *   much more than the rectangle's (or whatever stands before the water
 *   would wear a rim of foam), and the rectangle's elsewhere.
 * - **Two parts.** Water a view ray cannot see through draws opaque among the
 *   first draws of the frame ({@link FarFluidPart} `deep`): it hides what
 *   lies under it from the depth pyramid's culling, and most far water at a
 *   low angle is of this kind. The rest (`clear`) is blended as near water
 *   is. A pixel is of one part, told by its stored depth along the ray; a
 *   rectangle with no pixel of a part is dropped before it is rastered, so
 *   hardly a pixel is worked out twice.
 */
import type { FluidTierSettings } from '@thirdlight/project-model';
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import type { FluidBand } from './fluid-band';
import { farChop, strayWaves } from './fluid-far-waves';
import { facingEye, fluidFootprint, footprintOn } from './fluid-filter';
import { brokenFoam, eyeBelow, fluidDetail, FLUID_DEPTH_CAP_M, fluidLook, fluidOrder, fluidShoreFoam, gustShare, pixelWaves, sceneThickness, shoreCalm, wearFluidLook, type FluidEnv, type FluidGraphDraw, type FluidPixel, type FluidUniforms } from './fluid-shader';
import type { GraphFluid } from './material-graph-types';

const TSL: N = TSLTyped;
const { abs, cameraPosition, clamp, dFdx, dFdy, float, length, max, min, mix, normalize, positionWorld, select, sqrt, varying, vec2, vec3 } = TSL;

/** Where far water sorts among the transparent draws: right after the near water (fluid-shader.ts `FLUID_RENDER_ORDER`), before the rest. */
export const FAR_FLUID_RENDER_ORDER = -0.5;

/** The most of what lies behind that water of the `deep` part may let through (it is left out there: under what an eye tells from none). */
const FAR_FLUID_UNSEEN = 0.012;
/** How much a view ray's liquid must take away for that: the exponent of the light through it. */
export const FAR_FLUID_DEEP = -Math.log(FAR_FLUID_UNSEEN);
/** The least and the most a bed is taken to fall over a metre: a level shelf's waterline is nowhere near, and the foam along a steep bank ends where the water is as deep as the foam is wide, as near water's does. */
const LEAST_FALL = 0.04;
const MOST_FALL = 1;
/** The most a pixel's own fall may be against its rectangle's (whose corners take the mean of a cell's bed), and over it. */
const FALL_OVER_RECT = 2.5;
const FALL_OVER_LEVEL = 0.05;

/** The part of the far water a draw draws: what no eye sees through (`deep`), or the rest (`clear`). */
export type FarFluidPart = 'deep' | 'clear';

/** What a far water vertex says of its rectangle (nodes of the vertex stage). */
export interface FarFluidSurface {
  /** Metres down to the bed at the vertex. */
  readonly depth: N;
  /** Metres the rectangle's bed falls over a metre. */
  readonly fall: N;
  /** 1 where the near field draws the ground under it (at the camera's own depth), 0 where the far field does. */
  readonly onNear: N;
}

/** A far water rectangle as the eye sees it, the same at each of its corners (nodes of the vertex stage). */
export interface FarFluidRect {
  /** Metres from the eye, over the ground, to its nearest and to its farthest point. */
  readonly near: N;
  readonly far: N;
  /** The eye's height over it (metres; negative: under it). */
  readonly height: N;
  /** Its least and its greatest depth (metres). */
  readonly least: N;
  readonly most: N;
}

/** The far water's draw of one view, which every liquid's program draws with. */
export interface FarFluidDraw {
  /** Its own among the page's views (a compiled graph is kept by it: it holds this draw's nodes). */
  readonly key: string;
  /** Where near water gives way to it. */
  readonly band: FluidBand;
  /** The vertex's place (the mesh's own frame). */
  readonly position: N;
  readonly surface: FarFluidSurface;
  readonly rect: FarFluidRect;
  /** Whether a pixel is the far water's to draw. */
  readonly keep: N;
  /** The vertex's clip position; a rectangle that `drawn` says has nothing to draw goes. */
  clip(drawn: N): N;
}

/** How fast a view ray's light goes in the liquid (absorbed or lost in its haze, whichever takes more: what `fluidLook` sees through is no more than that leaves). */
const extinction = (p: FluidUniforms): N => max(p.absorption, p.scattering);

/** Whether no eye sees through `along` metres of the liquid (a bool node). */
const unseen = (p: FluidUniforms, along: N, spare = 1): N => extinction(p).mul(along).greaterThan(FAR_FLUID_DEEP * spare);
/** Metres of liquid `depth` metres deep a view ray at `sine` to the surface crosses. */
const crossed = (depth: N, sine: N): N => min(depth.div(sine), FLUID_DEPTH_CAP_M);
/** The part a pixel of water `depth` metres deep is of, whose view ray meets the surface at `sine` (true: the `deep` part's). */
export const farFluidDeep = (p: FluidUniforms, depth: N, sine: N): N => unseen(p, crossed(depth, sine));

/** Metres from the waterline of water `depth` metres deep over a bed falling `fall` metres a metre. */
const shoreOff = (depth: N, fall: N): N => depth.div(clamp(fall, LEAST_FALL, MOST_FALL));

/** How much `v` changes over a metre of ground at a pixel over the ground point `ground` (vec2 x, z), by the pixels beside it. */
function fallAt(v: N, ground: N): N {
  const [gx, gy] = [dFdx(ground), dFdy(ground)];
  const [vx, vy] = [dFdx(v), dFdy(v)];
  const area = gx.x.mul(gy.y).sub(gx.y.mul(gy.x));
  return length(vec2(vx.mul(gy.y).sub(vy.mul(gx.y)), vy.mul(gx.x).sub(vx.mul(gy.x)))).div(max(abs(area), 1e-12));
}

/** The far water at a pixel: the near fluid's terms there, and whether it is of the `deep` part. */
function farPixel(p: FluidUniforms, draw: FarFluidDraw, env: FluidEnv, normalMap: THREE.Texture | null, rows: number, part: FarFluidPart | null): { pixel: FluidPixel; deep: N; shore: N; vertical: N; waveNormal: N } {
  const s = varying(vec3(draw.surface.depth, draw.surface.fall, draw.surface.onNear));
  const to = normalize(positionWorld.sub(cameraPosition));
  const sine = max(abs(to.y), 1e-3);
  const below = eyeBelow();
  const above = float(1).sub(below);
  const stored = crossed(s.x, sine);
  const deep = farFluidDeep(p, s.x, sine).and(below.lessThan(0.5));
  // The deep part is drawn before the scene's depth is copied.
  const thickness = (part === 'deep' ? stored : select(s.z.greaterThan(0.5), sceneThickness(), stored)).mul(above);
  const vertical = thickness.mul(sine);
  const ground = positionWorld.xz;
  // Every pixel works its fall out, whichever it takes: a neighbour's depth is read outside any branch.
  const fall = part === 'deep' ? s.y : mix(s.y, min(fallAt(vertical, ground), s.y.mul(FALL_OVER_RECT).add(FALL_OVER_LEVEL)), s.z);
  const shore = shoreOff(vertical, fall);
  const foot = fluidFootprint(positionWorld);
  const far = strayWaves(p, env, draw.band, ground);
  const wind = env.wind(ground, gustShare(foot)).xyz;
  const calm = shoreCalm(shore);
  const waves = pixelWaves(p, env, rows, far.at, wind, calm, foot, below, float(1), far.swell);
  // The chop and the pattern ride on the waves: they are read where the view ray meets those.
  const met = ground.sub(waves.view.shift);
  const chop = farChop(env, far, p, waves.slope, met, wind.xy, foot);
  const detail = fluidDetail(p, env, normalMap, met, null, footprintOn(foot, waves.normal, waves.flat2, below), float(1), true);
  const bend = detail.pattern.xy.mul(p.normalScale).sub(chop.slopes);
  const facing = facingEye(waves.normal.add(vec3(bend.x, 0, bend.y)), foot, waves.flat2.add(detail.flat2).add(chop.flat2), below);
  const normalWorld = facing.mul(select(below.greaterThan(0.5), float(-1), float(1)));
  const foam = brokenFoam(fluidShoreFoam(p, env, shore, foot), detail.pattern);
  return { pixel: { normalWorld, hidden: waves.hidden.add(detail.hidden).add(chop.hidden), thickness, foam, below }, deep, shore, vertical, waveNormal: waves.normal };
}

/** Whether a rectangle may hold a pixel of `part` (a bool node): its deepest water where the eye looks at it most flatly is not seen through, its shallowest where it looks down on it most squarely is. */
export function farFluidRectHolds(p: FluidUniforms, r: FarFluidRect, part: FarFluidPart): N {
  const h = max(abs(r.height), 1e-3);
  const sine = (distance: N): N => h.div(sqrt(h.mul(h).add(distance.mul(distance))));
  const under = r.height.lessThan(0);
  // A little to spare: a corner's sums and a pixel's round differently.
  return part === 'deep' ? unseen(p, crossed(r.most, sine(r.far)), 0.98).and(under.not()) : unseen(p, crossed(r.least, sine(r.near)), 1.02).not().or(under);
}

/**
 * Makes `m` liquid `p`'s far water of `part`, drawn as `draw` says at the tier's `terms` (the refraction, the waves'
 * rows), with the liquid's `normalMap` (null: the engine's pattern).
 */
export function applyFarFluidShader(m: THREE.MeshStandardNodeMaterial, part: FarFluidPart, p: FluidUniforms, draw: FarFluidDraw, env: FluidEnv, terms: FluidTierSettings, normalMap: THREE.Texture | null = null): void {
  const f = farPixel(p, draw, env, normalMap, terms.waveRows, part);
  if (part === 'deep') {
    m.transparent = false;
    m.depthWrite = m.depthTest = true;
    m.side = THREE.FrontSide;
  } else fluidOrder(m);
  m.positionNode = draw.position;
  m.vertexNode = draw.clip(farFluidRectHolds(p, draw.rect, part));
  m.maskNode = draw.keep.and(part === 'deep' ? f.deep : f.deep.not());
  wearFluidLook(m, fluidLook(p, f.pixel, part === 'deep' ? 'none' : terms.refraction ? 'bent' : 'blended'));
}

/**
 * The fluid terms a graph drawn as liquid `p`'s far water reads (its `fluid` node), and what its draw keeps. A graph's
 * opacity is its own, so its far water is all of one part, blended as near.
 */
export function farFluidGraphInputs(p: FluidUniforms, draw: FarFluidDraw, env: FluidEnv, terms: FluidTierSettings): FluidGraphDraw & { graph: GraphFluid } {
  const f = farPixel(p, draw, env, null, terms.waveRows, null);
  const still = { flowDirection: vec2(0, 0), flowSpeed: float(0), rippleHeight: float(0), rippleNormal: vec3(0, 1, 0), waveHeight: float(0) };
  const { depth, fall } = draw.surface;
  return {
    graph: {
      key: `fluid-far ${draw.key}`,
      fragment: { ...still, depth: f.vertical, shoreDistance: f.shore, foam: f.pixel.foam, waveNormal: f.waveNormal, below: f.pixel.below },
      vertex: { ...still, depth, shoreDistance: shoreOff(depth, fall), foam: float(0), waveNormal: vec3(0, 1, 0), below: select(draw.rect.height.lessThan(0), float(1), float(0)) },
    },
    vertexOffset: draw.position.sub(TSL.positionGeometry),
    keep: draw.keep,
    clip: draw.clip(TSL.bool(true)),
  };
}
