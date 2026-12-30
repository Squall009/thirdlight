/**
 * A view's gas as the march takes it, against the voxel package's real
 * derive, join and draw batcher: a world without gas makes no window and the
 * march is not in the post stack; a chunk with gas makes the window and the
 * march takes the view, with no mesh in the scene; a gas-only change gives the
 * chunk its new part alone; the eye's run follows the camera into a bank
 * (closed-in gas included); the density overlay is a switch; a record's
 * change reaches the march's slot looks through the table; `?voxelGas=off`
 * makes nothing; what the view made is let go with it.
 */
import * as THREE from 'three';
import { VOXEL_MATERIAL_LIMITS } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';
import {
  ALL_DERIVED_PARTS,
  buildApron,
  ChunkDrawBatcher,
  chunkGrid,
  createWorldStore,
  DERIVED_PART,
  deriveSectionsWithApron,
  FloatingOrigin,
  jobRadius,
  joinSectionsForDraw,
  MATERIAL_BITS,
  PLACEHOLDER_RULES,
  SHADER_BORDER_CELLS,
  SHADER_READ_DEPTH_CELLS,
  shaderGridSide,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WETNESS_MAX,
  type ChunkDrawBatch,
  type JoinedDraw,
  type PaletteStore,
  type StreamEvent,
} from '@thirdlight/voxel';

import { DEFAULT_LIGHTING_TIER, LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';
import { eyesAt, moveEye } from './eyes-fixture';
import { fogWindowTexel, FOG_WINDOW_STEP_TEXELS } from './fog-density-window';
import { FogMarch } from './fog-march';
import { applyChunkDrawBatch } from './voxel-batch-stage';
import { VoxelChunkView, voxelStandInLook } from './voxel-chunk-view';
import { voxelRecordLooks, type VoxelLookRecord } from './voxel-material-looks';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { createVoxelSurface, type VoxelSurface } from './voxel-surface';
import { VoxelWorldDraws } from './voxel-world-draws';
import { voxelGasFromUrl } from './voxel-surface-path';

const grid = chunkGrid(32);
const R = jobRadius(PLACEHOLDER_RULES);
const SECTION = 16;
const MIST = 31;
const SMOKE = 32;

const RECORDS: VoxelLookRecord[] = [
  { materialId: 'mist', shader: 'standard', params: {}, voxel: { id: MIST, use: 'gas' as const, gas: { color: '#808080', density: 0.5 } } },
  { materialId: 'smoke', shader: 'standard', params: {}, voxel: { id: SMOKE, use: 'gas' as const } },
  { materialId: 'rock', shader: 'standard', params: { color: '#404040' }, voxel: { id: 2, use: 'terrain' as const } },
];

function renderer(): VoxelGridRenderer {
  return { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined };
}

/** Flat ground to y 3 over two chunks in x, and one above the first. */
function world(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = 0; x < 64; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  return s;
}

function gas(s: PaletteStore, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, shape = 15, material = MIST): void {
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) s.setVoxel(x, y, z, shape === 0 ? { material: 0, role: 0, shape: 0, wetness: 0 } : { material, role: VOXEL_ROLE.gas, shape, wetness: 0 });
}

function joined(s: PaletteStore, cx: number, cy: number, cz: number, cells: Uint16Array): JoinedDraw {
  const n = grid.edge / SECTION;
  const ids = Array.from({ length: n * n * n }, (_, i) => i);
  const results = deriveSectionsWithApron(grid, PLACEHOLDER_RULES, buildApron(s, cx, cy, cz, R), (out) => s.exportChunk(cx, cy, cz, out), SECTION, ids);
  return joinSectionsForDraw(grid.edge, SECTION, results.map((r) => r.assembly), cells);
}

