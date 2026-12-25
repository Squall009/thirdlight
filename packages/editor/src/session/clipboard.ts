/**
 * Duplicate, Copy and Paste, pure: where the copies go and what they are
 * called.
 *
 * A copy never lands exactly on an object like it: there it would look as if
 * nothing had happened, and be moved or deleted in the other's place. From
 * where it would go it steps to the right until it stands by itself. Copies
 * made together keep their places among one another.
 */
import type { CopiedRoot, PastedObject } from '@thirdlight/commands';
import { NAME_MAX } from '@thirdlight/project-model/limits';
import { worldMatrix, type HierarchyNode, type Mat4 } from '@thirdlight/project-model/world-matrix';
import { copyNames } from '@thirdlight/shared';

import type { ProjectedEntity } from './projection';

export type CopyAction = 'duplicate' | 'copy' | 'paste';

/** What a key does with the chosen objects, in the Scene view and in an open prefab alike (null: none of these). */
export function copyAction(e: { readonly key: string; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly shiftKey: boolean; readonly altKey: boolean }): CopyAction | null {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return null;
  const key = e.key.toLowerCase();
  return key === 'd' ? 'duplicate' : key === 'c' ? 'copy' : key === 'v' ? 'paste' : null;
}

/** How far a copy stands from its original, and from a place that is taken: metres to the right (+x). */
export const COPY_STEP_M = 0.5;

export type Point = readonly [number, number, number];

/** An object where it stands: what it is, and where in the world. */
export interface Placed {
  readonly kind: ProjectedEntity['kind'];
  readonly at: Point;
}

/** What Copy keeps until the next Copy. */
export interface Clipboard {
  /** The objects as a paste takes them: each copied one at its place in the world and under nothing. */
  readonly entities: readonly PastedObject[];
  /** The copied ones, and what each is listed under. */
  readonly roots: readonly CopiedRoot[];
  /** Where they stood (`standingOf`). */
  readonly placed: readonly Placed[];
  /** The open prefab they were copied in (null: the scenes, which share one world). */
  readonly prefabId: string | null;
  /** The point of them that is put on the place they are pasted at (`footOf`). */
  readonly foot: Point;
}

/** Where each object stands in the world, by id. A folder stands nowhere: what is in it does. */
export function standing(objects: readonly ProjectedEntity[]): Map<string, Placed> {
  const nodes = new Map<string, HierarchyNode>(objects.map((e) => [e.id, { id: e.id, ...(e.parentId !== null ? { parentId: e.parentId } : {}), components: e.components as HierarchyNode['components'] }]));
  const above = new Map<string | null, Mat4>();
  const out = new Map<string, Placed>();
  for (const e of objects) {
    if (e.kind === 'folder') continue;
    let m = above.get(e.parentId);
    if (m === undefined) above.set(e.parentId, (m = worldMatrix(nodes, e.parentId)));
    const [x, y, z] = e.position as [number, number, number];
    const along = (row: number): number => m[row]! * x + m[4 + row]! * y + m[8 + row]! * z + m[12 + row]!;
    out.set(e.id, { kind: e.kind, at: [along(0), along(1), along(2)] });
  }
  return out;
}

/** What of these objects stands in the world by itself: each of them, and of a folder what is in it. */
export function standingOf(ids: readonly string[], objects: readonly ProjectedEntity[], places: ReadonlyMap<string, Placed>): Placed[] {
  const inside = new Map<string, string[]>();
  for (const e of objects) if (e.parentId !== null) (inside.get(e.parentId) ?? inside.set(e.parentId, []).get(e.parentId)!).push(e.id);
  const out: Placed[] = [];
  // Grows by a folder's contents while it is walked.
  const left = [...ids];
  for (const id of left) {
    const at = places.get(id);
    if (at !== undefined) out.push(at);
    else left.push(...(inside.get(id) ?? []));
  }
  return out;
}

/** Two objects of a kind whose places are the same to the millimetre share a spot (the edge between two spots lies where no tidy number does). */
const spot = (kind: string, [x, y, z]: Point): string => `${kind} ${Math.floor(x * 1000 + 0.3)} ${Math.floor(y * 1000 + 0.3)} ${Math.floor(z * 1000 + 0.3)}`;

export const plus = (a: Point, b: Point): [number, number, number] => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const minus = (a: Point, b: Point): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** How far the copies are moved from where `copied` stand: `first`, or as many steps further to the right as it takes for none of them to land on an object like it. */
export function freeOffset(copied: readonly Placed[], there: Iterable<Placed>, first: Point): [number, number, number] {
  const taken = new Set<string>();
  for (const o of there) taken.add(spot(o.kind, o.at));
  for (let step = 0; ; step += 1) {
    const offset = plus(first, [step * COPY_STEP_M, 0, 0]);
    if (!copied.some((o) => taken.has(spot(o.kind, plus(o.at, offset))))) return offset;
  }
}

/** The middle of the underside of what the objects draw (`box`; null: they draw nothing), else where the first of them stands. */
export function footOf(box: { readonly min: readonly number[]; readonly max: readonly number[] } | null, placed: readonly Placed[]): Point {
  if (box === null) return placed[0]?.at ?? [0, 0, 0];
  return [(box.min[0]! + box.max[0]!) / 2, box.min[1]!, (box.min[2]! + box.max[2]!) / 2];
}

/** The copied objects as they are pasted among things listed under the `taken` names: one whose name is taken becomes a copy of it. */
export function namedForPaste(clip: Pick<Clipboard, 'entities' | 'roots'>, taken: Iterable<string>): PastedObject[] {
  const names = copyNames(clip.roots.map((r) => r.name), taken, NAME_MAX);
  const renamed = new Map(clip.roots.flatMap((r, i) => (names[i] === r.name ? [] : [[r.id, names[i]] as const])));
  return clip.entities.map((e) => (renamed.has(e.id) ? { ...e, name: renamed.get(e.id) } : e));
}
