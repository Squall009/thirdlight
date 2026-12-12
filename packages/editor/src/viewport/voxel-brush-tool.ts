/**
 * The Scene view's voxel brush tool: the one brush that edits voxels by
 * hand, on a voxel world's lattice (the world edit mode's Sculpt and Paint)
 * or on a structure's own grid (the structure mode's hand edits). It builds
 * nothing of its own beside the stroke:
 *
 * - the pointer is found by the view's voxel pick (the worker's walk through
 *   the worlds and their grids, each grid in its own frame); only a hit on
 *   the grid the tool is armed for is the tool's, a press elsewhere is the
 *   view's (it orbits);
 * - the brush is the shared one: its settings store, its keys and in-view
 *   drags (`BrushControl`: `[` `]`, F, Ctrl to invert Add and Dig) and its
 *   cursor (`BrushCursor`) at the brush's size in whole cells: level over
 *   the dab's cell on a world's lattice (the brush's footprint from above),
 *   on the face under the pointer on a structure, with the cells' box where
 *   the brush is one;
 * - a drag collects dabs on the grid's cells, thinned to the brush's
 *   spacing (`session/voxel-brush.ts`), and the release sends **one**
 *   `editVoxels` command for the stroke, so a stroke is one undo step.
 *   Nothing is written while dragging: the trail of the dabs shows where the
 *   stroke goes, and the view draws the result when the change feed brings
 *   the changed chunks (`voxelsChanged`), as it does for any client's edit.
 *
 * Flatten's plane is the surface under the stroke's first dab. Esc drops a
 * stroke in flight; nothing is sent.
 *
 * Two more things ride the same pointer, pick and grid:
 * - the **fog brush** (fog painted at a density, erased, its density
 *   smoothed): a stroke is one brush command like the others, its dabs as
 *   the points (the command's `gas`, `degas` or a `smooth` of the gas),
 *   and the command keeps it to open cells and gas cells;
 * - a **fill** (`voxel-fill-gesture.ts`): armed with one, a press is a
 *   seed, the drag its level, the release one flood stroke or one object
 *   made; the brush's cursor and trail are off.
 *
 * - the **rules probe** (`voxel-rules-probe.ts`): armed with it, the pointer
 *   reads the surface under it for the Rules rail and a click pins the
 *   read; nothing is sent.
 * - the **plants gesture** (`voxel-plants-gesture.ts`): armed with it, the
 *   pick meets the large plants' whole cells too; a press picks a plant (and
 *   a drag moves it), Add places one; each one plant command.
 * - the **select gesture** (`voxel-select-gesture.ts`): armed with it, a
 *   drag boxes cells of the world or of a structure's grid, Ctrl+C / Ctrl+X
 *   hold the box, Ctrl+V shows it as a ghost under the cursor (R turns, M
 *   mirrors) and a click sends one `copy` command.
 *
 * Tests read `data-voxel-brush`: the tool, the cell under the pointer, the
 * stroke in flight and the last one sent.
 *
 * Browser-only (three.js).
 */
import * as THREE from 'three';
import { grownCapacity } from '@thirdlight/shared';
import { GridFrame, VOXEL_SIZE_M, type BrushShape, type GridPlacement } from '@thirdlight/voxel';

import { strokeMask, type BrushStore, type BrushUse } from '../session/brush';
import { brushCells, dabCell, dabSpacingCells, DabTrail, fogInStructuresNote, strokeStructures, surfaceHeightCells, voxelStrokeCommand, type StructureBoxPlace, type VoxelBrushKind, type VoxelBrushVoxel } from '../session/voxel-brush';
import type { ScenePickHit } from '../voxel-world/scene-voxels-wire';
import { BrushControl } from './brush-control';
import { BrushCursor, tokenColour } from './brush-cursor';
import type { ToolPress } from './tool-input';
import { VoxelFillGesture, type VoxelFillArm, type VoxelFillCallbacks } from './voxel-fill-gesture';
import type { FlowArrowsRead } from './voxel-flow-arrows';
import { plantsAtPointer, VoxelPlantsGesture, type PlantsArm, type PlantsHost, type PlantsState } from './voxel-plants-gesture';
import { VoxelRulesProbe, type RulesProbeHost, type RulesProbeRead } from './voxel-rules-probe';
import { VoxelSelectGesture, type SelectAction, type SelectArm, type SelectState } from './voxel-select-gesture';
import type { BrushLayerTarget } from '../session/voxel-layers';

