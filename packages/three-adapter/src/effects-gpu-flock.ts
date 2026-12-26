/**
 * A flock's cells on the GPU (the Flock block): the sums described and made in
 * `@thirdlight/effects` `flock.ts`, made here by two passes ahead of a step's
 * update pass. One clears every place of the table, the other adds each living
 * particle to its two cells, all of them at once: whole numbers added
 * atomically come out the same in any order, so a particle reads here what the
 * reference reads (to the rounding of a 32-bit float).
 *
 * Every slot of the batch has a table of its own, one after the other in one
 * buffer: plays of an effect are flocks apart. Only the adding is atomic. The
 * other passes see the same buffer as plain numbers, because some drivers
 * turn an atomic read into an exchange, and a particle reads 35 places.
 */
import type * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { FLOCK_COUNT_BITS, FLOCK_LAYOUT, FLOCK_PLACE_STEPS, FLOCK_PUSH_MAX, FLOCK_SPEED_MAX, FLOCK_SPEED_STEPS, type FlockSpec } from '@thirdlight/effects';

import { releaseStorage } from './dispose';
import { hash32, type N } from './effects-tsl';

/** TSL untyped (see effects-tsl.ts). */
const TSL: N = TSLTyped;
const { Fn, If, Loop, float, int, uint, vec3, select, instanceIndex, instancedArray } = TSL;

const L = FLOCK_LAYOUT;
const COUNT = 2 ** FLOCK_COUNT_BITS - 1;
const TAG = ~COUNT >>> 0;

/** What the adding pass reads of particle `i` (over every slot). */
export interface FlockParticles {
  alive(i: N): N;
  position(i: N): N;
  velocity(i: N): N;
}

/** `FlockView` as shader values. */
export interface GpuFlockView {
  near: N;
  middle: N;
  velocity: N;
  push: N;
}

/** A place in its cell (0–1) and a velocity (cells a second), in steps. */
const placeSteps = (f: N): N => TSL.ivec3(TSL.floor(f.mul(FLOCK_PLACE_STEPS)));
const speedSteps = (v: N): N => TSL.ivec3(TSL.clamp(TSL.floor(v.mul(FLOCK_SPEED_STEPS).add(0.5)), -FLOCK_SPEED_MAX, FLOCK_SPEED_MAX));

export class GpuFlock {
  private readonly clearPass: N;
  private readonly addPass: N;
  /** The table: added to (atomic), and read or cleared. */
  private readonly sums: N;
  private readonly plain: N;

  constructor(
    readonly spec: FlockSpec,
    private readonly capacity: number,
    slots: number,
    particles: FlockParticles,
    /** Whether a slot steps this dispatch (the others keep what they have: nothing reads it). */
    stepping: (slot: N) => N,
  ) {
    const ints = slots * spec.cells * L.stride;
    this.sums = instancedArray(ints, 'int').toAtomic();
    this.plain = TSL.storage(this.sums.value, 'int', ints);
    this.clearPass = this.buildClear(stepping)().compute(slots * spec.cells);
    this.addPass = this.buildAdd(particles, stepping)().compute(slots * capacity);
  }

  private buildClear(stepping: (slot: N) => N): N {
    return Fn(() => {
      If(stepping(instanceIndex.div(uint(this.spec.cells))), () => {
        const o = instanceIndex.mul(uint(L.stride)).toVar();
        for (let k = 0; k < L.stride; k++) this.plain.element(o.add(uint(k))).assign(int(0));
      });
    });
  }

  private buildAdd(particles: FlockParticles, stepping: (slot: N) => N): N {
    const add = (o: N, n: N): void => void TSL.atomicAdd(this.sums.element(o), n);
    const add3 = (o: N, n: N): void => {
      add(o, n.x);
      add(o.add(uint(1)), n.y);
      add(o.add(uint(2)), n.z);
    };
    return Fn(() => {
      const i = instanceIndex;
      const slot = i.div(uint(this.capacity)).toVar();
      If(stepping(slot).and(particles.alive(i)), () => {
        const p = particles.position(i).toVar();
        const wide = p.mul(1 / this.spec.radius).toVar();
        const wideCell = TSL.floor(wide).toVar();
        const w = this.placeOf(slot, wideCell);
        add(w.at, w.one);
        add3(w.at.add(uint(L.place)), placeSteps(wide.sub(wideCell)).toVar());
        add3(w.at.add(uint(L.velocity)), speedSteps(particles.velocity(i).mul(1 / this.spec.radius)).toVar());
        const near = p.mul(1 / this.spec.separation).toVar();
        const nearCell = TSL.floor(near).toVar();
        const n = this.placeOf(slot, nearCell);
        add(n.at.add(uint(L.near)), n.one);
        add3(n.at.add(uint(L.nearPlace)), placeSteps(near.sub(nearCell)).toVar());
      });
    });
  }

  /** A cell's place in its slot's table, and what one particle adds to the count there: 1 and the cell's tag. */
  private placeOf(slot: N, cell: N): { at: N; one: N } {
    const h = hash32(int(cell.x), int(cell.y), int(cell.z));
    const at = slot.mul(uint(this.spec.cells)).add(h.bitAnd(uint(this.spec.cells - 1))).mul(uint(L.stride));
    return { at: at.toVar(), one: int(h.bitAnd(uint(TAG))).add(int(1)).toVar() };
  }

