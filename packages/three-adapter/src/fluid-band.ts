/**
 * Where a voxel world's near water gives way to its far water: a band round
 * the eye over which the one thins as the other fills in, so no edge between
 * them shows.
 *
 * - **Two steps.** Coming from the eye, the near water's waves first sink to
 *   the level the far water lies at (only their shape: as they sink a pixel
 *   shows more and more of them by itself, as every pixel of the far water
 *   does, fluid-filter.ts `raisedView`); past that the two are the same
 *   picture, and the near one's pixels go by the dither every fade draws
 *   with (dither-fade.ts) while the far one keeps exactly the pixels it lets
 *   go. A pixel is drawn by one of them, never by neither.
 * - **Where it ends** follows how far out near water is really drawn
 *   (voxel-fluid-handover.ts), short of the ring's own ragged edge.
 * - **What gives way** is near water the far field holds too
 *   ({@link FLUID_HELD_ATTRIBUTE}): a brook too narrow for the far field, or
 *   water under a bridge, stays whole to the ring's end.
 *
 * The band lies round the eye the world is drawn near for: a picture's own,
 * and for a camera that is no picture's (a mirror's, a map's) the first
 * one's. So both sides agree on it in every picture.
 */
import type * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import { ditherThreshold } from './dither-fade';
import type { N } from './effects-tsl';
import { MOST_VIEWS } from './view-cull';
import { viewNumberOf } from './view-hidden';

const TSL: N = TSLTyped;
const { float, length, mix, smoothstep, uniform } = TSL;

/** The shares of the band's end at which the waves begin to sink, and at which the near water, flat now, begins to go. */
const SINK_FROM = 0.7;
const GO_FROM = 0.88;

/** The end of no band (metres): out of any view's reach. */
export const NO_FLUID_BAND_M = 1e8;

/** `mesh.userData[FLUID_BAND_KEY]`: what holds how far from the eye a near water mesh ends (absent: it never does). */
export const FLUID_BAND_KEY = '__tlFluidBand';

/** What a world's near and far water share: where the last of the near water is gone (metres from the eye over the ground), by picture number. */
export class FluidBandEnds {
  readonly endM: number[] = new Array<number>(MOST_VIEWS).fill(NO_FLUID_BAND_M);

  /** In what `camera` draws. */
  of(camera: THREE.Camera): number {
    return this.endM[viewNumberOf(camera)]!;
  }
}

/** A near water vertex the far field holds the water of (1), or not (0): only the first give way. */
export const FLUID_HELD_ATTRIBUTE = 'voxelFluidHeld';

/** A band as a program reads it. */
export interface FluidBand {
  /** Metres from the eye at which the last of the near water is gone (a node, float). */
  readonly end: N;
  /** The eye over the ground (world x and z; a node, vec2). */
  readonly eye: N;
}

/** The drawn mesh's own band end (one node for every near water program). */
export const objectBandEnd: N = uniform(NO_FLUID_BAND_M).onObjectUpdate(({ object, camera }: { object: THREE.Object3D; camera: THREE.Camera }) => (object.userData[FLUID_BAND_KEY] as FluidBandEnds | undefined)?.of(camera) ?? NO_FLUID_BAND_M);

/** Metres from the band's eye to a world point, over the ground (as the detail ring is measured). */
const bandDistance = (b: FluidBand, world: N): N => length(world.xz.sub(b.eye));

/** The share of its pixels the near water keeps `distance` metres from the eye. */
const nearShare = (b: FluidBand, distance: N): N => float(1).sub(smoothstep(b.end.mul(GO_FROM), b.end, distance));

/** The share of their height the waves keep at a world point. */
export const bandWaves = (b: FluidBand, world: N): N => float(1).sub(smoothstep(b.end.mul(SINK_FROM), b.end.mul(GO_FROM), bandDistance(b, world)));

/** Whether the near water draws this pixel, at `world` (`going`: 1 where it gives way, 0 where it stays whole). */
export const nearKeeps = (b: FluidBand, world: N, going: N): N => ditherThreshold.lessThan(mix(float(1), nearShare(b, bandDistance(b, world)), going));

/**
 * Whether the far water draws this pixel, at `world`, where the near water may: those the near water lets go. `slack`:
 * metres the near water seen through this pixel may be farther (the two may lie at slightly different heights).
 */
export const farKeeps = (b: FluidBand, world: N, slack: N): N => ditherThreshold.greaterThanEqual(nearShare(b, bandDistance(b, world).add(slack)));