/** What an edit mode arms the brush with. */
export interface VoxelBrushArm {
  readonly kind: VoxelBrushKind;
  /** No tool in hand: a press is the view's (orbit, select). */
  readonly navigate: boolean;
  readonly world: string;
  /** The grid edited: 0 the world's lattice, else a structure's own grid. */
  readonly grid: number;
  /** The structure object whose grid it is (where the grid stands); null: the world's lattice. */
  readonly entityId: string | null;
  /** The brush's settings (the shared panel and keys change them). */
  readonly store: BrushStore;
  /** The settings this brush uses (`mask`: a Paint and a fog paint go through the noise mask when it is on). */
  readonly uses: readonly BrushUse[];
  readonly shape: BrushShape;
  /** A soft rim (Add, Dig, Smooth, Flatten and the fog brush). */
  readonly soft: boolean;
  /** What Add writes and Paint gives, the gas of a fog brush (null: none picked; they then say so and send nothing). */
  readonly voxel: VoxelBrushVoxel | null;
  /** The fog brush's density, in the levels a cell holds (1 … the shape's full level): what a fog paint writes and a fog erase takes out. */
  readonly density?: number;
  /** The world's water-table preview is on: a stroke that opens ground under the table's level fills it. */
  readonly waterTable?: boolean;
  /** A fill has the tool in place of the brush: a press is a seed, the drag its level. */
  readonly fill?: VoxelFillArm;
  /** The rules probe has the tool in place of the brush: the pointer reads the surface under it, a click pins the read. */
  readonly probe?: boolean;
  /** The plants gesture has the tool in place of the brush (the Plants rail): picks, moves and adds large plants. */
  readonly plants?: PlantsArm;
  /** The select gesture has the tool in place of the brush (the Select rail): boxes, copies and pastes cells. */
  readonly select?: SelectArm;
  /** The layer a layered world's strokes land on (null or absent: the stroke names none, the world's Hand edits). The sender reads it. */
  readonly layer?: BrushLayerTarget | null;
}

export interface VoxelBrushHost {
  readonly overlay: THREE.Object3D;
  readonly camera: THREE.PerspectiveCamera;
  canvas(): HTMLCanvasElement;
  requestRender(): void;
  /** What the voxel worlds meet first under a pointer (null: no world open); `props`: a prop's whole cells too. */
  pick(clientX: number, clientY: number, props?: boolean): Promise<ScenePickHit | null> | null;
  /** Where a structure object's grid is drawn now (null: not drawn yet). */
  place(entityId: string): GridPlacement | null;
  /** The surface under a cell of a world's own lattice with its fields, as the view holds its cells; absent: the view reads none. */
  surface?: RulesProbeHost['surface'];
  /** The flow over a world's liquid round a point, as the view holds it (the Flow rail's arrows); absent: none drawn. */
  flowArrows?: FlowArrowsRead;
  /** A world's large plant nearest a point, as the view holds them; absent: the view reads none. */
  plantNear?: PlantsHost['plantNear'];
  /** The structures of a world with their boxes, as the page knows them; absent: none known. */
  structureBoxes?(world: string): readonly StructureBoxPlace[];
}

export interface VoxelBrushCallbacks {
  /** A stroke: one `editVoxels` command on `world` (its `grid` names the lattice). */
  stroke(world: string, command: Record<string, unknown>): Promise<void>;
  /** Why something was not sent (the shell's status line shows it). */
  refused(message: string): void;
  /** What the stroke in flight holds, said live (null: none). */
  readout(text: string | null): void;
  /** What the last stroke sent should be known for (a world fog stroke in a structure's box; null: nothing). */
  noted?(text: string | null): void;
  /** A fill's command (`editVoxels`, `createEntity`) with its answer read; absent: the mode arms no fill. */
  send?: VoxelFillCallbacks['send'];
  depth?: VoxelFillCallbacks['depth'];
  made?: VoxelFillCallbacks['made'];
  /** What the rules probe reads under the pointer (null: nothing); absent: the mode arms no probe. */
  probe?(read: RulesProbeRead | null): void;
  /** What the plants gesture has picked and where (null: off); absent: the mode arms no plants gesture. */
  plants?(state: PlantsState | null): void;
  /** What the select gesture holds (null: off); absent: the mode arms no select gesture. */
  select?(state: SelectState | null): void;
}

