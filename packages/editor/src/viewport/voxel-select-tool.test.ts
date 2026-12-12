/**
 * The world mode's Select rail on the voxel brush tool, driven by pointer and key events as the Scene view hands them
 * on, in Node, with a host whose voxel pick answers as the view's would (flat ground of 0.5 m cells, or a structure's
 * grid). Each gesture is checked by what it sends, as the backend reads it: a drag and the keys send nothing, a paste's
 * click sends one `copy` command (v4) with the box held, where the ghost stands, its turn and mirror, and `move` for a
 * cut. The lines drawn are drawing; only what is sent, and when, is checked here.
 */
import * as THREE from 'three';
import { canonicalEditCommand, recordValue, SHAPE_FULL, VOXEL_EDIT_VERSION, VOXEL_ROLE, VOXEL_SIZE_M, type CopyEdit } from '@thirdlight/voxel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { brushStore, resetBrushStores, type BrushStore } from '../session/brush';
import { VOXEL_BRUSH, VOXEL_BRUSH_BOUNDS } from '../session/voxel-brush';
import type { ScenePickHit } from '../voxel-world/scene-voxels-wire';
import { VoxelBrushTool, type VoxelBrushArm } from './voxel-brush-tool';
import type { SelectState } from './voxel-select-gesture';

const RECT = { left: 0, top: 0, width: 800, height: 600, x: 0, y: 0, right: 800, bottom: 600 };
const GRASS = recordValue(5, VOXEL_ROLE.terrain, SHAPE_FULL, 0);

type Pick = (x: number, y: number, at: THREE.Vector3 | null) => ScenePickHit | null;

