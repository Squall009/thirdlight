/**
 * The voxel brush tool armed with a fill or the fog brush, driven by pointer events as the Scene view hands them
 * on, in Node: a camera, a canvas rectangle and a host whose pick answers as the view's would (flat ground of 0.5 m
 * cells). What is sent is checked as the backend reads it: one `flood` stroke, one `createEntity`, one brush
 * command of the gas modes (`gas`, `degas`) or a `smooth`, with the dabs as its points and no read of the view's
 * cells. The ring and the readout are drawing; the leak marks are checked by where they stand.
 */
import * as THREE from 'three';
import { canonicalEditCommand, recordValue, SHAPE_FULL, VOXEL_EDIT_VERSION, VOXEL_ROLE, VOXEL_SIZE_M, type BrushEdit, type FloodEdit } from '@thirdlight/voxel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { brushStore, resetBrushStores, type BrushStore } from '../session/brush';
import { VOXEL_BRUSH, VOXEL_BRUSH_BOUNDS } from '../session/voxel-brush';
import { draggedLevelM, metresPerPixel, type FloodLeak } from '../session/voxel-fill';
import type { ScenePickHit } from '../voxel-world/scene-voxels-wire';
import { VoxelBrushTool, type VoxelBrushArm } from './voxel-brush-tool';
import type { FillAnswer, VoxelFillArm } from './voxel-fill-gesture';

const RECT = { left: 0, top: 0, width: 800, height: 600, x: 0, y: 0, right: 800, bottom: 600 };
const GRASS = recordValue(5, VOXEL_ROLE.terrain, SHAPE_FULL, 0);

