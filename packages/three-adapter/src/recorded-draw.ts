/**
 * A draw as it is recorded into a render bundle, and what its recording names of the graphics card's: for those who keep
 * recordings (`draw-packs.ts`, the view's draws; `caster-packs.ts`, a shadow map's).
 */
import { emptied } from '@thirdlight/shared';
import type * as THREE from 'three';

import type { DrawRecord } from './kept-draws';

/** What an indexed indirect draw reads: index count, copies, first index, base vertex, first copy (one without an index reads four: its first vertex third). */
export const ARGS = 5;
export const ARGS_BYTES = ARGS * 4;

export type GpuBuffer = { destroy(): void };
export type GpuObject = object;

export interface PassEncoder {
  setPipeline(p: GpuObject): void;
  setBindGroup(i: number, g: GpuObject): void;
  setIndexBuffer(b: GpuObject, format: string): void;
  setVertexBuffer(i: number, b: GpuObject, from?: number): void;
  drawIndexedIndirect(b: GpuObject, offset: number): void;
  drawIndirect(b: GpuObject, offset: number): void;
  drawIndexed(indices: number, copies: number, first: number, base: number, firstCopy: number): void;
  draw(vertices: number, copies: number, first: number, firstCopy: number): void;
}
export interface BundleEncoder extends PassEncoder {
  finish(): GpuObject;
}

/** three's WebGPU backend, as far as a recording goes. */
export interface RecordingBackend {
  readonly device: { createBuffer(d: { label: string; size: number; usage: number }): GpuBuffer; readonly queue: { writeBuffer(b: GpuBuffer, at: number, data: ArrayBufferView, from: number, length: number): void } };
  readonly pipelineUtils: { createBundleEncoder(context: object, label: string): BundleEncoder };
  get(o: object): Record<string, unknown>;
}

/** What three knows of a render that is under way. */
interface RenderData {
  currentPass?: PassEncoder & { executeBundles(b: readonly GpuObject[]): void };
  currentSets?: object;
}

/** Record into the render of `context` that is under way, past three. */
export function inRender(backend: RecordingBackend, context: object, record: (pass: NonNullable<RenderData['currentPass']>) => void): void {
  const data = backend.get(context) as RenderData;
  record(data.currentPass!);
  // (A bundle leaves the pass with nothing set, and of what else was set three knows nothing.)
  data.currentSets = { attributes: {}, bindingGroups: [], pipeline: null, index: null };
}

/** Execute `bundles` in the render of `context` that is under way. */
export function executeRecorded(backend: RecordingBackend, context: object, bundles: readonly GpuObject[]): void {
  inRender(backend, context, (pass) => pass.executeBundles(bundles));
}

/** three's record of a bind group, and the group it held when it was recorded. */
export interface BoundGroup {
  readonly data: { group?: GpuObject };
  readonly group: GpuObject;
}

/** Whether each of `groups` is the one that was recorded. */
export function groupsHold(groups: readonly BoundGroup[]): boolean {
  for (let i = 0; i < groups.length; i += 1) if (groups[i]!.data.group !== groups[i]!.group) return false;
  return true;
}

export function boundOf(backend: RecordingBackend, record: DrawRecord): BoundGroup[] {
  return record.getBindings().map((g) => {
    const data = backend.get(g) as { group: GpuObject };
    return { data, group: data.group };
  });
}

/** The card's own objects a draw is made with, but its bind groups. */
export interface DrawnWith {
  readonly pipeline: GpuObject;
  readonly index: { readonly buffer: GpuObject; readonly format: string } | null;
  readonly vertices: readonly GpuObject[];
}

export function drawnWith(backend: RecordingBackend, record: DrawRecord): DrawnWith {
  const buffer = (of: object): GpuObject => backend.get(of)['buffer'] as GpuObject;
  const index = record.getIndex() as { array: ArrayLike<number> } | null;
  return {
    pipeline: backend.get(record.pipeline)['pipeline'] as GpuObject,
    index: index === null ? null : { buffer: buffer(index), format: index.array instanceof Uint16Array ? 'uint16' : 'uint32' },
    vertices: record.getVertexBuffers().map(buffer),
  };
}

/** What a recording has set so far: it sets nothing twice. */
export interface PassSets {
  pipeline: GpuObject | null;
  index: GpuObject | null;
  readonly groups: GpuObject[];
  /** (null: one read from a place of its own.) */
  readonly vertices: (GpuObject | null)[];
}
export const nothingSet = (): PassSets => ({ pipeline: null, index: null, groups: [], vertices: [] });

/** What a draw is made with, as three's backend sets it (`WebGPUBackend._draw`): what is not set yet. `copies`: what it reads as its vertex buffer `column` in place of its own (none: -1), from byte `from` on. */
export function setDraw(e: PassEncoder, sets: PassSets, { pipeline, index, vertices }: DrawnWith, bound: readonly BoundGroup[], column = -1, copies: GpuObject | null = null, from = 0): void {
  if (sets.pipeline !== pipeline) e.setPipeline((sets.pipeline = pipeline));
  for (let i = 0; i < bound.length; i += 1) {
    const group = bound[i]!.data.group!;
    if (sets.groups[i] !== group) e.setBindGroup(i, (sets.groups[i] = group));
  }
  if (index !== null && sets.index !== index.buffer) e.setIndexBuffer((sets.index = index.buffer), index.format);
  for (let i = 0; i < vertices.length; i += 1) {
    const buffer = i === column ? copies! : vertices[i]!;
    if (i === column && from > 0) {
      e.setVertexBuffer(i, buffer, from);
      // (The next one reads it from elsewhere.)
      sets.vertices[i] = null;
    } else if (sets.vertices[i] !== buffer) e.setVertexBuffer(i, (sets.vertices[i] = buffer));
  }
}