/** Where a lattice stands: its cell 0's corner and its turn about the vertical. */
type LatticePlace = Pick<GridPlacement, 'position' | 'yawRad'>;
/** The world's own lattice: cell 0 at the world's origin, not turned. */
const WORLD_PLACE: LatticePlace = Object.freeze({ position: [0, 0, 0] as const, yawRad: 0 });
/** A point of a lattice (its own metres) in the world: the world's lattice as it is, a structure's grid through its frame. */
type ToWorld = (x: number, y: number, z: number) => readonly [number, number, number];
/** Lifted off the cells so the trail does not sink into the faces it runs over. */
const TRAIL_LIFT_M = 0.06;
/** Drawn after the scene, with the brush cursor. */
const ORDER = 22;
/** The rules probe's ring: a cell and a half across, so the cell read shows inside it. */
const PROBE_RING_M = VOXEL_SIZE_M * 0.75;

interface Stroke {
  readonly kind: VoxelBrushKind;
  readonly trail: DabTrail;
  /** Flatten's plane (cells): the surface under the first dab. */
  readonly height: number;
  /** The release came while a pick was in flight: the stroke is sent when the pick answers. */
  ended: boolean;
}

/** What a stroke becomes while the brush inverts. */
const SWAPS: Readonly<Partial<Record<VoxelBrushKind, VoxelBrushKind>>> = Object.freeze({ add: 'dig', dig: 'add', fog: 'fog-erase', 'fog-erase': 'fog' });

const BOX_EDGES = ((): number[] => {
  const c = [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1], [0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]];
  return [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7].flatMap((i) => c[i]!);
})();

export class VoxelBrushTool {
  private arming: VoxelBrushArm | null = null;
  private stroke: Stroke | null = null;
  private readonly cursor: BrushCursor;
  private readonly control: BrushControl;
  /**
   * The grid's frame: the cells' box and the trail are drawn in the grid's own metres; a fill's ring and its leak
   * marks too (in their own group, which stays while the pointer is the view's: the marks outlive a press).
   */
  private readonly frameGroup = new THREE.Group();
  private readonly fillFrame = new THREE.Group();
  private readonly box: THREE.LineSegments;
  private readonly trail: THREE.Line;
  private trailRoom = 0;
  /** The last voxel hit under the pointer, the pointer it was picked for, and whether a pick is in flight. */
  private hover: ScenePickHit | null = null;
  private hoverAtPx: [number, number] | null = null;
  private picking = false;
  private pendingPointer: { x: number; y: number } | null = null;
  private last: Record<string, unknown> | null = null;
  private stamp = '';
  private unstore: (() => void) | null = null;
  private readonly fill: VoxelFillGesture;
  private readonly probe: VoxelRulesProbe;
  private readonly plants: VoxelPlantsGesture;
  private readonly select: VoxelSelectGesture;

  constructor(private readonly host: VoxelBrushHost, private readonly cb: VoxelBrushCallbacks) {
    this.fillFrame.name = 'voxel-fill-frame';
    host.overlay.add(this.fillFrame);
    // A fill's lines and marks are in its lattice's metres (a flood's leaks come back so): drawn in the grid's frame.
    this.fill = new VoxelFillGesture({ overlay: this.fillFrame, camera: host.camera, canvas: () => host.canvas(), requestRender: () => host.requestRender(), ...(host.flowArrows !== undefined ? { flowArrows: host.flowArrows } : {}) }, () => ({
      send: (op, args) => cb.send?.(op, args) ?? Promise.resolve({ ok: false, code: 'no_sender', message: 'nothing takes the command here' }),
      refused: (m) => cb.refused(m),
      readout: (t) => cb.readout(t),
      depth: (m) => cb.depth?.(m),
      made: (what, id) => cb.made?.(what, id),
    }));
    this.probe = new VoxelRulesProbe(host, (read) => cb.probe?.(read));
    this.plants = new VoxelPlantsGesture(host, () => ({
      send: async (op, args) => {
        const r = await (cb.send?.(op, args) ?? Promise.resolve({ ok: false, code: 'no_sender', message: 'nothing takes the command here' }));
        return r.ok ? { ok: true } : { ok: false, message: r.message };
      },
      refused: (m) => cb.refused(m),
      say: (state) => cb.plants?.(state),
    }));
    this.select = new VoxelSelectGesture(host, () => ({
      send: (op, args) => cb.send?.(op, args) ?? Promise.resolve({ ok: false, code: 'no_sender', message: 'nothing takes the command here' }),
      refused: (m) => cb.refused(m),
      readout: (t) => cb.readout(t),
      say: (state) => cb.select?.(this.arming?.select !== undefined ? state : null),
    }));
    this.cursor = new BrushCursor(host.overlay, 'voxel-brush-cursor');
    this.control = new BrushControl({ canvas: host.canvas(), surfaceAt: () => this.hoverPoint(), ctrlChanged: () => this.redraw() });
    const line = (): THREE.LineBasicMaterial => new THREE.LineBasicMaterial({ color: tokenColour('--brush'), depthTest: false, depthWrite: false, transparent: true, opacity: 0.9 });
    const boxGeo = new THREE.BufferGeometry();
    boxGeo.setAttribute('position', new THREE.Float32BufferAttribute(BOX_EDGES, 3));
    this.box = new THREE.LineSegments(boxGeo, line());
    this.trail = new THREE.Line(new THREE.BufferGeometry(), line());
    for (const o of [this.box, this.trail]) {
      o.renderOrder = ORDER;
      o.frustumCulled = false;
      o.raycast = () => undefined;
      o.visible = false;
    }
    this.frameGroup.name = 'voxel-brush';
    this.frameGroup.add(this.box, this.trail);
    host.overlay.add(this.frameGroup);
  }

