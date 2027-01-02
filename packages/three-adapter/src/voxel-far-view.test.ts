/**
 * The far view's draws at the program boundary: brick nodes go into brick
 * groups (an instanced box a node over its bricks' boxes, each brick's
 * distances and baked samples uploaded into a region of the shared atlas,
 * each node's brick table into a page), their program walks the node's
 * bricks and writes its own depth on WebGPU (WGSL) and WebGL 2 (GLSL)
 * alike, a node that comes back as a mesh (the fallback) leaves its brick
 * group and gives its regions and page back, removals free the groups, and
 * the half-resolution march moves the brick draws into its own pass.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { bakeFarBrick, FAR_GLOW_MATERIALS, FAR_PALETTE_WORDS, mipNodeKey, chunkGrid, NEAR_LEVEL_NONE, createWorldStore, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, FAR_BRICK_BAKED_BYTES, FAR_BRICK_GPU_BYTES, FAR_BRICK_SAMPLE_BYTES, FAR_BRICK_TABLE_GPU_BYTES, farBricksGpuBytes, FAR_VERTEX_BYTES, farBricksFromFaces, farNodeMarchedBox, FloatingOrigin, MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, SHAPE_FULL, VOXEL_ROLE, VOXEL_SIZE_M, WETNESS_MAX, type FarNodeDraw } from '@thirdlight/voxel';

import { CULLED_COPIES_ATTRIBUTE, CULLED_COPIES_KEY, type CulledCopies } from './attribute-instancing';
import { OccludeeRegistry } from './occludees';
import { COPY_BOX_FLOAT } from './occlusion-instances-rule';
import { collectingDraws } from './node-builds';
import { pyramidPathWanted, TwoPassFrame } from './occlusion-passes';
import { ownPassOf } from './own-target-draw';
import { drawInPart } from './picture-part';
import type { WarmDraw } from './program-warmer';
import { ProjectedDecals } from './projected-decals';
import { createSceneFog } from './height-fog';
import { fragmentWgslOf, glslRenderer, litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { voxelStandInLook } from './voxel-chunk-view';
import { FAR_NODE_ATTRIBUTE } from './voxel-far-bricks';
import { FAR_NODE_FLOATS, FAR_NODE_HI_FLOAT, FAR_NODE_LO_FLOAT, FAR_NODE_PAGE_FLOAT, unpackFarBoxCorner } from './voxel-far-cull';
import { VoxelFarView, type VoxelFarViewOptions } from './voxel-far-mesh';
import { FAR_TRIM_REST_FRAMES } from './voxel-far-trim';
import type { VoxelSlotValues } from './voxel-material-pool';
import type { VoxelGridRenderer, VoxelShaderGrids } from './voxel-grid-store';
import { createVoxelSurface } from './voxel-surface';
import { FarBrickAtlas } from './voxel-far-bricks';
import { BEHIND_NEAR_NAME } from './voxel-far-common';
import { FAR_PAGES_MAX } from './voxel-far-brick-field';
import { FAR_VIS_CELL_FROM, FAR_VIS_CELL_SPAN, FAR_VIS_CELL_STEPS, farHitBrick, farHitBrickOf, packFarVisibility, unpackFarVisibility } from './voxel-far-visibility';
import { FAR_GLOW_TABLE_BYTES } from './voxel-far-glow';
import { farProvisionalPalette, type FarLooks } from './voxel-far-palette';
import { installMotionVectors, motionFrameBegins, motionVectorOutput, MOTION_TARGET } from './motion-vectors';
import { INSTANCE_CULLER_KEY } from './attribute-instancing';
import { mrt, output } from 'three/tsl';
import { residentBytes } from '@thirdlight/shared';

const grid = chunkGrid(32);

/** Its uploads region by region (`uploads`), however many of them one write sends together (`writes`). */
type Recorder = VoxelGridRenderer & { uploads: Array<{ at: THREE.Vector3; bytes: Uint8Array }>; writes: number };

/** One write as the regions it holds (9³ samples each; a page's box is one region). */
function record(r: Recorder, at: THREE.Vector3, bytes: Uint8Array, w: number, h: number, d: number): void {
  r.writes++;
  const S = Math.cbrt(DISTANCE_BRICK_SAMPLES);
  const t = bytes.length / (w * h * d);
  if (w % S !== 0 || h % S !== 0 || d % S !== 0) return void r.uploads.push({ at, bytes: bytes.slice() });
  for (let oz = 0; oz < d; oz += S) for (let oy = 0; oy < h; oy += S) for (let ox = 0; ox < w; ox += S) {
    const out = new Uint8Array(S ** 3 * t);
    for (let z = 0; z < S; z++) for (let y = 0; y < S; y++) {
      const from = (((oz + z) * h + oy + y) * w + ox) * t;
      out.set(bytes.subarray(from, from + S * t), (z * S + y) * S * t);
    }
    r.uploads.push({ at: at.clone().add(new THREE.Vector3(ox, oy, oz)), bytes: out });
  }
}

/** A WebGL 2-like uploader that records each region's upload (three's copy into the atlas). */
function recorder(): Recorder {
  const r: Recorder = {
    uploads: [],
    writes: 0,
    backend: {
      isWebGLBackend: true,
      get: () => ({}),
      copyTextureToTexture: (src, _dst, _r, at) => {
        const image = src.image as { data: Uint8Array; width: number; height: number; depth: number };
        record(r, at.clone(), image.data, image.width, image.height, image.depth);
      },
    },
    initTexture: () => undefined,
    copyTextureToTexture: () => undefined,
  };
  return r;
}

/** A WebGPU-like uploader (the far view takes the visibility pass there): each region's write through the device's queue. */
function gpuRecorder(): Recorder {
  const r = recorder();
  const writeTexture = (dst: { origin: { x: number; y: number; z: number } }, bytes: Uint8Array, _layout: unknown, size: { width: number; height: number; depthOrArrayLayers: number }): void =>
    record(r, new THREE.Vector3(dst.origin.x, dst.origin.y, dst.origin.z), bytes, size.width, size.height, size.depthOrArrayLayers);
  return Object.assign(r, { backend: { isWebGPUBackend: true, device: { queue: { writeTexture } }, get: () => ({ texture: {} }), copyTextureToTexture: () => undefined } as VoxelGridRenderer['backend'] });
}

function view(renderer: VoxelGridRenderer, looks?: FarLooks, warm?: VoxelFarViewOptions['warm'], fade = false): VoxelFarView {
  const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelStandInLook, blendMetres: 0.25 });
  return new VoxelFarView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, renderer, fade, ...(looks !== undefined ? { looks } : {}), ...(warm !== undefined ? { warm } : {}) });
}

/** Frames of a far field nothing changes in, until its atlas has given back what it does not need. */
function atRest(v: VoxelFarView): void {
  for (let i = 0; i < 2 * FAR_TRIM_REST_FRAMES; i++) v.trimmer.frame(1024 * 1024);
}

/** The far view's palette and its redraw, reached as the GPU read-back would (the read-back itself needs a device). */
interface PaletteHooks {
  palette: { palette: Uint8Array | null; drawnAt: number; busy: boolean; provisionals: number; update: () => Promise<Uint8Array> };
  regions: Map<string, THREE.Vector3[]>;
  refreshPalette(p: unknown): Promise<void>;
}

/** The first palette "read back": every word a flat colour of its own, every word changed (as a first draw marks them). */
function firstPalette(v: VoxelFarView): Uint8Array {
  const h = v as unknown as PaletteHooks;
  const gpu = new Uint8Array(FAR_PALETTE_WORDS * 4).fill(200);
  h.palette.update = async () => {
    h.palette.palette = gpu;
    return new Uint8Array(FAR_PALETTE_WORDS).fill(1);
  };
  return gpu;
}

/** The baked colour uploads (a region's samples, four bytes each) by region, after `from`. */
function colourUploads(r: ReturnType<typeof recorder>, from = 0): Array<{ at: string; bytes: Uint8Array }> {
  return r.uploads.slice(from).filter((u) => u.bytes.length === DISTANCE_BRICK_SAMPLES * FAR_BRICK_BAKED_BYTES).map((u) => ({ at: u.at.toArray().join(), bytes: u.bytes }));
}

