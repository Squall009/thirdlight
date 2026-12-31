/**
 * A flock's cells on the GPU (the Flock block): the sums described and made in
 * `@thirdlight/effects` `flock.ts`, made here by two passes ahead of a step's
 * update pass. One clears every place of the table, the other adds each living
 * particle to its two cells, all of them at once: whole numbers added
 * atomically, and the largest of them, come out the same in any order, so a
 * particle reads here what the reference reads (to the rounding of a 32-bit
 * float).
 *
 * Every slot of the batch has a table of its own, one after the other in one
 * buffer: plays of an effect are flocks apart. Only the adding is atomic. The
 * other passes see the same buffer as plain numbers, because some drivers
 * turn an atomic read into an exchange, and a particle reads 35 places and more.
 */
import type * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { FLOCK_COUNT_BITS, FLOCK_LAYOUT, FLOCK_NEAR_BITS, FLOCK_NEAR_OTHER, FLOCK_PLACE_STEPS, FLOCK_PUSH_MAX, FLOCK_SPEED_MAX, FLOCK_SPEED_STEPS, type FlockSpec } from '@thirdlight/effects';

import { releaseStorage } from './dispose';
import { hash3, hashStart, type N } from './effects-tsl';

/** TSL untyped (see effects-tsl.ts). */
const TSL: N = TSLTyped;
const { Fn, If, Loop, float, int, uint, ivec3, vec3, select, instanceIndex, instancedArray } = TSL;

const L = FLOCK_LAYOUT;
const NEAR = FLOCK_LAYOUT.near;
const COUNT = 2 ** FLOCK_COUNT_BITS - 1;
const TAG = ~COUNT >>> 0;
const NEAR_STEPS = 2 ** FLOCK_NEAR_BITS;
const NEAR_CODES = 2 ** (3 * FLOCK_NEAR_BITS);

/** What the adding pass reads of particle `i` (over every slot). */
export interface FlockParticles {
  alive(i: N): N;
  position(i: N): N;
  velocity(i: N): N;
}

/** What a slot does in this dispatch. */
export interface FlockSteps {
  /** Whether it steps (the others keep what they have: nothing reads it). */
  stepping(slot: N): N;
  /** The step's number: each has places of its own in the table. */
  step(slot: N): N;
}

/** `FlockView` as shader values. */
export interface GpuFlockView {
  near: N;
  middle: N;
  velocity: N;
  push: N;
}

