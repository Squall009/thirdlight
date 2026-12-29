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
 * Not held (three draws them): what needs a stencil reference or a blend colour, and what three draws in several calls
 * of its own; and nothing is while an occlusion query runs.
 */
import * as THREE from 'three';

type GpuObject = object;

interface Pass {
  setPipeline(p: GpuObject): void;
  setBindGroup(i: number, g: GpuObject): void;
  setIndexBuffer(b: GpuObject, format: string): void;
  setVertexBuffer(i: number, b: GpuObject): void;
  draw(vertices: number, copies: number, first: number, firstCopy: number): void;
  drawIndexed(indices: number, copies: number, first: number, base: number, firstCopy: number): void;
  drawIndirect(b: GpuObject, offset: number): void;
  drawIndexedIndirect(b: GpuObject, offset: number): void;
}

/** What three notes of a pass that is being recorded. */
export interface PassData {
  readonly currentPass?: Pass | null;
  readonly currentSets?: { pipeline: GpuObject | null; readonly bindingGroups: (GpuObject | undefined)[]; index: object | null; readonly attributes: (object | undefined)[] };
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
  getDrawParameters(): { readonly vertexCount: number; readonly firstVertex: number; readonly instanceCount: number } | null;
}

export interface DirectDraw {
  readonly record: DirectRecord;
  readonly pipelineOf: object;
  readonly pipeline: Data;
  readonly bindings: readonly object[];
  readonly groups: readonly Data[];
  readonly index: object | null;
  readonly indexData: Data | null;
  readonly indexFormat: string;
  readonly vertices: readonly object[];
  readonly vertexData: readonly Data[];
}

/** `record`'s draw, held (null: three draws it). */
export function directDrawOf(record: DirectRecord, backend: Backend): DirectDraw | null {
  const { material, object } = record;
  if (material.stencilWrite || material.blending === THREE.CustomBlending || (object as THREE.BatchedMesh).isBatchedMesh === true || (object as { occlusionTest?: boolean }).occlusionTest === true) return null;
  const index = record.getIndex() as { readonly array: unknown } | null;
  const data = (o: object): Data => backend.get(o) as Data;
  const vertices = record.getVertexBuffers();
  const bindings = record.getBindings();
  return {
    record,
    pipelineOf: record.pipeline,
    pipeline: data(record.pipeline),
    bindings,
    groups: bindings.map(data),
    index,
    indexData: index === null ? null : data(index),
    indexFormat: index?.array instanceof Uint16Array ? 'uint16' : 'uint32',
    vertices,
    vertexData: vertices.map(data),
  };
}

/** Record `d` into the pass of `to`; false: nothing was recorded, three is to draw it. `info`: three's counts. */
export function drawDirect(d: DirectDraw, to: PassData, backend: Backend, info: { update(object: object, count: number, copies: number): void }): boolean {
  const { record, pipeline, groups, index, vertices } = d;
  const pass = to.currentPass;
  const sets = to.currentSets;
  if (pass === undefined || pass === null || sets === undefined || pipeline.error === true || pipeline.pipeline === undefined || record.pipeline !== d.pipelineOf || record.getVertexBuffers() !== vertices || record.getBindings() !== d.bindings || record.getIndex() !== index) return false;
  for (let i = 0; i < groups.length; i += 1) if (groups[i]!.group === undefined) return false;
  const params = record.getDrawParameters();
  if (params === null) return true;
  if (sets.pipeline !== pipeline.pipeline) pass.setPipeline((sets.pipeline = pipeline.pipeline));
  const bound = sets.bindingGroups;
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]!.group!;
    if (bound[i] !== group) pass.setBindGroup(i, (bound[i] = group));
  }
  if (index !== null && sets.index !== index) {
    pass.setIndexBuffer(d.indexData!.buffer!, d.indexFormat);
    sets.index = index;
  }
  const at = sets.attributes;
  for (let i = 0; i < vertices.length; i += 1) {
    const v = vertices[i]!;
    if (at[i] === v) continue;
    pass.setVertexBuffer(i, d.vertexData[i]!.buffer!);
    at[i] = v;
  }
  const g = record.geometry as THREE.BufferGeometry & { indirect?: object | null; indirectOffset?: number | number[] };
  const indirect = g.indirect ?? null;
  if (indirect === null) {
    if (index !== null) pass.drawIndexed(params.vertexCount, params.instanceCount, params.firstVertex, 0, 0);
    else pass.draw(params.vertexCount, params.instanceCount, params.firstVertex, 0);
    info.update(record.object, params.vertexCount, params.instanceCount);
    return true;
  }
  // (Nobody is told when it is made anew.)
  const buffer = (backend.get(indirect) as Data).buffer!;
  const offset = g.indirectOffset ?? 0;
  if (typeof offset === 'number') {
    if (index !== null) pass.drawIndexedIndirect(buffer, offset);
    else pass.drawIndirect(buffer, offset);
  } else {
    for (let i = 0; i < offset.length; i += 1) {
      if (index !== null) pass.drawIndexedIndirect(buffer, offset[i]!);
      else pass.drawIndirect(buffer, offset[i]!);
    }
  }
  return true;
}