function rig(o: { answer?: (op: string, args: Record<string, unknown>) => FillAnswer; flowArrows?: (world: string, at: readonly [number, number, number], radiusM: number) => Promise<readonly number[] | null> } = {}) {
  const attrs = new Map<string, string>();
  const canvas = { getBoundingClientRect: () => RECT, setAttribute: (k: string, v: string) => void attrs.set(k, v), removeAttribute: (k: string) => void attrs.delete(k), getAttribute: (k: string) => attrs.get(k) ?? null, parentElement: null } as unknown as HTMLCanvasElement;
  const camera = new THREE.PerspectiveCamera(50, RECT.width / RECT.height, 0.1, 500);
  camera.position.set(8, 30, 34);
  camera.lookAt(8, 0, 8);
  camera.updateMatrixWorld();
  const overlay = new THREE.Group();
  const strokes: [string, Record<string, unknown>][] = [];
  const sent: [string, Record<string, unknown>][] = [];
  const refused: string[] = [];
  const depths: number[] = [];
  const made: [string, string][] = [];
  const ground = (sx: number, sy: number): THREE.Vector3 | null => {
    const r = new THREE.Raycaster();
    r.setFromCamera(new THREE.Vector2((sx / RECT.width) * 2 - 1, -(sy / RECT.height) * 2 + 1), camera);
    return r.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
  };
  // A read of the view's cells, offered beside the host's own members: the tool must never call it.
  const reads: unknown[] = [];
  const spy = { cells: (...a: unknown[]) => void reads.push(a), voxelCells: (...a: unknown[]) => void reads.push(a) };
  const tool = new VoxelBrushTool(
    {
      ...spy,
      overlay,
      camera,
      canvas: () => canvas,
      requestRender: () => undefined,
      pick: (x, y) => {
        const at = ground(x, y);
        const hit: ScenePickHit | null = at === null ? null : { world: 'yard', grid: 0, t: 1, cell: [Math.floor(at.x / VOXEL_SIZE_M), -1, Math.floor(at.z / VOXEL_SIZE_M)], normal: [0, 1, 0], record: GRASS };
        return Promise.resolve(hit);
      },
      place: () => null,
      ...(o.flowArrows !== undefined ? { flowArrows: o.flowArrows } : {}),
    },
    {
      stroke: async (world, c) => void strokes.push([world, c]),
      refused: (m) => void refused.push(m),
      readout: () => undefined,
      send: async (op, args) => {
        sent.push([op, args]);
        return o.answer?.(op, args) ?? { ok: true };
      },
      depth: (m) => void depths.push(m),
      made: (what, id) => void made.push([what, id]),
    },
  );
  const screen = (x: number, y: number, z: number): { x: number; y: number } => {
    const p = new THREE.Vector3(x, y, z).project(camera);
    return { x: ((p.x + 1) / 2) * RECT.width, y: ((1 - p.y) / 2) * RECT.height };
  };
  const ev = (p: { x: number; y: number }): PointerEvent => ({ clientX: p.x, clientY: p.y, button: 0, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, pointerId: 1 }) as unknown as PointerEvent;
  const stamp = (): { fill?: { gesture: { seed: number[]; level: number } | null; ring: boolean; leaks: number[][]; last: Record<string, unknown> | null }; last: Record<string, unknown> | null } => {
    tool.frame();
    return JSON.parse(canvas.getAttribute('data-voxel-brush')!);
  };
  return { tool, overlay, camera, strokes, sent, refused, depths, made, screen, ev, stamp, reads };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

let store: BrushStore;
const FILL: VoxelFillArm = { kind: 'fog', material: 40, depthM: 2, reachM: 24, fadeM: 1, sceneId: 'scene-main' };
const arm = (o: Partial<VoxelBrushArm>): VoxelBrushArm => ({ kind: 'fog', navigate: false, world: 'yard', grid: 0, entityId: null, store, uses: [], shape: 'sphere', soft: false, voxel: null, ...o });

/** A press on the ground at (x, z) metres, the pointer then moved `upPx` up the screen in `steps` moves, and released. */
async function fillDrag(r: ReturnType<typeof rig>, x: number, z: number, upPx: number, steps = 4): Promise<{ x: number; y: number }> {
  const p = r.screen(x, 0, z);
  r.tool.pointerMove(r.ev(p));
  await flush();
  expect(r.tool.pointerDown(r.ev(p))).toBe('capture');
  for (let i = 1; i <= steps; i++) {
    r.tool.pointerMove(r.ev({ x: p.x, y: p.y - (upPx * i) / steps }));
    await flush();
  }
  return p;
}

beforeEach(() => {
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
  resetBrushStores();
  store = brushStore('test', 'fog', VOXEL_BRUSH, VOXEL_BRUSH_BOUNDS, null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the Fill rail: a click and a drag are one command', () => {
  it('fog to a level: one flood from the open cell over the point clicked, the level the drag set, the gas, the reach and the fade; nothing sent before the release', async () => {
    const r = rig();
    r.tool.arm(arm({ fill: FILL }));
    // Before the press the ring already shows what a click would give.
    r.tool.pointerMove(r.ev(r.screen(6.2, 0, 8.2)));
    await flush();
    expect(r.stamp().fill).toMatchObject({ gesture: null, ring: true });
    await fillDrag(r, 6.2, 8.2, 60);
    expect(r.sent).toEqual([]);
    const perPx = metresPerPixel(50, RECT.height, r.camera.position.distanceTo(new THREE.Vector3(6.25, 0, 8.25)));
    const level = draggedLevelM(2, 60, perPx);
    expect(level).toBeGreaterThan(2);
    expect(r.stamp().fill?.gesture).toEqual({ seed: [12, 0, 16], level });
    r.tool.pointerUp(r.ev(r.screen(6.2, 0, 8.2)));
    await flush();
    expect(r.sent.length).toBe(1);
    expect(r.strokes).toEqual([]);
    const [op, args] = r.sent[0]!;
    expect(op).toBe('editVoxels');
    expect(args['world']).toBe('yard');
    const cmd = canonicalEditCommand(args['command']) as FloodEdit;
    expect(cmd).toEqual({ v: VOXEL_EDIT_VERSION, grid: 0, kind: 'flood', seed: [12, 0, 16], level: level / VOXEL_SIZE_M, value: { material: 40, role: VOXEL_ROLE.gas }, reach: 48, fade: 1 });
    // The dragged level is what the next click starts from.
    expect(r.depths).toEqual([level]);
    expect(r.stamp().fill).toMatchObject({ gesture: null, leaks: [], last: { fill: 'fog', ok: true } });
    expect(r.refused).toEqual([]);
  });

  it('a click alone fills to the set depth over the point; a drag down stops a step over the surface', async () => {
    const r = rig();
    r.tool.arm(arm({ fill: { ...FILL, depthM: 3.5, fadeM: 0 } }));
    await fillDrag(r, 2.2, 4.2, 0, 1);
    r.tool.pointerUp(r.ev(r.screen(2.2, 0, 4.2)));
    await flush();
    const click = canonicalEditCommand(r.sent[0]![1]['command']) as FloodEdit;
    expect(click.level).toBe(7);
    expect(click.fade).toBeUndefined();
    await fillDrag(r, 2.2, 4.2, -400);
    r.tool.pointerUp(r.ev(r.screen(2.2, 0, 4.2)));
    await flush();
    expect((canonicalEditCommand(r.sent[1]![1]['command']) as FloodEdit).level).toBe(0.5);
  });

  it('a refused flood that names its leaks marks each place, says so, and writes nothing; the next fill that is taken clears the marks', async () => {
    const leaks: FloodLeak[] = [{ at: [12.25, 0.75, 3], kind: 'reach', cells: 6 }, { at: [-4, 1.25, 9.5], kind: 'reach', cells: 2 }];
    let leak = true;
    const r = rig({ answer: () => (leak ? { ok: false, code: 'flood_leaks', message: 'the flood leaks in 2 places', leaks } : { ok: true }) });
    r.tool.arm(arm({ fill: FILL }));
    await fillDrag(r, 6.2, 8.2, 20);
    r.tool.pointerUp(r.ev(r.screen(6.2, 0, 8.2)));
    await flush();
    expect(r.sent.length).toBe(1);
    expect(r.strokes).toEqual([]);
    expect(r.stamp().fill).toMatchObject({ leaks: [[12.25, 0.75, 3], [-4, 1.25, 9.5]], last: { fill: 'fog', ok: false, error: 'flood_leaks', leaks: 2 } });
    // The water bodies' markers, at the places named: a cross and a ring round each.
    const marks = r.overlay.getObjectByName('flood-leaks-marks') as THREE.LineSegments;
    expect(marks.userData['marks']).toBe(2);
    const pos = marks.geometry.getAttribute('position');
    const box = new THREE.Box3().setFromBufferAttribute(pos as THREE.BufferAttribute);
    expect(box.containsPoint(new THREE.Vector3(12.25, 0.75, 3))).toBe(true);
    expect(box.containsPoint(new THREE.Vector3(-4, 1.25, 9.5))).toBe(true);
    expect([pos.getX(0), pos.getY(0), pos.getZ(0)]).toEqual([12.25 - 1.5, 0.75, 3]);
    expect(r.refused.at(-1)).toMatch(/^The fog leaks past its reach at 2 places, first at \(12\.3, 0\.8, 3\.0\) m: nothing was written/);
    // The marks stay while another fill tool is picked, and go with a fill that is taken.
    r.tool.arm(arm({ fill: { ...FILL, kind: 'drain', material: null } }));
    expect(r.overlay.getObjectByName('flood-leaks-marks')).toBeDefined();
    leak = false;
    await fillDrag(r, 6.2, 8.2, 20);
    r.tool.pointerUp(r.ev(r.screen(6.2, 0, 8.2)));
    await flush();
    expect(r.overlay.getObjectByName('flood-leaks-marks')).toBeUndefined();
    expect(r.stamp().fill?.leaks).toEqual([]);
  });

  it('the marks go when the fill tools are put down', async () => {
    const r = rig({ answer: () => ({ ok: false, code: 'flood_leaks', message: 'leaks', leaks: [{ at: [1, 1, 1], kind: 'world', cells: 1 }] }) });
    r.tool.arm(arm({ fill: FILL }));
    await fillDrag(r, 6.2, 8.2, 0, 1);
    r.tool.pointerUp(r.ev(r.screen(6.2, 0, 8.2)));
    await flush();
    expect(r.overlay.getObjectByName('flood-leaks-marks')).toBeDefined();
    expect(r.refused.at(-1)).toMatch(/leaks out of the world at 1 place/);
    r.tool.arm(arm({ kind: 'dig', uses: ['size', 'spacing'] }));
    expect(r.overlay.getObjectByName('flood-leaks-marks')).toBeUndefined();
  });

  it('a drain sends air and no fade; a blocked seed and a fill that changes nothing are said, without marks', async () => {
    let code = 'flood_blocked';
    const r = rig({ answer: () => ({ ok: false, code, message: 'the flood\'s start cell is not open to it' }) });
    r.tool.arm(arm({ fill: { ...FILL, kind: 'drain', material: null } }));
    await fillDrag(r, 6.2, 8.2, 0, 1);
    r.tool.pointerUp(r.ev(r.screen(6.2, 0, 8.2)));
    await flush();
    const cmd = canonicalEditCommand(r.sent[0]![1]['command']) as FloodEdit;
    expect(cmd.value).toEqual({ material: 0, role: 0 });
    expect(cmd.fade).toBeUndefined();
    expect(cmd.level).toBe(4);
    expect(r.refused.at(-1)).toBe('The drain: the flood\'s start cell is not open to it');
    expect(r.overlay.getObjectByName('flood-leaks-marks')).toBeUndefined();
    code = 'no_change';
    await fillDrag(r, 6.2, 8.2, 0, 1);
    r.tool.pointerUp(r.ev(r.screen(6.2, 0, 8.2)));
    await flush();
    expect(r.refused.at(-1)).toMatch(/^The drain changed nothing/);
  });

  it('water makes a water body at the click: one createEntity with the seed, the level and the liquid, and no voxel stroke', async () => {
    const r = rig({ answer: () => ({ ok: true, createdId: 'e-lake' }) });
    r.tool.arm(arm({ fill: { ...FILL, kind: 'water', material: 30, depthM: 1.5 } }));
    await fillDrag(r, 6.2, 8.2, 0, 1);
    r.tool.pointerUp(r.ev(r.screen(6.2, 0, 8.2)));
    await flush();
    expect(r.strokes).toEqual([]);
    expect(r.sent).toEqual([['createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Water', transform: { position: [6.25, 0.25, 8.25] }, components: { waterBody: { world: 'yard', level: 1.5, material: 30 } } }]]);
    expect(r.made).toEqual([['water', 'e-lake']]);
    expect(r.depths).toEqual([1.5]);
  });

  it('with no material picked a fog fill and water say so and begin nothing; Esc drops a fill in flight', async () => {
    const r = rig();
    for (const fill of [{ ...FILL, material: null }, { ...FILL, kind: 'water' as const, material: null }]) {
      r.tool.arm(arm({ fill }));
      const p = r.screen(6.2, 0, 8.2);
      r.tool.pointerMove(r.ev(p));
      await flush();
      expect(r.tool.pointerDown(r.ev(p))).toBe('consume');
      expect(r.tool.pointerUp(r.ev(p))).toBe(false);
    }
    expect(r.refused).toEqual(['Fog needs a gas material: pick one in the palette, or make one.', 'Water needs a liquid material: pick one in the palette, or make one.']);
    r.tool.arm(arm({ fill: FILL }));
    await fillDrag(r, 6.2, 8.2, 30);
    expect(r.tool.cancel()).toBe(true);
    r.tool.pointerUp(r.ev(r.screen(6.2, 0, 8.2)));
    await flush();
    expect(r.sent).toEqual([]);
    expect(r.stamp().fill?.last).toEqual({ fill: 'cancelled', ok: false });
  });

  it('the spline entry: a drag from a point to another makes one spline object with its voxels preset and hands it over; a click lays nothing', async () => {
    const r = rig({ answer: () => ({ ok: true, createdId: 'e-road' }) });
    const spline = { kind: 'road', material: 7, bed: { material: 7, depth: 1 } } as const;
    r.tool.arm(arm({ fill: { ...FILL, kind: 'spline', material: null, spline } }));
    const a = r.screen(2.2, 0, 8.2);
    r.tool.pointerMove(r.ev(a));
    await flush();
    expect(r.tool.pointerDown(r.ev(a))).toBe('capture');
    for (const x of [4.2, 8.2, 12.2]) {
      r.tool.pointerMove(r.ev(r.screen(x, 0, 10.2)));
      await flush();
    }
    r.tool.pointerUp(r.ev(r.screen(12.2, 0, 10.2)));
    await flush();
    expect(r.sent).toEqual([['createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Road', transform: { position: [2.25, 0, 8.25] }, components: { spline: { points: [{ at: [0, 0, 0] }, { at: [10, 0, 2] }], width: 4, voxels: spline } } }]]);
    expect(r.made).toEqual([['spline', 'e-road']]);
    expect(r.strokes).toEqual([]);
    // A press and a release in place: no stretch, nothing sent, said why.
    r.tool.pointerMove(r.ev(a));
    await flush();
    r.tool.pointerDown(r.ev(a));
    r.tool.pointerUp(r.ev(a));
    await flush();
    expect(r.sent.length).toBe(1);
    expect(r.refused.at(-1)).toMatch(/^Drag from where it starts/);
    // No material for it: said at the press.
    r.tool.arm(arm({ fill: { ...FILL, kind: 'spline', material: null, spline: null } }));
    expect(r.tool.pointerDown(r.ev(a))).toBe('consume');
    expect(r.refused.at(-1)).toMatch(/^No voxel material for it/);
  });

  it('the Flow rail (unverified with a real pointer): arrows read round the pointer as it moves, a drag lays one flow guide and the arrows are read again; the rail put down takes them away', async () => {
    const reads: Array<[string, readonly number[], number]> = [];
    const r = rig({ answer: () => ({ ok: true, createdId: 'e-flow' }), flowArrows: async (world, at, radiusM) => (reads.push([world, at, radiusM]), [at[0], 0, at[2], 1.5, 0, 0, at[0] + 2, 0, at[2], 1.5, 0, 0]) });
    const fill: VoxelFillArm = { ...FILL, kind: 'flow', material: null, guide: { speed: 1.5, widthM: 6, falloffM: 3 } };
    r.tool.arm(arm({ fill }));
    const a = r.screen(2.2, 0, 8.2);
    r.tool.pointerMove(r.ev(a));
    await flush();
    await flush();
    expect(reads).toEqual([['yard', [2.25, 0, 8.25], 16]]);
    expect((r.stamp().fill as unknown as { arrows: { arrows: number } }).arrows.arrows).toBe(2);
    // A move under two metres reads nothing new; past it, the arrows are read there.
    r.tool.pointerMove(r.ev(r.screen(3.2, 0, 8.2)));
    await flush();
    expect(reads.length).toBe(1);
    expect(r.tool.pointerDown(r.ev(r.screen(3.2, 0, 8.2)))).toBe('capture');
    for (const x of [6.2, 9.2, 12.2]) {
      r.tool.pointerMove(r.ev(r.screen(x, 0, 8.2)));
      await flush();
    }
    r.tool.pointerUp(r.ev(r.screen(12.2, 0, 8.2)));
    await flush();
    expect(r.sent).toEqual([['createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Flow guide', transform: { position: [3.25, 0, 8.25] }, components: { spline: { points: [{ at: [0, 0, 0] }, { at: [9, 0, 0] }], width: 6, flow: { speed: 1.5, falloff: 3 } } } }]]);
    expect(r.made).toEqual([['flow', 'e-flow']]);
    expect(r.strokes).toEqual([]);
    const n = reads.length;
    expect(n).toBeGreaterThanOrEqual(3);
    // Read again where the last read was, once the guide had time to reach the view.
    await new Promise((ok) => setTimeout(ok, 700));
    expect(reads.length).toBe(n + 1);
    expect(reads.at(-1)).toEqual(reads.at(-2));
    // Another rail: the arrows go.
    r.tool.arm(arm({ fill: FILL }));
    r.tool.pointerMove(r.ev(a));
    await flush();
    expect(r.overlay.getObjectByName('voxel-flow-arrows')?.visible).toBe(false);
    expect(reads.length).toBe(n + 1);
  });

  it('a fog body: a drag lays the footprint, drawn as the box while dragging; the release is one createEntity of the box the drag laid; a click lays nothing', async () => {
    const r = rig({ answer: () => ({ ok: true, createdId: 'e-fog' }) });
    const fill: VoxelFillArm = { ...FILL, kind: 'fogBody', fadeM: 1.5, heightM: 3, density: 9 };
    r.tool.arm(arm({ fill }));
    const a = r.screen(2.2, 0, 8.2);
    r.tool.pointerMove(r.ev(a));
    await flush();
    expect(r.tool.pointerDown(r.ev(a))).toBe('capture');
    for (const x of [4.2, 8.2, 12.2]) {
      r.tool.pointerMove(r.ev(r.screen(x, 0, 10.2)));
      await flush();
    }
    expect(r.stamp().fill).toMatchObject({ gesture: { to: [12.25, 0, 10.25] }, ring: true });
    // The box's twelve edges stand from the lower end up its height.
    const lines = r.overlay.getObjectByName('voxel-fill-level') as THREE.LineSegments;
    const ys = [...(lines.geometry.getAttribute('position').array as Float32Array)].filter((_, i) => i % 3 === 1);
    expect(ys.length).toBe(24);
    expect(new Set(ys)).toEqual(new Set([0, 3]));
    expect(r.sent).toEqual([]);
    r.tool.pointerUp(r.ev(r.screen(12.2, 0, 10.2)));
    await flush();
    // From the cell pressed (2.25, 8.25) to the cell released (12.25, 10.25), both whole: x 2 … 12.5 m, z 8 … 10.5 m.
    expect(r.sent).toEqual([['createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Fog', transform: { position: [7.25, 0, 9.25] }, components: { fogBody: { world: 'yard', size: [10.5, 3, 2.5], material: 40, density: 9, fade: 1.5 } } }]]);
    expect(r.made).toEqual([['fogBody', 'e-fog']]);
    expect(r.strokes).toEqual([]);
    expect(r.depths).toEqual([]);
    // A press and a release in place: nothing sent, said why.
    r.tool.pointerMove(r.ev(a));
    await flush();
    r.tool.pointerDown(r.ev(a));
    r.tool.pointerUp(r.ev(a));
    await flush();
    expect(r.sent.length).toBe(1);
    expect(r.refused.at(-1)).toMatch(/^Drag from one corner of the fog body/);
    // No gas picked: said at the press.
    r.tool.arm(arm({ fill: { ...fill, material: null } }));
    expect(r.tool.pointerDown(r.ev(a))).toBe('consume');
    expect(r.refused.at(-1)).toMatch(/^Fog needs a gas material/);
  });
});

