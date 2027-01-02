/**
 * A draw three made before, recorded once more without asking three for anything: its pipeline, bind groups and buffers
 * are held, and only what the pass has not set yet is set.
 *
 * three's own way (`WebGPUBackend.draw`) looks each of them up again by the object that stands for it, a dozen look-ups
 * a draw. What is held here is what those look-ups find: three's data of each, in which the graphics card's object is
 * replaced when it is made anew. So the held draw is right for as long as the draw's record, its pipeline and its
 * buffers are the ones it was made with (`kept-draws.ts` asks that before each draw).
 *
 * What the pass has set is noted where three notes it, so draws of either kind follow one another.
 *
 * A draw that was made with the same things several times is recorded by itself ({@link OwnRecording}), and the pass is
 * told to execute that: one call for some ten. Its numbers, its place among them, lie in buffers and may change all the
 * while; that its things are still the same is looked at before each draw, and one of another makes it a draw of its
 * own calls again. (Draws that rest are recorded together, `draw-packs.ts`. These are the others: what moves, what is
 * seen through and has its place in the order, what bones bend.)
 *
 * Not held (three draws them): what needs a stencil reference or a blend colour, and what three draws in several calls
 * of its own; and nothing is while an occlusion query runs.
 */
import * as THREE from 'three';
import { pageFlagOn } from '@thirdlight/shared';

import { pageSearch } from './renderer-factory';
import { cardsGroup } from './shared-bind-groups';

type GpuObject = object;

/** The page flag that has every held draw set what it is made with anew, for a comparison. */
export const OWN_RECORDINGS_URL_PARAM = 'ownRecordings';

/** Draws with the same things before one is recorded, at first; after a recording that did not last so long twice as many, at most so many. */
const SAME_BEFORE = 8;
const SAME_BEFORE_MOST = 1024;

interface Recorder {
  setPipeline(p: GpuObject): void;
  setBindGroup(i: number, g: GpuObject): void;
  setIndexBuffer(b: GpuObject, format: string): void;
  setVertexBuffer(i: number, b: GpuObject): void;
  draw(vertices: number, copies: number, first: number, firstCopy: number): void;
  drawIndexed(indices: number, copies: number, first: number, base: number, firstCopy: number): void;
  drawIndirect(b: GpuObject, offset: number): void;
  drawIndexedIndirect(b: GpuObject, offset: number): void;
}

interface Pass extends Recorder {
  executeBundles(bundles: readonly GpuObject[]): void;
}

/** What three notes of a pass that is being recorded. */
export interface PassData {
  readonly currentPass?: Pass | null;
  currentSets?: { pipeline: GpuObject | null; readonly bindingGroups: (GpuObject | undefined)[]; index: object | null; readonly attributes: (object | undefined)[] };
}

/** three's data of what a draw is made with. */
interface Data {
  readonly pipeline?: GpuObject;
  readonly error?: boolean;
  readonly group?: GpuObject;
  readonly buffer?: GpuObject;
}

interface Backend {
  get(o: object): object;
  readonly pipelineUtils?: { createBundleEncoder(context: object, label: string): Recorder & { finish(): GpuObject } };
}

interface DrawParameters {
  readonly vertexCount: number;
  readonly firstVertex: number;
  readonly instanceCount: number;
}

/** What is used of three's record of a draw. */
export interface DirectRecord {
  readonly object: object;
  readonly material: THREE.Material;
  readonly geometry: THREE.BufferGeometry;
  readonly pipeline: object;
  getIndex(): object | null;
  getVertexBuffers(): readonly object[];
  getBindings(): readonly object[];
  getDrawParameters(): DrawParameters | null;
}

export interface DirectDraw {
  readonly record: DirectRecord;
  readonly pipelineOf: object;
  readonly pipeline: Data;
  readonly groups: readonly Data[];
  readonly index: object | null;
  readonly indexData: Data | null;
  readonly indexFormat: string;
  readonly vertices: readonly object[];
  readonly vertexData: readonly Data[];
  readonly own: OwnRecording;
}

