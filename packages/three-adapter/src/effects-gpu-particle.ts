/**
 * What one thread of an effect's passes does: clears a particle's place,
 * moves a particle on, or gives birth to one. A system's own passes
 * (effects-gpu.ts) and the ones many systems share (effects-gpu-joint.ts)
 * do it alike; what lies where, and which blocks run, they say.
 */
import * as TSLTyped from 'three/tsl';

import { declare, type ParticleVars } from './effects-gpu-blocks';
import { hashFloat, TslRng, type N } from './effects-tsl';

/** TSL untyped (see effects-tsl.ts). */
const TSL: N = TSLTyped;
const { If, float, int, uint, vec3, vec4 } = TSL;

/** vec4s per slot in the state, and each field's index. */
export const GPU_STATE_STRIDE = 6;
export const GPU_STATE_FIELDS = { posAge: 0, velLife: 1, color: 2, baseColor: 3, sizeRot: 4, massRand: 5 } as const;
export type StateField = keyof typeof GPU_STATE_FIELDS;

/** Field `k` ({@link GPU_STATE_FIELDS}) of particle `i` of the whole state. */
export const storedField = (state: N, i: N, k: number): N => state.element(i.mul(GPU_STATE_STRIDE).add(k));

/** The particles of one system of one play, each by its number among them. */
export interface PlayParticles {
  readonly capacity: N;
  field(name: StateField, local: N): N;
  serial(local: N): N;
  /** The free list, and how many are on it (atomic). */
  dead(place: N): N;
  readonly deadCount: N;
}

/** Clear place `local`: its particle is dead, and with all the others the free list is full. */
export function clearParticle(of: PlayParticles, local: N): void {
  of.field('massRand', local).assign(vec4(1, 0, 0, 0));
  of.dead(local).assign(uint(of.capacity).sub(uint(1)).sub(local));
  If(local.equal(uint(0)), () => {
    TSL.atomicStore(of.deadCount, int(of.capacity));
  });
}

/** Move particle `local` on, if it is alive: `age` is what becomes of its age and `run` applies the Update chain (`killed`: set by a block that ends it). */
export function stepParticle(of: PlayParticles, local: N, when: N, dt: N, age: (older: N) => N, run: (p: ParticleVars, serial: N, killed: N) => void): void {
  const mr = of.field('massRand', local).toVar();
  If(when.and(mr.z.greaterThan(0.5)), () => {
    const pa = of.field('posAge', local).toVar();
    const vl = of.field('velLife', local).toVar();
    const sr = of.field('sizeRot', local).toVar();
    // Declared here (not where first used, which may be inside a branch): the writes below read them.
    const bc = of.field('baseColor', local).toVar();
    const p: ParticleVars = {
      pos: declare(vec3(0), pa.xyz),
      vel: declare(vec3(0), vl.xyz),
      age: declare(float(0), age(pa.w.add(dt))),
      life: declare(float(0), vl.w),
      baseColor: declare(vec4(0), bc),
      color: declare(vec4(0), bc),
      baseSize: declare(float(0), sr.y),
      size: declare(float(0), sr.y),
      rot: declare(float(0), sr.z),
      spin: declare(float(0), sr.w),
      mass: declare(float(0), mr.x),
      random: declare(float(0), mr.y),
      dir: null,
      from: vl.xyz,
    };
    const killed = TSL.bool(false).toVar();
    If(p.age.greaterThanEqual(p.life), () => {
      killed.assign(true);
    }).Else(() => {
      run(p, of.serial(local), killed);
      If(p.age.greaterThanEqual(p.life), () => {
        killed.assign(true);
      });
    });
    If(killed, () => {
      of.field('massRand', local).assign(vec4(p.mass, p.random, 0, 0));
      // The old count as a var: an atomic's result used inside another expression is evaluated again.
      const at = TSL.atomicAdd(of.deadCount, int(1)).toVar();
      of.dead(uint(at)).assign(local);
    }).Else(() => {
      of.field('posAge', local).assign(vec4(p.pos, p.age));
      of.field('velLife', local).assign(vec4(p.vel, p.life));
      of.field('color', local).assign(p.color);
      of.field('sizeRot', local).assign(vec4(p.size, p.baseSize, p.rot, p.spin));
    });
  });
}

/** The spot between the explicit Euler step's halves: where a particle's velocity and spin have taken it. */
export function moveOn(p: ParticleVars, dt: N): void {
  p.pos.assign(p.pos.add(p.vel.mul(dt)));
  p.rot.assign(p.rot.add(p.spin.mul(dt)));
}

/** What a step's births of one play are given. */
export interface Births {
  /** The serial number of the first. */
  readonly serialBase: N;
  /** The origin spawn blocks' runs: start, count, distance. */
  readonly runs: readonly N[];
  seed(serial: N): N;
  /** Where one is born that is `t` along the way the play went in this step. */
  at(t: N): N;
}

/** Birth `k` of a step: refused when nobody is free, else `run` applies the Initialize chain. */
export function bearParticle(of: PlayParticles, k: N, births: Births, run: (p: ParticleVars, seed: N, rng: TslRng) => void): void {
  const old = TSL.atomicSub(of.deadCount, int(1)).toVar();
  If(old.lessThanEqual(int(0)), () => {
    TSL.atomicAdd(of.deadCount, int(1));
  }).Else(() => {
    const local = uint(of.dead(uint(old.sub(int(1))))).toVar();
    const serial = births.serialBase.add(k).toVar();
    const seed = births.seed(serial).toVar();
    // Where along the path moved this step the birth is (distance runs), else at the origin.
    const t = float(1).toVar();
    for (const r of births.runs) {
      If(r.z.greaterThan(0.5).and(float(k).greaterThanEqual(r.x)).and(float(k).lessThan(r.x.add(r.y))), () => {
        t.assign(float(k).sub(r.x).add(1).div(r.y));
      });
    }
    const p: ParticleVars = {
      pos: declare(vec3(0), births.at(t)),
      vel: declare(vec3(0), vec3(0)),
      age: declare(float(0), float(0)),
      life: declare(float(0), float(1)),
      baseColor: declare(vec4(0), vec4(1, 1, 1, 1)),
      color: declare(vec4(0), vec4(1, 1, 1, 1)),
      baseSize: declare(float(0), float(0.1)),
      size: declare(float(0), float(0.1)),
      rot: declare(float(0), float(0)),
      spin: declare(float(0), float(0)),
      mass: declare(float(0), float(1)),
      random: declare(float(0), hashFloat(seed, 0x51)),
      dir: declare(vec3(0), vec3(0, 1, 0)),
      from: null,
    };
    run(p, seed, new TslRng(seed));
    of.field('posAge', local).assign(vec4(p.pos, 0));
    of.field('velLife', local).assign(vec4(p.vel, p.life));
    of.field('color', local).assign(p.baseColor);
    of.field('baseColor', local).assign(p.baseColor);
    of.field('sizeRot', local).assign(vec4(p.baseSize, p.baseSize, p.rot, p.spin));
    of.field('massRand', local).assign(vec4(p.mass, p.random, 1, 0));
    of.serial(local).assign(serial);
  });
}