function rig(pick: Pick) {
  const attrs = new Map<string, string>();
  const canvas = {
    getBoundingClientRect: () => RECT,
    setAttribute: (k: string, v: string) => void attrs.set(k, v),
    removeAttribute: (k: string) => void attrs.delete(k),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    parentElement: null,
  } as unknown as HTMLCanvasElement;
  const camera = new THREE.PerspectiveCamera(50, RECT.width / RECT.height, 0.1, 500);
  camera.position.set(8, 30, 34);
  camera.lookAt(8, 0, 8);
  camera.updateMatrixWorld();
  const sent: [string, Record<string, unknown>][] = [];
  const refused: string[] = [];
  const states: (SelectState | null)[] = [];
  let answer: { ok: true } | { ok: false; code: string; message: string } = { ok: true };
  const ground = (sx: number, sy: number): THREE.Vector3 | null => {
    const r = new THREE.Raycaster();
    r.setFromCamera(new THREE.Vector2((sx / RECT.width) * 2 - 1, -(sy / RECT.height) * 2 + 1), camera);
    return r.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
  };
  const tool = new VoxelBrushTool(
    { overlay: new THREE.Group(), camera, canvas: () => canvas, requestRender: () => undefined, pick: (x, y) => Promise.resolve(pick(x, y, ground(x, y))), place: () => ({ gridId: 7, position: [2, 0, 3], yawRad: 0 }) },
    {
      stroke: async () => undefined,
      refused: (m) => void refused.push(m),
      readout: () => undefined,
      send: async (op, args) => {
        sent.push([op, args]);
        return answer;
      },
      select: (s) => void states.push(s),
    },
  );
  const screen = (x: number, z: number): { x: number; y: number } => {
    const p = new THREE.Vector3(x, 0, z).project(camera);
    return { x: ((p.x + 1) / 2) * RECT.width, y: ((1 - p.y) / 2) * RECT.height };
  };
  const ev = (p: { x: number; y: number }): PointerEvent => ({ clientX: p.x, clientY: p.y, button: 0, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, pointerId: 1 }) as unknown as PointerEvent;
  const key = (k: string, ctrl = false): boolean => tool.key({ key: k, code: `Key${k.toUpperCase()}`, ctrlKey: ctrl, metaKey: false, shiftKey: false, altKey: false } as unknown as KeyboardEvent);
  /** Moves to a ground point and lets its pick answer. */
  const over = async (x: number, z: number): Promise<void> => {
    tool.pointerMove(ev(screen(x, z)));
    await flush();
  };
  /** A drag on the ground from one point to another, picks answered on the way. */
  const drag = async (x0: number, z0: number, x1: number, z1: number): Promise<void> => {
    await over(x0, z0);
    expect(tool.pointerDown(ev(screen(x0, z0)))).toBe('capture');
    for (let i = 1; i <= 4; i++) await over(x0 + ((x1 - x0) * i) / 4, z0 + ((z1 - z0) * i) / 4);
    expect(tool.pointerUp(ev(screen(x1, z1)))).toBe(true);
  };
  /** A click where the paste's ghost stands. */
  const click = async (x: number, z: number): Promise<void> => {
    await over(x, z);
    tool.pointerDown(ev(screen(x, z)));
    tool.pointerUp(ev(screen(x, z)));
    await flush();
  };
  const command = (i = 0): CopyEdit => {
    expect(sent[i]![0]).toBe('editVoxels');
    return canonicalEditCommand((sent[i]![1] as { command: unknown }).command) as CopyEdit;
  };
  const setAnswer = (a: typeof answer): void => void (answer = a);
  return { tool, sent, refused, states, key, drag, click, over, command, setAnswer };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Flat ground with its top at y = 0: the cell under the point, met from above. */
const flat: Pick = (_x, _y, at) => (at === null ? null : { world: 'yard', grid: 0, t: 1, cell: [Math.floor(at.x / VOXEL_SIZE_M), -1, Math.floor(at.z / VOXEL_SIZE_M)], normal: [0, 1, 0], record: GRASS });

let store: BrushStore;
const arm = (o: Partial<VoxelBrushArm> = {}): VoxelBrushArm => ({ kind: 'paint', navigate: false, world: 'yard', grid: 0, entityId: null, store, uses: [], shape: 'sphere', soft: false, voxel: null, select: { reach: { depthM: 1, heightM: 2 }, skipAir: false, grids: { 7: 'house-1' } }, ...o });

beforeEach(() => {
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
  resetBrushStores();
  store = brushStore('test', 'voxel', VOXEL_BRUSH, VOXEL_BRUSH_BOUNDS, null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the Select rail: each gesture is one command', () => {
  it('a drag boxes the cells dragged over, from the depth under them to the height over them; Copy, Paste and a click send one copy where the ghost stands', async () => {
    const r = rig(flat);
    r.tool.arm(arm());
    // From (2.25, 4.25) m to (5.75, 5.25) m: cells x 4 … 11, z 8 … 10, on the ground's top row (-1).
    await r.drag(2.25, 4.25, 5.75, 5.25);
    expect(r.sent).toHaveLength(0);
    // 1 m under (2 cells) and 2 m over (4 cells) the row dragged on.
    expect(r.states.at(-1)?.box).toEqual({ grid: 0, size: '4.0 × 3.5 × 1.5 m' });
    expect(r.key('c', true)).toBe(true);
    expect(r.key('v', true)).toBe(true);
    expect(r.sent).toHaveLength(0);
    // The ghost follows the cursor: centred on its column, the dragged row on the cursor's row.
    await r.over(10.25, 6.25);
    expect(r.states.at(-1)?.paste).toEqual({ turn: 0, mirror: null, to: [20 - 3, -1 - 2, 12 - 1] });
    await r.click(10.25, 6.25);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]![1]['world']).toBe('yard');
    expect(r.command()).toEqual({ v: VOXEL_EDIT_VERSION, grid: 0, kind: 'copy', min: [4, -3, 8], max: [11, 3, 10], to: [17, -3, 11] });
    // The paste stays for another click; the box is now the one pasted.
    expect(r.states.at(-1)?.paste).not.toBeNull();
    expect(r.states.at(-1)?.box).toEqual({ grid: 0, size: '4.0 × 3.5 × 1.5 m' });
    await r.click(20.25, 6.25);
    expect(r.sent).toHaveLength(2);
    expect(r.command(1).to).toEqual([37, -3, 11]);
  });

  it('R turns and M mirrors the paste: the click sends them, the ghost turned with them', async () => {
    const r = rig(flat);
    r.tool.arm(arm());
    await r.drag(2.25, 4.25, 5.75, 5.25);
    r.key('c', true);
    r.key('v', true);
    expect(r.key('r')).toBe(true);
    expect(r.key('m')).toBe(true);
    await r.over(10.25, 6.25);
    // Turned, the 8 × 3 box is 3 along x and 8 along z: its middle on the cursor's column.
    expect(r.states.at(-1)?.paste).toEqual({ turn: 1, mirror: 'x', to: [20 - 1, -3, 12 - 3] });
    await r.click(10.25, 6.25);
    expect(r.command()).toEqual({ v: VOXEL_EDIT_VERSION, grid: 0, kind: 'copy', min: [4, -3, 8], max: [11, 3, 10], to: [19, -3, 9], turn: 1, mirror: 'x' });
    // Three more turns and the mirror off again: the plain copy.
    for (let i = 0; i < 3; i++) r.key('r');
    r.key('m');
    await r.click(10.25, 6.25);
    expect(r.command(1)).toEqual({ v: VOXEL_EDIT_VERSION, grid: 0, kind: 'copy', min: [4, -3, 8], max: [11, 3, 10], to: [17, -3, 11] });
    // R and M are not the rail's without a paste in hand.
    r.tool.cancel();
    expect(r.key('r')).toBe(false);
    expect(r.key('m')).toBe(false);
  });

  it('Cut then Paste sends one copy with move, and lets the held box go (its cells are left air); skip air goes with the panel', async () => {
    const r = rig(flat);
    r.tool.arm(arm());
    await r.drag(2.25, 4.25, 5.75, 5.25);
    expect(r.key('x', true)).toBe(true);
    expect(r.states.at(-1)?.held).toEqual({ grid: 0, size: '4.0 × 3.5 × 1.5 m', move: true });
    r.key('v', true);
    // The panel's switch, armed again while the paste is in hand.
    r.tool.arm(arm({ select: { reach: { depthM: 1, heightM: 2 }, skipAir: true, grids: { 7: 'house-1' } } }));
    await r.click(10.25, 6.25);
    expect(r.sent).toHaveLength(1);
    expect(r.command()).toEqual({ v: VOXEL_EDIT_VERSION, grid: 0, kind: 'copy', min: [4, -3, 8], max: [11, 3, 10], to: [17, -3, 11], move: true, skipAir: true });
    expect(r.states.at(-1)?.held).toBeNull();
    expect(r.states.at(-1)?.paste).toBeNull();
    // Nothing left to paste: said, nothing sent.
    expect(r.key('v', true)).toBe(false);
    expect(r.refused.at(-1)).toMatch(/Nothing to paste/);
    await r.click(10.25, 6.25);
    expect(r.sent).toHaveLength(1);
  });

  it('on a structure\'s grid the box and the paste are that grid\'s; a paste on the world is refused, nothing sent', async () => {
    let grid = 7;
    const wall: Pick = (x) => ({ world: 'yard', grid, t: 20, cell: [Math.floor(x / 40), 3, 1], normal: [0, 0, -1], record: 77 });
    const r = rig(wall);
    r.tool.arm(arm());
    r.tool.pointerMove({ clientX: 205, clientY: 300 } as unknown as PointerEvent);
    await flush();
    expect(r.tool.pointerDown({ clientX: 205, clientY: 300, button: 0, altKey: false } as unknown as PointerEvent)).toBe('capture');
    r.tool.pointerMove({ clientX: 290, clientY: 300 } as unknown as PointerEvent);
    await flush();
    r.tool.pointerUp({ clientX: 290, clientY: 300 } as unknown as PointerEvent);
    expect(r.states.at(-1)?.box?.grid).toBe(7);
    r.key('c', true);
    r.key('v', true);
    // On the world's ground: not the box's grid.
    grid = 0;
    r.tool.pointerMove({ clientX: 420, clientY: 300 } as unknown as PointerEvent);
    await flush();
    expect(r.states.at(-1)?.paste?.to).toBeNull();
    r.tool.pointerDown({ clientX: 420, clientY: 300, button: 0, altKey: false } as unknown as PointerEvent);
    expect(r.sent).toHaveLength(0);
    expect(r.refused.at(-1)).toMatch(/same structure/);
    // Back on the house: the paste goes to its grid.
    grid = 7;
    r.tool.pointerMove({ clientX: 420, clientY: 300 } as unknown as PointerEvent);
    await flush();
    r.tool.pointerDown({ clientX: 420, clientY: 300, button: 0, altKey: false } as unknown as PointerEvent);
    await flush();
    expect(r.sent).toHaveLength(1);
    expect(r.command().grid).toBe(7);
    // A grid of no structure in the scene (or another world) is not the rail's: the press is the view's.
    grid = 9;
    r.tool.cancel();
    r.tool.pointerMove({ clientX: 420, clientY: 300 } as unknown as PointerEvent);
    await flush();
    expect(r.tool.pointerDown({ clientX: 420, clientY: 300, button: 0, altKey: false } as unknown as PointerEvent)).toBeNull();
  });

  it('Copy with no box is said and sends nothing; Esc drops a drag, then the paste, then the box; a refused paste is said', async () => {
    const r = rig(flat);
    r.tool.arm(arm());
    expect(r.key('c', true)).toBe(false);
    expect(r.refused.at(-1)).toMatch(/needs a box/);
    // A drag dropped by Esc leaves no box.
    await r.over(2.25, 4.25);
    r.tool.pointerDown({ clientX: 0, clientY: 0, button: 0, altKey: false } as unknown as PointerEvent);
    expect(r.tool.cancel()).toBe(true);
    expect(r.states.at(-1)?.box).toBeNull();
    await r.drag(2.25, 4.25, 5.75, 5.25);
    r.key('c', true);
    r.key('v', true);
    expect(r.tool.cancel()).toBe(true);
    expect(r.states.at(-1)?.paste).toBeNull();
    expect(r.states.at(-1)?.held).not.toBeNull();
    expect(r.tool.cancel()).toBe(true);
    expect(r.states.at(-1)?.box).toBeNull();
    expect(r.tool.cancel()).toBe(false);
    // A paste the backend refuses (past the work bound) is said on the status line.
    r.setAnswer({ ok: false, code: 'over_budget', message: 'the stroke can touch more than 341 chunks' });
    r.key('v', true);
    await r.click(10.25, 6.25);
    await flush();
    expect(r.sent).toHaveLength(1);
    expect(r.refused.at(-1)).toMatch(/Paste: the stroke can touch more than 341 chunks/);
    // In Navigate the rail takes no press.
    r.tool.arm(arm({ navigate: true }));
    await r.over(2.25, 4.25);
    expect(r.tool.pointerDown({ clientX: 0, clientY: 0, button: 0, altKey: false } as unknown as PointerEvent)).toBeNull();
    expect(r.sent).toHaveLength(1);
  });
});