/** One draw's things, all set. */
function setAll(e: Recorder, d: DirectDraw): void {
  e.setPipeline(d.pipeline.pipeline!);
  const groups = d.groups;
  for (let i = 0, len = groups.length; i < len; i += 1) e.setBindGroup(i, groups[i]!.group!);
  if (d.indexData !== null) e.setIndexBuffer(d.indexData.buffer!, d.indexFormat);
  const vertexData = d.vertexData;
  for (let i = 0, len = vertexData.length; i < len; i += 1) e.setVertexBuffer(i, vertexData[i]!.buffer!);
}

/** The draw itself, with all it needs set. */
function count(e: Recorder, indexed: boolean, params: DrawParameters, indirect: GpuObject | null, offset: number | readonly number[]): void {
  if (indirect === null) {
    if (indexed) e.drawIndexed(params.vertexCount, params.instanceCount, params.firstVertex, 0, 0);
    else e.draw(params.vertexCount, params.instanceCount, params.firstVertex, 0);
    return;
  }
  if (typeof offset === 'number') {
    if (indexed) e.drawIndexedIndirect(indirect, offset);
    else e.drawIndirect(indirect, offset);
    return;
  }
  for (let i = 0, len = offset.length; i < len; i += 1) {
    const at = offset[i]!;
    if (indexed) e.drawIndexedIndirect(indirect, at);
    else e.drawIndirect(indirect, at);
  }
}

/** A held draw recorded by itself, once what it is made with has been the same for a while. */
class OwnRecording {
  /** (One in a list, as a pass takes them; null: not recorded now.) */
  private bundle: readonly GpuObject[] | null = null;
  /** The draws the things below were the same for, and how many of them it takes. */
  private times = 0;
  private wait = SAME_BEFORE;
  /** What it was made with last: the pipeline, the bind groups (three's and the card's own), the index buffer, the vertex buffers, one after another. */
  private readonly things: (GpuObject | null)[] = [];
  private indirect: GpuObject | null = null;
  private offset: number | readonly number[] = 0;
  private vertexCount = -1;
  private firstVertex = -1;
  private instanceCount = -1;

  /** What the pass is to execute for `d`, a draw of the given counts in the render of `context` (null: it is to be drawn by its own calls). */
  of(d: DirectDraw, params: DrawParameters, indirect: GpuObject | null, offset: number | readonly number[], context: object | null, backend: Backend): readonly GpuObject[] | null {
    if (!this.same(d, params, indirect, offset)) {
      if (this.bundle !== null) this.wait = this.times > 2 * this.wait ? SAME_BEFORE : Math.min(2 * this.wait, SAME_BEFORE_MOST);
      this.bundle = null;
      this.times = 0;
      return null;
    }
    this.times += 1;
    if (this.bundle === null && this.times >= this.wait && context !== null && backend.pipelineUtils !== undefined) {
      const e = backend.pipelineUtils.createBundleEncoder(context, 'single draw');
      setAll(e, d);
      count(e, d.index !== null, params, indirect, offset);
      this.bundle = [e.finish()];
      this.times = 0;
    }
    return this.bundle;
  }

  /** Whether `d` is made with what it was made with last; what is another now is noted. */
  private same(d: DirectDraw, params: DrawParameters, indirect: GpuObject | null, offset: number | readonly number[]): boolean {
    const { groups, vertexData } = d;
    let same = this.indirect === indirect && this.offset === offset;
    this.indirect = indirect;
    this.offset = offset;
    if (indirect === null) {
      const { vertexCount, firstVertex, instanceCount } = params;
      if (this.vertexCount !== vertexCount || this.firstVertex !== firstVertex || this.instanceCount !== instanceCount) {
        this.vertexCount = vertexCount;
        this.firstVertex = firstVertex;
        this.instanceCount = instanceCount;
        same = false;
      }
    }
    let n = 0;
    if (this.other(n++, d.pipeline.pipeline!)) same = false;
    for (let i = 0, len = groups.length; i < len; i += 1) {
      const group = groups[i]!.group!;
      // (Where it is shared, a texture that comes in another size is exchanged in it, and the one of before is destroyed.)
      if (this.other(n++, group)) same = false;
      if (this.other(n++, cardsGroup(group))) same = false;
    }
    if (this.other(n++, d.indexData === null ? null : d.indexData.buffer!)) same = false;
    for (let i = 0, len = vertexData.length; i < len; i += 1) if (this.other(n++, vertexData[i]!.buffer!)) same = false;
    return same;
  }