/** A level-2 node of flat ground (its top at cell 44 of node row 1) as the far field's bricks (faces from its cells). */
function brickNode(nx: number): FarNodeDraw {
  const s = createWorldStore(grid);
  for (let x = nx * 32 - 4; x < nx * 32 + 36; x++) for (let z = -4; z < 36; z++) for (let y = 28; y < 44; y++) s.setVoxel(x, y, z, { material: 3, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
  return { level: 2, nx, ny: 1, nz: 0, bricks: farBricksFromFaces(grid, s, [nx, 1, 0], 1) };
}

/**
 * Atlas bytes at its first size (4³ regions of 9³ texels): the distances (1 byte), the baked samples and their glows,
 * the three page stores (4³ pages of 4³ texels, 4 bytes: the bricks', their boxes, their baked light's); the baked
 * light's samples take none until a bake is drawn; with the far glow table beside it (made with the atlas).
 */
const ATLAS_BYTES = (4 * DISTANCE_BRICK_SIDE) ** 3 * FAR_BRICK_SAMPLE_BYTES + 3 * (4 * 4) ** 3 * 4 + FAR_GLOW_TABLE_BYTES;

describe('the far view', () => {
  it('draws a brick node as one instanced box over its bricks in the shared atlas, a program walking its brick table with its own depth on both backends, and swaps kinds per node', () => {
    const r = recorder();
    const v = view(r);
    const a = brickNode(0);
    const b = brickNode(1);
    v.apply({ added: [a, b], removed: [] });
    expect(v.draws).toBe(1);
    expect(v.nodes).toBe(2);
    expect(v.bricks).toBe(32);
    expect(v.triangles).toBe(0);
    const mesh = v.root.children[0] as THREE.Mesh;
    const geo = mesh.geometry as THREE.InstancedBufferGeometry;
    expect(geo.instanceCount).toBe(2);
    // The second node starts one node (32 cells of 2 m) along x from the group's corner (a node's floats in one buffer).
    const inst = geo.getAttribute(FAR_NODE_ATTRIBUTE).array as Float32Array;
    expect([inst[0], inst[FAR_NODE_FLOATS], inst[3]]).toEqual([0, 64, 4 * VOXEL_SIZE_M]);
    // The node's box is its stored bricks' union, the lip on its node faces (packed, exactly).
    const box = farNodeMarchedBox(a.bricks!)!;
    expect(unpackFarBoxCorner(inst[FAR_NODE_LO_FLOAT]!)).toEqual(box.lo);
    expect(unpackFarBoxCorner(inst[FAR_NODE_HI_FLOAT]!)).toEqual(box.hi);
    // Each brick's distances, baked samples (four bytes a sample) and glows (a byte) went into one region each; each
    // node's page (two stores) names its 16 stored bricks' regions.
    const sizes = r.uploads.map((u) => u.bytes.length);
    expect(sizes.filter((n) => n === DISTANCE_BRICK_SAMPLES).length).toBe(32);
    expect(sizes.filter((n) => n === DISTANCE_BRICK_SAMPLES * FAR_BRICK_BAKED_BYTES).length).toBe(32);
    const pages = r.uploads.filter((u) => u.bytes.length === 64 * 4);
    expect(pages.length).toBe(4);
    const page = inst.subarray(FAR_NODE_PAGE_FLOAT, FAR_NODE_PAGE_FLOAT + 3);
    const table = pages.find((u) => u.at.x === page[0] && u.at.y === page[1] && u.at.z === page[2] && u.bytes.some((x, i) => i % 4 === 3 && x === 255))!.bytes;
    let stored = 0;
    for (let i = 0; i < 64; i++) if (table[i * 4 + 3] === 255) stored++;
    expect(stored).toBe(16);
    // The atlas, two instances of 16 floats, and the box.
    expect(v.bytes).toBe(ATLAS_BYTES + 2 * FAR_NODE_FLOATS * 4 + 24 * 4 + 36 * 2);
    const scene = litScene();
    scene.add(v.root);
    const wgsl = fragmentWgslOf(wgslRenderer(), scene, mesh);
    expect(wgsl).toContain('frag_depth');
    expect(wgsl).toMatch(/for \(|loop/);
    expect(wgsl).toContain('discard');
    const glsl = fragmentWgslOf(glslRenderer(), scene, mesh);
    expect(glsl).toContain('gl_FragDepth');
    expect(glsl).toContain('discard');
    // The node's own values reach its pixels as they are: a page's place interpolated a hair under its own is another node's page.
    for (const own of ['vFarNodePage', 'vFarNodeCell', 'vFarNodeCorner', 'vFarNodeLo', 'vFarNodeHi']) {
      expect(wgsl).toMatch(new RegExp(`@interpolate\\( ?flat[^)]*\\) ${own} :`));
      expect(glsl).toMatch(new RegExp(`flat +in \\w+ ${own};`));
    }
    // Node b comes back as a mesh (the fallback switched on): it leaves the brick group for a mesh group, between the same two frames.
    const tri: FarNodeDraw = { level: 2, nx: 1, ny: 1, nz: 0, mesh: { vertexCount: 3, vertices: new Uint8Array(3 * FAR_VERTEX_BYTES).map((_, i) => (i % FAR_VERTEX_BYTES === 0 ? 40 + i : 0)), indices: new Uint16Array([0, 1, 2]), skirtTriangles: 0 } };
    v.apply({ added: [tri], removed: [] });
    expect(v.draws).toBe(2);
    expect(v.bricks).toBe(16);
    expect(v.triangles).toBe(1);
    // Its regions and page are given back: a node arriving uploads into them, and the atlas does not grow.
    const c = brickNode(2);
    const before = r.uploads.length;
    v.apply({ added: [c], removed: [] });
    expect(r.uploads.length).toBe(before + 2 * 16 + 2);
    expect(v.bricks).toBe(32);
    expect(v.bytes - ATLAS_BYTES).toBeLessThan(ATLAS_BYTES);
    v.apply({ added: [], removed: [{ level: 2, nx: 0, ny: 1, nz: 0 }, { level: 2, nx: 1, ny: 1, nz: 0 }, { level: 2, nx: 2, ny: 1, nz: 0 }] });
    expect(v.draws).toBe(0);
    expect(v.bricks).toBe(0);
    expect(v.bytes).toBe(ATLAS_BYTES);
    v.dispose();
  });

  it('is culled node by node on the GPU (WebGPU): its nodes are rows of the culled-instance table, tested as world boxes in the far depth, drawn after the pyramid, read through the list; no culler, no change', () => {
    const r = recorder();
    const v = view(r);
    const a = brickNode(0);
    v.apply({ added: [a, brickNode(1)], removed: [] });
    const mesh = v.root.children[0] as THREE.Mesh;
    const scene = litScene();
    const holder = new THREE.Group();
    holder.position.set(10, -4, 6);
    holder.add(v.root);
    scene.add(holder);
    scene.updateMatrixWorld(true);
    // Without a culler (WebGL 2, or the pyramid path off) the draw stays as it was: every node from its own attributes.
    const whole = fragmentWgslOf(wgslRenderer(), scene, mesh);
    mesh.onBeforeRender({} as never, scene, new THREE.PerspectiveCamera(), mesh.geometry, mesh.material as THREE.Material, null as never);
    expect(mesh.geometry.getAttribute(CULLED_COPIES_ATTRIBUTE)).toBeUndefined();
    expect(fragmentWgslOf(glslRenderer(), scene, mesh)).toContain('gl_FragDepth');
    // The two-pass frame draws it in its second pass only, after the pyramid.
    const frame = new TwoPassFrame(wgslRenderer(), new OccludeeRegistry());
    expect(frame.secondPass(mesh)).toBe(true);
    const occ = frame.instances;
    occ.attach(scene);
    const cam = new THREE.PerspectiveCamera(60, 2, 0.5, 400);
    cam.position.set(40, 60, 200);
    cam.lookAt(40, 60, 0);
    cam.updateMatrixWorld(true);
    mesh.onBeforeRender({} as never, scene, cam, mesh.geometry, mesh.material as THREE.Material, null as never);
    expect(mesh.geometry.getAttribute(CULLED_COPIES_ATTRIBUTE), 'adopted at its first draw').toBeDefined();
    // Twelve triangles a node, yet listed: a node's cost is its march.
    occ.update([], cam);
    expect(occ.diagnostics().draws).toBe(1);
    const c = mesh.userData[CULLED_COPIES_KEY] as CulledCopies & { n: number; row: number; firstPass: boolean };
    expect([c.n, c.firstPass]).toEqual([2, false]);
    const table = (occ as unknown as { table: THREE.BufferAttribute }).table.array as Uint32Array;
    const flags = table[c.row * 8 + 3]!;
    expect(flags & 8, 'tested as boxes').toBe(8);
    expect(flags & 16, 'in the far depth').toBe(16);
    // The pool holds each node's 16 floats as drawn, its world box among them: the group's corner + the node's marched box.
    const pool = c.matrices.array as Float32Array;
    const own = mesh.geometry.getAttribute(FAR_NODE_ATTRIBUTE).array as Float32Array;
    expect(Array.from(pool.subarray(c.base * FAR_NODE_FLOATS, (c.base + 2) * FAR_NODE_FLOATS))).toEqual(Array.from(own.subarray(0, 2 * FAR_NODE_FLOATS)));
    const box = farNodeMarchedBox(a.bricks!)!;
    const cellM = 4 * VOXEL_SIZE_M;
    const at = new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld);
    const world = [at.x + box.lo[0] * cellM, at.y + 32 * cellM + box.lo[1] * cellM, at.z + box.lo[2] * cellM, at.x + box.hi[0] * cellM, at.y + 32 * cellM + box.hi[1] * cellM, at.z + box.hi[2] * cellM];
    const got = [0, 1, 2, 4, 5, 6].map((k) => pool[c.base * FAR_NODE_FLOATS + COPY_BOX_FLOAT + k]!);
    got.forEach((g, k) => expect(g).toBeCloseTo(world[k]!, 3));
    // Moved (a floating-origin re-base): the boxes follow, nothing uploaded.
    holder.position.x += 8;
    scene.updateMatrixWorld(true);
    occ.update([], cam);
    expect(pool[c.base * FAR_NODE_FLOATS + COPY_BOX_FLOAT]).toBeCloseTo(world[0]! + 8, 3);
    // The culled program reads the nodes through the list (more storage bindings than the whole draw's) and still marches with its own depth.
    const culled = wgslOf(wgslRenderer(), scene, mesh);
    expect(culled).toMatch(/instanceIndex|instance_index/);
    expect((culled.match(/var<storage/g) ?? []).length).toBeGreaterThan((whole.match(/var<storage/g) ?? []).length);
    expect(culled).toContain('frag_depth');
    // Its fragment stage reads the frame's pyramid before the march (a hidden entry is discarded first); the whole draw's does not.
    const storageIn = (w: string): number => (w.match(/var<storage/g) ?? []).length;
    expect(storageIn(fragmentWgslOf(wgslRenderer(), scene, mesh))).toBeGreaterThan(storageIn(whole));
    // A group made again (a batch's change) lets the culler go and is adopted anew; hidden, it is not listed.
    v.apply({ added: [brickNode(2)], removed: [] });
    occ.update([], cam);
    expect(occ.diagnostics().draws).toBe(0);
    v.setVisible(false);
    const again = v.root.children[0] as THREE.Mesh;
    again.onBeforeRender({} as never, scene, cam, again.geometry, again.material as THREE.Material, null as never);
    occ.update([], cam);
    expect(occ.diagnostics().draws).toBe(0);
    v.setVisible(true);
    occ.update([], cam);
    expect(occ.diagnostics().draws).toBe(1);
    frame.dispose();
    v.dispose();
  });

  it('hides its coarse nodes or its fine ones apart (a GPU measurement by ring); a group made while hidden starts hidden', () => {
    const v = view(recorder());
    v.apply({ added: [brickNode(0)], removed: [] });
    const groups = (): THREE.Mesh[] => [...v.root.children].filter((c): c is THREE.Mesh => c instanceof THREE.Mesh && typeof c.userData['voxelFar'] === 'string');
    expect([v.rings.drawn('coarse'), v.rings.drawn('fine')]).toEqual([true, false]);
    v.rings.hide('fine', true);
    expect(groups().map((m) => m.visible)).toEqual([true]);
    v.rings.hide('coarse', true);
    expect(groups().map((m) => m.visible)).toEqual([false]);
    // A change makes the group again: still hidden, still counted as drawn.
    v.apply({ added: [brickNode(1)], removed: [] });
    expect(groups().map((m) => m.visible)).toEqual([false]);
    expect(v.rings.drawn('coarse')).toBe(true);
    v.rings.hide('coarse', false);
    v.rings.hide('fine', false);
    expect(groups().map((m) => m.visible)).toEqual([true]);
    v.dispose();
  });

  it('leaves nodes the near field hides whole out of the culled draw (kept resident), and back when the cover goes', () => {
    const v = view(recorder());
    v.apply({ added: [brickNode(0), brickNode(1)], removed: [] });
    const mesh = v.root.children[0] as THREE.Mesh;
    const scene = litScene();
    scene.add(v.root);
    scene.updateMatrixWorld(true);
    const frame = new TwoPassFrame(wgslRenderer(), new OccludeeRegistry());
    frame.instances.attach(scene);
    const cam = new THREE.PerspectiveCamera(60, 2, 0.5, 400);
    cam.position.set(64, 60, 200);
    cam.updateMatrixWorld(true);
    mesh.onBeforeRender({} as never, scene, cam, mesh.geometry, mesh.material as THREE.Material, null as never);
    const copies = mesh.userData[CULLED_COPIES_KEY] as CulledCopies & { n: number };
    frame.instances.update([], cam);
    expect(copies.n).toBe(2);
    // The near field hides the far field in the chunks under node 0 (a level-2 node is 4 chunks a side; its box's
    // lip reaches a metre into the chunks either side: x −1 … 4), not under node 1 (x 3 … 8).
    const size = [10, 8, 6] as const;
    const cells = new Uint8Array(size[0] * size[1] * size[2]).map((_, i) => (i % size[0] <= 5 ? 2 : 0));
    v.cover.set({ min: [-1, 0, -1], size, cells, levels: new Uint8Array(cells.length).fill(NEAR_LEVEL_NONE) });
    frame.instances.update([], cam);
    expect(copies.n, 'node 0 left out').toBe(1);
    expect(v.coveredNodes).toBe(1);
    expect(v.nodes, 'still resident and drawn by every other pass').toBe(2);
    // The listed node is node 1 (its corner one node along x): the culler reads it at its own slot.
    const pool = copies.matrices.array as Float32Array;
    const slots = (frame.instances as unknown as { pools: { slots: THREE.BufferAttribute } }).pools.slots.array as Uint32Array;
    expect(pool[(copies.base + slots[copies.base]!) * FAR_NODE_FLOATS]).toBe(64);
    // An edge ring there (the far field drawn behind the near field) is no hiding.
    v.cover.set({ min: [-1, 0, -1], size, cells: cells.map((c) => (c === 2 ? 1 : 0)), levels: new Uint8Array(cells.length).fill(NEAR_LEVEL_NONE) });
    frame.instances.update([], cam);
    expect(copies.n).toBe(2);
    expect(v.coveredNodes).toBe(0);
    frame.dispose();
    v.dispose();
  });

  it('holds a far hit in one visibility texel and reads it back: its brick (its node\'s page and place in the node), its place in the brick to a 4095th of the span, its depth exactly, its entry face, whether its brick is fine; nothing hit reads as none', () => {
    const step = FAR_VIS_CELL_SPAN / FAR_VIS_CELL_STEPS;
    // A page store of the most pages a hit can name (64 × 64 × 64) and the brick's whole span, lip included.
    const dims = [64, 64, 64] as const;
    const brick = (page: [number, number, number], cell: [number, number, number]): number => {
      const b = farHitBrick(page, cell, dims);
      expect(farHitBrickOf(b, dims)).toEqual({ page, cell });
      return b;
    };
    expect(64 ** 3).toBe(FAR_PAGES_MAX);
    const cases = [
      { brick: brick([0, 0, 0], [0, 0, 0]), at: [0, 0, 0], viewZ: -12.5, face: 1 },
      { brick: brick([63, 63, 63], [3, 3, 3]), at: [8, 8, 8], viewZ: -4123.75, face: 6 },
      { brick: brick([17, 0, 40], [0, 3, 1]), at: [FAR_VIS_CELL_FROM, 3.3333, FAR_VIS_CELL_FROM + FAR_VIS_CELL_SPAN], viewZ: -61_000.125, face: 3 },
      { brick: brick([5, 6, 7], [2, 1, 0]), at: [-0.5, 8.5, 4.123], viewZ: -0.75, face: 4 },
      // Fine bricks' hits.
      { brick: brick([62, 1, 63], [1, 0, 3]), at: [8.5, 0, 3], viewZ: -150.5, face: 5, fine: true },
      { brick: brick([1, 2, 3], [3, 2, 1]), at: [1, 2, 3], viewZ: -20, face: 6, fine: true },
    ] as const;
    for (const h of cases) {
      const t = packFarVisibility(h);
      // Every float an integer below 2^24 (exact in a float32) but the depth.
      for (const k of [0, 1, 3]) {
        expect(Number.isInteger(t[k]!)).toBe(true);
        expect(t[k]!).toBeLessThan(2 ** 24);
        expect(Math.fround(t[k]!)).toBe(t[k]);
      }
      const back = unpackFarVisibility(t.map((x) => Math.fround(x)))!;
      expect(back.brick).toBe(h.brick);
      expect(back.face).toBe(h.face);
      expect(back.fine === true).toBe('fine' in h && h.fine);
      expect(back.viewZ).toBe(Math.fround(h.viewZ));
      for (let a = 0; a < 3; a++) expect(Math.abs(back.at[a]! - h.at[a]!)).toBeLessThanOrEqual(step / 2 + 1e-9);
    }
    // A cleared texel (nothing marched there) is no hit.
    expect(unpackFarVisibility([0, 0, 0, 0])).toBeNull();
    expect(() => packFarVisibility({ brick: 0, at: [0, 0, 0], viewZ: -1, face: 0 })).toThrow();
    expect(() => packFarVisibility({ brick: 2 ** 24, at: [0, 0, 0], viewZ: -1, face: 1 })).toThrow();
  });

  it('on WebGPU marches into its visibility target and shades once a pixel: the brick draws move to the pass scene (unlit, the texel and its depth), the frame keeps one full-screen shade, lit, with its depth and the hit\'s own motion; WebGL 2 shades in the frame', () => {
    const r = gpuRecorder();
    const v = view(r);
    v.apply({ added: [brickNode(0)], removed: [] });
    expect(v.brickPass).toBe('visibility');
    const bricks: THREE.Mesh[] = [];
    v.visibilityScene!.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) bricks.push(o as THREE.Mesh);
    });
    expect(bricks.length).toBe(1);
    const inFrame = v.root.children as THREE.Mesh[];
    expect(inFrame.map((m) => m.name)).toEqual(['voxel-far shade']);
    expect(inFrame[0]!.visible).toBe(true);
    // It is a picture at the camera: a ray through the view (a drop, a pick) goes on to what the scene draws.
    const eye = new THREE.PerspectiveCamera();
    eye.position.set(0, 0, 5);
    eye.updateMatrixWorld(true);
    inFrame[0]!.matrixWorld.copy(eye.matrixWorld);
    const ground = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    const caster = new THREE.Raycaster();
    caster.setFromCamera(new THREE.Vector2(), eye);
    expect(caster.intersectObjects([v.root, ground], true)[0]?.object).toBe(ground);
    // Nor does a decal the camera stands in mark what it shows, all of it far from there.
    const decals = new ProjectedDecals();
    decals.setBox(0, { min: [-2, -2, 3], max: [2, 2, 7], layerMask: 255 });
    expect(decals.hits(inFrame[0]!)).toBe(false);
    // The march: its depth, no lights read, no normals' reads nor the colour's (the shade reads those).
    const pass = new THREE.Scene();
    pass.add(v.visibilityScene!);
    const march = fragmentWgslOf(wgslRenderer(), pass, bricks[0]!);
    expect(march).toContain('frag_depth');
    expect(march).toContain('discard');
    const lit = fragmentWgslOf(wgslRenderer(), litScene(), (() => {
      const w = view(recorder());
      w.apply({ added: [brickNode(0)], removed: [] });
      return w.root.children[0] as THREE.Mesh;
    })());
    const samples = (w: string): number => (w.match(/textureSampleLevel/g) ?? []).length;
    // Not counting the fine hits' reads: in their own branch.
    const samplesTop = (w: string): number => w.split('\n').filter((l) => /^\t[^\t]/.test(l) && l.includes('textureSampleLevel')).length;
    // The narrow normal's six reads, the soft normal's six (across the brick's faces: voxel far-bricks-soft.ts), the colour
    // and the glow beside it.
    expect(samplesTop(lit) - samplesTop(march), 'the twelve gradient reads, the colour read and the glow read left to the shade').toBe(14);
    // The shade: lit by the scene, its depth the hit's, every pixel's own texel read once (no filtering).
    const scene = litScene();
    scene.add(v.root);
    const shade = fragmentWgslOf(wgslRenderer(), scene, inFrame[0]!);
    expect(shade).toContain('frag_depth');
    expect(shade).toContain('discard');
    expect(shade).toContain('textureLoad');
    expect(samplesTop(shade), 'the gradient reads, the colour and the glow').toBe(14);
    // The edge ring's push behind the near field is the shade's alone. The target's depth holds far hits only: a march
    // that pushed an edge-ring hit there would lose it to the far boxes just behind it (the ground's inside shown in slabs
    // where the near field's lowest chunks, all air, lie on the ground from a camera high over it).
    expect(march, 'the march keeps the nearest far hit: its own depth').not.toContain(BEHIND_NEAR_NAME);
    expect(shade, 'the frame\'s depth goes behind the near field in its edge ring').toContain(BEHIND_NEAR_NAME);
    // The march shading in the frame (no target of its own) writes the frame's depth, so it keeps the push.
    expect(lit).toContain(BEHIND_NEAR_NAME);
    // With fades, the shade alone knows the dither: the march, which every far pixel of the frame costs, is as it was.
    const fading = view(gpuRecorder(), undefined, undefined, true);
    fading.apply({ added: [brickNode(0)], removed: [] });
    const fadeScene = litScene();
    fadeScene.add(fading.root);
    const fadeShade = fragmentWgslOf(wgslRenderer(), fadeScene, fading.root.children[0] as THREE.Mesh);
    const fadePass = new THREE.Scene();
    fadePass.add(fading.visibilityScene!);
    const fadeBricks: THREE.Mesh[] = [];
    fading.visibilityScene!.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) fadeBricks.push(o as THREE.Mesh);
    });
    const fadeMarch = fragmentWgslOf(wgslRenderer(), fadePass, fadeBricks[0]!);
    expect([shade, march, fadeShade, fadeMarch].map((w) => w.includes('52.98'))).toEqual([false, false, true, false]);
    expect(samplesTop(fadeShade), 'no read more of any texture').toBe(samplesTop(shade));
    expect(fading.root.children.length, 'no draw more').toBe(v.root.children.length);
    // A fine brick's hit (its own branch, only its pixels): the occlusion and, nearer than the fade's end, the two
    // materials' quarter albedo at an explicit level, on the three triplanar axes (a fine field's normal flips its
    // largest axis on a slope; its ORM is the side's mean from the table, no normal or ORM array read); the two words'
    // far colours are their sets' means from the material table (no texture read: a texture with no slot has its mean
    // too); its eight words are loads.
    // One more in a branch of its own: the baked light, read where a bake is drawn.
    expect(samples(shade) - samplesTop(shade), 'the fine hits\' reads and the baked light\'s').toBe(1 + 2 * 3 + 1);
    // Under a height fog the shade is fogged to its hit. The quad's own vertices lie at the camera: a fog measured to
    // them is none, and all that is far stands clear in it.
    const misty = litScene();
    const fog = createSceneFog(misty);
    fog.apply({ heightFog: { density: 0.03, color: '#8090a0', inscatterColor: '#ffcc88' } });
    fog.frame(0);
    misty.add(v.root);
    const fogged = fragmentWgslOf(wgslRenderer(), misty, inFrame[0]!);
    expect(fogged).toMatch(/farShadeWorld - render\.cameraPosition/);
    expect(fogged, 'no place of the quad itself').not.toContain('v_positionWorld');
    // What has a shape of its own is fogged to its own pixels.
    const wall = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    misty.add(wall);
    expect(fragmentWgslOf(wgslRenderer(), misty, wall)).toMatch(/v_positionWorld - render\.cameraPosition/);
    misty.remove(wall);
    fog.dispose();
    scene.add(v.root);
    // Under the temporal upscale's motion target the shade writes the hit's motion from its own fragment (the texel's
    // place), not the full-screen quad's vertices: no motion varying in its vertex stage.
    installMotionVectors();
    const g = wgslRenderer();
    const target = new THREE.RenderTarget(4, 4, { count: 2 });
    target.textures[0]!.name = 'output';
    target.textures[1]!.name = MOTION_TARGET;
    g.setRenderTarget(target);
    g.setMRT(mrt({ output, [MOTION_TARGET]: motionVectorOutput() }));
    const vertexOf = (r: ReturnType<typeof wgslRenderer>): string => {
      const all = wgslOf(r, scene, inFrame[0]!);
      return all.slice(0, all.length - fragmentWgslOf(r, scene, inFrame[0]!).length);
    };
    expect(fragmentWgslOf(g, scene, inFrame[0]!)).toMatch(/@location\(\s*1\s*\)/);
    const varyings = (w: string): number => (w.match(/@location\(\s*\d+\s*\)/g) ?? []).length;
    expect(varyings(vertexOf(g)), 'the vertex stage passes what it passes without motion').toBe(varyings(vertexOf(wgslRenderer())));
    target.dispose();
    expect(v.brickPass).toBe('visibility');
    // Removed, the shade hides (nothing to march).
    v.apply({ added: [], removed: [{ level: 2, nx: 0, ny: 1, nz: 0 }] });
    expect((v.root.children[0] as THREE.Mesh).visible).toBe(false);
    v.dispose();
    // WebGL 2 keeps the march shading itself in the frame.
    const w = view(recorder());
    w.apply({ added: [brickNode(0)], removed: [] });
    expect(w.brickPass).toBe('direct');
    expect(w.visibilityScene).toBeNull();
    w.dispose();
  });

  it('draws the visibility pass from the shade inside the frame: into its own target at the frame target\'s size with no MRT, the culler and the clear set for it and put back; a hit\'s last place follows a floating-origin re-base', () => {
    const r = gpuRecorder();
    const v = view(r);
    v.apply({ added: [brickNode(0)], removed: [] });
    const shade = v.root.children[0] as THREE.Mesh;
    const scene = new THREE.Scene();
    scene.add(v.root);
    const culler = { adopt: () => undefined };
    scene.userData[INSTANCE_CULLER_KEY] = culler;
    const frameTarget = new THREE.RenderTarget(853, 480);
    const frameMrt = { mrt: true };
    const calls: Array<{ scene: THREE.Object3D; target: THREE.RenderTarget | null; mrt: unknown; clear: boolean; alpha: number }> = [];
    let target: THREE.RenderTarget | null = frameTarget;
    let mrtNow: unknown = frameMrt;
    let alpha = 1;
    const fake = {
      autoClear: false, autoClearColor: true, autoClearDepth: true, autoClearStencil: true,
      getRenderTarget: () => target, setRenderTarget: (t: THREE.RenderTarget | null) => void (target = t),
      getMRT: () => mrtNow, setMRT: (m: unknown) => void (mrtNow = m),
      getDrawingBufferSize: (s: THREE.Vector2) => s.set(1280, 720),
      getClearColor: (c: THREE.Color) => c.set(0x336699), getClearAlpha: () => alpha, setClearColor: (_c: unknown, a = 1) => void (alpha = a),
      render(s: THREE.Object3D) { calls.push({ scene: s, target, mrt: mrtNow, clear: this.autoClear, alpha }); },
    };
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 400);
    shade.onBeforeRender(fake as never, scene, cam, shade.geometry, shade.material as THREE.Material, null as never);
    expect(calls.length).toBe(1);
    expect(calls[0]!.scene).toBe(v.visibilityScene);
    expect(calls[0]!.target).not.toBe(frameTarget);
    expect([calls[0]!.target!.width, calls[0]!.target!.height]).toEqual([853, 480]);
    expect(calls[0]!.mrt).toBeNull();
    expect(calls[0]!.clear).toBe(true);
    expect(calls[0]!.alpha).toBe(0);
    expect(v.visibilityScene!.userData[INSTANCE_CULLER_KEY]).toBe(culler);
    // Put back as it was for the rest of the frame.
    expect([target, mrtNow, fake.autoClear, fake.autoClearStencil, alpha]).toEqual([frameTarget, frameMrt, false, true, 1]);
    expect(shade.matrixWorld.equals(cam.matrixWorld)).toBe(true);
    // The target's bytes are the far field's: a texel and a depth a pixel.
    expect(v.visibilityBytes).toBe(853 * 480 * 20);
    // A re-base by one chunk along x moves every far draw 64 m: a point drawn now at x was at x + 64 on the last frame.
    const origin = (v as unknown as { opts: { origin: FloatingOrigin } }).opts.origin;
    (origin as unknown as { ox: number }).ox += 32;
    v.rebase();
    motionFrameBegins();
    shade.onBeforeRender(fake as never, scene, cam, shade.geometry, shade.material as THREE.Material, null as never);
    const m = ((v as unknown as { vis: { lastFromNow: { value: THREE.Matrix4 } } }).vis.lastFromNow.value);
    const last = (): number[] => new THREE.Vector3(10, 20, 30).applyMatrix4(m).toArray();
    expect(last()).toEqual([10 + 32 * VOXEL_SIZE_M, 20, 30]);
    // Another picture of the same frame has it from the same last frame.
    shade.onBeforeRender(fake as never, scene, new THREE.PerspectiveCamera(), shade.geometry, shade.material as THREE.Material, null as never);
    expect(last()).toEqual([10 + 32 * VOXEL_SIZE_M, 20, 30]);
    // Still on the next frame: no motion of its own.
    motionFrameBegins();
    shade.onBeforeRender(fake as never, scene, cam, shade.geometry, shade.material as THREE.Material, null as never);
    expect(last()).toEqual([10, 20, 30]);
    frameTarget.dispose();
    v.dispose();
  });

  it('is handed for its programs through the shade, whose own pass names the march\'s: its scene, its target, its bricks as the culler\'s lists will draw them, asked for before the first; a precompile\'s walk draws none of it', () => {
    const handed: WarmDraw[] = [];
    const v = view(gpuRecorder(), undefined, () => ({ sink: (d) => handed.push(d), built: new Set() }));
    const scene = new THREE.Scene();
    scene.add(v.root);
    const culler = { adopt: () => undefined };
    scene.userData[INSTANCE_CULLER_KEY] = culler;
    v.apply({ added: [brickNode(0)], removed: [] });
    const shade = v.root.children[0] as THREE.Mesh;
    expect(pyramidPathWanted(scene)).toBe(true);
    const bricks = handed.filter((d) => d.kind === 'far');
    expect(bricks.map((d) => [d.wanted(), d.objects!()])).toEqual([[true, [shade]]]);
    const own = ownPassOf(shade)!;
    expect(own.scene).toBe(v.visibilityScene);
    expect(own.draws(scene)).toEqual(v.visibilityScene!.children[0]!.children);
    expect(own.draws(scene)).toHaveLength(1);
    expect(own.scene.userData[INSTANCE_CULLER_KEY]).toBe(culler);
    let target: THREE.RenderTarget | null = null;
    const into: (THREE.RenderTarget | null)[] = [];
    const fake = {
      autoClear: false, autoClearColor: true, autoClearDepth: true, autoClearStencil: true,
      getRenderTarget: () => target, setRenderTarget: (t: THREE.RenderTarget | null) => void (target = t),
      getMRT: () => null, setMRT: () => undefined, getDrawingBufferSize: (s: THREE.Vector2) => s.set(1280, 720),
      getClearColor: (c: THREE.Color) => c, getClearAlpha: () => 1, setClearColor: () => undefined,
      render: () => void into.push(target),
    };
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 400);
    const met = (): void => shade.onBeforeRender(fake as never, scene, cam, shade.geometry, shade.material as THREE.Material, null as never);
    collectingDraws(fake, met);
    expect(into).toEqual([]);
    met();
    expect(into).toHaveLength(1);
    expect(into[0]).toBe(own.target);
    v.dispose();
  });

  it('the pictures of a frame draw into one visibility target, made once for the largest of them; a smaller screen gives the room back a frame later', () => {
    const v = view(gpuRecorder());
    v.apply({ added: [brickNode(0)], removed: [] });
    const shade = v.root.children[0] as THREE.Mesh;
    const scene = new THREE.Scene();
    scene.add(v.root);
    let target: THREE.RenderTarget | null = null;
    const into: THREE.RenderTarget[] = [];
    const fake = {
      autoClear: false, autoClearColor: true, autoClearDepth: true, autoClearStencil: true,
      getRenderTarget: () => target, setRenderTarget: (t: THREE.RenderTarget | null) => void (target = t),
      getMRT: () => null, setMRT: () => undefined, getDrawingBufferSize: (s: THREE.Vector2) => s.set(1, 1),
      getClearColor: (c: THREE.Color) => c, getClearAlpha: () => 1, setClearColor: () => undefined,
      render: () => void into.push(target!),
    };
    const pictures = [new THREE.RenderTarget(320, 400), new THREE.RenderTarget(640, 200)];
    const frame = (): number[] => {
      motionFrameBegins();
      for (const p of pictures) {
        target = p;
        shade.onBeforeRender(fake as never, scene, new THREE.PerspectiveCamera(), shade.geometry, shade.material as THREE.Material, null as never);
        expect([into.at(-1)!.width, into.at(-1)!.height]).toEqual([p.width, p.height]);
      }
      const { width, height } = into[0]!.texture.image as { width: number; height: number };
      return [width, height];
    };
    expect(frame()).toEqual([640, 400]);
    let made = 0;
    into[0]!.addEventListener('dispose', () => (made += 1));
    expect([frame(), frame(), made]).toEqual([[640, 400], [640, 400], 0]);
    for (const p of pictures) p.setSize(300, 150);
    expect([frame(), frame(), made]).toEqual([[640, 400], [300, 150], 1]);
    expect(new Set(into).size).toBe(1);
    v.dispose();
  });

  it('a frame drawn into part of its textures (a lower render scale) keeps the visibility target\'s texture: only the picture in it is smaller', () => {
    const v = view(gpuRecorder());
    v.apply({ added: [brickNode(0)], removed: [] });
    const shade = v.root.children[0] as THREE.Mesh;
    const scene = new THREE.Scene();
    scene.add(v.root);
    const frameTarget = new THREE.RenderTarget(1, 1);
    drawInPart(frameTarget, { width: 1280, height: 720 });
    let target: THREE.RenderTarget | null = frameTarget;
    const into: THREE.RenderTarget[] = [];
    const fake = {
      autoClear: false, autoClearColor: true, autoClearDepth: true, autoClearStencil: true,
      getRenderTarget: () => target, setRenderTarget: (t: THREE.RenderTarget | null) => void (target = t),
      getMRT: () => null, setMRT: () => undefined, getDrawingBufferSize: (s: THREE.Vector2) => s.set(1280, 720),
      getClearColor: (c: THREE.Color) => c, getClearAlpha: () => 1, setClearColor: () => undefined,
      render: () => void into.push(target!),
    };
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 400);
    let made = 0;
    for (const [w, h] of [[1280, 720], [853, 480], [640, 360], [1280, 720]] as const) {
      frameTarget.setSize(w, h);
      shade.onBeforeRender(fake as never, scene, cam, shade.geometry, shade.material as THREE.Material, null as never);
      const own = into.at(-1)!;
      if (into.length === 1) own.addEventListener('dispose', () => (made += 1));
      expect([own.width, own.height]).toEqual([w, h]);
      expect(own.texture.image).toMatchObject({ width: 1280, height: 720 });
      expect(v.visibilityBytes).toBe(1280 * 720 * 20);
    }
    expect(made).toBe(0);
    v.dispose();
  });

  it('reuses released bricks\' regions and gives the atlas\'s emptied end back after many moves; a brick\'s GPU bytes are the far field\'s count', () => {
    // The far field budgets by these bytes: they must be what the atlas keeps a brick and a brick table in.
    const atlas = new FarBrickAtlas(4);
    expect(atlas.distance.regionBytes + atlas.colours.regionBytes + atlas.glows.regionBytes).toBe(FAR_BRICK_GPU_BYTES);
    expect((atlas.pages.regionBytes + atlas.pageBounds.regionBytes) / 64).toBe(FAR_BRICK_TABLE_GPU_BYTES);
    atlas.dispose();
    const r = recorder();
    const v = view(r);
    const nodes = new Map<number, FarNodeDraw>();
    const node = (nx: number): FarNodeDraw => {
      let n = nodes.get(nx % 12);
      if (n === undefined) nodes.set(nx % 12, (n = brickNode(nx % 12)));
      return { ...n, nx };
    };
    // A window of 8 nodes slides 60 nodes along: each move one node in ahead, one out behind (a flight's turnover).
    v.apply({ added: Array.from({ length: 8 }, (_, i) => node(i)), removed: [] });
    const held = v.atlasBytes;
    for (let x = 0; x < 60; x++) v.apply({ added: [node(x + 8)], removed: [{ level: 2, nx: x, ny: 1, nz: 0 }] });
    // The regions the leaving nodes gave back were used again: the atlas held its size.
    expect(v.bricks).toBe(8 * 16);
    expect(v.atlasBytes).toBe(held);
    // 32 more at once grow it; the window and the last 28 going give its grown end back, the first 4 of the 32 (in
    // the space the window left and the first growths after it) drawn where they were.
    v.apply({ added: Array.from({ length: 32 }, (_, i) => node(100 + i)), removed: [] });
    const grown = v.atlasBytes;
    expect(grown).toBeGreaterThan(2 * held);
    v.apply({ added: [], removed: [...Array.from({ length: 8 }, (_, i) => ({ level: 2, nx: 60 + i, ny: 1, nz: 0 })), ...Array.from({ length: 28 }, (_, i) => ({ level: 2, nx: 104 + i, ny: 1, nz: 0 }))] });
    expect(v.bricks).toBe(4 * 16);
    // Nothing is given back while the field may still change; once it has rested, a little a frame.
    for (let i = 0; i < FAR_TRIM_REST_FRAMES; i++) expect(v.trimmer.frame(4096)).toBe(0);
    expect([v.trimmer.trims, v.atlasBytes]).toEqual([0, grown]);
    atRest(v);
    expect(v.trimmer.trims).toBeGreaterThan(0);
    expect(v.atlasBytes).toBeLessThan(grown / 2);
    // Nodes added since come into the space kept (the store grows a step at most, not back to its old size).
    v.apply({ added: Array.from({ length: 4 }, (_, i) => node(200 + i)), removed: [] });
    expect(v.bricks).toBe(8 * 16);
    expect(v.atlasBytes).toBeLessThan(grown / 2);
    expect(farBricksGpuBytes(nodes.get(0)!.bricks!)).toBe(16 * FAR_BRICK_GPU_BYTES + 64 * FAR_BRICK_TABLE_GPU_BYTES);
    v.dispose();
  });

  it('uploads a far change\'s brick nodes ahead of its batch, a node a step past the slice, hidden until the change is applied; a dropped change gives them back', () => {
    const far = { added: [brickNode(0), brickNode(1), brickNode(2)], removed: [] };
    // The change applied in one task, for the counts the staged one must match.
    const whole = recorder();
    const w = view(whole);
    w.apply(far);
    const r = recorder();
    const v = view(r);
    // A slice spent at once: one node a step, nothing drawn yet.
    expect(v.staged.prepare(far, () => false)).toBe(false);
    expect(v.staged.count).toBe(1);
    const oneNode = r.uploads.length;
    expect(oneNode).toBe(2 * 16 + 2);
    expect(v.staged.prepare(far, () => false)).toBe(false);
    expect(v.staged.prepare(far, () => false)).toBe(true);
    expect(v.staged.count).toBe(3);
    expect(r.uploads.length).toBe(3 * oneNode);
    expect([v.draws, v.nodes, v.bricks]).toEqual([0, 0, 0]);
    // Applied: drawn as the whole change draws, with no upload of its own.
    v.apply(far);
    expect(r.uploads.length).toBe(3 * oneNode);
    expect(whole.uploads.length).toBe(3 * oneNode);
    expect([v.draws, v.nodes, v.bricks]).toEqual([w.draws, w.nodes, w.bricks]);
    expect(v.staged.count).toBe(0);
    // A change staged and dropped gives its regions back: the next node uploads into the same ones.
    const dropped = { added: [brickNode(3)], removed: [] };
    expect(v.staged.prepare(dropped, () => true)).toBe(true);
    const into = r.uploads.slice(-oneNode).map((u) => u.at.toArray().join()).sort();
    v.staged.discard(dropped);
    expect(v.staged.count).toBe(0);
    v.staged.prepare({ added: [brickNode(4)], removed: [] }, () => true);
    expect(r.uploads.slice(-oneNode).map((u) => u.at.toArray().join()).sort()).toEqual(into);
    v.dispose();
    w.dispose();
  });


  it('moves the bricks a jump kept at the atlas\'s end into its kept part, so the atlas holds what the new view needs (the bytes after a release and after a jump)', () => {
    type Inside = { atlas: { distance: VoxelShaderGrids; tables: Map<string, Uint8Array> }; regions: Map<string, THREE.Vector3[]>; pages: Map<string, THREE.Vector3>; groups: Map<string, { nodes: Map<string, FarNodeDraw> }> };
    const copies: Array<{ from: number[]; to: number[] }> = [];
    const make = (): VoxelGridRenderer => ({ ...recorder(), copyTextureToTexture: (_s, _d, box, at) => void copies.push({ from: box!.min.toArray(), to: at!.toArray() }) });
    // What a view holding the jump's 4 nodes from the start keeps.
    const fresh = view(make());
    fresh.apply({ added: Array.from({ length: 4 }, (_, i) => brickNode(i)), removed: [] });
    const need = fresh.atlasBytes;
    fresh.dispose();
    const r = make();
    const v = view(r);
    const old = Array.from({ length: 40 }, (_, i) => ({ ...brickNode(i % 12), nx: i }));
    v.apply({ added: old, removed: [] });
    // Nearly full, it has made itself room ahead of what may come.
    atRest(v);
    const before = v.atlasBytes;
    expect(before).toBeGreaterThan(6 * need);
    // A release (a flight's turnover): the regions are used again in place and nothing moves.
    v.apply({ added: [{ ...brickNode(0), nx: 40 }], removed: [{ level: 2, nx: 0, ny: 1, nz: 0 }] });
    atRest(v);
    expect([v.atlasBytes, v.trimmer.moved.bricks, v.trimmer.moved.pages]).toEqual([before, 0, 0]);
    // The jump: the new view's 4 nodes arrive while the old are held (they land at the grown end), then the old go.
    const jump = Array.from({ length: 4 }, (_, i) => ({ ...brickNode(i), nx: 200 + i }));
    v.apply({ added: jump, removed: [] });
    const grown = v.atlasBytes;
    const heldBefore = { view: v.bytes, table: residentBytes.read().farGpu! };
    // An upload staged ahead holds regions the view cannot name yet: the trim moves nothing until it lands.
    const ahead = { added: [{ ...brickNode(5), nx: 300 }], removed: [] };
    v.staged.prepare(ahead, () => true);
    const gone = [...old.slice(1), { ...brickNode(0), nx: 40 }].map((n) => ({ level: 2, nx: n.nx, ny: 1, nz: 0 }));
    v.apply({ added: [], removed: gone });
    atRest(v);
    expect(v.bricks).toBe(4 * 16);
    expect(v.trimmer.moved.bricks).toBe(0);
    expect(v.atlasBytes).toBe(grown);
    v.apply(ahead);
    v.apply({ added: [], removed: [{ level: 2, nx: 300, ny: 1, nz: 0 }] });
    copies.length = 0;
    atRest(v);
    // Landed and settled: the survivors moved, and the atlas holds what the 4 nodes need: a fresh view's atlas, but
    // for the share a trim keeps free (one growth step here).
    expect(v.bricks).toBe(4 * 16);
    expect(v.trimmer.moved.bricks).toBeGreaterThan(0);
    expect(v.atlasBytes).toBeGreaterThanOrEqual(need);
    expect(v.atlasBytes).toBeLessThanOrEqual(need * 1.25);
    expect(v.atlasBytes).toBeLessThan(grown / 6);
    // The memory table's `farGpu` reads the view's bytes: it gives back what the atlas gave back.
    expect(heldBefore.table - residentBytes.read().farGpu!).toBe(heldBefore.view - v.bytes);
    // Each move copied its brick's texels across (three stores) and each node's brick table names where they are now.
    expect(copies.filter((c) => c.from.some((x) => x > 0)).length).toBeGreaterThanOrEqual(3 * v.trimmer.moved.bricks);
    const inside = v as unknown as Inside;
    const dims = inside.atlas.distance.regionDims;
    const seen = new Set<string>();
    for (const [key, regions] of inside.regions) {
      const g = [...inside.groups.values()].find((x) => x.nodes.has(key))!;
      const b = g.nodes.get(key)!.bricks!;
      const table = inside.atlas.tables.get(`${inside.pages.get(key)!.toArray().join(',')}`)!;
      for (let i = 0; i < b.bricks.length; i++) {
        const k = b.bricks[i]!;
        if (k < 0) continue;
        const at = regions[k]!.clone().divideScalar(DISTANCE_BRICK_SIDE);
        expect(at.x < dims[0] && at.y < dims[1] && at.z < dims[2]).toBe(true);
        expect([...table.subarray(i * 4, i * 4 + 4)]).toEqual([at.x, at.y, at.z, 255]);
        seen.add(at.toArray().join());
      }
    }
    expect(seen.size).toBe(4 * 16);
    // The next view's nodes fill the kept part and grow it again from there.
    v.apply({ added: old.slice(0, 8), removed: [] });
    expect(v.bricks).toBe(12 * 16);
    const held = residentBytes.read().farGpu ?? 0;
    const bytes = v.bytes;
    v.dispose();
    expect(held - (residentBytes.read().farGpu ?? 0)).toBe(bytes);
  });

});

