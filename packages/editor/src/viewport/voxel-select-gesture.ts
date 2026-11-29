/**
 * The voxel brush tool's select gesture: what a press, a drag, a release
 * and the keys do while the world edit mode's Select rail has the tool. The
 * brush tool owns the pointer and the pick; this part holds the boxes and
 * draws them, each in its own lattice's frame (the world's, or the
 * structure grid the box was laid on).
 *
 * - A drag on the world or on a structure's grid lays a box of its cells
 *   (`session/voxel-select.ts`: the dragged columns, from the panel's depth
 *   under them to its height over them).
 * - Copy (Ctrl+C) holds the box; Cut (Ctrl+X) holds it to move. The editor
 *   holds the box alone, never its cells, and stores nothing.
 * - Paste (Ctrl+V) shows the held box as a ghost under the cursor, on the
 *   same lattice only (a copy is in one grid); R turns it a quarter, M
 *   mirrors it; a click sends **one** `copy` edit command (with `move` for
 *   a cut). After a move the held box is let go (its cells are gone); after
 *   a copy the paste stays for another click.
 * - Esc drops a drag, then a paste, then the box.
 *
 * Browser-only (three.js).
 */
import * as THREE from 'three';
import type { CopyTurn, GridPlacement } from '@thirdlight/voxel';

import { boxSize, cellBoxLines, copyCommand, nextMirror, nextTurn, PASTE_START, pasteBox, pasteTo, selectBox, type Cell, type HeldBox, type PastePose, type SelectBox, type SelectReach } from '../session/voxel-select';
import type { ScenePickHit } from '../voxel-world/scene-voxels-wire';
import { tokenColour } from './brush-cursor';
import type { FillAnswer } from './voxel-fill-gesture';

/** What the Select rail arms the tool with. */
export interface SelectArm {
  /** How far a laid box reaches under and over the cells dragged. */
  readonly reach: SelectReach;
  /** Whether a paste skips the source's air (the panel's switch). */
  readonly skipAir: boolean;
  /** The structure objects of the world, by their grid id: a box laid on a grid is drawn where its object stands. */
  readonly grids: Readonly<Record<number, string>>;
}

/** What the column shows: the box laid, the box held, the paste in hand. */
export interface SelectState {
  readonly box: { readonly grid: number; readonly size: string } | null;
  readonly held: { readonly grid: number; readonly size: string; readonly move: boolean } | null;
  readonly paste: { readonly turn: CopyTurn; readonly mirror: 'x' | 'z' | null; readonly to: Cell | null } | null;
}

export interface SelectCallbacks {
  /** One command of the project (`editVoxels`), sent as any of the editor's. */
  send(op: string, args: Record<string, unknown>): Promise<FillAnswer>;
  refused(message: string): void;
  readout(text: string | null): void;
  /** The state changed (the column's buttons and lines). */
  say(state: SelectState): void;
}

export interface SelectHost {
  readonly overlay: THREE.Object3D;
  /** Where a structure object's grid is drawn now (null: not drawn yet). */
  place(entityId: string): GridPlacement | null;
}

/** An action of the column's buttons (the same as the keys). */
export type SelectAction = 'copy' | 'cut' | 'paste' | 'turn' | 'mirror' | 'clear';

/** Drawn after the scene, with the brush cursor. */
const ORDER = 22;

export class VoxelSelectGesture {
  private drag: { grid: number; from: Cell; to: Cell } | null = null;
  private box: SelectBox | null = null;
  private held: HeldBox | null = null;
  private paste: PastePose | null = null;
  /** The cell under the pointer on the held box's lattice (null: none): where a paste lands. */
  private cursor: Cell | null = null;
  private world: string | null = null;
  private arming: SelectArm | null = null;
  private last: Record<string, unknown> | null = null;
  private readonly group = new THREE.Group();
  private readonly lines: THREE.LineSegments;
  private readonly ghost: THREE.LineSegments;
  private drawn = '';