  armed(): boolean {
    return this.arming !== null && !this.arming.navigate;
  }

  /** Arm the brush (null: off; a stroke in flight is dropped). */
  arm(a: VoxelBrushArm | null): void {
    const was = this.arming;
    if (a?.kind !== was?.kind || a?.grid !== was?.grid || a?.world !== was?.world || a?.navigate !== was?.navigate || a?.fill?.kind !== was?.fill?.kind || a?.probe !== was?.probe || a?.plants?.tool !== was?.plants?.tool) this.cancel(true);
    // A read stays while the Rules rail is shown (pinned, the pointer may be on the column), and goes with it.
    if (a?.probe !== true || a.world !== was?.world) this.probe.reset();
    // A refused flood's marks stay while the fill tools are in hand, and go with them.
    if (a?.fill === undefined || a.navigate || a.world !== was?.world) this.fill.reset();
    // A pick stays while the Plants rail is shown, Navigate included (its buttons act on it).
    this.plants.arm(a?.plants !== undefined ? a.world : null);
    this.arming = a;
    // The boxes stay while the Select rail is shown, Navigate included (its buttons act on them); a drag goes with the tool.
    this.select.arm(a?.select ?? null, a?.world ?? null, a?.navigate ?? true);
    if (a?.select !== undefined) this.select.skipAir(a.select.skipAir);
    if (a?.store !== was?.store) {
      this.unstore?.();
      this.unstore = a?.store.subscribe(() => this.redraw()) ?? null;
    }
    this.arming = a;
    const on = a !== null && !a.navigate;
    // A fill, the rules probe and the plants gesture have no brush: its keys and in-view drags are off.
    const brush = on && a.fill === undefined && a.probe !== true && a.plants === undefined && a.select === undefined;
    this.control.setStore(brush ? a.store : null, brush ? this.controlUses(a) : []);
    this.control.arm(brush);
    if (!on) this.hover = null;
    this.redraw();
  }

  /** The keys the brush takes: its own uses; invert only where it means something (Add and Dig swap, fog paint and erase swap). */
  private controlUses(a: VoxelBrushArm): BrushUse[] {
    return a.uses.filter((u) => u !== 'invert' || SWAPS[a.kind] !== undefined);
  }

  /** What a stroke begun now does: Add and Dig, fog paint and erase, swap while the brush inverts (its setting, or Ctrl held). */
  private kindNow(a: VoxelBrushArm): VoxelBrushKind {
    return this.control.inverted() ? (SWAPS[a.kind] ?? a.kind) : a.kind;
  }

  // ---- input ---------------------------------------------------------------------------------

  key(e: KeyboardEvent): boolean {
    if (this.armed() && this.arming?.plants !== undefined) return this.plants.key(e);
    if (this.armed() && this.arming?.select !== undefined) return this.select.key(e);
    if (!this.armed() || this.stroke !== null || this.arming?.fill !== undefined || this.arming?.probe === true) return false;
    return this.control.key(e);
  }

