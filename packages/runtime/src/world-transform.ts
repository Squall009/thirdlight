/**
 * An object's world transform: its own transform (local to its parent)
 * composed up its parents, as the renderer composes the scene graph. A
 * parent scaled unevenly and turned gives a child a sheared world matrix;
 * like Unity's `lossyScale` and Godot's `global_transform` basis, the scale
 * read back is the length of each world axis.
 */
import { composeMat4, decomposeMat4, mat4, mulMat4 } from '@thirdlight/shared';
import type { TransformState } from './types';

export interface WorldTransform {
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  readonly scale: readonly [number, number, number];
}

const local = mat4();
const acc = mat4();
const tmp = mat4();

/**
 * `entityId`'s world transform from the step's transforms (`curr`) and its
 * parents, or undefined when it is not loaded. A parent that is not loaded
 * ends the chain (the object reads as if at the root).
 */
export function worldTransformOf(entityId: string, curr: ReadonlyMap<string, TransformState>, parentOf: (id: string) => string | null | undefined): WorldTransform | undefined {
  const own = curr.get(entityId);
  if (own === undefined) return undefined;
  composeMat4(acc, own.position, own.rotation, own.scale);
  let parent = parentOf(entityId);
  let rooted = true;
  // Any depth composes in full; a chain longer than the objects loaded loops (no valid scene has one): an error.
  for (let depth = 0; parent !== null && parent !== undefined; depth += 1) {
    if (depth >= curr.size) throw new Error(`the parent chain of ${entityId} loops back on itself`);
    const t = curr.get(parent);
    if (t === undefined) break;
    rooted = false;
    composeMat4(local, t.position, t.rotation, t.scale);
    mulMat4(tmp, local, acc);
    acc.set(tmp);
    parent = parentOf(parent);
  }
  if (rooted) {
    // A root object's world transform is its own (no round trip through a matrix).
    return Object.freeze({
      position: Object.freeze([own.position[0], own.position[1], own.position[2]] as const),
      rotation: Object.freeze([own.rotation[0], own.rotation[1], own.rotation[2], own.rotation[3]] as const),
      scale: Object.freeze([own.scale[0], own.scale[1], own.scale[2]] as const),
    });
  }
  const p: number[] = [0, 0, 0];
  const r: number[] = [0, 0, 0, 1];
  const s: number[] = [1, 1, 1];
  decomposeMat4(acc, p, r, s);
  return Object.freeze({
    position: Object.freeze([p[0]!, p[1]!, p[2]!] as const),
    rotation: Object.freeze([r[0]!, r[1]!, r[2]!, r[3]!] as const),
    scale: Object.freeze([s[0]!, s[1]!, s[2]!] as const),
  });
}

/** Numbers of a transform a {@link WorldPlace} keeps: position, rotation, scale. */
const KEPT = 10;

/**
 * One object's world transform for who asks at every step. While nothing it
 * hangs on has moved the answer is the very object given the last time: it
 * makes nothing, and `===` tells who asks that it stands where it stood.
 * (Hundreds of doors and props are asked at every step, and few of them move.)
 */
export class WorldPlace {
  private at: WorldTransform | undefined;
  /** The object and its parents, as far as they were loaded, and the {@link KEPT} numbers of each, when `at` was made. */
  private readonly chain: string[] = [];
  private readonly from: number[] = [];

  constructor(private readonly entityId: string) {}

  /** {@link worldTransformOf} now. */
  now(curr: ReadonlyMap<string, TransformState>, parentOf: (id: string) => string | null | undefined): WorldTransform | undefined {
    if (this.at !== undefined && this.stands(curr, parentOf)) return this.at;
    this.at = worldTransformOf(this.entityId, curr, parentOf);
    this.chain.length = 0;
    this.from.length = 0;
    let id: string | null | undefined = this.entityId;
    while (id !== null && id !== undefined) {
      const t = curr.get(id);
      if (t === undefined) break;
      this.chain.push(id);
      this.from.push(...t.position, ...t.rotation, ...t.scale);
      id = parentOf(id);
    }
    return this.at;
  }

  private stands(curr: ReadonlyMap<string, TransformState>, parentOf: (id: string) => string | null | undefined): boolean {
    let id: string | null | undefined = this.entityId;
    for (let i = 0; i < this.chain.length; i += 1) {
      if (id !== this.chain[i]) return false;
      const t = curr.get(id!);
      if (t === undefined || !this.holds(i * KEPT, t)) return false;
      id = parentOf(id!);
    }
    return id === null || id === undefined || !curr.has(id);
  }

  private holds(o: number, t: TransformState): boolean {
    const f = this.from;
    const { position: p, rotation: r, scale: s } = t;
    for (let i = 0; i < 3; i += 1) if (f[o + i] !== p[i] || f[o + 7 + i] !== s[i]) return false;
    for (let i = 0; i < 4; i += 1) if (f[o + 3 + i] !== r[i]) return false;
    return true;
  }
}