  /** How many the count at `at` holds, when only the cell that adds `one` is there. */
  private countAt(at: N, one: N): N {
    const word = this.plain.element(at).toVar();
    const n = word.bitAnd(int(COUNT)).toVar();
    return select(n.mul(one).equal(word), n, int(0));
  }

  private place3(at: N): N {
    return TSL.ivec3(this.plain.element(at), this.plain.element(at.add(uint(1))), this.plain.element(at.add(uint(2))));
  }

  /** What the particle at `p` moving at `v` (both as it was added) sees of the others in its slot, in the update pass. */
  read(slot: N, p: N, v: N): GpuFlockView {
    return { ...this.readWide(slot, p, v), push: this.readNear(slot, p) };
  }

  private readWide(slot: N, p: N, v: N): { near: N; middle: N; velocity: N } {
    const R = this.spec.radius;
    const x = p.mul(1 / R).toVar();
    // The eight cells whose middles are round it, and how far it is on its way from the first to the last.
    const first = TSL.floor(x.sub(0.5)).toVar();
    const f = x.sub(0.5).sub(first).toVar();
    // Its own cell is one of them: which.
    const own = uint(TSL.dot(TSL.floor(x).sub(first), vec3(1, 2, 4)).add(0.5)).toVar();
    const near = float(0).toVar();
    const middle = vec3(0).toVar();
    const velocity = vec3(0).toVar();
    Loop({ start: uint(0), end: uint(8), type: 'uint', condition: '<', name: 'wideCell' }, ({ wideCell: k }: Record<string, N>) => {
      const corner = vec3(float(k.bitAnd(uint(1))), float(k.shiftRight(uint(1)).bitAnd(uint(1))), float(k.shiftRight(uint(2)))).toVar();
      const cell = first.add(corner).toVar();
      const { at, one } = this.placeOf(slot, cell);
      const self = select(k.equal(own), int(1), int(0)).toVar();
      const n = this.countAt(at, one).sub(self).toVar();
      If(n.greaterThan(int(0)), () => {
        const share = TSL.mix(vec3(1).sub(f), f, corner).toVar();
        const w = share.x.mul(share.y).mul(share.z).toVar();
        const others = vec3(this.place3(at.add(uint(L.place))).sub(placeSteps(x.sub(cell)).mul(self))).div(FLOCK_PLACE_STEPS);
        near.addAssign(w.mul(float(n)));
        middle.addAssign(cell.sub(x).mul(float(n)).add(others).mul(w));
        velocity.addAssign(vec3(this.place3(at.add(uint(L.velocity))).sub(speedSteps(v.mul(1 / R)).mul(self))).mul(w.div(FLOCK_SPEED_STEPS)));
      });
    });
    const some = near.greaterThan(1e-6);
    const k = select(some, float(R).div(near), float(0)).toVar();
    return { near: select(some, near, float(0)), middle: middle.mul(k), velocity: velocity.mul(k) };
  }

  private readNear(slot: N, p: N): N {
    const x = p.mul(1 / this.spec.separation).toVar();
    const home = TSL.floor(x).toVar();
    const push = vec3(0).toVar();
    Loop({ start: uint(0), end: uint(27), type: 'uint', condition: '<', name: 'nearCell' }, ({ nearCell: k }: Record<string, N>) => {
      const third = k.div(uint(3)).toVar();
      const ninth = k.div(uint(9)).toVar();
      const cell = home.add(vec3(float(k.sub(third.mul(uint(3)))), float(third.sub(ninth.mul(uint(3)))), float(ninth)).sub(1)).toVar();
      const { at, one } = this.placeOf(slot, cell);
      // The middle one of the 27 is its own.
      const self = select(k.equal(uint(13)), int(1), int(0)).toVar();
      const n = this.countAt(at.add(uint(L.near)), one).sub(self).toVar();
      If(n.greaterThan(int(0)), () => {
        // From the middle of the cell's others to the particle, in cells.
        const in_ = x.sub(cell).toVar();
        const others = vec3(this.place3(at.add(uint(L.nearPlace))).sub(placeSteps(in_).mul(self)));
        const e = in_.sub(others.div(float(n).mul(FLOCK_PLACE_STEPS))).toVar();
        const d = TSL.length(e).toVar();
        If(d.greaterThanEqual(1e-4).and(d.lessThan(1)), () => {
          push.addAssign(e.mul(float(n).mul(float(1).sub(d)).div(d)));
        });
      });
    });
    const l = TSL.length(push).toVar();
    return push.mul(select(l.greaterThan(FLOCK_PUSH_MAX), float(FLOCK_PUSH_MAX).div(l), float(1)));
  }

  /** The passes ahead of the update pass, over the first `slots` slots. */
  stepPasses(slots: number): N[] {
    this.clearPass.count = slots * this.spec.cells;
    this.addPass.count = slots * this.capacity;
    return this.passes();
  }

  passes(): N[] {
    return [this.clearPass, this.addPass];
  }

  dispose(renderer?: THREE.WebGPURenderer | null): void {
    for (const pass of this.passes()) pass.dispose?.();
    this.sums.value.dispose?.();
    releaseStorage(renderer, [this.sums.value]);
  }
}
