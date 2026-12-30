/**
 * Storage many short-lived owners have parts of, in one buffer that grows.
 *
 * What a draw or a compute pass binds is a buffer: owners with buffers of their own are never drawn or worked on
 * together, and each of them is bound anew. Here an owner takes a run of items and tells its shaders where it begins.
 * A run comes as whoever had it before left it: its owner clears it.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { grownCapacity } from '@thirdlight/shared';

import { releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import { growStorageByCopy } from './storage-growth';

const TSL: N = TSLTyped;

/** WebGPU's default `maxStorageBufferBindingSize`: what a device that says nothing binds at once. */
const DEFAULT_BINDING_BYTES = 128 * 1024 * 1024;

/** Runs of a line of items, handed out lowest first. */
export class Runs {
  /** What is free, in order, no two side by side. */
  private free: { at: number; count: number }[];

  constructor(private length: number) {
    this.free = length > 0 ? [{ at: 0, count: length }] : [];
  }

  /** Where `count` free items lie together, taken from now on (null: nowhere). */
  take(count: number): number | null {
    const i = this.free.findIndex((f) => f.count >= count);
    if (i < 0) return null;
    const { at, count: had } = this.free[i]!;
    if (had === count) this.free.splice(i, 1);
    else this.free[i] = { at: at + count, count: had - count };
    return at;
  }

  give(at: number, count: number): void {
    const next = this.free.findIndex((f) => f.at > at);
    const i = next < 0 ? this.free.length : next;
    this.free.splice(i, 0, { at, count });
    const joined: typeof this.free = [];
    for (const f of this.free) {
      const last = joined[joined.length - 1];
      if (last !== undefined && last.at + last.count === f.at) last.count += f.count;
      else joined.push({ ...f });
    }
    this.free = joined;
  }

  /** The line is `length` long from now on. */
  grow(length: number): void {
    const had = this.length;
    this.length = length;
    this.give(had, length - had);
  }

  /** How long the line has to be for `count` more at its end. */
  lengthFor(count: number): number {
    const last = this.free[this.free.length - 1];
    const loose = last !== undefined && last.at + last.count === this.length ? last.count : 0;
    return this.length - loose + count;
  }
}

/** One buffer, as shaders read it: `node` is the same one however often it grows. */
export interface StoragePart {
  readonly node: N;
}

/** An owner's run: the buffer, and its first item. */
export interface StorageRun {
  readonly part: StoragePart;
  readonly at: number;
}

interface Part extends StoragePart {
  readonly runs: Runs;
  items: number;
}

/** Buffers of items of `floats` numbers each. All owners share one, unless it would pass what the device binds. */
export class SharedStorage {
  private readonly parts: Part[] = [];

  constructor(
    private readonly type: 'vec4' | 'uint' | 'int',
    /** Numbers an item. */
    private readonly floats: number,
    /** Items a buffer has room for at first. */
    private readonly start: number,
    private readonly name: string,
    private readonly renderer: THREE.WebGPURenderer | null,
    /** A buffer was replaced by a larger one: what holds what it bound looks again. */
    private readonly grown: () => void = () => undefined,
    /** Threads add to its items at the same time. */
    private readonly atomic = false,
  ) {}

  take(count: number): StorageRun {
    for (const part of this.parts) {
      const at = part.runs.take(count) ?? this.growFor(part, count);
      if (at !== null) return { part, at };
    }
    const items = Math.max(this.start, count);
    const node = TSL.instancedArray(this.array(items), this.type);
    const part: Part = { node: this.atomic ? node.toAtomic() : node, runs: new Runs(items), items };
    (part.node.value as THREE.BufferAttribute).name = this.name;
    this.parts.push(part);
    return { part, at: part.runs.take(count)! };
  }

  give(run: StorageRun, count: number): void {
    (run.part as Part).runs.give(run.at, count);
  }

  /** GPU bytes held. */
  get bytes(): number {
    return this.parts.reduce((n, p) => n + p.items * this.floats * 4, 0);
  }

  dispose(renderer?: THREE.WebGPURenderer | null): void {
    releaseStorage(renderer, this.parts.map((p) => p.node.value));
    this.parts.length = 0;
  }

  private array(items: number): Float32Array | Uint32Array | Int32Array {
    if (this.type === 'int') return new Int32Array(items * this.floats);
    return this.type === 'uint' ? new Uint32Array(items * this.floats) : new Float32Array(items * this.floats);
  }

  /** The most items one buffer may have. */
  private most(): number {
    const limits = (this.renderer as unknown as { backend?: { device?: { limits?: { maxStorageBufferBindingSize?: number; maxBufferSize?: number } } } } | null)?.backend?.device?.limits;
    return Math.floor(Math.min(limits?.maxStorageBufferBindingSize ?? DEFAULT_BINDING_BYTES, limits?.maxBufferSize ?? Infinity) / (this.floats * 4));
  }

  private growFor(part: Part, count: number): number | null {
    const needed = part.runs.lengthFor(count);
    const most = this.most();
    if (needed > most) return null;
    const items = Math.min(most, grownCapacity(part.items, needed, this.start));
    const old = part.node.value as THREE.StorageInstancedBufferAttribute;
    const larger = new THREE.StorageInstancedBufferAttribute(this.array(items), old.itemSize);
    larger.name = this.name;
    // (Never made yet: three makes the larger one, empty as this one was.)
    growStorageByCopy(this.renderer, [[old, larger]]);
    part.node.value = larger;
    releaseStorage(this.renderer, [old]);
    part.runs.grow(items);
    part.items = items;
    this.grown();
    return part.runs.take(count);
  }
}
