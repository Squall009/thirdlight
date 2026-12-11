/**
 * The voxel brush tool's plants gesture: while the world edit mode's Plants
 * rail has the tool, the pointer picks the large plants of the world, which
 * are a generated set with overrides and never scene objects. The brush
 * tool owns the pointer, the pick and the grid; this part turns a pick into
 * the plant overrides' commands, one command a gesture:
 *
 * - **Pick**: the view's pick meets a plant's whole cells (its trunk, a
 *   rock: the walk's light stop, which the solid pick passes), or the ground
 *   under its crown; the plant standing nearest that point across the ground
 *   is the one picked. An erased plant draws nothing: a click where it stood
 *   picks it, so it can be restored.
 * - **Move**: a press on the picked plant and a drag carry its foot over the
 *   ground (its handle: a ring at the foot), the release one `plantsMove`. A
 *   plant stands upright on its surface, so the handle moves it across the
 *   ground and never lifts it; its turn and size are typed on the rail.
 * - **Delete** (the rail's button or the Delete key): one `plantsErase`.
 *   **Restore**: one `plantsRestore`, the plant back where its rules put it.
 * - **Add**: a click on the ground, one `plantsAdd` of the species picked on
 *   the rail, at the size and turn given there.
 * - **Grow** and **Clear**: brushes. A click on the ground is one `plantsAdd`
 *   or one `plantsErase` with the rail's radius: the picked species grown in
 *   the brush by its own rules, or every plant standing in it erased.
 *
 * Nothing is written while dragging; the view draws a plant where it now
 * stands when the change feed names its tile.
 *
 * Browser-only (three.js: the brush tool draws the marks).
 */
import { VOXEL_SIZE_M } from '@thirdlight/voxel';

import type { ScenePickHit } from '../voxel-world/scene-voxels-wire';
import type { PickedPlant } from './scene-plants';
import type { ToolPress } from './tool-input';
import { probePointM } from './voxel-rules-probe';

/** What the Plants rail arms the tool with. */
export interface PlantsArm {
  /** Pick (select, move, delete, restore), Add one plant, or the Grow and Clear brushes. */
  readonly tool: 'pick' | 'add' | 'grow' | 'clear';
  /** The species Add and Grow place: its dressing and its place in the dressing's list (null: none picked). */
  readonly species: { readonly dressing: string; readonly species: number } | null;
  /** Add's turn about up, degrees, and its size. */
  readonly yaw: number;
  readonly scale: number;
  /** The Grow and Clear brushes' radius, metres. */
  readonly radius: number;
}

/** Whether a tool places at the pointer (its mark follows the pointer, not a picked plant). */
export const plantsAtPointer = (tool: PlantsArm['tool']): boolean => tool !== 'pick';

/** What the rail shows of the gesture. */
export interface PlantsState {
  readonly world: string;
  /** The plant picked (null: none). */
  readonly picked: PickedPlant | null;
  /** Where a drag in flight has the picked plant's foot (null: no drag). */
  readonly dragging: readonly [number, number, number] | null;
  /** The ground point under the pointer (null: off the world). */
  readonly hover: readonly [number, number, number] | null;
}

export interface PlantsHost {
  /** A world's plant nearest (x, z) within `radiusM`, as the view holds them (erased ones only when asked); absent: the view reads none. */
  plantNear?(world: string, x: number, z: number, radiusM: number, erased: boolean): PickedPlant | null;
  requestRender(): void;
}

export interface PlantsCallbacks {
  /** One plant command (`plantsErase`, `plantsMove`, `plantsAdd`, `plantsRestore`); `ok` false with the reason when refused. */
  send(op: string, args: Record<string, unknown>): Promise<{ ok: boolean; message?: string }>;
  refused(message: string): void;
  /** The gesture's state for the rail. */
  say(state: PlantsState | null): void;
}

/** How far across the ground from the point picked a plant's foot may stand and still be the one picked (a crown's reach). */
export const PLANT_PICK_RADIUS_M = 2.5;

/** A drag shorter than this is a click: the plant stays where it is. */
const DRAG_MIN_M = VOXEL_SIZE_M;

const round = (v: number): number => Math.round(v * 1000) / 1000;
const point = (p: readonly number[]): [number, number, number] => [round(p[0]!), round(p[1]!), round(p[2]!)];

export class VoxelPlantsGesture {
  private world = '';
  private picked: PickedPlant | null = null;
  private drag: { from: readonly [number, number, number]; at: [number, number, number] } | null = null;
  private hovered: [number, number, number] | null = null;

  constructor(private readonly host: PlantsHost, private readonly cb: () => PlantsCallbacks | null) {}

  /** A drag is in flight (the pick meets the ground under it, not the plant's own cells). */
  dragging(): boolean {
    return this.drag !== null;
  }

  /** The state the rail shows (null: not armed). */
  state(): PlantsState | null {
    return this.world === '' ? null : { world: this.world, picked: this.picked, dragging: this.drag?.at ?? null, hover: this.hovered };
  }

