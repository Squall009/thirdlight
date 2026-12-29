/**
 * The particles of all playing effects put in the order they are drawn in, together.
 *
 * A system whose particles blend is sorted back to front for each eye. As all particles lie in one buffer and all orders
 * in another (`GpuParticleMemory`), one sort takes the systems of every play (`sort-together.ts`): the page tells it for
 * each where its particles and its order begin, and where the play stands, for those that are held in its own space.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { grownCapacity } from '@thirdlight/shared';

import { releaseStorage } from './dispose';
import { GPU_STATE_FIELDS, storedField } from './effects-gpu-particle';
import { toWorldPoint, type N } from './effects-tsl';
import { SortTogether, type SortedList } from './sort-together';

const TSL: N = TSLTyped;

/** One system of one play, as it is sorted. */
export interface SortedSystem extends SortedList {
  /** The buffers its particles and its order are in. */
  readonly state: N;
  readonly orders: N;
  /** Its first particle in the first, and how many it has room for. */
  readonly first: number;
  readonly capacity: number;
  /** Where its play stands: twelve numbers, position, rotation and scale, each at a multiple of four (null: its particles are in world space). */
  readonly origin: ArrayLike<number> | null;
}

/** vec4s of a system in the table: its first particle, its capacity and whether its play's place counts; then the place. */
const ROWS = 4;
const START_SYSTEMS = 128;

/** The systems whose particles are in one buffer, and their orders in one. */
class Group {
  readonly sort: SortTogether;
  readonly systems: SortedSystem[] = [];
  private readonly table: N = TSL.instancedArray(START_SYSTEMS * ROWS, 'vec4');

  constructor(readonly state: N, readonly orders: N, eye: N, private readonly renderer: THREE.WebGPURenderer | null, private readonly grown: () => void) {
    const row = (list: N, k: number): N => this.table.element(list.mul(TSL.uint(ROWS)).add(TSL.uint(k))).toVar();
    this.sort = new SortTogether(
      orders,
      (list, entry) => {
        // How far it is from the eye, the farthest first, and dead ones last.
        const key = TSL.float(3.4e38).toVar();
        const head = row(list, 0);
        TSL.If(entry.lessThan(TSL.floatBitsToUint(head.y)), () => {
          const i = TSL.floatBitsToUint(head.x).add(entry).toVar();
          const alive = storedField(state, i, GPU_STATE_FIELDS.massRand).z.greaterThan(0.5);
          const at = storedField(state, i, GPU_STATE_FIELDS.posAge).xyz.toVar();
          TSL.If(head.z.greaterThan(0.5), () => {
            at.assign(toWorldPoint({ position: row(list, 1).xyz, rotation: row(list, 2), scale: row(list, 3).xyz }, at));
          });
          key.assign(TSL.select(alive, TSL.length(at.sub(eye.element(TSL.uint(0)).xyz)).negate(), TSL.float(3.0e38)));
        });
        return key;
      },
      renderer,
      grown,
    );
  }

  passes(): readonly N[] {
    const { systems } = this;
    systems.sort((a, b) => b.size - a.size);
    const length = grownCapacity(this.table.value.count as number, systems.length * ROWS);
    if (length !== this.table.value.count) {
      const old = this.table.value;
      this.table.value = new THREE.StorageInstancedBufferAttribute(new Float32Array(length * 4), 4);
      releaseStorage(this.renderer, [old]);
      this.grown();
    }
    const a = this.table.value as THREE.BufferAttribute;
    const floats = a.array as Float32Array;
    const bits = new Uint32Array(floats.buffer);
    systems.forEach((s, i) => {
      const o = i * ROWS * 4;
      bits[o] = s.first;
      bits[o + 1] = s.capacity;
      floats[o + 2] = s.origin === null ? 0 : 1;
      if (s.origin !== null) floats.set(s.origin, o + 4);
    });
    a.clearUpdateRanges();
    a.addUpdateRange(0, systems.length * ROWS * 4);
    return this.sort.over(systems);
  }

  get written(): readonly THREE.BufferAttribute[] {
    return [this.table.value, ...this.sort.written];
  }

  dispose(renderer?: THREE.WebGPURenderer | null): void {
    this.sort.dispose(renderer);
    releaseStorage(renderer, [this.table.value]);
  }
}

export class EffectSort {
  private readonly groups: Group[] = [];

  /** `eye`: where the particles are seen from (a buffer of one vec4); `grown`: a buffer the passes bind was replaced by a larger one. */
  constructor(private readonly eye: N, private readonly renderer: THREE.WebGPURenderer | null, private readonly grown: () => void) {}

  /** What puts the particles of `systems` in order, in turn, and the buffers written for that. */
  over(systems: Iterable<SortedSystem>): { readonly passes: readonly N[]; readonly written: readonly THREE.BufferAttribute[] } {
    for (const g of this.groups) g.systems.length = 0;
    for (const s of systems) this.groupOf(s.state, s.orders).systems.push(s);
    const used = this.groups.filter((g) => g.systems.length > 0);
    return { passes: used.flatMap((g) => g.passes()), written: used.flatMap((g) => g.written) };
  }

  /** The passes that sort a system of `size` in these buffers, to have them made ahead. */
  passesFor(state: N, orders: N, size: number): readonly N[] {
    return this.groupOf(state, orders).sort.passesFor(size);
  }

  dispose(renderer?: THREE.WebGPURenderer | null): void {
    for (const g of this.groups) g.dispose(renderer);
    this.groups.length = 0;
  }

  private groupOf(state: N, orders: N): Group {
    let g = this.groups.find((x) => x.state === state && x.orders === orders);
    if (g === undefined) this.groups.push((g = new Group(state, orders, this.eye, this.renderer, this.grown)));
    return g;
  }
}