describe('the fog brush on the Paint rail', () => {
  const GAS = { material: 40, role: VOXEL_ROLE.gas, wetness: 0 };
  /** A drag along the ground from x0 to x1 (metres) at z. */
  async function drag(r: ReturnType<typeof rig>, x0: number, x1: number, z: number): Promise<void> {
    r.tool.pointerMove(r.ev(r.screen(x0, 0, z)));
    await flush();
    expect(r.tool.pointerDown(r.ev(r.screen(x0, 0, z)))).toBe('capture');
    for (let x = x0 + 0.5; x <= x1; x += 0.5) {
      r.tool.pointerMove(r.ev(r.screen(x, 0, z)));
      await flush();
    }
    r.tool.pointerUp(r.ev(r.screen(x1, 0, z)));
    await flush();
    await flush();
  }
  /** The dabs' cells of a sent brush command (its points are cell middles). */
  const dabCells = (c: BrushEdit): string[] => Array.from({ length: c.points.length / 3 }, (_, k) => [c.points[k * 3]! - 0.5, c.points[k * 3 + 1]! - 0.5, c.points[k * 3 + 2]! - 0.5].join());

  it('paint is one gas brush command: the gas, the density, the rim, the dabs as its points; no read of the view\'s cells', async () => {
    const r = rig();
    store.set({ size: 2.5 });
    r.tool.arm(arm({ kind: 'fog', uses: ['size', 'spacing', 'invert'], soft: true, voxel: GAS, density: 6 }));
    await drag(r, 4.2, 12.2, 8.2);
    expect(r.sent).toEqual([]);
    expect(r.strokes.length).toBe(1);
    const cmd = canonicalEditCommand(r.strokes[0]![1]) as BrushEdit;
    expect(cmd).toMatchObject({ kind: 'brush', mode: 'gas', voxel: GAS, density: 6, smooth: true, shape: 'sphere', size: [2.5, 2.5, 2.5] });
    // The dabs sit on the open cells over the ground (row 0), along the drag, each once.
    const dabs = dabCells(cmd);
    expect(dabs.length).toBeGreaterThan(3);
    expect(new Set(dabs).size).toBe(dabs.length);
    for (const d of dabs) expect(d.split(',')[1]).toBe('0');
    expect(r.reads).toEqual([]);
    expect(r.stamp().last).toMatchObject({ stroke: 'fog', ok: true, dabs: dabs.length });
  });

  it('erase is one degas at the density, naming no voxel; it is sent whatever lies under the brush (the command keeps to gas cells)', async () => {
    const r = rig();
    store.set({ size: 2.5 });
    r.tool.arm(arm({ kind: 'fog-erase', uses: ['size', 'spacing', 'invert'], soft: false, voxel: GAS, density: 15 }));
    await drag(r, 3.2, 6.2, 8.2);
    expect(r.strokes.length).toBe(1);
    const cmd = canonicalEditCommand(r.strokes[0]![1]) as BrushEdit;
    expect(cmd).toMatchObject({ kind: 'brush', mode: 'degas', density: 15, smooth: false });
    expect(cmd.voxel).toBeUndefined();
    expect(r.reads).toEqual([]);
  });

  it('a 20 m fog brush is allowed: its bounds are every voxel brush\'s', async () => {
    const r = rig();
    store.set({ size: 20 });
    expect(store.get().size).toBe(20);
    r.tool.arm(arm({ kind: 'fog', uses: ['size', 'spacing', 'invert'], soft: true, voxel: GAS, density: 8 }));
    await drag(r, 4.2, 14.2, 8.2);
    expect(r.strokes.length).toBe(1);
    const cmd = canonicalEditCommand(r.strokes[0]![1]) as BrushEdit;
    expect(cmd).toMatchObject({ mode: 'gas', size: [20.5, 20.5, 20.5] });
    expect(r.reads).toEqual([]);
  });

  it('smooth is the brush\'s smooth with the gas as its voxel (so it relaxes that gas and no ground)', async () => {
    const r = rig();
    r.tool.arm(arm({ kind: 'fog-smooth', uses: ['size', 'spacing'], soft: true, voxel: GAS }));
    await drag(r, 4.2, 8.2, 8.2);
    expect(r.strokes.length).toBe(1);
    const cmd = canonicalEditCommand(r.strokes[0]![1]) as BrushEdit;
    expect(cmd).toMatchObject({ kind: 'brush', mode: 'smooth', smooth: true, voxel: GAS });
    // Its dabs sit over the ground, where the fog is.
    expect(cmd.points[1]).toBe(0.5);
  });

  it('without a gas picked nothing begins', async () => {
    const r = rig();
    r.tool.arm(arm({ kind: 'fog', uses: ['size', 'spacing'], voxel: null }));
    const p = r.screen(4.2, 0, 8.2);
    r.tool.pointerMove(r.ev(p));
    await flush();
    expect(r.tool.pointerDown(r.ev(p))).toBe('consume');
    expect(r.refused).toEqual(['Fog needs a gas material: pick one in the palette.']);
  });
});