describe('the far bricks before the first palette', () => {
  const looks: FarLooks = { look: voxelStandInLook, means: () => null };

  it('bakes a brick added before the first palette from the provisional one (never black), with the uploads of before; the first palette bakes it exactly once more', async () => {
    const r = recorder();
    const v = view(r, looks);
    const a = brickNode(0);
    const provisional = farProvisionalPalette(looks);
    v.apply({ added: [a], removed: [] });
    // Distances, baked samples and two page stores (zero-glow uploads skipped while glow atlas is clean).
    expect(r.uploads.length).toBe(2 * 16 + 2);
    const early = colourUploads(r);
    expect(early.length).toBe(16);
    for (let i = 0; i < early.length; i++) {
      const want = bakeFarBrick(a.bricks!, i, provisional, new Uint8Array(DISTANCE_BRICK_SAMPLES * FAR_BRICK_BAKED_BYTES));
      expect(early[i]!.bytes).toEqual(want);
      // No sample black: a non-black material's colour, from the first far frame.
      for (let s = 0; s < DISTANCE_BRICK_SAMPLES; s++) expect(early[i]!.bytes[s * 4]! + early[i]!.bytes[s * 4 + 1]! + early[i]!.bytes[s * 4 + 2]!).toBeGreaterThan(0);
    }
    // A second node staged under the provisional palette, applied only after the first palette is read back.
    const b = brickNode(1);
    const far = { added: [b], removed: [] };
    expect(v.staged.prepare(far, () => true)).toBe(true);
    const h = v as unknown as PaletteHooks;
    expect(h.palette.provisionals).toBe(1);
    const gpu = firstPalette(v);
    const from = r.uploads.length;
    await h.refreshPalette(h.palette);
    v.apply(far);
    // Each brick of both nodes baked once more, from the drawn palette; zero-glow uploads skipped.
    const after = colourUploads(r, from);
    expect(after.length).toBe(32);
    expect(new Set(after.map((u) => u.at)).size).toBe(32);
    expect(r.uploads.length - from).toBe(32);
    const regionsOfA = new Set(h.regions.get(mipNodeKey({ level: 2, nx: 0, ny: 1, nz: 0 }))!.map((x) => x.toArray().join()));
    for (const u of after) {
      const i = [...regionsOfA].indexOf(u.at);
      if (i >= 0) expect(u.bytes).toEqual(bakeFarBrick(a.bricks!, i, gpu, new Uint8Array(DISTANCE_BRICK_SAMPLES * FAR_BRICK_BAKED_BYTES)));
    }
    expect(v.recolour.pending).toBe(0);
    expect(v.recolour.bricks).toBe(32);
    expect(v.recolour.coarse).toBe(32);
    // A node arriving now bakes from the drawn palette, once.
    const c0 = r.uploads.length;
    v.apply({ added: [brickNode(2)], removed: [] });
    expect(colourUploads(r, c0).length).toBe(16);
    expect(h.palette.provisionals).toBe(1);
    v.dispose();
  });

  it('makes each word the volume\'s bounce of its look darkened by its wetness, and the default grey without looks', () => {
    const p = farProvisionalPalette(looks);
    const c = new THREE.Color().setHex(voxelStandInLook(3).colour);
    const q = (x: number): number => Math.round(x * 255);
    expect([...p.subarray(3 * 4, 3 * 4 + 4)]).toEqual([q(c.r), q(c.g), q(c.b), 255]);
    const wet = (3 + (WETNESS_MAX << MATERIAL_BITS)) * 4;
    expect([...p.subarray(wet, wet + 3)]).toEqual([q(c.r * 0.5), q(c.g * 0.5), q(c.b * 0.5)]);
    // A texture mean read: the tint times it.
    const meant = farProvisionalPalette({ look: voxelStandInLook, means: () => new Map([[3, [[0.5, 0.25, 1], null, null] as const]]) });
    expect([...meant.subarray(12, 15)]).toEqual([q(c.r * 0.5), q(c.g * 0.25), q(c.b)]);
    const grey = farProvisionalPalette(undefined);
    expect(grey[12]).toBeGreaterThan(0);
    expect([grey[12], grey[13]]).toEqual([grey[14], grey[14]]);
  });

  it('bakes again nearest the eye of the last far draw first, a node a step at least', async () => {
    const r = recorder();
    const v = view(r, looks);
    v.apply({ added: [brickNode(0), brickNode(1), brickNode(2), brickNode(3)], removed: [] });
    const h = v as unknown as PaletteHooks;
    // The eye over node 2's far side, nearer 3 than 1 (world cells; a level-2 node is 128 cells).
    v.recolour.eye = [2.9 * 128, 1.5 * 128, 0.5 * 128];
    firstPalette(v);
    const from = r.uploads.length;
    await h.refreshPalette(h.palette);
    const nodeOf = new Map<string, number>();
    for (let nx = 0; nx < 4; nx++) for (const x of h.regions.get(mipNodeKey({ level: 2, nx, ny: 1, nz: 0 }))!) nodeOf.set(x.toArray().join(), nx);
    const order: number[] = [];
    for (const u of colourUploads(r, from)) if (order.at(-1) !== nodeOf.get(u.at)) order.push(nodeOf.get(u.at)!);
    expect(order).toEqual([2, 3, 1, 0]);
    expect(v.recolour.visited).toBe(4);
    expect(v.recolour.steps).toBeGreaterThanOrEqual(1);
    expect(v.recolour.steps).toBeLessThanOrEqual(4);
    v.dispose();
  });

  it('reads as settled with no coarse brick, stale with one until its palette is drawn, working while drawn and baked again', async () => {
    const r = recorder();
    const v = view(r, looks);
    expect(v.paletteSettled).toBe('drawn');
    v.apply({ added: [brickNode(0)], removed: [] });
    expect(v.paletteSettled).toBe('stale');
    const h = v as unknown as PaletteHooks;
    firstPalette(v);
    h.palette.busy = true;
    expect(v.paletteSettled).toBe('working');
    await h.refreshPalette(h.palette);
    h.palette.drawnAt = (v as unknown as { opts: { surface: { tableUploads: number } } }).opts.surface.tableUploads;
    expect(v.paletteSettled).toBe('drawn');
    v.dispose();
  });

  it('elides glow uploads while clean, marks dirty when glow appears, and keeps clearing glow regions when turned back off', () => {
    const r = recorder();
    const atlas = new FarBrickAtlas(4);
    const node = brickNode(0);
    const palette = new Uint8Array(FAR_PALETTE_WORDS * 4).fill(128);
    const emptyGlow = new Float32Array(FAR_GLOW_MATERIALS * 3);
    const mat = node.bricks!.looks[0]! & ((1 << MATERIAL_BITS) - 1);
    const brightGlow = new Float32Array(FAR_GLOW_MATERIALS * 3);
    brightGlow.set([2, 1, 0.5], mat * 3);

    // Initial non-glowing add: distances + colours + 2 page stores (0 glow uploads).
    const regions = atlas.add(r, node.bricks!, { palette, glow: emptyGlow, glowing: false });
    expect(r.uploads.filter((u) => u.bytes.length === DISTANCE_BRICK_SAMPLES)).toHaveLength(16);
    expect(r.uploads.filter((u) => u.bytes.length === DISTANCE_BRICK_SAMPLES * FAR_BRICK_BAKED_BYTES)).toHaveLength(16);

    // Its sixteen bricks lie side by side: a write a store, and the page's two.
    expect(r.writes).toBeLessThanOrEqual(2 * 4 + 2);

    // Recolour with glowing material: uploads colours and non-zero glows.
    const fromGlow = r.uploads.length;
    atlas.recolour(r, node.bricks!, regions, { palette, glow: brightGlow, glowing: true });
    expect(r.uploads.length - fromGlow).toBe(32);
    const glowWrites = r.uploads.slice(fromGlow).filter((u) => u.bytes.length === DISTANCE_BRICK_SAMPLES);
    expect(glowWrites).toHaveLength(16);
    expect(glowWrites.some((u) => u.bytes.some((v) => v > 0))).toBe(true);

    // Recolour back to non-glowing: glow atlas is dirty, so zeroed glow regions are still uploaded to clear old values.
    const fromClear = r.uploads.length;
    atlas.recolour(r, node.bricks!, regions, { palette, glow: emptyGlow, glowing: false });
    expect(r.uploads.length - fromClear).toBe(32);
    const clearWrites = r.uploads.slice(fromClear).filter((u) => u.bytes.length === DISTANCE_BRICK_SAMPLES);
    expect(clearWrites).toHaveLength(16);
    expect(clearWrites.every((u) => u.bytes.every((v) => v === 0))).toBe(true);
    // Its regions given back and handed out again, it is as few writes.
    atlas.remove(regions);
    const again = r.writes;
    atlas.add(r, node.bricks!, { palette, glow: emptyGlow, glowing: false });
    expect(r.writes - again).toBeLessThanOrEqual(3 * 4);
    atlas.dispose();
  });

  it('stays settled across mip-only surface updates and skips recolour when no palette word changed', async () => {
    const r = recorder();
    const v = view(r, looks);
    const surface = (v as unknown as { opts: { surface: { farColourUploads?: number; setTextures: (a: Record<string, THREE.Texture> | null, fn: (m: number) => VoxelSlotValues | null, mats?: readonly number[] | null) => void; setLooks: (fn: (m: number) => { colour: number; pattern: number }) => number } } }).opts.surface;
    const h = v as unknown as PaletteHooks & { palette: { stale: boolean; drawnAt: number; busy: boolean; update: (renderer: unknown) => Promise<Uint8Array> }; recolour: { start: (...args: unknown[]) => void } };
    v.apply({ added: [brickNode(0)], removed: [] });
    const arr = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 4), 4, 4, 1);
    surface.setTextures({ albedo: arr }, () => ({ layers: { albedo: [0, 0, 0], normal: [-1, -1, -1], orm: [-1, -1, -1] }, quarter: [-1, -1, -1], means: [[1, 1, 1], null, null], ormMeans: [null, null, null] }), [1]);
    h.palette.drawnAt = surface.farColourUploads ?? 0;
    expect(h.palette.stale).toBe(false);

    // Mip-only update leaves palette fresh.
    surface.setTextures({ albedo: arr }, () => ({ layers: { albedo: [1024, 1024, 1024], normal: [-1, -1, -1], orm: [-1, -1, -1] }, quarter: [-1, -1, -1], means: [[1, 1, 1], null, null], ormMeans: [null, null, null] }), [1]);
    expect(h.palette.stale).toBe(false);

    // Wall mean change and setLooks mark palette stale.
    surface.setTextures({ albedo: arr }, () => ({ layers: { albedo: [1024, 1024, 1024], normal: [-1, -1, -1], orm: [-1, -1, -1] }, quarter: [-1, -1, -1], means: [[0.5, 0.5, 0.5], null, null], ormMeans: [null, null, null] }), [1]);
    expect(h.palette.stale).toBe(true);
    h.palette.drawnAt = surface.farColourUploads ?? 0;
    expect(h.palette.stale).toBe(false);
    surface.setLooks(() => ({ colour: 0x336699, pattern: 0 }));
    expect(h.palette.stale).toBe(true);

    // All-zero palette diff skips recolour.start completely.
    firstPalette(v);
    let started = 0;
    const origStart = h.recolour.start.bind(h.recolour);
    h.recolour.start = () => { started += 1; };
    const origUpdate = h.palette.update.bind(h.palette);
    h.palette.update = async () => new Uint8Array(FAR_PALETTE_WORDS);
    await h.refreshPalette(h.palette);
    expect(started).toBe(0);
    h.recolour.start = origStart;
    h.palette.update = origUpdate;

    arr.dispose();
    v.dispose();
  });
});