  /** Whether the thing at `n` is another now than it was. */
  private other(n: number, thing: GpuObject | null): boolean {
    if (this.things[n] === thing) return false;
    this.things[n] = thing;
    return true;
  }
}

let recorded: boolean | undefined;

/** `record`'s draw, held (null: three draws it). */
export function directDrawOf(record: DirectRecord, backend: Backend): DirectDraw | null {
  const { material, object } = record;
  if (material.stencilWrite || material.blending === THREE.CustomBlending || (object as THREE.BatchedMesh).isBatchedMesh === true || (object as { occlusionTest?: boolean }).occlusionTest === true) return null;
  const index = record.getIndex() as { readonly array: unknown } | null;
  const data = (o: object): Data => backend.get(o) as Data;
  const vertices = record.getVertexBuffers();
  return {
    record,
    pipelineOf: record.pipeline,
    pipeline: data(record.pipeline),
    groups: record.getBindings().map(data),
    index,
    indexData: index === null ? null : data(index),
    indexFormat: index?.array instanceof Uint16Array ? 'uint16' : 'uint32',
    vertices,
    vertexData: vertices.map(data),
    own: new OwnRecording(),
  };
}

/** Record `d` into the pass of `to`; false: nothing was recorded, three is to draw it. `info`: three's counts; `context`: the render it is in (null: it is made by its own calls always). */
export function drawDirect(d: DirectDraw, to: PassData, backend: Backend, info: { update(object: object, count: number, copies: number): void }, context: object | null = null): boolean {
  const { record, pipeline, groups, index, vertices } = d;
  const pass = to.currentPass;
  const sets = to.currentSets;
  const gpuPipeline = pipeline.pipeline;
  if (pass === undefined || pass === null || sets === undefined || pipeline.error === true || gpuPipeline === undefined || record.pipeline !== d.pipelineOf) return false;
  const groupCount = groups.length;
  for (let i = 0; i < groupCount; i += 1) if (groups[i]!.group === undefined) return false;
  const params = record.getDrawParameters();
  if (params === null) return true;
  const g = record.geometry as THREE.BufferGeometry & { indirect?: object | null; indirectOffset?: number | number[] };
  // (Nobody is told when the buffer the card counts in is made anew.)
  const rawIndirect = g.indirect;
  let indirect: GpuObject | null = null;
  let offset: number | readonly number[] = 0;
  if (rawIndirect !== null && rawIndirect !== undefined) {
    indirect = (backend.get(rawIndirect) as Data).buffer!;
    offset = g.indirectOffset ?? 0;
  } else {
    info.update(record.object, params.vertexCount, params.instanceCount);
  }
  let own: readonly GpuObject[] | null = null;
  if (context !== null) {
    if (recorded === undefined) recorded = pageFlagOn(pageSearch(), OWN_RECORDINGS_URL_PARAM);
    if (recorded) own = d.own.of(d, params, indirect, offset, context, backend);
  }
  if (own !== null) {
    pass.executeBundles(own);
    // (A bundle leaves the pass with nothing set.)
    if (sets.pipeline !== null) to.currentSets = { attributes: [], bindingGroups: [], pipeline: null, index: null };
    return true;
  }
  if (sets.pipeline !== gpuPipeline) pass.setPipeline((sets.pipeline = gpuPipeline));
  const bound = sets.bindingGroups;
  for (let i = 0; i < groupCount; i += 1) {
    const group = groups[i]!.group!;
    if (bound[i] !== group) pass.setBindGroup(i, (bound[i] = group));
  }
  if (index !== null && sets.index !== index) {
    pass.setIndexBuffer(d.indexData!.buffer!, d.indexFormat);
    sets.index = index;
  }
  const at = sets.attributes;
  const vertexData = d.vertexData;
  for (let i = 0, vertexCount = vertices.length; i < vertexCount; i += 1) {
    const v = vertices[i]!;
    if (at[i] === v) continue;
    pass.setVertexBuffer(i, vertexData[i]!.buffer!);
    at[i] = v;
  }
  count(pass, index !== null, params, indirect, offset);
  return true;
}