  pointerDown(e: PointerEvent): ToolPress {
    const a = this.arming;
    if (a === null || a.navigate || e.button !== 0 || e.altKey) return null;
    if (this.control.press()) return 'consume';
    const h = this.hover;
    // A box is laid on the world or a structure's grid; a press elsewhere is the view's.
    if (a.select !== undefined) {
      if (h === null || !this.select.takes(h)) return null;
      const took = this.select.press(h);
      this.redraw();
      return took;
    }
    // A stroke starts on a cell of the armed grid under the pointer (a press elsewhere is the view's).
    if (h === null || !this.mine(a, h)) return null;
    if (a.probe === true) {
      this.probe.press(a.world, h);
      this.redraw();
      return 'consume';
    }
    if (a.plants !== undefined) {
      const took = this.plants.press(a.plants, h);
      this.redraw();
      return took;
    }
    if (a.fill !== undefined) {
      const took = this.fill.press(a.fill, h, e);
      this.redraw();
      return took;
    }
    const kind = this.kindNow(a);
    if ((kind === 'add' || kind === 'paint' || kind === 'fog' || kind === 'fog-smooth') && a.voxel === null) {
      this.cb.refused(kind === 'add' ? 'Add needs a material: pick one in the palette.' : kind === 'paint' ? 'Paint needs a material: pick one in the palette.' : 'Fog needs a gas material: pick one in the palette.');
      return 'consume';
    }
    const across = brushCells(a.store.get().size);
    const trail = new DabTrail(dabSpacingCells(across, a.store.get().spacing));
    trail.add(dabCell(kind, h.cell, h.normal));
    this.stroke = { kind, trail, height: surfaceHeightCells(h.cell, h.record), ended: false };
    this.say();
    this.redraw();
    return 'capture';
  }

  pointerMove(e: PointerEvent): boolean {
    const a = this.arming;
    if (a === null || a.navigate) return false;
    if (this.control.move(e, this.hoverPoint())) return true;
    this.hoverAt(e.clientX, e.clientY);
    if (this.fill.active()) {
      this.fill.move(e);
      this.redraw();
      return true;
    }
    if (this.plants.dragging() || this.select.dragging()) return true;
    if (this.stroke === null) return false;
    this.host.requestRender();
    return true;
  }

  pointerUp(_e: PointerEvent): boolean {
    if (this.select.dragging()) {
      this.select.release();
      this.redraw();
      return true;
    }
    if (this.plants.dragging()) {
      this.plants.release();
      this.redraw();
      return true;
    }
    if (this.fill.active()) {
      const a = this.arming;
      if (a?.fill === undefined) this.fill.cancel();
      else this.fill.release(a.fill, a.world, a.grid);
      this.redraw();
      return true;
    }
    const s = this.stroke;
    if (s === null || this.arming === null) return false;
    // The cell under the release is still being picked: the stroke ends with it.
    if (this.picking) s.ended = true;
    else this.finish(s);
    return true;
  }

  leave(): void {
    if (this.stroke === null && !this.fill.active() && !this.select.dragging()) {
      this.hover = null;
      this.redraw();
    }
    this.control.leave();
  }

  /**
   * Esc: an F drag's value put back, else the stroke in flight dropped (nothing is sent). `rearmed`: the tool was
   * armed again, which leaves the Select rail's boxes to its own arming.
   */
  cancel(rearmed = false): boolean {
    if (this.control.cancel()) return true;
    if (this.probe.cancel() || this.plants.cancel() || (!rearmed && this.select.cancel())) {
      this.redraw();
      return true;
    }
    if (this.fill.cancel()) {
      this.redraw();
      return true;
    }
    if (this.stroke === null) return false;
    this.stroke = null;
    this.last = { stroke: 'cancelled', ok: false };
    this.cb.readout(null);
    this.redraw();
    return true;
  }

  // ---- the stroke ----------------------------------------------------------------------------

  private mine(a: VoxelBrushArm, h: ScenePickHit): boolean {
    return h.world === a.world && h.grid === a.grid;
  }

  private say(): void {
    const n = this.stroke?.trail.cells.length ?? 0;
    this.cb.readout(this.stroke === null ? null : `${n} dab${n === 1 ? '' : 's'}: release to apply, Esc to drop`);
  }

