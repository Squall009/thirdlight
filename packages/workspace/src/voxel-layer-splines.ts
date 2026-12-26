/**
 * Splines of a layered world: the spline layer's source is the splines of
 * the project's scenes that write into the world, and its fold is their
 * writer over the composite below the layer as its ground (fold.ts). A
 * spline made, changed, moved or deleted keeps no record of what it
 * replaced and reports no misfit: the composite below is the "before", so a
 * moved road gives the ground back by compiling the boxes it left and the
 * boxes it takes, and a hand edit in a layer above the spline layer stays
 * over it wherever it goes.
 *
 * Such a change is a step of the world on the project's one undo line: its
 * undo and redo compile the same boxes again, after the project's own step
 * has put the scenes back (or forward), so the compile reads the splines as
 * they are then.
 */
import { SPLINE_WRITER, type CellBox } from '@thirdlight/voxel';
import { compiledLayers } from './voxel-layer-keys';
import type { LayerCompiler } from './voxel-layer-runner';
import type { LayerStrokes } from './voxel-layer-strokes';
import type { SplineChange, SplineChangeReport } from './voxel-spline-writes';
import type { VoxelLayer } from './voxel-world-layers';
import { NO_CELLS, refuse, SPLINE_WRITE_OP, splineReportAt, type HistoryEntry, type OpenWorld, type VoxelCommandResult, type VoxelStepDirection } from './voxel-world-answers';

/** What a layered world's spline changes ask of the voxel worlds. */
export interface SplineLayerHost {
  readonly compiler: LayerCompiler;
  readonly strokes: Pick<LayerStrokes, 'answer' | 'remember' | 'writeStack'>;
  nextStroke(): number;
}

/** The spline layer's entry: what the world's splines write, over everything below it. */
export function splineLayerEntry(id: number): VoxelLayer {
  return { id, kind: 'spline', name: 'Splines', on: true, files: [], settings: {} } as VoxelLayer;
}

const union = (a: CellBox | null, b: CellBox | null): CellBox | null =>
  a === null ? b : b === null ? a : { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), minZ: Math.min(a.minZ, b.minZ), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY), maxZ: Math.max(a.maxZ, b.maxZ) };

export class LayerSplines {
  constructor(private readonly host: SplineLayerHost) {}

  /**
   * A command's splines into a layered world (in its queue, after its checks): the boxes each change leaves and
   * takes compiled again from the spline layer up. A stack with no spline layer takes one over its base first.
   */
  async write(w: OpenWorld, changes: readonly SplineChange[], requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    const reports: SplineChangeReport[] = [];
    const boxes: CellBox[] = [];
    for (const ch of changes) {
      const box = union(ch.before == null ? null : SPLINE_WRITER.box(ch.before), ch.definition === null ? null : SPLINE_WRITER.box(ch.definition));
      if (box !== null) boxes.push(box);
      reports.push({ entityId: ch.entityId, cells: 0, putBack: 0, written: 0, recordBytes: 0, leftAlone: [], kept: 0, absorbed: 0, misfits: [], fields: 0, box });
    }
    if (boxes.length === 0) return refuse('no_change', 'validation', 'the splines write nothing into the world');
    // A stack that takes its spline layer now moves on a revision for it before the compile does.
    const before = w.manifest.revision;
    let layers = w.manifest.layers!;
    if (!layers.some((l) => l.kind === 'spline')) {
      const id = w.manifest.nextLayer ?? layers.length;
      const refused = this.host.strokes.writeStack(w, { layers: [layers[0]!, splineLayerEntry(id), ...layers.slice(1)], nextLayer: id + 1 });
      if (refused !== null) return refused;
      layers = w.manifest.layers!;
    }
    const l = layers.find((x) => x.kind === 'spline')!;
    const index = compiledLayers(layers).findIndex((x) => x.id === l.id);
    const compiled = await this.host.compiler.follow(w, index, boxes);
    if (compiled.compiled === null && compiled.queued === 0) return refuse('no_change', 'validation', 'the splines already hold these voxels: nothing to write');
    const box = boxes.reduce((a, b) => union(a, b)!);
    const stroke = this.host.nextStroke();
    w.history.push({ stroke, id: await w.undo.put([]), cells: compiled.compiled?.cells ?? 0, box, ...(boxes.length > 1 ? { boxes } : {}), parts: compiled.compiled?.parts ?? 0, materialSwaps: compiled.compiled?.materialSwaps ?? [], compile: { layer: l.id, boxes } });
    for (const e of w.redo.splice(0)) await w.undo.drop(e.id);
    const answer = await this.host.strokes.answer(w, { op: SPLINE_WRITE_OP, requestId, before, stroke, cells: compiled.compiled?.cells ?? 0, box, boxes, compiled, layer: l.id, t0, t1: performance.now() });
    return this.host.strokes.remember(w, requestId, { ...answer, splines: reports.map(splineReportAt) });
  }

  /** Takes back or applies again the newest such change (`from`'s last): its boxes compiled again over the splines as they are now. */
  async step(w: OpenWorld, op: VoxelStepDirection, from: HistoryEntry[], to: HistoryEntry[], requestId: string | null): Promise<VoxelCommandResult> {
    const t0 = performance.now();
    const top = from.pop()!;
    const c = top.compile!;
    const index = compiledLayers(w.manifest.layers ?? []).findIndex((x) => x.id === c.layer);
    if (index < 0) return refuse('history_gone', 'conflict', `voxel world ${w.name} has no layer ${c.layer} any more: its change ${top.stroke} cannot be ${op === 'undo' ? 'undone' : 'redone'}`);
    to.push(top);
    const before = w.manifest.revision;
    const compiled = await this.host.compiler.follow(w, index, c.boxes);
    const answer = await this.host.strokes.answer(w, { op, requestId, before, stroke: top.stroke, cells: compiled.compiled?.cells ?? 0, box: c.boxes.length === 0 ? { ...NO_CELLS } : top.box, boxes: c.boxes, compiled, layer: c.layer, t0, t1: performance.now() });
    return this.host.strokes.remember(w, requestId, answer);
  }
}
