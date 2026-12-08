/**
 * Fog on a structure's own grid, as the structure mode's Hand edits arm the one voxel brush tool
 * (`structureHandArming`), driven by pointer events in Node over a house's grid turned 30° (its floor's top at the
 * grid's row 0): the fog brush's Fog, Erase and Smooth are each one brush command naming the armed grid, the dabs in
 * the grid's own cells; Fill is one `flood` naming it, its ring drawn in the grid's frame. A world fog stroke whose
 * dabs reach a structure's box (the boxes the page knows) is sent as ever and says so; one that does not says
 * nothing.
 */
import * as THREE from 'three';
import { canonicalEditCommand, GridFrame, recordValue, SHAPE_FULL, VOXEL_ROLE, VOXEL_SIZE_M, type BrushEdit, type FloodEdit, type GridPlacement } from '@thirdlight/voxel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { brushStore, resetBrushStores, type BrushStore } from '../session/brush';
import { structureHandArming, type StructureHandKind, type StructureHandState } from '../session/structure-hand';
import { VOXEL_BRUSH, VOXEL_BRUSH_BOUNDS, type StructureBoxPlace, type VoxelPaletteEntry } from '../session/voxel-brush';
import type { ScenePickHit } from '../voxel-world/scene-voxels-wire';
import { VoxelBrushTool, type VoxelBrushArm } from './voxel-brush-tool';

const RECT = { left: 0, top: 0, width: 800, height: 600, x: 0, y: 0, right: 800, bottom: 600 };
const FLOOR = recordValue(14, VOXEL_ROLE.floor, SHAPE_FULL, 0);
const GRID = 4;
const PLACE: GridPlacement = { gridId: GRID, position: [2, 0, 3], yawRad: Math.PI / 6 };
const MIST: VoxelPaletteEntry = { id: 40, materialId: 'mat-mist', name: 'Mist', use: 'gas', base: 'Mist', variant: false, family: false };
const STATE: StructureHandState = { role: VOXEL_ROLE.wall, material: 10, gas: null, density: 6, depth: 1, reach: 12, fade: 0.5 };
/** The house's box in its grid's cells, and as the page knows it. */
const HOUSE_BOX: StructureBoxPlace = { entityId: 'house', name: 'House', place: PLACE, box: { min: [0, -4, 0], max: [15, 12, 11] } };

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function rig(lattice: 'grid' | 'world') {
  const attrs = new Map<string, string>();
  const canvas = { getBoundingClientRect: () => RECT, setAttribute: (k: string, v: string) => void attrs.set(k, v), removeAttribute: (k: string) => void attrs.delete(k), getAttribute: (k: string) => attrs.get(k) ?? null, parentElement: null } as unknown as HTMLCanvasElement;
  const camera = new THREE.PerspectiveCamera(50, RECT.width / RECT.height, 0.1, 500);
  camera.position.set(6, 24, 26);
  camera.lookAt(6, 0, 6);
  camera.updateMatrixWorld();
  const overlay = new THREE.Group();
  const frame = new GridFrame(PLACE);
  const strokes: [string, Record<string, unknown>][] = [];
  const sent: [string, Record<string, unknown>][] = [];
  const notes: (string | null)[] = [];
  const tool = new VoxelBrushTool(
    {
      overlay,
      camera,
      canvas: () => canvas,
      requestRender: () => undefined,
      // The floor under the pointer: in the house's grid (its own cells, through its frame) or the world's.
      pick: (x, y) => {
        const r = new THREE.Raycaster();
        r.setFromCamera(new THREE.Vector2((x / RECT.width) * 2 - 1, -(y / RECT.height) * 2 + 1), camera);
        const at = r.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
        if (at === null) return Promise.resolve(null);
        const g = lattice === 'grid' ? frame.toGrid(at.x, at.y, at.z) : [at.x, at.y, at.z];
        const hit: ScenePickHit = { world: 'yard', grid: lattice === 'grid' ? GRID : 0, t: 1, cell: [Math.floor(g[0]! / VOXEL_SIZE_M), -1, Math.floor(g[2]! / VOXEL_SIZE_M)], normal: [0, 1, 0], record: FLOOR };
        return Promise.resolve(hit);
      },
      place: (id) => (id === 'house' ? PLACE : null),
      structureBoxes: (world) => (world === 'yard' ? [HOUSE_BOX] : []),
    },
    {
      stroke: async (world, c) => void strokes.push([world, c]),
      refused: () => undefined,
      readout: () => undefined,
      noted: (t) => void notes.push(t),
      send: async (op, args) => {
        sent.push([op, args]);
        return { ok: true };
      },
    },
  );
  const screen = (x: number, y: number, z: number): { x: number; y: number } => {
    const p = new THREE.Vector3(x, y, z).project(camera);
    return { x: ((p.x + 1) / 2) * RECT.width, y: ((1 - p.y) / 2) * RECT.height };
  };
  const ev = (p: { x: number; y: number }): PointerEvent => ({ clientX: p.x, clientY: p.y, button: 0, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, pointerId: 1 }) as unknown as PointerEvent;
  /** A drag over the floor from a to b (world metres, at y 0) in half-metre steps. */
  const drag = async (a: readonly [number, number], b: readonly [number, number]): Promise<void> => {
    tool.pointerMove(ev(screen(a[0], 0, a[1])));
    await flush();
    expect(tool.pointerDown(ev(screen(a[0], 0, a[1])))).toBe('capture');
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5);
    for (let i = 1; i <= n; i++) {
      tool.pointerMove(ev(screen(a[0] + ((b[0] - a[0]) * i) / n, 0, a[1] + ((b[1] - a[1]) * i) / n)));
      await flush();
    }
    tool.pointerUp(ev(screen(b[0], 0, b[1])));
    await flush();
    await flush();
  };
  return { tool, overlay, canvas, frame, strokes, sent, notes, screen, ev, drag };
}