  /** The stroke's one command, sent; the last stroke's answer and its time are kept for tests and measurements. */
  private finish(s: Stroke): void {
    const a = this.arming;
    this.stroke = null;
    this.cb.readout(null);
    this.redraw();
    if (a === null) return;
    const b = a.store.get();
    const command = voxelStrokeCommand({
      grid: a.grid,
      kind: s.kind,
      shape: a.shape,
      across: brushCells(b.size),
      soft: a.soft,
      cells: s.trail.cells,
      ...(a.voxel !== null ? { voxel: s.kind === 'paint' ? { material: a.voxel.material, wetness: a.voxel.wetness } : a.voxel } : {}),
      ...(s.kind === 'flatten' ? { height: s.height } : {}),
      ...(a.uses.includes('strength') ? { strength: b.strength } : {}),
      ...(a.density !== undefined ? { density: a.density } : {}),
      mask: s.kind === 'paint' || s.kind === 'fog' ? strokeMask(b, a.uses) : null,
      ...(a.waterTable === true ? { waterTable: true } : {}),
    });
    if (command === null) {
      this.cb.refused('The noise mask lets nothing through here: lower its threshold, or turn it off.');
      this.last = { stroke: s.kind, ok: false, refused: 'mask' };
      return;
    }
    // World fog does not draw in a structure's box: a world fog stroke that reaches one says so (it is sent all the same).
    const inStructures = a.grid === 0 && s.kind === 'fog' ? strokeStructures(s.trail.cells, brushCells(b.size), this.host.structureBoxes?.(a.world) ?? []) : [];
    this.cb.noted?.(fogInStructuresNote(inStructures));
    this.send(a.world, command, s.kind, s.trail.cells.length, { stroke: s.kind, dabs: s.trail.cells.length, ok: null, ...(inStructures.length > 0 ? { inStructures } : {}) });
  }

  /** A stroke's one command, sent; its answer and its time are kept for tests and measurements. */
  private send(world: string, command: Record<string, unknown>, kind: VoxelBrushKind, dabs: number, entry: Record<string, unknown> = { stroke: kind, dabs, ok: null }): void {
    const t0 = performance.now();
    entry['sentAt'] = Math.round(t0);
    this.last = entry;
    void this.cb.stroke(world, command).then(
      () => {
        entry['ok'] = true;
        entry['ms'] = Math.round(performance.now() - t0);
      },
      (err: unknown) => {
        entry['ok'] = false;
        entry['error'] = err instanceof Error ? err.message : String(err);
      },
    );
  }

  /** Picks the cell under the pointer (one pick in flight; the latest position is picked next); a stroke in flight takes its dab. */
  private hoverAt(x: number, y: number): void {
    if (this.picking) {
      this.pendingPointer = { x, y };
      return;
    }
    // The plants gesture picks a plant by its whole cells; a drag carries it over the ground under them.
    const p = this.host.pick(x, y, this.arming?.plants !== undefined && !this.plants.dragging());
    if (p === null) return;
    this.picking = true;
    void p.then((hit) => {
      this.picking = false;
      const a = this.arming;
      this.hover = hit;
      this.hoverAtPx = [Math.round(x), Math.round(y)];
      const s = this.stroke;
      if (a !== null) this.fill.hover(hit !== null && this.mine(a, hit) ? hit : null, a.fill?.kind === 'flow' && !a.navigate ? a.world : null);
      if (a?.probe === true && !a.navigate) this.probe.hover(a.world, hit !== null && this.mine(a, hit) ? hit : null);
      if (a?.plants !== undefined && !a.navigate) this.plants.hover(hit !== null && this.mine(a, hit) ? hit : null);
      if (a?.select !== undefined && !a.navigate) this.select.hover(hit !== null && this.select.takes(hit) ? hit : null);
      if (s !== null && a !== null && hit !== null && this.mine(a, hit) && s.trail.add(dabCell(s.kind, hit.cell, hit.normal)) > 0) this.say();
      const next = this.pendingPointer;
      this.pendingPointer = null;
      if (next !== null) this.hoverAt(next.x, next.y);
      else if (s !== null && s.ended && this.stroke === s) this.finish(s);
      this.redraw();
    });
  }

  // ---- drawing -------------------------------------------------------------------------------

  private placeOf(a: VoxelBrushArm): { place: LatticePlace; toWorld: ToWorld } | null {
    if (a.entityId === null) return { place: WORLD_PLACE, toWorld: (x, y, z) => [x, y, z] };
    const place = this.host.place(a.entityId);
    if (place === null) return null;
    const f = new GridFrame(place);
    return { place, toWorld: (x, y, z) => f.toWorld(x, y, z) };
  }

  /** The face under the pointer, in the world (F measures the brush's size from it). */
  private hoverPoint(): THREE.Vector3 | null {
    const a = this.arming;
    const h = this.hover;
    if (a === null || h === null || !this.mine(a, h)) return null;
    const at = this.placeOf(a);
    return at === null ? null : this.facePoint(at.toWorld, h);
  }

  /** The middle of the face a hit entered by, in the world: on ground met from above, at the height its fill gives. */
  private facePoint(toWorld: ToWorld, h: ScenePickHit): THREE.Vector3 {
    const c = h.cell;
    const n = h.normal;
    const y = n[1] > 0 ? surfaceHeightCells(c, h.record) : c[1] + 0.5 + n[1] * 0.5;
    const w = toWorld((c[0] + 0.5 + n[0] * 0.5) * VOXEL_SIZE_M, y * VOXEL_SIZE_M, (c[2] + 0.5 + n[2] * 0.5) * VOXEL_SIZE_M);
    return new THREE.Vector3(w[0], w[1], w[2]);
  }