  /** Where the marks stand: the picked plant's foot (or where a drag has it), and the pointer's ground point for Add. */
  marks(): { foot: readonly [number, number, number] | null; cursor: readonly [number, number, number] | null } {
    return { foot: this.drag?.at ?? this.picked?.at ?? null, cursor: this.hovered };
  }

  /** Armed on a world (null: off): a pick of another world, a drag in flight, go. */
  arm(world: string | null): void {
    if (world === this.world) return;
    this.world = world ?? '';
    this.picked = null;
    this.drag = null;
    this.hovered = null;
    this.tell();
  }

  /** The pointer is over this hit of the armed world (null: over nothing of it). */
  hover(hit: ScenePickHit | null): void {
    this.hovered = hit === null ? null : point(probePointM(hit));
    if (this.drag !== null && this.hovered !== null) this.drag.at = this.hovered;
    this.tell();
  }

  /** A press on a hit of the armed world. */
  press(a: PlantsArm, hit: ScenePickHit): ToolPress {
    const at = point(probePointM(hit));
    const cb = this.cb();
    if (cb === null) return null;
    if (a.tool === 'clear') {
      this.run('plantsErase', { world: this.world, at, radius: a.radius });
      return 'consume';
    }
    if (a.tool === 'add' || a.tool === 'grow') {
      if (a.species === null) {
        cb.refused(`${a.tool === 'add' ? 'Add' : 'Grow'} needs a species: pick one of a dressing's large species on the rail.`);
        return 'consume';
      }
      const pose = a.tool === 'add' ? { yaw: a.yaw, scale: a.scale } : { radius: a.radius };
      this.run('plantsAdd', { world: this.world, dressing: a.species.dressing, species: a.species.species, at, ...pose });
      return 'consume';
    }
    const near = (erased: boolean): PickedPlant | null => this.host.plantNear?.(this.world, at[0], at[2], PLANT_PICK_RADIUS_M, erased) ?? null;
    const p = near(false) ?? near(true);
    this.picked = p;
    // A press on a standing plant may drag it; an erased one is only picked (to be restored).
    if (p !== null && !p.erased) this.drag = { from: p.at, at: [p.at[0], p.at[1], p.at[2]] };
    this.tell();
    return this.drag !== null ? 'capture' : 'consume';
  }

  /** The release: a drag that went somewhere is one `plantsMove`. */
  release(): void {
    const d = this.drag;
    const p = this.picked;
    this.drag = null;
    if (d === null || p === null) return this.tell();
    if (Math.hypot(d.at[0] - d.from[0], d.at[2] - d.from[2]) < DRAG_MIN_M) return this.tell();
    this.move(p, { at: d.at });
  }

  /** The picked plant erased (false: none picked, or it is erased already). */
  erase(): boolean {
    const p = this.picked;
    if (p === null || p.erased) return false;
    this.run('plantsErase', { world: this.world, plant: p.id }, () => {
      // An added plant is gone for good; a generated one stays picked where its rules put it, to be restored.
      this.picked = p.id.startsWith('+') ? null : { ...p, erased: true, moved: false };
    });
    return true;
  }

  /** The picked plant back as its rules make it (false: nothing to restore). */
  restore(): boolean {
    const p = this.picked;
    if (p === null || p.id.startsWith('+') || (!p.erased && !p.moved)) return false;
    this.run('plantsRestore', { world: this.world, plant: p.id }, () => {
      this.picked = null;
    });
    return true;
  }

  /** The picked plant turned or sized (the rail's fields): one `plantsMove` where it stands. */
  pose(change: { yaw?: number; scale?: number }): boolean {
    const p = this.picked;
    if (p === null || p.erased) return false;
    this.move(p, change);
    return true;
  }

  /** The Delete key erases the picked plant; Esc drops a drag in flight, else lets the pick go. */
  key(e: KeyboardEvent): boolean {
    if (e.key === 'Delete' || e.key === 'Backspace') return this.erase();
    return false;
  }

  cancel(): boolean {
    if (this.drag !== null) {
      this.drag = null;
      this.tell();
      return true;
    }
    if (this.picked === null) return false;
    this.picked = null;
    this.tell();
    return true;
  }

  private move(p: PickedPlant, change: { at?: readonly [number, number, number]; yaw?: number; scale?: number }): void {
    const pose = { at: point(change.at ?? p.at), yaw: change.yaw ?? p.yaw, scale: change.scale ?? p.scale };
    this.run('plantsMove', { world: this.world, plant: p.id, ...pose }, () => {
      this.picked = { ...p, ...pose, moved: !p.id.startsWith('+') };
    });
  }

  private run(op: string, args: Record<string, unknown>, done?: () => void): void {
    const cb = this.cb();
    if (cb === null) return;
    this.tell();
    void cb.send(op, args).then((r) => {
      if (r.ok) done?.();
      else cb.refused(`${op}: ${r.message ?? 'refused'}`);
      this.tell();
    });
  }

  private tell(): void {
    this.cb()?.say(this.state());
    this.host.requestRender();
  }
}