/** A view fed by the real draw batcher from `s`; `emit` announces a chunk's change and applies its batch. */
function setup(s: PaletteStore, opts: { gas?: boolean } = {}): { view: VoxelChunkView; surface: VoxelSurface; batches: ChunkDrawBatch[]; parts: Map<string, number>; emit: (cx: number, cy: number, cz: number, parts?: number) => void } {
  const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelRecordLooks(RECORDS, voxelStandInLook), blendMetres: 0.25 });
  const origin = new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } });
  const view = new VoxelChunkView({ grid, origin, surface, renderer: renderer(), ...(opts.gas === undefined ? {} : { gas: opts.gas }) });
  const listeners: Array<(e: StreamEvent) => void> = [];
  const parts = new Map<string, number>();
  const feed = {
    grid,
    on: (l: (e: StreamEvent) => void) => void listeners.push(l),
    joinedChunk: (cx: number, cy: number, cz: number, _times: unknown, cells: Uint16Array) => joined(s, cx, cy, cz, cells),
    setPart: (cx: number, cy: number, cz: number, part: string, bytes: number) => {
      parts.set(`${cx},${cy},${cz}:${part}`, bytes);
      return true;
    },
  };
  const batches: ChunkDrawBatch[] = [];
  let flush: () => void = () => {};
  const batcher = new ChunkDrawBatcher('w', feed, SECTION, (b) => {
    batches.push(b);
    const done = applyChunkDrawBatch(view, b);
    batcher.drawn(done.chunkBytes, done.coarseBytes);
  }, { schedule: (f) => (flush = f), inPlace: true });
  const emit = (cx: number, cy: number, cz: number, changed = ALL_DERIVED_PARTS): void => {
    const whole = changed === ALL_DERIVED_PARTS;
    listeners.forEach((l) => l({ type: 'chunk', cx, cy, cz, shaderOnly: !whole, reliefOnly: false, parts: changed, changed, within: { minX: 0, minY: 0, minZ: 0, maxX: 31, maxY: 31, maxZ: 31 }, surfaces: new Map() }));
    flush();
  };
  return { view, surface, batches, parts, emit };
}

/** Every object of the view named for gas (the hull and the eye's layer were; the march draws none). */
const gasObjects = (root: THREE.Object3D): THREE.Object3D[] => {
  const out: THREE.Object3D[] = [];
  root.traverse((o) => void (o.name.startsWith('voxel gas') && out.push(o)));
  return out;
};

const SHAPE = LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].fog;

/** The view's window frame round a point (metres) with the page's clock absent: every touched chunk read. */
function frame(view: VoxelChunkView, x: number, y: number, z: number): void {
  view.gases.windowFrame(renderer(), eyesAt([x, y, z]), SHAPE);
}

/** A march watching `view` alone. */
function marchOf(view: VoxelChunkView): FogMarch {
  const m = new FogMarch(() => SHAPE);
  m.watch(() => [view.gases]);
  return m;
}

/** A camera at a point of the view's metres, looking along −z. */
function cameraAt(x: number, y: number, z: number): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000);
  c.position.set(x, y, z);
  c.updateMatrixWorld(true);
  return c;
}