  constructor(private readonly host: SelectHost, private readonly cb: () => SelectCallbacks) {
    const line = (opacity: number): THREE.LineBasicMaterial => new THREE.LineBasicMaterial({ color: tokenColour('--brush'), depthTest: false, depthWrite: false, transparent: true, opacity });
    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), line(0.95));
    this.ghost = new THREE.LineSegments(new THREE.BufferGeometry(), line(0.6));
    for (const o of [this.lines, this.ghost]) {
      o.renderOrder = ORDER;
      o.frustumCulled = false;
      o.raycast = () => undefined;
    }
    this.group.name = 'voxel-select';
    this.group.add(this.lines, this.ghost);
    this.group.visible = false;
    host.overlay.add(this.group);
  }

  /** Armed for a world (null: the Select rail is not shown; the boxes go); `navigate`: no tool in hand, a drag goes. */
  arm(a: SelectArm | null, world: string | null, navigate: boolean): void {
    if (navigate) this.drag = null;
    if (a === null || world !== this.world) {
      this.drag = null;
      this.box = null;
      this.held = null;
      this.paste = null;
      this.cursor = null;
    }
    this.arming = a;
    this.world = a === null ? null : world;
    this.tell();
  }

  /** Whether a hit is on a lattice a box may be laid on: the world's, or a grid of a structure in the scene. */
  takes(h: ScenePickHit): boolean {
    return h.world === this.world && (h.grid === 0 || this.arming?.grids[h.grid] !== undefined);
  }

  dragging(): boolean {
    return this.drag !== null;
  }

  /** A press on a cell: a paste's click sends its command, else a box is begun there. */
  press(h: ScenePickHit): 'capture' | 'consume' {
    if (this.paste !== null) {
      this.place(h);
      return 'consume';
    }
    this.drag = { grid: h.grid, from: h.cell, to: h.cell };
    this.box = null;
    this.cb().readout('Drag over the cells to box; release to keep the box, Esc to drop');
    this.tell();
    return 'capture';
  }

  /** The cell under the pointer (null: none the gesture takes). */
  hover(h: ScenePickHit | null): void {
    if (this.drag !== null) {
      if (h !== null && h.grid === this.drag.grid) this.drag.to = h.cell;
      this.tell();
      return;
    }
    const was = this.cursor;
    this.cursor = this.paste !== null && h !== null && h.grid === this.held?.grid ? h.cell : null;
    if (this.cursor?.join() !== was?.join()) this.tell();
  }

  release(): void {
    const d = this.drag;
    this.drag = null;
    this.cb().readout(null);
    if (d === null || this.arming === null) return;
    this.box = selectBox(d.grid, d.from, d.to, this.arming.reach);
    this.tell();
  }

  /** Ctrl+C, Ctrl+X, Ctrl+V, and R and M while a paste is in hand. */
  key(e: KeyboardEvent): boolean {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && !e.shiftKey && !e.altKey) {
      if (k === 'c') return this.act('copy');
      if (k === 'x') return this.act('cut');
      if (k === 'v') return this.act('paste');
      return false;
    }
    if (mod || e.altKey || this.paste === null) return false;
    if (k === 'r') return this.act('turn');
    if (k === 'm') return this.act('mirror');
    return false;
  }

  /** A key's or a button's action (false: nothing to do it to, said on the status line). */
  act(a: SelectAction): boolean {
    const cb = this.cb();
    switch (a) {
      case 'copy':
      case 'cut':
        if (this.box === null) {
          cb.refused(`${a === 'copy' ? 'Copy' : 'Cut'} needs a box: drag over the cells first.`);
          return false;
        }
        this.held = { ...this.box, move: a === 'cut' };
        this.paste = null;
        break;
      case 'paste':
        if (this.held === null) {
          cb.refused('Nothing to paste: box some cells and copy them (Ctrl+C) or cut them (Ctrl+X) first.');
          return false;
        }
        this.paste = { ...PASTE_START, skipAir: this.arming?.skipAir ?? false };
        break;
      case 'turn':
      case 'mirror':
        if (this.paste === null) return false;
        this.paste = a === 'turn' ? { ...this.paste, turn: nextTurn(this.paste.turn) } : { ...this.paste, mirror: nextMirror(this.paste.mirror) };
        break;
      case 'clear':
        if (this.box === null && this.held === null) return false;
        this.box = null;
        this.held = null;
        this.paste = null;
        break;
    }
    this.tell();
    return true;
  }

  /** The skip-air switch changed on the panel: a paste in hand takes it. */
  skipAir(on: boolean): void {
    if (this.paste !== null && this.paste.skipAir !== on) {
      this.paste = { ...this.paste, skipAir: on };
      this.tell();
    }
  }

  /** The paste's click: one `copy` command where the ghost stands. */
  private place(h: ScenePickHit): void {
    const held = this.held;
    const pose = this.paste;
    const cb = this.cb();
    if (held === null || pose === null || this.world === null) return;
    if (h.grid !== held.grid) {
      cb.refused(held.grid === 0 ? 'Paste on the world\'s cells: the box was copied from the world, and a copy stays in one grid.' : 'Paste on the same structure: the box was copied from its grid, and a copy stays in one grid.');
      return;
    }
    const to = pasteTo(held, h.cell, pose);
    const command = copyCommand(held, to, pose);
    const entry: Record<string, unknown> = { copy: held.move ? 'move' : 'copy', to, turn: pose.turn, mirror: pose.mirror, ok: null };
    this.last = entry;
    const world = this.world;
    // The pasted box is the box now; a move lets the held one go (its cells are left air).
    this.box = { grid: held.grid, ...pasteBox(held, to, pose), anchorY: h.cell[1] };
    if (held.move) {
      this.held = null;
      this.paste = null;
      this.cursor = null;
    }
    this.tell();
    void cb.send('editVoxels', { world, command }).then(
      (r) => {
        entry['ok'] = r.ok;
        if (!r.ok) {
          entry['error'] = r.code;
          cb.refused(r.code === 'no_change' ? 'The paste changed nothing: the cells there already are the copy.' : `Paste: ${r.message}`);
        }
        this.tell();
      },
      (err: unknown) => {
        entry['ok'] = false;
        entry['error'] = err instanceof Error ? err.message : String(err);
        cb.refused(`Paste: ${String(entry['error'])}`);
      },
    );
  }

  cancel(): boolean {
    if (this.drag !== null) {
      this.drag = null;
      this.cb().readout(null);
    } else if (this.paste !== null) {
      this.paste = null;
      this.cursor = null;
    } else if (this.box !== null) this.box = null;
    else return false;
    this.tell();
    return true;
  }

  state(): SelectState {
    const b = this.drag !== null && this.arming !== null ? selectBox(this.drag.grid, this.drag.from, this.drag.to, this.arming.reach) : this.box;
    const p = this.paste;
    return {
      box: b === null ? null : { grid: b.grid, size: boxSize(b) },
      held: this.held === null ? null : { grid: this.held.grid, size: boxSize(this.held), move: this.held.move },
      paste: p === null ? null : { turn: p.turn, mirror: p.mirror, to: this.cursor === null || this.held === null ? null : pasteTo(this.held, this.cursor, p) },
    };
  }

  private tell(): void {
    this.cb().say(this.state());
  }

  /** The box (or the drag's) and the ghost, each in its lattice's frame. */
  draw(): void {
    const on = this.arming !== null;
    const b = this.drag !== null && this.arming !== null ? selectBox(this.drag.grid, this.drag.from, this.drag.to, this.arming.reach) : this.box;
    const held = this.held;
    const ghost = held !== null && this.paste !== null && this.cursor !== null ? pasteBox(held, pasteTo(held, this.cursor, this.paste), this.paste) : null;
    // The ghost's lattice wins the frame while a paste is in hand (a box on another lattice is then not drawn).
    const grid = ghost !== null ? held!.grid : (b?.grid ?? null);
    const place = grid === null ? null : this.placeOf(grid);
    this.group.visible = on && place !== null;
    if (!this.group.visible || place === null) return;
    this.group.position.set(place.position[0], place.position[1], place.position[2]);
    this.group.rotation.set(0, place.yawRad, 0);
    const boxPts = b !== null && b.grid === grid ? cellBoxLines(b.min, b.max) : [];
    const ghostPts = ghost === null ? [] : cellBoxLines(ghost.min, ghost.max);
    const key = `${boxPts.join(',')}|${ghostPts.join(',')}`;
    this.lines.visible = boxPts.length > 0;
    this.ghost.visible = ghostPts.length > 0;
    if (key === this.drawn) return;
    this.drawn = key;
    for (const [o, pts] of [[this.lines, boxPts], [this.ghost, ghostPts]] as const) {
      o.geometry.dispose();
      o.geometry = new THREE.BufferGeometry();
      o.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    }
  }

  private placeOf(grid: number): Pick<GridPlacement, 'position' | 'yawRad'> | null {
    if (grid === 0) return { position: [0, 0, 0], yawRad: 0 };
    const id = this.arming?.grids[grid];
    if (id === undefined) return null;
    return this.host.place(id);
  }

  /** The gesture's state for the tool's published mark (tests read it). */
  mark(): Record<string, unknown> {
    return { ...this.state(), drawn: this.group.visible, ghost: this.ghost.visible, last: this.last };
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const o of [this.lines, this.ghost]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  }
}