/** One draw made with `set`, of the numbers `args` holds at each of `offsets`. */
export function recordDraw(e: PassEncoder, sets: PassSets, set: DrawnWith, bound: readonly BoundGroup[], args: GpuBuffer, offsets: readonly number[], column = -1, copies: GpuObject | null = null): void {
  const { index } = set;
  setDraw(e, sets, set, bound, column, copies);
  for (const at of offsets) {
    if (index !== null) e.drawIndexedIndirect(args, at);
    else e.drawIndirect(args, at);
  }
}

/** The sphere three tests `o` by against what a camera sees (null: it asks another, or none). */
export function sphereOf(o: THREE.Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; boundingSphere?: unknown }): THREE.Sphere | null {
  if (!o.frustumCulled || o.isSkinnedMesh === true || o.isInstancedMesh === true || o.boundingSphere !== undefined) return null;
  const g = o.geometry;
  if (g.boundingSphere === null) g.computeBoundingSphere();
  return g.boundingSphere;
}

/** Something of the card's that recordings name, watched for its end. */
export interface Named {
  destroy(): void;
}

/** What a draw reads that may be destroyed: its indices and vertices, uniform and storage buffers, and textures (null: one of those is gone). */
export function namesOf(backend: RecordingBackend, record: DrawRecord, set: DrawnWith): Named[] | null {
  const things: unknown[] = [set.index?.buffer, ...set.vertices];
  for (const g of record.getBindings()) {
    for (const b of g.bindings) {
      const { texture, attribute } = b as { texture?: object | null; attribute?: object };
      if (texture === null) return null;
      things.push(backend.get(b)['buffer'], attribute === undefined ? undefined : backend.get(attribute)['buffer'], texture === undefined ? undefined : backend.get(texture)['texture']);
    }
  }
  return [...new Set(things.filter((t): t is Named => typeof (t as Named | undefined)?.destroy === 'function'))];
}

/** Draws recorded together. */
export interface Recording {
  /** The buffers and textures the bundle names, and those of them that were destroyed. */
  names: Set<Named>;
  ended: Set<Named>;
  /** What the bundle names was exchanged for something else. */
  renewed: boolean;
  /** Its draws, and those that come with the next recording. */
  readonly members: readonly ({ names: readonly Named[] } | null)[];
  readonly waiting: readonly { names: readonly Named[] }[];
}

const users = new WeakMap<Named, Set<Recording>>();

/** Have `of` told when `thing` is destroyed. */
export function watchEnd(thing: Named, of: Recording): void {
  if (of.names.has(thing)) return;
  of.names.add(thing);
  let all = users.get(thing);
  if (all === undefined) {
    users.set(thing, (all = new Set()));
    const { destroy } = thing;
    thing.destroy = function destroyNamed(this: Named): void {
      for (const p of users.get(this) ?? []) p.ended.add(this);
      return destroy.call(this);
    };
  }
  all.add(of);
}

/** `of` names what `draws` read from here on, and nothing else. (Recorded anew it names most of what it did: that goes on being watched.) */
export function nameOnly(of: Recording, draws: readonly { readonly names: readonly Named[] }[]): void {
  const before = of.names;
  of.names = new Set();
  of.ended = emptied(of.ended);
  for (const { names } of draws) {
    for (const n of names) {
      if (before.has(n)) of.names.add(n);
      else watchEnd(n, of);
    }
  }
  for (const n of before) if (!of.names.has(n)) users.get(n)?.delete(of);
}

/** `of` names nothing any more. */
export function unname(of: Recording): void {
  nameOnly(of, []);
}

function replaceNameInDraws(draws: readonly ({ names: readonly Named[] } | null)[], was: Named, now: Named): void {
  for (let i = 0; i < draws.length; i += 1) {
    const m = draws[i];
    if (m === null || m === undefined) continue;
    const idx = m.names.indexOf(was);
    if (idx < 0) continue;
    const copy = m.names.slice();
    copy[idx] = now;
    for (let j = idx + 1; j < copy.length; j += 1) {
      if (copy[j] === was) copy[j] = now;
    }
    m.names = copy;
  }
}

/** `now` takes the place of `was` in all that names it, its bind groups among them: those recordings are made again with the draws they have. */
export function exchangeNamed(was: object, now: object): void {
  const oldNamed = was as Named;
  const list = users.get(oldNamed);
  if (list === undefined) return;
  const newNamed = now as Named;
  for (const of of [...list]) {
    replaceNameInDraws(of.members, oldNamed, newNamed);
    replaceNameInDraws(of.waiting, oldNamed, newNamed);
    of.names.delete(oldNamed);
    watchEnd(newNamed, of);
    of.renewed = true;
  }
  users.delete(oldNamed);
}
