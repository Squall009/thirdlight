/**
 * How a mesh particle stands and moves (the Mesh particles output): upright
 * and turned by its rotation, or facing the way it goes and rolled by it; its
 * wings beating, or its body waving from nose to tail. All of it in the
 * vertex stage, from the model's own shape (no bones, no clip), so a flock of
 * a thousand is one draw and no work on the main thread.
 *
 * Every particle keeps time of its own, from the random number it was born
 * with: where in the beat it is, how its pace drifts round the output's, when
 * it glides. The beat is counted on the CPU, where it stays exact however
 * long a game runs; what the shader reads of it starts over every
 * {@link BEAT_ROUND} beats, with no jump.
 */
import * as TSLTyped from 'three/tsl';

import { drawValue, type EffectDrawValues, type ParticleData } from './effects-share';
import type { N } from './effects-tsl';
import * as THREE from 'three';

const TSL: N = TSLTyped;
const { float, vec3, select } = TSL;

export type MeshOrient = 'upright' | 'velocity';
export type MeshMotion = 'none' | 'flap' | 'swim';

/** Beats in which every particle's drift and glides come round (five seconds of a bird's four a second). */
export const BEAT_ROUND = 20;
/** How far a particle's beat runs ahead of the output's and falls behind, in beats: its pace drifts by a fifth. */
const DRIFT = 0.6;

/** At an amount of 1: how far a wing swings up and down (radians), and how far up it is held in a glide. */
const FLAP_ANGLE = 0.8;
const GLIDE_ANGLE = 0.16;
/** The wing tip follows the shoulder by this much of a beat (radians), so the wing bends. */
const FLAP_LAG = 1.1;
/** The share of the half width the shoulder takes: within it the body stays as it is. */
const SHOULDER = [0.05, 0.3] as const;
/** The outer wing drawn in on the way up (a share of its length), and the body's rise and fall (of the half width). */
const FLAP_FOLD = 0.25;
const FLAP_BOB = 0.07;
/** At an amount of 1: how far the nose and the tail swing out (of the body's length), and the waves along it. */
const SWIM_NOSE = 0.015;
const SWIM_TAIL = 0.09;
const SWIM_WAVES = 0.9;

const TURN = Math.PI * 2;

/** Count `seconds` more of `beats` a second (`total`: the beats so far) into what the draw reads; returns the new total. */
export function countBeats(v: EffectDrawValues, total: number, o: { beats: number; amount: number; glide: number; seconds: number }): number {
  const sum = total + o.beats * o.seconds;
  const now = sum - Math.floor(sum / BEAT_ROUND) * BEAT_ROUND;
  v.beatBefore.copy(v.beat);
  v.beat.set(now - Math.floor(now), now / BEAT_ROUND, Math.max(0, o.amount), Math.max(0, Math.min(1, o.glide)));
  return now;
}

/** What a model's shape gives its motion: half its width, its nose (+Z) and its tail. */
export function measureBody(boxes: readonly THREE.Box3[], out: THREE.Vector3): void {
  const all = new THREE.Box3();
  for (const b of boxes) all.union(b);
  if (all.isEmpty()) return;
  out.set(Math.max(1e-6, Math.abs(all.min.x), Math.abs(all.max.x)), all.max.z, Math.min(all.min.z, all.max.z - 1e-6));
}

/** Turns the model's axes into the world's for one particle (a direction or an offset). */
export function meshAxes(orient: MeshOrient, d: ParticleData, velocity: N): (v: N) => N {
  const rot = d.sizeRot.z.mul(Math.PI / 180);
  const c = TSL.cos(rot);
  const s = TSL.sin(rot);
  if (orient === 'upright') return (v) => vec3(v.x.mul(c).add(v.z.mul(s)), v.y, v.z.mul(c).sub(v.x.mul(s)));
  const speed = TSL.length(velocity);
  const forward = select(speed.greaterThan(1e-6), velocity.div(TSL.max(speed, 1e-12)), vec3(0, 0, 1)).toVar();
  // up × forward: the model's +X, level. One going straight up or down keeps the world's.
  const level = vec3(forward.z, 0, forward.x.negate());
  const flat = TSL.length(level);
  const side = select(flat.greaterThan(1e-4), level.div(TSL.max(flat, 1e-12)), vec3(1, 0, 0)).toVar();
  const up = TSL.cross(forward, side).toVar();
  const x = side.mul(c).add(up.mul(s)).toVar();
  const y = up.mul(c).sub(side.mul(s)).toVar();
  return (v) => x.mul(v.x).add(y.mul(v.y)).add(forward.mul(v.z));
}