/** A place in its wide cell (0–1) and a velocity (cells a second), in steps. */
const placeSteps = (f: N): N => ivec3(TSL.floor(f.mul(FLOCK_PLACE_STEPS)));
const speedSteps = (v: N): N => ivec3(TSL.clamp(TSL.floor(v.mul(FLOCK_SPEED_STEPS).add(0.5)), -FLOCK_SPEED_MAX, FLOCK_SPEED_MAX));
/** A place in a near cell (steps) as one number, and back. */
const nearCode = (c: N): N => c.x.add(c.y.shiftLeft(uint(FLOCK_NEAR_BITS))).add(c.z.shiftLeft(uint(2 * FLOCK_NEAR_BITS)));
const nearPlace = (code: N): N => ivec3(code.bitAnd(int(NEAR_STEPS - 1)), code.shiftRight(uint(FLOCK_NEAR_BITS)).bitAnd(int(NEAR_STEPS - 1)), code.shiftRight(uint(2 * FLOCK_NEAR_BITS)));
/** What one particle adds to the count of the cell with the hash `h`: 1 and the cell's tag. */
const oneIn = (h: N): N => int(h.bitAnd(uint(TAG))).add(int(1)).toVar();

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
    private readonly steps: FlockSteps,
  ) {
    const ints = slots * spec.cells * L.stride;
    this.sums = instancedArray(ints, 'int').toAtomic();
    this.plain = TSL.storage(this.sums.value, 'int', ints);
    this.clearPass = this.buildClear()().compute(slots * spec.cells).setName('tl-effects-flock-clear');
    this.addPass = this.buildAdd(particles)().compute(slots * capacity).setName('tl-effects-flock-add');
  }

  private buildClear(): N {
    return Fn(() => {
      If(this.steps.stepping(instanceIndex.div(uint(this.spec.cells))), () => {
        const o = instanceIndex.mul(uint(L.stride)).toVar();
        for (let k = 0; k < L.stride; k++) this.plain.element(o.add(uint(k))).assign(int(0));
      });
    });
  }

  private buildAdd(particles: FlockParticles): N {
    const add = (o: N, n: N): void => void TSL.atomicAdd(this.sums.element(o), n);
    const add3 = (o: N, n: N): void => {
      add(o, n.x);
      add(o.add(uint(1)), n.y);
      add(o.add(uint(2)), n.z);
    };
    const largest = (o: N, n: N): void => void TSL.atomicMax(this.sums.element(o), n);
    return Fn(() => {
      const i = instanceIndex;
      const slot = i.div(uint(this.capacity)).toVar();
      If(this.steps.stepping(slot).and(particles.alive(i)), () => {
        const start = hashStart(this.steps.step(slot));
        const p = particles.position(i).toVar();
        const wide = p.mul(1 / this.spec.radius).toVar();
        const wideCell = TSL.floor(wide).toVar();
        const w = this.wideAt(slot, start, wideCell);
        add(w.at, w.one);
        add3(w.at.add(uint(L.place)), placeSteps(wide.sub(wideCell)).toVar());
        add3(w.at.add(uint(L.velocity)), speedSteps(particles.velocity(i).mul(1 / this.spec.radius)).toVar());
        const near = this.nearSteps(p);
        const h = hash3(start, near.cell.x, near.cell.y, near.cell.z);
        const one = oneIn(h);
        const code = nearCode(near.inside).toVar();
        for (const at of [this.nearAt(slot, h), this.nearOther(slot, h)]) {
          add(at, one);
          add3(at.add(uint(NEAR.place)), near.inside);
          largest(at.add(uint(NEAR.first)), int(NEAR_CODES).sub(code));
          largest(at.add(uint(NEAR.last)), code.add(int(1)));
        }
      });
    });
  }

  /** A wide cell's place in its slot's table, and what one particle adds to the count there. */
  private wideAt(slot: N, start: N, cell: N): { at: N; one: N } {
    const h = hash3(start, int(cell.x), int(cell.y), int(cell.z));
    const at = this.tableOf(slot).add(h.bitAnd(uint(this.spec.cells - 1)).mul(uint(L.wide)));
    return { at: at.toVar(), one: oneIn(h) };
  }

  private tableOf(slot: N): N {
    return slot.mul(uint(this.spec.cells * L.stride));
  }

  /** The first and the other place of the near cell with the hash `h`. */
  private nearAt(slot: N, h: N): N {
    return this.nearPlaceAt(slot, this.nearFirst(h)).toVar();
  }

  private nearOther(slot: N, h: N): N {
    const other = h.mul(uint(FLOCK_NEAR_OTHER)).shiftRight(uint(32 - Math.log2(this.spec.cells * L.nearPlaces))).toVar();
    return this.nearPlaceAt(slot, select(other.equal(this.nearFirst(h)), other.bitXor(uint(1)), other)).toVar();
  }

  private nearFirst(h: N): N {
    return h.bitAnd(uint(this.spec.cells * L.nearPlaces - 1));
  }

  private nearPlaceAt(slot: N, k: N): N {
    return this.tableOf(slot).add(uint(this.spec.cells * L.wide)).add(k.mul(uint(NEAR.size)));
  }

  /**
   * A place in steps of a near cell: the cell, and how far into it. One product and one floor, whole numbers from there
   * on: a particle has to find itself among a cell's first and last, and two passes may round a longer sum each its own way.
   */
  private nearSteps(p: N): { cell: N; inside: N } {
    const steps = ivec3(TSL.floor(p.mul(NEAR_STEPS / this.spec.separation))).toVar();
    const cell = steps.shiftRight(TSL.uvec3(FLOCK_NEAR_BITS)).toVar();
    return { cell, inside: steps.sub(cell.mul(int(NEAR_STEPS))).toVar() };
  }

  /** How many the count `word` holds, when only the cell that adds `one` is there. */
  private countOf(word: N, one: N): N {
    const n = word.bitAnd(int(COUNT)).toVar();
    return select(n.mul(one).equal(word), n, int(0));
  }

  private place3(at: N): N {
    return ivec3(this.plain.element(at), this.plain.element(at.add(uint(1))), this.plain.element(at.add(uint(2))));
  }

  /** What the particle at `p` moving at `v` (both as it was added) sees of the others in its slot, in the update pass. */
  read(slot: N, p: N, v: N): GpuFlockView {
    const start = hashStart(this.steps.step(slot));
    return { ...this.readWide(slot, start, p, v), push: this.readNear(slot, start, p) };
  }

  private readWide(slot: N, start: N, p: N, v: N): { near: N; middle: N; velocity: N } {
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
      const { at, one } = this.wideAt(slot, start, cell);
      const self = select(k.equal(own), int(1), int(0)).toVar();
      const n = this.countOf(this.plain.element(at).toVar(), one).sub(self).toVar();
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

  private readNear(slot: N, start: N, p: N): N {
    const home = this.nearSteps(p);
    const mine = nearCode(home.inside).toVar();
    const push = vec3(0).toVar();
    /** Off `n` that are the way `e` (steps) back from the particle: 1 each touching it, 0 from a cell's edge on. */
    const pushOff = (e: N, n: N): void => {
      const way = e.div(NEAR_STEPS).toVar();
      const d = TSL.length(way).toVar();
      If(d.greaterThan(0).and(d.lessThan(1)), () => void push.addAssign(way.mul(n.mul(float(1).sub(d)).div(d))));
    };
    Loop({ start: uint(0), end: uint(27), type: 'uint', condition: '<', name: 'nearCell' }, ({ nearCell: k }: Record<string, N>) => {
      const third = k.div(uint(3)).toVar();
      const ninth = k.div(uint(9)).toVar();
      const way = ivec3(int(k.sub(third.mul(uint(3)))), int(third.sub(ninth.mul(uint(3)))), int(ninth)).sub(int(1)).toVar();
      const cell = home.cell.add(way).toVar();
      const h = hash3(start, cell.x, cell.y, cell.z);
      const one = oneIn(h);
      const at = this.nearAt(slot, h);
      const word = this.plain.element(at).toVar();
      const n = this.countOf(word, one).toVar();
      If(n.equal(int(0)).and(word.notEqual(int(0))), () => {
        at.assign(this.nearOther(slot, h));
        n.assign(this.countOf(this.plain.element(at).toVar(), one));
      });
      // The middle one of the 27 is its own.
      const own = k.equal(uint(13)).toVar();
      If(n.greaterThan(select(own, int(1), int(0))), () => {
        // From the cell's corner to the particle.
        const inside = home.inside.sub(way.mul(int(NEAR_STEPS))).toVar();
        const first = int(NEAR_CODES).sub(this.plain.element(at.add(uint(NEAR.first)))).toVar();
        const isFirst = own.and(first.equal(mine)).toVar();
        If(isFirst.not(), () => pushOff(vec3(inside.sub(nearPlace(first))), float(1)));
        If(n.greaterThan(int(1)), () => {
          const last = this.plain.element(at.add(uint(NEAR.last))).sub(int(1)).toVar();
          const isLast = own.and(isFirst.not()).and(last.equal(mine)).toVar();
          If(isLast.not(), () => pushOff(vec3(inside.sub(nearPlace(last))), float(1)));
          const self = select(own.and(isFirst.not()).and(isLast.not()), int(1), int(0)).toVar();
          const rest = n.sub(int(2)).sub(self).toVar();
          If(rest.greaterThan(int(0)), () => {
            const others = this.place3(at.add(uint(NEAR.place))).sub(nearPlace(first)).sub(nearPlace(last)).sub(inside.mul(self));
            pushOff(vec3(inside).sub(vec3(others).div(float(rest))), float(rest));
          });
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