describe('a view\'s gas for the march', () => {
  it('makes no window and keeps the march out of the post stack for a world without gas', () => {
    const s = world();
    const { view, emit } = setup(s);
    emit(0, 0, 0);
    frame(view, 4, 3, 4);
    expect(view.has(0, 0, 0)).toBe(true);
    expect(view.gases.window).toBeNull();
    const march = marchOf(view);
    expect([march.included, march.current()]).toEqual([false, null]);
    expect(gasObjects(view.root)).toEqual([]);
    view.gases.frame(cameraAt(4, 3, 4));
    expect(view.gases.eyeRun).toBeNull();
    march.dispose();
    view.dispose();
  });

  it('a chunk with gas makes the window and the march takes the view: no mesh in the scene, the chunk\'s bytes as without gas, the slots\' looks from the table', () => {
    const s = world();
    const { view, surface, parts, emit } = setup(s);
    emit(0, 0, 0);
    const dry = parts.get('0,0,0:mesh')!;
    // A bank on the ground: 6 × 6 columns, three cells deep with a soft top (15, 11, 4).
    gas(s, 4, 9, 4, 4, 4, 9, 15);
    gas(s, 4, 9, 5, 5, 4, 9, 11);
    gas(s, 4, 9, 6, 6, 4, 9, 4);
    emit(0, 0, 0);
    expect(gasObjects(view.root)).toEqual([]);
    expect(parts.get('0,0,0:mesh')).toBe(dry);
    const march = marchOf(view);
    // Not before the window's first frame (no texture to read yet).
    expect(march.included).toBe(false);
    frame(view, 4, 3, 4);
    expect(view.gases.window).not.toBeNull();
    expect(march.current()).toBe(view.gases);
    expect(march.stage().key).toBe(`${SHAPE.marchSteps}/${SHAPE.marchScale}/${SHAPE.sunSamples}/${SHAPE.lampStride}`);
    // The march's frame: its window's texture and uniforms, the mist's look in its slot.
    march.update(cameraAt(1, 3, 1), [0, -1, 0]);
    expect(march.u.active.value).toBe(1);
    const w = view.gases.window!;
    expect(w.slotMaterials[1]).toBe(MIST);
    const look = (march.u.looks.array as THREE.Vector4[])[1]!;
    expect(look.w).toBe(0.5);
    expect(look.x).toBeCloseTo(new THREE.Color().setHex(0x808080).r, 6);
    expect((march.u.lights.array as THREE.Vector4[])[1]!.toArray()).toEqual([VOXEL_MATERIAL_LIMITS.gasLitDefault, 0, 0, 0]);
    // Where gas may be: the chunk met with the window, in the view's metres.
    const b = w.gasBounds();
    expect([b.lo[0], b.hi[0]]).toEqual([0, 16]);
    // The sun overhead in the view's frame.
    expect((march.u.sunDir.value as THREE.Vector3).toArray().map((v) => Math.round(v))).toEqual([0, 1, 0]);
    // A gas no record names shows by the defaults.
    for (const id of [SMOKE, 77]) {
      expect(surface.tableEntry(id).gas.slice(0, 3), `material ${id}`).toEqual([1, 1, 1]);
      expect(surface.tableEntry(id).gas[3], `material ${id}`).toBeCloseTo(VOXEL_MATERIAL_LIMITS.gasDensityDefault, 6);
    }
    // Held for a GPU measurement: the stage stays, its body is skipped.
    march.hidden = true;
    march.update(cameraAt(1, 3, 1), null);
    expect(march.u.active.value).toBe(0);
    march.dispose();
    view.dispose();
  });

  it('gives a chunk its new gas part alone when only the gas changed: the surface mesh is the same object, no grid is uploaded; all of it erased lets the window go', () => {
    const s = world();
    const { view, batches, emit } = setup(s);
    gas(s, 4, 9, 4, 5, 4, 9);
    emit(0, 0, 0);
    frame(view, 4, 3, 4);
    const surfaceMesh = view.root.getObjectByName('voxel-chunk 0,0,0')!.children[0] as THREE.Mesh;
    const geometry = surfaceMesh.geometry;
    const [builds, shaders] = [view.meshBuilds, view.shaderSets];
    const reads = view.gases.window!.stats.chunkReads;
    // Half of it erased: a change only between gas and air.
    gas(s, 4, 6, 4, 5, 4, 9, 0);
    emit(0, 0, 0, DERIVED_PART.gas);
    expect(batches.at(-1)!.chunks.map((c) => c.kind)).toEqual(['gas']);
    expect([view.meshBuilds, view.shaderSets, view.gases.sets]).toEqual([builds, shaders, 1]);
    frame(view, 4, 3, 4);
    expect(view.gases.window!.stats.chunkReads).toBe(reads + 1);
    expect(view.root.getObjectByName('voxel-chunk 0,0,0')!.children).toContain(surfaceMesh);
    expect(surfaceMesh.geometry).toBe(geometry);
    // All of it erased: the chunk stays drawn, the window reads it once more and goes; the march leaves the stack.
    gas(s, 7, 9, 4, 5, 4, 9, 0);
    emit(0, 0, 0, DERIVED_PART.gas);
    frame(view, 4, 3, 4);
    expect(view.gases.window).toBeNull();
    expect(marchOf(view).included).toBe(false);
    expect(view.has(0, 0, 0)).toBe(true);
    view.dispose();
  });

  it('follows the camera into a bank: the eye\'s run joined across sections and chunks, none while outside or once erased', () => {
    const s = world();
    const { view, emit } = setup(s);
    // A column of mist from the ground through the section border (y 16) and the chunk's top (y 32) to y 39.
    gas(s, 4, 9, 4, 39, 4, 9, 15);
    gas(s, 4, 9, 38, 39, 4, 9, 5);
    emit(0, 0, 0);
    emit(0, 1, 0);
    expect(view.gases.runAt(5, 20, 5)).toEqual({ y0: 4, y1: 40, material: MIST, density: (34 * 15 + 2 * 5) / (36 * 15) });
    expect(view.gases.runAt(5, 3, 5)).toBeNull();
    expect(view.gases.runAt(12, 20, 5)).toBeNull();
    view.gases.frame(cameraAt(2.6, 4, 2.6));
    expect(view.gases.eyeRun).toMatchObject({ y0: 4, y1: 40 });
    for (const p of [[2.6, 20.1, 2.6], [1.9, 4, 2.6], [2.6, 1, 2.6]] as const) {
      view.gases.frame(cameraAt(p[0], p[1], p[2]));
      expect(view.gases.eyeRun, p.join(',')).toBeNull();
    }
    view.gases.frame(cameraAt(2.6, 4, 2.6));
    expect(view.gases.eyeRun).not.toBeNull();
    gas(s, 4, 9, 4, 39, 4, 9, 0);
    emit(0, 0, 0, DERIVED_PART.gas);
    emit(0, 1, 0, DERIVED_PART.gas);
    view.gases.frame(cameraAt(2.6, 4, 2.6));
    expect(view.gases.eyeRun).toBeNull();
    view.dispose();
  });

  it('holds a bank on the ground for an eye far above it (an editor camera 25 m up): the window\'s height placed over the gas, not on the eye', () => {
    // Each tier's window shape: its height in metres is what an eye far above a bank is tested against.
    for (const tier of ['low', 'medium', 'high'] as const) {
      const shape = LIGHTING_TIER_SETTINGS[tier].fog;
      const s = world();
      const { view, emit } = setup(s);
      // A bank on the ground, 2 m to 3.5 m up (cells 4 to 6), its chunk drawn; the chunks over it hold none.
      gas(s, 4, 9, 4, 6, 4, 9, 15);
      emit(0, 0, 0);
      emit(0, 1, 0);
      emit(0, 2, 0);
      const tall = shape.windowCells[1] * shape.windowCellM;
      for (const eyeY of [3, 25, 28, tall + 12]) {
        view.gases.windowFrame(renderer(), eyesAt([4, eyeY, 4]), shape);
        const w = view.gases.window!;
        const lo = (w.box.value as THREE.Vector4).y;
        const at = `${tier}, eye ${eyeY} m`;
        // The bank's cells lie inside the window, a texel in from its floor and its ceiling (the edge fade's).
        expect(lo, at).toBeLessThanOrEqual(2 - w.texelM);
        expect(lo + tall, at).toBeGreaterThanOrEqual(3.5 + w.texelM);
        const phase = (w.phase.value as THREE.Vector4).toArray();
        expect(fogWindowTexel([4.25, 2.75, 4.25], [(w.box.value as THREE.Vector4).x, lo, (w.box.value as THREE.Vector4).z], phase, w.texelM, w.size), at).not.toBeNull();
        // Where a march looks for gas: the bank's chunk met with the window, the bank's height inside it.
        const b = w.gasBounds();
        expect(b.lo[1], at).toBeLessThanOrEqual(2);
        expect(b.hi[1], at).toBeGreaterThanOrEqual(3.5);
      }
      // Near the ground the window still follows the eye (centred on it, as before).
      view.gases.windowFrame(renderer(), eyesAt([4, 3, 4]), shape);
      const lo = (view.gases.window!.box.value as THREE.Vector4).y;
      expect(Math.abs(lo + tall / 2 - 3)).toBeLessThanOrEqual(FOG_WINDOW_STEP_TEXELS * shape.windowCellM);
      view.dispose();
    }
  });

  it('takes gas written into a chunk that was drawn empty (all air: a fog body\'s top over flat ground) by a gas-only change', () => {
    const s = world();
    const { view, emit } = setup(s);
    // The chunk over the ground holds only air: drawn, and the view keeps nothing of it.
    emit(0, 0, 0);
    emit(0, 1, 0);
    // A fog body's top: gas from the ground (y 4, in the chunk below) up through the upper chunk's floor (y 32, 33).
    gas(s, 4, 9, 4, 33, 4, 9, 6);
    emit(0, 0, 0, DERIVED_PART.gas);
    emit(0, 1, 0, DERIVED_PART.gas);
    frame(view, 4, 20, 4);
    expect(view.gases.window?.gasChunks).toBe(2);
    expect([...view.gases.window!.known()].map((c) => c.join(',')).sort()).toEqual(['0,0,0', '0,1,0']);
    expect(view.gases.runAt(5, 33, 5)).toMatchObject({ y0: 4, y1: 34 });
    view.dispose();
  });

  it('keeps the runs of gas with no face to draw (closed in): the window holds it, an eye inside it is in fog', () => {
    const s = world();
    const { view, emit } = setup(s);
    // A sealed chamber in the ground, full of smoke.
    gas(s, 10, 13, 1, 2, 10, 13, 15, SMOKE);
    emit(0, 0, 0);
    frame(view, 5.6, 0.9, 5.6);
    expect(view.gases.window?.gasChunks).toBe(1);
    view.gases.frame(cameraAt(5.6, 0.9, 5.6));
    expect(view.gases.eyeRun).toEqual({ y0: 1, y1: 3, material: SMOKE, density: 1 });
    view.dispose();
  });

  it('has a window round each player who is far from the others: the march draws each picture with its own, the far fog begins where that one ends', () => {
    const s = world();
    const { view, emit } = setup(s);
    gas(s, 4, 9, 4, 6, 4, 9, 15);
    emit(0, 0, 0);
    const [a, b] = eyesAt([4, 3, 4], [6, 3, 4]);
    const both = (): void => view.gases.windowFrame(renderer(), [a!, b!], SHAPE);
    both();
    expect(view.gases.windowOf(b!)).toBe(view.gases.window);
    moveEye(b!, 400, 3, 4);
    both();
    const own = view.gases.windowOf(b!)!;
    expect(own).not.toBe(view.gases.window);
    const middle = (camera: THREE.Camera): number => {
      const { lo, hi } = view.gases.windowBox(camera)!;
      return (lo[0] + hi[0]) / 2;
    };
    const step = FOG_WINDOW_STEP_TEXELS * SHAPE.windowCellM;
    expect(Math.abs(middle(a!) - 4)).toBeLessThanOrEqual(step);
    expect(Math.abs(middle(b!) - 400)).toBeLessThanOrEqual(step);
    const march = marchOf(view);
    const read = march as unknown as { windowTex: { value: THREE.Texture } };
    for (const [camera, w] of [[b!, own], [a!, view.gases.window!]] as const) {
      march.update(camera, null);
      expect([read.windowTex.value, (march.u.boxMin.value as THREE.Vector3).x]).toEqual([w.texture, (w.box.value as THREE.Vector4).x]);
    }
    // A chunk whose gas is gone is read again by both.
    gas(s, 4, 9, 4, 6, 4, 9, 0);
    emit(0, 0, 0, DERIVED_PART.gas);
    both();
    expect(view.gases.window).toBeNull();
    view.dispose();
  });

  it('switches the density overlay with no window or program made again', () => {
    const s = world();
    const { view, emit } = setup(s);
    gas(s, 4, 9, 4, 9, 4, 9);
    emit(0, 0, 0);
    frame(view, 4, 3, 4);
    const march = marchOf(view);
    const window = view.gases.window;
    const key = march.stage().key;
    view.gases.setOverlay(true);
    march.update(cameraAt(1, 3, 1), null);
    expect([view.gases.overlay, march.u.overlay.value, view.gases.window, march.stage().key]).toEqual([true, 1, window, key]);
    view.gases.setOverlay(false);
    march.update(cameraAt(1, 3, 1), null);
    expect([view.gases.overlay, march.u.overlay.value]).toEqual([false, 0]);
    march.dispose();
    view.dispose();
  });

  it('makes nothing where the page asks for no gas (a cost comparison), and lets go of the window with the view', () => {
    expect([voxelGasFromUrl(''), voxelGasFromUrl('?voxelGas=off'), voxelGasFromUrl('?voxelGas=1')]).toEqual([true, false, true]);
    const s = world();
    gas(s, 4, 9, 4, 9, 4, 9);
    const off = setup(s, { gas: false });
    off.emit(0, 0, 0);
    frame(off.view, 2.6, 3, 2.6);
    expect(off.view.gases.window).toBeNull();
    expect(marchOf(off.view).included).toBe(false);
    off.view.gases.frame(cameraAt(2.6, 3, 2.6));
    expect(off.view.gases.eyeRun).toBeNull();
    off.view.dispose();

    const { view, emit } = setup(s);
    emit(0, 0, 0);
    frame(view, 2.6, 3, 2.6);
    const texture = view.gases.window!.texture!;
    let disposed = 0;
    texture.addEventListener('dispose', () => disposed++);
    view.dispose();
    expect([disposed, view.gases.window]).toEqual([1, null]);
  });

  it('feeds gas wherever a game\'s batches are drawn (Play, exports and the Scene view draw through VoxelWorldDraws): the batch\'s gas entry, the overlay for every world, a record\'s change through the table', () => {
    const s = world();
    gas(s, 4, 9, 4, 5, 4, 9);
    const cells = new Uint16Array(shaderGridSide(grid.edge) ** 3);
    const d = joined(s, 0, 0, 0, cells);
    const scene = new THREE.Scene();
    const draws = new VoxelWorldDraws({ materials: RECORDS, scene: () => scene, renderer: () => renderer(), report: () => undefined });
    const batch = (worldName: string): ChunkDrawBatch => ({ world: worldName, edge: grid.edge, chunks: [{ kind: 'draw', cx: 0, cy: 0, cz: 0, ground: d.ground, base: d.base, instances: d.instances, solid: d.solid, ...(d.solid < 0 ? { cells: cells.slice() } : {}), gas: d.gas! }], swaps: [], sentAt: 0, joinMs: 0 });
    draws.receive(batch('w'));
    const stats = (name: string) => draws.stats().worlds[name]!.gas;
    // No eye on this page: no window frame ran.
    expect(stats('w')).toEqual({ eyeInside: false, overlay: false, window: null });
    expect(gasObjects(scene)).toEqual([]);
    // The overlay reaches the worlds drawn now and one drawn later.
    draws.setGasOverlay(true);
    expect(stats('w').overlay).toBe(true);
    draws.receive(batch('v'));
    expect(stats('v')).toEqual({ eyeInside: false, overlay: true, window: null });
    draws.setGasOverlay(false);
    expect([stats('w').overlay, stats('v').overlay]).toEqual([false, false]);
    // A record's change (the mist made denser and red) reaches the look the march reads, with no part read again.
    draws.setMaterials([{ materialId: 'mist', shader: 'standard', params: {}, voxel: { id: MIST, use: 'gas', gas: { color: '#ff0000', density: 3, noiseMetres: 4 } } }]);
    const view = (draws as unknown as { worlds: Map<string, { view: VoxelChunkView }> }).worlds.get('w')!.view;
    const look = view.gases.gasLook(MIST);
    expect([look.colour[0], look.colour[1], look.perMetre, look.noiseMetres]).toEqual([1, 0, 3, 4]);
    draws.dispose();
  });
});