  /** The cursor, the cells' box and the trail as they are now, and a frame asked for. */
  private redraw(): void {
    this.draw();
    this.host.requestRender();
  }

  private draw(): void {
    const a = this.arming;
    const h = this.hover;
    const at = a === null ? null : this.placeOf(a);
    const on = a !== null && !a.navigate && at !== null;
    this.frameGroup.visible = on;
    const lattice = at?.place ?? WORLD_PLACE;
    this.fillFrame.position.set(lattice.position[0], lattice.position[1], lattice.position[2]);
    this.fillFrame.rotation.set(0, lattice.yawRad, 0);
    this.select.draw();
    if (!on) {
      this.cursor.hide();
      this.fill.draw(null, null);
      return;
    }
    const { place, toWorld } = at;
    this.frameGroup.position.set(place.position[0], place.position[1], place.position[2]);
    this.frameGroup.rotation.set(0, place.yawRad, 0);
    this.drawTrail();
    const over = h !== null && this.mine(a, h);
    if (a.fill !== undefined) {
      this.box.visible = false;
      this.cursor.hide();
      this.fill.draw(a.fill, over ? h : null);
      return;
    }
    this.fill.draw(null, null);
    if (a.probe === true) {
      this.box.visible = false;
      this.drawProbe();
      return;
    }
    if (a.plants !== undefined) {
      this.box.visible = false;
      this.drawPlants(a.plants);
      return;
    }
    if (a.select !== undefined) {
      this.box.visible = false;
      this.cursor.hide();
      return;
    }
    this.box.visible = over && a.shape === 'box';
    if (!over) {
      this.cursor.hide();
      return;
    }
    const kind = this.stroke?.kind ?? this.kindNow(a);
    const b = a.store.get();
    const n = brushCells(b.size);
    const c = dabCell(kind, h.cell, h.normal);
    const r = (n - 1) / 2;
    this.box.position.set((c[0] - r) * VOXEL_SIZE_M, (c[1] - r) * VOXEL_SIZE_M, (c[2] - r) * VOXEL_SIZE_M);
    this.box.scale.setScalar(n * VOXEL_SIZE_M);
    const centre = this.facePoint(toWorld, h);
    const nw = toWorld(h.normal[0], h.normal[1], h.normal[2]);
    const normal = new THREE.Vector3(nw[0] - place.position[0], nw[1] - place.position[1], nw[2] - place.position[2]);
    const mask = kind === 'paint' || kind === 'fog' ? strokeMask(b, a.uses) : null;
    this.cursor.setLook({ falloff: a.soft && kind !== 'paint' ? 'smooth' : 'constant', hardness: 1, strength: 1, mask, state: kind === 'dig' || kind === 'fog-erase' ? 'erase' : (kind === 'add' || kind === 'paint' || kind === 'fog' || kind === 'fog-smooth') && a.voxel === null ? 'off' : 'paint' });
    const radius = (n * VOXEL_SIZE_M) / 2;
    const fill = this.stroke === null;
    // On the world's lattice the ring is the brush's footprint from above, level, round the dab's own cell (the mask
    // reads as the stroke's columns do): on a slope it does not turn with each cell face the pointer crosses. On a
    // structure it lies on the face under the pointer, where a wall is as likely as a floor.
    if (a.entityId === null) {
      const mid = toWorld((c[0] + 0.5) * VOXEL_SIZE_M, (c[1] + 0.5) * VOXEL_SIZE_M, (c[2] + 0.5) * VOXEL_SIZE_M);
      this.cursor.place({ centre: new THREE.Vector3(mid[0], h.normal[1] > 0 ? centre.y : mid[1], mid[2]), rx: radius, rz: radius, maskOrigin: [place.position[0], place.position[2]], fill });
    } else if (normal.lengthSq() > 0.5) this.cursor.place({ centre, rx: radius, rz: radius, normal: normal.normalize(), fill });
    else this.cursor.hide();
  }

  /** The rules probe's mark: a small ring on the ground where the read stands (filled while it follows the pointer, a plain ring once pinned). */
  private drawProbe(): void {
    const r = this.probe.current();
    if (r === null) return this.cursor.hide();
    this.cursor.setLook({ falloff: 'constant', hardness: 1, strength: 1, mask: null, state: 'paint' });
    this.cursor.place({ centre: new THREE.Vector3(r.at[0], r.at[1], r.at[2]), rx: PROBE_RING_M, rz: PROBE_RING_M, fill: !r.pinned });
  }