/** The model's vertex and normal as the motion has them `beat` into it. */
export interface MovedVertex {
  readonly position: N;
  readonly normal: N;
}

/** The vertex `p` with normal `n` (model space) of a particle whose beat counts as `beat` (`EffectDrawValues.beat`). */
export function meshMotion(motion: MeshMotion, d: ParticleData, velocity: N, beat: N, p: N, n: N): MovedVertex {
  if (motion === 'none') return { position: p, normal: n };
  const body = drawValue(new THREE.Vector3(1, 1, -1), (v) => v.body);
  const own = d.sizeRot.w;
  const phase = beat.x
    .add(own)
    .add(TSL.sin(beat.y.add(own.mul(7.3)).mul(TURN)).mul(DRIFT))
    .mul(TURN);
  // It glides while a triangle wave of its own is below its share of the time, more of it on the way down, none on a climb.
  const rise = velocity.y.div(TSL.max(TSL.length(velocity), 1e-3));
  const share = TSL.min(beat.w.mul(TSL.clamp(float(1).sub(rise.mul(3)), 0, 2)), 1).mul(1.1);
  const beating = TSL.smoothstep(share.sub(0.1), share, TSL.abs(TSL.fract(beat.y.add(own.mul(13.7))).mul(2).sub(1))).toVar();
  return motion === 'flap' ? flap(phase, beating, beat.z, body, p, n) : swim(phase, beating.mul(beat.z), body, p, n);
}

function flap(phase: N, beating: N, amount: N, body: N, p: N, n: N): MovedVertex {
  const half = body.x;
  const out = TSL.abs(p.x).div(half).toVar();
  const at = phase.sub(out.mul(FLAP_LAG)).toVar();
  const swing = TSL.sin(at).mul(FLAP_ANGLE).mul(beating);
  const held = float(1).sub(beating).mul(GLIDE_ANGLE);
  // The left wing (+X) turns one way about the body and the right one the other.
  const angle = swing.add(held).mul(amount).mul(TSL.smoothstep(SHOULDER[0], SHOULDER[1], out)).mul(TSL.sign(p.x)).toVar();
  const c = TSL.cos(angle);
  const s = TSL.sin(angle);
  const folded = p.x.mul(float(1).sub(TSL.max(TSL.cos(at), 0).mul(beating).mul(TSL.min(amount, 1)).mul(out).mul(FLAP_FOLD)));
  const bob = TSL.sin(phase).mul(beating).mul(amount).mul(half).mul(-FLAP_BOB);
  return {
    position: vec3(folded.mul(c).sub(p.y.mul(s)), folded.mul(s).add(p.y.mul(c)).add(bob), p.z),
    normal: vec3(n.x.mul(c).sub(n.y.mul(s)), n.x.mul(s).add(n.y.mul(c)), n.z),
  };
}

function swim(phase: N, amount: N, body: N, p: N, n: N): MovedVertex {
  const length = body.y.sub(body.z);
  // 0 at the nose, 1 at the tail.
  const along = TSL.clamp(body.y.sub(p.z).div(length), 0, 1).toVar();
  const at = phase.sub(along.mul(TURN * SWIM_WAVES)).toVar();
  const reach = along.mul(along).mul(SWIM_TAIL - SWIM_NOSE).add(SWIM_NOSE).toVar();
  const out = TSL.sin(at).mul(reach).mul(length).mul(amount);
  // The body's slope there turns the normal with it (a sideways shear: the length cancels).
  const slope = along
    .mul(2 * (SWIM_TAIL - SWIM_NOSE))
    .mul(TSL.sin(at))
    .sub(reach.mul(TURN * SWIM_WAVES).mul(TSL.cos(at)))
    .mul(amount);
  return { position: vec3(p.x.add(out), p.y, p.z), normal: vec3(n.x, n.y, n.z.add(slope.mul(n.x))) };
}