let store: BrushStore;
const armHand = (kind: StructureHandKind, gases: readonly VoxelPaletteEntry[] = [MIST]): VoxelBrushArm => ({ ...structureHandArming(kind, STATE, gases), navigate: false, world: 'yard', grid: GRID, entityId: 'house', store, uses: kind === 'fill' ? [] : ['size'], shape: 'box' });

beforeEach(() => {
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
  resetBrushStores();
  store = brushStore('test', 'hand', { ...VOXEL_BRUSH, size: 1.5 }, VOXEL_BRUSH_BOUNDS, null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the structure mode's fog on its own grid", () => {
  /** Two points of the house's floor in the world (its frame's (3.25, 0, 3.25) and (6.25, 0, 3.25) m: cells 6 and 12 across, 6 deep). */
  const from = (r: ReturnType<typeof rig>): [number, number] => {
    const p = r.frame.toWorld(3.25, 0, 3.25);
    return [p[0], p[2]];
  };
  const to = (r: ReturnType<typeof rig>): [number, number] => {
    const p = r.frame.toWorld(6.25, 0, 3.25);
    return [p[0], p[2]];
  };

  for (const [kind, mode] of [['fog', 'gas'], ['fog-erase', 'degas'], ['fog-smooth', 'smooth']] as const) {
    it(`${kind}: one brush command naming the armed grid (${mode}), its dabs on the grid's own cells in the open row over the floor`, async () => {
      const r = rig('grid');
      r.tool.arm(armHand(kind));
      await r.drag(from(r), to(r));
      expect(r.strokes.length).toBe(1);
      const [world, command] = r.strokes[0]!;
      expect(world).toBe('yard');
      const c = canonicalEditCommand(command) as BrushEdit;
      expect(c).toMatchObject({ grid: GRID, kind: 'brush', mode });
      if (kind === 'fog') expect(command).toMatchObject({ voxel: { material: 40, role: VOXEL_ROLE.gas }, density: 6, smooth: true });
      if (kind === 'fog-smooth') expect(command).toMatchObject({ voxel: { material: 40, role: VOXEL_ROLE.gas } });
      if (kind === 'fog-erase') expect(command['voxel']).toBeUndefined();
      // The dabs run along the grid's x from cell 6 to 12 at its z cell 6, in the row over the floor (y 0): the grid's axes, not the world's.
      const cells = Array.from({ length: c.points.length / 3 }, (_, k) => [c.points[k * 3]! - 0.5, c.points[k * 3 + 1]! - 0.5, c.points[k * 3 + 2]! - 0.5]);
      expect(cells[0]).toEqual([6, 0, 6]);
      expect(cells.at(-1)).toEqual([12, 0, 6]);
      for (const p of cells) expect([p[1], p[2]]).toEqual([0, 6]);
      // A stroke on a structure's grid is the structure's own fog: nothing to say of boxes.
      expect(r.notes).toEqual([null]);
    });
  }

  it('without a gas the fog brush begins nothing (Erase needs none)', async () => {
    const r = rig('grid');
    r.tool.arm(armHand('fog', []));
    r.tool.pointerMove(r.ev(r.screen(from(r)[0], 0, from(r)[1])));
    await flush();
    expect(r.tool.pointerDown(r.ev(r.screen(from(r)[0], 0, from(r)[1])))).not.toBe('capture');
    expect(r.strokes).toEqual([]);
    expect(armHand('fog-erase', []).voxel).toBeNull();
  });

  it("Fill: one flood naming the armed grid from the open cell over the floor, the gas, reach and fade; its ring drawn in the grid's frame", async () => {
    const r = rig('grid');
    r.tool.arm(armHand('fill'));
    const p = r.screen(from(r)[0], 0, from(r)[1]);
    r.tool.pointerMove(r.ev(p));
    await flush();
    expect(r.tool.pointerDown(r.ev(p))).toBe('capture');
    r.tool.pointerUp(r.ev(p));
    await flush();
    expect(r.sent.length).toBe(1);
    const [op, args] = r.sent[0]!;
    expect(op).toBe('editVoxels');
    expect(args['world']).toBe('yard');
    const c = canonicalEditCommand(args['command'] as Record<string, unknown>) as FloodEdit;
    expect(c).toMatchObject({ grid: GRID, kind: 'flood', seed: [6, 0, 6], value: { material: 40, role: VOXEL_ROLE.gas }, reach: 24, fade: 0.5 });
    // The click's level: the set depth (1 m) over the floor's top, in the grid's cells.
    expect(c.level).toBe(2);
    r.tool.frame();
    const ring = r.overlay.getObjectByName('voxel-fill-frame')!;
    expect(ring.position.toArray()).toEqual([2, 0, 3]);
    expect(ring.rotation.y).toBeCloseTo(Math.PI / 6, 12);
  });
});

describe('a world fog stroke in a structure\'s box', () => {
  const armWorld = (): VoxelBrushArm => ({ kind: 'fog', navigate: false, world: 'yard', grid: 0, entityId: null, store, uses: ['size'], shape: 'box', soft: true, voxel: { material: 40, role: VOXEL_ROLE.gas, wetness: 0 }, density: 6 });

  it('is sent as ever, and says the structure it reaches by name', async () => {
    const r = rig('world');
    r.tool.arm(armWorld());
    // From open ground west of the house into its box (the house's frame (3, 0, 3) m lies inside it).
    const inside = r.frame.toWorld(3, 0, 3);
    await r.drag([inside[0] - 6, inside[2]], [inside[0], inside[2]]);
    expect(r.strokes.length).toBe(1);
    expect(r.strokes[0]![1]).toMatchObject({ grid: 0, mode: 'gas' });
    expect(r.notes.length).toBe(1);
    expect(r.notes[0]).toContain("Some of this fog lies in House's box: world fog does not show inside a structure");
    r.tool.frame();
    const mark = JSON.parse(r.canvas.getAttribute('data-voxel-brush')!) as { last: { inStructures?: string[] } };
    expect(mark.last.inStructures).toEqual(['House']);
  });

  it('a stroke that stays clear of every box says nothing', async () => {
    const r = rig('world');
    r.tool.arm(armWorld());
    await r.drag([-2, 18], [2, 18]);
    expect(r.strokes.length).toBe(1);
    expect(r.notes).toEqual([null]);
  });
});