  /** The plants gesture's mark: a ring at the picked plant's foot (filled while dragged), or under the pointer for Add. */
  private drawPlants(a: PlantsArm): void {
    const m = this.plants.marks();
    const pointer = plantsAtPointer(a.tool);
    const at = pointer ? m.cursor : m.foot;
    if (at === null) return this.cursor.hide();
    const off = (a.tool === 'add' || a.tool === 'grow') && a.species === null;
    this.cursor.setLook({ falloff: 'constant', hardness: 1, strength: 1, mask: null, state: off ? 'off' : a.tool === 'clear' ? 'erase' : 'paint' });
    // The brushes show their reach; Add a plant's foot, Pick the picked one's.
    const r = a.tool === 'grow' || a.tool === 'clear' ? a.radius : a.tool === 'add' ? 1 : 0.75;
    this.cursor.place({ centre: new THREE.Vector3(at[0], at[1], at[2]), rx: r, rz: r, fill: a.tool === 'add' || this.plants.dragging() });
  }

  /**
   * The Plants rail's buttons and fields on the picked plant: erase it, restore it, or turn or size it where it
   * stands; each one command (false: nothing picked to do it to).
   */
  plantAction(act: 'erase' | 'restore' | { readonly yaw?: number; readonly scale?: number }): boolean {
    const ok = act === 'erase' ? this.plants.erase() : act === 'restore' ? this.plants.restore() : this.plants.pose(act);
    this.redraw();
    return ok;
  }

  /** The Select rail's buttons: the same as its keys (false: nothing to do it to). */
  selectAction(act: SelectAction): boolean {
    const ok = this.select.act(act);
    this.redraw();
    return ok;
  }

  /** The stroke's dabs as a line through their cells' middles (grid metres). */
  private drawTrail(): void {
    const cells = this.stroke?.trail.cells ?? [];
    this.trail.visible = cells.length > 1;
    if (!this.trail.visible) return;
    if (cells.length > this.trailRoom) {
      this.trailRoom = grownCapacity(this.trailRoom, cells.length);
      this.trail.geometry.dispose();
      this.trail.geometry = new THREE.BufferGeometry();
      this.trail.geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(this.trailRoom * 3), 3));
    }
    const pos = this.trail.geometry.getAttribute('position') as THREE.BufferAttribute;
    cells.forEach((c, i) => pos.setXYZ(i, (c[0] + 0.5) * VOXEL_SIZE_M, (c[1] + 0.5) * VOXEL_SIZE_M + TRAIL_LIFT_M, (c[2] + 0.5) * VOXEL_SIZE_M));
    pos.needsUpdate = true;
    this.trail.geometry.setDrawRange(0, cells.length);
  }

  /** Before a frame: the drawings follow the grid where it stands now, and the tool's state is published. */
  frame(): void {
    const a = this.arming;
    const root = this.host.canvas();
    if (a === null) {
      if (this.stamp !== '') {
        this.stamp = '';
        root.removeAttribute('data-voxel-brush');
      }
      return;
    }
    this.draw();
    const h = this.hover;
    const mark = JSON.stringify({ kind: a.kind, navigate: a.navigate, world: a.world, grid: a.grid, shape: a.shape, across: brushCells(a.store.get().size), stroke: this.stroke === null ? null : { kind: this.stroke.kind, dabs: this.stroke.trail.cells.length }, hover: h === null ? null : { grid: h.grid, cell: h.cell, normal: h.normal, at: this.hoverAtPx, mine: this.mine(a, h) }, cursor: this.cursor.visible(), last: this.last, ...(a.fill !== undefined ? { fill: this.fill.mark(a.fill) } : {}), ...(a.probe === true ? { probe: this.probe.current() } : {}), ...(a.plants !== undefined ? { plants: this.plants.state() } : {}), ...(a.select !== undefined ? { select: this.select.mark() } : {}) });
    if (mark !== this.stamp) {
      this.stamp = mark;
      root.setAttribute('data-voxel-brush', mark);
    }
  }

  dispose(): void {
    this.unstore?.();
    this.fill.dispose();
    this.fillFrame.removeFromParent();
    this.select.dispose();
    this.control.dispose();
    this.cursor.dispose();
    this.frameGroup.removeFromParent();
    for (const o of [this.box, this.trail]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  }
}
